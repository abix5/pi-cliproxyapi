// Pattern mutations: every case asserts the resulting
// draft and the row the resolver then returns for the same draft.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";

import { loadConfig, type ProxyConfig } from "../src/config.ts";
import type { Discovery, DiscoveryCustomEntry } from "../src/fetch-models.ts";
import {
	addPattern,
	deletePattern,
	editPattern,
} from "../src/ui-picker/mutate.ts";
import { resolveSelection } from "../src/model-filter.ts";
import type { ProviderEntry } from "../src/ui-picker/types.ts";

const entry = (id: string) => ({
	id,
	name: id,
	reasoning: false,
	contextWindow: 1000,
	maxTokens: 100,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
});
const pool = (id: string): DiscoveryCustomEntry => ({
	...entry(id),
	api: "openai-completions",
	suggestedProvider: "corp",
	ownedBy: "zhipu",
});

function fixture(): { cfg: ProxyConfig; discovery: Discovery } {
	const cfg = loadConfig();
	cfg.builtinProviders = {
		anthropic: {
			enabled: true,
			models: ["claude-haiku-5-5"],
			include: ["claude-opus-*"],
			exclude: ["*-preview"],
		},
	};
	cfg.customProviders = {
		"corp-a": { api: "openai-completions", models: [{ id: "glm-4.7" }] },
		"corp-b": { api: "openai-completions", models: [] },
	};
	const discovery: Discovery = {
		source: "well-known",
		upstreamVersion: null,
		upstreamTotal: 7,
		serverDiscoveryExcludes: [],
		builtinProviders: [
			{
				name: "anthropic",
				api: "anthropic-messages",
				models: [
					"claude-haiku-5-5",
					"claude-opus-5-4",
					"claude-opus-5-6",
					"claude-opus-5-7-preview",
					"claude-sonnet-5-5",
				].map(entry),
			},
		],
		customPool: ["glm-4.7", "glm-5"].map(pool),
	};
	return { cfg, discovery };
}
type Fixture = ReturnType<typeof fixture>;

const anthropic: ProviderEntry = {
	kind: "builtin",
	name: "anthropic",
	api: "anthropic-messages",
	subtitle: "",
};
function row(f: Fixture, prov: ProviderEntry, id: string) {
	const r = resolveSelection(f.cfg, f.discovery)[prov.kind].get(prov.name)?.find((x) => x.id === id);
	assert.ok(r, `no row for ${id}`);
	return r;
}
const state = (r: { on: boolean; reason: string; by?: string }) =>
	`${r.on ? "on" : "off"} ${r.reason}${r.by ? ` ${r.by}` : ""}`;

// ---- "Patterns are edited in a rules panel" scenarios ----------------------

await test("Add an include pattern without enabling a disabled provider", () => {
	const f = fixture();
	f.cfg.builtinProviders.anthropic = { enabled: false, models: [] };
	assert.deepEqual(addPattern(f.cfg, anthropic, "include", "claude-opus-*"), {
		kind: "added",
	});
	const p = f.cfg.builtinProviders.anthropic!;
	assert.equal(p.enabled, false);
	assert.deepEqual(p.include, ["claude-opus-*"]);
	assert.equal(
		state(row(f, anthropic, "claude-opus-5-6")),
		"off include claude-opus-*"
	);
});

await test("Delete a pattern", () => {
	const f = fixture();
	assert.deepEqual(deletePattern(f.cfg, anthropic, "exclude", 0), {
		kind: "deleted",
	});
	assert.deepEqual(f.cfg.builtinProviders.anthropic!.exclude, []);
	assert.equal(
		state(row(f, anthropic, "claude-opus-5-7-preview")),
		"on include claude-opus-*"
	);
});

await test("Duplicate pattern", () => {
	const f = fixture();
	assert.deepEqual(addPattern(f.cfg, anthropic, "include", " claude-opus-* "), {
		kind: "unchanged",
	});
	assert.deepEqual(f.cfg.builtinProviders.anthropic!.include, [
		"claude-opus-*",
	]);
	addPattern(f.cfg, anthropic, "exclude", "claude-sonnet-*");
	assert.deepEqual(editPattern(f.cfg, anthropic, "exclude", 1, "*-preview"), {
		kind: "unchanged",
	});
	assert.deepEqual(f.cfg.builtinProviders.anthropic!.exclude, [
		"*-preview",
		"claude-sonnet-*",
	]);
	assert.equal(
		state(row(f, anthropic, "claude-sonnet-5-5")),
		"off exclude claude-sonnet-*"
	);
});

await test("Empty pattern cancels; over 128 characters is rejected", () => {
	const f = fixture();
	const before = JSON.stringify(f.cfg);
	assert.deepEqual(addPattern(f.cfg, anthropic, "include", "   "), {
		kind: "cancelled",
	});
	assert.deepEqual(editPattern(f.cfg, anthropic, "include", 0, ""), {
		kind: "cancelled",
	});
	const long = addPattern(f.cfg, anthropic, "exclude", "x".repeat(129));
	assert.equal(long.kind, "rejected");
	assert.match((long as { message: string }).message, /128/);
	assert.equal(JSON.stringify(f.cfg), before);
	assert.equal(
		addPattern(f.cfg, anthropic, "exclude", "x".repeat(128)).kind,
		"added"
	);
});

await test("Edit a pattern re-evaluates the rows", () => {
	const f = fixture();
	assert.deepEqual(
		editPattern(f.cfg, anthropic, "include", 0, "claude-sonnet-*"),
		{ kind: "edited" }
	);
	assert.equal(
		state(row(f, anthropic, "claude-sonnet-5-5")),
		"on include claude-sonnet-*"
	);
	assert.equal(state(row(f, anthropic, "claude-opus-5-6")), "off none");
});

done("models-patterns");
