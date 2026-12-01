// Aliases tab: `alias → the model it picks now`, with add / edit / delete.
import { matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { AliasResolution } from "../local-alias-selection.ts";
import type { ProxyConfig } from "../config.ts";
import type { Discovery } from "../fetch-models.ts";
import { globMatch, resolveSelection } from "../model-filter.ts";
import { buildCatalog } from "../ui-picker/catalog.ts";
import { collectProviders } from "../ui-picker/providers.ts";
import { pad } from "../ui-picker/render-text.ts";
import type { Theme } from "../ui-picker/types.ts";
import { ICON } from "./icons.ts";
import { aliasExamples, aliasProposal, type AliasDraft } from "./models-alias.ts";
import { candidatesOf } from "./models-list.ts";
import { takeSlice, type KeyHint } from "./shell.ts";
import type { HubView } from "./types.ts";

export interface AliasesViewDeps {
	theme: Theme;
	cfg: ProxyConfig;
	getDiscovery: () => Discovery;
	onChange?: () => void;
}
export interface AliasesView extends HubView {
	focus(name: string): void;
}
type Field = "name" | "pattern" | "provider";
interface Form extends AliasDraft {
	field: Field;
	/** The user chose the provider; stop following the pattern. */
	pinned: boolean;
}
const FIELDS: Field[] = ["name", "pattern", "provider"];
const printable = (s: string) =>
	s.length > 0 && !/[\x00-\x1f\x7f\s]/.test(s);

export function buildAliasesView(deps: AliasesViewDeps): AliasesView {
	const { theme, cfg, getDiscovery } = deps;
	let cursor = 0,
		scroll = 0;
	let form: Form | undefined;
	const aliases = () => cfg.aliases ?? [];
	const providers = () => {
		const d = getDiscovery();
		const list = collectProviders(cfg, buildCatalog(d));
		const names = list.map((p) => p.name);
		for (const a of aliases())
			if (!names.includes(a.provider)) names.push(a.provider);
		return { list, names };
	};
	/** First provider serving a model the pattern matches. */
	const guessProvider = (pattern: string) => {
		const d = getDiscovery();
		return providers().list.find((p) =>
			candidatesOf(cfg, d, p).some((id) => globMatch(pattern, id)),
		)?.name;
	};
	const proposal = () => {
		const d = getDiscovery();
		const result = aliasProposal(cfg, d, form!);
		if (result.issue) return { ...result, target: undefined, status: "" };
		const copy = structuredClone(cfg);
		copy.aliases = result.aliases;
		const r = resolveSelection(copy, d).aliases.get(result.def.name);
		return { ...result, target: r?.target, status: r?.status ?? "no match" };
	};
	function open(edit: boolean) {
		const a = aliases()[cursor];
		const fallback = a?.provider ?? providers().names[0] ?? "";
		form =
			edit && a
				? { ...a, original: a.name, field: "pattern", pinned: true }
				: { name: "", pattern: "", provider: fallback, field: "name", pinned: false };
	}

	// ---------------------------------------------------------------- paint
	function targetCell(r: AliasResolution | undefined) {
		if (r?.target) return `${theme.fg("accent", "→")} ${r.target}`;
		const why = r?.blockingRule
			? `excluded by ${r.blockingRule}`
			: (r?.status ?? "unavailable");
		return theme.fg("warning", `${ICON.missing} ${why}`);
	}
	function listLines(w: number, rows: number) {
		const all = aliases();
		if (cfg.aliases === undefined)
			return [
				theme.fg("warning", ` ${ICON.missing} alias import pending · r refresh with the live catalogue`),
			];
		if (!all.length) {
			const ex = aliasExamples(cfg, getDiscovery())[0];
			return [
				" No aliases yet. An alias is your name for the newest matching model.",
				theme.fg(
					"dim",
					` a adds one${ex ? ` · e.g. ${ex.name} = ${ex.pattern}` : ""}`,
				),
			];
		}
		// One resolve per render serves every visible row.
		const resolved = resolveSelection(cfg, getDiscovery()).aliases;
		// Reserve the provider column first, then shrink pattern and name
		// (never below their floors) before the target gets too narrow.
		const prW = Math.min(15, Math.max(9, ...all.map((a) => a.provider.length + 1)));
		let nW = Math.min(24, Math.max(10, ...all.map((a) => a.name.length)) + 2);
		let pW = Math.min(18, Math.max(8, ...all.map((a) => a.pattern.length)) + 2);
		let tW = w - 4 - nW - pW - prW;
		for (const shrink of ["p", "n"] as const) {
			if (tW >= 16) break;
			const cut = Math.min(16 - tW, shrink === "p" ? pW - 10 : nW - 12);
			if (cut <= 0) continue;
			if (shrink === "p") pW -= cut;
			else nW -= cut;
			tW += cut;
		}
		const cell = (s: string, n: number) =>
			pad(truncateToWidth(s, Math.max(1, n - 1), "…"), n);
		const head = theme.fg(
			"dim",
			pad(`    ${cell("alias", nW)}${cell("model now", tW)}${cell("pattern", pW)}provider`, w),
		);
		cursor = Math.max(0, Math.min(cursor, all.length - 1));
		const room = rows - 1;
		if (cursor < scroll) scroll = cursor;
		if (cursor >= scroll + room) scroll = cursor - room + 1;
		const body = all.slice(scroll, scroll + room).map((a, i) => {
			const focused = !form && scroll + i === cursor;
			const cur = focused ? theme.fg("accent", ICON.cursor) : " ";
			const name = focused ? theme.bold(a.name) : a.name;
			return pad(
				` ${cur}  ${cell(name, nW)}${cell(targetCell(resolved.get(a.name)), tW)}${theme.fg("dim", cell(a.pattern, pW) + cell(a.provider, prW))}`,
				w,
			);
		});
		return [head, ...body];
	}
	function formLines(w: number) {
		const f = form!;
		const p = proposal();
		const value = (field: Field, text: string) =>
			f.field === field
				? theme.bold(text) + theme.fg("accent", "▏")
				: text;
		const title = f.original ? ` edit ${f.original} ` : " new alias ";
		const ex = aliasExamples(cfg, getDiscovery())[0];
		const result = !f.name.trim() && !f.pattern.trim()
			? theme.fg("dim", ex ? `e.g. ${ex.name} = ${ex.pattern}` : "e.g. latest/opus = claude-opus-*")
			: p.issue
				? theme.fg("error", `${ICON.error} ${p.issue}`)
				: p.target
					? `${theme.fg("accent", "→")} ${theme.bold(p.target)}`
					: theme.fg("warning", `${ICON.missing} ${p.status} · nothing to pick yet`);
		const provider = f.field === "provider"
			? theme.fg("accent", "‹ ") + theme.bold(f.provider) + theme.fg("accent", " ›")
			: `${f.provider}${f.pinned ? "" : theme.fg("dim", " (auto)")}`;
		return [
			theme.fg("dim", `──${title}${"─".repeat(Math.max(0, w - visibleWidth(title) - 2))}`),
			pad(`   name      ${f.name.includes("/") ? "" : theme.fg("dim", "latest/")}${value("name", f.name)}`, w),
			pad(`   pattern   ${value("pattern", f.pattern)}`, w),
			pad(`   provider  ${provider}`, w),
			pad(`   ${result}`, w),
		];
	}
	function render(width: number, height: number) {
		if (!form) return takeSlice(listLines(width, height), 0, height);
		const panel = formLines(width);
		const top = listLines(width, Math.max(2, height - panel.length - 1));
		return takeSlice([...top, "", ...panel].slice(-height), 0, height);
	}

	// ---------------------------------------------------------------- input
	function formInput(k: string) {
		const f = form!;
		const step = (d: number) =>
			(f.field = FIELDS[(FIELDS.indexOf(f.field) + d + FIELDS.length) % FIELDS.length]!);
		if (matchesKey(k, "escape")) form = undefined;
		else if (matchesKey(k, "enter")) {
			const p = proposal();
			if (p.issue) return true;
			cfg.aliases = p.aliases;
			form = undefined;
			cursor = Math.max(0, p.aliases.findIndex((a) => a.name === p.def.name));
			deps.onChange?.();
		} else if (matchesKey(k, "tab") || matchesKey(k, "down")) step(1);
		else if (matchesKey(k, "shift+tab") || matchesKey(k, "up")) step(-1);
		else if (f.field === "provider") {
			const names = providers().names;
			const d = matchesKey(k, "left") ? -1 : matchesKey(k, "right") ? 1 : 0;
			if (d && names.length) {
				const i = names.indexOf(f.provider);
				f.provider = names[(i + d + names.length) % names.length]!;
				f.pinned = true;
			}
		} else {
			if (matchesKey(k, "backspace")) f[f.field] = f[f.field].slice(0, -1);
			else if (printable(k)) f[f.field] += k;
			if (f.field === "pattern" && !f.pinned)
				f.provider = guessProvider(f.pattern.trim()) ?? f.provider;
		}
		return true;
	}
	function handleInput(k: string): boolean {
		if (form) return formInput(k);
		const n = aliases().length;
		if ((k === "a" || k === "+") && cfg.aliases !== undefined) open(false);
		else if ((k === "e" || matchesKey(k, "enter")) && n) open(true);
		else if ((k === "d" || matchesKey(k, "delete")) && n) {
			// Clamp against the live list: keys can arrive before the next render.
			const gone = aliases()[Math.max(0, Math.min(cursor, n - 1))]?.name;
			cfg.aliases = aliases().filter((a) => a.name !== gone);
			cursor = Math.max(0, Math.min(cursor, aliases().length - 1));
			deps.onChange?.();
			return true;
		} else if (matchesKey(k, "up") || k === "k") cursor--;
		else if (matchesKey(k, "down") || k === "j") cursor++;
		else if (matchesKey(k, "home")) cursor = 0;
		else if (matchesKey(k, "end")) cursor = n - 1;
		else return false;
		cursor = Math.max(0, Math.min(cursor, n - 1));
		return true;
	}
	function hints(): KeyHint[] {
		const labels = form
			? [form.original ? "↵ save" : "↵ add", "tab next", "esc cancel", ...(form.field === "provider" ? ["←→ provider"] : [])]
			: cfg.aliases === undefined
				? []
				: aliases().length
					? ["a add", "e edit", "d delete"]
					: ["a add"];
		return labels.map((s, priority) => ({
			key: s.split(" ")[0]!,
			label: s.slice(s.indexOf(" ") + 1),
			priority,
		}));
	}
	return {
		id: "aliases",
		label: "Aliases",
		focus(name) {
			const i = aliases().findIndex((a) => a.name === name);
			if (i >= 0) cursor = i;
		},
		render,
		handleInput,
		hints,
		inputActive: () => !!form,
		help: () => ({
			keys: ["↑/↓ move", "a add", "e/Enter edit", "d delete", "Tab next field", "←/→ provider", "Esc cancel"],
			legend: "alias → model it picks now",
		}),
	};
}
