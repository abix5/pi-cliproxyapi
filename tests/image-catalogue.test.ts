// The catalogue's optional per-model `type` and `overrides[id].type` in the
// config: both are read, unknown values dropped, nothing added on save.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

import { CONFIG_DIR, CONFIG_PATH, loadConfig, saveConfig, type ProxyConfig } from "../src/config.ts";
import { fetchDiscovery } from "../src/fetch-models.ts";

const entry = (id: string, extra: Record<string, unknown> = {}) => ({
	id,
	name: id,
	reasoning: false,
	contextWindow: 272_000,
	maxTokens: 64_000,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	...extra,
});

globalThis.fetch = (async (input: string | URL) => {
	if (!String(input).includes("well-known")) return new Response("not found", { status: 404 });
	return new Response(
		JSON.stringify({
			schemaVersion: 1,
			builtinProviders: {
				openai: {
					api: "openai-responses",
					models: [
						entry("gpt-image-2.6", { type: "image" }),
						entry("gpt-image-2.5", { type: "chat" }),
						entry("gpt-image-1.5", { type: "embedding" }),
						entry("gpt-6.2-sol"),
					],
				},
			},
			customModelPool: [
				{ ...entry("vendor-painter-1", { type: "image" }), api: "openai-completions", owned_by: "vendor" },
				{ ...entry("glm-5"), api: "openai-completions", owned_by: "zhipu" },
			],
		}),
		{ status: 200 },
	);
}) as typeof fetch;

const cfg = {
	proxy: { endpoint: "https://proxy.test/v1", apiKey: "sk-test" },
	discoveryExcludes: [],
	builtinProviders: {},
	customProviders: {},
	overrides: {},
} as unknown as ProxyConfig;

await test("Built-in and custom-pool entries carry the catalogue type; unknown or absent is dropped", async () => {
	const d = await fetchDiscovery(cfg, "sk-test", false);
	const byId = new Map(d.builtinProviders.flatMap((p) => p.models).map((m) => [m.id, m]));
	assert.equal(byId.get("gpt-image-2.6")?.type, "image");
	assert.equal(byId.get("gpt-image-2.5")?.type, "chat");
	assert.equal(Object.hasOwn(byId.get("gpt-image-1.5")!, "type"), false);
	assert.equal(Object.hasOwn(byId.get("gpt-6.2-sol")!, "type"), false);
	const pool = new Map(d.customPool.map((m) => [m.id, m]));
	assert.equal(pool.get("vendor-painter-1")?.type, "image");
	assert.equal(Object.hasOwn(pool.get("glm-5")!, "type"), false);
});

await test("overrides[id].type is loaded and saved unchanged; save adds no type key", () => {
	mkdirSync(CONFIG_DIR, { recursive: true });
	const raw = {
		proxy: { endpoint: "https://proxy.test/v1", apiKey: "sk-test" },
		builtinProviders: { openai: { enabled: true, models: ["gpt-6.2-sol"] } },
		customProviders: {},
		overrides: {
			"gemini-2.5-flash-image": { type: "chat" },
			"vendor-painter-1": { type: "image", name: "Painter" },
			"gpt-6.2-sol": { maxTokens: 4096 },
		},
	};
	writeFileSync(CONFIG_PATH, JSON.stringify(raw, null, 2));
	const loaded = loadConfig();
	assert.equal(loaded.overrides["gemini-2.5-flash-image"]?.type, "chat");
	assert.equal(loaded.overrides["vendor-painter-1"]?.type, "image");
	saveConfig(loaded);
	const saved = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
	assert.deepEqual(saved.overrides, raw.overrides);
	assert.equal(Object.hasOwn(saved.overrides["gpt-6.2-sol"], "type"), false);
	assert.equal(Object.hasOwn(saved.builtinProviders.openai, "include"), false);
	assert.equal(Object.hasOwn(saved.builtinProviders.openai, "exclude"), false);
});

done("image-catalogue.test.ts");
