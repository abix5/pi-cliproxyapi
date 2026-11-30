// Shared TUI primitives for the /cliproxy hub.
//
// One home for the scroll math + chrome (tab bar, status header) that used to
// be copy-pasted across the picker, the read-only overlay, and the setup
// wizard. Everything here is pure and ANSI-aware.

import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

import type { FrameFooter } from "../ui-frame.ts";
import { pad } from "../ui-picker/render-text.ts";
import type { Theme } from "../ui-picker/types.ts";

export interface TabSpec {
	id: string;
	label: string;
}

/**
 * Render the hub tab bar as a single `width`-cell line.
 *   Models  \u2502  Usage  \u2502  Diagnostics
 * The active tab is bold/accent; the rest are dimmed.
 */
export function tabBar(
	theme: Theme,
	tabs: TabSpec[],
	activeIdx: number,
	width: number,
): string {
	const sep = theme.fg("borderAccent", "\u2502");
	const cells = tabs.map((t, i) => {
		const label = `${i + 1} ${t.label}`;
		return i === activeIdx
			? theme.bold(theme.fg("accent", ` ${label} `))
			: theme.fg("dim", ` ${label} `);
	});
	return pad(` ${cells.join(sep)}`, width);
}

export interface KeyHint {
	key: string;
	label: string;
	/** Smaller numbers take precedence. */
	priority: number;
}

interface HeaderItems {
	state: string;
	counts: string;
	endpoint: string;
	key: string;
}

export function statusHeader(
	theme: Theme,
	items: HeaderItems,
	width: number,
): string {
	// Messages (refresh errors especially) may carry line breaks or tabs; the
	// header is one terminal line, so fold them into spaces.
	const oneLine = (s: string) => s.replace(/[\r\n\t]+/g, " ");
	const state = oneLine(items.state);
	const counts = oneLine(items.counts);
	const endpoint = oneLine(items.endpoint);
	const key = oneLine(items.key);
	const gap = theme.fg("dim", " · ");
	const join = (...parts: string[]) => ` ${parts.filter(Boolean).join(gap)}`;
	let line = join(state, counts, endpoint, key);
	if (visibleWidth(line) > width) {
		const room =
			width - visibleWidth(join(state, counts, key)) - visibleWidth(gap);
		let short = "";
		if (room >= 4) {
			let suffix = "";
			for (const ch of Array.from(endpoint).reverse()) {
				if (visibleWidth(ch + suffix) >= room) break;
				suffix = ch + suffix;
			}
			short = `…${suffix}`;
		}
		line = join(state, counts, short, key);
	}
	if (visibleWidth(line) > width) line = join(state, counts);
	if (visibleWidth(line) > width) line = join(state);
	return truncateToWidth(line, width, "", true);
}

export const GLOBAL_KEYS = [
	{ keys: ["[", "]", "1", "2", "3"], action: "switch tab" },
	{ keys: ["tab", "shift+tab"], action: "cycle tabs outside Models" },
	{ keys: ["r"], action: "refresh" },
	{ keys: ["e"], action: "setup" },
	{ keys: ["s"], action: "save" },
	{ keys: ["?"], action: "keys" },
	{ keys: ["q", "esc", "ctrl+c"], action: "close" },
];

export function fitFooter(
	width: number,
	hints: KeyHint[],
	dirty: boolean,
	input: boolean,
): FrameFooter {
	const badge = input ? "" : ` ${dirty ? "s save · " : ""}? keys · q close `;
	const available = width - 3 - visibleWidth(badge);
	let hint = "";
	const optional = [...hints]
		.sort((a, b) => a.priority - b.priority)
		.map((h) => `${h.key} ${h.label}`);
	if (!input)
		optional.push(
			"r refresh",
			"e setup",
			"1-3 tab",
			...(dirty ? [] : ["s save"]),
		);
	for (const text of optional) {
		const next = `${hint}${hint ? "· " : " "}${text} `;
		if (visibleWidth(next) > available) break;
		hint = next;
	}
	return { hint, badge };
}

export function stateLine(
	theme: Theme,
	kind: "empty" | "loading" | "error",
	message: string,
	width: number,
	recovery = "",
): string {
	const suffix = recovery ? ` · ${recovery}` : "";
	const text = truncateToWidth(
		message.replace(/[\r\n]+/g, " "),
		Math.max(0, width - visibleWidth(suffix)),
		"…",
	);
	return theme.fg(kind === "error" ? "error" : "dim", `${text}${suffix}`);
}

/** A full-width horizontal rule used to divide chrome from the view body. */
export function ruleLine(theme: Theme, width: number): string {
	return theme.fg("borderAccent", "\u2500".repeat(Math.max(0, width)));
}

/**
 * Slice `lines` to exactly `count` rows starting at `scroll`, padding the tail
 * with empty strings so the caller always gets a fixed-height block.
 */
export function takeSlice(
	lines: string[],
	scroll: number,
	count: number,
): string[] {
	const s = lines.slice(scroll, scroll + count);
	while (s.length < count) s.push("");
	return s;
}

/**
 * Compute a scroll offset that keeps a cursor visible inside `visible` rows.
 *
 * Two cursor coords:
 *   - cursorTop: the highest line that must stay visible (often a group
 *     subheader pinned right above the cursor on a group's first row).
 *   - cursorBottom: the cursor row itself.
 *
 * `stickyCount` rows at the top (panel headers) are pinned and never scroll
 * out from under the cursor block. Returns a clamped offset that never leaves
 * a gap above nor pushes the cursor below the window.
 */
export function clampScroll(
	cursorTop: number,
	cursorBottom: number,
	prev: number,
	visible: number,
	total: number,
	stickyCount: number,
): number {
	if (total <= visible) return 0;
	const maxScroll = Math.max(0, total - visible);
	if (cursorBottom < stickyCount) return 0;
	let scroll = Math.max(0, Math.min(prev, maxScroll));
	const topRow = scroll + stickyCount;
	if (cursorTop < topRow) {
		scroll = Math.max(0, cursorTop - stickyCount);
	}
	const bottomRow = scroll + visible - 1;
	if (cursorBottom > bottomRow) {
		scroll = Math.min(maxScroll, cursorBottom - (visible - 1));
	}
	return scroll;
}

/**
 * Simple offset-based clamp for flat (un-sticky) lists like usage/diagnostics.
 * Returns an offset within [0, total-visible].
 */
export function clampOffset(
	offset: number,
	visible: number,
	total: number,
): number {
	const max = Math.max(0, total - visible);
	return Math.max(0, Math.min(offset, max));
}

/** Number of visible cells in a string (re-export for view code). */
export { visibleWidth };
