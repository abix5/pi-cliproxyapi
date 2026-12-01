// Shared TUI primitives for the /cliproxy hub.
//
// One home for the scroll math + chrome (tab bar, status header) that used to
// be copy-pasted across the picker, the read-only overlay, and the setup
// wizard. Everything here is pure and ANSI-aware.

import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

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
	summary = "",
): string {
	const labels = tabs
		.map((tab, i) =>
			i === activeIdx
				? theme.bold(theme.fg("accent", `[${i + 1} ${tab.label}]`))
				: `${i + 1} ${tab.label}`,
		)
		.join("  ");
	const room = Math.max(0, width - visibleWidth(labels) - 3);
	const right = truncateToWidth(summary, room, "…");
	return pad(` ${labels}`, width - visibleWidth(right) - 1) + right + " ";
}

export interface KeyHint {
	key: string;
	label: string;
	/** Smaller numbers take precedence. */
	priority: number;
	/** Reserves its width (as blanks) without being shown. */
	ghost?: boolean;
}

export const GLOBAL_KEYS = [
	{ keys: ["1", "2", "3", "4", "tab", "shift+tab"], action: "switch tab" },
	{ keys: ["s"], action: "save and apply" },
	{ keys: ["r"], action: "reload from proxy" },
	{ keys: ["?"], action: "this help" },
	{ keys: ["q", "esc", "ctrl+c"], action: "close" },
];

/**
 * A key as a key cap: inverse accent ` key ` in Pi's theme, `[key]` when the
 * theme cannot draw inverse (plain tests, NO_COLOR). Both take key + 2 cells.
 */
export function keyCap(theme: Theme, key: string): string {
	const cap = ` ${key} `;
	const inv = theme.inverse?.(cap);
	return inv && inv !== cap
		? theme.bold(theme.fg("accent", inv))
		: theme.bold(theme.fg("accent", `[${key}]`));
}

/**
 * One footer line of `cap label` pairs in the given order. When too wide,
 * hints are dropped from the highest priority number down; a negative
 * priority is never dropped.
 */
export function keyBar(theme: Theme, hints: KeyHint[], width: number): string {
	const kept = [...hints];
	const cell = (h: KeyHint) =>
		h.ghost
			? " ".repeat(visibleWidth(`[${h.key}] ${h.label}`))
			: `${keyCap(theme, h.key)} ${theme.fg("dim", h.label)}`;
	const line = () => " " + kept.map(cell).join("  ");
	while (visibleWidth(line()) > width) {
		const drop = kept
			.filter((h) => h.priority >= 0)
			.sort((a, b) => b.priority - a.priority)[0];
		if (!drop) break;
		kept.splice(kept.indexOf(drop), 1);
	}
	return truncateToWidth(line(), width, "");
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
