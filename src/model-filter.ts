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
import type { ProxyConfig } from "./config.ts";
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
 * explicit list > `exclude` > (`include` ∪ alias-family versions).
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
	if (cfg.aliases?.length || kept.length) {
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

		const explicit = uniqueIds(Array.isArray(p.models) ? p.models : []);
		const rows: SelectionRow[] = explicit.map((id) =>
			servable(id) ? { id, on: true, reason: "pinned" } : { id, on: false, reason: "not-on-proxy" },
		);
		const done = new Set(explicit);
		const included: SelectionRow[] = [];
		const excluded = new Map<string, SelectionRow>();
		for (const id of candidates) {
			const inc = done.has(id) ? undefined : firstMatch(p.include, id);
			if (!inc) continue;
			const exc = firstMatch(p.exclude, id);
			if (exc) excluded.set(id, { id, on: false, reason: "exclude", by: exc });
			else included.push({ id, on: true, reason: "include", by: inc });
		}
		for (const r of included) done.add(r.id);

		// The family rule sees the filtered selection as its whitelist, and its
		// additions pass through `exclude` like pattern matches do.
		const familyIds = cfg.aliases !== undefined ? [] : autoAllowedModels(
			discovery.aliases,
			name,
			[...explicit, ...included.map((r) => r.id)],
			candidates,
		);
		const family: SelectionRow[] = [];
		for (const id of familyIds) {
			if (done.has(id) || excluded.has(id) || !servable(id)) continue;
			const exc = firstMatch(p.exclude, id);
			if (exc) {
				excluded.set(id, { id, on: false, reason: "exclude", by: exc });
				continue;
			}
			family.push({ id, on: true, reason: "family" });
			done.add(id);
		}
		rows.push(...included, ...family);
		for (const id of candidates) {
			if (done.has(id)) continue;
			rows.push(excluded.get(id) ?? { id, on: false, reason: "none" });
			excluded.delete(id);
		}
		rows.push(...excluded.values());
		// A disabled provider keeps the rows it would have, all off; one whose
		// API cannot be registered shows that as the reason of every row.
		// Registration skips both as a whole.
		const firstOn = rows.find((r) => r.on)?.id;
		const api = builtinApi(name, p.apiOverride, firstOn, apis);
		const supported = api === undefined || ALLOWED_APIS.has(api);
		if (p.enabled && !supported) {
			unsupported.set(name, api);
			out.set(name, unsupportedRows(rows, api));
		} else out.set(name, p.enabled ? rows : rows.map((r) => ({ ...r, on: false })));
	}
	return out;
}

/**
 * Pool model id → the one custom group that registers it: a group listing it
 * explicitly beats any pattern, and among groups listing it explicitly the
 * first in config order wins (owner decision 2026-11-30); among pattern-only
 * matches the group whose name sorts first (ordinal order) wins.
 */
function poolOwners(
	cfg: ProxyConfig,
	discovery: Discovery,
): { owner: Map<string, string>; explicit: Set<string> } {
	// Default sort compares UTF-16 code units: ordinal order, locale-independent.
	// A group whose API cannot be registered owns nothing: registration skips
	// it, so it must not keep a model from a group that can register it.
	const inConfigOrder = Object.keys(cfg.customProviders).filter((slug) =>
		canRegister(cfg.customProviders[slug]?.api),
	);
	const groups = [...inConfigOrder].sort();
	const owner = new Map<string, string>();
	for (const slug of inConfigOrder) {
		for (const id of explicitIds(cfg, slug)) if (!owner.has(id)) owner.set(id, slug);
	}
	const explicit = new Set(owner.keys());
	for (const m of discovery.customPool) {
		if (owner.has(m.id)) continue;
		const winner = groups.find((slug) => {
			const g = cfg.customProviders[slug];
			return (
				g !== undefined &&
				apiCompatible(g.api, m.api) &&
				firstMatch(g.include, m.id) !== undefined &&
				firstMatch(g.exclude, m.id) === undefined
			);
		});
		if (winner) owner.set(m.id, winner);
	}
	return { owner, explicit };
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
	const { owner, explicit: listedSomewhere } = poolOwners(cfg, discovery);
	const pool = new Map<string, Api>();
	for (const m of discovery.customPool) if (!pool.has(m.id)) pool.set(m.id, m.api);
	for (const [slug, g] of Object.entries(cfg.customProviders)) {
		if (!g) continue;
		const explicit = explicitIds(cfg, slug);
		const explicitSet = new Set(explicit);
		const rest: SelectionRow[] = [];
		const rows: SelectionRow[] = [];
		for (const id of explicit) {
			const own = owner.get(id);
			if (!proxyIds.has(id)) rows.push({ id, on: false, reason: "not-on-proxy" });
			else if (own !== undefined && own !== slug) rest.push({ id, on: false, reason: "other-group", by: own });
			else rows.push({ id, on: true, reason: "pinned" });
		}
		for (const [id, api] of pool) {
			if (explicitSet.has(id)) continue;
			const own = owner.get(id);
			const inc = firstMatch(g.include, id);
			const exc = inc ? firstMatch(g.exclude, id) : undefined;
			// An exact-id exclude here (what flipping a match off writes) is the
			// actionable reason when, without it, this group would win the model:
			// no explicit owner elsewhere and no pattern owner sorting first.
			// Flipping again then removes it. A wildcard exclude keeps `in <g>`.
			const lostToExclude =
				exc === id && !listedSomewhere.has(id) && (own === undefined || slug < own);
			if (!apiCompatible(g.api, api)) rest.push({ id, on: false, reason: "api-mismatch" });
			else if (lostToExclude) rest.push({ id, on: false, reason: "exclude", by: exc });
			else if (own !== undefined && own !== slug) rest.push({ id, on: false, reason: "other-group", by: own });
			else if (exc) rest.push({ id, on: false, reason: "exclude", by: exc });
			else if (inc && own === slug) rows.push({ id, on: true, reason: "include", by: inc });
			else rest.push({ id, on: false, reason: "none" });
		}
		rows.push(...rest);
		if (canRegister(g.api)) out.set(slug, rows);
		else {
			unsupported.set(slug, String(g.api));
			out.set(slug, unsupportedRows(rows, String(g.api)));
		}
	}
	return out;
}
