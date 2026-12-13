// `latest/*` alias models.
//
// The bridge resolves model families (`opus`, `gpt-sol`, ...) to their newest
// concrete model and publishes the result in the catalogue. Each resolution is
// registered as a selectable model under the `latest` provider, with the
// metadata of the model it resolves to.
//
// An alias is never meant to serve a session: when a session starts with, or
// switches to, `latest/<alias>`, it is switched to the concrete model with
// pi.setModel. The session file then records the concrete model, so a resumed
// session keeps the version it was pinned to and the prompt cache is never
// broken by a silent upgrade, while the next new session picks the newest.

import type { Api, Model } from "@earendil-works/pi-ai";
import type {
	ExtensionAPI,
	ProviderConfig,
	ProviderModelConfig,
} from "@earendil-works/pi-coding-agent";

import type { DiscoveryAlias } from "./fetch-models.ts";
import { localPicker } from "./local-picker.ts";
import { recordBinding } from "./alias-history.ts";
import { log } from "./log.ts";

/** Pi provider the aliases are registered under: `latest/opus`. */
export const ALIAS_PROVIDER = "latest";

/** CLIProxyAPI provider key → the Pi built-in provider this extension registers it as. */
const PI_PROVIDER_FOR: Record<string, string> = {
	claude: "anthropic",
	codex: "openai",
};

/** CLIProxyAPI provider keys whose models a Pi built-in provider serves. */
export function upstreamForBuiltin(piProvider: string): string[] {
	return Object.entries(PI_PROVIDER_FOR)
		.filter(([, pi]) => pi === piProvider)
		.map(([key]) => key);
}

/**
 * CLIProxyAPI provider key of a custom-pool model: CLIProxyAPI reports an
 * OpenAI-compatible upstream's name as `owned_by` and keys its credentials by
 * that name in lower case, which is what the catalogue's alias names.
 */
export function upstreamForCustom(ownedBy: string | undefined): string[] {
	const key = (ownedBy ?? "").trim().toLowerCase();
	return key ? [key] : [];
}

/** Longest family pattern accepted from the catalogue. */
const MAX_PATTERN_LENGTH = 256;
/** Most optional groups / digit runs a family pattern may have. */
const MAX_PATTERN_GROUPS = 4;
const MAX_PATTERN_DIGIT_RUNS = 6;
/** Model ids longer than this are never matched against a family pattern. */
const MAX_MATCH_ID_LENGTH = 256;

type PatternToken =
	| { t: "lit"; c: string }
	| { t: "num"; capture: boolean }
	| { t: "open" }
	| { t: "close" };

const LITERAL = /[A-Za-z0-9_\-/:@]/;
const ESCAPED_LITERAL = /[.\-_/:@]/;

/**
 * Tokens of a family pattern if it is inside the safe grammar, else null.
 *
 * The bridge's patterns are Go regexps, which match in linear time; JS RegExp
 * backtracks, and a match runs synchronously on Pi's event loop. So a pattern
 * is used only when it is in a grammar that cannot backtrack badly: anchored
 * `^…$`, literal characters (`\.` escaped), `\d+`, `(\d+)`, and flat optional
 * groups `(?:…)?` that start with a non-digit literal. No alternation, no
 * classes, no `*`/`{}`/nested quantifiers, and a digit run is never directly
 * followed by another digit (run). Enough for `^claude-opus-(\d+)(?:-(\d+))?$`.
 */
function safePatternTokens(body: string): PatternToken[] | null {
	if (!body.startsWith("^") || !body.endsWith("$") || body.length < 2) return null;
	const src = body.slice(1, -1);
	const out: PatternToken[] = [];
	let inGroup = false;
	let groups = 0;
	let runs = 0;
	let i = 0;
	while (i < src.length) {
		if (src.startsWith("(\\d+)", i)) {
			out.push({ t: "num", capture: true });
			i += 5;
			runs++;
		} else if (src.startsWith("\\d+", i)) {
			out.push({ t: "num", capture: false });
			i += 3;
			runs++;
		} else if (src.startsWith("(?:", i)) {
			if (inGroup) return null;
			inGroup = true;
			groups++;
			out.push({ t: "open" });
			i += 3;
		} else if (src.startsWith(")?", i)) {
			if (!inGroup) return null;
			inGroup = false;
			out.push({ t: "close" });
			i += 2;
		} else if (src[i] === "\\" && ESCAPED_LITERAL.test(src[i + 1] ?? "")) {
			out.push({ t: "lit", c: src[i + 1]! });
			i += 2;
		} else if (LITERAL.test(src[i]!)) {
			out.push({ t: "lit", c: src[i]! });
			i += 1;
		} else {
			return null;
		}
	}
	if (inGroup || groups > MAX_PATTERN_GROUPS || runs > MAX_PATTERN_DIGIT_RUNS) return null;
	const isDigitLit = (tok: PatternToken | undefined) =>
		tok?.t === "lit" && tok.c >= "0" && tok.c <= "9";
	for (let k = 0; k < out.length; k++) {
		const tok = out[k]!;
		// A group starts with a non-digit literal and is never empty.
		if (tok.t === "open") {
			const first = out[k + 1];
			if (first?.t !== "lit" || isDigitLit(first)) return null;
		}
		// A digit run is followed by a non-digit literal, a group, or the end.
		if (tok.t === "num") {
			let j = k + 1;
			while (out[j]?.t === "close") j++;
			const next = out[j];
			if (next?.t === "num" || isDigitLit(next)) return null;
		}
	}
	return out;
}

/** Rejected patterns already logged, so a bad catalogue warns once. */
const rejectedPatterns = new Set<string>();

/**
 * Compile a family pattern published by the bridge, or null when it is absent
 * or outside the safe grammar (see safePatternTokens); then its alias family is
 * not auto-allowed. A leading Go `(?i)` flag group becomes the JS flag.
 */
export function familyPattern(source: string | undefined): RegExp | null {
	if (!source) return null;
	let flags = "";
	let body = source;
	if (body.startsWith("(?i)")) {
		flags = "i";
		body = body.slice(4);
	}
	const safe =
		source.length <= MAX_PATTERN_LENGTH ? safePatternTokens(body) : null;
	if (!safe) {
		if (!rejectedPatterns.has(source)) {
			rejectedPatterns.add(source);
			log.warn(
				`alias pattern ignored, outside the supported safe grammar: ${source.slice(0, 80)}`,
			);
		}
		return null;
	}
	try {
		return new RegExp(body, flags);
	} catch {
		return null;
	}
}

/** Model id as the bridge matches it: without a `<upstream key>/` prefix. */
function matchKey(id: string, upstreamKey: string): string {
	const slash = id.indexOf("/");
	return slash > 0 && id.slice(0, slash).toLowerCase() === upstreamKey
		? id.slice(slash + 1)
		: id;
}

/** Version a family pattern captures from an id (missing group = 0), or null. */
function familyVersion(
	re: RegExp,
	id: string,
	upstreamKey = "",
): number[] | null {
	const key = matchKey(id, upstreamKey);
	if (key.length > MAX_MATCH_ID_LENGTH) return null;
	const m = re.exec(key);
	if (!m) return null;
	return m.slice(1).map((g) => (g ? Number.parseInt(g, 10) || 0 : 0));
}

/** Compare two versions component-wise, the bridge's way. */
function compareVersions(a: number[], b: number[]): number {
	for (let i = 0; i < a.length || i < b.length; i++) {
		const x = a[i] ?? 0;
		const y = b[i] ?? 0;
		if (x !== y) return x > y ? 1 : -1;
	}
	return 0;
}

/**
 * Models a built-in provider serves although they are not in its whitelist:
 * versions of a family the user already allowed, i.e. a whitelisted model
 * matches the alias's published pattern. Every version the proxy still serves
 * that is not older than the oldest whitelisted one is allowed, not only the
 * current alias target: a session pinned to the previous target must stay
 * resolvable after the alias advances (resume never moves it). Without a
 * usable pattern (old bridge, unsafe pattern) nothing is added and only
 * whitelisted targets are aliased.
 */
export function autoAllowedModels(
	aliases: DiscoveryAlias[] | undefined,
	piProvider: string,
	whitelist: readonly string[],
	served: readonly string[] = [],
): string[] {
	const out: string[] = [];
	for (const a of aliases ?? []) {
		const key = a.provider.trim().toLowerCase();
		if (PI_PROVIDER_FOR[key] !== piProvider) continue;
		const re = familyPattern(a.pattern);
		if (!re) continue;
		let floor: number[] | null = null;
		for (const id of whitelist) {
			const v = familyVersion(re, id, key);
			if (v && (!floor || compareVersions(v, floor) < 0)) floor = v;
		}
		if (!floor) continue;
		for (const id of [a.model, ...served]) {
			if (whitelist.includes(id) || out.includes(id)) continue;
			const v = familyVersion(re, id, key);
			if (v && compareVersions(v, floor) >= 0) out.push(id);
		}
	}
	return out;
}

/** What a Pi provider was registered with, as needed to mirror its models. */
export interface RegisteredProvider {
	baseUrl: string;
	api: string;
	models: ProviderModelConfig[];
	/**
	 * Model id → the CLIProxyAPI provider keys known to serve it. A model with
	 * no known provenance is never an alias target.
	 */
	upstream: Map<string, string[]>;
}

export interface ModelRef {
	provider: string;
	id: string;
}

/** `opus` → `Opus`, `gpt-sol` → `GPT Sol`. */
function familyTitle(alias: string): string {
	return alias
		.split(/[-_]/)
		.filter(Boolean)
		.map((w) =>
			w.toLowerCase() === "gpt" ? "GPT" : w[0]!.toUpperCase() + w.slice(1),
		)
		.join(" ");
}

/** Display name that shows the current resolution. */
export function aliasDisplayName(alias: string, model: string): string {
	return `${familyTitle(alias)} (latest: ${model})`;
}

/**
 * Find where this extension registered the alias's model: the (provider,
 * model) pair the bridge resolved, i.e. a Pi provider registering that id AND
 * known to serve it from that CLIProxyAPI provider. A same-id model from an
 * unrelated provider is never used. The built-in provider for the key is
 * preferred when several match.
 */
function findTarget(
	a: DiscoveryAlias,
	registered: Map<string, RegisteredProvider>,
): { provider: string; reg: RegisteredProvider; def: ProviderModelConfig } | null {
	const key = a.provider.trim().toLowerCase();
	const preferred = PI_PROVIDER_FOR[key];
	const order = [
		...(preferred ? [preferred] : []),
		...Array.from(registered.keys()).filter((p) => p !== preferred),
	];
	for (const provider of order) {
		if (provider === ALIAS_PROVIDER) continue;
		const reg = registered.get(provider);
		const def = reg?.models.find((m) => m.id === a.model);
		if (reg && def && reg.upstream.get(def.id)?.includes(key)) {
			return { provider, reg, def };
		}
	}
	return null;
}

export interface AliasProvider {
	/** Provider to register, or null when no alias resolves to a registered model. */
	config: ProviderConfig | null;
	/** Alias id → concrete model it pins to. */
	targets: Map<string, ModelRef>;
}

/**
 * Build the `latest` provider from catalogue aliases and what was registered.
 * Pure: the caller registers the result.
 */
export function buildAliasProvider(
	aliases: DiscoveryAlias[] | undefined,
	registered: Map<string, RegisteredProvider>,
	apiKey: string,
): AliasProvider {
	const targets = new Map<string, ModelRef>();
	const models: ProviderModelConfig[] = [];
	let first: RegisteredProvider | null = null;
	for (const a of aliases ?? []) {
		const id = a.alias.toLowerCase();
		if (targets.has(id)) continue;
		const found = findTarget(a, registered);
		if (!found) {
			log.debug(
				`alias ${a.alias} → ${a.model} skipped: model not registered by this extension`,
			);
			continue;
		}
		targets.set(id, { provider: found.provider, id: found.def.id });
		first ??= found.reg;
		models.push({
			...found.def,
			id,
			name: aliasDisplayName(id, found.def.id),
			api: found.def.api ?? found.reg.api,
			baseUrl: found.def.baseUrl ?? found.reg.baseUrl,
		} as ProviderModelConfig);
	}
	if (!first || models.length === 0) return { config: null, targets };
	return {
		config: {
			name: ALIAS_PROVIDER,
			baseUrl: first.baseUrl,
			apiKey,
			authHeader: true,
			api: first.api as ProviderConfig["api"],
			models,
		},
		targets,
	};
}

// --------------------------------------------------------------------------- state

let currentTargets = new Map<string, ModelRef>();
let aliasProviderRegistered = false;
/** When the catalogue behind the current resolutions was fetched (epoch ms). */
let catalogueAt = 0;

/** Age of the catalogue the current resolutions come from; Infinity if none. */
export function aliasCatalogueAgeMs(now = Date.now()): number {
	return catalogueAt > 0 ? now - catalogueAt : Number.POSITIVE_INFINITY;
}

/** Concrete model an alias currently pins to. */
export function aliasTarget(alias: string): ModelRef | undefined {
	return currentTargets.get(alias.toLowerCase());
}

/**
 * The name `latest` belongs to a configured provider: forget the resolutions.
 * If that provider was registered in this pass it already replaced ours;
 * otherwise (disabled, empty, nothing on the proxy) the alias provider this
 * extension registered earlier is removed so its stale entries cannot be
 * selected. A provider this extension does not own is never unregistered.
 */
export function forgetAliases(
	pi: Pick<ExtensionAPI, "unregisterProvider">,
	takenOverByConfigured: boolean,
): void {
	currentTargets = new Map();
	if (aliasProviderRegistered && !takenOverByConfigured) {
		pi.unregisterProvider(ALIAS_PROVIDER);
	}
	aliasProviderRegistered = false;
}

/** Register (or drop) the `latest` provider and remember the resolutions. */
export function applyAliases(
	pi: Pick<ExtensionAPI, "registerProvider" | "unregisterProvider">,
	built: AliasProvider,
	fetchedAt: number = Date.now(),
): number {
	currentTargets = built.targets;
	catalogueAt = fetchedAt;
	if (built.config) {
		pi.registerProvider(ALIAS_PROVIDER, built.config);
		aliasProviderRegistered = true;
		return built.config.models?.length ?? 0;
	}
	if (aliasProviderRegistered) {
		pi.unregisterProvider(ALIAS_PROVIDER);
		aliasProviderRegistered = false;
	}
	return 0;
}

// --------------------------------------------------------------------------- pin

export type PinDecision =
	| { kind: "none" }
	| { kind: "pin"; alias: string; target: ModelRef }
	| { kind: "unresolved"; alias: string };

/** What to do with the session's model: nothing for concrete models. */
export function pinDecision(model: ModelRef | undefined): PinDecision {
	if (!model || model.provider !== ALIAS_PROVIDER) return { kind: "none" };
	const target = aliasTarget(model.id);
	return target
		? { kind: "pin", alias: model.id, target }
		: { kind: "unresolved", alias: model.id };
}

/** session_start reasons that create a session; resume keeps its own model. */
const PIN_ON_START = new Set(["startup", "new", "fork"]);

/** Public event-bus channel other extensions use to ask what an alias stands for. */
export const RESOLVE_ALIAS_CHANNEL = "pi-cliproxyapi:resolve-alias";

type RegistryLookup = { find(provider: string, id: string): unknown; hasConfiguredAuth?(model: never): boolean };

/**
 * The concrete model the session pin would bind for `alias` right now, from the
 * same state the pin reads (local picker targets, else the legacy bridge alias),
 * and only if the live registry still has it with configured credentials — Pi's
 * setModel binds nothing otherwise.
 * Pure: no refresh, no model switch, no binding record, no network.
 */
export function currentAliasTarget(pi: PinApi | EventBusApi, alias: string, registry: RegistryLookup | undefined): ModelRef | null {
	if (!registry) return null;
	const slash = alias.indexOf("/");
	if (slash <= 0 || slash === alias.length - 1) return null;
	const picker = localPicker(pi as PinApi);
	let ref: ModelRef | undefined;
	if (picker) ref = picker.targets.get(alias);
	else {
		const d = pinDecision({ provider: alias.slice(0, slash), id: alias.slice(slash + 1) });
		if (d.kind === "pin") ref = d.target;
	}
	// The alias itself must still be selectable: another extension may have unregistered it.
	if (!ref || !registry.find(alias.slice(0, slash), alias.slice(slash + 1))) return null;
	const model = registry.find(ref.provider, ref.id);
	if (!model || (registry.hasConfiguredAuth && !registry.hasConfiguredAuth(model as never))) return null;
	return { provider: ref.provider, id: ref.id };
}

export interface EventBusApi {
	events?: { on(channel: string, handler: (data: unknown) => void): void | (() => void) };
}

/**
 * Answer `{alias, respond}` queries on RESOLVE_ALIAS_CHANNEL synchronously,
 * during the emit, exactly once. Malformed payloads are ignored. A host
 * without an event bus simply offers no query. `registry` is the live model
 * registry of the current session (undefined before the first session event).
 */
export function registerAliasResolveQuery(pi: EventBusApi, registry: () => RegistryLookup | undefined): void {
	pi.events?.on(RESOLVE_ALIAS_CHANNEL, (data) => {
		let alias: unknown, respond: unknown;
		try {
			if (!data || typeof data !== "object") return;
			({ alias, respond } = data as { alias?: unknown; respond?: unknown });
		} catch { log.debug("alias resolve payload unreadable; ignored"); return; }
		if (typeof alias !== "string" || typeof respond !== "function") return;
		let target: ModelRef | null = null;
		try { target = currentAliasTarget(pi, alias, registry()); } catch { log.debug("alias resolve query failed"); }
		try {
			const result: unknown = (respond as (r: ModelRef | null) => unknown)(target);
			// An async responder's rejection is the caller's bug; never let it go unhandled.
			if (result && typeof (result as { then?: unknown }).then === "function")
				(result as Promise<unknown>).then(undefined, () => log.debug("alias resolve responder rejected"));
		} catch { log.debug("alias resolve responder threw"); }
	});
}

/** The slice of the extension context the pin reads. */
export interface PinContext {
	model?: ModelRef;
	modelRegistry: { find(provider: string, id: string): Model<Api> | undefined };
}

/** The slice of the extension API the pin uses; tests pass a fake. */
export interface PinApi {
	on(
		event: "session_start",
		handler: (event: { reason?: string }, ctx: PinContext) => Promise<void>,
	): void;
	on(
		event: "model_select",
		handler: (event: { model?: ModelRef }, ctx: PinContext) => Promise<void>,
	): void;
	setModel(model: Model<Api>): Promise<boolean>;
}

export interface PinOptions {
	/**
	 * Runs before an alias is resolved, so a stale catalogue can be refreshed
	 * first. It must bound its own wait; failures leave the last known
	 * resolution in place.
	 */
	beforePin?: () => Promise<void>;
}

/**
 * Pin `latest/*` to the concrete model on session start and model selection.
 *
 * pi.setModel fires model_select again with the concrete model, for which the
 * handler is a no-op, so the recursion ends after one hop; the in-flight flag
 * covers a host that would report the alias again mid-switch.
 */
export function registerAliasPin(pi: PinApi, opts: PinOptions = {}): void {
	let pinning = false;

	const pin = async (model: ModelRef | undefined, ctx: PinContext) => {
		if (pinning) return;
		const picker=localPicker(pi);
		if (!model) return;
		const alias = `${model.provider}/${model.id}`;
		if (picker ? !picker.targets.has(alias) : pinDecision(model).kind === "none") return;
		try { await opts.beforePin?.(); } catch (err) { log.debug("alias refresh before pin failed:",err); }
		// A stale-cache refresh can commit the legacy migration while this pin
		// waits. Use the post-refresh picker, not the pre-refresh legacy target.
		const live = localPicker(pi);
		if (live || picker) {
			const ref = live?.targets.get(alias);
			if (!live || !ref || (picker && live.dir !== picker.dir)) return;
			const concrete = ctx.modelRegistry.find(ref.provider,ref.id);
			if (!concrete) return;
			try {
				if (await pi.setModel(concrete)) recordBinding(live.dir,{...ref,alias});
			} catch (err) { log.warn(`could not bind ${alias}:`,err); }
			return;
		}
		const d = pinDecision(model);
		if (d.kind === "none") return;
		if (d.kind === "unresolved") {
			log.warn(
				`${ALIAS_PROVIDER}/${d.alias} does not resolve to a model right now; keeping it as selected`,
			);
			return;
		}
		const concrete = ctx.modelRegistry.find(d.target.provider, d.target.id);
		if (!concrete) {
			log.warn(
				`${ALIAS_PROVIDER}/${d.alias} resolves to ${d.target.provider}/${d.target.id}, which is not available; keeping the alias`,
			);
			return;
		}
		pinning = true;
		try {
			const ok = await pi.setModel(concrete);
			if (!ok) {
				log.warn(
					`could not switch ${ALIAS_PROVIDER}/${d.alias} to ${d.target.provider}/${d.target.id}: no credentials`,
				);
				return;
			}
			log.debug(
				`pinned ${ALIAS_PROVIDER}/${d.alias} to ${d.target.provider}/${d.target.id}`,
			);
		} catch (err) {
			log.warn(
				`could not switch ${ALIAS_PROVIDER}/${d.alias} to ${d.target.provider}/${d.target.id}:`,
				(err as Error).message,
			);
		} finally {
			pinning = false;
		}
	};

	pi.on("session_start", async (event, ctx) => {
		if (!PIN_ON_START.has(event?.reason ?? "")) return;
		await pin(ctx.model, ctx);
	});

	pi.on("model_select", async (event, ctx) => {
		await pin(event?.model ?? ctx.model, ctx);
	});
}
