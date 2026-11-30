// Usage view owns selection, scrolling and expansion across refreshes.
// The /api/usage document is fetched lazily the first time the tab is opened.

import { matchesKey } from "@earendil-works/pi-tui";

import type { ProxyConfig } from "../config.ts";
import { resolveConfigValue } from "../config.ts";
import {
	clearUsageCache,
	fetchUsage,
	type UsageDocument,
	type UsageSessionQuery,
} from "../fetch-usage.ts";
import { pad } from "../ui-picker/render-text.ts";
import type { OverlayTui, Theme } from "../ui-picker/types.ts";
import { providerToUsageKey } from "../status-quota.ts";
import { renderUsage, type UsageRow } from "../ui-usage.ts";
import { clampOffset, stateLine, takeSlice } from "./shell.ts";
import type { HubView } from "./types.ts";

export interface UsageViewDeps {
	tui: OverlayTui;
	theme: Theme;
	cfg: ProxyConfig;
	/** The Pi session viewing the tab, so its account can be marked. */
	session?: () => UsageSessionQuery | undefined;
	provider?: () => string | undefined;
	fetchUsage?: typeof fetchUsage;
}

export interface UsageView extends HubView {
	/** Drop the cache and refetch (called by the hub's global refresh). */
	reload(): void;
}

export function buildUsageView(deps: UsageViewDeps): UsageView {
	const { tui, theme, cfg } = deps;
	let status: "idle" | "loading" | "ready" | "error" = "idle";
	let doc: UsageDocument | null = null;
	let errMsg = "";
	let offset = 0;
	let showDisabled = false;
	let verbose = false;

	let cursor = 0; // ordinal among visible group and account headers
	let lastWidth = 78;
	let lastHeight = 10;
	let generation = 0;
	let collapsed: Set<string> | undefined;
	const providers = () => new Set(doc?.accounts.map(a => a.provider));

	const load = (force: boolean): void => {
		const request = ++generation;
		status = "loading";
		tui.requestRender();
		const usageKey = resolveConfigValue(cfg.proxy.usageKey);
		void (deps.fetchUsage ?? fetchUsage)(cfg, usageKey, { force, session: deps.session?.() })
			.then((d) => {
				if (request !== generation) return;
				doc = d;
				if (!collapsed && d.accounts.length) {
					const current = providerToUsageKey(deps.provider?.() ?? "");
					const groups = providers();
					// Focus the session's provider only when it has quota windows to show.
					const hasWindows = d.accounts.some(a => a.provider === current && (a.groups?.length ?? 0) > 0);
					collapsed = new Set(current && groups.size > 1 && hasWindows
						? [...groups].filter(p => p !== current) : []);
				}
				status = "ready";
				offset = 0;
				tui.requestRender();
			})
			.catch((e: unknown) => {
				if (request !== generation) return;
				errMsg = e instanceof Error ? e.message : String(e);
				status = "error";
				tui.requestRender();
			});
	};

	function rows(): UsageRow[] {
		const width = Math.max(1, lastWidth - 2); // cursor gutter
		const state = (kind: "loading" | "error" | "empty", msg: string, recovery?: string): UsageRow[] =>
			[{ kind: "note", text: stateLine(theme, kind, msg, width, recovery) }];
		if (status === "error") return state("error", errMsg, "r retry · 4 Settings");
		if (status !== "ready" || !doc) return state("loading", "loading usage…");
		if (!doc.accounts.length) return state("empty", "proxy reports no accounts", "r refresh · 4 Settings");
		return renderUsage(doc, { collapsed, showDisabled, verbose, width });
	}
	const headers = (body: UsageRow[]) => body.flatMap((r, i) => "provider" in r ? [i] : []);
	/** Rows [first, end) the focused header owns: an account runs to the next header. */
	const block = (body: UsageRow[], focus: number[], at: number): [number, number] => {
		const first = focus[at]!;
		return [first, body[first]!.kind === "account" ? focus[at + 1] ?? body.length : first + 1];
	};
	const render = (width: number, height: number): string[] => {
		lastWidth = width;
		lastHeight = height;
		const body = rows();
		const focus = headers(body);
		cursor = Math.min(cursor, Math.max(0, focus.length - 1));
		const first = focus[cursor];
		if (first !== undefined) {
			const [, end] = block(body, focus, cursor);
			// A block taller than the view scrolls within itself; otherwise the
			// header stays visible and as much of the block as fits is shown.
			offset = end - first > height
				? Math.max(first, Math.min(offset, end - height))
				: Math.min(first, Math.max(offset, end - height));
		}
		offset = clampOffset(offset, height, body.length);
		const lines = body.map((r, i) => `${i === first ? theme.fg("accent", "❯ ") : "  "}${r.text}`);
		return takeSlice(lines, offset, height).map(line => pad(line, width));
	};

	const handleInput = (data: string): boolean => {
		if (status !== "ready" || !doc?.accounts.length || !collapsed) return false;
		const body = rows();
		const focus = headers(body);
		cursor = Math.min(cursor, focus.length - 1);
		const row = body[focus[cursor]!]!;
		if (!("provider" in row)) return false;
		const key = (k: Parameters<typeof matchesKey>[1]) => matchesKey(data, k);
		if (key("d")) { showDisabled = !showDisabled; }
		else if (key("v")) { verbose = !verbose; return true; }
		else if (key("a")) {
			const groups = providers();
			collapsed = [...groups].some(p => collapsed!.has(p)) ? new Set() : groups;
		} else if (key("left") || key("right") || ((key("enter") || key("space")) && row.kind === "group")) {
			if (key("left") || (!key("right") && !collapsed.has(row.provider))) collapsed.add(row.provider);
			else collapsed.delete(row.provider);
		} else {
			// Inside a block taller than the view, line and page keys scroll it
			// before the cursor moves on, so its last line is reachable.
			const [first, end] = block(body, focus, cursor);
			const bottom = end - lastHeight;
			const tall = end - first > lastHeight;
			if (tall && (key("down") || key("j")) && offset < bottom) { offset++; return true; }
			if (tall && (key("up") || key("k")) && offset > first) { offset--; return true; }
			if (tall && (key("pageDown") || key("f")) && offset < bottom) { offset = Math.min(bottom, offset + lastHeight); return true; }
			if (tall && (key("pageUp") || key("b")) && offset > first) { offset = Math.max(first, offset - lastHeight); return true; }
			let next: number;
			if (key("up") || key("k")) next = cursor - 1;
			else if (key("down") || key("j")) next = cursor + 1;
			else if (key("home") || key("g")) { next = 0; offset = 0; }
			else if (key("end") || key("shift+g")) { next = focus.length - 1; offset = Number.MAX_SAFE_INTEGER; }
			else if (key("pageDown") || key("f")) {
				next = focus.findIndex(i => i >= focus[cursor]! + lastHeight);
				if (next < 0) next = focus.length - 1;
			} else if (key("pageUp") || key("b")) {
				next = focus.filter(i => i <= focus[cursor]! - lastHeight).length - 1;
			} else return false;
			cursor = Math.max(0, Math.min(next, focus.length - 1));
			return true;
		}
		// Collapsing can hide the selected account or shift earlier groups.
		const updated = rows();
		cursor = headers(updated).findIndex(i => { const r = updated[i]!; return r.kind === "group" && r.provider === row.provider; });
		return true;
	};

	return {
		id: "usage",
		label: "Usage",
		render,
		handleInput,
		hints: () => status !== "ready" || !doc?.accounts.length ? [] : [
			{ key: "↑↓", label: "select", priority: 0 },
			{ key: "←→", label: "fold/open", priority: 1 },
			{ key: "a", label: "all", priority: 2 },
			{ key: "d", label: showDisabled ? "hide disabled" : "disabled", priority: 3 },
			{ key: "v", label: verbose ? "less detail" : "verbose", priority: 4 },
		],
		help: () => ({
			keys: ["↑/↓/k/j select", "←/→ fold/open", "Enter/Space toggle group", "a toggle all",
				"PgUp/PgDn/b/f page", "Home/End/g/G first/last", "d disabled", "v verbose"],
			legend: "● available · ⚠ error/unavailable · ⊘ disabled · ▶ routes new requests (share) · ◆ this session · ✓/✗ requests · ↻ reset · Nx pace (≥1 runs out first) · %/h burn · out/lasts forecast",
		}),
		onActivate: () => {
			if (status === "idle") load(false);
		},
		reload: () => {
			clearUsageCache();
			if (status !== "idle") load(true);
		},
	};
}
