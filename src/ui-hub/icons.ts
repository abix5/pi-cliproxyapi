// One coherent glyph set for the hub. Every glyph is a single terminal cell
// except ✋, which pi-tui and common terminals measure as two; layout code
// always pads with visibleWidth, so columns stay aligned either way.
import type { ProxyConfig } from "../config.ts";
import type { SelectionRow } from "../model-filter.ts";
import type { Theme } from "../ui-picker/types.ts";
import { blocked, markOf, type GroupRef } from "./models-list.ts";

export const ICON = {
	on: "●",
	off: "○",
	include: "⊕",
	exclude: "⊖",
	hand: "✋",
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

export const stateIcon = (theme: Theme, on: boolean) =>
	on ? theme.fg("success", ICON.on) : theme.fg("dim", ICON.off);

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
	p: GroupRef,
	row: SelectionRow,
): string {
	const parts: string[] = [];
	const gate = p.kind === "unavailable" ? "" : blocked(cfg, p, row);
	const mark = p.kind === "unavailable" ? "follow" : markOf(cfg, p, row.id);
	if (mark !== "follow") parts.push(ICON.hand);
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
	return parts.join("  ");
}
