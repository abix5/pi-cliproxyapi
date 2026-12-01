// Usage tab routing view: prio/w, ▶ + share, ordering by priority; widths 80/120.
import { DAY, done, HOUR, MIN, plain, test } from "./_env.ts";

import assert from "node:assert/strict";

import type {
	UsageAccount,
	UsageDocument,
	UsageGroup,
} from "../src/fetch-usage.ts";
import { renderUsage } from "../src/ui-usage.ts";

const NOW = Date.parse("2026-11-30T10:00:00Z");
const at = (ms: number) => new Date(NOW + ms).toISOString();

const windows = (): UsageGroup[] => [
	{ id: "five-hour", label: "5h Window", remainingFraction: 0.3, resetTime: at(3 * HOUR) },
	{ id: "seven-day", label: "7d Window", remainingFraction: 0.6, resetTime: at(2 * DAY + MIN) },
];

function codex(name: string, extra: Partial<UsageAccount>): UsageAccount {
	return {
		provider: "codex",
		account: `${name}@example.com`,
		authIndex: name,
		label: `${name}@example.com`,
		status: "active",
		disabled: false,
		unavailable: false,
		success: 5,
		failed: 1,
		lastRequestAt: null,
		supported: true,
		groups: windows(),
		...extra,
	};
}

function doc(
	accounts: UsageAccount[],
	strategy: NonNullable<UsageDocument["routing"]>["strategy"],
	session?: UsageDocument["session"],
): UsageDocument {
	return {
		schemaVersion: 1,
		generatedAt: at(0),
		unsupportedProviders: [],
		accounts,
		routing: { strategy },
		...(session ? { session } : {}),
	};
}

const headerOf = (text: string[], who: string) => {
	const i = text.findIndex((l) => l.includes(`${who}@example.com`) && l.includes("●"));
	assert.ok(i >= 0, `no header for ${who}`);
	return { i, line: text[i]! };
};

// B is listed first by the bridge; the tab must still put A (priority 100) first.
const activeDoc = doc(
	[
		codex("B", { priority: 50, weight: 1, routing: { active: false, share: 0 } }),
		codex("A", { priority: 100, weight: 1, routing: { active: true, share: 1 } }),
	],
	"round-robin",
	{ status: "bound", authIndex: "A" },
);

const sharedDoc = doc(
	[
		codex("A", { priority: 100, weight: 3, routing: { active: true, share: 0.75 } }),
		codex("C", { priority: 100, weight: 1, routing: { active: true, share: 0.25 } }),
		codex("B", { priority: 50, weight: 1, routing: { active: false, share: 0 } }),
	],
	"weighted-round-robin",
);

for (const width of [80, 120]) {
	await test(`[${width}] active account marked and listed before the lower priority`, () => {
		const text = renderUsage(activeDoc, { width, now: NOW }).map(row => plain(row.text));
		const a = headerOf(text, "A");
		const b = headerOf(text, "B");
		assert.match(a.line, /◆ A@example\.com\s+serves new requests/);
		assert.match(b.line, /^ {2}● B@example\.com$/);
		assert.ok(!b.line.includes("▶"), b.line);
		assert.ok(a.i < b.i, "A before B");
		// One-account tier: no share; round robin with weight 1: no weight.
		assert.ok(!a.line.includes("%"), a.line);
		assert.ok(!a.line.includes(" w "), a.line);
		assert.ok(a.line.includes("◆"), a.line);
		for (const l of text) assert.ok(l.length <= width, `${l.length}: ${l}`);
	});

	await test(`[${width}] shared tier shows each share and the weights`, () => {
		const text = renderUsage(sharedDoc, { width, now: NOW, verbose: true }).map(row => plain(row.text));
		const a = headerOf(text, "A");
		const c = headerOf(text, "C");
		const b = headerOf(text, "B");
		assert.match(a.line, /serves new requests 75%/);
		assert.match(text[a.i + 1]!, /priority 100 · weight 3/);
		assert.match(c.line, /serves new requests 25%/);
		assert.match(text[c.i + 1]!, /priority 100 · weight 1/);
		assert.match(text[b.i + 1]!, /priority 50 · weight 1/);
		assert.ok(!b.line.includes("▶") && !b.line.includes("%"), b.line);
		assert.ok(a.i < c.i && c.i < b.i, "priority order, bridge order within a tier");
		for (const l of text) assert.ok(l.length <= width, `${l.length}: ${l}`);
	});
}

await test("weight shown under plain round robin only when it differs from 1", () => {
	const d = doc(
		[codex("A", { priority: 100, weight: 2, routing: { active: true, share: 1 } })],
		"round-robin",
	);
	const text = renderUsage(d, { width: 120, now: NOW, verbose: true }).map(row => plain(row.text));
	assert.match(text[headerOf(text, "A").i + 1]!, /priority 100 · weight 2/);
});

await test("the bound account carries the session marker, lastServed does not", () => {
	const d = doc(activeDoc.accounts, "round-robin", {
		status: "bound",
		authIndex: "A",
		lastServed: { authIndex: "B", provider: "codex", at: at(-MIN) },
	});
	const text = renderUsage(d, { width: 120, now: NOW }).map(row => plain(row.text));
	assert.ok(headerOf(text, "A").line.includes("◆"));
	assert.ok(!headerOf(text, "B").line.includes("◆"));
});

await test("old bridge: no prio, no ▶, no routing legend", () => {
	const d: UsageDocument = {
		schemaVersion: 1,
		generatedAt: at(0),
		unsupportedProviders: [],
		accounts: [codex("A", {}), codex("B", {})],
	};
	const text = renderUsage(d, { width: 80, now: NOW }).map(row => plain(row.text));
	assert.ok(!text.some((l) => l.includes("prio") || l.includes("▶")), text.join("\n"));
	assert.match(headerOf(text, "A").line, /^ {2}● A@example\.com$/);
});

done("ui-usage-routing.test.ts");
