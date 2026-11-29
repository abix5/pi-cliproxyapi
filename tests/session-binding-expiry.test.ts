// Expired session bindings must not drive the footer: with no confirmation
// from the bridge (busy lock, fetch failure) it falls back to the aggregate.
import { done, MIN, test } from "./_env.ts";

import assert from "node:assert/strict";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";

import type { ProxyConfig } from "../src/config.ts";
import type { UsageAccount, UsageDocument } from "../src/fetch-usage.ts";
import { usageNamespace } from "../src/fetch-usage.ts";
import { loadUsageCached } from "../src/quota-footer.ts";
import { renderQuotaSegment } from "../src/status-quota.ts";
import {
	readUsageCache,
	releaseUsageLock,
	SESSION_BINDING_EXPIRY_MS,
	tryAcquireUsageLock,
	USAGE_CACHE_PATH,
	USAGE_LOCK_PATH,
	writeUsageCache,
} from "../src/usage-shared-cache.ts";


const cfg = {
	proxy: { endpoint: "https://proxy.example/v1", apiKey: "sk-test" },
	usageCacheTtlMs: 60_000,
} as unknown as ProxyConfig;
const NS = usageNamespace(cfg, "");
const theme = { fg: (_c: string, t: string) => t };

const account = (authIndex: string, remaining: number): UsageAccount => ({
	provider: "claude",
	account: authIndex,
	authIndex,
	label: authIndex,
	status: "active",
	disabled: false,
	unavailable: false,
	success: 0,
	failed: 0,
	lastRequestAt: null,
	supported: true,
	groups: [
		{ id: "five-hour", label: "5h Session", remainingFraction: remaining, resetTime: null },
	],
});

/** Bound to the account with 31% left while another has 90%. */
const DOC: UsageDocument = {
	schemaVersion: 1,
	generatedAt: "2026-11-30T10:00:00Z",
	unsupportedProviders: [],
	accounts: [account("a1", 0.31), account("a2", 0.9)],
	session: { status: "bound", authIndex: "a1" },
};
const S = { id: "s1", model: "claude-opus-5-5" };

/** Write the binding, then age it (and the document) on disk. */
function seed(bindingAgeMs: number): void {
	writeUsageCache(NS, DOC, S);
	const env = JSON.parse(readFileSync(USAGE_CACHE_PATH, "utf8"));
	env.fetchedAt = Date.now() - 60_000; // stale: a refresh is wanted
	for (const e of Object.values(env.sessions) as Array<{ at: number }>) {
		e.at = Date.now() - bindingAgeMs;
	}
	writeFileSync(USAGE_CACHE_PATH, JSON.stringify(env));
}

const footer = (doc: UsageDocument | null) =>
	doc ? renderQuotaSegment(doc, "anthropic", theme, S.model) : null;

await test("a binding younger than the expiry still drives the footer", () => {
	seed(3 * MIN);
	const c = readUsageCache(NS, S)!;
	assert.equal(c.sessionFresh, false, "due for a refresh");
	assert.deepEqual(c.doc.session, DOC.session);
	assert.ok(footer(c.doc)!.includes("31"));
});

await test("an expired binding is not attached; the footer shows the aggregate", () => {
	seed(31 * MIN);
	const c = readUsageCache(NS, S)!;
	assert.equal(c.doc.session, undefined);
	assert.equal(c.sessionFresh, false);
	assert.ok(footer(c.doc)!.includes("90"), footer(c.doc)!);
});

await test("expiry boundary", () => {
	seed(SESSION_BINDING_EXPIRY_MS + 1_000);
	assert.equal(readUsageCache(NS, S)!.doc.session, undefined);
});

await test("busy lock with an expired binding: aggregate, no fetch", async () => {
	seed(31 * MIN);
	let fetches = 0;
	globalThis.fetch = (async () => {
		fetches++;
		throw new Error("must not fetch");
	}) as typeof fetch;
	const token = tryAcquireUsageLock()!;
	assert.ok(token, "lock taken by 'another instance'");
	try {
		const doc = await loadUsageCached(cfg, "", { session: S });
		assert.equal(fetches, 0);
		assert.equal(doc?.session, undefined);
		assert.ok(footer(doc)!.includes("90"));
	} finally {
		releaseUsageLock(token);
	}
});

await test("bridge failure with an expired binding: aggregate", async () => {
	seed(31 * MIN);
	try {
		unlinkSync(USAGE_LOCK_PATH);
	} catch {}
	globalThis.fetch = (async () => {
		throw new Error("bridge down");
	}) as typeof fetch;
	const doc = await loadUsageCached(cfg, "", { session: S });
	assert.equal(doc?.session, undefined);
	assert.ok(footer(doc)!.includes("90"));
});

await test("the bridge confirming the binding restores it", async () => {
	seed(31 * MIN);
	globalThis.fetch = (async () =>
		new Response(JSON.stringify(DOC), {
			status: 200,
			headers: { "X-Pi-Contract": "2" },
		})) as typeof fetch;
	const doc = await loadUsageCached(cfg, "", { session: S });
	assert.deepEqual(doc?.session, DOC.session);
	assert.ok(footer(doc)!.includes("31"));
});

done("session-binding-expiry.test.ts");
