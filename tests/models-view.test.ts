// Models tab: providers | rules | models rendered from the resolver, at 80 and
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

// ---- 5.3 the inline pattern input and its live preview ---------------------

const typeText = async (t: ReturnType<typeof view>, text: string) => {
	for (const ch of text) await t.key(ch);
};
const inputLine = (lines: string[]) => lines.find((l) => l.includes("█")) ?? "";

await test("Preview narrows as the user types", async () => {
	const f = fixture();
	f.discovery.builtinProviders[0]!.models = [
		"claude-haiku-5-5",
		"claude-opus-5-4",
		"claude-opus-5-6",
		"claude-opus-5-7",
		"claude-sonnet-5-5",
	].map(entry);
	f.cfg.builtinProviders.anthropic = {
		enabled: true,
		models: ["claude-haiku-5-5"],
	};
	const t = view(f);
	const before = fetchCalls;
	await t.key("i");
	assert.equal(t.v.inputActive?.(), true);
	assert.deepEqual(
		t.v.hints().map((h) => h.label),
		["commit", "cancel"],
	);
	await typeText(t, "claude-o");
	assert.match(inputLine(t.lines()), /\+ claude-o█ +0 match/);
	assert.ok(modelRows(t.lines()).every((r) => r.reason !== "newly on"));
	await typeText(t, "pus-*");
	const lines = t.lines();
	assert.match(inputLine(lines), /\+ claude-opus-\*█ +3 match/);
	assert.deepEqual(
		modelRows(lines)
			.filter((r) => r.reason === "newly on")
			.map((r) => r.id),
		["claude-opus-5-4", "claude-opus-5-6", "claude-opus-5-7"],
	);
	assert.equal(fetchCalls, before, "typing never fetches");
	assert.equal(t.changes(), 0, "typing never changes the draft");
	assert.equal(f.cfg.builtinProviders.anthropic!.include, undefined);
	await t.key("\r");
	const after = t.lines().join("\n");
	assert.match(after, /\+ claude-opus-\* +3 match/);
	assert.deepEqual(f.cfg.builtinProviders.anthropic!.include, [
		"claude-opus-*",
	]);
	assert.equal(f.cfg.builtinProviders.anthropic!.enabled, true);
	assert.equal(t.changes(), 1);
	assert.equal(t.v.inputActive?.(), false);
	assert.equal(fetchCalls, before);
});

await test("Preview marks every match: newly on, already on, stays off", async () => {
	const f = fixture();
	f.discovery.builtinProviders[0]!.models = [
		"alpha-one",
		"alpha-preview",
		"alpha-two",
		"zeta",
	].map(entry);
	f.cfg.builtinProviders.anthropic = {
		enabled: true,
		models: ["alpha-one"],
		exclude: ["*-preview"],
	};
	const t = view(f);
	await t.key("i");
	await typeText(t, "alpha-*");
	const lines = t.lines();
	assert.match(inputLine(lines), /\+ alpha-\*█ +3 match/);
	const rows = new Map(
		modelRows(lines).map((r) => [r.id, `${r.on ? "on" : "off"} ${r.reason}`]),
	);
	assert.equal(rows.get("alpha-two"), "on newly on");
	assert.equal(rows.get("alpha-one"), "on already on");
	assert.equal(rows.get("alpha-preview"), "off stays off");
	assert.equal(rows.get("zeta"), "off ", "a non-match is not marked");
	assert.equal(t.changes(), 0);
});

await test("Preview of an exclude pattern", async () => {
	const f = fixture();
	f.cfg.builtinProviders.anthropic!.exclude = [];
	const t = view(f);
	assert.equal(
		modelRows(t.lines()).find((r) => r.id === "claude-opus-5-7-preview")!
			.reason,
		"+ claude-opus-*",
	);
	await t.key("x");
	await typeText(t, "*-preview");
	const lines = t.lines();
	assert.match(inputLine(lines), /− \*-preview█ +1 match/);
	const marked = modelRows(lines).filter((r) => r.reason === "turning off");
	assert.deepEqual(
		marked.map((r) => `${r.id} ${r.on}`),
		["claude-opus-5-7-preview false"],
	);
	assert.deepEqual(f.cfg.builtinProviders.anthropic!.exclude, []);
});

await test("Cancel restores the list and leaves the draft unchanged", async () => {
	const f = fixture();
	const t = view(f);
	const draft = JSON.stringify(f.cfg);
	const before = t.lines();
	await t.key("i");
	await typeText(t, "claude-*");
	assert.notDeepEqual(t.lines(), before);
	await t.key("\x1b");
	assert.equal(JSON.stringify(f.cfg), draft);
	assert.equal(t.changes(), 0);
	// Focus moved to the rules panel; the model list itself is as before.
	assert.deepEqual(modelRows(t.lines()), modelRows(before));
});

await test("Edit a rule in place; an over-long pattern keeps the input open", async () => {
	const t = view();
	await t.key("k", "k", "\r"); // rules panel, edit `+ claude-opus-*`
	assert.match(inputLine(t.lines()), /\+ claude-opus-\*█ +2 match/);
	await t.key("\x7f", "\x7f");
	await typeText(t, "*");
	assert.match(inputLine(t.lines()), /\+ claude-opus\*█ +2 match/);
	await typeText(t, "x".repeat(130));
	await t.key("\r");
	assert.equal(t.v.inputActive?.(), true);
	assert.match(inputLine(t.lines()), /128/);
	for (const w of [58, 80, 120])
		assert.ok(
			t.lines(w).every((l) => visibleWidth(l) === w),
			`input at ${w}`,
		);
	assert.deepEqual(t.f.cfg.builtinProviders.anthropic!.include, [
		"claude-opus-*",
	]);
	await t.key("\x1b", "d"); // delete the focused rule
	assert.deepEqual(t.f.cfg.builtinProviders.anthropic!.include, []);
	assert.equal(t.changes(), 1);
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
	for (const k of ["i", "gpt-*", "\r", "4"]) h.handleInput(k);
	assert.match(plain(h.render(80)[1]!), /\[4 Settings\]/);
	assert.match(plain(h.render(80)[0]!), /1 unsaved/);
	assert.deepEqual(f.cfg.builtinProviders.anthropic!.include, [
		"claude-opus-*",
		"gpt-*",
	]);
});
done("models-view");
