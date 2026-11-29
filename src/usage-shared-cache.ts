// File-based shared cache for /api/usage — multiple Pi instances read the same
// file, and a file lock prevents thundering-herd fetches.
//
// Flow (per Pi instance):
//   1. readUsageCache() → { doc, ageMs } | null
//   2. if fresh (ageMs < TTL_MS) → use doc, no network
//   3. if stale or missing → tryAcquireLock()
//      a. lock acquired → fetchUsage(force) → writeUsageCache → releaseLock
//      b. lock NOT acquired (another instance fetching) → use stale doc or null
//      c. lock refused by the filesystem → fetch without the shared cache
//
// Nothing here may stall Pi: lock waits are asynchronous and bounded, and a
// filesystem error gives up on the cache instead of retrying.
//
// Lock: O_EXCL create (atomic on POSIX). Contains pid + timestamp. Stale locks
// (older than LOCK_STALE_MS) are removed to recover from crashed processes.

import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

import { CONFIG_DIR } from "./config.ts";
import type {
	UsageDocument,
	UsageSession,
	UsageSessionQuery,
} from "./fetch-usage.ts";
import {
	sanitizeUsageDocument,
	sanitizeUsageSession,
} from "./fetch-usage.ts";
import { log } from "./log.ts";

export const USAGE_CACHE_PATH = join(CONFIG_DIR, "usage-cache.json");
export const USAGE_LOCK_PATH = join(CONFIG_DIR, "usage-cache.lock");
/**
 * Short lock around a cache write's read-merge-publish, separate from the
 * fetch lease above: a fetcher whose lease went stale must still never
 * publish over a document another instance wrote after it read the file.
 */
export const USAGE_PUBLISH_LOCK_PATH = join(CONFIG_DIR, "usage-cache.publish.lock");
/** A publish lock older than this belongs to a writer that died mid-write. */
const PUBLISH_LOCK_STALE_MS = 2_000;
/** How long a writer waits for the publish lock before skipping its write. */
const PUBLISH_LOCK_WAIT_MS = 250;

/**
 * Minimum interval between network fetches, shared across all Pi instances.
 *
 * This throttles calls to the bridge only, which are cheap: the bridge holds
 * its own cache and is the only thing that talks to the providers, whose rate
 * limits are the real constraint. So it can be short enough for the status line
 * to react to a finished turn.
 */
export const USAGE_CACHE_TTL_MS = 15_000;
/** A lock file older than this is considered stale (process crashed). */
const LOCK_STALE_MS = 30_000;

/**
 * How long a session binding read from the bridge is trusted. The document is
 * shared by every Pi instance, but its `session` field only describes the
 * session that fetched it, so bindings are kept per session in a side map and
 * refreshed by the owning instance on its own fetches.
 */
export const SESSION_BINDING_TTL_MS = 120_000;
/**
 * A binding older than this is expired: it is no longer attached to the
 * document, so a busy lock or a bridge outage shows the aggregate ("unknown")
 * instead of an account the session may have left. Between the TTL and this
 * point the binding is still shown while the owning instance refreshes it.
 */
export const SESSION_BINDING_EXPIRY_MS = 5 * 60_000;
/** Bindings older than this are dropped from the file. */
const SESSION_BINDING_PRUNE_MS = 30 * 60_000;

interface SessionEntry {
	at: number; // epoch ms
	/** null: the bridge answered without a binding (e.g. it predates them). */
	session: UsageSession | null;
}

interface CacheEnvelope {
	/** Proxy origin + key digest this file was fetched for (cache-namespace.ts). */
	namespace: string;
	fetchedAt: number; // epoch ms
	/** Shared document, always stored without its `session` field. */
	doc: UsageDocument;
	/** Per-session bindings, keyed by {@link sessionCacheKey}. */
	sessions?: Record<string, SessionEntry>;
}

export interface CachedUsage {
	/** The document, carrying `session` only for the asking session. */
	doc: UsageDocument;
	ageMs: number;
	/**
	 * True when the asking session has a binding younger than the TTL. The
	 * document carries the binding only until it expires.
	 */
	sessionFresh: boolean;
}

/** Key a binding by session and model: the bridge resolves it for both. */
export function sessionCacheKey(session: UsageSessionQuery): string {
	return `${session.id}\u0000${session.model ?? ""}`;
}

/** The last envelope read successfully, served when the file turns invalid. */
let lastGoodEnvelope: CacheEnvelope | null = null;

/**
 * Read and sanitize the file. Another process writes it, so nothing in it is
 * trusted: an invalid envelope yields the last good one, invalid entries are
 * dropped (see sanitizeUsageDocument).
 */
function readEnvelope(namespace: string): CacheEnvelope | null {
	const lastGood = lastGoodEnvelope?.namespace === namespace ? lastGoodEnvelope : null;
	if (!existsSync(USAGE_CACHE_PATH)) return null;
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(USAGE_CACHE_PATH, "utf8"));
	} catch (err) {
		log.debug("usage cache unreadable:", (err as Error).message);
		return lastGood;
	}
	const env = raw as {
		namespace?: unknown;
		fetchedAt?: unknown;
		doc?: unknown;
		sessions?: unknown;
	};
	// Another proxy/key (or a legacy file without a namespace): a miss, never
	// shown as this client's data.
	if (env?.namespace !== namespace) return null;
	const doc = sanitizeUsageDocument(env?.doc);
	if (
		!doc ||
		typeof env.fetchedAt !== "number" ||
		!Number.isFinite(env.fetchedAt)
	) {
		return lastGood;
	}
	const sessions: Record<string, SessionEntry> = {};
	if (env.sessions && typeof env.sessions === "object") {
		for (const [key, e] of Object.entries(env.sessions as Record<string, unknown>)) {
			const entry = e as { at?: unknown; session?: unknown } | null;
			if (typeof entry?.at !== "number" || !Number.isFinite(entry.at)) continue;
			sessions[key] = {
				at: entry.at,
				session: sanitizeUsageSession(entry.session) ?? null,
			};
		}
	}
	lastGoodEnvelope = { namespace, fetchedAt: env.fetchedAt, doc, sessions };
	return lastGoodEnvelope;
}

/**
 * Read the shared cache file. Returns null if missing/corrupt. With a session,
 * the returned document carries that session's binding when one is known.
 */
export function readUsageCache(
	namespace: string,
	session?: UsageSessionQuery,
): CachedUsage | null {
	try {
		const env = readEnvelope(namespace);
		if (!env) return null;
		const { session: _ignored, ...doc } = env.doc;
		const entry = session
			? env.sessions?.[sessionCacheKey(session)]
			: undefined;
		const now = Date.now();
		const live = entry !== undefined && now - entry.at < SESSION_BINDING_EXPIRY_MS;
		return {
			doc: live && entry.session ? { ...doc, session: entry.session } : doc,
			ageMs: now - env.fetchedAt,
			sessionFresh:
				entry !== undefined && now - entry.at < SESSION_BINDING_TTL_MS,
		};
	} catch (err) {
		log.warn("failed to read usage cache:", (err as Error).message);
		return null;
	}
}

/** Is the cached data fresh enough to skip a network fetch? */
export function isUsageFresh(ageMs: number): boolean {
	return ageMs < USAGE_CACHE_TTL_MS;
}

/**
 * Write fresh usage data + timestamp to the shared cache file. The document's
 * `session` field is moved into the per-session map under the session that
 * fetched it; other sessions' bindings are kept until they age out.
 *
 * `fetchStartedAt` is when the caller started the request. A fetcher whose
 * lock went stale can finish after another instance already published a
 * newer document; that newer document is kept and only this session's
 * binding is merged in (unless a newer one is already there).
 *
 * The file is replaced by renaming a sibling temp file, so a reader in
 * another process sees the old or the new content, never a partial write.
 *
 * Never blocks the event loop and never rejects: when the publish lock is
 * free the write completes before this returns; a held lock is waited for
 * asynchronously for at most PUBLISH_LOCK_WAIT_MS; any filesystem error
 * skips the write (the caller continues without the cache).
 */
export function writeUsageCache(
	namespace: string,
	doc: UsageDocument,
	session?: UsageSessionQuery,
	fetchStartedAt?: number,
): Promise<void> {
	try {
		mkdirSync(CONFIG_DIR, { recursive: true });
	} catch (err) {
		log.debug("usage cache write skipped:", (err as Error).message);
		return Promise.resolve();
	}
	const publish = (token: string) => {
		try {
			publishUsageCache(namespace, doc, session, fetchStartedAt);
		} finally {
			releasePublishLock(token);
		}
	};
	const token = `${process.pid}@${randomUUID()}`;
	const first = attemptPublishLock(token);
	if (first === "taken") {
		publish(token);
		return Promise.resolve();
	}
	if (first === "failed") return Promise.resolve();
	return (async () => {
		const deadline = Date.now() + PUBLISH_LOCK_WAIT_MS;
		while (Date.now() < deadline) {
			await sleep(5);
			const r = attemptPublishLock(token);
			if (r === "taken") return publish(token);
			if (r === "failed") return;
		}
		log.debug("usage cache write skipped: another instance is publishing");
	})().catch((err) => {
		log.debug("usage cache write failed:", (err as Error).message);
	});
}

/** Resolve after `ms` without keeping the process alive. */
function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => {
		const t = setTimeout(resolve, ms);
		(t as { unref?: () => void }).unref?.();
	});
}

const errCode = (err: unknown) => (err as NodeJS.ErrnoException)?.code;

/**
 * One attempt at the publish lock: "taken", "busy" (another live writer
 * holds it, or a stale one was just removed — try again later), or "failed"
 * (the filesystem refuses: give up on the cache for this write).
 */
function attemptPublishLock(token: string): "taken" | "busy" | "failed" {
	try {
		writeFileSync(USAGE_PUBLISH_LOCK_PATH, token, { flag: "wx" });
		return "taken";
	} catch (err) {
		// Only an existing lock is contention; anything else will not heal by waiting.
		if (errCode(err) !== "EEXIST") {
			log.debug("usage cache publish lock unavailable:", (err as Error).message);
			return "failed";
		}
	}
	try {
		// Held: take it over only when its writer is long gone.
		if (Date.now() - statSync(USAGE_PUBLISH_LOCK_PATH).mtimeMs > PUBLISH_LOCK_STALE_MS) {
			unlinkSync(USAGE_PUBLISH_LOCK_PATH);
		}
	} catch (err) {
		// ENOENT: released meanwhile, retried on the next attempt.
		if (errCode(err) !== "ENOENT") return "failed";
	}
	return "busy";
}

/** Remove the publish lock only while it is still ours. */
function releasePublishLock(token: string): void {
	try {
		if (readFileSync(USAGE_PUBLISH_LOCK_PATH, "utf8") === token) {
			unlinkSync(USAGE_PUBLISH_LOCK_PATH);
		}
	} catch {
		// Already gone.
	}
}

function publishUsageCache(
	namespace: string,
	doc: UsageDocument,
	session?: UsageSessionQuery,
	fetchStartedAt?: number,
): void {
	const tmp = `${USAGE_CACHE_PATH}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
	try {
		const now = Date.now();
		const fetchedAt = fetchStartedAt ?? now;
		const sessions: Record<string, SessionEntry> = {};
		let previous: CacheEnvelope | null = null;
		try {
			previous = readEnvelope(namespace);
		} catch {
			// A corrupt file is simply replaced.
		}
		for (const [key, entry] of Object.entries(previous?.sessions ?? {})) {
			if (now - entry.at < SESSION_BINDING_PRUNE_MS) sessions[key] = entry;
		}
		const { session: binding, ...shared } = doc;
		if (session) {
			// Recorded even when absent, so an old bridge does not make every
			// refresh look like a missing binding worth refetching for.
			const key = sessionCacheKey(session);
			if (!sessions[key] || sessions[key].at <= fetchedAt) {
				sessions[key] = { at: fetchedAt, session: binding ?? null };
			}
		}
		const superseded = previous !== null && previous.fetchedAt > fetchedAt;
		const env: CacheEnvelope = superseded
			? { namespace, fetchedAt: previous!.fetchedAt, doc: previous!.doc, sessions }
			: { namespace, fetchedAt, doc: shared, sessions };
		writeFileSync(tmp, JSON.stringify(env), "utf8");
		renameSync(tmp, USAGE_CACHE_PATH);
	} catch (err) {
		try {
			unlinkSync(tmp);
		} catch {
			// Nothing was written.
		}
		log.warn("failed to write usage cache:", (err as Error).message);
	}
}

/**
 * Try to acquire an exclusive lock for fetching usage.
 * Returns the lock token if this instance should fetch, null if another is
 * already doing so. Stale locks (crashed process) are cleaned up automatically.
 * The token must be passed to {@link releaseUsageLock} so we only remove a
 * lock we still own.
 */
export function tryAcquireUsageLock(): string | null {
	const lock = acquireUsageLock();
	return lock.state === "taken" ? lock.token : null;
}

export type UsageLock =
	| { state: "taken"; token: string }
	| { state: "busy" }
	| { state: "unavailable" };

/**
 * Like {@link tryAcquireUsageLock}, but tells contention ("busy": another
 * instance is fetching) from a filesystem that refuses the lock
 * ("unavailable": the caller fetches without the shared cache).
 */
export function acquireUsageLock(): UsageLock {
	const token = `${process.pid}@${Date.now()}`;
	// Clean up stale lock from a crashed process
	if (existsSync(USAGE_LOCK_PATH)) {
		try {
			const stat = statSync(USAGE_LOCK_PATH);
			if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
				log.debug("removing stale usage lock");
				unlinkSync(USAGE_LOCK_PATH);
			} else {
				return { state: "busy" }; // someone else holds a live lock
			}
		} catch {
			// stat/unlink race — treat as locked to be safe
			return { state: "busy" };
		}
	}
	// O_EXCL ("wx") — atomically creates only if the file does not exist
	try {
		writeFileSync(USAGE_LOCK_PATH, token, { flag: "wx" });
		return { state: "taken", token };
	} catch (err) {
		// EEXIST: another instance created the lock between our check and
		// create. Anything else: the directory refuses files altogether.
		if (errCode(err) === "EEXIST") return { state: "busy" };
		log.debug("usage lock unavailable:", (err as Error).message);
		return { state: "unavailable" };
	}
}

export function releaseUsageLock(ourToken: string): boolean {
	try {
		const content = readFileSync(USAGE_LOCK_PATH, "utf8").trim();
		// Only remove the lock if it still belongs to us. If another process
		// acquired it after our stale-cleanup, leave it alone.
		if (content === ourToken) {
			unlinkSync(USAGE_LOCK_PATH);
			return true;
		}
		return false;
	} catch {
		return false;
	}
}
