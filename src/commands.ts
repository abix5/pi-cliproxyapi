// Both commands open one hub; setup selects Settings rather than starting a wizard.
import type {
	ExtensionAPI,
	ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { historyDirectory, hydrateBindings } from "./alias-history.ts";
import { applyAll } from "./apply.ts";
import {
	discoveryNamespace,
	readDiscoveryCache,
	writeDiscoveryCache,
} from "./cache.ts";
import { loadConfig, resolveConfigValue } from "./config.ts";
import { fetchDiscovery } from "./fetch-models.ts";
import { runHub } from "./ui-hub/index.ts";
import {
	catalogueFailure,
	type CatalogueStatus,
	unavailableCatalogue,
} from "./ui-hub/types.ts";
import { settingsError } from "./ui-hub/view-settings.ts";
export function registerCommands(
	pi: ExtensionAPI,
	onSaved?: (minutes: number) => void,
) {
	async function open(settings: boolean, ctx: ExtensionCommandContext) {
		let cfg = loadConfig();
		const key = resolveConfigValue(cfg.proxy.apiKey);
		let firstRun = !!settingsError(cfg, key);
		let discovery = unavailableCatalogue(),
			status: CatalogueStatus = {
				kind: "error",
				message: "Configure the connection on Settings",
			};
		if (!firstRun) {
			const endpoint = cfg.proxy.endpoint,
				ns = discoveryNamespace(cfg, key);
			try {
				discovery = await fetchDiscovery(cfg, key, false);
				status = { kind: "live" };
			} catch (e) {
				const cached = readDiscoveryCache(ns);
				if (cached) {
					discovery = cached.discovery;
					status = {
						kind: "cache",
						message: catalogueFailure(e),
						fetchedAt: Date.now() - cached.ageMs,
					};
				} else status = { kind: "error", message: catalogueFailure(e) };
			}
			const saved = loadConfig();
			if (
				saved.proxy.endpoint !== endpoint ||
				saved.proxy.providerPrefix !== cfg.proxy.providerPrefix ||
				resolveConfigValue(saved.proxy.apiKey) !== key
			) {
				cfg = saved;
				firstRun = !!settingsError(cfg);
				discovery = unavailableCatalogue();
				status = {
					kind: "error",
					message: "Saved connection changed · r retry",
				};
			} else if (status.kind !== "error") {
				if (status.kind === "live")
				writeDiscoveryCache(ns, discovery);
				if (status.kind === "live" && saved.aliases === undefined) {
					await applyAll(pi, saved, discovery, { live: true });
					cfg = saved;
				} else hydrateBindings(discovery,cfg,historyDirectory(endpoint,key));
			}
		}
		await runHub(pi, ctx, cfg, discovery, status, {
			settings: settings || firstRun,
			firstRun,
			onSaved,
		});
	}
	for (const [name, description] of [
		[
			"cliproxy",
			"Manage proxy models, aliases, usage, settings and diagnostics",
		],
		["cliproxy-setup", "Edit the connection on the hub Settings tab"],
	] as const)
		pi.registerCommand(name, {
			description,
			handler: (_args, ctx) => open(name === "cliproxy-setup", ctx),
		});
}
