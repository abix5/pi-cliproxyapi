import type { ExtensionAPI, ProviderConfig, ProviderModelConfig } from '@earendil-works/pi-coding-agent';
import type { ModelRef, PinApi, RegisteredProvider } from './aliases.ts';
import type { LocalAlias } from './config.ts';
import type { Selection } from './model-filter.ts';

interface Picker { fetchedAt:number; dir: string; targets: Map<string,ModelRef>; prefixes:Set<string> }
const pickers = new WeakMap<object,Picker>();
export const localPicker = (pi:PinApi) => pickers.get(pi);

export function reconcilePicker(pi:ExtensionAPI, defs:LocalAlias[]|undefined, selection:Selection, registered:Map<string,RegisteredProvider>, dir:string, fetchedAt=Date.now()) {
	const groups=new Map<string,ProviderModelConfig[]>(), targets=new Map<string,ModelRef>();
	for (const a of defs ?? []) {
		const target=selection.aliases.get(a.name)?.target;
		const model=registered.get(a.provider)?.models.find(m=>m.id===target);
		const [prefix,id]=a.name.split('/');
		if (!target || !model || !prefix || !id || registered.has(prefix)) continue;
		const models=groups.get(prefix) ?? []; groups.set(prefix,models);
		// Do not inherit the target's transport or credentials. Even a stale picker
		// object retained by Pi after a failed pin has no network implementation.
		models.push({id,name:`${id} · now ${target}`,input:model.input,cost:model.cost,contextWindow:model.contextWindow,maxTokens:model.maxTokens,reasoning:model.reasoning,thinkingLevelMap:model.thinkingLevelMap});
		targets.set(a.name,{provider:a.provider,id:target});
	}
	for (const prefix of pickers.get(pi)?.prefixes ?? []) if (!groups.has(prefix) && !registered.has(prefix)) pi.unregisterProvider(prefix);
	if (defs===undefined) pickers.delete(pi);
	else pickers.set(pi,{fetchedAt,dir,targets,prefixes:new Set(groups.keys())});
	for (const [prefix,models] of groups) {
		const config:ProviderConfig={name:prefix,baseUrl:'local-alias:unroutable',apiKey:'local-picker',api:`pi-cliproxyapi-picker:${prefix}`,models,streamSimple:()=>{throw new Error('Local alias has no transport; select a resolved concrete model.');}};
		pi.registerProvider(prefix,config);
	}
	return groups;
}
