// Test environment: import FIRST from every unit test. ES modules evaluate in
// import order, so this runs before src/config.ts computes CONFIG_DIR from the
// home directory — tests never touch the real ~/.pi/agent.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.HOME = mkdtempSync(join(tmpdir(), "pi-cliproxyapi-test-"));
// Clock-time assertions ("out 14:20") are written in UTC.
process.env.TZ = "UTC";

let failures = 0;
let passes = 0;

/** Run one named check; failures are counted and reported, not thrown. */
export async function test(name: string, fn: () => void | Promise<void>) {
	try {
		await fn();
		passes++;
		console.log(`ok   ${name}`);
	} catch (err) {
		failures++;
		console.log(`FAIL ${name}\n     ${(err as Error).message}`);
	}
}

/** Print a summary and set the exit code. Call at the end of a test file. */
export function done(file: string): void {
	console.log(`${file}: ${passes} passed, ${failures} failed`);
	if (failures > 0) process.exitCode = 1;
}

/** Remove ANSI colour codes so assertions read like the terminal does. */
export function plain(s: string): string {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escapes
	return s.replace(/\x1b\[[0-9;]*m/g, "");
}

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;
