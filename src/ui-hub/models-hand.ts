import { setManualMark, type ProxyConfig } from "../config.ts";
import type { SelectionRow } from "../model-filter.ts";
import type { ProviderEntry } from "../ui-picker/types.ts";
import { blocked, groupConfig, markOf } from "./models-list.ts";

// The only draft write a checkbox can perform: pin a model on by hand, or
// remove that pin. There is no hand-off; rules alone turn models off. Never
// acquire ownership by changing another provider, a rule, an alias, a legacy
// list entry, or a retained binding.
export type PressResult = "set" | "cleared" | "blocked" | { why: string };
export function pressCheckbox(
	cfg: ProxyConfig,
	p: ProviderEntry,
	row: SelectionRow,
): PressResult {
	const mark = markOf(cfg, p, row.id);
	if (mark === "follow" && row.on) return { why: onBecause(row) };
	if (mark === "follow" && blocked(cfg, p, row)) return "blocked";
	const existing = groupConfig(cfg, p);
	if (p.kind === "builtin" && existing && !Object.keys(existing).length)
		cfg.builtinProviders[p.name]!.preserveEmpty = true;
	const entry = existing ?? (cfg.builtinProviders[p.name] = {});
	setManualMark(entry, row.id, mark === "follow" ? "on" : "follow");
	if (p.kind === "builtin" && !entry.manual) {
		const builtin = cfg.builtinProviders[p.name]!;
		if (builtin.preserveEmpty === true) delete builtin.preserveEmpty;
		else if (!Object.keys(builtin).length) delete cfg.builtinProviders[p.name];
	}
	return mark === "follow" ? "set" : "cleared";
}
/** Why an unmarked model is on, and where to change it. */
function onBecause(row: SelectionRow): string {
	if (row.reason === "include" && row.by)
		return `on by ⊕ ${row.by} — edit the rule to change`;
	if (row.aliases?.length)
		return `on by ← ${row.aliases[0]} — edit the alias to change`;
	if (row.reason === "kept" || row.kept)
		return "on: ⟲ kept for a running session — an exclude rule drops it";
	return "on by a legacy alias family";
}
