// A `!command` key can change its output while Pi runs. Whatever key a fetch
// actually sends, its result must be cached under that key's namespace, never
// under the namespace of the key resolved earlier.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { discoveryNamespace, readDiscoveryCache } from "../src/cache.ts";
import { CONFIG_DIR } from "../src/config.ts";
import type { ProxyConfig } from "../src/config.ts";
import { fetchDiscovery } from "../src/fetch-models.ts";
import { clearUsageCache, usageNamespace } from "../src/fetch-usage.ts";
import { sharedCacheSource } from "../src/quota-footer.ts";
import { readUsageCache } from "../src/usage-shared-cache.ts";

mkdirSync(CONFIG_DIR, { recursive: true });
const KEY_FILE = join(process.env.HOME!, "rotating-key");
const rotate = (key: string) => writeFileSync(KEY_FILE, key);

const cfg = {
	proxy: { endpoint: "https://proxy.test/v1", apiKey: `!cat ${KEY_FILE}` },
	usageCacheTtlMs: 1000,
	discoveryExcludes: [],
	builtinProviders: {},
} as unknown as ProxyConfig;

/** Bearer keys the mock bridge saw, in order. */
const sent: string[] = [];
const bearer = (init?: RequestInit) =>
	String((init?.headers as Record<string, string> | undefined)?.Authorization ?? "").replace(
		/^Bearer /,
		"",
	);

const entry = (id: string) => ({
	id,
	name: id,
	reasoning: true,
	contextWindow: 272_000,
	maxTokens: 64_000,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
});

globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
	const url = String(input);
	const key = bearer(init);
	sent.push(key);
	if (url.includes("/usage")) {
		// The answer is specific to the key that asked.
		return new Response(
			JSON.stringify({
				schemaVersion: 1,
				generatedAt: `doc-for-${key}`,
				accounts: [],
				unsupportedProviders: [],
				session: { status: "bound", authIndex: `acct-of-${key}` },
			}),
			{ status: 200 },
		);
	}
	if (url.includes("well-known")) {
		return new Response(
			JSON.stringify({
				schemaVersion: 1,
				builtinProviders: {
					openai: { api: "openai-responses", models: [entry("gpt-6.1-sol"), entry("gpt-6.2-sol")] },
				},
				customModelPool: [],
				aliases: [
					{
						alias: "gpt-sol",
						model: key === "key-A" ? "gpt-6.1-sol" : "gpt-6.2-sol",
						provider: "codex",
					},
				],
			}),
			{ status: 200 },
		);
	}
	return new Response("not found", { status: 404 });
}) as typeof fetch;

await test("usage: a rotated key's answer is never published under the old key", async () => {
	clearUsageCache();
	rotate("key-A");
	const source = sharedCacheSource(cfg, "");
	rotate("key-B");
	sent.length = 0;
	const S = { id: "s1", model: "claude-x" };
	const doc = await source.load(S);
	assert.ok(sent.length >= 1, "fetched");
	const nsA = usageNamespace(cfg, "", "key-A");
	const nsB = usageNamespace(cfg, "", "key-B");
	for (const key of sent) {
		// Each answer is visible only in the namespace of the key that fetched it.
		const own = readUsageCache(key === "key-A" ? nsA : nsB, S);
		assert.equal(own?.doc.generatedAt, `doc-for-${key}`, `cached under ${key}`);
		assert.equal(own?.doc.session?.authIndex, `acct-of-${key}`);
	}
	const a = readUsageCache(nsA, S);
	assert.ok(
		a === null || a.doc.generatedAt === "doc-for-key-A",
		`A's namespace holds ${a?.doc.generatedAt}`,
	);
	const b = readUsageCache(nsB, S);
	assert.ok(
		b === null || b.doc.generatedAt === "doc-for-key-B",
		`B's namespace holds ${b?.doc.generatedAt}`,
	);
	assert.equal(doc?.generatedAt, `doc-for-${sent[sent.length - 1]}`);
	// The footer's cached view agrees with what was fetched.
	assert.equal(source.cached(S)?.generatedAt, doc?.generatedAt);
});

await test("discovery: the catalogue is fetched with the key it is cached under", async () => {
	rotate("key-B");
	sent.length = 0;
	await fetchDiscovery(cfg, "key-A");
	assert.ok(sent.length >= 1, "fetched");
	assert.deepEqual(
		[...new Set(sent.filter(Boolean))],
		["key-A"],
		"the well-known request uses the key the namespace is computed from",
	);
	const a = readDiscoveryCache(discoveryNamespace(cfg, "key-A"));
	assert.equal(a?.discovery.aliases?.[0]?.model, "gpt-6.1-sol", "A's own alias catalogue");
	assert.equal(readDiscoveryCache(discoveryNamespace(cfg, "key-B")), null);
});

done("credential-rotation.test.ts");
