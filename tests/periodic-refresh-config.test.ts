// The periodic background refresh applies the config that is saved when its
// fetch RETURNS, not the one read when the fetch started: a hub save (and
// apply) made while the request is in flight must not be undone.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cacheNamespace } from "../src/cache-namespace.ts";

process.argv.splice(2);
let periodic: () => void;
const originalInterval = globalThis.setInterval;
// Capture the 1-minute discovery refresh instead of scheduling it.
globalThis.setInterval = ((fn, ms, ...args) => {
	if (ms === 60_000) {
		periodic = fn;
		return { unref() {} };
	}
	return originalInterval(fn, ms, ...args);
}) as typeof globalThis.setInterval;
const tick = () => new Promise((r) => setImmediate(r));

const ENDPOINT = "https://proxy.test/v1";
const KEY = "test-key";
const dir = join(process.env.HOME!, ".pi", "agent", "pi-cliproxyapi");
mkdirSync(dir, { recursive: true });
const writeConfig = (include: string[]) =>
	writeFileSync(
		join(dir, "config.json"),
		JSON.stringify({
			proxy: { endpoint: ENDPOINT, apiKey: KEY },
			refreshIntervalMinutes: 1,
			builtinProviders: { openai: { enabled: true, models: [], include } },
		}),
	);
writeConfig(["gpt-*"]);

const entry = (id: string) => ({
	id,
	name: id,
	reasoning: true,
	contextWindow: 272_000,
	maxTokens: 64_000,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
});
const IDS = ["gpt-6.1-sol", "gpt-6.2-sol"];

// A stale cached catalogue (saved at epoch + 1 ms): boot revalidates it once.
writeFileSync(
	join(dir, "discovery-cache.json"),
	JSON.stringify({
		namespace: cacheNamespace(ENDPOINT, KEY),
		savedAt: 1,
		discovery: {
			source: "well-known",
			upstreamVersion: null,
			builtinProviders: [{ name: "openai", api: "openai-responses", models: IDS.map(entry) }],
			customPool: [],
			serverDiscoveryExcludes: [],
			upstreamTotal: 2,
			aliases: [{ alias: "gpt-sol", model: "gpt-6.2-sol", provider: "codex" }],
		},
	}),
);

let discoveryGets = 0;
let started: () => void;
let release: () => void;
globalThis.fetch = (async (input: string | URL) => {
	if (!String(input).includes("well-known")) return new Response("not found", { status: 404 });
	discoveryGets++;
	// Hold the periodic (second) fetch until the test releases it.
	if (discoveryGets === 2) {
		await new Promise<void>((r) => {
			release = r;
			started();
		});
	}
	return Response.json({
		schemaVersion: 1,
		builtinProviders: { openai: { api: "openai-responses", models: IDS.map(entry) } },
		customModelPool: [],
		aliases: [{ alias: "gpt-sol", model: "gpt-6.2-sol", provider: "codex" }],
	});
}) as typeof fetch;

const { loadConfig } = await import("../src/config.ts");
const { applyAll } = await import("../src/apply.ts");
const { readDiscoveryCache } = await import("../src/cache.ts");
const { default: cliproxyapi } = await import("../index.ts");

type Ref = { provider: string; id: string };

await test("periodic refresh does not undo a save made during its fetch", async () => {
	const registered = new Map<string, string[]>();
	const handlers: Record<string, Array<(e: unknown, c: unknown) => Promise<void> | void>> = {};
	const ctx = {
		hasUI: false,
		model: undefined as Ref | undefined,
		modelRegistry: {
			find: (provider: string, id: string) =>
				registered.get(provider)?.includes(id) ? { provider, id } : undefined,
		},
	};
	const pi = {
		registerProvider(name: string, config: { models?: Array<{ id: string }> }) {
			registered.set(name, (config.models ?? []).map((m) => m.id));
		},
		unregisterProvider(name: string) {
			registered.delete(name);
		},
		registerCommand() {},
		on(name: string, h: (e: unknown, c: unknown) => Promise<void> | void) {
			(handlers[name] ??= []).push(h);
		},
		async setModel(model: Ref) {
			ctx.model = { provider: model.provider, id: model.id };
			return true;
		},
	};
	await cliproxyapi(pi as unknown as Parameters<typeof cliproxyapi>[0]);
	assert.deepEqual(registered.get("openai"), IDS, "startup applies include gpt-*");

	await tick();
	await tick(); // finish the cached boot revalidation
	assert.equal(discoveryGets, 1, "only the boot revalidation fetched so far");
	const fetching = new Promise<void>((r) => (started = r));
	periodic();
	await fetching;
	writeConfig(["gpt-6.2-*"]); // save while the periodic fetch is held
	await applyAll(
		pi as never,
		loadConfig(),
		readDiscoveryCache(cacheNamespace(ENDPOINT, KEY))!.discovery,
	);
	assert.deepEqual(registered.get("openai"), [IDS[1]]);
	const between = registered.get("openai");
	release();
	for (let i = 0; i < 3; i++) await tick();
	assert.deepEqual(between, [IDS[1]]);
	assert.equal(discoveryGets, 2, "the periodic fetch ran");
	assert.deepEqual(
		registered.get("openai"),
		[IDS[1]],
		"the saved gpt-6.2-* survives the periodic refresh that started before it",
	);

});

await test("saving a first connection starts its refresh timer; saving zero cancels it", async () => {
	const { rmSync } = await import("node:fs");
	rmSync(join(dir, "config.json"));
	const commands = new Map<string, Function>();
	let scheduled = 0,
		cancelled = 0;
	const originalClear = globalThis.clearInterval;
	const token = { unref() {} } as NodeJS.Timeout;
	globalThis.setInterval = ((_fn, ms) => {
		assert.equal(ms, 120000);
		scheduled++;
		return token;
	}) as typeof globalThis.setInterval;
	globalThis.clearInterval = ((id) => {
		if (id === token) cancelled++;
	}) as typeof globalThis.clearInterval;
	try {
		await cliproxyapi({
			registerCommand(name: string, spec: { handler: Function }) {
				commands.set(name, spec.handler);
			},
			on() {},
			registerProvider() {},
			unregisterProvider() {},
		} as never);
		const save = async (first: boolean) => {
			await commands.get("cliproxy")!("settings", {
				hasUI: true,
				ui: {
					custom: async (factory: Function) => {
						const h = factory(
							{ rows: 24, requestRender() {} },
							{ fg: (_: string, s: string) => s, bold: (s: string) => s },
							{},
							() => {},
						);
						const key = (k: string) => h.handleInput(k);
						const type = (s: string) => ["e", "\x15", ...s, "\r"].forEach(key);
						if (first) {
							type(ENDPOINT);
							key("\x1b[B");
							type(KEY);
							key("\x1b[B");
							type("corp");
							key("\x1b[B");
						} else for (let i = 0; i < 3; i++) key("\x1b[B");
						type(first ? "2" : "0");
						key("s");
						await tick();
						await tick();
					},
				},
			});
		};
		await save(true);
		assert.equal(scheduled, 1);
		await save(false);
		assert.equal(cancelled, 1);
	} finally {
		globalThis.setInterval = originalInterval;
		globalThis.clearInterval = originalClear;
	}
});

done("periodic-refresh-config.test.ts");
