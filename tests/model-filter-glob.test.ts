// Provider model filters: the glob matcher ("Patterns use a single-wildcard
// glob grammar") and pattern normalisation.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { setLogSink } from "../src/log.ts";
import {
	globMatch,
	globMatchStats,
	normalizePatterns,
} from "../src/model-filter.ts";

/** Run `fn` with the log sink capturing warnings. */
function captureWarnings<T>(fn: () => T): { result: T; warnings: string[] } {
	const warnings: string[] = [];
	setLogSink({
		notify(message, type) {
			if (type === "warning") warnings.push(message);
		},
	});
	try {
		return { result: fn(), warnings };
	} finally {
		setLogSink(null);
	}
}

await test("prefix pattern matches the whole id only", () => {
	assert.equal(globMatch("claude-opus-*", "claude-opus-5-5"), true);
	assert.equal(globMatch("claude-opus-*", "claude-opus-5-6"), true);
	assert.equal(globMatch("claude-opus-*", "claude-sonnet-5-5"), false);
	assert.equal(globMatch("claude-opus", "claude-opus-5-5"), false);
	assert.equal(globMatch("opus-*", "claude-opus-5-5"), false);
});

await test("suffix and middle wildcards", () => {
	assert.equal(globMatch("*-preview", "claude-opus-5-6-preview"), true);
	assert.equal(globMatch("*-preview", "claude-opus-5-6-preview-2"), false);
	assert.equal(globMatch("gpt-*-sol", "gpt-6.1-sol"), true);
	assert.equal(globMatch("gpt-*-sol", "gpt-6.1-terra"), false);
	assert.equal(globMatch("gpt-*-sol", "gpt--sol"), true, "* matches an empty run");
});

await test("lone * matches every id, across / : . -", () => {
	for (const id of ["openrouter/deepseek-chat", "gemini-3:free", "a.b-c", "x", ""]) {
		assert.equal(globMatch("*", id), true, id);
	}
});

await test(". and ? are literal; a pattern without * matches one id", () => {
	assert.equal(globMatch("gpt-5.2", "gpt-5.2"), true);
	assert.equal(globMatch("gpt-5.2", "gpt-5x2"), false);
	assert.equal(globMatch("glm-4.?", "glm-4.?"), true);
	assert.equal(globMatch("glm-4.?", "glm-4.7"), false);
	assert.equal(globMatch("glm-4.?", "glm-4."), false);
	assert.equal(globMatch("a+b", "aab"), false);
	assert.equal(globMatch("[ab]", "a"), false);
});

await test("matching is case-sensitive", () => {
	assert.equal(globMatch("minimax-*", "MiniMax-M2"), false);
	assert.equal(globMatch("MiniMax-*", "MiniMax-M2"), true);
});

await test("a literal * in the id is matched by a * in the pattern", () => {
	assert.equal(globMatch("a*", "a*b"), true);
	assert.equal(globMatch("*b", "*b"), true);
});

await test("an id longer than 256 characters never matches", () => {
	const id256 = "a".repeat(256);
	const id257 = "a".repeat(257);
	assert.equal(globMatch("*", id256), true);
	assert.equal(globMatch("*", id257), false);
	assert.equal(globMatch("a*", id257), false);
	assert.equal(globMatch(id257, id257), false);
});

await test("a pattern longer than 128 characters never matches", () => {
	assert.equal(globMatch("a".repeat(128), "a".repeat(128)), true);
	assert.equal(globMatch("a".repeat(129), "a".repeat(129)), false);
});

await test("pathological pattern is bounded by pattern × id steps", () => {
	const pattern = "*a*a*a*a*a*a*b";
	const id = "a".repeat(256);
	assert.equal(globMatch(pattern, id), false);
	assert.ok(globMatchStats.steps > 0, "step counter is updated");
	assert.ok(
		globMatchStats.steps <= pattern.length * id.length,
		`steps ${globMatchStats.steps} > ${pattern.length * id.length}`,
	);
});

await test("the matcher never builds a RegExp", () => {
	const src = readFileSync(new URL("../src/model-filter.ts", import.meta.url), "utf8");
	assert.doesNotMatch(src, /RegExp\s*\(|\.test\(|\.match\(|\.replace\(/);
});

await test("normalizePatterns keeps valid entries and warns once per invalid one", () => {
	const { result, warnings } = captureWarnings(() =>
		normalizePatterns(["gpt-*", 42, "  "], { provider: "openai", key: "include" }),
	);
	assert.deepEqual(result, ["gpt-*"]);
	assert.equal(warnings.length, 2, warnings.join("\n"));
	for (const w of warnings) {
		assert.match(w, /openai/);
		assert.match(w, /include/);
	}
	assert.ok(warnings.some((w) => w.includes("42")), "names the non-string entry");
	assert.ok(warnings.some((w) => w.includes('"  "')), "names the blank entry");
});

await test("normalizePatterns trims and dedupes, keeping first-seen order", () => {
	const { result, warnings } = captureWarnings(() =>
		normalizePatterns([" claude-opus-* ", "*-preview", "claude-opus-*", "*-preview"], {
			provider: "anthropic",
			key: "exclude",
		}),
	);
	assert.deepEqual(result, ["claude-opus-*", "*-preview"]);
	assert.deepEqual(warnings, []);
});

await test("normalizePatterns drops entries over 128 characters with a warning", () => {
	const long = "a".repeat(129);
	const { result, warnings } = captureWarnings(() =>
		normalizePatterns(["a".repeat(128), long], { provider: "corp-glm", key: "include" }),
	);
	assert.deepEqual(result, ["a".repeat(128)]);
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /corp-glm/);
	assert.match(warnings[0], /include/);
	assert.ok(warnings[0].includes(long), "names the entry");
});

await test("normalizePatterns: an absent or empty list means no patterns, silently", () => {
	const { result, warnings } = captureWarnings(() => [
		normalizePatterns(undefined, { provider: "openai", key: "include" }),
		normalizePatterns([], { provider: "openai", key: "exclude" }),
	]);
	assert.deepEqual(result, [[], []]);
	assert.deepEqual(warnings, []);
});

await test("normalizePatterns: a non-list value is ignored with one warning", () => {
	const { result, warnings } = captureWarnings(() =>
		normalizePatterns("gpt-*", { provider: "openai", key: "include" }),
	);
	assert.deepEqual(result, []);
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /openai/);
});

done("model-filter-glob.test.ts");
