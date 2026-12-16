import process from "node:process";
import { faker } from "@faker-js/faker";
import { Redis } from "@upstash/redis";
import Keyv from "keyv";
import { afterEach, describe, expect, test, vi } from "vitest";
import KeyvUpstash, { createKeyv } from "../src/index.js";

const url = process.env.UPSTASH_REDIS_REST_URL ?? "http://localhost:8079";
const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? "keyv_upstash_token";

const client = new Redis({ url, token, automaticDeserialization: false });

// A client for a server that is not there, with no retries, so its requests fail at once.
const unreachable = new Redis({
	url: "http://127.0.0.1:1",
	token,
	automaticDeserialization: false,
	retry: false,
});

// Keys and namespaced stores that a test creates. They are removed after each test, even when
// the test fails.
const createdKeys = new Set<string>();
const createdStores: KeyvUpstash[] = [];

function newKey(): string {
	const key = faker.string.alphanumeric(12);
	createdKeys.add(key);
	return key;
}

function tracked(store: KeyvUpstash): KeyvUpstash {
	createdStores.push(store);
	return store;
}

afterEach(async () => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	if (createdKeys.size > 0) {
		await client.del(...createdKeys);
		createdKeys.clear();
	}

	for (const store of createdStores.splice(0)) {
		await store.clear();
	}
});

describe("constructor", () => {
	test("should use an @upstash/redis client that is passed in or set", async () => {
		const key = newKey();
		const store = new KeyvUpstash(client);
		await store.set(key, "value");
		expect(await client.get(key)).toBe("value");

		const other = new KeyvUpstash({ url: "http://localhost:1", token });
		other.client = client;
		expect(other.client).toBe(client);
		expect(await other.get(key)).toBe("value");
	});

	test("should take namespace options together with a client", async () => {
		const namespace = faker.string.alphanumeric(8);
		const store = tracked(new KeyvUpstash(client, { namespace, namespaceSeparator: "/" }));
		expect(store.client).toBe(client);
		expect(store.namespace).toBe(namespace);
		expect(store.namespaceSeparator).toBe("/");

		await store.set("key", "value");
		expect(await client.get(`${namespace}/key`)).toBe("value");
	});

	test("should let the second argument override the namespace in the options", () => {
		const store = new KeyvUpstash({ url, token, namespace: "first" }, { namespace: "second" });
		expect(store.namespace).toBe("second");
		expect(store.namespaceSeparator).toBe("::");
	});

	test("should treat a value without the client methods as options", () => {
		vi.stubEnv("UPSTASH_REDIS_REST_URL", url);
		vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", token);
		const partial = { pipeline: () => undefined };

		const store = new KeyvUpstash(partial as never);
		expect(store.client).not.toBe(partial);
		expect(store.client).toBeInstanceOf(Redis);
		expect(new KeyvUpstash(null as never).client).toBeInstanceOf(Redis);
	});

	test("should reject a client that deserializes values", () => {
		const parsing = new Redis({ url, token });
		expect(() => new KeyvUpstash(parsing)).toThrow("automaticDeserialization: false");
		const store = new KeyvUpstash({ url, token });
		expect(() => {
			store.client = parsing;
		}).toThrow("automaticDeserialization: false");
	});

	test("should fail a write when Keyv serialization is off", async () => {
		const keyv = new Keyv({ store: new KeyvUpstash({ url, token }), serialization: false });
		const errors: unknown[] = [];
		keyv.on("error", (error) => errors.push(error));
		const key = newKey();

		expect(await keyv.set(key, { a: 1 })).toBe(false);
		expect(await keyv.setMany([{ key, value: { a: 1 } }])).toEqual([false]);
		expect(errors).toHaveLength(2);
		expect(await client.exists(key)).toBe(0);
	});

	test("should read the database from the environment when no url and token are given", async () => {
		vi.stubEnv("UPSTASH_REDIS_REST_URL", url);
		vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", token);
		const store = new KeyvUpstash();

		const key = newKey();
		await store.set(key, "value");
		expect(await client.get(key)).toBe("value");
	});

	test("should return a JSON string as stored, not parsed", async () => {
		const store = new KeyvUpstash({ url, token });
		const key = newKey();
		await store.set(key, '{"value":"bar"}');
		expect(await store.get(key)).toBe('{"value":"bar"}');
	});
});

describe("expires", () => {
	test("should round a fractional expires up to a whole millisecond", async () => {
		const store = new KeyvUpstash(client);
		const key = newKey();
		const other = newKey();

		expect(await store.set(key, "value", Date.now() + 60_000.4)).toBe(true);
		expect(
			await store.setMany([{ key: other, value: "value", expires: Date.now() + 60_000.4 }]),
		).toEqual([true]);
		for (const stored of [key, other]) {
			const ttl = await client.pttl(stored);
			expect(ttl).toBeGreaterThan(0);
			expect(ttl).toBeLessThanOrEqual(60_001);
		}
	});

	test("should store without expiry when expires is not a finite number", async () => {
		const store = new KeyvUpstash(client);
		const key = newKey();
		const other = newKey();

		expect(await store.set(key, "value", Number.NaN)).toBe(true);
		expect(
			await store.setMany([{ key: other, value: "value", expires: Number.POSITIVE_INFINITY }]),
		).toEqual([true]);
		expect(await client.pttl(key)).toBe(-1);
		expect(await client.pttl(other)).toBe(-1);
	});

	test("should expire the key at once when expires is zero or negative", async () => {
		const store = new KeyvUpstash(client);
		const key = newKey();
		const other = newKey();

		expect(await store.set(key, "value", 0)).toBe(true);
		expect(await store.setMany([{ key: other, value: "value", expires: -5 }])).toEqual([true]);
		expect(await store.has(key)).toBe(false);
		expect(await store.has(other)).toBe(false);
	});
});

describe("namespace", () => {
	test("should store keys as <namespace><separator><key>", async () => {
		const namespace = faker.string.alphanumeric(8);
		const store = tracked(new KeyvUpstash({ url, token, namespace, namespaceSeparator: "/" }));
		expect(store.namespace).toBe(namespace);
		expect(store.namespaceSeparator).toBe("/");
		store.namespaceSeparator = ":";

		await store.set("key", "value");
		expect(await client.get(`${namespace}:key`)).toBe("value");

		await store.clear();
		expect(await client.exists(`${namespace}:key`)).toBe(0);
	});

	test("should match glob characters in the namespace literally in clear()", async () => {
		const prefix = faker.string.alphanumeric(8);
		const store = tracked(new KeyvUpstash({ url, token, namespace: `${prefix}*` }));
		await store.set("key", "value");

		// An unescaped `<prefix>*::*` pattern also matches the keys of namespace `<prefix>-other`.
		const lookalike = `${prefix}-other::key`;
		createdKeys.add(lookalike);
		await client.set(lookalike, "untouched");

		await store.clear();
		expect(await store.has("key")).toBe(false);
		expect(await client.get(lookalike)).toBe("untouched");
	});

	test("should skip namespaced keys in iterator() and clear() with no namespace", async () => {
		const namespaced = `${faker.string.alphanumeric(8)}::key`;
		createdKeys.add(namespaced);
		await client.set(namespaced, "untouched");

		const store = new KeyvUpstash({ url, token });
		const key = newKey();
		await store.set(key, "value");

		const keys: string[] = [];
		for await (const [k] of store.iterator()) {
			keys.push(k);
		}

		expect(keys).toContain(key);
		expect(keys).not.toContain(namespaced);

		await store.clear();

		expect(await client.get(namespaced)).toBe("untouched");
	});

	test("should use every key with no namespace and an empty separator", async () => {
		const store = new KeyvUpstash(client, { namespaceSeparator: "" });
		const key = newKey();
		await store.set(key, "value");

		const keys: string[] = [];
		for await (const [k] of store.iterator()) {
			keys.push(k);
		}

		expect(keys).toContain(key);
		await store.clear();
		expect(await client.exists(key)).toBe(0);
	});
});

describe("iterator and clear", () => {
	test("should go through every SCAN page", async () => {
		const namespace = faker.string.alphanumeric(8);
		const store = tracked(new KeyvUpstash(client, { namespace }));
		const keys = Array.from({ length: 250 }, (_, index) => `key-${index}`);
		await store.setMany(keys.map((key) => ({ key, value: key })));
		const scan = vi.spyOn(client, "scan");

		const entries: Array<[string, unknown]> = [];
		for await (const entry of store.iterator()) {
			entries.push(entry);
		}

		expect(scan.mock.calls.length).toBeGreaterThan(1);
		expect(entries.map(([key]) => key).sort()).toEqual([...keys].sort());
		expect(entries.every(([key, value]) => key === value)).toBe(true);

		scan.mockClear();
		await store.clear();
		expect(scan.mock.calls.length).toBeGreaterThan(1);
		expect(await store.hasMany(keys)).toEqual(keys.map(() => false));
	});

	test("should skip a key that is gone between SCAN and MGET", async () => {
		const namespace = faker.string.alphanumeric(8);
		// Without auto-pipelining, so the client's methods can be spied on.
		const plain = new Redis({
			url,
			token,
			automaticDeserialization: false,
			enableAutoPipelining: false,
		});
		const store = tracked(new KeyvUpstash(plain, { namespace }));
		await store.setMany([
			{ key: "a", value: "value" },
			{ key: "b", value: "value" },
		]);
		// As if key `a` expired after SCAN returned it.
		vi.spyOn(plain, "mget").mockImplementation((async (...keys: Array<string | string[]>) =>
			keys.flat().map((key) => (key.endsWith("::a") ? null : "value"))) as never);

		const entries: Array<[string, unknown]> = [];
		for await (const entry of store.iterator()) {
			entries.push(entry);
		}

		expect(entries).toEqual([["b", "value"]]);
	});
});

describe("errors", () => {
	test("should emit errors on Keyv when it has an error listener", async () => {
		const keyv = new Keyv({ store: new KeyvUpstash(unreachable) });
		const errors: unknown[] = [];
		keyv.on("error", (error) => errors.push(error));

		expect(await keyv.get("key")).toBeUndefined();
		expect(await keyv.set("key", "value")).toBe(false);
		expect(errors).toHaveLength(2);
	});

	test("should reject when Keyv has no error listener", async () => {
		const keyv = new Keyv({ store: new KeyvUpstash(unreachable) });

		await expect(keyv.get("key")).rejects.toThrow();
		await expect(keyv.set("key", "value")).rejects.toThrow();
	});
});

describe("createKeyv", () => {
	test("should create a Keyv instance with the namespace from the options", async () => {
		const namespace = faker.string.alphanumeric(8);
		const keyv = createKeyv({ url, token, namespace });
		tracked(keyv.store as KeyvUpstash);
		expect(keyv.namespace).toBe(namespace);

		await keyv.set("key", "value");
		expect(await keyv.get("key")).toBe("value");
		expect(await client.exists(`${namespace}::key`)).toBe(1);
	});

	test("should create a Keyv instance with a custom client and namespace", async () => {
		const namespace = faker.string.alphanumeric(8);
		const keyv = createKeyv(client, { namespace });
		tracked(keyv.store as KeyvUpstash);
		expect(keyv.namespace).toBe(namespace);
		expect((keyv.store as KeyvUpstash).client).toBe(client);

		await keyv.set("key", "value");
		expect(await keyv.get("key")).toBe("value");
		expect(await client.exists(`${namespace}::key`)).toBe(1);
	});

	test("should create a Keyv instance from the environment", async () => {
		vi.stubEnv("UPSTASH_REDIS_REST_URL", url);
		vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", token);
		const keyv = createKeyv();
		const key = newKey();

		await keyv.set(key, "value");
		expect(await keyv.get(key)).toBe("value");
	});
});
