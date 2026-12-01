// Usage rows: only shortages get a forecast; widths 80/120.
import { DAY, done, HOUR, MIN, plain, test } from "./_env.ts";

import assert from "node:assert/strict";

import type {
	UsageAccount,
	UsageDocument,
	UsageGroup,
} from "../src/fetch-usage.ts";
import { visibleWidth } from "@earendil-works/pi-tui";

import { pad } from "../src/ui-picker/render-text.ts";
import { renderUsage as usageRows } from "../src/ui-usage.ts";

const renderUsage = (...args: Parameters<typeof usageRows>) => usageRows(...args).map(row => row.text);
const NOW = Date.parse("2026-11-30T10:00:00Z");
const at = (ms: number) => new Date(NOW + ms).toISOString();

function account(
	authIndex: string,
	label: string,
	groups: UsageGroup[],
): UsageAccount {
	return {
		provider: "claude",
		account: label,
		authIndex,
		label,
		status: "active",
		disabled: false,
		unavailable: false,
		success: 12,
		failed: 0,
		lastRequestAt: null,
		supported: true,
		groups,
	};
}

const DOC: UsageDocument = {
	schemaVersion: 1,
	generatedAt: "2026-11-30T10:00:00Z",
	unsupportedProviders: [],
	session: { status: "bound", authIndex: "d1" },
	accounts: [
		account("d1", "daniil@example.com", [
			{
				id: "five-hour",
				label: "5h Session",
				remainingFraction: 0.31,
				resetTime: at(4 * HOUR + 40 * MIN),
				// Running out: 2.1x, 20%/h, exhausted at 14:20 UTC.
				pace: {
					multiplier: 2.1,
					burnPerHour: 0.2,
					exhaustAt: "2026-11-30T14:20:00Z",
					sampleMinutes: 30,
				},
			},
			{
				id: "seven-day",
				label: "7d Weekly",
				remainingFraction: 0.81,
				resetTime: at(2 * DAY + 4 * HOUR),
				// Lasts: 0.4x.
				pace: { multiplier: 0.4, burnPerHour: 0.02, sampleMinutes: 45 },
			},
			{
				id: "seven-day-fable",
				label: "7d Fable",
				remainingFraction: 0.81,
				resetTime: at(2 * DAY + 4 * HOUR),
				// No pace yet.
			},
		]),
		account("o1", "other@example.com", [
			{
				id: "five-hour",
				label: "5h Session",
				remainingFraction: 0.9,
				resetTime: at(1 * HOUR),
			},
		]),
	],
};

const rowOf = (lines: string[], needle: string, from = 0): string => {
	const found = lines.slice(from).find((l) => plain(l).includes(needle));
	assert.ok(found, `no row with ${needle}`);
	return found;
};

for (const width of [80, 120]) {
	const lines = renderUsage(DOC, { width, now: NOW });
	const text = lines.map(plain);

	await test(`[${width}] window running out`, () => {
		const row = plain(rowOf(lines, "5h Session"));
		assert.match(row, /\[█+░+\]\s+31%/);
		assert.ok(row.includes("↻4:40"), row);
		assert.ok(row.includes("2.1x"), row);
		assert.ok(!row.includes("%/h"), row);
		assert.ok(row.includes("out 14:20"), row);
		assert.ok(/\x1b\[38;5;167m⚠ 2\.1x/.test(rowOf(lines, "5h Session")), "2.1x red");
	});

	await test(`[${width}] window that lasts`, () => {
		const row = plain(rowOf(lines, "7d Weekly"));
		assert.ok(row.includes("↻2д4ч"), row);
		assert.doesNotMatch(row, /[0-9]x|lasts|collecting/);
		assert.ok(!row.includes("out "), row);
	});

	await test(`[${width}] not enough history`, () => {
		const raw = rowOf(lines, "7d Fable");
		assert.doesNotMatch(plain(raw), /[0-9]x|lasts|collecting/);
		assert.match(plain(raw), /81%.*↻2д4ч/);
	});

	await test(`[${width}] session account marked, other not`, () => {
		assert.ok(rowOf(lines, "daniil@").includes("◆"));
		assert.ok(!plain(rowOf(lines, "other@")).includes("◆"));
	});

	await test(`[${width}] every line fits`, () => {
		for (const l of text) assert.ok(l.length <= width, `${l.length}: ${l}`);
	});

	// Printed so a reviewer can see the layout; not asserted byte-for-byte.
	console.log(text.map((l) => `     | ${l}`).join("\n"));
}

await test("unbound session: no marker", () => {
	const doc = { ...DOC, session: { status: "unbound" as const } };
	const out = renderUsage(doc, { width: 120, now: NOW }).map(plain);
	assert.ok(!out.some((l) => l.includes("◆") && l.includes("@")));
});

await test("no width keeps the wide layout", () => {
	const row = plain(rowOf(renderUsage(DOC, { now: NOW }), "5h Session"));
	assert.match(row, /\[[█░]{18}\]/);
});

await test("wide (CJK) label: the row fits the hub body and keeps the forecast", () => {
	const g = DOC.accounts[0]!.groups![0]!;
	const doc: UsageDocument = {
		...DOC,
		accounts: [account("d1", "daniil@example.com", [{ ...g, label: "五時間セッション窓口の利用枠です確認" }])],
	};
	// The hub gives the view 78 columns and keeps one for its margin.
	const hubWidth = 78;
	const lines = renderUsage(doc, { width: hubWidth - 1, now: NOW });
	const row = rowOf(lines, "out ");
	assert.ok(visibleWidth(row) <= hubWidth - 1, `${visibleWidth(row)} cells: ${plain(row)}`);
	assert.ok(plain(pad(` ${row}`, hubWidth)).includes("out 14:20"), "forecast survives the hub pad");
	assert.ok(plain(row).includes("…"), "label shortened");
});

const budget = 76; // 80-column frame, borders and cursor gutter
const hiddenDoc = { ...DOC, accounts: [...DOC.accounts, { ...DOC.accounts[0]!, disabled: true }] };
await test("Collapsed summary identifies one account and hides disabled rows", () => {
	const rows = usageRows(hiddenDoc, { width: budget, now: NOW, collapsed: new Set(["claude"]) });
	assert.ok(rows.every(r => r.kind === "group" || r.kind === "note"));
	assert.match(rows.map(r => plain(r.text)).join(" "), /claude.*3 accounts.*1 off.*daniil.*5h 31% ↻4:40.*7d 81% ↻2д4ч/);
});
await test("Usage fits 80 columns: compact header leaves details to selection", () => {
	const a = DOC.accounts[0]!;
	const weekly = { ...a.groups![0]!, id: "seven-day", label: "7d Weekly (all models)" };
	const rows = usageRows({ ...DOC, accounts: [{ ...a, label: "界".repeat(90), priority: 100, weight: 3,
		routing: { active: true, share: 1 }, groups: [a.groups![0]!, weekly] }] }, { width: budget, now: NOW });
	for (const r of rows) assert.ok(visibleWidth(r.text) <= budget, plain(r.text));
	assert.match(plain(rows[1]!.text), /◆.*界.*….*serves new requests/);
	assert.doesNotMatch(plain(rows[1]!.text), /prio|✓/);
	assert.match(plain(rows.at(-1)!.text), /7d W.*….*2.1x.*out 14:20/);
});
await test("Verbose error at 80 columns wraps the entire message", () => {
	const error = "Authorization: Bearer dont-leak;" + "界a".repeat(100);
	const rows = usageRows({ ...DOC, accounts: [{ ...DOC.accounts[0]!, error }] }, { width: budget, verbose: true });
	const parts = rows.slice(3);
	assert.ok(parts.length > 2);
	assert.equal(parts.map(r => plain(r.text)).join("").replace(/\s/g, ""), error.replace("dont-leak", "[redacted]").replace(/\s/g, ""));
	for (const r of rows) assert.ok(visibleWidth(r.text) <= budget);
});
await test("Shortage boundaries use unrounded multiplier for both color and visibility", () => {
	const base = DOC.accounts[0]!.groups![0]!;
	for (const [multiplier, expect] of [[0.9999, null], [1, null], [1.0001, "179m⚠ 1.0x"], [1.4999, "179m⚠ 1.4x"], [1.5, "167m⚠ 1.5x"]] as const) {
		const g = { ...base, pace: { ...base.pace!, multiplier, exhaustAt: undefined } };
		const rows = usageRows({ ...DOC, accounts: [account("d1", "user", [g])] }, { width: 76, now: NOW });
		const window = rows.find(r => r.kind === "window")!.text;
		if (expect) assert.ok(window.includes(expect), window); else assert.doesNotMatch(window, /⚠|[0-9]x/);
		assert.doesNotMatch(window, /out /, "no invented exhaustion time");
	}
});
done("ui-usage.test.ts");
