// Image models are never alias targets: a local alias or a `latest/*` alias
// resolving to one is not registered and stays reported as unresolved.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";

import { applyAll } from "../src/apply.ts";
import type { ProxyConfig } from "../src/config.ts";
import type { Discovery, DiscoveryAlias } from "../src/fetch-models.ts";
import { resolveSelection } from "../src/model-filter.ts";

process.argv.splice(2, process.argv.length - 2, "--mode", "json", "-p");

const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const entry = (id: string) => ({ id, name: id, reasoning: true, contextWindow: 272_000, maxTokens: 64_000, cost: zero });

function catalogue(aliases?: DiscoveryAlias[]): Discovery {
	return {
		source: "well-known",
		upstreamVersion: "test",
		builtinProviders: [
			{ name: "openai", api: "openai-responses", models: ["gpt-6.2-sol", "gpt-image-2.5", "gpt-image-2.6"].map(entry) },
		],
		customPool: [],
		serverDiscoveryExcludes: [],
		upstreamTotal: 3,
		...(aliases ? { aliases } : {}),
	};
}

const config = (extra: Partial<ProxyConfig>): ProxyConfig =>
	({
		proxy: { endpoint: "https://proxy.test/v1", apiKey: "sk-alias" },
		builtinProviders: { openai: { enabled: true, models: ["gpt-6.2-sol"] } },
		customProviders: {},
		discoveryExcludes: [],
		overrides: {},
		refreshIntervalMinutes: 0,
		usageCacheTtlMs: 15_000,
		...extra,
	}) as ProxyConfig;

function fakePi() {
	const providers = new Map<string, { models: Array<{ id: string; type?: string; name: string }> }>();
	const pi = {
		registerProvider(name: string, cfg: { models: Array<{ id: string; type?: string; name: string }> }) {
			providers.set(name, cfg);
		},
		unregisterProvider(name: string) {
			providers.delete(name);
		},
		async setModel() {
			throw new Error("applyAll must never call setModel");
		},
	};
	return { pi, providers };
}

await test("Local alias my/paint → gpt-image-2.6 is not registered and reported unresolved", async () => {
	const cfg = config({
		aliases: [
			{ name: "my/paint", provider: "openai", pattern: "gpt-image-*" },
			{ name: "my/sol", provider: "openai", pattern: "gpt-*-sol" },
		],
	});
	const d = catalogue();
	const sel = resolveSelection(cfg, d);
	const paint = sel.aliases.get("my/paint");
	assert.equal(paint?.target, undefined);
	assert.equal(paint?.status, "unavailable");
	assert.deepEqual(paint?.matches, ["gpt-image-2.6", "gpt-image-2.5"]);
	assert.equal(sel.aliases.get("my/sol")?.target, "gpt-6.2-sol");
	// The alias does not select the image model either.
	const rows = sel.builtin.get("openai") ?? [];
	assert.equal(rows.find((r) => r.id === "gpt-image-2.6")?.on, false);

	const { pi, providers } = fakePi();
	await applyAll(pi as never, cfg, d, { fetchedAt: 1 });
	assert.deepEqual(providers.get("my")?.models.map((m) => m.id), ["sol"]);
	assert.deepEqual(providers.get("openai")?.models.map((m) => m.id), ["gpt-6.2-sol"]);
});

await test("An overridden-to-chat id stays an alias target", () => {
	const cfg = config({
		aliases: [{ name: "my/paint", provider: "openai", pattern: "gpt-image-*" }],
		overrides: { "gpt-image-2.6": { type: "chat" } },
	});
	assert.equal(resolveSelection(cfg, catalogue()).aliases.get("my/paint")?.target, "gpt-image-2.6");
});

await test("latest/* alias resolving to an image model is not registered", async () => {
	const cfg = config({ builtinProviders: { openai: { enabled: true, models: ["gpt-6.2-sol", "gpt-image-2.6"] } } });
	const d = catalogue([
		{ alias: "gpt-image", model: "gpt-image-2.6", provider: "codex" },
		{ alias: "gpt-sol", model: "gpt-6.2-sol", provider: "codex" },
	]);
	const { pi, providers } = fakePi();
	await applyAll(pi as never, cfg, d, { fetchedAt: 1 });
	assert.deepEqual(providers.get("latest")?.models.map((m) => m.id), ["gpt-sol"]);
	const openai = providers.get("openai")?.models ?? [];
	assert.equal(openai.find((m) => m.id === "gpt-image-2.6")?.type, "image");
});

done("image-aliases.test.ts");
