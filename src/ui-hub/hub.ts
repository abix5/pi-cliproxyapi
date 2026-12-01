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

import { historyDirectory, hydrateBindings } from "../alias-history.ts";
import { applyAll } from "../apply.ts";
import type { ProxyConfig } from "../config.ts";
import { handOnCount, loadConfig, resolveConfigValue, saveConfig } from "../config.ts";
import type { Discovery } from "../fetch-models.ts";
import { fetchDiscovery } from "../fetch-models.ts";
import { formatDuration } from "../quota-format.ts";
import { changes, noun, pickerCounts, signed } from "./draft.ts";
import { closeKeys, closeModal, helpBody } from "./chrome.ts";
import { frame } from "../ui-frame.ts";
import type { OverlayTui, Theme } from "../ui-picker/types.ts";

import { keyBar, stateLine, tabBar, takeSlice, type KeyHint } from "./shell.ts";
import {
	catalogueFailure,
	unavailableCatalogue,
	type CatalogueStatus,
	type HubView,
} from "./types.ts";
import { buildDiagnosticsView } from "./view-diagnostics.ts";
import { buildModelsView, type ModelsView } from "./view-models.ts";
import { buildAliasesView } from "./view-aliases.ts";
import { buildUsageView, type UsageView } from "./view-usage.ts";

import { settingsError, settingsView } from "./view-settings.ts";
import {
	discoveryNamespace,
	readDiscoveryCache,
	writeDiscoveryCache,
} from "../cache.ts";

export interface HubOptions {
	settings?: boolean;
	firstRun?: boolean;
	onSaved?: (minutes: number) => void;
}
export interface HubDeps extends HubOptions {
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
	let lastLiveAt = Date.now();
	const saved = structuredClone(cfg);
	let firstRun = deps.firstRun ?? false;
	let generation = 0;
	let catalogueKey = resolveConfigValue(saved.proxy.apiKey),
		catalogueEndpoint = saved.proxy.endpoint,
		cataloguePrefix = saved.proxy.providerPrefix;
	const usageConfig = structuredClone(saved);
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
		isClean:()=>changes(saved,cfg).length===0,
		onChange: () => {
			flash = "";
		},
		onNotice: (message) => {
			flash = theme.fg("warning", message);
		},
	});
	const aliasesView = buildAliasesView({
		theme,
		cfg,
		getDiscovery: () => discovery,
		onChange: () => {
			flash = "";
		},
	});
	// The session and model let the bridge mark the account serving this session.
	const usage: UsageView = buildUsageView({
		tui,
		theme,
		cfg: usageConfig,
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
		saved,
		getStatus: () => catalogueStatus,
		open: (tab, target) => {
			switchTab(tab - 1);
			if (target?.block === "Aliases") aliasesView.focus(target.id);
			else if (target) models.focusItem(target);
		},
	});
	const settings = settingsView(
		cfg,
		() => firstRun,
		() => {
			flash = "";
			tui.requestRender();
		},
		theme,
	);
	const finish = () => {
		generation++;
		settings.invalidateTest();
		done();
	};
	const views: HubView[] = [models, aliasesView, usage, settings, diagnostics];
	const SETTINGS = 3, DIAG = 4;
	let activeIdx = deps.settings || firstRun ? SETTINGS : 0;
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
		let persisted = false;
		try {
			const next = structuredClone(cfg);
			const key = resolveConfigValue(next.proxy.apiKey);
			const invalid = settingsError(next, key);
			if (invalid) {
				flash = invalid;
				confirmingClose = false;
				activeIdx = SETTINGS;
				return;
			}
			++generation;
			settings.invalidateTest();
			const identityChanged =
				next.proxy.endpoint !== catalogueEndpoint ||
				key !== catalogueKey ||
				next.proxy.providerPrefix !== cataloguePrefix;
			if (identityChanged || catalogueStatus.kind === "error") {
				const atStart = loadConfig().proxy;
				const fresh = await fetchDiscovery(next, key, false);
				const now = loadConfig().proxy;
				if (
					now.endpoint !== atStart.endpoint ||
					now.apiKey !== atStart.apiKey ||
					now.providerPrefix !== atStart.providerPrefix ||
					resolveConfigValue(next.proxy.apiKey) !== key
				) {
					flash = "Connection changed during discovery · reopen Settings";
					confirmingClose = false;
					return;
				}
				saveConfig(next);
				catalogueEndpoint = next.proxy.endpoint;
				cataloguePrefix = next.proxy.providerPrefix;
				catalogueKey = key;
				discovery = fresh;
				catalogueStatus = { kind: "live" };
				lastLiveAt = Date.now();
				refreshError = "";
				writeDiscoveryCache(discoveryNamespace(next, key), fresh);
				models.rebuild();
			} else saveConfig(next);
			persisted = true;
			if (next.aliases === undefined) next.aliases = loadConfig().aliases;
			Object.assign(saved, structuredClone(next));
			if (activeIdx === DIAG) diagnostics.onActivate?.();
			firstRun = false;
			Object.assign(usageConfig, structuredClone(next));
			usage.reload();
			deps.onSaved?.(next.refreshIntervalMinutes);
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
			saved.aliases = structuredClone(next.aliases);
			cfg.aliases = next.aliases;
			models.rebuild();
			flash = `✓ saved · /model: ${noun(actual.models, "model")} (${signed(actual.models - before.models)}) · ${noun(actual.aliases, "alias")} (${signed(actual.aliases - before.aliases)})`;
			confirmingClose = false;
			if (close) finish();
		} catch {
			confirmingClose = false;
			flash = persisted
				? "Apply failed · config written · s retry"
				: "Not saved · check settings and retry";
		} finally {
			saving = false;
			tui.requestRender();
		}
	};
	const refresh = async (): Promise<void> => {
		const request = ++generation;
		if (activeIdx === DIAG) diagnostics.onActivate?.();
		const cfgAtFetch = loadConfig();
		// Usage can retry through the legacy sidecar with no discovery API key.
		Object.assign(usageConfig, cfgAtFetch);
		usage.reload();
		const key = resolveConfigValue(cfgAtFetch.proxy.apiKey);
		if (!key || !cfgAtFetch.proxy.endpoint) {
			catalogueStatus = {
				kind: "error",
				message: "Configure and save the connection first",
			};
			discovery = unavailableCatalogue();
			models.rebuild();
			refreshError = "";
			flash = "Configure and save the connection first";
			return;
		}
		refreshError = "";
		flash = "refreshing…";
		let answered = false;
		tui.requestRender();
		try {
			const fresh = await fetchDiscovery(cfgAtFetch, key, false);
			answered = true;
			if (request !== generation) return;
			const current = loadConfig();
			if (
				current.proxy.endpoint !== cfgAtFetch.proxy.endpoint ||
				current.proxy.providerPrefix !== cfgAtFetch.proxy.providerPrefix ||
				resolveConfigValue(current.proxy.apiKey) !== key
			) {
				flash = "refreshed · not applied: saved proxy settings changed";
			} else {
				writeDiscoveryCache(discoveryNamespace(current, key), fresh);
				discovery = fresh;
				catalogueEndpoint = current.proxy.endpoint;
				cataloguePrefix = current.proxy.providerPrefix;
				catalogueKey = key;
				catalogueStatus = { kind: "live" };
				lastLiveAt = Date.now();
				refreshError = "";
				const rep = await applyAll(pi, current, fresh, { live: true });
				if (request !== generation) return;
				if (saved.aliases === undefined && current.aliases !== undefined) {
					saved.aliases = structuredClone(current.aliases);
					cfg.aliases = current.aliases;
				}
				models.rebuild();
				flash = `✓ refreshed · ${rep.registered.length} providers`;
			}
		} catch (e) {
			if (request !== generation) return;
			if (answered) {
				flash = "Registering refreshed models failed · r retry";
			} else {
				const current = loadConfig(),
					currentKey = resolveConfigValue(current.proxy.apiKey);
				const same =
					current.proxy.endpoint === catalogueEndpoint &&
					currentKey === catalogueKey &&
					current.proxy.providerPrefix === cataloguePrefix;
				const message = catalogueFailure(e);
				if (same && catalogueStatus.kind !== "error") {
					catalogueStatus = {
						kind: "cache",
						fetchedAt:
							catalogueStatus.kind === "cache"
								? catalogueStatus.fetchedAt
								: lastLiveAt,
						message,
					};
				} else {
					const cached = readDiscoveryCache(
						discoveryNamespace(current, currentKey),
					);
					discovery = cached?.discovery ?? unavailableCatalogue();
					if (cached) hydrateBindings(discovery,current,historyDirectory(current.proxy.endpoint,currentKey));
					catalogueStatus = cached
						? { kind: "cache", fetchedAt: Date.now() - cached.ageMs, message }
						: { kind: "error", message };
					catalogueKey = currentKey;
					catalogueEndpoint = current.proxy.endpoint;
					cataloguePrefix = current.proxy.providerPrefix;
					models.rebuild();
				}
				refreshError = `refresh failed: ${message}`;
				flash = refreshError;
			}
		}

		tui.requestRender();
	};

	const labels = views.map(({ id, label }) => ({ id, label }));
	const render = (width: number): string[] => {
		try {
			return paint(width);
		} catch {
			// A view bug must never take the overlay (and the unsaved draft) down.
			return frame(theme, {
				width,
				title: " /cliproxy ",
				status: "display error",
				lines: [" This view failed to draw. Your draft is kept: s saves, q closes."],
			});
		}
	};
	const paint = (width: number): string[] => {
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
		const moved = (["models", "aliases"] as const)
			.filter((key) => projected[key] !== current[key])
			.map((key) => delta(key, key === "models" ? "model" : "alias"));
		const summary = firstRun
			? "/model: nothing yet"
			: catalogueStatus.kind === "error"
				? "/model: unavailable"
				: dirty
					? `save: ${moved.join(" ") || "no change"}`
					: current.models || current.aliases
						? `${noun(current.models, "model")} · ${noun(current.aliases, "alias")}`
						: "/model: nothing yet";
		const notice = firstRun
			? ""
			: catalogueStatus.kind === "cache"
				? `cache ${formatDuration(Date.now() - catalogueStatus.fetchedAt)}`
				: catalogueStatus.kind === "error"
					? "discovery failed · r retry"
					: "";
		const state =
			[dirty ? `${diff.length} unsaved` : "", flash, notice]
				.filter(Boolean)
				.join(" · ") || (firstRun ? "not configured" : "saved");
		const unavailable =
			activeIdx === 0 && catalogueStatus.kind === "error";
		const savedGroups = [
			...Object.values(saved.builtinProviders),
			...Object.values(saved.customProviders),
		];
		const body = showingHelp
			? helpBody(theme, active().label, w, h - 1)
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
							"",
							` Your saved setup is untouched: ${noun(
								savedGroups.reduce((n, g) => n + handOnCount(g), 0),
								"model",
							)} by hand, ${noun(
								savedGroups.reduce(
									(n, g) =>
										n + (g.include?.length ?? 0) + (g.exclude?.length ?? 0),
									0,
								),
								"rule",
							)}, ${noun(saved.aliases?.length ?? 0, "alias")}.`,
							" No matching cache. Models needs a catalogue to show targets.",
							"",
							" r retry · 4 Settings: edit connection · 5 Diag: see failed check",
						],
						0,
						h,
					)
				: active().render(w, h - 1);
		const typing = active().inputActive?.() ?? false;
		// Tab keys first, then close and help; `?` is never dropped. `s save`
		// comes last and holds its width while clean, so the first edit
		// neither shifts nor drops anything.
		const global: KeyHint[] = typing
			? []
			: [
					{ key: "q", label: "close", priority: 90 },
					{ key: "?", label: "help", priority: -1 },
					{ key: "s", label: "save", priority: 50, ghost: !dirty },
				];
		const controls = keyBar(
			theme,
			confirmingClose
				? closeKeys
				: showingHelp
					? [{ key: "esc", label: "back", priority: -1 }]
					: [...(unavailable ? [{ key: "r", label: "retry", priority: 0 }] : active().hints()), ...global],
			w,
		);
		const content = confirmingClose ? closeModal(diff, h - 1) : body;
		return frame(theme, {
			width,
			title: " /cliproxy ",
			status: state.replace(/[\r\n\t]/g, " "),
			dividerAfter: 0,
			lines: [tabBar(theme, labels, activeIdx, w, summary), ...takeSlice(content, 0, h - 1), controls],
		});
	};
	const isClose = (k: string) =>
		matchesKey(k, "q") ||
		matchesKey(k, "escape") ||
		getKeybindings().matches(k, "tui.select.cancel");
	const dispatch = (k: string) => {
		if (saving) return;
		if (confirmingClose) {
			if (matchesKey(k, "d")) finish();
			else if (matchesKey(k, "escape")) confirmingClose = false;
			else if (matchesKey(k, "s")) void save(true);
			return;
		}
		if (showingHelp && !tooNarrow) {
			showingHelp = false;
			return;
		}
		if (!tooNarrow && active().inputActive?.()) return active().handleInput(k);
		if (isClose(k)) {
			if (changes(saved, cfg).length) confirmingClose = true;
			else finish();
			return;
		}
		if (tooNarrow) return;
		if (matchesKey(k, "?")) showingHelp = true;
		else if (matchesKey(k, "tab")) switchTab((activeIdx + 1) % views.length);
		else if (matchesKey(k, "shift+tab")) switchTab((activeIdx + views.length - 1) % views.length);
		else if (/^[1-5]$/.test(k)) switchTab(Number(k) - 1);
		else if (matchesKey(k, "s")) void save();
		else if (matchesKey(k, "r")) void refresh();
		else if (!(catalogueStatus.kind === "error" && activeIdx === 0))
			return active().handleInput(k);
	};
	return {
		render,
		invalidate() {},
		handleInput(k) {
			let result: ReturnType<typeof dispatch>;
			try {
				result = dispatch(k);
			} catch {
				// No keypress may throw out of the overlay; the draft stays intact.
				flash = theme.fg("error", "that key failed · draft kept");
				result = undefined;
			}
			if (result instanceof Promise)
				void result
					.catch(() => {
						flash = theme.fg("error", "that key failed · draft kept");
					})
					.then(() => tui.requestRender());
			else tui.requestRender();
		},
	};
}
