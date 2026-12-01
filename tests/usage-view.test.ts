import { done, plain, test } from "./_env.ts";
import assert from "node:assert/strict";
import { visibleWidth } from "@earendil-works/pi-tui";
import { loadConfig } from "../src/config.ts";
import type { UsageDocument } from "../src/fetch-usage.ts";
import { buildUsageView } from "../src/ui-hub/view-usage.ts";

const doc: UsageDocument = { schemaVersion: 1, generatedAt: new Date().toISOString(), unsupportedProviders: [],
	accounts: ["claude", "codex"].map(provider => ({ provider, account: provider, authIndex: provider, label: `${provider}@test`,
		status: "active", disabled: false, unavailable: false, supported: true, success: 1, failed: 0, lastRequestAt: null,
		groups: [{ id: "five-hour", label: "Session", remainingFraction: 0.5, resetTime: "" }],
	})),
};
function setup(provider = "anthropic", fetchUsage = async () => doc) {
	const view = buildUsageView({ tui: { requestRender() {} }, theme: { fg: (_, s) => s, bold: s => s }, cfg: loadConfig(),
		provider: () => provider, fetchUsage });
	view.onActivate!();
	const text = (height = 16) => view.render(78, height).map(line => {
		assert.equal(visibleWidth(line), 78);
		return plain(line).trimEnd();
	}).filter(Boolean).join("\n");
	return { view, text };
}
const loaded = () => new Promise<void>(resolve => setImmediate(resolve));
await test("Session on Anthropic; loading, then only claude expanded", async () => {
	const { text } = setup();
	assert.match(text(), /^.*Fetching usage…$/);
	await loaded();
	assert.match(text(), /claude@test/); assert.match(text(), /▸ codex/); assert.doesNotMatch(text(), /● codex@test/);
});
await test("Model without quota windows and single group: expand all", async () => {
	const custom = setup("custom"); const single = setup("openai", async () => ({ ...doc, accounts: doc.accounts.slice(0, 1) }));
	await loaded(); assert.match(custom.text(), /codex@test/); assert.match(single.text(), /claude@test/);
});
await test("Collapse and expand from account; cursor follows and windows scroll into view", async () => {
	const { view, text } = setup(); await loaded(); text(); view.handleInput("j");
	assert.match(text(2), /^❯.*claude@test.*\n.*Session/);
	view.handleInput("\x1b[D"); assert.match(text(), /❯ ▸ claude/); assert.doesNotMatch(text(), /● claude@test/);
	view.handleInput("\x1b[C"); assert.match(text(), /❯ ▾ claude/);
	view.handleInput("\r"); assert.doesNotMatch(text(), /● claude@test/);
	view.handleInput(" "); assert.match(text(), /claude@test/);
	view.handleInput("f"); assert.match(text(), /codex@test/);
	view.handleInput("f"); assert.doesNotMatch(text(), /● .*@test/);
	view.reload(); await loaded(); assert.doesNotMatch(text(), /● .*@test/);
});
await test("Fetch failed: single line preserves retry and setup; retry recovers", async () => {
	let calls = 0; const { view, text } = setup("openai", async () => {
		if (!calls++) throw new Error("usage endpoint returned 401\nAuthorization: Bearer private"); return doc;
	});
	await loaded(); assert.match(text(), /^.*Usage fetch failed: HTTP 401.*r retry.*4 Settings$/);
	view.reload(); await loaded(); assert.match(text(), /codex@test/);
});
await test("No accounts: single line with recovery", async () => {
	const { text } = setup("openai", async () => ({ ...doc, accounts: [] }));
	await loaded(); assert.match(text(), /^.*proxy reports no accounts.*r .*4 Settings$/);
});
await test("Legend moved: only key reference explains markers and pace", async () => {
	const { text, view } = setup(); await loaded(); assert.doesNotMatch(text(), /legend:|routes new requests/);
	for (const marker of ["●", "⚠", "⊘", "◆", "↻", "pace"]) assert.ok(view.help().legend.includes(marker), marker);
});
await test("Session provider with no windows still comes first; unmatched provider opens all", async () => {
	const noCodexWindows = async () => ({ ...doc, accounts: doc.accounts.map(a => a.provider === "codex" ? { ...a, groups: [] } : a) });
	const { text } = setup("openai", noCodexWindows); await loaded();
	assert.match(text(), /▾ codex[\s\S]*▸ claude/); assert.match(text(), /● codex@test/);
});
await test("A tall account scrolls to its last window with Down, PgDn and End, and back up", async () => {
	const windows = Array.from({ length: 20 }, (_, i) => ({
		id: `w${i}`, label: `W${String(i + 1).padStart(2, "0")}`, remainingFraction: 0.5, resetTime: "",
	}));
	const tall = async () => ({ ...doc, accounts: [{ ...doc.accounts[0]!, groups: windows }] });
	const H = 13;
	for (const keys of [Array(40).fill("j"), ["\x1b[6~", "\x1b[6~", "\x1b[6~"], ["\x1b[F"]]) {
		const { view, text } = setup("anthropic", tall); await loaded(); text(H);
		for (const k of keys) view.handleInput(k);
		assert.match(text(H), /W20/, `last window reachable with ${JSON.stringify(keys[0])}`);
		for (let i = 0; i < 40; i++) view.handleInput("k");
		assert.match(text(H), /❯ ▾ claude/, "Up returns to the group header");
	}
});
done("usage-view.test.ts");
