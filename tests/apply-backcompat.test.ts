// Configs without include / exclude must register exactly what 0.5.0 did:
// same providers, model ids, order, metadata and API, and the same report.
// The golden file was recorded from the 0.5.0 apply.ts (see the cases file).
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { CASES, type CaseResult, recordAll } from "./apply-backcompat.cases.ts";
import type { Discovery } from "../src/fetch-models.ts";
import { IMAGE_API } from "../src/image-models.ts";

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

// Not part of CASES: the golden stays the untouched 0.5.0 recording. A listed
// image model is the one stated exception: it is registered as an image model
// and the chat registration equals 0.5.0's for the same config without it.
await test("listed image model: chat part unchanged, image model registered as image only", async () => {
	const first = CASES[0]!;
	const cfg = structuredClone(first.cfg);
	cfg.builtinProviders.openai!.models = ["gpt-5.2", "gpt-image-2.5", "gpt-9-sol", "gpt-missing"];
	const discovery: Discovery = structuredClone(first.discovery);
	const openaiCat = discovery.builtinProviders.find((p) => p.name === "openai")!;
	openaiCat.models.push({ ...openaiCat.models[0]!, id: "gpt-image-2.5", name: "proxy:gpt-image-2.5" });
	const [got] = await recordAll([{ name: "listed image model", cfg, discovery }]);
	const want = structuredClone(golden[0]!);
	const image = {
		type: "image",
		id: "gpt-image-2.5",
		name: "proxy:gpt-image-2.5",
		api: IMAGE_API,
		baseUrl: "https://proxy.example/v1",
		input: ["text", "image"],
		output: ["image"],
		cost: openaiCat.models[0]!.cost,
	};
	for (const c of want.calls) {
		if (c.op !== "register" || c.name !== "openai") continue;
		const config = c.config as { models: unknown[]; images?: unknown };
		config.models.push(image);
		config.images = { [IMAGE_API]: {} };
	}
	const report = want.report as { registered: Array<{ provider: string; modelCount: number }> };
	for (const r of report.registered) if (r.provider === "openai") r.modelCount += 1;
	assert.deepEqual(got!.calls, want.calls, "registerProvider payloads");
	assert.deepEqual(got!.report, want.report, "apply report");
});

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
