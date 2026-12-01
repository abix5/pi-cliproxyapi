import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { SelectionRow } from "../model-filter.ts";
import type { Theme } from "../ui-picker/types.ts";
import { pad } from "../ui-picker/render-text.ts";

export function reason(row: SelectionRow): string {
	switch (row.reason) {
		case "pinned":
			return "by hand";
		case "manual-off":
			return "off by hand";
		case "include":
			return `+ ${row.by}`;
		case "exclude":
			return `− ${row.by}`;
		case "alias":
			return `alias ${row.by}`;
		case "kept":
			return typeof row.kept === "string" ? `kept · was ${row.kept}` : "kept";
		case "family":
			return "latest family";
		case "other-group":
			return `in group ${row.by}`;
		case "api-mismatch":
			return "⚠ API mismatch";
		case "not-on-proxy":
			return "not on proxy";
		case "unsupported-api":
			return "unsupported API";
		case "none":
			return "";
	}
}
export function heading(theme: Theme, text: string, width: number) {
	return theme.fg(
		"accent",
		truncateToWidth(` ${text} ` + "─".repeat(width), width, ""),
	);
}
export function columns(
	theme: Theme,
	width: number,
	focused: boolean,
	left: string,
	right: string,
) {
	const mid = Math.min(45, width - 16);
	const label = pad(truncateToWidth(left, mid - 3, "…"), mid - 2);
	return `${focused ? theme.fg("accent", "▶") : " "} ${label}${truncateToWidth(right, width - mid, "…")}`;
}
/** Keep the active chip and its counts visible even for an oversized group name. */
export function strip(
	theme: Theme,
	width: number,
	chips: { name: string; count: string }[],
	active: number,
) {
	const hint = "←→ provider",
		room = width - hint.length - 3;
	const labels = chips.map(({ name, count }, i) => {
		const selected = i === active,
			max = room - visibleWidth(count) - (selected ? 5 : 1);
		const chip = `${truncateToWidth(name, max, "…")} ${count}`;
		return selected ? theme.fg("accent", `‹ ${chip} ›`) : chip;
	});
	let text = labels[active] ?? "no providers · N new group";
	for (let i = active - 1; i >= 0; i--) {
		const next = labels[i] + "   " + text;
		if (visibleWidth(next) > room) break;
		text = next;
	}
	for (let i = active + 1; i < labels.length; i++) {
		const next = text + "   " + labels[i];
		if (visibleWidth(next) > room) break;
		text = next;
	}
	return ` ${pad(text, room)}  ${theme.fg("dim", hint)}`;
}
