// Golden back-compat cases for applyAll: 0.5.0-shaped configs (no include /
// exclude anywhere) applied to fixed catalogues through a recording fake `pi`.
//
// tests/apply-backcompat.golden.json was recorded from the 0.5.0 `apply.ts`
// (identical to 4f0d39f) BEFORE the filter resolver was wired in. It must not
// be regenerated as part of a change to `apply.ts`: a config without patterns
// has to register exactly what 0.5.0 registered.
//
// Not a *.test.ts file, so `npm test` does not run it on its own.

import { applyAll } from "../src/apply.ts";
import type { ProxyConfig } from "../src/config.ts";
import type { Discovery, DiscoveryAlias } from "../src/fetch-models.ts";

export type Call =
	| { op: "register"; name: string; config: unknown }
	| { op: "unregister"; name: string };

export interface CaseResult {
	name: string;
	calls: Call[];
	report: unknown;
}

const proxyModel = (id: string, contextWindow: number, maxTokens = 32_000) => ({
	id,
	name: `proxy:${id}`,
	reasoning: true,
	contextWindow,
	maxTokens,
	cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.5 },
	input: ["text", "image"] as ("text" | "image")[],
});

const poolModel = (
	id: string,
	api: "openai-completions" | "anthropic-messages",
	ownedBy: string,
	contextWindow: number,
) => ({
	id,
	name: `pool:${id}`,
	reasoning: false,
	contextWindow,
	maxTokens: 8_000,
	cost: { input: 0.3, output: 0.6, cacheRead: 0, cacheWrite: 0 },
	api,
	suggestedProvider: `proxy-${ownedBy}`,
	ownedBy,
});

const OPUS: DiscoveryAlias = {
	alias: "opus",
	model: "claude-opus-4-7",
	provider: "claude",
	pattern: "^claude-opus-(\\d+)(?:-(\\d+))?$",
};
const GPT: DiscoveryAlias = {
	alias: "gpt",
	model: "gpt-5.4",
	provider: "codex",
	pattern: "^gpt-(\\d+)(?:\\.(\\d+))?$",
};
const GLM: DiscoveryAlias = { alias: "glm", model: "glm-5", provider: "zhipu" };

export function catalogue(aliases?: DiscoveryAlias[]): Discovery {
	return {
		source: "well-known",
		upstreamVersion: "test",
		builtinProviders: [
			{
				name: "anthropic",
				api: "anthropic-messages",
				models: [
					proxyModel("claude-opus-4-5", 200_000),
					proxyModel("claude-opus-4-6", 200_000),
					proxyModel("claude-opus-4-7", 1_000_000),
					proxyModel("claude-sonnet-4-6", 400_000),
					// Not in the pi-ai catalogue: proxy metadata is used.
					proxyModel("claude-haiku-9", 100_000, 4_000),
				],
			},
			{
				name: "openai",
				api: "openai-responses",
				models: [
					proxyModel("gpt-5.2", 272_000),
					proxyModel("gpt-5.4", 272_000),
					proxyModel("gpt-9-sol", 500_000, 64_000),
				],
			},
			{
				name: "google",
				api: "google-generative-ai" as never,
				models: [proxyModel("gemini-2.5-pro", 1_000_000)],
			},
		],
		customPool: [
			poolModel("glm-4.7", "openai-completions", "zhipu", 200_000),
			poolModel("glm-5", "openai-completions", "zhipu", 256_000),
			poolModel("kimi-k2", "openai-completions", "moonshot", 128_000),
			poolModel("minimax-m2", "anthropic-messages", "minimax", 192_000),
		],
		serverDiscoveryExcludes: ["*:*"],
		upstreamTotal: 12,
		...(aliases ? { aliases } : {}),
	};
}

const PROXY = {
	endpoint: "https://proxy.example/v1",
	apiKey: "sk-golden",
	providerPrefix: "proxy",
};

const base = {
	proxy: PROXY,
	discoveryExcludes: ["*:*"],
	refreshIntervalMinutes: 0,
	usageCacheTtlMs: 15_000,
};

export const CASES: Array<{ name: string; cfg: ProxyConfig; discovery: Discovery }> = [
	{
		name: "explicit lists, disabled, empty list, two custom groups, overrides, catalogue miss, family",
		cfg: {
			...base,
			builtinProviders: {
				anthropic: {
					enabled: true,
					models: ["claude-opus-4-6", "claude-sonnet-4-6", "claude-haiku-9"],
				},
				openai: {
					enabled: true,
					apiOverride: null,
					models: ["gpt-5.2", "gpt-9-sol", "gpt-missing"],
				},
				google: { enabled: false, models: ["gemini-2.5-pro"] },
				xai: { enabled: true, models: [] },
			},
			customProviders: {
				"proxy-glm": {
					api: "openai-completions",
					models: [
						{ id: "glm-4.7", name: "GLM 4.7 (corp)" },
						{ id: "glm-5" },
						{ id: "glm-missing" },
					],
				},
				"proxy-kimi": {
					api: "openai-completions",
					models: [{ id: "kimi-k2", contextWindow: 64_000 }],
				},
			},
			overrides: {
				"claude-opus-4-6": { name: "Opus 4.6 corp", maxTokens: 4096 },
				"glm-5": { contextWindow: 99_999 },
				"gpt-9-sol": { reasoning: false },
			},
		} as ProxyConfig,
		discovery: catalogue([OPUS, GPT, GLM]),
	},
	{
		name: "apiOverride on a catalogue miss, anthropic-api custom group, group with nothing on the proxy, no aliases",
		cfg: {
			...base,
			builtinProviders: {
				anthropic: { enabled: true, models: ["claude-opus-4-5"] },
				openai: {
					enabled: true,
					apiOverride: "openai-completions",
					models: ["gpt-9-sol"],
				},
			},
			customProviders: {
				"proxy-mm": { api: "anthropic-messages", models: [{ id: "minimax-m2" }] },
				"proxy-empty": { api: "openai-completions", models: [{ id: "nope" }] },
				"proxy-none": { api: "openai-completions", models: [] },
			},
			overrides: {},
		} as ProxyConfig,
		discovery: catalogue(),
	},
	{
		name: "old bridge without family pattern: only the whitelisted target is aliased",
		cfg: {
			...base,
			builtinProviders: {
				anthropic: { enabled: true, models: ["claude-opus-4-7"] },
			},
			customProviders: {},
			overrides: {},
		} as ProxyConfig,
		discovery: catalogue([{ alias: "opus", model: "claude-opus-4-7", provider: "claude" }]),
	},
	{
		name: "older floor auto-allows every newer served version",
		cfg: {
			...base,
			builtinProviders: {
				anthropic: { enabled: true, models: ["claude-opus-4-5"] },
				openai: { enabled: false, models: ["gpt-5.2"] },
			},
			customProviders: {
				"proxy-glm": { api: "openai-completions", models: [{ id: "glm-5" }] },
			},
			overrides: {},
		} as ProxyConfig,
		discovery: catalogue([OPUS, GPT, GLM]),
	},
];

/** Apply every case in order through one recording fake `pi`. */
export async function recordAll(cases: typeof CASES = CASES): Promise<CaseResult[]> {
	const out: CaseResult[] = [];
	for (const c of cases) {
		const calls: Call[] = [];
		const pi = {
			registerProvider(name: string, config: unknown) {
				calls.push({ op: "register", name, config: JSON.parse(JSON.stringify(config)) });
			},
			unregisterProvider(name: string) {
				calls.push({ op: "unregister", name });
			},
			async setModel() {
				throw new Error("applyAll must never call setModel");
			},
		};
		const report = await applyAll(pi as never, c.cfg, c.discovery, { fetchedAt: 1 });
		out.push({ name: c.name, calls, report: JSON.parse(JSON.stringify(report)) });
	}
	return out;
}
