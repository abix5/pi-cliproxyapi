import {
	aliasIssue,
	aliasName,
	reservedAliasPrefixes,
	type ProxyConfig,
	type LocalAlias,
} from "../config.ts";
import type { Discovery } from "../fetch-models.ts";
import { aliasVersion } from "../local-alias-selection.ts";

export interface AliasDraft {
	name: string;
	pattern: string;
	provider: string;
	/** Name of the definition being edited. */
	original?: string;
}
/** The draft alias list with `f` staged, and why it cannot stage (if so). */
export function aliasProposal(cfg: ProxyConfig, d: Discovery, f: AliasDraft) {
	const def: LocalAlias = {
		name: aliasName(f.name.trim()),
		provider: f.provider,
		pattern: f.pattern.trim(),
	};
	const owned = cfg.aliases ?? [],
		reserved = reservedAliasPrefixes(cfg);
	for (const p of d.builtinProviders) reserved.add(p.name);
	const issue = aliasIssue(
		def,
		new Set(owned.filter((a) => a.name !== f.original).map((a) => a.name)),
		reserved,
	);
	const aliases = f.original
		? owned.map((a) => (a.name === f.original ? def : a))
		: [...owned, def];
	return { def, issue, aliases };
}
/** Well-known family names the user has not defined yet and the proxy serves. */
export function aliasExamples(cfg: ProxyConfig, d: Discovery) {
	const out: { name: string; pattern: string; provider: string }[] = [];
	for (const [provider, names] of [
		["anthropic", ["opus", "sonnet", "haiku", "fable"]],
		["openai", ["astra", "sol", "terra", "luna"]],
	] as const) {
		const ids = d.builtinProviders
			.filter((p) => p.name === provider)
			.flatMap((p) => p.models.map((m) => m.id));
		for (const n of names) {
			const pattern = provider === "openai" ? `gpt-*-${n}` : `claude-${n}-*`,
				name = `latest/${provider === "openai" ? "gpt-" : ""}${n}`;
			if (
				!cfg.aliases?.some((a) => a.name === name) &&
				ids.some((id) => aliasVersion(pattern, id) !== null)
			)
				out.push({ name, pattern, provider });
		}
	}
	return out;
}
