// Footer quota segment: when to paint it and from what.
//
// Pi awaits `model_select` (and the other event handlers), and the concrete
// selection that pins a `latest/*` alias runs inside one. So the footer never
// waits on the bridge: every update paints from the shared file cache at once
// and refreshes over the network in the background. A background result is
// applied only if it still belongs to what the footer shows — the same Pi
// session, model and UI — so a slow response for the previous model can never
// repaint the footer after a switch.

import type { ProxyConfig } from "./config.ts";
import type { UsageDocument, UsageSessionQuery } from "./fetch-usage.ts";
import { fetchUsage, resolveProxyApiKey, usageNamespace } from "./fetch-usage.ts";
import { log } from "./log.ts";
import { providerToUsageKey, renderQuotaSegment } from "./status-quota.ts";
import {
	isUsageFresh,
	readUsageCache,
	acquireUsageLock,
	releaseUsageLock,
	writeUsageCache,
} from "./usage-shared-cache.ts";

/** Status-line key. The leading "0" makes it sort before alphabetic keys so
 * the quota segment appears first on the footer's extension-status line. */
export const QUOTA_STATUS_KEY = "0quota";

type ThemeColor = "success" | "warning" | "error" | "dim";

export interface QuotaUi {
	theme: { fg(color: ThemeColor, text: string): string };
	setStatus(key: string, text: string | undefined): void;
}

/** What the footer is about: one session's model, shown in one UI. */
export interface QuotaTarget {
	ui: QuotaUi;
	model?: { provider: string; id?: string };
	sessionId?: string;
}

export interface QuotaSource {
	/** The cached document for the session, without any network. */
	cached(session?: UsageSessionQuery): UsageDocument | null;
	/** The document after refreshing it over the network if needed. */
	load(
		session?: UsageSessionQuery,
		opts?: { staleAfterMs?: number },
	): Promise<UsageDocument | null>;
}

/**
 * Fetch usage data through the shared file cache: if the on-disk cache is
 * fresh, return it without any network call; otherwise acquire a
 * cross-process lock and fetch at most once. Returns the best available doc
 * (possibly stale) or null on failure. Never rejects.
 */
export async function loadUsageCached(
	cfg: ProxyConfig,
	resolvedUsageKey: string,
	opts: {
		session?: UsageSessionQuery;
		staleAfterMs?: number;
		/**
		 * The resolved proxy key, when the caller already holds it (avoids
		 * re-running a `!command` key). The same key is sent with the fetch
		 * and names the cache namespace, so a key that changes between calls
		 * can never publish one key's answer under another key's namespace.
		 */
		apiKey?: string;
	} = {},
): Promise<UsageDocument | null> {
	const apiKey = opts.apiKey ?? resolveProxyApiKey(cfg);
	const ns = usageNamespace(cfg, resolvedUsageKey, apiKey);
	const cached = readUsageCache(ns, opts.session);
	// The document is shared, but the session binding is this session's own: a
	// fresh document fetched by another instance still needs one fetch of ours.
	const sessionKnown = !opts.session || cached?.sessionFresh === true;
	const fresh =
		cached !== null &&
		(opts.staleAfterMs === undefined
			? isUsageFresh(cached.ageMs)
			: cached.ageMs < opts.staleAfterMs);
	if (cached && fresh && sessionKnown) return cached.doc;
	// Stale or missing — try to become the fetcher.
	const lock = acquireUsageLock();
	if (lock.state === "busy") {
		// Another instance is fetching; serve what is cached.
		return cached?.doc ?? null;
	}
	if (lock.state === "unavailable") {
		// The cache directory refuses files: continue without the shared
		// cache, throttled by the in-process cache instead.
		try {
			return await fetchUsage(cfg, resolvedUsageKey, { session: opts.session, apiKey });
		} catch (e) {
			log.debug("usage fetch failed without shared cache:", (e as Error).message);
			return cached?.doc ?? null;
		}
	}
	const token = lock.token;
	const startedAt = Date.now();
	try {
		const doc = await fetchUsage(cfg, resolvedUsageKey, {
			force: true,
			session: opts.session,
			apiKey,
		});
		await writeUsageCache(ns, doc, opts.session, startedAt);
		// Read back: the file may hold a newer document, and the binding rules
		// (expiry) are applied in one place.
		return readUsageCache(ns, opts.session)?.doc ?? doc;
	} catch (e) {
		log.debug("usage fetch failed in shared cache:", (e as Error).message);
		return readUsageCache(ns, opts.session)?.doc ?? null;
	} finally {
		releaseUsageLock(token);
	}
}

/** The shared-file source used by the extension. */
export function sharedCacheSource(
	cfg: ProxyConfig,
	resolvedUsageKey: string,
): QuotaSource {
	// Resolved once and used for every fetch, cache read and publication: the
	// configuration is fixed for the process, and a `!command` key whose
	// output changes takes effect on reload, as for model calls.
	const apiKey = resolveProxyApiKey(cfg);
	const namespace = usageNamespace(cfg, resolvedUsageKey, apiKey);
	return {
		cached: (session) => readUsageCache(namespace, session)?.doc ?? null,
		load: (session, opts) =>
			loadUsageCached(cfg, resolvedUsageKey, { session, ...opts, apiKey }),
	};
}

function targetKey(t: QuotaTarget): string {
	return `${t.sessionId ?? ""}\u0000${t.model?.provider ?? ""}\u0000${t.model?.id ?? ""}`;
}

interface ResizeTerminal {
	readonly columns?: number;
	on(event: "resize", listener: () => void): unknown;
	off(event: "resize", listener: () => void): unknown;
}

export interface QuotaFooter {
	/** Subscribe for UI sessions only; repeated starts replace the listener. */
	watchResize(enabled: boolean): void;
	/**
	 * Paint the footer for the target from the cache now and, with `fetch`,
	 * refresh it in the background. Returns the background work so tests can
	 * wait for it; event handlers must not await it.
	 */
	update(
		target: QuotaTarget,
		opts?: {
			fetch?: boolean;
			staleAfterMs?: number;
			/** Skip the network if a refresh is already pending (timer ticks). */
			unlessBusy?: boolean;
		},
	): Promise<void>;
	/** Repaint what the footer currently shows from the cache (clock tick). */
	repaint(): void;
	/** The UI is going away: drop the target and any pending results. */
	reset(): void;
}

export function createQuotaFooter(
	source: QuotaSource,
	clock: () => number = () => Date.now(),
	terminal?: ResizeTerminal,
): QuotaFooter {
	let current: QuotaTarget | null = null;
	let currentKey = "";
	/** Sequence of background loads; an older one never overwrites a newer one. */
	let seq = 0;
	let appliedSeq = 0;
	let pendingLoads = 0;

	const sessionOf = (t: QuotaTarget): UsageSessionQuery | undefined =>
		t.sessionId ? { id: t.sessionId, model: t.model?.id } : undefined;

	const paint = (t: QuotaTarget, doc: UsageDocument | null) => {
		let text: string | undefined;
		try {
			text =
				doc && t.model
					? (renderQuotaSegment(doc, t.model.provider, t.ui.theme, t.model.id, clock(), terminal?.columns) ??
						undefined)
					: undefined;
		} catch (err) {
			log.debug("quota render failed:", (err as Error).message);
			text = undefined;
		}
		try {
			t.ui.setStatus(QUOTA_STATUS_KEY, text);
		} catch (err) {
			// A replaced session's UI throws; the new session repaints itself.
			log.debug("quota status update skipped:", (err as Error).message);
		}
	};

	const paintFromCache = (t: QuotaTarget) => {
		let doc: UsageDocument | null = null;
		try {
			doc = t.model ? source.cached(sessionOf(t)) : null;
		} catch (err) {
			log.debug("quota cache read failed:", (err as Error).message);
		}
		paint(t, doc);
	};

	const isCurrent = (t: QuotaTarget, key: string) =>
		current !== null && current.ui === t.ui && currentKey === key;

	const repaint = () => { if (current) paintFromCache(current); };
	return {
		watchResize(enabled) {
			terminal?.off("resize", repaint);
			if (enabled) terminal?.on("resize", repaint);
		},
		update(target, opts = {}) {
			// Copy the model: ctx.model is a live getter.
			const t: QuotaTarget = {
				ui: target.ui,
				sessionId: target.sessionId,
				model: target.model
					? { provider: target.model.provider, id: target.model.id }
					: undefined,
			};
			const key = targetKey(t);
			current = t;
			currentKey = key;
			paintFromCache(t);
			// Nothing to fetch for a model without quota windows.
			if (!opts.fetch || !t.model || !providerToUsageKey(t.model.provider)) {
				return Promise.resolve();
			}
			if (opts.unlessBusy && pendingLoads > 0) return Promise.resolve();
			const mine = ++seq;
			pendingLoads++;
			return source
				.load(sessionOf(t), { staleAfterMs: opts.staleAfterMs })
				.finally(() => {
					pendingLoads--;
				})
				.then(
					(doc) => {
						if (!isCurrent(t, key) || mine < appliedSeq) return;
						appliedSeq = mine;
						paint(t, doc);
					},
					(err) => {
						log.debug("quota refresh failed:", (err as Error).message);
					},
				);
		},
		repaint,
		reset() {
			terminal?.off("resize", repaint);
			current = null;
			currentKey = "";
		},
	};
}
