import process from "node:process";
import { faker } from "@faker-js/faker";
import { Redis } from "@upstash/redis";
import Keyv from "keyv";
import { afterEach, describe, expect, test, vi } from "vitest";
import KeyvUpstash, { createKeyv } from "../src/index.js";

const url = process.env.UPSTASH_REDIS_REST_URL ?? "http://localhost:8079";
const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? "keyv_upstash_token";

const client = new Redis({ url, token, automaticDeserialization: false });

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("constructor", () => {
	test("should use an @upstash/redis client that is passed in or set", async () => {
		const key = faker.string.alphanumeric(10);
		const store = new KeyvUpstash(client);
		await store.set(key, "value");
		expect(await client.get(key)).toBe("value");

		const other = new KeyvUpstash({ url: "http://localhost:1", token });
		other.client = client;
		expect(other.client).toBe(client);
		expect(await other.get(key)).toBe("value");
		await store.delete(key);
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
		const key = faker.string.alphanumeric(10);

		expect(await keyv.set(key, { a: 1 })).toBe(false);
		expect(await keyv.setMany([{ key, value: { a: 1 } }])).toEqual([false]);
		expect(errors).toHaveLength(2);
		expect(await client.exists(key)).toBe(0);
	});

	test("should read the database from the environment when no url and token are given", async () => {
		vi.stubEnv("UPSTASH_REDIS_REST_URL", url);
		vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", token);
		const store = new KeyvUpstash();

		const key = faker.string.alphanumeric(10);
		await store.set(key, "value");
		expect(await client.get(key)).toBe("value");
		await store.delete(key);
	});

	test("should return a JSON string as stored, not parsed", async () => {
		const store = new KeyvUpstash({ url, token });
		const key = faker.string.alphanumeric(10);
		await store.set(key, '{"value":"bar"}');
		expect(await store.get(key)).toBe('{"value":"bar"}');
		await store.delete(key);
	});
});

describe("namespace", () => {
	test("should store keys as <namespace><separator><key>", async () => {
		const namespace = faker.string.alphanumeric(8);
		const store = new KeyvUpstash({ url, token, namespace, namespaceSeparator: "/" });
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
		const store = new KeyvUpstash({ url, token, namespace: `${prefix}*` });
		await store.set("key", "value");

		// An unescaped `<prefix>*::*` pattern also matches the keys of namespace `<prefix>-other`.
		const lookalike = `${prefix}-other::key`;
		await client.set(lookalike, "untouched");

		await store.clear();
		expect(await store.has("key")).toBe(false);
		expect(await client.get(lookalike)).toBe("untouched");
		await client.del(lookalike);
	});

	test("should skip namespaced keys in iterator() and clear() with no namespace", async () => {
		const namespaced = `${faker.string.alphanumeric(8)}::key`;
		await client.set(namespaced, "untouched");

		const store = new KeyvUpstash({ url, token });
		const key = faker.string.alphanumeric(10);
		await store.set(key, "value");

		const keys: string[] = [];
		for await (const [k] of store.iterator()) {
			keys.push(k);
		}

		expect(keys).toContain(key);
		expect(keys).not.toContain(namespaced);

		await store.clear();

		expect(await client.get(namespaced)).toBe("untouched");
		await client.del(namespaced);
	});
});

describe("createKeyv", () => {
	test("should create a Keyv instance with the namespace from the options", async () => {
		const namespace = faker.string.alphanumeric(8);
		const keyv = createKeyv({ url, token, namespace });
		expect(keyv.namespace).toBe(namespace);

		await keyv.set("key", "value");
		expect(await keyv.get("key")).toBe("value");
		expect(await client.exists(`${namespace}::key`)).toBe(1);
		await keyv.clear();
	});
});
