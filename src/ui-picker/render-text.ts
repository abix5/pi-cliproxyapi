// Low-level text utilities. Everything here is pure and ANSI-aware.

import { truncateToWidth } from "@earendil-works/pi-tui";

/** Pad a possibly-ANSI string to exactly `width` cells, truncating if needed. */
export function pad(s: string, width: number): string {
	return truncateToWidth(s, width, "", true);
}

/** Clip without splitting a grapheme or its ANSI styling. */
export function truncateAnsi(s: string, width: number): string {
	return truncateToWidth(s, width, "");
}
