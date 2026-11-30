import type {
	ExtensionAPI,
	ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import {
	type Component,
	getKeybindings,
	matchesKey,
	truncateToWidth,
} from "@earendil-works/pi-tui";

import { applyAll } from "../apply.ts";
import type { ProxyConfig } from "../config.ts";
import { loadConfig, resolveConfigValue, saveConfig } from "../config.ts";
import type { Discovery } from "../fetch-models.ts";
import { fetchDiscovery } from "../fetch-models.ts";
import { formatDuration } from "../quota-format.ts";
import { changes, noun, pickerCounts, signed } from "./draft.ts";
import { closeHint, closeModal, helpBody } from "./chrome.ts";
import { frame } from "../ui-frame.ts";
import type { OverlayTui, Theme } from "../ui-picker/types.ts";

import { fitFooter, stateLine, tabBar, takeSlice } from "./shell.ts";
import { type CatalogueStatus, type HubView } from "./types.ts";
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
	let saved = structuredClone(cfg);
	let saving = false;
	let confirmingClose = false;
	let showingHelp = false;

	let tooNarrow = false;
	let flash = ""; // transient status message (save/refresh/setup feedback)

	const models: ModelsView = buildModelsView({
		tui,
		theme,
		ctx,
		cfg,
		getDiscovery: () => discovery,
		onChange: () => {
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
	const placeholder = (label: string): HubView => ({
		id: label.toLowerCase(),
		label,
		render: (_w, h) => takeSlice([` ${label}`], 0, h),
		handleInput: () => false,
		hints: () => [],
		help: () => ({ keys: [], legend: "" }),
	});
	diagnostics.label = "Diag";
	const views: HubView[] = [
		models,
		placeholder("Aliases"),
		usage,
		placeholder("Settings"),
		diagnostics,
	];
	let activeIdx = 0;
	const active = (): HubView => views[activeIdx]!;

	const switchTab = (idx: number): void => {
		if (idx < 0 || idx >= views.length || idx === activeIdx) return;
		activeIdx = idx;
		active().onActivate?.();
		tui.requestRender();
	};

	const save = async (close = false): Promise<void> => {
		if (saving) return;
		saving = true;
		const before = pickerCounts(saved, discovery);
		try {
			const next = structuredClone(cfg);
			saveConfig(next);
			if (catalogueStatus.kind === "error") {
				flash = "saved to disk · not applied: r retry";
				confirmingClose = false;
				return;
			}
			const report = await applyAll(
				pi,
				next,
				discovery,
				catalogueStatus.kind === "cache"
					? { fetchedAt: catalogueStatus.fetchedAt }
					: { live: true },
			);
			const actual = { models: 0, aliases: 0 };
			for (const p of report.registered) {
				const alias =
					p.api.startsWith("pi-cliproxyapi-picker:") ||
					(next.aliases === undefined &&
						p.provider === "latest" &&
						!next.customProviders.latest);
				actual[alias ? "aliases" : "models"] += p.modelCount;
			}
			saved = next;
			flash = `✓ saved · /model: ${noun(actual.models, "model")} (${signed(actual.models - before.models)}) · ${noun(actual.aliases, "alias")} (${signed(actual.aliases - before.aliases)})`;
			confirmingClose = false;
			if (close) done();
		} catch {
			confirmingClose = false;
			flash = "Save or apply failed · check settings and retry";
		} finally {
			saving = false;
			tui.requestRender();
		}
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

	const labels = views.map(({ id, label }) => ({ id, label }));
	const render = (width: number): string[] => {
		tooNarrow = width < 60;
		if (tooNarrow)
			return [
				truncateToWidth(
					confirmingClose
						? "Need 60 columns · s save · d discard · esc edit"
						: "Need 60 columns · q close",
					width,
					"",
				),
			];
		const h =
			Math.max(16, Math.min((tui.rows ?? tui.terminal?.rows ?? 40) - 6, 38)) -
			4;
		const w = width - 2,
			diff = changes(saved, cfg),
			dirty = diff.length > 0;
		const current = pickerCounts(saved, discovery),
			projected = dirty ? pickerCounts(cfg, discovery) : current;
		const delta = (key: "models" | "aliases", label: string) =>
			signed(projected[key] - current[key]).replace(/\d+$/, (n) =>
				noun(Number(n), label),
			);
		const summary =
			catalogueStatus.kind === "error"
				? "/model: unavailable"
				: dirty
					? `on save: ${delta("models", "model")} ${delta("aliases", "alias")}`
					: current.models || current.aliases
						? `/model: ${noun(current.models, "model")} · ${noun(current.aliases, "alias")}`
						: "/model: nothing yet";
		const notice =
			catalogueStatus.kind === "cache"
				? `cache ${formatDuration(Date.now() - catalogueStatus.fetchedAt)}`
				: catalogueStatus.kind === "error"
					? "discovery failed · r retry"
					: "";
		const state =
			[dirty ? `● ${diff.length} unsaved · s save` : "", flash, notice]
				.filter(Boolean)
				.join(" · ") || "✓ saved";
		const unavailable =
			(activeIdx === 0 || activeIdx === 1) && catalogueStatus.kind === "error";
		let body = showingHelp
			? helpBody(active().label, w, h)
			: unavailable && catalogueStatus.kind === "error"
				? takeSlice(
						[
							stateLine(
								theme,
								"error",
								refreshError || catalogueStatus.message,
								w,
								"r retry",
							),
						],
						0,
						h,
					)
				: active().render(w, h);
		if (confirmingClose) body = closeModal(body, diff, w);
		return frame(theme, {
			width,
			title: " /cliproxy ",
			status: state.replace(/[\r\n\t]/g, " "),
			dividerAfter: 0,
			lines: [tabBar(theme, labels, activeIdx, w, summary), ...body],
			footer: confirmingClose
				? { hint: ` ${closeHint} ` }
				: showingHelp
					? { hint: " any key returns " }
					: fitFooter(
							width,
							unavailable ? [] : active().hints(),
							dirty,
							active().inputActive?.() ?? false,
						),
		});
	};
	const isClose = (k: string) =>
		matchesKey(k, "q") ||
		matchesKey(k, "escape") ||
		getKeybindings().matches(k, "tui.select.cancel");
	const dispatch = (k: string) => {
		if (saving) return;
		if (confirmingClose) {
			if (matchesKey(k, "d")) done();
			else if (matchesKey(k, "escape")) confirmingClose = false;
			else if (matchesKey(k, "s")) void save(true);
			return;
		}
		if (showingHelp) {
			showingHelp = false;
			return;
		}
		if (!tooNarrow && active().inputActive?.()) return active().handleInput(k);
		if (isClose(k)) {
			if (changes(saved, cfg).length) confirmingClose = true;
			else done();
			return;
		}
		if (tooNarrow) return;
		if (matchesKey(k, "?")) showingHelp = true;
		else if (matchesKey(k, "tab")) switchTab((activeIdx + 1) % 5);
		else if (matchesKey(k, "shift+tab")) switchTab((activeIdx + 4) % 5);
		else if (/^[1-5]$/.test(k)) switchTab(Number(k) - 1);
		else if (matchesKey(k, "s")) void save();
		else if (matchesKey(k, "r")) void refresh();
		else if (!(catalogueStatus.kind === "error" && activeIdx < 2))
			return active().handleInput(k);
	};
	return {
		render,
		invalidate() {},
		handleInput(k) {
			const result = dispatch(k);
			if (result instanceof Promise)
				void result.then(() => tui.requestRender());
			else tui.requestRender();
		},
	};
}
