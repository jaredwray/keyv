import { faker } from "@faker-js/faker";
import { beforeEach, describe, expect, test, vi } from "vitest";
import Keyv, {
	KeyvBridgeAdapter,
	KeyvEvents,
	KeyvHooks,
	KeyvMemoryAdapter,
	KeyvSanitize,
	type KeyvTelemetryEvent,
	keyvStorageCapability,
} from "../src/index.js";
import { KeyvStats } from "../src/stats.js";
import { createMockCompression, createStore, delay } from "./test-utils.js";

describe("constructor", () => {
	test("Keyv is a class that can be instantiated with or without a store", () => {
		expect(typeof Keyv).toBe("function");
		// @ts-expect-error
		expect(() => Keyv()).toThrow(); // eslint-disable-line new-cap
		expect(() => new Keyv()).not.toThrow();
		expect(new Keyv()).toBeDefined();
		expect(new Keyv(new Map())).toBeDefined();
	});

	test("defaults to KeyvMemoryAdapter when the store option is falsy", () => {
		for (const store of [undefined, false, ""]) {
			const keyv = new Keyv({ store });
			expect(keyv.store).toBeInstanceOf(KeyvMemoryAdapter);
		}
	});

	test("accepts storage adapters via options, as first arg, or with additional options", async () => {
		const store1 = new Map();
		const keyv1 = new Keyv<string>({ store: store1 });
		await keyv1.set("foo", "bar");
		expect(await keyv1.get("foo")).toBe("bar");
		expect(store1.size).toBe(1);

		const store2 = new Map();
		const keyv2 = new Keyv<string>(store2);
		await keyv2.set("foo", "bar");
		expect(await keyv2.get("foo")).toBe("bar");

		const store3 = new Map();
		const keyv3 = new Keyv(store3, { namespace: "test" });
		await keyv3.set("foo", "bar");
		expect(keyv3.namespace).toBe("test");
	});

	test("allows get and set the store via property", async () => {
		const store = new Map();
		const keyv = new Keyv<string>();
		keyv.store = store;
		await keyv.set("foo", "bar");
		expect(await keyv.get("foo")).toBe("bar");
		expect(keyv.store).toBeInstanceOf(KeyvMemoryAdapter);
	});

	test("should throw if invalid storage on store property or constructor", async () => {
		const keyv = new Keyv<string>();
		keyv.store = new Map();
		await keyv.set("foo", "bar");
		expect(() => {
			// eslint-disable-next-line @typescript-eslint/no-empty-function
			keyv.store = { get() {}, set() {}, delete() {} };
		}).toThrow();

		expect(
			() =>
				new Keyv({
					store: {
						async get(key: string) {
							new Map().get(key);
						},
					},
				}),
		).toThrow();
	});

	test("should treat non-positive ttl as undefined", () => {
		const keyv1 = new Keyv();
		keyv1.setTtl(-100);
		expect(keyv1.ttl).toBeUndefined();

		expect(new Keyv({ ttl: -500 }).ttl).toBeUndefined();

		const keyv2 = new Keyv();
		keyv2.setTtl(0);
		expect(keyv2.ttl).toBeUndefined();

		expect(new Keyv({ ttl: 0 }).ttl).toBeUndefined();
	});
});

describe("store", () => {
	test("should be able to set the store and namespace via property", () => {
		const store = createStore();
		const keyv = new Keyv({ store });
		expect(keyv.store).toBeDefined();
		expect(keyv.namespace).toBeUndefined();
		keyv.namespace = "test";
		expect(keyv.namespace).toBe("test");
		expect(keyv.store.namespace).toBe("test");
	});

	test("forwards error events from the default memory store", () => {
		const keyv = new Keyv();
		const onError = vi.fn();
		keyv.on(KeyvEvents.ERROR, onError);
		const error = new Error("store failure");
		(keyv.store as KeyvMemoryAdapter).emit(KeyvEvents.ERROR, error);
		expect(onError).toHaveBeenCalledWith(error);
	});

	test("stops forwarding error events from a replaced store", () => {
		const firstStore = new KeyvMemoryAdapter(new Map());
		const secondStore = new KeyvMemoryAdapter(new Map());
		const keyv = new Keyv({ store: firstStore });
		const onKeyvError = vi.fn();
		const onFirstStoreError = vi.fn();
		keyv.on(KeyvEvents.ERROR, onKeyvError);
		firstStore.on(KeyvEvents.ERROR, onFirstStoreError);

		keyv.store = secondStore;

		const oldError = new Error("old store failure");
		firstStore.emit(KeyvEvents.ERROR, oldError);
		expect(onKeyvError).not.toHaveBeenCalled();
		expect(onFirstStoreError).toHaveBeenCalledExactlyOnceWith(oldError);

		const newError = new Error("new store failure");
		secondStore.emit(KeyvEvents.ERROR, newError);
		expect(onKeyvError).toHaveBeenCalledExactlyOnceWith(newError);
	});

	test("does not duplicate error forwarding when setting the same store again", () => {
		const store = new KeyvMemoryAdapter(new Map());
		const keyv = new Keyv({ store });
		const onError = vi.fn();
		keyv.on(KeyvEvents.ERROR, onError);

		keyv.setStore(store);

		const error = new Error("store failure");
		store.emit(KeyvEvents.ERROR, error);
		expect(onError).toHaveBeenCalledExactlyOnceWith(error);
	});

	test("detaches error listener via removeListener when a store has no off method", () => {
		const listeners = new Set<(...args: unknown[]) => void>();
		const customStore = {
			capabilities: { expires: true },
			get: async () => undefined,
			set: async () => true,
			setMany: async () => [],
			delete: async () => false,
			deleteMany: async () => [],
			clear: async () => {},
			has: async () => false,
			hasMany: async () => [],
			getMany: async () => [],
			on: (_event: string, listener: (...args: unknown[]) => void) => {
				listeners.add(listener);
			},
			removeListener: (_event: string, listener: (...args: unknown[]) => void) => {
				listeners.delete(listener);
			},
		};

		const keyv = new Keyv({ store: customStore as unknown as KeyvStorageAdapter });
		expect(listeners.size).toBe(1);

		keyv.setStore(new KeyvMemoryAdapter(new Map()));
		expect(listeners.size).toBe(0);
	});
});

describe("namespace", () => {
	test("will not prefix if there is no namespace", async () => {
		const keyv = new Keyv();
		expect(keyv.namespace).toBeUndefined();
		await keyv.set("foo", "bar");
		await keyv.set("foo1", "bar1");
		await keyv.set("foo2", "bar2");
		expect(await keyv.get("foo")).toBe("bar");
		const values = (await keyv.get<string>(["foo", "foo1", "foo2"])) as string[];
		expect(values).toStrictEqual(["bar", "bar1", "bar2"]);
	});

	test("keeps a namespace set on the adapter when Keyv has none", async () => {
		const shared = new Map();
		const keyvA = new Keyv({ store: new KeyvMemoryAdapter(shared, { namespace: "a" }) });
		const keyvB = new Keyv({ store: new KeyvMemoryAdapter(shared, { namespace: "b" }) });
		expect(keyvA.namespace).toBe("a");
		expect(keyvA.store.namespace).toBe("a");
		expect(keyvB.namespace).toBe("b");

		await keyvA.set("key", "value-a");
		expect(await keyvB.get("key")).toBeUndefined();
		await keyvB.set("key", "value-b");
		await keyvB.clear();
		expect(await keyvA.get("key")).toBe("value-a");
	});

	test("applies Keyv's namespace over the adapter's", () => {
		const store = new KeyvMemoryAdapter(new Map(), { namespace: "adapter" });
		const keyv = new Keyv({ store, namespace: "keyv" });
		expect(keyv.namespace).toBe("keyv");
		expect(store.namespace).toBe("keyv");
	});

	test("applies Keyv's namespace to the default memory store", async () => {
		const keyv = new Keyv({ namespace: "users" });
		expect(keyv.namespace).toBe("users");
		expect(keyv.store.namespace).toBe("users");

		await keyv.set("foo", "bar");
		expect((keyv.store as KeyvMemoryAdapter).store.has("users::foo")).toBe(true);

		keyv.namespace = "users";
		keyv.sanitize = new KeyvSanitize({ namespace: true });
		expect(await keyv.get("foo")).toBe("bar");
	});

	test("clears the adapter's namespace when the namespace is set to undefined", () => {
		const store = new KeyvMemoryAdapter(new Map(), { namespace: "adapter" });
		const keyv = new Keyv({ store });
		keyv.namespace = undefined;
		expect(keyv.namespace).toBeUndefined();
		expect(store.namespace).toBeUndefined();
	});

	test("uses the new adapter's namespace when the store is replaced", () => {
		const keyv = new Keyv({ store: new KeyvMemoryAdapter(new Map(), { namespace: "first" }) });
		keyv.store = new KeyvMemoryAdapter(new Map(), { namespace: "second" });
		expect(keyv.namespace).toBe("second");
		keyv.store = new Map();
		expect(keyv.namespace).toBeUndefined();

		const withOwn = new Keyv({ namespace: "own" });
		const store = new KeyvMemoryAdapter(new Map(), { namespace: "adapter" });
		withOwn.store = store;
		expect(withOwn.namespace).toBe("own");
		expect(store.namespace).toBe("own");
	});

	test("sanitizes the adapter's namespace when namespace sanitization is enabled", () => {
		const store = new KeyvMemoryAdapter(new Map(), { namespace: "ns;evil" });
		const keyv = new Keyv({ store, sanitize: { namespace: true } });
		expect(keyv.namespace).toBe("nsevil");
		expect(store.namespace).toBe("nsevil");

		const unsanitized = new KeyvMemoryAdapter(new Map(), { namespace: "ns;evil" });
		new Keyv({ store: unsanitized });
		expect(unsanitized.namespace).toBe("ns;evil");
	});

	test("sanitizes the namespace when a sanitizer is set later", () => {
		const store = new KeyvMemoryAdapter(new Map(), { namespace: "ns;evil" });
		const keyv = new Keyv({ store });
		keyv.sanitize = new KeyvSanitize({ namespace: true });
		expect(keyv.namespace).toBe("nsevil");
		expect(store.namespace).toBe("nsevil");

		const own = new Keyv({ store: new KeyvMemoryAdapter(new Map()), namespace: "ns;evil" });
		own.sanitize = new KeyvSanitize({ namespace: true });
		expect(own.namespace).toBe("nsevil");
		expect(own.store.namespace).toBe("nsevil");

		const disabled = new Keyv({
			store: new KeyvMemoryAdapter(new Map(), { namespace: "ns;evil" }),
		});
		disabled.sanitize = new KeyvSanitize();
		expect(disabled.namespace).toBe("ns;evil");

		const ownDisabled = new Keyv({ namespace: "ns;evil" });
		ownDisabled.sanitize = new KeyvSanitize();
		expect(ownDisabled.namespace).toBe("ns;evil");

		const none = new Keyv();
		none.sanitize = new KeyvSanitize({ namespace: true });
		expect(none.namespace).toBeUndefined();

		const empty = new Keyv({
			store: new KeyvMemoryAdapter(new Map(), { namespace: "ns;evil" }),
			namespace: "",
		});
		empty.sanitize = new KeyvSanitize({ namespace: true });
		expect(empty.namespace).toBe("");
		expect(empty.store.namespace).toBe("");
	});

	test("reports the adapter's namespace to hooks and telemetry", async () => {
		const keyv = new Keyv({ store: new KeyvMemoryAdapter(new Map(), { namespace: "a" }) });
		const hookNamespaces: unknown[] = [];
		keyv.addHook(KeyvHooks.BEFORE_CLEAR, (data) => {
			hookNamespaces.push(data.namespace);
		});
		const telemetry = vi.fn();
		keyv.on(KeyvEvents.STAT_SET, telemetry);

		await keyv.set("key", "value");
		await keyv.clear();

		expect(hookNamespaces).toEqual(["a"]);
		expect((telemetry.mock.calls[0][0] as KeyvTelemetryEvent).namespace).toBe("a");
	});
});

describe("serialization", () => {
	test("uses custom serializer when provided instead of default", async () => {
		expect.assertions(3);
		const store = new Map();
		const serialization = {
			stringify(data: unknown) {
				expect(true).toBeTruthy();
				return JSON.stringify(data);
			},
			parse<T>(data: string) {
				expect(true).toBeTruthy();
				return JSON.parse(data) as T;
			},
		};

		const keyv = new Keyv({ store, serialization });
		await keyv.set("foo", "bar");
		expect(await keyv.get("foo")).toBe("bar");
	});

	test("supports async serializer/deserializer", async () => {
		expect.assertions(3);
		const serialization = {
			async stringify(data: unknown) {
				expect(true).toBeTruthy();
				return JSON.stringify(data);
			},
			async parse<T>(data: string) {
				expect(true).toBeTruthy();
				return JSON.parse(data) as T;
			},
		};

		const keyv = new Keyv({ serialization });
		await keyv.set("foo", "bar");
		expect(await keyv.get("foo")).toBe("bar");
	});

	test("serialization property getter/setter and disable behavior", async () => {
		// Get/set serialization property
		const serialization = {
			stringify: (data: unknown) => JSON.stringify(data),
			parse: <T>(data: string) => JSON.parse(data) as T,
		};
		const keyv = new Keyv({ store: new Map(), serialization });
		await keyv.set("foo", "bar");
		expect(await keyv.get("foo")).toBe("bar");
		const newSerialization = {
			stringify: (data: unknown) => JSON.stringify(data),
			parse: <T>(data: string) => JSON.parse(data) as T,
		};
		keyv.serialization = newSerialization;
		expect(keyv.serialization).toBe(newSerialization);

		// Setting to false clears the adapter
		keyv.serialization = false;
		expect(keyv.serialization).toBeUndefined();

		// Will not serialize/compress if serialization is undefined
		const keyv2 = new Keyv({ compression: createMockCompression() });
		keyv2.serialization = undefined;
		const complexObject = { foo: "bar", fizz: "buzz" };
		await keyv2.set("foo-complex", complexObject);
		await keyv2.set("foo", "bar");
		expect(await keyv2.get("foo")).toBe("bar");
		expect(await keyv2.get("foo-complex")).toStrictEqual(complexObject);
	});

	test("encode returns data as-is when serialization is disabled", async () => {
		const keyv = new Keyv({ serialization: false, compression: createMockCompression() });
		const data = { value: "hello", expires: undefined };
		const result = await keyv.encode(data);
		expect(result).toStrictEqual(data);
	});

	test("decode edge cases", async () => {
		const keyv = new Keyv();
		// Returns object if not string
		const complexObject = { foo: "bar", fizz: "buzz" };
		expect(await keyv.decode({ value: complexObject })).toStrictEqual({ value: complexObject });

		// Returns undefined for null/undefined
		// biome-ignore lint/suspicious/noExplicitAny: test
		expect(await keyv.decode(undefined as any)).toBeUndefined();
		// biome-ignore lint/suspicious/noExplicitAny: test
		expect(await keyv.decode(null as any)).toBeUndefined();

		// No serialization, no compression returns raw object
		const keyv2 = new Keyv({ serialization: false });
		expect(await keyv2.decode({ value: "hello", expires: undefined })).toStrictEqual({
			value: "hello",
			expires: undefined,
		});

		// No serialization, no compression returns undefined for string
		expect(await keyv2.decode("some-string")).toBeUndefined();

		// Returns undefined when decompressed string is invalid JSON
		const keyv3 = new Keyv({
			serialization: false,
			compression: {
				async compress(value: unknown) {
					return value;
				},
				async decompress(_value: unknown) {
					return "not-valid-json{{{";
				},
			},
		});
		expect(await keyv3.decode("anything")).toBeUndefined();
	});
});

describe("compression", () => {
	test("pass compress options and get/set property", async () => {
		const keyv = new Keyv({ store: new Map(), compression: createMockCompression() });
		await keyv.set("foo", "bar");
		expect(await keyv.get("foo")).toBe("bar");

		const keyv2 = new Keyv();
		const compression = createMockCompression();
		expect(keyv2.compression).not.toBeDefined();
		keyv2.compression = compression;
		expect(keyv2.compression).toBe(compression);
	});
});

describe("encryption", () => {
	test("can get and set the encryption property", () => {
		const keyv = new Keyv();
		expect(keyv.encryption).toBeUndefined();
		const adapter = {
			async encrypt(data: string) {
				return `enc:${data}`;
			},
			async decrypt(data: string) {
				return data.replace("enc:", "");
			},
		};
		keyv.encryption = adapter;
		expect(keyv.encryption).toBe(adapter);
		keyv.encryption = undefined;
		expect(keyv.encryption).toBeUndefined();
	});

	test("encode and decode with encryption", async () => {
		const keyv = new Keyv({
			encryption: {
				async encrypt(data: string) {
					return Buffer.from(data).toString("base64");
				},
				async decrypt(data: string) {
					return Buffer.from(data, "base64").toString("utf8");
				},
			},
		});
		await keyv.set("foo", "bar");
		expect(await keyv.get("foo")).toBe("bar");
	});

	test("encode throws on failure, decode emits error and returns undefined", async () => {
		const keyvEnc = new Keyv({
			encryption: {
				encrypt() {
					throw new Error("encrypt failed");
				},
				async decrypt(data: string) {
					return data;
				},
			},
		});
		await expect(keyvEnc.encode({ value: "hello", expires: undefined })).rejects.toThrow(
			"encrypt failed",
		);

		const keyvDec = new Keyv({
			encryption: {
				async encrypt(data: string) {
					return data;
				},
				decrypt() {
					throw new Error("decrypt failed");
				},
			},
		});
		const errorHandler = vi.fn();
		keyvDec.on("error", errorHandler);
		expect(await keyvDec.decode("some-data")).toBeUndefined();
		expect(errorHandler).toHaveBeenCalled();
	});

	describe("without serialization", () => {
		const encryptionError =
			"Encryption needs serialization, which is disabled, so Keyv won't store the value unencrypted. Remove `serialization: false` or the encryption adapter.";
		const createMockEncryption = () => ({
			encrypt: vi.fn(async (data: string) => `enc:${data}`),
			decrypt: vi.fn(async (data: string) => data.slice(4)),
		});

		test("every write fails with an error instead of storing the value unencrypted", async () => {
			const store = new Map();
			const encryption = createMockEncryption();
			const keyv = new Keyv({ store, serialization: false, encryption });
			const errors: Error[] = [];
			keyv.on("error", (error: Error) => {
				errors.push(error);
			});

			expect(await keyv.set("card", "4111-1111-1111-1111")).toBe(false);
			expect(
				await keyv.setMany([
					{ key: "a", value: "1" },
					{ key: "b", value: "2" },
				]),
			).toEqual([false, false]);
			expect(await keyv.setRaw("raw", { value: "secret" })).toBe(false);
			expect(await keyv.setManyRaw([{ key: "raw-many", value: { value: "secret" } }])).toEqual([
				false,
			]);

			expect(store.size).toBe(0);
			expect(encryption.encrypt).not.toHaveBeenCalled();
			expect(errors.map((error) => error.message)).toEqual(Array(4).fill(encryptionError));
		});

		test("set rejects when no error listener is attached", async () => {
			const store = new Map();
			const keyv = new Keyv({ store, serialization: false, encryption: createMockEncryption() });
			await expect(keyv.set("card", "4111-1111-1111-1111")).rejects.toThrow(encryptionError);
			expect(store.size).toBe(0);
		});

		test("applies when serialization is turned off after construction", async () => {
			const store = new Map();
			const keyv = new Keyv({ store, encryption: createMockEncryption() });
			keyv.on("error", () => {});
			expect(await keyv.set("before", "value")).toBe(true);

			keyv.serialization = undefined;
			expect(await keyv.set("after", "value")).toBe(false);
			expect(store.size).toBe(1);
		});

		test("encode rejects instead of returning the value unencrypted", async () => {
			const keyv = new Keyv({ serialization: false, encryption: createMockEncryption() });
			await expect(keyv.encode({ value: "hello", expires: undefined })).rejects.toThrow(
				encryptionError,
			);
		});

		test("reads fail with an error instead of returning unencrypted values", async () => {
			const readError =
				"Encryption needs serialization, which is disabled, so Keyv won't read unencrypted values. Remove `serialization: false` or the encryption adapter.";
			const store = new Map<string, unknown>([
				["card", { value: { value: "4111-1111-1111-1111", expires: null } }],
			]);
			const encryption = createMockEncryption();
			const keyv = new Keyv({ store, serialization: false, encryption });
			const errors: Error[] = [];
			keyv.on("error", (error: Error) => {
				errors.push(error);
			});

			expect(await keyv.get("card")).toBeUndefined();
			expect(await keyv.getMany(["card"])).toEqual([undefined]);
			expect(await keyv.getRaw("card")).toBeUndefined();
			expect(await keyv.getManyRaw(["card"])).toEqual([undefined]);
			expect(await keyv.has("card")).toBe(false);
			expect(await keyv.hasMany(["card"])).toEqual([false]);
			expect(await keyv.decode({ value: "secret" })).toBeUndefined();
			expect(await Array.fromAsync(keyv.iterator())).toEqual([]);
			expect(encryption.decrypt).not.toHaveBeenCalled();
			expect(errors.map((error) => error.message)).toEqual(Array(8).fill(readError));

			const keyvNoListener = new Keyv({
				store,
				serialization: false,
				encryption: createMockEncryption(),
			});
			await expect(keyvNoListener.get("card")).rejects.toThrow(readError);
		});
	});

	test("rejects non-string stored values across all read paths when encryption is enabled", async () => {
		const store = new Map<string, unknown>([
			["forged-obj", { value: { value: { role: "admin" }, expires: null } }],
			["forged-arr", { value: [{ value: { role: "admin" }, expires: null }] }],
			["forged-blob", { value: new Uint8Array([0xde, 0xad, 0xbe, 0xef]) }],
		]);
		const decrypt = vi.fn(async (data: string) => data.slice(4));
		const encryption = {
			encrypt: vi.fn(async (data: string) => `enc:${data}`),
			decrypt,
		};

		for (const checkExpired of [true, false]) {
			const keyv = new Keyv({ store, encryption, checkExpired });
			const errors: Error[] = [];
			keyv.on("error", (error: Error) => {
				errors.push(error);
			});

			expect(await keyv.get("forged-obj")).toBeUndefined();
			expect(await keyv.get("forged-arr")).toBeUndefined();
			expect(await keyv.get("forged-blob")).toBeUndefined();
			expect(await keyv.getMany(["forged-obj", "forged-arr"])).toEqual([undefined, undefined]);
			expect(await keyv.getRaw("forged-obj")).toBeUndefined();
			expect(await keyv.getManyRaw(["forged-obj", "forged-blob"])).toEqual([undefined, undefined]);
			if (checkExpired) {
				expect(await keyv.has("forged-obj")).toBe(false);
				expect(await keyv.has("forged-blob")).toBe(false);
				expect(await keyv.hasMany(["forged-obj", "forged-arr"])).toEqual([false, false]);
				expect(await Array.fromAsync(keyv.iterator())).toEqual([]);
			}

			expect(decrypt).not.toHaveBeenCalled();
			expect(errors.length).toBeGreaterThanOrEqual(8);
			for (const error of errors) {
				expect(error.message).toBe("Encrypted value must be a string.");
			}
		}

		const keyvNoListener = new Keyv({ store, encryption });
		await expect(keyvNoListener.get("forged-obj")).rejects.toThrow(
			"Encrypted value must be a string.",
		);
	});

	test("rejects non-string stored values when compression and serialization are enabled", async () => {
		const store = new Map<string, unknown>([
			["forged", { value: { value: "plain", expires: null } }],
		]);
		const decompress = vi.fn(async (data: string) => data);
		const keyv = new Keyv({
			store,
			compression: {
				compress: vi.fn(async (data: string) => data),
				decompress,
			},
		});
		const errors: Error[] = [];
		keyv.on("error", (error: Error) => {
			errors.push(error);
		});

		expect(await keyv.get("forged")).toBeUndefined();
		expect(decompress).not.toHaveBeenCalled();
		expect(errors.map((error) => error.message)).toEqual(["Compressed value must be a string."]);
	});
});

describe("delete", () => {
	test("should delete multiple keys and handle nonexistent keys", async () => {
		const keyv = new Keyv({ store: new Map() });
		await keyv.set("foo", "bar");
		await keyv.set("foo1", "bar1");
		await keyv.set("foo2", "bar2");
		expect(await keyv.delete(["foo", "foo1", "foo2"])).toBeTruthy();
		expect(await keyv.get("foo")).toBeUndefined();

		// Nonexistent keys
		expect(await keyv.delete(["foo", "foo1", "foo2"])).toEqual([false, false, false]);
	});

	test("should return false for expired keys and remove them", async () => {
		const store = new Map();
		const keyv = new Keyv({ store });
		const deleteResults: unknown[] = [];
		keyv.onHook(KeyvHooks.AFTER_DELETE, (data: { value: unknown }) => {
			deleteResults.push(data.value);
		});
		await keyv.set("expired", "value", 10);
		await keyv.set("expired-many", "value", 10);
		await keyv.set("live", "value");
		await delay(30);
		expect(store.size).toBe(3);

		expect(await keyv.delete("expired")).toBe(false);
		expect(await keyv.deleteMany(["expired-many", "live", "missing"])).toEqual([
			false,
			true,
			false,
		]);
		expect(deleteResults).toEqual([false, [false, true, false]]);
		expect(store.size).toBe(0);
	});

	test("should handle error on store delete", async () => {
		const store = new Map();
		store.delete = vi.fn().mockRejectedValue(new Error("store delete error"));
		const keyv = new Keyv(store);
		const errorHandler = vi.fn();
		keyv.on("error", errorHandler);
		expect(await keyv.delete("foo55")).toBe(false);
		expect(errorHandler).toHaveBeenCalledWith(new Error("store delete error"));
	});
});

describe("has", () => {
	test("should return true/false for existing/missing keys", async () => {
		const keyv = new Keyv();
		await keyv.set("foo", "bar");
		expect(await keyv.has("foo")).toBe(true);
		expect(await keyv.has("fizz")).toBe(false);
	});

	test("should return false for expired keys", async () => {
		const keyv = new Keyv({ store: new Map() });
		await keyv.set("foo", "bar", 1000);
		expect(await keyv.has("foo")).toBe(true);
		await delay(1100);
		expect(await keyv.has("foo")).toBe(false);
		expect(await keyv.get("foo")).toBeUndefined();
	});

	test("should delegate to store.has when store is not KeyvMemoryAdapter", async () => {
		const store = createStore();
		// checkExpired off so has() uses the adapter's native has() rather than the get() path.
		const keyv = new Keyv({ store, checkExpired: false });
		await keyv.set("foo", "bar");
		expect(await keyv.has("foo")).toBe(true);
		expect(await keyv.has("nonexistent")).toBe(false);
	});

	test("should handle error on store has and hasMany", async () => {
		// checkExpired off so has()/hasMany() exercise the native store.has/hasMany error path.
		const keyv = new Keyv({ store: new Map(), checkExpired: false });
		keyv.store.has = vi.fn().mockRejectedValue(new Error("store has error"));
		const errorHandler = vi.fn();
		keyv.on("error", errorHandler);
		expect(await keyv.has("foo")).toBe(false);

		const keyv2 = new Keyv({ store: new Map(), checkExpired: false });
		keyv2.store.hasMany = vi.fn().mockRejectedValue(new Error("store hasMany error"));
		const errorHandler2 = vi.fn();
		keyv2.on("error", errorHandler2);
		expect(await keyv2.hasMany(["foo", "bar"])).toEqual([false, false]);
		expect(errorHandler2).toHaveBeenCalledWith(new Error("store hasMany error"));
	});
});

describe("clear", () => {
	test("should handle error on store clear and emit clear event", async () => {
		const adapter = new KeyvMemoryAdapter(new Map());
		const keyv = new Keyv({ store: adapter });
		keyv.store.clear = vi.fn().mockRejectedValue(new Error("store clear error"));
		const errorHandler = vi.fn();
		keyv.on("error", errorHandler);
		await keyv.clear();
		expect(errorHandler).toHaveBeenCalledWith(new Error("store clear error"));

		const keyv2 = new Keyv();
		keyv2.on("clear", () => {
			expect(true).toBeTruthy();
		});
		await keyv2.clear();
	});
});

describe("disconnect", () => {
	test("close connection successfully with various store types", async () => {
		const keyv1 = new Keyv({ store: createStore() });
		await keyv1.set("foo", "bar");
		expect(await keyv1.disconnect()).toBeUndefined();

		const keyv2 = new Keyv({ store: new Map() });
		expect(await keyv2.disconnect()).toBeUndefined();
	});

	test("emit disconnect event and handle error", async () => {
		const keyv = new Keyv();
		keyv.on("disconnect", () => {
			expect(true).toBeTruthy();
		});
		await keyv.disconnect();

		const keyv2 = new Keyv({ store: new Map() });
		keyv2.store.disconnect = vi.fn().mockRejectedValue(new Error("disconnect error"));
		const errorHandler = vi.fn();
		keyv2.on("error", errorHandler);
		await keyv2.disconnect();
		expect(errorHandler).toHaveBeenCalledWith(new Error("disconnect error"));
	});
});

describe("stats", () => {
	test("opts.stats and stats setter", () => {
		const keyv = new Keyv({ stats: true });
		expect(keyv.stats.enabled).toBe(true);
		const newStats = new KeyvStats({ enabled: true });
		keyv.stats = newStats;
		expect(keyv.stats).toBe(newStats);
	});
});

describe("iterator", () => {
	test("should exist with store adapter", () => {
		const keyv = new Keyv({ store: createStore() });
		expect(typeof keyv.iterator).toBe("function");
	});

	test("doesn't yield values from other namespaces with various configurations", async () => {
		const configs = [
			{}, // plain
			{ compression: createMockCompression() },
			{
				serialization: {
					stringify: (d: unknown) => JSON.stringify(d),
					parse: <T>(d: string) => JSON.parse(d) as T,
				},
			},
		];

		for (const extraOpts of configs) {
			const keyvStore = new Map();
			const keyv1 = new Keyv({ store: keyvStore, namespace: "keyv1", ...extraOpts });
			const map1 = new Map(
				Array.from({ length: 5 })
					.fill(0)
					.map((_x, i) => [String(i), String(i + 10)]),
			);
			const toResolve = [];
			for (const [key, value] of map1) {
				toResolve.push(keyv1.set(key, value));
			}

			await Promise.all(toResolve);

			const keyv2 = new Keyv({ store: keyvStore, namespace: "keyv2", ...extraOpts });
			const map2 = new Map(
				Array.from({ length: 5 })
					.fill(0)
					.map((_x, i) => [String(i), i + 11]),
			);
			toResolve.length = 0;
			for (const [key, value] of map2) {
				toResolve.push(keyv2.set(key, value));
			}

			await Promise.all(toResolve);

			for await (const [key, value] of keyv2.iterator()) {
				const doesKeyExist = map2.has(key);
				const isValueSame = map2.get(key) === value;
				expect(doesKeyExist && isValueSame).toBeTruthy();
			}
		}
	});

	test("should detect iterable adapter when store has iterator method", () => {
		const map = new Map<string, unknown>();
		const store = {
			opts: { url: "redis://localhost:6379" },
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
			async *iterator(namespace?: string) {
				for (const [key, value] of map) {
					if (!namespace || key.startsWith(namespace)) {
						yield [key, value];
					}
				}
			},
			on() {
				return store;
			},
		};
		// biome-ignore lint/suspicious/noExplicitAny: test mock
		const keyv = new Keyv(store as any);
		expect(keyv.iterator).toBeDefined();
	});

	test("store without iterator support yields no entries (constructor and setter)", async () => {
		const store = {
			namespace: undefined as string | undefined,
			async get(_key: string) {
				return undefined;
			},
			async set(_key: string, _value: unknown) {},
			async delete(_key: string) {
				return true;
			},
			async clear() {},
			on() {
				return store;
			},
		};
		// biome-ignore lint/suspicious/noExplicitAny: test mock
		const keyv1 = new Keyv(store as any);
		const entries1: unknown[] = [];
		for await (const entry of keyv1.iterator()) {
			entries1.push(entry);
		}
		expect(entries1.length).toBe(0);

		// Via setter
		const keyv2 = new Keyv();
		// biome-ignore lint/suspicious/noExplicitAny: test mock
		keyv2.store = store as any;
		const entries2: unknown[] = [];
		for await (const _entry of keyv2.iterator()) {
			entries2.push(_entry);
		}
		expect(entries2.length).toBe(0);
	});

	test("works with store that has an iterator method", async () => {
		const map = new Map<string, string>();
		const store = {
			namespace: undefined as string | undefined,
			async get(key: string) {
				return map.get(key);
			},
			// biome-ignore lint/suspicious/noExplicitAny: test mock
			async set(key: string, value: any) {
				map.set(key, value);
				return true;
			},
			async delete(key: string) {
				return map.delete(key);
			},
			async clear() {
				map.clear();
			},
			async *iterator() {
				for (const [key, value] of map) {
					yield [key, value];
				}
			},
			on() {
				return store;
			},
		};
		// biome-ignore lint/suspicious/noExplicitAny: test mock
		const keyv = new Keyv(store as any);
		await keyv.set("key1", "value1");
		await keyv.set("key2", "value2");

		const entries: Array<[string, unknown]> = [];
		for await (const entry of keyv.iterator()) {
			entries.push(entry as [string, unknown]);
		}
		expect(entries.length).toBe(2);
	});

	test("deletes expired entries returned by a v6 store iterator and continues to fresh entries", async () => {
		const store = createStore();
		store.capabilities = keyvStorageCapability(store);
		const keyv = new Keyv({ store, checkExpired: true });
		expect(keyv.store).toBe(store);
		// Seed an expired record directly: a 1 ms TTL can elapse before a legacy
		// bridge writes it, leaving no record for Keyv.iterator() to clean up.
		await store.set("expired", JSON.stringify({ value: "value2", expires: 1 }));
		await keyv.set("fresh", "value1");
		const deleteSpy = vi.spyOn(store, "delete");

		const entries: Array<[string, unknown]> = [];
		for await (const entry of keyv.iterator()) {
			entries.push(entry);
		}
		expect(entries).toEqual([["fresh", "value1"]]);
		expect(deleteSpy).toHaveBeenCalledExactlyOnceWith("expired");
		expect(await store.get("expired")).toBeUndefined();
	});

	test("should not increment deletes stat indefinitely", async () => {
		vi.useFakeTimers();
		try {
			const keyv = new Keyv({ stats: true });
			await keyv.set("foo", "bar", 100);
			expect(keyv.stats.deletes).toBe(0);
			vi.advanceTimersByTime(101);

			let iterationCount = 0;
			for await (const _ of keyv.iterator() ?? []) {
				iterationCount++;
			}
			expect(iterationCount).toBe(0);
			expect(keyv.stats.deletes).toBe(0);

			iterationCount = 0;
			for await (const _ of keyv.iterator() ?? []) {
				iterationCount++;
			}
			expect(iterationCount).toBe(0);
			expect(keyv.stats.deletes).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("checkExpired", () => {
	test("checkExpired getter defaults to true and can be set to false", () => {
		expect(new Keyv().checkExpired).toBe(true);
		expect(new Keyv({ checkExpired: false }).checkExpired).toBe(false);
	});

	test("get/getMany/getRaw/getManyRaw return undefined for expired keys", async () => {
		const keyv = new Keyv({ checkExpired: true });
		await keyv.set("foo", "bar", 1);
		await keyv.set("baz", "qux");
		await delay(10);

		expect(await keyv.get("foo")).toBeUndefined();

		const values = await keyv.get(["foo", "baz"]);
		expect(values[0]).toBeUndefined();
		expect(values[1]).toBe("qux");

		await keyv.set("foo2", "bar2", 1);
		await delay(10);
		expect(await keyv.getRaw("foo2")).toBeUndefined();

		await keyv.set("foo3", "bar3", 1);
		await keyv.set("baz3", "qux3");
		await delay(10);
		const rawValues = await keyv.getManyRaw(["foo3", "baz3"]);
		expect(rawValues[0]).toBeUndefined();
		expect(rawValues[1]).toEqual({ value: "qux3" });
	});

	test("has/hasMany work correctly with expired keys", async () => {
		const keyv = new Keyv({ checkExpired: true });
		await keyv.set("foo", "bar");
		expect(await keyv.has("foo")).toBe(true);

		await keyv.set("exp", "val", 1);
		await delay(10);
		expect(await keyv.has("exp")).toBe(false);

		await keyv.set("exp2", "val2", 1);
		await keyv.set("baz", "qux");
		await delay(10);
		expect(await keyv.has(["exp2", "baz"])).toEqual([false, true]);
	});
});

describe("checkExpired: false (trust the adapter)", () => {
	// With checkExpired off, get/getMany/getRaw/getManyRaw take the non-decodeWithExpire path
	// that simply deserializes the stored value and trusts the adapter for expiry.
	test("get and getRaw decode the stored value without the expiry check", async () => {
		const keyv = new Keyv({ checkExpired: false });
		await keyv.set("foo", "bar");

		expect(await keyv.get("foo")).toBe("bar");
		expect(await keyv.get("missing")).toBeUndefined();

		expect(await keyv.getRaw("foo")).toMatchObject({ value: "bar" });
		expect(await keyv.getRaw("missing")).toBeUndefined();
	});

	test("getMany and getManyRaw decode without the expiry check", async () => {
		const keyv = new Keyv({ checkExpired: false });
		await keyv.set("a", "1");
		await keyv.set("b", "2");

		expect(await keyv.getMany(["a", "b", "missing"])).toEqual(["1", "2", undefined]);

		const raw = await keyv.getManyRaw(["a", "missing"]);
		expect(raw[0]).toMatchObject({ value: "1" });
		expect(raw[1]).toBeUndefined();
	});

	test("passes raw object values through when serialization is disabled", async () => {
		// serialization:false stores the { value, expires } envelope as a raw object, so the
		// non-string branch of the decode path is exercised.
		const keyv = new Keyv({ checkExpired: false, serialization: false });
		await keyv.set("a", "1");
		await keyv.set("b", "2");

		expect(await keyv.get("a")).toBe("1");
		expect(await keyv.getMany(["a", "b", "missing"])).toEqual(["1", "2", undefined]);

		const raw = await keyv.getManyRaw(["a", "missing"]);
		expect(raw[0]).toMatchObject({ value: "1" });
		expect(raw[1]).toBeUndefined();
	});
});

describe("error handling", () => {
	const throwingStore = new Map();
	throwingStore.get = () => {
		throw new Error("Test error");
	};
	throwingStore.set = () => {
		throw new Error("Test error");
	};
	throwingStore.delete = () => {
		throw new Error("Test error");
	};
	throwingStore.clear = () => {
		throw new Error("Test error");
	};
	throwingStore.has = () => {
		throw new Error("Test error");
	};

	type TestData = { key: string; value: string };
	let testData: TestData[] = [];
	let testKeys: string[] = [];

	beforeEach(() => {
		testData = Array.from({ length: 5 }, () => ({
			key: faker.string.alphanumeric(10),
			value: faker.string.alphanumeric(10),
		}));
		testKeys = testData.map((data) => data.key);
	});

	test("should reject when no error listener is attached", async () => {
		const keyv = new Keyv(throwingStore);
		await expect(keyv.set("key", "value")).rejects.toThrow("Test error");
		await expect(keyv.get("key")).rejects.toThrow("Test error");
		await expect(keyv.delete("key")).rejects.toThrow("Test error");
		await expect(keyv.clear()).rejects.toThrow("Test error");
		await expect(keyv.has("key")).rejects.toThrow("Test error");
		await expect(keyv.setMany(testData)).rejects.toThrow("Test error");
		await expect(keyv.deleteMany(testKeys)).rejects.toThrow("Test error");
		await expect(keyv.hasMany(testKeys)).rejects.toThrow("Test error");
		await expect(keyv.getMany(testKeys)).rejects.toThrow("Test error");
		await expect(keyv.getRaw("key")).rejects.toThrow("Test error");
		await expect(keyv.getManyRaw(testKeys)).rejects.toThrow("Test error");
	});

	test("should return fallback values and emit the error when a listener is attached", async () => {
		const keyv = new Keyv(throwingStore);
		const errors: unknown[] = [];
		keyv.on("error", (error) => errors.push(error));

		expect(await keyv.set("key", "value")).toBe(false);
		expect(await keyv.get("key")).toBeUndefined();
		expect(await keyv.delete("key")).toBe(false);
		expect(await keyv.clear()).toBeUndefined();
		expect(await keyv.has("key")).toBe(false);
		expect(await keyv.setMany(testData)).toEqual(testKeys.map(() => false));
		expect(await keyv.hasMany(testKeys)).toEqual(testKeys.map(() => false));
		expect(await keyv.getMany(testKeys)).toEqual(testKeys.map(() => undefined));
		expect(await keyv.getRaw("key")).toBeUndefined();
		expect(await keyv.getManyRaw(testKeys)).toEqual(testKeys.map(() => undefined));
		expect(errors).toHaveLength(10);

		// KeyvMemoryAdapter reports each key that fails in deleteMany as its own error.
		expect(await keyv.deleteMany(testKeys)).toEqual(testKeys.map(() => false));
		expect(errors).toHaveLength(10 + testKeys.length);
	});

	test("should count failed reads as errors, not misses, in stats", async () => {
		const keyv = new Keyv({ store: throwingStore, stats: true });
		keyv.on("error", () => {});

		await keyv.get("a");
		await keyv.getMany(["b", "c"]);
		await keyv.getRaw("d");
		await keyv.getManyRaw(["e"]);
		expect(keyv.stats.errors).toBe(5);
		expect(keyv.stats.misses).toBe(0);
	});

	test("should end the iteration and emit the error when the store fails with a listener attached", async () => {
		const store = new Map();
		const keyv = new Keyv({ store, stats: true });
		await keyv.set("first", "value");
		const error = new Error("Iterator error");
		store.entries = function* () {
			yield* Map.prototype.entries.call(store);
			throw error;
		} as typeof store.entries;
		const errors: unknown[] = [];
		keyv.on("error", (event) => errors.push(event));

		const entries: Array<[string, unknown]> = [];
		for await (const entry of keyv.iterator()) {
			entries.push(entry);
		}

		expect(entries).toEqual([["first", "value"]]);
		expect(errors).toEqual([error]);
		expect(keyv.stats.errors).toBe(1);
	});

	test("should reject the iteration when the store fails with no listener attached", async () => {
		const store = new Map();
		const keyv = new Keyv(store);
		store.entries = function* () {
			yield* [];
			throw new Error("Iterator error");
		} as typeof store.entries;

		const iterate = async () => {
			const entries: Array<[string, unknown]> = [];
			for await (const entry of keyv.iterator()) {
				entries.push(entry);
			}

			return entries;
		};

		await expect(iterate()).rejects.toThrow("Iterator error");
	});
});

describe("sanitize", () => {
	test("should not sanitize keys by default", async () => {
		const keyv = new Keyv();
		await keyv.set("test'; DROP TABLE", "value");
		expect(await keyv.get("test'; DROP TABLE")).toBe("value");
	});

	test("should sanitize keys when enabled and support granular control", async () => {
		const keyv = new Keyv({ sanitize: { keys: true, namespace: true } });
		await keyv.set("test; DROP TABLE", "value");
		expect(await keyv.get("test DROP TABLE")).toBe("value");

		const keyv2 = new Keyv({ sanitize: { keys: { sql: true, mongo: false } } });
		await keyv2.set("$key;test", "value");
		expect(await keyv2.get("$keytest")).toBe("value");
	});

	test("should sanitize keys in getMany, has, delete, and setMany", async () => {
		const keyv = new Keyv({ sanitize: { keys: true, namespace: true } });
		await keyv.set("clean-key", "value1");
		const result = await keyv.getMany(["clean-key", "miss;key"]);
		expect(result[0]).toBe("value1");
		expect(result[1]).toBeUndefined();

		await keyv.set("test-key", "value");
		expect(await keyv.has("test-key")).toBe(true);
		expect(await keyv.has("test'-key")).toBe(false);

		await keyv.set("testkey", "value");
		await keyv.delete("test;key");
		expect(await keyv.has("testkey")).toBe(false);

		await keyv.setMany([
			{ key: "key;1", value: "value1" },
			{ key: "key--2", value: "value2" },
		]);
		expect(await keyv.get("key1")).toBe("value1");
		expect(await keyv.get("key2")).toBe("value2");
	});

	test("getter/setter and updateOptions", () => {
		const keyv = new Keyv();
		expect(keyv.sanitize).toBeInstanceOf(KeyvSanitize);
		expect(keyv.sanitize.enabled).toBe(false);

		(keyv.sanitize as KeyvSanitize).updateOptions({ keys: true, namespace: true });
		expect(keyv.sanitize.enabled).toBe(true);

		(keyv.sanitize as KeyvSanitize).updateOptions({ keys: { sql: true, mongo: false } });
		expect(keyv.sanitize.keys.sql).toBe(true);
		expect(keyv.sanitize.keys.mongo).toBe(false);

		keyv.sanitize = new KeyvSanitize();
		expect(keyv.sanitize.enabled).toBe(false);
	});

	test("updateOptions enables sanitization categories", async () => {
		const keyv = new Keyv();
		(keyv.sanitize as KeyvSanitize).updateOptions({ keys: true, namespace: true });
		await keyv.set("test;../key\0val", "value");
		expect(await keyv.get("testkeyval")).toBe("value");

		const keyv2 = new Keyv();
		(keyv2.sanitize as KeyvSanitize).updateOptions({
			keys: { sql: true, mongo: false, path: false },
		});
		await keyv2.set("test;$key/../path", "value");
		expect(await keyv2.get("test$key/../path")).toBe("value");
	});

	test("harmless characters pass through when sanitization is enabled", async () => {
		const keyv = new Keyv({ sanitize: { keys: true, namespace: true } });
		await keyv.set("user's-data", "value");
		expect(await keyv.get("user's-data")).toBe("value");
	});

	test("namespace sanitization at construction, setter, and independent patterns", () => {
		const keyv1 = new Keyv({ namespace: "ns;evil", sanitize: { keys: true, namespace: true } });
		expect(keyv1.namespace).toBe("nsevil");

		const keyv2 = new Keyv({ sanitize: { keys: true, namespace: true } });
		keyv2.namespace = "ns;evil";
		expect(keyv2.namespace).toBe("nsevil");

		const keyv3 = new Keyv({ namespace: "ns;evil", sanitize: { namespace: false } });
		expect(keyv3.namespace).toBe("ns;evil");
	});

	test("a namespace that sanitizing leaves empty keeps a namespace of its own", async () => {
		const store = new Map();
		const other = new Keyv({ store, namespace: "other" });
		await other.set("foo", "kept");

		const keyv = new Keyv({ store, namespace: "$$", sanitize: { namespace: true } });
		expect(keyv.namespace).toBe("keyv-sanitized");
		await keyv.set("foo", "bar");
		expect([...store.keys()]).toEqual(["other::foo", "keyv-sanitized::foo"]);
		await keyv.clear();
		expect(await other.get("foo")).toBe("kept");

		keyv.namespace = ";";
		expect(keyv.namespace).toBe("keyv-sanitized");

		const later = new Keyv({ namespace: "../" });
		later.sanitize = new KeyvSanitize({ namespace: true });
		expect(later.namespace).toBe("keyv-sanitized");

		const fromAdapter = new Keyv({
			store: new KeyvMemoryAdapter(new Map(), { namespace: "--" }),
			sanitize: { namespace: true },
		});
		expect(fromAdapter.namespace).toBe("keyv-sanitized");
	});

	test("should support independent patterns for keys and namespace", async () => {
		const keyv = new Keyv({
			namespace: "ns;../test",
			sanitize: { keys: { sql: true, path: false }, namespace: { sql: false, path: true } },
		});
		expect(keyv.namespace).toBe("ns;test");
		await keyv.set("key;../value", "data");
		expect(await keyv.get("key../value")).toBe("data");
	});

	test("empty key after sanitization is gracefully rejected", async () => {
		const keyv = new Keyv({ sanitize: { keys: true, namespace: true } });
		expect(await keyv.set(";", "value")).toBe(false);
		expect(await keyv.get(";")).toBeUndefined();
		expect(await keyv.getRaw(";")).toBeUndefined();
		expect(await keyv.setRaw(";", { value: "value", expires: undefined })).toBe(false);
		expect(await keyv.delete(";")).toBe(false);
		expect(await keyv.has(";")).toBe(false);
	});

	test("batch methods skip keys that are empty after sanitization", async () => {
		const store = new Map();
		const keyv = new Keyv({ store, sanitize: { keys: true } });
		const hookKeys: string[][] = [];
		keyv.addHook(KeyvHooks.BEFORE_GET_MANY, (data) => {
			hookKeys.push(data.keys);
		});

		expect(
			await keyv.setMany([
				{ key: ";", value: "a" },
				{ key: "k;1", value: "b" },
				{ key: "-\0-", value: "c" },
			]),
		).toEqual([false, true, false]);
		expect(
			await keyv.setManyRaw([
				{ key: "$$", value: { value: "d" } },
				{ key: "k2", value: { value: "e" } },
			]),
		).toEqual([false, true]);
		expect([...store.keys()]).toEqual(["k1", "k2"]);

		expect(await keyv.getMany([";", "k1", "$$"])).toEqual([undefined, "b", undefined]);
		expect(await keyv.getManyRaw(["k2", "-\0-"])).toEqual([{ value: "e" }, undefined]);
		expect(await keyv.hasMany([";", "k1"])).toEqual([false, true]);
		expect(await keyv.deleteMany([";", "k1"])).toEqual([false, true]);
		expect(await keyv.getMany([";", "$$"])).toEqual([undefined, undefined]);
		expect(hookKeys).toEqual([["k1"]]);
	});

	test("batch methods skip empty keys without sanitization", async () => {
		const store = new Map();
		const keyv = new Keyv({ store });
		expect(await keyv.setMany([{ key: "", value: "a" }])).toEqual([false]);
		expect(await keyv.getMany(["", "missing"])).toEqual([undefined, undefined]);
		expect(store.size).toBe(0);
	});
});

describe("decodeWithExpire", () => {
	test("should return undefined for string data when serialization is disabled", async () => {
		const keyv = new Keyv({ serialization: false });
		expect(await keyv.decodeWithExpire("key", "some-string-value")).toEqual([undefined]);
	});

	test("should handle mixed valid and undeserializable data", async () => {
		const keyv = new Keyv({ serialization: false });
		const validData = { value: "bar", expires: undefined };
		const result = await keyv.decodeWithExpire(
			["key1", "key2"],
			[validData, "undeserializable-string"],
		);
		expect(result[0]?.value).toBe("bar");
		expect(result[1]).toBeUndefined();
	});

	test("should not call decompress for object data when compression is enabled but serialization is disabled", async () => {
		const mockCompression = {
			compress: vi.fn((data: string) => data),
			decompress: vi.fn((data: string) => data),
		};
		const keyv = new Keyv({ serialization: false, compression: mockCompression });
		const objectData = { value: "test-value", expires: undefined };
		const result = await keyv.decodeWithExpire("key", objectData);
		expect(result[0]?.value).toBe("test-value");
		expect(mockCompression.decompress).not.toHaveBeenCalled();
	});
});

describe("storage adapter expiry negotiation", () => {
	const createFullStorageAdapter = (capabilities?: { expires?: boolean }) => {
		const calls: Array<{ key: string; arg?: number }> = [];
		return {
			namespace: undefined as string | undefined,
			capabilities,
			calls,
			async get() {
				return undefined;
			},
			async set(key: string, _value: unknown, arg?: number) {
				calls.push({ key, arg });
				return true;
			},
			async setMany() {
				return [];
			},
			async delete() {
				return true;
			},
			async deleteMany() {
				return [];
			},
			async clear() {},
			async has() {
				return false;
			},
			async hasMany() {
				return [];
			},
			async getMany() {
				return [];
			},
			on() {},
		};
	};

	test("uses a v6 adapter (capabilities.expires) directly", () => {
		const keyv = new Keyv();
		const adapter = createFullStorageAdapter({ expires: true });
		// biome-ignore lint/suspicious/noExplicitAny: test stub adapter
		expect(keyv.resolveStore(adapter as any)).toBe(adapter);
	});

	test("wraps a legacy ttl adapter (no capabilities) in the bridge", () => {
		const keyv = new Keyv();
		const adapter = createFullStorageAdapter();
		// biome-ignore lint/suspicious/noExplicitAny: test stub adapter
		expect(keyv.resolveStore(adapter as any)).toBeInstanceOf(KeyvBridgeAdapter);
	});

	test("passes absolute expires to a v6 adapter but a relative ttl to a legacy adapter", async () => {
		const v6 = createFullStorageAdapter({ expires: true });
		// biome-ignore lint/suspicious/noExplicitAny: test stub adapter
		await new Keyv({ store: v6 as any }).set("k", "v", 1000);
		// An absolute ms-since-epoch timestamp is far larger than any relative ttl.
		expect(v6.calls[0].arg).toBeGreaterThan(1e12);

		const legacy = createFullStorageAdapter();
		// biome-ignore lint/suspicious/noExplicitAny: test stub adapter
		await new Keyv({ store: legacy as any }).set("k", "v", 1000);
		// The bridge converts the absolute expires back to a relative ttl (~1000ms).
		expect(legacy.calls[0].arg).toBeGreaterThan(500);
		expect(legacy.calls[0].arg).toBeLessThanOrEqual(1000);
	});

	// A v6 adapter whose methods return promises WITHOUT the `async` keyword structurally
	// classifies as map-like rather than keyvStorage. The explicit `capabilities.expires`
	// declaration must still make Keyv use it directly (not wrap it).
	const createNonAsyncV6Adapter = (capabilities?: { expires?: boolean }) => {
		const map = new Map<string, unknown>();
		const calls: Array<{ key: string; arg?: number }> = [];
		return {
			capabilities,
			calls,
			get(key: string) {
				return Promise.resolve(map.get(key));
			},
			set(key: string, value: unknown, arg?: number) {
				calls.push({ key, arg });
				map.set(key, value);
				return Promise.resolve(true);
			},
			delete(key: string) {
				return Promise.resolve(map.delete(key));
			},
			clear() {
				map.clear();
				return Promise.resolve();
			},
			has(key: string) {
				return Promise.resolve(map.has(key));
			},
			on() {},
		};
	};

	test("uses a capabilities.expires adapter directly even when its methods are not async", async () => {
		const keyv = new Keyv();
		// Without the capability it is not used directly (structurally wrapped)...
		// biome-ignore lint/suspicious/noExplicitAny: test stub adapter
		const plain = createNonAsyncV6Adapter() as any;
		expect(keyv.resolveStore(plain)).not.toBe(plain);

		// ...but the explicit declaration is authoritative and used directly.
		const v6 = createNonAsyncV6Adapter({ expires: true });
		// biome-ignore lint/suspicious/noExplicitAny: test stub adapter
		expect(keyv.resolveStore(v6 as any)).toBe(v6);

		// And it receives an absolute expires (proving it was not bridged to a relative ttl).
		// biome-ignore lint/suspicious/noExplicitAny: test stub adapter
		await new Keyv({ store: v6 as any }).set("k", "v", 1000);
		expect(v6.calls[0].arg).toBeGreaterThan(1e12);
	});

	test("uses the bridge for a legacy adapter whose methods return promises without being async", async () => {
		const data = new Map<string, unknown>();
		const legacy = {
			get: (key: string) => Promise.resolve(data.get(key)),
			set: (key: string, value: unknown) => {
				data.set(key, value);
				return Promise.resolve(true);
			},
			delete: (key: string) => Promise.resolve(data.delete(key)),
			clear: () => {
				data.clear();
				return Promise.resolve();
			},
			has: (key: string) => Promise.resolve(data.has(key)),
			getMany: (keys: string[]) => Promise.resolve(keys.map((key) => data.get(key))),
			deleteMany: (keys: string[]) => Promise.resolve(keys.every((key) => data.delete(key))),
		};
		const keyv = new Keyv({ store: legacy });
		expect(keyv.store).toBeInstanceOf(KeyvBridgeAdapter);

		await keyv.set("foo", "bar");
		expect(await keyv.get("foo")).toBe("bar");
		// The adapter received the serialized value, not KeyvMemoryAdapter's wrapper object.
		expect(typeof data.get("foo")).toBe("string");
	});

	test("hands the namespace to a full legacy adapter whose methods are not async", () => {
		const legacy = {
			namespace: undefined as string | undefined,
			get: () => Promise.resolve(undefined),
			set: () => Promise.resolve(true),
			delete: () => Promise.resolve(true),
			clear: () => Promise.resolve(),
			has: () => Promise.resolve(false),
			hasMany: () => Promise.resolve([]),
			setMany: () => Promise.resolve(),
			deleteMany: () => Promise.resolve(true),
		};
		const keyv = new Keyv({ store: legacy, namespace: "ns" });
		expect(keyv.store).toBeInstanceOf(KeyvBridgeAdapter);
		expect(legacy.namespace).toBe("ns");
	});

	test("uses the bridge for a promise-based store with only Map's methods", async () => {
		// biome-ignore lint/suspicious/noExplicitAny: test stub adapter
		const keyv = new Keyv({ store: createNonAsyncV6Adapter() as any });
		expect(keyv.store).toBeInstanceOf(KeyvBridgeAdapter);
		await keyv.set("foo", "bar");
		expect(await keyv.get("foo")).toBe("bar");
	});

	test("keeps a synchronous store with extra adapter methods on KeyvMemoryAdapter", async () => {
		const data = new Map<string, unknown>();
		const store = {
			get: (key: string) => data.get(key),
			set: (key: string, value: unknown) => data.set(key, value),
			delete: (key: string) => data.delete(key),
			clear: () => data.clear(),
			has: (key: string) => data.has(key),
			getMany: (keys: string[]) => keys.map((key) => data.get(key)),
			disconnect: () => {},
		};
		const keyv = new Keyv({ store });
		expect(keyv.store).toBeInstanceOf(KeyvMemoryAdapter);
		await keyv.set("foo", "bar");
		expect(await keyv.get("foo")).toBe("bar");
	});

	test("treats a store whose has throws as synchronous", () => {
		const store = {
			get: () => undefined,
			set: () => {},
			delete: () => true,
			clear: () => {},
			has: () => {
				throw new Error("has failed");
			},
		};
		expect(new Keyv({ store }).store).toBeInstanceOf(KeyvMemoryAdapter);
	});

	test("does not leave a rejected has() from the check unhandled", () => {
		const store = {
			get: () => Promise.resolve(undefined),
			set: () => Promise.resolve(true),
			delete: () => Promise.resolve(true),
			clear: () => Promise.resolve(),
			has: () => Promise.reject(new Error("store is down")),
		};
		expect(new Keyv({ store }).store).toBeInstanceOf(KeyvBridgeAdapter);
	});

	test("getMany/getManyRaw fall back to single gets when a directly-used adapter lacks getMany", async () => {
		const map = new Map<string, unknown>();
		const adapter = {
			capabilities: { expires: true },
			async get(key: string) {
				return map.get(key);
			},
			async set(key: string, value: unknown) {
				map.set(key, value);
				return true;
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
			on() {},
			// intentionally no getMany
		};
		// biome-ignore lint/suspicious/noExplicitAny: test stub adapter
		const keyv = new Keyv({ store: adapter as any });
		await keyv.set("a", "1");
		await keyv.set("b", "2");
		expect(await keyv.getMany(["a", "b", "c"])).toEqual(["1", "2", undefined]);
		const raw = await keyv.getManyRaw(["a", "c"]);
		expect(raw[0]).toMatchObject({ value: "1" });
		expect(raw[1]).toBeUndefined();
	});

	test("hasMany/has(array) fall back to single gets when a directly-used adapter lacks getMany (checkExpired default)", async () => {
		const map = new Map<string, unknown>();
		const adapter = {
			capabilities: { expires: true },
			async get(key: string) {
				return map.get(key);
			},
			async set(key: string, value: unknown) {
				map.set(key, value);
				return true;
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
			async deleteMany(keys: string[]) {
				return keys.map((key) => map.delete(key));
			},
			on() {},
			// intentionally no getMany/hasMany — checkExpired defaults to true, so hasMany() takes
			// the getMany path and must fall back to single gets rather than returning all-false.
		};
		// biome-ignore lint/suspicious/noExplicitAny: test stub adapter
		const keyv = new Keyv({ store: adapter as any });
		await keyv.set("a", "1");
		await keyv.set("b", "2", 1);
		await delay(10);

		// "b" is expired, "c" never existed; "a" is live.
		expect(await keyv.hasMany(["a", "b", "c"])).toEqual([true, false, false]);
		// has() with an array delegates to hasMany().
		expect(await keyv.has(["a", "c"])).toEqual([true, false]);
	});
});
