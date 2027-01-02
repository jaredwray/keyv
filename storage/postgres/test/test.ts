import { faker } from "@faker-js/faker";
import { keyvIteratorTests, keyvTestSuite, storageTestSuite } from "@keyv/test-suite";
import { Hookified } from "hookified";
import Keyv from "keyv";
import pg, { type Pool } from "pg";
import { beforeEach, describe, expect, test, vi } from "vitest";
import KeyvPostgres, { createKeyv } from "../src/index.js";

const postgresUri = "postgresql://postgres:postgres@localhost:5432/keyv_test";

const store = () => new KeyvPostgres({ uri: postgresUri, iterationLimit: 2 });

keyvTestSuite(test, Keyv, store);
keyvIteratorTests(test, Keyv, store);
// The v6 contract passes an absolute `expires` directly, so the adapter now handles
// storage-level expiry (previously skipped because expiry was parsed from the value).
storageTestSuite(test, store);

beforeEach(async () => {
	const keyv = store();
	await keyv.clear();
});

describe("constructor", () => {
	test("sets default property values", () => {
		const keyv = new KeyvPostgres();
		expect(keyv.uri).toBe("postgresql://localhost:5432");
		expect(keyv.table).toBe("keyv");
		expect(keyv.keyLength).toBe(255);
		expect(keyv.namespaceLength).toBe(255);
		expect(keyv.schema).toBe("public");
		expect(keyv.iterationLimit).toBe(10);
		expect(keyv.useUnloggedTable).toBe(false);
		expect(keyv.clearExpiredInterval).toBe(0);
		expect(keyv.ssl).toBeUndefined();
		expect(keyv.namespace).toBeUndefined();
		expect(keyv.capabilities.expires).toBe(true);
		expect(keyv.capabilities.store).toBe("keyvStorage");
	});

	test("keeps the default uri when it is omitted from options", () => {
		const keyv = new KeyvPostgres({ table: "custom_table" });
		expect(keyv.uri).toBe("postgresql://localhost:5432");
		expect(keyv.table).toBe("custom_table");
	});

	test("sets properties from constructor options", () => {
		const keyv = new KeyvPostgres({
			uri: postgresUri,
			table: "custom_table",
			keyLength: 512,
			namespaceLength: 512,
			schema: "custom_schema",
			iterationLimit: 50,
			useUnloggedTable: true,
			clearExpiredInterval: 5000,
			ssl: { rejectUnauthorized: false },
		});
		expect(keyv.uri).toBe(postgresUri);
		expect(keyv.table).toBe("custom_table");
		expect(keyv.keyLength).toBe(512);
		expect(keyv.namespaceLength).toBe(512);
		expect(keyv.schema).toBe("custom_schema");
		expect(keyv.iterationLimit).toBe(50);
		expect(keyv.useUnloggedTable).toBe(true);
		expect(keyv.clearExpiredInterval).toBe(5000);
		expect(keyv.ssl).toEqual({ rejectUnauthorized: false });
		keyv.clearExpiredInterval = 0;
	});

	test("sets the uri when a string is passed", () => {
		const keyv = new KeyvPostgres(postgresUri);
		expect(keyv.uri).toBe(postgresUri);
		expect(keyv.table).toBe("keyv");
		expect(keyv.schema).toBe("public");
	});

	test("updates properties via setters", () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const nextUri = "postgresql://localhost:5433";
		const nextTable = "new_table";
		const nextSchema = "new_schema";
		const nextNamespace = faker.string.alphanumeric(10);
		keyv.uri = nextUri;
		expect(keyv.uri).toBe(nextUri);
		keyv.table = nextTable;
		expect(keyv.table).toBe(nextTable);
		keyv.schema = nextSchema;
		expect(keyv.schema).toBe(nextSchema);
		keyv.keyLength = 512;
		expect(keyv.keyLength).toBe(512);
		keyv.namespaceLength = 1024;
		expect(keyv.namespaceLength).toBe(1024);
		keyv.iterationLimit = 25;
		expect(keyv.iterationLimit).toBe(25);
		keyv.useUnloggedTable = true;
		expect(keyv.useUnloggedTable).toBe(true);
		keyv.ssl = { rejectUnauthorized: false };
		expect(keyv.ssl).toEqual({ rejectUnauthorized: false });
		keyv.namespace = nextNamespace;
		expect(keyv.namespace).toBe(nextNamespace);
		keyv.namespace = undefined;
		expect(keyv.namespace).toBeUndefined();
	});
});

describe("events and hooks", () => {
	test("extends Hookified and exposes event and hook methods", () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		expect(keyv).toBeInstanceOf(Hookified);
		expect(typeof keyv.on).toBe("function");
		expect(typeof keyv.once).toBe("function");
		expect(typeof keyv.emit).toBe("function");
		expect(typeof keyv.onHook).toBe("function");
		expect(typeof keyv.hook).toBe("function");
	});

	test("does not throw when emitting error with no listeners", () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		expect(() => keyv.emit("error", new Error(faker.lorem.word()))).not.toThrow();
	});

	test("runs handlers registered with onHook when hook() is called", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const action = faker.lorem.word();
		const key = faker.string.alphanumeric(10);
		const received: unknown[] = [];
		keyv.onHook("audit", (...args: unknown[]) => {
			received.push(...args);
		});
		await keyv.hook("audit", action, key);
		expect(received).toEqual([action, key]);
	});

	test("emits an error event when the connection fails", async () => {
		const keyv = new KeyvPostgres({
			uri: "postgresql://invalid:invalid@localhost:9999/nonexistent",
		});

		const error = await new Promise((resolve) => {
			keyv.on("error", (error: unknown) => resolve(error));
		});

		expect(error).toBeInstanceOf(Error);
	});
});

describe("get", () => {
	test("returns undefined for a missing key", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		expect(await keyv.get(faker.string.alphanumeric(10))).toBeUndefined();
	});

	test("returns a previously set value", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const key = faker.string.alphanumeric(10);
		const value = faker.lorem.sentence();
		await keyv.set(key, value);
		expect(await keyv.get(key)).toBe(value);
	});

	test("returns undefined (not null) for a key stored with a null value", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const key = faker.string.alphanumeric(10);
		// biome-ignore lint/suspicious/noExplicitAny: testing null value path
		await keyv.set(key, null as any);
		const result = await keyv.get(key);
		expect(result).toBeUndefined();
		expect(result).not.toBeNull();
	});

	test("stores a numeric value as its string representation", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const key = faker.string.alphanumeric(10);
		// biome-ignore lint/suspicious/noExplicitAny: testing numeric value path
		await keyv.set(key, 12_345 as any);
		expect(await keyv.get(key)).toBe("12345");
	});

	test("handles object values with an expires field without serialization", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const key = faker.string.alphanumeric(10);
		const objectValue = { value: faker.lorem.word(), expires: Date.now() + 60_000 };
		// biome-ignore lint/suspicious/noExplicitAny: testing non-string value path
		await keyv.set(key, objectValue as any);
		expect(await keyv.get(key)).toBeDefined();
	});

	test("returns undefined and deletes an expired key", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const key = faker.string.alphanumeric(10);
		const pastExpires = Date.now() - 1000;
		await keyv.set(key, faker.lorem.word(), pastExpires);
		expect(await keyv.get(key)).toBeUndefined();
		expect(await keyv.has(key)).toBe(false);
	});

	test("handles object values without an expires field", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const key = faker.string.alphanumeric(10);
		const objectValue = { value: faker.lorem.word() };
		// biome-ignore lint/suspicious/noExplicitAny: testing non-string value path
		await keyv.set(key, objectValue as any);
		expect(await keyv.get(key)).toBeDefined();
	});
});

describe("getMany", () => {
	test("returns values in order with undefined for missing keys", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const key1 = faker.string.alphanumeric(10);
		const value1 = faker.lorem.sentence();
		const key2 = faker.string.alphanumeric(10);
		const value2 = faker.lorem.sentence();
		await keyv.set(key1, value1);
		await keyv.set(key2, value2);
		expect(await keyv.getMany([key1, faker.string.alphanumeric(10), key2])).toStrictEqual([
			value1,
			undefined,
			value2,
		]);
	});

	test("returns undefined (not null) for keys stored with a null value", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const key = faker.string.alphanumeric(10);
		// biome-ignore lint/suspicious/noExplicitAny: testing null value path
		await keyv.set(key, null as any);
		const results = await keyv.getMany([key, faker.string.alphanumeric(10)]);
		expect(results).toEqual([undefined, undefined]);
		expect(results[0]).not.toBeNull();
	});

	test("returns undefined for expired keys and deletes them", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const expiredKey = faker.string.alphanumeric(10);
		const validKey = faker.string.alphanumeric(10);
		const pastExpires = Date.now() - 1000;
		const futureExpires = Date.now() + 60_000;
		const validValue = faker.lorem.word();
		await keyv.set(expiredKey, faker.lorem.word(), pastExpires);
		await keyv.set(validKey, validValue, futureExpires);
		expect(await keyv.getMany([expiredKey, validKey])).toEqual([undefined, validValue]);
		expect(await keyv.has(expiredKey)).toBe(false);
	});
});

describe("set and setMany", () => {
	test("stores values set through Keyv with a fractional ttl", async () => {
		const keyv = new Keyv({ store: new KeyvPostgres(postgresUri) });
		const key = faker.string.alphanumeric(10);
		expect(await keyv.set(key, "value", 1500.5)).toBe(true);
		expect(await keyv.setMany([{ key: `${key}-many`, value: "value", ttl: 2500.25 }])).toEqual([
			true,
		]);
		expect(await keyv.get(key)).toBe("value");
		expect(await keyv.get(`${key}-many`)).toBe("value");
	});

	test("stores and retrieves when constructed with a uri string", async () => {
		const keyv = new KeyvPostgres(postgresUri);
		const key = faker.string.alphanumeric(10);
		const value = faker.lorem.sentence();
		await keyv.set(key, value);
		expect(await keyv.get(key)).toBe(value);
	});

	test("setMany inserts multiple entries", async () => {
		const keyv = new KeyvPostgres(postgresUri);
		const key1 = faker.string.alphanumeric(10);
		const value1 = faker.lorem.sentence();
		const key2 = faker.string.alphanumeric(10);
		const value2 = faker.lorem.sentence();
		const key3 = faker.string.alphanumeric(10);
		const value3 = faker.lorem.sentence();
		await keyv.setMany([
			{ key: key1, value: value1 },
			{ key: key2, value: value2 },
			{ key: key3, value: value3 },
		]);
		expect(await keyv.getMany([key1, key2, key3])).toStrictEqual([value1, value2, value3]);
	});

	test("setMany updates existing keys", async () => {
		const keyv = new KeyvPostgres(postgresUri);
		const key = faker.string.alphanumeric(10);
		const original = faker.lorem.word();
		const updated = faker.lorem.word();
		await keyv.set(key, original);
		await keyv.setMany([{ key, value: updated }]);
		expect(await keyv.get(key)).toBe(updated);
	});

	test("setMany writes the last entry when a key is in more than one entry", async () => {
		const keyv = new KeyvPostgres(postgresUri);
		const key = faker.string.alphanumeric(10);
		const otherKey = faker.string.alphanumeric(10);
		const first = faker.lorem.sentence();
		const last = faker.lorem.sentence();
		const otherValue = faker.lorem.sentence();
		const result = await keyv.setMany([
			{ key, value: first },
			{ key: otherKey, value: otherValue },
			{ key, value: last },
		]);
		expect(result).toEqual([true, true, true]);
		expect(await keyv.getMany([key, otherKey])).toStrictEqual([last, otherValue]);
	});

	test("gracefully handles non-JSON string values", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const key = faker.string.alphanumeric(10);
		const rawValue = faker.lorem.words(3);
		await keyv.set(key, rawValue);
		expect(await keyv.get(key)).toBe(rawValue);
	});

	test("setMany with no entries returns an empty array", async () => {
		const keyv = new KeyvPostgres(postgresUri);
		expect(await keyv.setMany([])).toEqual([]);
	});

	test("setMany emits an error and returns false entries on query error", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		let emittedError = false;
		keyv.on("error", () => {
			emittedError = true;
		});
		// biome-ignore lint/suspicious/noExplicitAny: spy on private query
		const query = vi.spyOn(keyv as any, "query").mockRejectedValue(new Error(faker.lorem.word()));
		const result = await keyv.setMany([
			{ key: faker.string.alphanumeric(10), value: faker.lorem.word() },
			{ key: faker.string.alphanumeric(10), value: faker.lorem.word() },
		]);
		expect(result).toEqual([false, false]);
		expect(emittedError).toBe(true);
		query.mockRestore();
	});
});

describe("has and hasMany", () => {
	test("has returns true for an existing key", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const key = faker.string.alphanumeric(10);
		await keyv.set(key, faker.lorem.word());
		expect(await keyv.has(key)).toBe(true);
	});

	test("has returns false for a non-existing key", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		expect(await keyv.has(faker.string.alphanumeric(10))).toBe(false);
	});

	test("has returns true after set and false after delete", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const key = faker.string.alphanumeric(10);
		await keyv.set(key, faker.lorem.word());
		expect(await keyv.has(key)).toBe(true);
		await keyv.delete(key);
		expect(await keyv.has(key)).toBe(false);
	});

	test("has returns false after clear", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const key = faker.string.alphanumeric(10);
		await keyv.set(key, faker.lorem.word());
		expect(await keyv.has(key)).toBe(true);
		await keyv.clear();
		expect(await keyv.has(key)).toBe(false);
	});

	test("has returns false and deletes an expired key", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const key = faker.string.alphanumeric(10);
		const pastExpires = Date.now() - 1000;
		const expiredValue = JSON.stringify({ value: "old", expires: pastExpires });
		await keyv.set(key, expiredValue, pastExpires);
		expect(await keyv.has(key)).toBe(false);
		// The expired key should have been deleted.
		expect(await keyv.get(key)).toBeUndefined();
	});

	test("hasMany returns correct booleans for existing and non-existing keys", async () => {
		const keyv = new KeyvPostgres(postgresUri);
		const key1 = faker.string.alphanumeric(10);
		const key2 = faker.string.alphanumeric(10);
		const key3 = faker.string.alphanumeric(10);
		await keyv.set(key1, faker.lorem.word());
		await keyv.set(key2, faker.lorem.word());
		expect(await keyv.hasMany([key1, key2, key3])).toStrictEqual([true, true, false]);
	});

	test("hasMany with all non-existent keys returns all false", async () => {
		const keyv = new KeyvPostgres(postgresUri);
		const result = await keyv.hasMany([
			faker.string.alphanumeric(10),
			faker.string.alphanumeric(10),
			faker.string.alphanumeric(10),
		]);
		expect(result).toStrictEqual([false, false, false]);
	});

	test("hasMany returns false for expired keys and deletes them", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const expiredKey1 = faker.string.alphanumeric(10);
		const expiredKey2 = faker.string.alphanumeric(10);
		const validKey = faker.string.alphanumeric(10);
		const pastExpires = Date.now() - 1000;
		const futureExpires = Date.now() + 60_000;
		const expiredValue = JSON.stringify({ value: "old", expires: pastExpires });
		const validValue = JSON.stringify({ value: "fresh", expires: futureExpires });
		await keyv.set(expiredKey1, expiredValue, pastExpires);
		await keyv.set(expiredKey2, expiredValue, pastExpires);
		await keyv.set(validKey, validValue, futureExpires);
		const result = await keyv.hasMany([expiredKey1, expiredKey2, validKey]);
		expect(result).toStrictEqual([false, false, true]);
		// The expired keys should have been deleted.
		expect(await keyv.get(expiredKey1)).toBeUndefined();
		expect(await keyv.get(expiredKey2)).toBeUndefined();
	});
});

describe("clear", () => {
	test("returns undefined with the default namespace", async () => {
		const keyv = store();
		expect(await keyv.clear()).toBeUndefined();
	});
});

describe("clearExpired", () => {
	test("removes expired entries and keeps valid ones", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const expiredKey = faker.string.alphanumeric(10);
		const validKey = faker.string.alphanumeric(10);
		const noExpiryKey = faker.string.alphanumeric(10);
		const pastExpires = Date.now() - 60_000;
		const futureExpires = Date.now() + 60_000;
		const validValue = JSON.stringify({ value: "fresh", expires: futureExpires });
		const noExpiryValue = JSON.stringify({ value: "forever" });
		await keyv.set(expiredKey, JSON.stringify({ value: "old", expires: pastExpires }), pastExpires);
		await keyv.set(validKey, validValue, futureExpires);
		await keyv.set(noExpiryKey, noExpiryValue);

		await keyv.clearExpired();

		expect(await keyv.get(expiredKey)).toBeUndefined();
		expect(await keyv.get(validKey)).toBe(validValue);
		expect(await keyv.get(noExpiryKey)).toBe(noExpiryValue);
	});

	test("is a no-op when no entries are expired", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const key = faker.string.alphanumeric(10);
		const futureExpires = Date.now() + 60_000;
		const value = JSON.stringify({ value: "ok", expires: futureExpires });
		await keyv.set(key, value, futureExpires);

		await keyv.clearExpired();

		expect(await keyv.get(key)).toBe(value);
	});

	// Regression: before v6 the adapter recovered `expires` by JSON.parsing the stored
	// value, which silently failed for compressed/encrypted/msgpackr/superjson output and
	// left the expires column NULL. The contract now passes expires directly.
	test("populates the expires column for non-JSON encoded values so expiry still works", async () => {
		// Keyv and the adapter both read the clock through Date.now(). Freezing it keeps the entry
		// from expiring between set() and the first get(), however slow the round trips are.
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			const store = new KeyvPostgres({ uri: postgresUri });
			const serialization = {
				stringify: (data: unknown) => `RAW:${JSON.stringify(data)}`,
				parse: <T>(data: string): T => JSON.parse(String(data).slice(4)) as T,
			};
			// Opt out of Keyv-layer expiry so this test isolates the store's own expires column.
			const keyv = new Keyv({ store, serialization, checkExpired: false });
			const key = faker.string.uuid();
			const stored = faker.lorem.word();
			await keyv.set(key, stored, 100);
			expect(await keyv.get(key)).toBe(stored);
			vi.setSystemTime(Date.now() + 200);
			// With checkExpired off, expiry is driven entirely by the store's expires column.
			expect(await keyv.get(key)).toBeUndefined();
			await store.clearExpired();
			expect(await store.has(key)).toBe(false);
			await keyv.disconnect();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("expires column", () => {
	test("set stores the provided expires alongside the value", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const key = faker.string.alphanumeric(10);
		const futureExpires = Date.now() + 60_000;
		const value = JSON.stringify({ value: "test-value", expires: futureExpires });
		await keyv.set(key, value, futureExpires);
		expect(await keyv.get(key)).toBe(value);
	});

	test("set stores null expires when no expires is provided", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const key = faker.string.alphanumeric(10);
		const value = JSON.stringify({ value: "no-ttl-value" });
		await keyv.set(key, value);
		expect(await keyv.get(key)).toBe(value);
	});

	test("set updates the expires column on upsert", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const key = faker.string.alphanumeric(10);
		const firstExpires = Date.now() + 60_000;
		const secondExpires = Date.now() + 120_000;
		const value2 = JSON.stringify({ value: "v2", expires: secondExpires });
		await keyv.set(key, JSON.stringify({ value: "v1", expires: firstExpires }), firstExpires);
		await keyv.set(key, value2, secondExpires);
		expect(await keyv.get(key)).toBe(value2);
	});

	test("setMany stores the provided expires for each entry", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const key1 = faker.string.alphanumeric(10);
		const key2 = faker.string.alphanumeric(10);
		const key3 = faker.string.alphanumeric(10);
		const expires1 = Date.now() + 60_000;
		const expires2 = Date.now() + 120_000;
		const value1 = JSON.stringify({ value: "v1", expires: expires1 });
		const value2 = JSON.stringify({ value: "v2", expires: expires2 });
		const value3 = JSON.stringify({ value: "v3" });
		await keyv.setMany([
			{ key: key1, value: value1, expires: expires1 },
			{ key: key2, value: value2, expires: expires2 },
			{ key: key3, value: value3 },
		]);
		expect(await keyv.get(key1)).toBe(value1);
		expect(await keyv.get(key2)).toBe(value2);
		expect(await keyv.get(key3)).toBe(value3);
	});

	test("is populated when using Keyv core with a TTL", async () => {
		const keyv = new Keyv({ store: new KeyvPostgres({ uri: postgresUri }), ttl: 60_000 });
		const key = faker.string.alphanumeric(10);
		const value = faker.lorem.sentence();
		await keyv.set(key, value);
		expect(await keyv.get(key)).toBe(value);
	});
});

describe("clearExpiredInterval", () => {
	test("defaults to 0 (disabled)", () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		expect(keyv.clearExpiredInterval).toBe(0);
	});

	test("can be set via constructor options", () => {
		const keyv = new KeyvPostgres({ uri: postgresUri, clearExpiredInterval: 5000 });
		expect(keyv.clearExpiredInterval).toBe(5000);
		keyv.clearExpiredInterval = 0;
	});

	test("getter and setter work", () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		expect(keyv.clearExpiredInterval).toBe(0);
		keyv.clearExpiredInterval = 3000;
		expect(keyv.clearExpiredInterval).toBe(3000);
		keyv.clearExpiredInterval = 0;
	});

	test("setting to 0 stops an active timer", () => {
		const keyv = new KeyvPostgres({ uri: postgresUri, clearExpiredInterval: 1000 });
		expect(keyv.clearExpiredInterval).toBe(1000);
		keyv.clearExpiredInterval = 0;
		expect(keyv.clearExpiredInterval).toBe(0);
	});

	test("runs an interval longer than Node's timer limit at the limit, not every millisecond", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const clearExpired = vi.spyOn(keyv, "clearExpired").mockResolvedValue(undefined);
		const setInterval = vi.spyOn(globalThis, "setInterval");

		try {
			keyv.clearExpiredInterval = 30 * 24 * 60 * 60 * 1000;
			expect(keyv.clearExpiredInterval).toBe(30 * 24 * 60 * 60 * 1000);
			expect(setInterval).toHaveBeenLastCalledWith(expect.any(Function), 2_147_483_647);
			await new Promise((resolve) => {
				setTimeout(resolve, 50);
			});
			expect(clearExpired).not.toHaveBeenCalled();
		} finally {
			keyv.clearExpiredInterval = 0;
			setInterval.mockRestore();
		}
	});

	test("automatically clears expired entries on the configured schedule", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri, clearExpiredInterval: 100 });
		const expiredKey = faker.string.alphanumeric(10);
		const validKey = faker.string.alphanumeric(10);
		const pastExpires = Date.now() - 60_000;
		const futureExpires = Date.now() + 60_000;
		const validValue = JSON.stringify({ value: "fresh", expires: futureExpires });
		await keyv.set(expiredKey, JSON.stringify({ value: "old", expires: pastExpires }), pastExpires);
		await keyv.set(validKey, validValue, futureExpires);

		// Wait for the interval to fire.
		await new Promise((resolve) => {
			setTimeout(resolve, 300);
		});

		expect(await keyv.get(expiredKey)).toBeUndefined();
		expect(await keyv.get(validKey)).toBe(validValue);
		keyv.clearExpiredInterval = 0;
	});

	test("is stopped on disconnect", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri, clearExpiredInterval: 100 });
		expect(keyv.clearExpiredInterval).toBe(100);
		// After disconnect the timer is stopped; verify no errors are thrown.
		await keyv.disconnect();
		expect(keyv.clearExpiredInterval).toBe(100);
	});

	test("does not overlap automatic cleanup runs", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		let releaseCleanup = () => {};
		const blockedCleanup = new Promise<void>((resolve) => {
			releaseCleanup = resolve;
		});
		const clearExpired = vi
			.spyOn(keyv, "clearExpired")
			.mockImplementation(async () => blockedCleanup);

		try {
			keyv.clearExpiredInterval = 50;
			await vi.waitFor(() => {
				expect(clearExpired).toHaveBeenCalledTimes(1);
			});
			await new Promise((resolve) => {
				setTimeout(resolve, 120);
			});
			expect(clearExpired).toHaveBeenCalledTimes(1);
		} finally {
			keyv.clearExpiredInterval = 0;
			releaseCleanup();
		}
	});
});

describe("namespace", () => {
	test("stores the same key independently across namespaces", async () => {
		const ns1 = faker.string.alphanumeric(8);
		const ns2 = faker.string.alphanumeric(8);
		const postgres1 = new KeyvPostgres({ uri: postgresUri });
		postgres1.namespace = ns1;
		const postgres2 = new KeyvPostgres({ uri: postgresUri });
		postgres2.namespace = ns2;

		const key = faker.string.alphanumeric(10);
		const val1 = faker.lorem.sentence();
		const val2 = faker.lorem.sentence();
		await postgres1.set(key, val1);
		await postgres2.set(key, val2);

		expect(await postgres1.get(key)).toBe(val1);
		expect(await postgres2.get(key)).toBe(val2);
	});

	test("keeps a key that starts with the namespace apart from the key without it", async () => {
		const ns = faker.string.alphanumeric(8);
		const postgres = new KeyvPostgres({ uri: postgresUri });
		postgres.namespace = ns;

		const key = faker.string.alphanumeric(10);
		const prefixedKey = `${ns}:${key}`;
		await postgres.set(prefixedKey, "prefixed");
		await postgres.set(key, "plain");

		expect(await postgres.get(prefixedKey)).toBe("prefixed");
		expect(await postgres.get(key)).toBe("plain");
		expect(await postgres.getMany([prefixedKey, key])).toEqual(["prefixed", "plain"]);
		expect(await postgres.delete(key)).toBe(true);
		expect(await postgres.has(prefixedKey)).toBe(true);
	});

	test("stores and retrieves with the default namespace", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const key = faker.string.alphanumeric(10);
		const value = faker.lorem.sentence();
		await keyv.set(key, value);
		expect(await keyv.get(key)).toBe(value);
	});

	test("clear only affects the configured namespace", async () => {
		const ns1 = faker.string.alphanumeric(8);
		const ns2 = faker.string.alphanumeric(8);
		const postgres1 = new KeyvPostgres({ uri: postgresUri });
		postgres1.namespace = ns1;
		const postgres2 = new KeyvPostgres({ uri: postgresUri });
		postgres2.namespace = ns2;

		const key = faker.string.alphanumeric(10);
		const val2 = faker.lorem.sentence();
		await postgres1.set(`${ns1}:${key}`, faker.lorem.sentence());
		await postgres2.set(`${ns2}:${key}`, val2);

		await postgres1.clear();

		expect(await postgres1.get(`${ns1}:${key}`)).toBeUndefined();
		expect(await postgres2.get(`${ns2}:${key}`)).toBe(val2);
	});

	test("an empty string namespace is the default namespace for iterator and clear", async () => {
		const postgres = new KeyvPostgres({ uri: postgresUri });
		postgres.namespace = "";
		const key = faker.string.alphanumeric(10);
		const value = faker.lorem.sentence();
		await postgres.set(key, value);

		const collected = new Map<string, string | undefined>();
		for await (const [entryKey, entryValue] of postgres.iterator()) {
			collected.set(entryKey, entryValue);
		}

		expect(collected.get(key)).toBe(value);

		await postgres.clear();
		expect(await postgres.has(key)).toBe(false);
	});

	test("delete is scoped to the namespace", async () => {
		const ns1 = faker.string.alphanumeric(8);
		const ns2 = faker.string.alphanumeric(8);
		const postgres1 = new KeyvPostgres({ uri: postgresUri });
		postgres1.namespace = ns1;
		const postgres2 = new KeyvPostgres({ uri: postgresUri });
		postgres2.namespace = ns2;

		const key = faker.string.alphanumeric(10);
		const val2 = faker.lorem.sentence();
		await postgres1.set(`${ns1}:${key}`, faker.lorem.sentence());
		await postgres2.set(`${ns2}:${key}`, val2);

		expect(await postgres1.delete(`${ns1}:${key}`)).toBe(true);
		expect(await postgres1.get(`${ns1}:${key}`)).toBeUndefined();
		expect(await postgres2.get(`${ns2}:${key}`)).toBe(val2);
	});

	test("deleteMany is scoped to the namespace", async () => {
		const ns1 = faker.string.alphanumeric(8);
		const ns2 = faker.string.alphanumeric(8);
		const postgres1 = new KeyvPostgres({ uri: postgresUri });
		postgres1.namespace = ns1;
		const postgres2 = new KeyvPostgres({ uri: postgresUri });
		postgres2.namespace = ns2;

		const key = faker.string.alphanumeric(10);
		const val2 = faker.lorem.sentence();
		await postgres1.set(`${ns1}:${key}`, faker.lorem.sentence());
		await postgres2.set(`${ns2}:${key}`, val2);

		expect(await postgres1.deleteMany([`${ns1}:${key}`])).toEqual([true]);
		expect(await postgres1.get(`${ns1}:${key}`)).toBeUndefined();
		expect(await postgres2.get(`${ns2}:${key}`)).toBe(val2);
	});

	test("has is scoped to the namespace", async () => {
		const ns1 = faker.string.alphanumeric(8);
		const ns2 = faker.string.alphanumeric(8);
		const postgres1 = new KeyvPostgres({ uri: postgresUri });
		postgres1.namespace = ns1;
		const postgres2 = new KeyvPostgres({ uri: postgresUri });
		postgres2.namespace = ns2;

		const key = faker.string.alphanumeric(10);
		await postgres1.set(`${ns1}:${key}`, faker.lorem.sentence());

		expect(await postgres1.has(`${ns1}:${key}`)).toBe(true);
		// ns2 should not see ns1's key.
		expect(await postgres2.has(`${ns2}:${key}`)).toBe(false);
	});

	test("hasMany is scoped to the namespace", async () => {
		const ns1 = faker.string.alphanumeric(8);
		const ns2 = faker.string.alphanumeric(8);
		const postgres1 = new KeyvPostgres({ uri: postgresUri });
		postgres1.namespace = ns1;
		const postgres2 = new KeyvPostgres({ uri: postgresUri });
		postgres2.namespace = ns2;

		const key = faker.string.alphanumeric(10);
		await postgres1.set(`${ns1}:${key}`, faker.lorem.sentence());
		await postgres2.set(`${ns2}:${key}`, faker.lorem.sentence());

		expect(await postgres1.hasMany([`${ns1}:${key}`])).toEqual([true]);
		expect(await postgres1.hasMany([`${ns2}:${key}`])).toEqual([false]);
	});

	test("getMany is scoped to the namespace", async () => {
		const ns1 = faker.string.alphanumeric(8);
		const ns2 = faker.string.alphanumeric(8);
		const postgres1 = new KeyvPostgres({ uri: postgresUri });
		postgres1.namespace = ns1;
		const postgres2 = new KeyvPostgres({ uri: postgresUri });
		postgres2.namespace = ns2;

		const key = faker.string.alphanumeric(10);
		const val1 = faker.lorem.sentence();
		await postgres1.set(`${ns1}:${key}`, val1);
		await postgres2.set(`${ns2}:${key}`, faker.lorem.sentence());

		expect(await postgres1.getMany([`${ns1}:${key}`])).toEqual([val1]);
		expect(await postgres1.getMany([`${ns2}:${key}`])).toEqual([undefined]);
	});

	test("setMany is scoped to the namespace", async () => {
		const ns1 = faker.string.alphanumeric(8);
		const ns2 = faker.string.alphanumeric(8);
		const postgres1 = new KeyvPostgres({ uri: postgresUri });
		postgres1.namespace = ns1;
		const postgres2 = new KeyvPostgres({ uri: postgresUri });
		postgres2.namespace = ns2;

		const key1 = faker.string.alphanumeric(10);
		const key2 = faker.string.alphanumeric(10);
		const val1 = faker.lorem.sentence();
		const val2 = faker.lorem.sentence();
		await postgres1.setMany([
			{ key: `${ns1}:${key1}`, value: val1 },
			{ key: `${ns1}:${key2}`, value: val2 },
		]);

		expect(await postgres1.get(`${ns1}:${key1}`)).toBe(val1);
		expect(await postgres1.get(`${ns1}:${key2}`)).toBe(val2);
		// ns2 should not see ns1's keys.
		expect(await postgres2.get(`${ns2}:${key1}`)).toBeUndefined();
	});

	test("two Keyv instances with different namespaces do not conflict", async () => {
		const nsA = faker.string.alphanumeric(8);
		const nsB = faker.string.alphanumeric(8);
		const keyvA = new Keyv({ store: new KeyvPostgres({ uri: postgresUri }), namespace: nsA });
		const keyvB = new Keyv({ store: new KeyvPostgres({ uri: postgresUri }), namespace: nsB });

		const key = faker.string.alphanumeric(10);
		const valA = faker.lorem.sentence();
		const valB = faker.lorem.sentence();
		expect(await keyvA.set(key, valA)).toBe(true);
		expect(await keyvA.get(key)).toBe(valA);
		expect(await keyvB.set(key, valB)).toBe(true);
		expect(await keyvB.get(key)).toBe(valB);
		// Ensure they didn't overwrite each other.
		expect(await keyvA.get(key)).toBe(valA);
	});
});

describe("iterator", () => {
	test("iterates over the default namespace", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const key1 = faker.string.alphanumeric(10);
		const val1 = faker.lorem.sentence();
		const key2 = faker.string.alphanumeric(10);
		const val2 = faker.lorem.sentence();
		const key3 = faker.string.alphanumeric(10);
		const val3 = faker.lorem.sentence();
		await keyv.set(key1, val1);
		await keyv.set(key2, val2);
		await keyv.set(key3, val3);

		const collected = new Map<string, string | undefined>();
		for await (const [key, value] of keyv.iterator()) {
			collected.set(key, value);
		}

		expect(collected.get(key1)).toBe(val1);
		expect(collected.get(key2)).toBe(val2);
		expect(collected.get(key3)).toBe(val3);
	});

	test("iterates over a configured namespace without passing it to iterator()", async () => {
		const ns = faker.string.alphanumeric(8);
		const keyv = new KeyvPostgres({ uri: postgresUri });
		keyv.namespace = ns;
		const key1 = faker.string.alphanumeric(10);
		const val1 = faker.lorem.sentence();
		const key2 = faker.string.alphanumeric(10);
		const val2 = faker.lorem.sentence();
		await keyv.set(key1, val1);
		await keyv.set(key2, val2);

		const collected = new Map<string, string | undefined>();
		for await (const [key, value] of keyv.iterator()) {
			collected.set(key, value);
		}

		expect(collected.size).toBe(2);
		expect(collected.get(key1)).toBe(val1);
		expect(collected.get(key2)).toBe(val2);
	});

	test("only yields keys from the configured namespace", async () => {
		const ns1 = faker.string.alphanumeric(8);
		const ns2 = faker.string.alphanumeric(8);
		const postgres1 = new KeyvPostgres({ uri: postgresUri });
		postgres1.namespace = ns1;
		const postgres2 = new KeyvPostgres({ uri: postgresUri });
		postgres2.namespace = ns2;

		const key1 = faker.string.alphanumeric(10);
		const key2 = faker.string.alphanumeric(10);
		const key3 = faker.string.alphanumeric(10);
		await postgres1.set(key1, faker.lorem.word());
		await postgres1.set(key2, faker.lorem.word());
		await postgres2.set(key3, faker.lorem.word());

		const keys: string[] = [];
		for await (const [key] of postgres1.iterator()) {
			keys.push(key);
		}

		expect(keys.length).toBe(2);
		expect(keys).toContain(key1);
		expect(keys).toContain(key2);
	});

	test("paginates correctly with the default namespace", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri, iterationLimit: 2 });
		const keysToSet = [
			faker.string.alphanumeric(10),
			faker.string.alphanumeric(10),
			faker.string.alphanumeric(10),
		];
		for (const key of keysToSet) {
			await keyv.set(key, faker.lorem.word());
		}

		const keys: string[] = [];
		for await (const [key] of keyv.iterator()) {
			keys.push(key);
		}

		expect(keys.length).toBe(3);
		for (const key of keysToSet) {
			expect(keys).toContain(key);
		}
	});

	test("falls back to the default limit when iterationLimit is 0", async () => {
		const ns = faker.string.alphanumeric(8);
		const keyv = new KeyvPostgres({ uri: postgresUri, iterationLimit: 0 });
		keyv.namespace = ns;
		const key = faker.string.alphanumeric(10);
		await keyv.set(key, faker.lorem.word());

		const keys: string[] = [];
		for await (const [k] of keyv.iterator()) {
			keys.push(k);
		}

		expect(keys).toContain(key);
	});

	test("skips expired entries", async () => {
		const ns = faker.string.alphanumeric(8);
		const keyv = new KeyvPostgres({ uri: postgresUri });
		keyv.namespace = ns;
		const validKey = faker.string.alphanumeric(10);
		const expiredKey = faker.string.alphanumeric(10);
		const validValue = faker.lorem.word();
		await keyv.set(validKey, validValue, Date.now() + 60_000);
		await keyv.set(expiredKey, faker.lorem.word(), Date.now() - 1000);

		const collected = new Map<string, string | undefined>();
		for await (const [key, value] of keyv.iterator()) {
			collected.set(key, value);
		}

		expect(collected.get(validKey)).toBe(validValue);
		expect(collected.has(expiredKey)).toBe(false);
	});

	test("yields undefined (not null) for a key stored with a null value", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const key = faker.string.alphanumeric(10);
		// biome-ignore lint/suspicious/noExplicitAny: testing null value path
		await keyv.set(key, null as any);

		const collected = new Map<string, string | undefined>();
		for await (const [entryKey, value] of keyv.iterator()) {
			collected.set(entryKey, value);
		}

		expect(collected.has(key)).toBe(true);
		expect(collected.get(key)).toBeUndefined();
		expect(collected.get(key)).not.toBeNull();
	});
});

describe("schema", () => {
	test("stores keys independently across non-public schemas", async () => {
		const keyv1 = new KeyvPostgres({ uri: postgresUri, schema: "keyvtest1" });
		const keyv2 = new KeyvPostgres({ uri: postgresUri, schema: "keyvtest2" });
		const key1 = faker.string.alphanumeric(10);
		const value1 = faker.lorem.sentence();
		const key2 = faker.string.alphanumeric(10);
		const value2 = faker.lorem.sentence();
		await keyv1.set(key1, value1);
		await keyv2.set(key2, value2);
		expect(await keyv1.get(key1)).toBe(value1);
		expect(await keyv2.get(key2)).toBe(value2);
	});
});

describe("unlogged table", () => {
	test("stores and retrieves values", async () => {
		const keyv = createKeyv({ uri: postgresUri, useUnloggedTable: true });
		const key = faker.string.alphanumeric(10);
		const value = faker.lorem.sentence();
		expect(await keyv.set(key, value)).toBe(true);
		expect(await keyv.get(key)).toBe(value);
	});
});

describe("SQL injection prevention", () => {
	test("has prevents a DROP TABLE injection", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const safeKey = faker.string.alphanumeric(10);
		const safeValue = faker.lorem.word();
		await keyv.set(safeKey, safeValue);
		expect(await keyv.has("'; DROP TABLE keyv; --")).toBe(false);
		// The table and the safe key should still be intact.
		expect(await keyv.has(safeKey)).toBe(true);
	});

	test("handles keys with single quotes", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const keyWithQuote = "key'with'quotes";
		const quotedValue = faker.lorem.word();
		await keyv.set(keyWithQuote, quotedValue);
		expect(await keyv.has(keyWithQuote)).toBe(true);
		expect(await keyv.get(keyWithQuote)).toBe(quotedValue);
	});

	test("handles keys with special SQL characters", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const specialKeys = [
			"key;with;semicolon",
			"key--with--dashes",
			"key/*comment*/",
			"key\\with\\backslash",
		];
		const specialValue = faker.lorem.word();
		for (const key of specialKeys) {
			await keyv.set(key, specialValue);
			expect(await keyv.has(key)).toBe(true);
		}

		expect(await keyv.has("nonexistent;key")).toBe(false);
	});
});

/** Counts the rows stored for `keys`, expired or not. */
const countRows = async (keyv: KeyvPostgres, keys: string[]): Promise<number> => {
	const { query } = keyv as unknown as {
		query: (sql: string, values: unknown[]) => Promise<Array<{ count: string }>>;
	};
	const rows = await query(
		`SELECT COUNT(*) AS count FROM ${keyv.schema}.${keyv.table} WHERE key = ANY($1)`,
		[keys],
	);
	return Number(rows[0].count);
};

describe("delete", () => {
	test("returns false for an expired key and removes its row", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const key = faker.string.alphanumeric(10);
		await keyv.set(key, faker.lorem.word(), Date.now() - 1000);
		expect(await countRows(keyv, [key])).toBe(1);
		expect(await keyv.delete(key)).toBe(false);
		expect(await countRows(keyv, [key])).toBe(0);
	});
});

describe("deleteMany", () => {
	test("returns false for expired keys and removes their rows", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const expiredKey = faker.string.alphanumeric(10);
		const liveKey = faker.string.alphanumeric(10);
		const futureKey = faker.string.alphanumeric(10);
		await keyv.set(expiredKey, faker.lorem.word(), Date.now() - 1000);
		await keyv.set(liveKey, faker.lorem.word());
		await keyv.set(futureKey, faker.lorem.word(), Date.now() + 60_000);
		expect(await keyv.deleteMany([expiredKey, liveKey, futureKey])).toEqual([false, true, true]);
		expect(await countRows(keyv, [expiredKey, liveKey, futureKey])).toBe(0);
	});

	test("returns an empty array for no keys", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		expect(await keyv.deleteMany([])).toEqual([]);
	});

	test("returns per-key results for existing and missing keys", async () => {
		const keyv = new KeyvPostgres({ uri: postgresUri });
		const key1 = faker.string.alphanumeric(10);
		const key2 = faker.string.alphanumeric(10);
		await keyv.set(key1, faker.lorem.word());
		await keyv.set(key2, faker.lorem.word());
		expect(await keyv.deleteMany([key1, faker.string.alphanumeric(10), key2])).toEqual([
			true,
			false,
			true,
		]);
		expect(await keyv.has(key1)).toBe(false);
		expect(await keyv.has(key2)).toBe(false);
	});
});

describe("init", () => {
	test("completes the schema when a different connection creates the table first", async () => {
		const table = `keyv_init_race_${faker.string.alphanumeric(12)}`;
		const tableEsc = `"${table}"`;
		const admin = new pg.Pool({ connectionString: postgresUri });
		const winner = await admin.connect();
		let keyv: KeyvPostgres | undefined;

		try {
			// The table is not visible to the adapter until COMMIT, so its CREATE TABLE waits for this
			// transaction and then fails with 23505, as it does when two processes start together.
			await winner.query("BEGIN");
			await winner.query(
				`CREATE TABLE ${tableEsc} (key VARCHAR(255) NOT NULL, value TEXT, namespace VARCHAR(255) DEFAULT NULL, expires BIGINT DEFAULT NULL)`,
			);

			keyv = new KeyvPostgres({ uri: postgresUri, table });
			const errors: unknown[] = [];
			keyv.on("error", (error: unknown) => errors.push(error));

			await vi.waitFor(
				async () => {
					const waiting = await admin.query(
						"SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE $1",
						[`CREATE TABLE IF NOT EXISTS %${tableEsc}%`],
					);
					expect(waiting.rows).toHaveLength(1);
				},
				{ timeout: 3000 },
			);
			await winner.query("COMMIT");

			expect(await keyv.set(faker.string.alphanumeric(10), faker.lorem.word())).toBe(true);
			expect(errors).toEqual([]);
			const indexes = await admin.query(
				"SELECT indexname FROM pg_indexes WHERE tablename = $1 ORDER BY indexname",
				[table],
			);
			expect(indexes.rows.map((row) => row.indexname)).toEqual([
				`${table}_expires_idx`,
				`${table}_key_namespace_idx`,
			]);
		} finally {
			// If the test fails before COMMIT, the transaction is open and the adapter waits for it.
			// ROLLBACK closes it. After COMMIT, ROLLBACK has no effect.
			await winner.query("ROLLBACK");
			winner.release();
			// An operation waits for `init`. Thus the adapter cannot create the table after the DROP.
			await keyv?.has(faker.string.alphanumeric(10));
			await admin.query(`DROP TABLE IF EXISTS ${tableEsc}`);
			await admin.end();
		}
	});
});

describe("connection", () => {
	test("closes the connection on disconnect", async () => {
		const keyv = new KeyvPostgres({
			uri: postgresUri,
			application_name: `disconnect-${faker.string.alphanumeric(8)}`,
		});
		const key = faker.string.alphanumeric(10);
		expect(await keyv.get(key)).toBeUndefined();
		await keyv.disconnect();
		await expect(keyv.get(key)).rejects.toBeDefined();
	});

	test("disconnect is a no-op when the pool is already closed", async () => {
		const keyv = new KeyvPostgres({
			uri: postgresUri,
			application_name: `disconnect-twice-${faker.string.alphanumeric(8)}`,
		});
		await keyv.get(faker.string.alphanumeric(10));
		await keyv.disconnect();
		await keyv.disconnect();
	});

	test("releases the pool it connected with after uri changes", async () => {
		const applicationName = `uri-change-${faker.string.alphanumeric(8)}`;
		const otherUri = `${postgresUri}?application_name=${applicationName}`;
		const keyv = new KeyvPostgres({ uri: postgresUri, application_name: applicationName });
		const other = new KeyvPostgres({ uri: otherUri, application_name: applicationName });
		const connection = (keyv as unknown as { _pool: Pool })._pool;
		await keyv.get(faker.string.alphanumeric(10));

		keyv.uri = otherUri;
		await keyv.disconnect();

		const key = faker.string.alphanumeric(10);
		expect(await other.set(key, "value")).toBe(true);
		expect(await other.get(key)).toBe("value");
		expect(connection.ended).toBe(true);
		await other.disconnect();
	});

	test("releases a shared pool reference once when disconnect is called twice", async () => {
		const applicationName = `disconnect-shared-${faker.string.alphanumeric(8)}`;
		const first = new KeyvPostgres({ uri: postgresUri, application_name: applicationName });
		const second = new KeyvPostgres({ uri: postgresUri, application_name: applicationName });
		await first.get(faker.string.alphanumeric(10));
		await first.disconnect();
		await first.disconnect();

		const key = faker.string.alphanumeric(10);
		expect(await second.set(key, "value")).toBe(true);
		expect(await second.get(key)).toBe("value");
		await second.disconnect();
	});

	test("keeps a shared pool open until the last adapter disconnects", async () => {
		const applicationName = `shared-pool-${faker.string.alphanumeric(8)}`;
		const first = new KeyvPostgres({ uri: postgresUri, application_name: applicationName });
		const second = new KeyvPostgres({ uri: postgresUri, application_name: applicationName });
		const key = faker.string.alphanumeric(10);
		const value = faker.lorem.word();
		await first.set(key, value);
		await first.disconnect();
		expect(await second.get(key)).toBe(value);
		await second.disconnect();
		await expect(second.get(key)).rejects.toBeDefined();
	});

	test("emits error only on the adapters that use the pool when the server closes an idle connection", async () => {
		const options = {
			uri: postgresUri,
			application_name: `idle-error-${faker.string.alphanumeric(8)}`,
			max: 1,
		};
		const closed = new KeyvPostgres(options);
		const open = new KeyvPostgres(options);
		const closedErrors: unknown[] = [];
		const openErrors: unknown[] = [];
		closed.on("error", (error: unknown) => closedErrors.push(error));
		open.on("error", (error: unknown) => openErrors.push(error));
		await closed.get(faker.string.alphanumeric(10));
		await open.get(faker.string.alphanumeric(10));
		await closed.disconnect();

		const admin = new pg.Client({ connectionString: postgresUri });
		await admin.connect();
		try {
			await admin.query(
				"SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1",
				[options.application_name],
			);
		} finally {
			await admin.end();
		}

		await vi.waitFor(
			() => {
				expect(openErrors).toHaveLength(1);
			},
			{ timeout: 3000 },
		);
		expect(openErrors[0]).toBeInstanceOf(Error);
		expect(closedErrors).toEqual([]);

		const key = faker.string.alphanumeric(10);
		expect(await open.set(key, "value")).toBe(true);
		expect(await open.get(key)).toBe("value");
		await open.disconnect();
	});
});

describe("createKeyv", () => {
	test("returns a Keyv instance from a uri string", async () => {
		const keyv = createKeyv(postgresUri);
		expect(keyv).toBeInstanceOf(Keyv);
		const key = faker.string.alphanumeric(10);
		const value = faker.lorem.sentence();
		expect(await keyv.set(key, value)).toBe(true);
		expect(await keyv.get(key)).toBe(value);
	});

	test("returns a Keyv instance from an options object", async () => {
		const keyv = createKeyv({ uri: postgresUri });
		expect(keyv).toBeInstanceOf(Keyv);
		const key = faker.string.alphanumeric(10);
		const value = faker.lorem.sentence();
		expect(await keyv.set(key, value)).toBe(true);
		expect(await keyv.get(key)).toBe(value);
	});
});
