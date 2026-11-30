// Slash commands (2):
//   /cliproxy         — open the hub (Models / Usage / Diagnostics + actions)
//   /cliproxy-setup   — first-run / re-run wizard for endpoint+keys
//
// Refresh, usage, and diagnostics are now actions/tabs inside the hub.

import type {
	ExtensionAPI,
	ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";

import { applyAll } from "./apply.ts";
import { discoveryNamespace, readDiscoveryCache } from "./cache.ts";
import { loadConfig, resolveConfigValue } from "./config.ts";
import { type Discovery, fetchDiscovery } from "./fetch-models.ts";
import { clearUsageCache } from "./fetch-usage.ts";
import { runHub } from "./ui-hub/index.ts";
import { type CatalogueStatus, unavailableCatalogue } from "./ui-hub/types.ts";
import { runSetup } from "./ui-setup.ts";

export function registerCommands(pi: ExtensionAPI): void {
	pi.registerCommand("cliproxy", {
		description:
			"Manage proxy models, usage, and diagnostics in one hub overlay",
		handler: handleCliproxy.bind(null, pi),
	});

	pi.registerCommand("cliproxy-setup", {
		description:
			"Set endpoint, API key, and (optional) usage key for the proxy",
		handler: handleSetup.bind(null, pi),
	});
}

// --------------------------------------------------------------------------- /cliproxy

async function handleCliproxy(
	pi: ExtensionAPI,
	_args: string,
	ctx: ExtensionCommandContext,
): Promise<void> {
	const cfg = loadConfig();
	if (!cfg.proxy.endpoint || !resolveConfigValue(cfg.proxy.apiKey)) {
		ctx.ui.notify(
			"endpoint or API key not set \u2014 launching setup first",
			"info",
		);
		const ok = await runSetup(ctx, true);
		if (!ok) return;
	}
	let current = loadConfig();
	const resolvedKey = resolveConfigValue(current.proxy.apiKey);
	let discovery: Discovery;
	let status: CatalogueStatus = { kind: "live" };
	try {
		discovery = await fetchDiscovery(current, resolvedKey);
	} catch (err) {
		const cached = readDiscoveryCache(discoveryNamespace(current, resolvedKey));
		if (cached) {
			discovery = cached.discovery;
			status = { kind: "cache", fetchedAt: Date.now() - cached.ageMs };
		} else {
			discovery = unavailableCatalogue();
			status = { kind: "error", message: (err as Error).message };
		}
	}
	// Opening the hub can be the first usable live legacy snapshot, even if
	// the user closes it without changing anything. Never migrate from cache.
	if (current.aliases === undefined && status.kind === "live") {
		const saved = loadConfig();
		if (saved.proxy.endpoint === current.proxy.endpoint && resolveConfigValue(saved.proxy.apiKey) === resolvedKey) {
			await applyAll(pi, saved, discovery, { live: true });
			current = saved;
		}
	}
	await runHub(pi, ctx, current, discovery, status);
}

// --------------------------------------------------------------------------- /cliproxy-setup

async function handleSetup(
	pi: ExtensionAPI,
	_args: string,
	ctx: ExtensionCommandContext,
): Promise<void> {
	const ok = await runSetup(ctx, true);
	if (!ok) return;
	// After saving, eagerly reapply so the new endpoint/key actually takes effect.
	const cfg = loadConfig();
	try {
		const discovery = await fetchDiscovery(
			cfg,
			resolveConfigValue(cfg.proxy.apiKey),
		);
		const rep = await applyAll(pi, cfg, discovery, { live: true });
		clearUsageCache();
		ctx.ui.notify(
			`setup ok \u00b7 ${rep.registered.length} providers registered (source=${discovery.source})`,
			"info",
		);
	} catch (err) {
		ctx.ui.notify(
			`setup saved, but apply failed: ${(err as Error).message}`,
			"warning",
		);
	}
}
