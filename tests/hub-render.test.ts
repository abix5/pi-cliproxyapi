import { done, plain, test } from "./_env.ts";
import assert from "node:assert/strict";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { loadConfig } from "../src/config.ts";
import type { Discovery, DiscoveryCustomEntry } from "../src/fetch-models.ts";
import { buildHub } from "../src/ui-hub/hub.ts";

globalThis.fetch = async () => { throw Error("offline test"); };

const theme = { fg: (_: string, s: string) => s, bold: (s: string) => s };
const model = (id: string): DiscoveryCustomEntry => ({ id, name: id, api: "openai-completions", suggestedProvider: "alpha", ownedBy: "test", reasoning: false, contextWindow: 1000, maxTokens: 100, cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0} });
function fixture() {
	const cfg = loadConfig();
	cfg.proxy = {endpoint: "http://proxy.test", apiKey: "test"};
	cfg.builtinProviders = {};
	cfg.customProviders = {
		alpha: {api: "openai-completions", models: [model("pin")], include: ["a-*"]},
		beta: {api: "openai-completions", models: [], include: ["b-*"]},
	};
	const discovery: Discovery = { source: "well-known", upstreamTotal: 10, builtinProviders: [], upstreamVersion: null, serverDiscoveryExcludes: [], customPool: ["pin", "b-1", ...Array.from({length:8}, (_,i)=>`a-${i}`)].map(model) };
	return {cfg, discovery};
}
const ctx = { sessionManager: {getSessionId: () => undefined} } as unknown as ExtensionCommandContext;
function hub() {
	let closes = 0;
	const component = buildHub({...fixture(), ctx, pi: {} as ExtensionAPI, tui: {rows: 24, requestRender() {}}, theme, done: () => closes++});
	return {render: (w = 80) => component.render(w).map(plain), key: (k: string) => component.handleInput(k), closes: () => closes};
}
await test("each tab and both borders fit at 60/80/120/170; notice below 60", () => {
	const h = hub();
	for (const k of ["1", "2", "3"]) {
		h.key(k);
		for (const w of [60,80,120,170]) {
			const lines = h.render(w); assert.ok(lines.every(l => visibleWidth(l) === w), `tab ${k} width ${w}`);
			assert.ok(lines.length <= 24); assert.ok(lines.at(-1)!.endsWith("╯"));
		}
	}
	assert.match(h.render(50).join(""), /60.*q/); assert.ok(h.render(50).every(l => visibleWidth(l) <= 50));
});
await test("reference lists usage, global keys and markers; q returns without closing", () => {
	const h = hub(); h.key("2"); const before = h.render(); h.key("?"); const help = h.render().join("\n");
	for (const key of ["verbose", "setup", "▶", "disabled"]) assert.ok(help.includes(key));
	h.key("q"); assert.equal(h.closes(), 0); assert.deepEqual(h.render(), before); h.key("q"); assert.equal(h.closes(), 1);
});
await test("counts include nine pattern matches and one pin; unsaved close needs confirmation", async () => {
	const h = hub(); assert.match(h.render()[1]!, /2 providers · 10 models/);
	h.key("\t"); h.key("\r"); await new Promise(r => setImmediate(r)); // detach pin
	assert.match(h.render()[1]!, /● unsaved/); assert.match(h.render().at(-1)!, /s save.*\? keys.*q close/);
	h.key("q"); assert.equal(h.closes(), 0); assert.match(h.render()[1]!, /unsaved.*s save.*q discard/i);
	h.key("3"); h.key("q"); assert.equal(h.closes(), 0); h.key("q"); assert.equal(h.closes(), 1);
});
await test("text entry owns ? and q and has no global hints", () => {
	const h = hub(); h.key("/"); h.key("?"); h.key("q"); const lines = h.render();
	assert.doesNotMatch(lines.at(-1)!, /q close|\? keys/); assert.match(lines.at(-1)!, /apply.*clear/);
	assert.equal(h.closes(), 0);
});
done("hub-render");
