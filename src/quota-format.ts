// Pure formatters shared by the footer and the Usage tab.
//
// Durations always round DOWN: a countdown that says 4:40 never resets before
// 4 hours 40 minutes have passed, and the footer re-renders on every poll.

const MINUTE_MS = 60_000;
const MINUTES_PER_DAY = 24 * 60;

/**
 * Time left as `h:mm` under a day, `NдNч` from a day up (`д`/`ч` are the
 * owner-approved day/hour suffixes). Negative or invalid input reads `0:00`.
 */
export function formatDuration(ms: number): string {
	const total = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / MINUTE_MS) : 0;
	if (total < MINUTES_PER_DAY) {
		const h = Math.floor(total / 60);
		const m = total % 60;
		return `${h}:${String(m).padStart(2, "0")}`;
	}
	const d = Math.floor(total / MINUTES_PER_DAY);
	const h = Math.floor((total % MINUTES_PER_DAY) / 60);
	return `${d}д${h}ч`;
}

/** Countdown to an RFC 3339 instant, or null when there is no usable time. */
export function formatCountdown(
	iso: string | null | undefined,
	now: number,
): string | null {
	if (!iso) return null;
	const t = Date.parse(iso);
	if (!Number.isFinite(t)) return null;
	return formatDuration(t - now);
}

/**
 * Multiplier with one decimal and an `x` suffix, truncated rather than
 * rounded so the digits never disagree with the colour: 1.49 reads `1.4x`
 * (yellow), not `1.5x`.
 */
export function formatMultiplier(m: number): string {
	const x = Number.isFinite(m) ? Math.max(0, m) : 0;
	// The epsilon keeps 2.3 from flooring to 2.2 through binary representation.
	let v = Math.floor(x * 10 + 1e-9) / 10;
	// ...but it must not lift a value across a colour boundary: 1.49999999999
	// is yellow, so it reads 1.4x, never 1.5x.
	if (x < 1.0) v = Math.min(v, 0.9);
	else if (x < 1.5) v = Math.min(v, 1.4);
	return `${v.toFixed(1)}x`;
}

/** How alarming a pace is: below 1.0 it lasts, 1.0–1.5 warns, from 1.5 it is red. */
export type PaceLevel = "ok" | "warning" | "error";

export function paceLevel(m: number): PaceLevel {
	if (!Number.isFinite(m) || m < 1.0) return "ok";
	if (m < 1.5) return "warning";
	return "error";
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * Local wall-clock time of an instant: `14:20` within the next 24 hours,
 * `Tue 14:20` further out so a weekly projection is not mistaken for today.
 */
export function formatClock(iso: string, now: number): string | null {
	const t = Date.parse(iso);
	if (!Number.isFinite(t)) return null;
	const d = new Date(t);
	const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
	if (t - now < MINUTES_PER_DAY * MINUTE_MS) return hm;
	return `${WEEKDAYS[d.getDay()]} ${hm}`;
}
