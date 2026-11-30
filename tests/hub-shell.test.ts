import assert from "node:assert/strict";
import { visibleWidth } from "@earendil-works/pi-tui";
import { done, test } from "./_env.ts";
import { frame } from "../src/ui-frame.ts";
import { fitFooter, statusHeader, stateLine } from "../src/ui-hub/shell.ts";

const theme = { fg: (_: string, s: string) => s, bold: (s: string) => s };
const hints = [
	"tab panel",
	"↑↓ navigate",
	"enter select",
	"/ filter",
	"d delete",
].map((s, priority) => {
	const [key, label] = s.split(" ");
	return { key: key!, label: label!, priority };
});
for (const width of [60, 80, 120, 170]) {
	await test(`status and key hints fit ${width} cells`, () => {
		const header = statusHeader(
			theme,
			{
				state: "● unsaved",
				counts: "2 providers · 10 models",
				endpoint: "x".repeat(40),
				key: "key ✓",
			},
			width,
		);
		assert.equal(visibleWidth(header), width);
		assert.match(header.trimStart(), /^● unsaved/);
		const bottom = frame(theme, {
			width,
			lines: [],
			footer: fitFooter(width, hints, true, false),
		}).at(-1)!;
		assert.equal(visibleWidth(bottom), width);
		for (const hint of ["? keys", "q close", "s save"])
			assert.ok(bottom.includes(hint));
		if (width === 80) assert.ok(!bottom.includes("e setup"));
		if (width >= 120)
			for (const hint of ["r refresh", "e setup"])
				assert.ok(bottom.includes(hint));
	});
}
await test("long error keeps recovery key and oversized footer stays within border", () => {
	assert.match(
		stateLine(theme, "error", "失敗".repeat(80), 30, "r retry"),
		/r retry/,
	);
	const bottom = frame(theme, {
		width: 60,
		lines: [],
		footer: { hint: "界".repeat(90), badge: "!".repeat(99) },
	}).at(-1)!;
	assert.equal(visibleWidth(bottom), 60);
	assert.ok(bottom.endsWith("╯"));
});
await test("a multi-line status message stays on one header line", () => {
	for (const width of [60, 80, 120, 170]) {
		const header = statusHeader(
			theme,
			{
				state: "refresh failed: Unexpected token '<', \"<html>\n<head>\" is not valid JSON\r\n\tend",
				counts: "2 providers\n· 10 models",
				endpoint: "http://proxy\n.test",
				key: "key ✓",
			},
			width,
		);
		assert.doesNotMatch(header, /[\r\n\t]/, `width ${width}`);
		assert.equal(visibleWidth(header), width);
	}
});
await test("state survives when state plus counts overflow the width", () => {
	const header = statusHeader(
		theme,
		{
			state: `● unsaved · ${"refresh failed ".repeat(3)}`,
			counts: "12 providers · 340 models",
			endpoint: "http://proxy.test",
			key: "key ✓",
		},
		60,
	);
	assert.match(header.trimStart(), /^● unsaved · refresh failed/);
	assert.doesNotMatch(header, /providers/);
	assert.equal(visibleWidth(header), 60);
});
done("hub-shell");
