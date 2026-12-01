// Per-provider model filters: the glob matcher and pattern normalisation.
//
// Grammar: a pattern matches the WHOLE model id; `*` matches any run of
// characters (including an empty run and `/`, `:`, `.`, `-`); every other
// character matches only itself, case-sensitively. There is no other wildcard,
// no negation and no regular-expression syntax.
//
// Matching never builds a RegExp from a pattern: patterns come from the user
// config and the catalogue, and a regexp with several stars backtracks
// polynomially on Pi's event loop. The two-pointer walk below remembers the
// last `*` and retries from there, which is bounded by
// pattern length × id length.

import type { Api } from "@earendil-works/pi-ai";
import { getModels } from "@earendil-works/pi-ai";

import { previewBindings } from "./alias-history.ts";
import { addLocalSelections, type AliasResolution, type RetainedModel } from "./local-alias-selection.ts";
import { autoAllowedModels } from "./aliases.ts";
import { manualMark, type ModelFilterConfig, type ManualMark, type ProxyConfig } from "./config.ts";
import type { Discovery } from "./fetch-models.ts";
import { log } from "./log.ts";
import { ALLOWED_APIS, apiCompatible } from "./apis.ts";

/** Longest pattern accepted; longer entries are dropped on load and never match. */
export const MAX_PATTERN_LENGTH = 128;
/** Longest model id a pattern can match (same limit as the alias family matcher). */
export const MAX_MATCH_ID_LENGTH = 256;

/**
 * Steps taken by the most recent `globMatch` call. Exported so tests can
 * assert the complexity bound; not meant for production use.
 */
export const globMatchStats = { steps: 0 };

/** Whole-id glob match with `*` as the only wildcard. */
export function globMatch(pattern: string, id: string): boolean {
	globMatchStats.steps = 0;
	if (pattern.length > MAX_PATTERN_LENGTH) return false;
	if (id.length > MAX_MATCH_ID_LENGTH) return false;

	const pl = pattern.length;
	const il = id.length;
	let p = 0;
	let i = 0;
	let star = -1; // index of the last `*` seen in the pattern
	let mark = 0; // id position that `*` was last asked to start after
	let steps = 0;

	while (i < il) {
		steps++;
		if (p < pl && pattern[p] === "*") {
			star = p++;
			mark = i;
		} else if (p < pl && pattern[p] === id[i]) {
			p++;
			i++;
		} else if (star >= 0) {
			// Let the last `*` swallow one more character and retry.
			p = star + 1;
			i = ++mark;
		} else {
			globMatchStats.steps = steps;
			return false;
		}
	}
	while (p < pl && pattern[p] === "*") {
		steps++;
		p++;
	}
	globMatchStats.steps = steps;
	return p === pl;
}

/** Where a pattern list came from, named in warnings. */
export interface PatternListLocation {
	/** Provider name (built-in) or slug (custom group). */
	provider: string;
	/** Config key holding the list: `include` or `exclude`. */
	key: string;
}

function describeEntry(entry: unknown): string {
	try {
		return JSON.stringify(entry) ?? String(entry);
	} catch {
		return String(entry);
	}
}

/**
 * Normalise a raw `include` / `exclude` list: trim, dedupe (first occurrence
 * wins, order kept), and drop non-strings, blanks and entries longer than
 * MAX_PATTERN_LENGTH with one warning each naming provider, key and entry.
 * An absent list yields no patterns and no warning.
 */
export function normalizePatterns(
	raw: unknown,
	where: PatternListLocation,
): string[] {
	if (raw === undefined) return [];
	const label = `${where.provider}: "${where.key}"`;
	if (!Array.isArray(raw)) {
		log.warn(`${label} ignored ${describeEntry(raw)} — expected a list of patterns`);
		return [];
	}
	const out: string[] = [];
	const seen = new Set<string>();
	for (const entry of raw) {
		if (typeof entry !== "string") {
			log.warn(`${label} ignored entry ${describeEntry(entry)} — not a string`);
			continue;
		}
		const pattern = entry.trim();
		if (!pattern) {
			log.warn(`${label} ignored entry ${describeEntry(entry)} — empty pattern`);
			continue;
		}
		if (pattern.length > MAX_PATTERN_LENGTH) {
			log.warn(
				`${label} ignored entry ${describeEntry(entry)} — longer than ${MAX_PATTERN_LENGTH} characters`,
			);
			continue;
		}
		if (seen.has(pattern)) continue;
		seen.add(pattern);
		out.push(pattern);
	}
	return out;
}

// --------------------------------------------------------------------------- selection

/** Why a model is (not) registered under a provider. */
export type SelectionReason =
	/** Listed in the provider's `models`; beats every pattern. */
	| "pinned"
	/** Matched an `include` pattern (`by`) and no `exclude` pattern. */
	| "include"
	/** A version of an alias family the selection already contains. */
	| "family"
	| "alias"
	| "kept"
	/** Would be selected, but an `exclude` pattern (`by`) removes it. */
	| "exclude"
	/** A custom-pool model another custom group (`by`) registers. */
	| "other-group"
	/** A custom-pool model whose API does not fit the group's API. */
	| "api-mismatch"
	/** Listed, but the proxy does not serve it for this provider. */
	| "not-on-proxy"
	/** The provider's API (`by`) cannot be registered, so nothing of it is. */
	| "unsupported-api"
	/** A candidate nothing selects. */
	| "none";

export interface SelectionRow {
	id: string;
	/** Registered by this provider. */
	on: boolean;
	reason: SelectionReason;
	aliases?: string[];
	/** Matching rules superseded by a hand mark, for focused detail. */
	overridden?: { include?: string[]; exclude?: string[] };
	kept?: string | true;
	/** The pattern (include / exclude) or the owning group (other-group). */
	by?: string;
}

/**
 * Rows per provider. Built-in providers and custom groups are kept apart
 * because a custom slug may repeat a built-in name. Within a provider the `on`
 * rows come first, in registration order: explicit ids in config order, then
 * pattern matches in catalogue order, then family versions; the `off` rows
 * follow. A disabled built-in provider gets the rows it would have, all off.
 */
export interface Selection {
	aliases: Map<string,AliasResolution>;
	builtin: Map<string, SelectionRow[]>;
	custom: Map<string, SelectionRow[]>;
	/**
	 * Enabled built-in providers that would register with an API outside the
	 * allowlist: their rows are all off, and registration reports this API.
	 */
	builtinUnsupportedApi: Map<string, Api>;
	/** Custom groups whose `api` is outside the allowlist: rows all off. */
	customUnsupportedApi: Map<string, string>;
}

export interface ResolveOptions {
	kept?: readonly RetainedModel[];
	/**
	 * Ids the pi-ai catalogue knows for a built-in provider. A listed id the
	 * proxy serves is registered when pi-ai knows it or the catalogue lists it
	 * under that provider (0.5.0 semantics). Defaults to pi-ai's getModels.
	 */
	knownIds?: (provider: string) => ReadonlySet<string>;
}

/**
 * Every id the catalogue lists. The single walker: fetch-models re-exports it
 * as discoveryToIdSet (fetch-models already depends on this module through
 * compat.ts, so that direction adds no cycle).
 */
export function catalogueIds(d: Discovery): Set<string> {
	const out = new Set<string>();
	for (const p of d.builtinProviders) for (const m of p.models) out.add(m.id);
	for (const m of d.customPool) out.add(m.id);
	return out;
}

/** pi-ai's catalogue for a built-in provider: id → API. */
function piAiApis(provider: string): ReadonlyMap<string, Api> {
	try {
		return new Map(
			(getModels(provider as never) as Array<{ id: string; api: Api }>).map((m) => [m.id, m.api]),
		);
	} catch {
		return new Map();
	}
}

/**
 * The API a built-in provider registers with, as apply.ts picks it: the
 * override, else the first selected model's pi-ai API, else the proxy
 * fallback by provider name.
 */
function builtinApi(
	name: string,
	override: Api | null | undefined,
	firstOn: string | undefined,
	apis: ReadonlyMap<string, Api>,
): Api | undefined {
	if (override) return override;
	if (firstOn === undefined) return undefined;
	return apis.get(firstOn) ?? (name === "anthropic" ? "anthropic-messages" : "openai-responses");
}

function firstMatch(patterns: readonly string[] | undefined, id: string): string | undefined {
	if (!Array.isArray(patterns)) return undefined;
	for (const p of patterns) if (typeof p === "string" && globMatch(p, id)) return p;
	return undefined;
}

function uniqueIds(ids: Iterable<unknown>): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const id of ids) {
		if (typeof id !== "string" || seen.has(id)) continue;
		seen.add(id);
		out.push(id);
	}
	return out;
}

/**
 * Which models each provider registers, with the precedence
 * hand marks > `exclude` > (`include` ∪ alias winner ∪ kept).
 * Pure apart from reading the static pi-ai catalogue; the same rows feed
 * registration, the hub preview and Diagnostics.
 */
export function resolveSelection(
	cfg: ProxyConfig,
	discovery: Discovery,
	opts: ResolveOptions = {},
): Selection {
	const kept = opts.kept ?? previewBindings(discovery,cfg);
	cfg = withImplicitProviders(cfg, discovery, kept);
	const proxyIds = catalogueIds(discovery);
	const builtinUnsupportedApi = new Map<string, Api>();
	const customUnsupportedApi = new Map<string, string>();
	const selection: Selection = {
		aliases: new Map(),
		builtin: resolveBuiltin(cfg, discovery, proxyIds, opts.knownIds, builtinUnsupportedApi),
		custom: resolveCustom(cfg, discovery, proxyIds, customUnsupportedApi),
		builtinUnsupportedApi,
		customUnsupportedApi,
	};
	addLocalSelections(cfg, discovery, selection, kept);
	for (const [name, rows] of selection.builtin) {
		const first = rows.find(r=>r.on);
		if (!first || !rows.some(r=>r.aliases || r.kept)) continue;
		const api = builtinApi(name,cfg.builtinProviders[name]?.apiOverride,first.id,opts.knownIds ? new Map() : piAiApis(name));
		if (api && !ALLOWED_APIS.has(api)) {
			builtinUnsupportedApi.set(name,api);
			selection.builtin.set(name,unsupportedRows(rows,api));
			for (const a of cfg.aliases ?? []) if (a.provider===name) {
				const r=selection.aliases.get(a.name)!; r.status='unavailable'; delete r.target;
			}
		}
	}
	return selection;
}

/** An alias may select from a discovered provider with no saved row yet. Never change the draft. */
function withImplicitProviders(cfg: ProxyConfig, discovery: Discovery, kept: readonly RetainedModel[]): ProxyConfig {
	const needed = new Set([...(cfg.aliases ?? []).map(a=>a.provider), ...kept.map(k=>k.provider)]);
	const additions = discovery.builtinProviders.filter(p=>needed.has(p.name) && !Object.hasOwn(cfg.builtinProviders,p.name) && !Object.hasOwn(cfg.customProviders,p.name));
	return additions.length ? { ...cfg, builtinProviders: { ...cfg.builtinProviders, ...Object.fromEntries(additions.map(p=>[p.name,{enabled:true,models:[]}])) } } : cfg;
}

/** Built-in providers: candidates are the models the catalogue lists for it. */
function resolveBuiltin(
	cfg: ProxyConfig,
	discovery: Discovery,
	proxyIds: ReadonlySet<string>,
	knownIds: ((provider: string) => ReadonlySet<string>) | undefined,
	unsupported: Map<string, Api>,
): Map<string, SelectionRow[]> {
	const out = new Map<string, SelectionRow[]>();
	const listed = new Map<string, string[]>();
	for (const p of discovery.builtinProviders) {
		listed.set(p.name, uniqueIds([...(listed.get(p.name) ?? []), ...p.models.map((m) => m.id)]));
	}
	for (const [name, p] of Object.entries(cfg.builtinProviders)) {
		if (!p) continue;
		const candidates = listed.get(name) ?? [];
		const candidateSet = new Set(candidates);
		const apis = knownIds ? new Map<string, Api>() : piAiApis(name);
		const known: ReadonlySet<string> = knownIds ? knownIds(name) : new Set(apis.keys());
		// 0.5.0: a listed id is registered when the proxy serves it and either
		// pi-ai or this provider's catalogue entry supplies its metadata.
		const servable = (id: string) => proxyIds.has(id) && (known.has(id) || candidateSet.has(id));

		const explicit = new Set(uniqueIds(Array.isArray(p.models) ? p.models : []));
		const ids = uniqueIds([...explicit, ...candidates, ...Object.keys(p.manual ?? {})]);
		let rows = ids.map((id): SelectionRow => {
			if (!servable(id) || (!candidateSet.has(id) && !explicit.has(id))) return {id, on:false, reason:"not-on-proxy"};
			return ruleRow(id, p, manualMark(p,id,explicit.has(id)), candidateSet.has(id));
		});
		// Pending 0.5.0 migration only: preserve the old server-family expansion.
		if (cfg.aliases === undefined) {
			const family = autoAllowedModels(discovery.aliases, name, rows.filter(r=>r.on).map(r=>r.id), candidates);
			const indexed = new Map(rows.map(r => [r.id,r]));
			const additions: SelectionRow[] = [];
			for (const id of family) {
				if (!servable(id) || firstMatch(p.exclude,id)) continue;
				const row = indexed.get(id);
				if (!row || row.reason === "none") additions.push({id,on:true,reason:"family"});
			}
			const added = new Set(additions.map(r=>r.id));
			// Use legacy family order (the server target first), not catalogue order.
			if (added.size) rows = rows.filter(r=>!added.has(r.id)).concat(additions);
		}
		// A disabled provider keeps the rows it would have, all off; one whose
		// API cannot be registered shows that as the reason of every row.
		// Registration skips both as a whole.
		const firstOn = rows.find((r) => r.on)?.id;
		const api = builtinApi(name, p.apiOverride, firstOn, apis);
		const supported = api === undefined || ALLOWED_APIS.has(api);
		if (p.enabled !== false && !supported) {
			unsupported.set(name, api);
			out.set(name, unsupportedRows(rows, api));
		} else out.set(name, p.enabled !== false ? rows : rows.map((r) => ({ ...r, on: false })));
	}
	return out;
}

/** Selection inside a provider, before alias, history and ownership contributions. */
function ruleRow(id: string, provider: ModelFilterConfig, mark: ManualMark, candidate: boolean): SelectionRow {
	if (mark === "on") {
		// A pin beats every rule; the matching rules are reported as overridden.
		const row: SelectionRow = {id, on:true, reason:"pinned"};
		for (const key of ["include", "exclude"] as const) {
			const hits = candidate && provider[key]?.filter(p=>globMatch(p,id));
			if (hits && hits.length) (row.overridden ??= {})[key] = hits;
		}
		return row;
	}
	const exclude = candidate && firstMatch(provider.exclude,id);
	if (exclude) {
		const row: SelectionRow = {id, on:false, reason:"exclude", by:exclude};
		const hits = provider.include?.filter(p=>globMatch(p,id));
		if (hits?.length) row.overridden = {include:hits};
		return row;
	}
	const include = candidate && firstMatch(provider.include,id);
	return include ? {id, on:true, reason:"include", by:include} : {id, on:false, reason:"none"};
}

function unsupportedRows(rows: readonly SelectionRow[], api: string): SelectionRow[] {
	return rows.map((r) => ({ id: r.id, on: false, reason: "unsupported-api", by: api }));
}

function canRegister(api: Api | undefined): boolean {
	return api !== undefined && ALLOWED_APIS.has(api);
}

function explicitIds(cfg: ProxyConfig, slug: string): string[] {
	const models = cfg.customProviders[slug]?.models;
	return uniqueIds(Array.isArray(models) ? models.map((m) => m?.id) : []);
}

/** Custom groups: candidates are the API-compatible custom-pool models. */
function resolveCustom(
	cfg: ProxyConfig,
	discovery: Discovery,
	proxyIds: ReadonlySet<string>,
	unsupported: Map<string, string>,
): Map<string, SelectionRow[]> {
	const out = new Map<string, SelectionRow[]>();
	const pool = new Map<string, Api>();
	for (const m of discovery.customPool) if (!pool.has(m.id)) pool.set(m.id, m.api);
	for (const [slug, g] of Object.entries(cfg.customProviders)) {
		if (!g) continue;
		const listed = new Set(explicitIds(cfg,slug));
		const ids = uniqueIds([...listed, ...pool.keys(), ...Object.keys(g.manual ?? {})]);
		const rows = ids.map((id): SelectionRow => {
			const api = pool.get(id);
			const mark = manualMark(g,id,listed.has(id));
			// Legacy lists supplied their own metadata, even outside the pool or
			// for another API. That makes the id eligible for a hand mark whether
			// or not the mark is set right now, so a cleared one can be set again.
			const legacy = listed.has(id);
			if (!proxyIds.has(id) || (!api && !legacy)) return {id, on:false, reason:"not-on-proxy"};
			const compatible = api !== undefined && apiCompatible(g.api, api);
			if (!compatible && !legacy) return {id, on:false, reason:"api-mismatch"};
			return ruleRow(id,g,mark,compatible);
		});
		if (canRegister(g.api)) out.set(slug, rows);
		else {
			unsupported.set(slug, String(g.api));
			out.set(slug, unsupportedRows(rows, String(g.api)));
		}
	}
	return out;
}
