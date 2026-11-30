import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";

import type { ModelFilterConfig, ProxyConfig } from "../config.ts";
import type { Discovery } from "../fetch-models.ts";
import {
	catalogueIds,
	globMatch,
	resolveSelection,
	type Selection,
	type SelectionRow,
} from "../model-filter.ts";
import { buildCatalog } from "../ui-picker/catalog.ts";
import {
	apiCompatible,
	deletePattern,
	filterModelIds,
	flipModel,
	type PatternKind,
} from "../ui-picker/mutate.ts";
import { collectProviders } from "../ui-picker/providers.ts";
import { confirmRemoveProvider } from "../ui-picker/prompt-confirm.ts";
import { promptNewProviderName } from "../ui-picker/prompt-name.ts";
import { pad } from "../ui-picker/render-text.ts";
import {
	familyGlob,
	renderRuleForm,
	ruleIssue,
	stageRule,
	type Rule,
	type RuleForm,
} from "./models-rule.ts";
import { columns, heading, reason, strip } from "./models-rows.ts";
import type {
	CatalogIndex,
	OverlayTui,
	ProviderEntry,
	Theme,
} from "../ui-picker/types.ts";
import { type KeyHint } from "./shell.ts";
import type { HubView } from "./types.ts";

export interface ModelsViewDeps {
	tui: OverlayTui;
	theme: Theme;
	ctx: ExtensionCommandContext;
	cfg: ProxyConfig;
	getDiscovery: () => Discovery;
	/** Called whenever the user mutates the draft. */
	onChange?: () => void;
	/** A one-line hint for the hub status line (e.g. a refused flip). */
	onNotice?: (message: string) => void;
}

export interface ModelsView extends HubView {
	/** Rebuild catalog + provider list after a discovery refresh. */
	rebuild(): void;
}

export function buildModelsView(deps: ModelsViewDeps): ModelsView {
	const { tui, theme, ctx, cfg } = deps;
	const onChange = deps.onChange ?? ((): void => {});

	let catalog: CatalogIndex = buildCatalog(deps.getDiscovery());
	let providers: ProviderEntry[] = collectProviders(cfg, catalog);

	let providerCursor = 0;
	let cursor = 0; // rules followed by visible models
	let modelScroll = 0;
	let ruleScroll = 0;
	let filter = "";
	let filterEditing = false;
	let onOnly = false;

	let input: RuleForm | null = null;

	// ----- derived state ----------------------------------------------------
	const selectedProvider = (): ProviderEntry | null =>
		providerCursor < providers.length
			? (providers[providerCursor] ?? null)
			: null;

	const rowsOf = (sel: Selection, prov: ProviderEntry): SelectionRow[] =>
		(prov.kind === "builtin" ? sel.builtin : sel.custom).get(prov.name) ??
		(catalog.builtinModelIds.get(prov.name) ?? []).map((id) => ({
			id,
			on: false,
			reason: "none",
		}));

	const filterOf = (prov: ProviderEntry): ModelFilterConfig | undefined =>
		prov.kind === "builtin"
			? cfg.builtinProviders[prov.name]
			: cfg.customProviders[prov.name];

	const rulesOf = (prov: ProviderEntry | null): Rule[] => {
		const f = prov ? filterOf(prov) : undefined;
		if (!f) return [];
		const out: Rule[] = [];
		for (const kind of ["include", "exclude"] as const)
			(f[kind] ?? []).forEach((pattern, index) =>
				out.push({ kind, pattern, index }),
			);
		return out;
	};

	/** The ids a provider's patterns are matched against (models-view D5). */
	const candidatesOf = (prov: ProviderEntry): string[] => {
		if (prov.kind === "builtin")
			return catalog.builtinModelIds.get(prov.name) ?? [];
		const api = cfg.customProviders[prov.name]?.api ?? prov.api;
		return [
			...new Set(
				deps
					.getDiscovery()
					.customPool.filter((m) => apiCompatible(api, m.api))
					.map((m) => m.id),
			),
		];
	};

	const matchCount = (prov: ProviderEntry, pattern: string): number =>
		candidatesOf(prov).filter((id) => globMatch(pattern, id)).length;

	const itemsOf = (rows: SelectionRow[]) => {
		const keep = new Set(
			filterModelIds(
				rows.map((r) => r.id),
				catalog,
				filter,
			),
		);
		return rows
			.filter((r) => keep.has(r.id) && (!onOnly || r.on))
			.sort(
				(a, b) =>
					(catalog.byId.get(a.id)?.name ?? a.id).localeCompare(
						catalog.byId.get(b.id)?.name ?? b.id,
					) || a.id.localeCompare(b.id),
			);
	};
	const current = () => {
		const prov = selectedProvider(),
			rules = rulesOf(prov);
		const items = prov
			? itemsOf(rowsOf(resolveSelection(cfg, deps.getDiscovery()), prov))
			: [];
		return {
			prov,
			rules,
			items,
			rule: rules[cursor],
			row: items[cursor - rules.length],
		};
	};
	const firstModel = () => {
		const { rules, items } = current();
		cursor = items.length ? rules.length : Math.max(0, rules.length - 1);
		ruleScroll = modelScroll = 0;
	};
	const clamp = () => {
		const { rules, items } = current();
		cursor = Math.max(0, Math.min(cursor, rules.length + items.length - 1));
	};
	const refresh = () => {
		const old = selectedProvider();
		providers = collectProviders(cfg, catalog);
		const index = providers.findIndex(
			(p) => p.kind === old?.kind && p.name === old.name,
		);
		if (index < 0) input = null;
		providerCursor =
			index >= 0
				? index
				: Math.max(0, Math.min(providerCursor, providers.length - 1));
		clamp();
	};
	const rebuild = () => {
		catalog = buildCatalog(deps.getDiscovery());
		refresh();
	};
	firstModel();

	const changed = (): void => {
		onChange();
		refresh();
	};

	const changeGroup = async (remove: boolean) => {
		const prov = selectedProvider();
		if (remove) {
			if (
				prov?.kind !== "custom" ||
				!(await confirmRemoveProvider(ctx, prov.name))
			)
				return true;
			delete cfg.customProviders[prov.name];
			changed();
		} else {
			const name = await promptNewProviderName(ctx, cfg.proxy.providerPrefix);
			if (!name || Object.hasOwn(cfg.customProviders, name)) return true;
			cfg.customProviders[name] = { api: "openai-completions", models: [] };
			changed();
			providerCursor = providers.findIndex(
				(p) => p.kind === "custom" && p.name === name,
			);
		}
		firstModel();
		tui.requestRender();
		return true;
	};
	function activate(prov: ProviderEntry, row: SelectionRow) {
		const index = cursor - rulesOf(prov).length;
		const result = flipModel(cfg, prov, row, deps.getDiscovery());
		if (result.kind === "refused") {
			deps.onNotice?.(result.message);
			return;
		}
		changed();
		const { rules, items } = current();
		const at = items.findIndex((r) => r.id === row.id);
		cursor = rules.length + (at < 0 ? index : at);
		clamp();
	}
	function selected(prov: ProviderEntry, row: SelectionRow): string[] {
		if (row.reason === "not-on-proxy")
			return [
				"Configured by hand, but not in /model or the registered count.",
				"space removes it from your list",
			];
		let why = reason(row) || "nothing turns it on";
		if (row.reason === "pinned") why = "you turned it on by hand";
		if (row.reason === "include" || row.reason === "exclude")
			why = "rule " + why;
		const f = filterOf(prov);
		const also = (
			row.reason === "exclude"
				? f?.include
				: row.reason === "pinned"
					? f?.exclude
					: []
		)?.find((p) => globMatch(p, row.id));
		if (also)
			why = `${reason(row)} · also matches ${row.reason === "exclude" ? "+" : "−"} ${also}`;
		if (row.reason === "kept")
			why =
				typeof row.kept === "string"
					? `kept for running sessions · was ${row.kept}`
					: "kept from the 0.5.0 registry for existing sessions";
		if (
			!row.on &&
			prov.kind === "builtin" &&
			cfg.builtinProviders[prov.name]?.enabled === false &&
			["pinned", "include", "family"].includes(row.reason)
		)
			why = "provider off · " + why;
		const line = `${row.id} is ${row.on ? "ON" : "OFF"} · ${why}`;
		if (row.reason === "unsupported-api")
			return [line, "unsupported API · nothing here can be registered"];
		if (row.reason === "other-group")
			return [line, `space moves it here from ${row.by} by hand`];
		if (row.reason === "api-mismatch")
			return [line, "space pins it here despite the API mismatch"];
		if (!row.on)
			return [
				line,
				row.reason === "exclude" && row.by === row.id
					? "space turns it on: removes the exact exclusion"
					: "space turns it on by hand" +
						(row.reason === "exclude"
							? " · by hand beats rules"
							: familyGlob(row.id)
								? ` · n makes a rule for every ${familyGlob(row.id)}`
								: ""),
			];
		const trial = structuredClone(cfg),
			result = flipModel(trial, prov, row, deps.getDiscovery());
		if (result.kind === "refused") return [line, result.message];
		const exclude = (
			prov.kind === "builtin" ? trial.builtinProviders : trial.customProviders
		)[prov.name]?.exclude;
		let action = "space turns it off";
		if (exclude?.includes(row.id) && !f?.exclude?.includes(row.id))
			action += `: adds − ${row.id}`;
		if (row.kept)
			action =
				"space turns it off · sessions started on it can no longer resume";
		if (row.aliases?.length) {
			const alias = row.aliases[0]!;
			const target = resolveSelection(trial, deps.getDiscovery()).aliases.get(
				alias,
			)?.target;
			action = `space turns it off · ${alias} ${target ? `goes back to ${target}` : "will have no target"}`;
		}
		return [line, action];
	}
	function render(width: number, height: number): string[] {
		const d = deps.getDiscovery(),
			sel = resolveSelection(cfg, d),
			prov = selectedProvider();
		const served = catalogueIds(d);
		const top = strip(
			theme,
			width,
			providers.map((p) => {
				const rows = rowsOf(sel, p);
				const warn = (
					p.kind === "builtin"
						? sel.builtinUnsupportedApi
						: sel.customUnsupportedApi
				).has(p.name);
				return {
					name: p.name,
					count: `${warn ? "⚠ " : ""}${rows.filter((r) => r.on).length}/${rows.filter((r) => served.has(r.id)).length}`,
				};
			}),
			providerCursor,
		);
		const body = [top],
			rules = rulesOf(prov),
			rows = prov ? rowsOf(sel, prov) : [],
			items = itemsOf(rows);
		const modelIndex = cursor - rules.length,
			rule = rules[cursor],
			row = items[modelIndex];
		const start =
			!rules.length &&
			providers.every(
				(p) =>
					!rulesOf(p).length &&
					!rowsOf(sel, p).some((r) => r.on || r.reason === "not-on-proxy"),
			);
		if (input && prov) {
			const issue = ruleIssue(cfg, prov, input);
			let after = rows;
			if (!issue) {
				const copy = structuredClone(cfg);
				stageRule(copy, prov, input);
				after = rowsOf(resolveSelection(copy, d), prov);
			}
			return [
				pad(top, width),
				...renderRuleForm(
					theme,
					width,
					height - 1,
					prov.name,
					input,
					issue,
					rows,
					after,
					new Set(candidatesOf(prov)),
				),
			];
		}
		const effects = new Map<Rule, string>();
		if (start && rows.length) {
			body.push(
				heading(
					theme,
					"Start here ── Pi sees no models from this proxy yet",
					width,
				),
				"    space   turn on the model under the cursor",
				"    n       add a rule: claude-* = every Claude model, now and later",
				"    2       Aliases: stable names such as latest/opus",
			);
		} else {
			const cap = Math.max(1, Math.min(3, height - 8));
			ruleScroll = Math.max(
				0,
				Math.min(ruleScroll, rule ? cursor : rules.length, rules.length - cap),
			);
			if (rule) ruleScroll = Math.max(ruleScroll, cursor - cap + 1);
			const ruleRange =
				rules.length > cap
					? ` · ${ruleScroll + 1}–${ruleScroll + cap} of ${rules.length}`
					: "";
			body.push(
				heading(
					theme,
					`Rules${ruleRange} ── turn models on or off by name, now and for future models`,
					width,
				),
			);
			if (rules.length && prov) {
				for (const r of rules.slice(ruleScroll, ruleScroll + cap)) {
					// A rule's marginal effect changes when other rules or pins change.
					const copy = structuredClone(cfg);
					deletePattern(copy, prov, r.kind, r.index);
					const without = new Set(
						rowsOf(resolveSelection(copy, d), prov)
							.filter((row) => row.on)
							.map((row) => row.id),
					);
					const count = rows.filter((row) =>
						r.kind === "include"
							? row.on && !without.has(row.id)
							: !row.on && without.has(row.id),
					).length;
					const effect = `${r.kind === "include" ? "turns on" : "keeps off"} ${count}`;
					effects.set(r, effect);
					body.push(
						columns(
							theme,
							width,
							r === rule,
							`${r.kind === "include" ? "+" : "−"} ${r.pattern}`,
							`${matchCount(prov, r.pattern)} match · ${effect}`,
						),
					);
				}
			} else
				body.push(
					"    none yet · n adds one, e.g. claude-opus-* for every Opus version",
				);
		}
		const cap = Math.max(1, height - body.length - 4);
		modelScroll = Math.max(
			0,
			Math.min(modelScroll, Math.max(0, modelIndex), items.length - cap),
		);
		modelScroll = Math.max(modelScroll, modelIndex - cap + 1);
		const range =
			items.length > cap
				? ` · ${modelScroll + 1}–${modelScroll + cap} of ${items.length} ${modelScroll === 0 ? "↓" : modelScroll + cap === items.length ? "↑" : "↕"}`
				: "";
		body.push(
			heading(
				theme,
				`Models${filter || filterEditing ? ` /${filter}${filterEditing ? "█" : ""}` : ""}${onOnly ? " · on only" : ""} ── ● on = shows in /model${range} ── why`,
				width,
			),
		);
		for (const item of items.slice(modelScroll, modelScroll + cap)) {
			const on = item.on;
			const m = catalog.byId.get(item.id);
			const warn =
				prov?.kind === "custom" &&
				item.reason === "pinned" &&
				m &&
				!apiCompatible(prov.api, m.suggestedApi);
			body.push(
				columns(
					theme,
					width,
					row === item,
					`${item.reason === "not-on-proxy" ? "✕" : on ? "●" : "○"} ${item.id}`,
					reason(item) + (warn ? " · ⚠ API mismatch" : ""),
				),
			);
		}
		if (!items.length)
			body.push(
				"  " +
					(filter
						? `no models match "${filter}"`
						: onOnly
							? "no models on · o shows all"
							: !served.size
								? "the proxy offers no models · r refresh"
								: !prov
									? "N creates a custom group for the pool"
									: "no models for this provider"),
			);
		while (body.length < height - 3) body.push("");
		body.push(heading(theme, "Selected", width));
		if (rule)
			body.push(
				` ${rule.pattern} · ${rule.kind} rule · ${effects.get(rule)} models`,
				" e edit · d delete · s saves and applies",
			);
		else if (prov && row) body.push(...selected(prov, row).map((s) => " " + s));
		while (body.length < height) body.push("");
		return body.slice(0, height).map((l) => pad(l, width));
	}

	// ----- input ------------------------------------------------------------
	const printable = (data: string): boolean =>
		data.length > 0 && !/[\x00-\x1f\x7f]/.test(data);

	function handleFilterInput(data: string): boolean {
		if (matchesKey(data, "escape")) {
			filter = "";
			filterEditing = false;
		} else if (matchesKey(data, "enter") || matchesKey(data, "return")) {
			filterEditing = false;
		} else if (matchesKey(data, "backspace") || matchesKey(data, "delete")) {
			filter = filter.slice(0, -1);
		} else if (printable(data)) {
			filter += data;
		}
		firstModel();
		return true; // swallow everything while editing
	}

	function handlePatternInput(data: string): boolean {
		const prov = selectedProvider();
		if (!input || !prov || matchesKey(data, "escape")) {
			input = null;
			return true;
		}
		if (matchesKey(data, "enter") || matchesKey(data, "return")) {
			if (ruleIssue(cfg, prov, input)) return true;
			const result = stageRule(cfg, prov, input),
				pattern = input.text.trim(),
				kind = input.kind;
			input = null;
			if (result.kind === "edited" || result.kind === "added") changed();
			const at = rulesOf(prov).findIndex(
				(r) => r.kind === kind && r.pattern === pattern,
			);
			if (at >= 0) cursor = at;
			return true;
		}
		if (matchesKey(data, "up")) input.field = "kind";
		else if (matchesKey(data, "down")) input.field = "pattern";
		else if (input.field === "kind") {
			if (matchesKey(data, "right") || matchesKey(data, "left"))
				input.kind = input.kind === "include" ? "exclude" : "include";
		} else if (matchesKey(data, "backspace") || matchesKey(data, "delete"))
			input.text = input.text.slice(0, -1);
		else if (printable(data)) input.text += data;
		return true;
	}
	const openInput = (kind: PatternKind, original?: Rule, id?: string) => {
		if (!selectedProvider()) return false;
		const text = original?.pattern ?? (id ? familyGlob(id) : "");
		input = {
			kind,
			original,
			text,
			source: id && text ? id : undefined,
			field: "pattern",
		};
		return true;
	};

	function handleInput(data: string): boolean | Promise<boolean> {
		if (input) return handlePatternInput(data);
		if (filterEditing) return handleFilterInput(data);

		if (matchesKey(data, "i")) return openInput("include");
		if (matchesKey(data, "x")) return openInput("exclude");
		if (data === "N" || data === "D") return changeGroup(data === "D");
		if (
			matchesKey(data, "left") ||
			matchesKey(data, "h") ||
			matchesKey(data, "right") ||
			matchesKey(data, "l")
		) {
			const step = matchesKey(data, "left") || matchesKey(data, "h") ? -1 : 1;
			providerCursor = Math.max(
				0,
				Math.min(providerCursor + step, providers.length - 1),
			);
			firstModel();
			return true;
		}
		if (matchesKey(data, "/")) {
			filterEditing = true;
			firstModel();
			return true;
		}
		if (matchesKey(data, "o")) {
			onOnly = !onOnly;
			firstModel();
			return true;
		}
		const { prov, rule, row } = current();
		if (matchesKey(data, "n")) return openInput("include", undefined, row?.id);
		if (
			matchesKey(data, "e") ||
			matchesKey(data, "enter") ||
			matchesKey(data, "return")
		) {
			if (rule) return openInput(rule.kind, rule);
			return true;
		}
		if (matchesKey(data, "space")) {
			if (prov && row) activate(prov, row);
			return true;
		}
		if (matchesKey(data, "d") || matchesKey(data, "delete")) {
			if (
				prov &&
				rule &&
				deletePattern(cfg, prov, rule.kind, rule.index).kind === "deleted"
			)
				changed();
			return true;
		}
		if (matchesKey(data, "up") || matchesKey(data, "k")) cursor--;
		else if (matchesKey(data, "down") || matchesKey(data, "j")) cursor++;
		else if (matchesKey(data, "pageUp") || matchesKey(data, "b")) cursor -= 8;
		else if (matchesKey(data, "pageDown") || matchesKey(data, "f")) cursor += 8;
		else return false;
		clamp();
		return true;
	}
	const hints = (): KeyHint[] => {
		if (input)
			return [
				{
					key: "enter",
					label: input.original ? "stage edit" : "add rule",
					priority: 0,
				},
				{ key: "↑↓", label: "field", priority: 1 },
				{ key: "←→", label: "kind", priority: 2 },
				{ key: "esc", label: "cancel", priority: 3 },
			];
		if (filterEditing)
			return [
				{ key: "enter", label: "apply", priority: 0 },
				{ key: "esc", label: "clear", priority: 1 },
			];
		return [
			...(rulesOf(selectedProvider())[cursor]
				? [
						{ key: "e", label: "edit", priority: 0 },
						{ key: "d", label: "delete", priority: 1 },
					]
				: [{ key: "space", label: "on/off", priority: 0 }]),
			{ key: "n", label: "new rule", priority: 2 },
			{ key: "←→", label: "provider", priority: 3 },
			{ key: "/", label: "filter", priority: 4 },
		];
	};

	return {
		id: "models",
		label: "Models",
		render,
		handleInput,
		hints,
		inputActive: () => filterEditing || input !== null,
		help: () => ({
			keys: [
				"←/→/h/l provider",
				"↑/↓/k/j move",
				"PgUp/PgDn/b/f page",
				"Space flip model",
				"i/x include/exclude",
				"n new rule",
				"e/Enter edit rule",
				"d/Delete delete rule",
				"N new group",
				"D remove custom group (confirmed)",
				"/ filter",
				"o on only",
				"Enter/Esc accept/cancel input",
			],
			legend: "● on · ○ off · ✕ not on proxy · by hand beats rules",
		}),
		rebuild,
	};
}
