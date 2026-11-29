// Duration, multiplier and clock formatters: boundaries.
import { DAY, done, HOUR, MIN, test } from "./_env.ts";

import assert from "node:assert/strict";

import {
	formatClock,
	formatCountdown,
	formatDuration,
	formatMultiplier,
	paceLevel,
} from "../src/quota-format.ts";

await test("duration under an hour", () => {
	assert.equal(formatDuration(59 * MIN), "0:59");
	assert.equal(formatDuration(59 * MIN + 59_999), "0:59", "rounds down");
	assert.equal(formatDuration(0), "0:00");
	assert.equal(formatDuration(-5 * MIN), "0:00", "past reset");
	assert.equal(formatDuration(Number.NaN), "0:00");
});

await test("duration under a day", () => {
	assert.equal(formatDuration(4 * HOUR + 40 * MIN), "4:40");
	assert.equal(formatDuration(4 * HOUR + 40 * MIN + 59_000), "4:40");
	assert.equal(formatDuration(23 * HOUR + 59 * MIN), "23:59");
	assert.equal(formatDuration(DAY - 1), "23:59");
});

await test("duration from a day up", () => {
	assert.equal(formatDuration(DAY), "1д0ч");
	assert.equal(formatDuration(2 * DAY + 4 * HOUR), "2д4ч");
	assert.equal(formatDuration(2 * DAY + 4 * HOUR + 59 * MIN), "2д4ч");
	assert.equal(formatDuration(6 * DAY + 23 * HOUR + 59 * MIN), "6д23ч");
});

await test("countdown from ISO", () => {
	const now = Date.parse("2026-11-30T10:00:00Z");
	assert.equal(formatCountdown("2026-11-30T14:40:00Z", now), "4:40");
	assert.equal(formatCountdown(null, now), null);
	assert.equal(formatCountdown("garbage", now), null);
});

await test("multiplier one decimal, truncated", () => {
	assert.equal(formatMultiplier(2.14), "2.1x");
	assert.equal(formatMultiplier(1.0), "1.0x");
	assert.equal(formatMultiplier(1.5), "1.5x");
	assert.equal(formatMultiplier(1.49), "1.4x");
	assert.equal(formatMultiplier(2.3), "2.3x", "no float drift");
	assert.equal(formatMultiplier(0.4), "0.4x");
	assert.equal(formatMultiplier(0), "0.0x");
});

await test("multiplier colour thresholds", () => {
	assert.equal(paceLevel(0.6), "ok");
	assert.equal(paceLevel(0.999), "ok");
	assert.equal(paceLevel(1.0), "warning");
	assert.equal(paceLevel(1.49), "warning");
	assert.equal(paceLevel(1.5), "error");
	assert.equal(paceLevel(2.14), "error");
	assert.equal(paceLevel(Number.NaN), "ok");
});

await test("clock time", () => {
	const now = Date.parse("2026-11-30T10:00:00Z"); // a Monday
	assert.equal(formatClock("2026-11-30T14:20:00Z", now), "14:20");
	assert.equal(formatClock("2026-12-01T09:59:00Z", now), "09:59");
	assert.equal(formatClock("2026-12-01T10:00:00Z", now), "Tue 10:00");
	assert.equal(formatClock("nope", now), null);
});

await test("multiplier text never crosses its colour boundary", () => {
	assert.equal(formatMultiplier(1.49999999999), "1.4x");
	assert.equal(paceLevel(1.49999999999), "warning");
	assert.equal(formatMultiplier(0.99999999999), "0.9x");
	assert.equal(formatMultiplier(1.5), "1.5x");
	assert.equal(formatMultiplier(2.3), "2.3x");
	assert.equal(formatMultiplier(Number.NaN), "0.0x");
});

done("quota-format.test.ts");
