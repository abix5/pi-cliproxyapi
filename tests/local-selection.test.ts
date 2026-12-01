import { done, test } from './_env.ts';
import assert from 'node:assert/strict';
import { applyAll } from '../src/apply.ts';
import { resolveSelection } from '../src/model-filter.ts';
import { loadConfig, saveConfig } from '../src/config.ts';

const alias = { name: 'my/fast', provider: 'openai', pattern: 'gpt-*-sol' };
const ids = ['gpt-6.2-sol', 'gpt-6.10-sol', 'gpt-6-9-sol', 'gpt-7-preview-sol'];
const models = ids.map(id => ({ id, name: id, maxTokens: 99, contextWindow: 1000, reasoning: true, cost: {input:0,output:0,cacheRead:0,cacheWrite:0} }));
const catalogue = { builtinProviders: [{ name: 'openai', models }], customPool: [], aliases: [{ alias:'server',provider:'codex',model:ids[0] }] };
const cfg = loadConfig(); cfg.proxy = { endpoint: 'https://example.invalid/v1', apiKey: 'test' }; cfg.aliases = [alias];
const p = cfg.builtinProviders.openai = { enabled: true, models: [] };
async function check(winner, status, selected) {
  const s = resolveSelection(cfg, catalogue); const a = s.aliases.get(alias.name);
  assert.equal(a?.target, winner); assert.equal(a?.status, status);
  const got = new Map(); await applyAll({ registerProvider:(n,c)=>got.set(n,c.models.map(m=>m.id)), unregisterProvider:()=>{} },cfg,catalogue);
  assert.deepEqual(got.get('openai') ?? [],selected); assert.deepEqual(s.builtin.get('openai')?.filter(r=>r.on).map(r=>r.id),selected);
  assert.equal(got.has('latest'), false); return s;
}
await test('numeric winner, skipped qualifier, fallback and exclude even if explicitly selected', async()=>{
  let s = await check(ids[1],'resolved',[ids[1]]); assert.deepEqual(s.aliases.get(alias.name).skipped,[ids[3]]);
  assert.deepEqual(s.builtin.get('openai').find(r=>r.on).aliases,[alias.name]);
  p.models=[ids[1]]; p.exclude=[ids[1]];
  await check(ids[2],'resolved',[ids[1],ids[2]]);
  p.exclude=['gpt-*']; s=await check(undefined,'all excluded',[ids[1]]); assert.equal(s.aliases.get(alias.name).blockingRule,'gpt-*');
});
await test('disabled survives saving and manual enable resolves; future match and suggestions stay inert',async()=>{
  p.enabled=false; p.models=[]; p.exclude=[]; saveConfig(cfg); assert.equal(loadConfig().builtinProviders.openai.enabled,false);
  await check(undefined,'provider off',[]); p.enabled=true; await check(ids[1],'resolved',[ids[1]]);
  alias.pattern='future-*'; await check(undefined,'no match',[]); cfg.aliases=[]; await check(undefined,undefined,[]);
});
await test('custom pool ownership first explicit then ordinal; alias falls back to compatible unclaimed candidate',async()=>{
  const c={...cfg,aliases:[{...alias, provider:'b',pattern:'gpt-*-sol'}],customProviders:{b:{api:'openai-completions',models:[]},a:{api:'openai-completions',models:[{id:ids[1]}],include:[ids[2]]}}};
  const d={...catalogue,customPool:models.map(m=>({...m,api:'openai-completions'})).concat([{...models[0],id:'gpt-99-sol',api:'anthropic-messages'}])};
  const s=resolveSelection(c,d); assert.equal(s.aliases.get(alias.name).target,ids[0]);
  const got=new Map(); await applyAll({registerProvider:(n,c)=>got.set(n,c.models.map(m=>m.id)),unregisterProvider:()=>{}},c,d);
  assert.deepEqual(got.get('b'),[ids[0]]); assert.deepEqual(got.get('a'),[ids[1],ids[2]]);
});
done('local-selection');
