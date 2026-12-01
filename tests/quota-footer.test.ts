// Footer updates: painted from cache at once, refreshed in the background,
// and never repainted by a result that belongs to a superseded model/session.
import { done, test } from "./_env.ts";

import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { UsageDocument } from "../src/fetch-usage.ts";
import {
	createQuotaFooter,
	QUOTA_STATUS_KEY,
	type QuotaSource,
} from "../src/quota-footer.ts";
import { cacheNamespace } from "../src/cache-namespace.ts";

const NOW = Date.parse("2026-11-30T10:00:00Z");

function doc(remaining: number): UsageDocument {
	return {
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
						remainingFraction: remaining,
						resetTime: "2026-11-30T14:40:00Z",
					},
				],
			},
		],
	};
}

function fakeUi() {
	const statuses: Array<string | undefined> = [];
	return {
		statuses,
		ui: {
			theme: { fg: (_c: string, t: string) => t },
			setStatus(key: string, text: string | undefined) {
				assert.equal(key, QUOTA_STATUS_KEY);
				statuses.push(text);
			},
		},
	};
}

/** A source whose network loads finish only when the test says so. */
function controlledSource(cachedDoc: UsageDocument | null) {
	const pending: Array<(d: UsageDocument | null) => void> = [];
	const source: QuotaSource = {
		cached: () => cachedDoc,
		load: () => new Promise((resolve) => pending.push(resolve)),
	};
	return { source, pending };
}

const ANTHROPIC = { provider: "anthropic", id: "claude-opus-5-5" };
const CUSTOM = { provider: "proxy-glm", id: "glm-5" };

await test("paints from cache synchronously, before any network result", () => {
	const { source } = controlledSource(doc(0.69));
	const { ui, statuses } = fakeUi();
	const footer = createQuotaFooter(source, () => NOW);
	void footer.update({ ui, model: ANTHROPIC, sessionId: "s1" }, { fetch: true });
	assert.deepEqual(statuses, ["\u{F0627} 5h ⣶69 ↻4:40"]);
});

await test("out-of-order: a late result for the previous model is dropped", async () => {
	const { source, pending } = controlledSource(doc(0.69));
	const { ui, statuses } = fakeUi();
	const footer = createQuotaFooter(source, () => NOW);
	const first = footer.update({ ui, model: ANTHROPIC, sessionId: "s1" }, { fetch: true });
	// Switch to a provider without quota: hidden at once, no fetch for it.
	await footer.update({ ui, model: CUSTOM, sessionId: "s1" }, { fetch: true });
	assert.equal(statuses.at(-1), undefined, "hidden immediately");
	assert.equal(pending.length, 1, "no fetch for a provider without quota");
	// Now the Anthropic refresh completes.
	pending[0]!(doc(0.1));
	await first;
	assert.equal(statuses.at(-1), undefined, "Anthropic segment must not reappear");
});

await test("out-of-order: a late result for the previous session is dropped", async () => {
	const { source, pending } = controlledSource(doc(0.69));
	const { ui, statuses } = fakeUi();
	const footer = createQuotaFooter(source, () => NOW);
	const first = footer.update({ ui, model: ANTHROPIC, sessionId: "old" }, { fetch: true });
	footer.reset(); // session_shutdown
	void footer.update({ ui, model: ANTHROPIC, sessionId: "new" }, { fetch: true });
	const painted = statuses.length;
	pending[0]!(doc(0.1));
	await first;
	assert.equal(statuses.length, painted, "the old session's result is not painted");
	pending[1]!(doc(0.5));
	await new Promise((r) => setImmediate(r));
	assert.equal(statuses.at(-1), "\u{F0627} 5h ⣤50 ↻4:40");
});

await test("an older load never overwrites a newer one for the same target", async () => {
	const { source, pending } = controlledSource(doc(0.69));
	const { ui, statuses } = fakeUi();
	const footer = createQuotaFooter(source, () => NOW);
	const t = { ui, model: ANTHROPIC, sessionId: "s1" };
	const a = footer.update(t, { fetch: true });
	const b = footer.update(t, { fetch: true });
	pending[1]!(doc(0.5));
	await b;
	pending[0]!(doc(0.1));
	await a;
	assert.equal(statuses.at(-1), "\u{F0627} 5h ⣤50 ↻4:40");
});

await test("a throwing UI or source never escapes", async () => {
	const footer = createQuotaFooter(
		{
			cached: () => {
				throw new Error("disk");
			},
			load: () => Promise.reject(new Error("net")),
		},
		() => NOW,
	);
	const ui = {
		theme: { fg: (_c: string, t: string) => t },
		setStatus() {
			throw new Error("stale ctx");
		},
	};
	await footer.update({ ui, model: ANTHROPIC, sessionId: "s1" }, { fetch: true });
	footer.repaint();
});

await test("Terminal resized: refit from cache without loading, stop on shutdown", async () => {
	const cached = doc(0.69);
	cached.accounts[0]!.groups!.push({ id: "seven-day", label: "7d Weekly", remainingFraction: 0.81,
		resetTime: "2026-12-02T14:00:00Z" });
	const { source, pending } = controlledSource(cached);
	const terminal = Object.assign(new EventEmitter(), { columns: 120 });
	const { ui, statuses } = fakeUi();
	const footer = createQuotaFooter(source, () => NOW, terminal);
	footer.watchResize(true);
	footer.watchResize(true); // repeated session_start
	assert.equal(terminal.listenerCount("resize"), 1);
	await footer.update({ ui, model: ANTHROPIC });
	assert.equal(statuses.at(-1), "\u{F0627} 5h ⣶69 ↻4:40  7d ⣷81 ↻2д4ч");
	terminal.columns = 50;
	terminal.emit("resize");
	assert.equal(statuses.at(-1), "\u{F0627} 5h ⣶69  7d ⣷81");
	assert.equal(pending.length, 0);
	footer.reset();
	assert.equal(terminal.listenerCount("resize"), 0);
	terminal.emit("resize");
	assert.equal(statuses.length, 2);
});

// ------------------------------------------------------------ through the extension

await test("extension model_select handler returns while the bridge never answers", async () => {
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
	writeFileSync(
		join(dir, "usage-cache.json"),
		JSON.stringify({
			namespace: cacheNamespace("https://proxy.test/v1", "test-key", ""),
			fetchedAt: 1,
			doc: doc(0.69),
			sessions: {},
		}),
	);
	let fetches = 0;
	globalThis.fetch = (() => {
		fetches++;
		return new Promise<Response>(() => {});
	}) as typeof fetch;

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

	const { ui, statuses } = fakeUi();
	const ctx = {
		hasUI: true,
		ui,
		model: ANTHROPIC,
		sessionManager: { getSessionId: () => "s1" },
		modelRegistry: { find: () => undefined },
	};
	const run = async () => {
		for (const h of handlers.model_select ?? []) await h({ model: ANTHROPIC }, ctx);
	};
	const timedOut = Symbol("timeout");
	const result = await Promise.race([
		run(),
		new Promise((r) => setTimeout(() => r(timedOut), 500).unref()),
	]);
	assert.notEqual(result, timedOut, "model_select waited on the network");
	assert.ok(fetches >= 1, "a background refresh was started");
	assert.ok(statuses.at(-1)?.includes("5h"), "painted from cache");
});

await test("extension: session_start refits the footer on terminal resize, shutdown stops it", async () => {
	// Reuses the config and caches written by the previous test.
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
	const stdout = process.stdout as unknown as { columns?: number };
	const saved = Object.getOwnPropertyDescriptor(process.stdout, "columns");
	Object.defineProperty(process.stdout, "columns", { value: 120, writable: true, configurable: true });
	try {
		const baseline = process.stdout.listenerCount("resize");
		const { ui, statuses } = fakeUi();
		const ctx = {
			hasUI: true,
			ui,
			model: ANTHROPIC,
			sessionManager: { getSessionId: () => "s2" },
			modelRegistry: { find: () => undefined },
		};
		for (const h of handlers.session_start ?? []) await h({ reason: "startup" }, ctx);
		assert.equal(process.stdout.listenerCount("resize"), baseline + 1, "listener installed");
		const wide = statuses.at(-1);
		assert.ok(wide?.includes("↻"), `full segment at 120 columns: ${wide}`);
		stdout.columns = 20;
		process.stdout.emit("resize");
		const narrow = statuses.at(-1);
		assert.ok(narrow?.includes("5h") && !narrow.includes("↻"), `refit at 20 columns: ${narrow}`);
		for (const h of handlers.session_shutdown ?? []) await h({}, ctx);
		assert.equal(process.stdout.listenerCount("resize"), baseline, "listener removed");
	} finally {
		if (saved) Object.defineProperty(process.stdout, "columns", saved);
		else delete (process.stdout as unknown as { columns?: number }).columns;
	}
});

done("quota-footer.test.ts");
// The never-answering fetches leave abort timers behind; do not wait for them.
process.exit();
