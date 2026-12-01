// Local rule edits for the Models view.
import type { ModelFilterConfig, ProxyConfig } from "../config.ts";
import { MAX_PATTERN_LENGTH } from "../model-filter.ts";
import type { CatalogIndex, ProviderEntry } from "./types.ts";

export { apiCompatible } from "../apis.ts";

/** Group pool model ids by `ownedBy` (fallback: `origin`, then "misc"). */
export function groupPoolByOwnedBy(
	ids: string[],
	catalog: CatalogIndex,
): Array<{ label: string; ids: string[] }> {
	const groups = new Map<string, string[]>();
	for (const id of ids) {
		const m = catalog.byId.get(id);
		const key = m?.ownedBy || m?.origin || "misc";
		const arr = groups.get(key) ?? [];
		arr.push(id);
		groups.set(key, arr);
	}
	return Array.from(groups.entries())
		.sort((a, b) => a[0].localeCompare(b[0]))
		.map(([label, arr]) => ({ label, ids: arr }));
}

function filterEntry(
	cfg: ProxyConfig,
	prov: Pick<ProviderEntry, "kind" | "name">,
): ModelFilterConfig | undefined {
	return prov.kind === "builtin"
		? cfg.builtinProviders[prov.name]
		: cfg.customProviders[prov.name];
}

export type PatternKind = "include" | "exclude";

export type PatternResult =
	| { kind: "added" | "edited" | "deleted" }
	| { kind: "unchanged" | "cancelled" }
	| { kind: "rejected"; message: string };

function checkPattern(text: string): PatternResult | string {
	const pattern = text.trim();
	if (!pattern) return { kind: "cancelled" };
	if (pattern.length > MAX_PATTERN_LENGTH)
		return {
			kind: "rejected",
			message: `pattern longer than ${MAX_PATTERN_LENGTH} characters`,
		};
	return pattern;
}

function ensureEntry(
	cfg: ProxyConfig,
	prov: ProviderEntry,
): ModelFilterConfig {
	if (prov.kind === "builtin") {
		cfg.builtinProviders[prov.name] ??= { enabled: true, models: [] };
		return cfg.builtinProviders[prov.name]!;
	}
	cfg.customProviders[prov.name] ??= { api: prov.api, models: [] };
	return cfg.customProviders[prov.name]!;
}

/**
 * Add an include / exclude pattern. Empty text cancels, a pattern the list
 * already holds leaves it unchanged, one over MAX_PATTERN_LENGTH is rejected.
 * An explicitly disabled provider remains disabled.
 */
export function addPattern(
	cfg: ProxyConfig,
	prov: ProviderEntry,
	kind: PatternKind,
	text: string,
): PatternResult {
	const checked = checkPattern(text);
	if (typeof checked !== "string") return checked;
	const entry = ensureEntry(cfg, prov);
	const list = entry[kind] ?? [];
	if (list.includes(checked)) return { kind: "unchanged" };
	entry[kind] = [...list, checked];
	return { kind: "added" };
}

/** Replace the pattern at `index`; same rules as addPattern. */
export function editPattern(
	cfg: ProxyConfig,
	prov: ProviderEntry,
	kind: PatternKind,
	index: number,
	text: string,
): PatternResult {
	const checked = checkPattern(text);
	if (typeof checked !== "string") return checked;
	const entry = ensureEntry(cfg, prov);
	const list = entry[kind] ?? [];
	if (index < 0 || index >= list.length) return { kind: "unchanged" };
	if (list.includes(checked)) return { kind: "unchanged" };
	entry[kind] = list.map((p, i) => (i === index ? checked : p));
	return { kind: "edited" };
}

/** Remove the pattern at `index`. */
export function deletePattern(
	cfg: ProxyConfig,
	prov: ProviderEntry,
	kind: PatternKind,
	index: number,
): PatternResult {
	const entry = filterEntry(cfg, prov);
	const list = entry?.[kind] ?? [];
	if (!entry || index < 0 || index >= list.length) return { kind: "unchanged" };
	entry[kind] = list.filter((_, i) => i !== index);
	return { kind: "deleted" };
}
