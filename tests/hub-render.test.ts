import { done, plain, test } from "./_env.ts";
import assert from "node:assert/strict";
import { visibleWidth } from "@earendil-works/pi-tui";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { readFileSync, writeFileSync } from "node:fs";
import {
	DISCOVERY_CACHE_PATH,
	discoveryNamespace,
	writeDiscoveryCache,
} from "../src/cache.ts";
import { registerCommands } from "../src/commands.ts";
import { loadConfig, saveConfig } from "../src/config.ts";
import type { Discovery, DiscoveryCustomEntry } from "../src/fetch-models.ts";
import { buildHub } from "../src/ui-hub/hub.ts";

globalThis.fetch = async () => {
	throw Error("offline test");
};

const theme = { fg: (_: string, s: string) => s, bold: (s: string) => s };
const model = (id: string): DiscoveryCustomEntry => ({
	id,
	name: id,
	api: "openai-completions",
	suggestedProvider: "alpha",
	ownedBy: "test",
	reasoning: false,
	contextWindow: 1000,
	maxTokens: 100,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
});
function fixture() {
	const cfg = loadConfig();
	cfg.proxy = {
		endpoint: "http://proxy.test/v1",
		apiKey: "test",
		providerPrefix: "proxy",
	};
	cfg.builtinProviders = {};
	cfg.customProviders = {
		alpha: {
			api: "openai-completions",
			models: [model("pin")],
			include: ["a-*"],
		},
		beta: { api: "openai-completions", models: [], include: ["b-*"] },
	};
	const discovery: Discovery = {
		source: "well-known",
		upstreamTotal: 10,
		builtinProviders: [],
		upstreamVersion: null,
		serverDiscoveryExcludes: [],
		customPool: [
			"pin",
			"b-1",
			...Array.from({ length: 8 }, (_, i) => `a-${i}`),
		].map(model),
	};
	return { cfg, discovery };
}
const ctx = {
	sessionManager: { getSessionId: () => undefined },
} as unknown as ExtensionCommandContext;
function hub(data = fixture()) {
	let closes = 0;
	const component = buildHub({
		...data,
		ctx,
		pi: {
			registerProvider() {},
			unregisterProvider() {},
		} as unknown as ExtensionAPI,
		tui: { rows: 24, requestRender() {} },
		theme,
		done: () => closes++,
	});
	return {
		render: (w = 80) => component.render(w).map(plain),
		key: (k: string) => component.handleInput(k),
		closes: () => closes,
	};
}
await test("each tab and both borders fit at 60/80/120/170; notice below 60", () => {
	const h = hub();
	for (const k of ["1", "2", "3", "4", "5"]) {
		h.key(k);
		for (const w of [60, 80, 120, 170]) {
			const lines = h.render(w);
			assert.ok(
				lines.every((l) => visibleWidth(l) === w),
				`tab ${k} width ${w}`,
			);
			assert.equal(lines.length, 18);
			assert.ok(lines[1]!.includes(`[${k} `));
			assert.ok(lines.at(-1)!.endsWith("╯"));
		}
	}
	assert.match(h.render(50).join(""), /60.*q/);
	assert.ok(h.render(50).every((l) => visibleWidth(l) <= 50));
});
await test("Tab cycles both ways and help returns without acting", () => {
	const h = hub();
	h.key("\x1b[Z");
	assert.match(h.render()[1]!, /\[5 Diag\]/);
	h.key("\t");
	assert.match(h.render()[1]!, /\[1 Models\]/);
	h.key("3");
	const before = h.render();
	h.key("?");
	const help = h.render().join("\n");
	for (const part of [
		"How it works",
		"pins beat excludes",
		"session",
		"Keys on Usage",
		"Everywhere",
		"save and apply",
	])
		assert.ok(help.includes(part), part);
	h.key("q");
	assert.deepEqual(h.render(), before);
	h.key("q");
	assert.equal(h.closes(), 1);
});
await test("concrete bounded diff; only explicit discard closes a dirty draft", () => {
	const h = hub();
	for (let i = 0; i < 6; i++) for (const k of ["+", `z${i}`, "\r"]) h.key(k);
	assert.match(h.render()[0]!, /6 unsaved/);
	assert.match(h.render()[1]!, /save: \+\d+ \w+/);
	assert.doesNotMatch(h.render()[1]!, /…/, "the after-save summary fits beside five tabs");
	h.key("q");
	h.key("q");
	assert.equal(h.closes(), 0);
	const modal = h.render().join("\n");
	assert.match(modal, /z0/);
	assert.match(modal, /z4/);
	assert.match(modal, /… 1 more/);
	h.key("\x1b");
	assert.doesNotMatch(h.render().join("\n"), /discard and close/);
	h.key("q");
	h.key("d");
	assert.equal(h.closes(), 1);
});
await test("dirty save and close applies once and persists the rule", async () => {
	const h = hub();
	for (const key of ["+", "z-*", "\r", "q", "s"]) h.key(key);
	await new Promise((r) => setImmediate(r));
	assert.equal(h.closes(), 1);
	assert.ok(loadConfig().customProviders.alpha?.include?.includes("z-*"));
});
await test("text entry owns ? and q and has no global hints", () => {
	const h = hub();
	h.key("/");
	for (const k of ["?", "q", "s", "4", "\t"]) h.key(k);
	const lines = h.render();
	assert.doesNotMatch(lines.at(-1)!, /q close|\? keys/);
	assert.match(lines.at(-2)!, /apply.*clear/);
	assert.equal(h.closes(), 0);
});
await test("too-narrow notice owns the keyboard even when resizing during text entry", () => {
	const h = hub();
	h.render(80);
	h.key("/");
	h.render(50);
	h.key("q");
	assert.equal(h.closes(), 1);
});
await test("refresh registers the saved config, never the unsaved draft, and keeps the unsaved marker", async () => {
	const data = fixture();
	saveConfig(data.cfg);
	const registered = new Map<string, string[]>();
	const pi = {
		registerProvider(name: string, c: { models?: Array<{ id: string }> }) {
			registered.set(
				name,
				(c.models ?? []).map((m) => m.id),
			);
		},
		unregisterProvider(name: string) {
			registered.delete(name);
		},
	} as unknown as ExtensionAPI;
	const before = globalThis.fetch;
	globalThis.fetch = async (url) =>
		String(url).endsWith("/v1/models")
			? Response.json({
					data: ["pin", "a-0", "b-1"].map((id) => ({ id, owned_by: "test" })),
				})
			: new Response(null, { status: 404 });
	try {
		let closes = 0;
		const h = buildHub({
			...data,
			ctx,
			pi,
			tui: { rows: 24, requestRender() {} },
			theme,
			done: () => closes++,
		});
		for (const k of ["/", "pin", "\r"]) h.handleInput(k);
		h.handleInput(" "); // unpin `pin` in the draft only
		h.handleInput("r");
		for (let i = 0; i < 200 && !/refreshed/.test(plain(h.render(80)[0]!)); i++)
			await new Promise((r) => setImmediate(r));
		assert.deepEqual(
			registered.get("alpha"),
			["pin", "a-0"],
			"saved pin stays registered",
		);
		const header = plain(h.render(80)[0]!);
		assert.match(header, /1 unsaved.*refreshed/, header);
		// Discarding the draft leaves the registry matching the file on disk.
		h.handleInput("q");
		h.handleInput("d");
		assert.equal(closes, 1);
		assert.deepEqual(
			loadConfig().customProviders.alpha?.models.map((m) => m.id),
			["pin"],
		);
		assert.deepEqual(registered.get("alpha"), ["pin", "a-0"]);
	} finally {
		globalThis.fetch = before;
	}
});

await test("refresh in a clean hub registers what is saved now, not the copy loaded when it opened", async () => {
	const data = fixture();
	saveConfig(data.cfg);
	const registered = new Map<string, string[]>();
	const pi = {
		registerProvider(name: string, c: { models?: Array<{ id: string }> }) {
			registered.set(
				name,
				(c.models ?? []).map((m) => m.id),
			);
		},
		unregisterProvider(name: string) {
			registered.delete(name);
		},
	} as unknown as ExtensionAPI;
	const h = buildHub({
		...data,
		ctx,
		pi,
		tui: { rows: 24, requestRender() {} },
		theme,
		done() {},
	});
	// Another session saves a config without alpha's pin while this hub is open.
	const saved = loadConfig();
	saved.customProviders.alpha!.models = [];
	saveConfig(saved);
	const before = globalThis.fetch;
	globalThis.fetch = async (url) =>
		String(url).endsWith("/v1/models")
			? Response.json({
					data: ["pin", "a-0"].map((id) => ({ id, owned_by: "test" })),
				})
			: new Response(null, { status: 404 });
	try {
		h.handleInput("r");
		for (let i = 0; i < 200 && !/refreshed/.test(plain(h.render(80)[0]!)); i++)
			await new Promise((r) => setImmediate(r));
		assert.deepEqual(
			registered.get("alpha"),
			["a-0"],
			"the pin removed on disk is not registered",
		);
	} finally {
		globalThis.fetch = before;
	}
});

await test("refresh does not apply when the saved proxy changed during the request", async () => {
	const data = fixture();
	saveConfig(data.cfg);
	const registered = new Map<string, string[]>();
	const pi = {
		registerProvider(name: string, c: { models?: Array<{ id: string }> }) {
			registered.set(
				name,
				(c.models ?? []).map((m) => m.id),
			);
		},
		unregisterProvider(name: string) {
			registered.delete(name);
		},
	} as unknown as ExtensionAPI;
	const h = buildHub({
		...data,
		ctx,
		pi,
		tui: { rows: 24, requestRender() {} },
		theme,
		done() {},
	});
	const before = globalThis.fetch;
	globalThis.fetch = async (url) => {
		if (!String(url).endsWith("/v1/models"))
			return new Response(null, { status: 404 });
		// Another session switches the key while this catalogue is in flight.
		const saved = loadConfig();
		saved.proxy.apiKey = "another-key";
		saveConfig(saved);
		return Response.json({
			data: ["pin", "a-0"].map((id) => ({ id, owned_by: "test" })),
		});
	};
	try {
		h.handleInput("r");
		for (
			let i = 0;
			i < 200 && !/refreshed|refresh failed/.test(plain(h.render(80)[0]!));
			i++
		)
			await new Promise((r) => setImmediate(r));
		assert.equal(
			registered.size,
			0,
			"a catalogue fetched with the old key is not registered",
		);
		assert.match(plain(h.render(80)[0]!), /refreshed.*not applied/);
	} finally {
		globalThis.fetch = before;
	}
});
// Exercise the actual slash command, namespace lookup, and overlay factory.
async function openOffline(
	cached: boolean,
	inspect: (h: ReturnType<typeof buildHub>) => Promise<void> | void,
) {
	const { cfg, discovery } = fixture();
	if (!cached) cfg.customProviders.alpha!.manual = { pin: "follow", explicit: "on", another: "on", ignored: "follow" };
	cfg.proxy.apiKey = cached ? "cache-key" : "other-key";
	saveConfig(cfg);
	if (cached) {
		writeDiscoveryCache(discoveryNamespace(cfg, cfg.proxy.apiKey), discovery);
		const envelope = JSON.parse(readFileSync(DISCOVERY_CACHE_PATH, "utf8"));
		envelope.savedAt = Date.now() - (4 * 60 + 40) * 60_000;
		writeFileSync(DISCOVERY_CACHE_PATH, JSON.stringify(envelope));
	}
	globalThis.fetch = async () => {
		throw Error("connect ECONNREFUSED 127.0.0.1:8317");
	};
	let command!: (args: string, ctx: ExtensionCommandContext) => Promise<void>;
	registerCommands({
		registerCommand(name: string, spec: { handler: typeof command }) {
			if (name === "cliproxy") command = spec.handler;
		},
		registerProvider() {},
	} as unknown as ExtensionAPI);
	let opened = false;
	await command("", {
		...ctx,
		hasUI: true,
		ui: {
			notify() {},
			custom: async (
				factory: (...args: unknown[]) => ReturnType<typeof buildHub>,
			) => {
				opened = true;
				await inspect(
					factory({ rows: 24, requestRender() {} }, theme, {}, () => {}),
				);
			},
		},
	} as unknown as ExtensionCommandContext);
	assert.ok(opened, "hub must open even when discovery is down");
}
function diagRender(h: ReturnType<typeof buildHub>, name: string) {
	const lines = h.render(80).map(plain);
	assert.equal(lines.length, 18);
	assert.ok(lines.every((l) => visibleWidth(l) === 80));
	const text = lines.join("\n");
	if (process.env.HUB_RENDER_DIR)
		writeFileSync(`${process.env.HUB_RENDER_DIR}/5.6-${name}.txt`, text + "\n");
	assert.doesNotMatch(text, /cache-key|other-key|DO-NOT-LEAK/);
	return text;
}
await test("command opens matching 4:40 cache and refresh replaces cached catalogue", async () => {
	await openOffline(true, async (h) => {
		assert.match(plain(h.render(80)[0]!), /cache.*4:40/);
		for (const k of ["+", "future-*", "\r"])
			h.handleInput(k);
		h.handleInput("5");
		assert.match(diagRender(h, "cached"), /Catalogue[^\n]*cache[^\n]*4:40/);
		globalThis.fetch = async (url) =>
			String(url).endsWith("/v1/models")
				? Response.json({ data: [{ id: "fresh-model", owned_by: "test" }] })
				: new Response(null, { status: 404 });
		h.handleInput("r");
		await new Promise((r) => setImmediate(r));
		const lines = plain(h.render(80).join("\n"));
		assert.doesNotMatch(lines, /cache.*4:40/);
		assert.match(lines, /Catalogue[^\n]*live/);
		assert.match(lines, /unsaved/);
		assert.ok(!loadConfig().customProviders.alpha?.include?.includes("future-*"));
		h.handleInput("1");
		assert.match(plain(h.render(80).join("\n")), /fresh-model/);
	});
});
await test("command rejects another key's cache; Models shows retry, other tabs still work", async () => {
	await openOffline(false, (h) => {
		const lines = () => plain(h.render(80).join("\n"));
		for (const tab of ["1"]) {
			h.handleInput(tab);
			const page = diagRender(h, "offline-" + tab);
			for (const text of [
				"ECONNREFUSED",
				"r retry",
				"saved setup is untouched",
				"No matching cache",
				"2 models by hand",
				"2 rules",
				"4 Settings",
				"5 Diag",
			])
				assert.ok(page.includes(text), text);
		}
		h.handleInput("3");
		assert.match(lines(), /Fetching usage/);
		h.handleInput("5");
		const diag = diagRender(h, "unreachable");
		assert.match(diag, /✗ Proxy/);
		assert.match(diag, /Catalogue[^\n]*unavailable/);
		assert.doesNotMatch(diag, /0 models/);
		assert.match(diag, /API key.*resolves/);
		h.handleInput("\r");
		assert.match(lines(), /\[4 Settings\]/);
	});
});
// Walk the checks and their Selected details in the actual hub frame.
function diagnostics(
	data: ReturnType<typeof fixture>,
	dump?: { row: number; name: string },
): string {
	const h = hub(data);
	h.key("5");
	const lines = new Set<string>();
	for (let check = 0; check < 10; check++) {
		for (let detail = 0; detail < 8; detail++) {
			const frame = h.render(80);
			assert.ok(frame.every((l) => visibleWidth(l) === 80));
			if (dump?.row === check && !detail && process.env.HUB_RENDER_DIR)
				writeFileSync(
					`${process.env.HUB_RENDER_DIR}/5.6-${dump.name}.txt`,
					frame.join("\n") + "\n",
				);
			for (const line of frame) lines.add(line);
			h.key("\x1b[C");
		}
		h.key("j");
	}
	return [...lines].join("\n");
}
await test("Diagnostics counts every pattern against its own candidates and warns on zero", () => {
	const data = fixture();
	data.cfg.builtinProviders.openai = {
		enabled: true,
		models: [],
		include: ["gpt-*", "o9-*"],
		exclude: ["gpt-2"],
	};
	data.discovery.builtinProviders.push({
		name: "openai",
		api: "openai-completions",
		models: [1, 2, 3].map((i) => model(`gpt-${i}`)),
	});
	const text = diagnostics(data, { row: 5, name: "zero-match-rule" });
	assert.match(text, /include gpt-\*.*3 matches/);
	assert.match(text, /⚠.*include o9-\*.*0 matches/);
	assert.match(text, /exclude gpt-2.*1 match/);
});
await test("Diagnostics names the losing group's model and winning owner", () => {
	const data = fixture();
	data.cfg.customProviders = {
		"corp-a": { api: "openai-completions", models: [], include: ["glm-*"] },
		"corp-b": { api: "openai-completions", models: [], include: ["glm-*"] },
	};
	data.discovery.customPool = [model("glm-4.7")];
	assert.match(
		diagnostics(data, { row: 7, name: "ownership-conflict" }),
		/corp-b.*glm-4\.7.*owned by corp-a/,
	);
});
await test("an explicit duplicate owner is a conflict even without an include rule", () => {
	const data = fixture();
	data.cfg.customProviders.beta!.models = [model("pin")];
	assert.match(diagnostics(data), /beta: pin owned by alpha/);
});
await test("retry cannot relabel another key's in-memory catalogue as cached", async () => {
	const data = fixture();
	saveConfig(data.cfg);
	const h = hub(data);
	const next = loadConfig();
	next.proxy.apiKey = "changed-key";
	saveConfig(next);
	globalThis.fetch = async () => {
		throw Error("ECONNREFUSED DO-NOT-LEAK");
	};
	h.key("r");
	await new Promise((r) => setImmediate(r));
	for (const k of ["1", "5"]) {
		h.key(k);
		const page = h.render().join("\n");
		assert.match(page, /unavailable/);
		assert.doesNotMatch(page, /cache 0:00|a-0|DO-NOT-LEAK/);
	}
});
await test("Diagnostics labels local discovery excludes by catalogue source", () => {
	const data = fixture();
	data.cfg.discoveryExcludes = ["private/*"];
	assert.match(
		diagnostics(data),
		/discoveryExcludes.*not applied[\s\S]*private\/\*/,
	);
	data.discovery.source = "v1-models";
	assert.match(
		diagnostics(data),
		/discoveryExcludes[^\n]*[( ]applied[\s\S]*private\/\*/,
	);
});
await test("Diagnostics explains empty conflict and pattern sections", () => {
	const data = fixture();
	data.cfg.customProviders = {};
	data.cfg.discoveryExcludes = [];
	const text = diagnostics(data);
	assert.match(text, /Conflicts +none/);
	assert.match(text, /Rules +none/);
});
await test("Selected identifies a failed alias and opens its fixing tab", () => {
	const data = fixture();
	data.cfg.aliases = [
		{ name: "latest/gemini", provider: "alpha", pattern: "gemini-9-*" },
	];
	data.cfg.proxy.apiKey = "DO-NOT-LEAK";
	const h = buildHub({
		...data,
		ctx,
		pi: {} as ExtensionAPI,
		theme,
		tui: { rows: 24, requestRender() {} },
		done() {},
	});
	h.handleInput("5");
	for (let i = 0; i < 6; i++) h.handleInput("j");
	const text = diagRender(h, "problem-link");
	assert.match(text, /▶ ⚠ Aliases/);
	assert.match(text, /latest\/gemini.*not in \/model/);
	assert.match(text, /2 opens Aliases/);
	h.handleInput("\r");
	assert.match(plain(h.render(80)[1]!), /\[2 Aliases\]/);
});
await test("Diag Enter repairs the selected detail in its own provider", () => {
	const data = fixture();
	data.cfg.customProviders.beta!.include = ["dead-*", "pin"];
	data.cfg.aliases = [{name:"latest/beta", provider:"beta", pattern:"missing-*"}];
	const h = hub(data);
	for (const [row, expected] of [[5, /❯  rules  ⊕ dead-\*/], [6, /❯  latest\/beta/], [7, /❯ ○ pin +⊘ owned by alpha/]] as const) {
		h.key("5");
		for(let i=0;i<10;i++) h.key("k");
		for(let i=0;i<row;i++) h.key("j");
		h.render(); h.key("\r");
		assert.match(h.render().join("\n"), expected);
	}
});
await test("healthy checks distinguish an unused key and show saved registrations", () => {
	const data = fixture();
	const h = buildHub({
		...data,
		ctx,
		pi: {} as ExtensionAPI,
		theme,
		tui: { rows: 24, requestRender() {} },
		done() {},
	});
	h.handleInput("5");
	const top = diagRender(h, "healthy");
	for (let i=0;i<10;i++) h.handleInput("j");
	const text = top + "\n" + diagRender(h,"healthy-end");
	for (const label of [
		"✓ Proxy",
		"✓ API key",
		"– Usage key",
		"✓ Catalogue",
		"✓ In /model",
		"✓ Rules",
		"Conflicts",
		"Proxy hides",
		"Extension",
		"Selected",
	])
		assert.ok(text.includes(label), label);
});
if (process.env.HUB_RENDER_DIR) {
	const h = hub();
	const dump = (name: string) =>
		writeFileSync(
			`${process.env.HUB_RENDER_DIR}/5.1-${name}.txt`,
			h.render().join("\n") + "\n",
		);
	for (const [i, name] of [
		"models",
		"aliases",
		"usage",
		"settings",
		"diag",
	].entries()) {
		h.key(String(i + 1));
		dump(name);
	}
	h.key("1");
	h.key("?");
	dump("help");
	h.key("q");
	for (let i = 0; i < 6; i++)
		for (const k of ["+", `demo-${i}`, "\r"]) h.key(k);
	h.key("q");
	dump("close");
}
done("hub-render");
