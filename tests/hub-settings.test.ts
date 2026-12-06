import { test, done, plain } from "./_env.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { visibleWidth } from "@earendil-works/pi-tui";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { registerCommands } from "../src/commands.ts";
import {
	CONFIG_PATH,
	loadConfig,
	resolveConfigValue,
	saveConfig,
} from "../src/config.ts";
import { DISCOVERY_CACHE_PATH } from "../src/cache.ts";
import type { buildHub } from "../src/ui-hub/hub.ts";

type Hub = ReturnType<typeof buildHub>;
const pause = () => new Promise<void>((r) => setImmediate(r));
let rejectApply = false;
const registrations: string[] = [];
const commands = new Map<
	string,
	(s: string, c: ExtensionCommandContext) => Promise<void>
>();
registerCommands({
	registerCommand(
		n: string,
		s: { handler: (s: string, c: ExtensionCommandContext) => Promise<void> },
	) {
		commands.set(n, s.handler);
	},
	registerProvider(p: string) {
		if (rejectApply) throw Error(secret);
		registrations.push(p);
	},
	unregisterProvider() {},
} as unknown as ExtensionAPI);
const secret = "DO-NOT-PRINT-THIS";
const notices: string[] = [];
async function open(
	name: string,
	run: (h: Hub, closed: () => number) => Promise<void>,
	arg = "",
) {
	let count = 0;
	await commands.get(name)!(arg, {
		hasUI: true,
		sessionManager: { getSessionId() {} },
		ui: {
			notify(s: string) {
				notices.push(s);
			},
			async custom(factory: Function) {
				await run(
					factory(
						{ rows: 24, requestRender() {} },
						{ fg: (_: string, s: string) => s, bold: (s: string) => s },
						{},
						() => count++,
					),
					() => count,
				);
			},
		},
	} as unknown as ExtensionCommandContext);
}
const openSettings = (run: (h: Hub, closed: () => number) => Promise<void>) =>
	open("cliproxy", run, "settings");
const render = (h: Hub, name?: string) => {
	const lines = h
		.render(80)
		.map((l) => plain(l.replaceAll("\x1b_pi:c\x07\x1b[7m \x1b[27m", "█")));
	assert.equal(lines.length, 18);
	assert.ok(lines.every((l) => visibleWidth(l) === 80));
	const text = lines.join("\n");
	assert.ok(!text.includes(secret));
	if (name && process.env.HUB_RENDER_DIR)
		writeFileSync(`${process.env.HUB_RENDER_DIR}/5.2-${name}.txt`, text + "\n");
	return text;
};
const down = "\x1b[B",
	enter = "\r",
	esc = "\x1b";
function keys(h: Hub, ...keys: string[]) {
	for (const key of keys) h.handleInput(key);
}
function type(h: Hub, s: string) {
	keys(h, "e", "\x15", ...s, enter);
}
const cat = (id: string) => Response.json({ data: [{ id, owned_by: "test" }] });
await test("first run: both commands open Settings without discovery; edit, cancel and test never persist", async () => {
	let fetches = 0;
	globalThis.fetch = async () => {
		fetches++;
		return cat("draft-only");
	};
	for (const arg of ["", " Settings "])
		await open("cliproxy", async (h, closed) => {
			assert.match(render(h, "first-run"), /Start here[\s\S]*Open 1 Models/);
			assert.equal(fetches, 0);
			keys(h, "e", ..."https://new.test", enter);
			assert.match(render(h, "invalid"), /Endpoint must end in \/v1/);
			keys(h, ..."/v1");
			assert.match(render(h, "field-edit"), /Edit endpoint/);
			keys(h, enter, down);
			type(h, secret);
			keys(h, "e");
			render(h, "masked-edit");
			keys(h, esc);
			keys(h, down);
			type(h, "bad slug");
			assert.match(render(h), /letters.*digits/);
			keys(h, esc);
			type(h, "corp");
			keys(h, "t");
			await pause();
			assert.match(render(h, "tested-success"), /catalogue answered · 1 model/);
			keys(h, "q");
			render(h);
			keys(h, "d");
			assert.equal(closed(), 1);
			assert.ok(!existsSync(CONFIG_PATH));
			assert.ok(!existsSync(DISCOVERY_CACHE_PATH));
			assert.deepEqual(registrations, []);
			fetches = 0;
		}, arg);
	assert.ok(!commands.has("cliproxy-setup"));
});
await test("Settings uses saved connection on refresh, preserves expressions and saves the entire draft", async () => {
	const cfg = loadConfig();
	cfg.proxy = {
		endpoint: "https://saved.test/v1",
		apiKey: "old",
		providerPrefix: "proxy",
	};
	cfg.customProviders.alpha = { api: "openai-completions", models: [] };
	saveConfig(cfg);
	const requests: string[] = [];
	globalThis.fetch = async (url) => {
		requests.push(String(url));
		return String(url).endsWith("/v1/models")
			? cat("one")
			: new Response(null, { status: 404 });
	};
	process.env.HUB_TEST_KEY = secret;
	const path = join(process.env.HOME!, "legacy key");
	writeFileSync(path, "legacy-secret");
	await openSettings(async (h, closed) => {
		assert.match(render(h, "normal"), /\[4 Settings\]/);
		keys(h, "e", "\x15", ..."https://new.test", enter);
		render(h, "invalid");
		keys(h, ..."/v1");
		render(h, "field-edit");
		keys(h, enter, "t");
		await pause();
		assert.match(render(h, "tested-success"), /catalogue answered/);
		keys(h, "1", "+", "one", enter, "4");
		keys(h, down);
		type(h, "$HUB_TEST_KEY");
		keys(h, down, down);
		type(h, "-1");
		assert.match(render(h), /minutes/);
		keys(h, esc);
		type(h, "15");
		type(h, "0");
		keys(h, down);
		type(h, path);
		keys(h, "t");
		await pause();
		assert.match(render(h), /catalogue answered/);
		requests.length = 0;
		keys(h, "r");
		await pause();
		assert.ok(requests.length);
		assert.ok(requests.every((s) => s.startsWith("https://saved.test")));
		assert.equal(loadConfig().proxy.apiKey, "old");
		const disk = readFileSync(CONFIG_PATH, "utf8"),
			cache = readFileSync(DISCOVERY_CACHE_PATH, "utf8"),
			n = registrations.length;
		globalThis.fetch = async () => new Response(secret, { status: 401 });
		keys(h, "t");
		await pause();
		assert.match(render(h, "tested-failure"), /401.*check.*key/i);
		assert.equal(readFileSync(CONFIG_PATH, "utf8"), disk);
		assert.equal(readFileSync(DISCOVERY_CACHE_PATH, "utf8"), cache);
		assert.equal(registrations.length, n);
		globalThis.fetch = async (url, init) => {
			assert.ok(String(url).startsWith("https://new.test"));
			return String(url).endsWith("/v1/models")
				? (assert.equal(
						new Headers(init?.headers).get("Authorization"),
						`Bearer ${secret}`,
					),
					cat("one"))
				: new Response(null, { status: 404 });
		};
		keys(h, "q", "s");
		await pause();
		assert.equal(closed(), 1);
		const out = loadConfig();
		assert.equal(out.proxy.apiKey, "$HUB_TEST_KEY");
		assert.equal(resolveConfigValue(out.proxy.usageKey), "legacy-secret");
		assert.equal(out.refreshIntervalMinutes, 0);
		assert.deepEqual(out.customProviders.alpha?.include, ["one"]);
		assert.ok(registrations.includes("alpha"));
	});
	assert.ok(!notices.join("").includes(secret));
});
await test("late draft test cannot replace result after editing connection", async () => {
	globalThis.fetch = async (url) =>
		String(url).endsWith("/v1/models")
			? cat("one")
			: new Response(null, { status: 404 });
	await openSettings(async (h) => {
		let finish!: (r: Response) => void;
		globalThis.fetch = () => new Promise((r) => (finish = r));
		keys(h, "t");
		type(h, "https://other.test/v1");
		finish(new Response(secret, { status: 401 }));
		await pause();
		assert.doesNotMatch(render(h), /401/);
	});
});
await test("late saved discovery cannot replace the newly saved connection or cache", async () => {
	const urlOf = (u: RequestInfo | URL) => String(u);
	globalThis.fetch = async (u) =>
		urlOf(u).endsWith("/v1/models")
			? cat("before")
			: new Response(null, { status: 404 });
	await open("cliproxy", async (h) => {
		const old = new URL(loadConfig().proxy.endpoint).host;
		let release!: (r: Response) => void;
		globalThis.fetch = async (u) => {
			const url = new URL(String(u));
			if (!url.pathname.endsWith("/v1/models"))
				return new Response(null, { status: 404 });
			if (url.host === old) return new Promise<Response>((r) => (release = r));
			return cat("after-save");
		};
		keys(h, "r");
		await pause();
		keys(h, "4");
		type(h, "https://replacement.test/v1");
		keys(h, "s");
		await pause();
		const cache = readFileSync(DISCOVERY_CACHE_PATH, "utf8");
		assert.match(cache, /after-save/);
		const count = registrations.length;
		release(cat("stale"));
		await pause();
		assert.equal(readFileSync(DISCOVERY_CACHE_PATH, "utf8"), cache);
		assert.equal(registrations.length, count);
		assert.doesNotMatch(render(h), /stale/);
	});
});
await test("commands and their stderr stay masked even on failed resolution", async () => {
	const errors: string[] = [];
	const oldError = console.error;
	console.error = (...parts) => {
		errors.push(parts.join(" "));
	};
	try {
		globalThis.fetch = async (u) =>
			String(u).endsWith("/v1/models")
				? cat("one")
				: new Response(null, { status: 404 });
		await openSettings(async (h, closed) => {
			keys(h, down);
			type(h, `!echo ${secret} >&2; exit 1`);
			keys(h, "t");
			assert.match(render(h), /check the API key/i);
			keys(h, "q", "s");
			await pause();
			assert.equal(closed(), 0);
			assert.match(render(h), /API key does not resolve/);
			assert.ok(!loadConfig().proxy.apiKey.includes(secret));
			type(h, `!printf %s ${secret}`);
			keys(h, "t");
			await pause();
			assert.match(render(h), /catalogue answered/);
			keys(h, "s");
			await pause();
			assert.equal(loadConfig().proxy.apiKey, `!printf %s ${secret}`);
		});
		assert.ok(!errors.join("\n").includes(secret));
		assert.ok(!notices.join("\n").includes(secret));
	} finally {
		console.error = oldError;
	}
});
await test("an apply failure stays open, redacts the error and distinguishes disk from Pi", async () => {
	const cfg = loadConfig();
	cfg.customProviders.alpha = {
		api: "openai-completions",
		models: [],
		include: ["one"],
	};
	saveConfig(cfg);
	globalThis.fetch = async (url) =>
		String(url).endsWith("/v1/models")
			? cat("one")
			: new Response(null, { status: 404 });
	await openSettings(async (h, closed) => {
		keys(h, down, down);
		type(h, "other");
		keys(h, "q");
		rejectApply = true;
		try {
			keys(h, "s");
			await pause();
			assert.equal(closed(), 0);
			assert.match(render(h), /Apply failed · config written/);
			assert.equal(loadConfig().proxy.providerPrefix, "other");
		} finally {
			rejectApply = false;
		}
	});
});
const legacyCfg = () => ({
	proxy:{endpoint:"https://fixture.test/v1",apiKey:"test",providerPrefix:"fixture"},
	builtinProviders:{anthropic:{enabled:true,models:["claude-opus-5-5"]}},customProviders:{}
});
const liveDoc = (id:string) => ({schemaVersion:1,builtinProviders:{anthropic:{models:[{id}]}}});
await test("pending offline alias adoption cannot erase or preempt a live import", async () => {
	writeFileSync(CONFIG_PATH,JSON.stringify(legacyCfg()));
	const id = "claude-opus-5-5";
	globalThis.fetch = async u => String(u).endsWith("/v1/models") ? Response.json({data:[{id,owned_by:"anthropic"}]}) : new Response(null,{status:404});
	await open("cliproxy",async h=>{
		keys(h,"1","?","q","s"); await pause();
		assert.equal(loadConfig().aliases,undefined);
		assert.doesNotMatch(render(h), /unsaved/);
		globalThis.fetch = async () => Response.json({...liveDoc(id),aliases:["opus","private-family"].map(alias=>({alias,provider:"claude",model:id}))});
		keys(h,"r"); await pause();
		assert.ok(loadConfig().aliases?.some(a=>a.name === "latest/private-family"));
		keys(h,"s"); await pause();
		assert.deepEqual(loadConfig().aliases?.map(a=>a.name),["latest/opus","latest/private-family"]);
	});
});
await test("Settings never paints credentials in loaded or pasted endpoint text",async()=>{
	const raw=legacyCfg();
	raw.proxy.endpoint=`https://user:${secret}@example.test/v1?token=${secret}#${secret}`;
	writeFileSync(CONFIG_PATH,JSON.stringify(raw));
	await openSettings(async h=>{
		render(h); keys(h,"e"); render(h);
		keys(h,"\x15",`https://fixture.test/v1?token=${secret}`); render(h);
		keys(h,enter); render(h); keys(h,esc); render(h);
		assert.ok(loadConfig().proxy.endpoint === raw.proxy.endpoint);
	});
});
await test("two refreshes on one saved connection publish only the newer catalogue",async()=>{
	writeFileSync(CONFIG_PATH,JSON.stringify({...legacyCfg(), aliases:[]}));
	globalThis.fetch = async()=>Response.json(liveDoc("initial"));
	await open("cliproxy",async h=>{
		const releases: Array<(r:Response)=>void> = [];
		globalThis.fetch = ()=>new Promise(r=>releases.push(r));
		keys(h,"r","r");
		releases[1]!(Response.json(liveDoc("newer-fixture"))); await pause();
		releases[0]!(Response.json(liveDoc("older-fixture"))); await pause();
		assert.match(render(h), /newer-fixture/);
		assert.match(readFileSync(DISCOVERY_CACHE_PATH,"utf8"),/newer-fixture/);
	});
});
await test("fresh hub previews the real binding journal without registering providers",async()=>{
	const cfg=legacyCfg(), ids=["claude-opus-5-5","claude-opus-5-6","claude-opus-5-7"];
	const alias={name:"latest/opus",provider:"anthropic",pattern:"claude-opus-*"};
	writeFileSync(CONFIG_PATH,JSON.stringify({...cfg,aliases:[alias]}));
	const {historyDirectory,recordBinding}=await import("../src/alias-history.ts");
	recordBinding(historyDirectory(cfg.proxy.endpoint,cfg.proxy.apiKey),{provider:"anthropic",id:ids[1]!,alias:alias.name});
	globalThis.fetch=async()=>Response.json({schemaVersion:1,builtinProviders:{anthropic:{models:ids.map(id=>({id}))}}});
	const before=registrations.length;
	await open("cliproxy",async h=>{
		keys(h,"3"); assert.match(render(h),/3 models · 1 alias/); keys(h,"1");
		assert.match(render(h),/kept/);
		assert.equal(registrations.length,before);
	});
});
await test("established prefixless connection opens Models and saves without inventing a prefix",async()=>{
	const cfg=legacyCfg(); delete (cfg.proxy as {providerPrefix?:string}).providerPrefix;
	writeFileSync(CONFIG_PATH,JSON.stringify({...cfg,aliases:[]}));
	globalThis.fetch=async()=>Response.json(liveDoc("claude-opus-5-5"));
	await open("cliproxy",async h=>{
		assert.match(render(h),/\[1 Models\]/);
		keys(h,"4"); assert.match(render(h),/no prefix/i);
		keys(h,down,down,down); type(h,"11"); keys(h,"s"); await pause();
		assert.equal(loadConfig().refreshIntervalMinutes,11);
		assert.equal(loadConfig().proxy.providerPrefix,undefined);
	});
});
done("hub-settings");
