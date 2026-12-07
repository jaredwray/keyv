import { Buffer } from "node:buffer";
import { afterEach, describe, expect, test, vi } from "vitest";
import KeyvEtcd from "../src/index.js";

function createInMemoryEtcdFetch(entries: Map<string, string>) {
	return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		const body = init?.body ? JSON.parse(String(init.body)) : {};

		if (url.endsWith("/v3/maintenance/status")) {
			return new Response(JSON.stringify({ version: "3.5.0" }), { status: 200 });
		}

		if (url.endsWith("/v3/kv/range")) {
			const startKey = Buffer.from(body.key, "base64").toString("utf8");
			const rangeEnd = body.range_end ? Buffer.from(body.range_end, "base64").toString("utf8") : "";
			const kvs: Array<{ key: string; value?: string }> = [];
			for (const [k, v] of [...entries.entries()].sort(([a], [b]) => a.localeCompare(b))) {
				const matches = rangeEnd
					? k >= startKey && (rangeEnd === "\0" || k < rangeEnd)
					: k === startKey;
				if (matches) {
					kvs.push(
						body.keys_only
							? { key: Buffer.from(k).toString("base64") }
							: {
									key: Buffer.from(k).toString("base64"),
									value: Buffer.from(v).toString("base64"),
								},
					);
				}
			}

			return new Response(JSON.stringify({ kvs }), { status: 200 });
		}

		if (url.endsWith("/v3/kv/deleterange")) {
			const key = Buffer.from(body.key, "base64").toString("utf8");
			const previous = entries.get(key);
			const deleted = previous === undefined ? "0" : "1";
			if (previous !== undefined) {
				entries.delete(key);
			}

			return new Response(
				JSON.stringify({
					deleted,
					prev_kvs:
						body.prev_kv && previous !== undefined
							? [
									{
										key: Buffer.from(key).toString("base64"),
										value: Buffer.from(previous).toString("base64"),
									},
								]
							: [],
				}),
				{ status: 200 },
			);
		}

		throw new Error(`Unexpected etcd endpoint: ${url}`);
	});
}

describe("KeyvEtcd unwrapValue foreign JSON safety", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	test("preserves foreign JSON objects with a v field across get, has, iterator, and delete", async () => {
		const foreignAuth = JSON.stringify({ v: "1.2.0", service: "auth" });
		const foreignBoolE = JSON.stringify({ v: "active", e: false });
		const foreignExtraField = JSON.stringify({ v: "flag", e: 0, owner: "billing" });
		const foreignStringE = JSON.stringify({ v: "prod", e: "2020-01-01" });
		const validLive = JSON.stringify({ v: "live-keyv-value", e: null, n: null });
		const validExpired = JSON.stringify({ v: "stale-keyv-value", e: Date.now() - 1000, n: null });

		const entries = new Map<string, string>([
			["/app/auth", foreignAuth],
			["/app/bool-e", foreignBoolE],
			["/app/extra", foreignExtraField],
			["/app/str-e", foreignStringE],
			["keyv-live", validLive],
			["keyv-expired", validExpired],
		]);

		vi.stubGlobal("fetch", createInMemoryEtcdFetch(entries));

		const store = new KeyvEtcd({ url: "http://127.0.0.1:2379", noNamespaceAffectsAll: true });

		// Foreign JSON values must be returned verbatim and never deleted on read or has.
		expect(await store.get("/app/auth")).toBe(foreignAuth);
		expect(await store.get("/app/bool-e")).toBe(foreignBoolE);
		expect(await store.get("/app/extra")).toBe(foreignExtraField);
		expect(await store.get("/app/str-e")).toBe(foreignStringE);

		expect(await store.has("/app/auth")).toBe(true);
		expect(await store.has("/app/bool-e")).toBe(true);
		expect(await store.has("/app/extra")).toBe(true);
		expect(await store.has("/app/str-e")).toBe(true);

		expect(entries.has("/app/auth")).toBe(true);
		expect(entries.has("/app/bool-e")).toBe(true);
		expect(entries.has("/app/extra")).toBe(true);
		expect(entries.has("/app/str-e")).toBe(true);

		// Valid Keyv envelopes still unwrap and expire normally.
		expect(await store.get("keyv-live")).toBe("live-keyv-value");
		expect(await store.get("keyv-expired")).toBeUndefined();
		expect(entries.has("keyv-expired")).toBe(false);

		// Iterator preserves foreign entries verbatim.
		const iterated = new Map<string, string>();
		for await (const [k, v] of store.iterator()) {
			iterated.set(k, v);
		}

		expect(iterated.get("/app/bool-e")).toBe(foreignBoolE);
		expect(iterated.get("/app/extra")).toBe(foreignExtraField);
		expect(iterated.get("keyv-live")).toBe("live-keyv-value");
		expect(entries.has("/app/bool-e")).toBe(true);
		expect(entries.has("/app/extra")).toBe(true);

		// Explicit delete reports true for non-envelope foreign keys.
		expect(await store.delete("/app/bool-e")).toBe(true);
		expect(await store.delete("/app/extra")).toBe(true);
	});
});
