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
done("hub-shell");
