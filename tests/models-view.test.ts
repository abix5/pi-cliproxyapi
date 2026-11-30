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
import { renderModelRow } from "../src/ui-picker/rows.ts";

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
		"corp-b": { api: "openai-completions", models: [], include: ["glm-*", "qwen-*"] },
	};
	const discovery: Discovery = {
		source: "well-known",
		upstreamVersion: null,
		upstreamTotal: 8,
		serverDiscoveryExcludes: [],
		builtinProviders: [
			{ name: "anthropic", api: "anthropic-messages", models: ANTHROPIC.map(entry) },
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
	const out: Array<{ id: string; on: boolean; reason: string; cursor: boolean }> = [];
	for (const l of lines) {
		const m = /│([▶▸ ]) ([●○]) (\S+)(?: ⚠)?\s*(.*?)\s*│?$/.exec(l);
		if (m) out.push({ cursor: m[1] !== " ", on: m[2] === "●", id: m[3]!, reason: m[4]! });
	}
	return out;
}

await test("Mixed states at 80 and 120 columns", () => {
	const t = view();
	for (const w of [80, 120]) {
		const lines = t.lines(w);
		assert.ok(lines.every((l) => visibleWidth(l) === w), `width ${w}`);
		const text = lines.join("\n");
		assert.match(text, /2 on · 2 off/);
		assert.deepEqual(
			modelRows(lines).map((r) => `${r.id} ${r.on ? "on" : "off"} ${r.reason}`),
			[
				"claude-haiku-5-5 on pinned",
				"claude-opus-5-6 on + claude-opus-*",
				"claude-opus-5-7-preview off − *-preview",
				"claude-sonnet-5-5 off ",
			],
		);
		assert.match(text, /B anthropic +2/);
		assert.match(text, /\+ claude-opus-\* +2 match/);
		assert.match(text, /− \*-preview +1 match/);
	}
	// Wider widths give the extra room to the model list.
	const at80 = t.lines(80)[0]!.indexOf("│");
	const at120 = t.lines(120)[0]!.indexOf("│");
	assert.equal(at80, at120);
});

await test("Provider counts include pattern matches; nothing selected is 0", () => {
	const f = fixture();
	f.cfg.builtinProviders.anthropic!.exclude = [];
	f.discovery.builtinProviders.push({
		name: "openai",
		api: "openai-responses",
		models: [entry("gpt-6")],
	});
	const text = view(f).lines().join("\n");
	assert.match(text, /B anthropic +3/);
	assert.match(text, /B openai +0/);
	assert.match(text, /C corp-a +1/);
	assert.match(text, /C corp-b +2/);
	assert.match(text, /＋ new group…/);
});

await test("Unsupported API: ⚠ on the provider row and `unsupported API` on its model rows at 80 columns", async () => {
	// Owner decision 2026-11-30 (Sol #4): visible in the hub, not only in the apply report.
	const f = fixture();
	f.cfg.builtinProviders.anthropic!.apiOverride = "google-generative-ai" as never;
	f.cfg.customProviders["corp-gemini-experimental-group"] = {
		api: "google-generative-ai" as never,
		models: [{ id: "glm-5" }],
		include: ["*"],
	};
	const t = view(f);
	const lines = t.lines();
	for (const l of lines) assert.equal(visibleWidth(l), 80, l);
	const left = lines.map((l) => l.split("│")[0] ?? "");
	const providerLine = (name: string) => left.find((l) => / [BC] /.test(l) && l.includes(name.slice(0, 12))) ?? "";
	assert.match(providerLine("anthropic"), /B anthropic +⚠ +0/);
	assert.match(providerLine("corp-gemini-experimental-group"), /C corp-gemini.*⚠ +0/);
	assert.doesNotMatch(providerLine("corp-a"), /⚠/);
	const anthropicRows = modelRows(lines);
	assert.equal(anthropicRows.length, ANTHROPIC.length);
	for (const r of anthropicRows) assert.equal(`${r.on ? "on" : "off"} ${r.reason}`, "off unsupported API", r.id);

	const steps = left.indexOf(providerLine("corp-gemini")) - left.indexOf(providerLine("anthropic"));
	for (let i = 0; i < steps; i++) await t.key("j");
	const groupRows = modelRows(t.lines());
	assert.ok(groupRows.length > 0);
	for (const r of groupRows) assert.equal(`${r.on ? "on" : "off"} ${r.reason}`, "off unsupported API", r.id);
});

await test("Model owned by another group; pool rows grouped by owner", async () => {
	const t = view();
	await t.key("j", "j"); // anthropic → corp-a → corp-b
	const lines = t.lines();
	const rows = modelRows(lines);
	const glm = rows.find((r) => r.id === "glm-4.7")!;
	assert.equal(`${glm.on ? "on" : "off"} ${glm.reason}`, "off in corp-a");
	assert.deepEqual(
		rows.map((r) => r.id),
		["qwen-3", "kimi-2", "glm-4.7", "glm-5"],
	);
	const text = lines.join("\n");
	assert.ok(text.indexOf("alibaba") < text.indexOf("moonshot"));
	assert.ok(text.indexOf("moonshot") < text.indexOf("zhipu"));
});

await test("80 columns: focused row shows full id and reason inside the hub", async () => {
	const f = fixture();
	const hub = buildHub({
		...f,
		ctx: makeCtx().ctx,
		pi: {} as ExtensionAPI,
		tui: { rows: 24, requestRender() {} },
		theme,
		done() {},
	});
	for (const k of ["\t", "\t", "j", "j"]) hub.handleInput(k);
	await new Promise((r) => setImmediate(r));
	const lines = hub.render(80).map(plain);
	assert.ok(lines.every((l) => visibleWidth(l) === 80));
	const focused = modelRows(lines).find((r) => r.cursor)!;
	assert.equal(focused.id, "claude-opus-5-7-preview");
	assert.equal(focused.reason, "− *-preview");
	// The footer of the unsaved draft still carries save, keys and close.
	hub.handleInput(" ");
	await new Promise((r) => setImmediate(r));
	assert.match(plain(hub.render(80).at(-1)!), /␣ flip.*s save.*\? keys.*q close/);
});

await test("80 columns with a long group slug: a 40-cell id keeps its reason, with and without ⚠", async () => {
	const f = fixture();
	const id = `claude-opus-${"x".repeat(28)}`;
	assert.equal(id.length, 40);
	f.discovery.builtinProviders[0]!.models.unshift(entry(id));
	f.cfg.builtinProviders.anthropic!.models.unshift(id);
	f.cfg.customProviders["corp-with-a-very-long-slug-name"] = { api: "openai-completions", models: [] };
	const t = view(f);
	await t.key("\t", "\t");
	const lines = t.lines(78); // the Models body of an 80-column hub
	assert.ok(lines.every((l) => visibleWidth(l) === 78));
	const focused = modelRows(lines).find((r) => r.cursor)!;
	assert.equal(focused.id, id);
	assert.match(focused.reason, /^p.*/, `reason kept: ${JSON.stringify(focused.reason)}`);
	// The same model-pane width with the API-mismatch warning still fits the id.
	const pane = lines.find((l) => l.includes(id))!;
	const paneW = 78 - visibleWidth(pane.slice(0, pane.indexOf("│"))) - 1;
	const warned = plain(
		renderModelRow({ id, on: true, reason: "pinned" }, { warn: true }, { theme, width: paneW, isCursor: true, isFocused: true }),
	);
	assert.ok(warned.includes(id), warned);
	assert.match(warned, /⚠ +p/, warned);
});

await test("Long reason is cut before a 36-character id", async () => {
	const f = fixture();
	const id = "claude-opus-5-6-extended-thinking-xl";
	assert.equal(id.length, 36);
	f.discovery.builtinProviders[0]!.models.push(entry(id));
	f.cfg.builtinProviders.anthropic!.include = ["claude-opus-5-6-extended-thinking-*"];
	const t = view(f);
	await t.key("\t", "\t");
	for (let i = 0; i < 4; i++) await t.key("j");
	const lines = t.lines(78);
	assert.ok(lines.every((l) => visibleWidth(l) === 78));
	const focused = modelRows(lines).find((r) => r.cursor)!;
	assert.equal(focused.id, id);
	assert.match(focused.reason, /^\+ claude-.*…$/);
});

await test("Text filter keeps the whole-provider counts", async () => {
	const t = view();
	await t.key("/", "o", "p", "u", "s");
	const lines = t.lines();
	assert.deepEqual(
		modelRows(lines).map((r) => r.id),
		["claude-opus-5-6", "claude-opus-5-7-preview"],
	);
	assert.match(lines.join("\n"), /2 on · 2 off/);
	await t.key("\r");
	assert.equal(t.changes(), 0, "narrowing never changes the draft");
});

await test("On only shows the 4 rows that are on out of 34", async () => {
	const f = fixture();
	const ids = Array.from({ length: 34 }, (_, i) => `m-${String(i).padStart(2, "0")}`);
	f.discovery.builtinProviders[0]!.models = ids.map(entry);
	f.cfg.builtinProviders.anthropic = {
		enabled: true,
		models: ["m-03"],
		include: ["m-1*"],
		exclude: ["m-11", "m-12", "m-13", "m-14", "m-15", "m-16", "m-17"],
	};
	const t = view(f);
	await t.key("o");
	const lines = t.lines(80, 30);
	assert.match(lines.join("\n"), /4 on · 30 off/);
	assert.deepEqual(
		modelRows(lines).map((r) => r.id),
		["m-03", "m-10", "m-18", "m-19"],
	);
	assert.match(lines.join("\n"), /on only/);
	assert.equal(t.changes(), 0);
});

await test("Filter without matches names the filter", async () => {
	const t = view();
	await t.key("/", "z", "z", "z", "\r");
	assert.match(t.lines().join("\n"), /no models match "zzz"/);
});

await test("Empty catalogue: provider panel names the refresh key", () => {
	const f = fixture();
	f.discovery.builtinProviders = [];
	f.discovery.customPool = [];
	const lines = view(f).lines();
	assert.ok(lines.every((l) => visibleWidth(l) === 80));
	const leftPanel = lines.map((l) => l.slice(0, l.indexOf("│"))).join("\n");
	assert.match(leftPanel, /no models · r refresh/);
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
	await t.key("\t", "\t", "j", "j", "j", " ");
	const shown = new Map<string, string[]>();
	await t.key("h", "h");
	for (let i = 0; i < 4; i++) {
		const lines = t.lines(120, 40);
		const name = /[▶▸] [BC] (\S+)/.exec(lines.join("\n"))![1]!;
		shown.set(name, modelRows(lines).filter((r) => r.on).map((r) => r.id).sort());
		await t.key("j");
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
	assert.deepEqual([...shown.keys()].sort(), ["anthropic", "corp-a", "corp-b", "openai"]);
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
	f.cfg.builtinProviders.anthropic = { enabled: true, models: ["claude-haiku-5-5"] };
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
		modelRows(lines).filter((r) => r.reason === "newly on").map((r) => r.id),
		["claude-opus-5-4", "claude-opus-5-6", "claude-opus-5-7"],
	);
	assert.equal(fetchCalls, before, "typing never fetches");
	assert.equal(t.changes(), 0, "typing never changes the draft");
	assert.equal(f.cfg.builtinProviders.anthropic!.include, undefined);
	await t.key("\r");
	const after = t.lines().join("\n");
	assert.match(after, /\+ claude-opus-\* +3 match/);
	assert.deepEqual(f.cfg.builtinProviders.anthropic!.include, ["claude-opus-*"]);
	assert.equal(f.cfg.builtinProviders.anthropic!.enabled, true);
	assert.equal(t.changes(), 1);
	assert.equal(t.v.inputActive?.(), false);
	assert.equal(fetchCalls, before);
});

await test("Preview marks every match: newly on, already on, stays off", async () => {
	const f = fixture();
	f.discovery.builtinProviders[0]!.models = ["alpha-one", "alpha-preview", "alpha-two", "zeta"].map(entry);
	f.cfg.builtinProviders.anthropic = { enabled: true, models: ["alpha-one"], exclude: ["*-preview"] };
	const t = view(f);
	await t.key("i");
	await typeText(t, "alpha-*");
	const lines = t.lines();
	assert.match(inputLine(lines), /\+ alpha-\*█ +3 match/);
	const rows = new Map(modelRows(lines).map((r) => [r.id, `${r.on ? "on" : "off"} ${r.reason}`]));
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
		modelRows(t.lines()).find((r) => r.id === "claude-opus-5-7-preview")!.reason,
		"+ claude-opus-*",
	);
	await t.key("x");
	await typeText(t, "*-preview");
	const lines = t.lines();
	assert.match(inputLine(lines), /− \*-preview█ +1 match/);
	const marked = modelRows(lines).filter((r) => r.reason === "turning off");
	assert.deepEqual(marked.map((r) => `${r.id} ${r.on}`), ["claude-opus-5-7-preview false"]);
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
	await t.key("\t", "\r"); // rules panel, edit `+ claude-opus-*`
	assert.match(inputLine(t.lines()), /\+ claude-opus-\*█ +2 match/);
	await t.key("\x7f", "\x7f");
	await typeText(t, "*");
	assert.match(inputLine(t.lines()), /\+ claude-opus\*█ +2 match/);
	await typeText(t, "x".repeat(130));
	await t.key("\r");
	assert.equal(t.v.inputActive?.(), true);
	assert.match(inputLine(t.lines()), /128/);
	for (const w of [58, 80, 120])
		assert.ok(t.lines(w).every((l) => visibleWidth(l) === w), `input at ${w}`);
	assert.deepEqual(t.f.cfg.builtinProviders.anthropic!.include, ["claude-opus-*"]);
	await t.key("\x1b", "d"); // delete the focused rule
	assert.deepEqual(t.f.cfg.builtinProviders.anthropic!.include, []);
	assert.equal(t.changes(), 1);
});

// ---- 5.4 existing flows inside the new view --------------------------------

await test("Create a custom group from the new-group row", async () => {
	const t = view(fixture(), ["corp-new"]);
	await t.key("j", "j", "j"); // anthropic, corp-a, corp-b → ＋ new group…
	assert.match(t.lines().join("\n"), /▶ ＋ new group…/);
	await t.key("\r");
	assert.equal(t.asked.length, 1, "name prompt shown once");
	assert.deepEqual(t.f.cfg.customProviders["corp-new"], {
		api: "openai-completions",
		models: [],
	});
	assert.equal(t.changes(), 1);
	const lines = t.lines();
	assert.match(lines.join("\n"), /rules · corp-new/);
	assert.match(lines.join("\n"), /C corp-new +0/);
	// The new group is selected with the model list focused: flip pins there.
	await t.key(" ");
	assert.equal(t.f.cfg.customProviders["corp-new"]!.models.length, 1);
});

await test("Cancelled or existing group name changes nothing", async () => {
	const t = view(fixture(), [null, "corp-a"]);
	const draft = JSON.stringify(t.f.cfg);
	await t.key("j", "j", "j", "\r", "\r");
	assert.equal(t.asked.length, 2);
	assert.equal(JSON.stringify(t.f.cfg), draft);
	assert.equal(t.changes(), 0);
});

await test("Delete a custom group only after confirmation", async () => {
	const t = view(fixture(), [false, true]);
	await t.key("j"); // corp-a
	await t.key("d");
	assert.ok(t.f.cfg.customProviders["corp-a"], "declined keeps the group");
	assert.equal(t.changes(), 0);
	await t.key("d");
	assert.equal(t.f.cfg.customProviders["corp-a"], undefined);
	assert.ok(t.f.cfg.customProviders["corp-b"]);
	assert.equal(t.changes(), 1);
	assert.equal(t.asked.length, 2);
	// A built-in provider is never offered for removal.
	await t.key("k", "d");
	assert.equal(t.asked.length, 2);
	assert.ok(t.f.cfg.builtinProviders.anthropic);
});

await test("Setup from the hub keeps the draft", async () => {
	const f = fixture();
	const { ctx, asked } = makeCtx([
		"http://proxy2.test/v1",
		"new-key",
		"corp",
	]);
	const hub = buildHub({
		...f,
		ctx,
		pi: { registerProvider() {}, unregisterProvider() {} } as unknown as ExtensionAPI,
		tui: { rows: 24, requestRender() {} },
		theme,
		done() {},
	});
	const settle = () => new Promise((r) => setTimeout(r, 10));
	for (const k of ["i", ..."gpt-*", "\r"]) hub.handleInput(k);
	hub.handleInput("\t");
	hub.handleInput(" "); // flip the pinned haiku off
	await settle();
	const draft = JSON.stringify({
		builtin: f.cfg.builtinProviders,
		custom: f.cfg.customProviders,
	});
	assert.deepEqual(f.cfg.builtinProviders.anthropic!.include, ["claude-opus-*", "gpt-*"]);
	assert.deepEqual(f.cfg.builtinProviders.anthropic!.models, []);
	hub.handleInput("e");
	await settle();
	assert.equal(asked.length, 3, "three setup steps");
	assert.equal(f.cfg.proxy.endpoint, "http://proxy2.test/v1");
	assert.equal(f.cfg.proxy.apiKey, "new-key");
	assert.equal(
		JSON.stringify({ builtin: f.cfg.builtinProviders, custom: f.cfg.customProviders }),
		draft,
	);
	// Still unsaved: the footer keeps the save hint.
	assert.match(plain(hub.render(80).at(-1)!), /s save/);
	assert.ok(hub.render(80).every((l) => visibleWidth(plain(l)) === 80));
});

done("models-view");
