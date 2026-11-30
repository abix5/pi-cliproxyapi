import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { pad } from "../ui-picker/render-text.ts";
import { takeSlice } from "./shell.ts";

const keys: Record<string, string[]> = {
	Models: [
		"↑↓      move",
		"←→      select provider",
		"space   turn model on/off",
		"n/e/d   new / edit / delete rule",
		"N/D     create / delete group",
		"/  o    filter by name / only on",
	],
	Aliases: [
		"↑↓      select alias",
		"n/e/d   new / edit / delete",
		"a enter add suggestion",
		"A       add all suggested",
	],
	Usage: [
		"↑↓      move",
		"←→      fold / open",
		"f       fold/open all groups",
		"v       details and disabled accounts",
	],
	Settings: ["e enter edit field", "t       test connection"],
	Diag: [
		"↑↓      select check",
		"←→      more detail",
		"enter   open fixing tab",
		"r       re-check",
	],
};
export function helpBody(tab: string, w: number, h: number) {
	const halves = (a: string, b: string) => pad(a, Math.floor(w * 0.55)) + b;
	const common = [
		" How it works",
		"   Models    what Pi may use. ● on = the model shows in /model.",
		"             On by hand (space), by a rule, or because an alias points at it.",
		"   Rules     + include turns matching names on · − exclude keeps them off.",
		"             by hand beats − exclude · − exclude beats + include and aliases",
		"   Aliases   your name for the newest matching model. A session keeps its",
		"             starting version. Nothing reaches Pi until you save.",
	];
	const global = [
		"tab · 1-5   switch tab",
		"s           save and apply",
		"r           reload from proxy",
		"4           Settings",
		"?           this help",
		"q · esc     close",
	];
	return takeSlice(
		[
			...common,
			halves(` Keys on ${tab}`, " Everywhere"),
			...global.map((g, i) => halves(`   ${keys[tab]?.[i] ?? ""}`, ` ${g}`)),
		],
		0,
		h,
	);
}
export const closeHint = "s save and close · d discard · esc keep editing";
export function closeModal(body: string[], diff: string[], width: number) {
	const w = Math.min(width - 4, 68),
		inside = w - 2;
	const lines = [
		...diff.slice(0, 5),
		...(diff.length > 5 ? [`… ${diff.length - 5} more`] : []),
		"",
		"Nothing reaches Pi until you save.",
		"",
		"s save and close    d discard and close    esc keep editing",
	];
	const title = `┌─ ${diff.length} unsaved change${diff.length === 1 ? "" : "s"} `;
	const box = [
		title + "─".repeat(w - visibleWidth(title) - 1) + "┐",
		...lines.map((l) => "│" + pad("  " + l, inside) + "│"),
		"└" + "─".repeat(inside) + "┘",
	];
	const start = Math.max(0, Math.floor((body.length - box.length) / 2));
	return body.map((line, i) => {
		const row = box[i - start];
		return row
			? " ".repeat(Math.floor((width - w) / 2)) + truncateToWidth(row, w)
			: line;
	});
}
