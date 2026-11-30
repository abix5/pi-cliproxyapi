// Diagnostics view — connectivity, key resolution, and discovery shape.
// Built synchronously from the config + the discovery already fetched by the
// hub, plus a read-only conflict scan.

import { matchesKey, wrapTextWithAnsi } from "@earendil-works/pi-tui";

import type { ModelFilterConfig, ProxyConfig } from "../config.ts";
import { resolveConfigValue } from "../config.ts";
import { detectConflicts } from "../conflicts.ts";
import type { Discovery } from "../fetch-models.ts";
import { PLUGIN_USER_AGENT } from "../fetch-models.ts";
import {
	globMatch,
	resolveSelection,
	type SelectionRow,
} from "../model-filter.ts";
import { apiCompatible } from "../ui-picker/mutate.ts";
import { pad } from "../ui-picker/render-text.ts";
import type { Theme } from "../ui-picker/types.ts";
import { clampOffset, stateLine, takeSlice } from "./shell.ts";
import type { HubView } from "./types.ts";

export interface DiagnosticsViewDeps {
	theme: Theme;
	cfg: ProxyConfig;
	getDiscovery: () => Discovery;
}

export function buildDiagnosticsView(deps: DiagnosticsViewDeps): HubView {
	const { theme, cfg } = deps;
	let offset = 0;
	let total = 0;

	const buildLines = (): string[] => {
		const d = deps.getDiscovery();
		const ok = (s: string) => theme.fg("success", s);
		const bad = (s: string) => theme.fg("error", s);
		const dim = (s: string) => theme.fg("dim", s);
		const lines: string[] = [];

		lines.push(
			`${dim("endpoint")}      ${cfg.proxy.endpoint || bad("(unset)")}`,
		);
		lines.push(
			`${dim("apiKey")}        ${resolveConfigValue(cfg.proxy.apiKey) ? ok("resolves") : bad("empty after resolution")}`,
		);
		lines.push(
			`${dim("usageKey")}      ${
				cfg.proxy.usageKey
					? resolveConfigValue(cfg.proxy.usageKey)
						? ok("resolves")
						: bad("set but empty")
					: dim("not configured")
			}`,
		);
		lines.push(`${dim("user-agent")}    ${PLUGIN_USER_AGENT}`);
		lines.push("");
		lines.push(`${dim("discovery")}     source=${d.source}`);
		lines.push(
			`${dim("upstream")}      v=${d.upstreamVersion ?? "(unknown)"} \u00b7 ${d.upstreamTotal} ids`,
		);
		const builtins =
			d.builtinProviders
				.map((p) => `${p.name}=${p.models.length}`)
				.join(", ") || dim("(none)");
		lines.push(`${dim("built-in")}      ${builtins}`);
		lines.push(`${dim("custom pool")}   ${d.customPool.length} models`);

		const conflicts = detectConflicts(cfg);
		lines.push("");
		if (conflicts.length === 0) {
			lines.push(stateLine(theme, "empty", "conflicts     none", 30));
		} else {
			lines.push(`${dim("conflicts")}`);
			for (const c of conflicts)
				lines.push(`  ${theme.fg("warning", `[${c.kind}]`)} ${c.detail}`);
		}
		const selection = resolveSelection(cfg, d);
		const patterns: string[] = [];
		const report = (
			name: string,
			filter: ModelFilterConfig,
			candidates: SelectionRow[],
		) => {
			if (!filter.include?.length && !filter.exclude?.length) return;
			patterns.push(`  ${name}`);
			for (const kind of ["include", "exclude"] as const) {
				for (const pattern of filter[kind] ?? []) {
					const n = candidates.filter((row) =>
						globMatch(pattern, row.id),
					).length;
					const text = `${kind} ${pattern} · ${n} ${n === 1 ? "match" : "matches"}`;
					patterns.push(n ? `    ${text}` : theme.fg("warning", `  ⚠ ${text}`));
				}
			}
			for (const row of candidates) {
				if (
					row.reason === "other-group" &&
					filter.include?.some((p) => globMatch(p, row.id)) &&
					!filter.exclude?.some((p) => globMatch(p, row.id))
				) {
					patterns.push(`    ${name}: ${row.id} owned by ${row.by}`);
				}
			}
		};
		for (const [name, rows] of selection.builtin) {
			const candidates = new Set(
				d.builtinProviders
					.filter((p) => p.name === name)
					.flatMap((p) => p.models.map((m) => m.id)),
			);
			report(
				name,
				cfg.builtinProviders[name]!,
				rows.filter((row) => candidates.has(row.id)),
			);
		}
		for (const [name, rows] of selection.custom) {
			const group = cfg.customProviders[name]!;
			const candidates = new Set(
				d.customPool
					.filter((m) => apiCompatible(group.api, m.api))
					.map((m) => m.id),
			);
			report(
				name,
				group,
				rows.filter((row) => candidates.has(row.id)),
			);
		}
		lines.push(
			...(patterns.length
				? [dim("patterns"), ...patterns]
				: [stateLine(theme, "empty", "patterns      none", 30)]),
		);
		const applied = d.source === "v1-models" ? "applied" : "not applied";
		lines.push(
			dim(`discoveryExcludes (${applied})`),
			...(cfg.discoveryExcludes.length
				? cfg.discoveryExcludes.map((p) => `  ${p}`)
				: [dim("  none")]),
		);
		return lines;
	};

	const render = (width: number, height: number): string[] => {
		const body = buildLines().flatMap((line) =>
			wrapTextWithAnsi(line, width - 1),
		);
		total = body.length;
		offset = clampOffset(offset, height, body.length);
		return takeSlice(body, offset, height).map((ln) => pad(` ${ln}`, width));
	};

	const handleInput = (data: string): boolean => {
		if (matchesKey(data, "up") || matchesKey(data, "k")) {
			offset = Math.max(0, offset - 1);
			return true;
		}
		if (matchesKey(data, "down") || matchesKey(data, "j")) {
			offset = Math.min(Math.max(0, total - 1), offset + 1);
			return true;
		}
		if (matchesKey(data, "pageUp") || matchesKey(data, "b")) {
			offset = Math.max(0, offset - 10);
			return true;
		}
		if (matchesKey(data, "pageDown") || matchesKey(data, "f")) {
			offset = Math.min(Math.max(0, total - 1), offset + 10);
			return true;
		}
		return false;
	};

	return {
		id: "diagnostics",
		label: "Diagnostics",
		render,
		handleInput,
		hints: () => [{ key: "↑↓", label: "scroll", priority: 0 }],
		help: () => ({
			keys: ["↑↓/k/j scroll", "PgUp/PgDn/b/f page"],
			legend: "⚠ no matches · [kind] configuration conflict",
		}),
	};
}
