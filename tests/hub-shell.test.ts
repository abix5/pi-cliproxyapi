import assert from "node:assert/strict";
import { visibleWidth } from "@earendil-works/pi-tui";
import { done, plain, test } from "./_env.ts";
import { frame } from "../src/ui-frame.ts";
import { keyBar, stateLine } from "../src/ui-hub/shell.ts";

const theme = { fg: (_: string, s: string) => s, bold: (s: string) => s };
const capped = { ...theme, inverse: (s: string) => `\x1b[7m${s}\x1b[27m` };
const hints = ["space mark", "+ include", "- exclude", "e edit", "d delete", "s save", "q close", "? help"].map((s, priority) => {
	const [key, label] = s.split(" ");
	return { key: key!, label: label!, priority: key === "?" ? -1 : priority };
});
await test("key hints read as key caps: [key] label, or an inverse cap when the theme has one", () => {
	const line = keyBar(theme, hints, 120);
	assert.match(line, /^ \[space\] mark  \[\+\] include  \[-\] exclude  \[e\] edit  \[d\] delete  \[s\] save  \[q\] close  \[\?\] help/);
	const real = keyBar(capped, hints, 120);
	assert.match(real, /\x1b\[7m space \x1b\[27m/);
	assert.equal(visibleWidth(real), visibleWidth(line), "both cap styles take the same width");
	const noop = keyBar({ ...theme, inverse: (s: string) => s }, hints, 120);
	assert.match(noop, /\[space\]/, "an inverse that emits nothing (NO_COLOR) falls back to brackets");
});
for (const width of [40, 60, 80, 120]) {
	await test(`key hints fit ${width} cells, drop by priority and always keep ?`, () => {
		const line = keyBar(capped, hints, width);
		assert.ok(visibleWidth(line) <= width, plain(line));
		assert.match(plain(line), /\? +help/);
		if (width < 80) assert.doesNotMatch(plain(line), /close/);
		if (width >= 60) assert.match(plain(line), /space +mark/);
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
