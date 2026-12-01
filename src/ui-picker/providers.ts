// Providers offered by the proxy or carrying saved models/rules, plus custom groups.
import type { Api } from "@earendil-works/pi-ai";
import { getModels } from "@earendil-works/pi-ai";

import type { ProxyConfig } from "../config.ts";
import type { CatalogIndex, ProviderEntry } from "./types.ts";

export function collectProviders(
	cfg: ProxyConfig,
	catalog: CatalogIndex,
): ProviderEntry[] {
	const out: ProviderEntry[] = [];

	const proxyProviderNames = new Set<string>(catalog.builtinModelIds.keys());

	const builtinNames = new Set<string>([
		...proxyProviderNames,
		...Object.keys(cfg.builtinProviders),
	]);

	for (const name of Array.from(builtinNames).sort()) {
		const proxyIds = catalog.builtinModelIds.get(name);
		const saved = cfg.builtinProviders[name];
		if (!proxyProviderNames.has(name) && !saved?.models?.length && !saved?.include?.length && !saved?.exclude?.length && !Object.keys(saved?.manual ?? {}).length && !cfg.aliases?.some(a=>a.provider===name)) continue;

		// Pick the API: pi-ai catalog first, then proxy hint.
		let api: Api | undefined;
		try {
			const localModels = getModels(name as Parameters<typeof getModels>[0]);
			const hit = localModels.find((m) => proxyIds?.includes(m.id));
			if (hit) api = hit.api as Api;
		} catch {
			/* unknown provider in pi-ai \u2014 fall back to proxy hint */
		}
		if (!api) {
			const firstId = proxyIds?.[0] ?? "";
			api = catalog.byId.get(firstId)?.suggestedApi ?? "openai-responses";
		}

		out.push({
			kind: "builtin",
			name,
			api,
			subtitle: `built-in \u00b7 ${api}`,
		});
	}

	for (const slug of Object.keys(cfg.customProviders).sort()) {
		const p = cfg.customProviders[slug]!;
		out.push({
			kind: "custom",
			name: slug,
			api: p.api,
			subtitle: `custom \u00b7 ${p.api}`,
		});
	}

	return out;
}
