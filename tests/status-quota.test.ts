// Footer quota segment: countdown, conditional multiplier, session account.
import { DAY, done, HOUR, MIN, test } from "./_env.ts";

import assert from "node:assert/strict";

import type {
	UsageAccount,
	UsageDocument,
	UsageGroup,
	UsagePace,
} from "../src/fetch-usage.ts";
import { renderQuotaSegment } from "../src/status-quota.ts";

const NOW = Date.parse("2026-11-30T10:00:00Z");
const at = (ms: number) => new Date(NOW + ms).toISOString();

/** Theme that tags colours so tests can read both text and colour. */
const theme = {
	fg: (color: string, text: string) => `«${color}|${text}»`,
};
const plain = (s: string) => s.replace(/«\w+\|/g, "").replace(/»/g, "");
const ICON = "\u{F0627} ";

function group(
	id: string,
	label: string,
	remaining: number,
	resetIn: number | null,
	pace?: UsagePace,
): UsageGroup {
	return {
		id,
		label,
		remainingFraction: remaining,
		resetTime: resetIn === null ? null : at(resetIn),
		...(pace ? { pace } : {}),
	};
}

function account(authIndex: string, groups: UsageGroup[]): UsageAccount {
	return {
		provider: "claude",
		account: `${authIndex}@example.com`,
		authIndex,
		label: `${authIndex}@example.com`,
		status: "active",
		disabled: false,
		unavailable: false,
		success: 0,
		failed: 0,
		lastRequestAt: null,
		supported: true,
		groups,
	};
}

function doc(accounts: UsageAccount[], session?: UsageDocument["session"]) {
	return {
		schemaVersion: 1,
		generatedAt: at(0),
		unsupportedProviders: [],
		accounts,
		...(session ? { session } : {}),
	} satisfies UsageDocument;
}

const pace = (multiplier: number): UsagePace => ({
	multiplier,
	burnPerHour: 0.2,
	exhaustAt: at(2 * HOUR),
	sampleMinutes: 30,
});

const render = (d: UsageDocument, model = "claude-opus-5-5") =>
	renderQuotaSegment(d, "anthropic", theme, model, NOW);

await test("normal: countdown per window, no pace shown", () => {
	const out = render(
		doc([
			account("a", [
				group("five-hour", "5h Session", 0.69, 4 * HOUR + 40 * MIN, pace(0.6)),
				group("seven-day", "7d Weekly", 0.81, 2 * DAY + 4 * HOUR),
			]),
		]),
	)!;
	assert.equal(plain(out), `${ICON}5h ⣶69 ↻4:40  7d ⣷81 ↻2д4ч`);
});

await test("sustainable pace 0.6: no multiplier", () => {
	const out = render(
		doc([account("a", [group("five-hour", "5h", 0.69, 4 * HOUR + 40 * MIN, pace(0.6))])]),
	)!;
	assert.ok(!plain(out).includes("x"), plain(out));
});

await test("burning too fast 2.14: red 2.1x", () => {
	const out = render(
		doc([account("a", [group("five-hour", "5h", 0.31, 4 * HOUR + 40 * MIN, pace(2.14))])]),
	)!;
	// 31% maps to the third braille level of the existing gauge.
	assert.equal(plain(out), `${ICON}5h ⣀31 ↻4:40 2.1x`);
	assert.ok(out.includes("«error|2.1x»"), out);
});

await test("1.2x is yellow, 1.0x is shown, 0.99x is hidden", () => {
	const at5h = (m: number) =>
		render(doc([account("a", [group("five-hour", "5h", 0.5, HOUR, pace(m))])]))!;
	assert.ok(at5h(1.2).includes("«warning|1.2x»"));
	assert.ok(at5h(1.0).includes("«warning|1.0x»"));
	assert.ok(at5h(1.5).includes("«error|1.5x»"));
	assert.ok(!plain(at5h(0.99)).includes("x"));
});

await test("old bridge: remaining and countdown only", () => {
	const out = render(
		doc([
			account("a", [
				group("five-hour", "5h", 0.69, 4 * HOUR + 40 * MIN),
				group("seven-day", "7d", 0.81, 2 * DAY + 4 * HOUR),
			]),
		]),
	)!;
	assert.equal(plain(out), `${ICON}5h ⣶69 ↻4:40  7d ⣷81 ↻2д4ч`);
});

await test("window without reset time: no countdown", () => {
	const out = render(doc([account("a", [group("five-hour", "5h", 0.69, null)])]))!;
	assert.equal(plain(out), `${ICON}5h ⣶69`);
});

const two = [
	account("low", [group("five-hour", "5h", 0.31, HOUR, pace(2.14))]),
	account("high", [group("five-hour", "5h", 0.9, 3 * HOUR)]),
];

await test("bound session shows its own account, not the max", () => {
	const out = render(doc(two, { status: "bound", authIndex: "low" }))!;
	assert.equal(plain(out), `${ICON}5h ⣀31 ↻1:00 2.1x`);
});

await test("unbound session falls back to max remaining", () => {
	assert.equal(
		plain(render(doc(two, { status: "unbound" }))!),
		`${ICON}5h ⣾90 ↻3:00`,
	);
	assert.equal(plain(render(doc(two))!), `${ICON}5h ⣾90 ↻3:00`);
	assert.equal(
		plain(render(doc(two, { status: "ambiguous", authIndex: "low" }))!),
		`${ICON}5h ⣾90 ↻3:00`,
	);
});

await test("bound to an account of another provider falls back", () => {
	const out = render(doc(two, { status: "bound", authIndex: "codex-acct" }))!;
	assert.equal(plain(out), `${ICON}5h ⣾90 ↻3:00`);
});

await test("model-scoped weekly window carries its own countdown", () => {
	const out = render(
		doc([
			account("a", [
				group("seven-day", "7d Weekly", 0.81, 2 * DAY + 4 * HOUR),
				group("seven-day-fable", "7d Fable", 0.5, 3 * DAY, pace(1.2)),
			]),
		]),
		"claude-fable-5",
	)!;
	assert.equal(plain(out), `${ICON}7d ⣷81 ↻2д4ч  Fable ⣤50 ↻3д0ч 1.2x`);
});

await test("custom provider: hidden", () => {
	assert.equal(
		renderQuotaSegment(doc(two), "myproxy-glm", theme, "glm-5", NOW),
		null,
	);
});

done("status-quota.test.ts");
