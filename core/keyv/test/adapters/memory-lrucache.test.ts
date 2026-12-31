import { faker } from "@faker-js/faker";
import { LRUCache } from "lru-cache";
import { describe, expect, test } from "vitest";
import { KeyvMemoryAdapter } from "../../src/adapters/memory.js";
import { Keyv } from "../../src/keyv.js";

/** Writes one key with `set()` or with `setMany()`. */
const writes = {
	set: (keyv: Keyv, key: string, value: string, ttl?: number) => keyv.set(key, value, ttl),
	setMany: async (keyv: Keyv, key: string, value: string, ttl?: number) =>
		(await keyv.setMany([{ key, value, ttl }]))?.[0],
};

describe("KeyvMemoryAdapter with lru-cache", () => {
	describe.each(Object.entries(writes))("%s()", (_name, write) => {
		test("should save a value with a ttl, and give the ttl to the store", async () => {
			// The default of the store is shorter, thus the store must use the ttl of the write.
			const lru = new LRUCache<string, object>({ max: 10, ttl: 1000 });
			const keyv = new Keyv({ store: lru });
			const key = faker.string.uuid();
			const value = faker.lorem.word();

			expect(await write(keyv, key, value, 60_000)).toBe(true);
			expect(await keyv.get(key)).toBe(value);
			expect(lru.getRemainingTTL(key)).toBeGreaterThan(50_000);
			expect(lru.getRemainingTTL(key)).toBeLessThanOrEqual(60_000);
		});

		test("should use the default ttl of the store for a value with no ttl", async () => {
			const lru = new LRUCache<string, object>({ max: 10, ttl: 60_000 });
			const keyv = new Keyv({ store: lru });
			const key = faker.string.uuid();
			const value = faker.lorem.word();

			expect(await write(keyv, key, value)).toBe(true);
			expect(await keyv.get(key)).toBe(value);
			expect(lru.getRemainingTTL(key)).toBeGreaterThan(50_000);
			expect(lru.getRemainingTTL(key)).toBeLessThanOrEqual(60_000);
		});
	});

	test("should give the ttl as a number to a different store", async () => {
		const ttls: unknown[] = [];
		class NumberTtlMap extends Map<string, unknown> {
			public override set(key: string, value: unknown, ttl?: unknown): this {
				ttls.push(ttl);
				return super.set(key, value);
			}
		}

		const adapter = new KeyvMemoryAdapter(new NumberTtlMap());
		await adapter.set("key", "value", Date.now() + 60_000);

		expect(ttls).toEqual([expect.any(Number)]);
		expect(ttls[0]).toBeGreaterThan(50_000);
	});
});
