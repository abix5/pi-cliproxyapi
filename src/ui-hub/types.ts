// Hub view contract. Each tab is a body-only renderer + input handler; the hub
// shell draws the frame, status header, tab bar, and footer around it.

import type { KeyHint } from "./shell.ts";

export interface ViewHelp { keys: string[]; legend: string }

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
