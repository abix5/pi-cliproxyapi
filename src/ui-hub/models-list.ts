// The Models tab as data: provider headers, their rules, and model rows.
// Rendering lives in view-models.ts; this module never paints.
import { manualMark, type ProxyConfig } from "../config.ts";
import type { Discovery } from "../fetch-models.ts";
import {
	globMatch,
	resolveSelection,
	type Selection,
	type SelectionRow,
} from "../model-filter.ts";
import { buildCatalog } from "../ui-picker/catalog.ts";
import { ALLOWED_APIS, apiCompatible } from "../apis.ts";
import { collectProviders } from "../ui-picker/providers.ts";
import { classifyModel } from "../image-models.ts";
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
/** A gate Space cannot cross; empty when the row is eligible. */
export const blocked = (
	cfg: ProxyConfig,
	p: ProviderEntry,
	r: SelectionRow,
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

export type Block = "header" | "Rules" | "model";
export interface Line {
	block: Block | "input" | "note" | "divider";
	key: string;
	p: ProviderEntry;
	/** header */
	folded?: boolean;
	on?: number;
	total?: number;
	rules?: number;
	/** First line of a provider's rules block (rule or input). */
	first?: boolean;
	/** rule */
	rule?: Rule;
	matches?: number;
	/** model */
	row?: SelectionRow;
	/** Matches the pattern being typed. */
	hit?: boolean;
	/** note */
	text?: string;
}
export const itemKey = (p: ProviderEntry, block: Block, id: string) =>
	JSON.stringify([p.kind, p.name, block, id]);
export const focusable = (l: Line) =>
	l.block === "header" || l.block === "Rules" || l.block === "model";

export interface RuleDraft {
	p: ProviderEntry;
	kind: Rule["kind"];
	text: string;
	original?: Rule;
}
export interface ListOptions {
	filter: string;
	onOnly: boolean;
	folded: ReadonlySet<string>;
	/** Rule being typed and the draft with it staged, if valid. */
	draft?: RuleDraft;
	staged?: ProxyConfig;
}

/** True when the row's model is classified as an image model (same rule as apply). */
export function isImageRow(cfg: ProxyConfig, d: Discovery, p: ProviderEntry, id: string): boolean {
	const bridgeType =
		p.kind === "custom"
			? d.customPool.find((m) => m.id === id)?.type
			: d.builtinProviders.find((b) => b.name === p.name)?.models.find((m) => m.id === id)?.type;
	return classifyModel(id, bridgeType, cfg.overrides[id]?.type) === "image";
}

export function candidatesOf(cfg: ProxyConfig, d: Discovery, p: ProviderEntry) {
	return p.kind === "builtin"
		? (d.builtinProviders.find((b) => b.name === p.name)?.models ?? []).map(
				(m) => m.id,
			)
		: d.customPool
				.filter((m) => apiCompatible(cfg.customProviders[p.name]?.api ?? p.api, m.api))
				.map((m) => m.id);
}

export function modelsList(cfg: ProxyConfig, d: Discovery, o: ListOptions) {
	const catalog = buildCatalog(d),
		providers = collectProviders(cfg, catalog),
		view = o.staged ?? cfg,
		sel: Selection = resolveSelection(view, d),
		// With on-only, a row the typed rule would turn off must stay visible.
		was = o.staged && o.onOnly ? resolveSelection(cfg, d) : undefined;
	const wasOn = (p: ProviderEntry, id: string) =>
		(p.kind === "builtin" ? was?.builtin : was?.custom)
			?.get(p.name)
			?.some((x) => x.id === id && x.on) ?? false;
	const lines: Line[] = [];
	const pattern = o.draft?.text.trim() ?? "";
	for (const p of providers) {
		const rows =
			(p.kind === "builtin" ? sel.builtin : sel.custom).get(p.name) ??
			(catalog.builtinModelIds.get(p.name) ?? []).map(
				(id): SelectionRow => ({ id, on: false, reason: "none" }),
			);
		const candidates = candidatesOf(cfg, d, p);
		const served = new Set([
			...candidates,
			...rows.filter((r) => r.on).map((r) => r.id),
		]);
		const editing = o.draft?.p.kind === p.kind && o.draft.p.name === p.name;
		const folded = o.folded.has(p.name) && !editing;
		const g = groupConfig(cfg, p);
		lines.push({
			block: "header",
			key: itemKey(p, "header", ""),
			p,
			folded,
			on: rows.filter((r) => r.on).length,
			total: served.size,
			rules: (g?.include?.length ?? 0) + (g?.exclude?.length ?? 0),
		});
		if (folded) continue;
		const start = lines.length;
		for (const kind of ["include", "exclude"] as const)
			(g?.[kind] ?? []).forEach((pattern, index) => {
				const rule = { kind, index, pattern };
				const original = editing && o.draft!.original;
				if (original && original.kind === kind && original.index === index)
					return lines.push({ block: "input", key: "input", p });
				lines.push({
					block: "Rules",
					key: itemKey(p, "Rules", kind + pattern),
					p,
					rule,
					matches: candidates.filter((id) => globMatch(pattern, id)).length,
				});
			});
		if (editing && !o.draft!.original)
			lines.push({ block: "input", key: "input", p });
		// The rules block is set apart from the models by a thin divider.
		if (lines.length > start) {
			lines[start]!.first = true;
			lines.push({ block: "divider", key: "", p });
		}
		const shown = rows
			.filter(
				(r) =>
					(!o.onOnly || r.on || (editing && wasOn(p, r.id))) &&
					r.id.toLowerCase().includes(o.filter.toLowerCase()),
			)
			.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
		for (const row of shown)
			lines.push({
				block: "model",
				key: itemKey(p, "model", row.id),
				p,
				row,
				hit: editing && !!pattern && globMatch(pattern, row.id),
			});
		if (!shown.length)
			lines.push({
				block: "note",
				key: "",
				p,
				text: o.filter
					? `nothing matches /${o.filter}`
					: o.onOnly
						? "nothing on · o shows all"
						: "no models on the proxy yet · rules still apply to future ones",
			});
	}
	return { lines, sel, providers, catalog };
}
