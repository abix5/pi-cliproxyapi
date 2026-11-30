// `discoveryExcludes`: `isExcluded` now runs on the glob matcher. The 0.5.0
// RegExp implementation is kept here verbatim as an oracle; over the table
// below both must agree on every (id, patterns) pair.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { applyAll } from "../src/apply.ts";
import { isExcluded } from "../src/compat.ts";
import type { ProxyConfig } from "../src/config.ts";
import { fetchDiscovery } from "../src/fetch-models.ts";

/** 0.5.0 `isExcluded` (src/compat.ts at 4f0d39f), copied unchanged. */
function isExcluded050(id: string, patterns: string[]): boolean {
	if (!id) return true;
	for (const pat of patterns) {
		const rx = new RegExp(
			"^" + pat.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$",
		);
		if (rx.test(id)) return true;
	}
	return false;
}

const IDS = [
	"a:b",
	"ab",
	"x:y:z",
	"",
	":",
	"a:",
	":b",
	"gemini-3:free",
	"gemini-3",
	"gpt-5.2",
	"gpt-5x2",
	"openrouter/deepseek-chat",
	"claude-opus-5-5",
	"MiniMax-M2",
	"gpt-5.2-mini",
	"my-claude-opus-5-5",
	"abc",
	"cab",
];

const PATTERN_LISTS: string[][] = [
	["*:*"],
	[],
	["*"],
	["gpt-5.2"],
	["claude-opus-5-5"],
	["*:*", "gpt-5.2"],
	["openrouter/*"],
	["*-chat", "gemini-*"],
	["minimax-*"],
	["a*b"],
	["(x)", "[ab]", "a+b", "^ab$", "a|b", "{a}", "$", "\\"],
];

await test("isExcluded agrees with the 0.5.0 RegExp implementation", () => {
	const diffs: string[] = [];
	for (const patterns of PATTERN_LISTS) {
		for (const id of IDS) {
			const want = isExcluded050(id, patterns);
			const got = isExcluded(id, patterns);
			if (got !== want) {
				diffs.push(`${JSON.stringify(id)} vs ${JSON.stringify(patterns)}: 0.5.0=${want} now=${got}`);
			}
		}
	}
	assert.deepEqual(diffs, []);
});

await test("default *:* removes a:b and x:y:z and keeps ab", () => {
	assert.equal(isExcluded("a:b", ["*:*"]), true);
	assert.equal(isExcluded("x:y:z", ["*:*"]), true);
	assert.equal(isExcluded("ab", ["*:*"]), false);
});

await test("an empty id is excluded; an empty list excludes nothing else", () => {
	assert.equal(isExcluded("", []), true);
	assert.equal(isExcluded("a:b", []), false);
});

await test("isExcluded no longer builds a RegExp", () => {
	const src = readFileSync(new URL("../src/compat.ts", import.meta.url), "utf8");
	const body = src.slice(src.indexOf("export function isExcluded"));
	const fn = body.slice(0, body.indexOf("\n}\n"));
	assert.doesNotMatch(fn, /RegExp/);
	assert.match(fn, /globMatch/);
});

// ---- end to end: discoveryExcludes shapes the catalogue, provider filters
// select from it (model-filters "discoveryExcludes keeps its meaning and
// precedes provider filters").

/** Only the plain /v1/models listing answers; the bridge routes are down. */
function onlyPlainListing(ids: string[]): void {
	globalThis.fetch = (async (input: string | URL) => {
		if (String(input).endsWith("/v1/models")) {
			return new Response(
				JSON.stringify({ data: ids.map((id) => ({ id, owned_by: "corp" })) }),
				{ status: 200 },
			);
		}
		return new Response("not found", { status: 404 });
	}) as typeof fetch;
}

function e2eConfig(customProviders: Record<string, unknown>): ProxyConfig {
	return {
		proxy: { endpoint: "https://proxy.e2e/v1", apiKey: "sk-e2e" },
		builtinProviders: {},
		customProviders,
		discoveryExcludes: ["*:*"],
		overrides: {},
		refreshIntervalMinutes: 0,
		usageCacheTtlMs: 15_000,
	} as unknown as ProxyConfig;
}

async function registeredBy(cfg: ProxyConfig): Promise<Map<string, string[]>> {
	const d = await fetchDiscovery(cfg, "sk-e2e");
	assert.equal(d.source, "v1-models");
	const out = new Map<string, string[]>();
	const pi = {
		registerProvider(name: string, config: { models?: Array<{ id: string }> }) {
			out.set(name, (config.models ?? []).map((m) => m.id));
		},
		unregisterProvider(name: string) {
			out.delete(name);
		},
	};
	await applyAll(pi as never, cfg, d);
	return out;
}

await test("fallback listing: *:* removes gemini-3:free before include sees it", async () => {
	onlyPlainListing(["gemini-3:free", "gemini-3"]);
	const reg = await registeredBy(
		e2eConfig({ "corp-gemini": { api: "openai-completions", models: [], include: ["gemini-*"] } }),
	);
	assert.deepEqual(reg.get("corp-gemini"), ["gemini-3"]);
});

await test("a provider's exclude is local: another group still registers the id", async () => {
	onlyPlainListing(["glm-4.7", "kimi-k2"]);
	const reg = await registeredBy(
		e2eConfig({
			// corp-a sorts first and matches everything, but excludes glm-*.
			"corp-a": { api: "openai-completions", models: [], include: ["*"], exclude: ["glm-*"] },
			"corp-glm": { api: "openai-completions", models: [], include: ["glm-*"] },
		}),
	);
	assert.deepEqual(reg.get("corp-glm"), ["glm-4.7"]);
	assert.deepEqual(reg.get("corp-a"), ["kimi-k2"]);
});

done("discovery-excludes.test.ts");
