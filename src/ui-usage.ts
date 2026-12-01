// Body rows for the hub Usage tab. Group summaries deliberately use one
// account, independently of the Pi status line's routing-based selector.
import { stripVTControlCharacters } from "node:util";
import { visibleWidth, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

import type {
	RoutingStrategy,
	UsageAccount,
	UsageDocument,
	UsageGroup,
} from "./fetch-usage.ts";
import {
	formatClock,
	formatCountdown,
	formatMultiplier,
	paceLevel,
} from "./quota-format.ts";

// 256-color palette codes (truecolor and 256color terminals both render).
const C = {
	reset: "\x1b[0m",
	bold: "\x1b[1m",
	dim: "\x1b[2m",
	accent: "\x1b[38;5;111m", // soft blue
	dim2: "\x1b[38;5;240m",
	green: "\x1b[38;5;114m",
	yellow: "\x1b[38;5;179m",
	red: "\x1b[38;5;167m",
};

/** Column widths; the narrow layout keeps a full row inside 80 columns. */
interface Layout {
	bar: number;
	label: number;
	/** Account label in headers. */
	account: number;
}
const WIDE: Layout = { bar: 18, label: 28, account: 36 };
const NARROW: Layout = { bar: 10, label: 16, account: 24 };
/** Below this many columns the narrow layout is used. */
const WIDE_MIN_WIDTH = 100;

export interface RenderUsageOptions {
	sessionProvider?: string | null;
	collapsed?: ReadonlySet<string>;
	/** Show disabled accounts, routing fields and complete quota errors. */
	verbose?: boolean;
	/** Columns available for each line; picks the wide or narrow layout. */
	width?: number;
	/** Clock for countdowns and projections (tests pass a fixed one). */
	now?: number;
}

export type UsageRow =
	| { kind: "group" | "account"; provider: string; emptyReason?: string; account?: UsageAccount; text: string }
	| { kind: "window" | "note"; text: string };

function measuredWindows(a: UsageAccount) {
	return a.supported && !a.error ? a.groups ?? [] : [];
}

function lowestWindow(accounts: UsageAccount[]) {
	let lowest: { account: UsageAccount; window: UsageGroup } | undefined;
	for (const account of accounts) {
		for (const window of measuredWindows(account)) {
			if (!lowest || window.remainingFraction < lowest.window.remainingFraction) lowest = { account, window };
		}
	}
	return lowest;
}

const NO_WINDOWS = "no active quota windows · r refresh · 3 Settings";
function emptyReason(accounts: UsageAccount[]) {
	if (!accounts.length) return "all accounts disabled · v details";
	if (accounts.every(a => !a.supported)) return "provider not quota-aware";
	if (accounts.some(a => a.error)) return "quota error · v details · r retry";
	return NO_WINDOWS;
}

export function selectedWarning(a: UsageAccount, now: number): string | undefined {
	let g: UsageGroup | undefined;
	for (const next of measuredWindows(a)) {
		if (!next.pace || usagePaceLevel(next.pace.multiplier) === "ok") continue;
		if (next.pace.multiplier > (g?.pace?.multiplier ?? 0)) g = next;
	}
	if (!g?.pace) return undefined;
	const clock = g.pace.exhaustAt && formatClock(g.pace.exhaustAt, now);
	const reset = formatCountdown(g.resetTime, now);
	return `${truncateToWidth(g.label, 22, "…")}:${formatPace(g, now, false)} · ${Math.round(clamp(g.remainingFraction) * 100)}% left${clock ? ` · empty ${clock}` : ""}${reset ? ` · resets in ${reset}` : ""}`;
}

function summary(g: UsageGroup, now: number) {
	const label = g.id === "five-hour" ? "5h" : g.id === "seven-day" ? "7d" : g.label;
	const reset = formatCountdown(g.resetTime, now);
	return `${label} ${Math.round(clamp(g.remainingFraction) * 100)}%${reset ? ` ↻${reset}` : ""}${formatPace(g, now, false)}`;
}

export function accountDetails(a: UsageAccount, strategy: RoutingStrategy | undefined, now: number) {
	const fields: string[] = [];
	if (a.priority !== undefined) fields.push(`priority ${fmtNumber(a.priority)}`);
	if (a.weight !== undefined && (strategy === "weighted-round-robin" || a.weight !== 1)) fields.push(`weight ${fmtNumber(a.weight)}`);
	fields.push(`${a.success} ok, ${a.failed} failed`, `last ${a.lastRequestAt && formatClock(a.lastRequestAt, now) || "—"}`);
	return fields.join(" · ");
}

// Upstream account errors can include HTTP credentials or terminal controls.
function safeQuotaError(error: string): string {
	return stripVTControlCharacters(error)
		.replace(/\b(Bearer|Basic)\s+[^\s,;]+/gi, "$1 [redacted]")
		.replace(/([\w-]*(?:key|token|password|secret)["']?\s*[:=]\s*["']?)[^\s,;&"']+/gi, "$1[redacted]")
		.replace(/(https?:\/\/)[^/\s@]+@/gi, "$1[redacted]@")
		.replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
}

export function renderUsage(doc: UsageDocument, opts: RenderUsageOptions = {}): UsageRow[] {
	const width = opts.width ?? Infinity;
	const rows: UsageRow[] = [];
	const layout = width < WIDE_MIN_WIDTH ? NARROW : WIDE;
	const now = opts.now ?? Date.now();
	const note = (text: string) => rows.push({ kind: "note", text });
	const byProvider = new Map<string, UsageAccount[]>();
	for (const a of doc.accounts) {
		if (!byProvider.has(a.provider)) byProvider.set(a.provider, []);
		byProvider.get(a.provider)!.push(a);
	}
	const providers = [...byProvider.keys()].sort();
	if (opts.sessionProvider && byProvider.has(opts.sessionProvider)) {
		providers.splice(providers.indexOf(opts.sessionProvider), 1);
		providers.unshift(opts.sessionProvider);
	}
	for (const provider of providers) {
		const all = byProvider.get(provider)!;
		const accounts = all.filter(a => opts.verbose || !a.disabled).sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
		const collapsed = opts.collapsed?.has(provider);
		const least = lowestWindow(accounts);
		const representative = least?.account;
		const groups = !least ? [] : collapsed ? measuredWindows(least.account) : [least.window];
		const windows = groups.map(g => summary(g, now));
		const count = `${all.length} account${all.length === 1 ? "" : "s"}`;
		const off = all.length - accounts.length;
		let line = `${C.bold}${C.accent}${collapsed ? "▸" : "▾"} ${provider}${C.reset}  ${count}${off ? ` · ${off} off` : ""}`;
		if (collapsed && representative) {
			const room = width - visibleWidth([line, ...windows].join("  ")) - 2;
			line += "  " + truncateToWidth(representative.label, Math.max(8, Math.min(layout.account, room)), "…");
		}
		const reason = least ? undefined : emptyReason(accounts);
		const group: UsageRow = { kind: "group", provider, account: representative, emptyReason: reason, text: line };
		rows.push(group);
		// Keep each period and its countdown together when the summary needs a second line.
		let part = group as UsageRow;
		for (const w of windows) {
			if (visibleWidth(part.text) + 2 + visibleWidth(w) <= width) part.text += `  ${w}`;
			else {
				part = { kind: "note", text: `    ${w}` };
				rows.push(part);
			}
		}
		if (collapsed) {
			if (reason) note(`    ${reason}`);
			continue;
		}
		const shared = accounts.filter(a => a.routing?.active).length > 1;
		for (const a of accounts) {
			const bound = doc.session?.status === "bound" && a.authIndex && a.authIndex === doc.session.authIndex;
			const share = shared && a.routing?.share !== undefined ? ` ${Math.round(a.routing.share * 100)}%` : "";
			const route = a.routing?.active ? `  serves new requests${share}` : "";
			const prefix = `  ${accountStatus(a)} ${bound ? `${C.accent}◆${C.reset} ` : ""}`;
			const label = truncateToWidth(a.label, Math.max(1, Math.min(layout.account, width - visibleWidth(prefix + route))), "…");
			rows.push({ kind: "account", provider, account: a, text: `${prefix}${C.bold}${label}${C.reset}${route}` });
			if (opts.verbose) note(`    ${accountDetails(a, doc.routing?.strategy, now)}`);
			if (!a.supported) note("    (provider not quota-aware)");
			else if (a.error) {
				if (!opts.verbose) note("    quota error · v details · r retry");
				else for (const ln of wrapTextWithAnsi(safeQuotaError(a.error), Math.max(1, (opts.width ?? 92) - 4)))
					note(`    ${C.red}${ln}${C.reset}`);
			} else if (!a.groups?.length) note(`    ${NO_WINDOWS}`);
			else for (const g of a.groups) rows.push({ kind: "window", text: formatGroup(g, layout, now, opts.width) });
		}
	}
	const unlisted = doc.unsupportedProviders.filter(p => !byProvider.has(p));
	if (unlisted.length) note(`No quota lookup: ${unlisted.join(", ")}`);
	for (const row of rows) if (visibleWidth(row.text) > width) row.text = truncateToWidth(row.text, width, "…");
	return rows;
}

/** Integers as is, fractions with up to two decimals. */
function fmtNumber(n: number): string {
	return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

// Status icons — distinct from the ✓/✗ request counters so the user
// can tell account-level state (left) from per-request totals (right).
const ICON_OK_DOT = `${C.green}●${C.reset}`;
const ICON_WARN = `${C.yellow}⚠${C.reset}`;
const ICON_DISABLED = `${C.dim2}⊘${C.reset}`;

function accountStatus(a: UsageAccount): string {
	if (a.disabled) return ICON_DISABLED;
	if (a.unavailable || a.error || (a.status && a.status !== "active")) {
		return ICON_WARN;
	}
	return ICON_OK_DOT;
}

/** Narrowest a window label is squeezed to so the forecast stays visible. */
const MIN_LABEL_CELLS = 4;

/**
 * One window row. Widths are terminal cells, not string length, so wide
 * (e.g. CJK) labels line up; when the row would not fit `width`, the label
 * is shortened first so the pace forecast is never the part that is cut.
 */
function formatGroup(
	g: UsageGroup,
	layout: Layout,
	now: number,
	width?: number,
): string {
	const f = clamp(g.remainingFraction);
	const pct = Math.round(f * 100);
	const bar = renderBar(f, layout.bar);
	const countdown = formatCountdown(g.resetTime, now);
	const reset = countdown ? `${C.dim}↻${countdown}${C.reset}` : "";
	const pace = formatPace(g, now);
	const row = (labelCells: number) =>
		`    ${fitCells(g.label, labelCells)}  ${bar} ${formatPct(pct, f)}  ${reset}${pace}`;
	const full = row(layout.label);
	const excess = width === undefined ? 0 : visibleWidth(full) - width;
	if (excess <= 0) return full;
	return row(Math.max(MIN_LABEL_CELLS, layout.label - excess));
}

/** `s` cut (with `…`) or padded to exactly `cells` terminal cells. */
function fitCells(s: string, cells: number): string {
	if (visibleWidth(s) <= cells) return s + " ".repeat(cells - visibleWidth(s));
	let out = "";
	let used = 0;
	for (const ch of s) {
		const w = visibleWidth(ch);
		if (used + w > cells - 1) break;
		out += ch;
		used += w;
	}
	return `${out}…${" ".repeat(cells - 1 - used)}`;
}

// At exactly sustainable pace the window lasts until reset; the footer has its own policy.
function usagePaceLevel(multiplier: number) {
	return multiplier > 1 ? paceLevel(multiplier) : "ok";
}

/** No warning (including no estimate) needs no pace column at all. */
function formatPace(g: UsageGroup, now: number, showClock = true): string {
	const p = g.pace;
	const level = usagePaceLevel(p?.multiplier ?? 0);
	if (!p || level === "ok") return "";
	const clock = showClock && p.exhaustAt && formatClock(p.exhaustAt, now);
	const color = level === "error" ? C.red : C.yellow;
	return ` ${color}⚠ ${formatMultiplier(p.multiplier)}${clock ? ` · out ${clock}` : ""}${C.reset}`;
}

function renderBar(fraction: number, width: number): string {
	const f = clamp(fraction);
	const filled = Math.round(f * width);
	const color = colorForFraction(f);
	const dimColor = C.dim2;
	const full = "█".repeat(filled);
	const empty = "░".repeat(width - filled);
	return `${dimColor}[${color}${full}${dimColor}${empty}]${C.reset}`;
}

function formatPct(pct: number, fraction: number): string {
	const color = colorForFraction(fraction);
	return `${color}${String(pct).padStart(3)}%${C.reset}`;
}

function colorForFraction(f: number): string {
	if (f >= 0.4) return C.green;
	if (f >= 0.15) return C.yellow;
	return C.red;
}

function clamp(f: number): number {
	return Math.max(0, Math.min(1, f));
}
