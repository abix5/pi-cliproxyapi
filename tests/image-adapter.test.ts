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

/** True when the text holds any run of 6 consecutive characters of the secret. */
function leaks(text: string, secret: string): boolean {
	for (let i = 0; i + 6 <= secret.length; i++) if (text.includes(secret.slice(i, i + 6))) return true;
	return false;
}
const gen = (apiKey: string, f: typeof fetch) =>
	generateImages(model, { input: [{ type: "text", text: "x" }] }, { apiKey, fetch: f });

await test("Proxy rejects the request: the message is exactly HTTP 400, no upstream value", async () => {
	const body = { error: { message: `bad size for key ${KEY}`, type: "invalid_request_error", code: "invalid_size" } };
	const r = await gen(KEY, stub(400, body));
	assert.equal(r.stopReason, "error");
	assert.equal(r.errorMessage, "HTTP 400");
	assert.deepEqual(r.output, []);
});

await test("A hex- or base64url-encoded key in error.code / error.type never reaches the message", async () => {
	const hex = Buffer.from(KEY).toString("hex");
	const b64 = Buffer.from(KEY).toString("base64url");
	assert.equal(Buffer.from(hex, "hex").toString(), KEY, "hex fixture decodes to the key");
	assert.equal(Buffer.from(b64, "base64url").toString(), KEY, "base64url fixture decodes to the key");
	for (const enc of [hex, b64, hex.slice(0, 64), b64.slice(0, 20)]) {
		for (const error of [{ code: enc }, { type: enc }, { type: enc, code: enc }]) {
			const r = await gen(KEY, stub(400, { error }));
			assert.equal(r.errorMessage, "HTTP 400", JSON.stringify(error));
		}
	}
});

await test("No upstream value of any shape is shown, whatever the error body", async () => {
	const bodies: unknown[] = [
		{ error: { type: "auth_error", code: "invalid_api_key" } },
		{ error: "plain string" },
		[{ error: { type: "in_array" } }],
		`not json ${KEY}`,
		"",
	];
	for (const body of bodies) assert.equal((await gen(KEY, stub(401, body))).errorMessage, "HTTP 401", JSON.stringify(body));
});

await test("No upstream text reaches the message: long body, key at any position", async () => {
	for (const at of [0, 480, 499, 500, 5000]) {
		const r = await gen(KEY, stub(502, "e".repeat(at) + KEY + "tail"));
		assert.equal(r.errorMessage, "HTTP 502");
	}
});

await test("Go-style \\u003c\\u0026\\u003e escaped key in a JSON body cannot be recovered", async () => {
	const key = "sk-<a&b>-0123456789abcdef";
	const goEscaped = JSON.stringify(key).replace(/</g, "\\u003c").replace(/&/g, "\\u0026").replace(/>/g, "\\u003e");
	const body = `{"error":{"message":"invalid key ${goEscaped.slice(1, -1)}","type":"auth_error"}}`;
	assert.equal(JSON.parse(body).error.message, `invalid key ${key}`, "fixture really encodes the key");
	for (const status of [400, 200]) {
		const r = await gen(key, stub(status, status === 200 ? `{"data":[],"note":${goEscaped}}` : body));
		const msg = r.errorMessage ?? "";
		assert.equal(r.stopReason, "error");
		assert.ok(msg.startsWith(`HTTP ${status}`), msg);
		assert.equal(leaks(msg, key), false, msg);
		assert.equal(msg.includes("0123456789"), false, msg);
		assert.equal(msg.includes("u003c") || msg.includes("invalid key"), false, msg);
		try {
			assert.equal(JSON.parse(`"${msg}"`).includes("0123"), false);
		} catch {
			/* not decodable: nothing to recover */
		}
	}
});

await test("Lowercase percent-encoded key in a body cannot be recovered", async () => {
	const key = "sk-a/b+c=d?e&f-0123456789abcdef";
	const lower = encodeURIComponent(key).replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
	assert.notEqual(lower, encodeURIComponent(key), "fixture differs from the canonical encoding");
	assert.equal(decodeURIComponent(lower), key);
	for (const [status, body] of [
		[400, `{"error":{"message":"bad token ${lower}"}}`],
		[200, `{"data":[],"next":"https://x/?k=${lower}"}`],
		[500, `token=${lower}`],
	] as const) {
		const msg = (await gen(key, stub(status, body))).errorMessage ?? "";
		assert.ok(msg.startsWith(`HTTP ${status}`), msg);
		assert.equal(leaks(msg, key) || leaks(msg, lower) || msg.includes("%2f"), false, msg);
		assert.equal(leaks(decodeURIComponent(msg.replace(/%(?![0-9a-f]{2})/gi, "%25")), key), false, msg);
	}
});

await test("A response without image data is an error that keeps the HTTP status", async () => {
	const r = await gen(KEY, stub(200, { data: [], usage: { input_tokens: 1 } }));
	assert.equal(r.stopReason, "error");
	assert.equal(r.errorMessage, "HTTP 200: no image data in response");
	assert.deepEqual(r.output, []);
	assert.equal(r.usage, undefined);
});

await test("Malformed 200 payloads are errors with HTTP 200 and empty output, never throws", async () => {
	const bodies: unknown[] = [
		{ data: [null] },
		{ data: [42, "x", [], { b64_json: 7 }] },
		{ data: "not-an-array" },
		{ data: [{ b64_json: "" }] },
		{ data: null, usage: "x" },
		null,
		[],
		"string",
		7,
		{ data: [{ revised_prompt: "only text" }] },
	];
	for (const b of bodies) {
		const r = await gen(KEY, stub(200, JSON.stringify(b)));
		assert.equal(r.stopReason, "error", JSON.stringify(b));
		assert.equal(r.errorMessage, "HTTP 200: no image data in response", JSON.stringify(b));
		assert.deepEqual(r.output, []);
	}
});

await test("Odd usage and format fields never break a good image", async () => {
	const r = await gen(KEY, stub(200, { data: [null, { b64_json: PNG }], output_format: "../evil type", usage: { input_tokens: "9", output_tokens: -1, total_tokens: 5 } }));
	assert.equal(r.stopReason, "stop");
	assert.deepEqual(r.output, [{ type: "image", data: PNG, mimeType: "image/png" }]);
	assert.deepEqual([r.usage?.input, r.usage?.output, r.usage?.totalTokens], [0, 0, 5]);
});

await test("A 200 that is not JSON is an error with the status and no body text", async () => {
	const r = await gen(KEY, stub(200, `<html>${KEY}</html>`));
	assert.equal(r.errorMessage, "HTTP 200: response is not JSON");
});

await test("An unreadable body is an error with the status", async () => {
	const broken = (async () => {
		const stream = new ReadableStream({ pull(c) { c.error(new Error(`boom ${KEY}`)); } });
		return new Response(stream, { status: 200 });
	}) as typeof fetch;
	const r = await gen(KEY, broken);
	assert.equal(r.stopReason, "error");
	assert.equal(r.errorMessage, "HTTP 200: response unreadable");
});

await test("A network failure is a fixed error result, not an exception or its text", async () => {
	const failing = (async () => {
		throw new TypeError(`fetch failed (Bearer ${KEY})`);
	}) as typeof fetch;
	const r = await gen(KEY, failing);
	assert.equal(r.stopReason, "error");
	assert.equal(r.errorMessage, "Request failed");
});

await test("A malformed key (lone surrogate) gives a fulfilled error result", async () => {
	const bad = `sk-\ud800-0123456789`;
	// A stub that rejects the invalid header the way fetch would.
	const strict = (async (_u: string | URL, init?: RequestInit) => {
		new Headers(init?.headers as Record<string, string>);
		return new Response(JSON.stringify(ok()), { status: 200 });
	}) as typeof fetch;
	const results = await Promise.allSettled([
		gen(bad, strict),
		gen(bad, stub(401, { error: { type: "auth_error", message: `bad ${bad}` } })),
		gen(bad, (async () => { throw new URIError("URI malformed"); }) as typeof fetch),
		generateImages(model, { input: [{ type: "text", text: "x" }] }, { apiKey: bad }),
	]);
	for (const [i, s] of results.entries()) {
		assert.equal(s.status, "fulfilled", `case ${i}`);
		if (s.status !== "fulfilled") continue;
		assert.equal(s.value.stopReason, "error", `case ${i}`);
		assert.equal(s.value.errorMessage?.includes("0123456789"), false);
	}
	const real = results[3];
	assert.equal(real?.status === "fulfilled" && real.value.errorMessage, "Request failed", "real fetch rejects the header");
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
