import assert from "node:assert/strict";
import type { UsageAccount, UsageDocument } from "../src/fetch-usage.ts";
import { providerAggregates, renderQuotaSegment } from "../src/status-quota.ts";
import { done, test } from "./_env.ts";

const account = (authIndex: string, fraction: number, active: boolean): UsageAccount => ({
	provider: "claude", account: authIndex, label: authIndex, authIndex, disabled: false,
	unavailable: false, supported: true, status: "active", success: 0, failed: 0, lastRequestAt: null,
	routing: { active }, groups: ["five-hour", "seven-day", "seven-day-fable"].map(id => ({
		id, label: id, remainingFraction: id.endsWith("fable") ? 0.01 : fraction, resetTime: "",
	})),
});
for (const [mode, expected] of [["bound", 29], ["tier", 42], ["max", 93]] as const) {
	await test(`${mode}: provider aggregates match footer, without model-specific windows`, () => {
		const doc: UsageDocument = { schemaVersion: 1, generatedAt: "", unsupportedProviders: [],
			accounts: [account("a", 0.29, false), account("b", 0.42, mode !== "max"), account("c", 0.93, false)],
			...(mode === "bound" ? { session: { status: "bound", authIndex: "a" } } : {}),
		};
		const { w5, w7 } = providerAggregates(doc, "claude");
		const footer = renderQuotaSegment(doc, "anthropic", { fg: (_, s) => s }, "claude-opus")!;
		for (const [label, w] of [["5h", w5], ["7d", w7]] as const) {
			assert.equal(Math.round(w!.fraction * 100), expected);
			assert.match(footer, new RegExp(`${label} .${expected}\\b`));
		}
	});
}
done("usage-aggregates.test.ts");
