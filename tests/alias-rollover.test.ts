// After `latest/*` advances, a session pinned to the previous version resumes
// on it (it stays registered while the proxy serves it); a new session gets
// the newest.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";

import { applyAll } from "../src/apply.ts";
import { autoAllowedModels, registerAliasPin, type ModelRef } from "../src/aliases.ts";
import type { ProxyConfig } from "../src/config.ts";
import type { Discovery } from "../src/fetch-models.ts";

const SOL = "^gpt-(\\d+)(?:\\.(\\d+))?-sol$";

const cfg = {
	proxy: { endpoint: "https://proxy.example/v1", apiKey: "sk-test", providerPrefix: "proxy" },
	builtinProviders: { openai: { enabled: true, models: ["gpt-6.1-sol"] } },
	customProviders: {},
	overrides: {},
	discoveryExcludes: [],
} as unknown as ProxyConfig;

const entry = (id: string) => ({
	id,
	name: id,
	reasoning: true,
	contextWindow: 272_000,
	maxTokens: 64_000,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
});

/** Catalogue serving 6.0–6.3 with gpt-sol resolving to `target`. */
function discovery(target: string): Discovery {
	return {
		source: "well-known",
		upstreamVersion: null,
		builtinProviders: [
			{
				name: "openai",
				api: "openai-responses",
				models: ["gpt-6.0-sol", "gpt-6.1-sol", "gpt-6.2-sol", "gpt-6.3-sol"].map(entry),
			},
		],
		customPool: [],
		serverDiscoveryExcludes: [],
		upstreamTotal: 4,
		aliases: [{ alias: "gpt-sol", model: target, provider: "codex", pattern: SOL }],
	};
}

/** One Pi process: boots with a catalogue, then runs a session. */
async function piProcess(target: string) {
	const registry = new Map<string, string[]>();
	const handlers: Record<string, Array<(e: any, c: any) => Promise<void>>> = {};
	const ctx = {
		model: undefined as ModelRef | undefined,
		modelRegistry: {
			find: (provider: string, id: string) =>
				registry.get(provider)?.includes(id) ? ({ provider, id } as any) : undefined,
		},
	};
	const pi = {
		registerProvider(name: string, config: { models?: Array<{ id: string }> }) {
			registry.set(name, (config.models ?? []).map((m) => m.id));
		},
		unregisterProvider(name: string) {
			registry.delete(name);
		},
		on(name: string, h: (e: any, c: any) => Promise<void>) {
			(handlers[name] ??= []).push(h);
		},
		async setModel(model: ModelRef) {
			ctx.model = { provider: model.provider, id: model.id };
			for (const h of handlers.model_select ?? []) await h({ model }, ctx);
			return true;
		},
	};
	await applyAll(pi as any, cfg, discovery(target));
	registerAliasPin(pi as any);
	return {
		registry,
		/** New session with default `latest/gpt-sol`; returns the model it runs on. */
		async newSession(): Promise<ModelRef | undefined> {
			ctx.model = { provider: "latest", id: "gpt-sol" };
			for (const h of handlers.session_start ?? []) await h({ reason: "new" }, ctx);
			return ctx.model;
		},
		/** Resume a session file saved with `saved`, the way Pi restores it. */
		async resume(saved: ModelRef): Promise<ModelRef | undefined> {
			ctx.model = ctx.modelRegistry.find(saved.provider, saved.id) ? saved : undefined;
			for (const h of handlers.session_start ?? []) await h({ reason: "resume" }, ctx);
			return ctx.model;
		},
	};
}

await test("rollover: the resumed session stays on its pinned version, a new one gets the newest", async () => {
	const before = await piProcess("gpt-6.2-sol");
	const pinned = await before.newSession();
	assert.deepEqual(pinned, { provider: "openai", id: "gpt-6.2-sol" });

	// Clean restart after the bridge moved gpt-sol to 6.3.
	const after = await piProcess("gpt-6.3-sol");
	assert.deepEqual(await after.resume(pinned!), pinned, "resume restores 6.2");
	assert.deepEqual(await after.newSession(), { provider: "openai", id: "gpt-6.3-sol" });
	const openai = after.registry.get("openai")!;
	assert.ok(openai.includes("gpt-6.2-sol"), openai.join(","));
	assert.ok(!openai.includes("gpt-6.0-sol"), "older than the whitelist is not allowed");
});

await test("a version the proxy no longer serves is not registered", () => {
	assert.deepEqual(
		autoAllowedModels(
			[{ alias: "gpt-sol", model: "gpt-6.3-sol", provider: "codex", pattern: SOL }],
			"openai",
			["gpt-6.1-sol"],
			["gpt-6.1-sol", "gpt-6.3-sol"],
		),
		["gpt-6.3-sol"],
	);
});

await test("provider-prefixed ids are matched without the prefix, as the bridge does", () => {
	assert.deepEqual(
		autoAllowedModels(
			[{ alias: "gpt-sol", model: "codex/gpt-6.3-sol", provider: "codex", pattern: SOL }],
			"openai",
			["codex/gpt-6.1-sol"],
			["codex/gpt-6.2-sol", "other/gpt-6.2-sol"],
		),
		["codex/gpt-6.3-sol", "codex/gpt-6.2-sol"],
	);
});

done("alias-rollover.test.ts");
