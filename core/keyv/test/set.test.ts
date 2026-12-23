import { faker } from "@faker-js/faker";
import tk from "timekeeper";
import { beforeEach, describe, expect, test, vi } from "vitest";
import Keyv, { KeyvMemoryAdapter, type KeyvStorageAdapter } from "../src/index.js";
import { createStore } from "./test-utils.js";

// An adapter reports a failed delete in one of two ways. Some adapters, such as `@keyv/redis`,
// emit `error` and resolve to `false`, which is also the result for a key that does not exist.
// Keyv then asks the store if it still holds the key, and that call can fail too.
const failedDeletes = [
	{
		name: "rejects",
		fail: async (_adapter: KeyvMemoryAdapter, error: Error) => {
			throw error;
		},
	},
	{
		name: "emits error and resolves",
		fail: async (adapter: KeyvMemoryAdapter, error: Error) => {
			adapter.emit("error", error);
		},
	},
	{
		name: "emits error and resolves, and store.hasMany emits error",
		fail: async (adapter: KeyvMemoryAdapter, error: Error) => {
			adapter.hasMany = async (keys: string[]) => {
				adapter.emit("error", error);
				return keys.map(() => false);
			};
			adapter.emit("error", error);
		},
	},
	{
		name: "emits error and resolves, and store.hasMany rejects",
		fail: async (adapter: KeyvMemoryAdapter, error: Error) => {
			adapter.hasMany = vi.fn().mockRejectedValue(error);
			adapter.emit("error", error);
		},
	},
];

describe("Keyv", async () => {
	type TestData = {
		key: string;
		value: string;
	};

	let testData: TestData[] = [];

	beforeEach(() => {
		testData = [];
		for (let i = 0; i < 5; i++) {
			testData.push({
				key: faker.string.alphanumeric(10),
				value: faker.string.alphanumeric(10),
			});
		}

		vi.useFakeTimers();

		return () => {
			vi.useRealTimers();
		};
	});

	describe("setMany", async () => {
		test("the function exists", async () => {
			const keyv = new Keyv();
			expect(keyv.setMany).toBeDefined();
		});

		test("returns a promise that is empty if nothing is sent in", async () => {
			const keyv = new Keyv();
			const result = await keyv.setMany([]);
			expect(result.length).toEqual(0);
		});

		test("returns multiple responses on in memory storage", async () => {
			const keyv = new Keyv();
			const result = await keyv.setMany(testData);
			expect(result.length).toEqual(testData.length);
			const resultValue = await keyv.get(testData[0].key);
			expect(resultValue).toEqual(testData[0].value);
		});

		test("does not call set when setMany is available", async () => {
			const setManyMock = vi.fn((data: TestData[]) => data.map(() => true));
			const adapter = new KeyvMemoryAdapter(new Map());
			adapter.setMany = setManyMock;
			const setSpy = vi.spyOn(adapter, "set");
			const keyv = new Keyv({ store: adapter });

			await keyv.setMany(testData);
			expect(setManyMock).toHaveBeenCalled();
			expect(setSpy).not.toHaveBeenCalled();
		});
	});
});

describe("ttl", () => {
	test("passes the store whole-millisecond expires for a fractional ttl", async () => {
		const adapter = new KeyvMemoryAdapter(new Map());
		const setSpy = vi.spyOn(adapter, "set");
		const setManySpy = vi.spyOn(adapter, "setMany");
		const keyv = new Keyv({ store: adapter });

		expect(await keyv.set("single", "value", 1500.5)).toBe(true);
		expect(await keyv.setMany([{ key: "many", value: "value", ttl: 2500.25 }])).toEqual([true]);

		expect(Number.isInteger(setSpy.mock.calls[0][2])).toBe(true);
		expect(Number.isInteger(setManySpy.mock.calls[0][0][0].expires)).toBe(true);
		expect(await keyv.get("single")).toBe("value");
	});

	test("Keyv passes ttl info to stores", async () => {
		expect.assertions(1);
		// Freeze time: the storage boundary now carries an absolute `expires`, and the memory
		// adapter derives the underlay ttl as `expires - Date.now()`. Without a frozen clock the
		// ~sub-ms elapsed between computing `expires` and deriving the ttl yields 99 instead of 100.
		tk.freeze(Date.now());
		try {
			const store = new Map();
			const storeSet = store.set;
			// @ts-expect-error
			store.set = (key, value, ttl) => {
				expect(ttl).toBe(100);
				// @ts-expect-error
				storeSet.call(store, key, value, ttl);
			};

			const keyv = new Keyv({ store });
			await keyv.set("foo", "bar", 100);
		} finally {
			tk.reset();
		}
	});

	test("Keyv respects default ttl option", async () => {
		const store = new Map();
		const keyv = new Keyv({ store, ttl: 100 });
		await keyv.set("foo", "bar");
		expect(await keyv.get("foo")).toBe("bar");
		tk.freeze(Date.now() + 150);
		expect(await keyv.get("foo")).toBeUndefined();
		expect(store.size).toBe(0);
		tk.reset();
	});

	test(".set(key, val, ttl) overwrites default ttl option", async () => {
		const startTime = Date.now();
		tk.freeze(startTime);
		const keyv = new Keyv({ ttl: 200 });
		await keyv.set("foo", "bar");
		await keyv.set("fizz", "buzz", 100);
		await keyv.set("ping", "pong", 300);
		expect(await keyv.get("foo")).toBe("bar");
		expect(await keyv.get("fizz")).toBe("buzz");
		expect(await keyv.get("ping")).toBe("pong");
		tk.freeze(startTime + 150);
		expect(await keyv.get("foo")).toBe("bar");
		expect(await keyv.get("fizz")).toBeUndefined();
		expect(await keyv.get("ping")).toBe("pong");
		tk.freeze(startTime + 250);
		expect(await keyv.get("foo")).toBeUndefined();
		expect(await keyv.get("ping")).toBe("pong");
		tk.freeze(startTime + 350);
		expect(await keyv.get("ping")).toBeUndefined();
		tk.reset();
	});

	test(".set(key, val, ttl) where ttl is Infinity overwrites default ttl option and sets key to never expire", async () => {
		const startTime = Date.now();
		tk.freeze(startTime);
		const store = new Map();
		const keyv = new Keyv({ store, ttl: 200 });
		await keyv.set("foo", "bar", Number.POSITIVE_INFINITY);
		expect(await keyv.get("foo")).toBe("bar");
		tk.freeze(startTime + 250);
		expect(await keyv.get("foo")).toBe("bar");
		tk.reset();
	});

	test.each([0, -1, -1000, Number.NEGATIVE_INFINITY])(
		".set(key, val, ttl) where ttl is %s overwrites default ttl option and deletes the key",
		async (ttl) => {
			const store = new Map();
			const keyv = new Keyv({ store, ttl: 200 });
			await keyv.set("foo", "old");
			expect(await keyv.set("foo", "new", ttl)).toBe(true);
			expect(await keyv.has("foo")).toBe(false);
			expect(await keyv.get("foo")).toBeUndefined();
			expect(store.size).toBe(0);
		},
	);

	test(".set(key, val, ttl) where ttl is 0 returns true and stores nothing for a key that does not exist", async () => {
		const store = new Map();
		const keyv = new Keyv({ store });
		expect(await keyv.set("foo", "bar", 0)).toBe(true);
		expect(store.size).toBe(0);
	});

	test.each(failedDeletes)(
		".set(key, val, ttl) where ttl is 0 returns false and emits error if store.delete $name",
		async ({ fail }) => {
			const adapter = new KeyvMemoryAdapter(new Map());
			const keyv = new Keyv({ store: adapter });
			const errorHandler = vi.fn();
			keyv.on("error", errorHandler);
			await keyv.set("foo", "old");
			adapter.delete = async () => {
				await fail(adapter, new Error("store delete error"));
				return false;
			};

			expect(await keyv.set("foo", "bar", 0)).toBe(false);
			expect(errorHandler).toHaveBeenCalledWith(new Error("store delete error"));
		},
	);

	test("a ttl of 0 deletes the key and does not examine the value", async () => {
		const keyv = new Keyv();
		const errorHandler = vi.fn();
		keyv.on("error", errorHandler);
		await keyv.setMany([
			{ key: "foo", value: "old" },
			{ key: "bar", value: "old" },
		]);

		expect(await keyv.set("foo", Symbol("test"), 0)).toBe(true);
		expect(await keyv.setMany([{ key: "bar", value: Symbol("test"), ttl: 0 }])).toEqual([true]);
		expect(await keyv.has(["foo", "bar"])).toEqual([false, false]);
		expect(errorHandler).not.toHaveBeenCalled();
	});

	test("should be able to set the ttl as default option and then property", async () => {
		const keyv = new Keyv({ store: new Map(), ttl: 100 });
		expect(keyv.ttl).toBe(100);
		keyv.ttl = 200;
		expect(keyv.ttl).toBe(200);
		expect(keyv.ttl).toBe(200);
	});

	test("should be able to set the ttl as default option and then property with undefined", async () => {
		const keyv = new Keyv({ store: new Map() });
		expect(keyv.ttl).not.toBeDefined();
		keyv.ttl = 200;
		expect(keyv.ttl).toBe(200);
		expect(keyv.ttl).toBe(200);
		keyv.ttl = undefined;
		expect(keyv.ttl).not.toBeDefined();
		expect(keyv.ttl).not.toBeDefined();
	});
});

describe("set", () => {
	test("should emit error if set fails", async () => {
		const adapter = new KeyvMemoryAdapter(new Map());
		adapter.set = vi.fn().mockRejectedValue(new Error("store set error"));
		const keyv = new Keyv({ store: adapter });
		const errorHandler = vi.fn();
		keyv.on("error", errorHandler);
		const result = await keyv.set("foo", "bar");
		expect(result).toBe(false);
		expect(errorHandler).toHaveBeenCalledWith(new Error("store set error"));
	});

	test("should return when value equals non boolean", async () => {
		const store = new Map();
		// @ts-expect-error
		store.set = () => "foo";
		const keyv = new Keyv(store);
		const result = await keyv.set("foo111", "bar111");
		expect(result).toBe(true);
	});

	test("should return store set value equals non boolean", async () => {
		const store = new Map();
		// @ts-expect-error
		store.set = () => true;
		const keyv = new Keyv(store);
		const result = await keyv.set("foo1112", "bar1112");
		expect(result).toBe(true);
	});

	test("should emit error and return false when setting a Symbol value", async () => {
		const keyv = new Keyv({ store: new Map() });
		const errorHandler = vi.fn();
		keyv.on("error", errorHandler);
		const result = await keyv.set("key", Symbol("test"));
		expect(result).toBe(false);
		expect(errorHandler).toHaveBeenCalledWith("symbol cannot be serialized");
	});
});

describe("setMany", () => {
	test("setMany returns array of true when store.setMany returns void (backward compat)", async () => {
		const map = new Map<string, unknown>();
		const store: KeyvStorageAdapter = {
			namespace: undefined as string | undefined,
			async get(key: string) {
				return map.get(key);
			},
			async set(key: string, value: unknown) {
				map.set(key, value);
			},
			async delete(key: string) {
				return map.delete(key);
			},
			async clear() {
				map.clear();
			},
			async setMany(_entries: Array<{ key: string; value: unknown; ttl?: number }>) {
				// Intentionally returns void/undefined to simulate old adapter
			},
			on() {
				return store;
			},
		};
		// biome-ignore lint/suspicious/noExplicitAny: test mock
		const keyv = new Keyv({ store: store as any });
		const result = await keyv.setMany([
			{ key: "a", value: "1" },
			{ key: "b", value: "2" },
		]);
		expect(result).toEqual([true, true]);
	});

	test("setMany returns false entries when store.setMany throws", async () => {
		const store = {
			async get(_key: string) {},
			async set(_key: string, _value: unknown) {},
			async delete(_key: string) {
				return true;
			},
			async clear() {},
			async setMany(_entries: Array<{ key: string; value: unknown; ttl?: number }>) {
				throw new Error("store setMany failure");
			},
			on() {
				return store;
			},
		};
		// biome-ignore lint/suspicious/noExplicitAny: test mock
		const keyv = new Keyv({ store: store as any });
		keyv.on("error", () => {});
		const result = await keyv.setMany([
			{ key: "a", value: "1" },
			{ key: "b", value: "2" },
		]);
		expect(result).toEqual([false, false]);
	});

	test("setMany should fallback to individual set when store has no setMany", async () => {
		const store = createStore();
		const keyv = new Keyv({ store });
		const result = await keyv.setMany([
			{ key: "k1", value: "v1" },
			{ key: "k2", value: "v2" },
		]);
		expect(result).toEqual([true, true]);
		expect(await keyv.get("k1")).toBe("v1");
		expect(await keyv.get("k2")).toBe("v2");
	});

	test("setMany writes the live entries and deletes the entries with a ttl of zero or less", async () => {
		const adapter = new KeyvMemoryAdapter(new Map());
		const setMany = vi.spyOn(adapter, "setMany");
		const keyv = new Keyv({ store: adapter });
		await keyv.set("b", "old");
		await keyv.set("c", "old");
		setMany.mockClear();

		const result = await keyv.setMany([
			{ key: "a", value: "1" },
			{ key: "b", value: "2", ttl: 0 },
			{ key: "c", value: "3", ttl: -5 },
			{ key: "d", value: "4", ttl: 1000 },
		]);

		expect(result).toEqual([true, true, true, true]);
		expect(await keyv.get(["a", "b", "c", "d"])).toEqual(["1", undefined, undefined, "4"]);
		expect(setMany).toHaveBeenCalledOnce();
		expect(setMany.mock.calls[0][0].map((entry) => entry.key)).toEqual(["a", "d"]);
	});

	test("setMany does not call store.setMany when each entry has a ttl of zero or less", async () => {
		const adapter = new KeyvMemoryAdapter(new Map());
		const setMany = vi.spyOn(adapter, "setMany");
		const keyv = new Keyv({ store: adapter });
		await keyv.set("a", "old");
		setMany.mockClear();

		const result = await keyv.setMany([
			{ key: "a", value: "1", ttl: 0 },
			{ key: "b", value: "2", ttl: -1 },
		]);

		expect(result).toEqual([true, true]);
		expect(await keyv.has(["a", "b"])).toEqual([false, false]);
		expect(setMany).not.toHaveBeenCalled();
	});

	test.each([
		{ storeResult: [true, false], expected: [true, true, false] },
		{ storeResult: undefined, expected: [true, true, true] },
	])(
		"setMany gives each live entry its result when store.setMany returns $storeResult",
		async ({ storeResult, expected }) => {
			const adapter = new KeyvMemoryAdapter(new Map());
			adapter.setMany = vi.fn().mockResolvedValue(storeResult);
			const keyv = new Keyv({ store: adapter });

			const result = await keyv.setMany([
				{ key: "a", value: "1" },
				{ key: "b", value: "2", ttl: 0 },
				{ key: "c", value: "3" },
			]);

			expect(result).toEqual(expected);
		},
	);

	test("setMany uses the last entry of a key to write or delete that key", async () => {
		const adapter = new KeyvMemoryAdapter(new Map());
		const setMany = vi.spyOn(adapter, "setMany");
		const keyv = new Keyv({ store: adapter });
		await keyv.set("expiredLast", "old");

		const result = await keyv.setMany([
			{ key: "liveLast", value: "1", ttl: 0 },
			{ key: "liveLast", value: "2" },
			{ key: "expiredLast", value: "1" },
			{ key: "expiredLast", value: "2", ttl: 0 },
		]);

		expect(result).toEqual([true, true, true, true]);
		expect(await keyv.get("liveLast")).toBe("2");
		expect(await keyv.has("expiredLast")).toBe(false);
		// Keyv does not write a value that the same call deletes.
		expect(setMany.mock.calls.flatMap(([entries]) => entries.map((entry) => entry.key))).toEqual([
			"liveLast",
		]);
	});

	test("setMany deletes the entries with a ttl of zero or less if store.setMany throws", async () => {
		const adapter = new KeyvMemoryAdapter(new Map());
		const keyv = new Keyv({ store: adapter });
		keyv.on("error", () => {});
		await keyv.set("b", "old");
		adapter.setMany = vi.fn().mockRejectedValue(new Error("store setMany failure"));

		const result = await keyv.setMany([
			{ key: "a", value: "1" },
			{ key: "b", value: "2", ttl: 0 },
		]);

		expect(result).toEqual([false, true]);
		expect(await keyv.has("b")).toBe(false);
	});

	test.each(failedDeletes)(
		"setMany returns false for the entries with a ttl of zero or less if store.deleteMany $name",
		async ({ fail }) => {
			const adapter = new KeyvMemoryAdapter(new Map());
			const keyv = new Keyv({ store: adapter });
			const errorHandler = vi.fn();
			keyv.on("error", errorHandler);
			await keyv.set("b", "old");
			adapter.deleteMany = async (keys: string[]) => {
				await fail(adapter, new Error("store deleteMany error"));
				return keys.map(() => false);
			};

			const result = await keyv.setMany([
				{ key: "a", value: "1" },
				{ key: "b", value: "2", ttl: 0 },
			]);

			expect(result).toEqual([true, false]);
			expect(await keyv.get("a")).toBe("1");
			expect(errorHandler).toHaveBeenCalledWith(new Error("store deleteMany error"));
		},
	);

	test.each([
		{
			name: "during the delete",
			fail: (keyv: Keyv, adapter: KeyvMemoryAdapter) => {
				keyv.store = new Map();
				adapter.emit("error", new Error("store delete error"));
			},
		},
		{
			name: "and set again during the delete",
			fail: (keyv: Keyv, adapter: KeyvMemoryAdapter) => {
				keyv.store = new Map();
				adapter.emit("error", new Error("store delete error"));
				keyv.store = adapter;
			},
		},
		{
			name: "during store.hasMany",
			fail: (keyv: Keyv, adapter: KeyvMemoryAdapter) => {
				adapter.hasMany = async (keys: string[]) => {
					keyv.store = new Map();
					adapter.emit("error", new Error("store hasMany error"));
					return keys.map(() => false);
				};
				adapter.emit("error", new Error("store delete error"));
			},
		},
	])(
		"a ttl of 0 returns false if the delete fails and the store is replaced $name",
		async ({ fail }) => {
			const createFailingKeyv = () => {
				const adapter = new KeyvMemoryAdapter(new Map());
				const keyv = new Keyv({ store: adapter });
				keyv.on("error", () => {});
				adapter.delete = async () => {
					fail(keyv, adapter);
					return false;
				};
				adapter.deleteMany = async (keys: string[]) => {
					fail(keyv, adapter);
					return keys.map(() => false);
				};
				return keyv;
			};

			expect(await createFailingKeyv().set("a", "new", 0)).toBe(false);
			expect(await createFailingKeyv().setMany([{ key: "a", value: "new", ttl: 0 }])).toEqual([
				false,
			]);
		},
	);

	test("a ttl of 0 returns true if the store emits an error from a different operation and deletes the key", async () => {
		const adapter = new KeyvMemoryAdapter(new Map());
		const keyv = new Keyv({ store: adapter });
		keyv.on("error", () => {});
		await keyv.setMany([
			{ key: "a", value: "old" },
			{ key: "b", value: "old" },
		]);
		const emitOtherError = <Args extends unknown[], Result>(
			method: (...args: Args) => Promise<Result>,
		) => {
			return async (...args: Args) => {
				adapter.emit("error", new Error("error from a different operation"));
				return method.apply(adapter, args);
			};
		};
		adapter.delete = emitOtherError(adapter.delete);
		adapter.deleteMany = emitOtherError(adapter.deleteMany);

		expect(await keyv.set("a", "new", 0)).toBe(true);
		expect(await keyv.setMany([{ key: "b", value: "new", ttl: 0 }])).toEqual([true]);
		expect(await keyv.has(["a", "b"])).toEqual([false, false]);
	});
});
