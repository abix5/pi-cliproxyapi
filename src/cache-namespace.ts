// Cache namespace: which proxy, and which client key, a cached value belongs to.
//
// Cached usage documents, session bindings and the alias/catalogue discovery
// describe one proxy as seen by one client key. After the endpoint or the key
// changes, entries written under the old pair must read as a miss, not be shown
// as the new pair's data. The namespace is `origin#sha256(secrets)`; the raw key
// never reaches disk or logs.

import { createHash } from "node:crypto";

/** `origin#<sha256 hex of the secrets>`; the endpoint verbatim if not a URL. */
export function cacheNamespace(endpoint: string, ...secrets: string[]): string {
	let origin: string;
	try {
		origin = new URL(endpoint).origin;
	} catch {
		origin = endpoint;
	}
	const digest = createHash("sha256").update(secrets.join("\u0000")).digest("hex");
	return `${origin}#${digest}`;
}
