// `latest/*` in a headless child (`pi --mode json --model latest/gpt-sol`):
// the catalogue is fetched when the cache is missing, revalidated (bounded)
// before pinning when it is stale, and left alone when it is current.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cacheNamespace } from "../src/cache-namespace.ts";

process.argv.splice(2, process.argv.length - 2, "--mode", "json", "-p");

const dir = join(process.env.HOME!, ".pi", "agent", "pi-cliproxyapi");
mkdirSync(dir, { recursive: true });
writeFileSync(
	join(dir, "config.json"),
	JSON.stringify({
		proxy: { endpoint: "https://proxy.test/v1", apiKey: "test-key" },
		builtinProviders: {
			openai: { enabled: true, models: ["gpt-6.1-sol", "gpt-6.2-sol"] },
		},
	}),
);
const CACHE = join(dir, "discovery-cache.json");

const entry = (id: string) => ({
	id,
	name: id,
	reasoning: true,
	contextWindow: 272_000,
	maxTokens: 64_000,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
});

/** The bridge's catalogue with gpt-sol resolving to `target`. */
function wellKnown(target: string) {
	return {
		schemaVersion: 1,
		builtinProviders: {
			openai: {
				api: "openai-responses",
				models: [entry("gpt-6.1-sol"), entry("gpt-6.2-sol")],
			},
		},
		customModelPool: [],
		aliases: [{ alias: "gpt-sol", model: target, provider: "codex" }],
	};
}

/** The same catalogue as the extension caches it. */
function cacheFile(target: string, savedAt: number): void {
	writeFileSync(
		CACHE,
		JSON.stringify({
			namespace: cacheNamespace("https://proxy.test/v1", "test-key"),
			savedAt,
			discovery: {
				source: "well-known",
				upstreamVersion: null,
				builtinProviders: [
					{
						name: "openai",
						api: "openai-responses",
						models: [entry("gpt-6.1-sol"), entry("gpt-6.2-sol")],
					},
				],
				customPool: [],
				serverDiscoveryExcludes: [],
				upstreamTotal: 2,
				aliases: [{ alias: "gpt-sol", model: target, provider: "codex" }],
			},
		}),
	);
}

let discoveryGets = 0;
let bridgeTarget = "gpt-6.2-sol";
globalThis.fetch = (async (input: string | URL) => {
	const url = String(input);
	if (url.includes("well-known")) {
		discoveryGets++;
		return new Response(JSON.stringify(wellKnown(bridgeTarget)), { status: 200 });
	}
	return new Response("not found", { status: 404 });
}) as typeof fetch;

const { default: cliproxyapi } = await import("../index.ts");

type Ref = { provider: string; id: string };

/** Boot the extension the way a headless Pi child does, then start a session on latest/gpt-sol. */
async function bootAndStart(): Promise<{ selected: Ref | undefined; registered: Map<string, string[]> }> {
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
			for (const h of handlers.model_select ?? []) await h({ model }, ctx);
			return true;
		},
	};
	await cliproxyapi(pi as unknown as Parameters<typeof cliproxyapi>[0]);
	// Pi resolves --model against the registry before any handler runs.
	assert.ok(registered.get("latest")?.includes("gpt-sol"), "latest/gpt-sol resolvable at startup");
	ctx.model = { provider: "latest", id: "gpt-sol" };
	for (const h of handlers.session_start ?? []) await h({ reason: "startup" }, ctx);
	return { selected: ctx.model, registered };
}

await test("missing cache: the catalogue is fetched and the alias pinned", async () => {
	rmSync(CACHE, { force: true });
	discoveryGets = 0;
	bridgeTarget = "gpt-6.2-sol";
	const { selected } = await bootAndStart();
	assert.ok(discoveryGets >= 1, "discovery GET");
	assert.deepEqual(selected, { provider: "openai", id: "gpt-6.2-sol" });
});

await test("stale cache: revalidated before pinning, pinned to the new target", async () => {
	cacheFile("gpt-6.1-sol", 1); // epoch + 1 ms
	discoveryGets = 0;
	bridgeTarget = "gpt-6.2-sol";
	const { selected } = await bootAndStart();
	assert.ok(discoveryGets >= 1, "revalidated");
	assert.deepEqual(selected, { provider: "openai", id: "gpt-6.2-sol" });
});

await test("current cache: no network, imported alias picks newest concrete evidence not old bridge target", async () => {
	cacheFile("gpt-6.1-sol", Date.now());
	discoveryGets = 0;
	bridgeTarget = "gpt-6.2-sol";
	const { selected } = await bootAndStart();
	assert.equal(discoveryGets, 0);
	assert.deepEqual(selected, { provider: "openai", id: "gpt-6.2-sol" });
});

await test("stale cache, bridge down: last known resolution, no hang", async () => {
	cacheFile("gpt-6.1-sol", 1);
	globalThis.fetch = (async () => {
		throw new Error("bridge down");
	}) as typeof fetch;
	const { selected } = await bootAndStart();
	assert.deepEqual(selected, { provider: "openai", id: "gpt-6.2-sol" });
});

await test("stale cache, bridge 503 but /v1/models up: local alias picks newest from listing, not carried-over bridge resolution", async () => {
	cacheFile("gpt-6.1-sol", 1);
	let listings = 0;
	globalThis.fetch = (async (input: string | URL) => {
		const url = String(input);
		if (url.endsWith("/v1/models")) {
			listings++;
			return new Response(
				JSON.stringify({
					data: [
						{ id: "gpt-6.1-sol", owned_by: "openai" },
						{ id: "gpt-6.2-sol", owned_by: "openai" },
					],
				}),
				{ status: 200 },
			);
		}
		return new Response("unavailable", { status: 503 });
	}) as typeof fetch;
	const { selected } = await bootAndStart();
	assert.ok(listings >= 1, "fell back to /v1/models");
	assert.deepEqual(selected, { provider: "openai", id: "gpt-6.2-sol" });
	// The degraded catalogue keeps the aliases and their original age on disk.
	const saved = JSON.parse(readFileSync(CACHE, "utf8"));
	assert.equal(saved.discovery.source, "v1-models");
	assert.deepEqual(saved.discovery.aliases, [
		{ alias: "gpt-sol", model: "gpt-6.1-sol", provider: "codex" },
	]);
	assert.equal(saved.discovery.aliasesFetchedAt, 1);
});

await test("local stale alias pins after the eight-second budget even if revalidation never returns", async () => {
	const file=join(dir,"config.json"), cfg=JSON.parse(readFileSync(file,"utf8"));
	cfg.aliases=[{name:"latest/gpt-sol",provider:"openai",pattern:"gpt-*-sol"}];
	writeFileSync(file,JSON.stringify(cfg)); cacheFile("gpt-6.1-sol",1);
	let gets=0; globalThis.fetch=async()=>{gets++;return new Promise(()=>{});};
	const start=Date.now(), keepAlive=setInterval(()=>{},1000);
	try {
		const { selected }=await bootAndStart();
		assert.deepEqual(selected,{provider:"openai",id:"gpt-6.2-sol"});
		assert.ok(gets>0); assert.ok(Date.now()-start>=7900 && Date.now()-start<8900);
	} finally { clearInterval(keepAlive); }
});

done("alias-freshness.test.ts");
