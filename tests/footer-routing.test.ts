// Footer account choice: lastServed → bound → active routing tier → max.
import { DAY, done, HOUR, MIN, test } from "./_env.ts";

import assert from "node:assert/strict";

import type {
	UsageAccount,
	UsageDocument,
	UsageGroup,
	UsagePace,
	UsageSession,
} from "../src/fetch-usage.ts";
import { sanitizeUsageDocument } from "../src/fetch-usage.ts";
import { renderQuotaSegment } from "../src/status-quota.ts";
import { readUsageCache, writeUsageCache } from "../src/usage-shared-cache.ts";

const NOW = Date.parse("2026-11-30T10:00:00Z");
const at = (ms: number) => new Date(NOW + ms).toISOString();

const theme = { fg: (color: string, text: string) => `«${color}|${text}»` };
const plain = (s: string) => s.replace(/«\w+\|/g, "").replace(/»/g, "");
const ICON = "\u{F0627} ";

const pace = (multiplier: number): UsagePace => ({
	multiplier,
	burnPerHour: 0.1,
	sampleMinutes: 30,
});

function windows(r5: number, r7: number, p5?: UsagePace): UsageGroup[] {
	return [
		{
			id: "five-hour",
			label: "5h Window",
			remainingFraction: r5,
			resetTime: at(3 * HOUR + 10 * MIN),
			...(p5 ? { pace: p5 } : {}),
		},
		{
			id: "seven-day",
			label: "7d Window",
			remainingFraction: r7,
			resetTime: at(4 * DAY + 2 * HOUR),
		},
	];
}

function codex(
	name: string,
	groups: UsageGroup[],
	extra: Partial<UsageAccount> = {},
): UsageAccount {
	return {
		provider: "codex",
		account: `${name}@example.com`,
		authIndex: name,
		label: `${name}@example.com`,
		status: "active",
		disabled: false,
		unavailable: false,
		success: 0,
		failed: 0,
		lastRequestAt: null,
		supported: true,
		groups,
		...extra,
	};
}

function doc(accounts: UsageAccount[], session?: UsageSession): UsageDocument {
	return {
		schemaVersion: 1,
		generatedAt: at(0),
		unsupportedProviders: [],
		accounts,
		...(session ? { session } : {}),
		routing: { strategy: "round-robin" },
	};
}

const render = (d: UsageDocument) =>
	plain(renderQuotaSegment(d, "openai", theme, "gpt-6.1-sol", NOW) ?? "");

// A (priority 100, 30% left) is the router's choice; koza (priority 50, 90%) is not.
const routed = () => [
	codex("artem", windows(0.3, 0.6), { priority: 100, routing: { active: true, share: 1 } }),
	codex("koza", windows(0.9, 0.88), { priority: 50, routing: { active: false, share: 0 } }),
];

await test("bound session shows its account, not the fullest", () => {
	const out = render(doc(routed(), { status: "bound", authIndex: "artem" }));
	assert.equal(out, `${ICON}5h ⣀30 ↻3:10  7d ⣤60 ↻4д2ч`);
});

await test("unbound session uses the routing tier, not the fullest account", () => {
	const out = render(doc(routed(), { status: "unbound" }));
	assert.equal(out, `${ICON}5h ⣀30 ↻3:10  7d ⣤60 ↻4д2ч`);
	// No session field at all (no session id sent) — same choice.
	assert.equal(render(doc(routed())), out);
});

await test("fallback is visible: last request served by the lower priority", () => {
	const accounts = routed();
	accounts[0]!.unavailable = true; // A in cooldown
	const d = doc(accounts, {
		status: "unbound",
		lastServed: { authIndex: "koza", provider: "codex", at: at(-2 * MIN) },
	});
	const raw = renderQuotaSegment(d, "openai", theme, "gpt-6.1-sol", NOW)!;
	assert.equal(plain(raw), `${ICON}→koza 5h ⣾90 ↻3:10  7d ⣾88 ↻4д2ч`);
	assert.ok(raw.includes("«warning|→koza»"), raw);
});

await test("fallback label is the e-mail local part cut to 8 characters", () => {
	const accounts = [
		codex("artem", windows(0.3, 0.6), { priority: 100 }),
		codex("x", windows(0.9, 0.88), {
			priority: 50,
			account: "koza.nostra.long@example.com",
		}),
	];
	const out = render(doc(accounts, { status: "bound", authIndex: "x" }));
	assert.ok(out.startsWith(`${ICON}→koza.nos 5h`), out);
});

await test("bound to a lower-priority account is marked as fallback", () => {
	const out = render(doc(routed(), { status: "bound", authIndex: "koza" }));
	assert.equal(out, `${ICON}→koza 5h ⣾90 ↻3:10  7d ⣾88 ↻4д2ч`);
});

await test("lastServed wins over the binding while recent", () => {
	const d = doc(routed(), {
		status: "bound",
		authIndex: "artem",
		lastServed: { authIndex: "koza", provider: "codex", at: at(-4 * MIN) },
	});
	assert.ok(render(d).startsWith(`${ICON}→koza 5h ⣾90`), render(d));
});

await test("stale lastServed (5 min or older) yields to the binding", () => {
	const d = doc(routed(), {
		status: "bound",
		authIndex: "artem",
		lastServed: { authIndex: "koza", provider: "codex", at: at(-5 * MIN) },
	});
	assert.equal(render(d), `${ICON}5h ⣀30 ↻3:10  7d ⣤60 ↻4д2ч`);
});

await test("lastServed of another provider is ignored", () => {
	const d = doc(routed(), {
		status: "unbound",
		lastServed: { authIndex: "koza", provider: "claude", at: at(-1 * MIN) },
	});
	assert.equal(render(d), `${ICON}5h ⣀30 ↻3:10  7d ⣤60 ↻4д2ч`);
});

await test("shared tier: share-weighted remaining and pace", () => {
	const accounts = [
		codex("a", windows(0.2, 0.4, pace(2.0)), {
			priority: 100,
			weight: 3,
			routing: { active: true, share: 0.75 },
		}),
		codex("b", windows(0.6, 0.8, pace(1.0)), {
			priority: 100,
			weight: 1,
			routing: { active: true, share: 0.25 },
		}),
		codex("c", windows(1, 1), { priority: 10, routing: { active: false, share: 0 } }),
	];
	// 5h: 0.75*0.2 + 0.25*0.6 = 0.30; pace 0.75*2.0 + 0.25*1.0 = 1.75, shown rounded down.
	// 7d: 0.75*0.4 + 0.25*0.8 = 0.50.
	assert.equal(
		render(doc(accounts, { status: "unbound" })),
		`${ICON}5h ⣀30 ↻3:10 1.7x  7d ⣤50 ↻4д2ч`,
	);
});

await test("tier below the top priority is a fallback too", () => {
	const accounts = routed();
	accounts[0]!.unavailable = true;
	accounts[0]!.routing = { active: false, share: 0 };
	accounts[1]!.routing = { active: true, share: 1 };
	assert.equal(
		render(doc(accounts, { status: "unbound" })),
		`${ICON}→koza 5h ⣾90 ↻3:10  7d ⣾88 ↻4д2ч`,
	);
});

await test("old bridge: neither routing nor session → max remaining", () => {
	const d = sanitizeUsageDocument({
		schemaVersion: 1,
		generatedAt: at(0),
		unsupportedProviders: [],
		accounts: [
			codex("artem", windows(0.3, 0.6)),
			codex("koza", windows(0.9, 0.88)),
		],
	})!;
	assert.equal(d.routing, undefined);
	assert.equal(render(d), `${ICON}5h ⣾90 ↻3:10  7d ⣾88 ↻4д2ч`);
});

await test("malformed routing fields are dropped, never thrown on", () => {
	const d = sanitizeUsageDocument({
		schemaVersion: 1,
		accounts: [
			{
				...codex("a", windows(0.3, 0.6)),
				priority: "high",
				weight: Number.NaN,
				routing: { active: "yes", share: 2 },
			},
			{ ...codex("b", windows(0.5, 0.5)), routing: { active: true, share: 7 } },
		],
		routing: { strategy: "random" },
		session: {
			status: "unbound",
			lastServed: { authIndex: "a", provider: "codex", at: "not a time" },
		},
	})!;
	const [a, b] = d.accounts;
	assert.equal(a!.priority, undefined);
	assert.equal(a!.weight, undefined);
	assert.equal(a!.routing, undefined);
	assert.deepEqual(b!.routing, { active: true, share: 1 });
	assert.equal(d.routing, undefined);
	assert.deepEqual(d.session, { status: "unbound" });
	assert.equal(render(d), `${ICON}5h ⣤50 ↻3:10  7d ⣤50 ↻4д2ч`);
});

await test("lastServed survives sanitising", () => {
	const d = sanitizeUsageDocument({
		schemaVersion: 1,
		accounts: [],
		session: {
			status: "bound",
			authIndex: "a",
			lastServed: { authIndex: 7, provider: "codex", at: at(0) },
		},
	})!;
	assert.deepEqual(d.session?.lastServed, { authIndex: "7", provider: "codex", at: at(0) });
});

await test("lastServed and routing survive the shared file cache per session", () => {
	const session = { id: "s1", model: "gpt-6.1-sol" };
	const served = { authIndex: "koza", provider: "codex", at: new Date().toISOString() };
	writeUsageCache(
		doc(routed(), { status: "unbound", lastServed: served }),
		session,
	);
	const mine = readUsageCache(session)!.doc;
	assert.deepEqual(mine.session?.lastServed, served);
	assert.deepEqual(mine.routing, { strategy: "round-robin" });
	assert.equal(mine.accounts[0]!.priority, 100);
	assert.deepEqual(mine.accounts[0]!.routing, { active: true, share: 1 });
	// Another session never sees this session's last request.
	assert.equal(readUsageCache({ id: "s2", model: "gpt-6.1-sol" })!.doc.session, undefined);
});

done("footer-routing.test.ts");
