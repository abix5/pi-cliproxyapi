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
import {
	CONFIG_PATH,
	loadConfig,
	saveConfig,
	type ProxyConfig,
} from "../src/config.ts";
import type { Discovery, DiscoveryCustomEntry } from "../src/fetch-models.ts";
import { buildHub } from "../src/ui-hub/hub.ts";
import { buildModelsView } from "../src/ui-hub/view-models.ts";
import { rememberBindings, previewBindings } from "../src/alias-history.ts";
import { readFileSync, writeFileSync } from "node:fs";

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
	cfg.proxy = {
		endpoint: "http://proxy.test/v1",
		apiKey: "test",
		providerPrefix: "proxy",
	};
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

function screen(f = fixture()) {
	const picker = new Map<string, string[]>();
	const h = buildHub({
		...f,
		ctx: makeCtx().ctx,
		pi: {
			registerProvider(name: string, opts: { models?: { id: string }[] }) {
				picker.set(name, opts.models?.map((m) => m.id) ?? []);
			},
			unregisterProvider(name: string) {
				picker.delete(name);
			},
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
	return { key, text, picker };
}

function compact() {
	const f = fixture();
	f.cfg.aliases = [
		{ name: "latest/opus", provider: "anthropic", pattern: "claude-opus-*" },
		{ name: "latest/gpt-sol", provider: "openai", pattern: "gpt-*-sol" },
	];
	f.cfg.customProviders = {};
	f.cfg.builtinProviders = {
		anthropic: { enabled: true, models: [], include: ["claude-opus-*"] },
		openai: { enabled: true, models: [] },
	};
	f.discovery.builtinProviders[0]!.models = [
		"claude-opus-5-5",
		"claude-haiku-5-5",
		"claude-opus-4-8",
	].map(entry);
	f.discovery.builtinProviders.push({
		name: "openai",
		api: "openai-responses",
		models: [entry("gpt-6.1-sol")],
	});
	return f;
}
const end = "\x1b[F",
	home = "\x1b[H",
	down = "\x1b[B",
	esc = "\x1b",
	enter = "\r";
await test("two groups share a viewport; focus and visible id order survive tab changes", () => {
	const h = screen(compact());
	h.key(down);
	const s = h.text("01-models");
	assert.match(
		s,
		/anthropic .*2 of 3 on[\s\S]*Rules +\+ claude-opus-\*[\s\S]*Aliases +latest\/opus[\s\S]*\[ \] claude-haiku[\s\S]*› \[x\] claude-opus-4-8[\s\S]*\+ rule · = latest\/opus[\s\S]*openai .*1 of 1 on/
	);
	h.key(end);
	assert.match(h.text(), /› \[x\] gpt-6.1-sol/);
	h.key("3", "1");
	assert.match(h.text(), /› \[x\] gpt-6.1-sol/);
	h.key(home);
	assert.match(h.text(), /› Rules/);
	h.key(down);
	assert.match(h.text(), /› Aliases/);
});
await test("empty provider, missing id, empty search and on-only are distinct", () => {
	const f = compact();
	delete f.cfg.builtinProviders.openai;
	f.discovery.builtinProviders.length = 1;
	f.discovery.builtinProviders[0]!.models = [];
	f.cfg.aliases = [];
	f.cfg.builtinProviders.anthropic = { enabled: true, models: [] };
	const h = screen(f);
	assert.match(
		h.text("07-empty"),
		/0 of 0 on[\s\S]*› Rules +none[\s\S]*Aliases +none[\s\S]*proxy reports no models/
	);
	f.cfg.builtinProviders.anthropic.manual = { "claude-opus-3-0": "on" };
	const m = screen(f);
	assert.match(
		m.text("08-missing"),
		/0 of 0 on[\s\S]*› \[ \] claude-opus-3-0 +! not on proxy · H on/
	);
	m.key("/", "nonesuch", enter);
	assert.match(m.text(), /no models match/);
	m.key("/", esc, "o");
	assert.match(m.text(), /no models on/);
});
await test("list reasons and counts agree with the recorded registrations", async () => {
	const f = fixture();
	f.cfg.aliases = [];
	const registered = new Map<string, string[]>();
	await applyAll(
		{
			registerProvider(name: string, p: { models?: { id: string }[] }) {
				registered.set(name, p.models?.map((m) => m.id) ?? []);
			},
			unregisterProvider() {},
		} as unknown as ExtensionAPI,
		f.cfg,
		f.discovery
	);
	const t = view(f);
	const text = t.lines(120, 60).join("\n");
	for (const [name, ids] of registered) {
		const lines = text.split("── " + name + " ")[1]!.split("\n ── ")[0]!;
		for (const id of ids) assert.ok(lines.includes("[x] " + id));
		assert.ok(lines.includes(`${ids.length} of `));
	}
	assert.match(text, /owned by corp-a/);
	f.cfg.customProviders["corp-b"]!.api = "bad" as never;
	assert.match(t.lines(120, 60).join("\n"), /unsupported API/);
});
await test("range, sticky provider context and confirmed group controls", async () => {
	const f = fixture();
	f.discovery.customPool.push(
		...Array.from({ length: 35 }, (_, i) => pool(`zz-${i}`))
	);
	const t = view(f, ["new-group", false, true]);
	await t.key(end);
	assert.match(
		t.lines(78, 13).join("\n"),
		/corp-b .*of [0-9]+[\s\S]*› \[ \] zz-/
	);
	await t.key("N");
	assert.ok(f.cfg.customProviders["new-group"]);
	await t.key("D");
	assert.ok(f.cfg.customProviders["new-group"]);
	await t.key("D");
	assert.equal(f.cfg.customProviders["new-group"], undefined);
});
const right = "\x1b[C",
	tab = "\t";
await test("blank provider rule editor compares raw hits with net selection and alias fallback", () => {
	const f = compact();
	delete f.cfg.builtinProviders.anthropic!.include;
	const h = screen(f);
	h.key(down, "+");
	assert.match(h.text(), /Pattern +▏/);
	const calls = fetchCalls;
	h.key("claude-opus-*");
	assert.match(
		h.text("02-include"),
		/2 served models.*1 more checkbox on[\s\S]*already on by latest\/opus/
	);
	assert.equal(fetchCalls, calls);
	assert.equal(f.cfg.builtinProviders.anthropic!.include, undefined);
	h.key(enter);
	assert.deepEqual(f.cfg.builtinProviders.anthropic!.include, [
		"claude-opus-*",
	]);
	const exclude = screen(f);
	exclude.key("+", tab, right, tab);
	assert.match(exclude.text(), /\[Exclude\][\s\S]*Pattern +▏/);
	exclude.key("*5-5");
	assert.match(
		exclude.text("03-exclude"),
		/2 served models.*1 fewer checkbox on[\s\S]*latest\/opus would move to claude-opus-4-8/
	);
	exclude.key(esc);
	assert.equal(f.cfg.builtinProviders.anthropic!.exclude, undefined);
});
await test("empty, duplicate and oversized rules cannot stage; exact, future, edit, delete stay provider-local", () => {
	const f = compact();
	const g = f.cfg.builtinProviders.openai!,
		h = screen(f);
	h.key(end, "+", enter);
	assert.match(h.text(), /type a model name/);
	h.key("z".repeat(129), enter);
	assert.match(h.text(), /128/);
	h.key(esc, "+", "never", enter);
	assert.deepEqual(g.include, ["never"]);
	h.key("+", "never", enter);
	assert.match(h.text(), /already exists/);
	h.key(esc, "e", tab, right, tab, enter);
	assert.deepEqual(g.exclude, ["never"]);
	h.key("d");
	assert.deepEqual(g.exclude, []);
	h.key("+", "gpt-6.1-sol", enter);
	assert.deepEqual(g.include, ["gpt-6.1-sol"]);
	assert.deepEqual(f.cfg.builtinProviders.anthropic!.include, [
		"claude-opus-*",
	]);
});
await test("alias fields start blank, preview newest only, and help examples never stage definitions", () => {
	const f = compact();
	f.cfg.aliases = [];
	delete f.cfg.builtinProviders.anthropic!.include;
	const h = screen(f);
	h.key("?", down);
	assert.match(h.text(), /Example.*latest\/opus = claude-opus-\*/);
	h.key(esc);
	assert.deepEqual(f.cfg.aliases, []);
	h.key("=");
	assert.match(h.text(), /Name +▏[ \t]*│\n│ +Pattern +│/);
	h.key("latest/opus", tab, "claude-opus-*");
	assert.match(
		h.text("04-alias"),
		/2 numeric matches. Newest eligible → claude-opus-5-5[\s\S]*target of latest\/opus[\s\S]*older match/
	);
	h.key(enter);
	assert.deepEqual(f.cfg.aliases, [
		{ name: "latest/opus", provider: "anthropic", pattern: "claude-opus-*" },
	]);
	h.key("e", "-next", enter);
	assert.match(h.text(), /› Aliases +latest\/opus-next/);
	h.key("d");
	assert.deepEqual(f.cfg.aliases, []);
});
await test("alias preview skips blocked versions and qualifiers, allows unresolved/off, rejects collisions", async () => {
	const f = compact(),
		g = f.cfg.builtinProviders.anthropic!;
	g.manual = { "claude-opus-5-5": "off" };
	g.exclude = ["*-4-8"];
	f.discovery.builtinProviders[0]!.models.push(entry("claude-opus-9-preview"));
	const h = screen(f);
	h.key("=", "opus", tab, "claude-opus-*", enter);
	assert.match(h.text(), /duplicate alias/);
	h.key(esc, "=", "anthropic/test", tab, "abc", enter);
	assert.match(h.text(), /reserved provider/);
	h.key(esc, "=", "next", tab, "claude-opus-*");
	const t = h.text();
	for (const reason of [
		"nothing matches",
		"excluded",
		"off by hand",
		"not a version",
	])
		assert.ok(t.includes(reason), reason);
	h.key(enter);
	assert.ok(f.cfg.aliases!.some((a) => a.name === "latest/next"));
	g.enabled = false;
	h.key("=", "future", tab, "zzz");
	assert.match(h.text(), /provider off/);
	h.key(enter);
	assert.ok(f.cfg.aliases!.some((a) => a.name === "latest/future"));
	h.key("s");
	await new Promise((r) => setImmediate(r));
	assert.deepEqual(loadConfig().aliases, f.cfg.aliases, h.text());
	assert.deepEqual(h.picker.get("latest"), ["gpt-sol"]);
	assert.ok(!h.picker.has("anthropic"));
});
await test("sparse builtin entries preserve implicit registration and alias fallback", async () => {
	const f = compact();
	f.cfg.builtinProviders = {};
	const registrations = new Map<string, string[]>();
	const pi = {
		registerProvider(name: string, opts: { models?: { id: string }[] }) {
			registrations.set(name, opts.models?.map((m) => m.id) ?? []);
		},
		unregisterProvider(name: string) {
			registrations.delete(name);
		},
	} as unknown as ExtensionAPI;
	const apply = async () => {
		await applyAll(pi, f.cfg, f.discovery, { live: true });
		return registrations.get("anthropic");
	};
	assert.deepEqual(await apply(), ["claude-opus-5-5"]);
	f.cfg.builtinProviders.anthropic = { manual: { "claude-opus-5-5": "off" } };
	assert.deepEqual(await apply(), ["claude-opus-4-8"]);
	assert.ok(registrations.get("latest")?.includes("opus"));
	f.cfg.builtinProviders.anthropic = { models: ["claude-haiku-5-5"] };
	assert.deepEqual(
		new Set(await apply()),
		new Set(["claude-haiku-5-5", "claude-opus-5-5"])
	);
	f.cfg.builtinProviders.anthropic = { enabled: false };
	assert.equal(await apply(), undefined);
	assert.ok(!registrations.get("latest")?.includes("opus"));
});
const saveTick = () => new Promise<void>((r) => setImmediate(r));
for (const shape of ["absent", "empty"] as const) await test(`Space/save/reopen/clear restores the exact bytes for an ${shape} provider`, async () => {
	const f = compact();
	if (shape === "absent") delete f.cfg.builtinProviders.anthropic;
	else f.cfg.builtinProviders.anthropic = {};
	saveConfig(f.cfg);
	const before = readFileSync(CONFIG_PATH, "utf8");
	const h = screen(f);
	h.key("/", "claude-opus-5-5", enter, " ");
	assert.deepEqual(f.cfg.builtinProviders.anthropic, {
		...(shape === "empty" ? { preserveEmpty: true } : {}),
		manual: { "claude-opus-5-5": "off" },
	});
	assert.match(h.text(), /1 unsaved/);
	h.key("s");
	await saveTick();
	assert.deepEqual(h.picker.get("anthropic"), ["claude-opus-4-8"]);
	assert.ok(h.picker.get("latest")?.includes("opus"));
	const reload = loadConfig();
	assert.deepEqual(reload.builtinProviders.anthropic, {
		...(shape === "empty" ? { preserveEmpty: true } : {}),
		manual: { "claude-opus-5-5": "off" },
	});
	const h2 = screen({ ...f, cfg: reload });
	h2.key("/", "claude-opus-5-5", enter, " ", "s");
	await saveTick();
	assert.deepEqual(h2.picker.get("anthropic"), ["claude-opus-5-5"]);
	assert.equal(readFileSync(CONFIG_PATH, "utf8"), before);
});
await test("Space twice restores a clean included row; dirty-close names only staged changes", () => {
	const f = compact(),
		prior = structuredClone(f.cfg),
		h = screen(f);
	h.key(down, " ");
	assert.deepEqual(f.cfg, {
		...prior,
		builtinProviders: {
			...prior.builtinProviders,
			anthropic: {
				...prior.builtinProviders.anthropic,
				manual: { "claude-opus-4-8": "off" },
			},
		},
	});
	assert.match(
		h.text("05-hand-off"),
		/1 unsaved[\s\S]*H off by hand · \+ rule[\s\S]*clear hand mark; include would turn this model back on/
	);
	h.key(" ");
	assert.deepEqual(f.cfg, prior);
	assert.match(
		h.text("06-follow"),
		/Hand mark cleared. No changes left to save./
	);
	h.key(" ", "+", tab, right, tab, "*haiku*", enter, "q");
	assert.match(
		h.text("10-close"),
		/2 unsaved[\s\S]*claude-opus-4-8: follow rules → off by hand[\s\S]*Rules: add exclude \*haiku\*/
	);
});
await test("Space uses literal ids: save only changes the targeted mark on legacy, excluded and unmatched rows", async () => {
	const f = compact();
	f.cfg.customProviders = {
		"corp-a": {
			api: "openai-completions",
			models: [
				{ id: "p*z", name: "custom", maxTokens: 123 },
				{ id: "glm-4.7" },
			],
			include: ["p*", "glm-*"],
			exclude: ["glm-5", "never"],
		},
	};
	f.discovery.customPool = ["p*z", "pz", "unclaimed", "glm-4.7", "glm-5"].map(
		(id) => pool(id)
	);
	saveConfig(f.cfg);
	for (const [id, mark] of [
		["p*z", "follow"],
		["glm-5", "on"],
		["unclaimed", "on"],
		["pz", "off"],
	] as const) {
		const cfg = loadConfig(),
			before = structuredClone(cfg);
		const h = screen({ ...f, cfg });
		h.key(end, "/", id, enter);
		h.key(" ");
		const g = before.customProviders["corp-a"]!;
		g.manual = { ...g.manual, [id]: mark };
		assert.deepEqual(cfg, before);
		h.key("s");
		await saveTick();
		assert.deepEqual(loadConfig(), before);
		if (id === "p*z")
			assert.ok(
				h.picker.get("corp-a")?.includes(id),
				"cleared legacy hand mark, rule still selects it"
			);
	}
});
await test("kept-only Space warns before opting out and does not erase the binding; gates never enable a provider", () => {
	const f = compact(),
		id = "claude-haiku-5-5",
		kept = [{ provider: "anthropic", id, alias: "latest/old" }];
	rememberBindings(f.discovery, f.cfg, structuredClone(kept));
	const h = screen(f);
	assert.match(h.text(), /K kept[\s\S]*resume/);
	h.key(" ");
	assert.deepEqual(f.cfg.builtinProviders.anthropic!.manual, { [id]: "off" });
	assert.deepEqual(previewBindings(f.discovery, f.cfg), kept);
	h.key(" ");
	assert.match(h.text(), /K kept/);
	f.cfg.builtinProviders.anthropic!.enabled = false;
	const disabled = screen(f),
		before = structuredClone(f.cfg);
	disabled.key(" ");
	assert.deepEqual(f.cfg, before);
	assert.match(disabled.text(), /provider off/);
});
await test("Space clears missing hand marks without inventing a model or overriding ownership/API gates", () => {
	const f = fixture();
	f.cfg.aliases = [];
	f.cfg.builtinProviders.anthropic = { manual: { "missing-id": "on" } };
	const h = screen(f);
	h.key("/", "missing-id", enter);
	assert.match(h.text(), /! not on proxy · H on/);
	h.key(" ");
	assert.equal(f.cfg.builtinProviders.anthropic, undefined);
	assert.doesNotMatch(h.text(), /\[x\] missing-id/);
	const t = screen(f);
	t.key(end, "/", "glm-4.7", enter);
	assert.match(t.text(), /owned by corp-a/);
	const prior = structuredClone(f.cfg);
	t.key(" ");
	assert.deepEqual(f.cfg, prior);
	const bad = compact();
	bad.cfg.builtinProviders.anthropic = { apiOverride: "google-generative-ai" };
	const b = screen(bad),
		initial = structuredClone(bad.cfg);
	b.key(" ");
	assert.deepEqual(bad.cfg, initial);
	assert.match(b.text(), /unsupported API/);
});
await test("orphaned aliases survive group deletion and reopen, and can be edited and deleted", async () => {
	const f = fixture();
	const def = { name: "latest/glm", provider: "corp-a", pattern: "glm-*" };
	f.cfg.aliases = [def];
	const t = view(f, [true]);
	const where = { provider: def.provider, block: "Aliases" as const, id: def.name };
	t.v.focusItem(where);
	await t.key("D");
	assert.equal(f.cfg.customProviders[def.provider], undefined);
	assert.deepEqual(f.cfg.aliases, [def]);
	t.v.focusItem(where);
	assert.match(t.lines().join("\n"), /corp-a .*unavailable[\s\S]*› Aliases  latest\/glm/);
	saveConfig(f.cfg);
	const cfg = loadConfig();
	const reopened = view({ ...f, cfg });
	reopened.v.focusItem(where);
	await reopened.key("e");
	assert.match(reopened.lines().join("\n"), /corp-a \/ Aliases \/ Edit/);
	await reopened.key("2", enter);
	assert.deepEqual(cfg.aliases, [{ ...def, name: "latest/glm2" }]);
	await reopened.key("d");
	saveConfig(cfg);
	assert.deepEqual(loadConfig().aliases, []);
	assert.equal(loadConfig().customProviders[def.provider], undefined);
});
await test("focused short id names the winning rule, even at narrow widths", async () => {
	const f = compact();
	const pattern = "claude-" + "*".repeat(55);
	f.cfg.builtinProviders.anthropic!.include = [pattern, "claude-opus-*"];
	const t = view(f);
	t.v.focusItem({ provider: "anthropic", block: "model", id: "claude-opus-4-8" });
	for (const w of [50, 80]) {
		const lines = t.lines(w, 16);
		const start = lines.findIndex(l => l.includes("Matched include:"));
		assert.ok(start >= 0, "focused detail must identify the winning rule");
		assert.ok(lines.slice(start).map(l => l.trim()).join("").includes(pattern));
		assert.ok(lines.slice(start).every(l => visibleWidth(l) <= w));
	}
});
done("models-view");
