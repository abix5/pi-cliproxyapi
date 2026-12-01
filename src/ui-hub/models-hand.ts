import { setManualMark, type ProxyConfig } from "../config.ts";
import type { SelectionRow } from "../model-filter.ts";
import type { ProviderEntry } from "../ui-picker/types.ts";
import { blocked, groupConfig, markOf } from "./models-list.ts";

// The only draft write a checkbox can perform. Never acquire ownership by changing
// another provider, a rule, an alias, a legacy list entry, or a retained binding.
export function pressCheckbox(
	cfg: ProxyConfig,
	p: ProviderEntry,
	row: SelectionRow
) {
	const mark = markOf(cfg, p, row.id);
	if (mark === "follow" && blocked(cfg, p, row)) return "blocked";
	const existing = groupConfig(cfg, p);
	if (p.kind === "builtin" && existing && !Object.keys(existing).length)
		cfg.builtinProviders[p.name]!.preserveEmpty = true;
	const entry = existing ?? (cfg.builtinProviders[p.name] = {});
	setManualMark(
		entry,
		row.id,
		mark === "follow" ? (row.on ? "off" : "on") : "follow"
	);
	if (p.kind === "builtin" && !entry.manual) {
		const builtin = cfg.builtinProviders[p.name]!;
		if (builtin.preserveEmpty === true) delete builtin.preserveEmpty;
		else if (!Object.keys(builtin).length) delete cfg.builtinProviders[p.name];
	}
	return mark === "follow" ? "set" : "cleared";
}
