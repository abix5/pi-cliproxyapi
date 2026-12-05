// Local alias and retention contributions to the concrete-model selection.
import type { LocalAlias, ProxyConfig } from './config.ts';
import type { Discovery } from './fetch-models.ts';
import type { Selection, SelectionRow } from './model-filter.ts';
import { globMatch } from './model-filter.ts';
import { apiCompatible } from './apis.ts';
import { classifyModel } from './image-models.ts';

export interface RetainedModel { provider: string; id: string; alias?: string }
export interface AliasResolution {
	status: 'resolved' | 'provider off' | 'no match' | 'invalid version' | 'all excluded' | 'unavailable';
	target?: string;
	blockingRule?: string;
	/** Numeric matches in descending order and non-version captures, for preview. */
	matches: string[];
	skipped: string[];
}

/** null = not a numeric family member; an exact id has no version components. */
export function aliasVersion(pattern: string, id: string): bigint[] | null {
	if (!globMatch(pattern,id)) return null;
	const star = pattern.indexOf('*');
	if (star < 0) return [];
	const capture = id.slice(star, id.length - (pattern.length - star - 1));
	return /^\d+(?:[.-]\d+)*$/.test(capture) ? capture.split(/[.-]/).map(BigInt) : null;
}

function resolveAlias(def: LocalAlias, candidates: string[], exclude: string[], available: (id: string) => boolean): AliasResolution {
	const skipped: string[] = [];
	const numeric: { id: string; components: bigint[] }[] = [];
	for (const id of candidates) {
		const components = aliasVersion(def.pattern,id);
		if (components) numeric.push({id,components});
		else if (globMatch(def.pattern,id)) skipped.push(id);
	}
	numeric.sort((a,b) => {
		for (let i=0; i<Math.max(a.components.length,b.components.length); i++) {
			const x=a.components[i] ?? -1n, y=b.components[i] ?? -1n;
			if (x!==y) return x>y ? -1 : 1;
		}
		return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
	});
	const matches = numeric.map(m=>m.id);
	const eligible = matches.filter(available);
	const target = eligible.find(id=>!exclude.some(p=>globMatch(p,id)));
	const blockingRule = !target && eligible.length ? exclude.find(p=>globMatch(p,eligible[0]!)) : undefined;
	return { matches, skipped, target, blockingRule, status: target ? 'resolved' : blockingRule ? 'all excluded' : matches.length ? 'unavailable' : skipped.length ? 'invalid version' : 'no match' };
}

/** Explicit ownership wins, then a group's non-explicit claims in ordinal group order. */
export function addLocalSelections(cfg: ProxyConfig, d: Discovery, s: Selection, kept: readonly RetainedModel[]): void {
	const explicitOwner = new Map<string,string>();
	for (const [group, rows] of s.custom) for (const row of rows) if (row.on && row.reason==='pinned' && !explicitOwner.has(row.id)) explicitOwner.set(row.id,group);
	const owners = new Map(explicitOwner);
	const pool = new Map(d.customPool.map(m=>[m.id,m.api]));
	const poolType = new Map(d.customPool.map(m=>[m.id,m.type]));
	function visit(provider: string, rows: SelectionRow[], candidates: string[], custom: boolean) {
		const excludes = (custom ? cfg.customProviders[provider] : cfg.builtinProviders[provider])?.exclude ?? [];
		const available = (id:string) => !custom || !owners.has(id) || owners.get(id)===provider;
		const indexed = new Map(rows.map(r=>[r.id,r]));
		const bridgeType = custom ? poolType : new Map(d.builtinProviders.filter(p=>p.name===provider).flatMap(p=>p.models.map(m=>[m.id,m.type] as const)));
		const isImage = (id:string) => classifyModel(id,bridgeType.get(id),cfg.overrides?.[id]?.type)==='image';
		if (custom && !s.customUnsupportedApi.has(provider)) for (const row of rows) {
			if (!available(row.id) && row.reason!=='api-mismatch' && row.reason!=='not-on-proxy') Object.assign(row,{on:false,reason:'other-group',by:owners.get(row.id)});
			else if (row.on) owners.set(row.id,provider);
		}
		const claim = (id:string, reason:'alias'|'kept', by?:string) => {
			const row=indexed.get(id); if (!row) return;
			if (reason==='alias' && by) (row.aliases ??= []).push(by);
			if (reason==='kept') row.kept = by ?? true;
			if (!row.on) Object.assign(row,{on:true,reason,by});
			if (custom) owners.set(id,provider);
		};
		for (const def of cfg.aliases ?? []) {
			if (def.provider!==provider) continue;
			const r=resolveAlias(def,candidates,excludes,available);
			if (!custom && cfg.builtinProviders[provider]?.enabled===false) { r.status='provider off'; delete r.target; }
			else if (s.builtinUnsupportedApi.has(provider) || (custom && s.customUnsupportedApi.has(provider))) { r.status='unavailable'; delete r.target; }
			// Image models are never alias targets: the alias stays unresolved.
			else if (r.target && isImage(r.target)) { r.status='unavailable'; delete r.target; }
			s.aliases.set(def.name,r);
			if (r.target) claim(r.target,'alias',def.name);
			for (const id of r.matches) {
				const row=indexed.get(id), by=excludes.find(p=>globMatch(p,id));
				if (by && row?.reason==='none') Object.assign(row,{reason:'exclude',by});
			}
		}
		if ((!custom && cfg.builtinProviders[provider]?.enabled===false) || (custom ? s.customUnsupportedApi : s.builtinUnsupportedApi).has(provider)) return;
		for (const k of kept) if (k.provider===provider && candidates.includes(k.id) && available(k.id)) {
			const by = excludes.find(p=>globMatch(p,k.id));
			const row = indexed.get(k.id);
			if (!row) continue;
			row.kept = k.alias ?? true;
			if (!by) claim(k.id,'kept',k.alias);
			else if (row.reason==='none') Object.assign(row,{reason:'exclude',by});
		}
	}
	for (const [provider,rows] of s.builtin) visit(provider,rows,[...new Set(d.builtinProviders.filter(p=>p.name===provider).flatMap(p=>p.models.map(m=>m.id)))],false);
	for (const group of [...s.custom.keys()].sort()) visit(group,s.custom.get(group)!,[...pool].filter(([,api])=>apiCompatible(cfg.customProviders[group]!.api,api)).map(([id])=>id),true);
	// A group may have been visited before the non-manual owner was known.
	for (const [group,rows] of s.custom) for (const row of rows) {
		const owner=owners.get(row.id);
		if (owner && owner!==group && (row.reason==='none' || row.reason==='exclude')) {
			// Preserve an earlier group's actionable exact exclude in the legacy picker.
			if (row.by===row.id && group<owner && !explicitOwner.has(row.id)) continue;
			Object.assign(row,{on:false,reason:'other-group',by:owner});
		}
	}
	for (const def of cfg.aliases ?? []) if (!s.aliases.has(def.name)) s.aliases.set(def.name,{status:'no match',matches:[],skipped:[]});
}
