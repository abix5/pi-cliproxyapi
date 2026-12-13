// Public alias resolution query on Pi's shared extension event bus.
import { done, test } from './_env.ts';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { applyAll } from '../src/apply.ts';
import { applyAliases, buildAliasProvider, RESOLVE_ALIAS_CHANNEL, registerAliasPin, registerAliasResolveQuery, type ModelRef, type RegisteredProvider } from '../src/aliases.ts';
import { historyDirectory, readBindings } from '../src/alias-history.ts';
import { loadConfig } from '../src/config.ts';

const cfg = loadConfig(); cfg.proxy = { endpoint: 'https://invalid.test/v1', apiKey: 'fake' };
cfg.aliases = [{ name: 'latest/opus', provider: 'anthropic', pattern: 'claude-opus-*' }];
const d = { builtinProviders: [{ name: 'anthropic', models: [] as unknown[] }], customPool: [] };
const serve = (...ids: string[]) => d.builtinProviders[0]!.models = ids.map(id => ({ id, name: id, reasoning: true, input: ['text'], maxTokens: 1, contextWindow: 1, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }));

/** A host with a live registry (`known`), the real pin, the query and an event bus. */
function host(known: Set<string>, noAuth: Set<string> = new Set(), bus: { on(c: string, h: (x: unknown) => void): void; emit(c: string, x: unknown): void } = (() => { const e = new EventEmitter(); return { on: (c: string, h: (x: unknown) => void) => { e.on(c, h); }, emit: (c: string, x: unknown) => { e.emit(c, x); } }; })()) {
	const handlers = new Map<string, (e: unknown, c: unknown) => Promise<void>>(); const pins: ModelRef[] = [];
	const registry = { find: (provider: string, id: string) => known.has(`${provider}/${id}`) ? { provider, id } : undefined,
		hasConfiguredAuth: (m: ModelRef) => !noAuth.has(`${m.provider}/${m.id}`) };
	const pi = { registerProvider: () => {}, unregisterProvider: () => {}, on: (e: string, h: (e: unknown, c: unknown) => Promise<void>) => { handlers.set(e, h); },
		setModel: async (m: ModelRef) => { if (!registry.hasConfiguredAuth(m)) return false; pins.push({ provider: m.provider, id: m.id }); return true; }, events: bus };
	registerAliasPin(pi as never); registerAliasResolveQuery(pi, () => registry);
	const ask = (alias: unknown) => { const answers: unknown[] = []; bus.emit(RESOLVE_ALIAS_CHANNEL, { alias, respond: (r: unknown) => answers.push(r) }); return answers; };
	const select = async (provider: string, id: string) => { pins.length = 0; await handlers.get('model_select')!({ model: { provider, id } }, { model: { provider, id }, modelRegistry: registry }); return pins[0] ?? null; };
	return { pi, ask, select, pins };
}

await test('local alias: same answer the pin binds, synchronously, once, without switching, binding or network', async () => {
	const old = globalThis.fetch; let network = 0; globalThis.fetch = async () => { network++; throw Error('unexpected network'); };
	try {
		const known = new Set(['anthropic/claude-opus-5-5', 'latest/opus']); serve('claude-opus-5-5'); const h = host(known); await applyAll(h.pi as never, cfg, d as never);
		const dir = historyDirectory(cfg.proxy.endpoint, cfg.proxy.apiKey); const before = JSON.stringify(readBindings(dir, true));
		assert.deepEqual(h.ask('latest/opus'), [{ provider: 'anthropic', id: 'claude-opus-5-5' }]);
		assert.deepEqual(h.pins, []); assert.equal(JSON.stringify(readBindings(dir, true)), before);
		assert.deepEqual(await h.select('latest', 'opus'), { provider: 'anthropic', id: 'claude-opus-5-5' });
		for (const name of ['anthropic/claude-opus-5-5', 'latest/nope', 'latest', '/x', 'latest/']) assert.deepEqual(h.ask(name), [null], name);
		serve('claude-opus-5-5', 'claude-opus-5-6'); known.add('anthropic/claude-opus-5-6'); await applyAll(h.pi as never, cfg, d as never);
		assert.deepEqual(h.ask('latest/opus'), [{ provider: 'anthropic', id: 'claude-opus-5-6' }]);
		assert.deepEqual(await h.select('latest', 'opus'), { provider: 'anthropic', id: 'claude-opus-5-6' });
		assert.equal(network, 0);
	} finally { globalThis.fetch = old; }
});

await test('an alias no longer in the live registry answers null even though its target is', async () => {
	serve('claude-opus-5-5'); const h = host(new Set(['anthropic/claude-opus-5-5'])); await applyAll(h.pi as never, cfg, d as never);
	assert.deepEqual(h.ask('latest/opus'), [null]);
});

await test('a target missing from the live registry answers null, matching a pin that binds nothing', async () => {
	serve('claude-opus-5-5'); const h = host(new Set(['latest/opus'])); await applyAll(h.pi as never, cfg, d as never);
	assert.deepEqual(h.ask('latest/opus'), [null]); assert.equal(await h.select('latest', 'opus'), null);
});

await test('legacy bridge alias (no local picker): answer matches the pin, null when absent from the registry', async () => {
	const registered = new Map<string, RegisteredProvider>([['anthropic', { baseUrl: 'https://proxy.example', api: 'anthropic-messages',
		models: [{ id: 'claude-opus-5-5', name: 'claude-opus-5-5', reasoning: true, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1, maxTokens: 1 }],
		upstream: new Map([['claude-opus-5-5', ['claude']]]) }]]);
	applyAliases({ registerProvider() {}, unregisterProvider() {} } as never, buildAliasProvider([{ alias: 'opus', model: 'claude-opus-5-5', provider: 'claude' }], registered, 'sk'));
	const h = host(new Set(['anthropic/claude-opus-5-5', 'latest/opus']));
	assert.deepEqual(h.ask('latest/opus'), [{ provider: 'anthropic', id: 'claude-opus-5-5' }]);
	assert.deepEqual(await h.select('latest', 'opus'), { provider: 'anthropic', id: 'claude-opus-5-5' });
	const miss = host(new Set(['latest/opus'])); assert.deepEqual(miss.ask('latest/opus'), [null]); assert.equal(await miss.select('latest', 'opus'), null);
});

await test('a listed target without credentials answers null, matching a pin Pi refuses', async () => {
	serve('claude-opus-5-5'); const h = host(new Set(['anthropic/claude-opus-5-5', 'latest/opus']), new Set(['anthropic/claude-opus-5-5'])); await applyAll(h.pi as never, cfg, d as never);
	assert.deepEqual(h.ask('latest/opus'), [null]); assert.equal(await h.select('latest', 'opus'), null);
});

await test('before the first session event the query answers null', () => {
	const e = new EventEmitter(); const bus = { on: (c: string, f: (x: unknown) => void) => { e.on(c, f); }, emit: (c: string, x: unknown) => { e.emit(c, x); } };
	registerAliasResolveQuery({ events: bus }, () => undefined);
	const got: unknown[] = []; bus.emit(RESOLVE_ALIAS_CHANNEL, { alias: 'latest/opus', respond: (r: unknown) => got.push(r) }); assert.deepEqual(got, [null]);
});

await test('malformed payloads, throwing accessors and throwing responders never escape the handler', async () => {
	const h = host(new Set());
	assert.deepEqual(h.ask(42), []);
	const hostile = { get alias(): string { throw Error('getter'); }, respond: () => {} };
	for (const bad of [undefined, null, 'x', { alias: 'latest/opus' }, { alias: 'latest/opus', respond: 'no' }, hostile, { alias: 'latest/opus', respond: () => { throw Error('caller bug'); } }])
		assert.doesNotThrow(() => h.pi.events.emit(RESOLVE_ALIAS_CHANNEL, bad));
	let unhandled = 0; const count = () => { unhandled++; }; process.on('unhandledRejection', count);
	try {
		h.pi.events.emit(RESOLVE_ALIAS_CHANNEL, { alias: 'latest/opus', respond: async () => { throw Error('async caller bug'); } });
		await new Promise(r => setTimeout(r, 20));
	} finally { process.off('unhandledRejection', count); }
	assert.equal(unhandled, 0);
});

await test('Pi event bus delivers the answer before emit returns', async () => {
	const { createEventBus } = await import('@earendil-works/pi-coding-agent');
	assert.equal(typeof createEventBus, 'function');
	serve('claude-opus-5-5'); const h = host(new Set(['anthropic/claude-opus-5-5', 'latest/opus']), new Set(), createEventBus()); await applyAll(h.pi as never, cfg, d as never);
	assert.deepEqual(h.ask('latest/opus'), [{ provider: 'anthropic', id: 'claude-opus-5-5' }]);
});
done('alias-resolve-event');
