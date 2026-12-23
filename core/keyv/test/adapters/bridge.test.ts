import { EventEmitter } from "node:events";
import { faker } from "@faker-js/faker";
import { describe, expect, test, vi } from "vitest";
import { KeyvBridgeAdapter, type KeyvBridgeStore } from "../../src/adapters/bridge.js";
import { Keyv } from "../../src/keyv.js";
import { KeyvEvents } from "../../src/types/keyv.js";

function createMinimalStore() {
	const map = new Map<string, unknown>();
	return {
		async get(key: string) {
			return map.get(key);
		},
		async set(key: string, value: unknown, _ttl?: number) {
			map.set(key, value);
		},
		async delete(key: string) {
			return map.delete(key);
		},
		async clear() {
			map.clear();
		},
		_map: map,
	};
}

function createFullStore() {
	const map = new Map<string, unknown>();
	return {
		async get(key: string) {
			return map.get(key);
		},
		async set(key: string, value: unknown, _ttl?: number) {
			map.set(key, value);
		},
		async delete(key: string) {
			return map.delete(key);
		},
		async clear() {
			map.clear();
		},
		async has(key: string) {
			return map.has(key);
		},
		async hasMany(keys: string[]) {
			return keys.map((key) => map.has(key));
		},
		async getMany(keys: string[]) {
			return keys.map((key) => map.get(key));
		},
		async setMany(entries: Array<{ key: string; value: unknown; ttl?: number }>) {
			for (const entry of entries) {
				map.set(entry.key, entry.value);
			}
			return entries.map(() => true);
		},
		async deleteMany(keys: string[]) {
			return keys.map((key) => map.delete(key));
		},
		async *iterator(_namespace?: string) {
			for (const [key, value] of map) {
				yield [key, value];
			}
		},
		async disconnect() {},
		_map: map,
	};
}

describe("KeyvBridgeAdapter - Constructor and Options", () => {
	test("should accept a store, allow setting a new store, and detect capabilities", () => {
		const store = createMinimalStore();
		const bridge = new KeyvBridgeAdapter(store);
		expect(bridge.store).toBe(store);

		const newStore = createMinimalStore();
		bridge.store = newStore;
		expect(bridge.store).toBe(newStore);

		// Minimal store capabilities
		expect(bridge.capabilities.methods.get.exists).toBe(true);
		expect(bridge.capabilities.methods.has.exists).toBe(false);
		expect(bridge.capabilities.methods.iterator.exists).toBe(false);

		// Full store capabilities
		const fullBridge = new KeyvBridgeAdapter(createFullStore());
		expect(fullBridge.capabilities.methods.has.exists).toBe(true);
		expect(fullBridge.capabilities.methods.getMany.exists).toBe(true);
		expect(fullBridge.capabilities.methods.iterator.exists).toBe(true);
		expect(fullBridge.capabilities.methods.disconnect.exists).toBe(true);
	});

	test("namespace and namespaceSeparator options, defaults, and setters", () => {
		const store = createMinimalStore();
		const ns = faker.string.alphanumeric(8);
		const bridge1 = new KeyvBridgeAdapter(store, { namespace: ns, namespaceSeparator: ":" });
		expect(bridge1.namespace).toBe(ns);
		expect(bridge1.namespaceSeparator).toBe(":");

		const bridge2 = new KeyvBridgeAdapter(store);
		expect(bridge2.namespace).toBeUndefined();
		expect(bridge2.namespaceSeparator).toBe("::");

		bridge2.namespace = "test";
		expect(bridge2.namespace).toBe("test");
		bridge2.namespace = undefined;
		expect(bridge2.namespace).toBeUndefined();
		bridge2.namespaceSeparator = "/";
		expect(bridge2.namespaceSeparator).toBe("/");

		// An empty separator is kept rather than replaced by the default
		expect(new KeyvBridgeAdapter(store, { namespaceSeparator: "" }).namespaceSeparator).toBe("");
	});
});

describe("KeyvBridgeAdapter - Key Prefix", () => {
	test("getKeyPrefix with and without namespace and custom separator", () => {
		const store = createMinimalStore();
		const bridge = new KeyvBridgeAdapter(store);
		const key = faker.string.uuid();
		const ns = faker.string.alphanumeric(8);
		expect(bridge.getKeyPrefix(key, ns)).toBe(`${ns}::${key}`);
		expect(bridge.getKeyPrefix(key)).toBe(key);

		const bridge2 = new KeyvBridgeAdapter(store, { namespaceSeparator: ":" });
		expect(bridge2.getKeyPrefix(key, ns)).toBe(`${ns}:${key}`);
	});

	test("getKeyPrefixData with and without namespace", () => {
		const store = createMinimalStore();
		const ns = faker.string.alphanumeric(8);
		const key = faker.string.uuid();
		const bridge = new KeyvBridgeAdapter(store, { namespace: ns });
		expect(bridge.getKeyPrefixData(`${ns}::${key}`)).toEqual({ key, namespace: ns });

		const bridge2 = new KeyvBridgeAdapter(store);
		expect(bridge2.getKeyPrefixData(key)).toEqual({ key });

		// Key that doesn't start with namespace prefix
		const bridge3 = new KeyvBridgeAdapter(store, { namespace: "ns1" });
		expect(bridge3.getKeyPrefixData("other::foo")).toEqual({ key: "other::foo" });
	});
});

describe("KeyvBridgeAdapter - Core Operations (minimal store)", () => {
	test("should set, get, delete, and clear values with and without namespace", async () => {
		const store = createMinimalStore();
		const bridge = new KeyvBridgeAdapter(store);
		const key = faker.string.uuid();
		await bridge.set(key, "value");
		expect(await bridge.get(key)).toBe("value");
		expect(await bridge.set("key", "value")).toBe(true);

		// Delete
		expect(await bridge.delete(key)).toBe(true);
		expect(await bridge.get(key)).toBeUndefined();
		expect(await bridge.delete("nonexistent")).toBe(false);

		// Clear
		await bridge.set("key1", "value1");
		await bridge.clear();
		expect(store._map.size).toBe(0);

		// With namespace
		const ns = faker.string.alphanumeric(8);
		const nsBridge = new KeyvBridgeAdapter(store, { namespace: ns });
		await nsBridge.set("k", "v");
		expect(await nsBridge.get("k")).toBe("v");
		expect(store._map.has(`${ns}::k`)).toBe(true);
	});

	test("should return undefined for missing and null values", async () => {
		const store = createMinimalStore();
		const bridge = new KeyvBridgeAdapter(store);
		expect(await bridge.get("nonexistent")).toBeUndefined();
		store._map.set("nullkey", null);
		expect(await bridge.get("nullkey")).toBeUndefined();
	});

	test("should convert absolute expires to a relative ttl for the wrapped store", async () => {
		const setSpy = vi.fn().mockResolvedValue(undefined);
		const store: KeyvBridgeStore = { get: vi.fn(), set: setSpy, delete: vi.fn(), clear: vi.fn() };
		const bridge = new KeyvBridgeAdapter(store);
		await bridge.set("key", "value", Date.now() + 5000);
		expect(setSpy).toHaveBeenCalledWith("key", "value", expect.any(Number));
		const passedTtl = setSpy.mock.calls[0][2] as number;
		expect(passedTtl).toBeGreaterThan(4000);
		expect(passedTtl).toBeLessThanOrEqual(5000);
	});
});

describe("KeyvBridgeAdapter - TTL / Expiration", () => {
	test("should handle expired, valid, and non-expiring data", async () => {
		const store = createMinimalStore();
		const bridge = new KeyvBridgeAdapter(store);
		const key1 = faker.string.uuid();
		const key2 = faker.string.uuid();
		const key3 = faker.string.uuid();

		store._map.set(key1, { value: "old", expires: Date.now() - 1000 });
		expect(await bridge.get(key1)).toBeUndefined();
		expect(store._map.has(key1)).toBe(false);

		store._map.set(key2, { value: "fresh", expires: Date.now() + 60_000 });
		expect(await bridge.get(key2)).toEqual({ value: "fresh", expires: expect.any(Number) });

		store._map.set(key3, { value: "permanent" });
		expect(await bridge.get(key3)).toEqual({ value: "permanent" });
	});

	test("should delete rather than persist a write with an already-elapsed expires", async () => {
		const store = createFullStore();
		const bridge = new KeyvBridgeAdapter(store);
		await bridge.set("k", "live");
		expect(store._map.has("k")).toBe(true);
		// An elapsed deadline must remove the key, not store it forever with no ttl.
		expect(await bridge.set("k", "stale", Date.now() - 1000)).toBe(true);
		expect(store._map.has("k")).toBe(false);
		expect(await bridge.get("k")).toBeUndefined();
	});
});

describe("KeyvBridgeAdapter - Fallback Methods (minimal store)", () => {
	test("has should fallback to get for existing, missing, and expired keys", async () => {
		const store = createMinimalStore();
		const bridge = new KeyvBridgeAdapter(store);
		await bridge.set("key1", "value1");
		expect(await bridge.has("key1")).toBe(true);
		expect(await bridge.has("nonexistent")).toBe(false);
		store._map.set("expiredKey", { value: "old", expires: Date.now() - 1000 });
		expect(await bridge.has("expiredKey")).toBe(false);
	});

	test("hasMany, getMany, setMany, deleteMany should fallback to individual operations", async () => {
		const store = createMinimalStore();
		const bridge = new KeyvBridgeAdapter(store);
		await bridge.set("key1", "value1");
		await bridge.set("key2", "value2");

		expect(await bridge.hasMany(["key1", "key2", "key3"])).toEqual([true, true, false]);
		expect(await bridge.getMany(["key1", "key2", "key3"])).toEqual(["value1", "value2", undefined]);

		const setResult = await bridge.setMany([
			{ key: "k1", value: "v1" },
			{ key: "k2", value: "v2", ttl: 5000 },
		]);
		expect(setResult).toEqual([true, true]);
		expect(await bridge.get("k1")).toBe("v1");

		expect(await bridge.deleteMany(["key1", "key2", "key3"])).toEqual([true, true, false]);
	});

	test("deleteMany should emit error and return false on failure", async () => {
		const store: KeyvBridgeStore = {
			get: vi.fn(),
			set: vi.fn(),
			delete: vi.fn().mockRejectedValue(new Error("delete failed")),
			clear: vi.fn(),
		};
		const bridge = new KeyvBridgeAdapter(store);
		const errors: unknown[] = [];
		bridge.on(KeyvEvents.ERROR, (error: unknown) => {
			errors.push(error);
		});
		expect(await bridge.deleteMany(["key1", "key2"])).toEqual([false, false]);
		expect(errors).toHaveLength(2);
	});

	test("iterator returns empty generator and disconnect is a no-op", async () => {
		const store = createMinimalStore();
		const bridge = new KeyvBridgeAdapter(store);
		const entries: unknown[] = [];
		for await (const entry of bridge.iterator()) {
			entries.push(entry);
		}
		expect(entries).toHaveLength(0);
		await expect(bridge.disconnect()).resolves.toBeUndefined();
	});
});

describe("KeyvBridgeAdapter - Native Delegation (full store)", () => {
	test("has and hasMany should delegate with correct key prefixes", async () => {
		const store = createFullStore();
		const hasSpy = vi.spyOn(store, "has");
		const hasManySpy = vi.spyOn(store, "hasMany");
		const bridge = new KeyvBridgeAdapter(store);
		await bridge.set("key1", "value1");
		await bridge.has("key1");
		expect(hasSpy).toHaveBeenCalledWith("key1");
		await bridge.hasMany(["key1", "key2"]);
		expect(hasManySpy).toHaveBeenCalledWith(["key1", "key2"]);

		// With namespace
		const nsBridge = new KeyvBridgeAdapter(createFullStore(), { namespace: "ns" });
		const nsHasSpy = vi.spyOn(nsBridge.store, "has");
		const nsHasManySpy = vi.spyOn(nsBridge.store, "hasMany");
		await nsBridge.set("key1", "value1");
		await nsBridge.has("key1");
		expect(nsHasSpy).toHaveBeenCalledWith("ns::key1");
		await nsBridge.hasMany(["key1", "key2"]);
		expect(nsHasManySpy).toHaveBeenCalledWith(["ns::key1", "ns::key2"]);
	});

	test("getMany should delegate and handle expired/null data", async () => {
		const store = createFullStore();
		const getManySpy = vi.spyOn(store, "getMany");
		const bridge = new KeyvBridgeAdapter(store);
		await bridge.set("key1", "value1");
		await bridge.getMany(["key1", "key2"]);
		expect(getManySpy).toHaveBeenCalledWith(["key1", "key2"]);

		// Expired and null handling
		store._map.set("key1", { value: "fresh", expires: Date.now() + 60_000 });
		store._map.set("key2", { value: "old", expires: Date.now() - 1000 });
		store._map.set("key3", null);
		const result = await bridge.getMany(["key1", "key2", "key3"]);
		expect(result[0]).toEqual({ value: "fresh", expires: expect.any(Number) });
		expect(result[1]).toBeUndefined();
		expect(result[2]).toBeUndefined();
		expect(store._map.has("key2")).toBe(false);

		// With namespace
		const nsBridge = new KeyvBridgeAdapter(createFullStore(), { namespace: "ns" });
		const nsGetManySpy = vi.spyOn(nsBridge.store, "getMany");
		await nsBridge.getMany(["key1", "key2"]);
		expect(nsGetManySpy).toHaveBeenCalledWith(["ns::key1", "ns::key2"]);
	});

	test("setMany, deleteMany, disconnect should delegate with correct key prefixes", async () => {
		const store = createFullStore();
		const setManySpy = vi.spyOn(store, "setMany");
		const deleteManySpy = vi.spyOn(store, "deleteMany");
		const disconnectSpy = vi.spyOn(store, "disconnect");
		const bridge = new KeyvBridgeAdapter(store);

		expect(await bridge.setMany([{ key: "key1", value: "value1" }])).toEqual([true]);
		expect(setManySpy).toHaveBeenCalled();
		await bridge.set("key1", "value1");
		await bridge.deleteMany(["key1"]);
		expect(deleteManySpy).toHaveBeenCalledWith(["key1"]);
		await bridge.disconnect();
		expect(disconnectSpy).toHaveBeenCalled();

		// With namespace
		const nsBridge = new KeyvBridgeAdapter(createFullStore(), { namespace: "ns" });
		const nsSetManySpy = vi.spyOn(nsBridge.store, "setMany");
		const nsDeleteManySpy = vi.spyOn(nsBridge.store, "deleteMany");
		await nsBridge.setMany([{ key: "key1", value: "value1" }]);
		expect(nsSetManySpy).toHaveBeenCalledWith([{ key: "ns::key1", value: "value1" }]);
		await nsBridge.deleteMany(["key1", "key2"]);
		expect(nsDeleteManySpy).toHaveBeenCalledWith(["ns::key1", "ns::key2"]);
	});

	test("setMany should batch only live entries and delete already-expired ones", async () => {
		const store = createFullStore();
		const setManySpy = vi.spyOn(store, "setMany");
		const bridge = new KeyvBridgeAdapter(store);

		// Seed a key that the expired entry in the batch should remove.
		await bridge.set("gone", "old");
		const result = await bridge.setMany([
			{ key: "live", value: "v1", expires: Date.now() + 60_000 },
			{ key: "gone", value: "v2", expires: Date.now() - 1000 },
		]);
		expect(result).toEqual([true, true]);
		// Only the live entry is batched into the native setMany.
		expect(setManySpy).toHaveBeenCalledWith([
			{ key: "live", value: "v1", ttl: expect.any(Number) },
		]);
		expect(store._map.has("live")).toBe(true);
		expect(store._map.has("gone")).toBe(false);

		// An all-expired batch skips the native setMany entirely.
		setManySpy.mockClear();
		await bridge.set("p", "present");
		expect(await bridge.setMany([{ key: "p", value: "x", expires: Date.now() - 1 }])).toEqual([
			true,
		]);
		expect(setManySpy).not.toHaveBeenCalled();
		expect(store._map.has("p")).toBe(false);
	});

	test("setMany should report each entry the store's native setMany rejects", async () => {
		let reply: unknown;
		const store: KeyvBridgeStore = { ...createFullStore(), setMany: async () => reply };
		const bridge = new KeyvBridgeAdapter(store);
		const entries = [
			{ key: "a", value: "1" },
			{ key: "expired", value: "2", expires: Date.now() - 1000 },
			{ key: "b", value: "3" },
		];

		// One result per live entry, mapped back past the expired one
		reply = [true, false];
		expect(await bridge.setMany(entries)).toEqual([true, true, false]);

		// One boolean for the whole batch
		reply = false;
		expect(await bridge.setMany(entries)).toEqual([false, true, false]);

		// Nothing returned, as v5 adapters do, counts as success
		reply = undefined;
		expect(await bridge.setMany(entries)).toEqual([true, true, true]);
	});

	test("setMany should report each entry the store's set rejects when it has no setMany", async () => {
		const map = new Map<string, unknown>();
		const store: KeyvBridgeStore = {
			async get(key: string) {
				return map.get(key);
			},
			async set(key: string, value: unknown) {
				map.set(key, value);
				return !key.endsWith("b");
			},
			async delete(key: string) {
				return map.delete(key);
			},
			async clear() {
				map.clear();
			},
		};
		const bridge = new KeyvBridgeAdapter(store);
		expect(
			await bridge.setMany([
				{ key: "a", value: "1" },
				{ key: "b", value: "2" },
			]),
		).toEqual([true, false]);

		// Keyv passes the results through
		const keyv = new Keyv({ store });
		expect(
			await keyv.setMany([
				{ key: "a", value: "1" },
				{ key: "b", value: "2" },
			]),
		).toEqual([true, false]);
	});
});

describe("KeyvBridgeAdapter - Iterator", () => {
	test("should iterate, filter by namespace, and handle expired/non-array entries", async () => {
		const store = createFullStore();
		const bridge = new KeyvBridgeAdapter(store);
		store._map.set("key1", "value1");
		store._map.set("key2", "value2");
		const entries: unknown[] = [];
		for await (const entry of bridge.iterator()) {
			entries.push(entry);
		}
		expect(entries).toHaveLength(2);

		// Namespace filtering
		const nsBridge = new KeyvBridgeAdapter(createFullStore(), { namespace: "ns1" });
		nsBridge.store._map.set("ns1::key1", "value1");
		nsBridge.store._map.set("ns2::key2", "value2");
		const nsEntries: unknown[] = [];
		for await (const entry of nsBridge.iterator()) {
			nsEntries.push(entry);
		}
		expect(nsEntries).toHaveLength(1);
		expect(nsEntries[0]).toEqual(["key1", "value1"]);

		// Expired entries
		const expStore = createFullStore();
		const expBridge = new KeyvBridgeAdapter(expStore);
		expStore._map.set("key1", { value: "fresh", expires: Date.now() + 60_000 });
		expStore._map.set("key2", { value: "old", expires: Date.now() - 1000 });
		const expEntries: unknown[] = [];
		for await (const entry of expBridge.iterator()) {
			expEntries.push(entry);
		}
		expect(expEntries).toHaveLength(1);
		expect(expStore._map.has("key2")).toBe(false);
	});

	test("should handle non-array entries from iterator", async () => {
		const store: KeyvBridgeStore = {
			get: vi.fn(),
			set: vi.fn(),
			delete: vi.fn(),
			clear: vi.fn(),
			async *iterator() {
				yield "solo-entry";
			},
		};
		const bridge = new KeyvBridgeAdapter(store);
		const entries: unknown[] = [];
		for await (const entry of bridge.iterator()) {
			entries.push(entry);
		}
		expect(entries).toHaveLength(1);
		expect(entries[0]).toEqual(["solo-entry", undefined]);
	});
});

describe("KeyvBridgeAdapter - Clear with Namespace", () => {
	test("should clear the namespace, the whole store without one, or refuse when it can't scope", async () => {
		// With namespace + iterator: only namespaced keys
		const store1 = createFullStore();
		const bridge1 = new KeyvBridgeAdapter(store1, { namespace: "ns1" });
		store1._map.set("ns1::key1", "value1");
		store1._map.set("ns2::key2", "value2");
		await bridge1.clear();
		expect(store1._map.has("ns1::key1")).toBe(false);
		expect(store1._map.has("ns2::key2")).toBe(true);

		// No namespace: clear all
		const store2 = createFullStore();
		const bridge2 = new KeyvBridgeAdapter(store2);
		store2._map.set("key1", "value1");
		await bridge2.clear();
		expect(store2._map.size).toBe(0);

		// With namespace but no iterator: refuse rather than wipe every namespace
		const store3 = createMinimalStore();
		const bridge3 = new KeyvBridgeAdapter(store3, { namespace: "ns1" });
		store3._map.set("ns1::key1", "value1");
		store3._map.set("ns2::key2", "value2");
		await expect(bridge3.clear()).rejects.toThrow(
			`Can't clear namespace "ns1": the store has no iterator()`,
		);
		expect(store3._map.size).toBe(2);
	});

	test("Keyv should keep every entry and emit error when a namespaced clear() can't be scoped", async () => {
		const store = createMinimalStore();
		const keyv = new Keyv({ store, namespace: "ns1" });
		await keyv.set("key1", "value1");
		store._map.set("ns2::key2", "value2");

		// With no error listener the call rejects
		await expect(keyv.clear()).rejects.toThrow(
			`Can't clear namespace "ns1": the store has no iterator()`,
		);
		expect(store._map.size).toBe(2);

		const errors: unknown[] = [];
		keyv.on(KeyvEvents.ERROR, (error: unknown) => {
			errors.push(error);
		});
		await keyv.clear();
		expect(errors).toHaveLength(1);
		expect(store._map.size).toBe(2);
		expect(await keyv.get("key1")).toBe("value1");

		// Without a namespace the whole store is cleared on purpose
		keyv.namespace = undefined;
		await keyv.clear();
		expect(store._map.size).toBe(0);
	});

	test("should handle non-string and non-array iterator entries during clear", async () => {
		// Non-string key entries
		const store1: KeyvBridgeStore = {
			get: vi.fn(),
			set: vi.fn(),
			delete: vi.fn().mockResolvedValue(true),
			clear: vi.fn(),
			async *iterator() {
				yield [123, "value1"];
				yield ["ns1::key1", "value1"];
			},
		};
		const bridge1 = new KeyvBridgeAdapter(store1, { namespace: "ns1" });
		await bridge1.clear();
		expect(store1.delete).toHaveBeenCalledTimes(1);
		expect(store1.delete).toHaveBeenCalledWith("ns1::key1");

		// Non-array entries
		const store2: KeyvBridgeStore = {
			get: vi.fn(),
			set: vi.fn(),
			delete: vi.fn().mockResolvedValue(true),
			clear: vi.fn(),
			async *iterator() {
				yield "ns1::key1";
				yield "ns1::key2";
				yield "other::key3";
			},
		};
		const bridge2 = new KeyvBridgeAdapter(store2, { namespace: "ns1" });
		await bridge2.clear();
		expect(store2.delete).toHaveBeenCalledTimes(2);
	});
});

describe("KeyvBridgeAdapter - Namespace Isolation", () => {
	test("should isolate keys between namespaces", async () => {
		const store = createMinimalStore();
		const bridge1 = new KeyvBridgeAdapter(store, { namespace: "ns1" });
		const bridge2 = new KeyvBridgeAdapter(store, { namespace: "ns2" });
		await bridge1.set("key", "value1");
		await bridge2.set("key", "value2");
		expect(await bridge1.get("key")).toBe("value1");
		expect(await bridge2.get("key")).toBe("value2");
		await bridge1.delete("key");
		expect(await bridge1.get("key")).toBeUndefined();
		expect(await bridge2.get("key")).toBe("value2");
	});
});

describe("KeyvBridgeAdapter - Error Event Forwarding", () => {
	test("should forward error events from store and handle stores without on method", () => {
		// biome-ignore lint/suspicious/noExplicitAny: test mock
		const listeners = new Map<string, Array<(...args: any[]) => void>>();
		const store: KeyvBridgeStore = {
			get: vi.fn(),
			set: vi.fn(),
			delete: vi.fn(),
			clear: vi.fn(),
			// biome-ignore lint/suspicious/noExplicitAny: test mock
			on(event: string, listener: (...args: any[]) => void) {
				if (!listeners.has(event)) {
					listeners.set(event, []);
				}
				listeners.get(event)?.push(listener);
				return store;
			},
		};
		const bridge = new KeyvBridgeAdapter(store);
		const errors: unknown[] = [];
		bridge.on(KeyvEvents.ERROR, (error: unknown) => {
			errors.push(error);
		});
		const storeErrorListeners = listeners.get(KeyvEvents.ERROR) ?? [];
		expect(storeErrorListeners).toHaveLength(1);
		storeErrorListeners[0](new Error("store error"));
		expect(errors).toHaveLength(1);

		// Store without on method should not throw
		expect(() => new KeyvBridgeAdapter(createMinimalStore())).not.toThrow();
	});

	test("forwards wrapped store errors to a listener added with prependListener", () => {
		const store = Object.assign(new EventEmitter(), createMinimalStore());
		const bridge = new KeyvBridgeAdapter(store);
		const onError = vi.fn();
		bridge.prependListener("other", vi.fn());
		expect(store.listenerCount(KeyvEvents.ERROR)).toBe(0);

		bridge.prependListener(KeyvEvents.ERROR, onError);
		const error = new Error("store failure");
		store.emit(KeyvEvents.ERROR, error);
		expect(onError).toHaveBeenCalledExactlyOnceWith(error);
	});

	test("removes a listener added with prependListener when the store registration fails", () => {
		const store = {
			...createMinimalStore(),
			on: () => {
				throw new Error("registration failed");
			},
		};
		const bridge = new KeyvBridgeAdapter(store);
		expect(() => bridge.prependListener(KeyvEvents.ERROR, vi.fn())).toThrow("registration failed");
		expect(bridge.listenerCount(KeyvEvents.ERROR)).toBe(0);
	});

	test.each([
		{ name: "all events", event: undefined, remaining: 0 },
		{ name: "the error event", event: KeyvEvents.ERROR, remaining: 0 },
		{ name: "a different event", event: "other", remaining: 1 },
	])(
		"removeAllListeners for $name leaves $remaining listeners on the wrapped store",
		({ event, remaining }) => {
			const store = Object.assign(new EventEmitter(), createMinimalStore());
			const bridge = new KeyvBridgeAdapter(store);
			bridge.on(KeyvEvents.ERROR, vi.fn());
			bridge.removeAllListeners(event);
			expect(store.listenerCount(KeyvEvents.ERROR)).toBe(remaining);
		},
	);
});

describe("KeyvBridgeAdapter - v5 Adapter Compatibility", () => {
	test("should accept store with opts and pass namespace to iterator", async () => {
		const store: KeyvBridgeStore = {
			opts: { dialect: "redis", url: "redis://localhost:6379" },
			get: vi.fn().mockResolvedValue(undefined),
			set: vi.fn().mockResolvedValue(undefined),
			delete: vi.fn().mockResolvedValue(true),
			clear: vi.fn().mockResolvedValue(undefined),
		};
		const bridge = new KeyvBridgeAdapter(store);
		expect(bridge.store.opts).toEqual({ dialect: "redis", url: "redis://localhost:6379" });

		// Pass namespace to iterator
		const iteratorSpy = vi.fn().mockImplementation(function* () {
			yield ["ns1::key1", "value1"];
		});
		const store2: KeyvBridgeStore = {
			get: vi.fn(),
			set: vi.fn(),
			delete: vi.fn().mockResolvedValue(true),
			clear: vi.fn(),
			iterator: iteratorSpy,
		};

		// In iterator()
		const bridge2 = new KeyvBridgeAdapter(store2, { namespace: "ns1" });
		for await (const _entry of bridge2.iterator()) {
			/* consume */
		}
		expect(iteratorSpy).toHaveBeenCalledWith("ns1");

		// In clear()
		iteratorSpy.mockClear();
		await bridge2.clear();
		expect(iteratorSpy).toHaveBeenCalledWith("ns1");

		// Without namespace
		const bridge3 = new KeyvBridgeAdapter(store2);
		iteratorSpy.mockClear();
		for await (const _entry of bridge3.iterator()) {
			/* consume */
		}
		expect(iteratorSpy).toHaveBeenCalledWith(undefined);
	});
});

describe("KeyvBridgeAdapter - namespace-managing store", () => {
	// Simulates a legacy full adapter that scopes its own keys by `namespace` (like the
	// first-party storage adapters do), including a namespace-scoped clear() and NO iterator().
	function createNamespacingStore(map = new Map<string, unknown>()) {
		const nsKey = (key: string) => (store.namespace ? `${store.namespace}::${key}` : key);
		const store = {
			namespace: undefined as string | undefined,
			async get(key: string) {
				return map.get(nsKey(key));
			},
			async set(key: string, value: unknown, _ttl?: number) {
				map.set(nsKey(key), value);
			},
			async delete(key: string) {
				return map.delete(nsKey(key));
			},
			async clear() {
				const prefix = store.namespace ? `${store.namespace}::` : "";
				for (const k of [...map.keys()]) {
					if (k.startsWith(prefix)) {
						map.delete(k);
					}
				}
			},
			async has(key: string) {
				return map.has(nsKey(key));
			},
			async hasMany(keys: string[]) {
				return keys.map((key) => map.has(nsKey(key)));
			},
			async getMany(keys: string[]) {
				return keys.map((key) => map.get(nsKey(key)));
			},
			async setMany(entries: Array<{ key: string; value: unknown; ttl?: number }>) {
				for (const entry of entries) {
					map.set(nsKey(entry.key), entry.value);
				}
				return entries.map(() => true);
			},
			async deleteMany(keys: string[]) {
				return keys.map((key) => map.delete(nsKey(key)));
			},
			_map: map,
		};
		return store;
	}

	test("propagates namespace and does not double-prefix keys", async () => {
		const store = createNamespacingStore();
		const bridge = new KeyvBridgeAdapter(store, { namespace: "a" });
		// The bridge hands its namespace to the store instead of prefixing keys itself.
		expect(store.namespace).toBe("a");
		await bridge.set("k", "v");
		expect(store._map.has("a::k")).toBe(true); // store's own namespacing
		expect(store._map.has("a::a::k")).toBe(false); // NOT also bridge-prefixed
		expect(await bridge.get("k")).toBe("v");
	});

	test("scopes clear() to the namespace instead of wiping the whole backend", async () => {
		const store = createNamespacingStore();
		const bridge = new KeyvBridgeAdapter(store, { namespace: "a" });
		await bridge.set("k", "v");
		// Another namespace's data living in the same backend.
		store._map.set("b::other", "keep");

		await bridge.clear();

		expect(store._map.has("a::k")).toBe(false); // our namespace cleared
		expect(store._map.has("b::other")).toBe(true); // other namespace preserved
	});

	test("setter re-propagates the namespace to the store", () => {
		const store = createNamespacingStore();
		const bridge = new KeyvBridgeAdapter(store);
		bridge.namespace = "x";
		expect(store.namespace).toBe("x");
	});

	test("keeps the namespace the store was configured with", async () => {
		const store = createNamespacingStore();
		store.namespace = "own";
		const bridge = new KeyvBridgeAdapter(store);
		expect(bridge.namespace).toBe("own");
		expect(store.namespace).toBe("own");
		await bridge.set("k", "v");
		expect(store._map.has("own::k")).toBe(true);
	});

	test("replaces the store's namespace with one passed to the bridge", () => {
		const store = createNamespacingStore();
		store.namespace = "own";
		const bridge = new KeyvBridgeAdapter(store, { namespace: "given" });
		expect(bridge.namespace).toBe("given");
		expect(store.namespace).toBe("given");
	});

	test("clears the store's namespace when the bridge is given an empty one", () => {
		const store = createNamespacingStore();
		store.namespace = "own";
		const bridge = new KeyvBridgeAdapter(store, { namespace: "" });
		expect(bridge.namespace).toBeUndefined();
		expect(store.namespace).toBeUndefined();
	});

	test("Keyv keeps the namespace of a wrapped store that has one", async () => {
		// Two stores on one backend, so only the namespaces keep them apart.
		const shared = new Map<string, unknown>();
		const storeA = createNamespacingStore(shared);
		const storeB = createNamespacingStore(shared);
		storeA.namespace = "a";
		storeB.namespace = "b";
		const keyvA = new Keyv({ store: storeA });
		const keyvB = new Keyv({ store: storeB });
		expect(keyvA.namespace).toBe("a");
		expect(storeA.namespace).toBe("a");

		await keyvA.set("k", "value-a");
		expect(await keyvB.get("k")).toBeUndefined();
	});
});
