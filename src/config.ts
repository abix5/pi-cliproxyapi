// ~/.pi/agent/pi-cliproxyapi/config.json — migrate, load, validate, persist.
//
// Schema:
//
//   {
//     "proxy": {
//       "endpoint": "https://your-proxy.example.com/v1",
//       "apiKey":   "!cat ~/.pi/agent/pi-cliproxyapi/key",
//       "providerPrefix": "myproxy",
//       "usageKey": "!cat ~/.pi/agent/pi-cliproxyapi/usage-key"
//     },
//     "builtinProviders": {
//       "openai":    { "enabled": true,  "apiOverride": null, "models": ["gpt-5.2"] },
//       "anthropic": { "enabled": true,                       "models": ["claude-opus-4-7"] }
//     },
//     "customProviders": {
//       "myproxy-glm": {
//         "api": "openai-completions",
//         "models": [{ "id": "glm-4.7", "name": "GLM 4.7", "contextWindow": 128000, "maxTokens": 16000, "reasoning": true }]
//       }
//     },
//     "discoveryExcludes": ["*:*"],
//     "overrides": {},
//     "refreshIntervalMinutes": 0,
//     "usageCacheTtlMs": 15000
//   }

import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	constants,
	copyFileSync,
	existsSync,
	linkSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { getProviders, type Api } from "@earendil-works/pi-ai";

import { log } from "./log.ts";
import { MAX_PATTERN_LENGTH, normalizePatterns } from "./model-filter.ts";

export const CONFIG_DIR = join(homedir(), ".pi", "agent", "pi-cliproxyapi");
export const CONFIG_PATH = join(CONFIG_DIR, "config.json");
const LEGACY_CONFIG_PATH = join(
	homedir(),
	".config",
	"pi-cliproxyapi",
	"config.json",
);

export function isLocalCheckout(): boolean {
	return existsSync(
		join(dirname(fileURLToPath(import.meta.url)), "..", ".git"),
	);
}

export function migrateLegacyConfig(
	legacyPath = LEGACY_CONFIG_PATH,
	configPath = CONFIG_PATH,
	localCheckout = isLocalCheckout(),
): void {
	if (existsSync(configPath) || !existsSync(legacyPath)) return;
	let temporaryPath: string | undefined;
	try {
		mkdirSync(dirname(configPath), { recursive: true });
		temporaryPath = `${configPath}.${process.pid}.${randomUUID()}.tmp`;
		copyFileSync(legacyPath, temporaryPath, constants.COPYFILE_EXCL);
		linkSync(temporaryPath, configPath);
		rmSync(temporaryPath);
		temporaryPath = undefined;
		if (!localCheckout) unlinkSync(legacyPath);
		log.info(
			localCheckout ? "legacy config copied to" : "legacy config moved to",
			configPath,
		);
	} catch (err) {
		if (temporaryPath) {
			try {
				rmSync(temporaryPath, { force: true });
			} catch (cleanupErr) {
				log.warn("failed to clean temporary config:", cleanupErr);
			}
		}
		log.warn("failed to migrate legacy config:", err);
	}
}

/** Optional glob filters over the discovered catalogue (see src/model-filter.ts). */
/**
 * A hand mark is on only: "on" pins a model; "follow" (stored only for a legacy
 * `models` member) drops its implied pin. "off" was written by an unreleased
 * build and is read as "follow".
 */
export type ManualMark = "on" | "follow";
export interface ModelFilterConfig {
	manual?: Record<string, ManualMark>;
	/** Register catalogue models matching any of these patterns. */
	include?: string[];
	/** Never register a pattern-selected model matching any of these. */
	exclude?: string[];
}

export interface BuiltinProviderConfig extends ModelFilterConfig {
	/** Preserve an explicitly empty entry after its temporary hand marks are cleared. */
	preserveEmpty?: true;
	/** Absent keys keep the same defaults as an implicit discovered provider. */
	enabled?: boolean;
	apiOverride?: Api | null;
	models?: string[];
}

export interface CustomProviderModelConfig {
	id: string;
	name?: string;
	/** Input modalities the model accepts, e.g. ["text","image"]. Defaults to ["text"]. */
	input?: ("text" | "image")[];
	contextWindow?: number;
	maxTokens?: number;
	reasoning?: boolean;
	cost?: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
	};
}

/**
 * Per-model override. `type` reclassifies a model as chat or image; any other
 * value is ignored. Overrides are passed through on load and save unchanged.
 */
export type ModelOverride = Partial<CustomProviderModelConfig> & { type?: unknown };

export interface CustomProviderConfig extends ModelFilterConfig {
	api: Api;
	models: CustomProviderModelConfig[];
}

type MarkProvider = ModelFilterConfig & { models?: (string | CustomProviderModelConfig)[] };

function legacyIds(provider: MarkProvider): Set<string> {
	return new Set(Array.isArray(provider.models) ? provider.models.map(m => typeof m === "string" ? m : m?.id) : []);
}

/** Read only own literal keys; prototype names and glob characters are ordinary ids. */
export function manualMark(provider: MarkProvider, id: string, listed = legacyIds(provider).has(id)): ManualMark {
	const raw: unknown = provider.manual && Object.hasOwn(provider.manual, id) ? provider.manual[id] : undefined;
	if (raw === "on") return "on";
	if (raw === "follow" || raw === "off") return "follow";
	return listed ? "on" : "follow";
}

/** Count literal hand-on choices, including legacy list defaults, without a catalogue. */
export function handOnCount(provider: MarkProvider): number {
	const listed = legacyIds(provider);
	let count = 0;
	for (const id of new Set([...listed, ...Object.keys(provider.manual ?? {})]))
		if (manualMark(provider, id, listed.has(id)) === "on") count++;
	return count;
}

export function setManualMark(provider: MarkProvider, id: string, mark: ManualMark): void {
	const manual = { ...provider.manual, [id]: mark };
	if (mark === (legacyIds(provider).has(id) ? "on" : "follow")) delete manual[id];
	if (Object.keys(manual).length) provider.manual = manual;
	else delete provider.manual;
}

function normalizeManual(provider: MarkProvider): void {
	if (!Object.hasOwn(provider, "manual")) return;
	const listed = legacyIds(provider);
	const raw = provider.manual;
	const entries: [string, unknown][] = Object.entries(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {});
	const deviations = entries
		// "off" came from an unreleased build: read it as "follow rules".
		.map(([id, mark]): [string, unknown] => [id, mark === "off" ? "follow" : mark])
		.filter((e): e is [string, ManualMark] => (e[1] === "on" || e[1] === "follow") && e[1] !== (listed.has(e[0]) ? "on" : "follow"));
	if (deviations.length) provider.manual = Object.fromEntries(deviations);
	else delete provider.manual;
}

export interface LocalAlias {
	name: string;
	provider: string;
	pattern: string;
}

export interface ProxyConfig {
	/** Missing only while an existing installation awaits legacy discovery. */
	aliases?: LocalAlias[];
	proxy: {
		endpoint: string;
		apiKey: string;
		usageKey?: string;
		/** Prefix used for default custom-provider slugs, e.g. `myproxy` -> `myproxy-glm`. */
		providerPrefix?: string;
	};
	builtinProviders: Record<string, BuiltinProviderConfig>;
	customProviders: Record<string, CustomProviderConfig>;
	discoveryExcludes: string[];
	overrides: Record<string, ModelOverride>;
	refreshIntervalMinutes: number;
	usageCacheTtlMs: number;
}

const DEFAULT_CONFIG: ProxyConfig = {
	proxy: {
		endpoint: "",
		apiKey: "",
	},
	builtinProviders: {},
	customProviders: {},
	discoveryExcludes: ["*:*"],
	overrides: {},
	refreshIntervalMinutes: 0,
	usageCacheTtlMs: 15_000,
};

export const aliasName = (name: string) =>
	name.includes("/") ? name : `latest/${name}`;
export function reservedAliasPrefixes(cfg: ProxyConfig): Set<string> {
	return new Set([
		...getProviders(),
		...Object.keys(cfg.builtinProviders),
		...Object.keys(cfg.customProviders),
	]);
}
export function aliasIssue(
	def: LocalAlias,
	names: Set<string>,
	reserved: Set<string>,
): string {
	const name = typeof def?.name === "string" ? aliasName(def.name) : "";
	if (!/^[^\s/]+\/[^\s/]+$/.test(name)) return "Name: use a name or prefix/id";
	if (reserved.has(name.split("/")[0]!))
		return `Name: ${name.split("/")[0]} is a reserved provider prefix`;
	if (names.has(name)) return `Name: duplicate alias ${name} already exists`;
	if (typeof def.provider !== "string" || !def.provider.trim())
		return "Provider: select a provider";
	if (typeof def.pattern !== "string" || !def.pattern)
		return "Pattern: type a model name; * stands for the version";
	if (def.pattern.indexOf("*") !== def.pattern.lastIndexOf("*")) return "Pattern: use at most one * for the version";
	if (/\s/.test(def.pattern)) return "Pattern: model names have no spaces";
	if (def.pattern.length > MAX_PATTERN_LENGTH)
		return `Pattern: maximum ${MAX_PATTERN_LENGTH} characters`;
	return "";
}
function normalizeAliases(
	raw: unknown,
	cfg: ProxyConfig,
	strict: boolean,
): LocalAlias[] {
	const result: LocalAlias[] = [];
	const seen = new Set<string>();
	const reserved = reservedAliasPrefixes(cfg);
	function invalid(reason: string) {
		if (strict) throw new Error(reason);
		log.warn(reason);
	}
	if (!Array.isArray(raw)) {
		invalid("aliases: expected a list");
		return result;
	}
	for (const entry of raw) {
		const issue = aliasIssue(entry, seen, reserved);
		if (issue) invalid(issue);
		else {
			const name = aliasName(entry.name);
			seen.add(name);
			result.push({ name, provider: entry.provider, pattern: entry.pattern });
		}
	}
	return result;
}

export function loadConfig(): ProxyConfig {
	migrateLegacyConfig();
	if (!existsSync(CONFIG_PATH)) {
		log.info("config not found, using defaults at", CONFIG_PATH);
		return { ...structuredClone(DEFAULT_CONFIG), aliases: [] };
	}
	try {
		const raw = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
		return normalizeConfig(raw);
	} catch (err) {
		log.error("failed to read config:", err, "— using defaults");
		return structuredClone(DEFAULT_CONFIG);
	}
}

export function saveConfig(cfg: ProxyConfig): void {
	mkdirSync(dirname(CONFIG_PATH), { recursive: true });
	const out: ProxyConfig = {
		...cfg,
		builtinProviders: withoutEmptyFilters(cfg.builtinProviders),
		customProviders: withoutEmptyFilters(cfg.customProviders),
	};
	if (cfg.aliases !== undefined) out.aliases = normalizeAliases(cfg.aliases, cfg, true);
	else if (!existsSync(CONFIG_PATH)) out.aliases = [];
	else {
		// A hub opened before another session imported aliases may save later.
		// Preserve the now-owned collection rather than reopening migration.
		const disk = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
		if (Object.hasOwn(disk, "aliases")) out.aliases = normalizeAliases(disk.aliases, out, true);
	}
	writeConfigDocument(out);
}

/** Upgrade only the aliases key. Do not rewrite unrelated or unknown settings. */
export function saveImportedAliases(expected: ProxyConfig, aliases: LocalAlias[]): boolean {
	const disk = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
	if (Object.hasOwn(disk, "aliases")) return false;
	const current = normalizeConfig(disk);
	if (current.proxy.endpoint !== expected.proxy.endpoint || current.proxy.apiKey !== expected.proxy.apiKey) {
		throw new Error("Connection changed during alias migration; retry with a fresh catalogue");
	}
	disk.aliases = normalizeAliases(aliases, current, true);
	writeConfigDocument(disk);
	return true;
}

function writeConfigDocument(out: unknown): void {
	const tmp = `${CONFIG_PATH}.${randomUUID()}.tmp`;
	try {
		writeFileSync(tmp, JSON.stringify(out, null, 2) + "\n", { flag: "wx", mode: 0o600, flush: true });
		renameSync(tmp, CONFIG_PATH);
	} finally { rmSync(tmp, { force: true }); }
	log.info("config saved to", CONFIG_PATH);
}

/**
 * Copy of `providers` where `include` / `exclude` are omitted unless they hold
 * at least one pattern, so saving never adds the keys to a provider without
 * patterns. Key order of everything else is kept; `cfg` is not mutated.
 */
function withoutEmptyFilters<T extends MarkProvider>(
	providers: Record<string, T>,
): Record<string, T> {
	// Object.fromEntries defines own properties, so a provider named
	// `__proto__` stays a key instead of hitting the prototype setter.
	return Object.fromEntries(
		Object.entries(providers).map(([name, entry]) => {
			if (!entry || typeof entry !== "object") return [name, entry];
			const copy: T = { ...entry };
			normalizeManual(copy);
			for (const key of ["include", "exclude"] as const) {
				const v = copy[key];
				if (v === undefined || (Array.isArray(v) && v.length === 0)) delete copy[key];
			}
			return [name, copy];
		}),
	) as Record<string, T>;
}

function normalizeConfig(raw: unknown): ProxyConfig {
	if (!raw || typeof raw !== "object") return structuredClone(DEFAULT_CONFIG);
	const r = raw as Record<string, unknown>;
	const merged = structuredClone(DEFAULT_CONFIG);
	const proxyBlock = (r.proxy as Record<string, unknown> | undefined) ?? {};
	merged.proxy.endpoint =
		typeof proxyBlock.endpoint === "string"
			? proxyBlock.endpoint
			: merged.proxy.endpoint;
	merged.proxy.apiKey =
		typeof proxyBlock.apiKey === "string" ? proxyBlock.apiKey : "";
	if (typeof proxyBlock.usageKey === "string")
		merged.proxy.usageKey = proxyBlock.usageKey;
	if (
		typeof proxyBlock.providerPrefix === "string" &&
		proxyBlock.providerPrefix.trim()
	) {
		merged.proxy.providerPrefix = proxyBlock.providerPrefix.trim();
	}

	if (r.builtinProviders && typeof r.builtinProviders === "object") {
		merged.builtinProviders = r.builtinProviders as Record<
			string,
			BuiltinProviderConfig
		>;
		normalizeFilters(merged.builtinProviders);
	}
	if (r.customProviders && typeof r.customProviders === "object") {
		merged.customProviders = r.customProviders as Record<
			string,
			CustomProviderConfig
		>;
		for (const group of Object.values(merged.customProviders)) {
			if (!group || typeof group !== "object") continue;
			group.models = Array.isArray(group.models)
				? group.models.filter(m => typeof m?.id === "string")
				: [];
		}
		normalizeFilters(merged.customProviders);
	}
	if (Array.isArray(r.discoveryExcludes)) {
		merged.discoveryExcludes = r.discoveryExcludes.filter(
			(x): x is string => typeof x === "string",
		);
	}
	if (r.overrides && typeof r.overrides === "object") {
		merged.overrides = r.overrides as Record<string, ModelOverride>;
	}
	if (typeof r.refreshIntervalMinutes === "number")
		merged.refreshIntervalMinutes = r.refreshIntervalMinutes;
	if (typeof r.usageCacheTtlMs === "number")
		merged.usageCacheTtlMs = r.usageCacheTtlMs;
	if (Object.hasOwn(r, "aliases")) merged.aliases = normalizeAliases(r.aliases, merged, false);
	return merged;
}

/**
 * Normalise `include` / `exclude` on every provider entry that has the key;
 * an entry without the key is left exactly as loaded.
 */
function normalizeFilters(providers: Record<string, MarkProvider>): void {
	for (const [provider, entry] of Object.entries(providers)) {
		if (!entry || typeof entry !== "object") continue;
		normalizeManual(entry);
		for (const key of ["include", "exclude"] as const) {
			if (!Object.hasOwn(entry, key)) continue;
			entry[key] = normalizePatterns(entry[key], { provider, key });
		}
	}
}

/**
 * resolveConfigValue — same semantics Pi uses for apiKey:
 *   "!cmd ..."     → run command, take stdout, trim
 *   "$ENV_VAR"     → read process.env[ENV_VAR]
 *   any other str  → return as-is
 * Empty / undefined → "".
 *
 * We re-implement it locally rather than reach into pi internals; resolution
 * happens once at apply time so the resolved key can be passed to
 * pi.registerProvider verbatim.
 */
export function resolveConfigValue(raw: string | undefined | null): string {
	if (!raw) return "";
	const v = raw.trim();
	if (v.startsWith("!")) {
		try {
			return execSync(v.slice(1), {
				encoding: "utf8",
				stdio: ["ignore", "pipe", "pipe"],
			}).trim();
		} catch {
			log.warn("failed to resolve command config value; check the command or file");
			return "";
		}
	}
	if (v.startsWith("$")) {
		return process.env[v.slice(1)] ?? "";
	}
	return v;
}
