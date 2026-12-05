// Image-generation models served by the proxy: chat/image classification and
// the Pi image adapter for the proxy's OpenAI-compatible images endpoints.

import type { Discovery, DiscoveryModelEntry } from "./fetch-models.ts";

export type ModelKind = "chat" | "image";

function asKind(v: unknown): ModelKind | undefined {
	return v === "chat" || v === "image" ? v : undefined;
}

const IMAGE_PREFIXES = ["gpt-image", "dall-e", "imagen"];

/**
 * Classify a served model id. The first applicable source decides: the
 * bridge catalogue's type field, then `overrides[id].type`, then the id rule.
 * Unknown values in either field are ignored.
 */
export function classifyModel(id: string, bridgeType?: unknown, overrideType?: unknown): ModelKind {
	const decided = asKind(bridgeType) ?? asKind(overrideType);
	if (decided) return decided;
	const lower = id.toLowerCase();
	if (IMAGE_PREFIXES.some((p) => lower.startsWith(p))) return "image";
	return lower.split("-").includes("image") ? "image" : "chat";
}

export interface ProviderRef {
	kind: "builtin" | "custom";
	name: string;
}

/**
 * The catalogue entry describing a model of a provider: the provider's own
 * entry (its built-in list, or the custom pool for a custom group), else the
 * entry the proxy serves it under, e.g. an explicit custom-group id that only
 * a built-in provider lists. Apply, the alias resolver and the hub all use it.
 */
export function catalogueEntry(d: Discovery, p: ProviderRef, id: string): DiscoveryModelEntry | undefined {
	const own =
		p.kind === "custom"
			? d.customPool.find((m) => m.id === id)
			: d.builtinProviders.find((b) => b.name === p.name)?.models.find((m) => m.id === id);
	if (own) return own;
	for (const b of d.builtinProviders) {
		const served = b.models.find((m) => m.id === id);
		if (served) return served;
	}
	return d.customPool.find((m) => m.id === id);
}

/** classifyModel with the catalogue type from catalogueEntry and the config override. */
export function classifyServed(
	d: Discovery,
	p: ProviderRef,
	id: string,
	overrides: Readonly<Record<string, { type?: unknown } | undefined>> | undefined,
): ModelKind {
	return classifyModel(id, catalogueEntry(d, p, id)?.type, overrides?.[id]?.type);
}

// ---------------------------------------------------------------- image adapter
// Structural copies of the pi-ai image types (pi-ai >= 1.x). The lockfile's
// pi packages predate the image API, so they are mirrored here.

/** Image API id registered under each provider's `images`. */
export const IMAGE_API = "pi-cliproxyapi-openai-images";

type ImageBlock = { type: "image"; data: string; mimeType: string };
type TextBlock = { type: "text"; text: string };

export interface ImageModelRef {
	id: string;
	provider: string;
	api: string;
	baseUrl: string;
	headers?: Record<string, string>;
}

export interface ImagesContext {
	input: Array<TextBlock | ImageBlock>;
}

export interface ImagesOptions {
	signal?: AbortSignal;
	apiKey?: string;
	fetch?: typeof fetch;
	aspectRatio?: string;
	size?: string;
}

export interface ImagesUsage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	totalTokens: number;
	cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
}

export interface ImagesResult {
	api: string;
	provider: string;
	model: string;
	output: Array<TextBlock | ImageBlock>;
	usage?: ImagesUsage;
	stopReason: "stop" | "error" | "aborted";
	errorMessage?: string;
	timestamp: number;
}

/**
 * `aspectRatio` "w:h" → one of the three sizes OpenAI image models accept.
 * Anything but exactly two positive finite numbers gives `auto`.
 */
export function sizeFromAspect(aspect?: string): string {
	const parts = typeof aspect === "string" ? aspect.split(":") : [];
	if (parts.length !== 2) return "auto";
	const [w, h] = parts.map((x) => (x.trim() === "" ? Number.NaN : Number(x))) as [number, number];
	if (!(Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0)) return "auto";
	if (w === h) return "1024x1024";
	return w > h ? "1536x1024" : "1024x1536";
}

/** Pi's 1K/2K/4K resolution hint maps onto OpenAI's quality knob. */
export function qualityFromSize(size?: string): string | undefined {
	switch (size) {
		case "1K":
			return "low";
		case "2K":
			return "medium";
		case "4K":
			return "high";
		default:
			return undefined;
	}
}

/** Most characters of a response body an error message quotes. */
const BODY_PREVIEW = 500;
/** Shortest run of key characters that is masked wherever it appears. */
const KEY_FRAGMENT = 8;

/** Forms the key can take in a body or an exception text: raw, JSON-escaped, URL-encoded. */
function keyForms(key: string): string[] {
	const json = JSON.stringify(key).slice(1, -1);
	const forms = new Set([key, json, json.replace(/\//g, "\\/"), encodeURIComponent(key)]);
	return [...forms].filter(Boolean).sort((a, b) => b.length - a.length);
}

/** Mask every run of 8+ consecutive key characters, e.g. a truncated echo of the key. */
function maskFragments(text: string, key: string): string {
	if (key.length < KEY_FRAGMENT) return text;
	const covered = new Uint8Array(text.length);
	for (let i = 0; i + KEY_FRAGMENT <= key.length; i++) {
		const frag = key.slice(i, i + KEY_FRAGMENT);
		for (let at = text.indexOf(frag); at >= 0; at = text.indexOf(frag, at + 1))
			covered.fill(1, at, at + KEY_FRAGMENT);
	}
	let out = "";
	for (let i = 0; i < text.length; i++) {
		if (!covered[i]) out += text[i];
		else if (!covered[i - 1]) out += "***";
	}
	return out;
}

/**
 * Quote at most `limit` characters of `text` with no part of the key in it.
 * The whole text is redacted before it is clipped, so a key that crosses the
 * clip boundary cannot leave its prefix behind.
 */
export function redactKey(text: string, key: string, limit = BODY_PREVIEW): string {
	if (!key) return text.slice(0, limit);
	let out = text;
	for (const form of keyForms(key)) out = out.split(form).join("***");
	// A fragment that crosses the clip boundary starts before limit + key length.
	return maskFragments(out.slice(0, limit + key.length), key).slice(0, limit);
}

function mimeFromFormat(format: unknown): string {
	if (typeof format !== "string" || !format) return "image/png";
	return `image/${format === "jpg" ? "jpeg" : format}`;
}

/** One POST: JSON to /images/generations, or multipart to /images/edits when there are reference images. */
function sendImagesRequest(
	model: ImageModelRef,
	context: ImagesContext,
	apiKey: string,
	options: ImagesOptions | undefined,
): Promise<Response> {
	const prompt = context.input
		.filter((b): b is TextBlock => b.type === "text")
		.map((b) => b.text)
		.join("\n");
	const refs = context.input.filter((b): b is ImageBlock => b.type === "image");
	const size = sizeFromAspect(options?.aspectRatio);
	const quality = qualityFromSize(options?.size);
	const doFetch = options?.fetch ?? fetch;
	const base = model.baseUrl.replace(/\/+$/, "");
	const auth = { ...model.headers, Authorization: `Bearer ${apiKey}` };
	if (refs.length === 0) {
		const body: Record<string, unknown> = { model: model.id, prompt, n: 1, size };
		if (quality) body.quality = quality;
		return doFetch(`${base}/images/generations`, {
			method: "POST",
			headers: { ...auth, "Content-Type": "application/json" },
			body: JSON.stringify(body),
			signal: options?.signal,
			redirect: "manual",
		});
	}
	const form = new FormData();
	form.append("model", model.id);
	form.append("prompt", prompt);
	form.append("size", size);
	if (quality) form.append("quality", quality);
	refs.forEach((img, i) => {
		const ext = (img.mimeType.split("/")[1] ?? "png").replace("jpeg", "jpg");
		const bytes = Buffer.from(img.data, "base64");
		form.append("image[]", new Blob([bytes], { type: img.mimeType }), `ref-${i}.${ext}`);
	});
	return doFetch(`${base}/images/edits`, {
		method: "POST",
		headers: auth,
		body: form,
		signal: options?.signal,
		redirect: "manual",
	});
}

interface ImagesResponseBody {
	data?: Array<{ b64_json?: string; revised_prompt?: string }>;
	output_format?: string;
	usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number };
}

/** Fill output blocks and usage from a successful response body. */
function readImagesBody(body: ImagesResponseBody, result: ImagesResult): void {
	const mimeType = mimeFromFormat(body.output_format);
	for (const d of body.data ?? []) {
		if (d.b64_json) result.output.push({ type: "image", data: d.b64_json, mimeType });
		if (d.revised_prompt) result.output.push({ type: "text", text: d.revised_prompt });
	}
	if (!body.usage) return;
	const input = body.usage.input_tokens ?? 0;
	const output = body.usage.output_tokens ?? 0;
	result.usage = {
		input,
		output,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: body.usage.total_tokens ?? input + output,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

/** Generate or edit images through the proxy. Failures are results, never exceptions. */
export async function generateImages(
	model: ImageModelRef,
	context: ImagesContext,
	options?: ImagesOptions,
): Promise<ImagesResult> {
	const result: ImagesResult = {
		api: model.api,
		provider: model.provider,
		model: model.id,
		output: [],
		stopReason: "stop",
		timestamp: Date.now(),
	};
	const apiKey = options?.apiKey ?? "";
	/** `message` is fixed text; `quoted` is untrusted and gets redacted and clipped. */
	const fail = (message: string, quoted = ""): ImagesResult => {
		const preview = redactKey(quoted, apiKey);
		result.output = [];
		result.usage = undefined;
		result.stopReason = "error";
		result.errorMessage = preview ? `${message}: ${preview}` : message;
		return result;
	};
	if (!apiKey) return fail("No proxy API key: check proxy.apiKey in the pi-cliproxyapi config");
	try {
		const res = await sendImagesRequest(model, context, apiKey, options);
		if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
			await res.body?.cancel().catch(() => {});
			return fail(`HTTP ${res.status}: redirect not followed`);
		}
		const text = await res.text();
		if (!res.ok) return fail(`HTTP ${res.status}`, text);
		let body: ImagesResponseBody;
		try {
			body = JSON.parse(text) as ImagesResponseBody;
		} catch {
			return fail(`HTTP ${res.status}: response is not JSON`, text);
		}
		readImagesBody(body ?? {}, result);
		if (!result.output.some((b) => b.type === "image")) {
			return fail(`HTTP ${res.status}: no image data in response`, text);
		}
		return result;
	} catch (err) {
		if (options?.signal?.aborted || (err as Error)?.name === "AbortError") {
			result.stopReason = "aborted";
			result.errorMessage = "Request aborted";
			return result;
		}
		return fail("Request failed", (err as Error)?.message ?? String(err));
	}
}
