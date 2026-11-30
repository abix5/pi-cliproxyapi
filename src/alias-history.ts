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
export function readBindings(dir:string, owned: boolean): RetainedModel[] {
	if (!existsSync(dir)) return [];
	const upgrade = join(dir, "upgrade.json");
	const seed: RetainedModel[] = owned && existsSync(upgrade) ? JSON.parse(readFileSync(upgrade, "utf8")).seed : [];
	return seed.concat(readdirSync(dir).sort().filter(n=>/^bound-[a-f0-9]{64}\.json$/.test(n)).map(n=>JSON.parse(readFileSync(join(dir,n),'utf8'))));
}

// The draft UI reads the snapshot used by apply, not the filesystem or a key command on each keystroke.
const snapshots = new WeakMap<Discovery,{endpoint:string; keySource:string; kept:RetainedModel[]}>();
export function rememberBindings(d:Discovery,cfg:ProxyConfig,kept:RetainedModel[]) {
	snapshots.set(d,{endpoint:cfg.proxy.endpoint,keySource:cfg.proxy.apiKey,kept});
}
export function previewBindings(d:Discovery,cfg:ProxyConfig): readonly RetainedModel[] {
	const snap=snapshots.get(d);
	return snap && snap.endpoint===cfg.proxy.endpoint && snap.keySource===cfg.proxy.apiKey ? snap.kept : [];
}
