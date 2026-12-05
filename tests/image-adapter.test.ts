// generateImages against a stubbed options.fetch: routing, option mapping,
// result blocks, and error / abort results that never carry the key.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";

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

await test("A response without image data is an error", async () => {
	const r = await generateImages(model, { input: [{ type: "text", text: "x" }] }, { apiKey: KEY, fetch: stub(200, { data: [] }) });
	assert.equal(r.stopReason, "error");
	assert.match(r.errorMessage ?? "", /^No image data/);
	assert.deepEqual(r.output, []);
});

await test("A network failure is an error result, not an exception", async () => {
	const failing = (async () => {
		throw new TypeError(`fetch failed (Bearer ${KEY})`);
	}) as typeof fetch;
	const r = await generateImages(model, { input: [{ type: "text", text: "x" }] }, { apiKey: KEY, fetch: failing });
	assert.equal(r.stopReason, "error");
	assert.match(r.errorMessage ?? "", /fetch failed/);
	assert.equal(r.errorMessage?.includes(KEY), false);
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

done("image-adapter.test.ts");
