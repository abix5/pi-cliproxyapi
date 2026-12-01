// Replay 0.5.0 selection only at the upgrade boundary. The served catalogue
// alone cannot tell us which old sessions have a concrete model to resume.
import { getModels, type Api } from "@earendil-works/pi-ai";
import { randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { autoAllowedModels, upstreamForBuiltin, upstreamForCustom } from "./aliases.ts";
import { ALLOWED_APIS } from "./apis.ts";
import { loadConfig, saveImportedAliases, type LocalAlias, type ProxyConfig } from "./config.ts";
import type { Discovery } from "./fetch-models.ts";
import { catalogueIds, MAX_PATTERN_LENGTH, resolveSelection } from "./model-filter.ts";
import type { RetainedModel } from "./local-alias-selection.ts";

import { isBinding } from "./alias-history.ts";

interface UpgradeSnapshot {
	aliases: LocalAlias[];
	seed: RetainedModel[];
	fallback: string[];
}

/** A 0.5.0 family regex must be anchored, optionally with the Go case flag. */
function legacyRegex(pattern: string | undefined): boolean {
	return !!pattern && (pattern.startsWith("^") || pattern.startsWith("(?i)^")) && pattern.endsWith("$");
}

/** The eight suggestions have fixed local globs, regardless of old bridge syntax. */
function importedPattern(name: string, pattern: string | undefined): string | undefined {
	if (["opus", "sonnet", "haiku", "fable"].includes(name)) return `claude-${name}-*`;
	if (["gpt-astra", "gpt-sol", "gpt-terra", "gpt-luna"].includes(name)) return `gpt-*-${name.slice(4)}`;
	// Legacy family patterns are anchored regular expressions, not globs.
	if (
		!pattern ||
		pattern.length > MAX_PATTERN_LENGTH ||
		/\s/.test(pattern) ||
		legacyRegex(pattern) ||
		pattern.split("*").length > 2
	)
		return undefined;
	return pattern;
}

function legacySnapshot(cfg: ProxyConfig, d: Discovery): UpgradeSnapshot {
	const served = catalogueIds(d);
	const families = d.aliases?.filter((a) => legacyRegex(a.pattern));
	// Same last-registration-wins registry as Pi, keyed by provider then id.
	const registry = new Map<string, Map<string, string[]>>();
	for (const [name, p] of Object.entries(cfg.builtinProviders)) {
		if (p?.enabled === false || !p?.models?.length) continue;
		const listed = new Set(
			d.builtinProviders
				.filter((b) => b.name === name)
				.at(-1)
				?.models.map((m) => m.id),
		);
		const catalogue = new Map(
			(getModels(name as never) ?? []).map((m) => [m.id as string, m.api as Api]),
		);
		const family = autoAllowedModels(families, name, p.models, [...listed]);
		const ids = [...p.models, ...family].filter(
			(id) => served.has(id) && (listed.has(id) || catalogue.has(id)),
		);
		const first = ids[0];
		if (!first) continue;
		const api =
			p.apiOverride ??
			catalogue.get(first) ??
			(name === "anthropic" ? "anthropic-messages" : "openai-responses");
		if (ALLOWED_APIS.has(api))
			registry.set(name, new Map(ids.map((id) => [id, upstreamForBuiltin(name)])));
	}
	const pool = new Map(d.customPool.map((m) => [m.id, m.ownedBy]));
	for (const [name, g] of Object.entries(cfg.customProviders)) {
		if (!ALLOWED_APIS.has(g.api)) continue;
		const ids = g.models.map((m) => m.id).filter((id) => served.has(id));
		if (ids.length) registry.set(name, new Map(ids.map((id) => [id, upstreamForCustom(pool.get(id))])));
	}
	const seed = [...registry].flatMap(([provider, models]) =>
		[...models.keys()].map((id) => ({ provider, id })),
	);
	const aliases: LocalAlias[] = [],
		fallback: string[] = [];
	if (!cfg.customProviders.latest && !cfg.builtinProviders.latest) {
		const seen = new Set<string>();
		for (const a of d.aliases ?? []) {
			const id = a.alias.toLowerCase(),
				name = `latest/${id}`,
				key = a.provider.trim().toLowerCase();
			if (seen.has(name)) continue;
			const providers = [...registry.keys()].filter(
				(p) => p !== "latest" && registry.get(p)?.get(a.model)?.includes(key),
			);
			const provider = providers.find((p) => upstreamForBuiltin(p).includes(key)) ?? providers[0];
			if (!provider) continue;
			let pattern = importedPattern(id, a.pattern);
			if (pattern) {
				const trial = { ...cfg, aliases: [...aliases, { name, provider, pattern }] };
				if (resolveSelection(trial, d).aliases.get(name)?.target !== a.model) pattern = undefined;
			}
			if (!pattern) fallback.push(`${name} → ${a.model}`);
			aliases.push({ name, provider, pattern: pattern ?? a.model });
			seen.add(name);
		}
	}
	return { aliases, seed, fallback };
}

/** Publish one immutable prepare record before committing aliases to config.
 * On interruption (or competing startup) retry the *same* snapshot, never a
 * mixture of yesterday's seed and today's aliases. Readers ignore it while pending. */
export function migrateAliases(
	cfg: ProxyConfig,
	d: Discovery,
	dir: string,
	persist = saveImportedAliases,
): string | undefined {
	if (
		cfg.aliases !== undefined ||
		d.source !== "well-known" ||
		!Array.isArray(d.aliases) ||
		d.aliasesFetchedAt !== undefined
	)
		return;
	const saved = loadConfig();
	if (saved.aliases !== undefined) {
		cfg.aliases = saved.aliases;
		return;
	}
	if (saved.proxy.endpoint !== cfg.proxy.endpoint || saved.proxy.apiKey !== cfg.proxy.apiKey) return;
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const file = join(dir, "upgrade.json");
	if (!existsSync(file)) {
		const tmp = `${file}.${randomUUID()}.tmp`;
		try {
			writeFileSync(tmp, JSON.stringify(legacySnapshot(saved, d)), {
				flag: "wx",
				mode: 0o600,
				flush: true,
			});
			try {
				linkSync(tmp, file);
			} catch (err) {
				if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
			}
		} finally {
			rmSync(tmp, { force: true });
		}
	}
	const snapshot: UpgradeSnapshot = JSON.parse(readFileSync(file, "utf8"));
	if (!Array.isArray(snapshot?.seed) || !snapshot.seed.every(isBinding) ||
		!Array.isArray(snapshot.aliases) || !snapshot.aliases.every(a => a && [a.name,a.provider,a.pattern].every(v=>typeof v === "string" && v.length)) ||
		!Array.isArray(snapshot.fallback) || !snapshot.fallback.every(s=>typeof s === "string"))
		throw Error("Invalid upgrade record");
	if (!persist(saved, snapshot.aliases)) {
		cfg.aliases = loadConfig().aliases;
		return;
	}
	cfg.aliases = snapshot.aliases;
	return (
		`${snapshot.aliases.length} latest/* aliases are now yours · /cliproxy → 1 Models → provider Aliases` +
		(snapshot.fallback.length ? `; exact-id fallback: ${snapshot.fallback.join(", ")}` : "")
	);
}
