// Status-line quota renderer: produces the compact segment shown in the footer.
//
// Format:  <gauge-icon> <label> <braille><pct> ↻<reset> [<pace>x]  <label> ...
// Example: 󰐧 5h ⣶69 ↻4:40  7d ⣷81 ↻2д4ч
//          󰐧 5h ⣀31 ↻4:40 2.1x  7d ⣷81 ↻2д4ч   (5h burning 2.1x too fast)
//
// The reset countdown is `h:mm` under a day and `NдNч` above. The pace
// multiplier comes from the bridge and is shown only when it is >= 1.0, i.e.
// when the window would run out before it resets: yellow below 1.5, red above.
//
// Context-aware: only the windows of the CURRENT model's provider are shown.
// Provider mapping (Pi provider → usage-API provider):
//   anthropic → claude   (5h Session / 7d Weekly)
//   openai    → codex    (5h Window / 7d Window)
//   custom    → (hidden, no quota windows)
//
// Account, first that applies:
//   1. the account the bridge bound the session to (`session.status = bound`);
//   2. the router's active tier (`routing.active`): share-weighted average of
//      remaining and of pace across its accounts with a share above 0
//      (fill-first's zero-share accounts receive nothing and never count);
//   3. old bridge: MAX remaining fraction across live accounts (not disabled,
//      not unavailable) for each 5h/7d window label.
// Single requests served by another account (`session.lastServed`) never
// change the footer; it follows the binding, and so the session's moves.
//
// Colors: green ≥70% · yellow 30–69% · red <30%

// The renderer accepts a structural theme type (anything with fg()) so it
// stays decoupled from Pi's internal Theme class.

import { visibleWidth } from "@earendil-works/pi-tui";
import type {
	UsageAccount,
	UsageDocument,
	UsageGroup,
	UsagePace,
} from "./fetch-usage.ts";
import {
	formatCountdown,
	formatMultiplier,
	paceLevel,
} from "./quota-format.ts";

/** nf-md-gauge (Nerd Font Material Design speedometer). */
const GAUGE_ICON = "\u{F0627}";

/** Braille fill chars, 8 levels (empty → full). */
const BRAILLE = ["⡀", "⠂", "⣀", "⣄", "⣤", "⣶", "⣷", "⣾"];

/**
 * Map a Pi provider name to the provider key used by the usage API.
 * Returns null for providers without quota windows (custom providers).
 */
export function providerToUsageKey(piProvider: string): string | null {
	if (piProvider === "anthropic") return "claude";
	if (piProvider === "openai") return "codex";
	return null;
}

/** Is an account "live" — usable and contributing quota? */
function isLiveAccount(a: UsageAccount): boolean {
	return (
		!a.disabled &&
		!a.unavailable &&
		a.supported &&
		Array.isArray(a.groups) &&
		a.groups.length > 0
	);
}

/** Does a group label refer to a 5-hour window? */
function is5hGroup(g: UsageGroup): boolean {
	const s = `${g.id} ${g.label ?? ""}`.toLowerCase();
	return s.includes("5h") || s.includes("five-hour") || s.includes("five hour");
}

/** Does a group label refer to a 7-day window? */
function is7dGroup(g: UsageGroup): boolean {
	const s = `${g.id} ${g.label ?? ""}`.toLowerCase();
	return s.includes("7d") || s.includes("seven-day") || s.includes("seven day");
}

/**
 * A model-scoped weekly window, e.g. `seven-day-fable`, as opposed to the
 * account-wide `seven-day`.
 */
function scopedModelName(g: UsageGroup): string | null {
	const id = g.id.toLowerCase();
	const prefix = "seven-day-";
	return id.startsWith(prefix) ? id.slice(prefix.length) || null : null;
}

/**
 * Does a scoped window belong to the model currently selected?
 *
 * Windows are named after the model family (`Fable` -> `seven-day-fable`) while
 * model ids carry a version (`claude-fable-5`), so this looks for the family
 * name as a delimited word inside the id rather than comparing the two
 * directly. Done without a regex because the scope comes from the server.
 */
function scopeMatchesModel(scope: string, modelID: string): boolean {
	const isWordChar = (c: string | undefined) =>
		c !== undefined && /[a-z0-9]/.test(c);
	const id = modelID.toLowerCase();
	for (let i = id.indexOf(scope); i !== -1; i = id.indexOf(scope, i + 1)) {
		const before = id[i - 1];
		const after = id[i + scope.length];
		if (!isWordChar(before) && !isWordChar(after)) return true;
	}
	return false;
}

interface WindowAggregate {
	fraction: number;
	/** The group the figure came from: its reset time and pace are shown. */
	group: UsageGroup;
}

/** An account's bottleneck for a period: the matching group with least left. */
function tightestGroup(
	a: UsageAccount,
	predicate: (g: UsageGroup) => boolean,
): UsageGroup | null {
	let best: UsageGroup | null = null;
	for (const g of a.groups ?? []) {
		if (predicate(g) && (!best || g.remainingFraction < best.remainingFraction))
			best = g;
	}
	return best;
}

/**
 * Aggregate a window period across live accounts.
 *
 * Semantics: within each account, take the MIN remaining among matching
 * windows (the account's bottleneck for that period). Then take the MAX across
 * accounts (the router will dispatch to the account with the most headroom).
 */
function aggregateWindow(
	accounts: UsageAccount[],
	predicate: (g: UsageGroup) => boolean,
): WindowAggregate | null {
	let chosen: UsageGroup | null = null;
	for (const a of accounts) {
		if (!isLiveAccount(a)) continue;
		const g = tightestGroup(a, predicate);
		if (g && (!chosen || g.remainingFraction > chosen.remainingFraction)) {
			chosen = g;
		}
	}
	return chosen ? { fraction: clamp(chosen.remainingFraction), group: chosen } : null;
}

/**
 * The account the bridge bound this session to, when it is one of the
 * provider's accounts and reports quota; null means "use the aggregate".
 */
export function boundAccount(
	doc: UsageDocument,
	accounts: UsageAccount[],
): UsageAccount | null {
	const s = doc.session;
	if (!s || s.status !== "bound" || !s.authIndex) return null;
	const a = accounts.find((x) => x.authIndex === s.authIndex);
	if (!a || !a.supported || !a.groups || a.groups.length === 0) return null;
	return a;
}

/**
 * The live accounts of the router's active tier that receive requests, with
 * their weights. When the bridge reports shares, only accounts with a share
 * above 0 count: under fill-first the whole top priority is active but only
 * the first account gets traffic, and the others' quota says nothing about
 * this session. The policy is chosen on the whole tier, before accounts
 * without quota data are dropped, so a lead account that reports no windows
 * never hands its place to a zero-share one. Without any positive share the
 * tier is spread evenly.
 */
function activeTier(
	accounts: UsageAccount[],
): { account: UsageAccount; weight: number }[] {
	const tier = accounts.filter((a) => a.routing?.active === true);
	const sharesKnown = tier.some((a) => (a.routing?.share ?? 0) > 0);
	return tier
		.filter((a) => isLiveAccount(a) && (!sharesKnown || (a.routing?.share ?? 0) > 0))
		.map((account) => ({
			account,
			weight: sharesKnown ? account.routing!.share! : 1,
		}));
}

/**
 * A period across the active tier: remaining and pace averaged by share over
 * the accounts that report the window. The reset countdown comes from the
 * account receiving the largest share. Every weight is positive.
 */
function tierWindow(
	tier: { account: UsageAccount; weight: number }[],
	predicate: (g: UsageGroup) => boolean,
): WindowAggregate | null {
	const parts: { g: UsageGroup; w: number }[] = [];
	for (const { account, weight } of tier) {
		const g = tightestGroup(account, predicate);
		if (g) parts.push({ g, w: weight });
	}
	if (parts.length === 0) return null;
	const sum = parts.reduce((s, p) => s + p.w, 0);
	const fraction =
		parts.reduce((s, p) => s + p.w * clamp(p.g.remainingFraction), 0) / sum;
	const lead = parts.reduce((best, p) => (p.w > best.w ? p : best));
	const paced = parts.filter((p) => p.g.pace);
	const paceSum = paced.reduce((s, p) => s + p.w, 0);
	const group: UsageGroup = { ...lead.g, remainingFraction: fraction };
	delete group.pace;
	if (paced.length > 0 && paceSum > 0) {
		const avg = (pick: (pace: UsagePace) => number) =>
			paced.reduce((s, p) => s + p.w * pick(p.g.pace!), 0) / paceSum;
		group.pace = {
			multiplier: avg((p) => p.multiplier),
			burnPerHour: avg((p) => p.burnPerHour),
			sampleMinutes: Math.min(...paced.map((p) => p.g.pace!.sampleMinutes)),
		};
	}
	return { fraction: clamp(fraction), group };
}

/** One account's figure for a period, shaped like an aggregate. */
function accountWindow(
	a: UsageAccount,
	predicate: (g: UsageGroup) => boolean,
): WindowAggregate | null {
	const g = tightestGroup(a, predicate);
	return g ? { fraction: clamp(g.remainingFraction), group: g } : null;
}

function clamp(f: number): number {
	return Math.max(0, Math.min(1, f));
}

/** Braille fill char for a given fraction (8 levels). */
function brailleFor(fraction: number): string {
	const idx = Math.min(
		BRAILLE.length - 1,
		Math.floor(fraction * BRAILLE.length),
	);
	return BRAILLE[idx]!;
}

/** Theme color name for a given remaining fraction. */
function colorForFraction(fraction: number): "success" | "warning" | "error" {
	if (fraction >= 0.7) return "success";
	if (fraction >= 0.3) return "warning";
	return "error";
}

/** Percent as integer string (0–100). */
function pct(fraction: number): number {
	return Math.round(fraction * 100);
}

/** Choose accounts once for all windows of a provider. */
function windowSelector(doc: UsageDocument, accounts: UsageAccount[]) {
	// The session's own account when the bridge knows it: the max across
	// accounts would show headroom this session cannot use. Without one, the
	// tier the router dispatches a new request to.
	const own = boundAccount(doc, accounts);
	// A known tier is used even when none of its routed accounts reports a
	// window: the max would show a zero-share account's quota instead.
	const hasTier = accounts.some((a) => a.routing?.active === true);
	const tier = own || !hasTier ? [] : activeTier(accounts);
	return (predicate: (g: UsageGroup) => boolean) => {
		if (own) return accountWindow(own, predicate);
		if (hasTier) return tierWindow(tier, predicate);
		return aggregateWindow(accounts, predicate);
	};

}

/** Account-wide periods only; imported by the Usage group header. */
export function providerAggregates(doc: UsageDocument, provider: string) {
	const windowOf = windowSelector(doc, doc.accounts.filter(a => a.provider === provider));
	return { w5: windowOf(is5hGroup), w7: windowOf(g => is7dGroup(g) && scopedModelName(g) === null) };
}

/**
 * Render the quota status segment for the current provider, or null if the
 * provider has no quota windows (segment should be hidden).
 *
 * @param doc     - usage document from /api/usage
 * @param piProvider - Pi provider name of the current model (e.g. "anthropic")
 * @param theme   - Pi theme for coloring (from ctx.ui.theme)
 * @param modelID - id of the selected model (e.g. "claude-fable-5"). When the
 *   provider reports a weekly window scoped to that model, it is shown as its
 *   own segment and excluded from the account-wide figure.
 * @param now     - clock for the reset countdown (tests pass a fixed one)
 * @param columns - terminal width at paint time; undefined keeps the full segment
 */
export function renderQuotaSegment(
	doc: UsageDocument,
	piProvider: string,
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	theme: {
		fg(color: "success" | "warning" | "error" | "dim", text: string): string;
	},
	modelID?: string,
	now: number = Date.now(),
	columns?: number,
): string | null {
	const usageKey = providerToUsageKey(piProvider);
	if (!usageKey) return null;

	const accounts = doc.accounts.filter((a) => a.provider === usageKey);
	if (accounts.length === 0) return null;

	// A weekly window scoped to the selected model, e.g. Fable. It is a sub-cap
	// on the weekly pool rather than a separate allowance, so it is shown
	// alongside the account-wide weekly figure, never instead of it.
	const scopeOf = (g: UsageGroup) => (modelID ? scopedModelName(g) : null);
	const isSelectedModelWindow = (g: UsageGroup) => {
		const scope = scopeOf(g);
		return scope !== null && scopeMatchesModel(scope, modelID as string);
	};

	const windowOf = windowSelector(doc, accounts);

	const w5 = windowOf(is5hGroup);
	// Other models' scoped windows say nothing about the model in use, and
	// including them used to drag the weekly figure down for no reason.
	const w7 = windowOf((g) => is7dGroup(g) && scopeOf(g) === null);
	const wModel = windowOf(isSelectedModelWindow);

	// Nothing to show → hide the segment entirely
	if (!w5 && !w7 && !wModel) return null;

	const windows: WindowPart[] = [];
	if (w5) windows.push(renderWindow(theme, "5h", w5, now));
	if (w7) windows.push(renderWindow(theme, "7d", w7, now));
	if (wModel) {
		const label = modelWindowLabel(accounts, modelID as string);
		windows.push(renderWindow(theme, label, wModel, now));
	}

	return fitSegment({ icon: theme.fg("dim", GAUGE_ICON), windows },
		columns === undefined ? undefined : Math.floor(columns / 2));
}

interface WindowPart {
	base: string; // label, braille and percentage, already styled
	fraction: number;
	reset?: string;
	pace?: { text: string; multiplier: number };
}

export interface SegmentParts {
	icon: string;
	windows: readonly WindowPart[];
}

/** Shed whole fields only: preserve the warning until its window is removed. */
export function fitSegment({ icon, windows }: SegmentParts, budget?: number): string | null {
	if (!windows.length) return null;
	const render = (reset: "all" | "warning" | "none", withIcon: boolean, list = windows) => {
		const labels = list.map(w => [w.base, (reset === "all" || (reset === "warning" && w.pace)) && w.reset,
			w.pace?.text].filter(Boolean).join(" "));
		return (withIcon ? `${icon} ` : "") + labels.join("  ");
	};
	for (const [reset, withIcon] of [["all", true], ["warning", true], ["none", true], ["none", false]] as const) {
		const text = render(reset, withIcon);
		if (budget === undefined || visibleWidth(text) <= budget) return text;
	}
	const urgent = windows.reduce((best, w) => {
		if (best.pace || w.pace) return (w.pace?.multiplier ?? 0) > (best.pace?.multiplier ?? 0) ? w : best;
		return w.fraction < best.fraction ? w : best;
	});
	const text = render("none", false, [urgent]);
	return visibleWidth(text) <= budget! ? text : null;
}

/** One window: `5h ⣶69 ↻4:40`, plus the multiplier when it will not last. */
function renderWindow(
	theme: {
		fg(color: "success" | "warning" | "error" | "dim", text: string): string;
	},
	label: string,
	w: WindowAggregate,
	now: number,
): WindowPart {
	const color = colorForFraction(w.fraction);
	const base = `${theme.fg("dim", label)} ${theme.fg(color, brailleFor(w.fraction))}${theme.fg(color, String(pct(w.fraction)))}`;
	const reset = formatCountdown(w.group.resetTime, now);
	const pace = paceWarning(w.group);
	return { base, fraction: w.fraction, reset: reset ? theme.fg("dim", `↻${reset}`) : undefined,
		pace: pace ? { text: theme.fg(pace.color, pace.text), multiplier: w.group.pace!.multiplier } : undefined };

}

/**
 * The multiplier, only when the window will not last at the current pace.
 * A sustainable pace, or no pace at all (old bridge, too little history),
 * adds nothing: the footer stays as short as possible when all is well.
 */
function paceWarning(
	g: UsageGroup,
): { text: string; color: "warning" | "error" } | null {
	const m = g.pace?.multiplier;
	if (typeof m !== "number") return null;
	const level = paceLevel(m);
	if (level === "ok") return null;
	return { text: formatMultiplier(m), color: level };
}

/**
 * Label for the selected model's own weekly window, taken from the group so it
 * reads the way the provider names it ("7d Fable" -> "Fable").
 */
function modelWindowLabel(accounts: UsageAccount[], modelID: string): string {
	for (const a of accounts) {
		for (const g of a.groups ?? []) {
			const scope = scopedModelName(g);
			if (scope && scopeMatchesModel(scope, modelID)) {
				const label = (g.label ?? "").replace(/^7d\s+/i, "").trim();
				return label || scope;
			}
		}
	}
	return "model";
}
