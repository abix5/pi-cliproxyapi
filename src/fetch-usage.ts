// Usage client.
//
// Quota comes from one of two sources:
//
//   - the pi-bridge plugin inside CLIProxyAPI, authenticated with the ordinary
//     API key already used for model calls, or
//   - the legacy standalone sidecar at /api/usage, authenticated with a
//     separate usage key.
//
// The plugin is preferred and probed first; the sidecar remains supported so a
// server can be migrated without changing the client in lockstep. Results are
// cached in memory; callers pass `force: true` to bypass it.

import type { ProxyConfig } from "./config.ts";
import { resolveConfigValue } from "./config.ts";
import { PLUGIN_USER_AGENT } from "./fetch-models.ts";
import { cacheNamespace } from "./cache-namespace.ts";
import { log } from "./log.ts";

const REQUEST_TIMEOUT_MS = 15_000;

/** Response contract this client is written against. */
export const PREFERRED_CONTRACT = 2;

/** Header the bridge reads to select a contract, and echoes back. */
export const CONTRACT_HEADER = "X-Pi-Contract";

/** Routes served by the pi-bridge plugin inside CLIProxyAPI. */
const PLUGIN_BASE = "/v0/resource/plugins/pi-bridge";
const PLUGIN_USAGE_PATH = `${PLUGIN_BASE}/usage`;
/** Path used while the plugin was in testing; kept for older deployments. */
const PLUGIN_USAGE_PATH_LEGACY = `${PLUGIN_BASE}/dev/usage`;
const SIDECAR_USAGE_PATH = "/api/usage";

/** Where a usage document came from. */
export type UsageSource = "plugin" | "sidecar";

/**
 * Contract v2 only: burn pace of a quota window, computed by the bridge from its
 * own history. Absent until the bridge has enough samples, and on old bridges.
 */
export interface UsagePace {
	/** Burn rate divided by the sustainable rate (remaining / time to reset). */
	multiplier: number;
	/** Fraction of the window spent per hour. */
	burnPerHour: number;
	/** RFC 3339 projection of exhaustion; absent when nothing is being spent. */
	exhaustAt?: string;
	/** Minutes of history the estimate is based on. */
	sampleMinutes: number;
}

export interface UsageGroup {
	id: string;
	label: string;
	remainingFraction: number;
	resetTime: string | null;
	models?: string[];
	pace?: UsagePace;
}

/** Contract v2 only: the account that served the session's last request. */
export interface UsageLastServed {
	authIndex: string;
	/** Usage-API provider key, e.g. `claude`; may be empty. */
	provider: string;
	/** RFC 3339 time of the request. */
	at: string;
}

/** Contract v2 only: which account the bridge has bound the Pi session to. */
export interface UsageSession {
	/** Absent in a session-only answer that carries just `lastServed`. */
	status?: "bound" | "unbound" | "ambiguous" | "unsupported";
	authIndex?: string;
	lastServed?: UsageLastServed;
}

/** Contract v2 only: how the router spreads requests over an account tier. */
export type RoutingStrategy = "round-robin" | "weighted-round-robin" | "fill-first";

/** Contract v2 only: where an account stands in the router's current choice. */
export interface UsageAccountRouting {
	/** The account belongs to the tier the router currently dispatches to. */
	active: boolean;
	/**
	 * Fraction (0..1) of the tier's requests the account receives. Absent when
	 * the bridge sent none or an invalid one, which is not the same as an
	 * explicit 0 (fill-first: in the tier, but receiving nothing).
	 */
	share?: number;
}

export interface UsageAccount {
	provider: string;
	account: string;
	authIndex: string;
	label: string;
	status: string;
	disabled: boolean;
	unavailable: boolean;
	success: number;
	failed: number;
	lastRequestAt: string | null;
	supported: boolean;
	error?: string;
	groups?: UsageGroup[];
	/** Contract v2 only: routing priority, higher first (0 when unset). */
	priority?: number;
	/** Contract v2 only: weight within its priority tier (1 when unset). */
	weight?: number;
	/** Contract v2 only: the account's place in the current routing tier. */
	routing?: UsageAccountRouting;
}

export interface UsageDocument {
	schemaVersion: number;
	generatedAt: string;
	accounts: UsageAccount[];
	unsupportedProviders: string[];
	/** Contract v2 only: server-side cache provenance. */
	cache?: { updatedAt: string; stale: boolean; ttlMs: number };
	/** Contract v2 only: which key the server authenticated. */
	client?: { keyHint: string };
	/** Contract v2 only, when the request named a session: its bound account. */
	session?: UsageSession;
	/** Contract v2 only: the router's strategy. */
	routing?: { strategy: RoutingStrategy };
}

interface CacheEntry {
	fetchedAt: number;
	doc: UsageDocument;
	source: UsageSource;
	contract: number;
	/** Session query the document was fetched with; its `session` field depends on it. */
	query: string;
	/** Proxy origin + key digest it was fetched for; another pair is a miss. */
	namespace: string;
}

/** The Pi session asking for usage, so the bridge can report its bound account. */
export interface UsageSessionQuery {
	id: string;
	model?: string;
}

/** Query string carrying the session and model, or "" when there is none. */
export function sessionQueryString(session?: UsageSessionQuery): string {
	if (!session?.id) return "";
	const q = new URLSearchParams({ session: session.id });
	if (session.model) q.set("model", session.model);
	return `?${q.toString()}`;
}

/** The proxy API key; it may be a `!command` reference, so it is run. */
export function resolveProxyApiKey(cfg: ProxyConfig): string {
	return cfg.proxy.apiKey ? resolveConfigValue(cfg.proxy.apiKey) : "";
}

/**
 * The cache namespace of usage data for this configuration: the proxy origin
 * and the digest of both client keys. `apiKey` is resolved from the config
 * unless the caller already holds it; a caller that fetches must pass the
 * key it sends, so the result is cached under the key that produced it.
 */
export function usageNamespace(
	cfg: ProxyConfig,
	resolvedUsageKey: string,
	apiKey: string = resolveProxyApiKey(cfg),
): string {
	return cacheNamespace(cfg.proxy.endpoint, apiKey, resolvedUsageKey);
}

let cache: CacheEntry | null = null;
// One cache slot: only the newest started request may publish into it.
let cacheGeneration = 0;

export function clearUsageCache(): void {
	cacheGeneration++;
	cache = null;
}

/** Which source served the cached document, if any. */
export function lastUsageSource(): UsageSource | null {
	return cache?.source ?? null;
}

/** Which contract the cached document was served under, if any. */
export function lastUsageContract(): number | null {
	return cache?.contract ?? null;
}

async function getJSON(
	url: string,
	headers: Record<string, string>,
): Promise<Response> {
	const ctrl = new AbortController();
	const timer = setTimeout(
		() => ctrl.abort(new Error("timeout")),
		REQUEST_TIMEOUT_MS,
	);
	try {
		return await fetch(url, {
			headers: {
				...headers,
				Accept: "application/json",
				"User-Agent": PLUGIN_USER_AGENT,
			},
			signal: ctrl.signal,
		});
	} finally {
		clearTimeout(timer);
	}
}

function parseUsage(body: unknown, origin: string): UsageDocument {
	const doc = sanitizeUsageDocument(body);
	if (!doc) throw new Error(`${origin} returned unexpected payload shape`);
	return doc;
}

// --------------------------------------------------------------------------- sanitizing
//
// The document reaches the footer and the Usage tab from the network and from
// a file other processes write. Both renderers run inside Pi event handlers,
// so the shape is enforced once at ingress: an invalid envelope is rejected
// (callers keep the last good document), invalid entries are skipped, and
// malformed optional fields are omitted. Non-finite numbers count as absent.

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

function finite(v: unknown): number | undefined {
	return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function str(v: unknown): string | undefined {
	return typeof v === "string" ? v : undefined;
}

function sanitizePace(v: unknown): UsagePace | undefined {
	if (!isObj(v)) return undefined;
	const multiplier = finite(v.multiplier);
	const burnPerHour = finite(v.burnPerHour);
	if (multiplier === undefined || burnPerHour === undefined) return undefined;
	const pace: UsagePace = {
		multiplier,
		burnPerHour,
		sampleMinutes: finite(v.sampleMinutes) ?? 0,
	};
	const exhaustAt = str(v.exhaustAt);
	if (exhaustAt && Number.isFinite(Date.parse(exhaustAt))) {
		pace.exhaustAt = exhaustAt;
	}
	return pace;
}

function sanitizeGroup(v: unknown): UsageGroup | null {
	if (!isObj(v)) return null;
	const id = str(v.id);
	const remainingFraction = finite(v.remainingFraction);
	if (!id || remainingFraction === undefined) return null;
	const g: UsageGroup = {
		id,
		label: str(v.label) ?? id,
		remainingFraction,
		resetTime: str(v.resetTime) ?? null,
	};
	if (Array.isArray(v.models)) {
		g.models = v.models.filter((m): m is string => typeof m === "string");
	}
	const pace = sanitizePace(v.pace);
	if (pace) g.pace = pace;
	return g;
}

function sanitizeAccount(v: unknown): UsageAccount | null {
	if (!isObj(v)) return null;
	const provider = str(v.provider);
	if (!provider) return null;
	const account = str(v.account) ?? "";
	const authIndex =
		str(v.authIndex) ?? (finite(v.authIndex) !== undefined ? String(v.authIndex) : "");
	const a: UsageAccount = {
		provider,
		account,
		authIndex,
		label: str(v.label) ?? (account || authIndex || provider),
		status: str(v.status) ?? "",
		disabled: v.disabled === true,
		unavailable: v.unavailable === true,
		success: finite(v.success) ?? 0,
		failed: finite(v.failed) ?? 0,
		lastRequestAt: str(v.lastRequestAt) ?? null,
		supported: v.supported === true,
	};
	const error = str(v.error);
	if (error) a.error = error;
	if (Array.isArray(v.groups)) {
		a.groups = v.groups
			.map(sanitizeGroup)
			.filter((g): g is UsageGroup => g !== null);
	}
	const priority = finite(v.priority);
	if (priority !== undefined) a.priority = priority;
	const weight = finite(v.weight);
	if (weight !== undefined) a.weight = weight;
	if (isObj(v.routing) && typeof v.routing.active === "boolean") {
		const share = finite(v.routing.share);
		a.routing = { active: v.routing.active };
		if (share !== undefined) a.routing.share = Math.max(0, Math.min(1, share));
	}
	return a;
}

const STRATEGIES = new Set(["round-robin", "weighted-round-robin", "fill-first"]);

function sanitizeLastServed(v: unknown): UsageLastServed | undefined {
	if (!isObj(v)) return undefined;
	const authIndex =
		str(v.authIndex) ?? (finite(v.authIndex) !== undefined ? String(v.authIndex) : "");
	const at = str(v.at);
	if (!authIndex || !at || !Number.isFinite(Date.parse(at))) return undefined;
	return { authIndex, provider: str(v.provider) ?? "", at };
}

const SESSION_STATUSES = new Set(["bound", "unbound", "ambiguous", "unsupported"]);

/** A session binding, or undefined when it is not one. */
export function sanitizeUsageSession(v: unknown): UsageSession | undefined {
	if (!isObj(v)) return undefined;
	// Status and lastServed are independent: either alone is valid data.
	const s: UsageSession = {};
	if (SESSION_STATUSES.has(v.status as string)) {
		s.status = v.status as UsageSession["status"];
	}
	const authIndex = str(v.authIndex);
	if (authIndex && s.status) s.authIndex = authIndex;
	const lastServed = sanitizeLastServed(v.lastServed);
	if (lastServed) s.lastServed = lastServed;
	return s.status || s.lastServed ? s : undefined;
}

/**
 * A well-formed usage document built from untrusted JSON, or null when the
 * envelope itself is unusable (wrong schema, no account list).
 */
export function sanitizeUsageDocument(body: unknown): UsageDocument | null {
	if (!isObj(body) || body.schemaVersion !== 1 || !Array.isArray(body.accounts)) {
		return null;
	}
	const doc: UsageDocument = {
		schemaVersion: 1,
		generatedAt: str(body.generatedAt) ?? "",
		accounts: body.accounts
			.map(sanitizeAccount)
			.filter((a): a is UsageAccount => a !== null),
		unsupportedProviders: Array.isArray(body.unsupportedProviders)
			? body.unsupportedProviders.filter((p): p is string => typeof p === "string")
			: [],
	};
	const c = body.cache;
	if (
		isObj(c) &&
		typeof c.updatedAt === "string" &&
		typeof c.stale === "boolean" &&
		finite(c.ttlMs) !== undefined
	) {
		doc.cache = { updatedAt: c.updatedAt, stale: c.stale, ttlMs: c.ttlMs as number };
	}
	if (isObj(body.client) && typeof body.client.keyHint === "string") {
		doc.client = { keyHint: body.client.keyHint };
	}
	const session = sanitizeUsageSession(body.session);
	if (session) doc.session = session;
	if (isObj(body.routing) && STRATEGIES.has(body.routing.strategy as string)) {
		doc.routing = { strategy: body.routing.strategy as RoutingStrategy };
	}
	return doc;
}

export async function fetchUsage(
	cfg: ProxyConfig,
	resolvedUsageKey: string,
	opts: {
		force?: boolean;
		session?: UsageSessionQuery;
		/**
		 * The resolved proxy key to send. A caller that caches the result
		 * passes the key its namespace was computed from; otherwise the key is
		 * resolved here.
		 */
		apiKey?: string;
	} = {},
): Promise<UsageDocument> {
	const query = sessionQueryString(opts.session);
	// The key may be a `!command` reference, so it must be resolved before use.
	const apiKey = opts.apiKey ?? resolveProxyApiKey(cfg);
	const namespace = usageNamespace(cfg, resolvedUsageKey, apiKey);
	if (
		!opts.force &&
		cache &&
		cache.namespace === namespace &&
		cache.query === query &&
		Date.now() - cache.fetchedAt < cfg.usageCacheTtlMs
	) {
		return cache.doc;
	}

	const generation = ++cacheGeneration;
	let origin: string;
	try {
		origin = new URL(cfg.proxy.endpoint).origin;
	} catch {
		throw new Error(`proxy.endpoint is not a valid URL: ${cfg.proxy.endpoint}`);
	}

	// Preferred path: the plugin, using the key already configured for models.
	if (apiKey) {
		try {
			const { doc, contract } = await fetchFromPlugin(origin, apiKey, query);
			if (generation === cacheGeneration) cache = {
				fetchedAt: Date.now(),
				doc,
				source: "plugin",
				contract,
				query,
				namespace,
			};
			log.debug(
				`usage fetched from plugin (contract v${contract}), accounts:`,
				doc.accounts.length,
			);
			return doc;
		} catch (err) {
			// Fall back only when a usage key exists; otherwise surface the error
			// rather than silently reporting "no quota configured".
			if (!resolvedUsageKey) throw err;
			log.debug("plugin usage unavailable, falling back to sidecar:", err);
		}
	}

	if (!resolvedUsageKey) {
		throw new Error(
			"no usage source available: set proxy.apiKey for the pi-bridge plugin, or proxy.usageKey for the legacy sidecar",
		);
	}

	const doc = await fetchFromSidecar(origin, resolvedUsageKey);
	// The sidecar predates contracts and only ever served the v1 shape.
	if (generation === cacheGeneration) cache = {
		fetchedAt: Date.now(),
		doc,
		source: "sidecar",
		contract: 1,
		query,
		namespace,
	};
	log.debug("usage fetched from sidecar, accounts:", doc.accounts.length);
	return doc;
}

/**
 * Ask the bridge for the newest contract this client understands.
 *
 * A bridge that predates contracts ignores the header and answers with the v1
 * document; it is detected by the absent echo, and its response is used as-is.
 * That keeps a new client working against an old bridge without a second
 * round-trip or a version probe.
 */
async function fetchFromPlugin(
	origin: string,
	apiKey: string,
	query: string,
): Promise<{ doc: UsageDocument; contract: number }> {
	const headers = {
		Authorization: `Bearer ${apiKey}`,
		[CONTRACT_HEADER]: String(PREFERRED_CONTRACT),
	};

	// Bridges that predate session binding ignore the extra query parameters.
	let resp = await getJSON(
		new URL(PLUGIN_USAGE_PATH + query, origin).toString(),
		headers,
	);
	if (resp.status === 404) {
		// Older bridge: only the testing path exists.
		resp = await getJSON(
			new URL(PLUGIN_USAGE_PATH_LEGACY + query, origin).toString(),
			headers,
		);
	}
	if (!resp.ok) {
		throw new Error(`pi-bridge usage returned ${resp.status}`);
	}

	const doc = parseUsage(await resp.json(), "pi-bridge usage");
	const echoed = Number.parseInt(resp.headers.get(CONTRACT_HEADER) ?? "", 10);
	const contract = Number.isNaN(echoed) ? 1 : echoed;
	return { doc, contract };
}

async function fetchFromSidecar(
	origin: string,
	usageKey: string,
): Promise<UsageDocument> {
	const resp = await getJSON(new URL(SIDECAR_USAGE_PATH, origin).toString(), {
		"X-Plugin-Key": usageKey,
	});
	if (!resp.ok) {
		throw new Error(`/api/usage returned ${resp.status}`);
	}
	return parseUsage(await resp.json(), "/api/usage");
}
