// Image-generation models served by the proxy: chat/image classification and
// the Pi image adapter for the proxy's OpenAI-compatible images endpoints.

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

/** `aspectRatio` "w:h" → one of the three sizes OpenAI image models accept. */
export function sizeFromAspect(aspect?: string): string {
	if (!aspect) return "auto";
	const [w, h] = aspect.split(":").map(Number);
	if (!w || !h || !Number.isFinite(w) || !Number.isFinite(h)) return "auto";
	if (w === h) return "1024x1024";
	return w > h ? "1536x1024" : "1024x1536";
}

/** Pi's 1K/2K/4K resolution hint maps onto OpenAI's quality knob. */
export function qualityFromSize(size?: string): string | undefined {
	return ({ "1K": "low", "2K": "medium", "4K": "high" } as Record<string, string>)[size ?? ""];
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
	return doFetch(`${base}/images/edits`, { method: "POST", headers: auth, body: form, signal: options?.signal });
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
	const fail = (message: string): ImagesResult => {
		result.output = [];
		result.stopReason = "error";
		result.errorMessage = apiKey ? message.split(apiKey).join("***") : message;
		return result;
	};
	if (!apiKey) return fail("No proxy API key: check proxy.apiKey in the pi-cliproxyapi config");
	try {
		const res = await sendImagesRequest(model, context, apiKey, options);
		const text = await res.text();
		if (!res.ok) return fail(`HTTP ${res.status}${text ? `: ${text.slice(0, 500)}` : ""}`);
		readImagesBody(JSON.parse(text) as ImagesResponseBody, result);
		if (!result.output.some((b) => b.type === "image")) {
			return fail(`No image data in response: ${text.slice(0, 500)}`);
		}
		return result;
	} catch (err) {
		if (options?.signal?.aborted || (err as Error)?.name === "AbortError") {
			result.stopReason = "aborted";
			result.errorMessage = "Request aborted";
			return result;
		}
		return fail((err as Error)?.message ?? String(err));
	}
}
