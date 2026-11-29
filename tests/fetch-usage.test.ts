// Usage request: session/model query parameters and tolerance of old bridges.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";

import type { ProxyConfig } from "../src/config.ts";
import {
	clearUsageCache,
	fetchUsage,
	sessionQueryString,
	type UsageDocument,
} from "../src/fetch-usage.ts";

const cfg = {
	proxy: { endpoint: "https://proxy.example/v1", apiKey: "sk-test" },
	usageCacheTtlMs: 60_000,
} as unknown as ProxyConfig;

/** A v1-shaped document with none of the new optional fields. */
const OLD_DOC: UsageDocument = {
	schemaVersion: 1,
	generatedAt: "2026-11-30T10:00:00Z",
	unsupportedProviders: [],
	accounts: [
		{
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
					remainingFraction: 0.5,
					resetTime: "2026-11-30T12:00:00Z",
				},
			],
		},
	],
};

const urls: string[] = [];
function mockFetch(body: unknown, contract: string | null = "2") {
	urls.length = 0;
	globalThis.fetch = (async (input: string | URL) => {
		urls.push(String(input));
		const headers = new Headers();
		if (contract) headers.set("X-Pi-Contract", contract);
		return new Response(JSON.stringify(body), { status: 200, headers });
	}) as typeof fetch;
}

await test("query string carries session and model", () => {
	assert.equal(
		sessionQueryString({ id: "s 1", model: "claude-opus-5-5" }),
		"?session=s+1&model=claude-opus-5-5",
	);
	assert.equal(sessionQueryString({ id: "abc" }), "?session=abc");
	assert.equal(sessionQueryString(undefined), "");
	assert.equal(sessionQueryString({ id: "" }), "");
});

await test("usage request URL carries session and model", async () => {
	clearUsageCache();
	mockFetch(OLD_DOC);
	await fetchUsage(cfg, "", {
		force: true,
		session: { id: "sess-42", model: "claude-opus-5-5" },
	});
	assert.equal(urls.length, 1);
	const u = new URL(urls[0]!);
	assert.equal(u.pathname, "/v0/resource/plugins/pi-bridge/usage");
	assert.equal(u.searchParams.get("session"), "sess-42");
	assert.equal(u.searchParams.get("model"), "claude-opus-5-5");
});

await test("response without pace/session still parses", async () => {
	clearUsageCache();
	mockFetch(OLD_DOC, null);
	const doc = await fetchUsage(cfg, "", { force: true, session: { id: "x" } });
	assert.equal(doc.session, undefined);
	assert.equal(doc.accounts[0]!.groups![0]!.pace, undefined);
	assert.equal(doc.accounts[0]!.groups![0]!.remainingFraction, 0.5);
});

await test("response with pace/session parses", async () => {
	clearUsageCache();
	const v2 = structuredClone(OLD_DOC);
	v2.session = { status: "bound", authIndex: "a1" };
	v2.accounts[0]!.groups![0]!.pace = {
		multiplier: 2.1,
		burnPerHour: 0.2,
		exhaustAt: "2026-11-30T11:30:00Z",
		sampleMinutes: 30,
	};
	mockFetch(v2);
	const doc = await fetchUsage(cfg, "", { force: true, session: { id: "x" } });
	assert.deepEqual(doc.session, { status: "bound", authIndex: "a1" });
	assert.equal(doc.accounts[0]!.groups![0]!.pace!.multiplier, 2.1);
});

await test("in-memory cache is not reused for another session", async () => {
	clearUsageCache();
	mockFetch(OLD_DOC);
	await fetchUsage(cfg, "", { session: { id: "one" } });
	await fetchUsage(cfg, "", { session: { id: "one" } });
	assert.equal(urls.length, 1, "same session served from cache");
	await fetchUsage(cfg, "", { session: { id: "two" } });
	assert.equal(urls.length, 2, "other session refetched");
	assert.equal(new URL(urls[1]!).searchParams.get("session"), "two");
});

done("fetch-usage.test.ts");
