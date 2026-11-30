// /cliproxy hub — one overlay with Models / Usage / Diagnostics tabs and a
// shared action bar. Replaces the old per-command overlays (-refresh, -usage,
// -doctor) with global keys inside a single surface.
//
//   global keys: [ ] / 1 2 3 switch tab \u00b7 r refresh \u00b7 e setup \u00b7 s save \u00b7 q close
//   per-view keys: see each view's hints()

import type {
	ExtensionAPI,
	ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import {
	type Component,
	getKeybindings,
	matchesKey,
	truncateToWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

import { applyAll } from "../apply.ts";
import type { ProxyConfig } from "../config.ts";
import { loadConfig, resolveConfigValue, saveConfig } from "../config.ts";
import type { Discovery } from "../fetch-models.ts";
import { fetchDiscovery } from "../fetch-models.ts";
import { formatDuration } from "../quota-format.ts";
import { resolveSelection } from "../model-filter.ts";
import { frame } from "../ui-frame.ts";
import type { OverlayTui, Theme } from "../ui-picker/types.ts";
import { runSetup } from "../ui-setup.ts";
import {
	fitFooter,
	GLOBAL_KEYS,
	ruleLine,
	stateLine,
	statusHeader,
	tabBar,
	takeSlice,
} from "./shell.ts";
import {
	type CatalogueStatus,
	type HubView,
	unavailableCatalogue,
} from "./types.ts";
import { buildDiagnosticsView } from "./view-diagnostics.ts";
import { buildModelsView, type ModelsView } from "./view-models.ts";
import { buildUsageView, type UsageView } from "./view-usage.ts";

export interface HubDeps {
	pi: ExtensionAPI;
	ctx: ExtensionCommandContext;
	tui: OverlayTui;
	theme: Theme;
	cfg: ProxyConfig; // mutable draft owned by the hub
	discovery: Discovery;
	catalogueStatus?: CatalogueStatus;
	done: () => void;
}

export function buildHub(
	deps: HubDeps,
): Component & { handleInput(data: string): void } {
	const { pi, ctx, tui, theme, cfg, done } = deps;
	let discovery = deps.discovery;
	let catalogueStatus: CatalogueStatus = deps.catalogueStatus ?? {
		kind: "live",
	};
	let refreshError = "";
	let dirty = false; // unsaved config changes
	let confirmingClose = false;
	let showingHelp = false;
	let helpOffset = 0; // first reference line shown; ↑↓ PgUp PgDn scroll it
	let helpOverflows = false;
	let helpHeight = 1;
	let tooNarrow = false;
	let flash = ""; // transient status message (save/refresh/setup feedback)

	const models: ModelsView = buildModelsView({
		tui,
		theme,
		ctx,
		cfg,
		getDiscovery: () => discovery,
		onChange: () => {
			dirty = true;
			flash = "";
		},
		onNotice: (message) => {
			flash = theme.fg("warning", message);
		},
	});
	// The session and model let the bridge mark the account serving this session.
	const usage: UsageView = buildUsageView({
		tui,
		theme,
		cfg,
		provider: () => ctx.model?.provider,
		session: () => {
			const id = ctx.sessionManager.getSessionId();
			return id ? { id, model: ctx.model?.id } : undefined;
		},
	});
	const diagnostics: HubView = buildDiagnosticsView({
		theme,
		cfg,
		getDiscovery: () => discovery,
	});
	const views: HubView[] = [models, usage, diagnostics];
	let activeIdx = 0;
	const active = (): HubView => views[activeIdx]!;

	const switchTab = (idx: number): void => {
		if (idx < 0 || idx >= views.length || idx === activeIdx) return;
		activeIdx = idx;
		active().onActivate?.();
		tui.requestRender();
	};

	const save = (): void => {
		flash = theme.fg("dim", "saving\u2026");
		saveConfig(cfg);
		tui.requestRender();
		if (catalogueStatus.kind === "error") {
			dirty = false;
			flash = theme.fg("warning", "✓ saved · no catalogue to apply");
			return;
		}
		void applyAll(
			pi,
			cfg,
			discovery,
			catalogueStatus.kind === "cache"
				? { fetchedAt: catalogueStatus.fetchedAt }
				: { live: true },
		)
			.then((rep) => {
				dirty = false;
				flash = theme.fg(
					"success",
					`\u2713 settings saved \u00b7 ${rep.registered.length} registered, ${rep.skipped.length} skipped`,
				);
				tui.requestRender();
			})
			.catch((e: unknown) => {
				flash = theme.fg("error", `save failed: ${(e as Error).message}`);
				tui.requestRender();
			});
	};

	const refresh = async (): Promise<void> => {
		usage.reload(); // Usage retry does not depend on catalogue availability.
		refreshError = "";
		flash = theme.fg("dim", "refreshing\u2026");
		tui.requestRender();
		try {
			const endpoint = cfg.proxy.endpoint;
			const key = resolveConfigValue(cfg.proxy.apiKey);
			discovery = await fetchDiscovery(cfg, key);
			catalogueStatus = { kind: "live" };
			models.rebuild();
			// The preview uses the fresh catalogue with the draft, but only the
			// config saved NOW is registered: nothing in an unsaved draft goes
			// live, and a save made elsewhere since the hub opened is not undone.
			// A catalogue fetched for other proxy settings than the saved ones
			// is not applied at all.
			const saved = loadConfig();
			if (
				saved.proxy.endpoint !== endpoint ||
				resolveConfigValue(saved.proxy.apiKey) !== key
			) {
				flash = theme.fg(
					"warning",
					"\u2713 refreshed \u00b7 not applied: saved proxy settings changed",
				);
			} else {
				const rep = await applyAll(pi, saved, discovery, { live: true });
				flash = theme.fg(
					"success",
					`\u2713 refreshed \u00b7 ${rep.registered.length} providers (${discovery.source})`,
				);
			}
		} catch (e) {
			refreshError = `refresh failed: ${(e as Error).message}`;
			flash = theme.fg("error", refreshError);
		}
		tui.requestRender();
	};

	const setup = async (): Promise<void> => {
		const ok = await runSetup(ctx, true);
		if (!ok) {
			tui.requestRender();
			return;
		}
		// Pull fresh credentials but keep the user's in-hub model edits.
		const reloaded = loadConfig();
		cfg.proxy = { ...cfg.proxy, ...reloaded.proxy };
		// Never retain the previous credential’s catalogue if this refresh fails.
		discovery = unavailableCatalogue();
		catalogueStatus = {
			kind: "error",
			message: "new credentials need discovery",
		};
		models.rebuild();
		await refresh();
	};

	// ----- chrome ------------------------------------------------------------
	const statusParts = () => {
		const ep = cfg.proxy.endpoint || "(unset)";

		const keyOk = Boolean(resolveConfigValue(cfg.proxy.apiKey));
		let provCount = 0;
		let modelCount = 0;
		const selection = resolveSelection(cfg, discovery);
		for (const rows of [
			...selection.builtin.values(),
			...selection.custom.values(),
		]) {
			const count = rows.filter((row) => row.on).length;
			if (count) provCount++;
			modelCount += count;
		}
		const state = confirmingClose
			? theme.fg("warning", "● unsaved changes · s save · q discard")
			: flash
				? dirty
					? `${theme.fg("warning", "● unsaved")}${theme.fg("dim", " · ")}${flash}`
					: flash
				: dirty
					? theme.fg("warning", "● unsaved")
					: theme.fg("dim", "\u2713 saved");
		const notice =
			catalogueStatus.kind === "cache"
				? ` · cache ${formatDuration(Date.now() - catalogueStatus.fetchedAt)}`
				: catalogueStatus.kind === "error" && !flash
					? " · discovery failed"
					: "";
		return {
			state: state + notice,
			counts: `${provCount} providers · ${modelCount} models`,
			endpoint: ep,
			key: `key ${keyOk ? theme.fg("success", "✓") : theme.fg("error", "✗")}`,
		};
	};

	const render = (width: number): string[] => {
		tooNarrow = width < 60;
		if (tooNarrow)
			return [
				truncateToWidth(
					confirmingClose
						? "Need 60 columns · unsaved · s save · q discard"
						: "Need 60 columns · q close",
					width,
					"",
				),
			];
		const totalRows = tui.rows ?? tui.terminal?.rows ?? 40;
		// frame() adds a top + bottom border, so the lines we hand it must total
		// `frameTotal - 2`. Keep frameTotal within the overlay's 94% budget
		// (proven range 16\u201338) so the box never overflows and gets clipped
		// \u2014 clipping is what made the top unreachable and shifted the window.
		const frameTotal = Math.max(16, Math.min(totalRows - 6, 38));
		const bodyRows = frameTotal - 2;
		const inner = width - 2;
		const viewBodyH = Math.max(6, bodyRows - 3); // minus status + tab + rule

		const lines: string[] = [];
		lines.push(statusHeader(theme, statusParts(), inner));
		lines.push(
			tabBar(
				theme,
				views.map((v) => ({ id: v.id, label: v.label })),
				activeIdx,
				inner,
			),
		);
		lines.push(ruleLine(theme, inner));
		if (showingHelp) {
			const help = active().help();
			const referenceLines = (returns: string) =>
				[
					`${active().label} keys · ${returns}`,
					help.keys.join(" · "),
					`Global: ${GLOBAL_KEYS.map((g) => `${g.keys.join("/")} ${g.action}`).join(" · ")}`,
					`Markers: ${help.legend}`,
				].flatMap((g) => wrapTextWithAnsi(g, inner));
			// A short or narrow terminal cannot show the whole reference: let it
			// scroll rather than hide the end of the legend. The arrows then
			// scroll, so the first line no longer promises that any key returns.
			let all = referenceLines("any key returns");
			if (all.length > viewBodyH) all = referenceLines("↑↓ scroll · any other key returns");
			helpOverflows = all.length > viewBodyH;
			helpHeight = viewBodyH;
			helpOffset = Math.max(0, Math.min(helpOffset, all.length - viewBodyH));
			lines.push(...takeSlice(all, helpOffset, viewBodyH));
		} else if (active() === models && catalogueStatus.kind === "error") {
			const message = refreshError || catalogueStatus.message;
			lines.push(
				...takeSlice(
					[stateLine(theme, "error", message, inner, "r retry")],
					0,
					viewBodyH,
				),
			);
		} else if (active() === models && refreshError) {
			lines.push(
				stateLine(theme, "error", refreshError, inner, "r retry"),
				...models.render(inner, viewBodyH - 1),
			);
		} else lines.push(...active().render(inner, viewBodyH));

		return frame(theme, {
			width,
			title: " /cliproxy ",
			lines,
			footer: showingHelp
				? {
						hint: helpOverflows
							? " ↑↓ PgUp PgDn scroll · any other key returns "
							: " any key returns ",
					}
				: fitFooter(
						width,
						active() === models && catalogueStatus.kind === "error"
							? []
							: active().hints(),
						dirty,
						active().inputActive?.() ?? false,
					),
		});
	};

	// ----- input -------------------------------------------------------------
	const isClose = (data: string) =>
		matchesKey(data, "q") ||
		matchesKey(data, "escape") ||
		getKeybindings().matches(data, "tui.select.cancel");
	const globalInput = (data: string): boolean | Promise<boolean> => {
		if (isClose(data)) {
			if (dirty && !confirmingClose) confirmingClose = true;
			else done();
			return true;
		}
		if (matchesKey(data, "?")) {
			showingHelp = true;
			helpOffset = 0;
			return true;
		}
		if (matchesKey(data, "]") || matchesKey(data, "tab")) {
			switchTab((activeIdx + 1) % views.length);
			return true;
		}
		if (matchesKey(data, "[") || matchesKey(data, "shift+tab")) {
			switchTab((activeIdx - 1 + views.length) % views.length);
			return true;
		}
		if (matchesKey(data, "1")) {
			switchTab(0);
			return true;
		}
		if (matchesKey(data, "2")) {
			switchTab(1);
			return true;
		}
		if (matchesKey(data, "3")) {
			switchTab(2);
			return true;
		}
		if (matchesKey(data, "r")) return refresh().then(() => true);
		if (matchesKey(data, "e")) return setup().then(() => true);
		if (matchesKey(data, "s")) {
			save();
			return true;
		}
		return false;
	};

	return {
		render,
		invalidate(): void {
			/* stateless */
		},
		handleInput(data: string): void {
			if (tooNarrow) {
				if (isClose(data)) globalInput(data);
				else {
					if (confirmingClose && matchesKey(data, "s")) save();
					confirmingClose = false;
				}
				tui.requestRender();
				return;
			}
			if (showingHelp) {
				const step = matchesKey(data, "up")
					? -1
					: matchesKey(data, "down")
						? 1
						: matchesKey(data, "pageUp")
							? -helpHeight
							: matchesKey(data, "pageDown")
								? helpHeight
								: 0;
				if (step !== 0 && helpOverflows) helpOffset = Math.max(0, helpOffset + step);
				else showingHelp = false;
				tui.requestRender();
				return;
			}
			if (!isClose(data)) confirmingClose = false;
			const modelsUnavailable =
				active() === models && catalogueStatus.kind === "error";
			const handled = !modelsUnavailable && active().handleInput(data);
			if (handled instanceof Promise) {
				void handled.then((h) => {
					if (h) tui.requestRender();
				});
				return;
			}
			if (handled) {
				tui.requestRender();
				return;
			}
			const g = globalInput(data);
			if (g instanceof Promise) {
				void g.then((h) => {
					if (h) tui.requestRender();
				});
			} else if (g) {
				tui.requestRender();
			}
		},
	};
}
