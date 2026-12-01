import { visibleWidth } from "@earendil-works/pi-tui";
import { manualMark, type ProxyConfig, type LocalAlias } from "../config.ts";
import type { Discovery } from "../fetch-models.ts";
import {
	globMatch,
	resolveSelection,
	type SelectionRow,
} from "../model-filter.ts";
import { buildCatalog } from "../ui-picker/catalog.ts";
import { ALLOWED_APIS, apiCompatible } from "../apis.ts";
import { collectProviders } from "../ui-picker/providers.ts";
import { pad } from "../ui-picker/render-text.ts";
import type { ProviderEntry } from "../ui-picker/types.ts";
import type { Rule } from "./models-rule.ts";

export const groupConfig = (cfg: ProxyConfig, p: ProviderEntry) =>
	p.kind === "builtin"
		? cfg.builtinProviders[p.name]
		: cfg.customProviders[p.name];
export const markOf = (cfg: ProxyConfig, p: ProviderEntry, id: string) => {
	const g = groupConfig(cfg, p);
	return g ? manualMark(g, id) : "follow";
};
export const blocked = (
	cfg: ProxyConfig,
	p: ProviderEntry,
	r: SelectionRow
) => {
	if (r.reason === "not-on-proxy") return "! not on proxy";
	if (p.kind === "builtin" && cfg.builtinProviders[p.name]?.enabled === false)
		return "provider off";
	const override =
		p.kind === "builtin"
			? cfg.builtinProviders[p.name]?.apiOverride
			: cfg.customProviders[p.name]?.api;
	if (override && !ALLOWED_APIS.has(override))
		return `unsupported API ${override}`;
	if (r.reason === "unsupported-api") return `unsupported API ${r.by}`;
	if (r.reason === "api-mismatch") return "incompatible API";
	if (r.reason === "other-group") return `owned by ${r.by}`;
	return "";
};
export function reasons(cfg: ProxyConfig, p: ProviderEntry, r: SelectionRow) {
	const gate = blocked(cfg, p, r),
		mark = markOf(cfg, p, r.id),
		g = groupConfig(cfg, p);
	const why = [
		gate,
		mark === "follow" ? "" : `H ${mark}${gate ? "" : " by hand"}`,
	];
	if (r.reason !== "not-on-proxy") {
		for (const [k, word] of [
			["exclude", "− rule"],
			["include", "+ rule"],
		] as const)
			if (g?.[k]?.some((p) => globMatch(p, r.id))) why.push(word);
		for (const a of r.aliases ?? []) why.push(`= ${a}`);
		if (r.kept || r.reason === "kept") why.push("K kept");
		if (r.reason === "family") why.push("legacy alias family");
	}
	return why.filter(Boolean).join(" · ") || "no match";
}
export type GroupRef = ProviderEntry | { kind: "unavailable"; name: string };
export interface Item {
	key: string;
	p: GroupRef;
	left: string;
	right: string;
	rule?: Rule;
	alias?: LocalAlias;
	row?: SelectionRow;
	block: "Rules" | "Aliases" | "model";
}
export interface ListLine {
	p: GroupRef;
	header?: boolean;
	text: string;
	item?: Item;
}
export function modelsList(
	cfg: ProxyConfig,
	d: Discovery,
	filter: string,
	onOnly: boolean
) {
	const catalog = buildCatalog(d),
		providers: GroupRef[] = collectProviders(cfg, catalog),
		sel = resolveSelection(cfg, d);
	const lines: ListLine[] = [],
		items: Item[] = [];
	const present = new Set(providers.map(p => p.name));
	for (const name of new Set(cfg.aliases?.map(a => a.provider)))
		if (!present.has(name)) providers.push({ kind: "unavailable", name });
	for (const p of providers) {
		function item(
			block: Item["block"],
			id: string,
			left: string,
			right = "",
			extra: Partial<Item> = {}
		) {
			const i = {
				p,
				block,
				key: JSON.stringify([p.kind, p.name, block, id]),
				left,
				right,
				...extra,
			};
			items.push(i);
			lines.push({ p, text: "", item: i });
		}
		function addAliases() {
			const aliases = cfg.aliases?.filter((a) => a.provider === p.name) ?? [];
			if (!aliases.length)
				item(
					"Aliases",
					"",
					"Aliases  " +
						(cfg.aliases === undefined ? "import pending · r refresh" : "none")
				);
			aliases.forEach((alias, i) => {
				const r = sel.aliases.get(alias.name);
				item(
					"Aliases",
					alias.name,
					`${i ? "         " : "Aliases  "}${alias.name} = ${alias.pattern}`,
					r?.target
						? `→ ${r.target}`
						: `nothing matches · ${r?.status ?? "unavailable"}`,
					{ alias }
				);
			});
		}
		if (p.kind === "unavailable") {
			if (lines.length) lines.push({ p, text: "" });
			lines.push({ p, header: true, text: "provider unavailable" });
			addAliases();
			continue;
		}
		const g = groupConfig(cfg, p);
		const rows =
			(p.kind === "builtin" ? sel.builtin : sel.custom).get(p.name) ??
			(catalog.builtinModelIds.get(p.name) ?? []).map(
				(id): SelectionRow => ({ id, on: false, reason: "none" })
			);
		const candidates = new Set(
			p.kind === "builtin"
				? catalog.builtinModelIds.get(p.name)
				: d.customPool
						.filter((m) => apiCompatible(p.api, m.api))
						.map((m) => m.id)
		);
		const served = new Set([
			...candidates,
			...rows.filter((r) => r.on).map((r) => r.id),
		]);
		if (lines.length) lines.push({ p, text: "" });
		lines.push({
			p,
			header: true,
			text: `${rows.filter((r) => r.on).length} of ${served.size} on`,
		});
		const rules: Rule[] = [];
		for (const kind of ["include", "exclude"] as const)
			(g?.[kind] ?? []).forEach((pattern, index) =>
				rules.push({ kind, index, pattern })
			);
		if (!rules.length) item("Rules", "", "Rules    none");
		rules.forEach((rule, i) => {
			const n = [...candidates].filter((id) =>
				globMatch(rule.pattern, id)
			).length;
			item(
				"Rules",
				rule.kind + rule.pattern,
				`${i ? "         " : "Rules    "}${
					rule.kind === "include" ? "+" : "−"
				} ${rule.pattern}`,
				`${n} match${n === 1 ? "" : "es"}`,
				{ rule }
			);
		});
		addAliases();
		const shown = rows
			.filter(
				(r) =>
					(!onOnly || r.on) && r.id.toLowerCase().includes(filter.toLowerCase())
			)
			.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
		for (const row of shown)
			item(
				"model",
				row.id,
				`[${row.on ? "x" : " "}] ${row.id}`,
				reasons(cfg, p, row),
				{ row }
			);
		if (!shown.length) {
			lines.push(
				{ p, text: "" },
				{
					p,
					text:
						"   " +
						(filter
							? `no models match "${filter}"`
							: onOnly
							? "no models on · o shows all"
							: `The proxy reports no models for ${p.name}.`),
				}
			);
			if (!filter && !onOnly)
				lines.push({
					p,
					text: "   Add a rule or alias now for future versions; neither invents a model.",
				});
		}
	}
	return { items, lines, sel, providers, catalog };
}
export function paintLine(
	line: ListLine,
	focused: string | undefined,
	w: number,
	range = ""
) {
	if (line.header) {
		const name = ` ── ${line.p.name} `;
		return (
			name +
			"─".repeat(Math.max(1, w - 20 - visibleWidth(name))) +
			" " +
			line.text +
			range
		);
	}
	const i = line.item;
	if (!i) return line.text;
	const left = ` ${i.key === focused ? "›" : " "} ${i.left}`;
	if (!i.right) return left;
	const col = Math.min(
		50 + (i.rule || i.right === "no match" ? 2 : 0),
		Math.floor(w * 0.68)
	);
	return pad(left, col) + i.right;
}
