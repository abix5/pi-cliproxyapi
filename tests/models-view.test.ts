// Models tab: provider strip, rules and sorted rows from the resolver, at 80 and
// 120 columns, plus the narrowing keys, empty states and the agreement
// between what the list shows as on and what a save registers.
import { done, plain, test } from "./_env.ts";

import assert from "node:assert/strict";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";

import { applyAll } from "../src/apply.ts";
import { loadConfig, type ProxyConfig } from "../src/config.ts";
import type { Discovery, DiscoveryCustomEntry } from "../src/fetch-models.ts";
import { buildHub } from "../src/ui-hub/hub.ts";
import { buildModelsView } from "../src/ui-hub/view-models.ts";
import { writeFileSync } from "node:fs";
import { rememberBindings } from "../src/alias-history.ts";

let fetchCalls = 0;
globalThis.fetch = async () => {
	fetchCalls++;
	throw Error("offline test");
};

const theme = { fg: (_: string, s: string) => s, bold: (s: string) => s };
const entry = (id: string) => ({
	id,
	name: id,
	reasoning: false,
	contextWindow: 1000,
	maxTokens: 100,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
});
const pool = (id: string, ownedBy = "zhipu"): DiscoveryCustomEntry => ({
	...entry(id),
	api: "openai-completions",
	suggestedProvider: "corp",
	ownedBy,
});

const ANTHROPIC = [
	"claude-haiku-5-5",
	"claude-opus-5-6",
	"claude-opus-5-7-preview",
	"claude-sonnet-5-5",
];
function fixture(): { cfg: ProxyConfig; discovery: Discovery } {
	const cfg = loadConfig();
	cfg.proxy = { endpoint: "http://proxy.test", apiKey: "test" };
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
		"corp-b": {
			api: "openai-completions",
			models: [],
			include: ["glm-*", "qwen-*"],
		},
	};
	const discovery: Discovery = {
		source: "well-known",
		upstreamVersion: null,
		upstreamTotal: 8,
		serverDiscoveryExcludes: [],
		builtinProviders: [
			{
				name: "anthropic",
				api: "anthropic-messages",
				models: ANTHROPIC.map(entry),
			},
		],
		customPool: [
			pool("glm-4.7"),
			pool("qwen-3", "alibaba"),
			pool("glm-5"),
			pool("kimi-2", "moonshot"),
		],
	};
	return { cfg, discovery };
}
type Fixture = ReturnType<typeof fixture>;

/** Prompt answers handed out in order by the stubbed `ctx.ui.custom`. */
function makeCtx(answers: unknown[] = []) {
	const asked: number[] = [];
	const ctx = {
		hasUI: true,
		sessionManager: { getSessionId: () => undefined },
		ui: {
			notify() {},
			custom: async () => {
				asked.push(answers.length);
				return answers.shift();
			},
		},
	} as unknown as ExtensionCommandContext;
	return { ctx, asked };
}

function view(f: Fixture = fixture(), answers: unknown[] = []) {
	let changes = 0;
	const { ctx, asked } = makeCtx(answers);
	const v = buildModelsView({
		tui: { requestRender() {} },
		theme,
		ctx,
		cfg: f.cfg,
		getDiscovery: () => f.discovery,
		onChange: () => changes++,
	});
	const key = async (...keys: string[]) => {
		for (const k of keys) await v.handleInput(k);
	};
	const lines = (w = 80, h = 20) => v.render(w, h).map(plain);
	return { v, f, key, lines, changes: () => changes, asked };
}

/** Model rows of the list: `{ id, on, reason, cursor }`. */
function modelRows(lines: string[]) {
	const out: Array<{
		id: string;
		on: boolean;
		reason: string;
		cursor: boolean;
	}> = [];
	for (const l of lines) {
		const m = /^│?([▶ ]) ([●○✕]) (\S+)\s*(.*?)\s*│?$/.exec(l);
		if (m)
			out.push({
				cursor: m[1] === "▶",
				on: m[2] === "●",
				id: m[3]!,
				reason: m[4]!,
			});
	}
	return out;
}
function screen(f = fixture()) {
	const h = buildHub({
		...f,
		ctx: makeCtx().ctx,
		pi: {
			registerProvider() {},
			unregisterProvider() {},
		} as unknown as ExtensionAPI,
		tui: { rows: 24, requestRender() {} },
		theme,
		done() {},
	});
	const key = (...keys: string[]) => {
		for (const k of keys) h.handleInput(k);
	};
	const text = (name?: string) => {
		const lines = h.render(80).map(plain);
		assert.equal(lines.length, 18);
		assert.ok(lines.every((l) => visibleWidth(l) === 80));
		const s = lines.join("\n");
		if (name && process.env.MODELS_RENDER_DIR)
			writeFileSync(`${process.env.MODELS_RENDER_DIR}/${name}.txt`, s + "\n");
		return s;
	};
	return { key, text };
}
await test("Provider strip, single cursor, competing rules, tab return", () => {
	const h = screen();
	assert.match(h.text("5.3-list"), /‹ anthropic 2\/4 ›/);
	h.key("k");
	assert.match(h.text(), /▶ − \*-preview/);
	h.key("j", "j", "j");
	const s = h.text("5.3-selected-conflict");
	assert.match(s, /is OFF.*− \*-preview.*also matches \+ claude-opus-/);
	assert.match(s, /space turns it on by hand/);
	h.key("2", "1");
	assert.equal(h.text(), s);
	h.key("l", "l");
	assert.match(h.text(), /in group corp-a/);
	assert.deepEqual(
		modelRows(h.text().split("\n")).map((r) => r.id),
		["glm-4.7", "glm-5", "kimi-2", "qwen-3"],
	);
});
await test("Unserved pin is removable, never counted or registered", async () => {
	const f = fixture();
	f.cfg.customProviders["corp-a"]!.models.push({ id: "absent" });
	const h = screen(f);
	h.key("l");
	const s = h.text("5.3-not-on-proxy");
	assert.match(s, /‹ corp-a 1\/4 ›/);
	assert.match(s, /▶ ✕ absent +not on proxy/);
	assert.match(s, /space removes it/);
	assert.match(s, /5 models/);
	const ids: string[] = [];
	await applyAll(
		{
			registerProvider(_: string, p: { models: { id: string }[] }) {
				ids.push(...p.models.map((m) => m.id));
			},
			unregisterProvider() {},
		} as unknown as ExtensionAPI,
		f.cfg,
		f.discovery,
	);
	assert.ok(!ids.includes("absent"));
	assert.equal(ids.length, 5);
	h.key(" ");
	assert.doesNotMatch(h.text(), /✕ absent/);
});
await test("Unsupported API warns at provider and row; refusal keeps owner and clean draft", () => {
	const f = fixture();
	f.cfg.customProviders["very-long-" + "group-".repeat(12)] = {
		api: "google-generative-ai" as never,
		models: [],
	};
	const before = structuredClone(f.cfg);
	const h = screen(f);
	h.key("l", "l", "l", " ");
	const s = h.text("5.3-unsupported-api");
	assert.match(s, /⚠.*0\/4/);
	assert.match(s, /unsupported API · nothing here can be registered/);
	assert.match(s, /○ glm-4.7 +unsupported API/);
	assert.deepEqual(f.cfg, before);
});
await test("Unnameable flip refuses without dirtying the draft", () => {
	const f = fixture();
	f.discovery.customPool = [pool("glm*literal")];
	f.cfg.customProviders = {
		alpha: { api: "openai-completions", models: [], include: ["*"] },
	};
	const h = screen(f);
	h.key("l", " ");
	assert.match(h.text("5.3-refused-flip"), /no pattern can name this id/);
	assert.doesNotMatch(h.text(), /unsaved/);
});
await test("Alias fallback and retained sessions, even with an implicit provider", () => {
	const f = fixture();
	f.cfg.builtinProviders = {};
	f.discovery.builtinProviders[0]!.models = [
		"opus-1",
		"opus-2",
		"opus-3",
		"opus-4",
	].map(entry);
	f.cfg.aliases = [
		{ name: "latest/opus", provider: "anthropic", pattern: "opus-*" },
	];
	rememberBindings(f.discovery, f.cfg, [
		{ provider: "anthropic", id: "opus-1", alias: "latest/opus" },
		{ provider: "anthropic", id: "opus-2" },
	]);
	const h = screen(f);
	assert.match(h.text("5.3-selected-kept"), /was latest\/opus/);
	assert.match(h.text(), /resume/);
	h.key(" ");
	assert.match(h.text(), /○ opus-1/);
	assert.deepEqual(f.cfg.builtinProviders.anthropic?.exclude, ["opus-1"]);
	assert.match(h.text(), /● opus-2 +kept/);
	h.key("/", "opus-4", "\r");
	assert.match(h.text("5.3-selected-alias"), /latest\/opus.*opus-3/);
	h.key(" ", "/", "\x1b");
	assert.match(h.text(), /● opus-3 +alias latest\/opus/);
	assert.match(h.text(), /○ opus-4/);
});
await test("Start here, range, filter by display name, on-only and empty catalogue", async () => {
	const f = fixture();
	f.cfg.customProviders = {};
	f.cfg.builtinProviders = {};
	f.discovery.builtinProviders[0]!.models = Array.from(
		{ length: 30 },
		(_, i) => ({
			...entry(`model-${i.toString().padStart(2, "0")}`),
			name: `display ${i.toString().padStart(2, "0")}`,
		}),
	);
	const t = view(f);
	assert.match(t.lines().join("\n"), /Start here/);
	await t.key("f");
	assert.match(t.lines(80, 14).join("\n"), /of 30 ↕/);
	await t.key("/", "display 25", "\r");
	assert.deepEqual(
		modelRows(t.lines()).map((r) => r.id),
		["model-25"],
	);
	await t.key(" ");
	assert.doesNotMatch(t.lines().join("\n"), /Start here/);
	await t.key("/", "\x1b", "o");
	assert.deepEqual(
		modelRows(t.lines()).map((r) => r.id),
		["model-25"],
	);
	await t.key("/", "zzz", "\r");
	assert.match(t.lines().join("\n"), /no models match "zzz"/);
	await t.key("/", "\x1b", "o");
	f.discovery.builtinProviders = [];
	t.v.rebuild();
	assert.match(t.lines().join("\n"), /not on proxy/);
});
await test("Long id and incompatible pool entry stay readable at 80 and 120", async () => {
	const f = fixture();
	const id = "claude-opus-" + "x".repeat(28);
	f.discovery.customPool = [{ ...pool(id), api: "anthropic-messages" }];
	f.cfg.customProviders = {
		["long-".repeat(12)]: { api: "openai-completions", models: [] },
	};
	const t = view(f);
	await t.key("l");
	for (const width of [78, 118]) {
		const lines = t.lines(width);
		assert.ok(lines.every((l) => visibleWidth(l) === width));
		assert.match(lines.join("\n"), new RegExp(id + " +⚠ API mismatch"));
	}
});
await test("Every served selection explains Space; a flip stays on the same named row", () => {
	const h = screen();
	assert.match(
		h.text("5.3-selected-pin"),
		/by hand[ \S]*\n│ space turns it off/,
	);
	h.key("j");
	assert.match(
		h.text("5.3-selected-include"),
		/space turns it off: adds − claude-opus-5-6/,
	);
	h.key(" ");
	assert.match(h.text(), /▶ ○ claude-opus-5-6/);
	assert.match(h.text(), /removes the exact exclusion/);
	h.key("j", "j");
	assert.match(h.text("5.3-selected-off"), /nothing turns it on/);
	h.key("l", "l");
	assert.match(
		h.text("5.3-selected-other-group"),
		/space moves it here from corp-a/,
	);
});
await test("Kept opt-out is draft-only; discarding preserves the resume model", () => {
	const f = fixture();
	f.cfg.aliases = [];
	f.discovery.builtinProviders[0]!.models = [entry("old")];
	f.cfg.builtinProviders = {};
	rememberBindings(f.discovery, f.cfg, [{ provider: "anthropic", id: "old" }]);
	const base = structuredClone(f.cfg);
	const h = screen(f);
	assert.match(h.text("5.3-selected-legacy"), /0.5.0 registry/);
	h.key(" ", "q", "d");
	assert.match(screen({ ...f, cfg: base }).text(), /● old +kept/);
});
await test("Preview agrees with registration for every provider", async () => {
	const f = fixture();
	f.discovery.builtinProviders.push({
		name: "openai",
		api: "openai-responses",
		models: ["gpt-6", "gpt-6-mini", "gpt-6-preview"].map(entry),
	});
	f.cfg.builtinProviders.openai = {
		enabled: true,
		models: ["gpt-6-preview"],
		include: ["gpt-*"],
		exclude: ["*-preview", "gpt-6-mini"],
	};
	const t = view(f);
	// Flip a couple of rows first so the draft is not just the fixture.
	await t.key("j", "j", "j", " ");
	const shown = new Map<string, string[]>();

	for (let i = 0; i < 4; i++) {
		const lines = t.lines(120, 40);
		const name = /‹ (\S+) \d+\//.exec(lines.join("\n"))![1]!;
		shown.set(
			name,
			modelRows(lines)
				.filter((r) => r.on)
				.map((r) => r.id)
				.sort(),
		);
		await t.key("l");
	}
	const registered = new Map<string, string[]>();
	await applyAll(
		{
			registerProvider(name: string, c: { models?: Array<{ id: string }> }) {
				registered.set(name, (c.models ?? []).map((m) => m.id).sort());
			},
			unregisterProvider() {},
		} as unknown as ExtensionAPI,
		f.cfg,
		f.discovery,
	);
	for (const [name, ids] of shown)
		assert.deepEqual(registered.get(name) ?? [], ids, name);
	assert.deepEqual([...shown.keys()].sort(), [
		"anthropic",
		"corp-a",
		"corp-b",
		"openai",
	]);
	assert.equal(fetchCalls, 0);
});

function solFixture() {
	const f = fixture();
	f.cfg.proxy = {
		endpoint: "http://proxy.test/v1",
		apiKey: "test",
		providerPrefix: "proxy",
	};
	f.cfg.customProviders = {};
	f.discovery.builtinProviders = [
		{
			name: "openai",
			api: "openai-responses",
			models: [
				"gpt-6.2-sol",
				"gpt-6-sol",
				"gpt-5.6-sol",
				"gpt-6.1-sol",
				"gpt-6.1-terra",
			].map(entry),
		},
	];
	f.cfg.builtinProviders = {
		openai: { enabled: true, models: ["gpt-5.6-sol"] },
	};
	return f;
}
const UP = "\x1b[A",
	DOWN = "\x1b[B",
	RIGHT = "\x1b[C",
	ESC = "\x1b";
await test("New family rule: live ordered net effect, stage, edit kind, save", async () => {
	const f = solFixture();
	const h = screen(f);
	const calls = fetchCalls;
	h.key("/", "gpt-6.1-sol", "\r", "n");
	const s = h.text("5.4-new-include");
	assert.match(s, /New rule for openai/);
	assert.match(s, /Kind.*‹ \+ include ›/);
	assert.match(s, /Pattern +gpt-\*-sol█.*gpt-6.1-sol/);
	assert.match(s, /Effect +4 match · 3 turn on · 1 already on/);
	const rows = modelRows(s.split("\n"));
	assert.equal(rows.length, 4);
	assert.deepEqual(
		rows.map((r) => r.reason),
		["turns on", "turns on", "turns on", "already on · by hand"],
	);
	assert.match(s, /1 other model does not match/);
	assert.match(s, /enter add rule.*↑↓ field.*←→ kind.*esc cancel/);
	assert.doesNotMatch(s, /unsaved|q close/);
	h.key("\r");
	assert.match(h.text(), /▶ \+ gpt-\*-sol +4 match · turns on 3/);
	assert.match(h.text(), /on save: \+3 models/);
	h.key("e", UP, RIGHT, DOWN);
	const edit = h.text("5.4-edit-rule");
	assert.match(edit, /Edit rule for openai/);
	assert.match(edit, /‹ − exclude ›/);
	assert.match(edit, /4 match · 3 turn off · 1 stays on/);
	assert.deepEqual(f.cfg.builtinProviders.openai!.include, ["gpt-*-sol"]);
	h.key(ESC);
	assert.match(h.text(), /▶ \+ gpt-\*-sol/);
	h.key("n", UP, RIGHT, DOWN, "gpt-6*");
	assert.match(
		h.text("5.4-new-exclude"),
		/4 match · 3 turn off · 1 already off/,
	);
	h.key("\r");
	const both = h.text();
	assert.match(both, /gpt-\*-sol +4 match · turns on 0/);
	assert.match(both, /▶ − gpt-6\* +4 match · keeps off 3/);
	h.key("d");
	assert.match(h.text(), /gpt-\*-sol +4 match · turns on 3/);
	assert.equal(fetchCalls, calls);
	h.key("s");
	await new Promise((r) => setImmediate(r));
	assert.deepEqual(loadConfig().builtinProviders.openai!.include, [
		"gpt-*-sol",
	]);
	assert.match(h.text(), /✓ saved/);
});
await test("Empty, future, duplicate, exact and overlong text are diagnosed while typing", async () => {
	const f = solFixture();
	const t = view(f);
	const text = (w = 80) => t.lines(w, 14).join("\n");
	const calls = fetchCalls;
	await t.key("i", "\r");
	assert.match(text(), /Pattern.*\* = any text/);
	assert.match(text(), /nothing yet/);
	assert.equal(t.v.inputActive?.(), true);
	await t.key("future-*");
	assert.match(text(), /matches nothing today.*future models/);
	await t.key("\r", "n", "future-*");
	assert.match(text(), /already exists for openai/);
	await t.key("\r");
	assert.equal(t.v.inputActive?.(), true);
	assert.equal(t.changes(), 1);
	await t.key(ESC, "n", "gpt-6.1-sol");
	assert.match(text(), /1 match · 1 turns on.*exactly this one model/);
	await t.key("x".repeat(130), "\r");
	assert.match(text(), /128/);
	for (const w of [58, 78, 118])
		assert.ok(t.lines(w, 14).every((l) => visibleWidth(l) === w));
	await t.key(ESC);
	assert.equal(t.changes(), 1);
	assert.equal(fetchCalls, calls);
});
await test("At 80×24 a nonversioned row opens an empty labelled form; literals update Effect immediately", () => {
	const f = solFixture();
	f.cfg.builtinProviders = {};
	f.discovery.builtinProviders[0]!.models = [
		entry("aurora"),
		entry("aurora-preview"),
	];
	const h = screen(f);
	assert.match(h.text("5.3-onboarding"), /Start here/);
	h.key("n");
	assert.match(h.text("5.4-empty"), /Effect +nothing yet/);
	h.key("aurora");
	assert.match(
		h.text("5.4-exact"),
		/1 match · 1 turns on.*exactly this one model/,
	);
	h.key("-");
	assert.match(h.text("5.4-future"), /matches nothing today/);
	h.key("*");
	assert.match(h.text(), /1 match · 1 turns on/);
	h.key("\r", "n", "aurora-*");
	assert.match(h.text("5.4-duplicate"), /already exists/);
	h.key("a".repeat(129));
	assert.match(h.text("5.4-overlong"), /128/);
	h.key(ESC);
	assert.match(h.text(), /▶ \+ aurora-\*/);
});
await test("Repeated catalogue ids count once in the form, provider strip and staged rule", async () => {
	const f = solFixture();
	f.cfg.builtinProviders = {};
	f.discovery.builtinProviders[0]!.models = [entry("z-1"), entry("z-1")];
	const t = view(f);
	assert.match(t.lines().join("\n"), /openai 0\/1/);
	await t.key("n");
	assert.match(t.lines().join("\n"), /1 match · 1 turns on/);
	await t.key("\r");
	assert.match(t.lines().join("\n"), /z-\* +1 match · turns on 1/);
});
await test("A catalogue refresh must not redirect an open rule form to a different provider", async () => {
	const f = solFixture(),
		t = view(f);
	await t.key("n");
	f.discovery.builtinProviders.unshift({
		name: "anthropic",
		api: "anthropic-messages",
		models: [entry("other")],
	});
	t.v.rebuild();
	assert.match(t.lines().join("\n"), /New rule for openai/);
	await t.key("\r");
	assert.deepEqual(f.cfg.builtinProviders.openai!.include, ["gpt-*-sol"]);
	assert.equal(f.cfg.builtinProviders.anthropic, undefined);
});
await test("Editing kind is atomic; an existing opposite-kind rule is not overwritten", async () => {
	const f = solFixture();
	f.cfg.builtinProviders.openai!.include = ["gpt-6*"];
	f.cfg.builtinProviders.openai!.exclude = ["gpt-6*"];
	const t = view(f);
	await t.key("k", "k", "\r", UP, RIGHT, "\r");
	assert.match(t.lines().join("\n"), /already exists/);
	assert.equal(t.changes(), 0);
	await t.key(DOWN, "-sol", "\r");
	assert.deepEqual(f.cfg.builtinProviders.openai!.include, []);
	assert.deepEqual(f.cfg.builtinProviders.openai!.exclude, [
		"gpt-6*",
		"gpt-6*-sol",
	]);
	assert.match(t.lines().join("\n"), /▶ − gpt-6\*-sol/);
});
await test("Include enables a previously disabled provider and editing reports changed nonmatches", async () => {
	const f = solFixture();
	f.cfg.builtinProviders.openai = { enabled: false, models: [] };
	const t = view(f);
	await t.key("i", "gpt-6*", "\r");
	assert.equal(f.cfg.builtinProviders.openai.enabled, true);
	await t.key("e", "-sol");
	const text = t.lines(80, 30).join("\n");
	assert.match(text, /gpt-6.1-terra +turns off/);
	assert.doesNotMatch(text, /gpt-6.1-terra +already off/);
	await t.key(ESC);
	assert.deepEqual(f.cfg.builtinProviders.openai.include, ["gpt-6*"]);
});

// ---- 5.4 existing flows inside the new view --------------------------------

await test("N creates and selects a custom group", async () => {
	const t = view(fixture(), ["corp-new"]);
	await t.key("N");
	assert.equal(t.asked.length, 1, "name prompt shown once");
	assert.deepEqual(t.f.cfg.customProviders["corp-new"], {
		api: "openai-completions",
		models: [],
	});
	assert.equal(t.changes(), 1);
	const lines = t.lines();
	assert.match(lines.join("\n"), /‹ corp-new/);
	assert.match(lines.join("\n"), /corp-new 0\/4/);
	// The new group is selected with the model list focused: flip pins there.
	await t.key(" ");
	assert.equal(t.f.cfg.customProviders["corp-new"]!.models.length, 1);
});

await test("Cancelled or existing group name changes nothing", async () => {
	const t = view(fixture(), [null, "corp-a"]);
	const draft = JSON.stringify(t.f.cfg);
	await t.key("N", "N");
	assert.equal(t.asked.length, 2);
	assert.equal(JSON.stringify(t.f.cfg), draft);
	assert.equal(t.changes(), 0);
});

await test("Delete a custom group only after confirmation", async () => {
	const t = view(fixture(), [false, true]);
	await t.key("l"); // corp-a
	await t.key("D");
	assert.ok(t.f.cfg.customProviders["corp-a"], "declined keeps the group");
	assert.equal(t.changes(), 0);
	await t.key("D");
	assert.equal(t.f.cfg.customProviders["corp-a"], undefined);
	assert.ok(t.f.cfg.customProviders["corp-b"]);
	assert.equal(t.changes(), 1);
	assert.equal(t.asked.length, 2);
	// A built-in provider is never offered for removal.
	await t.key("h", "D");
	assert.equal(t.asked.length, 2);
	assert.ok(t.f.cfg.builtinProviders.anthropic);
});

await test("switching to Settings keeps pending model rules", () => {
	const f = fixture();
	const h = buildHub({
		...f,
		ctx: makeCtx().ctx,
		pi: {} as ExtensionAPI,
		tui: { rows: 24, requestRender() {} },
		theme,
		done() {},
	});
	for (const k of ["i", "gpt-*", "\r", "3"]) h.handleInput(k);
	assert.match(plain(h.render(80)[1]!), /\[3 Settings\]/);
	assert.match(plain(h.render(80)[0]!), /1 unsaved/);
	assert.deepEqual(f.cfg.builtinProviders.anthropic!.include, [
		"claude-opus-*",
		"gpt-*",
	]);
});
done("models-view");
