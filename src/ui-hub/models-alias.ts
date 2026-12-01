import {
	aliasIssue,
	aliasName,
	reservedAliasPrefixes,
	type ProxyConfig,
	type LocalAlias,
} from "../config.ts";
import type { Discovery } from "../fetch-models.ts";
import {
	globMatch,
	resolveSelection,
	type Selection,
} from "../model-filter.ts";
import { aliasVersion } from "../local-alias-selection.ts";
import { pad } from "../ui-picker/render-text.ts";
import type { ProviderEntry } from "../ui-picker/types.ts";
import { groupConfig } from "./models-list.ts";
import { takeSlice } from "./shell.ts";
export interface AliasForm {
	p: ProviderEntry;
	field: "name" | "pattern";
	name: string;
	pattern: string;
	original?: string;
}
export function aliasProposal(cfg: ProxyConfig, d: Discovery, f: AliasForm) {
	const def: LocalAlias = {
		name: aliasName(f.name),
		provider: f.p.name,
		pattern: f.pattern,
	};
	const owned = cfg.aliases ?? [],
		reserved = reservedAliasPrefixes(cfg);
	for (const p of d.builtinProviders) reserved.add(p.name);
	const issue = aliasIssue(
		def,
		new Set(owned.filter((a) => a.name !== f.original).map((a) => a.name)),
		reserved
	);
	const aliases = f.original
		? owned.map((a) => (a.name === f.original ? def : a))
		: [...owned, def];
	return { def, issue, aliases };
}
export function aliasExamples(cfg: ProxyConfig, d: Discovery) {
	const lines: string[] = [];
	for (const [provider, names] of [
		["anthropic", ["opus", "sonnet", "haiku", "fable"]],
		["openai", ["astra", "sol", "terra", "luna"]],
	] as const) {
		const ids = d.builtinProviders
			.filter((p) => p.name === provider)
			.flatMap((p) => p.models.map((m) => m.id));
		for (const n of names) {
			const pattern = provider === "openai" ? `gpt-*-${n}` : `claude-${n}-*`,
				name = `latest/${provider === "openai" ? "gpt-" : ""}${n}`;
			if (
				!cfg.aliases?.some((a) => a.name === name) &&
				ids.some((id) => aliasVersion(pattern, id) !== null)
			)
				lines.push(` Example: ${name} = ${pattern} (${provider})`);
		}
	}
	return lines;
}
export function renderAliasForm(
	w: number,
	h: number,
	cfg: ProxyConfig,
	d: Discovery,
	before: Selection,
	f: AliasForm
) {
	const { def, issue, aliases } = aliasProposal(cfg, d, f);
	const value = (field: "name" | "pattern") =>
		f[field].slice(-Math.max(1, w - 18)) + (f.field === field ? "▏" : "");
	const lines = [
		` ${f.p.name} / Aliases / ${f.original ? "Edit" : "Add"}`,
		`   Name        ${value("name")}`,
		`   Pattern     ${value("pattern")}`,
		"",
	];
	if (issue) return takeSlice([...lines, "   " + issue], 0, h);
	const trial = resolveSelection({ ...cfg, aliases }, d),
		r = trial.aliases.get(def.name)!;
	const rows = (s: Selection) =>
		(f.p.kind === "builtin" ? s.builtin : s.custom).get(f.p.name) ?? [];
	const old = new Map(rows(before).map((r) => [r.id, r])),
		next = new Map(rows(trial).map((r) => [r.id, r]));
	lines.push(
		`   ${r.matches.length} numeric ${
			r.matches.length === 1 ? "match" : "matches"
		}. ${
			r.target
				? "Newest eligible → " + r.target
				: "nothing matches · " + r.status
		}`
	);
	const tail = r.target
		? [
				`   After save: /model ${f.original ? "lists" : "gains"} ${def.name} ${
					old.get(r.target)?.on
						? "(target already on)."
						: "and the concrete " +
						  (def.pattern.includes("*")
								? r.target.slice(
										def.pattern.indexOf("*"),
										r.target.length -
											(def.pattern.length - def.pattern.indexOf("*") - 1)
								  )
								: r.target) +
						  " model."
				}`,
				"   Only a new alias selection follows a newer version.",
		  ]
		: ["   Save keeps this definition; no placeholder appears in /model."];
	const room = Math.max(1, h - lines.length - tail.length - 1);
	const shown = r.matches.slice(
		0,
		Math.max(1, room - (r.skipped.length ? 1 : 0))
	);
	if (r.target && !shown.includes(r.target)) shown[shown.length - 1] = r.target;
	for (const id of shown) {
		const a = old.get(id),
			b = next.get(id),
			excluded = groupConfig(cfg, f.p)?.exclude?.find((p) => globMatch(p, id));
		const why =
			id === r.target
				? "target of " + def.name
				: r.manualOff?.includes(id)
				? "off by hand"
				: excluded
				? "excluded by " + excluded
				: r.status === "provider off"
				? "provider off"
				: b?.reason === "other-group"
				? "owned by " + b.by
				: "older match";
		lines.push(
			"     " +
				pad(id, Math.max(16, Math.min(w - 32, 21))) +
				`[${a?.on ? "x" : " "}] → [${b?.on ? "x" : " "}]   ${why}`
		);
	}
	if (r.skipped.length)
		lines.push(
			`     ${r.skipped[0]} · not a version (${r.skipped.length} skipped)`
		);
	return takeSlice([...lines, "", ...tail], 0, h);
}
