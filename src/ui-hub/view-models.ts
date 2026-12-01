import {
	aliasExamples,
	aliasProposal,
	renderAliasForm,
	type AliasForm,
} from "./models-alias.ts";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { ProxyConfig } from "../config.ts";
import type { Discovery } from "../fetch-models.ts";
import { resolveSelection, globMatch } from "../model-filter.ts";
import { deletePattern, apiCompatible } from "../ui-picker/mutate.ts";
import { pressCheckbox, nextCheckboxAction } from "./models-hand.ts";
import { confirmRemoveProvider } from "../ui-picker/prompt-confirm.ts";
import { promptNewProviderName } from "../ui-picker/prompt-name.ts";
import type { OverlayTui, Theme, ProviderEntry } from "../ui-picker/types.ts";
import {
	modelsList,
	paintLine,
	blocked,
	markOf,
	groupConfig,
	type GroupRef,
	type Item,
} from "./models-list.ts";
import {
	renderRuleForm,
	ruleIssue,
	stageRule,
	type RuleForm,
} from "./models-rule.ts";
import { takeSlice, type KeyHint } from "./shell.ts";
import type { HubView } from "./types.ts";
export interface ModelsViewDeps {
	tui: OverlayTui;
	theme: Theme;
	ctx: ExtensionCommandContext;
	cfg: ProxyConfig;
	getDiscovery: () => Discovery;
	onChange?: () => void;
	isClean?: () => boolean;
	onNotice?: (message: string) => void;
}
export interface ModelFocus { provider: string; block: Item["block"]; id: string }
export interface ModelsView extends HubView {
	rebuild(): void;
	focusItem(where: ModelFocus): void;
	examples(): string[];
}
const printable = (s: string) => s.length > 0 && !/[\x00-\x1f\x7f]/.test(s);
export function buildModelsView(deps: ModelsViewDeps): ModelsView {
	const { cfg, getDiscovery } = deps;
	let filter = "",
		onOnly = false,
		filterEditing = false,
		scroll = 0,
		page = 8,
		notice = "";
	let alias: AliasForm | undefined;
	let input: { p: ProviderEntry; form: RuleForm } | undefined;
	const snapshot = () => modelsList(cfg, getDiscovery(), filter, onOnly);
	let list = snapshot();
	let focus = (
		list.items.find((i) => i.row && i.p === list.providers[0]) ?? list.items[0]
	)?.key;
	const current = () => list.items.find((i) => i.key === focus);
	const rebuild = () => {
		const old = current(),
			index = list.items.findIndex((i) => i.key === focus);
		list = snapshot();
		if (
			alias &&
			!list.providers.some(
				(p) => p.name === alias!.p.name && p.kind === alias!.p.kind
			)
		)
			alias = undefined;
		if (!current())
			focus = (
				list.items.find(
					(i) =>
						old &&
						i.p.kind === old.p.kind &&
						i.p.name === old.p.name &&
						i.block === old.block
				) ?? list.items[Math.max(0, Math.min(index, list.items.length - 1))]
			)?.key;
		if (
			input &&
			!list.providers.some(
				(p) => p.name === input!.p.name && p.kind === input!.p.kind
			)
		)
			input = undefined;
	};
	const changed = () => {
		notice = "";
		deps.onChange?.();
		rebuild();
	};
	const target = (p: GroupRef, pred: (i: Item) => boolean) => {
		focus =
			list.items.find(
				(i) => i.p.kind === p.kind && i.p.name === p.name && pred(i)
			)?.key ?? focus;
	};
	function narrow() {
		const p = current()?.p;
		rebuild();
		if (p) target(p, (i) => !!i.row);
		scroll = 0;
	}
	async function group(remove: boolean) {
		const p = current()?.p;
		if (remove) {
			if (
				p?.kind !== "custom" ||
				!(await confirmRemoveProvider(deps.ctx, p.name))
			)
				return true;
			delete cfg.customProviders[p.name];
			changed();
		} else {
			const name = await promptNewProviderName(
				deps.ctx,
				cfg.proxy.providerPrefix
			);
			if (!name || Object.hasOwn(cfg.customProviders, name)) return true;
			cfg.customProviders[name] = { api: "openai-completions", models: [] };
			changed();
			focus = list.items.find(
				(i) => i.p.name === name && i.p.kind === "custom"
			)?.key;
		}
		deps.tui.requestRender();
		return true;
	}
	function render(width: number, height: number) {
		rebuild();
		const i = current();
		if (alias)
			return renderAliasForm(
				width,
				height,
				cfg,
				getDiscovery(),
				list.sel,
				alias
			);
		if (input) {
			const { p, form } = input,
				issue = ruleIssue(cfg, p, form),
				copy = structuredClone(cfg);
			if (!issue) stageRule(copy, p, form);
			const d = getDiscovery();
			return renderRuleForm(
				width,
				height,
				p,
				form,
				issue,
				list.sel,
				resolveSelection(copy, d),
				new Set(
					p.kind === "builtin"
						? list.catalog.builtinModelIds.get(p.name)
						: d.customPool
								.filter((m) => apiCompatible(p.api, m.api))
								.map((m) => m.id)
				)
			);
		}
		if (!i)
			return takeSlice(
				[" No providers in the catalogue. N creates a custom group."],
				0,
				height
			);
		const row = i.row,
			detail: string[] = [];
		if (row && i.p.kind !== "unavailable") {
			const gate = blocked(cfg, i.p, row),
				mark = markOf(cfg, i.p, row.id);
			if (gate === "! not on proxy" && mark !== "follow")
				detail.push(
					"   This saved id is not served. It is not in /model or the counts.",
					"   Space clears its hand mark; it will not delete a rule or alias."
				);
			else {
				const g = groupConfig(cfg, i.p);
				const hits = [...(g?.exclude ?? []), ...(g?.include ?? [])].filter(
					(p) => globMatch(p, row.id)
				);
				if (i.right.length > width - 50 || row.id.length > 38)
					detail.push(` ${row.id} · ${i.right} ${hits.join(", ")}`);
				if ((row.reason === "include" || row.reason === "exclude") && row.by)
					detail.push(...wrapTextWithAnsi(`Matched ${row.reason}: ${row.by}`, Math.max(1, width - 2)).map(l => ` ${l}`));
				detail.push(
					" " + (notice || nextCheckboxAction(cfg, getDiscovery(), i.p, row))
				);
			}
		}
		if (filter || filterEditing || onOnly)
			detail.unshift(
				` /${filter}${filterEditing ? "▏" : ""}${onOnly ? " · on only" : ""}`
			);
		const room = Math.max(2, height - detail.length);
		page = room - 1;
		const idx = list.lines.findIndex((l) => l.item?.key === focus);
		scroll = Math.min(scroll, Math.max(0, list.lines.length - room));
		if (idx <= scroll) scroll = Math.max(0, idx - 1);
		if (idx >= scroll + room) scroll = idx - room + 1;
		const clipped = list.lines.length > room;
		let slice = list.lines.slice(scroll, scroll + room);
		if (scroll > 0 && !slice[0]?.header) {
			const p = slice[0]!.p,
				header = list.lines.find((l) => l.header && l.p === p)!;
			slice = [header, ...slice.slice(1)];
		}
		const lines = slice.map((l) =>
			paintLine(
				l,
				focus,
				width,
				l.header && clipped
					? ` · ${scroll + 1}–${Math.min(list.lines.length, scroll + room)}/${
							list.lines.length
					  }`
					: ""
			)
		);
		if (row?.reason === "not-on-proxy" && lines.length < room - 2)
			return takeSlice([...lines, "", ...detail], 0, height);
		return [...takeSlice(lines, 0, room), ...detail].slice(0, height);
	}
	function handleInput(k: string): boolean | Promise<boolean> {
		const i = current();
		if (alias) {
			const f = alias;
			if (matchesKey(k, "escape")) alias = undefined;
			else if (matchesKey(k, "tab") || matchesKey(k, "shift+tab"))
				f.field = f.field === "name" ? "pattern" : "name";
			else if (matchesKey(k, "enter")) {
				const { def, aliases, issue } = aliasProposal(cfg, getDiscovery(), f);
				if (!issue) {
					cfg.aliases = aliases;
					alias = undefined;
					changed();
					target(f.p, (i) => i.alias?.name === def.name);
				}
			} else if (matchesKey(k, "backspace"))
				f[f.field] = f[f.field].slice(0, -1);
			else if (printable(k)) f[f.field] += k;
			return true;
		}
		if (input) {
			const { p, form } = input;
			if (matchesKey(k, "escape")) input = undefined;
			else if (matchesKey(k, "enter")) {
				if (!ruleIssue(cfg, p, form)) {
					stageRule(cfg, p, form);
					input = undefined;
					changed();
					target(
						p,
						(i) =>
							i.rule?.kind === form.kind && i.rule.pattern === form.text.trim()
					);
				}
			} else if (matchesKey(k, "tab") || matchesKey(k, "shift+tab"))
				form.field = form.field === "kind" ? "pattern" : "kind";
			else if (matchesKey(k, "up")) form.field = "kind";
			else if (matchesKey(k, "down")) form.field = "pattern";
			else if (
				form.field === "kind" &&
				(matchesKey(k, "left") || matchesKey(k, "right"))
			)
				form.kind = form.kind === "include" ? "exclude" : "include";
			else if (form.field === "pattern") {
				if (matchesKey(k, "backspace")) form.text = form.text.slice(0, -1);
				else if (printable(k)) form.text += k;
			}
			return true;
		}
		if (filterEditing) {
			if (matchesKey(k, "escape")) {
				filter = "";
				filterEditing = false;
			} else if (matchesKey(k, "enter")) filterEditing = false;
			else if (matchesKey(k, "backspace")) filter = filter.slice(0, -1);
			else if (printable(k)) filter += k;
			narrow();
			return true;
		}
		notice = "";
		if (k === "N" || k === "D") return group(k === "D");
		if (k === "/") {
			filterEditing = true;
			return true;
		}
		if (k === "o") {
			onOnly = !onOnly;
			narrow();
			return true;
		}
		if (!i) return false;
		if ((k === "=" && i.p.kind !== "unavailable") || (k === "e" && i.alias)) {
			if (cfg.aliases === undefined) {
				deps.onNotice?.(
					"Alias import pending · r refresh with the live catalogue"
				);
				return true;
			}
			const original = k === "e" ? i.alias : undefined;
			alias = {
				p: i.p,
				field: "name",
				original: original?.name,
				name: original?.name ?? "",
				pattern: original?.pattern ?? "",
			};
			return true;
		}
		if (k === "d" && i.alias) {
			cfg.aliases = cfg.aliases!.filter((a) => a.name !== i.alias!.name);
			changed();
			target(i.p, (i) => i.block === "Aliases");
			return true;
		}
		if (i.p.kind !== "unavailable" && (k === "+" || (k === "e" && i.rule))) {
			const original = k === "e" ? i.rule : undefined;
			input = {
				p: i.p,
				form: {
					original,
					kind: original?.kind ?? "include",
					text: original?.pattern ?? "",
					field: "pattern",
				},
			};
			return true;
		}
		if (k === "d" && i.rule && i.p.kind !== "unavailable") {
			deletePattern(cfg, i.p, i.rule.kind, i.rule.index);
			changed();
			return true;
		}
		if (k === " " && i.row && i.p.kind !== "unavailable") {
			const result = pressCheckbox(cfg, i.p, i.row);
			if (result !== "blocked") {
				changed();
				if (result === "cleared")
					notice =
						"Hand mark cleared." +
						(deps.isClean?.() ? " No changes left to save." : "");
			}
			return true;
		}
		const at = list.items.indexOf(i);
		let n = at;
		if (matchesKey(k, "up") || k === "k") n--;
		else if (matchesKey(k, "down") || k === "j") n++;
		else if (matchesKey(k, "pageUp")) n -= page;
		else if (matchesKey(k, "pageDown")) n += page;
		else if (matchesKey(k, "home")) n = 0;
		else if (matchesKey(k, "end")) n = list.items.length - 1;
		else return false;
		focus = list.items[Math.max(0, Math.min(n, list.items.length - 1))]?.key;
		return true;
	}
	function hints(): KeyHint[] {
		const i = current();
		const labels = alias
			? ["Tab field", alias.original ? "Enter edit" : "Enter add", "Esc cancel"]
			: input
			? ["Tab field", "←→ kind", "Enter add", "Esc cancel"]
			: filterEditing
			? ["Enter apply", "Esc clear"]
			: [
					...(i?.row && i.p.kind !== "unavailable"
						? markOf(cfg, i.p, i.row.id) !== "follow"
							? [
									blocked(cfg, i.p, i.row)
										? "Space clear mark"
										: "Space follow rules",
							  ]
							: blocked(cfg, i.p, i.row)
							? []
							: ["Space on/off"]
						: i?.rule || i?.alias
						? ["e edit", "d delete item"]
						: []),
					...(i?.p.kind === "unavailable" ? [] : ["+ rule", "= alias"]),
					i?.row || i?.alias || i?.rule ? "s save" : "r refresh",
			  ];
		return labels.map((s, priority) => ({
			key: s.split(" ")[0]!,
			label: s.slice(s.indexOf(" ") + 1),
			priority,
		}));
	}
	return {
		id: "models",
		label: "Models",
		focusItem({ provider, block, id }) {
			if (block === "model") { filter = ""; onOnly = false; rebuild(); }
			const p = list.providers.find(p => p.name === provider);
			if (p) target(p, i => i.key === JSON.stringify([p.kind, provider, block, id]));
		},
		rebuild,
		onActivate: rebuild,
		examples: () => aliasExamples(cfg, getDiscovery()),
		render,
		handleInput,
		hints,
		inputActive: () => !!alias || !!input || filterEditing,
		help: () => ({
			keys: ["↑/↓/k/j focus", "PgUp/PgDn page", "Home/End first/last item",
				"/ filter ids", "o on only", "N new custom group", "D remove group with confirmation",
				"Space set opposite or clear hand mark", "+ add rule", "= add alias", "e edit definition", "d delete definition",
				"Tab/Shift+Tab editor field", "←/→ rule kind", "Enter stage", "Esc cancel"],
			legend: "[x] available in /model",
		}),
	};
}
