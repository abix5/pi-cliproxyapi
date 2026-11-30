// Rule editing is a transaction on the hub draft. Preview applies the same
// operation to a copy; neither changing field nor typing mutates the draft.
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { ProxyConfig } from "../config.ts";
import {
	globMatch,
	MAX_PATTERN_LENGTH,
	type SelectionRow,
} from "../model-filter.ts";
import {
	addPattern,
	editPattern,
	deletePattern,
	type PatternKind,
} from "../ui-picker/mutate.ts";
import { pad } from "../ui-picker/render-text.ts";
import type { Theme, ProviderEntry } from "../ui-picker/types.ts";
import { heading, columns, reason } from "./models-rows.ts";

export interface Rule {
	kind: PatternKind;
	pattern: string;
	index: number;
}
export interface RuleForm {
	kind: PatternKind;
	text: string;
	field: "kind" | "pattern";
	original?: Rule;
	source?: string;
}
export function familyGlob(id: string) {
	// Replace a whole numeric version token (6.1 or 5-5), not a number embedded in a name.
	const family = id.replace(/(^|[-_.])(\d+(?:[.-]\d+)*)(?=$|[-_.])/, "$1*");
	return family === id || family.length > MAX_PATTERN_LENGTH ? "" : family;
}
export function ruleIssue(
	cfg: ProxyConfig,
	prov: ProviderEntry,
	form: RuleForm,
) {
	const text = form.text.trim();
	if (!text)
		return "nothing yet · type a model name, use * for the part that varies";
	if (text.length > MAX_PATTERN_LENGTH)
		return `✗ pattern longer than ${MAX_PATTERN_LENGTH} characters`;
	const entry = (
		prov.kind === "builtin" ? cfg.builtinProviders : cfg.customProviders
	)[prov.name];
	if (
		entry?.[form.kind]?.some(
			(p, i) =>
				p === text &&
				!(form.original?.kind === form.kind && form.original.index === i),
		)
	)
		return `✗ this rule already exists for ${prov.name}`;
	return "";
}
/** Caller validates before staging (including before deleting the old kind). */
export function stageRule(
	cfg: ProxyConfig,
	prov: ProviderEntry,
	form: RuleForm,
) {
	if (form.original?.kind === form.kind)
		return editPattern(cfg, prov, form.kind, form.original.index, form.text);
	if (form.original)
		deletePattern(cfg, prov, form.original.kind, form.original.index);
	return addPattern(cfg, prov, form.kind, form.text);
}
function countLabel(n: number, singular: string, plural: string) {
	return n === 1 ? `1 ${singular}` : `${n} ${plural}`;
}

export function renderRuleForm(
	theme: Theme,
	width: number,
	height: number,
	provider: string,
	form: RuleForm,
	issue: string,
	before: SelectionRow[],
	after: SelectionRow[],
	candidates: Set<string>,
) {
	const { kind, field } = form,
		text = form.text.trim();
	const targets = new Map(after.map((r) => [r.id, r]));
	const rows = before
		.map((row) => {
			const next = targets.get(row.id) ?? row,
				match = !issue && candidates.has(row.id) && globMatch(text, row.id);
			return { row, next, match, changed: row.on !== next.on };
		})
		.sort((a, b) => a.row.id.localeCompare(b.row.id));
	const changed = rows.filter((r) => r.changed),
		stable = rows.filter((r) => r.match && !r.changed);
	const matched = rows.filter((r) => r.match).length;
	const stats = [`${matched} match`];
	for (const [on, single, multiple] of [
		[true, "turns on", "turn on"],
		[false, "turns off", "turn off"],
	] as const) {
		const n = changed.filter((r) => r.next.on === on).length;
		if (n) stats.push(countLabel(n, single, multiple));
	}
	for (const on of [true, false]) {
		const n = stable.filter((r) => r.next.on === on).length;
		if (n)
			stats.push(
				on && kind === "exclude"
					? countLabel(n, "stays on", "stay on")
					: !on && kind === "include"
						? countLabel(n, "stays off", "stay off")
						: `${n} already ${on ? "on" : "off"}`,
			);
	}
	if (matched && !text.includes("*"))
		stats.push("no * = exactly this one model");
	let effect = stats.join(" · ");
	if (!matched)
		effect = changed.length
			? `0 match · ${stats.slice(1).join(" · ")}`
			: "⚠ matches nothing today · the rule waits for future models";
	const labelWidth = 12;
	const hint =
		form.source && familyGlob(form.source) === text
			? `taken from ${form.source} · edit it`
			: "e.g. gpt-*-sol · * = any text";
	const valueWidth = Math.max(
		14,
		width - labelWidth - Math.min(34, visibleWidth(hint)) - 2,
	);
	let typed = form.text;
	if (visibleWidth(typed) > valueWidth - 1) {
		typed = typed.slice(-valueWidth + 3);
		typed = "…" + typed;
	}
	const lines = [
		heading(
			theme,
			`${form.original ? "Edit" : "New"} rule for ${provider}`,
			width,
		),
		`${field === "kind" ? "▶" : " "}  Kind      ${kind === "include" ? "‹ + include ›    − exclude" : "  + include    ‹ − exclude ›"}`,
		`            ${kind === "include" ? "turn on matching models, now and in future" : "keep matching models off unless turned on by hand"}`,
		`   Pattern  ${pad(truncateToWidth(typed, valueWidth - 1, "") + (field === "pattern" ? "█" : ""), valueWidth)}  ${hint}`,
		`   Effect   ${issue || effect}`,
		heading(theme, "Preview ── matching models come first", width),
	];
	const shown = issue
		? rows
		: [
				...changed.filter((r) => r.match),
				...stable,
				...changed.filter((r) => !r.match),
			];
	const unchangedOthers = issue ? 0 : rows.length - shown.length;
	// Reserve a line for each summary before deciding how many names fit.
	const room = Math.max(0, height - lines.length - (unchangedOthers ? 1 : 0));
	const visible = shown.length > room ? Math.max(0, room - 1) : room;
	for (const { row, next, changed, match } of shown.slice(0, visible)) {
		let why = reason(next);
		if (!issue) {
			const state = next.on
				? kind === "exclude"
					? "stays on"
					: "already on"
				: kind === "include"
					? "stays off"
					: "already off";
			if (changed) {
				why = next.on ? "turns on" : "turns off";
				if (!next.on && reason(row)) why += " · was " + reason(row);
				if (!match) why += " · outside pattern";
			} else why = state + (why ? " · " + why : "");
		}
		lines.push(
			columns(
				theme,
				width,
				false,
				`${next.reason === "not-on-proxy" ? "✕" : next.on ? "●" : "○"} ${row.id}`,
				why,
			),
		);
	}
	if (shown.length > visible)
		lines.push(`    … ${shown.length - visible} more`);
	if (unchangedOthers)
		lines.push(
			`    · ${countLabel(unchangedOthers, "other model does not match", "other models do not match")} and ${unchangedOthers === 1 ? "stays" : "stay"} as ${unchangedOthers === 1 ? "it is" : "they are"}`,
		);
	while (lines.length < height) lines.push("");
	return lines.slice(0, height).map((l) => pad(l, width));
}
