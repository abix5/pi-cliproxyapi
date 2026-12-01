// resolveSelection: one case per scenario of the model-filters requirements
// "A provider registers explicit models plus pattern matches",
// "A built-in provider is registered when its list or its patterns select a
// model" and "A model belongs to at most one custom group".
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";

import type { ProxyConfig } from "../src/config.ts";
import type { Discovery, DiscoveryCustomEntry } from "../src/fetch-models.ts";
import { resolveSelection, type Selection } from "../src/model-filter.ts";

const entry = (id: string, contextWindow = 128_000) => ({
	id,
	name: id,
	reasoning: true,
	contextWindow,
	maxTokens: 32_000,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
});

const poolEntry = (
	id: string,
	api: DiscoveryCustomEntry["api"] = "openai-completions",
	contextWindow = 128_000,
): DiscoveryCustomEntry => ({
	...entry(id, contextWindow),
	api,
	suggestedProvider: "proxy-x",
	ownedBy: "x",
});

function disc(
	builtin: Record<string, string[]>,
	pool: DiscoveryCustomEntry[] = [],
): Discovery {
	return {
		source: "well-known",
		upstreamVersion: null,
		builtinProviders: Object.entries(builtin).map(([name, ids]) => ({
			name,
			api: name === "anthropic" ? "anthropic-messages" : "openai-responses",
			models: ids.map((id) => entry(id)),
		})),
		customPool: pool,
		serverDiscoveryExcludes: [],
		upstreamTotal: 0,
	};
}

function cfg(
	builtinProviders: Record<string, unknown> = {},
	customProviders: Record<string, unknown> = {},
): ProxyConfig {
	return {
		proxy: { endpoint: "https://p/v1", apiKey: "k" },
		builtinProviders,
		customProviders,
		discoveryExcludes: ["*:*"],
		overrides: {},
		refreshIntervalMinutes: 0,
		usageCacheTtlMs: 15_000,
	} as unknown as ProxyConfig;
}

/** pi-ai metadata never decides anything in these cases. */
const resolve = (c: ProxyConfig, d: Discovery): Selection =>
	resolveSelection(c, d, { knownIds: () => new Set() });

const onIds = (sel: Selection, kind: "builtin" | "custom", name: string) =>
	(sel[kind].get(name) ?? []).filter((r) => r.on).map((r) => r.id);
const row = (sel: Selection, kind: "builtin" | "custom", name: string, id: string) =>
	sel[kind].get(name)?.find((r) => r.id === id);

// ---- A provider registers explicit models plus pattern matches

await test("include adds matching models", () => {
	const sel = resolve(
		cfg({ anthropic: { enabled: true, models: ["claude-haiku-5-5"], include: ["claude-opus-*"] } }),
		disc({ anthropic: ["claude-haiku-5-5", "claude-opus-5-5", "claude-opus-5-6", "claude-sonnet-5-5"] }),
	);
	assert.deepEqual(onIds(sel, "builtin", "anthropic"), [
		"claude-haiku-5-5",
		"claude-opus-5-5",
		"claude-opus-5-6",
	]);
	assert.deepEqual(row(sel, "builtin", "anthropic", "claude-haiku-5-5"), {
		id: "claude-haiku-5-5",
		on: true,
		reason: "pinned",
	});
	assert.deepEqual(row(sel, "builtin", "anthropic", "claude-opus-5-6"), {
		id: "claude-opus-5-6",
		on: true,
		reason: "include",
		by: "claude-opus-*",
	});
	assert.equal(row(sel, "builtin", "anthropic", "claude-sonnet-5-5")?.reason, "none");
});

await test("exclude removes pattern matches", () => {
	const sel = resolve(
		cfg({
			anthropic: { enabled: true, models: [], include: ["claude-opus-*"], exclude: ["*-preview"] },
		}),
		disc({ anthropic: ["claude-opus-5-6", "claude-opus-5-7-preview"] }),
	);
	assert.deepEqual(onIds(sel, "builtin", "anthropic"), ["claude-opus-5-6"]);
	assert.deepEqual(row(sel, "builtin", "anthropic", "claude-opus-5-7-preview"), {
		id: "claude-opus-5-7-preview",
		on: false,
		reason: "exclude",
		by: "*-preview",
		overridden: {include:["claude-opus-*"]},
	});
});

await test("explicit model survives an exclude", () => {
	const sel = resolve(
		cfg({
			openai: { enabled: true, models: ["gpt-6.1-sol"], include: ["gpt-*"], exclude: ["gpt-6.1-*"] },
		}),
		disc({ openai: ["gpt-6.1-sol", "gpt-6.1-terra", "gpt-6.2-sol"] }),
	);
	assert.deepEqual(onIds(sel, "builtin", "openai"), ["gpt-6.1-sol", "gpt-6.2-sol"]);
	assert.equal(row(sel, "builtin", "openai", "gpt-6.1-sol")?.reason, "pinned");
	assert.equal(row(sel, "builtin", "openai", "gpt-6.1-terra")?.reason, "exclude");
});

await test("exclude without include never removes a listed model", () => {
	const sel = resolve(
		cfg({ openai: { enabled: true, models: ["gpt-6.1-sol"], exclude: ["*"] } }),
		disc({ openai: ["gpt-6.1-sol", "gpt-6.2-sol"] }),
	);
	assert.deepEqual(onIds(sel, "builtin", "openai"), ["gpt-6.1-sol"]);
});

await test("pattern cannot reach outside the provider's candidates", () => {
	const sel = resolve(
		cfg({ anthropic: { enabled: true, models: [], include: ["*"] } }),
		disc({ anthropic: ["claude-opus-5-5"] }, [poolEntry("glm-4.7")]),
	);
	assert.deepEqual(onIds(sel, "builtin", "anthropic"), ["claude-opus-5-5"]);
	assert.equal(row(sel, "builtin", "anthropic", "glm-4.7"), undefined);
});

await test("incompatible API is not selected by a pattern", () => {
	const sel = resolve(
		cfg({}, { "corp-claude": { api: "anthropic-messages", models: [], include: ["*"] } }),
		disc({}, [poolEntry("glm-4.7", "openai-completions")]),
	);
	assert.deepEqual(onIds(sel, "custom", "corp-claude"), []);
	assert.equal(row(sel, "custom", "corp-claude", "glm-4.7")?.reason, "api-mismatch");
});

await test("the two OpenAI APIs count as compatible for a pattern", () => {
	const sel = resolve(
		cfg({}, { "corp-glm": { api: "openai-responses", models: [], include: ["glm-*"] } }),
		disc({}, [poolEntry("glm-4.7", "openai-completions")]),
	);
	assert.deepEqual(onIds(sel, "custom", "corp-glm"), ["glm-4.7"]);
});

await test("pattern-selected custom model is selected from the pool", () => {
	// Its metadata (200000-token window from the pool) is asserted end to end
	// in tests/apply-filters.test.ts.
	const sel = resolve(
		cfg({}, { "corp-glm": { api: "openai-completions", models: [], include: ["glm-*"] } }),
		disc({}, [poolEntry("glm-4.7", "openai-completions", 200_000)]),
	);
	assert.deepEqual(sel.custom.get("corp-glm"), [
		{ id: "glm-4.7", on: true, reason: "include", by: "glm-*" },
	]);
});

// ---- A built-in provider is registered when its list or its patterns select a model

await test("patterns only: an empty list with an include registers", () => {
	const sel = resolve(
		cfg({ openai: { enabled: true, models: [], include: ["gpt-*"] } }),
		disc({ openai: ["gpt-6.1-sol"] }),
	);
	assert.deepEqual(onIds(sel, "builtin", "openai"), ["gpt-6.1-sol"]);
});

await test("disabled provider: nothing is on regardless of patterns", () => {
	const sel = resolve(
		cfg({ openai: { enabled: false, models: [], include: ["*"] } }),
		disc({ openai: ["gpt-6.1-sol", "gpt-6.2-sol"] }),
	);
	assert.deepEqual(onIds(sel, "builtin", "openai"), []);
	assert.equal(sel.builtin.get("openai")?.length, 2, "rows kept for display");
});

await test("nothing selected: no row is on", () => {
	const sel = resolve(
		cfg({ openai: { enabled: true, models: [], include: ["o9-*"] } }),
		disc({ openai: ["gpt-6.1-sol"] }),
	);
	assert.deepEqual(onIds(sel, "builtin", "openai"), []);
});

// ---- A model belongs to at most one custom group

await test("explicit listing beats a pattern", () => {
	const sel = resolve(
		cfg(
			{},
			{
				"corp-a": { api: "openai-completions", models: [], include: ["*"] },
				"corp-glm": { api: "openai-completions", models: [{ id: "glm-4.7" }] },
			},
		),
		disc({}, [poolEntry("glm-4.7")]),
	);
	assert.deepEqual(onIds(sel, "custom", "corp-glm"), ["glm-4.7"]);
	assert.deepEqual(onIds(sel, "custom", "corp-a"), []);
	assert.deepEqual(row(sel, "custom", "corp-a", "glm-4.7"), {
		id: "glm-4.7",
		on: false,
		reason: "other-group",
		by: "corp-glm",
	});
});

await test("listed in two groups but not in the custom pool: the first in config order owns it", () => {
	const sel = resolve(
		cfg(
			{},
			{
				"corp-a": { api: "openai-completions", models: [{ id: "claude-opus-5-5" }] },
				"corp-b": { api: "openai-completions", models: [{ id: "claude-opus-5-5" }] },
			},
		),
		disc({ anthropic: ["claude-opus-5-5"] }),
	);
	assert.deepEqual(onIds(sel, "custom", "corp-a"), ["claude-opus-5-5"]);
	assert.deepEqual(onIds(sel, "custom", "corp-b"), []);
	assert.equal(row(sel, "custom", "corp-b", "claude-opus-5-5")?.by, "corp-a");
});

await test("the first listing group cannot register: the next one owns it, the first reads unsupported API", () => {
	const sel = resolve(
		cfg(
			{},
			{
				"corp-a": { api: "google-generative-ai", models: [{ id: "glm-4.7" }] },
				"corp-b": { api: "openai-completions", models: [{ id: "glm-4.7" }] },
			},
		),
		disc({}, [poolEntry("glm-4.7")]),
	);
	assert.deepEqual(onIds(sel, "custom", "corp-b"), ["glm-4.7"]);
	assert.equal(row(sel, "custom", "corp-a", "glm-4.7")?.reason, "unsupported-api");
});

await test("two patterns match: the group whose name sorts first owns it", () => {
	// Config order puts corp-b first; name order decides.
	const sel = resolve(
		cfg(
			{},
			{
				"corp-b": { api: "openai-completions", models: [], include: ["*"] },
				"corp-a": { api: "openai-completions", models: [], include: ["glm-*"] },
			},
		),
		disc({}, [poolEntry("glm-4.7")]),
	);
	assert.deepEqual(onIds(sel, "custom", "corp-a"), ["glm-4.7"]);
	assert.deepEqual(onIds(sel, "custom", "corp-b"), []);
	assert.equal(row(sel, "custom", "corp-b", "glm-4.7")?.by, "corp-a");
});

await test("listed in two groups: the first group in config order owns it, the other reads in <group>", () => {
	// Owner decision 2026-11-30: config order (not name order) for explicit lists.
	const sel = resolve(
		cfg(
			{},
			{
				"corp-z": { api: "openai-completions", models: [{ id: "glm-4.7" }] },
				"corp-a": { api: "openai-completions", models: [{ id: "glm-4.7" }, { id: "glm-5" }] },
			},
		),
		disc({}, [poolEntry("glm-4.7"), poolEntry("glm-5")]),
	);
	assert.deepEqual(onIds(sel, "custom", "corp-z"), ["glm-4.7"]);
	assert.deepEqual(onIds(sel, "custom", "corp-a"), ["glm-5"]);
	assert.deepEqual(row(sel, "custom", "corp-a", "glm-4.7"), {
		id: "glm-4.7",
		on: false,
		reason: "other-group",
		by: "corp-z",
	});
});

await test("listed in two groups: a group that cannot register does not take it", () => {
	const sel = resolve(
		cfg(
			{},
			{
				"corp-x": { api: "bogus-api", models: [{ id: "glm-4.7" }] },
				"corp-a": { api: "openai-completions", models: [{ id: "glm-4.7" }] },
			},
		),
		disc({}, [poolEntry("glm-4.7")]),
	);
	assert.deepEqual(onIds(sel, "custom", "corp-a"), ["glm-4.7"]);
});

await test("a group that excludes a model does not own it", () => {
	const sel = resolve(
		cfg(
			{},
			{
				"corp-a": { api: "openai-completions", models: [], include: ["*"], exclude: ["glm-*"] },
				"corp-glm": { api: "openai-completions", models: [], include: ["glm-*"] },
			},
		),
		disc({}, [poolEntry("glm-4.7")]),
	);
	assert.deepEqual(onIds(sel, "custom", "corp-glm"), ["glm-4.7"]);
	assert.equal(row(sel, "custom", "corp-a", "glm-4.7")?.reason, "other-group");
});

// ---- precedence and ordering details

await test("order: explicit in config order, then matches in catalogue order", () => {
	const sel = resolve(
		cfg({ openai: { enabled: true, models: ["gpt-z", "gpt-a"], include: ["gpt-*"] } }),
		disc({ openai: ["gpt-a", "gpt-m", "gpt-b", "gpt-z"] }),
	);
	assert.deepEqual(onIds(sel, "builtin", "openai"), ["gpt-z", "gpt-a", "gpt-m", "gpt-b"]);
});

await test("a listed id the proxy does not serve is off as not-on-proxy", () => {
	const sel = resolve(
		cfg({ openai: { enabled: true, models: ["gpt-gone"] } }),
		disc({ openai: ["gpt-6.1-sol"] }),
	);
	assert.deepEqual(row(sel, "builtin", "openai", "gpt-gone"), {
		id: "gpt-gone",
		on: false,
		reason: "not-on-proxy",
	});
});

await test("alias family versions come from the filtered selection and honour exclude", () => {
	const d = disc({ anthropic: ["claude-opus-5-5", "claude-opus-5-6", "claude-opus-5-7"] });
	d.aliases = [
		{
			alias: "opus",
			model: "claude-opus-5-7",
			provider: "claude",
			pattern: "^claude-opus-(\\d+)(?:-(\\d+))?$",
		},
	];
	const sel = resolve(
		cfg({
			anthropic: {
				enabled: true,
				models: [],
				include: ["claude-opus-5-5"],
				exclude: ["claude-opus-5-6"],
			},
		}),
		d,
	);
	assert.deepEqual(onIds(sel, "builtin", "anthropic"), ["claude-opus-5-5", "claude-opus-5-7"]);
	assert.equal(row(sel, "builtin", "anthropic", "claude-opus-5-7")?.reason, "family");
	assert.equal(row(sel, "builtin", "anthropic", "claude-opus-5-6")?.reason, "exclude");
});

await test("absent include / exclude keys mean no patterns", () => {
	const sel = resolve(
		cfg({ openai: { enabled: true, models: ["gpt-6.1-sol"] } }),
		disc({ openai: ["gpt-6.1-sol", "gpt-6.2-sol"] }),
	);
	assert.deepEqual(onIds(sel, "builtin", "openai"), ["gpt-6.1-sol"]);
});

done("model-filter-resolve.test.ts");
