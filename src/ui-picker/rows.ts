// Row renderers for the Models tab panels: providers | rules | models.
// Every function returns a string of exactly `width` visible cells.
//
// The cursor is drawn differently for the focused panel (▶ accent) and an
// unfocused one (▸ muted), so the selection stays visible across panels.

import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

import type { SelectionRow } from "../model-filter.ts";
import { pad } from "./render-text.ts";
import type { ProviderEntry, Theme } from "./types.ts";

export interface RowCtx {
	theme: Theme;
	width: number;
	isCursor: boolean;
	isFocused: boolean;
}

function cursorMark(theme: Theme, isCursor: boolean, isFocused: boolean): string {
	if (!isCursor) return "  ";
	if (isFocused) return theme.fg("accent", "▶ ");
	return theme.fg("muted", "▸ ");
}

/** Cut plain text to `width` cells with `…`; empty when there is no room. */
function cut(text: string, width: number): string {
	if (width <= 0) return "";
	return truncateToWidth(text, width, "…");
}

/** `left` and `right` on one line, `right` flush with the right edge. */
function spread(left: string, right: string, width: number): string {
	const gap = width - visibleWidth(left) - visibleWidth(right);
	if (gap < 1) return pad(left, width);
	return `${left}${" ".repeat(gap)}${right}`;
}

/** The reason column of a model row (models-view spec wording). */
export function reasonText(row: SelectionRow): string {
	switch (row.reason) {
		case "pinned":
			return "pinned";
		case "include":
			return `+ ${row.by ?? ""}`;
		case "family":
			return "latest family";
		case "exclude":
			return `− ${row.by ?? ""}`;
		case "other-group":
			return `in ${row.by ?? ""}`;
		case "api-mismatch":
			return "api mismatch";
		case "not-on-proxy":
			return "not on proxy";
		case "unsupported-api":
			return "unsupported API";
		default:
			return "";
	}
}

// --------------------------------------------------------------------------- providers

/** `warn`: the provider's API cannot be registered (shown as ⚠ before the count). */
export function renderProviderRow(
	p: ProviderEntry,
	count: number,
	ctx: RowCtx & { warn?: boolean },
): string {
	const { theme, width, isCursor, isFocused } = ctx;
	const mark = cursorMark(theme, isCursor, isFocused);
	const tag =
		p.kind === "builtin" ? theme.fg("accent", "B") : theme.fg("warning", "C");
	const countText = String(count).padStart(3);
	const warn = ctx.warn ? `${theme.fg("warning", "⚠")} ` : "";
	const nameText = cut(p.name, width - 2 - 2 - countText.length - 1 - visibleWidth(warn));
	const name =
		count === 0
			? theme.fg("dim", nameText)
			: isCursor && isFocused
				? theme.bold(theme.fg("accent", nameText))
				: nameText;
	const right =
		warn + (count === 0 ? theme.fg("dim", countText) : theme.fg("success", countText));
	return spread(`${mark}${tag} ${name}`, right, width);
}

export function renderNewProviderRow(
	theme: Theme,
	isCursor: boolean,
	isFocused: boolean,
	width: number,
): string {
	const mark = cursorMark(theme, isCursor, isFocused);
	const label = "＋ new group…";
	const body =
		isCursor && isFocused
			? theme.bold(theme.fg("accent", label))
			: theme.fg("accent", label);
	return pad(`${mark}${body}`, width);
}

// --------------------------------------------------------------------------- rules

export function renderRuleRow(
	kind: "include" | "exclude",
	pattern: string,
	matches: number,
	ctx: RowCtx,
): string {
	const { theme, width, isCursor, isFocused } = ctx;
	const mark = cursorMark(theme, isCursor, isFocused);
	const sign =
		kind === "include" ? theme.fg("success", "+") : theme.fg("error", "−");
	const countText = `${matches} match`;
	const right =
		matches === 0 ? theme.fg("warning", countText) : theme.fg("dim", countText);
	const text = cut(pattern, width - 4 - countText.length - 1);
	const body = isCursor && isFocused ? theme.fg("accent", text) : text;
	return spread(`${mark}${sign} ${body}`, right, width);
}

/**
 * The inline pattern editor: sign, typed text with a block cursor (its tail
 * when it does not fit) and the match count or an error on the right.
 */
export function renderPatternInput(
	theme: Theme,
	kind: "include" | "exclude",
	text: string,
	status: { matches?: number; error?: string },
	width: number,
): string {
	const sign =
		kind === "include" ? theme.fg("success", "+") : theme.fg("error", "−");
	const right =
		status.error !== undefined
			? theme.fg("error", cut(status.error, Math.max(0, width - 12)))
			: status.matches === undefined
				? ""
				: status.matches === 0
					? theme.fg("warning", "0 match")
					: theme.fg("accent", `${status.matches} match`);
	// "› " + sign + " " + text + "█" + at least one space before `right`.
	const room = Math.max(1, width - 6 - visibleWidth(right));
	let shown = text;
	if (visibleWidth(shown) > room)
		while (shown.length > 0 && visibleWidth(shown) > room - 1) shown = shown.slice(1);
	const typed = `${shown !== text ? "…" : ""}${shown}`;
	return spread(
		`${theme.fg("accent", "› ")}${sign} ${theme.fg("accent", typed)}${theme.fg("accent", "█")}`,
		right,
		width,
	);
}

// --------------------------------------------------------------------------- models

/** Longest id a model row always shows in full. */
export const MODEL_ID_CELLS = 40;

/** How a typed pattern would leave a matching row: its state and a label. */
export interface PreviewMark {
	on: boolean;
	label: "newly on" | "turning off" | "already on" | "stays off" | "stays on" | "already off";
}

export function renderModelRow(
	row: SelectionRow,
	opts: { preview?: PreviewMark; warn?: boolean },
	ctx: RowCtx,
): string {
	const { theme, width, isCursor, isFocused } = ctx;
	const mark = cursorMark(theme, isCursor, isFocused);
	const on = opts.preview ? opts.preview.on : row.on;
	const dot = on ? theme.fg("success", "●") : theme.fg("dim", "○");
	const warn = opts.warn ? " ⚠" : "";
	const avail = width - 4 - warn.length;
	const idCells = Math.min(visibleWidth(row.id), MODEL_ID_CELLS, Math.max(1, avail));
	const idText = cut(row.id, idCells);
	const reasonRaw = opts.preview ? opts.preview.label : reasonText(row);
	const reason = cut(reasonRaw, avail - visibleWidth(idText) - 1);
	const id = isCursor && isFocused ? theme.fg("accent", idText) : idText;
	const reasonStyled = opts.preview
		? theme.bold(theme.fg("accent", reason))
		: row.on
			? theme.fg("muted", reason)
			: theme.fg("dim", reason);
	return spread(
		`${mark}${dot} ${id}${warn ? theme.fg("warning", warn) : ""}`,
		reasonStyled,
		width,
	);
}

// --------------------------------------------------------------------------- chrome

/** Panel title bar: `label ── extra ───────`, accent when focused. */
export function renderPanelBar(
	theme: Theme,
	label: string,
	extra: string,
	width: number,
	isFocused: boolean,
): string {
	const title = isFocused
		? theme.bold(theme.fg("accent", ` ${label} `))
		: theme.fg("muted", ` ${label} `);
	const mid = extra ? `${theme.fg("borderAccent", "──")} ${extra} ` : "";
	const used = visibleWidth(title) + visibleWidth(mid);
	const fill = theme.fg("borderAccent", "─".repeat(Math.max(0, width - used)));
	return pad(`${title}${mid}${fill}`, width);
}

/** Owner subheader inside the custom-pool list. */
export function renderSubheader(theme: Theme, label: string, width: number): string {
	return pad(`  ${theme.fg("warning", cut(label, width - 2))}`, width);
}

/** One dim line explaining why a panel is empty. */
export function renderEmpty(theme: Theme, label: string, width: number): string {
	return pad(`  ${theme.fg("dim", cut(label, width - 2))}`, width);
}
