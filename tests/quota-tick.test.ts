// The footer countdown moves while the session is idle: a <=60 s timer
// repaints it, and session_shutdown clears the timer.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cacheNamespace } from "../src/cache-namespace.ts";

const dir = join(process.env.HOME!, ".pi", "agent", "pi-cliproxyapi");
mkdirSync(dir, { recursive: true });
writeFileSync(
	join(dir, "config.json"),
	JSON.stringify({
		proxy: { endpoint: "https://proxy.test/v1", apiKey: "test-key" },
		builtinProviders: {},
		refreshIntervalMinutes: 0,
	}),
);
writeFileSync(
	join(dir, "discovery-cache.json"),
	JSON.stringify({
		namespace: cacheNamespace("https://proxy.test/v1", "test-key"),
		savedAt: Date.now(),
		discovery: {
			source: "well-known",
			upstreamVersion: null,
			builtinProviders: [],
			customPool: [],
			serverDiscoveryExcludes: [],
			upstreamTotal: 0,
		},
	}),
);
const realNow = Date.now;
let now = Date.parse("2026-11-30T10:00:00Z");
Date.now = () => now;
writeFileSync(
	join(dir, "usage-cache.json"),
	JSON.stringify({
		namespace: cacheNamespace("https://proxy.test/v1", "test-key", ""),
		fetchedAt: now,
		doc: {
			schemaVersion: 1,
			generatedAt: "2026-11-30T10:00:00Z",
			unsupportedProviders: [],
			accounts: [
				{
					provider: "claude",
					account: "a",
					authIndex: "a1",
					label: "a",
					status: "active",
					disabled: false,
					unavailable: false,
					success: 0,
					failed: 0,
					lastRequestAt: null,
					supported: true,
					groups: [
						{
							id: "five-hour",
							label: "5h Session",
							remainingFraction: 0.69,
							resetTime: "2026-11-30T14:40:00Z",
						},
					],
				},
			],
		},
		sessions: {},
	}),
);
// The bridge is down: ticks repaint from the cache.
globalThis.fetch = (async () => {
	throw new Error("bridge down");
}) as typeof fetch;

// Capture the extension's intervals instead of waiting for them.
const intervals = new Map<number, { fn: () => void; ms: number }>();
let nextId = 1;
const realSetInterval = globalThis.setInterval;
const realClearInterval = globalThis.clearInterval;
globalThis.setInterval = ((fn: () => void, ms: number) => {
	const id = nextId++;
	intervals.set(id, { fn, ms });
	return { id, unref() {} } as unknown as ReturnType<typeof setInterval>;
}) as typeof setInterval;
globalThis.clearInterval = ((h: { id?: number } | undefined) => {
	if (h?.id !== undefined) intervals.delete(h.id);
}) as typeof clearInterval;

const settle = () => new Promise((r) => setImmediate(r));

try {
	const { default: cliproxyapi } = await import("../index.ts");
	const handlers: Record<string, Array<(e: unknown, c: unknown) => unknown>> = {};
	await cliproxyapi({
		on(name: string, h: (e: unknown, c: unknown) => unknown) {
			(handlers[name] ??= []).push(h);
		},
		registerProvider() {},
		unregisterProvider() {},
		registerCommand() {},
		setModel: async () => true,
	} as unknown as Parameters<typeof cliproxyapi>[0]);
	const emit = async (name: string, event: unknown) => {
		for (const h of handlers[name] ?? []) await h(event, ctx);
	};

	const statuses: Array<string | undefined> = [];
	const ctx = {
		hasUI: true,
		ui: {
			theme: { fg: (_c: string, t: string) => t },
			setStatus: (_k: string, t: string | undefined) => statuses.push(t),
			notify() {},
		},
		model: { provider: "anthropic", id: "claude-opus-5-5" },
		sessionManager: { getSessionId: () => "s1" },
		modelRegistry: { find: () => undefined },
	};

	await test("session_start starts a <=60 s footer timer", async () => {
		assert.equal(intervals.size, 0);
		await emit("session_start", { reason: "startup" });
		await settle();
		assert.equal(intervals.size, 1);
		const [{ ms }] = intervals.values();
		assert.ok(ms <= 60_000, `interval ${ms}`);
		assert.ok(statuses.at(-1)?.includes("↻4:40"), statuses.at(-1));
	});

	await test("an idle tick moves the countdown", async () => {
		now += 10 * 60_000;
		for (const { fn } of intervals.values()) fn();
		await settle();
		assert.ok(statuses.at(-1)?.includes("↻4:30"), statuses.at(-1));
	});

	await test("a second session_start replaces the timer instead of adding one", async () => {
		await emit("session_start", { reason: "reload" });
		assert.equal(intervals.size, 1);
	});

	await test("session_shutdown clears the timer", async () => {
		await emit("session_shutdown", { reason: "quit" });
		assert.equal(intervals.size, 0);
	});
} finally {
	globalThis.setInterval = realSetInterval;
	globalThis.clearInterval = realClearInterval;
	Date.now = realNow;
}

done("quota-tick.test.ts");
