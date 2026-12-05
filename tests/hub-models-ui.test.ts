import { done, plain, test } from "./_env.ts";
import assert from "node:assert/strict";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { loadConfig, type ProxyConfig } from "../src/config.ts";
import type { Discovery, DiscoveryModelEntry } from "../src/fetch-models.ts";
import { buildModelsView } from "../src/ui-hub/view-models.ts";
import { buildAliasesView } from "../src/ui-hub/view-aliases.ts";
import { buildHub } from "../src/ui-hub/hub.ts";
import { resolveSelection } from "../src/model-filter.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const theme = { fg: (_: string, s: string) => s, bold: (s: string) => s };
const ids = (...list: string[]) => list.map((id) => ({ id }) as DiscoveryModelEntry);
function fixture() {
	const cfg: ProxyConfig = loadConfig();
	cfg.proxy = { endpoint: "http://proxy.test/v1", apiKey: "k", providerPrefix: "proxy" };
	cfg.customProviders = {};
	cfg.aliases = [];
	cfg.builtinProviders = {
		anthropic: {
			include: ["claude-*"],
			exclude: ["*haiku*"],
			manual: { "claude-opus-5-5": "on", "claude-haiku-5-5": "on" },
		},
		openai: {},
	};
	const discovery: Discovery = {
		source: "well-known", upstreamVersion: null, upstreamTotal: 5, serverDiscoveryExcludes: [], customPool: [],
		builtinProviders: [
			{ name: "anthropic", api: "anthropic-messages", models: ids("claude-haiku-5-5", "claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2") },
			{ name: "openai", api: "openai-completions", models: ids("gpt-6.1-sol", "gpt-6-luna") },
		],
	};
	return { cfg, discovery };
}
function models(f = fixture()) {
	const v = buildModelsView({
		tui: { requestRender() {} }, theme, ctx: {} as ExtensionCommandContext,
		cfg: f.cfg, getDiscovery: () => f.discovery,
	});
	const key = (...keys: string[]) => { for (const k of keys) v.handleInput(k); };
	const text = () => v.render(80, 14).map(plain).join("\n");
	return { v, key, text, f };
}

await test("each row names its cause: rule, hand over rule, hand agreeing with rule", () => {
	const t = models();
	const s = t.text();
	assert.match(s, /● claude-fable-5-2 +⊕ claude-\*/);
	assert.match(s, /◉ claude-haiku-5-5 +⊕ claude-\*  ⊖ \*haiku\*/, "hand on beats the exclude");
	assert.match(s, /◉ claude-opus-5-5 +⊕ claude-\*/, "hand on agrees with the include");
	assert.match(s, /● claude-sonnet-5-5 +⊕ claude-\*/);
	assert.match(s, /○ gpt-6-luna *│?$/m, "no rule, no mark: no cause");
});

await test("Space on a header or rule never creates, edits or removes a rule", () => {
	const t = models();
	const before = structuredClone(t.f.cfg);
	t.key("\x1b[H"); // header
	t.key(" ", "\r"); // fold + open
	t.key("j", " "); // rule line
	assert.deepEqual(t.f.cfg, before);
	assert.match(t.text(), /❯  rules  ⊕ claude-\*/);
});

await test("← folds the provider onto its header, → opens it", () => {
	const t = models();
	t.v.focusItem({ provider: "anthropic", block: "model", id: "claude-opus-5-5" });
	t.key("\x1b[D");
	const folded = t.text();
	assert.match(folded, /❯ ▸ anthropic ─+ 2 rules · 4\/4 on/);
	assert.doesNotMatch(folded, /claude-opus-5-5/);
	t.key("\x1b[C");
	assert.match(t.text(), /❯ ▾ anthropic[\s\S]*claude-opus-5-5/);
});

await test("typing a rule previews in place, Tab flips include/exclude, Esc leaves no trace", () => {
	const t = models();
	const before = structuredClone(t.f.cfg);
	t.v.focusItem({ provider: "openai", block: "model", id: "gpt-6-luna" });
	t.key("+", "g", "p", "t", "-", "*", "-", "s", "o", "l");
	let s = t.text();
	assert.match(s, /▸  rules  ⊕ gpt-\*-sol▏ +1 match/);
	assert.match(s, /▌ ● gpt-6.1-sol +⊕ gpt-\*-sol/, "matching row shows the state it will have");
	assert.match(s, /  ○ gpt-6-luna/, "non-matching row is not highlighted");
	assert.ok(t.v.inputActive?.());
	t.key("\t");
	assert.match(t.text(), /▸  rules  ⊖ gpt-\*-sol▏/);
	assert.deepEqual(t.f.cfg, before, "typing never touches the draft");
	t.key("\x1b");
	assert.deepEqual(t.f.cfg, before);
	t.key("-", "*", "l", "u", "n", "a", "\r");
	assert.deepEqual(t.f.cfg.builtinProviders.openai!.exclude, ["*luna"]);
	s = t.text();
	assert.match(s, /❯  rules  ⊖ \*luna +1 model/);
});

await test("alias provider follows the pattern until ←/→ picks one", () => {
	const f = fixture();
	const v = buildAliasesView({ theme, cfg: f.cfg, getDiscovery: () => f.discovery });
	const key = (...keys: string[]) => { for (const k of keys) v.handleInput(k); };
	const text = () => v.render(80, 14).map(plain).join("\n");
	key("a", "s", "o", "l", "\t", ..."gpt-*-sol");
	assert.match(text(), /provider +openai \(auto\)[\s\S]*→ gpt-6.1-sol/);
	key("\t", "\x1b[C");
	assert.doesNotMatch(text(), /\(auto\)/);
	const pinned = /provider +‹ (\S+) ›/.exec(text())?.[1];
	assert.ok(pinned && pinned !== "openai");
	key("\x1b[Z");
	for (const ch of "x") key(ch);
	assert.match(text(), new RegExp(`provider +${pinned}`), "pinned provider stays when the pattern changes");
	key("\x1b");
	assert.deepEqual(f.cfg.aliases, []);
});
await test("Space toggles the hand mark on any model, whatever its rules", () => {
	const t = models();
	const before = structuredClone(t.f.cfg);
	t.v.focusItem({ provider: "openai", block: "model", id: "gpt-6-luna" });
	t.key(" ");
	assert.deepEqual(t.f.cfg.builtinProviders.openai!.manual, { "gpt-6-luna": "on" });
	assert.match(t.text(), /❯ ◉ gpt-6-luna +manual/);
	t.key(" ");
	assert.deepEqual(t.f.cfg, before, "second press removes the mark byte-for-byte");
	t.v.focusItem({ provider: "anthropic", block: "model", id: "claude-sonnet-5-5" });
	t.key(" ");
	assert.deepEqual(t.f.cfg.builtinProviders.anthropic!.manual!["claude-sonnet-5-5"], "on", "a rule-on model takes a hand mark too");
	assert.match(t.text(), /❯ ◉ claude-sonnet-5-5 +⊕ claude-\*/, "both reasons side by side");
	assert.ok(t.v.hints().some((h) => h.key === "space" && /unmark/.test(h.label)));
	t.key(" ");
	assert.deepEqual(t.f.cfg, before);
	assert.match(t.text(), /❯ ● claude-sonnet-5-5 +⊕ claude-\*/);
	assert.ok(t.v.hints().some((h) => h.key === "space" && /mark/.test(h.label)));
	assert.doesNotMatch(t.text(), /edit the rule/);
});

await test("a hand mark beats an exclude; an alias-on model takes a mark and shows every reason", () => {
	const f = fixture();
	f.cfg.aliases = [{ name: "latest/sol", provider: "openai", pattern: "gpt-*-sol" }];
	const t = models(f);
	assert.match(t.text(), /◉ claude-haiku-5-5 +⊕ claude-\*  ⊖ \*haiku\*/);
	const before = structuredClone(f.cfg);
	t.v.focusItem({ provider: "openai", block: "model", id: "gpt-6.1-sol" });
	t.key(" ");
	assert.deepEqual(f.cfg.builtinProviders.openai!.manual, { "gpt-6.1-sol": "on" });
	assert.match(t.text(), /❯ ◉ gpt-6.1-sol +← latest\/sol/);
	t.key(" ");
	assert.deepEqual(f.cfg, before);
	f.cfg.builtinProviders.anthropic!.include = ["claude-*", "*opus*"];
	assert.match(t.text(), /◉ claude-opus-5-5 +⊕ claude-\* \*opus\*/, "every matching rule is listed");
});

await test("each provider's rules sit in their own block, apart from the models", () => {
	const t = models();
	const lines = t.v.render(80, 20).map(plain);
	const at = (re: RegExp) => lines.findIndex((l) => re.test(l));
	const header = at(/▾ anthropic ─+ 2 rules · 4\/4 on/);
	assert.ok(header >= 0, lines.join("\n"));
	assert.match(lines[header + 1]!, /^ {4}rules  ⊕ claude-\* +4 models ?$/);
	assert.match(lines[header + 2]!, /^ {11}⊖ \*haiku\* +1 model ?$/);
	assert.match(lines[header + 3]!, /^ {4}╶─+ $/);
	assert.match(lines[header + 4]!, /● claude-fable-5-2/);
	const openai = at(/▾ openai ─+ no rules · 0\/2 on/);
	assert.ok(openai > header, "a provider without rules says so in its header");
	assert.match(lines[openai + 1]!, /○ gpt-6-luna/);
	t.v.focusItem({ provider: "openai", block: "model", id: "gpt-6-luna" });
	t.key("+", "g");
	const typing = t.v.render(80, 20).map(plain);
	const o = typing.findIndex((l) => /▾ openai/.test(l));
	assert.match(typing[o + 1]!, /rules  ⊕ g▏/);
	assert.match(typing[o + 2]!, /^ {4}╶─+ $/);
	for (const l of typing) assert.equal(l.length <= 80, true);
});
await test("the circle's colour and shape tell hand-on from rule-on and off, without the hand emoji", () => {
	const f = fixture();
	f.cfg.builtinProviders.openai = { manual: { "gpt-6-luna": "on" } };
	const tagged = { fg: (c: string, s: string) => `<${c}>${s}</${c}>`, bold: (s: string) => s };
	const v = buildModelsView({ tui: { requestRender() {} }, theme: tagged, ctx: {} as ExtensionCommandContext, cfg: f.cfg, getDiscovery: () => f.discovery });
	const s = v.render(80, 20).join("\n");
	assert.doesNotMatch(s, /✋/);
	assert.match(s, /<accent>◉<\/accent> claude-haiku-5-5/, "hand-on (even excluded) uses the hand colour and ◉");
	assert.match(s, /<accent>◉<\/accent> <?[a-z]*>?gpt-6-luna/);
	assert.match(s, /<success>●<\/success> claude-fable-5-2/, "rule-on is the success colour");
	assert.match(s, /<dim>○<\/dim> /, "off is dim");
	const plainText = s.replace(/<\/?[a-z]+>/g, "");
	assert.match(plainText, /◉ gpt-6-luna +manual/, "hand-only rows say manual so they read without colour");
});
await test("the footer never shifts when Space toggles mark/unmark or the draft becomes dirty", () => {
	const f = fixture();
	const hub = buildHub({ ...f, theme, ctx: {} as ExtensionCommandContext, pi: {} as ExtensionAPI, tui: { rows: 24, requestRender() {} }, done() {} });
	const footer = () => plain(hub.render(80).at(-2)!);
	const cols = (line: string) => ["[+]", "[-]", "[q]", "[?]"].map((k) => line.indexOf(k));
	// Rule-on, unmarked, clean: [space] mark.
	hub.handleInput("\x1b[H");
	for (let i = 0; i < 3; i++) hub.handleInput("j"); // claude-fable-5-2
	const before = footer();
	assert.match(before, /\[space\] mark /);
	hub.handleInput(" ");
	const after = footer();
	assert.match(after, /\[space\] unmark/);
	assert.match(after, /\[s\] save/);
	assert.deepEqual(cols(after), cols(before), `${before}\n${after}`);
	hub.handleInput("j");
	assert.deepEqual(cols(footer()), cols(before), "a marked neighbour row keeps the same columns");
});
await test("deleting the last alias twice without a render never throws and keeps the cursor valid", () => {
	const f = fixture();
	f.cfg.aliases = [
		{ name: "latest/a", provider: "openai", pattern: "gpt-*-sol" },
		{ name: "latest/b", provider: "openai", pattern: "gpt-*-luna" },
	];
	const v = buildAliasesView({ theme, cfg: f.cfg, getDiscovery: () => f.discovery });
	for (const k of ["j", "d", "d", "d", "e", "\r", "j", "k"]) assert.doesNotThrow(() => v.handleInput(k), k);
	assert.deepEqual(f.cfg.aliases, []);
	assert.match(v.render(80, 10).map(plain).join("\n"), /No aliases yet/);
});

await test("a throwing view never escapes the hub's key handler; the draft survives", () => {
	const f = fixture();
	const hub = buildHub({ ...f, theme, ctx: {} as ExtensionCommandContext, pi: {} as ExtensionAPI, tui: { rows: 24, requestRender() {} }, done() {} });
	hub.handleInput(" ");
	const draft = structuredClone(f.cfg);
	f.discovery.builtinProviders = null as never; // any view code reading it now throws
	assert.doesNotThrow(() => hub.handleInput("o"));
	assert.doesNotThrow(() => hub.render(80));
	assert.deepEqual(f.cfg, draft);
});
for (const [where, pool] of [["outside the custom pool", []], ["API-incompatible in the pool", [{ id: "claude-opus-5-5", api: "openai-completions" }]]] as const)
	await test(`a cleared 0.5.0 custom hand mark (${where}) can be set again with its metadata`, () => {
		const f = fixture();
		f.cfg.customProviders = { a: { api: "anthropic-messages", models: [{ id: "claude-opus-5-5", contextWindow: 45678 }] } };
		f.discovery.customPool = pool.map((m) => ({ ...m, name: m.id }) as never);
		const original = structuredClone(f.cfg.customProviders.a);
		const t = models(f);
		const row = () => resolveSelection(f.cfg, f.discovery).custom.get("a")!.find((r) => r.id === "claude-opus-5-5")!;
		assert.equal(row().reason, "pinned");
		t.v.focusItem({ provider: "a", block: "model", id: "claude-opus-5-5" });
		t.key(" ");
		assert.equal(row().on, false);
		assert.notEqual(row().reason, "not-on-proxy", "a served legacy id stays restorable");
		assert.ok(t.v.hints().some((h) => h.key === "space"), "Space is offered again");
		t.key(" ");
		assert.equal(row().reason, "pinned");
		assert.deepEqual(f.cfg.customProviders.a, original, "metadata and list are byte-for-byte back");
	});
await test("at every width from 60 to 80 the first edit does not move [?] or drop an earlier hint", () => {
	for (let width = 60; width <= 80; width++) {
		const f = fixture();
		const hub = buildHub({ ...f, theme, ctx: {} as ExtensionCommandContext, pi: {} as ExtensionAPI, tui: { rows: 24, requestRender() {} }, done() {} });
		hub.handleInput("\x1b[H");
		for (let i = 0; i < 3; i++) hub.handleInput("j");
		const footer = () => plain(hub.render(width).at(-2)!);
		const before = footer();
		hub.handleInput(" ");
		const after = footer();
		const at = (l: string) => ["[+]", "[-]", "[q]", "[?]"].map((k) => l.indexOf(k));
		assert.deepEqual(at(after), at(before), `width ${width}\n${before}\n${after}`);
	}
});
await test("with on-only, a model the typed exclude would turn off stays visible and highlighted", () => {
	const t = models();
	t.key("o");
	t.v.focusItem({ provider: "anthropic", block: "Rules", id: "include" + "claude-*" });
	t.key("-", ..."claude-fable-5-2");
	assert.match(t.text(), /▸ +⊖ claude-fable-5-2▏ +1 match/);
	assert.match(t.text(), /▌ ○ claude-fable-5-2 +⊖ claude-fable-5-2/, "previewed off state is shown, not hidden");
	t.key("\x1b");
	assert.match(t.text(), /● claude-fable-5-2/);
	t.key("-", ..."claude-fable-5-2", "\r");
	assert.doesNotMatch(t.text(), /[●○◉] claude-fable-5-2/, "after Enter on-only applies again");
});
await test("a pasted pattern with an inner space cannot stage", () => {
	const t = models();
	const before = structuredClone(t.f.cfg);
	t.v.focusItem({ provider: "openai", block: "model", id: "gpt-6-luna" });
	t.key("+", "gpt- 2", "\r");
	assert.match(t.text(), /✗ no spaces/);
	assert.ok(t.v.inputActive?.(), "the line stays open after Enter");
	assert.deepEqual(t.f.cfg, before);
});
await test("the Aliases list resolves the draft once per render, not once per row", () => {
	const f = fixture();
	f.cfg.aliases = Array.from({ length: 20 }, (_, i) => ({ name: `latest/a${i}`, provider: "openai", pattern: "gpt-*-sol" }));
	let reads = 0;
	const v = buildAliasesView({ theme, cfg: f.cfg, getDiscovery: () => (reads++, f.discovery) });
	v.render(80, 24);
	assert.ok(reads <= 2, `catalogue read ${reads} times for one render`);
});
await test("at 58 inner cells a long alias and pattern still leave the provider column", () => {
	const f = fixture();
	f.cfg.aliases = [{ name: "latest/a-rather-long-alias-name", provider: "openai", pattern: "gpt-*-sol-with-a-long-tail" }];
	const v = buildAliasesView({ theme, cfg: f.cfg, getDiscovery: () => f.discovery });
	const lines = v.render(58, 6).map(plain);
	assert.match(lines[0]!, /provider *$/, lines[0]);
	assert.match(lines[1]!, /openai *$/, lines[1]);
	assert.ok(lines.every((l) => l.length <= 58));
});

await test("a long typed rule keeps its caret and status visible", () => {
	const t = models();
	t.v.focusItem({ provider: "openai", block: "model", id: "gpt-6-luna" });
	t.key("+", "gpt-" + "x".repeat(90));
	const line = t.text().split("\n").find((l) => l.includes("▏"))!;
	assert.match(line, /x▏ +✗ max 128 chars|x▏ +0 matches/, line);
});
await test("an image row carries the img marker and Space toggles its hand mark like a chat row", () => {
	const f = fixture();
	f.discovery.builtinProviders[1]!.models.push(...ids("gpt-image-2.6"));
	f.cfg.builtinProviders.openai = { include: ["gpt-image-*"] };
	const t = models(f);
	const before = structuredClone(f.cfg);
	assert.match(t.text(), /● gpt-image-2\.6 +img  ⊕ gpt-image-\*/, "marker, then the unchanged rule cause");
	assert.match(t.text(), /○ gpt-6-luna *│?$/m, "chat rows carry no marker");
	t.v.focusItem({ provider: "openai", block: "model", id: "gpt-image-2.6" });
	t.key(" ");
	assert.deepEqual(f.cfg.builtinProviders.openai!.manual, { "gpt-image-2.6": "on" });
	assert.match(t.text(), /❯ ◉ gpt-image-2\.6 +img  ⊕ gpt-image-\*/);
	t.key(" ");
	assert.deepEqual(f.cfg, before, "second press removes the mark byte-for-byte");
	// A rule preview highlights the image row like any other.
	t.key("+", "g", "p", "t", "-", "i", "*");
	assert.match(t.v.render(80, 24).map(plain).join("\n"), /▌ ● gpt-image-2\.6/);
	t.key("\x1b");
	// An override turns the marker off.
	f.cfg.overrides = { "gpt-image-2.6": { type: "chat" } };
	assert.doesNotMatch(t.text(), /gpt-image-2\.6 +img/);
});
await test("a custom group's explicit id served only by a built-in provider takes the marker from that entry", () => {
	const f = fixture();
	f.cfg.builtinProviders = { openai: {} };
	f.discovery.builtinProviders = [
		{
			name: "openai",
			api: "openai-completions",
			models: [
				{ ...ids("opaque-paint")[0]!, type: "image" },
				{ ...ids("gpt-image-2.6")[0]!, type: "chat" },
			],
		},
	];
	f.cfg.customProviders = {
		"corp-x": { api: "openai-completions", models: [{ id: "opaque-paint" }, { id: "gpt-image-2.6" }] },
	};
	const t = models(f);
	const s = t.v.render(80, 30).map(plain).join("\n");
	const custom = s.slice(s.indexOf("corp-x"));
	assert.match(custom, /opaque-paint +img/, custom);
	assert.doesNotMatch(custom, /gpt-image-2\.6 +img/, custom);
});
done("hub-models-ui");
