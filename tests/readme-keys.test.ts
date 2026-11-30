import { done, test } from "./_env.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { GLOBAL_KEYS } from "../src/ui-hub/shell.ts";

await test("README hub section documents every key in the global reference", () => {
	const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
	const section = readme
		.split("### The `/cliproxy` hub\n")[1]
		?.split(/\n## /)[0];
	assert.ok(section, "missing README hub section");
	const keys = new Set(
		[...section.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!.toLowerCase()),
	);
	for (const { keys: aliases } of GLOBAL_KEYS) {
		for (const key of aliases)
			assert.ok(keys.has(key), `missing global key: ${key}`);
	}
});
done("readme-keys");
