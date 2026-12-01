import { truncateToWidth } from "@earendil-works/pi-tui";
import type { Theme } from "../ui-picker/types.ts";
export function heading(theme: Theme, text: string, width: number) {
	return theme.fg(
		"accent",
		truncateToWidth(` ${text} ` + "─".repeat(width), width, "")
	);
}
