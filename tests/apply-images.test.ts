// applyAll registers selected image models as Pi image models under the same
// provider and id, never as chat models; selection works as for chat models.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";

import { applyAll } from "../src/apply.ts";
import type { ProxyConfig } from "../src/config.ts";
import type { Discovery, DiscoveryCustomEntry, DiscoveryModelEntry } from "../src/fetch-models.ts";
import { IMAGE_API } from "../src/image-models.ts";

// Boot as a headless (JSON-mode) Pi child, like the other apply tests.
process.argv.splice(2, process.argv.length - 2, "--mode", "json", "-p");

const ENDPOINT = "https://proxy.test/v1";
const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const entry = (id: string, extra: Partial<DiscoveryModelEntry> = {}): DiscoveryModelEntry => ({
	id,
	name: id,
	reasoning: true,
	contextWindow: 272_000,
	maxTokens: 64_000,
	cost: zero,
	...extra,
});
const pool = (id: string, extra: Partial<DiscoveryModelEntry> = {}): DiscoveryCustomEntry => ({
	...entry(id, extra),
	api: "openai-completions",
	suggestedProvider: "corp-misc",
	ownedBy: "vendor",
});

function catalogue(openai: string[], custom: DiscoveryCustomEntry[] = []): Discovery {
	return {
		source: "well-known",
		upstreamVersion: "test",
		builtinProviders: [{ name: "openai", api: "openai-responses", models: openai.map((id) => entry(id)) }],
		customPool: custom,
		serverDiscoveryExcludes: [],
		upstreamTotal: openai.length + custom.length,
	};
}

const config = (openai: Record<string, unknown>, extra: Partial<ProxyConfig> = {}): ProxyConfig =>
	({
		proxy: { endpoint: ENDPOINT, apiKey: "sk-images" },
		builtinProviders: { openai: { enabled: true, models: [], ...openai } },
		customProviders: {},
		discoveryExcludes: [],
		overrides: {},
		refreshIntervalMinutes: 0,
		usageCacheTtlMs: 15_000,
		...extra,
	}) as ProxyConfig;

interface Registered {
	models: Array<Record<string, unknown>>;
	images?: Record<string, { generateImages: unknown }>;
	api?: string;
}

function fakePi() {
	const providers = new Map<string, Registered>();
	const pi = {
		registerProvider(name: string, cfg: Registered) {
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

const chatIds = (p?: Registered) => (p?.models ?? []).filter((m) => m.type !== "image").map((m) => m.id);
const imageIds = (p?: Registered) => (p?.models ?? []).filter((m) => m.type === "image").map((m) => m.id);

await test("Legacy list: chat model stays chat, image model is an image model only", async () => {
	const { pi, providers } = fakePi();
	const cfg = config({ models: ["gpt-6.2-sol", "gpt-image-2.6"] });
	const report = await applyAll(pi as never, cfg, catalogue(["gpt-6.2-sol", "gpt-image-2.6"]), { fetchedAt: 1 });
	const openai = providers.get("openai");
	assert.deepEqual(chatIds(openai), ["gpt-6.2-sol"]);
	assert.deepEqual(imageIds(openai), ["gpt-image-2.6"]);
	assert.equal(openai?.api, "openai-responses");
	const img = openai!.models.find((m) => m.id === "gpt-image-2.6")!;
	assert.deepEqual(
		{ ...img },
		{
			type: "image",
			id: "gpt-image-2.6",
			name: "gpt-image-2.6",
			api: IMAGE_API,
			baseUrl: ENDPOINT,
			input: ["text", "image"],
			output: ["image"],
			cost: zero,
		},
	);
	assert.equal(typeof openai?.images?.[IMAGE_API]?.generateImages, "function");
	assert.deepEqual(report.registered.find((r) => r.provider === "openai"), {
		provider: "openai",
		modelCount: 2,
		api: "openai-responses",
	});
});

await test("Chat-only provider carries no images key", async () => {
	const { pi, providers } = fakePi();
	await applyAll(pi as never, config({ models: ["gpt-6.2-sol"] }), catalogue(["gpt-6.2-sol", "gpt-image-2.6"]), { fetchedAt: 1 });
	assert.equal(Object.hasOwn(providers.get("openai")!, "images"), false);
});

await test("A provider that selects only image models is still registered and kept", async () => {
	const { pi, providers } = fakePi();
	const cfg = config({ models: ["gpt-image-2.6"] });
	const d = catalogue(["gpt-6.2-sol", "gpt-image-2.6"]);
	await applyAll(pi as never, cfg, d, { fetchedAt: 1 });
	assert.deepEqual(imageIds(providers.get("openai")), ["gpt-image-2.6"]);
	assert.deepEqual(chatIds(providers.get("openai")), []);
	// A second apply must not unregister it as "selects nothing".
	await applyAll(pi as never, cfg, d, { fetchedAt: 2 });
	assert.deepEqual(imageIds(providers.get("openai")), ["gpt-image-2.6"]);
});

await test("Selected by pattern: a newly served gpt-image appears without a config edit", async () => {
	const { pi, providers } = fakePi();
	const cfg = config({ include: ["gpt-image-*"] });
	await applyAll(pi as never, cfg, catalogue(["gpt-6.2-sol", "gpt-image-2.6"]), { fetchedAt: 1 });
	assert.deepEqual(imageIds(providers.get("openai")), ["gpt-image-2.6"]);
	await applyAll(pi as never, cfg, catalogue(["gpt-6.2-sol", "gpt-image-2.6", "gpt-image-2.7"]), { fetchedAt: 2 });
	assert.deepEqual(imageIds(providers.get("openai")).sort(), ["gpt-image-2.6", "gpt-image-2.7"]);
	assert.deepEqual(chatIds(providers.get("openai")), []);
});

await test("Excluded: gpt-image-1.5 is registered neither as image nor as chat", async () => {
	const { pi, providers } = fakePi();
	const cfg = config({ include: ["gpt-image-*", "gpt-*-sol"], exclude: ["gpt-image-1*"] });
	await applyAll(pi as never, cfg, catalogue(["gpt-6.2-sol", "gpt-image-1.5", "gpt-image-2.6"]), { fetchedAt: 1 });
	const ids = (providers.get("openai")?.models ?? []).map((m) => m.id);
	assert.equal(ids.includes("gpt-image-1.5"), false);
	assert.deepEqual(imageIds(providers.get("openai")), ["gpt-image-2.6"]);
	assert.deepEqual(chatIds(providers.get("openai")), ["gpt-6.2-sol"]);
});

await test("overrides[id].type and the catalogue type reclassify; override name and cost apply", async () => {
	const { pi, providers } = fakePi();
	const d = catalogue(["gpt-6.2-sol", "gpt-image-2.6", "gpt-image-2.5"]);
	d.builtinProviders[0]!.models[2]!.type = "chat";
	const cfg = config(
		{ models: ["gpt-6.2-sol", "gpt-image-2.6", "gpt-image-2.5"] },
		{ overrides: { "gpt-6.2-sol": { type: "image", name: "Sol paint", cost: { ...zero, output: 9 } } } },
	);
	await applyAll(pi as never, cfg, d, { fetchedAt: 1 });
	const openai = providers.get("openai");
	assert.deepEqual(chatIds(openai), ["gpt-image-2.5"]);
	assert.deepEqual(imageIds(openai), ["gpt-6.2-sol", "gpt-image-2.6"]);
	const sol = openai!.models.find((m) => m.id === "gpt-6.2-sol")!;
	assert.equal(sol.name, "Sol paint");
	assert.deepEqual(sol.cost, { ...zero, output: 9 });
});

await test("Custom group: image ids from the pool become image models with pool input", async () => {
	const { pi, providers } = fakePi();
	const cfg = config(
		{},
		{
			builtinProviders: {},
			customProviders: {
				"corp-misc": {
					api: "openai-completions",
					models: [{ id: "glm-5" }, { id: "vendor-painter-1" }],
				},
			},
			overrides: { "vendor-painter-1": { type: "image" } },
		} as Partial<ProxyConfig>,
	);
	const d = catalogue([], [pool("glm-5"), pool("vendor-painter-1", { input: ["text"] })]);
	await applyAll(pi as never, cfg, d, { fetchedAt: 1 });
	const p = providers.get("corp-misc");
	assert.deepEqual(chatIds(p), ["glm-5"]);
	assert.deepEqual(imageIds(p), ["vendor-painter-1"]);
	const img = p!.models.find((m) => m.id === "vendor-painter-1")!;
	assert.deepEqual(img.input, ["text"]);
	assert.equal(img.api, IMAGE_API);
	assert.equal(img.baseUrl, ENDPOINT);
	assert.equal(p?.api, "openai-completions");
	assert.equal(typeof p?.images?.[IMAGE_API]?.generateImages, "function");
});

await test("Custom group listing ids served only by a built-in provider uses their catalogue entry", async () => {
	// opaque-paint: bridge says image (id rule would say chat), input text only.
	// gpt-image-2.6: bridge says chat (id rule would say image).
	const d = catalogue([]);
	d.builtinProviders[0]!.models.push(
		entry("opaque-paint", { type: "image", input: ["text"], name: "Opaque Paint" }),
		entry("gpt-image-2.6", { type: "chat" }),
		entry("gpt-6.2-sol"),
	);
	d.upstreamTotal = 3;
	const cfg = config(
		{ models: ["opaque-paint", "gpt-image-2.6"] },
		{
			customProviders: {
				"corp-x": { api: "openai-completions", models: [{ id: "opaque-paint" }, { id: "gpt-image-2.6" }, { id: "gpt-6.2-sol" }] },
			},
		} as Partial<ProxyConfig>,
	);
	const { pi, providers } = fakePi();
	await applyAll(pi as never, cfg, d, { fetchedAt: 1 });
	for (const name of ["openai", "corp-x"]) {
		const p = providers.get(name);
		assert.deepEqual(imageIds(p), ["opaque-paint"], `${name} image ids`);
		assert.ok(chatIds(p).includes("gpt-image-2.6"), `${name}: bridge chat stays chat`);
		const img = p!.models.find((m) => m.id === "opaque-paint")!;
		assert.deepEqual(img.input, ["text"], `${name}: catalogue input kept`);
		assert.equal(img.name, "Opaque Paint", `${name}: catalogue name`);
	}
	assert.deepEqual(chatIds(providers.get("corp-x")), ["gpt-image-2.6", "gpt-6.2-sol"]);
});

await test("Image-first provider: chat route is 0.6.0's, from the first selected model", async () => {
	// pi-ai routes github-copilot's claude-haiku-4.5 over anthropic-messages and
	// gpt-5-mini over openai-responses: the first selected model picks the route.
	const d: Discovery = {
		source: "well-known",
		upstreamVersion: "test",
		builtinProviders: [
			{
				name: "github-copilot",
				api: "openai-responses",
				models: [entry("claude-haiku-4.5", { type: "image" }), entry("gpt-5-mini")],
			},
		],
		customPool: [],
		serverDiscoveryExcludes: [],
		upstreamTotal: 2,
	};
	const cfg = (overrides: ProxyConfig["overrides"]) =>
		config({}, {
			builtinProviders: { "github-copilot": { enabled: true, models: ["claude-haiku-4.5", "gpt-5-mini"] } },
			overrides,
		} as Partial<ProxyConfig>);
	// Oracle: the same config with the image id forced to chat is exactly 0.6.0.
	const legacy = fakePi();
	const legacyReport = await applyAll(legacy.pi as never, cfg({ "claude-haiku-4.5": { type: "chat" } }), d, { fetchedAt: 1 });
	const now = fakePi();
	const report = await applyAll(now.pi as never, cfg({}), d, { fetchedAt: 1 });
	const old = legacy.providers.get("github-copilot") as Registered & { baseUrl?: string };
	const got = now.providers.get("github-copilot") as Registered & { baseUrl?: string };
	assert.equal(old.api, "anthropic-messages");
	assert.equal(got.api, old.api, "provider api");
	assert.equal(got.baseUrl, old.baseUrl, "provider baseUrl");
	assert.deepEqual(
		got.models.filter((m) => m.type !== "image"),
		old.models.filter((m) => m.id !== "claude-haiku-4.5"),
		"surviving chat entries keep the 0.6.0 route and metadata",
	);
	assert.equal(got.models.find((m) => m.id === "gpt-5-mini")?.api, "anthropic-messages");
	const img = got.models.find((m) => m.id === "claude-haiku-4.5")!;
	assert.equal(img.api, IMAGE_API);
	assert.equal(img.baseUrl, ENDPOINT);
	assert.deepEqual(report.skipped, legacyReport.skipped, "no new whole-provider skip");
});

done("apply-images.test.ts");
