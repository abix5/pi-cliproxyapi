import assert from "node:assert/strict";
import { visibleWidth } from "@earendil-works/pi-tui";
import { done, test } from "./_env.ts";
import { frame } from "../src/ui-frame.ts";
import { fitFooter, stateLine } from "../src/ui-hub/shell.ts";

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
		const bottom = frame(theme, {
			width,
			lines: [],
			footer: fitFooter(width, hints, true, false),
		}).at(-1)!;
		assert.equal(visibleWidth(bottom), width);
		for (const hint of ["? keys", "q close", "s save"])
			assert.ok(bottom.includes(hint));
		assert.doesNotMatch(bottom, /e setup/);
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
await test("wide status is truncated within top border", () => {
	const line = frame(theme, {
		width: 60,
		title: " /cliproxy ",
		status: "long error ".repeat(25),
		lines: [],
	})[0]!;
	assert.equal(visibleWidth(line), 60);
	assert.match(line, /long error/);
});
done("hub-shell");
