import { done, plain, test } from "./_env.ts";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { visibleWidth } from "@earendil-works/pi-tui";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { loadConfig, saveConfig } from "../src/config.ts";
import { buildHub } from "../src/ui-hub/hub.ts";
import type { Discovery } from "../src/fetch-models.ts";

const down = "\x1b[B",
	right = "\x1b[C",
	esc = "\x1b",
	clear = "\x15",
	enter = "\r";
const model = (id: string) => ({
	id,
	name: id,
	reasoning: false,
	contextWindow: 1000,
	maxTokens: 100,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
});
function fixture(off = false, excludes: string[] = []) {
	const cfg = loadConfig();
	cfg.proxy = {
		endpoint: "https://example.test/v1",
		apiKey: "not-for-display",
		providerPrefix: "proxy",
	};
	cfg.aliases = [];
	cfg.builtinProviders = {
		anthropic: { enabled: !off, models: [], exclude: excludes },
	};
	cfg.customProviders = {};
	saveConfig(cfg);
	const discovery: Discovery = {
		source: "well-known",
		upstreamTotal: 11,
		upstreamVersion: null,
		serverDiscoveryExcludes: [],
		customPool: [],
		builtinProviders: [
			{
				name: "anthropic",
				api: "anthropic-messages",
				models: ["opus", "fable", "sonnet", "haiku"].map((s) =>
					model(`claude-${s}-5-5`),
				),
			},
			{
				name: "openai",
				api: "openai-responses",
				models: ["astra", "sol", "terra", "luna"]
					.map((s) => model(`gpt-6-${s}`))
					.concat(
						["2.6", "2.5", "2.6-flare"].map((s) => model(`gpt-image-${s}`)),
					),
			},
		],
	};
	const picker = new Map<string, string[]>();
	const h = buildHub({
		cfg,
		discovery,
		theme: { fg: (_, s) => s, bold: (s) => s },
		ctx: {
			sessionManager: { getSessionId() {} },
		} as unknown as ExtensionCommandContext,
		pi: {
			registerProvider(p: string, c: { models: { id: string }[] }) {
				picker.set(
					p,
					c.models.map((m) => m.id),
				);
			},
			unregisterProvider(p: string) {
				picker.delete(p);
			},
		} as unknown as ExtensionAPI,
		tui: { rows: 24, requestRender() {} },
		done() {},
	});
	const key = (...keys: string[]) => keys.forEach((k) => h.handleInput(k));
	key("2");
	function render(label?: string) {
		const lines = h.render(80).map(plain);
		assert.equal(lines.length, 18);
		assert.ok(lines.every((l) => visibleWidth(l) === 80));
		const text = lines.join("\n");
		if (label && process.env.HUB_RENDER_DIR)
			writeFileSync(
				`${process.env.HUB_RENDER_DIR}/5.5-${label}.txt`,
				text + "\n",
			);
		return text;
	}
	return { cfg, discovery, picker, key, render };
}
await test("version wildcard is singular and preview-only families are not suggested",()=>{
	const {cfg,discovery,key,render}=fixture();
	discovery.builtinProviders[0]!.models=[model("claude-opus-preview")];
	assert.doesNotMatch(render(),/latest\/opus/);
	key("n",..."test",down,right,down,..."gpt-*-sol*",enter);
	assert.equal(cfg.aliases!.length,0);
	assert.match(render(),/at most one/);
});
await test("suggestions are inert, editable after adoption and reoffered only after deletion", async () => {
	const { cfg, key, render, picker } = fixture();
	assert.match(render("empty"), /No owned aliases/);
	assert.match(render(), /▶.*latest\/opus/);
	key("a");
	assert.equal(cfg.aliases!.length, 1);
	assert.match(render("adopted"), /new sessions start/);
	assert.equal(loadConfig().aliases?.length, 0);
	key("e", clear, ..."my/cheap", enter);
	assert.equal(cfg.aliases![0]!.name, "my/cheap");
	assert.doesNotMatch(render("list"), /latest\/opus/);
	key("d");
	assert.match(render(), /latest\/opus/);
	key(enter, "A");
	assert.equal(cfg.aliases!.length, 8);
	assert.equal(loadConfig().aliases?.length, 0);
	key("s");
	await new Promise((r) => setImmediate(r));
	assert.equal(loadConfig().aliases!.length, 8);
	assert.deepEqual(
		picker.get("latest")?.sort(),
		cfg.aliases!.map((a) => a.name.split("/")[1]!).sort(),
	);
});
await test("alias editor validates, previews skips and picker/model effects, commits only on Enter", () => {
	const { cfg, key, render } = fixture();
	key("n");
	assert.match(render(), /latest\/█/);
	key(enter);
	assert.match(render(), /New alias/);
	key(clear, ..."anthropic/me", down, right, down, ..."gpt-image-*");
	assert.match(render(), /real provider|reserved provider/);
	key(enter);
	assert.equal(cfg.aliases!.length, 0);
	key("\x1b[A", "\x1b[A", clear, ..."image", down, down);
	const text = render("live");
	for (const want of [
		"Resolves to",
		"gpt-image-2.6",
		"2.6-flare",
		"not a version",
		"gpt-image-*-flare",
		"image · now gpt-image-2.6",
		"turns it on",
	])
		assert.ok(text.includes(want), want);
	key(" ");
	assert.match(render(), /spaces/);
	key(enter);
	assert.equal(cfg.aliases!.length, 0);
	key("\x7f", enter);
	assert.equal(cfg.aliases![0]?.name, "latest/image");
	key("n", ..."image", down, down, ..."x");
	assert.match(render(), /already exists|duplicate alias/);
	key(esc, "e", down, down, clear, ..."no-*");
	assert.match(render("no-match"), /no match/);
	key(esc);
	assert.equal(cfg.aliases![0]?.pattern, "gpt-image-*");
});
await test("provider off and exclude stay saved but out of picker; reasons visible", async () => {
	for (const [off, excludes, why] of [
		[true, [], "provider off"],
		[false, ["claude-*"], "all excluded"],
	] as const) {
		const { cfg, key, render, picker } = fixture(off, [...excludes]);
		key("a");
		assert.ok(render(off ? "provider-off" : "excluded").includes(why));
		if (!off) assert.ok(render().includes("claude-*"));
		key("s");
		await new Promise((r) => setImmediate(r));
		assert.equal(loadConfig().aliases?.length, 1);
		assert.ok(!picker.has("latest"));
		assert.equal(cfg.builtinProviders.anthropic?.enabled, !off);
	}
});
done("hub-aliases");
