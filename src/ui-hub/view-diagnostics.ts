// Checks describe the saved connection and picker, but diagnose rules and aliases
// on the shared draft so a repair can be verified before saving it.
import { matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import { resolveConfigValue, type ProxyConfig } from "../config.ts";
import { detectConflicts } from "../conflicts.ts";
import { PLUGIN_VERSION, type Discovery } from "../fetch-models.ts";
import { globMatch, resolveSelection } from "../model-filter.ts";
import { apiCompatible } from "../apis.ts";
import { formatDuration } from "../quota-format.ts";
import { pad } from "../ui-picker/render-text.ts";
import type { Theme } from "../ui-picker/types.ts";
import { noun } from "./draft.ts";
import { heading } from "./models-rows.ts";
import { clampScroll, takeSlice } from "./shell.ts";
import type { CatalogueStatus, HubView } from "./types.ts";

import type { ModelFocus } from "./view-models.ts";

type Detail = { text: string; target: ModelFocus };
type Mark = "✓" | "⚠" | "✗" | "–" | "·";
interface Check {
	mark: Mark;
	name: string;
	summary: string;
	details: (string | Detail)[];
	tab: 1 | 2 | 4;
}
interface Deps {
	theme: Theme;
	cfg: ProxyConfig;
	saved: ProxyConfig;
	getDiscovery: () => Discovery;
	getStatus: () => CatalogueStatus;
	open: (tab: number, target?: ModelFocus) => void;
}
function endpoint(address: string) {
	try {
		const u = new URL(address);
		if (!["http:", "https:"].includes(u.protocol)) return "invalid endpoint";
		return u.origin + (u.pathname === "/v1" ? "/v1" : "/…");
	} catch {
		return "endpoint not configured";
	}
}
function selectionChecks(
	cfg: ProxyConfig,
	saved: ProxyConfig,
	d: Discovery,
	known: boolean,
	cache: boolean,
	fileConflicts: string[],
): Check[] {
	const checks: Check[] = [];
	const sel = known ? resolveSelection(cfg, d) : undefined;
	if (known) {
		const registered = resolveSelection(saved, d);
		const groups = [...registered.builtin, ...registered.custom];
		const active = groups
			.map(([provider, rows]) => ({
				provider,
				count: rows.filter((r) => r.on).length,
			}))
			.filter((g) => g.count);
		const aliases = [...registered.aliases].filter(([, r]) => r.target);
		const providers = new Set([
			...active.map((g) => g.provider),
			...aliases.map(([name]) => name.split("/")[0]),
		]);
		checks.push({
			mark: cache ? "⚠" : "✓",
			name: "In /model",
			summary: `${noun(
				active.reduce((n, g) => n + g.count, 0),
				"model",
			)} · ${noun(aliases.length, "alias")} · ${noun(providers.size, "provider")}`,
			details: [
				"Saved picker selection" +
					(cache
						? " from cached discovery."
						: "; unsaved choices do not appear in Pi."),
			],
			tab: 1,
		});
	} else
		checks.push({
			mark: "–",
			name: "In /model",
			summary: "unknown · no catalogue",
			details: [
				"Cannot verify picker registrations; the saved setup is untouched.",
			],
			tab: 4,
		});
	const rules: Detail[] = [],
		misses: Detail[] = [],
		owners: Detail[] = [];
	for (const custom of [false, true])
		for (const [name, g] of Object.entries(
			custom ? cfg.customProviders : cfg.builtinProviders,
		)) {
			const candidates = new Set(
				custom
					? d.customPool
							.filter((m) =>
								apiCompatible(cfg.customProviders[name]!.api, m.api),
							)
							.map((m) => m.id)
					: d.builtinProviders
							.filter((p) => p.name === name)
							.flatMap((p) => p.models.map((m) => m.id)),
			);
			for (const kind of ["include", "exclude"] as const)
				for (const pattern of g[kind] ?? []) {
					const n = [...candidates].filter((id) =>
						globMatch(pattern, id),
					).length;
					const line = `${name}: ${kind} ${pattern} · ${known ? n + " " + (n === 1 ? "match" : "matches") : "not checked"}`;
					(known && !n ? misses : rules).push({text: (known && !n ? "⚠ " : "") + line, target: {provider: name, block: "Rules", id: kind + pattern}});
				}
			if (custom)
				for (const r of sel?.custom.get(name) ?? [])
					if (
						r.reason === "other-group" &&
						(cfg.customProviders[name]!.models.some((m) => m.id === r.id) ||
							(g.include?.some((p: string) => globMatch(p, r.id)) &&
								!g.exclude?.some((p: string) => globMatch(p, r.id))))
					)
						owners.push({text: `${name}: ${r.id} owned by ${r.by}`, target: {provider: name, block: "model", id:r.id}});
		}
	const count = misses.length + rules.length;
	checks.push({
		name: "Rules",
		mark: !count || !known ? "–" : misses.length ? "⚠" : "✓",
		summary: !count
			? "none"
			: !known
				? `${count} · not checked`
				: `${noun(count, "rule")} · ${misses.length ? misses.length + " match nothing" : "every rule matches"}`,
		details: count
			? [...misses, ...rules]
			: ["No include or exclude rules in the draft."],
		tab: 1,
	});
	const aliases = cfg.aliases ?? [],
		unresolved: Detail[] = [],
		resolved: Detail[] = [];
	for (const a of aliases) {
		const r = sel?.aliases.get(a.name);
		const target: ModelFocus = {provider: a.provider, block: "Aliases", id: a.name};
		if (r?.target) resolved.push({text: `${a.name} → ${r.target} for new sessions`, target});
		else if (r)
			unresolved.push(
				{target, text: `${a.name} (${a.provider} · ${a.pattern}): ${r.status}${r.blockingRule ? " by − " + r.blockingRule : ""} · not in /model`},
			);
	}
	checks.push({
		name: "Aliases",
		mark: !aliases.length || !known ? "–" : unresolved.length ? "⚠" : "✓",
		summary: !aliases.length
			? "none"
			: !known
				? `${aliases.length} · not checked`
				: `${resolved.length} resolve${unresolved.length ? " · " + unresolved.length + " hidden: " + unresolved[0]!.target.id : ""}`,
		details:
			known && aliases.length
				? [...unresolved, ...resolved]
				: [
						known
							? "No local aliases. Add a name or adopt a suggestion."
							: "No catalogue to check alias targets.",
					],
		tab: 2,
	});
	const conflicts = [...owners, ...fileConflicts];
	checks.push({
		name: "Conflicts",
		mark: conflicts.length ? "⚠" : known ? "✓" : "–",
		summary: conflicts.length
			? `${conflicts.length} · ${owners[0]?.text ?? fileConflicts[0]}`
			: known
				? "none"
				: "ownership not checked",
		details: conflicts.length
			? conflicts
			: [
					known
						? "No competing owners or Pi file overrides."
						: "Ownership needs a catalogue.",
				],
		tab: 1,
	});
	return checks;
}
export function buildDiagnosticsView(deps: Deps): HubView {
	const { theme, cfg, saved } = deps;
	let cursor = 0,
		detail = 0,
		scroll = 0,
		api = false,
		usage = false;
	let fileConflicts: string[] = [];
	let displayed: Check[] | undefined;
	const onActivate = () => {
		displayed = undefined;
		fileConflicts = detectConflicts(cfg).map(
			(c) =>
				`${c.provider} · ~/.pi/${c.kind}: ${c.kind === "auth.json" ? "user credentials take priority" : "user overrides take priority"}`,
		);
		api = !!resolveConfigValue(saved.proxy.apiKey);
		usage = !!resolveConfigValue(saved.proxy.usageKey);
	};
	function checks(): Check[] {
		const d = deps.getDiscovery(),
			s = deps.getStatus(),
			known = s.kind !== "error",
			live = s.kind === "live",
			cache = s.kind === "cache",
			age = s.kind === "cache" ? formatDuration(Date.now() - s.fetchedAt) : "";
		const applies = d.source === "v1-models",
			excludes = cfg.discoveryExcludes;
		return [
			{
				name: "Proxy",
				mark: live ? "✓" : "✗",
				summary: `${endpoint(saved.proxy.endpoint)}${live && d.upstreamVersion ? " · CLIProxyAPI " + d.upstreamVersion : !live ? " · unreachable" : ""}`,
				details: [
					live
						? "Proxy answered the catalogue request."
						: s.kind === "error"
							? s.message
							: (s.message ??
								"Proxy unavailable; browsing the last matching catalogue."),
				],
				tab: 4,
			},
			{
				name: "API key",
				mark: api ? "✓" : "✗",
				summary: api ? "resolves" : "not resolved",
				details: [
					api
						? "The saved key resolves; its value is never displayed."
						: "Set an API key that resolves in Settings.",
				],
				tab: 4,
			},
			{
				name: "Usage key",
				mark: !saved.proxy.usageKey ? "–" : usage ? "✓" : "✗",
				summary: !saved.proxy.usageKey
					? "not set · legacy sidecar only"
					: usage
						? "resolves"
						: "not resolved",
				details: ["Only the legacy usage sidecar needs this optional key."],
				tab: 4,
			},
			{
				name: "Catalogue",
				mark: live ? "✓" : cache ? "⚠" : "✗",
				summary: known
					? `${live ? "live" : "cache " + age} · ${d.source} · ${noun(d.upstreamTotal, "model")}`
					: "unavailable · no matching cache",
				details: [
					known
						? [
								...d.builtinProviders.map(
									(p) => `${p.name} ${p.models.length}`,
								),
								`pool ${d.customPool.length}`,
							].join(" · ")
						: "No model list; r retries using the saved connection.",
				],
				tab: 4,
			},
			...selectionChecks(cfg, saved, d, known, cache, fileConflicts),
			{
				name: "Proxy hides",
				mark: applies && excludes.length ? "·" : "–",
				summary: excludes.join(" · ") || "none",
				details: [
					`discoveryExcludes (${known ? (applies ? "applied" : "not applied") : "not checked"}): ${excludes.join(" · ") || "none"}`,
					known && !applies
						? "Bridge discovery supplies its own list; local excludes apply only to /v1/models."
						: "Edit discoveryExcludes in config.json to change fallback discovery.",
				],
				tab: 1,
			},
			{
				name: "Extension",
				mark: "·",
				summary: `${PLUGIN_VERSION} · config ~/.pi/agent/pi-cliproxyapi/config.json`,
				details: [
					"Local configuration; saving the draft does not edit the proxy.",
				],
				tab: 4,
			},
		];
	}
	const link = (tab: 1 | 2 | 4) =>
		`${tab} opens ${{ 1: "Models", 2: "Aliases", 4: "Settings" }[tab]}`;
	return {
		id: "diagnostics",
		label: "Diag",
		onActivate,
		render(w, h) {
			const rows = (displayed = checks()),
				c = rows[cursor]!,
				room = h - 4;
			detail = Math.min(detail, c.details.length - 1);
			const selected = c.details[detail]!;
			scroll = clampScroll(cursor, cursor, scroll, room, rows.length, 0);
			const lines = rows.map((r, i) => {
				const color =
					r.mark === "✗"
						? "error"
						: r.mark === "⚠"
							? "warning"
							: r.mark === "✓"
								? "success"
								: "dim";
				return ` ${i === cursor ? theme.fg("accent", "❯") : " "} ${theme.fg(color, r.mark)} ${pad(r.name, 11)} ${r.summary}`;
			});
			return [
				heading(
					theme,
					"Checks ── ✓ fine · ⚠ needs a look · ✗ broken · – not used",
					w,
				),
				...takeSlice(lines, scroll, room),
				heading(
					theme,
					"Selected" +
						(c.details.length > 1
							? ` ── ←→ details ${detail + 1}/${c.details.length}`
							: ""),
					w,
				),
				` ${typeof selected === "string" ? selected : selected.text}`,
				` ${link(c.tab)}${typeof selected === "string" ? "" : ` · ${selected.target.block === "Aliases" ? selected.target.id : `${selected.target.provider} / ${selected.target.block}`}`} · enter goes there · r runs checks again`,
			].map((l) => pad(truncateToWidth(l, w, "…"), w));
		},
		handleInput(k) {
			const rows = displayed ?? checks();
			if (matchesKey(k, "enter")) {
				const c = rows[cursor]!, selected = c.details[detail];
				deps.open(c.tab, typeof selected === "object" ? selected.target : undefined);
			}
			else if (matchesKey(k, "down") || k === "j") {
				cursor = Math.min(rows.length - 1, cursor + 1);
				detail = 0;
			} else if (matchesKey(k, "up") || k === "k") {
				cursor = Math.max(0, cursor - 1);
				detail = 0;
			} else if (matchesKey(k, "left")) detail = Math.max(0, detail - 1);
			else if (matchesKey(k, "right"))
				detail = Math.min(rows[cursor]!.details.length - 1, detail + 1);
			else return false;
			return true;
		},
		hints: () => [
			{ key: "enter", label: "open tab", priority: 0 },
			{ key: "←→", label: "details", priority: 1 },
			{ key: "r", label: "re-check", priority: 2 },
		],
		help: () => ({
			keys: ["↑↓ check", "←→ details", "enter open fixing tab", "r re-check"],
			legend: "✓ fine · ⚠ needs a look · ✗ broken · – not used",
		}),
	};
}
