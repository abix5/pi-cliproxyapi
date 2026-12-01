// Rule editing is a transaction on the hub draft. Preview applies the same
// operation to a copy; typing never mutates the draft.
import type { ProxyConfig } from "../config.ts";
import { MAX_PATTERN_LENGTH } from "../model-filter.ts";
import {
	addPattern,
	editPattern,
	deletePattern,
	type PatternKind,
} from "../ui-picker/mutate.ts";
import type { ProviderEntry } from "../ui-picker/types.ts";

export interface Rule {
	kind: PatternKind;
	pattern: string;
	index: number;
}
export interface RuleForm {
	kind: PatternKind;
	text: string;
	original?: Rule;
}
/** Short reason the typed rule cannot be added; empty when it can. */
export function ruleIssue(
	cfg: ProxyConfig,
	prov: ProviderEntry,
	form: RuleForm,
) {
	const text = form.text.trim();
	if (!text) return "type a pattern";
	if (/\s/.test(text)) return "no spaces";
	if (text.length > MAX_PATTERN_LENGTH)
		return `max ${MAX_PATTERN_LENGTH} chars`;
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
		return "already a rule";
	return "";
}
/** Caller validates before staging (including before deleting the old kind). */
export function stageRule(
	cfg: ProxyConfig,
	prov: ProviderEntry,
	form: RuleForm,
) {
	const text = form.text.trim();
	if (form.original?.kind === form.kind) {
		if (form.original.pattern === text) return { kind: "unchanged" as const };
		return editPattern(cfg, prov, form.kind, form.original.index, text);
	}
	if (form.original)
		deletePattern(cfg, prov, form.original.kind, form.original.index);
	return addPattern(cfg, prov, form.kind, text);
}
