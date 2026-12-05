// Models tab: providers, their include/exclude rules and model checkboxes.
// Space is a plain hand mark; + / - type a rule inline with live highlight.
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { ProxyConfig } from "../config.ts";
import type { Discovery } from "../fetch-models.ts";
import { globMatch } from "../model-filter.ts";
import { deletePattern } from "../ui-picker/mutate.ts";
import { confirmRemoveProvider } from "../ui-picker/prompt-confirm.ts";
import { promptNewProviderName } from "../ui-picker/prompt-name.ts";
import { pad } from "../ui-picker/render-text.ts";
import type { OverlayTui, Theme } from "../ui-picker/types.ts";
import { causeOf, ICON, ruleIcon, stateIcon } from "./icons.ts";
import { pressCheckbox } from "./models-hand.ts";
import {
	blocked,
	candidatesOf,
	focusable,
	isImageRow,
	itemKey,
	markOf,
	modelsList,
	type Line,
	type RuleDraft,
} from "./models-list.ts";
import { ruleIssue, stageRule } from "./models-rule.ts";
import { takeSlice, type KeyHint } from "./shell.ts";
import type { HubView } from "./types.ts";

export interface ModelsViewDeps {
	tui: OverlayTui;
	theme: Theme;
	ctx: ExtensionCommandContext;
	cfg: ProxyConfig;
	getDiscovery: () => Discovery;
	onChange?: () => void;
}
export interface ModelFocus {
	provider: string;
	block: "Rules" | "Aliases" | "model";
	id: string;
}
export interface ModelsView extends HubView {
	rebuild(): void;
	focusItem(where: ModelFocus): void;
}
const printable = (s: string) => s.length > 0 && !/[\x00-\x1f\x7f]/.test(s);

export function buildModelsView(deps: ModelsViewDeps): ModelsView {
	const { cfg, getDiscovery, theme } = deps;
	let filter = "",
		onOnly = false,
		filterEditing = false,
		scroll = 0,
		page = 8;
	let draft: RuleDraft | undefined;
	const folded = new Set<string>();
	const issue = () => (draft ? ruleIssue(cfg, draft.p, draft) : "");
	const snapshot = () => {
		let staged: ProxyConfig | undefined;
		if (draft && !issue()) {
			staged = structuredClone(cfg);
			stageRule(staged, draft.p, draft);
		}
		return modelsList(cfg, getDiscovery(), {
			filter,
			onOnly,
			folded,
			draft,
			staged,
		});
	};
	let list = snapshot();
	let focus =
		list.lines.find((l) => l.block === "model")?.key ??
		list.lines.find(focusable)?.key;
	const current = () => list.lines.find((l) => l.key === focus);
	const rebuild = () => {
		const old = list.lines.findIndex((l) => l.key === focus);
		const was = current();
		list = snapshot();
		if (current()) return;
		// Keep the cursor in the same provider, near where it was.
		const same = list.lines.filter(
			(l) =>
				focusable(l) &&
				was &&
				l.p.kind === was.p.kind &&
				l.p.name === was.p.name,
		);
		const near = list.lines
			.slice(Math.max(0, old))
			.find((l) => focusable(l) && same.includes(l));
		focus = (near ?? same.at(-1) ?? list.lines.find(focusable))?.key;
	};
	const changed = () => {
		deps.onChange?.();
		rebuild();
	};
	const moveTo = (key: string) => {
		list = snapshot();
		if (list.lines.some((l) => l.key === key)) focus = key;
	};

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
				cfg.proxy.providerPrefix,
			);
			if (!name || Object.hasOwn(cfg.customProviders, name)) return true;
			cfg.customProviders[name] = { api: "openai-completions", models: [] };
			changed();
			focus = list.lines.find(
				(l) => l.block === "header" && l.p.name === name,
			)?.key;
		}
		deps.tui.requestRender();
		return true;
	}

	// ---------------------------------------------------------------- paint
	const label = (l: Line) => (l.first ? theme.fg("dim", "rules") : "     ");
	function paint(l: Line, focused: boolean, w: number, idW: number): string {
		const cur = focused ? theme.fg("accent", ICON.cursor) : " ";
		let text: string;
		if (l.block === "header") {
			const name = theme.bold(theme.fg("accent", l.p.name));
			const left = ` ${cur} ${theme.fg("dim", l.folded ? ICON.folded : ICON.open)} ${name} `;
			const count = `${l.on}/${l.total} on`;
			const rules = l.rules
				? `${l.rules} rule${l.rules === 1 ? "" : "s"}`
				: "no rules";
			const right = ` ${theme.fg("dim", `${rules} · `)}${l.on ? theme.fg("success", count) : theme.fg("dim", count)} `;
			const fill = Math.max(1, w - visibleWidth(left) - visibleWidth(right));
			text = left + theme.fg("dim", "─".repeat(fill)) + right;
		} else if (l.block === "Rules") {
			const r = l.rule!;
			const n = l.matches ?? 0;
			const count = `${n} model${n === 1 ? "" : "s"}`;
			const left = ` ${cur}  ${label(l)}  ${ruleIcon(theme, r.kind)} ${focused ? theme.bold(r.pattern) : r.pattern}`;
			text =
				pad(left, w - count.length - 1) +
				(n ? theme.fg("dim", count) : theme.fg("warning", count));
		} else if (l.block === "input") {
			const d = draft!;
			const why = issue();
			const typed = d.text;
			const n = candidatesOf(cfg, getDiscovery(), d.p).filter(
				(id) => typed.trim() && globMatch(typed.trim(), id),
			).length;
			const head = ` ${theme.fg("accent", ICON.folded)}  ${label(l)}  ${ruleIcon(theme, d.kind)} `;
			// A long value is clipped from the left so the caret and status stay.
			const room = Math.max(4, w - visibleWidth(head) - 24);
			const shown = typed.length > room ? `…${typed.slice(-(room - 1))}` : typed;
			const left =
				head +
				theme.bold(shown) +
				theme.fg("accent", "▏") +
				(typed ? "" : theme.fg("dim", ` e.g. ${d.kind === "include" ? "claude-*" : "*haiku*"}`));
			const status = !typed
				? ""
				: why
					? theme.fg("error", `${ICON.error} ${why}`)
					: theme.fg("accent", `${n} match${n === 1 ? "" : "es"}`);
			text = pad(left, w - visibleWidth(status) - 1) + status;
		} else if (l.block === "model") {
			const row = l.row!;
			const mark = l.hit
				? theme.fg(draft?.kind === "exclude" ? "error" : "success", ICON.hit)
				: cur;
			const id = l.hit
				? theme.bold(theme.fg("accent", row.id))
				: focused
					? theme.bold(row.id)
					: row.on
						? row.id
						: theme.fg("muted", row.id);
			text =
				` ${mark} ${stateIcon(theme, row.on, markOf(cfg, l.p, row.id) !== "follow")} ` +
				pad(id, idW) +
				causeOf(theme, cfg, l.p, row, isImageRow(cfg, getDiscovery(), l.p, row.id));
		} else if (l.block === "divider")
			text = `    ${theme.fg("dim", `╶${"─".repeat(Math.max(0, w - 6))}`)}`;
		else text = `     ${theme.fg("dim", l.text ?? "")}`;
		return pad(text, w);
	}

	function render(width: number, height: number) {
		rebuild();
		if (!list.lines.length)
			return takeSlice(
				[" No providers in the catalogue · N creates a custom group"],
				0,
				height,
			);
		const tail: string[] = [];
		if (filter || filterEditing || onOnly)
			tail.push(
				theme.fg(
					"dim",
					` /${filter}${filterEditing ? "▏" : ""}${onOnly ? " · on only" : ""}`,
				),
			);
		const longest = Math.max(
			0,
			...list.lines.map((l) => (l.row ? visibleWidth(l.row.id) : 0)),
		);
		const idW = Math.max(16, Math.min(longest + 2, width - 26));
		// A cause cut at the right edge is spelled out in full below the list.
		const f = current();
		if (!draft && f?.row) {
			const cause = causeOf(theme, cfg, f.p, f.row, isImageRow(cfg, getDiscovery(), f.p, f.row.id));
			if (5 + idW + visibleWidth(cause) > width)
				tail.unshift(
					...wrapTextWithAnsi(`${f.row.id}  ${cause}`, width - 2).map(
						(l, i) => ` ${i ? " " : theme.fg("dim", "↳")}${l}`,
					),
				);
		}
		const room = Math.max(2, height - tail.length);
		page = room - 1;
		const at = list.lines.findIndex((l) =>
			draft ? l.block === "input" : l.key === focus,
		);
		scroll = Math.min(scroll, Math.max(0, list.lines.length - room));
		if (at >= 0 && at <= scroll) scroll = Math.max(0, at - 1);
		if (at >= scroll + room) scroll = at - room + 1;
		let slice = list.lines.slice(scroll, scroll + room);
		// Keep the provider visible when its header scrolled away.
		if (scroll > 0 && slice[0] && slice[0].block !== "header") {
			const p = slice[0].p;
			const header = list.lines.find(
				(l) => l.block === "header" && l.p === p,
			)!;
			slice = [header, ...slice.slice(1)];
		}
		const lines = slice.map((l) =>
			paint(l, !draft && l.key === focus, width, idW),
		);
		return [...takeSlice(lines, 0, room), ...tail].slice(0, height);
	}

	// ---------------------------------------------------------------- input
	function openRule(kind: RuleDraft["kind"], edit = false) {
		const l = current();
		if (!l) return;
		draft = {
			p: l.p,
			kind: edit && l.rule ? l.rule.kind : kind,
			text: edit && l.rule ? l.rule.pattern : "",
			original: edit ? l.rule : undefined,
		};
		folded.delete(l.p.name);
	}
	function ruleInput(k: string) {
		const d = draft!;
		if (matchesKey(k, "escape")) draft = undefined;
		else if (matchesKey(k, "enter")) {
			if (issue()) return true;
			const p = d.p;
			stageRule(cfg, p, d);
			draft = undefined;
			changed();
			moveTo(itemKey(p, "Rules", d.kind + d.text.trim()));
		} else if (matchesKey(k, "tab") || matchesKey(k, "shift+tab"))
			d.kind = d.kind === "include" ? "exclude" : "include";
		else if (matchesKey(k, "backspace")) d.text = d.text.slice(0, -1);
		else if (printable(k) && k !== " ") d.text += k;
		rebuild();
		return true;
	}
	function narrow() {
		rebuild();
		scroll = 0;
	}
	function handleInput(k: string): boolean | Promise<boolean> {
		if (draft) return ruleInput(k);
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
		const l = current();
		if (!l) return false;
		if (k === "+") return openRule("include"), true;
		if (k === "-") return openRule("exclude"), true;
		if (l.block === "Rules" && (k === "e" || matchesKey(k, "enter")))
			return openRule(l.rule!.kind, true), true;
		if (l.block === "Rules" && (k === "d" || matchesKey(k, "delete"))) {
			deletePattern(cfg, l.p, l.rule!.kind, l.rule!.index);
			changed();
			return true;
		}
		if (l.block === "header" && (matchesKey(k, "enter") || k === " ")) {
			if (folded.has(l.p.name)) folded.delete(l.p.name);
			else folded.add(l.p.name);
			rebuild();
			return true;
		}
		if (matchesKey(k, "left")) {
			folded.add(l.p.name);
			rebuild();
			focus = itemKey(l.p, "header", "");
			return true;
		}
		if (matchesKey(k, "right")) {
			folded.delete(l.p.name);
			rebuild();
			return true;
		}
		if (k === " " && l.block === "model") {
			if (pressCheckbox(cfg, l.p, l.row!) !== "blocked") changed();
			return true;
		}
		const items = list.lines.filter(focusable);
		const i = items.findIndex((x) => x.key === focus);
		let n = i;
		if (matchesKey(k, "up") || k === "k") n--;
		else if (matchesKey(k, "down") || k === "j") n++;
		else if (matchesKey(k, "pageUp")) n -= page;
		else if (matchesKey(k, "pageDown")) n += page;
		else if (matchesKey(k, "home")) n = 0;
		else if (matchesKey(k, "end")) n = items.length - 1;
		else return false;
		focus = items[Math.max(0, Math.min(n, items.length - 1))]?.key;
		return true;
	}
	function hints(): KeyHint[] {
		const l = current();
		const rule = ["+ include", "- exclude"];
		const labels = draft
			? [draft.original ? "↵ save" : "↵ add", "tab include/exclude", "esc cancel"]
			: filterEditing
				? ["↵ apply", "esc clear"]
				: l?.block === "Rules"
					? ["e edit", "d delete", ...rule]
					: l?.block === "header"
						? ["←→ fold", ...rule]
						: l?.row
							? [
									...(markOf(cfg, l.p, l.row.id) !== "follow"
										? ["space unmark"]
										: blocked(cfg, l.p, l.row)
											? []
											: ["space mark  "]), // as wide as "unmark": the footer never shifts
									...rule,
								]
							: rule;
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
			if (block === "model") {
				filter = "";
				onOnly = false;
			}
			const p = list.providers.find((p) => p.name === provider);
			if (!p) return;
			folded.delete(p.name);
			moveTo(itemKey(p, block === "Aliases" ? "header" : block, id));
		},
		rebuild,
		onActivate: rebuild,
		render,
		handleInput,
		hints,
		inputActive: () => !!draft || filterEditing,
		help: () => ({
			keys: [
				"↑/↓/k/j move",
				"PgUp/PgDn page",
				"Home/End first/last",
				"Space hand mark on/off (keeps the model on)",
				"+/- add include/exclude rule",
				"e/d edit/delete rule",
				"←/→ fold/open provider",
				"/ filter ids",
				"o on only",
				"N/D new/delete custom group",
				"Tab include/exclude while typing",
				"Enter add",
				"Esc cancel",
			],
			legend: "◉ on by hand · ● on by rule/alias/kept · ○ off · ⊕ include · ⊖ exclude",
		}),
	};
}
