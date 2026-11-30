// State mutations + read helpers shared by the picker UI.
// Nothing in this module touches the rendering layer.


import type {
	CustomProviderModelConfig,
	ModelFilterConfig,
	ProxyConfig,
} from "../config.ts";
import type { Discovery } from "../fetch-models.ts";
import {
	MAX_PATTERN_LENGTH,
	resolveSelection,
	type SelectionRow,
} from "../model-filter.ts";
import { previewBindings } from "../alias-history.ts";
import { buildCatalog } from "./catalog.ts";
import type { CatalogIndex, ModelEntry, ProviderEntry } from "./types.ts";

function toEntry(m: ModelEntry): CustomProviderModelConfig {
	return {
		id: m.id,
		name: m.name,
		contextWindow: m.contextWindow,
		maxTokens: m.maxTokens,
		reasoning: m.reasoning,
		cost: m.cost,
	};
}

export function attachModel(
	cfg: ProxyConfig,
	prov: ProviderEntry,
	model: ModelEntry,
): void {
	if (prov.kind === "builtin") {
		const cur = cfg.builtinProviders[prov.name] ?? {
			enabled: true,
			models: [],
		};
		const { enabled: _enabled, apiOverride, models, ...rest } = cur;
		const set = new Set(models);
		set.add(model.id);
		// Same three leading keys as before; everything else on the entry
		// (include / exclude patterns, unknown keys) is carried over.
		cfg.builtinProviders[prov.name] = {
			enabled: true,
			apiOverride: apiOverride ?? null,
			models: Array.from(set).sort(),
			...rest,
		};
		return;
	}
	// custom \u2014 exclusive: remove from any other custom group first, every
	// occurrence (a legacy file may list an id twice in one group).
	for (const [slug, p] of Object.entries(cfg.customProviders)) {
		if (slug === prov.name) continue;
		if (p.models.some((mm) => mm.id === model.id))
			p.models = p.models.filter((mm) => mm.id !== model.id);
	}
	const cur = cfg.customProviders[prov.name] ?? { api: prov.api, models: [] };
	if (!cur.models.some((mm) => mm.id === model.id)) {
		cur.models.push(toEntry(model));
	}
	cfg.customProviders[prov.name] = cur;
}

export function detachModel(
	cfg: ProxyConfig,
	prov: ProviderEntry,
	modelId: string,
): void {
	if (prov.kind === "builtin") {
		const cur = cfg.builtinProviders[prov.name];
		if (!cur) return;
		cur.models = cur.models.filter((id) => id !== modelId);
		// Patterns can still select models, so an include keeps it enabled.
		cur.enabled = cur.models.length > 0 || (cur.include?.length ?? 0) > 0;
		return;
	}
	const cur = cfg.customProviders[prov.name];
	if (!cur) return;
	cur.models = cur.models.filter((mm) => mm.id !== modelId);
}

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

/**
 * Substring filter over model id + display name (case-insensitive). Empty
 * query returns the input untouched. Used by the pool filter box.
 */
export function filterModelIds(
	ids: string[],
	catalog: CatalogIndex,
	query: string,
): string[] {
	const q = query.trim().toLowerCase();
	if (!q) return ids;
	return ids.filter((id) => {
		if (id.toLowerCase().includes(q)) return true;
		const name = catalog.byId.get(id)?.name;
		return name ? name.toLowerCase().includes(q) : false;
	});
}

// --------------------------------------------------------------------------- filters

/** The rows the resolver returns for one provider of the draft. */
export function providerRows(
	cfg: ProxyConfig,
	prov: Pick<ProviderEntry, "kind" | "name">,
	discovery: Discovery,
): SelectionRow[] {
	const sel = resolveSelection(cfg, discovery);
	return (prov.kind === "builtin" ? sel.builtin : sel.custom).get(prov.name) ?? [];
}

function filterEntry(
	cfg: ProxyConfig,
	prov: Pick<ProviderEntry, "kind" | "name">,
): ModelFilterConfig | undefined {
	return prov.kind === "builtin"
		? cfg.builtinProviders[prov.name]
		: cfg.customProviders[prov.name];
}

function modelEntryFor(id: string, discovery: Discovery): ModelEntry {
	return (
		buildCatalog(discovery).byId.get(id) ?? {
			id,
			name: id,
			suggestedApi: "openai-completions",
			reasoning: false,
			contextWindow: 0,
			maxTokens: 0,
		}
	);
}

export type FlipResult = { kind: "flipped" } | { kind: "refused"; message: string };

/** Shown in the hub status line when a flip is refused. */
export const UNNAMEABLE_ID_HINT = "no pattern can name this id · disable the provider or unpin it";

/** Shown when a model of a provider whose API cannot be registered is activated. */
export const UNSUPPORTED_API_HINT = "unsupported API · nothing here can be registered";

/**
 * True when `id` written into `exclude` would match exactly that id after a
 * save and reload: no `*`, within the length limit, and no leading or
 * trailing whitespace (patterns are trimmed on load).
 */
export function nameableById(id: string): boolean {
	return !id.includes("*") && id.length <= MAX_PATTERN_LENGTH && id === id.trim();
}

/**
 * Flip one model of the draft with the smallest change (models-view spec,
 * "One key flips a model on or off"). Patterns the user wrote are never
 * rewritten; only exact-id `exclude` entries are added or removed.
 * A pinned model the proxy no longer serves has nothing to turn on; flipping
 * it drops the stale pin.
 *
 * An id with `*`, longer than MAX_PATTERN_LENGTH, or with whitespace at
 * either end cannot be written as an exact `exclude` entry (no escape in the
 * grammar; long patterns are dropped, patterns are trimmed). Turning such a model off when that would need an exclude is
 * refused and the draft is left unchanged (owner decision 2026-11-30).
 *
 * A provider whose API cannot be registered turns nothing on, so activating
 * one of its rows is refused before the draft is touched: pinning there
 * would only take the model from a group where it works.
 */
export function flipModel(
	cfg: ProxyConfig,
	prov: ProviderEntry,
	row: SelectionRow,
	discovery: Discovery,
): FlipResult {
	const isOn = (draft: ProxyConfig = cfg) =>
		providerRows(draft, prov, discovery).find((r) => r.id === row.id)?.on === true;
	const pin = () => attachModel(cfg, prov, modelEntryFor(row.id, discovery));

	const unpin = (draft: ProxyConfig) => {
		detachModel(draft, prov, row.id);
		// Removing the last manual choice must not disable aliases or retained sessions.
		if (prov.kind === "builtin" && (draft.aliases?.some(a => a.provider === prov.name) ||
			previewBindings(discovery, draft).some(k => k.provider === prov.name)))
			draft.builtinProviders[prov.name]!.enabled = true;
	};

	if (row.reason === "unsupported-api")
		return { kind: "refused", message: UNSUPPORTED_API_HINT };

	if (row.on) {
		if (!nameableById(row.id)) {
			const trial = structuredClone(cfg);
			if (row.reason === "pinned") unpin(trial);
			if (isOn(trial)) return { kind: "refused", message: UNNAMEABLE_ID_HINT };
		}
		if (row.reason === "pinned") unpin(cfg);
		if (isOn()) {
			const entry = ensureEntry(cfg, prov);
			if (prov.kind === "builtin") cfg.builtinProviders[prov.name]!.enabled = true;
			if (!entry.exclude?.includes(row.id))
				entry.exclude = [...(entry.exclude ?? []), row.id];
		}
		return { kind: "flipped" };
	}
	if (row.reason === "not-on-proxy") {
		detachModel(cfg, prov, row.id);
		return { kind: "flipped" };
	}
	if (row.reason === "exclude" && row.by === row.id) {
		const entry = filterEntry(cfg, prov);
		if (entry?.exclude) entry.exclude = entry.exclude.filter((p) => p !== row.id);
		if (prov.kind === "builtin" && entry) (entry as { enabled: boolean }).enabled = true;
		if (isOn()) return { kind: "flipped" };
	}
	// none, wildcard exclude, other group, api mismatch, disabled provider.
	pin();
	return { kind: "flipped" };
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
		cfg.builtinProviders[prov.name] ??= { enabled: false, models: [] };
		return cfg.builtinProviders[prov.name]!;
	}
	cfg.customProviders[prov.name] ??= { api: prov.api, models: [] };
	return cfg.customProviders[prov.name]!;
}

/**
 * Add an include / exclude pattern. Empty text cancels, a pattern the list
 * already holds leaves it unchanged, one over MAX_PATTERN_LENGTH is rejected.
 * An include on a built-in provider enables it.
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
	if (kind === "include" && prov.kind === "builtin")
		cfg.builtinProviders[prov.name]!.enabled = true;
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
	if (kind === "include" && prov.kind === "builtin")
		cfg.builtinProviders[prov.name]!.enabled = true;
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
