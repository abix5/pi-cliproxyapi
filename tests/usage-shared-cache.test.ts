// Shared file cache: one document for every Pi instance, bindings per session.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";

import type { UsageDocument } from "../src/fetch-usage.ts";
import { readUsageCache, writeUsageCache } from "../src/usage-shared-cache.ts";

const base: UsageDocument = {
	schemaVersion: 1,
	generatedAt: "2026-11-30T10:00:00Z",
	unsupportedProviders: [],
	accounts: [],
};

const A = { id: "session-a", model: "claude-opus-5-5" };
const B = { id: "session-b", model: "claude-opus-5-5" };

await test("binding is returned only to the session that fetched it", () => {
	writeUsageCache({ ...base, session: { status: "bound", authIndex: "a1" } }, A);
	const forA = readUsageCache(A)!;
	assert.deepEqual(forA.doc.session, { status: "bound", authIndex: "a1" });
	assert.equal(forA.sessionFresh, true);

	const forB = readUsageCache(B)!;
	assert.equal(forB.doc.session, undefined, "B must not see A's binding");
	assert.equal(forB.sessionFresh, false);
	assert.equal(readUsageCache()!.doc.session, undefined);
});

await test("another session's write keeps earlier bindings", () => {
	writeUsageCache({ ...base, session: { status: "unbound" } }, B);
	assert.deepEqual(readUsageCache(A)!.doc.session, {
		status: "bound",
		authIndex: "a1",
	});
	assert.deepEqual(readUsageCache(B)!.doc.session, { status: "unbound" });
});

await test("binding is per model", () => {
	const other = readUsageCache({ id: A.id, model: "claude-sonnet-5-5" })!;
	assert.equal(other.doc.session, undefined);
	assert.equal(other.sessionFresh, false);
});

await test("old bridge without session counts as known, not missing", () => {
	const C = { id: "session-c", model: "gpt-6.1-sol" };
	writeUsageCache(base, C);
	const forC = readUsageCache(C)!;
	assert.equal(forC.doc.session, undefined);
	assert.equal(forC.sessionFresh, true, "no refetch loop on old bridges");
});

done("usage-shared-cache.test.ts");
