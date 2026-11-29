// Pinning `latest/*` to the concrete model per session.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";

import {
	applyAliases,
	buildAliasProvider,
	type ModelRef,
	type RegisteredProvider,
	registerAliasPin,
} from "../src/aliases.ts";
import { setLogSink } from "../src/log.ts";

const notes: Array<{ message: string; level: string | undefined }> = [];
setLogSink({ notify: (message, level) => notes.push({ message, level }) });

/** Catalogue state: which concrete opus is newest right now. */
function resolveOpusTo(id: string): void {
	const registered = new Map<string, RegisteredProvider>([
		[
			"anthropic",
			{
				baseUrl: "https://proxy.example",
				api: "anthropic-messages",
				models: [
					{
						id,
						name: id,
						reasoning: true,
						input: ["text"],
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						contextWindow: 1_000_000,
						maxTokens: 64_000,
					},
				],
				upstream: new Map([[id, ["claude"]]]),
			},
		],
	]);
	const pi = { registerProvider() {}, unregisterProvider() {} };
	applyAliases(
		pi,
		buildAliasProvider(
			[{ alias: "opus", model: id, provider: "claude" }],
			registered,
			"sk",
		),
	);
}

/**
 * A minimal host: one session whose model is changed by setModel, which then
 * emits model_select to every handler — the way Pi's AgentSession does.
 */
function fakeHost(initial: ModelRef, known: string[]) {
	const handlers: Record<string, Array<(e: any, c: any) => Promise<void>>> = {};
	const setCalls: ModelRef[] = [];
	const ctx = {
		model: initial as ModelRef | undefined,
		modelRegistry: {
			find(provider: string, id: string) {
				return known.includes(`${provider}/${id}`)
					? ({ provider, id } as any)
					: undefined;
			},
		},
	};
	const emit = async (event: string, payload: unknown) => {
		for (const h of handlers[event] ?? []) await h(payload, ctx);
	};
	const pi = {
		on(event: string, h: (e: any, c: any) => Promise<void>) {
			(handlers[event] ??= []).push(h);
		},
		async setModel(model: ModelRef) {
			setCalls.push({ provider: model.provider, id: model.id });
			if (setCalls.length > 10) throw new Error("recursion");
			const previousModel = ctx.model;
			ctx.model = model;
			await emit("model_select", { model, previousModel, source: "set" });
			return true;
		},
	};
	registerAliasPin(pi as any);
	return { ctx, setCalls, emit };
}

const OPUS_55 = { provider: "anthropic", id: "claude-opus-5-5" };
const OPUS_56 = { provider: "anthropic", id: "claude-opus-5-6" };
const LATEST_OPUS = { provider: "latest", id: "opus" };
const KNOWN = ["anthropic/claude-opus-5-5", "anthropic/claude-opus-5-6"];

await test("new session with alias default runs on the concrete model", async () => {
	resolveOpusTo("claude-opus-5-5");
	const host = fakeHost(LATEST_OPUS, KNOWN);
	await host.emit("session_start", { reason: "new" });
	assert.deepEqual(host.ctx.model, OPUS_55);
	assert.deepEqual(host.setCalls, [OPUS_55], "exactly one switch: no recursion");
});

await test("startup and fork pin too", async () => {
	for (const reason of ["startup", "fork"]) {
		const host = fakeHost(LATEST_OPUS, KNOWN);
		await host.emit("session_start", { reason });
		assert.deepEqual(host.ctx.model, OPUS_55, reason);
	}
});

await test("pinned session stays when a newer model appears; resume keeps it", async () => {
	resolveOpusTo("claude-opus-5-5");
	const host = fakeHost(LATEST_OPUS, KNOWN);
	await host.emit("session_start", { reason: "new" });
	resolveOpusTo("claude-opus-5-6");
	// The session file now holds claude-opus-5-5; resuming restores it.
	await host.emit("session_start", { reason: "resume" });
	await host.emit("session_start", { reason: "reload" });
	assert.deepEqual(host.ctx.model, OPUS_55);
	assert.equal(host.setCalls.length, 1);
});

await test("next new session gets the newest model", async () => {
	resolveOpusTo("claude-opus-5-6");
	const host = fakeHost(LATEST_OPUS, KNOWN);
	await host.emit("session_start", { reason: "new" });
	assert.deepEqual(host.ctx.model, OPUS_56);
});

await test("selecting the alias with /model switches to the concrete model", async () => {
	resolveOpusTo("claude-opus-5-5");
	const host = fakeHost({ provider: "openai", id: "gpt-6.1-sol" }, KNOWN);
	host.ctx.model = LATEST_OPUS;
	await host.emit("model_select", { model: LATEST_OPUS, source: "set" });
	assert.deepEqual(host.ctx.model, OPUS_55);
	assert.deepEqual(host.setCalls, [OPUS_55], "no recursion");
});

await test("concrete models are left alone", async () => {
	const host = fakeHost(OPUS_55, KNOWN);
	await host.emit("session_start", { reason: "new" });
	await host.emit("model_select", { model: OPUS_55, source: "cycle" });
	assert.equal(host.setCalls.length, 0);
});

await test("unresolved alias: model unchanged, warning names the alias", async () => {
	notes.length = 0;
	const fable = { provider: "latest", id: "fable" };
	const host = fakeHost(fable, KNOWN);
	await host.emit("session_start", { reason: "new" });
	assert.deepEqual(host.ctx.model, fable);
	assert.equal(host.setCalls.length, 0);
	assert.equal(notes.length, 1);
	assert.equal(notes[0]!.level, "warning");
	assert.ok(notes[0]!.message.includes("latest/fable"), notes[0]!.message);
});

await test("resolved but unavailable model: unchanged, warned", async () => {
	notes.length = 0;
	resolveOpusTo("claude-opus-5-5");
	const host = fakeHost(LATEST_OPUS, []);
	await host.emit("session_start", { reason: "new" });
	assert.deepEqual(host.ctx.model, LATEST_OPUS);
	assert.ok(notes[0]?.message.includes("latest/opus"));
});

done("alias-pin.test.ts");
