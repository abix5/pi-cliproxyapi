// Malformed usage data must never throw from the footer or the Usage tab, on
// either ingress path: the bridge response and the shared cache file.
import { done, plain, test } from "./_env.ts";

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { ProxyConfig } from "../src/config.ts";
import {
	clearUsageCache,
	fetchUsage,
	sanitizeUsageDocument,
} from "../src/fetch-usage.ts";
import { renderQuotaSegment } from "../src/status-quota.ts";
import { renderUsage } from "../src/ui-usage.ts";
import {
	readUsageCache,
	USAGE_CACHE_PATH,
	writeUsageCache,
} from "../src/usage-shared-cache.ts";
import { cacheNamespace } from "../src/cache-namespace.ts";

const NS = cacheNamespace("https://proxy.example/v1", "sk-test");
const cfg = {
	proxy: { endpoint: "https://proxy.example/v1", apiKey: "sk-test" },
	usageCacheTtlMs: 60_000,
} as unknown as ProxyConfig;
const theme = { fg: (_c: string, t: string) => t };
const NOW = Date.parse("2026-11-30T10:00:00Z");

const goodAccount = {
	provider: "claude",
	account: "a@example.com",
	authIndex: "a1",
	label: "a@example.com",
	status: "active",
	disabled: false,
	unavailable: false,
	success: 1,
	failed: 0,
	lastRequestAt: null,
	supported: true,
	groups: [
		{
			id: "five-hour",
			label: "5h Session",
			remainingFraction: 0.31,
			resetTime: "2026-11-30T14:40:00Z",
			pace: {},
		},
		{
			id: "seven-day",
			label: "7d Weekly",
			remainingFraction: Number.NaN,
			resetTime: "2026-12-02T14:00:00Z",
		},
		null,
		{ id: "seven-day", label: "7d Weekly", remainingFraction: 0.81, resetTime: 7 },
	],
};

/** Every kind of junk the reviewer reproduced, in one document. */
const MALFORMED = {
	schemaVersion: 1,
	generatedAt: "2026-11-30T10:00:00Z",
	unsupportedProviders: "claude",
	accounts: [
		null,
		42,
		goodAccount,
		// The bound account with a non-array group list.
		{ ...goodAccount, authIndex: "b2", groups: { length: 1 } },
	],
	session: { status: "bound", authIndex: "b2" },
};

/** JSON round-trip: NaN becomes null on the wire, the way it would arrive. */
const wire = JSON.parse(JSON.stringify(MALFORMED));

function renderAll(doc: unknown): { footer: string | null; tab: string } {
	const d = doc as Parameters<typeof renderQuotaSegment>[0];
	const footer = renderQuotaSegment(d, "anthropic", theme, "claude-opus-5-5", NOW);
	const tab = plain(renderUsage(d, { now: NOW, width: 80 }).map(row => row.text).join("\n"));
	return { footer, tab };
}

await test("raw malformed document throws without sanitizing (guards the test)", () => {
	assert.throws(() => renderAll(MALFORMED));
});

await test("bridge response: malformed entries are dropped, renders do not throw", async () => {
	clearUsageCache();
	globalThis.fetch = (async () =>
		new Response(JSON.stringify(wire), {
			status: 200,
			headers: { "X-Pi-Contract": "2" },
		})) as typeof fetch;
	const doc = await fetchUsage(cfg, "", { force: true });
	assert.equal(doc.accounts.length, 2, "null and 42 skipped");
	assert.deepEqual(doc.unsupportedProviders, []);
	const g = doc.accounts[0]!.groups!;
	assert.equal(g.length, 2, "NaN fraction and null group skipped");
	assert.equal(g[0]!.pace, undefined, "empty pace omitted");
	assert.equal(g[1]!.resetTime, null, "non-string reset time dropped");
	assert.equal(doc.accounts[1]!.groups, undefined, "non-array groups omitted");

	const { footer, tab } = renderAll(doc);
	assert.ok(footer, "aggregate shown: the bound account has no groups");
	assert.equal(footer!.includes("NaN"), false, footer!);
	assert.equal(tab.includes("NaN"), false);
	assert.doesNotMatch(tab, /pace: collecting/);
});

await test("non-finite numbers count as absent", () => {
	const doc = sanitizeUsageDocument({
		...wire,
		accounts: [
			{
				...goodAccount,
				groups: [
					{
						id: "five-hour",
						label: "5h",
						remainingFraction: 0.5,
						resetTime: null,
						pace: { multiplier: "2", burnPerHour: 0.2, sampleMinutes: 30 },
					},
				],
			},
		],
	})!;
	assert.equal(doc.accounts[0]!.groups![0]!.pace, undefined);
	assert.equal(sanitizeUsageDocument({ schemaVersion: 1 }), null);
	assert.equal(sanitizeUsageDocument(null), null);
});

await test("bridge response with a bad envelope is rejected (caller keeps last good)", async () => {
	clearUsageCache();
	globalThis.fetch = (async () =>
		new Response(JSON.stringify({ schemaVersion: 1, accounts: {} }), {
			status: 200,
		})) as typeof fetch;
	await assert.rejects(fetchUsage(cfg, "", { force: true }));
});

await test("cache file: malformed document is sanitized on read", () => {
	mkdirSync(dirname(USAGE_CACHE_PATH), { recursive: true });
	writeFileSync(
		USAGE_CACHE_PATH,
		JSON.stringify({
			namespace: NS,
			fetchedAt: Date.now(),
			doc: wire,
			sessions: { junk: null, also: { at: "now" } },
		}),
	);
	const cached = readUsageCache(NS)!;
	assert.ok(cached);
	assert.equal(cached.doc.accounts.length, 2);
	const { footer, tab } = renderAll(cached.doc);
	assert.equal(footer?.includes("NaN"), false);
	assert.equal(tab.includes("NaN"), false);
});

await test("cache file: invalid envelope keeps the last good document", () => {
	writeUsageCache(NS, sanitizeUsageDocument(wire)!);
	assert.equal(readUsageCache(NS)!.doc.accounts.length, 2);
	writeFileSync(USAGE_CACHE_PATH, `{"namespace": ${JSON.stringify(NS)}, "fetchedAt": 1, "doc": {"accoun`);
	assert.equal(readUsageCache(NS)?.doc.accounts.length, 2, "truncated JSON");
	writeFileSync(USAGE_CACHE_PATH, JSON.stringify({ namespace: NS, fetchedAt: 1, doc: { accounts: [null] } }));
	assert.equal(readUsageCache(NS)?.doc.accounts.length, 2, "wrong schema");
});

done("malformed-usage.test.ts");
