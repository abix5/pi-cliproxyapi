// `discoveryExcludes`: `isExcluded` now runs on the glob matcher. The 0.5.0
// RegExp implementation is kept here verbatim as an oracle; over the table
// below both must agree on every (id, patterns) pair.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { isExcluded } from "../src/compat.ts";

/** 0.5.0 `isExcluded` (src/compat.ts at 4f0d39f), copied unchanged. */
function isExcluded050(id: string, patterns: string[]): boolean {
	if (!id) return true;
	for (const pat of patterns) {
		const rx = new RegExp(
			"^" + pat.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$",
		);
		if (rx.test(id)) return true;
	}
	return false;
}

const IDS = [
	"a:b",
	"ab",
	"x:y:z",
	"",
	":",
	"a:",
	":b",
	"gemini-3:free",
	"gemini-3",
	"gpt-5.2",
	"gpt-5x2",
	"openrouter/deepseek-chat",
	"claude-opus-5-5",
	"MiniMax-M2",
	"gpt-5.2-mini",
	"my-claude-opus-5-5",
	"abc",
	"cab",
];

const PATTERN_LISTS: string[][] = [
	["*:*"],
	[],
	["*"],
	["gpt-5.2"],
	["claude-opus-5-5"],
	["*:*", "gpt-5.2"],
	["openrouter/*"],
	["*-chat", "gemini-*"],
	["minimax-*"],
	["a*b"],
	["(x)", "[ab]", "a+b", "^ab$", "a|b", "{a}", "$", "\\"],
];

await test("isExcluded agrees with the 0.5.0 RegExp implementation", () => {
	const diffs: string[] = [];
	for (const patterns of PATTERN_LISTS) {
		for (const id of IDS) {
			const want = isExcluded050(id, patterns);
			const got = isExcluded(id, patterns);
			if (got !== want) {
				diffs.push(`${JSON.stringify(id)} vs ${JSON.stringify(patterns)}: 0.5.0=${want} now=${got}`);
			}
		}
	}
	assert.deepEqual(diffs, []);
});

await test("default *:* removes a:b and x:y:z and keeps ab", () => {
	assert.equal(isExcluded("a:b", ["*:*"]), true);
	assert.equal(isExcluded("x:y:z", ["*:*"]), true);
	assert.equal(isExcluded("ab", ["*:*"]), false);
});

await test("an empty id is excluded; an empty list excludes nothing else", () => {
	assert.equal(isExcluded("", []), true);
	assert.equal(isExcluded("a:b", []), false);
});

await test("isExcluded no longer builds a RegExp", () => {
	const src = readFileSync(new URL("../src/compat.ts", import.meta.url), "utf8");
	const body = src.slice(src.indexOf("export function isExcluded"));
	const fn = body.slice(0, body.indexOf("\n}\n"));
	assert.doesNotMatch(fn, /RegExp/);
	assert.match(fn, /globMatch/);
});

done("discovery-excludes.test.ts");
