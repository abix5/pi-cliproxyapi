/**
 * pi-cliproxyapi — Pi extension that manages model providers through a single
 * CliProxyAPI endpoint with one corporate key.
 *
 * On factory boot we:
 *   1. load ~/.pi/agent/pi-cliproxyapi/config.json (migrates legacy config; defaults if missing)
 *   2. fetch discovery (well-known → fall back to /v1/models)
 *   3. call pi.registerProvider for each enabled built-in + custom provider
 *   4. register slash command /cliproxy (optional arg: settings)
 *      (refresh, usage, and diagnostics are tabs/actions inside the hub)
 *   5. register status-line quota segment (shared file cache, see usage-shared-cache)
 *
 * All discovery + apply errors are logged but never abort extension load —
 * a missing/broken proxy must not prevent Pi from starting.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import fs from "node:fs";
import path from "node:path";

import { localPicker } from "./src/local-picker.ts";
import { aliasCatalogueAgeMs, registerAliasPin, registerAliasResolveQuery } from "./src/aliases.ts";
import { applyAll } from "./src/apply.ts";
import { discoveryNamespace, readDiscoveryCache, writeDiscoveryCache } from "./src/cache.ts";
import { registerCommands } from "./src/commands.ts";
import { loadConfig, resolveConfigValue } from "./src/config.ts";
import { detectConflicts } from "./src/conflicts.ts";
import { fetchDiscovery } from "./src/fetch-models.ts";
import {
	lastUsageContract,
	lastUsageSource,
	PREFERRED_CONTRACT,
} from "./src/fetch-usage.ts";
import { log, setLogSink } from "./src/log.ts";
import { SESSION_BINDING_TTL_MS } from "./src/usage-shared-cache.ts";
import {
	createQuotaFooter,
	type QuotaTarget,
	sharedCacheSource,
} from "./src/quota-footer.ts";

/** Minimum gap between network fetches triggered by turn_end, even if the
 * shared file cache is stale (prevents burst fetches during rapid turns). */
const TURN_FETCH_DEBOUNCE_MS = 5_000;
/** Footer repaint interval: the countdown shows minutes. */
export const QUOTA_TICK_MS = 30_000;

/** Guards the legacy-source warning so it appears once per session. */
let legacyUsageWarned = false;

/** Where an operator learns how to install or update the bridge plugin. */
const BRIDGE_DOCS_URL = "https://github.com/abix5/pi-cliproxyapi#pi-bridge";

/** Pi's taskflow children run in JSON/print mode and need providers only. */
export function isHeadlessRun(argv = process.argv): boolean {
	const modeIndex = argv.indexOf("--mode");
	const mode = modeIndex >= 0 ? argv[modeIndex + 1] : undefined;
	return (
		mode === "json" ||
		mode === "print" ||
		argv.includes("-p") ||
		argv.includes("--print")
	);
}

/**
 * Refresh discovery over the network after the cached copy was applied.
 *
 * The extension handle captured at startup becomes invalid once pi replaces or
 * reloads the session, so a slow refresh that finishes afterwards must not try
 * to register providers with it. That case is expected, not an error.
 * The config is read from disk when the fetch starts and again just before
 * the apply, never taken from startup: a hub save made in between must not be
 * overwritten by an older generation of the filters. A save that changed the
 * endpoint or key in the meantime applies its own catalogue, so this one is
 * dropped.
 *
 * Resolves true when a fresh catalogue was applied (false when its aliases
 * had to be carried over from the cache). Never rejects.
 */
async function revalidateDiscovery(pi: ExtensionAPI): Promise<boolean> {
	try {
		const atFetch = loadConfig();
		const key = resolveConfigValue(atFetch.proxy.apiKey);
		if (!key) return false;
		const fresh = await fetchDiscovery(atFetch, key, false);
		const current = loadConfig();
		if (
			current.proxy.endpoint !== atFetch.proxy.endpoint ||
			current.proxy.providerPrefix !== atFetch.proxy.providerPrefix ||
			resolveConfigValue(current.proxy.apiKey) !== key
		) {
			log.debug("discovery revalidate dropped: proxy settings changed meanwhile");
			return false;
		}
		writeDiscoveryCache(discoveryNamespace(current, key), fresh);
		await applyAll(pi, current, fresh, { live: true });
		log.debug("discovery revalidated from network");
		// Aliases carried over from an older catalogue are not fresh: report
		// failure so the pin does not wait for another refresh right away.
		return fresh.aliasesFetchedAt === undefined;
	} catch (e) {
		const message = (e as Error).message ?? "";
		if (message.includes("stale after session replacement")) {
			log.debug("discovery revalidate skipped: session was replaced");
			return false;
		}
		log.warn("background discovery revalidate failed:", message);
		return false;
	}
}

/**
 * Alias freshness policy. A `latest/*` resolution older than this is
 * revalidated before a session is pinned with it, waiting at most
 * ALIAS_REFRESH_WAIT_MS; if the bridge cannot answer in time the last known
 * resolution is used (deliberate offline fallback). A failed attempt is not
 * repeated for ALIAS_RETRY_MS, so an offline bridge costs one wait, not one
 * per selection.
 */
export const ALIAS_MAX_AGE_MS = 30 * 60_000;
export const ALIAS_REFRESH_WAIT_MS = 8_000;
const ALIAS_RETRY_MS = 60_000;

/** Resolve after `ms` without keeping the process alive. */
function delay(ms: number): Promise<void> {
	return new Promise((resolve) => {
		const t = setTimeout(resolve, ms);
		(t as { unref?: () => void }).unref?.();
	});
}

/** Single-flight catalogue refresh shared by boot revalidation and the pin. */
function createDiscoveryRefresher(run: () => Promise<boolean>, age: () => number) {
	let inFlight: Promise<boolean> | null = null;
	let lastFailureAt = 0;
	const start = (): Promise<boolean> => {
		inFlight ??= run().then((ok) => {
			inFlight = null;
			if (!ok) lastFailureAt = Date.now();
			return ok;
		});
		return inFlight;
	};
	return {
		start,
		/** Make the alias resolutions fresh if possible, within a bounded wait. */
		async ensureAliasesFresh(): Promise<void> {
			if (age() < ALIAS_MAX_AGE_MS) return;
			if (!inFlight && Date.now() - lastFailureAt < ALIAS_RETRY_MS) return;
			await Promise.race([start(), delay(ALIAS_REFRESH_WAIT_MS)]);
		},
	};
}

/** Warn once per session when quota still comes from a pre-contract source, so
 * a deprecated path is visible rather than silently permanent. */
function warnIfLegacyUsageSource(ui: {
	notify(message: string, level: "info" | "warning" | "error"): void;
}): void {
	if (legacyUsageWarned) return;
	const source = lastUsageSource();
	const contract = lastUsageContract();
	if (source === null) return;

	if (source === "sidecar") {
		legacyUsageWarned = true;
		ui.notify(
			"quota is served by the legacy pi-cliproxyapi-wellknown sidecar. " +
				"Install the pi-bridge plugin in CLIProxyAPI to use your normal API key " +
				`and drop proxy.usageKey: ${BRIDGE_DOCS_URL}`,
			"warning",
		);
		return;
	}
	if (contract !== null && contract < PREFERRED_CONTRACT) {
		legacyUsageWarned = true;
		ui.notify(
			`the pi-bridge plugin answered with contract v${contract}; this extension ` +
				`prefers v${PREFERRED_CONTRACT}. Quota still works, but update the plugin ` +
				`in CLIProxyAPI for cache and account details: ${BRIDGE_DOCS_URL}`,
			"warning",
		);
	}
}

/** The Pi session id, or undefined when the session manager cannot tell. */
function sessionIdOf(ctx: {
	sessionManager?: { getSessionId?(): string };
}): string | undefined {
	try {
		return ctx.sessionManager?.getSessionId?.() || undefined;
	} catch {
		return undefined;
	}
}

/**
 * True when THIS module is the globally-installed copy (its file lives under a
 * `node_modules` tree), as opposed to a working-tree checkout.
 */
function isInstalledCopy(): boolean {
	try {
		return import.meta.url.includes("/node_modules/");
	} catch {
		return false;
	}
}

/**
 * True when the current project is a dev checkout of this extension that loads
 * its own working-tree source through `.pi/extensions/cliproxyapi.ts`.
 */
function localDevLoaderPresent(cwd: string): boolean {
	try {
		return (
			fs.existsSync(path.join(cwd, ".pi", "extensions", "cliproxyapi.ts")) &&
			fs.existsSync(path.join(cwd, "src", "fetch-usage.ts"))
		);
	} catch {
		return false;
	}
}

export default async function cliproxyapi(pi: ExtensionAPI): Promise<void> {
	// Mode guard: inside this extension's own checkout the project-local loader
	// already supplies the working-tree source. If the published package is also
	// installed globally, both copies would load in one process and register the
	// same providers twice, so the installed copy stands down and the dev source
	// wins.
	if (isInstalledCopy() && localDevLoaderPresent(process.cwd())) {
		return;
	}

	const headless = isHeadlessRun();

	// Route later messages through pi's notification channel. Startup runs before
	// any session exists, so those messages have no UI to reach and are kept off
	// the terminal instead (see log.ts).
	// The live registry of the current session, for the read-only alias query.
	let liveRegistry: { find(provider: string, id: string): unknown } | undefined;
	pi.on("session_start", (_event, ctx) => {
		setLogSink(ctx.hasUI ? ctx.ui : null, !ctx.hasUI);
		liveRegistry = ctx.modelRegistry;
	});

	// `latest/*` never serves a session: switch to the concrete model it
	// resolves to, so the session records (and on resume keeps) that version.
	// Registered after the log sink so an unresolved alias warns in the UI, and
	// in headless runs too, where agent definitions select models.
	// A stale catalogue is revalidated (bounded) before an alias is pinned.
	let ensureAliasesFresh: (() => Promise<void>) | undefined;
	registerAliasPin(pi, { beforePin: () => ensureAliasesFresh?.() ?? Promise.resolve() });
	// Public read-only query: which concrete model an alias stands for now.
	registerAliasResolveQuery(pi, () => liveRegistry);

	const refresher = createDiscoveryRefresher(() => revalidateDiscovery(pi), () => {
		const picker = localPicker(pi);
		return picker ? Date.now() - picker.fetchedAt : aliasCatalogueAgeMs();
	});
	ensureAliasesFresh = refresher.ensureAliasesFresh;

	let timer: ReturnType<typeof setInterval> | undefined;
	const schedule = (minutes: number) => {
		if (timer) clearInterval(timer);
		timer = minutes > 0 ? setInterval(() => void refresher.start(), minutes * 60_000) : undefined;
	};
	if (!headless) {
		registerCommands(pi, schedule);
		pi.on("session_shutdown", () => schedule(0));
	}
	const cfg = loadConfig();
	const resolvedKey = resolveConfigValue(cfg.proxy.apiKey);
	if (!resolvedKey) {
		log.warn(
			"apiKey is empty after resolution — skipping initial apply. Run /cliproxy settings to configure.",
		);
		return;
	}

	// Conflict scanning only feeds the interactive diagnostics UI.
	if (!headless) {
		const conflicts = detectConflicts(cfg);
		for (const c of conflicts) log.warn(`conflict (${c.kind}): ${c.detail}`);
	}

	try {
		const cached = readDiscoveryCache(discoveryNamespace(cfg, resolvedKey));
		if (cached) {
			// Serve the last good discovery instantly so Pi startup never blocks on
			// the ~5s proxy round-trip, then revalidate over the network in the
			// background (applyAll is idempotent — it just re-registers providers).
			log.info(
				`discovery from cache (age ${Math.round(cached.ageMs / 1000)}s): ${cached.discovery.builtinProviders.length} builtin, ${cached.discovery.customPool.length} custom`,
			);
			await applyAll(pi, cfg, cached.discovery, {
				fetchedAt: Date.now() - cached.ageMs,
			});
			if (!headless) {
				// Revalidate in the background, but bind the work to the session
				// that started it: pi invalidates the extension handle when the
				// session is replaced or reloaded, and using a captured handle
				// afterwards throws. An alias pin on a stale catalogue awaits this
				// same refresh (bounded) instead of starting another.
				void refresher.start();
			}
			// Headless runs stay off the network with a fresh cache; a stale one
			// is refreshed only if a `latest/*` model is about to be pinned.
		} else if (headless) {
			// Nothing cached: a subagent asking for `latest/*` (or any model of
			// ours) would fail to resolve before any handler runs, so wait for
			// the catalogue — bounded, since Pi awaits this factory.
			const ok = await Promise.race([
				refresher.start(),
				delay(ALIAS_REFRESH_WAIT_MS).then(() => false),
			]);
			if (!ok) {
				log.warn(
					"discovery cache missing and the catalogue could not be fetched in time — no providers registered",
				);
			}
		} else {
			const discovery = await fetchDiscovery(cfg, resolvedKey);
			await applyAll(pi, cfg, discovery, { live: true });
		}
	} catch (err) {
		log.error("initial apply failed:", (err as Error).message);
		// Commands stay registered; user can open /cliproxy and press r to refresh.
	}

	if (!headless) schedule(cfg.refreshIntervalMinutes);

	// -------- status-line quota segment
	//
	// The segment is context-aware: it shows 5h/7d windows for the current
	// model's provider only (anthropic→claude, openai→codex, custom→hidden).
	// The shared file cache ensures multiple Pi instances don't fetch more than
	// once every 2 minutes.
	const resolvedUsageKey = headless
		? ""
		: resolveConfigValue(cfg.proxy.usageKey);
	// Quota is available through the pi-bridge plugin (ordinary API key) or the
	// legacy sidecar (separate usage key), so either credential enables it.
	// Headless (JSON/print) runs have no footer, so they register no quota
	// handlers at all.
	if (headless) {
		log.debug("headless run — quota status segment disabled");
	} else if (resolvedUsageKey || cfg.proxy.apiKey) {
		let lastTurnFetchMs = 0;
		const footer = createQuotaFooter(sharedCacheSource(cfg, resolvedUsageKey), Date.now, process.stdout);
		// Pi awaits these handlers, and an alias pin runs inside model_select:
		// each one paints from the cache and leaves the network to the
		// background (see quota-footer.ts). None of them may throw.
		const targetOf = (ctx: {
			ui: QuotaTarget["ui"];
			model?: QuotaTarget["model"];
			sessionManager?: { getSessionId?(): string };
		}): QuotaTarget => ({
			ui: ctx.ui,
			model: ctx.model,
			sessionId: sessionIdOf(ctx),
		});
		const update = (
			ctx: Parameters<typeof targetOf>[0] & { hasUI: boolean },
			fetch: boolean,
		): Promise<void> | undefined => {
			try {
				if (!ctx.hasUI) return undefined;
				return footer.update(targetOf(ctx), { fetch });
			} catch (err) {
				log.debug("quota update failed:", (err as Error).message);
				return undefined;
			}
		};

		// The countdown and pace move while the session is idle too: repaint on a
		// timer. A tick refreshes over the network only when the cache (or this
		// session's binding) is older than the binding TTL, which also keeps
		// the binding from expiring while idle.
		let ticker: ReturnType<typeof setInterval> | undefined;
		const stopTicker = () => {
			if (ticker !== undefined) clearInterval(ticker);
			ticker = undefined;
		};

		pi.on("session_start", (_event, ctx) => {
			stopTicker();
			footer.watchResize(ctx.hasUI);
			if (ctx.hasUI) {
				ticker = setInterval(() => {
					try {
						void footer.update(targetOf(ctx), {
							fetch: true,
							staleAfterMs: SESSION_BINDING_TTL_MS,
							unlessBusy: true,
						});
					} catch (err) {
						log.debug("quota tick failed:", (err as Error).message);
					}
				}, QUOTA_TICK_MS);
				(ticker as { unref?: () => void }).unref?.();
			}
			const pending = update(ctx, true);
			void pending?.then(() => {
				try {
					warnIfLegacyUsageSource(ctx.ui);
				} catch {
					// The session may be gone by now.
				}
			});
		});

		// model_select: repaint for the new model at once; never wait on the
		// bridge, and a result for the previous model is discarded.
		pi.on("model_select", (_event, ctx) => {
			void update(ctx, true);
		});

		// turn_end: after an LLM response the quota has changed. Refresh (if the
		// shared cache is stale) but debounce to avoid burst-fetching on rapid
		// consecutive turns; within the window, repaint from cache only.
		pi.on("turn_end", (_event, ctx) => {
			const now = Date.now();
			const fetch = now - lastTurnFetchMs >= TURN_FETCH_DEBOUNCE_MS;
			if (fetch) lastTurnFetchMs = now;
			void update(ctx, fetch);
		});

		pi.on("session_shutdown", () => {
			stopTicker();
			footer.reset();
		});
	} else {
		log.debug("usageKey not configured — quota status segment disabled");
	}
}
