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

/** The only upstream strings an error message may carry: short ASCII diagnostic codes. */
const SAFE_CODE = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * `error.type` / `error.code` of a JSON error body, kept only when they are
 * short ASCII codes that contain no part of the key. Nothing else of the body
 * is ever shown.
 */
function errorCodes(text: string, key: string): string {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return "";
	}
	const err = isObject(parsed) ? parsed.error : undefined;
	if (!isObject(err)) return "";
	const parts: string[] = [];
	for (const field of ["type", "code"] as const) {
		const v = err[field];
		if (typeof v !== "string" || !SAFE_CODE.test(v)) continue;
		if (key && (v.includes(key) || (v.length >= 8 && key.includes(v)))) continue;
		parts.push(`${field}=${v}`);
	}
	return parts.join(" ");
}

function isObject(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

function mimeFromFormat(format: unknown): string {
	if (typeof format !== "string" || !/^[a-z0-9.+-]{1,16}$/.test(format)) return "image/png";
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

const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

/** Fill output blocks and usage from a parsed body of any shape; unknown parts are skipped. */
function readImagesBody(body: unknown, result: ImagesResult): void {
	if (!isObject(body)) return;
	const mimeType = mimeFromFormat(body.output_format);
	for (const d of Array.isArray(body.data) ? body.data : []) {
		if (!isObject(d)) continue;
		if (typeof d.b64_json === "string" && d.b64_json) result.output.push({ type: "image", data: d.b64_json, mimeType });
		if (typeof d.revised_prompt === "string" && d.revised_prompt) result.output.push({ type: "text", text: d.revised_prompt });
	}
	if (!isObject(body.usage)) return;
	const input = count(body.usage.input_tokens);
	const output = count(body.usage.output_tokens);
	result.usage = {
		input,
		output,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: count(body.usage.total_tokens) || input + output,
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
	// Messages are fixed text: no upstream body or exception text is copied in,
	// so no spelling of the key can reach the result.
	const fail = (message: string): ImagesResult => {
		result.output = [];
		result.usage = undefined;
		result.stopReason = "error";
		result.errorMessage = message;
		return result;
	};
	const aborted = (): ImagesResult => {
		result.output = [];
		result.usage = undefined;
		result.stopReason = "aborted";
		result.errorMessage = "Request aborted";
		return result;
	};
	const isAbort = (err: unknown) => options?.signal?.aborted || (err as Error)?.name === "AbortError";
	if (!apiKey) return fail("No proxy API key: check proxy.apiKey in the pi-cliproxyapi config");
	let res: Response;
	try {
		res = await sendImagesRequest(model, context, apiKey, options);
	} catch (err) {
		return isAbort(err) ? aborted() : fail("Request failed");
	}
	const status = `HTTP ${res.status}`;
	if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
		await res.body?.cancel().catch(() => {});
		return fail(`${status}: redirect not followed`);
	}
	let text: string;
	try {
		text = await res.text();
	} catch (err) {
		return isAbort(err) ? aborted() : fail(`${status}: response unreadable`);
	}
	if (!res.ok) {
		const codes = errorCodes(text, apiKey);
		return fail(codes ? `${status}: ${codes}` : status);
	}
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		return fail(`${status}: response is not JSON`);
	}
	readImagesBody(body, result);
	if (!result.output.some((b) => b.type === "image")) return fail(`${status}: no image data in response`);
	return result;
}
