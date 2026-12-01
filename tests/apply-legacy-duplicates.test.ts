// A config without patterns registers exactly what 0.5.0 did, including a
// hand-written explicit list that names the same model twice. The expected
// payload below was recorded by running the 0.5.0 apply.ts (commit 56f9618)
// on this config and catalogue — with one deliberate difference (owner
// decision 2026-11-30): a model listed in two custom groups is registered
// once, under the first group in config order. 0.5.0 also sent it as
// corp-b's model `b`.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";

import { applyAll } from "../src/apply.ts";
import type { ProxyConfig } from "../src/config.ts";
import type { Discovery } from "../src/fetch-models.ts";

const entry = (id: string) => ({
	id,
	name: id,
	reasoning: false,
	contextWindow: 1000,
	maxTokens: 100,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
});

function config(withPattern: boolean): ProxyConfig {
	return {
		proxy: { endpoint: "https://p/v1", apiKey: "k" },
		builtinProviders: {
			openai: { enabled: true, models: ["gpt-x", "gpt-y", "gpt-x"] },
			...(withPattern ? { anthropic: { enabled: true, models: [], include: ["claude-*"] } } : {}),
		},
		customProviders: {
			"corp-a": {
				api: "openai-completions",
				models: [
					{ id: "glm-4.7", name: "first", contextWindow: 1111 },
					{ id: "glm-4.7", name: "second", contextWindow: 2222 },
				],
			},
			"corp-b": { api: "openai-completions", models: [{ id: "glm-4.7", name: "b" }] },
		},
		discoveryExcludes: ["*:*"],
		overrides: {},
		refreshIntervalMinutes: 0,
		usageCacheTtlMs: 15000,
	} as unknown as ProxyConfig;
}

const discovery: Discovery = {
	source: "well-known",
	upstreamVersion: null,
	builtinProviders: [{ name: "openai", api: "openai-responses", models: [entry("gpt-x"), entry("gpt-y")] }],
	customPool: [{ ...entry("glm-4.7"), api: "openai-completions", suggestedProvider: "corp-a", ownedBy: "zhipu" }],
	serverDiscoveryExcludes: [],
	upstreamTotal: 3,
};

async function calls(cfg: ProxyConfig) {
	const out: unknown[] = [];
	const pi = {
		registerProvider(name: string, c: { models: Array<{ id: string; name: string; contextWindow: number }> }) {
			if (name === "latest") return;
			out.push({
				name,
				models: c.models.map((m) => ({ id: m.id, name: m.name, contextWindow: m.contextWindow })),
			});
		},
		unregisterProvider() {},
	};
	await applyAll(pi as never, cfg, discovery);
	return out;
}

await test("no patterns: a model listed twice in one list is registered as 0.5.0 did; another group's listing is not", async () => {
	assert.deepEqual(await calls(config(false)), [
		{
			name: "openai",
			models: [
				{ id: "gpt-x", name: "gpt-x", contextWindow: 1000 },
				{ id: "gpt-y", name: "gpt-y", contextWindow: 1000 },
				{ id: "gpt-x", name: "gpt-x", contextWindow: 1000 },
			],
		},
		{
			name: "corp-a",
			models: [
				{ id: "glm-4.7", name: "first", contextWindow: 1111 },
				{ id: "glm-4.7", name: "second", contextWindow: 2222 },
			],
		},
	]);
});

await test("with patterns: a model is registered at most once per provider, first entry wins", async () => {
	const got = (await calls(config(true))) as Array<{ name: string; models: Array<{ id: string; name: string }> }>;
	assert.deepEqual(got.find((c) => c.name === "openai")?.models.map((m) => m.id), ["gpt-x", "gpt-y"]);
	assert.deepEqual(got.find((c) => c.name === "corp-a")?.models.map((m) => m.name), ["first"]);
	assert.equal(got.find((c) => c.name === "corp-b"), undefined, "corp-a, first in config order, owns glm-4.7");
});

done("apply-legacy-duplicates.test.ts");
