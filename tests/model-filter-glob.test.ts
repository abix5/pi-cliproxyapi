// Provider model filters: the glob matcher ("Patterns use a single-wildcard
// glob grammar") and pattern normalisation.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { globMatch, globMatchStats } from "../src/model-filter.ts";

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

done("model-filter-glob.test.ts");
