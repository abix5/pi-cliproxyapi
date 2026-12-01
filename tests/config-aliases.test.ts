import { done, test } from './_env.ts';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { CONFIG_PATH, loadConfig, saveConfig } from '../src/config.ts';

const disk = () => JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
const cheap = { name: 'cheap', provider: 'anthropic', pattern: 'claude-haiku-*' };
await test('fresh config owns an empty list; legacy unrelated save stays pending', () => {
  const fresh = loadConfig();
  saveConfig(fresh);
  assert.deepEqual(disk().aliases, []);
  const legacy = disk(); delete legacy.aliases;
  writeFileSync(CONFIG_PATH, JSON.stringify(legacy));
  const pending = loadConfig(); assert.equal(Object.hasOwn(pending, 'aliases'), false);
  saveConfig(pending); assert.equal(Object.hasOwn(disk(), 'aliases'), false);
});
await test('local roundtrip normalizes bare names and preserves unrelated settings even without a target', () => {
  const cfg = loadConfig(); cfg.aliases = [cheap]; cfg.refreshIntervalMinutes = 17;
  saveConfig(cfg); assert.deepEqual(disk().aliases, [{ ...cheap, name: 'latest/cheap' }]);
  assert.deepEqual(loadConfig().aliases, disk().aliases); assert.equal(loadConfig().refreshIntervalMinutes, 17);
  cfg.aliases = []; saveConfig(cfg); assert.deepEqual(loadConfig().aliases, []);
});
await test('invalid alias collisions cannot overwrite the config', () => {
  const cfg = loadConfig(); cfg.customProviders.private = { api: 'openai-completions', models: [] };
  for (const name of ['latest/cheap', 'anthropic/opus', 'private/small']) {
    const before = readFileSync(CONFIG_PATH, 'utf8');
    assert.throws(() => saveConfig({ ...cfg, aliases: [cheap, { ...cheap, name }] }), /duplicate|prefix/i);
    assert.equal(readFileSync(CONFIG_PATH, 'utf8'), before);
  }
});
done('config-aliases');
