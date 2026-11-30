// Models view — providers | rules | models.
//
//   │ providers ─────│ rules · anthropic ──────────────────── │
//   │▶ B anthropic  4│   + claude-opus-*              3 match │
//   │  C corp-glm   0│ models ── 4 on · 5 off ─────────────── │
//   │  ＋ new group… │ ▶ ● claude-haiku-5-5            pinned │
//
// Every state and reason comes from resolveSelection, the resolver that
// registration and Diagnostics use, so what the list shows as on is what a
// save registers. Navigation and activation index the model list through one
// ordering (displayItems), the order the renderer iterates.

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";

import type { ModelFilterConfig, ProxyConfig } from "../config.ts";
import type { Discovery } from "../fetch-models.ts";
import {
	globMatch,
	resolveSelection,
	type Selection,
	type SelectionRow,
} from "../model-filter.ts";
import { buildCatalog } from "../ui-picker/catalog.ts";
import {
	addPattern,
	apiCompatible,
	deletePattern,
	editPattern,
	filterModelIds,
	flipModel,
	groupPoolByOwnedBy,
	type PatternKind,
	type PatternResult,
} from "../ui-picker/mutate.ts";
import { collectProviders } from "../ui-picker/providers.ts";
import { confirmRemoveProvider } from "../ui-picker/prompt-confirm.ts";
import { promptNewProviderName } from "../ui-picker/prompt-name.ts";
import { pad } from "../ui-picker/render-text.ts";
import {
	MODEL_ID_CELLS,
	type PreviewMark,
	renderEmpty,
	renderModelRow,
	renderNewProviderRow,
	renderPanelBar,
	renderPatternInput,
	renderProviderRow,
	renderRuleRow,
	renderSubheader,
} from "../ui-picker/rows.ts";
import type {
	CatalogIndex,
	OverlayTui,
	ProviderEntry,
	Theme,
} from "../ui-picker/types.ts";
import { clampScroll, type KeyHint, takeSlice } from "./shell.ts";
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

type Focus = "providers" | "rules" | "models";
const PANELS: Focus[] = ["providers", "rules", "models"];

interface Rule {
	kind: PatternKind;
	pattern: string;
	index: number;
}

interface Item {
	row: SelectionRow;
	/** Owner label of a custom-pool row; undefined for built-in rows. */
	group?: string;
}

/** Visible rule rows (the panel scrolls beyond that). */
const RULE_ROWS = 4;

export function buildModelsView(deps: ModelsViewDeps): ModelsView {
	const { tui, theme, ctx, cfg } = deps;
	const onChange = deps.onChange ?? ((): void => {});

	let catalog: CatalogIndex = buildCatalog(deps.getDiscovery());
	let providers: ProviderEntry[] = collectProviders(cfg, catalog);

	let focus: Focus = "providers";
	let providerCursor = 0;
	let ruleCursor = 0;
	let modelCursor = 0;
	let providerScroll = 0;
	let ruleScroll = 0;
	let modelScroll = 0;

	let filter = "";
	let filterEditing = false;
	let onOnly = false;

	/** The inline pattern editor; `index` is set when editing a rule. */
	let input: {
		kind: PatternKind;
		index?: number;
		text: string;
		error?: string;
	} | null = null;

	// ----- derived state ----------------------------------------------------
	const selectedProvider = (): ProviderEntry | null =>
		providerCursor < providers.length ? (providers[providerCursor] ?? null) : null;

	const rowsOf = (sel: Selection, prov: ProviderEntry): SelectionRow[] =>
		(prov.kind === "builtin" ? sel.builtin : sel.custom).get(prov.name) ?? [];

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
		return deps
			.getDiscovery()
			.customPool.filter((m) => apiCompatible(api, m.api))
			.map((m) => m.id);
	};

	const matchCount = (prov: ProviderEntry, pattern: string): number =>
		candidatesOf(prov).filter((id) => globMatch(pattern, id)).length;

	/**
	 * Every row of the provider in a stable order: catalogue order for a
	 * built-in provider, owner groups for a custom pool; ids the catalogue does
	 * not list come last. Flipping a row never moves it.
	 */
	const orderedItems = (prov: ProviderEntry, rows: SelectionRow[]): Item[] => {
		const byId = new Map(rows.map((r) => [r.id, r]));
		if (prov.kind === "builtin") {
			const order = catalog.builtinModelIds.get(prov.name) ?? [];
			const seen = new Set<string>();
			const out: Item[] = [];
			for (const id of order) {
				const r = byId.get(id);
				if (r && !seen.has(id)) {
					seen.add(id);
					out.push({ row: r });
				}
			}
			for (const r of rows) if (!seen.has(r.id)) out.push({ row: r });
			return out;
		}
		const poolOrder = new Map(catalog.customPoolIds.map((id, i) => [id, i]));
		const ids = rows
			.map((r) => r.id)
			.sort(
				(a, b) =>
					(poolOrder.get(a) ?? Number.MAX_SAFE_INTEGER) -
					(poolOrder.get(b) ?? Number.MAX_SAFE_INTEGER),
			);
		return groupPoolByOwnedBy(ids, catalog).flatMap((g) =>
			g.ids.map((id) => ({ row: byId.get(id)!, group: g.label })),
		);
	};

	/** The rows the list shows, after the text filter and `o`. */
	const displayItems = (prov: ProviderEntry, rows: SelectionRow[]): Item[] => {
		const items = orderedItems(prov, rows);
		const keep = new Set(
			filterModelIds(
				items.map((i) => i.row.id),
				catalog,
				filter,
			),
		);
		return items.filter((i) => keep.has(i.row.id) && (!onOnly || i.row.on));
	};

	const currentItems = (): Item[] => {
		const prov = selectedProvider();
		if (!prov) return [];
		return displayItems(prov, rowsOf(resolveSelection(cfg, deps.getDiscovery()), prov));
	};

	const clampCursors = (): void => {
		providerCursor = Math.max(0, Math.min(providerCursor, providers.length));
		const rules = rulesOf(selectedProvider()).length;
		ruleCursor = Math.max(0, Math.min(ruleCursor, rules - 1));
		const items = currentItems().length;
		modelCursor = Math.max(0, Math.min(modelCursor, items - 1));
	};

	const refresh = (): void => {
		providers = collectProviders(cfg, catalog);
		clampCursors();
	};

	const rebuild = (): void => {
		catalog = buildCatalog(deps.getDiscovery());
		refresh();
	};

	/** Write the typed pattern into `draft` (the real one or a copy). */
	const writePattern = (draft: ProxyConfig, prov: ProviderEntry): PatternResult => {
		if (!input) return { kind: "unchanged" };
		return input.index === undefined
			? addPattern(draft, prov, input.kind, input.text)
			: editPattern(draft, prov, input.kind, input.index, input.text);
	};

	/**
	 * The D4 preview: the resolver run on a copy of the draft with the typed
	 * pattern written in, diffed against the draft. Every candidate the text
	 * matches is marked — changed ones as newly on / turning off, unchanged
	 * ones as already on / stays off (include) or stays on / already off
	 * (exclude) — so the count and the marks agree. No network access.
	 */
	const previewOf = (
		prov: ProviderEntry,
		rows: SelectionRow[],
	): { matches?: number; marks: Map<string, PreviewMark> } => {
		const marks = new Map<string, PreviewMark>();
		const text = input?.text.trim() ?? "";
		if (!input || !text) return { marks };
		const kind = input.kind;
		const copy = structuredClone(cfg);
		writePattern(copy, prov);
		const next = new Map(
			rowsOf(resolveSelection(copy, deps.getDiscovery()), prov).map((r) => [r.id, r.on]),
		);
		const matched = new Set(candidatesOf(prov).filter((id) => globMatch(text, id)));
		for (const r of rows) {
			const on = next.get(r.id) ?? false;
			if (on && !r.on) marks.set(r.id, { on, label: "newly on" });
			else if (!on && r.on) marks.set(r.id, { on, label: "turning off" });
			else if (matched.has(r.id))
				marks.set(r.id, {
					on,
					label: kind === "include" ? (on ? "already on" : "stays off") : on ? "stays on" : "already off",
				});
		}
		return { matches: matched.size, marks };
	};

	const changed = (): void => {
		onChange();
		refresh();
	};

	// ----- navigation -------------------------------------------------------
	const moveCursor = (delta: number): void => {
		if (focus === "providers") {
			const before = providerCursor;
			providerCursor = Math.max(0, Math.min(providerCursor + delta, providers.length));
			if (providerCursor !== before) {
				ruleCursor = 0;
				modelCursor = 0;
				ruleScroll = 0;
				modelScroll = 0;
			}
			return;
		}
		if (focus === "rules") {
			const n = rulesOf(selectedProvider()).length;
			ruleCursor = Math.max(0, Math.min(ruleCursor + delta, n - 1));
			return;
		}
		const n = currentItems().length;
		modelCursor = Math.max(0, Math.min(modelCursor + delta, n - 1));
	};

	const createGroup = async (): Promise<void> => {
		const name = await promptNewProviderName(ctx, cfg.proxy.providerPrefix);
		if (name && !cfg.customProviders[name]) {
			cfg.customProviders[name] = { api: "openai-completions", models: [] };
			changed();
			const idx = providers.findIndex(
				(p) => p.kind === "custom" && p.name === name,
			);
			providerCursor = idx >= 0 ? idx : providers.length - 1;
			modelCursor = 0;
			ruleCursor = 0;
			focus = "models";
		}
		tui.requestRender();
	};

	const onActivate = async (): Promise<void> => {
		if (focus === "providers") {
			if (providerCursor === providers.length) return createGroup();
			focus = "models";
			return;
		}
		const prov = selectedProvider();
		if (!prov) return;
		if (focus === "models") {
			const item = currentItems()[modelCursor];
			if (!item) return;
			const result = flipModel(cfg, prov, item.row, deps.getDiscovery());
			if (result.kind === "refused") deps.onNotice?.(result.message);
			else changed();
		}
	};

	const onDelete = async (): Promise<void> => {
		const prov = selectedProvider();
		if (!prov) return;
		if (focus === "rules") {
			const rule = rulesOf(prov)[ruleCursor];
			if (!rule) return;
			if (deletePattern(cfg, prov, rule.kind, rule.index).kind === "deleted")
				changed();
			return;
		}
		if (focus !== "providers" || prov.kind !== "custom") return;
		const ok = await confirmRemoveProvider(ctx, prov.name);
		if (ok) {
			delete cfg.customProviders[prov.name];
			changed();
		}
		tui.requestRender();
	};

	// ----- render -----------------------------------------------------------
	function render(width: number, height: number): string[] {
		const discovery = deps.getDiscovery();
		const sel = resolveSelection(cfg, discovery);
		const longest = Math.max(0, ...providers.map((p) => p.name.length));
		// The model pane always keeps room for a focused row: cursor and state
		// (4), a full 40-cell id, the ⚠ (2), a space and a shortened reason
		// (4). A long group slug is cut in the provider pane instead.
		const modelMin = 4 + MODEL_ID_CELLS + 2 + 1 + 4;
		const leftW = Math.max(24, Math.min(32, longest + 9, width - 1 - modelMin));
		const rightW = width - leftW - 1;
		const bodyH = Math.max(6, height);
		const prov = selectedProvider();
		const noCatalogue = discovery.source === "unavailable";
		const emptyCatalogue =
			!noCatalogue &&
			discovery.builtinProviders.every((p) => p.models.length === 0) &&
			discovery.customPool.length === 0;

		// LEFT — providers
		const left: string[] = [];
		let leftCursor = 0;
		if (noCatalogue) left.push(renderEmpty(theme, "no catalogue · r retry", leftW));
		else if (emptyCatalogue)
			left.push(renderEmpty(theme, "no models · r refresh", leftW));
		providers.forEach((p, i) => {
			const isCursor = i === providerCursor;
			if (isCursor) leftCursor = left.length;
			const count = rowsOf(sel, p).filter((r) => r.on).length;
			const warn = (p.kind === "builtin" ? sel.builtinUnsupportedApi : sel.customUnsupportedApi).has(p.name);
			left.push(
				renderProviderRow(p, count, {
					theme,
					width: leftW,
					isCursor,
					isFocused: focus === "providers",
					warn,
				}),
			);
		});
		if (providerCursor === providers.length) leftCursor = left.length;
		left.push(
			renderNewProviderRow(
				theme,
				providerCursor === providers.length,
				focus === "providers",
				leftW,
			),
		);
		providerScroll = clampScroll(leftCursor, leftCursor, providerScroll, bodyH - 1, left.length, 0);
		const leftLines = [
			renderPanelBar(theme, "providers", "", leftW, focus === "providers"),
			...takeSlice(left, providerScroll, bodyH - 1),
		];

		// RIGHT TOP — rules
		const rules = rulesOf(prov);
		const rows = prov ? rowsOf(sel, prov) : [];
		const preview: { matches?: number; marks: Map<string, PreviewMark> } = prov
			? previewOf(prov, rows)
			: { marks: new Map() };
		const ruleLines: string[] = [];
		let ruleFocus = ruleCursor;
		const inputLine = (): string =>
			renderPatternInput(
				theme,
				input!.kind,
				input!.text,
				input!.error !== undefined ? { error: input!.error } : { matches: preview.matches },
				rightW,
			);
		if (!prov) ruleLines.push(renderEmpty(theme, "Enter creates a custom group", rightW));
		else {
			rules.forEach((r, i) => {
				if (input && input.kind === r.kind && input.index === r.index) {
					ruleFocus = ruleLines.length;
					ruleLines.push(inputLine());
					return;
				}
				ruleLines.push(
					renderRuleRow(r.kind, r.pattern, matchCount(prov, r.pattern), {
						theme,
						width: rightW,
						isCursor: !input && i === ruleCursor,
						isFocused: focus === "rules",
					}),
				);
			});
			if (input && input.index === undefined) {
				ruleFocus = ruleLines.length;
				ruleLines.push(inputLine());
			} else if (rules.length === 0)
				ruleLines.push(renderEmpty(theme, "no patterns · i include · x exclude", rightW));
		}
		const ruleVisible = Math.max(1, Math.min(ruleLines.length, RULE_ROWS, bodyH - 4));
		ruleScroll = clampScroll(ruleFocus, ruleFocus, ruleScroll, ruleVisible, ruleLines.length, 0);
		const rulesBlock = [
			renderPanelBar(
				theme,
				prov ? `rules · ${prov.name}` : "rules",
				"",
				rightW,
				focus === "rules",
			),
			...takeSlice(ruleLines, ruleScroll, ruleVisible),
		];

		// RIGHT BOTTOM — models
		const modelH = bodyH - rulesBlock.length - 1;
		const items = prov ? displayItems(prov, rows) : [];
		const on = rows.filter((r) => r.on).length;
		const chips = [
			prov ? `${on} on · ${rows.length - on} off` : "",
			filterEditing
				? theme.fg("accent", `/${filter}█`)
				: filter
					? theme.fg("warning", `/${filter}`)
					: "",
			onOnly ? theme.fg("warning", "on only") : "",
		].filter(Boolean);
		const modelLines: string[] = [];
		let cursorTop = 0;
		let cursorLine = 0;
		if (!prov) {
			/* the rules panel already says what Enter does */
		} else if (emptyCatalogue)
			modelLines.push(renderEmpty(theme, "the proxy offers no models · r refresh", rightW));
		else if (rows.length === 0)
			modelLines.push(
				renderEmpty(
					theme,
					prov.kind === "builtin"
						? `no models for ${prov.name}`
						: "no compatible models in the pool",
					rightW,
				),
			);
		else if (items.length === 0)
			modelLines.push(
				renderEmpty(
					theme,
					filter ? `no models match "${filter}"` : "no models on · o shows all",
					rightW,
				),
			);
		else {
			let lastGroup: string | undefined;
			items.forEach((item, i) => {
				const groupLine = modelLines.length;
				if (item.group !== undefined && item.group !== lastGroup) {
					modelLines.push(renderSubheader(theme, item.group, rightW));
					lastGroup = item.group;
				}
				const isCursor = i === modelCursor;
				if (isCursor) {
					cursorLine = modelLines.length;
					cursorTop = groupLine;
				}
				const m = catalog.byId.get(item.row.id);
				const warn =
					prov.kind === "custom" &&
					item.row.reason === "pinned" &&
					m !== undefined &&
					!apiCompatible(prov.api, m.suggestedApi);
				modelLines.push(
					renderModelRow(item.row, { warn, preview: preview.marks.get(item.row.id) }, {
						theme,
						width: rightW,
						isCursor,
						isFocused: focus === "models",
					}),
				);
			});
		}
		modelScroll = clampScroll(cursorTop, cursorLine, modelScroll, modelH, modelLines.length, 0);
		const modelsBlock = [
			renderPanelBar(theme, "models", chips.join(theme.fg("dim", " · ")), rightW, focus === "models"),
			...takeSlice(modelLines, modelScroll, modelH),
		];

		const right = [...rulesBlock, ...modelsBlock];
		const vsplit = theme.fg("borderAccent", "│");
		const out: string[] = [];
		for (let i = 0; i < bodyH; i++)
			out.push(`${pad(leftLines[i] ?? "", leftW)}${vsplit}${pad(right[i] ?? "", rightW)}`);
		return out;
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
		modelCursor = 0;
		modelScroll = 0;
		return true; // swallow everything while editing
	}

	function handlePatternInput(data: string): boolean {
		const prov = selectedProvider();
		if (!input || !prov || matchesKey(data, "escape")) {
			input = null;
			return true;
		}
		if (matchesKey(data, "enter") || matchesKey(data, "return")) {
			const editing = input;
			const result = writePattern(cfg, prov);
			if (result.kind === "rejected") {
				input.error = result.message;
				return true;
			}
			input = null;
			if (result.kind === "added" || result.kind === "edited") {
				changed();
				const pattern = editing.text.trim();
				const at = rulesOf(prov).findIndex(
					(r) => r.kind === editing.kind && r.pattern === pattern,
				);
				if (at >= 0) ruleCursor = at;
			}
			return true;
		}
		if (matchesKey(data, "backspace") || matchesKey(data, "delete")) {
			input.text = input.text.slice(0, -1);
			input.error = undefined;
		} else if (printable(data)) {
			input.text += data;
			input.error = undefined;
		}
		return true; // swallow everything while editing
	}

	const openInput = (kind: PatternKind, index?: number, text = ""): boolean => {
		if (!selectedProvider()) return false;
		input = { kind, index, text };
		focus = "rules";
		return true;
	};

	function handleInput(data: string): boolean | Promise<boolean> {
		if (input) return handlePatternInput(data);
		if (filterEditing) return handleFilterInput(data);

		if (matchesKey(data, "i")) return openInput("include");
		if (matchesKey(data, "x")) return openInput("exclude");
		if (
			focus === "rules" &&
			(matchesKey(data, "enter") || matchesKey(data, "return") || matchesKey(data, "space"))
		) {
			const rule = rulesOf(selectedProvider())[ruleCursor];
			return rule ? openInput(rule.kind, rule.index, rule.pattern) : true;
		}

		if (matchesKey(data, "tab") || matchesKey(data, "shift+tab")) {
			const i = PANELS.indexOf(focus);
			const step = matchesKey(data, "tab") ? 1 : PANELS.length - 1;
			focus = PANELS[(i + step) % PANELS.length]!;
			return true;
		}
		if (matchesKey(data, "left") || matchesKey(data, "h")) {
			focus = PANELS[Math.max(0, PANELS.indexOf(focus) - 1)]!;
			return true;
		}
		if (matchesKey(data, "right") || matchesKey(data, "l")) {
			focus = PANELS[Math.min(PANELS.length - 1, PANELS.indexOf(focus) + 1)]!;
			return true;
		}
		if (matchesKey(data, "/")) {
			filterEditing = true;
			focus = "models";
			return true;
		}
		if (matchesKey(data, "o")) {
			onOnly = !onOnly;
			modelCursor = 0;
			modelScroll = 0;
			return true;
		}
		if (matchesKey(data, "enter") || matchesKey(data, "return") || matchesKey(data, "space"))
			return onActivate().then(() => true);
		if (
			matchesKey(data, "d") ||
			matchesKey(data, "delete") ||
			(focus === "providers" && matchesKey(data, "backspace"))
		)
			return onDelete().then(() => true);
		if (matchesKey(data, "up") || matchesKey(data, "k")) moveCursor(-1);
		else if (matchesKey(data, "down") || matchesKey(data, "j")) moveCursor(1);
		else if (matchesKey(data, "pageUp") || matchesKey(data, "b")) moveCursor(-8);
		else if (matchesKey(data, "pageDown") || matchesKey(data, "f")) moveCursor(8);
		else return false;
		return true;
	}

	const hints = (): KeyHint[] => {
		if (input)
			return [
				{ key: "enter", label: "commit", priority: 0 },
				{ key: "esc", label: "cancel", priority: 1 },
			];
		if (filterEditing)
			return [
				{ key: "enter", label: "apply", priority: 0 },
				{ key: "esc", label: "clear", priority: 1 },
			];
		const prov = selectedProvider();
		const out: KeyHint[] = [{ key: "↑↓", label: "nav", priority: 0 }];
		if (focus === "providers")
			out.push(
				prov
					? { key: "⏎", label: "models", priority: 1 }
					: { key: "⏎", label: "new group", priority: 1 },
				...(prov?.kind === "custom"
					? [{ key: "d", label: "remove group", priority: 4 }]
					: []),
			);
		else if (focus === "rules")
			out.push(
				{ key: "⏎", label: "edit", priority: 1 },
				{ key: "d", label: "delete", priority: 4 },
			);
		else out.push({ key: "␣", label: "flip", priority: 1 });
		if (prov)
			out.push(
				{ key: "i", label: "include", priority: 2 },
				{ key: "x", label: "exclude", priority: 3 },
			);
		out.push(
			{ key: "/", label: "filter", priority: 5 },
			{ key: "o", label: "on only", priority: 6 },
			{ key: "tab", label: "panel", priority: 7 },
		);
		return out;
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
				"Tab/Shift+Tab panel",
				"←/→/h/l panel",
				"↑/↓/k/j move",
				"PgUp/PgDn/b/f page",
				"Space/Enter flip model, edit pattern, open provider or new group",
				"i add include pattern",
				"x add exclude pattern",
				"d delete pattern or custom group (confirmed)",
				"Delete/Backspace remove custom group",
				"/ filter models (Enter apply, Esc clear)",
				"Enter/Esc commit or cancel a pattern (live preview)",
				"o on only",
			],
			legend:
				"▶/▸ cursor · B/C built-in/custom · ●/○ on/off · pinned · + include · − exclude · latest family · in <group> · ⚠ API mismatch (model) or unsupported API (provider) · newly on / turning off preview",
		}),
		rebuild,
	};
}
