// A broken cache directory or a held publish lock must never stall Pi: the
// footer's background refresh returns promptly and the event loop keeps
// running while a writer waits for the publish lock.
import { done, test } from "./_env.ts";

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { ProxyConfig } from "../src/config.ts";
import { CONFIG_DIR } from "../src/config.ts";
import { loadUsageCached } from "../src/quota-footer.ts";
import { USAGE_PUBLISH_LOCK_PATH } from "../src/usage-shared-cache.ts";

const here = dirname(fileURLToPath(import.meta.url));
const DOC = {
	schemaVersion: 1,
	generatedAt: "2026-11-30T10:00:00Z",
	accounts: [],
	unsupportedProviders: [],
};
const cfg = {
	proxy: { endpoint: "https://proxy.test/v1", apiKey: "test-key" },
	usageCacheTtlMs: 1000,
} as unknown as ProxyConfig;

/** Run `code` in a child with this test's HOME; kill it after `ms`. */
function runWithWatchdog(
	code: string,
	ms: number,
): Promise<{ out: string; killed: boolean }> {
	return new Promise((resolve) => {
		const child = spawn(
			process.execPath,
			[
				"--disable-warning=ExperimentalWarning",
				"--experimental-strip-types",
				"--input-type=module",
				"-e",
				code,
			],
			{ env: process.env, stdio: ["ignore", "pipe", "inherit"] },
		);
		let out = "";
		let killed = false;
		child.stdout!.on("data", (b) => {
			out += String(b);
		});
		const timer = setTimeout(() => {
			killed = true;
			child.kill("SIGKILL");
		}, ms);
		child.on("exit", () => {
			clearTimeout(timer);
			resolve({ out, killed });
		});
	});
}

await test("config directory replaced by a file mid-fetch: the footer refresh still returns", async () => {
	mkdirSync(CONFIG_DIR, { recursive: true });
	const src = (f: string) => JSON.stringify(join(here, "../src", f));
	const { out, killed } = await runWithWatchdog(
		`import fs from "node:fs";
		 const { CONFIG_DIR } = await import(${src("config.ts")});
		 const { createQuotaFooter, sharedCacheSource } = await import(${src("quota-footer.ts")});
		 globalThis.fetch = async () => {
		   // The directory turns into a file while the request is in flight.
		   fs.rmSync(CONFIG_DIR, { recursive: true, force: true });
		   fs.writeFileSync(CONFIG_DIR, "not a directory");
		   return new Response(${JSON.stringify(JSON.stringify(DOC))}, { status: 200 });
		 };
		 const cfg = { proxy: { endpoint: "https://proxy.test/v1", apiKey: "test-key" }, usageCacheTtlMs: 1000 };
		 const footer = createQuotaFooter(sharedCacheSource(cfg, ""));
		 const ui = { theme: { fg: (_c, t) => t }, setStatus() {} };
		 const started = Date.now();
		 const pending = footer.update({ ui, model: { provider: "anthropic", id: "claude-x" }, sessionId: "s1" }, { fetch: true });
		 process.stdout.write("handler returned\\n");
		 await pending;
		 process.stdout.write("refresh done " + (Date.now() - started) + "\\n");`,
		3_000,
	);
	// Restore the directory for the next test.
	rmSync(CONFIG_DIR, { recursive: true, force: true });
	mkdirSync(CONFIG_DIR, { recursive: true });
	assert.ok(out.includes("handler returned"), `child output: ${out}`);
	assert.ok(!killed, `refresh did not return within 3 s; output: ${out}`);
	const ms = Number(/refresh done (\d+)/.exec(out)?.[1]);
	assert.ok(ms < 1_000, `refresh took ${ms} ms`);
});

await test("a held publish lock does not block the event loop", async () => {
	mkdirSync(CONFIG_DIR, { recursive: true });
	// Another live writer holds the publish lock (fresh, so never taken over).
	writeFileSync(USAGE_PUBLISH_LOCK_PATH, "99999@other");
	const now = new Date();
	utimesSync(USAGE_PUBLISH_LOCK_PATH, now, now);
	const realFetch = globalThis.fetch;
	globalThis.fetch = (async () =>
		new Response(JSON.stringify(DOC), { status: 200 })) as typeof fetch;
	let last = Date.now();
	let maxGap = 0;
	const ticker = setInterval(() => {
		const t = Date.now();
		maxGap = Math.max(maxGap, t - last);
		last = t;
	}, 5);
	try {
		const started = Date.now();
		const doc = await loadUsageCached(cfg, "", { session: { id: "s1", model: "m" } });
		const took = Date.now() - started;
		// A synchronous wait may finish before any tick could fire.
		maxGap = Math.max(maxGap, Date.now() - last);
		assert.equal(doc?.generatedAt, DOC.generatedAt, "the fetched document is still returned");
		assert.ok(took < 1_000, `load took ${took} ms`);
		assert.ok(maxGap < 100, `event loop stalled for ${maxGap} ms`);
	} finally {
		clearInterval(ticker);
		globalThis.fetch = realFetch;
		rmSync(USAGE_PUBLISH_LOCK_PATH, { force: true });
	}
});

await test("an uncreatable cache directory: the refresh still serves the fetched document", async () => {
	rmSync(CONFIG_DIR, { recursive: true, force: true });
	// The parent of the cache directory is a file, so nothing can be created.
	rmSync(dirname(CONFIG_DIR), { recursive: true, force: true });
	writeFileSync(dirname(CONFIG_DIR), "not a directory");
	const realFetch = globalThis.fetch;
	let calls = 0;
	globalThis.fetch = (async () => {
		calls++;
		return new Response(JSON.stringify(DOC), { status: 200 });
	}) as typeof fetch;
	try {
		const started = Date.now();
		const doc = await loadUsageCached(cfg, "", { session: { id: "s2", model: "m" } });
		assert.ok(Date.now() - started < 1_000, "returned promptly");
		assert.equal(calls, 1, "fetched without the cache");
		assert.equal(doc?.generatedAt, DOC.generatedAt);
	} finally {
		globalThis.fetch = realFetch;
		rmSync(dirname(CONFIG_DIR), { force: true });
		mkdirSync(CONFIG_DIR, { recursive: true });
	}
});

done("usage-cache-fs-failure.test.ts");
