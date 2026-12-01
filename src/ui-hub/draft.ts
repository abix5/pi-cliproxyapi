import { manualMark, type ProxyConfig } from "../config.ts";
import type { Discovery } from "../fetch-models.ts";
import { resolveSelection } from "../model-filter.ts";

// Compare persisted choices, not key presses: restoring a value removes its change.
function choices(cfg: ProxyConfig) {
	const items = new Map<string, { label: string; value: string }>();
	function add(path: string[], label: string, value: unknown) {
		items.set(JSON.stringify(path), { label, value: JSON.stringify(value) });
	}
	for (const [field, label] of [
		["endpoint", "Endpoint"],
		["apiKey", "API key"],
		["providerPrefix", "Provider prefix"],
		["usageKey", "Usage key"],
	] as const)
		add([field], `setting  ${label}`, cfg.proxy[field] ?? "");
	add(["refresh"], "setting  Refresh (min)", cfg.refreshIntervalMinutes);
	for (const [kind, providers] of Object.entries({
		builtin: cfg.builtinProviders,
		custom: cfg.customProviders,
	})) {
		for (const [name, provider] of Object.entries(providers)) {
			const {
				models,
				include,
				exclude,
				manual: _manual,
				...settings
			} = provider;
			// Preservation metadata is not a second user choice.
			if (kind === "builtin" && "preserveEmpty" in settings) delete settings.preserveEmpty;
			if (Object.keys(settings).length)
				add([kind, name], `group  ${name}`, settings);
			for (const model of models ?? []) {
				const id = typeof model === "string" ? model : model.id;
				add([kind, name, "model", id], `model  ${name}  ${id}`, model);
			}
			for (const [sign, rules] of [
				["+", include],
				["−", exclude],
			] as const)
				for (const text of rules ?? [])
					add(
						[kind, name, sign, text],
						`rule   ${name}  ${sign} ${text}`,
						true
					);
		}
	}
	for (const alias of cfg.aliases ?? [])
		add(["alias", alias.name], `alias  ${alias.name}`, alias);
	return items;
}
export function changes(saved: ProxyConfig, draft: ProxyConfig): string[] {
	const a = choices(saved),
		b = choices(draft);
	const lines: string[] = [];
	for (const groups of ["builtinProviders", "customProviders"] as const) {
		for (const name of new Set([
			...Object.keys(saved[groups]),
			...Object.keys(draft[groups]),
		])) {
			const before = saved[groups][name],
				after = draft[groups][name];
			for (const id of new Set([
				...Object.keys(before?.manual ?? {}),
				...Object.keys(after?.manual ?? {}),
			])) {
				const old = before ? manualMark(before, id) : "follow",
					next = after ? manualMark(after, id) : "follow";
				const words = (v: string) =>
					v === "follow" ? "follow rules" : "pinned on by hand";
				if (old !== next)
					lines.push(`${name} / ${id}: ${words(old)} → ${words(next)}`);
			}
		}
	}
	for (const key of new Set([...a.keys(), ...b.keys()])) {
		const old = a.get(key),
			next = b.get(key);
		if (old?.value === next?.value) continue;
		const [, name, sign, pattern] = JSON.parse(key);
		if (sign === "+" || sign === "−")
			lines.push(
				`${name} / Rules: ${next ? "add" : "remove"} ${
					sign === "+" ? "include" : "exclude"
				} ${pattern}`
			);
		else
			lines.push(`${!old ? "+" : !next ? "−" : "~"} ${(next ?? old)!.label}`);
	}
	return lines;
}
export function pickerCounts(cfg: ProxyConfig, catalogue: Discovery) {
	const s = resolveSelection(cfg, catalogue);
	return {
		models: [...s.builtin.values(), ...s.custom.values()].reduce(
			(n, rows) => n + rows.filter((r) => r.on).length,
			0
		),
		aliases: [...s.aliases.values()].filter((a) => a.status === "resolved")
			.length,
	};
}
export const signed = (n: number) => (n > 0 ? `+${n}` : String(n));
export const noun = (n: number, s: string) =>
	`${n} ${s}${Math.abs(n) === 1 ? "" : s === "alias" ? "es" : "s"}`;
