// The revalidation before a `latest/*` pin applies the config that is saved
// NOW, not the one loaded at startup: a hub save that narrowed the filters
// after boot must not be undone by an old copy of the config.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cacheNamespace } from "../src/cache-namespace.ts";

process.argv.splice(2, process.argv.length - 2, "--mode", "json", "-p");

const ENDPOINT = "https://proxy.test/v1";
const KEY = "test-key";
const dir = join(process.env.HOME!, ".pi", "agent", "pi-cliproxyapi");
mkdirSync(dir, { recursive: true });
const writeConfig = (include: string[]) =>
	writeFileSync(
		join(dir, "config.json"),
		JSON.stringify({
			proxy: { endpoint: ENDPOINT, apiKey: KEY },
			aliases: [{ name: "latest/gpt-sol", provider: "openai", pattern: "gpt-*-sol" }],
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

// A stale cached catalogue (saved at epoch + 1 ms): the pin revalidates first.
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
globalThis.fetch = (async (input: string | URL) => {
	if (!String(input).includes("well-known")) return new Response("not found", { status: 404 });
	discoveryGets++;
	return Response.json({
		schemaVersion: 1,
		builtinProviders: { openai: { api: "openai-responses", models: IDS.map(entry) } },
		customModelPool: [],
		aliases: [{ alias: "gpt-sol", model: "gpt-6.2-sol", provider: "codex" }],
	});
}) as typeof fetch;

const { default: cliproxyapi } = await import("../index.ts");

type Ref = { provider: string; id: string };

await test("alias revalidation applies the config saved after startup", async () => {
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

	// The hub saves a narrower include while the session runs.
	writeConfig(["gpt-6.2-*"]);

	ctx.model = { provider: "latest", id: "gpt-sol" };
	for (const h of handlers.session_start ?? []) await h({ reason: "startup" }, ctx);
	assert.ok(discoveryGets >= 1, "the stale catalogue was revalidated");
	assert.deepEqual(ctx.model, { provider: "openai", id: "gpt-6.2-sol" }, "pin kept");
	assert.deepEqual(registered.get("openai"), ["gpt-6.2-sol"], "saved filters, not startup ones");
});

done("alias-revalidate-config.test.ts");
