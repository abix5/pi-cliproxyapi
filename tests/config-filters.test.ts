// Config schema for provider model filters: loading, persistence, README.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { CONFIG_PATH, loadConfig, saveConfig } from "../src/config.ts";
import { applyAll } from "../src/apply.ts";
import { resolveSelection } from "../src/model-filter.ts";
import { setLogSink } from "../src/log.ts";
import { attachModel, detachModel } from "../src/ui-picker/mutate.ts";
import type { ModelEntry, ProviderEntry } from "../src/ui-picker/types.ts";

/** Write `cfg` as the config file in the temp home. */
function writeConfigFile(cfg: unknown): void {
	mkdirSync(dirname(CONFIG_PATH), { recursive: true });
	writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + "\n", "utf8");
}

/** Run `fn` with the log sink capturing warnings and errors. */
function captureWarnings<T>(fn: () => T): { result: T; warnings: string[] } {
	const warnings: string[] = [];
	setLogSink({
		notify(message, type) {
			if (type !== "info") warnings.push(message);
		},
	});
	try {
		return { result: fn(), warnings };
	} finally {
		setLogSink(null);
	}
}

const proxy = { endpoint: "https://proxy.example/v1", apiKey: "sk-test" };

await test("patterns on a built-in provider load without warnings", () => {
	writeConfigFile({
		proxy,
		builtinProviders: {
			anthropic: {
				enabled: true,
				models: [],
				include: ["claude-opus-*"],
				exclude: ["*-preview"],
			},
		},
	});
	const { result: cfg, warnings } = captureWarnings(() => loadConfig());
	assert.deepEqual(warnings, []);
	assert.deepEqual(cfg.builtinProviders.anthropic.include, ["claude-opus-*"]);
	assert.deepEqual(cfg.builtinProviders.anthropic.exclude, ["*-preview"]);
});

await test("patterns on a custom group load without warnings", () => {
	writeConfigFile({
		proxy,
		customProviders: {
			"corp-glm": { api: "openai-completions", models: [], include: ["glm-*"] },
		},
	});
	const { result: cfg, warnings } = captureWarnings(() => loadConfig());
	assert.deepEqual(warnings, []);
	assert.deepEqual(cfg.customProviders["corp-glm"].include, ["glm-*"]);
	assert.equal((cfg.customProviders["corp-glm"].exclude ?? []).length, 0);
});

await test("invalid entries are dropped with one warning each; the rest applies", () => {
	writeConfigFile({
		proxy,
		builtinProviders: {
			openai: { enabled: true, models: [], include: ["gpt-*", 42, "  ", " gpt-*"] },
		},
		customProviders: {
			"corp-glm": { api: "openai-completions", models: [], exclude: [null, "glm-4.?"] },
		},
	});
	const { result: cfg, warnings } = captureWarnings(() => loadConfig());
	assert.deepEqual(cfg.builtinProviders.openai.include, ["gpt-*"]);
	assert.deepEqual(cfg.customProviders["corp-glm"].exclude, ["glm-4.?"]);
	assert.equal(warnings.length, 3, warnings.join("\n"));
	assert.equal(warnings.filter((w) => w.includes("openai") && w.includes("include")).length, 2);
	assert.equal(warnings.filter((w) => w.includes("corp-glm") && w.includes("exclude")).length, 1);
});

await test("a provider without the keys is loaded untouched", () => {
	const entry = { enabled: true, apiOverride: null, models: ["claude-opus-5-5"] };
	writeConfigFile({ proxy, builtinProviders: { anthropic: entry } });
	const { result: cfg, warnings } = captureWarnings(() => loadConfig());
	assert.deepEqual(warnings, []);
	assert.deepEqual(cfg.builtinProviders.anthropic, entry);
	assert.equal(Object.hasOwn(cfg.builtinProviders.anthropic, "include"), false);
	assert.equal(Object.hasOwn(cfg.builtinProviders.anthropic, "exclude"), false);
});

const anthropic: ProviderEntry = {
	kind: "builtin",
	name: "anthropic",
	api: "anthropic-messages",
	subtitle: "",
};
const corpGlm: ProviderEntry = {
	kind: "custom",
	name: "corp-glm",
	api: "openai-completions",
	subtitle: "",
};
const entry = (id: string): ModelEntry => ({
	id,
	name: id,
	suggestedApi: "openai-completions",
	reasoning: true,
	contextWindow: 200_000,
	maxTokens: 64_000,
});

/** Parse the file on disk as plain JSON. */
function readConfigFile(): Record<string, Record<string, Record<string, unknown>>> {
	return JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
}

await test("a 0.5.0 config gains no include/exclude key through attach + save", () => {
	const v050 = {
		proxy,
		builtinProviders: {
			anthropic: { enabled: true, models: ["claude-opus-5-5"] },
			openai: { enabled: true, apiOverride: null, models: ["gpt-6.1-sol"] },
		},
		customProviders: {
			"corp-glm": {
				api: "openai-completions",
				models: [{ id: "glm-4.6", name: "GLM 4.6", contextWindow: 128000 }],
			},
		},
		discoveryExcludes: ["*:*"],
		overrides: {},
		refreshIntervalMinutes: 0,
		usageCacheTtlMs: 15000,
	};
	writeConfigFile(v050);
	const cfg = loadConfig();
	attachModel(cfg, anthropic, entry("claude-sonnet-5-5"));
	attachModel(cfg, corpGlm, entry("glm-4.7"));
	saveConfig(cfg);
	const text = readFileSync(CONFIG_PATH, "utf8");
	assert.doesNotMatch(text, /"include"|"exclude"/);
	const saved = readConfigFile();
	assert.deepEqual(saved.builtinProviders.anthropic, {
		enabled: true,
		apiOverride: null,
		models: ["claude-opus-5-5", "claude-sonnet-5-5"],
	});
	assert.deepEqual(saved.builtinProviders.openai, v050.builtinProviders.openai);
	assert.deepEqual(
		(saved.customProviders["corp-glm"].models as { id: string }[]).map((m) => m.id),
		["glm-4.6", "glm-4.7"],
	);
	assert.deepEqual(
		(saved.customProviders["corp-glm"].models as unknown[])[0],
		v050.customProviders["corp-glm"].models[0],
	);
});

await test("saving a 0.5.0 config unchanged writes the same bytes as before", () => {
	const v050 = {
		proxy: { endpoint: "https://proxy.example/v1", apiKey: "sk-test" },
		builtinProviders: { anthropic: { enabled: true, apiOverride: null, models: ["claude-opus-5-5"] } },
		customProviders: {},
		discoveryExcludes: ["*:*"],
		overrides: {},
		refreshIntervalMinutes: 0,
		usageCacheTtlMs: 15000,
	};
	writeConfigFile(v050);
	const before = readFileSync(CONFIG_PATH, "utf8");
	saveConfig(loadConfig());
	assert.equal(readFileSync(CONFIG_PATH, "utf8"), before);
});

await test("provider keys named __proto__ survive a save byte-for-byte", () => {
	// Hand-written JSON: an object literal would set the prototype instead.
	const text = `${JSON.stringify(
		JSON.parse(`{
			"proxy": { "endpoint": "https://proxy.example/v1", "apiKey": "sk-test" },
			"builtinProviders": {
				"__proto__": { "enabled": false, "models": [] },
				"anthropic": { "enabled": true, "models": ["claude-opus-5-5"] }
			},
			"customProviders": {
				"a-first": { "api": "openai-completions", "models": [{ "id": "x" }] },
				"__proto__": { "api": "openai-completions", "models": [{ "id": "glm-4.7" }] }
			},
			"discoveryExcludes": ["*:*"],
			"overrides": {},
			"refreshIntervalMinutes": 0,
			"usageCacheTtlMs": 15000
		}`),
		null,
		2,
	)}\n`;
	writeFileSync(CONFIG_PATH, text);
	saveConfig(loadConfig());
	assert.equal(readFileSync(CONFIG_PATH, "utf8"), text);
});

await test("empty pattern lists are not written", () => {
	writeConfigFile({
		proxy,
		builtinProviders: { anthropic: { enabled: true, models: ["claude-opus-5-5"], include: [], exclude: ["  "] } },
		customProviders: { "corp-glm": { api: "openai-completions", models: [], exclude: [] } },
	});
	const cfg = captureWarnings(() => loadConfig()).result;
	saveConfig(cfg);
	assert.doesNotMatch(readFileSync(CONFIG_PATH, "utf8"), /"include"|"exclude"/);
	// saveConfig does not mutate the in-memory config.
	assert.deepEqual(cfg.builtinProviders.anthropic.include, []);
});

await test("patterns survive attach, detach and save", () => {
	writeConfigFile({
		proxy,
		builtinProviders: {
			anthropic: {
				enabled: true,
				models: ["claude-haiku-5-5"],
				include: ["claude-opus-*"],
				exclude: ["*-preview"],
			},
		},
		customProviders: {
			"corp-glm": { api: "openai-completions", models: [], include: ["glm-*"], exclude: ["glm-3*"] },
		},
	});
	const cfg = loadConfig();
	attachModel(cfg, anthropic, entry("claude-sonnet-5-5"));
	attachModel(cfg, corpGlm, entry("glm-4.7"));
	detachModel(cfg, anthropic, "claude-haiku-5-5");
	detachModel(cfg, anthropic, "claude-sonnet-5-5");
	detachModel(cfg, corpGlm, "glm-4.7");
	saveConfig(cfg);
	const saved = readConfigFile();
	assert.deepEqual(saved.builtinProviders.anthropic, {
		enabled: true,
		apiOverride: null,
		models: [],
		include: ["claude-opus-*"],
		exclude: ["*-preview"],
	});
	assert.deepEqual(saved.customProviders["corp-glm"], {
		api: "openai-completions",
		models: [],
		include: ["glm-*"],
		exclude: ["glm-3*"],
	});
});

await test("detach of the last model disables a built-in provider without include", () => {
	writeConfigFile({
		proxy,
		builtinProviders: {
			anthropic: { enabled: true, models: ["claude-haiku-5-5"], exclude: ["*-preview"] },
		},
	});
	const cfg = loadConfig();
	detachModel(cfg, anthropic, "claude-haiku-5-5");
	assert.equal(cfg.builtinProviders.anthropic.enabled, false);
	assert.deepEqual(cfg.builtinProviders.anthropic.exclude, ["*-preview"]);
});

/** The first fenced code block of the README "## Config" section. */
function readmeConfigExample(): string {
	const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
	const start = readme.indexOf("\n## Config\n");
	assert.ok(start >= 0, "README has a Config section");
	const next = readme.indexOf("\n## ", start + 1);
	const section = readme.slice(start, next < 0 ? undefined : next);
	const open = section.indexOf("```");
	assert.ok(open >= 0, "Config section has a fenced example");
	const bodyStart = section.indexOf("\n", open) + 1;
	const close = section.indexOf("\n```", bodyStart);
	return section.slice(bodyStart, close);
}

await test("the README Config example loads with no warnings and its patterns", () => {
	writeFileSync(CONFIG_PATH, readmeConfigExample(), "utf8");
	const { result: cfg, warnings } = captureWarnings(() => loadConfig());
	assert.deepEqual(warnings, []);
	assert.equal(cfg.proxy.endpoint, "https://proxy.example.com/v1", "example parsed, not defaults");
	assert.deepEqual(cfg.builtinProviders.anthropic.include, ["claude-opus-*", "claude-sonnet-*"]);
	assert.deepEqual(cfg.builtinProviders.anthropic.exclude, ["*-preview"]);
	assert.deepEqual(cfg.customProviders["corp-glm"].include, ["glm-*"]);
	assert.equal(cfg.customProviders["corp-glm"].exclude, undefined);
});

await test("README worked example: selected ids, alias fallback and followed legacy metadata", async () => {
	writeConfigFile(JSON.parse(readmeConfigExample()));
	const cfg = loadConfig();
	cfg.proxy.apiKey = "fixture"; // Never execute the example's credential command.
	const model = (id: string) => ({ id, name:id, reasoning:false, contextWindow:1000, maxTokens:100 });
	const d = {
		builtinProviders:[{name:"anthropic", models:["claude-haiku-4-5","claude-opus-5-5","claude-opus-5-6","claude-sonnet-preview"].map(model)}],
		customPool:[{...model("glm-4.7"), api:"openai-completions", input:["text"]}],
	};
	const s = resolveSelection(cfg,d);
	assert.equal(s.aliases.get("latest/opus").target,"claude-opus-5-5");
	assert.equal(s.custom.get("corp-glm")[0].reason,"include");
	const providers = new Map();
	await applyAll({ registerProvider:(n,p)=>providers.set(n,p.models), unregisterProvider:n=>providers.delete(n) },cfg,d);
	assert.deepEqual(providers.get("anthropic").map(m=>m.id),["claude-haiku-4-5","claude-opus-5-5","claude-sonnet-preview"]);
	assert.deepEqual(providers.get("corp-glm").map(({id,name,input})=>({id,name,input})),[{id:"glm-4.7",name:"GLM 4.7",input:["text","image"]}]);
});

done("config-filters.test.ts");
