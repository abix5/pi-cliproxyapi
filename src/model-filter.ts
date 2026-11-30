// Per-provider model filters: the glob matcher and pattern normalisation.
//
// Grammar: a pattern matches the WHOLE model id; `*` matches any run of
// characters (including an empty run and `/`, `:`, `.`, `-`); every other
// character matches only itself, case-sensitively. There is no other wildcard,
// no negation and no regular-expression syntax.
//
// Matching never builds a RegExp from a pattern: patterns come from the user
// config and the catalogue, and a regexp with several stars backtracks
// polynomially on Pi's event loop. The two-pointer walk below remembers the
// last `*` and retries from there, which is bounded by
// pattern length × id length.

import { log } from "./log.ts";

/** Longest pattern accepted; longer entries are dropped on load and never match. */
export const MAX_PATTERN_LENGTH = 128;
/** Longest model id a pattern can match (same limit as the alias family matcher). */
export const MAX_MATCH_ID_LENGTH = 256;

/**
 * Steps taken by the most recent `globMatch` call. Exported so tests can
 * assert the complexity bound; not meant for production use.
 */
export const globMatchStats = { steps: 0 };

/** Whole-id glob match with `*` as the only wildcard. */
export function globMatch(pattern: string, id: string): boolean {
	globMatchStats.steps = 0;
	if (pattern.length > MAX_PATTERN_LENGTH) return false;
	if (id.length > MAX_MATCH_ID_LENGTH) return false;

	const pl = pattern.length;
	const il = id.length;
	let p = 0;
	let i = 0;
	let star = -1; // index of the last `*` seen in the pattern
	let mark = 0; // id position that `*` was last asked to start after
	let steps = 0;

	while (i < il) {
		steps++;
		if (p < pl && pattern[p] === "*") {
			star = p++;
			mark = i;
		} else if (p < pl && pattern[p] === id[i]) {
			p++;
			i++;
		} else if (star >= 0) {
			// Let the last `*` swallow one more character and retry.
			p = star + 1;
			i = ++mark;
		} else {
			globMatchStats.steps = steps;
			return false;
		}
	}
	while (p < pl && pattern[p] === "*") {
		steps++;
		p++;
	}
	globMatchStats.steps = steps;
	return p === pl;
}

/** Where a pattern list came from, named in warnings. */
export interface PatternListLocation {
	/** Provider name (built-in) or slug (custom group). */
	provider: string;
	/** Config key holding the list: `include` or `exclude`. */
	key: string;
}

function describeEntry(entry: unknown): string {
	try {
		return JSON.stringify(entry) ?? String(entry);
	} catch {
		return String(entry);
	}
}

/**
 * Normalise a raw `include` / `exclude` list: trim, dedupe (first occurrence
 * wins, order kept), and drop non-strings, blanks and entries longer than
 * MAX_PATTERN_LENGTH with one warning each naming provider, key and entry.
 * An absent list yields no patterns and no warning.
 */
export function normalizePatterns(
	raw: unknown,
	where: PatternListLocation,
): string[] {
	if (raw === undefined) return [];
	const label = `${where.provider}: "${where.key}"`;
	if (!Array.isArray(raw)) {
		log.warn(`${label} ignored ${describeEntry(raw)} — expected a list of patterns`);
		return [];
	}
	const out: string[] = [];
	const seen = new Set<string>();
	for (const entry of raw) {
		if (typeof entry !== "string") {
			log.warn(`${label} ignored entry ${describeEntry(entry)} — not a string`);
			continue;
		}
		const pattern = entry.trim();
		if (!pattern) {
			log.warn(`${label} ignored entry ${describeEntry(entry)} — empty pattern`);
			continue;
		}
		if (pattern.length > MAX_PATTERN_LENGTH) {
			log.warn(
				`${label} ignored entry ${describeEntry(entry)} — longer than ${MAX_PATTERN_LENGTH} characters`,
			);
			continue;
		}
		if (seen.has(pattern)) continue;
		seen.add(pattern);
		out.push(pattern);
	}
	return out;
}
