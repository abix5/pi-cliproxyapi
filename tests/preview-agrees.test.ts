// Models "Preview agrees with registration": for every provider, the rows the
// resolver shows as on are exactly the models applyAll registers — including
// groups and built-ins whose API cannot be registered at all.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";

import { applyAll } from "../src/apply.ts";
import type { ProxyConfig } from "../src/config.ts";
import type { Discovery, DiscoveryCustomEntry } from "../src/fetch-models.ts";
import { resolveSelection } from "../src/model-filter.ts";

const entry = (id: string) => ({
	id,
	name: id,
	reasoning: false,
	contextWindow: 128_000,
	maxTokens: 32_000,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
});
const poolEntry = (id: string, api: DiscoveryCustomEntry["api"]): DiscoveryCustomEntry => ({
	...entry(id),
	api,
	suggestedProvider: "x",
	ownedBy: "x",
});

function disc(builtin: Record<string, string[]>, pool: DiscoveryCustomEntry[]): Discovery {
	return {
		source: "well-known",
		upstreamVersion: null,
		builtinProviders: Object.entries(builtin).map(([name, ids]) => ({
			name,
			api: name === "anthropic" ? "anthropic-messages" : "openai-responses",
			models: ids.map(entry),
		})),
		customPool: pool,
		serverDiscoveryExcludes: [],
		upstreamTotal: 0,
	};
}

function cfg(builtinProviders: Record<string, unknown>, customProviders: Record<string, unknown>): ProxyConfig {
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

/** Registered ids per provider after one apply. */
let lastSkipped: Array<{ provider: string; reason: string }> = [];
async function registered(c: ProxyConfig, d: Discovery): Promise<Map<string, string[]>> {
	const out = new Map<string, string[]>();
	const pi = {
		registerProvider(name: string, config: { models?: Array<{ id: string }> }) {
			out.set(name, (config.models ?? []).map((m) => m.id));
		},
		unregisterProvider(name: string) {
			out.delete(name);
		},
	};
	lastSkipped = (await applyAll(pi as never, c, d)).skipped;
	out.delete("latest");
	return out;
}

/** Non-empty on-sets per provider, as the hub shows them. */
function shown(c: ProxyConfig, d: Discovery): Map<string, string[]> {
	const sel = resolveSelection(c, d);
	const out = new Map<string, string[]>();
	for (const rows of [sel.builtin, sel.custom])
		for (const [name, rs] of rows) {
			const on = rs.filter((r) => r.on).map((r) => r.id);
			if (on.length > 0) out.set(name, on);
		}
	return out;
}

async function agree(c: ProxyConfig, d: Discovery): Promise<Map<string, string[]>> {
	const reg = await registered(c, d);
	assert.deepEqual(Object.fromEntries(shown(c, d)), Object.fromEntries(reg));
	return reg;
}

await test("an unsupported-API group listing a model does not keep it from a compatible pattern group", async () => {
	const reg = await agree(
		cfg(
			{},
			{
				a: { api: "google-generative-ai", models: [{ id: "test-a" }] },
				b: { api: "openai-completions", models: [], include: ["*"] },
			},
		),
		disc({}, [poolEntry("test-a", "openai-completions")]),
	);
	assert.deepEqual(reg.get("b"), ["test-a"]);
});

await test("an unsupported-API pattern group shows nothing on and does not own the pool entry", async () => {
	const reg = await agree(
		cfg(
			{},
			{
				a: { api: "google-generative-ai", models: [], include: ["*"] },
				b: { api: "openai-completions", models: [], include: ["g-*"] },
			},
		),
		disc({}, [poolEntry("g-1", "google-generative-ai"), poolEntry("o-1", "openai-completions")]),
	);
	assert.equal(reg.has("a"), false);
	assert.match(lastSkipped.find((x) => x.provider === "a")?.reason ?? "", /google-generative-ai.*allowlist/);
});

await test("a built-in whose apiOverride is unsupported shows nothing on", async () => {
	const reg = await agree(
		cfg({ openai: { enabled: true, models: ["gpt-x"], include: ["gpt-*"], apiOverride: "google-generative-ai" } }, {}),
		disc({ openai: ["gpt-x", "gpt-y"] }, []),
	);
	assert.equal(reg.has("openai"), false);
	assert.match(lastSkipped.find((x) => x.provider === "openai")?.reason ?? "", /google-generative-ai.*allowlist/);
});

done("preview-agrees.test.ts");
