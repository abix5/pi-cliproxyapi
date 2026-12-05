// generateImages against a stubbed options.fetch: routing, option mapping,
// result blocks, and error / abort results that never carry the key.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import {
	generateImages,
	IMAGE_API,
	qualityFromSize,
	redactKey,
	sizeFromAspect,
	type ImageModelRef,
} from "../src/image-models.ts";

const KEY = "sk-secret-image-key";
const model: ImageModelRef = {
	id: "gpt-image-2.6",
	provider: "openai",
	api: IMAGE_API,
	baseUrl: "https://proxy.test/v1/",
};
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64");

interface Seen {
	url: string;
	init: RequestInit;
}

function stub(status: number, body: unknown, seen: Seen[] = []): typeof fetch {
	return (async (url: string | URL, init?: RequestInit) => {
		seen.push({ url: String(url), init: init ?? {} });
		return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
	}) as typeof fetch;
}

const ok = (format?: string) => ({
	data: [{ b64_json: PNG }],
	...(format ? { output_format: format } : {}),
	usage: { input_tokens: 12, output_tokens: 3000, total_tokens: 3012 },
});

await test("Text to image: /images/generations with size 1024x1024 and quality low", async () => {
	const seen: Seen[] = [];
	const r = await generateImages(
		model,
		{ input: [{ type: "text", text: "small green leaf" }, { type: "text", text: "icon" }] },
		{ apiKey: KEY, fetch: stub(200, ok(), seen), aspectRatio: "1:1", size: "1K" },
	);
	assert.equal(seen.length, 1);
	assert.equal(seen[0]!.url, "https://proxy.test/v1/images/generations");
	const headers = seen[0]!.init.headers as Record<string, string>;
	assert.equal(headers.Authorization, `Bearer ${KEY}`);
	assert.deepEqual(JSON.parse(String(seen[0]!.init.body)), {
		model: "gpt-image-2.6",
		prompt: "small green leaf\nicon",
		n: 1,
		size: "1024x1024",
		quality: "low",
	});
	assert.equal(r.stopReason, "stop");
	assert.deepEqual(r.output, [{ type: "image", data: PNG, mimeType: "image/png" }]);
	assert.equal(r.api, IMAGE_API);
	assert.equal(r.provider, "openai");
	assert.equal(r.model, "gpt-image-2.6");
	assert.equal(r.usage?.totalTokens, 3012);
	assert.equal(r.usage?.output, 3000);
});

await test("Without aspectRatio the size is auto and other sizes send no quality", async () => {
	const seen: Seen[] = [];
	await generateImages(model, { input: [{ type: "text", text: "x" }] }, { apiKey: KEY, fetch: stub(200, ok(), seen), size: "1024x1024" });
	const body = JSON.parse(String(seen[0]!.init.body));
	assert.equal(body.size, "auto");
	assert.equal(Object.hasOwn(body, "quality"), false);
});

await test("Option mapping tables", () => {
	assert.equal(sizeFromAspect("16:9"), "1536x1024");
	assert.equal(sizeFromAspect("9:16"), "1024x1536");
	assert.equal(sizeFromAspect("4:4"), "1024x1024");
	assert.equal(sizeFromAspect("wide"), "auto");
	assert.equal(sizeFromAspect(undefined), "auto");
	assert.equal(qualityFromSize("2K"), "medium");
	assert.equal(qualityFromSize("4K"), "high");
	assert.equal(qualityFromSize("8K"), undefined);
});

await test("Malformed aspect ratios give auto; prototype-named sizes give no quality", async () => {
	for (const bad of ["1:1:0", "-2:1", "2:-1", "0:1", "1:0", "1:", ":1", ":", "a:b", "Infinity:1", "1e999:1", " : ", "16x9", ""])
		assert.equal(sizeFromAspect(bad), "auto", JSON.stringify(bad));
	assert.equal(sizeFromAspect(" 3 : 2 "), "1536x1024");
	assert.equal(sizeFromAspect("0.5:1"), "1024x1536");
	for (const bad of ["constructor", "toString", "__proto__", "hasOwnProperty", "1k", "valueOf"])
		assert.equal(qualityFromSize(bad), undefined, bad);
	const seen: Seen[] = [];
	await generateImages(model, { input: [{ type: "text", text: "x" }] }, { apiKey: KEY, fetch: stub(200, ok(), seen), size: "constructor", aspectRatio: "1:1:0" });
	const body = JSON.parse(String(seen[0]!.init.body));
	assert.equal(Object.hasOwn(body, "quality"), false);
	assert.equal(body.size, "auto");
});

await test("Edit with a reference image: multipart /images/edits carrying the image", async () => {
	const seen: Seen[] = [];
	const r = await generateImages(
		model,
		{ input: [{ type: "text", text: "make it red" }, { type: "image", data: PNG, mimeType: "image/jpeg" }] },
		{ apiKey: KEY, fetch: stub(200, ok("webp"), seen), aspectRatio: "3:2" },
	);
	assert.equal(seen[0]!.url, "https://proxy.test/v1/images/edits");
	const form = seen[0]!.init.body as FormData;
	assert.ok(form instanceof FormData);
	assert.equal(form.get("model"), "gpt-image-2.6");
	assert.equal(form.get("prompt"), "make it red");
	assert.equal(form.get("size"), "1536x1024");
	const images = form.getAll("image[]") as File[];
	assert.equal(images.length, 1);
	assert.equal(images[0]!.type, "image/jpeg");
	assert.equal(images[0]!.name, "ref-0.jpg");
	assert.equal(Buffer.from(await images[0]!.arrayBuffer()).toString("base64"), PNG);
	const headers = seen[0]!.init.headers as Record<string, string>;
	assert.equal(Object.hasOwn(headers, "Content-Type"), false, "fetch sets the multipart boundary");
	assert.equal(r.stopReason, "stop");
	assert.deepEqual(r.output, [{ type: "image", data: PNG, mimeType: "image/webp" }]);
});

await test("Proxy rejects the request: HTTP 400 error result, no images, no key", async () => {
	const body = { error: { message: `bad size for key ${KEY}`, type: "invalid_request_error" } };
	const r = await generateImages(model, { input: [{ type: "text", text: "x" }] }, { apiKey: KEY, fetch: stub(400, body) });
	assert.equal(r.stopReason, "error");
	assert.ok(r.errorMessage?.startsWith("HTTP 400"), r.errorMessage);
	assert.ok(r.errorMessage?.includes("invalid_request_error"));
	assert.equal(r.errorMessage?.includes(KEY), false);
	assert.deepEqual(r.output, []);
});

await test("A long error body is cut to 500 characters", async () => {
	const r = await generateImages(model, { input: [{ type: "text", text: "x" }] }, { apiKey: KEY, fetch: stub(502, "e".repeat(2000)) });
	assert.equal(r.errorMessage, `HTTP 502: ${"e".repeat(500)}`);
});

await test("A response without image data is an error that keeps the HTTP status", async () => {
	const r = await generateImages(model, { input: [{ type: "text", text: "x" }] }, { apiKey: KEY, fetch: stub(200, { data: [] }) });
	assert.equal(r.stopReason, "error");
	assert.match(r.errorMessage ?? "", /^HTTP 200: no image data in response/);
	assert.deepEqual(r.output, []);
	assert.equal(r.usage, undefined);
});

await test("A 200 that is not JSON is an error with the status and a redacted preview", async () => {
	const r = await generateImages(model, { input: [{ type: "text", text: "x" }] }, { apiKey: KEY, fetch: stub(200, `<html>${KEY}</html>`) });
	assert.equal(r.stopReason, "error");
	assert.equal(r.errorMessage, "HTTP 200: response is not JSON: <html>***</html>");
});

/** True when the text holds any run of 8 consecutive characters of the key. */
function leaks(text: string, key: string): boolean {
	for (let i = 0; i + 8 <= key.length; i++) if (text.includes(key.slice(i, i + 8))) return true;
	return false;
}

await test("A key crossing the 500-character boundary leaves no part behind (error and no-image paths)", async () => {
	for (const at of [480, 490, 495, 499, 500]) {
		const body = "x".repeat(at) + KEY + "tail";
		const err = await generateImages(model, { input: [{ type: "text", text: "x" }] }, { apiKey: KEY, fetch: stub(400, body) });
		assert.equal(leaks(err.errorMessage ?? "", KEY), false, `error path at ${at}: ${err.errorMessage?.slice(-40)}`);
		assert.equal(err.errorMessage?.includes(KEY.slice(0, 3)), false, `error path prefix at ${at}`);
		const json = JSON.stringify({ data: [], note: "x".repeat(at) + KEY });
		const none = await generateImages(model, { input: [{ type: "text", text: "x" }] }, { apiKey: KEY, fetch: stub(200, json) });
		assert.ok(none.errorMessage?.startsWith("HTTP 200"), none.errorMessage);
		assert.equal(leaks(none.errorMessage ?? "", KEY), false, `no-image path at ${at}`);
		assert.equal(none.errorMessage?.includes(KEY.slice(0, 3)), false, `no-image path prefix at ${at}`);
	}
});

await test("A truncated echo of the key is masked, also across the boundary", () => {
	assert.equal(redactKey(`bad key ${KEY.slice(0, 12)}…`, KEY), "bad key ***…");
	assert.equal(redactKey(`id=${KEY.slice(5)}`, KEY), "id=***");
	const cut = redactKey("x".repeat(494) + KEY.slice(0, 10), KEY);
	assert.equal(leaks(cut, KEY), false);
	assert.equal(cut.includes(KEY.slice(0, 3)), false, cut.slice(-10));
	assert.ok(cut.length <= 500);
});

await test("Escaped forms of the key are redacted: JSON-escaped, slash-escaped, URL-encoded", async () => {
	const odd = 'sk-a/b"c\\d+e=f-0123456789';
	const forms = [JSON.stringify(odd).slice(1, -1), JSON.stringify(odd).slice(1, -1).replace(/\//g, "\\/"), encodeURIComponent(odd), odd];
	for (const form of forms) {
		const body = `{"error":{"message":"invalid key ${form}","type":"auth"}}`;
		const r = await generateImages(model, { input: [{ type: "text", text: "x" }] }, { apiKey: odd, fetch: stub(401, body) });
		assert.ok(r.errorMessage?.startsWith("HTTP 401"), r.errorMessage);
		assert.equal(r.errorMessage?.includes(form), false, form);
		assert.equal(r.errorMessage?.includes("0123456789"), false, r.errorMessage);
		assert.match(r.errorMessage ?? "", /invalid key \*\*\*/);
	}
});

await test("A network failure is an error result, not an exception", async () => {
	const failing = (async () => {
		throw new TypeError(`fetch failed (Bearer ${KEY})`);
	}) as typeof fetch;
	const r = await generateImages(model, { input: [{ type: "text", text: "x" }] }, { apiKey: KEY, fetch: failing });
	assert.equal(r.stopReason, "error");
	assert.match(r.errorMessage ?? "", /^Request failed: fetch failed/);
	assert.equal(leaks(r.errorMessage ?? "", KEY), false);
});

await test("A missing key is an error result and nothing is sent", async () => {
	const seen: Seen[] = [];
	const r = await generateImages(model, { input: [{ type: "text", text: "x" }] }, { fetch: stub(200, ok(), seen) });
	assert.equal(r.stopReason, "error");
	assert.ok(r.errorMessage);
	assert.equal(seen.length, 0);
});

await test("An aborted request is an aborted result", async () => {
	const ctl = new AbortController();
	const hanging = ((_url: string | URL, init?: RequestInit) =>
		new Promise<Response>((_resolve, reject) => {
			init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
		})) as typeof fetch;
	const pending = generateImages(model, { input: [{ type: "text", text: "x" }] }, { apiKey: KEY, fetch: hanging, signal: ctl.signal });
	ctl.abort();
	const r = await pending;
	assert.equal(r.stopReason, "aborted");
	assert.deepEqual(r.output, []);
});

/** Loopback server that counts requests; `handle` answers them. */
async function server(handle: (res: import("node:http").ServerResponse) => void): Promise<{ url: string; hits: () => number; close: () => Promise<void> }> {
	let hits = 0;
	const srv: Server = createServer((req, res) => {
		hits++;
		req.resume();
		req.on("end", () => handle(res));
	});
	await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
	const { port } = srv.address() as AddressInfo;
	return {
		url: `http://127.0.0.1:${port}`,
		hits: () => hits,
		close: () => new Promise<void>((resolve) => srv.close(() => resolve())),
	};
}

await test("Redirects are not followed: a 307 is an error and the target gets no request", async () => {
	const target = await server((res) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(ok())));
	const origin = await server((res) => res.writeHead(307, { location: `${target.url}/v1/images/generations` }).end());
	try {
		const m = { ...model, baseUrl: `${origin.url}/v1` };
		const gen = await generateImages(m, { input: [{ type: "text", text: "x" }] }, { apiKey: KEY });
		assert.equal(gen.stopReason, "error");
		assert.equal(gen.errorMessage, "HTTP 307: redirect not followed");
		assert.deepEqual(gen.output, []);
		const edit = await generateImages(
			m,
			{ input: [{ type: "text", text: "x" }, { type: "image", data: PNG, mimeType: "image/png" }] },
			{ apiKey: KEY },
		);
		assert.equal(edit.errorMessage, "HTTP 307: redirect not followed");
		assert.equal(origin.hits(), 2, "one request per call");
		assert.equal(target.hits(), 0, "the redirect target got no request");
	} finally {
		await origin.close();
		await target.close();
	}
});

await test("Both endpoints are requested with redirect: manual", async () => {
	const seen: Seen[] = [];
	await generateImages(model, { input: [{ type: "text", text: "x" }] }, { apiKey: KEY, fetch: stub(200, ok(), seen) });
	await generateImages(model, { input: [{ type: "image", data: PNG, mimeType: "image/png" }] }, { apiKey: KEY, fetch: stub(200, ok(), seen) });
	assert.deepEqual(seen.map((x) => x.init.redirect), ["manual", "manual"]);
});

done("image-adapter.test.ts");
