import { matchesKey } from "@earendil-works/pi-tui";
import {
	aliasIssue,
	aliasName,
	reservedAliasPrefixes,
	type LocalAlias,
	type ProxyConfig,
} from "../config.ts";
import type { Discovery } from "../fetch-models.ts";
import { globMatch, resolveSelection } from "../model-filter.ts";
import { aliasVersion, type AliasResolution } from "../local-alias-selection.ts";
import { pad } from "../ui-picker/render-text.ts";
import type { Theme } from "../ui-picker/types.ts";
import { heading, reason } from "./models-rows.ts";
import { clampScroll, takeSlice } from "./shell.ts";
import type { HubView } from "./types.ts";

const suggestions: LocalAlias[] = [
	...["opus", "sonnet", "haiku", "fable"].map((id) => ({
		name: `latest/${id}`,
		provider: "anthropic",
		pattern: `claude-${id}-*`,
	})),
	...["astra", "sol", "terra", "luna"].map((id) => ({
		name: `latest/gpt-${id}`,
		provider: "openai",
		pattern: `gpt-*-${id}`,
	})),
];
function why(r: AliasResolution) {
	switch (r.status) {
		case "provider off":
			return "provider off · enable the provider in Models";
		case "all excluded":
			return `all excluded by − ${r.blockingRule} · edit the rule in Models`;
		case "invalid version":
			return "no version number under * · edit the pattern";
		case "no match":
			return "no match today · waits for a matching model";
		case "unavailable":
			return "unavailable · check the provider and model ownership in Models";
		case "resolved":
			return `new sessions start on ${r.target}`;
	}
}
interface Editor {
	def: LocalAlias;
	field: number;
	original?: string;
}
export function buildAliasesView(
	cfg: ProxyConfig,
	getDiscovery: () => Discovery,
	theme: Theme,
	onChange: () => void,
): HubView {
	let cursor = 0,
		scroll = 0,
		editor: Editor | undefined;
	const providers = () => [
		...new Set([
			...getDiscovery().builtinProviders.map((p) => p.name),
			...Object.keys(cfg.builtinProviders),
			...Object.keys(cfg.customProviders),
			...(editor?.def.provider ? [editor.def.provider] : []),
		]),
	];
	const list = () => {
		const owned = cfg.aliases ?? [],
			names = new Set(owned.map((a) => a.name)),
			reserved = reservedAliasPrefixes(cfg),
			d = getDiscovery();
		const offered = suggestions.filter(
			(s) =>
				!aliasIssue(s, names, reserved) &&
				!owned.some(
					(a) => a.provider === s.provider && a.pattern === s.pattern,
				) &&
				d.builtinProviders.some(
					(p) =>
						p.name === s.provider &&
						p.models.some((m) => aliasVersion(s.pattern, m.id) !== null),
				),
		);
		const all = [...owned, ...offered];
		cursor = Math.min(cursor, Math.max(0, all.length - 1));
		return { owned, offered, all };
	};
	function proposal(e: Editor) {
		const others = (cfg.aliases ?? []).filter((a) => a.name !== e.original),
			issue = aliasIssue(
				e.def,
				new Set(others.map((a) => a.name)),
				reservedAliasPrefixes(cfg),
			);
		const def = { ...e.def, name: aliasName(e.def.name) };
		const aliases = e.original
			? (cfg.aliases ?? []).map((a) => (a.name === e.original ? def : a))
			: [...others, def];
		return { issue, aliases, def };
	}
	function form(w: number, h: number, e: Editor) {
		const { issue, aliases, def } = proposal(e),
			d = getDiscovery();
		const value = (i: number, v: string) =>
			`${e.field === i ? "▶" : " "}  ${["Name    ", "Provider", "Pattern "][i]}  ${v}`;
		const text = (i: number, v: string) =>
			(v.length > w - 35 ? "…" + v.slice(-(w - 36)) : v) +
			(e.field === i ? "█" : "");
		const lines = [
			heading(theme, e.original ? `Edit alias ${e.original}` : "New alias", w),
			value(0, text(0, e.def.name) + "   the name you pick in /model"),
			value(1, `‹ ${def.provider || "none"} ›   ←→ change`),
			value(2, text(2, def.pattern) + "   One version *, e.g. gpt-*-sol"),
			heading(theme, "Resolves to ── newest first", w),
		];
		if (issue)
			lines.push(
				`   ${issue}`,
				"   Example: latest/opus · anthropic · claude-opus-*",
			);
		else {
			const trial = resolveSelection({ ...cfg, aliases }, d),
				r = trial.aliases.get(def.name)!;
			const before = resolveSelection(cfg, d);
			const old = (
				before.builtin.get(def.provider) ?? before.custom.get(def.provider)
			)?.find((row) => row.id === r.target);
			const tail = r.target
				? [
						`   In /model  ${def.name}   “${def.name.split("/")[1]} · now ${r.target}”`,
						`   In Models  ${r.target} ${old?.on ? "is already on (" + reason(old) + ")" : "is off now · this alias turns it on"}`,
					]
				: [
						`   In /model  hidden · ${r.status}`,
						`   In Models  no target turned on`,
					];
			if (!r.target) lines.push(`   ⚠ ${why(r)}`);
			// Reserve room for a skipped capture and both effects even in a short terminal.
			const skipped = r.skipped[0],
				room = Math.max(
					1,
					h - lines.length - tail.length - (skipped ? 2 : 0) - 1,
				);
			const shown = r.matches.slice(0, room);
			if (r.target && !shown.includes(r.target))
				shown[shown.length - 1] = r.target;
			for (const id of shown) {
				const row = (
					trial.builtin.get(def.provider) ?? trial.custom.get(def.provider)
				)?.find((row) => row.id === id);
				const excluded = (
					cfg.builtinProviders[def.provider] ??
					cfg.customProviders[def.provider]
				)?.exclude?.find((p) => globMatch(p, id));
				lines.push(
					`   ${id === r.target ? "▸" : " "} ${id}   ${id === r.target ? "newest · new sessions start here" : excluded ? "excluded by − " + excluded : r.status === "provider off" ? "provider off" : row?.reason === "other-group" ? "owned by " + row.by : "older"}`,
				);
			}
			if (skipped) {
				const [prefix, suffix] = def.pattern.split("*");
				const capture = skipped.slice(
					prefix!.length,
					skipped.length - (suffix ?? "").length,
				);
				const specific = skipped.replace(/\d+(?:[.-]\d+)*/, "*");
				lines.push(
					`   ${skipped}   skipped · “${capture}” is not a version number`,
					`   ${r.skipped.length} skipped · to follow this model use ${specific === def.pattern ? skipped : specific}`,
				);
			}
			lines.push(...tail, "   ✓ ready · enter adds to the draft");
		}
		return takeSlice(lines, 0, h).map((l) => pad(l, w));
	}
	function render(w: number, h: number) {
		if (cfg.aliases === undefined) return takeSlice([
			" Alias import pending · local editing is paused.",
			" Refresh (r) with the live alias catalogue to import existing names.",
			" Saving other settings leaves the import pending.",
		], 0, h);
		if (editor) return form(w, h, editor);
		const { owned, offered, all } = list(),
			sel = resolveSelection({ ...cfg, aliases: all }, getDiscovery());
		const lines: string[] = [],
			positions: number[] = [];
		const cols = (
			name: string,
			provider: string,
			pattern: string,
			now: string,
		) =>
			[
				pad(name, Math.floor(w * 0.24)),
				pad(provider, Math.floor(w * 0.15)),
				pad(pattern, Math.floor(w * 0.26)),
				now,
			].join(" ");
		lines.push("   " + cols("name", "provider", "pattern", "now"));
		if (!owned.length) lines.push("   No owned aliases · n creates one");
		all.forEach((a, i) => {
			if (i === owned.length)
				lines.push(
					heading(theme, "Suggested ── not added · a adds one · A adds all", w),
				);
			positions.push(lines.length);
			const r = sel.aliases.get(a.name)!;
			lines.push(
				`${i === cursor ? "▶" : " "}${i >= owned.length ? "+" : " "} ` +
					cols(a.name, a.provider, a.pattern, r.target ?? `⚠ ${r.status}`),
			);
		});
		if (!offered.length) lines.push("   Suggested · nothing to add");
		const room = h - 4,
			at = positions[cursor] ?? 0;
		scroll = clampScroll(
			cursor === owned.length ? Math.max(0, at - 1) : at,
			at,
			scroll,
			room,
			lines.length,
			0,
		);
		const a = all[cursor],
			r = a && sel.aliases.get(a.name);
		const summary =
			a && r
				? cursor >= owned.length
					? `Add ${a.name} · ${r.target ? "would point to " + r.target : why(r)}`
					: `${a.name} · ${why(r)}`
				: "n creates a local name for a model family";
		return [
			heading(theme, "Aliases ── your name for the newest matching model", w),
			...takeSlice(lines, scroll, room),
			heading(theme, "Selected", w),
			` ${summary}`,
			cursor >= owned.length
				? " Suggestions do not change /model until added and saved."
				: " A running or resumed session keeps its starting version.",
		].map((l) => pad(l, w));
	}
	function handleInput(k: string) {
		if (cfg.aliases === undefined) return false;
		if (editor) {
			const e = editor;
			if (matchesKey(k, "escape")) editor = undefined;
			else if (matchesKey(k, "enter")) {
				const p = proposal(e);
				if (!p.issue) {
					cfg.aliases = p.aliases;
					cursor = p.aliases.findIndex((a) => a.name === p.def.name);
					editor = undefined;
					onChange();
				}
			} else if (matchesKey(k, "down") || matchesKey(k, "tab"))
				e.field = (e.field + 1) % 3;
			else if (matchesKey(k, "up") || matchesKey(k, "shift+tab"))
				e.field = (e.field + 2) % 3;
			else if (e.field === 1) {
				const ps = providers(),
					dir = matchesKey(k, "left") ? -1 : matchesKey(k, "right") ? 1 : 0;
				if (dir && ps.length)
					e.def.provider =
						ps[(ps.indexOf(e.def.provider) + dir + ps.length) % ps.length]!;
			} else {
				const field = e.field === 0 ? "name" : "pattern";
				if (k === "\x15") e.def[field] = "";
				else if (matchesKey(k, "backspace") || matchesKey(k, "delete"))
					e.def[field] = Array.from(e.def[field]).slice(0, -1).join("");
				else if (!/[\x00-\x1f\x7f]/.test(k)) e.def[field] += k;
			}
			return true;
		}
		const { owned, offered, all } = list(),
			a = all[cursor];
		if (matchesKey(k, "up") || k === "k") cursor = Math.max(0, cursor - 1);
		else if (matchesKey(k, "down") || k === "j")
			cursor = Math.min(Math.max(0, all.length - 1), cursor + 1);
		else if (k === "n")
			editor = {
				field: 0,
				def: { name: "latest/", provider: providers()[0] ?? "", pattern: "" },
			};
		else if (k === "e" && a && cursor < owned.length)
			editor = { field: 0, def: { ...a }, original: a.name };
		else if (k === "d" && a && cursor < owned.length) {
			cfg.aliases = owned.filter((b) => b !== a);
			onChange();
		} else if (k === "A" && offered.length) {
			cursor = owned.length;
			cfg.aliases = [...owned, ...offered];
			onChange();
		} else if (
			(k === "a" || matchesKey(k, "enter")) &&
			a &&
			cursor >= owned.length
		) {
			cursor = owned.length;
			cfg.aliases = [...owned, a];
			onChange();
		} else return false;
		return true;
	}
	return {
		id: "aliases",
		label: "Aliases",
		render,
		handleInput,
		inputActive: () => !!editor,
		hints: () => cfg.aliases === undefined ? [] :
			(editor
				? [
						["↑↓", "field"],
						["enter", "stage"],
						["esc", "cancel"],
					]
				: [
						["n", "new"],
						["e", "edit"],
						["d", "delete"],
						["a/A", "add suggested"],
					]
			).map(([key, label], priority) => ({
				key: key!,
				label: label!,
				priority,
			})),
		help: () => ({
			keys: ["n/e/d new/edit/delete", "a/A adopt one/all"],
			legend: "Suggested names are inert until added and saved.",
		}),
	};
}
