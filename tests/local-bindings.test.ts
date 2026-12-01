import {done,test} from './_env.ts';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import assert from 'node:assert/strict';
import {applyAll} from '../src/apply.ts';
import {registerAliasPin} from '../src/aliases.ts';
import {setLogSink} from '../src/log.ts';
import {historyDirectory, readBindings} from '../src/alias-history.ts';
import {loadConfig,saveConfig,setManualMark} from '../src/config.ts';
import {resolveSelection} from '../src/model-filter.ts';
const cfg=loadConfig(); cfg.proxy={endpoint:'https://invalid.test/v1',apiKey:'fake'};
const alias={name:'team/cheap',provider:'openai',pattern:'test-*'}; cfg.aliases=[alias,{...alias,name:'team/fast'}];
const d={builtinProviders:[{name:'openai',models:[]}],customPool:[]};
const serve=(...ids)=>d.builtinProviders[0].models=ids.map(id=>({id,name:id,reasoning:true,input:['text','image'],maxTokens:1234,contextWindow:56789,cost:{input:1,output:2,cacheRead:3,cacheWrite:4}}));
function recorder() {
 const regs=new Map(), events=new Map(), pins=[]; const pi={registerProvider:(n,c)=>regs.set(n,c),unregisterProvider:n=>regs.delete(n),on:(e,h)=>events.set(e,h),setModel:async m=>{pins.push(m);return true;}};
 registerAliasPin(pi); const start=async(reason,provider,id)=>events.get('session_start')({reason},{model:{provider,id},modelRegistry:{find:(provider,id)=>regs.get(provider)?.models.some(m=>m.id===id)?{provider,id}:undefined}});
 return {pi,regs,pins,start};
}
await test('local labels copy target metadata, group by prefix, rename/delete remove obsolete prefix; failed bind cannot dispatch',async()=>{
 serve('test-1');const r=recorder();await applyAll(r.pi,cfg,d);
 const c=r.regs.get('team');assert.deepEqual(c.models.map(m=>m.name),['cheap · now test-1','fast · now test-1']);
 for(const key of ['reasoning','input','cost','maxTokens','contextWindow'])assert.deepEqual(c.models[0][key],r.regs.get('openai').models[0][key]);
 assert.throws(()=>c.streamSimple(),/alias/i); // deliberately has no transport, even if Pi retains a stale Model
 cfg.aliases=[{...alias,name:'other/small'}];await applyAll(r.pi,cfg,d);assert.equal(r.regs.has('team'),false);assert.ok(r.regs.has('other'));
 cfg.aliases=[];await applyAll(r.pi,cfg,d);assert.equal(r.regs.has('other'),false);
});
await test('only successful bindings survive advancement/restart; proxy switch and exact opt-out isolate history',async()=>{
 cfg.aliases=[alias];serve('test-1');let r=recorder();await applyAll(r.pi,cfg,d);await r.start('startup','team','cheap');assert.deepEqual(r.pins,[{provider:'openai',id:'test-1'}]);
 serve('test-1','test-2');await applyAll(r.pi,cfg,d);serve('test-1','test-2','test-3');r=recorder();await applyAll(r.pi,cfg,d);
 const rows=()=>resolveSelection(cfg,d).builtin.get('openai');assert.equal(rows().find(r=>r.id==='test-1').reason,'kept');assert.equal(rows().find(r=>r.id==='test-1').by,'team/cheap');assert.equal(rows().find(r=>r.id==='test-2').on,false);
 await r.start('resume','openai','test-1');assert.deepEqual(r.pins,[]);
 cfg.builtinProviders.openai={enabled:true,models:[],exclude:['test-1']};await applyAll(r.pi,cfg,d);assert.equal(rows().find(r=>r.id==='test-1').on,false);
 delete cfg.builtinProviders.openai;cfg.proxy.apiKey='different';await applyAll(r.pi,cfg,d);assert.equal(rows().find(r=>r.id==='test-1').on,false);
});
await test('unresolved requests produce no extension warning, no switch and no network',async()=>{
 const notices=[],old=globalThis.fetch;let forwards=0;globalThis.fetch=async()=>{forwards++;throw Error('unexpected network');};setLogSink({notify:(msg,level)=>{if(level==='warning')notices.push(msg);}});
 try {cfg.aliases=[alias];serve('unrelated');const r=recorder();await applyAll(r.pi,cfg,d);assert.equal(r.regs.has('team'),false);
 await r.start('startup','unknown','unknown');assert.equal(forwards,0);assert.deepEqual(notices,[]);assert.deepEqual(r.pins,[]);
 } finally {setLogSink(null);globalThis.fetch=old;}
});
await test('two independent Pi processes retain both concrete selections across restart',async()=>{
 const run=promisify(execFile); await Promise.all(['worker-1','worker-2'].map(id=>run(process.execPath,['--experimental-strip-types','tests/alias-binding-child.ts',id])));
 cfg.proxy={endpoint:'https://race.invalid/v1',apiKey:'fake'};cfg.aliases=[{...alias,pattern:'worker-*'}]; serve('worker-1','worker-2','worker-3');const r=recorder();await applyAll(r.pi,cfg,d);
 assert.deepEqual(resolveSelection(cfg,d).builtin.get('openai').map(r=>[r.id,r.reason]),[['worker-1','kept'],['worker-2','kept'],['worker-3','alias']]);
});
await test('a saved hand-off suppresses retention after restart without deleting its successful binding',async()=>{
 const c=loadConfig(); c.proxy={endpoint:'https://retention.invalid/v1',apiKey:'fake'}; c.aliases=[alias];
 c.builtinProviders.openai={enabled:true,models:[]}; serve('test-1'); const running=recorder();
 await applyAll(running.pi,c,d);await running.start('startup','team','cheap');
 const dir=historyDirectory(c.proxy.endpoint,c.proxy.apiKey), original=readBindings(dir,true);
 assert.deepEqual(original,[{provider:'openai',id:'test-1',alias:alias.name}]);
 serve('test-1','test-2');await applyAll(running.pi,c,d);
 assert.deepEqual(running.pins,[{provider:'openai',id:'test-1'}]);
 setManualMark(c.builtinProviders.openai,'test-1','off');saveConfig(c);
 const cold=()=>promisify(execFile)(process.execPath,['--experimental-strip-types','tests/alias-restart-child.ts',JSON.stringify(d)]).then(r=>JSON.parse(r.stdout));
 assert.deepEqual(await cold(),['test-2']);
 const restarted=recorder(), loaded=loadConfig(), fresh=structuredClone(d);
 await applyAll(restarted.pi,loaded,fresh);
 assert.deepEqual(restarted.regs.get('openai').models.map(m=>m.id),['test-2']);
 assert.deepEqual(readBindings(dir,true),original);
 setManualMark(loaded.builtinProviders.openai,'test-1','follow'); saveConfig(loaded);
 assert.deepEqual(await cold(),['test-1','test-2']);
 await applyAll(restarted.pi,loadConfig(),fresh);
 assert.equal(resolveSelection(loaded,fresh).builtin.get('openai').find(r=>r.id==='test-1').reason,'kept');
 await restarted.start('resume','openai','test-1'); assert.deepEqual(restarted.pins,[]);
 assert.deepEqual(readBindings(dir,true),original);
});
done('local-bindings');
