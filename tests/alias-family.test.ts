// New versions of an allowed family are registered for `latest/*` automatically.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";

import { applyAll } from "../src/apply.ts";
import { aliasTarget, autoAllowedModels, familyPattern } from "../src/aliases.ts";
import type { ProxyConfig } from "../src/config.ts";
import type { Discovery, DiscoveryAlias } from "../src/fetch-models.ts";
import { parseAliases } from "../src/fetch-models.ts";

const cfg = {
	proxy: {
		endpoint: "https://proxy.example/v1",
		apiKey: "sk-test",
		providerPrefix: "proxy",
	},
	builtinProviders: {
		// Only the older Opus is whitelisted; no Fable at all.
		anthropic: { enabled: true, models: ["claude-opus-5-5", "claude-sonnet-5-5"] },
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

function discovery(aliases: DiscoveryAlias[]): Discovery {
	return {
		source: "well-known",
		upstreamVersion: null,
		builtinProviders: [
			{
				name: "anthropic",
				api: "anthropic-messages",
				models: [
					model("claude-opus-5-5", 1_000_000),
					model("claude-opus-5-6", 2_000_000),
					model("claude-sonnet-5-5", 400_000),
					model("claude-fable-5-2", 500_000),
				],
			},
			{ name: "openai", api: "openai-responses", models: [model("gpt-6.1-sol", 272_000)] },
		],
		customPool: [],
		serverDiscoveryExcludes: [],
		upstreamTotal: 5,
		aliases,
	};
}

function fakePi() {
	const registered: { name: string; config: any }[] = [];
	return {
		registered,
		registerProvider(name: string, config: unknown) {
			registered.push({ name, config });
		},
		unregisterProvider() {},
	};
}

const ALIASES: DiscoveryAlias[] = [
	{
		alias: "opus",
		model: "claude-opus-5-6",
		provider: "claude",
		pattern: "^claude-opus-(\\d+)(?:-(\\d+))?$",
	},
	{
		alias: "fable",
		model: "claude-fable-5-2",
		provider: "claude",
		pattern: "^claude-fable-(\\d+)(?:-(\\d+))?$",
	},
];

await test("new Opus version appears: latest/opus pins it and it is registered", async () => {
	const pi = fakePi();
	await applyAll(pi as any, cfg, discovery(ALIASES));
	const anthropic = pi.registered.find((r) => r.name === "anthropic")!;
	const ids = anthropic.config.models.map((m: any) => m.id);
	assert.ok(ids.includes("claude-opus-5-6"), ids.join(","));
	assert.ok(ids.includes("claude-opus-5-5"), "whitelisted model kept");
	const v56 = anthropic.config.models.find((m: any) => m.id === "claude-opus-5-6");
	assert.equal(v56.contextWindow, 2_000_000);

	const latest = pi.registered.find((r) => r.name === "latest")!;
	const opus = latest.config.models.find((m: any) => m.id === "opus");
	assert.equal(opus.name, "Opus (latest: claude-opus-5-6)");
	assert.deepEqual(aliasTarget("opus"), { provider: "anthropic", id: "claude-opus-5-6" });
});

await test("family not allowed: latest/fable is not registered", async () => {
	const pi = fakePi();
	await applyAll(pi as any, cfg, discovery(ALIASES));
	const anthropic = pi.registered.find((r) => r.name === "anthropic")!;
	assert.ok(!anthropic.config.models.some((m: any) => m.id === "claude-fable-5-2"));
	const latest = pi.registered.find((r) => r.name === "latest")!;
	assert.ok(!latest.config.models.some((m: any) => m.id === "fable"));
	assert.equal(aliasTarget("fable"), undefined);
});

await test("old bridge without pattern: only whitelisted targets are aliased", async () => {
	const pi = fakePi();
	await applyAll(
		pi as any,
		cfg,
		discovery([{ alias: "opus", model: "claude-opus-5-6", provider: "claude" }]),
	);
	const anthropic = pi.registered.find((r) => r.name === "anthropic")!;
	assert.ok(!anthropic.config.models.some((m: any) => m.id === "claude-opus-5-6"));
	assert.equal(pi.registered.find((r) => r.name === "latest"), undefined);
});

await test("auto-allowed target must be on the proxy and of the same provider", () => {
	// A codex alias never widens the anthropic whitelist.
	assert.deepEqual(
		autoAllowedModels(
			[{ alias: "x", model: "claude-opus-9", provider: "codex", pattern: "^claude-opus-\\d+$" }],
			"anthropic",
			["claude-opus-5-5"],
		),
		[],
	);
	// A target missing from the proxy is not registered even when allowed.
	return (async () => {
		const pi = fakePi();
		await applyAll(
			pi as any,
			cfg,
			discovery([{ ...ALIASES[0]!, model: "claude-opus-5-7" }]),
		);
		const anthropic = pi.registered.find((r) => r.name === "anthropic")!;
		assert.ok(!anthropic.config.models.some((m: any) => m.id === "claude-opus-5-7"));
	})();
});

await test("patterns: the bridge's built-ins and the Go (?i) flag are accepted", () => {
	const opus = familyPattern("^claude-opus-(\\d+)(?:-(\\d+))?$")!;
	assert.ok(opus.test("claude-opus-5") && opus.test("claude-opus-5-5"));
	assert.ok(!opus.test("x-claude-opus-5") && !opus.test("claude-opus-5-5-beta"));
	const sol = familyPattern("^gpt-(\\d+)(?:\\.(\\d+))?-sol$")!;
	assert.ok(sol.test("gpt-6-sol") && sol.test("gpt-6.1-sol"));
	assert.ok(!sol.test("gpt-6x1-sol"), "escaped dot is a literal");
	assert.ok(familyPattern("(?i)^claude-opus-\\d+$")!.test("Claude-Opus-5"));
});

await test("patterns outside the safe grammar are ignored", () => {
	for (const p of [
		"claude-opus-\\d+", // not anchored
		"^claude-opus-\\d+(-\\d+)*$", // nested quantifier
		"^(a+)+$",
		"^(?:a|aa)+$",
		"^(\\d+)+x$",
		"^claude-.*$",
		"^[a-z]+$",
		"^gpt-\\d+\\d+$", // adjacent digit runs
		"^x(?:-(?:y)?)?$", // nested group
		"^x(?:\\d+)?$", // group starting with a digit run
		"(unclosed",
		"^" + "a".repeat(300) + "$",
	]) {
		assert.equal(familyPattern(p), null, p);
	}
	assert.equal(familyPattern(undefined), null);
});

await test("catastrophic pattern is rejected fast and leaves the whitelist intact", async () => {
	const evil = "^(a+)+$";
	const started = performance.now();
	const allowed = autoAllowedModels(
		[{ alias: "opus", model: "claude-opus-5-6", provider: "claude", pattern: evil }],
		"anthropic",
		["a".repeat(40) + "!"],
	);
	assert.deepEqual(allowed, []);
	assert.ok(performance.now() - started < 100, "no backtracking");
	const pi = fakePi();
	await applyAll(pi as any, cfg, discovery([{ ...ALIASES[0]!, pattern: evil }]));
	const ids = pi.registered.find((r) => r.name === "anthropic")!.config.models.map((m: any) => m.id);
	assert.deepEqual(ids, ["claude-opus-5-5", "claude-sonnet-5-5"]);
});

await test("catalogue parsing keeps a string pattern and drops a malformed one", () => {
	assert.deepEqual(
		parseAliases([
			{ alias: "opus", model: "m", provider: "claude", pattern: "^m$" },
			{ alias: "sol", model: "n", provider: "codex", pattern: 42 },
		]),
		[
			{ alias: "opus", model: "m", provider: "claude", pattern: "^m$" },
			{ alias: "sol", model: "n", provider: "codex" },
		],
	);
});

// ---- include / exclude patterns feed the alias family rule (alias-models)

const OPUS_PATTERN = "^claude-opus-(\\d+)(?:-(\\d+))?$";

function filtered(
	builtinProviders: Record<string, unknown>,
	served: Record<string, string[]>,
	aliases: DiscoveryAlias[],
): [ProxyConfig, Discovery] {
	return [
		{ ...cfg, builtinProviders } as unknown as ProxyConfig,
		{
			...discovery(aliases),
			builtinProviders: Object.entries(served).map(([name, ids]) => ({
				name,
				api: name === "anthropic" ? "anthropic-messages" : "openai-responses",
				models: ids.map((id) => model(id, 300_000)),
			})),
		},
	];
}

const idsOf = (pi: ReturnType<typeof fakePi>, provider: string): string[] =>
	(pi.registered.findLast((r) => r.name === provider)?.config.models ?? []).map((m: any) => m.id);

await test("alias target selected by a pattern: latest/opus is listed", async () => {
	const [c, d] = filtered(
		{ anthropic: { enabled: true, models: [], include: ["claude-opus-*"] } },
		{ anthropic: ["claude-opus-5-6", "claude-sonnet-5-5"] },
		[{ alias: "opus", model: "claude-opus-5-6", provider: "claude", pattern: OPUS_PATTERN }],
	);
	const pi = fakePi();
	await applyAll(pi as any, c, d);
	assert.deepEqual(idsOf(pi, "anthropic"), ["claude-opus-5-6"]);
	const opus = pi.registered
		.find((r) => r.name === "latest")
		?.config.models.find((m: any) => m.id === "opus");
	assert.equal(opus?.name, "Opus (latest: claude-opus-5-6)");
	assert.deepEqual(aliasTarget("opus"), { provider: "anthropic", id: "claude-opus-5-6" });
});

await test("alias target excluded: neither the model nor latest/opus is registered", async () => {
	const [c, d] = filtered(
		{
			anthropic: {
				enabled: true,
				models: [],
				include: ["claude-opus-*"],
				exclude: ["claude-opus-5-6"],
			},
		},
		{ anthropic: ["claude-opus-5-5", "claude-opus-5-6"] },
		[{ alias: "opus", model: "claude-opus-5-6", provider: "claude", pattern: OPUS_PATTERN }],
	);
	const pi = fakePi();
	await applyAll(pi as any, c, d);
	assert.deepEqual(idsOf(pi, "anthropic"), ["claude-opus-5-5"]);
	const latest = pi.registered.find((r) => r.name === "latest");
	assert.ok(!latest?.config.models.some((m: any) => m.id === "opus"));
	assert.equal(aliasTarget("opus"), undefined);
});

await test("family allowed by an include pattern: latest/gpt-sol pins the newer version", async () => {
	const [c, d] = filtered(
		{ openai: { enabled: true, models: [], include: ["gpt-6.1-sol"] } },
		{ openai: ["gpt-6.1-sol", "gpt-6.2-sol"] },
		[
			{
				alias: "gpt-sol",
				model: "gpt-6.2-sol",
				provider: "codex",
				pattern: "^gpt-(\\d+)(?:\\.(\\d+))?-sol$",
			},
		],
	);
	const pi = fakePi();
	await applyAll(pi as any, c, d);
	assert.deepEqual(idsOf(pi, "openai"), ["gpt-6.1-sol", "gpt-6.2-sol"]);
	assert.deepEqual(aliasTarget("gpt-sol"), { provider: "openai", id: "gpt-6.2-sol" });
});

await test("excluded version is not auto-allowed; the alias target still is", async () => {
	const [c, d] = filtered(
		{
			anthropic: { enabled: true, models: ["claude-opus-5-5"], exclude: ["claude-opus-5-6"] },
		},
		{ anthropic: ["claude-opus-5-5", "claude-opus-5-6", "claude-opus-5-7"] },
		[{ alias: "opus", model: "claude-opus-5-7", provider: "claude", pattern: OPUS_PATTERN }],
	);
	const pi = fakePi();
	await applyAll(pi as any, c, d);
	assert.deepEqual(idsOf(pi, "anthropic"), ["claude-opus-5-5", "claude-opus-5-7"]);
	assert.deepEqual(aliasTarget("opus"), { provider: "anthropic", id: "claude-opus-5-7" });
});

done("alias-family.test.ts");
