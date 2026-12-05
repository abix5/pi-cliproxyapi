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
