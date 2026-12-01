// applyAll with include / exclude patterns: re-evaluation on every catalogue,
// headless runs off the cache, sessions never moved, skipped-with-reason.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { applyAll } from "../src/apply.ts";
import { writeDiscoveryCache } from "../src/cache.ts";
import { cacheNamespace } from "../src/cache-namespace.ts";
import { loadConfig, type ProxyConfig } from "../src/config.ts";
import type { Discovery, DiscoveryCustomEntry } from "../src/fetch-models.ts";
import { setLogSink } from "../src/log.ts";

// Boot as a headless (JSON-mode) Pi child; see the headless scenario below.
process.argv.splice(2, process.argv.length - 2, "--mode", "json", "-p");

const ENDPOINT = "https://proxy.test/v1";
const KEY = "sk-filters";
const dir = join(process.env.HOME!, ".pi", "agent", "pi-cliproxyapi");
const CONFIG_FILE = join(dir, "config.json");
mkdirSync(dir, { recursive: true });
const CONFIG_TEXT = `${JSON.stringify(
	{
		proxy: { endpoint: ENDPOINT, apiKey: KEY },
		builtinProviders: {
			anthropic: { enabled: true, models: [], include: ["claude-opus-*"] },
			openai: { enabled: true, models: [], include: ["gpt-*-sol"] },
		},
		customProviders: {
			"corp-glm": { api: "openai-completions", models: [], include: ["glm-*"] },
		},
		overrides: { "claude-opus-5-6": { maxTokens: 4096 } },
	},
	null,
	2,
)}\n`;
writeFileSync(CONFIG_FILE, CONFIG_TEXT);

const entry = (id: string, contextWindow = 272_000) => ({
	id,
	name: id,
	reasoning: true,
	contextWindow,
	maxTokens: 64_000,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
});
const pool = (id: string, contextWindow: number): DiscoveryCustomEntry => ({
	...entry(id, contextWindow),
	api: "openai-completions",
	suggestedProvider: "corp-glm",
	ownedBy: "zhipu",
});

function catalogue(anthropic: string[], openai: string[], glm: DiscoveryCustomEntry[] = []): Discovery {
	return {
		source: "well-known",
		upstreamVersion: null,
		builtinProviders: [
			{ name: "anthropic", api: "anthropic-messages", models: anthropic.map((id) => entry(id)) },
			{ name: "openai", api: "openai-responses", models: openai.map((id) => entry(id)) },
		],
		customPool: glm,
		serverDiscoveryExcludes: [],
		upstreamTotal: anthropic.length + openai.length + glm.length,
	};
}

type Ref = { provider: string; id: string };

/** A fake `pi` that records registrations, handlers and model switches. */
function fakePi() {
	const registered = new Map<string, Array<{ id: string; contextWindow?: number; maxTokens?: number }>>();
	const handlers: Record<string, Array<(e: unknown, c: unknown) => Promise<void> | void>> = {};
	const setModelCalls: Ref[] = [];
	const ctx = {
		hasUI: false,
		model: undefined as Ref | undefined,
		modelRegistry: {
			find: (provider: string, id: string) =>
				registered.get(provider)?.some((m) => m.id === id) ? { provider, id } : undefined,
		},
	};
	const pi = {
		registerProvider(name: string, config: { models?: Array<{ id: string }> }) {
			registered.set(name, (config.models ?? []).map((m) => ({ ...m })));
		},
		unregisterProvider(name: string) {
			registered.delete(name);
		},
		registerCommand() {},
		on(name: string, h: (e: unknown, c: unknown) => Promise<void> | void) {
			(handlers[name] ??= []).push(h);
		},
		async setModel(model: Ref) {
			setModelCalls.push(model);
			ctx.model = { provider: model.provider, id: model.id };
			return true;
		},
	};
	const ids = (provider: string) => (registered.get(provider) ?? []).map((m) => m.id);
	const fire = async (name: string, event: unknown) => {
		for (const h of handlers[name] ?? []) await h(event, ctx);
	};
	return { pi, ctx, registered, ids, fire, setModelCalls };
}

const loaded = (): ProxyConfig => loadConfig();

await test("new version appears: registered after the refresh, config bytes unchanged", async () => {
	const f = fakePi();
	await applyAll(f.pi as never, loaded(), catalogue(["claude-opus-5-5", "claude-sonnet-5-5"], []));
	assert.deepEqual(f.ids("anthropic"), ["claude-opus-5-5"]);
	await applyAll(
		f.pi as never,
		loaded(),
		catalogue(["claude-opus-5-5", "claude-opus-5-6", "claude-sonnet-5-5"], []),
	);
	assert.deepEqual(f.ids("anthropic"), ["claude-opus-5-5", "claude-opus-5-6"]);
	assert.equal(readFileSync(CONFIG_FILE, "utf8"), CONFIG_TEXT);
});

await test("newly selected ids are logged at info level", async () => {
	const lines: string[] = [];
	// log.info is shown only when debugging; capture it through the sink.
	process.env.PI_CLIPROXYAPI_DEBUG = "1";
	setLogSink({ notify: (msg: string, level?: string) => lines.push(`${level} ${msg}`) });
	try {
		const f = fakePi();
		await applyAll(f.pi as never, loaded(), catalogue(["claude-opus-5-5"], []));
		await applyAll(f.pi as never, loaded(), catalogue(["claude-opus-5-5", "claude-opus-5-7"], []));
	} finally {
		setLogSink(null);
		delete process.env.PI_CLIPROXYAPI_DEBUG;
	}
	const picked = lines.filter((l) => l.includes("selected by pattern"));
	assert.ok(picked.length > 0 && picked.every((l) => l.startsWith("info ")), picked.join(" | "));
	assert.ok(
		picked.some((l) => l.includes("anthropic: selected by pattern claude-opus-5-7")),
		picked.join(" | "),
	);
	assert.ok(!picked.at(-1)!.includes("claude-opus-5-5"), "only the new id is logged");
});

await test("model retired: a pattern-only model the catalogue drops is no longer registered", async () => {
	const f = fakePi();
	await applyAll(f.pi as never, loaded(), catalogue(["claude-opus-5-4", "claude-opus-5-5"], []));
	assert.deepEqual(f.ids("anthropic"), ["claude-opus-5-4", "claude-opus-5-5"]);
	await applyAll(f.pi as never, loaded(), catalogue(["claude-opus-5-5"], []));
	assert.deepEqual(f.ids("anthropic"), ["claude-opus-5-5"]);
});

await test("last model retired or excluded: the provider is no longer registered", async () => {
	const f = fakePi();
	f.pi.registerProvider("someone-else", { models: [{ id: "x" }] });
	await applyAll(
		f.pi as never,
		loaded(),
		catalogue(["claude-opus-5-5"], ["gpt-6.1-sol"], [pool("glm-4.7", 200_000)]),
	);
	assert.deepEqual(f.ids("corp-glm"), ["glm-4.7"]);
	assert.deepEqual(f.ids("anthropic"), ["claude-opus-5-5"]);
	// Retired from the catalogue: the custom pool and anthropic's opus are gone.
	const report = await applyAll(f.pi as never, loaded(), catalogue(["claude-sonnet-5-5"], ["gpt-6.1-sol"]));
	assert.ok(report.skipped.some((s) => s.provider === "corp-glm"));
	assert.equal(f.registered.has("corp-glm"), false, "retired pool model unregistered");
	assert.equal(f.registered.has("anthropic"), false, "retired built-in model unregistered");
	assert.deepEqual(f.ids("openai"), ["gpt-6.1-sol"], "still-selected provider kept");
	// Excluded / group removed in the saved config.
	const cfg = loaded();
	cfg.builtinProviders.openai = { enabled: true, models: [], include: ["gpt-*-sol"], exclude: ["gpt-6.1-sol"] };
	delete cfg.customProviders["corp-glm"];
	await applyAll(f.pi as never, loaded(), catalogue([], ["gpt-6.1-sol"], [pool("glm-4.7", 200_000)]));
	assert.deepEqual(f.ids("corp-glm"), ["glm-4.7"]);
	await applyAll(f.pi as never, cfg, catalogue([], ["gpt-6.1-sol"], [pool("glm-4.7", 200_000)]));
	assert.equal(f.registered.has("openai"), false, "last model excluded");
	assert.equal(f.registered.has("corp-glm"), false, "removed group");
	assert.deepEqual(f.ids("someone-else"), ["x"], "providers this extension never registered are untouched");
	assert.equal(f.setModelCalls.length, 0);
});

await test("a configured `latest` group whose models retire is unregistered; generated aliases replace it", async () => {
	const f = fakePi();
	const cfg = loaded();
	cfg.customProviders = {
		latest: { api: "openai-completions", models: [], include: ["glm-*"] },
	};
	const glm = [pool("glm-4.7", 200_000), pool("glm-5", 200_000)];
	await applyAll(f.pi as never, cfg, catalogue([], [], glm));
	assert.deepEqual(f.ids("latest"), ["glm-4.7", "glm-5"]);
	// configured → empty pool: the retired models must not stay selectable.
	await applyAll(f.pi as never, cfg, catalogue([], []));
	assert.equal(f.registered.has("latest"), false, "configured latest with nothing left is unregistered");

	// configured → generated aliases: the alias provider replaces the group.
	await applyAll(f.pi as never, cfg, catalogue([], [], glm));
	assert.deepEqual(f.ids("latest"), ["glm-4.7", "glm-5"]);
	const withAliases = catalogue([], ["gpt-6.2-sol"], glm);
	withAliases.aliases = [{ alias: "gpt-sol", model: "gpt-6.2-sol", provider: "codex" }];
	const plain = loaded();
	plain.builtinProviders = { openai: { enabled: true, models: ["gpt-6.2-sol"] } };
	plain.customProviders = {};
	await applyAll(f.pi as never, plain, withAliases);
	const aliasIds = f.ids("latest");
	assert.ok(aliasIds.length > 0, "alias provider registered");
	assert.ok(!aliasIds.some((id) => id.startsWith("glm-")), `group models gone: ${aliasIds.join(",")}`);
	// aliases → configured again → empty: still reconciled.
	await applyAll(f.pi as never, cfg, catalogue([], [], glm));
	assert.deepEqual(f.ids("latest"), ["glm-4.7", "glm-5"]);
	await applyAll(f.pi as never, cfg, catalogue([], []));
	assert.equal(f.registered.has("latest"), false);
});

await test("pattern-selected models take catalogue metadata and overrides", async () => {
	const f = fakePi();
	await applyAll(
		f.pi as never,
		loaded(),
		catalogue(["claude-opus-5-6"], [], [pool("glm-4.7", 200_000)]),
	);
	assert.equal(f.registered.get("corp-glm")?.[0]?.contextWindow, 200_000);
	assert.equal(f.registered.get("anthropic")?.[0]?.maxTokens, 4096, "overrides apply");
});

await test("a provider whose list and patterns select nothing is skipped with a reason", async () => {
	const f = fakePi();
	const cfg = loaded();
	cfg.builtinProviders.openai = { enabled: true, models: [], include: ["o9-*"] };
	const report = await applyAll(f.pi as never, cfg, catalogue(["claude-opus-5-5"], ["gpt-6.1-sol"]));
	assert.equal(f.registered.has("openai"), false);
	const skip = report.skipped.find((s) => s.provider === "openai");
	assert.ok(skip, JSON.stringify(report.skipped));
	assert.match(skip.reason, /o9-\*/);
	const glm = report.skipped.find((s) => s.provider === "corp-glm");
	assert.match(glm?.reason ?? "", /glm-\*/, "custom groups too");
});

await test("a disabled provider is not registered whatever its patterns", async () => {
	const f = fakePi();
	const cfg = loaded();
	cfg.builtinProviders.openai = { enabled: false, models: [], include: ["*"] };
	const report = await applyAll(f.pi as never, cfg, catalogue([], ["gpt-6.1-sol"]));
	assert.equal(f.registered.has("openai"), false);
	assert.deepEqual(report.skipped.find((s) => s.provider === "openai"), {
		provider: "openai",
		reason: "disabled",
	});
});

// ---- Headless run and sessions: boot the extension like a JSON-mode child.

const BOOT = catalogue(
	["claude-opus-5-5", "claude-sonnet-5-5"],
	["gpt-6.1-sol", "gpt-6.2-sol", "gpt-6.2-terra"],
);
writeDiscoveryCache(cacheNamespace(ENDPOINT, KEY), BOOT);
let fetchCalls = 0;
globalThis.fetch = (async () => {
	fetchCalls++;
	throw new Error("network disabled in this test");
}) as typeof fetch;

const { default: cliproxyapi } = await import("../index.ts");
const boot = fakePi();
await cliproxyapi(boot.pi as unknown as Parameters<typeof cliproxyapi>[0]);

await test("headless run: cached catalogue's matching models registered without a network request", () => {
	assert.equal(fetchCalls, 0);
	assert.deepEqual(boot.ids("openai"), ["gpt-6.1-sol", "gpt-6.2-sol"]);
	assert.deepEqual(boot.ids("anthropic"), ["claude-opus-5-5"]);
});

await test("newer version registered mid-session: the session keeps its model", async () => {
	boot.ctx.model = { provider: "anthropic", id: "claude-opus-5-5" };
	await boot.fire("session_start", { reason: "startup" });
	await applyAll(
		boot.pi as never,
		loaded(),
		catalogue(["claude-opus-5-5", "claude-opus-5-6"], ["gpt-6.1-sol", "gpt-6.2-sol"]),
	);
	assert.deepEqual(boot.ids("anthropic"), ["claude-opus-5-5", "claude-opus-5-6"]);
	await boot.fire("model_select", { model: boot.ctx.model });
	assert.deepEqual(boot.ctx.model, { provider: "anthropic", id: "claude-opus-5-5" });
	assert.equal(boot.setModelCalls.length, 0);
});

await test("resume keeps the pinned version after a newer one appeared", async () => {
	await applyAll(
		boot.pi as never,
		loaded(),
		catalogue(["claude-opus-5-5"], ["gpt-6.2-sol", "gpt-6.3-sol"]),
	);
	assert.deepEqual(boot.ids("openai"), ["gpt-6.2-sol", "gpt-6.3-sol"]);
	boot.ctx.model = { provider: "openai", id: "gpt-6.2-sol" };
	await boot.fire("session_start", { reason: "resume" });
	assert.deepEqual(boot.ctx.model, { provider: "openai", id: "gpt-6.2-sol" });
	assert.ok(boot.ctx.modelRegistry.find("openai", "gpt-6.2-sol"), "still resolvable");
	assert.equal(boot.setModelCalls.length, 0);
	assert.equal(fetchCalls, 0);
});

done("apply-filters.test.ts");
