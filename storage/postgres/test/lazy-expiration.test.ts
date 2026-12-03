import pg from "pg";
import { afterEach, describe, expect, test, vi } from "vitest";
import KeyvPostgres from "../src/index.js";

describe("lazy-expiration delete guard", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	test.each(["get", "getMany", "has", "hasMany"] as const)(
		"%s guards lazy-expiration DELETE with expires <= now so concurrent fresh writes survive",
		async (method) => {
			const now = Date.now();
			const rows = new Map<string, { value: string; expires: number | null }>([
				["race-key", { value: "stale", expires: now - 1000 }],
			]);
			const deleteCalls: Array<{ sql: string; values: unknown[] }> = [];

			vi.spyOn(pg.Pool.prototype, "query").mockImplementation((async (
				sql: string,
				values: unknown[] = [],
			) => {
				if (sql.startsWith("SELECT")) {
					const row = rows.get("race-key");
					// Simulate a concurrent set() refreshing the key after SELECT and before DELETE.
					rows.set("race-key", { value: "fresh", expires: now + 60_000 });
					return {
						rows: row ? [{ key: "race-key", value: row.value, expires: row.expires }] : [],
					};
				}

				if (sql.startsWith("DELETE")) {
					deleteCalls.push({ sql, values });
					const hasExpiryGuard = /AND\s+expires\s+IS\s+NOT\s+NULL\s+AND\s+expires\s*<=\s*\$3/i.test(
						sql,
					);
					const current = rows.get("race-key");
					if (current) {
						const cutoff = values[2];
						const matchesGuard =
							hasExpiryGuard &&
							typeof cutoff === "number" &&
							current.expires !== null &&
							current.expires <= cutoff;
						if (!hasExpiryGuard || matchesGuard) {
							rows.delete("race-key");
						}
					}

					return { rows: [] };
				}

				return { rows: [] };
			}) as never);

			const store = new KeyvPostgres({
				uri: `postgresql://localhost:5432/lazy_guard_${method}`,
			});

			if (method === "get") {
				expect(await store.get("race-key")).toBeUndefined();
			} else if (method === "getMany") {
				expect(await store.getMany(["race-key"])).toEqual([undefined]);
			} else if (method === "has") {
				expect(await store.has("race-key")).toBe(false);
			} else {
				expect(await store.hasMany(["race-key"])).toEqual([false]);
			}

			expect(deleteCalls).toHaveLength(1);
			expect(deleteCalls[0].sql).toMatch(
				/AND\s+expires\s+IS\s+NOT\s+NULL\s+AND\s+expires\s*<=\s*\$3/i,
			);
			expect(typeof deleteCalls[0].values[2]).toBe("number");
			expect(rows.get("race-key")?.value).toBe("fresh");

			await store.disconnect();
		},
	);
});
