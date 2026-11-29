// `latest/*` aliases: registration from the catalogue.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";

import { applyAll } from "../src/apply.ts";
import type { ProxyConfig } from "../src/config.ts";
import type { Discovery, DiscoveryAlias } from "../src/fetch-models.ts";
import { aliasTarget } from "../src/aliases.ts";

const cfg = {
	proxy: {
		endpoint: "https://proxy.example/v1",
		apiKey: "sk-test",
		providerPrefix: "proxy",
	},
	builtinProviders: {
		anthropic: {
			enabled: true,
			models: ["claude-opus-5-5", "claude-sonnet-5-5"],
		},
		openai: { enabled: true, models: ["gpt-6.1-sol"] },
	},
	customProviders: {},
	overrides: {},
	discoveryExcludes: [],
} as unknown as ProxyConfig;

const model = (id: string, contextWindow: number) => ({
	id,
	name: id,
	reasoning: true,
	contextWindow,
	maxTokens: 64_000,
	cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6 },
	input: ["text", "image"] as ("text" | "image")[],
});

function discovery(aliases?: DiscoveryAlias[]): Discovery {
	return {
		source: "well-known",
		upstreamVersion: null,
		builtinProviders: [
			{
				name: "anthropic",
				api: "anthropic-messages",
				models: [
					model("claude-opus-5-5", 1_000_000),
					model("claude-sonnet-5-5", 400_000),
				],
			},
			{
				name: "openai",
				api: "openai-responses",
				models: [model("gpt-6.1-sol", 272_000)],
			},
		],
		customPool: [],
		serverDiscoveryExcludes: [],
		upstreamTotal: 3,
		...(aliases ? { aliases } : {}),
	};
}

type Registered = { name: string; config: any };
function fakePi() {
	const registered: Registered[] = [];
	const unregistered: string[] = [];
	return {
		registered,
		unregistered,
		registerProvider(name: string, config: unknown) {
			registered.push({ name, config });
		},
		unregisterProvider(name: string) {
			unregistered.push(name);
		},
	};
}

const ALIASES: DiscoveryAlias[] = [
	{ alias: "opus", model: "claude-opus-5-5", provider: "claude" },
	{ alias: "gpt-sol", model: "gpt-6.1-sol", provider: "codex" },
	// Resolves to a model the user did not whitelist: not registered.
	{ alias: "haiku", model: "claude-haiku-5-5", provider: "claude" },
];

await test("alias listed with name and the resolved model's metadata", async () => {
	const pi = fakePi();
	const report = await applyAll(pi as any, cfg, discovery(ALIASES));
	const latest = pi.registered.find((r) => r.name === "latest");
	assert.ok(latest, "latest provider registered");
	const opus = latest.config.models.find((m: any) => m.id === "opus");
	assert.equal(opus.name, "Opus (latest: claude-opus-5-5)");
	assert.equal(opus.contextWindow, 1_000_000);
	assert.equal(opus.maxTokens, 64_000);
	assert.equal(opus.reasoning, true);
	assert.deepEqual(opus.input, ["text", "image"]);
	assert.deepEqual(opus.cost, model("x", 0).cost);
	assert.equal(opus.api, "anthropic-messages");
	assert.equal(opus.baseUrl, "https://proxy.example");

	const sol = latest.config.models.find((m: any) => m.id === "gpt-sol");
	assert.equal(sol.name, "GPT Sol (latest: gpt-6.1-sol)");
	assert.equal(sol.api, "openai-responses");
	assert.equal(sol.baseUrl, "https://proxy.example/v1");
	assert.equal(sol.contextWindow, 272_000);

	assert.ok(!latest.config.models.some((m: any) => m.id === "haiku"));
	assert.deepEqual(aliasTarget("opus"), {
		provider: "anthropic",
		id: "claude-opus-5-5",
	});
	assert.deepEqual(aliasTarget("gpt-sol"), {
		provider: "openai",
		id: "gpt-6.1-sol",
	});
	assert.equal(aliasTarget("haiku"), undefined);
	assert.ok(report.registered.some((r) => r.provider === "latest"));
});

await test("no aliases from the bridge: no latest/* models", async () => {
	const pi = fakePi();
	await applyAll(pi as any, cfg, discovery(undefined));
	assert.ok(!pi.registered.some((r) => r.name === "latest"));
	assert.equal(aliasTarget("opus"), undefined);
	assert.deepEqual(pi.unregistered, ["latest"], "drops the earlier registration");
});

await test("empty aliases list: no latest/* models, nothing to drop", async () => {
	const pi = fakePi();
	await applyAll(pi as any, cfg, discovery([]));
	assert.ok(!pi.registered.some((r) => r.name === "latest"));
	assert.deepEqual(pi.unregistered, []);
});

await test("a configured provider named latest wins", async () => {
	await applyAll(fakePi() as any, cfg, discovery(ALIASES));
	assert.ok(aliasTarget("opus"), "seeded");
	const pi = fakePi();
	const taken = {
		...cfg,
		customProviders: { latest: { api: "openai-completions", models: [] } },
	} as unknown as ProxyConfig;
	const report = await applyAll(pi as any, taken, discovery(ALIASES));
	assert.ok(!pi.registered.some((r) => r.name === "latest"));
	assert.ok(report.skipped.some((s) => s.provider === "latest"));
	assert.equal(aliasTarget("opus"), undefined, "no stale targets");
	// The configured `latest` has no models, so it was not registered: the only
	// `latest` in the registry is this extension's stale alias provider.
	assert.deepEqual(pi.unregistered, ["latest"], "stale alias provider removed");
});

await test("a configured latest that is not registered removes our stale aliases", async () => {
	// One registry across refreshes, as in a live session.
	const pi = fakePi();
	await applyAll(pi as any, cfg, discovery(ALIASES));
	assert.ok(pi.registered.some((r) => r.name === "latest"), "aliases registered");
	const emptyLatest = {
		...cfg,
		customProviders: { latest: { api: "openai-completions", models: [] } },
	} as unknown as ProxyConfig;
	await applyAll(pi as any, emptyLatest, discovery(ALIASES));
	assert.deepEqual(pi.unregistered, ["latest"], "stale alias provider dropped");
	assert.equal(aliasTarget("opus"), undefined);
	// Further refreshes do not unregister a provider we no longer own.
	await applyAll(pi as any, emptyLatest, discovery(ALIASES));
	assert.deepEqual(pi.unregistered, ["latest"]);
});

await test("a registered configured latest replaces ours without an unregister", async () => {
	const pi = fakePi();
	await applyAll(pi as any, cfg, discovery(ALIASES));
	const realLatest = {
		...cfg,
		customProviders: {
			latest: { api: "openai-completions", models: [{ id: "claude-opus-5-5" }] },
		},
	} as unknown as ProxyConfig;
	await applyAll(pi as any, realLatest, discovery(ALIASES));
	assert.deepEqual(pi.unregistered, []);
	const last = pi.registered.filter((r) => r.name === "latest").at(-1)!;
	assert.deepEqual(
		last.config.models.map((m: any) => m.id),
		["claude-opus-5-5"],
		"the configured provider is what is registered now",
	);
	// Config removed again: aliases come back.
	await applyAll(pi as any, cfg, discovery(ALIASES));
	assert.ok(aliasTarget("opus"));
});

// ------------------------------------------------------------ provenance

const chat = (id: string) => ({ id, name: id });

await test("a same-id model from an unrelated provider is never the target", async () => {
	// anthropic does not whitelist opus 5-6; a custom Chat Completions provider
	// happens to register the same id.
	const dup = {
		...cfg,
		builtinProviders: {
			anthropic: { enabled: true, models: ["claude-sonnet-5-5"] },
		},
		customProviders: {
			"proxy-misc": { api: "openai-completions", models: [chat("claude-opus-5-5")] },
		},
	} as unknown as ProxyConfig;
	const pi = fakePi();
	await applyAll(pi as any, dup, discovery(ALIASES));
	assert.equal(aliasTarget("opus"), undefined, "not pinned to proxy-misc");
	const latest = pi.registered.find((r) => r.name === "latest");
	assert.ok(!latest?.config.models.some((m: any) => m.id === "opus"));
});

await test("an OpenAI-compatible alias resolves to the provider serving that upstream", async () => {
	const pool = (id: string, ownedBy: string) => ({
		...model(id, 200_000),
		api: "openai-completions" as const,
		suggestedProvider: "proxy-x",
		ownedBy,
	});
	const d = {
		...discovery([{ alias: "glm", model: "glm-5", provider: "zai" }]),
		customPool: [pool("glm-5", "ZAI")],
	};
	const both = {
		...cfg,
		customProviders: {
			// Registered first, but the pool says nothing ties it to zai.
			"proxy-other": { api: "openai-completions", models: [chat("glm-5")] },
		},
	} as unknown as ProxyConfig;
	// Same id in two providers: only the one whose upstream matches qualifies.
	const pi = fakePi();
	await applyAll(pi as any, both, d);
	assert.deepEqual(aliasTarget("glm"), { provider: "proxy-other", id: "glm-5" }, "pool ownedBy ZAI → zai");
	const wrong = { ...d, customPool: [pool("glm-5", "moonshot")] };
	await applyAll(fakePi() as any, both, wrong);
	assert.equal(aliasTarget("glm"), undefined, "ownedBy moonshot is not zai");
});

await test("a claude alias never resolves through codex's provider", async () => {
	const pi = fakePi();
	await applyAll(pi as any, cfg, discovery([
		{ alias: "sol", model: "gpt-6.1-sol", provider: "claude" },
	]));
	assert.equal(aliasTarget("sol"), undefined);
});

done("aliases.test.ts");
