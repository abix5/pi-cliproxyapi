// Footer account choice: bound → active routing tier → max (no fallback marker).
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
import { cacheNamespace } from "../src/cache-namespace.ts";
const NS = cacheNamespace("https://proxy.test/v1", "test-key");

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

await test("host moves the session: the footer follows the new account, no label", () => {
	const d = doc(routed(), { status: "bound", authIndex: "koza" });
	const raw = renderQuotaSegment(d, "openai", theme, "gpt-6.1-sol", NOW)!;
	assert.equal(plain(raw), `${ICON}5h ⣾90 ↻3:10  7d ⣾88 ↻4д2ч`);
});

await test("one request served elsewhere does not change the footer", () => {
	const d = doc(routed(), {
		status: "bound",
		authIndex: "artem",
		lastServed: { authIndex: "koza", provider: "codex", at: at(-1 * MIN) },
	});
	assert.equal(render(d), `${ICON}5h ⣀30 ↻3:10  7d ⣤60 ↻4д2ч`);
	// Unbound: still the routing tier, not the account that served the request.
	const u = doc(routed(), {
		status: "unbound",
		lastServed: { authIndex: "koza", provider: "codex", at: at(-1 * MIN) },
	});
	assert.equal(render(u), `${ICON}5h ⣀30 ↻3:10  7d ⣤60 ↻4д2ч`);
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

// Contract v2 fill-first: the whole top priority is active, share 1 for the
// account that gets the traffic and 0 for the rest.
const fillFirst = (leadGroups: UsageGroup[], spareGroups: UsageGroup[]) => [
	codex("lead", leadGroups, { priority: 100, routing: { active: true, share: 1 } }),
	codex("spare", spareGroups, { priority: 100, routing: { active: true, share: 0 } }),
];
const solWindow = (r: number): UsageGroup => ({
	id: "seven-day-sol",
	label: "7d Sol",
	remainingFraction: r,
	resetTime: at(2 * DAY),
	pace: pace(2.1),
});

await test("fill-first, disjoint windows: a zero-share account's window is not shown", () => {
	const accounts = fillFirst(
		[windows(0.3, 0.6)[0]!],
		[...windows(0.9, 0.88, pace(3)), solWindow(0.1)],
	);
	assert.equal(render(doc(accounts, { status: "unbound" })), `${ICON}5h ⣀30 ↻3:10`);
});

await test("fill-first, lead account without quota: nothing from the zero-share account", () => {
	const accounts = fillFirst([], [...windows(0.9, 0.88), solWindow(0.1)]);
	assert.equal(renderQuotaSegment(doc(accounts, { status: "unbound" }), "openai", theme, "gpt-6.1-sol", NOW), null);
});

await test("active tier without any share: spread evenly", () => {
	const accounts = [
		codex("a", windows(0.2, 0.4), { routing: { active: true } }),
		codex("b", windows(0.6, 0.8), { routing: { active: true } }),
	];
	assert.equal(render(doc(accounts, { status: "unbound" })), `${ICON}5h ⣄40 ↻3:10  7d ⣤60 ↻4д2ч`);
});

await test("missing share is kept absent, not turned into 0", () => {
	const d = sanitizeUsageDocument({
		schemaVersion: 1,
		generatedAt: at(0),
		unsupportedProviders: [],
		accounts: [{ ...codex("a", windows(0.5, 0.5)), routing: { active: true } }],
	});
	assert.deepEqual(d!.accounts[0]!.routing, { active: true });
});

await test("unbound: a tier below the top priority is shown without a label", () => {
	const accounts = routed();
	accounts[0]!.unavailable = true;
	accounts[0]!.routing = { active: false, share: 0 };
	accounts[1]!.routing = { active: true, share: 1 };
	assert.equal(
		render(doc(accounts, { status: "unbound" })),
		`${ICON}5h ⣾90 ↻3:10  7d ⣾88 ↻4д2ч`,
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
	writeUsageCache(NS, 
		doc(routed(), { status: "unbound", lastServed: served }),
		session,
	);
	const mine = readUsageCache(NS, session)!.doc;
	assert.deepEqual(mine.session?.lastServed, served);
	assert.deepEqual(mine.routing, { strategy: "round-robin" });
	assert.equal(mine.accounts[0]!.priority, 100);
	assert.deepEqual(mine.accounts[0]!.routing, { active: true, share: 1 });
	// Another session never sees this session's last request.
	assert.equal(readUsageCache(NS, { id: "s2", model: "gpt-6.1-sol" })!.doc.session, undefined);
});

await test("status-less session with only lastServed is kept, through ingress and the cache", () => {
	const served = { authIndex: "koza", provider: "codex", at: new Date().toISOString() };
	const d = sanitizeUsageDocument({
		schemaVersion: 1,
		generatedAt: at(0),
		unsupportedProviders: [],
		accounts: routed(),
		session: { lastServed: served },
	})!;
	assert.deepEqual(d.session, { lastServed: served });
	// Not a binding: the footer still follows the routing tier.
	assert.equal(render(d), `${ICON}5h ⣀30 ↻3:10  7d ⣤60 ↻4д2ч`);
	const session = { id: "s3", model: "gpt-6.1-sol" };
	writeUsageCache(NS, d, session);
	assert.deepEqual(readUsageCache(NS, session)!.doc.session, { lastServed: served });
	// Neither a status nor lastServed: no session at all.
	const empty = sanitizeUsageDocument({ schemaVersion: 1, accounts: [], session: { authIndex: "a" } })!;
	assert.equal(empty.session, undefined);
});

done("footer-routing.test.ts");
