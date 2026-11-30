// Configs without include / exclude must register exactly what 0.5.0 did:
// same providers, model ids, order, metadata and API, and the same report.
// The golden file was recorded from the 0.5.0 apply.ts (see the cases file).
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { CASES, type CaseResult, recordAll } from "./apply-backcompat.cases.ts";

const golden: CaseResult[] = JSON.parse(
	readFileSync(new URL("./apply-backcompat.golden.json", import.meta.url), "utf8"),
);
const actual = await recordAll();

await test("golden covers every case", () => {
	assert.deepEqual(
		golden.map((g) => g.name),
		CASES.map((c) => c.name),
	);
});

for (const [i, want] of golden.entries()) {
	await test(`0.5.0 registration unchanged: ${want.name}`, () => {
		const got = actual[i]!;
		assert.deepEqual(
			got.calls.map((c) => `${c.op} ${c.name}`),
			want.calls.map((c) => `${c.op} ${c.name}`),
			"providers registered, in order",
		);
		assert.deepEqual(got.calls, want.calls, "registerProvider payloads");
		assert.deepEqual(got.report, want.report, "apply report");
	});
}

await test("the cases carry no include / exclude anywhere", () => {
	for (const c of CASES) {
		const all = [
			...Object.values(c.cfg.builtinProviders),
			...Object.values(c.cfg.customProviders),
		];
		for (const p of all) {
			assert.ok(!("include" in p) && !("exclude" in p), c.name);
		}
	}
});

done("apply-backcompat.test.ts");
