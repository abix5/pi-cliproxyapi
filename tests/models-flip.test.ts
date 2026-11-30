// flipModel and the pattern mutations: every case asserts the resulting
// draft and the row the resolver then returns for the same draft.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";

import { loadConfig, type ProxyConfig } from "../src/config.ts";
import type { Discovery, DiscoveryCustomEntry } from "../src/fetch-models.ts";
import {
	addPattern,
	deletePattern,
	editPattern,
	flipModel,
	providerRows,
	UNSUPPORTED_API_HINT,
} from "../src/ui-picker/mutate.ts";
import type { ProviderEntry } from "../src/ui-picker/types.ts";
import { buildModelsView } from "../src/ui-hub/view-models.ts";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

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
const corpB: ProviderEntry = {
	kind: "custom",
	name: "corp-b",
	api: "openai-completions",
	subtitle: "",
};

function row(f: Fixture, prov: ProviderEntry, id: string) {
	const r = providerRows(f.cfg, prov, f.discovery).find((x) => x.id === id);
	assert.ok(r, `no row for ${id}`);
	return r;
}
function flip(f: Fixture, prov: ProviderEntry, id: string) {
	flipModel(f.cfg, prov, row(f, prov, id), f.discovery);
	return row(f, prov, id);
}
const state = (r: { on: boolean; reason: string; by?: string }) =>
	`${r.on ? "on" : "off"} ${r.reason}${r.by ? ` ${r.by}` : ""}`;

// ---- "One key flips a model on or off" scenarios ---------------------------

await test("Pin an unmatched model", () => {
	const f = fixture();
	assert.equal(state(row(f, anthropic, "claude-sonnet-5-5")), "off none");
	assert.equal(state(flip(f, anthropic, "claude-sonnet-5-5")), "on pinned");
	assert.ok(
		f.cfg.builtinProviders.anthropic!.models.includes("claude-sonnet-5-5"),
	);
});

await test("Turn off a pattern match", () => {
	const f = fixture();
	assert.equal(
		state(row(f, anthropic, "claude-opus-5-4")),
		"on include claude-opus-*",
	);
	assert.equal(
		state(flip(f, anthropic, "claude-opus-5-4")),
		"off exclude claude-opus-5-4",
	);
	const p = f.cfg.builtinProviders.anthropic!;
	assert.ok(p.exclude!.includes("claude-opus-5-4"));
	assert.deepEqual(p.include, ["claude-opus-*"]);
});

await test("Turn it back on", () => {
	const f = fixture();
	flip(f, anthropic, "claude-opus-5-4");
	assert.equal(
		state(flip(f, anthropic, "claude-opus-5-4")),
		"on include claude-opus-*",
	);
	const p = f.cfg.builtinProviders.anthropic!;
	assert.deepEqual(p.exclude, ["*-preview"]);
	assert.deepEqual(p.models, ["claude-haiku-5-5"]);
});

await test("Override a wildcard exclude", () => {
	const f = fixture();
	assert.equal(
		state(row(f, anthropic, "claude-opus-5-7-preview")),
		"off exclude *-preview",
	);
	assert.equal(
		state(flip(f, anthropic, "claude-opus-5-7-preview")),
		"on pinned",
	);
	assert.deepEqual(f.cfg.builtinProviders.anthropic!.exclude, ["*-preview"]);
});

await test("Take a model from another group", () => {
	const f = fixture();
	assert.equal(state(row(f, corpB, "glm-4.7")), "off other-group corp-a");
	assert.equal(state(flip(f, corpB, "glm-4.7")), "on pinned");
	assert.deepEqual(
		f.cfg.customProviders["corp-b"]!.models.map((m) => m.id),
		["glm-4.7"],
	);
	assert.deepEqual(f.cfg.customProviders["corp-a"]!.models, []);
});

await test("Take a model another group lists twice (legacy file): one action moves it", () => {
	const f = fixture();
	f.cfg.customProviders["corp-a"]!.models = [{ id: "glm-4.7" }, { id: "glm-5" }, { id: "glm-4.7" }];
	assert.equal(state(row(f, corpB, "glm-4.7")), "off other-group corp-a");
	assert.equal(state(flip(f, corpB, "glm-4.7")), "on pinned");
	assert.deepEqual(
		f.cfg.customProviders["corp-a"]!.models.map((m) => m.id),
		["glm-5"],
		"every occurrence leaves the losing group, its other models stay",
	);
});

await test("Turn off and back on a pattern match another group could take", () => {
	const f = fixture();
	f.cfg.customProviders = {
		"corp-a": { api: "openai-completions", models: [], include: ["*"] },
		"corp-b": { api: "openai-completions", models: [], include: ["*"] },
	};
	const corpA: ProviderEntry = { ...corpB, name: "corp-a" };
	assert.equal(state(row(f, corpA, "glm-5")), "on include *");
	assert.equal(state(flip(f, corpA, "glm-5")), "off exclude glm-5");
	assert.equal(state(row(f, corpB, "glm-5")), "on include *", "corp-b takes it");
	assert.equal(state(flip(f, corpA, "glm-5")), "on include *");
	assert.deepEqual(f.cfg.customProviders["corp-a"], {
		api: "openai-completions",
		models: [],
		include: ["*"],
		exclude: [],
	});
	assert.equal(state(row(f, corpB, "glm-5")), "off other-group corp-a", "ownership-only loss keeps `in corp-a`");
});

// ---- the remaining rows of the six-case table ------------------------------

await test("Unpin a pinned model nothing else selects", () => {
	const f = fixture();
	assert.equal(state(flip(f, anthropic, "claude-haiku-5-5")), "off none");
	const p = f.cfg.builtinProviders.anthropic!;
	assert.deepEqual(p.models, []);
	assert.deepEqual(p.exclude, ["*-preview"]);
});

await test("Unpin a model a pattern still selects adds its exact exclude", () => {
	const f = fixture();
	f.cfg.builtinProviders.anthropic!.models = ["claude-opus-5-6"];
	assert.equal(state(row(f, anthropic, "claude-opus-5-6")), "on pinned");
	assert.equal(
		state(flip(f, anthropic, "claude-opus-5-6")),
		"off exclude claude-opus-5-6",
	);
	const p = f.cfg.builtinProviders.anthropic!;
	assert.deepEqual(p.models, []);
	assert.deepEqual(p.exclude, ["*-preview", "claude-opus-5-6"]);
	assert.deepEqual(p.include, ["claude-opus-*"]);
});

await test("Turn off a pending legacy alias-family version adds its exact exclude", () => {
	const f = fixture();
	delete f.cfg.aliases;
	f.discovery.aliases = [
		{
			alias: "opus",
			model: "claude-opus-5-6",
			provider: "claude",
			pattern: "^claude-opus-(\\d+)(?:-(\\d+))?$",
		},
	];
	f.cfg.builtinProviders.anthropic = {
		enabled: true,
		models: ["claude-opus-5-4"],
	};
	assert.equal(state(row(f, anthropic, "claude-opus-5-6")), "on family");
	assert.equal(
		state(flip(f, anthropic, "claude-opus-5-6")),
		"off exclude claude-opus-5-6",
	);
	assert.deepEqual(f.cfg.builtinProviders.anthropic!.exclude, [
		"claude-opus-5-6",
	]);
	assert.deepEqual(f.cfg.builtinProviders.anthropic!.models, [
		"claude-opus-5-4",
	]);
});

await test("A stale pin the proxy does not serve is dropped", () => {
	const f = fixture();
	f.cfg.builtinProviders.anthropic!.models.push("claude-gone-1");
	assert.equal(state(row(f, anthropic, "claude-gone-1")), "off not-on-proxy");
	flip(f, anthropic, "claude-haiku-5-5"); // unrelated rows stay put
	flipModel(f.cfg, anthropic, row(f, anthropic, "claude-gone-1"), f.discovery);
	assert.deepEqual(f.cfg.builtinProviders.anthropic!.models, []);
});

// ---- ids no pattern can name (owner decision 2026-11-30, Sol #6) ----------

const LONG_ID = `glm-${"x".repeat(125)}`; // 129 characters

await test("Turning off a match whose id has * or is over 128 characters is refused", () => {
	for (const id of ["glm*literal", LONG_ID]) {
		const f = fixture();
		f.discovery.customPool.push(pool(id), pool("glmXXliteral"));
		f.cfg.customProviders["corp-b"]!.include = ["*"];
		assert.equal(state(row(f, corpB, id)), "on include *");
		const before = structuredClone(f.cfg);
		const result = flipModel(f.cfg, corpB, row(f, corpB, id), f.discovery);
		assert.equal(result.kind, "refused", id);
		assert.match(result.kind === "refused" ? result.message : "", /no pattern can name this id/);
		assert.deepEqual(f.cfg, before, "draft unchanged");
		assert.equal(state(row(f, corpB, "glmXXliteral")), "on include *");
	}
});

await test("Turning off a match whose id starts or ends with whitespace is refused (patterns are trimmed on load)", () => {
	for (const id of [" glm-5 ", "glm-6\t"]) {
		const f = fixture();
		f.discovery.customPool.push(pool(id));
		f.cfg.customProviders["corp-b"]!.include = ["*"];
		assert.equal(state(row(f, corpB, id)), "on include *");
		const before = structuredClone(f.cfg);
		const result = flipModel(f.cfg, corpB, row(f, corpB, id), f.discovery);
		assert.equal(result.kind, "refused", JSON.stringify(id));
		assert.deepEqual(f.cfg, before, "draft unchanged");
		assert.equal(state(row(f, corpB, "glm-5")), "on include *", "the unspaced id is untouched");
	}
});

await test("Unpinning such an id that a pattern still selects is refused; the pin stays", () => {
	const f = fixture();
	f.discovery.builtinProviders[0]!.models.push(entry("claude-opus-*"));
	f.cfg.builtinProviders.anthropic!.models = ["claude-opus-*"];
	const before = structuredClone(f.cfg);
	const result = flipModel(f.cfg, anthropic, row(f, anthropic, "claude-opus-*"), f.discovery);
	assert.equal(result.kind, "refused");
	assert.deepEqual(f.cfg, before);
	assert.equal(state(row(f, anthropic, "claude-opus-*")), "on pinned");
});

await test("Unpinning such an id nothing else selects still works", () => {
	const f = fixture();
	f.discovery.customPool.push(pool("glm*literal"));
	f.cfg.customProviders["corp-b"]!.models = [{ id: "glm*literal" }];
	const result = flipModel(f.cfg, corpB, row(f, corpB, "glm*literal"), f.discovery);
	assert.equal(result.kind, "flipped");
	assert.equal(state(row(f, corpB, "glm*literal")), "off none");
	assert.equal(f.cfg.customProviders["corp-b"]!.exclude, undefined);
});

await test("Models view: a refused flip leaves the draft clean and reports the hint", async () => {
	const f = fixture();
	f.cfg.builtinProviders = {};
	f.cfg.customProviders = { "corp-b": { api: "openai-completions", models: [], include: ["*"] } };
	f.discovery.builtinProviders = [];
	f.discovery.customPool = [pool("glm*literal")];
	const notices: string[] = [];
	let changes = 0;
	const v = buildModelsView({
		tui: { requestRender() {} },
		theme: { fg: (_: string, s: string) => s, bold: (s: string) => s },
		ctx: {} as ExtensionCommandContext,
		cfg: f.cfg,
		getDiscovery: () => f.discovery,
		onChange: () => changes++,
		onNotice: (m: string) => notices.push(m),
	});
	const before = structuredClone(f.cfg);
	await v.handleInput("\r"); // providers → models
	await v.handleInput(" ");
	assert.equal(changes, 0, "draft not marked unsaved");
	assert.deepEqual(f.cfg, before);
	assert.equal(notices.length, 1);
	assert.match(notices[0]!, /no pattern can name this id · disable the provider or unpin it/);
});

// ---- unsupported API: activation is refused, nothing moves (review 3, R2) ---

await test("Activating a model in a custom group with an unsupported API is refused; the other group's pin stays", () => {
	const f = fixture();
	f.cfg.customProviders["corp-b"]!.api = "google-generative-ai";
	const corpA: ProviderEntry = { ...corpB, name: "corp-a" };
	const corpBGemini: ProviderEntry = { ...corpB, api: "google-generative-ai" };
	assert.equal(state(row(f, corpA, "glm-4.7")), "on pinned");
	assert.equal(row(f, corpBGemini, "glm-4.7").reason, "unsupported-api");
	const before = structuredClone(f.cfg);
	const result = flipModel(f.cfg, corpBGemini, row(f, corpBGemini, "glm-4.7"), f.discovery);
	assert.equal(result.kind, "refused");
	assert.equal(result.kind === "refused" ? result.message : "", UNSUPPORTED_API_HINT);
	assert.deepEqual(f.cfg, before, "draft unchanged");
	assert.equal(state(row(f, corpA, "glm-4.7")), "on pinned");
});

await test("Activating a model of a built-in provider with an unsupported API override is refused", () => {
	const f = fixture();
	f.cfg.builtinProviders.anthropic!.apiOverride = "google-generative-ai";
	const before = structuredClone(f.cfg);
	const r = row(f, anthropic, "claude-sonnet-5-5");
	assert.equal(r.reason, "unsupported-api");
	const result = flipModel(f.cfg, anthropic, r, f.discovery);
	assert.equal(result.kind, "refused");
	assert.deepEqual(f.cfg, before, "draft unchanged");
});

// ---- "Patterns are edited in a rules panel" scenarios ----------------------

await test("Add an include pattern (enables the provider)", () => {
	const f = fixture();
	f.cfg.builtinProviders.anthropic = { enabled: false, models: [] };
	assert.deepEqual(addPattern(f.cfg, anthropic, "include", "claude-opus-*"), {
		kind: "added",
	});
	const p = f.cfg.builtinProviders.anthropic!;
	assert.equal(p.enabled, true);
	assert.deepEqual(p.include, ["claude-opus-*"]);
	assert.equal(
		state(row(f, anthropic, "claude-opus-5-6")),
		"on include claude-opus-*",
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
		"on include claude-opus-*",
	);
});

await test("Duplicate pattern", () => {
	const f = fixture();
	assert.deepEqual(
		addPattern(f.cfg, anthropic, "include", " claude-opus-* "),
		{ kind: "unchanged" },
	);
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
	assert.equal(state(row(f, anthropic, "claude-sonnet-5-5")), "off none");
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
		"added",
	);
});

await test("Edit a pattern re-evaluates the rows", () => {
	const f = fixture();
	assert.deepEqual(
		editPattern(f.cfg, anthropic, "include", 0, "claude-sonnet-*"),
		{ kind: "edited" },
	);
	assert.equal(
		state(row(f, anthropic, "claude-sonnet-5-5")),
		"on include claude-sonnet-*",
	);
	assert.equal(state(row(f, anthropic, "claude-opus-5-6")), "off none");
});

await test("No patterns yet", () => {
	const f = fixture();
	const v = buildModelsView({
		tui: { requestRender() {} },
		theme: { fg: (_: string, s: string) => s, bold: (s: string) => s },
		ctx: {} as ExtensionCommandContext,
		cfg: f.cfg,
		getDiscovery: () => f.discovery,
	});
	v.handleInput("j"); // anthropic → corp-a, which has no patterns
	const lines = v.render(80, 12);
	const rules = lines.filter((l) => l.includes("no patterns"));
	assert.equal(rules.length, 1);
	assert.match(rules[0]!, /no patterns · i include · x exclude/);
	assert.ok(!lines.some((l) => /match$/.test(l.trimEnd())));
});

done("models-flip");
