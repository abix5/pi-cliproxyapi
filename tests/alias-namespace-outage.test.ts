// The discovery file is shared by every Pi instance. When another credential
// overwrites it during a catalogue outage, an instance that already loaded
// its own aliases must still pin `latest/*` with them.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeDiscoveryCache } from "../src/cache.ts";
import { cacheNamespace } from "../src/cache-namespace.ts";
import type { Discovery } from "../src/fetch-models.ts";

process.argv.splice(2, process.argv.length - 2, "--mode", "json", "-p");

const ENDPOINT = "https://proxy.test/v1";
const dir = join(process.env.HOME!, ".pi", "agent", "pi-cliproxyapi");
mkdirSync(dir, { recursive: true });
writeFileSync(
	join(dir, "config.json"),
	JSON.stringify({
		proxy: { endpoint: ENDPOINT, apiKey: "key-A" },
		builtinProviders: {
			openai: { enabled: true, models: ["gpt-6.1-sol", "gpt-6.2-sol"] },
		},
	}),
);

const entry = (id: string) => ({
	id,
	name: id,
	reasoning: true,
	contextWindow: 272_000,
	maxTokens: 64_000,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
});

/** A cached catalogue with gpt-sol resolving to `target`. */
const discovery = (target: string, aliases = true): Discovery =>
	({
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
		...(aliases ? { aliases: [{ alias: "gpt-sol", model: target, provider: "codex" }] } : {}),
	}) as unknown as Discovery;

/** Catalogue routes are down; /v1/models still lists the models. */
function outage(onFirstCatalogueCall: () => void): void {
	let first = true;
	globalThis.fetch = (async (input: string | URL) => {
		const url = String(input);
		if (url.endsWith("/v1/models")) {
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
		if (first) {
			first = false;
			onFirstCatalogueCall();
		}
		return new Response("unavailable", { status: 503 });
	}) as typeof fetch;
}

const { default: cliproxyapi } = await import("../index.ts");

type Ref = { provider: string; id: string };

/** Boot like a headless Pi child, then start a session on latest/gpt-sol. */
async function bootAndStart(): Promise<Ref | undefined> {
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
	assert.ok(registered.get("latest")?.includes("gpt-sol"), "latest/gpt-sol resolvable at startup");
	ctx.model = { provider: "latest", id: "gpt-sol" };
	for (const h of handlers.session_start ?? []) await h({ reason: "startup" }, ctx);
	return ctx.model;
}

/** Write A's stale catalogue with its own namespace (epoch + 1 ms). */
function seedA(): void {
	writeFileSync(
		join(dir, "discovery-cache.json"),
		JSON.stringify({
			namespace: cacheNamespace(ENDPOINT, "key-A"),
			savedAt: 1,
			discovery: discovery("gpt-6.1-sol"),
		}),
	);
}

await test("another credential's write during an outage: A's loaded alias still pins", async () => {
	seedA();
	// Credential B (another Pi instance) replaces the shared file just as
	// A's refresh finds the catalogue unavailable.
	outage(() => writeDiscoveryCache(cacheNamespace(ENDPOINT, "key-B"), discovery("gpt-6.2-sol")));
	const selected = await bootAndStart();
	assert.deepEqual(selected, { provider: "openai", id: "gpt-6.1-sol" });
});

await test("A's authoritative empty catalogue clears the kept aliases", async () => {
	const { fetchDiscovery } = await import("../src/fetch-models.ts");
	const { loadConfig } = await import("../src/config.ts");
	globalThis.fetch = (async (input: string | URL) => {
		if (String(input).includes("well-known")) {
			return new Response(
				JSON.stringify({
					schemaVersion: 1,
					builtinProviders: {
						openai: {
							api: "openai-responses",
							models: [entry("gpt-6.1-sol"), entry("gpt-6.2-sol")],
						},
					},
					customModelPool: [],
					aliases: [],
				}),
				{ status: 200 },
			);
		}
		return new Response("not found", { status: 404 });
	}) as typeof fetch;
	const cleared = await fetchDiscovery(loadConfig(), "key-A");
	assert.deepEqual(cleared.aliases, []);
	// Then the catalogue goes down and B overwrites the file.
	outage(() => writeDiscoveryCache(cacheNamespace(ENDPOINT, "key-B"), discovery("gpt-6.2-sol")));
	const d = await fetchDiscovery(loadConfig(), "key-A");
	assert.equal(d.source, "v1-models");
	assert.ok(!d.aliases?.length, `no alias resurrected: ${JSON.stringify(d.aliases)}`);
});

done("alias-namespace-outage.test.ts");
