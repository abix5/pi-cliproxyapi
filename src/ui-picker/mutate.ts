// State mutations + read helpers shared by the picker UI.
// Nothing in this module touches the rendering layer.

import type { Api } from "@earendil-works/pi-ai";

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
import { buildCatalog } from "./catalog.ts";
import type { CatalogIndex, ModelEntry, ProviderEntry } from "./types.ts";

/** model id \u2192 custom-provider slug that has claimed it (single owner). */
export function claimedBy(cfg: ProxyConfig): Map<string, string> {
	const m = new Map<string, string>();
	for (const [slug, p] of Object.entries(cfg.customProviders)) {
		for (const mm of p.models) m.set(mm.id, slug);
	}
	return m;
}

export function assignedIdsFor(
	cfg: ProxyConfig,
	prov: ProviderEntry,
): string[] {
	if (prov.kind === "builtin") {
		return [...(cfg.builtinProviders[prov.name]?.models ?? [])];
	}
	return cfg.customProviders[prov.name]?.models.map((m) => m.id) ?? [];
}

export function poolFor(
	cfg: ProxyConfig,
	prov: ProviderEntry,
	catalog: CatalogIndex,
): string[] {
	if (prov.kind === "builtin") {
		const ids = catalog.builtinModelIds.get(prov.name) ?? [];
		const assigned = new Set(assignedIdsFor(cfg, prov));
		return ids.filter((id) => !assigned.has(id));
	}
	const claim = claimedBy(cfg);
	const assigned = new Set(assignedIdsFor(cfg, prov));
	return catalog.customPoolIds.filter((id) => {
		if (assigned.has(id)) return false;
		const owner = claim.get(id);
		return owner === undefined || owner === prov.name;
	});
}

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
	// custom \u2014 exclusive: remove from any other custom group first.
	for (const [slug, p] of Object.entries(cfg.customProviders)) {
		if (slug === prov.name) continue;
		const i = p.models.findIndex((mm) => mm.id === model.id);
		if (i >= 0) p.models.splice(i, 1);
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

export function apiCompatible(provApi: Api, modelApi: Api): boolean {
	if (provApi === modelApi) return true;
	// openai-completions and openai-responses are siblings \u2014 most models work
	// with both, so don't warn when they differ.
	const openaiFamily: Api[] = ["openai-completions", "openai-responses"];
	if (openaiFamily.includes(provApi) && openaiFamily.includes(modelApi))
		return true;
	return false;
}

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

/**
 * Single source of truth for pool ordering: the grouped order flattened. The
 * picker MUST index navigation + activation through this so the visually
 * highlighted row always maps to the model that gets toggled. (Rendering
 * iterates the same `groupPoolByOwnedBy` groups, so indices line up exactly.)
 */
export function poolDisplayOrder(
	cfg: ProxyConfig,
	prov: ProviderEntry,
	catalog: CatalogIndex,
	filter = "",
): string[] {
	const ids = filterModelIds(poolFor(cfg, prov, catalog), catalog, filter);
	return groupPoolByOwnedBy(ids, catalog).flatMap((g) => g.ids);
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

/**
 * Flip one model of the draft with the smallest change (models-view spec,
 * "One key flips a model on or off"). Patterns the user wrote are never
 * rewritten; only exact-id `exclude` entries are added or removed.
 * A pinned model the proxy no longer serves has nothing to turn on; flipping
 * it drops the stale pin.
 */
export function flipModel(
	cfg: ProxyConfig,
	prov: ProviderEntry,
	row: SelectionRow,
	discovery: Discovery,
): void {
	const isOn = () =>
		providerRows(cfg, prov, discovery).find((r) => r.id === row.id)?.on === true;
	const pin = () => attachModel(cfg, prov, modelEntryFor(row.id, discovery));

	if (row.on) {
		if (row.reason === "pinned") detachModel(cfg, prov, row.id);
		if (isOn()) {
			const entry = filterEntry(cfg, prov);
			if (entry && !entry.exclude?.includes(row.id))
				entry.exclude = [...(entry.exclude ?? []), row.id];
		}
		return;
	}
	if (row.reason === "not-on-proxy") {
		detachModel(cfg, prov, row.id);
		return;
	}
	if (row.reason === "exclude" && row.by === row.id) {
		const entry = filterEntry(cfg, prov);
		if (entry?.exclude) entry.exclude = entry.exclude.filter((p) => p !== row.id);
		if (prov.kind === "builtin" && entry) (entry as { enabled: boolean }).enabled = true;
		if (isOn()) return;
	}
	// none, wildcard exclude, other group, api mismatch, disabled provider.
	pin();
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
