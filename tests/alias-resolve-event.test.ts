// Public alias resolution query on Pi's shared extension event bus.
import { done, test } from './_env.ts';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { applyAll } from '../src/apply.ts';
import { RESOLVE_ALIAS_CHANNEL, registerAliasResolveQuery } from '../src/aliases.ts';
import { loadConfig } from '../src/config.ts';

const cfg = loadConfig(); cfg.proxy = { endpoint: 'https://invalid.test/v1', apiKey: 'fake' };
cfg.aliases = [{ name: 'latest/opus', provider: 'anthropic', pattern: 'claude-opus-*' }];
const d = { builtinProviders: [{ name: 'anthropic', models: [] as unknown[] }], customPool: [] };
const serve = (...ids: string[]) => d.builtinProviders[0]!.models = ids.map(id => ({ id, name: id, reasoning: true, input: ['text'], maxTokens: 1, contextWindow: 1, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }));

function host() {
	const bus = new EventEmitter(); let switches = 0;
	const pi = { registerProvider: () => {}, unregisterProvider: () => {}, on: () => {}, setModel: async () => { switches++; return true; },
		events: { on: (c: string, h: (x: unknown) => void) => { bus.on(c, h); }, emit: (c: string, x: unknown) => { bus.emit(c, x); } } };
	registerAliasResolveQuery(pi);
	const ask = (alias: unknown) => { const answers: unknown[] = []; pi.events.emit(RESOLVE_ALIAS_CHANNEL, { alias, respond: (r: unknown) => answers.push(r) }); return answers; };
	return { pi, ask, switches: () => switches };
}

await test('answers synchronously, exactly once, with the current concrete target and no side effects', async () => {
	const old = globalThis.fetch; let network = 0; globalThis.fetch = async () => { network++; throw Error('unexpected network'); };
	try {
		serve('claude-opus-5-5'); const h = host(); await applyAll(h.pi as never, cfg, d as never);
		assert.deepEqual(h.ask('latest/opus'), [{ provider: 'anthropic', id: 'claude-opus-5-5' }]);
		for (const name of ['anthropic/claude-opus-5-5', 'latest/nope', 'latest', '/x', 'latest/']) assert.deepEqual(h.ask(name), [null], name);
		serve('claude-opus-5-5', 'claude-opus-5-6'); await applyAll(h.pi as never, cfg, d as never);
		assert.deepEqual(h.ask('latest/opus'), [{ provider: 'anthropic', id: 'claude-opus-5-6' }]);
		assert.equal(h.switches(), 0); assert.equal(network, 0);
	} finally { globalThis.fetch = old; }
});

await test('unresolved alias answers null; malformed payloads are ignored without throwing', async () => {
	serve('unrelated'); const h = host(); await applyAll(h.pi as never, cfg, d as never);
	assert.deepEqual(h.ask('latest/opus'), [null]);
	assert.deepEqual(h.ask(42), []);
	for (const bad of [undefined, null, 'x', { alias: 'latest/opus' }, { alias: 'latest/opus', respond: 'no' }])
		assert.doesNotThrow(() => h.pi.events.emit(RESOLVE_ALIAS_CHANNEL, bad));
	assert.doesNotThrow(() => h.pi.events.emit(RESOLVE_ALIAS_CHANNEL, { alias: 'latest/opus', respond: () => { throw Error('caller bug'); } }));
});
done('alias-resolve-event');
