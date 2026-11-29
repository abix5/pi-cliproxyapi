// Cached data belongs to one proxy origin and one client key: another pair
// reads as a miss, legacy files are ignored, and the raw key never reaches disk.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { cacheNamespace } from "../src/cache-namespace.ts";
import {
	DISCOVERY_CACHE_PATH,
	discoveryNamespace,
	readDiscoveryCache,
	writeDiscoveryCache,
} from "../src/cache.ts";
import { CONFIG_DIR } from "../src/config.ts";
import type { ProxyConfig } from "../src/config.ts";
import type { Discovery } from "../src/fetch-models.ts";
import type { UsageDocument } from "../src/fetch-usage.ts";
import { usageNamespace } from "../src/fetch-usage.ts";
import {
	readUsageCache,
	USAGE_CACHE_PATH,
	writeUsageCache,
} from "../src/usage-shared-cache.ts";

const RAW_KEY = "sk-very-secret-key-123";
const OTHER_KEY = "sk-another-key-456";
const cfg = (endpoint: string) =>
	({ proxy: { endpoint, apiKey: RAW_KEY }, usageCacheTtlMs: 1000 }) as unknown as ProxyConfig;

const DOC: UsageDocument = {
	schemaVersion: 1,
	generatedAt: "2026-11-30T10:00:00Z",
	accounts: [],
	unsupportedProviders: [],
};
const S = { id: "s1", model: "m" };
const DISCOVERY = {
	builtinProviders: [],
	customPool: [],
	aliases: [{ alias: "latest/x", model: "x-1" }],
} as unknown as Discovery;

const mine = cacheNamespace("https://proxy.test/v1", RAW_KEY);
const otherKey = cacheNamespace("https://proxy.test/v1", OTHER_KEY);
const otherOrigin = cacheNamespace("https://elsewhere.test/v1", RAW_KEY);

mkdirSync(CONFIG_DIR, { recursive: true });

await test("namespace follows the origin and the key, not the path", () => {
	assert.notEqual(mine, otherKey);
	assert.notEqual(mine, otherOrigin);
	assert.equal(mine, cacheNamespace("https://proxy.test/other/path", RAW_KEY));
	assert.equal(
		usageNamespace(cfg("https://proxy.test/v1"), ""),
		cacheNamespace("https://proxy.test/v1", RAW_KEY, ""),
	);
});

await test("usage cache: same key hits, another key or origin misses", () => {
	writeUsageCache(mine, { ...DOC, session: { status: "bound", authIndex: "a1" } }, S);
	assert.equal(readUsageCache(mine)?.doc.generatedAt, DOC.generatedAt);
	assert.deepEqual(readUsageCache(mine, S)?.doc.session, {
		status: "bound",
		authIndex: "a1",
	});
	assert.equal(readUsageCache(otherKey), null);
	assert.equal(readUsageCache(otherKey, S), null);
	assert.equal(readUsageCache(otherOrigin, S), null);
});

await test("usage cache: a write for another key replaces, not merges, the old bindings", () => {
	writeUsageCache(otherKey, DOC);
	assert.equal(readUsageCache(mine), null);
	assert.equal(readUsageCache(otherKey, S)?.doc.session, undefined);
	assert.equal(readUsageCache(otherKey)?.doc.generatedAt, DOC.generatedAt);
});

await test("usage cache: a legacy file without a namespace is a miss", () => {
	writeFileSync(
		USAGE_CACHE_PATH,
		JSON.stringify({ fetchedAt: Date.now(), doc: DOC, sessions: {} }),
	);
	assert.equal(readUsageCache(mine), null);
	// A write then replaces it.
	writeUsageCache(mine, DOC);
	assert.notEqual(readUsageCache(mine), null);
});

await test("discovery cache: same key hits, another key or origin misses", () => {
	const ns = discoveryNamespace(cfg("https://proxy.test/v1"), RAW_KEY);
	writeDiscoveryCache(ns, DISCOVERY);
	assert.deepEqual(readDiscoveryCache(ns)?.discovery.aliases, DISCOVERY.aliases);
	assert.equal(readDiscoveryCache(discoveryNamespace(cfg("https://proxy.test/v1"), OTHER_KEY)), null);
	assert.equal(readDiscoveryCache(discoveryNamespace(cfg("https://elsewhere.test"), RAW_KEY)), null);
});

await test("discovery cache: a legacy file without a namespace is a miss", () => {
	writeFileSync(
		DISCOVERY_CACHE_PATH,
		JSON.stringify({ savedAt: Date.now(), discovery: DISCOVERY }),
	);
	assert.equal(readDiscoveryCache(discoveryNamespace(cfg("https://proxy.test/v1"), RAW_KEY)), null);
});

await test("the raw key is never written to disk", () => {
	writeUsageCache(mine, DOC, S);
	writeDiscoveryCache(discoveryNamespace(cfg("https://proxy.test/v1"), RAW_KEY), DISCOVERY);
	const files = readdirSync(CONFIG_DIR).filter((f) => f.includes("cache"));
	assert.ok(files.length >= 2, `cache files present: ${files}`);
	for (const f of files) {
		const text = readFileSync(join(CONFIG_DIR, f), "utf8");
		assert.ok(!text.includes(RAW_KEY), `${f} holds the raw key`);
	}
});

await test("in-memory usage cache: same key hits, another key refetches", async () => {
	const { clearUsageCache, fetchUsage } = await import("../src/fetch-usage.ts");
	clearUsageCache();
	const realFetch = globalThis.fetch;
	let calls = 0;
	globalThis.fetch = (async () => {
		calls++;
		return new Response(JSON.stringify(DOC), { status: 200 });
	}) as typeof fetch;
	try {
		const c = { ...cfg("https://proxy.test/v1"), usageCacheTtlMs: 60_000 } as ProxyConfig;
		await fetchUsage(c, "");
		await fetchUsage(c, "");
		assert.equal(calls, 1, "same key is a hit");
		const other = {
			...c,
			proxy: { ...c.proxy, apiKey: OTHER_KEY },
		} as ProxyConfig;
		await fetchUsage(other, "");
		assert.equal(calls, 2, "another key is a miss");
	} finally {
		globalThis.fetch = realFetch;
	}
});

done("cache-namespace.test.ts");
