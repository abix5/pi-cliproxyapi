// Child of local-bindings.test.ts; inherit its temporary HOME (do not load _env).
import { applyAll } from '../src/apply.ts';
import { registerAliasPin } from '../src/aliases.ts';
import { loadConfig } from '../src/config.ts';
const [id]=process.argv.slice(2), cfg=loadConfig();
cfg.proxy={endpoint:'https://race.invalid/v1',apiKey:'fake'};
cfg.aliases=[{name:'burst/new',provider:'openai',pattern:'worker-*'}];
const d={builtinProviders:[{name:'openai',models:[{id,name:id}]}],customPool:[]};
const events=new Map(); const pi={on:(n,h)=>events.set(n,h),registerProvider(){},unregisterProvider(){},setModel:async()=>true};
registerAliasPin(pi); await applyAll(pi,cfg,d); await events.get('model_select')({model:{provider:'burst',id:'new'}},{modelRegistry:{find:(provider,id)=>({provider,id})}});
