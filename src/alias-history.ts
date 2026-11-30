import { log } from "./log.ts";
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_DIR, type ProxyConfig } from './config.ts';
import type { Discovery } from './fetch-models.ts';
import type { RetainedModel } from './local-alias-selection.ts';

const digest = (s:string) => createHash('sha256').update(s).digest('hex');
export const historyDirectory = (endpoint:string,key:string) => join(CONFIG_DIR,'alias-history',digest(JSON.stringify([endpoint,key])));
/** One immutable entry per binding. Concurrent sessions never replace a shared list. */
export function recordBinding(dir:string, entry: RetainedModel) {
	mkdirSync(dir,{recursive:true,mode:0o700});
	const payload=JSON.stringify(entry), file=join(dir,`bound-${digest(payload)}.json`);
	if (existsSync(file)) return;
	const tmp=`${file}.${randomUUID()}.tmp`;
	try { writeFileSync(tmp,payload,{flag:'wx',mode:0o600,flush:true}); renameSync(tmp,file); }
	finally { rmSync(tmp,{force:true}); }
}
export function isBinding(value: unknown): value is RetainedModel {
	if (!value || typeof value !== 'object') return false;
	const v = value as Partial<RetainedModel>;
	return typeof v.provider === 'string' && typeof v.id === 'string' && (v.alias === undefined || typeof v.alias === 'string');
}
export function readBindings(dir:string, owned: boolean): RetainedModel[] {
	if (!owned || !existsSync(dir)) return [];
	let files: string[];
	try { files = readdirSync(dir).sort(); }
	catch { log.warn('Alias history unavailable · check directory permissions and refresh'); return []; }
	const kept: RetainedModel[] = [];
	for (const n of files) {
		if (n !== 'upgrade.json' && !/^bound-[a-f0-9]{64}\.json$/.test(n)) continue;
		try {
			const doc = JSON.parse(readFileSync(join(dir,n),'utf8'));
			const entries = n === 'upgrade.json' ? doc.seed : [doc];
			if (!Array.isArray(entries) || !entries.every(isBinding)) throw Error();
			kept.push(...entries);
		} catch { log.warn('Ignoring unreadable alias history record · restore from backup and refresh'); }
	}
	return kept;
}

// The draft UI reads the snapshot used by apply, not the filesystem or a key command on each keystroke.
const snapshots = new WeakMap<Discovery,{endpoint:string; keySource:string; kept:RetainedModel[]}>();
export function rememberBindings(d:Discovery,cfg:ProxyConfig,kept:RetainedModel[]) {
	snapshots.set(d,{endpoint:cfg.proxy.endpoint,keySource:cfg.proxy.apiKey,kept});
}
export function hydrateBindings(d:Discovery,cfg:ProxyConfig,dir:string) {
	rememberBindings(d,cfg,readBindings(dir,cfg.aliases !== undefined));
}
export function previewBindings(d:Discovery,cfg:ProxyConfig): readonly RetainedModel[] {
	const snap=snapshots.get(d);
	return snap && snap.endpoint===cfg.proxy.endpoint && snap.keySource===cfg.proxy.apiKey ? snap.kept : [];
}
