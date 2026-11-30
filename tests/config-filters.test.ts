// Config schema for provider model filters: loading, persistence, README.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { CONFIG_PATH, loadConfig } from "../src/config.ts";
import { setLogSink } from "../src/log.ts";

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

done("config-filters.test.ts");
