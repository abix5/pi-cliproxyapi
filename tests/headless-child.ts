import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheNamespace } from "../src/cache-namespace.ts";

const home = mkdtempSync(join(tmpdir(), "pi-cliproxyapi-child-"));
const originalHome = process.env.HOME;
const originalArgv = [...process.argv];
const originalFetch = globalThis.fetch;

try {
	process.env.HOME = home;
	process.argv.splice(
		2,
		process.argv.length - 2,
		"--mode",
		"json",
		"-p",
		"--no-session",
	);

	const configDir = join(home, ".pi", "agent", "pi-cliproxyapi");
	mkdirSync(configDir, { recursive: true });
	writeFileSync(
		join(configDir, "config.json"),
		JSON.stringify({
			proxy: { endpoint: "https://proxy.test/v1", apiKey: "test-key" },
			builtinProviders: {
				openai: { enabled: true, models: ["gpt-test"] },
			},
		}),
	);
	writeFileSync(
		join(configDir, "discovery-cache.json"),
		JSON.stringify({
			namespace: cacheNamespace("https://proxy.test/v1", "test-key"),
			savedAt: Date.now(),
			discovery: {
				source: "well-known",
				upstreamVersion: null,
				builtinProviders: [
					{
						name: "openai",
						api: "openai-responses",
						models: [
							{
								id: "gpt-test",
								name: "GPT test",
								reasoning: false,
								contextWindow: 128_000,
								maxTokens: 16_000,
								cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
							},
						],
					},
				],
				customPool: [],
				serverDiscoveryExcludes: [],
				upstreamTotal: 1,
			},
		}),
	);

	let fetches = 0;
	globalThis.fetch = (async () => {
		fetches++;
		throw new Error("headless child must not fetch");
	}) as typeof fetch;

	const { default: cliproxyapi, isHeadlessRun } = await import("../index.ts");
	assert.equal(isHeadlessRun(), true);
	assert.equal(isHeadlessRun(["pi"]), false);

	const providers: string[] = [];
	const commands: string[] = [];
	const events: string[] = [];
	await cliproxyapi({
		registerProvider(name: string) {
			providers.push(name);
		},
		registerCommand(name: string) {
			commands.push(name);
		},
		on(name: string) {
			events.push(name);
		},
	} as unknown as Parameters<typeof cliproxyapi>[0]);

	assert.deepEqual(providers, ["openai"]);
	assert.deepEqual(commands, []);
	// Handlers a headless child registers on purpose, in registration order:
	// the log sink, then the `latest/*` pin (agent definitions select models
	// there). Quota handlers are interactive-only. Anything else is a
	// regression: a child must stay cheap and quiet.
	assert.deepEqual(events, [
		"session_start", // log sink (index.ts)
		"session_start", // alias pin on startup/new/fork (src/aliases.ts)
		"model_select", // alias pin on model selection (src/aliases.ts)
	]);
	assert.equal(fetches, 0);
} finally {
	globalThis.fetch = originalFetch;
	process.argv.splice(0, process.argv.length, ...originalArgv);
	process.env.HOME = originalHome;
	rmSync(home, { recursive: true, force: true });
}
