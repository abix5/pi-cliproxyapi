// Models "Preview agrees with registration": for every provider, the rows the
// resolver shows as on are exactly the models applyAll registers — including
// groups and built-ins whose API cannot be registered at all.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";

import { applyAll } from "../src/apply.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { CONFIG_DIR, CONFIG_PATH, loadConfig, setManualMark, type ProxyConfig } from "../src/config.ts";
import type { Discovery, DiscoveryCustomEntry } from "../src/fetch-models.ts";
import { resolveSelection } from "../src/model-filter.ts";

const entry = (id: string) => ({
	id,
	name: id,
	reasoning: false,
	contextWindow: 128_000,
	maxTokens: 32_000,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
});
const poolEntry = (id: string, api: DiscoveryCustomEntry["api"]): DiscoveryCustomEntry => ({
	...entry(id),
	api,
	suggestedProvider: "x",
	ownedBy: "x",
});

function disc(builtin: Record<string, string[]>, pool: DiscoveryCustomEntry[]): Discovery {
	return {
		source: "well-known",
		upstreamVersion: null,
		builtinProviders: Object.entries(builtin).map(([name, ids]) => ({
			name,
			api: name === "anthropic" ? "anthropic-messages" : "openai-responses",
			models: ids.map(entry),
		})),
		customPool: pool,
		serverDiscoveryExcludes: [],
		upstreamTotal: 0,
	};
}

function cfg(builtinProviders: Record<string, unknown>, customProviders: Record<string, unknown>): ProxyConfig {
	return {
		proxy: { endpoint: "https://p/v1", apiKey: "k" },
		builtinProviders,
		customProviders,
		discoveryExcludes: ["*:*"],
		overrides: {},
		refreshIntervalMinutes: 0,
		usageCacheTtlMs: 15_000,
	} as unknown as ProxyConfig;
}

/** Registered ids per provider after one apply. */
let lastSkipped: Array<{ provider: string; reason: string }> = [];
async function registered(c: ProxyConfig, d: Discovery): Promise<Map<string, string[]>> {
	const out = new Map<string, string[]>();
	let switches = 0;
	const pi = {
		setModel() { switches++; },
		registerProvider(name: string, config: { models?: Array<{ id: string }> }) {
			out.set(name, (config.models ?? []).map((m) => m.id));
		},
		unregisterProvider(name: string) {
			out.delete(name);
		},
	};
	lastSkipped = (await applyAll(pi as never, c, d)).skipped;
	assert.equal(switches, 0, "registration must not switch a concrete session");
	if (c.aliases?.some(a=>a.name === "latest/tool")) {
		const alias = resolveSelection(c,d).aliases.get("latest/tool");
		assert.deepEqual(out.get("latest") ?? [], alias?.target ? ["tool"] : []);
	}
	out.delete("latest");
	return out;
}

/** Non-empty on-sets per provider, as the hub shows them. */
function shown(c: ProxyConfig, d: Discovery): Map<string, string[]> {
	const sel = resolveSelection(c, d);
	const out = new Map<string, string[]>();
	for (const rows of [sel.builtin, sel.custom])
		for (const [name, rs] of rows) {
			const on = rs.filter((r) => r.on).map((r) => r.id);
			if (on.length > 0) out.set(name, on);
		}
	return out;
}

async function agree(c: ProxyConfig, d: Discovery): Promise<Map<string, string[]>> {
	const reg = await registered(c, d);
	assert.deepEqual(Object.fromEntries(shown(c, d)), Object.fromEntries(reg));
	return reg;
}

await test("an unsupported-API group listing a model does not keep it from a compatible pattern group", async () => {
	const reg = await agree(
		cfg(
			{},
			{
				a: { api: "google-generative-ai", models: [{ id: "test-a" }] },
				b: { api: "openai-completions", models: [], include: ["*"] },
			},
		),
		disc({}, [poolEntry("test-a", "openai-completions")]),
	);
	assert.deepEqual(reg.get("b"), ["test-a"]);
});

await test("an unsupported-API pattern group shows nothing on and does not own the pool entry", async () => {
	const reg = await agree(
		cfg(
			{},
			{
				a: { api: "google-generative-ai", models: [], include: ["*"] },
				b: { api: "openai-completions", models: [], include: ["g-*"] },
			},
		),
		disc({}, [poolEntry("g-1", "google-generative-ai"), poolEntry("o-1", "openai-completions")]),
	);
	assert.equal(reg.has("a"), false);
	assert.match(lastSkipped.find((x) => x.provider === "a")?.reason ?? "", /google-generative-ai.*allowlist/);
});

await test("a built-in whose apiOverride is unsupported shows nothing on", async () => {
	const reg = await agree(
		cfg({ openai: { enabled: true, models: ["gpt-x"], include: ["gpt-*"], apiOverride: "google-generative-ai" } }, {}),
		disc({ openai: ["gpt-x", "gpt-y"] }, []),
	);
	assert.equal(reg.has("openai"), false);
	assert.match(lastSkipped.find((x) => x.provider === "openai")?.reason ?? "", /google-generative-ai.*allowlist/);
});

for (const kind of ["builtin", "custom"] as const) {
 await test(`${kind}: pins beat excludes, only rules turn models off, alias fallback, no placeholder`, async () => {
  const ids = ['v1','v2','v3'];
  const p = {enabled:true, api:'openai-completions', models:[], include:['v2'], exclude:['v1'], manual:{missing:'on', v1:'on'}};
  const c = kind === 'builtin' ? cfg({tools:p},{}) : cfg({},{tools:p});
  const d = kind === 'builtin' ? disc({tools:ids},[]) : disc({}, ids.map(id=>poolEntry(id,'openai-completions')));
  c.aliases = [{name:'latest/tool', provider:'tools', pattern:'v*'}];
  const check = async (target, concrete) => {
   const sel=resolveSelection(c,d), rows=sel[kind].get('tools');
   assert.equal(sel.aliases.get('latest/tool').target,target);
   assert.deepEqual([...((await agree(c,d)).get('tools') ?? [])].sort(),concrete);
   assert.equal(rows.find(r=>r.id==='missing')?.on,false);
   return rows;
  };
  // A pin beats the exclude on v1; the alias picks the newest eligible version.
  let rows=await check('v3',['v1','v2','v3']);
  assert.deepEqual(rows.find(r=>r.id==='v1').overridden,{exclude:['v1']});
  assert.equal(rows.find(r=>r.id==='v1').reason,'pinned');
  // Only a rule turns a model off: excluding v3 moves the alias back to v2.
  p.exclude=['v1','v3']; rows=await check('v2',['v1','v2']);
  assert.equal(rows.find(r=>r.id==='v3').reason,'exclude');
  p.include=[]; rows=await check('v2',['v1','v2']);
  assert.equal(rows.find(r=>r.id==='v2').reason,'alias');
  setManualMark(p,'v1','follow'); rows=await check('v2',['v2']);
  p.enabled=false; p.api='google-generative-ai'; await check(undefined,[]);
 });
}
await test('only eligible manual on owns a pool id; cleared legacy does not claim it', async()=>{
 const group=(models,manual)=>({api:'openai-completions',models,manual});
 const c=cfg({},{bad:{...group([],{v:'on'}),api:'google-generative-ai'},z:group([{id:'v'}],{v:'follow'}),b:group([],{v:'on'}),a:group([],{v:'on'})});
 c.aliases=[]; const d=disc({},[poolEntry('v','openai-completions')]);
 assert.deepEqual(Object.fromEntries(await agree(c,d)),{b:['v']});
 setManualMark(c.customProviders.b,'v','follow');assert.deepEqual(Object.fromEntries(await agree(c,d)),{a:['v']});
 setManualMark(c.customProviders.a,'v','follow');assert.deepEqual(Object.fromEntries(await agree(c,d)),{});
});

await test("partial custom model lists load consistently for preview and apply", async () => {
	mkdirSync(CONFIG_DIR, { recursive: true });
	const valid = { id: "v1", name: "My model", maxTokens: 123 };
	for (const models of [undefined, {}, [null, "bad", valid]]) {
		const raw = cfg({}, { tools: { api: "openai-completions", manual: { v2: "on" }, models } });
		raw.aliases = [];
		writeFileSync(CONFIG_PATH, JSON.stringify(raw));
		const c = loadConfig();
		const d = disc({}, ["v1", "v2"].map(id => poolEntry(id, "openai-completions")));
		assert.deepEqual((await agree(c, d)).get("tools"), Array.isArray(models) ? ["v1", "v2"] : ["v2"]);
		assert.deepEqual(c.customProviders.tools.models, Array.isArray(models) ? [valid] : []);
	}
});
done("preview-agrees.test.ts");
