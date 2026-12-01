// Usage view owns selection, scrolling and expansion across refreshes.
// The /api/usage document is fetched lazily the first time the tab is opened.

import { matchesKey, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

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
import { accountDetails, renderUsage, selectedWarning, type UsageRow } from "../ui-usage.ts";
import { clampOffset, stateLine, takeSlice } from "./shell.ts";
import { heading } from "./models-rows.ts";
import { formatClock } from "../quota-format.ts";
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

// Only known causes reach the screen: a thrown message may contain an endpoint,
// key, shell command or server response. Never print it verbatim.
function fetchFailure(e: unknown): string {
	const msg = e instanceof Error ? e.message : "";
	const http = msg.match(/\breturned ([1-5]\d\d)\b/);
	if (http) return `HTTP ${http[1]}`;
	if (/timeout|timed out/i.test(msg)) return "request timed out";
	if (/ECONNREFUSED/i.test(msg)) return "connection refused";
	if (msg.includes("not a valid URL")) return "invalid endpoint";
	if (msg.includes("no usage source")) return "usage source not configured";
	if (msg.includes("unexpected payload")) return "unexpected response";
	return "could not reach usage endpoint";
}

export function buildUsageView(deps: UsageViewDeps): UsageView {
	const { tui, theme, cfg } = deps;
	let status: "idle" | "loading" | "ready" | "error" = "idle";
	let doc: UsageDocument | null = null;
	let errMsg = "";
	let offset = 0;
	let verbose = false;

	let cursor = 0; // ordinal among visible group and account headers
	let lastWidth = 78;
	let lastHeight = 10;
	let generation = 0;
	let collapsed: Set<string> | undefined;
	const sessionProvider = () => providerToUsageKey(deps.provider?.() ?? "");
	const providers = () => new Set(doc?.accounts.map(a => a.provider));

	let focusBeforeLoad: string | undefined;
	function identity(row: UsageRow | undefined) {
		if (row && "provider" in row) return JSON.stringify([row.kind, row.provider,
			row.kind === "account" ? row.account?.authIndex || row.account?.account : null]);
	}
	const load = (force: boolean): void => {
		if (status === "ready") {
			const body = rows();
			focusBeforeLoad = identity(body[headers(body)[cursor]!]);
		}
		const request = ++generation;
		status = "loading";
		tui.requestRender();
		const usageKey = resolveConfigValue(cfg.proxy.usageKey);
		void (deps.fetchUsage ?? fetchUsage)(cfg, usageKey, { force, session: deps.session?.() })
			.then((d) => {
				if (request !== generation) return;
				doc = d;
				if (!collapsed && d.accounts.length) {
					const current = sessionProvider();
					const groups = providers();
					collapsed = new Set(current && groups.has(current)
						? [...groups].filter(p => p !== current) : []);
				}
				status = "ready";
				if (focusBeforeLoad) {
					const body = rows();
					const at = headers(body).findIndex(i => identity(body[i]) === focusBeforeLoad);
					if (at >= 0) cursor = at;
				}
				offset = 0;
				tui.requestRender();
			})
			.catch((e: unknown) => {
				if (request !== generation) return;
				errMsg = fetchFailure(e);
				status = "error";
				tui.requestRender();
			});
	};

	function rows(): UsageRow[] {
		const width = Math.max(1, lastWidth - 2); // cursor gutter
		const state = (kind: "loading" | "error" | "empty", msg: string, recovery?: string): UsageRow[] =>
			[{ kind: "note", text: stateLine(theme, kind, msg, width, recovery) }];
		if (status === "error") return state("error", `Usage fetch failed: ${errMsg}`, "r retry · 4 Settings");
		if (status !== "ready" || !doc) return state("loading", "Fetching usage…");
		if (!doc.accounts.length) return state("empty", "proxy reports no accounts", "r refresh · 4 Settings");
		return renderUsage(doc, { collapsed, sessionProvider: sessionProvider(), verbose, width });
	}
	const headers = (body: UsageRow[]) => body.flatMap((r, i) => "provider" in r ? [i] : []);
	/** Rows [first, end) the focused header owns: an account runs to the next header. */
	const block = (body: UsageRow[], focus: number[], at: number): [number, number] => {
		const first = focus[at]!;
		return [first, focus[at + 1] ?? body.length];
	};
	const render = (width: number, height: number): string[] => {
		lastWidth = width;
		const body = rows();
		const focus = headers(body);
		cursor = Math.min(cursor, Math.max(0, focus.length - 1));
		const first = focus[cursor];
		if (first === undefined || !doc) return takeSlice(body.map(r => `  ${r.text}`), 0, height).map(line => pad(line, width));
		const row = body[first]!;
		if (!("provider" in row)) return [];
		const now = Date.now();
		const title = heading(theme, `Usage ── as of ${formatClock(doc.generatedAt, now) ?? "—"} · ◆ the account serving this session`, width);
		const a = row.account;
		const label = a && truncateToWidth(a.label, 26, "…");
		const info = row.kind === "account" && a
			? `${label} · ${row.provider} · ${accountDetails(a, doc.routing?.strategy, now)}`
			: `${row.provider} · ${a ? `lowest remaining: ${label}` : row.emptyReason}`;
		const warning = a && selectedWarning(a, now);
		const selected = [heading(theme, "Selected", width), ...[info, warning].flatMap(text =>
			text ? wrapTextWithAnsi(text, width - 2).map(l => ` ${l}`) : [])];
		// Leave the cursor a viewport even on a tiny terminal or with a very long label.
		const footer = height >= 5 ? selected.slice(0, Math.min(4, height - 3)) : [];
		const header = height >= 5 ? [title] : [];
		lastHeight = Math.max(1, height - header.length - footer.length);
		const [, end] = block(body, focus, cursor);
		offset = end - first > lastHeight
			? Math.max(first, Math.min(offset, end - lastHeight))
			: Math.min(first, Math.max(offset, end - lastHeight));
		offset = clampOffset(offset, lastHeight, body.length);
		const lines = body.map((r, i) => `${i === first ? theme.fg("accent", "❯ ") : "  "}${r.text}`);
		return [...header, ...takeSlice(lines, offset, lastHeight), ...footer].map(line => pad(line, width));
	};

	const handleInput = (data: string): boolean => {
		if (status !== "ready" || !doc?.accounts.length || !collapsed) return false;
		const body = rows();
		const focus = headers(body);
		cursor = Math.min(cursor, focus.length - 1);
		const row = body[focus[cursor]!]!;
		if (!("provider" in row)) return false;
		const key = (k: Parameters<typeof matchesKey>[1]) => matchesKey(data, k);
		if (key("v")) { verbose = !verbose; }
		else if (key("f")) {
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
			if (tall && key("pageDown") && offset < bottom) { offset = Math.min(bottom, offset + lastHeight); return true; }
			if (tall && (key("pageUp") || key("b")) && offset > first) { offset = Math.max(first, offset - lastHeight); return true; }
			let next: number;
			if (key("up") || key("k")) next = cursor - 1;
			else if (key("down") || key("j")) next = cursor + 1;
			else if (key("home") || key("g")) { next = 0; offset = 0; }
			else if (key("end") || key("shift+g")) { next = focus.length - 1; offset = Number.MAX_SAFE_INTEGER; }
			else if (key("pageDown")) {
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
		const positions = headers(updated);
		const retained = key("v") && row.kind === "account" ? positions.findIndex(i => {
			const r = updated[i]!; return r.kind === "account" && r.account === row.account;
		}) : -1;
		cursor = retained >= 0 ? retained : positions.findIndex(i => { const r = updated[i]!; return r.kind === "group" && r.provider === row.provider; });
		return true;
	};

	return {
		id: "usage",
		label: "Usage",
		render,
		handleInput,
		hints: () => status !== "ready" || !doc?.accounts.length ? [] : [
			{ key: "←→", label: "fold/open", priority: 0 },
			{ key: "f", label: "fold/open all", priority: 1 },
			{ key: "v", label: "details", priority: 2 },
			{ key: "r", label: "refresh", priority: 3 },
		],
		help: () => ({
			keys: ["↑/↓/k/j select", "←/→ fold/open", "Enter/Space toggle group", "f toggle all",
				"PgUp/PgDn/b page", "Home/End/g/G first/last", "v details and disabled accounts"],
			legend: "● available · ⚠ error/unavailable · ⊘ disabled · ◆ this session · ↻ reset · Nx pace",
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
