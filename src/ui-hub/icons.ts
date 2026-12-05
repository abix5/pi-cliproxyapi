// One coherent glyph set for the hub; every glyph is a single terminal cell.
// State reads by colour AND shape, so it survives NO_COLOR / monochrome:
// ◉ on by hand (accent), ● on by rule/alias/kept (success), ○ off (dim).
import type { ProxyConfig } from "../config.ts";
import type { SelectionRow } from "../model-filter.ts";
import type { Theme } from "../ui-picker/types.ts";
import type { ProviderEntry } from "../ui-picker/types.ts";
import { blocked, markOf } from "./models-list.ts";

export const ICON = {
	on: "●",
	off: "○",
	include: "⊕",
	exclude: "⊖",
	hand: "◉",
	alias: "←",
	kept: "⟲",
	missing: "⚠",
	blocked: "⊘",
	cursor: "❯",
	open: "▾",
	folded: "▸",
	hit: "▌",
	error: "✗",
} as const;

export const stateIcon = (theme: Theme, on: boolean, hand = false) =>
	on && hand
		? theme.fg("accent", ICON.hand)
		: on
			? theme.fg("success", ICON.on)
			: theme.fg("dim", ICON.off);

export const ruleIcon = (theme: Theme, kind: "include" | "exclude") =>
	kind === "include"
		? theme.fg("success", ICON.include)
		: theme.fg("error", ICON.exclude);

/**
 * Why a row is on or off, as icons: the decisive cause first, then what it
 * overrides (dim), then the subtle alias marker. Empty = follows rules, none
 * match.
 */
export function causeOf(
	theme: Theme,
	cfg: ProxyConfig,
	p: ProviderEntry,
	row: SelectionRow,
	/** Image models carry a dim `img` tag ahead of the cause. */
	image = false,
): string {
	const parts: string[] = [];
	const gate = blocked(cfg, p, row);
	const mark = markOf(cfg, p, row.id);
	if (gate === "! not on proxy")
		parts.push(theme.fg("warning", `${ICON.missing} not on proxy`));
	else if (gate) parts.push(theme.fg("warning", `${ICON.blocked} ${gate}`));
	else if (mark !== "follow") {
		// The mark is independent: list every rule that also matches. An
		// exclude the mark beats is dimmed.
		const o = row.overridden ?? {};
		if (o.include?.length)
			parts.push(`${ruleIcon(theme, "include")} ${o.include.join(" ")}`);
		if (o.exclude?.length)
			parts.push(theme.fg("dim", `${ICON.exclude} ${o.exclude.join(" ")}`));
	} else if (row.reason === "include" && row.by)
		parts.push(`${ruleIcon(theme, "include")} ${row.by}`);
	else if (row.reason === "exclude" && row.by)
		parts.push(`${ruleIcon(theme, "exclude")} ${row.by}`);
	else if (row.reason === "family")
		parts.push(theme.fg("muted", `${ICON.alias} legacy family`));
	if (!gate || gate !== "! not on proxy") {
		// Retention is shown where it is the only thing besides a hand mark.
		const ruled = row.reason === "include" || !!row.overridden?.include?.length;
		if (row.reason === "kept" || (mark !== "follow" && row.kept && !ruled && !row.aliases?.length))
			parts.push(theme.fg("muted", `${ICON.kept} kept · a running session uses it`));
		for (const a of row.aliases ?? [])
			parts.push(theme.fg("muted", `${ICON.alias} ${a}`));
	}
	// The circle shows the hand mark; say `manual` only where nothing else
	// explains the row (hand-only, or a mark the proxy/gate ignores).
	if (mark !== "follow" && (!parts.length || !row.on))
		parts.unshift(theme.fg("dim", "manual"));
	if (image) parts.unshift(theme.fg("dim", "img"));
	return parts.join("  ");
}
