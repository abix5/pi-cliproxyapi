import { done, test } from "./_env.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { GLOBAL_KEYS } from "../src/ui-hub/shell.ts";
import { buildUsageView } from "../src/ui-hub/view-usage.ts";
import { buildModelsView } from "../src/ui-hub/view-models.ts";
import { buildAliasesView } from "../src/ui-hub/view-aliases.ts";
import { unavailableCatalogue } from "../src/ui-hub/types.ts";
import { loadConfig } from "../src/config.ts";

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
await test("README Models tab paragraph documents every key of the Models reference", () => {
	const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
	const section = readme.split("**Models tab**")[1]?.split("**Aliases tab**")[0];
	assert.ok(section, "missing README Models tab paragraph");
	const documented = new Set(
		[...section.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!),
	);
	const view = buildModelsView({
		tui: { requestRender() {} },
		theme: { fg: (_: string, s: string) => s, bold: (s: string) => s },
		ctx: {} as ExtensionCommandContext,
		cfg: loadConfig(),
		getDiscovery: unavailableCatalogue,
	});
	const keys = view.help().keys.flatMap((entry) => {
		const token = entry.split(" ")[0]!;
		return token === "/" ? ["/"] : token.split("/");
	});
	assert.deepEqual(new Set(keys),new Set([
		"↑","↓","k","j","PgUp","PgDn","Home","End","/","o","N","D","Space","+","-","e","d","Tab","←","→","Enter","Esc"
	]));
	for (const key of keys)
		assert.ok(documented.has(key), `missing Models key: ${key}`);
});
await test("README Aliases tab paragraph documents every Aliases reference key", () => {
	const section = readFileSync(new URL("../README.md", import.meta.url), "utf8")
		.split("**Aliases tab**")[1]?.split("**Usage tab**")[0];
	assert.ok(section);
	const documented = new Set([...section.matchAll(/`([^`\n]+)`/g)].map(m => m[1]));
	const view = buildAliasesView({ theme: { fg: (_, s) => s, bold: s => s }, cfg: loadConfig(), getDiscovery: unavailableCatalogue });
	for (const entry of view.help().keys) for (const key of entry.split(" ")[0]!.split("/"))
		assert.ok(documented.has(key), `missing Aliases key: ${key}`);
});
await test("README Usage tab paragraph documents every Usage reference key", () => {
	const section = readFileSync(new URL("../README.md", import.meta.url), "utf8")
		.split("**Usage tab**")[1]?.split("**Diagnostics tab**")[0];
	assert.ok(section);
	const documented = new Set([...section.matchAll(/`([^`\n]+)`/g)].map(m => m[1]));
	const view = buildUsageView({ tui: { requestRender() {} }, theme: { fg: (_, s) => s, bold: s => s }, cfg: loadConfig() });
	for (const entry of view.help().keys) for (const key of entry.split(" ")[0]!.split("/"))
		assert.ok(documented.has(key), `missing Usage key: ${key}`);
});
done("readme-keys");
