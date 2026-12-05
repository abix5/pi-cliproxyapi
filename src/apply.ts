// applyAll: take a fully-loaded config + a fresh Discovery and call
// pi.registerProvider for each enabled builtin + each custom provider.

import type { Api } from "@earendil-works/pi-ai";
import { getModels } from "@earendil-works/pi-ai";
import type {
	ExtensionAPI,
	ProviderConfig,
	ProviderModelConfig,
} from "@earendil-works/pi-coding-agent";

import {
	ALIAS_PROVIDER,
	applyAliases,
	forgetAliases,
	buildAliasProvider,
	type RegisteredProvider,
	upstreamForBuiltin,
	upstreamForCustom,
} from "./aliases.ts";
import { ALLOWED_APIS, baseUrlFor, modelDefaults } from "./compat.ts";
import type { CustomProviderModelConfig, ProxyConfig } from "./config.ts";
import { resolveConfigValue } from "./config.ts";
import type { Discovery, DiscoveryCustomEntry } from "./fetch-models.ts";
import { discoveryToIdSet } from "./fetch-models.ts";
import { log } from "./log.ts";
import { migrateAliases } from "./alias-migration.ts";
import { historyDirectory, hydrateBindings } from "./alias-history.ts";
import { reconcilePicker } from "./local-picker.ts";
import { resolveSelection, type SelectionRow } from "./model-filter.ts";
import { catalogueEntry, classifyServed, generateImages, IMAGE_API } from "./image-models.ts";

type Cost = { input: number; output: number; cacheRead: number; cacheWrite: number };

/**
 * A Pi image-model entry (`ProviderImageModelConfig` in Pi >= 1.x). It lives
 * in the provider's `models` next to the chat entries, with its own API and
 * base URL; the provider's `images` supplies the implementation.
 */
function imageEntry(
	id: string,
	name: string,
	input: ("text" | "image")[] | undefined,
	cost: Cost,
	endpoint: string,
): ProviderModelConfig {
	const entry = {
		type: "image" as const,
		id,
		name,
		api: IMAGE_API,
		baseUrl: baseUrlFor("openai-responses", endpoint),
		input: input ?? ["text", "image"],
		output: ["image"],
		cost,
	};
	// SAFETY: matches Pi >= 1.x `ProviderImageModelConfig`, a member of its
	// `ProviderModelConfig` union; the pinned 0.76 types only know chat entries.
	return entry as unknown as ProviderModelConfig;
}

/** Chat entries, then image entries; `images` only when there are image entries. */
function withImages(config: ProviderConfig, images: ProviderModelConfig[]): ProviderConfig {
	if (images.length === 0) return config;
	const out = { ...config, models: [...(config.models ?? []), ...images], images: { [IMAGE_API]: { generateImages } } };
	// SAFETY: `images` is Pi >= 1.x `ProviderConfig.images`, absent from the pinned 0.76 types.
	return out as ProviderConfig;
}

/** Pattern-selected ids of the previous apply, per provider, to log new ones. */
let lastPatternSelected = new Map<string, Set<string>>();

/**
 * Providers the previous apply registered, per extension handle. Pi replaces
 * a provider's models only when it is registered again, so a provider that
 * now selects nothing (last model retired or excluded, group removed) is
 * unregistered explicitly. Only names this extension registered are touched.
 * `now` holds configured providers only, so `latest` is tracked here exactly
 * when a configured group of that name was registered; the generated alias
 * provider is reconciled by the alias code.
 */
const lastRegistered = new WeakMap<object, Set<string>>();

function unregisterStale(pi: ExtensionAPI, now: ReadonlySet<string>): void {
	for (const name of lastRegistered.get(pi) ?? []) {
		if (now.has(name)) continue;
		pi.unregisterProvider(name);
		log.info(`${name}: unregistered — it no longer selects any model`);
	}
	lastRegistered.set(pi, new Set(now));
}

function hasPatterns(list: readonly string[] | undefined): boolean {
	return Array.isArray(list) && list.length > 0;
}

/** True when no provider of the config has an include or exclude pattern. */
function withoutPatterns(cfg: ProxyConfig): boolean {
	return [...Object.values(cfg.builtinProviders), ...Object.values(cfg.customProviders)].every(
		(p) => !p || (!hasPatterns(p.include) && !hasPatterns(p.exclude)),
	);
}

/** Why a provider that has candidates still registers nothing. */
function nothingSelectedReason(legacy: string, include: readonly string[] | undefined): string {
	return hasPatterns(include)
		? `no listed model and no model matching include ${JSON.stringify(include)} is present on proxy`
		: legacy;
}

/** Log ids a pattern selects now that it did not select on the previous apply. */
function logNewlySelected(
	key: string,
	provider: string,
	rows: readonly SelectionRow[],
	next: Map<string, Set<string>>,
): void {
	const ids = rows.filter((r) => r.on && r.reason === "include").map((r) => r.id);
	if (ids.length === 0) return;
	const before = lastPatternSelected.get(key);
	const fresh = ids.filter((id) => !before?.has(id));
	if (fresh.length > 0) log.info(`${provider}: selected by pattern ${fresh.join(", ")}`);
	next.set(key, new Set(ids));
}

export interface ApplyReport {
	migration?: string;
	registered: Array<{ provider: string; modelCount: number; api: Api }>;
	skipped: Array<{ provider: string; reason: string }>;
}

export async function applyAll(
	pi: ExtensionAPI,
	cfg: ProxyConfig,
	discovery: Discovery,
	/** When the discovery was fetched; a cached copy passes its save time. */
	opts: { fetchedAt?: number; live?: boolean } = {},
): Promise<ApplyReport> {
	const report: ApplyReport = { registered: [], skipped: [] };
	/** What each provider was registered with; `latest/*` mirrors it. */
	const registeredModels = new Map<string, RegisteredProvider>();
	const proxyIds = discoveryToIdSet(discovery);
	const resolvedKey = resolveConfigValue(cfg.proxy.apiKey);
	if (!resolvedKey) {
		log.warn(
			"proxy apiKey is empty — pi.registerProvider calls will be skipped",
		);
		return report;
	}
	// Explicit lists, include / exclude patterns and alias families, resolved
	// once; the hub preview and Diagnostics read the same rows.
	const dir = historyDirectory(cfg.proxy.endpoint,resolvedKey);
	if (opts.live && opts.fetchedAt === undefined) {
		try {
			const notice = migrateAliases(cfg, discovery, dir);
			if (notice) {
				report.migration = notice;
				log.notice(notice);
			}
		} catch {
			log.warn("Alias import pending · check config and alias-history files and permissions, then refresh to retry");
		}
	}
	hydrateBindings(discovery,cfg,dir);
	const selection = resolveSelection(cfg, discovery);
	// Without any pattern the payload is 0.5.0's exactly: a model listed twice
	// in one explicit list is sent twice, each entry with its own metadata.
	// With patterns a model is registered at most once per provider.
	const legacy = withoutPatterns(cfg);
	const patternSelected = new Map<string, Set<string>>();

	// -------- builtin providers (anthropic, openai, etc.)
	const builtinByName = new Map<
		string,
		Array<{
			id: string;
			name: string;
			reasoning: boolean;
			contextWindow: number;
			maxTokens: number;
			cost: {
				input: number;
				output: number;
				cacheRead: number;
				cacheWrite: number;
			};
			input?: ("text" | "image")[];
			type?: "chat" | "image";
		}>
	>();
	for (const p of discovery.builtinProviders) {
		builtinByName.set(
			p.name,
			p.models.map((m) => ({
				id: m.id,
				name: m.name,
				reasoning: m.reasoning,
				contextWindow: m.contextWindow,
				maxTokens: m.maxTokens,
				cost: m.cost,
				input: m.input,
				type: m.type,
			})),
		);
	}

	for (const name of selection.builtin.keys()) {
		const p = cfg.builtinProviders[name] ?? { enabled: true, models: [] };
		if (p.enabled === false) {
			report.skipped.push({ provider: name, reason: "disabled" });
			continue;
		}
		if (
			(!Array.isArray(p.models) || p.models.length === 0) &&
			!hasPatterns(p.include) && !selection.builtin.get(name)?.some(r => r.on)
		) {
			report.skipped.push({ provider: name, reason: "empty whitelist" });
			continue;
		}
		let catalog: ReadonlyArray<{
			id: string;
			name: string;
			api: Api;
			reasoning: boolean;
			input: ("text" | "image")[];
			cost: any;
			contextWindow: number;
			maxTokens: number;
			thinkingLevelMap?: any;
		}> = [];
		try {
			catalog = getModels(name as any) as any;
		} catch {
			/* unknown provider in pi-ai catalog — keep going with proxy data */
		}
		const catalogById = new Map(catalog.map((m) => [m.id, m]));
		const proxyById = new Map(
			(builtinByName.get(name) ?? []).map((m) => [m.id, m]),
		);

		interface MergedModel {
			id: string;
			name: string;
			reasoning: boolean;
			contextWindow: number;
			maxTokens: number;
			cost: any;
			input: ("text" | "image")[];
			api: Api;
			thinkingLevelMap?: any;
		}
		const unsupportedApi = selection.builtinUnsupportedApi.get(name);
		if (unsupportedApi) {
			report.skipped.push({
				provider: name,
				reason: `api "${unsupportedApi}" not in allowlist`,
			});
			continue;
		}
		const selected: MergedModel[] = [];
		// Listed ids in config order, then pattern matches in catalogue order,
		// then new versions of a selected family (so `latest/*` can pin them).
		const rows = selection.builtin.get(name) ?? [];
		const autoAllowed = rows.filter((r) => r.on && r.reason === "family").map((r) => r.id);
		if (autoAllowed.length > 0) {
			log.info(`${name}: allowing new family versions ${autoAllowed.join(", ")}`);
		}
		logNewlySelected(`builtin:${name}`, name, rows, patternSelected);
		const onRows = rows.filter((r) => r.on);
		const onIds = new Set(onRows.map(r => r.id));
		const listed = Array.isArray(p.models) ? p.models : [];
		const listedIds = new Set(listed);
		const ids = legacy
			? [...listed.filter(id => onIds.has(id)), ...onRows.filter(r => !listedIds.has(r.id)).map(r => r.id)]
			: onRows.map(r => r.id);
		for (const id of ids) {
			if (!proxyIds.has(id)) continue;
			const c = catalogById.get(id);
			const px = proxyById.get(id);
			if (c) {
				selected.push({
					id: c.id,
					name: c.name,
					reasoning: c.reasoning,
					contextWindow: c.contextWindow,
					maxTokens: c.maxTokens,
					cost: c.cost,
					input: c.input,
					api: c.api,
					thinkingLevelMap: c.thinkingLevelMap,
				});
				continue;
			}
			if (!px) continue;
			// Catalog miss — fall back to proxy metadata. Pick API by provider name.
			const api: Api =
				name === "anthropic"
					? "anthropic-messages"
					: ((p.apiOverride as Api | undefined) ?? "openai-responses");
			selected.push({
				id: px.id,
				name: px.name,
				reasoning: px.reasoning,
				contextWindow: px.contextWindow,
				maxTokens: px.maxTokens,
				cost: px.cost,
				input: px.input ?? ["text"],
				api,
			});
		}
		if (selected.length === 0) {
			report.skipped.push({
				provider: name,
				reason: nothingSelectedReason("no whitelisted models present on proxy", p.include),
			});
			continue;
		}
		// Selection is decided; classification only decides each model's shape.
		const ref = { kind: "builtin", name } as const;
		const isImage = (id: string) => classifyServed(discovery, ref, id, cfg.overrides) === "image";
		const chatSelected = selected.filter((m) => !isImage(m.id));
		const imageSelected = selected.filter((m) => isImage(m.id));
		// The provider route is 0.6.0's: the first selected model's API, image
		// or not. Image entries carry their own model-level api and baseUrl.
		const api: Api = (p.apiOverride ?? selected[0]!.api) as Api;
		if (!ALLOWED_APIS.has(api)) {
			report.skipped.push({
				provider: name,
				reason: `api "${api}" not in allowlist`,
			});
			continue;
		}
		const modelDefs: ProviderModelConfig[] = chatSelected.map((m) => {
			const ov = cfg.overrides[m.id] ?? {};
			const base: ProviderModelConfig = {
				id: m.id,
				name: typeof ov.name === "string" ? ov.name : m.name,
				api,
				reasoning:
					typeof ov.reasoning === "boolean" ? ov.reasoning : m.reasoning,
				input: m.input,
				cost: ov.cost ?? m.cost,
				contextWindow:
					typeof ov.contextWindow === "number"
						? ov.contextWindow
						: m.contextWindow,
				maxTokens:
					typeof ov.maxTokens === "number" ? ov.maxTokens : m.maxTokens,
			};
			if (m.thinkingLevelMap) base.thinkingLevelMap = m.thinkingLevelMap;
			return base;
		});
		const imageDefs = imageSelected.map((m) => {
			const ov = cfg.overrides[m.id] ?? {};
			return imageEntry(
				m.id,
				typeof ov.name === "string" ? ov.name : m.name,
				catalogueEntry(discovery, ref, m.id)?.input,
				ov.cost ?? m.cost,
				cfg.proxy.endpoint,
			);
		});
		const providerConfig: ProviderConfig = {
			name,
			baseUrl: baseUrlFor(api, cfg.proxy.endpoint),
			apiKey: resolvedKey,
			authHeader: true,
			api,
			models: modelDefs,
		};
		pi.registerProvider(name, withImages(providerConfig, imageDefs));
		// Chat models only: image models are never alias or picker targets.
		const builtinUpstream = upstreamForBuiltin(name);
		registeredModels.set(name, {
			baseUrl: providerConfig.baseUrl as string,
			api,
			models: modelDefs,
			upstream: new Map(modelDefs.map((m) => [m.id, builtinUpstream])),
		});
		report.registered.push({
			provider: name,
			modelCount: modelDefs.length + imageDefs.length,
			api,
		});
	}

	// -------- custom providers
	const proxyCustomById = new Map<string, DiscoveryCustomEntry>(
		discovery.customPool.map((m) => [m.id, m]),
	);
	for (const [name, c] of Object.entries(cfg.customProviders)) {
		if (!ALLOWED_APIS.has(c.api)) {
			report.skipped.push({
				provider: name,
				reason: `api "${c.api}" not in allowlist`,
			});
			continue;
		}
		// Listed models in config order, then pattern matches in pool order. A
		// pattern-selected model has no config entry: pool metadata applies.
		const rows = selection.custom.get(name) ?? [];
		logNewlySelected(`custom:${name}`, name, rows, patternSelected);
		const onRows = rows.filter(r => r.on && proxyIds.has(r.id));
		const onIds = new Set(onRows.map(r => r.id));
		const listed = new Map<string, CustomProviderModelConfig>();
		for (const m of c.models) if (!listed.has(m.id)) listed.set(m.id,m);
		const present: CustomProviderModelConfig[] = legacy
			? [...c.models.filter(m => onIds.has(m.id)), ...onRows.filter(r => !listed.has(r.id)).map(r => ({id:r.id}))]
			: onRows.map(r => listed.get(r.id) ?? {id:r.id});
		if (present.length === 0) {
			report.skipped.push({
				provider: name,
				reason: nothingSelectedReason("no configured models present on proxy", c.include),
			});
			continue;
		}
		const ref = { kind: "custom", name } as const;
		const isImage = (id: string) => classifyServed(discovery, ref, id, cfg.overrides) === "image";
		const imageDefs = present.filter((m) => isImage(m.id)).map((m) => {
			const served = catalogueEntry(discovery, ref, m.id);
			return imageEntry(
				m.id,
				m.name ?? served?.name ?? m.id,
				m.input ?? served?.input,
				m.cost ?? served?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				cfg.proxy.endpoint,
			);
		});
		const modelDefs: ProviderModelConfig[] = present.filter((m) => !isImage(m.id)).map((m) => {
			const fromPool = proxyCustomById.get(m.id);
			const base = modelDefaults(m.id);
			const ov = cfg.overrides[m.id] ?? {};
			return {
				id: m.id,
				name: m.name ?? fromPool?.name ?? base.name ?? m.id,
				api: c.api,
				reasoning:
					pickBool(
						m.reasoning,
						fromPool?.reasoning,
						base.reasoning,
						ov.reasoning,
					) ?? false,
				input: m.input ?? fromPool?.input ?? ["text"],
				cost: m.cost ??
					fromPool?.cost ??
					base.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow:
					pickNum(
						m.contextWindow,
						fromPool?.contextWindow,
						base.contextWindow,
						ov.contextWindow,
					) ?? 128000,
				maxTokens:
					pickNum(
						m.maxTokens,
						fromPool?.maxTokens,
						base.maxTokens,
						ov.maxTokens,
					) ?? 16000,
			};
		});
		const providerConfig: ProviderConfig = {
			name,
			baseUrl: baseUrlFor(c.api, cfg.proxy.endpoint),
			apiKey: resolvedKey,
			authHeader: true,
			api: c.api,
			models: modelDefs,
		};
		pi.registerProvider(name, withImages(providerConfig, imageDefs));
		// Chat models only: image models are never alias or picker targets.
		registeredModels.set(name, {
			baseUrl: providerConfig.baseUrl as string,
			api: c.api,
			models: modelDefs,
			// Only models the catalogue lists in the custom pool have a known
			// upstream; anything else is never an alias target.
			upstream: new Map(
				modelDefs.map((m) => [
					m.id,
					upstreamForCustom(proxyCustomById.get(m.id)?.ownedBy),
				]),
			),
		});
		report.registered.push({
			provider: name,
			modelCount: modelDefs.length + imageDefs.length,
			api: c.api,
		});
	}

	unregisterStale(pi, new Set(registeredModels.keys()));

	// -------- `latest/*` aliases, mirroring models registered above
	if (
		cfg.customProviders[ALIAS_PROVIDER] ||
		cfg.builtinProviders[ALIAS_PROVIDER]
	) {
		report.skipped.push({
			provider: ALIAS_PROVIDER,
			reason: "name taken by a configured provider",
		});
		// Nothing to pin to: the name now means the configured provider.
		forgetAliases(pi, registeredModels.has(ALIAS_PROVIDER));
	} else {
		const built = buildAliasProvider(
			cfg.aliases === undefined ? discovery.aliases : undefined,
			registeredModels,
			resolvedKey,
		);
		const count = applyAliases(
			pi,
			built,
			discovery.aliasesFetchedAt ?? opts.fetchedAt,
		);
		if (built.config) {
			report.registered.push({
				provider: ALIAS_PROVIDER,
				modelCount: count,
				api: built.config.api as Api,
			});
		}
	}

	const groups = reconcilePicker(pi,cfg.aliases,selection,registeredModels,dir,opts.fetchedAt);
	for (const [provider,models] of groups) report.registered.push({provider,modelCount:models.length,api:`pi-cliproxyapi-picker:${provider}` as Api});

	lastPatternSelected = patternSelected;
	log.info(
		`applyAll: registered ${report.registered.length} providers, skipped ${report.skipped.length}`,
	);
	return report;
}

function pickNum(...vals: Array<number | undefined>): number | undefined {
	for (const v of vals) if (typeof v === "number") return v;
	return undefined;
}
function pickBool(...vals: Array<boolean | undefined>): boolean | undefined {
	for (const v of vals) if (typeof v === "boolean") return v;
	return undefined;
}
