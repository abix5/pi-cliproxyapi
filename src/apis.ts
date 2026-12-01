// API families: which ones can be routed through CliProxyAPI, and which pairs
// are compatible. A leaf module (type-only imports) so the resolver,
// registration and the picker share one rule without an import cycle.

import type { Api } from "@earendil-works/pi-ai";

/** API families we know how to route through CliProxyAPI. */
export const ALLOWED_APIS: ReadonlySet<Api> = new Set<Api>([
	"openai-completions",
	"openai-responses",
	"anthropic-messages",
]);

/** True when a model with `modelApi` works under a provider using `provApi`. */
export function apiCompatible(provApi: Api, modelApi: Api): boolean {
	if (provApi === modelApi) return true;
	// openai-completions and openai-responses are siblings — most models work
	// with both, so don't warn when they differ.
	const openaiFamily: Api[] = ["openai-completions", "openai-responses"];
	if (openaiFamily.includes(provApi) && openaiFamily.includes(modelApi))
		return true;
	return false;
}
