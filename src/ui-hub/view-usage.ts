// Usage view — wraps renderUsage() in a scrollable hub tab with d/v toggles.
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
import { renderUsage } from "../ui-usage.ts";
import { clampOffset, stateLine, takeSlice } from "./shell.ts";
import type { HubView } from "./types.ts";

export interface UsageViewDeps {
	tui: OverlayTui;
	theme: Theme;
	cfg: ProxyConfig;
	/** The Pi session viewing the tab, so its account can be marked. */
	session?: () => UsageSessionQuery | undefined;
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

	const load = (force: boolean): void => {
		status = "loading";
		tui.requestRender();
		const usageKey = resolveConfigValue(cfg.proxy.usageKey);
		void fetchUsage(cfg, usageKey, { force, session: deps.session?.() })
			.then((d) => {
				doc = d;
				status = "ready";
				offset = 0;
				tui.requestRender();
			})
			.catch((e: unknown) => {
				errMsg = (e as Error).message;
				status = "error";
				tui.requestRender();
			});
	};

	let lastWidth: number | undefined;
	const lines = (): string[] => {
		if (status === "idle" || status === "loading")
			return [stateLine(theme, "loading", "loading usage…", lastWidth ?? 80)];
		if (status === "error")
			return [
				stateLine(
					theme,
					"error",
					`usage failed: ${errMsg}`,
					(lastWidth ?? 80) - 1,
					"r retry",
				),
			];
		if (!doc)
			return [stateLine(theme, "empty", "(no usage data)", lastWidth ?? 80)];
		// One column goes to the left margin added in render().
		const width = lastWidth === undefined ? undefined : lastWidth - 1;
		return renderUsage(doc, { showDisabled, verbose, width }).map(row => row.text);
	};

	const render = (width: number, height: number): string[] => {
		lastWidth = width;
		const body = lines();
		offset = clampOffset(offset, height, body.length);
		return takeSlice(body, offset, height).map((ln) => pad(` ${ln}`, width));
	};

	const handleInput = (data: string): boolean => {
		if (matchesKey(data, "d")) {
			showDisabled = !showDisabled;
			offset = 0;
			return true;
		}
		if (matchesKey(data, "v")) {
			verbose = !verbose;
			offset = 0;
			return true;
		}
		const total = lines().length;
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
		if (matchesKey(data, "home") || matchesKey(data, "g")) {
			offset = 0;
			return true;
		}
		if (matchesKey(data, "end") || matchesKey(data, "shift+g")) {
			offset = Math.max(0, total - 1);
			return true;
		}
		return false;
	};

	return {
		id: "usage",
		label: "Usage",
		render,
		handleInput,
		hints: () => [
			{ key: "↑↓", label: "scroll", priority: 0 },
			{
				key: "d",
				label: showDisabled ? "hide disabled" : "disabled",
				priority: 1,
			},
			{ key: "v", label: verbose ? "less detail" : "verbose", priority: 2 },
		],
		help: () => ({
			keys: [
				"↑↓/k/j scroll",
				"PgUp/PgDn/b/f page",
				"home/end/g/G first/last",
				"d disabled",
				"v verbose",
			],
			legend:
				"● available · ⚠ warning · ⊘ disabled · ◆ this session · ▶ routes new requests",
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
