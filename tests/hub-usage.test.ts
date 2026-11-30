import { DAY, done, HOUR, MIN, plain, test } from "./_env.ts";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { loadConfig } from "../src/config.ts";
import { clearUsageCache, type UsageAccount, type UsageDocument } from "../src/fetch-usage.ts";
import { buildHub } from "../src/ui-hub/hub.ts";

const now = Date.parse("2026-11-30T10:00:00Z");
Date.now = () => now;
const at = (delta: number) => new Date(now + delta).toISOString();
function account(label: string, provider: string, five: number, week: number): UsageAccount {
	return { account: label, label, provider, authIndex: label, status: "active", disabled: false, unavailable: false,
		supported: true, priority: 100, weight: 3, success: 12, failed: 1, lastRequestAt: at(-MIN),
		groups: [{ id: "five-hour", label: "5h Session", remainingFraction: five, resetTime: at(4 * HOUR + 40 * MIN) },
			{ id: "seven-day", label: "7d Weekly", remainingFraction: week, resetTime: at(2 * DAY + 4 * HOUR) }] };
}
const a = account("A", "claude", .80, .18), b = account("B", "claude", .22, .95);
const active = { ...account("routing", "codex", .55, .81), routing: { active: true, share: .75 } };
const bound = { ...account("bound", "codex", .31, .42), weight: 1, routing: { active: true, share: .25 } };
const off = { ...bound, label: "paused", authIndex: "paused", disabled: true, routing: undefined };
const snap: UsageDocument = { schemaVersion: 1, generatedAt: at(0), unsupportedProviders: [], accounts: [b, a, active, bound, off],
	routing: { strategy: "weighted-round-robin" }, session: { status: "bound", authIndex: "bound" } };
function hub(snapshot = snap, provider = "openai") {
	clearUsageCache();
	globalThis.fetch = async () => Response.json(snapshot);
	const cfg = loadConfig(); cfg.proxy.apiKey = "test-key"; cfg.proxy.endpoint = "http://proxy.test/v1";
	const component = buildHub({ cfg, ctx: { model: { provider }, sessionManager: { getSessionId: () => "fixture" } } as unknown as ExtensionCommandContext,
		pi: {} as ExtensionAPI, tui: { rows: 24, requestRender() {} }, theme: { fg: (_, x) => x, bold: x => x }, done() {},
		discovery: { source: "well-known", upstreamTotal: 0, builtinProviders: [], upstreamVersion: null, serverDiscoveryExcludes: [], customPool: [] } });
	const key = (k: string) => component.handleInput(k);
	key("3");
	return { key, render(name?: string) {
		const lines = component.render(80).map(plain); assert.equal(lines.length, 18, "overlay at terminal height 24");
		for (const line of lines) assert.equal(visibleWidth(line), 80);
		const text = lines.join("\n");
		if (name && process.env.USAGE_RENDER_DIR) writeFileSync(join(process.env.USAGE_RENDER_DIR, `6-${name}.txt`), text + "\n");
		return text;
	} };
}
const loaded = () => new Promise<void>(resolve => setImmediate(resolve));
await test("80×24: session-first groups, compact routing and pinned selection; f and v", async () => {
	const h = hub(); await loaded(); const normal = h.render("normal");
	assert.match(normal, /Usage.*as of 10:00.*◆.*session/); assert.match(normal, /▾ codex[\s\S]*▸ claude/);
	assert.match(normal, /routing.*serves new requests.*75%/); assert.match(normal, /◆.*bound.*serves new requests.*25%/);
	assert.doesNotMatch(normal.split("Selected")[0]!, /priority|12 ok|paused/);
	assert.match(normal, /▸ claude.*2 accounts.* A .*5h 80% ↻4:40.*7d 18% ↻2д4ч/);
	h.key("j"); assert.match(h.render(), /Selected[\s\S]*routing.*priority 100.*12 ok.*1 failed.*09:59/);
	h.key("\x1b[D"); assert.match(h.render("collapsed"), /❯ ▸ codex/);
	h.key("f"); h.key("v"); h.key("j"); const details = h.render("details");
	assert.match(details.split("Selected")[0]!, /priority 100.*weight 3/);
	h.key("j"); h.key("j"); assert.match(h.render(), /❯.*paused[\s\S]*Selected[\s\S]*paused/);
	h.key("v"); assert.doesNotMatch(h.render(), /paused/);
});
await test("80×24: folded provider never borrows a missing window", async () => {
	const h = hub({ ...snap, accounts: [active, { ...a, groups: [a.groups![1]!] }, { ...b, groups: [b.groups![0]!] }] });
	await loaded(); const header = h.render().split("\n").find(line => line.includes("▸ claude"))!;
	assert.match(header, / A .*7d 18%/); assert.doesNotMatch(header, /5h/);
});
await test("80×24: unsupported provider and complete wrapped, redacted account error in details", async () => {
	const error = `Bearer hidden-key;${"e".repeat(200)}:end`;
	const h = hub({ ...snap, accounts: [{ ...a, supported: false, groups: [] }, { ...active, error, groups: [] }] }, "local");
	await loaded(); assert.match(h.render(), /▾ claude[\s\S]*provider not quota-aware[\s\S]*▾ codex/);
	h.key("v"); h.key("\x1b[F"); const screen = h.render();
	assert.match(screen, /⚠.*routing/); assert.doesNotMatch(screen, /hidden-key/);
	assert.ok(screen.replace(/[│\s]/g, "").includes(`Bearer[redacted];${"e".repeat(200)}:end`));
	assert.match(screen, /Selected[\s\S]*routing/);
});
done("hub-usage.test.ts");
