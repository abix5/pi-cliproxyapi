// Hub view contract. Each tab is a body-only renderer + input handler; the hub
// shell draws the frame, status header, tab bar, and footer around it.

import type { Discovery } from "../fetch-models.ts";
import type { KeyHint } from "./shell.ts";

export interface ViewHelp {
	keys: string[];
	legend: string;
}

export interface HubView {
	id: string;
	/** Tab label shown in the bar. */
	label: string;
	/** Render exactly `height` body lines, each `width` cells wide. */
	render(width: number, height: number): string[];
	/** Return true if the key was consumed (hub then re-renders + stops). */
	handleInput(data: string): boolean | Promise<boolean>;
	/** Contextual footer hint for this view. */
	hints(): KeyHint[];
	help(): ViewHelp;
	inputActive?(): boolean;
	/** Called when the tab becomes active (e.g. to kick a lazy fetch). */
	onActivate?(): void;
}

export type CatalogueStatus =
	| { kind: "live" }
	| { kind: "cache"; fetchedAt: number; message?: string }
	| { kind: "error"; message: string };

/** An unavailable catalogue must never be mistaken for a live /v1 result. */
export function unavailableCatalogue(): Discovery {
	return {
		source: "unavailable",
		upstreamVersion: null,
		upstreamTotal: 0,
		serverDiscoveryExcludes: [],
		builtinProviders: [],
		customPool: [],
	};
}

/** Never display a proxy-controlled response, URL, key or shell error. */
export function catalogueFailure(e: unknown) {
	const text = e instanceof Error ? e.message : "";
	return text.includes("ECONNREFUSED")
		? "Connection refused (ECONNREFUSED)"
		: /returned (401|403)\b/.test(text)
			? "Access denied · check the API key"
			: "Proxy unavailable · check the connection";
}
