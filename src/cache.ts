// Disk cache for Discovery — stale-while-revalidate.
//
// The well-known/v1-models round-trip costs ~5s on every Pi startup (the proxy
// answers /.well-known/pi slowly), and Pi re-spawns the agent for every
// provider-feature probe, so that cost is paid constantly. We persist the last
// good Discovery and serve it instantly on boot, then revalidate over the
// network in the background.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { cacheNamespace } from "./cache-namespace.ts";
import { CONFIG_DIR } from "./config.ts";
import type { ProxyConfig } from "./config.ts";
import type { Discovery } from "./fetch-models.ts";
import { log } from "./log.ts";

export const DISCOVERY_CACHE_PATH = join(CONFIG_DIR, "discovery-cache.json");

interface CacheEnvelope {
	/** Proxy origin + key digest the discovery was fetched for. */
	namespace: string;
	savedAt: number;
	discovery: Discovery;
}

export interface CachedDiscovery {
	discovery: Discovery;
	ageMs: number;
}

/** Namespace of the discovery cache for this proxy endpoint and resolved key. */
export function discoveryNamespace(cfg: ProxyConfig, resolvedKey: string): string {
	return cacheNamespace(cfg.proxy.endpoint, resolvedKey);
}

/** The last alias resolutions known for one namespace, and when they were fetched. */
export interface AliasSnapshot {
	aliases: NonNullable<Discovery["aliases"]>;
	fetchedAt: number;
}

/**
 * Alias resolutions this process has seen, per namespace. The file holds one
 * namespace at a time, so another credential's write would otherwise erase
 * resolutions this instance already loaded and still needs during an outage.
 */
const aliasSnapshots = new Map<string, AliasSnapshot>();
/** Namespaces are one per proxy/key pair; a handful per process at most. */
const MAX_ALIAS_SNAPSHOTS = 16;

function rememberAliases(namespace: string, discovery: Discovery, savedAt: number): void {
	aliasSnapshots.delete(namespace);
	// No aliases (or an authoritative empty list) clears what was known.
	if (!discovery.aliases || discovery.aliases.length === 0) return;
	aliasSnapshots.set(namespace, {
		aliases: discovery.aliases,
		fetchedAt:
			typeof discovery.aliasesFetchedAt === "number" ? discovery.aliasesFetchedAt : savedAt,
	});
	while (aliasSnapshots.size > MAX_ALIAS_SNAPSHOTS) {
		aliasSnapshots.delete(aliasSnapshots.keys().next().value as string);
	}
}

/**
 * The last known aliases for the namespace: from the file when it still
 * belongs to the namespace, otherwise from what this process loaded or wrote
 * for it earlier. Null when none are known.
 */
export function lastKnownAliases(namespace: string): AliasSnapshot | null {
	readDiscoveryCache(namespace); // refreshes the snapshot from a same-namespace file
	return aliasSnapshots.get(namespace) ?? null;
}

/** A cache written for another endpoint/key, or a legacy one, reads as a miss. */
export function readDiscoveryCache(namespace: string): CachedDiscovery | null {
	if (!existsSync(DISCOVERY_CACHE_PATH)) return null;
	try {
		const env = JSON.parse(
			readFileSync(DISCOVERY_CACHE_PATH, "utf8"),
		) as CacheEnvelope;
		if (
			!env ||
			env.namespace !== namespace ||
			typeof env.savedAt !== "number" ||
			!env.discovery ||
			!Array.isArray(env.discovery.builtinProviders) ||
			!Array.isArray(env.discovery.customPool)
		) {
			return null;
		}
		rememberAliases(namespace, env.discovery, env.savedAt);
		return { discovery: env.discovery, ageMs: Date.now() - env.savedAt };
	} catch (err) {
		log.warn("failed to read discovery cache:", (err as Error).message);
		return null;
	}
}

export function writeDiscoveryCache(namespace: string, discovery: Discovery): void {
	const savedAt = Date.now();
	// Kept in memory first, so a failed or later-overwritten write still
	// leaves this process its own last known aliases.
	rememberAliases(namespace, discovery, savedAt);
	try {
		mkdirSync(dirname(DISCOVERY_CACHE_PATH), { recursive: true });
		const env: CacheEnvelope = { namespace, savedAt, discovery };
		writeFileSync(DISCOVERY_CACHE_PATH, JSON.stringify(env), "utf8");
	} catch (err) {
		log.warn("failed to write discovery cache:", (err as Error).message);
	}
}
