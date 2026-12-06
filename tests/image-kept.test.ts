// A kept or bound retention record never turns an image model on: retention
// exists for chat sessions, and image models are never session models.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";

import type { ProxyConfig } from "../src/config.ts";
import type { Discovery, DiscoveryModelEntry } from "../src/fetch-models.ts";
import { resolveSelection } from "../src/model-filter.ts";

const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const entry = (id: string): DiscoveryModelEntry => ({
	id,
	name: id,
	reasoning: true,
	contextWindow: 272_000,
	maxTokens: 64_000,
	cost: zero,
});

const IMAGE = "gpt-image-2.5";
const CHAT = "gpt-6.2-sol";

const catalogue: Discovery = {
	source: "well-known",
	upstreamVersion: "test",
	builtinProviders: [{ name: "openai", api: "openai-responses", models: [entry(IMAGE), entry(CHAT)] }],
	customPool: [],
	serverDiscoveryExcludes: [],
	upstreamTotal: 2,
};

const config = (openai: Record<string, unknown> = {}): ProxyConfig =>
	({
		proxy: { endpoint: "https://proxy.test/v1", apiKey: "sk-kept" },
		builtinProviders: { openai: { enabled: true, models: [], ...openai } },
		customProviders: {},
		discoveryExcludes: [],
		overrides: {},
		aliases: [],
		refreshIntervalMinutes: 0,
		usageCacheTtlMs: 15_000,
	}) as ProxyConfig;

const kept = [
	{ provider: "openai", id: IMAGE },
	{ provider: "openai", id: CHAT },
];

const row = (cfg: ProxyConfig, id: string) =>
	resolveSelection(cfg, catalogue, { kept }).builtin.get("openai")?.find((r) => r.id === id);

await test("a kept record never turns an image model on; a chat model stays kept", () => {
	const cfg = config();
	const image = row(cfg, IMAGE);
	assert.equal(image?.on, false, "image row off");
	assert.equal(image?.kept, undefined, "image row has no kept cause");
	assert.notEqual(image?.reason, "kept");
	const chat = row(cfg, CHAT);
	assert.equal(chat?.on, true, "chat row on");
	assert.equal(chat?.reason, "kept");
	assert.equal(chat?.kept, true);
});

await test("an image id with a kept record and a hand-off mark stays off", () => {
	const image = row(config({ manual: { [IMAGE]: "off" } }), IMAGE);
	assert.equal(image?.on, false);
	assert.equal(image?.kept, undefined);
});

done("image-kept");
