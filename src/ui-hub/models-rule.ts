// Rule editing is a transaction on the hub draft. Preview applies the same
// operation to a copy; neither changing field nor typing mutates the draft.
import { takeSlice } from "./shell.ts";
import type { ProxyConfig } from "../config.ts";
import {
	globMatch,
	MAX_PATTERN_LENGTH,
	type Selection,
} from "../model-filter.ts";
import {
	addPattern,
	editPattern,
	deletePattern,
	type PatternKind,
} from "../ui-picker/mutate.ts";
import { pad } from "../ui-picker/render-text.ts";
import type { ProviderEntry } from "../ui-picker/types.ts";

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
}
export function ruleIssue(
	cfg: ProxyConfig,
	prov: ProviderEntry,
	form: RuleForm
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
				!(form.original?.kind === form.kind && form.original.index === i)
		)
	)
		return `✗ this rule already exists for ${prov.name}`;
	return "";
}
/** Caller validates before staging (including before deleting the old kind). */
export function stageRule(
	cfg: ProxyConfig,
	prov: ProviderEntry,
	form: RuleForm
) {
	if (form.original?.kind === form.kind)
		return editPattern(cfg, prov, form.kind, form.original.index, form.text);
	if (form.original)
		deletePattern(cfg, prov, form.original.kind, form.original.index);
	return addPattern(cfg, prov, form.kind, form.text);
}
export function renderRuleForm(
	w: number,
	h: number,
	p: ProviderEntry,
	form: RuleForm,
	issue: string,
	before: Selection,
	after: Selection,
	candidates: Set<string>
) {
	const { kind, field } = form,
		text = form.text.trim();
	const verb = form.original ? "Edit" : "Add";
	const body = [
		` ${p.name} / Rules / ${verb}`,
		`   Kind        ${
			kind === "include" ? "[Include]   Exclude" : " Include   [Exclude]"
		}${field === "kind" ? " ▏" : ""}`,
		`   Pattern     ${form.text.slice(-Math.max(1, w - 18))}${
			field === "pattern" ? "▏" : ""
		}`,
		"",
	];
	if (issue) return takeSlice([...body, "   " + issue], 0, h);
	const rows = (s: Selection) =>
		(p.kind === "builtin" ? s.builtin : s.custom).get(p.name) ?? [];
	const old = new Map(rows(before).map((r) => [r.id, r])),
		next = new Map(rows(after).map((r) => [r.id, r]));
	const hits = [...candidates].filter((id) => globMatch(text, id));
	const net =
		rows(after).filter((r) => r.on).length -
		rows(before).filter((r) => r.on).length;
	const summary = net
		? `${Math.abs(net)} ${net > 0 ? "more" : "fewer"} checkbox${
				Math.abs(net) === 1 ? "" : "es"
		  } on`
		: "no net checkbox change";
	body.push(
		`   Matches: ${hits.length} served model${
			hits.length === 1 ? "" : "s"
		}. If ${form.original ? "edited" : "added"}: ${summary}.`
	);
	const moved: string[] = [];
	for (const [name, r] of before.aliases) {
		const to = after.aliases.get(name)?.target;
		if (to !== r.target)
			moved.push(
				`   ${name} ${
					to ? "would move to " + to : "would have nothing matching"
				}.`
			);
	}
	const tail = moved.length
		? [
				...moved,
				"   A running session never switches to that version on refresh.",
		  ]
		: [
				" Enter " +
					(form.original ? "edits" : "adds") +
					" this pattern to the draft, not to the saved config.",
		  ];
	const ids = [...new Set([...hits, ...old.keys(), ...next.keys()])].filter(
		(id) => hits.includes(id) || !!next.get(id)?.on !== !!old.get(id)?.on
	);
	ids.sort((a, b) => {
		const change = (id: string) =>
			Number(!!old.get(id)?.on !== !!next.get(id)?.on);
		return change(b) - change(a) || (a < b ? -1 : 1);
	});
	for (const id of ids.slice(
		0,
		Math.max(0, h - body.length - tail.length - 1)
	)) {
		const a = old.get(id),
			b = next.get(id);
		const why = b?.on
			? a?.aliases?.length && a.on
				? "already on by " + a.aliases.join(", ")
				: b.reason === "pinned"
				? "on by hand"
				: b.reason
			: b?.reason === "exclude"
			? "excluded"
			: b?.reason === "manual-off"
			? "off by hand"
			: b?.reason ?? "off";
		body.push(
			"     " +
				pad(id, Math.max(16, Math.min(w - 32, 21))) +
				`[${a?.on ? "x" : " "}] → [${b?.on ? "x" : " "}]   ${why}`
		);
	}
	return takeSlice([...body, "", ...tail], 0, h);
}
