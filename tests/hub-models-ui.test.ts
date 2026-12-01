import { done, plain, test } from "./_env.ts";
import assert from "node:assert/strict";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { loadConfig, type ProxyConfig } from "../src/config.ts";
import type { Discovery, DiscoveryModelEntry } from "../src/fetch-models.ts";
import { buildModelsView } from "../src/ui-hub/view-models.ts";
import { buildAliasesView } from "../src/ui-hub/view-aliases.ts";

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
			manual: { "claude-opus-5-5": "on", "claude-haiku-5-5": "on", "claude-sonnet-5-5": "off" },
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
	assert.match(s, /● claude-haiku-5-5 +✋  ⊖ \*haiku\*/, "hand on beats the exclude");
	assert.match(s, /● claude-opus-5-5 +✋  ⊕ claude-\*/, "hand on agrees with the include");
	assert.match(s, /○ claude-sonnet-5-5 +✋  ⊕ claude-\*/, "hand off beats the include");
	assert.match(s, /○ gpt-6-luna *│?$/m, "no rule, no mark: no cause");
});

await test("Space on a header or rule never creates, edits or removes a rule", () => {
	const t = models();
	const before = structuredClone(t.f.cfg);
	t.key("\x1b[H"); // header
	t.key(" ", "\r"); // fold + open
	t.key("j", " "); // rule line
	assert.deepEqual(t.f.cfg, before);
	assert.match(t.text(), /❯ ⊕ claude-\*/);
});

await test("← folds the provider onto its header, → opens it", () => {
	const t = models();
	t.v.focusItem({ provider: "anthropic", block: "model", id: "claude-opus-5-5" });
	t.key("\x1b[D");
	const folded = t.text();
	assert.match(folded, /❯ ▸ anthropic ─+ 3\/4 on/);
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
	assert.match(s, /▸ ⊕ gpt-\*-sol▏ +1 match/);
	assert.match(s, /▌ ● gpt-6.1-sol +⊕ gpt-\*-sol/, "matching row shows the state it will have");
	assert.match(s, /  ○ gpt-6-luna/, "non-matching row is not highlighted");
	assert.ok(t.v.inputActive?.());
	t.key("\t");
	assert.match(t.text(), /▸ ⊖ gpt-\*-sol▏/);
	assert.deepEqual(t.f.cfg, before, "typing never touches the draft");
	t.key("\x1b");
	assert.deepEqual(t.f.cfg, before);
	t.key("-", "*", "l", "u", "n", "a", "\r");
	assert.deepEqual(t.f.cfg.builtinProviders.openai!.exclude, ["*luna"]);
	s = t.text();
	assert.match(s, /❯ ⊖ \*luna +1 model/);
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
done("hub-models-ui");
