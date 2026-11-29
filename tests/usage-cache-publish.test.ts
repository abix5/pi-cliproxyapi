// Shared cache publication: readers in other processes never see a partial
// file, and a late writer never replaces a newer document.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { UsageDocument } from "../src/fetch-usage.ts";
import {
	readUsageCache,
	USAGE_CACHE_PATH,
	writeUsageCache,
} from "../src/usage-shared-cache.ts";
import { cacheNamespace } from "../src/cache-namespace.ts";
const NS = cacheNamespace("https://proxy.test/v1", "test-key");

const doc = (generatedAt: string): UsageDocument => ({
	schemaVersion: 1,
	generatedAt,
	unsupportedProviders: [],
	accounts: [],
});
const A = { id: "a", model: "m" };
const B = { id: "b", model: "m" };

await test("a late writer keeps the newer document but adds its binding", () => {
	writeUsageCache(NS, { ...doc("new"), session: { status: "unbound" } }, A, Date.now());
	const lateStart = Date.now() - 20_000;
	writeUsageCache(NS, 
		{ ...doc("old"), session: { status: "bound", authIndex: "b1" } },
		B,
		lateStart,
	);
	assert.equal(readUsageCache(NS)!.doc.generatedAt, "new");
	assert.deepEqual(readUsageCache(NS, B)!.doc.session, { status: "bound", authIndex: "b1" });
	assert.deepEqual(readUsageCache(NS, A)!.doc.session, { status: "unbound" });
});

await test("an older result never replaces a newer binding of the same session", () => {
	writeUsageCache(NS, { ...doc("x"), session: { status: "bound", authIndex: "new" } }, A, Date.now());
	writeUsageCache(NS, 
		{ ...doc("y"), session: { status: "bound", authIndex: "old" } },
		A,
		Date.now() - 20_000,
	);
	assert.equal(readUsageCache(NS, A)!.doc.session?.authIndex, "new");
});

await test("no temp files are left behind", () => {
	const dir = dirname(USAGE_CACHE_PATH);
	assert.deepEqual(
		readdirSync(dir).filter((f) => f.endsWith(".tmp")),
		[],
	);
});

await test("a reader in another process never sees partial JSON", async () => {
	// A large document makes a torn in-place write easy to observe.
	const big = JSON.stringify({
		...doc("big"),
		accounts: Array.from({ length: 4000 }, (_, i) => ({
			provider: "claude",
			account: `acct-${i}@example.com`,
			authIndex: String(i),
			label: `acct-${i}`,
			status: "active",
			disabled: false,
			unavailable: false,
			success: 0,
			failed: 0,
			lastRequestAt: null,
			supported: true,
			groups: [],
		})),
	});
	const here = dirname(fileURLToPath(import.meta.url));
	const writer = spawn(
		process.execPath,
		[
			"--disable-warning=ExperimentalWarning",
			"--experimental-strip-types",
			"--input-type=module",
			"-e",
			`const { writeUsageCache } = await import(${JSON.stringify(join(here, "../src/usage-shared-cache.ts"))});
			 const d = JSON.parse(process.env.DOC);
			 for (let i = 0; i < 150; i++) writeUsageCache(${JSON.stringify(NS)}, d);`,
		],
		{ env: { ...process.env, DOC: big }, stdio: "inherit" },
	);
	let exited = false;
	writer.on("exit", () => {
		exited = true;
	});
	let reads = 0;
	let torn = 0;
	while (!exited) {
		if (existsSync(USAGE_CACHE_PATH)) {
			try {
				JSON.parse(readFileSync(USAGE_CACHE_PATH, "utf8"));
			} catch (e) {
				if (!(e as NodeJS.ErrnoException).code) torn++;
			}
			reads++;
		}
		await new Promise((r) => setImmediate(r));
	}
	assert.ok(reads > 10, `reads: ${reads}`);
	assert.equal(torn, 0, `torn reads: ${torn} of ${reads}`);
});

await test("two writers: one paused before its rename never replaces the newer document", async () => {
	// The child runs the real writer with renameSync paused after it has read
	// the file and staged an older document; meanwhile this process publishes
	// a newer one and binds a session.
	const here = dirname(fileURLToPath(import.meta.url));
	const child = spawn(
		process.execPath,
		[
			"--disable-warning=ExperimentalWarning",
			"--experimental-strip-types",
			"--input-type=module",
			"-e",
			`import fs from "node:fs";
			 import { syncBuiltinESMExports } from "node:module";
			 const rename = fs.renameSync;
			 fs.renameSync = (a, b) => {
			   process.stdout.write("paused\\n");
			   Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
			   return rename(a, b);
			 };
			 syncBuiltinESMExports();
			 const { writeUsageCache } = await import(${JSON.stringify(join(here, "../src/usage-shared-cache.ts"))});
			 writeUsageCache(${JSON.stringify(NS)}, JSON.parse(process.env.DOC), undefined, Date.now() - 20000);`,
		],
		{ env: { ...process.env, DOC: JSON.stringify(doc("older")) }, stdio: ["ignore", "pipe", "inherit"] },
	);
	const exited = new Promise((r) => child.on("exit", r));
	await new Promise<void>((resolve) => {
		child.stdout!.on("data", (b) => {
			if (String(b).includes("paused")) resolve();
		});
		void exited.then(() => resolve());
	});
	await writeUsageCache(NS, { ...doc("newer"), session: { status: "bound", authIndex: "new" } }, A, Date.now());
	await exited;
	assert.equal(readUsageCache(NS)!.doc.generatedAt, "newer");
	assert.equal(readUsageCache(NS, A)!.doc.session?.authIndex, "new");
});

done("usage-cache-publish.test.ts");
