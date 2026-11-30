// Renders /api/usage as multi-line ANSI text for the hub Usage tab.
//
// Lines are fitted before the overlay draws its frame. Progress bars
// are colored by remaining capacity: green ≥40%, yellow 15–40%, red <15%.
//
// One row per account window answers "how fast and until when":
//
//   [██████░░░░░░░░░░░░]  31%  5h Session     ↻4:40   2.1x  20%/h  out 14:20
//   [██████████████░░░░]  81%  7d Weekly      ↻2д4ч   0.4x   2%/h  lasts
//   [██████████████░░░░]  81%  7d Fable       ↻2д4ч   pace: collecting
//
// Pace comes from the bridge; without it the row says it is still collecting.
//
// Account headers carry the router's view: `prio N`, `w N` when weights
// matter, and `▶` (with the share when the tier is shared) on the accounts a
// new request goes to. Accounts are listed by priority, highest first:
//
//   ● ▶ artem@example.com  prio 100 75%  ✓12 ✗0  ◆ this session
//   ●   koza@example.com   prio 50       ✓3 ✗0

import { visibleWidth, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

import type {
	RoutingStrategy,
	UsageAccount,
	UsageDocument,
	UsageGroup,
} from "./fetch-usage.ts";
import { providerAggregates } from "./status-quota.ts";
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
	muted: "\x1b[38;5;245m",
	dim2: "\x1b[38;5;240m",
	green: "\x1b[38;5;114m",
	yellow: "\x1b[38;5;179m",
	red: "\x1b[38;5;167m",
	greenBg: "\x1b[48;5;22m",
	yellowBg: "\x1b[48;5;94m",
	redBg: "\x1b[48;5;52m",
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
	/** Include accounts with `disabled` flag in the output. */
	showDisabled?: boolean;
	collapsed?: ReadonlySet<string>;
	/** Print the raw backend error string on a second line (instead of just the short [err 401] marker). */
	verbose?: boolean;
	/** Columns available for each line; picks the wide or narrow layout. */
	width?: number;
	/** Clock for countdowns and projections (tests pass a fixed one). */
	now?: number;
}

const SESSION_MARKER = `${C.accent}◆ this session${C.reset}`;

export type UsageRow =
	| { kind: "group" | "account"; provider: string; text: string }
	| { kind: "window" | "note"; text: string };

export function renderUsage(doc: UsageDocument, opts: RenderUsageOptions = {}): UsageRow[] {
	const width = opts.width ?? Infinity;
	const rows: UsageRow[] = [];
	const layout = width < WIDE_MIN_WIDTH ? NARROW : WIDE;
	const now = opts.now ?? Date.now();
	const note = (text: string) => rows.push({ kind: "note", text: `${C.dim}${text}${C.reset}` });
	const unsupported = doc.unsupportedProviders.join(", ");
	note(`as of ${formatClock(doc.generatedAt, now) ?? "—"}${unsupported ? ` · no quota lookup: ${unsupported}` : ""}`);
	const byProvider = new Map<string, UsageAccount[]>();
	for (const a of doc.accounts) {
		const arr = byProvider.get(a.provider) ?? [];
		arr.push(a);
		byProvider.set(a.provider, arr);
	}
	for (const provider of [...byProvider.keys()].sort()) {
		const all = byProvider.get(provider)!;
		const accounts = all.filter(a => opts.showDisabled || !a.disabled)
			.sort((x, y) => (y.priority ?? 0) - (x.priority ?? 0));
		const collapsed = opts.collapsed?.has(provider);
		const { w5, w7 } = providerAggregates(doc, provider);
		const summaries: string[] = [];
		for (const [label, w] of [["5h", w5], ["7d", w7]] as const) {
			if (!w) continue;
			const reset = formatCountdown(w.group.resetTime, now);
			const m = w.group.pace?.multiplier;
			summaries.push(`${label} ${Math.round(w.fraction * 100)}%${reset ? ` ↻${reset}` : ""}${m !== undefined && m >= 1 ? ` ${formatMultiplier(m)}` : ""}`);
		}
		const off = all.length - accounts.length;
		const hidden = off ? ` · ${off} off` : "";
		const prefix = `${C.bold}${C.accent}${collapsed ? "▸" : "▾"} ${provider}${C.reset}`;
		const groupLine = (count: string) => [prefix, count, summaries.join(" · ")].filter(Boolean).join("  ");
		const counts = [`${accounts.length} account${accounts.length === 1 ? "" : "s"}${hidden}`, `${accounts.length}${hidden}`, ""];
		rows.push({ kind: "group", provider, text: counts.map(groupLine).find(s => visibleWidth(s) <= width) ?? groupLine("") });
		if (collapsed) continue;
		const tierSize = accounts.filter(a => a.routing?.active).length;
		for (const a of accounts) {
			const text = formatAccountHeader(a, {
				servesSession: doc.session?.status === "bound" && !!a.authIndex && a.authIndex === doc.session.authIndex,
				strategy: doc.routing?.strategy, anyActive: tierSize > 0, sharedTier: tierSize > 1,
				labelWidth: layout.account,
			}, width);
			rows.push({ kind: "account", provider, text });
			if (!a.supported) note("    (provider not quota-aware)");
			else if (a.error) {
				if (opts.verbose) for (const ln of wrapTextWithAnsi(a.error, Math.max(1, (opts.width ?? 92) - 4)))
					rows.push({ kind: "note", text: `    ${C.red}${ln}${C.reset}` });
			} else if (!a.groups?.length) note("    (no active quota windows)");
			else for (const g of a.groups) rows.push({ kind: "window", text: formatGroup(g, layout, now, opts.width) });
		}
	}
	for (const row of rows) if (visibleWidth(row.text) > width) row.text = truncateToWidth(row.text, width, "…");
	return rows;
}

interface HeaderContext {
	servesSession: boolean;
	strategy?: RoutingStrategy;
	/** Some account of the provider is in the active tier: reserve the `▶` column. */
	anyActive: boolean;
	/** The active tier has more than one account: show each one's share. */
	sharedTier: boolean;
	labelWidth: number;
}

function formatAccountHeader(a: UsageAccount, h: HeaderContext, width: number): string {
	const status = accountStatus(a);
	const counters = `${C.green}✓${a.success}${C.reset} ${C.red}✗${a.failed}${C.reset}`;
	const marker = h.servesSession ? `  ${SESSION_MARKER}` : "";
	const active = a.routing?.active === true;
	const tier = h.anyActive ? (active ? `${C.accent}▶${C.reset} ` : "  ") : "";
	const routing: string[] = [];
	if (a.priority !== undefined) routing.push(`prio ${fmtNumber(a.priority)}`);
	const weight = a.weight ?? 1;
	if (a.weight !== undefined && (h.strategy === "weighted-round-robin" || weight !== 1)) {
		routing.push(`w ${fmtNumber(weight)}`);
	}
	if (active && h.sharedTier) {
		routing.push(`${C.accent}${Math.round((a.routing?.share ?? 0) * 100)}%${C.reset}`);
	}
	const route = routing.length > 0 ? `  ${C.dim}${routing.join(" ")}${C.reset}` : "";
	const prefix = `  ${status} ${tier}`;
	const suffix = `${route}  ${counters}${marker}`;
	const cells = Math.max(1, Math.min(h.labelWidth, width - visibleWidth(prefix + suffix)));
	return `${prefix}${C.bold}${truncateToWidth(a.label, cells, "…")}${C.reset}${suffix}`;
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
	const reset = `${C.dim}${(countdown ? `↻${countdown}` : "").padEnd(7)}${C.reset}`;
	const pace = formatPace(g, now);
	const row = (labelCells: number) =>
		`    ${bar} ${formatPct(pct, f)}  ${fitCells(g.label, labelCells)}  ${reset} ${pace}`;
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

/**
 * Pace columns: multiplier, burn per hour, then when the window runs out —
 * or `lasts` when the pace is sustainable. Without bridge pace data the
 * window is still being sampled.
 */
function formatPace(g: UsageGroup, now: number): string {
	const p = g.pace;
	if (!p || !Number.isFinite(p.multiplier) || !Number.isFinite(p.burnPerHour)) {
		return ` ${C.dim2}pace: collecting${C.reset}`;
	}
	const level = paceLevel(p.multiplier);
	const color = { ok: C.green, warning: C.yellow, error: C.red }[level];
	const mult = `${color}${formatMultiplier(p.multiplier).padStart(5)}${C.reset}`;
	const burn = `${C.dim}${`${Math.round(Math.max(0, p.burnPerHour) * 100)}%/h`.padStart(6)}${C.reset}`;
	let outcome = "";
	if (level === "ok") outcome = `${C.green}lasts${C.reset}`;
	else {
		const clock = p.exhaustAt ? formatClock(p.exhaustAt, now) : null;
		if (clock) outcome = `${color}out ${clock}${C.reset}`;
	}
	return `${mult} ${burn}  ${outcome}`.trimEnd();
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
