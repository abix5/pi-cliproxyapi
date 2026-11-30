import { test, done } from "./_env.ts";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { CONFIG_DIR, CONFIG_PATH, loadConfig, saveConfig } from "../src/config.ts";
import { applyAll } from "../src/apply.ts";
import { setLogSink } from "../src/log.ts";
import { historyDirectory } from "../src/alias-history.ts";
import { resolveSelection } from "../src/model-filter.ts";
import { registerAliasPin } from "../src/aliases.ts";
import { CASES } from "./apply-backcompat.cases.ts";
const golden = JSON.parse(readFileSync(new URL("./apply-backcompat.golden.json", import.meta.url), "utf8"));
const pi = { registerProvider() {}, unregisterProvider() {} };
const prepare = (i = 0) => {
	rmSync(CONFIG_DIR, { recursive: true, force: true });
	mkdirSync(CONFIG_DIR, { recursive: true });
	writeFileSync(CONFIG_PATH, JSON.stringify(CASES[i].cfg));
	return { cfg: loadConfig(), d: structuredClone(CASES[i].discovery) };
};
const apply = (cfg, d, extra = {}) => applyAll(pi, cfg, d, { live: true, ...extra });
const seed = (cfg) =>
	JSON.parse(
		readFileSync(historyDirectory(cfg.proxy.endpoint, cfg.proxy.apiKey) + "/upgrade.json", "utf8"),
	).seed;
for (const i of [0, 1, 2, 3])
	await test(`legacy alias subset and entire concrete seed equal release golden ${i}`, async () => {
		const { cfg, d } = prepare(i);
		d.aliases ??= [];
		const report = await apply(cfg, d);
		const registrations = golden[i].calls.filter((c) => c.op === "register");
		assert.deepEqual(
			loadConfig().aliases.map((a) => a.name),
			registrations.find((c) => c.name === "latest")?.config.models.map((m) => "latest/" + m.id) ??
				[],
		);
		assert.deepEqual(
			seed(cfg)
				.map((k) => `${k.provider}/${k.id}`)
				.sort(),
			registrations
				.filter((c) => c.name !== "latest")
				.flatMap((c) => c.config.models.map((m) => c.name + "/" + m.id))
				.sort(),
		);
		if (i === 0) {
			assert.deepEqual(
				cfg.aliases.map((a) => a.pattern),
				["claude-opus-*", "gpt-5.4", "glm-5"],
			);
			assert.match(report.migration, /latest\/gpt.*latest\/glm/);
		}
	});
await test("upgrade retains the actual legacy picker for an upstream-prefixed target", async () => {
	const {cfg,d} = prepare(2);
	const id = "claude/claude-opus-5-5";
	cfg.builtinProviders.anthropic.models = [id];
	d.builtinProviders[0].models = [{...d.builtinProviders[0].models[0], id}];
	d.aliases = [{alias:"opus",provider:"claude",model:id}];
	saveConfig(cfg);
	const selectable = new Set();
	const recorder = {...pi, registerProvider(name, config) {
		for (const model of config.models) selectable.add(`${name}/${model.id}`);
	}};
	const report = await applyAll(recorder,cfg,d,{live:true});
	assert.ok(selectable.has(`anthropic/${id}`));
	assert.ok(selectable.has("latest/opus"));
	assert.match(report.migration, /exact-id fallback/);
	assert.equal(loadConfig().aliases[0].pattern,id);
});
await test("all eight known names and valid non-table glob; only exact fallbacks are reported", async () => {
	const { cfg, d } = prepare();
	d.aliases = [];
	cfg.builtinProviders = {};
	cfg.customProviders = {};
	for (const [provider, key, families] of [
		["anthropic", "claude", ["opus", "sonnet", "haiku", "fable"]],
		["openai", "codex", ["astra", "sol", "terra", "luna"]],
	]) {
		const models = families.map((s) => (provider === "openai" ? `gpt-6-${s}` : `claude-${s}-1`));
		d.builtinProviders.find((p) => p.name === provider).models = models.map((id) => ({ id, name: id }));
		cfg.builtinProviders[provider] = { enabled: true, models };
		families.forEach((s, i) =>
			d.aliases.push({
				alias: provider === "openai" ? `gpt-${s}` : s,
				provider: key,
				model: models[i],
			}),
		);
	}
	d.aliases.push({ alias: "custom", model: "gpt-6-sol", provider: "codex", pattern: "gpt-*-sol" });
	saveConfig(cfg);
	const report = await apply(cfg, d);
	assert.equal(loadConfig().aliases.length, 9);
	assert.deepEqual(cfg.aliases.at(-1), {
		name: "latest/custom",
		provider: "openai",
		pattern: "gpt-*-sol",
	});
	assert.doesNotMatch(report.migration, /fallback/i);
});
await test("latest collision; cached, plain and absent-evidence catalogues do not commit pending save", async () => {
	const { cfg, d } = prepare();
	saveConfig(cfg);
	await apply(cfg, d, { live: false, fetchedAt: Date.now() });
	await apply(cfg, { ...d, source: "v1-models" });
	await apply(cfg, { ...d, aliases: undefined });
	assert.equal(loadConfig().aliases, undefined);
	cfg.customProviders.latest = { api: "openai-completions", models: [{ id: "glm-5" }] };
	saveConfig(cfg);
	await apply(cfg, d);
	assert.deepEqual(loadConfig().aliases, []);
	assert.ok(seed(cfg).some((k) => k.provider === "latest"));
});
await test("interruption after seed and before commit leaves pending config; retry reuses original snapshot", async () => {
	const { cfg, d } = prepare(3);
	const { migrateAliases } = await import("../src/alias-migration.ts");
	assert.throws(
		() =>
			migrateAliases(cfg, d, historyDirectory(cfg.proxy.endpoint, cfg.proxy.apiKey), () => {
				throw Error("disk full");
			}),
		/disk full/,
	);
	assert.equal(cfg.aliases, undefined);
	assert.equal(loadConfig().aliases, undefined);
	const before = seed(cfg);
	const changed = { ...d, aliases: [] };
	const report = await apply(loadConfig(), changed);
	assert.match(report.migration, /2 latest/);
	assert.deepEqual(seed(cfg), before);
	const saved = loadConfig();
	saved.aliases = saved.aliases.filter((a) => a.name !== "latest/opus");
	saveConfig(saved);
	assert.equal((await apply(loadConfig(), d)).migration, undefined);
	assert.deepEqual(
		loadConfig().aliases.map((a) => a.name),
		["latest/glm"],
	);
});
await test("failed seed write publishes nothing; retry notifies only after config and full seed can be read", async () => {
	const { cfg, d } = prepare();
	const dir = historyDirectory(cfg.proxy.endpoint, cfg.proxy.apiKey);
	mkdirSync(dir, { recursive: true });
	rmSync(dir, { recursive: true });
	writeFileSync(dir, "not a directory");
	const notices = [];
	setLogSink({ notify: () => {} }); // flush earlier startup notices
	setLogSink({
		notify: (text, level) => {
			if (level === "info") notices.push({ text, aliases: loadConfig().aliases, seed: seed(cfg) });
		},
	});
	try {
		for (const options of [{live:true}, {fetchedAt:Date.now()}]) {
			const report = await applyAll(pi,cfg,d,options);
			assert.deepEqual(report.registered.map(p=>p.provider), golden[0].calls.filter(c=>c.op==="register").map(c=>c.name));
		}
		assert.deepEqual(notices, []);
		assert.equal(loadConfig().aliases, undefined);
		rmSync(dir);
		await apply(cfg, d);
		assert.equal(notices.length, 1);
		assert.equal(notices[0].aliases.length, 3);
		assert.deepEqual(notices[0].seed, seed(cfg));
		assert.match(notices[0].text, /latest\/gpt → gpt-5.4, latest\/glm → glm-5/);
		await apply(loadConfig(), d);
		assert.equal(notices.length, 1);
	} finally {
		setLogSink(null);
	}
});
await test("invalid prepare stays pending; a corrupt binding does not suppress intact history", async () => {
	const {cfg,d} = prepare();
	const dir = historyDirectory(cfg.proxy.endpoint,cfg.proxy.apiKey);
	mkdirSync(dir,{recursive:true});
	writeFileSync(`${dir}/upgrade.json`, '{"aliases":[],"fallback":[]}');
	const report = await apply(cfg,d);
	assert.equal(loadConfig().aliases,undefined);
	assert.ok(report.registered.some(p=>p.provider==="latest"));
	rmSync(`${dir}/upgrade.json`);
	await apply(cfg,d);
	writeFileSync(`${dir}/bound-${"0".repeat(64)}.json`,"{");
	const {readBindings} = await import("../src/alias-history.ts");
	assert.deepEqual(readBindings(dir,true), seed(cfg));
	assert.ok((await apply(cfg,d)).registered.length);
});
await test("unrelated save from a pending draft cannot remove the later committed import", async () => {
	const { cfg, d } = prepare();
	const draft = structuredClone(cfg);
	await apply(cfg, d);
	draft.refreshIntervalMinutes = 8;
	saveConfig(draft);
	assert.deepEqual(loadConfig().aliases, cfg.aliases);
	assert.equal(loadConfig().refreshIntervalMinutes, 8);
});
await test("migration adds only aliases to the disk document (including unknown forward-compatible settings)", async () => {
	const { cfg, d } = prepare(2);
	const raw = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
	raw.extra = { untouched: 9 };
	raw.proxy.extra = "keep";
	writeFileSync(CONFIG_PATH, JSON.stringify(raw));
	await apply(cfg, d);
	const { aliases, ...rest } = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
	assert.equal(aliases.length, 1);
	assert.deepEqual(rest, raw);
});
await test("after restart legacy family-only row is kept for resume; unseen intermediate is not", async () => {
	const { cfg, d } = prepare(3);
	await apply(cfg, d);
	const later = structuredClone(d);
	later.builtinProviders[0].models.push(
		{ ...later.builtinProviders[0].models[0], id: "claude-opus-4-8" },
		{ ...later.builtinProviders[0].models[0], id: "claude-opus-4-9" },
	);
	const c = loadConfig();
	const calls = new Map(),
		events = new Map(),
		pins = [];
	const recorder = {
		on: (k, h) => events.set(k, h),
		registerProvider: (n, c) => calls.set(n, c),
		unregisterProvider() {},
		setModel: async (m) => {
			pins.push(m);
			return true;
		},
	};
	registerAliasPin(recorder);
	await applyAll(recorder, c, later);
	const rows = resolveSelection(c, later).builtin.get("anthropic");
	assert.equal(rows.find((r) => r.id === "claude-opus-4-6").reason, "kept");
	assert.equal(rows.find((r) => r.id === "claude-opus-4-8").on, false);
	assert.equal(rows.find((r) => r.id === "claude-opus-4-9").reason, "alias");
	const ctx = {
		model: { provider: "anthropic", id: "claude-opus-4-6" },
		modelRegistry: { find: (provider, id) => ({ provider, id }) },
	};
	assert.ok(calls.get("anthropic").models.some((m) => m.id === ctx.model.id));
	await events.get("session_start")({ reason: "resume" }, ctx);
	assert.deepEqual(pins, []);
	await events.get("model_select")({ model: { provider: "latest", id: "opus" } }, ctx);
	assert.deepEqual(pins, [{ provider: "anthropic", id: "claude-opus-4-9" }]);
});
done("alias-migration");
