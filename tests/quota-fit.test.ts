import { done, test } from "./_env.ts";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { visibleWidth } from "@earendil-works/pi-tui";
import { fitSegment, type SegmentParts } from "../src/status-quota.ts";

const gauge = "\u{F0627}";
const calm: SegmentParts = { icon: gauge, windows: [
	{ base: "5h ⣶69", reset: "↻4:40", fraction: .69 },
	{ base: "7d ⣷81", reset: "↻2д4ч", fraction: .81 },
] };
const warning: SegmentParts = { icon: gauge, windows: [
	{ base: "5h ⣤31", reset: "↻4:40", fraction: .31, pace: { text: "2.1x", multiplier: 2.1 } },
	calm.windows[1]!,
] };
const scoped = { ...warning, windows: [...warning.windows, { ...calm.windows[1]!, base: "Fable ⣷81" }] };
const full = `${gauge} 5h ⣤31 ↻4:40 2.1x  7d ⣷81 ↻2д4ч  Fable ⣷81 ↻2д4ч`;
const at80 = "5h ⣤31 ↻4:40 2.1x  7d ⣷81  Fable ⣷81";
const at50 = "5h ⣶69  7d ⣷81";
for (const [scenario, parts, columns, expected] of [
	["Wide terminal", scoped, 120, full],
	["80 columns with a pace warning", scoped, 80, `${gauge} ${at80}`],
	["80 columns, all well", calm, 80, `${gauge} 5h ⣶69 ↻4:40  7d ⣷81 ↻2д4ч`],
	["50 columns", calm, 50, `${gauge} ${at50}`],
	["30 columns with a pace warning", warning, 30, "5h ⣤31 2.1x"],
	["Unknown width", scoped, undefined, full],
] as const) await test(scenario, () => {
	assert.equal(fitSegment(parts, columns === undefined ? undefined : Math.floor(columns / 2)), expected);
});
await test("Drop gauge before windows; select highest warning or least remaining regardless of order", () => {
	assert.equal(fitSegment(calm, visibleWidth(at50)), at50);
	assert.equal(fitSegment({ ...calm, windows: [...calm.windows].reverse() }, 10), "5h ⣶69");
	const hot = { ...calm.windows[1]!, pace: { multiplier: 3, text: "3.0x" } };
	assert.equal(fitSegment({ ...warning, windows: [...warning.windows, hot] }, 12), "7d ⣷81 3.0x");
	assert.equal(fitSegment(warning, 10), null);
});
await test("Even ANSI-styled wide labels never exceed half the columns", () => {
	const wide = { ...scoped, windows: [...scoped.windows, { base: "\x1b[31m長時間 ⣷81\x1b[0m", fraction: .81 }] };
	for (let columns = 0; columns <= 140; columns++) {
		const budget = Math.floor(columns / 2);
		assert.ok(visibleWidth(fitSegment(wide, budget) ?? "") <= budget, `${columns} columns`);
	}
});
await test("README quota section includes the exact 80- and 50-column examples", () => {
	const section = readFileSync(new URL("../README.md", import.meta.url), "utf8")
		.split("## Quota in the status line\n")[1]?.split("\n## ")[0];
	for (const text of [at80, at50]) assert.ok(section?.includes(`${gauge} ${text}`), text);
});
done("quota-fit.test.ts");
