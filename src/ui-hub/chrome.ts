import { pad } from "../ui-picker/render-text.ts";
import { takeSlice, type KeyHint } from "./shell.ts";

import type { Theme } from "../ui-picker/types.ts";
import { ICON } from "./icons.ts";

const keys: Record<string, string[]> = {
	Usage: [
		"↑↓      move",
		"←→      fold / open",
		"f       fold/open all groups",
		"v       details and disabled accounts",
	],
	Settings: ["e       edit field", "t       test connection"],
	Diag: [
		"↑↓      select check",
		"←→      more detail",
		"enter   open fixing tab",
		"r       re-check",
	],
};
const GLOBAL = "1-5 tabs · s save · r refresh · q close";
function modelsHelp(t: Theme, w: number) {
	const hand = t.fg("accent", ICON.hand),
		on = t.fg("success", ICON.on),
		off = t.fg("dim", ICON.off),
		inc = t.fg("success", ICON.include),
		exc = t.fg("error", ICON.exclude);
	const left = [
		t.bold(" Circles"),
		`  ${hand} on by hand (space)`,
		`  ${on} on by a rule, alias or kept`,
		`  ${off} off`,
		t.bold(" Reasons"),
		pad(`  ${inc} include`, 18) + `${exc} exclude`,
		pad(`  ${t.fg("muted", ICON.alias)} alias`, 18) + `${t.fg("muted", ICON.kept)} kept`,
		pad(`  ${t.fg("warning", `${ICON.missing} not on proxy`)}`, 18) + t.fg("warning", `${ICON.blocked} blocked`),
	];
	const right = [
		t.bold("Keys"),
		"space  hand mark on / off",
		"+ -    add include / exclude rule",
		"e d    edit / delete focused rule",
		"←→     fold / open provider",
		"/ o    filter · on only",
		"N D    new / delete custom group",
		GLOBAL,
	];
	const col = Math.min(38, Math.floor(w / 2));
	return [
		...left.map((l, i) => pad(l, col) + right[i]),
		"",
		" Rules are globs: claude-* turns every Claude on, *haiku* keeps Haiku off.",
		` A hand mark ${hand} is independent of rules and keeps a model on even if excluded.`,
	];
}
const aliasesHelp = (t: Theme) => [
	" An alias is your stable name for the newest model matching a pattern:",
	`   latest/opus = claude-opus-*  ${t.fg("accent", "→")} claude-opus-5-5 today, the next one later.`,
	" New sessions follow the alias; a running session keeps its version.",
	"",
	t.bold(" Keys"),
	"   a add · e/↵ edit · d delete · ↑↓ move",
	"   form: tab next field · ←→ provider · ↵ save · esc cancel",
	`   ${t.fg("warning", ICON.missing)} the alias picks nothing now (no match, excluded, provider off)`,
	`   ${GLOBAL}`,
];
export function helpBody(theme: Theme, tab: string, w: number, h: number) {
	if (tab === "Models") return takeSlice(modelsHelp(theme, w), 0, h);
	if (tab === "Aliases") return takeSlice(aliasesHelp(theme), 0, h);
	const halves = (a: string, b: string) => pad(a, Math.floor(w * 0.55)) + b;
	const global = [
		"tab · 1-5   switch tab",
		"s           save and apply",
		"r           reload from proxy",
		"4           Settings",
		"q · esc     close",
	];
	return takeSlice(
		[
			" How it works",
			"   Models    what Pi may use: ● on shows in /model. Rules (⊕ include,",
			"             ⊖ exclude) pick families; ◉ hand marks beat excludes.",
			"   Aliases   your name for the newest matching model. A session keeps its",
			"             starting version. Nothing reaches Pi until you save.",
			"",
			halves(` Keys on ${tab}`, " Everywhere"),
			...global.map((g, i) => halves(`   ${keys[tab]?.[i] ?? ""}`, ` ${g}`)),
		],
		0,
		h,
	);
}
export const closeKeys: KeyHint[] = [
	{ key: "s", label: "save and close", priority: -1 },
	{ key: "d", label: "discard and close", priority: -1 },
	{ key: "esc", label: "keep editing", priority: -1 },
];
export function closeModal(diff: string[], height: number) {
	return takeSlice(
		[
			" Unsaved changes",
			"",
			...diff.slice(0, 5).map((change) => "   " + change),
			...(diff.length > 5 ? [`   … ${diff.length - 5} more`] : []),
			"",
			` Save applies ${
				diff.length === 2 ? "both changes" : "the draft"
			}. Discard leaves the saved config as it was.`,
			" Esc keeps the draft open.",
		],
		0,
		height
	);
}
