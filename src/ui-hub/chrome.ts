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
export function helpBody(
	tab: string,
	w: number,
	h: number,
	more = false,
	examples: string[] = []
) {
	if (tab === "Models")
		return takeSlice(
			more
				? [
						" Models / More help",
						" N new custom group · D remove group (confirmation required)",
						" Home/End first/last item · PgUp/PgDn page · q/Esc close",
						" Enter stages an editor in the draft; only s applies it to Pi.",
						...examples,
				  ]
				: [
						" [x] available in /model       [ ] not available",
						" + rule      included by a pattern     − rule       excluded by a pattern",
						" H by hand   manual on/off             = name       current alias target",
						" K kept      retained for resume       ! not on proxy",
						" [ ] H off · + rule = off by hand despite a matching include.",
						"",
						" Hand beats exclude. Exclude beats include, aliases and kept versions.",
						" An alias enables its newest eligible version only. No match = no alias.",
						" Space: follow → opposite by hand. On a marked row: clear it and follow.",
						" New sessions follow an alias; running sessions keep their version.",
						"",
						" ↑↓ focus · + rule · = alias · e edit · d delete rule/alias · s save",
						" Tab/1–4 tabs · / filter · o on only · r refresh saved connection",
				  ],
			0,
			h
		);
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
		"tab · 1-4   switch tab",
		"s           save and apply",
		"r           reload from proxy",
		"3           Settings",

		"q · esc     close",
	];
	return takeSlice(
		[
			...common,
			halves(` Keys on ${tab}`, " Everywhere"),
			...global.map((g, i) => halves(`   ${keys[tab]?.[i] ?? ""}`, ` ${g}`)),
		],
		0,
		h
	);
}
export const closeHint =
	"s save and close · d discard and close · Esc keep editing";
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
