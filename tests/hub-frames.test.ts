import { done, plain, test } from "./_env.ts";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { loadConfig } from "../src/config.ts";
import type { Discovery, DiscoveryModelEntry } from "../src/fetch-models.ts";
import { buildHub } from "../src/ui-hub/hub.ts";

const opus = "claude-opus-*";
const cases = [
	["01-models", ["j"]],
	["02-include", ["+", opus]],
	["03-exclude", ["-", "*5-5"]],
	["04-alias", ["2", "a", "latest/opus", "\t", opus]],
	["05-mark", [" "]],
	["06-unmark", [" ", " "]],
	["07-empty", []],
	["08-missing", []],
	["09-help", ["?"]],
	["10-close", [" ", "-", "*haiku*", "\r", "q"]],
	["11-aliases", ["2"]],
	["12-aliases-help", ["2", "?"]],
	["13-rule-on", ["j", " "]],
] as const;

for (const [name, keys] of cases) await test(name, () => {
	const empty = name === "07-empty" || name === "08-missing";
	const cfg = loadConfig();
	cfg.proxy = { endpoint: "http://proxy.test/v1", apiKey: "fixture", providerPrefix: "proxy" };
	cfg.customProviders = {};
	cfg.builtinProviders = { anthropic: { enabled: true, models: [], include: empty || name === "02-include" || name === "04-alias" ? [] : [opus] } };
	if (name === "08-missing") cfg.builtinProviders.anthropic!.manual = { "claude-opus-3-0": "on" };
	cfg.aliases = [];
	if (!empty) {
		cfg.builtinProviders.openai = { enabled: true, models: [] };
		if (name !== "04-alias") cfg.aliases.push({ name:"latest/opus", provider:"anthropic", pattern: opus });
		cfg.aliases.push({ name:"latest/gpt-sol", provider:"openai", pattern:"gpt-*-sol" });
	}
	const discovery: Discovery = {
		source:"well-known", upstreamVersion:null, upstreamTotal:empty ? 0 : 4, serverDiscoveryExcludes:[], customPool:[],
		builtinProviders: [{name:"anthropic", api:"anthropic-messages", models:(empty ? [] : ["claude-haiku-5-5", "claude-opus-4-8", "claude-opus-5-5"]).map(id => ({id}) as DiscoveryModelEntry)}],
	};
	if (!empty) discovery.builtinProviders.push({name:"openai", api:"openai-completions", models:[{id:"gpt-6.1-sol"} as DiscoveryModelEntry]});
	const hub = buildHub({cfg, discovery, theme:{fg:(_, s) => s, bold:s=>s}, tui:{rows:24,requestRender(){}}, ctx:{} as ExtensionCommandContext, pi:{} as ExtensionAPI, done(){} });
	for (const key of keys) hub.handleInput(key);
	const frame = (w: number) => hub.render(w).map(plain);
	if (process.env.UPDATE_FRAMES)
		writeFileSync(new URL(`./fixtures/hub/${name}.txt`, import.meta.url), frame(80).join("\n") + "\n");
	const expected = readFileSync(new URL(`./fixtures/hub/${name}.txt`, import.meta.url), "utf8").trimEnd().split("\n");
	assert.deepEqual(frame(80), expected);
	for (const width of [120,60,50]) {
		const lines = frame(width);
		if (width < 60) {
			assert.ok(lines.every(l => visibleWidth(l) <= width));
			assert.match(lines.join("\n"), name === "10-close" ? /60.*s save.*d discard.*esc edit/ : /60.*q close/);
			hub.handleInput("j");
		} else {
			assert.equal(lines.length, 18);
			assert.ok(lines.every(l => visibleWidth(l) === width));
		}
	}
	assert.deepEqual(frame(80), expected, "minimum width must not consume input or lose focus");
	assert.equal(expected.length,18);
	assert.ok(expected.every(l => visibleWidth(l) === 80));
});
done("hub-frames");
