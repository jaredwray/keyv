import { GetObjectCommand, HeadObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { faker } from "@faker-js/faker";
import { delay } from "@keyv/test-suite";
import { beforeAll, describe, expect, it } from "vitest";
import KeyvObjectStorage, { createKeyv } from "../src/index.js";
import { S3Provider } from "../src/s3.js";
import type { ObjectStorageProvider } from "../src/types.js";
import { createS3Bucket, createS3Client, uniqueName } from "./helpers.js";

const client: S3Client = createS3Client();
let bucket: string;

beforeAll(async () => {
	bucket = await createS3Bucket(client);
});

const provider = (options: { batchDelete?: boolean } = {}) =>
	new S3Provider({ client, bucket, ...options });

/** Wraps a provider and counts the calls of each method that run at the same time. */
function countingProvider(inner: ObjectStorageProvider) {
	const stats = { active: 0, peak: 0, calls: {} as Record<string, number> };
	const track =
		<A extends unknown[], R>(name: string, fn: (...args: A) => Promise<R>) =>
		async (...args: A): Promise<R> => {
			stats.calls[name] = (stats.calls[name] ?? 0) + 1;
			stats.active++;
			stats.peak = Math.max(stats.peak, stats.active);
			try {
				return await fn(...args);
			} finally {
				stats.active--;
			}
		};

	const wrapped: ObjectStorageProvider = {
		name: inner.name,
		get: track("get", (key) => inner.get(key)),
		head: track("head", (key) => inner.head(key)),
		put: track("put", (key, body, options) => inner.put(key, body, options)),
		delete: track("delete", (key, options) => inner.delete(key, options)),
		list: track("list", (options) => inner.list(options)),
		deleteMany: inner.deleteMany
			? track("deleteMany", (keys: string[]) => inner.deleteMany?.(keys) ?? Promise.resolve())
			: undefined,
	};
	return { provider: wrapped, stats };
}

describe("options", () => {
	it("needs a provider", () => {
		expect(() => new KeyvObjectStorage(undefined as never)).toThrow(TypeError);
		expect(() => new KeyvObjectStorage({} as never)).toThrow(TypeError);
	});

	it("rejects a separator that is empty or holds a dot segment", () => {
		for (const namespaceSeparator of ["", ".", "/./", "/..", "a/../b"]) {
			expect(() => new KeyvObjectStorage({ provider: provider(), namespaceSeparator })).toThrow(
				TypeError,
			);
		}
	});

	it("rejects a concurrency or list page size that is not a positive integer", () => {
		for (const value of [0, -1, 1.5, Number.NaN]) {
			expect(() => new KeyvObjectStorage({ provider: provider(), concurrency: value })).toThrow(
				TypeError,
			);
			expect(() => new KeyvObjectStorage({ provider: provider(), listPageSize: value })).toThrow(
				TypeError,
			);
		}
	});

	it("exposes the options as properties", () => {
		const p = provider();
		const adapter = new KeyvObjectStorage({
			provider: p,
			namespace: "ns",
			namespaceSeparator: "/",
			keyPrefix: "cache/",
			concurrency: 3,
		});
		expect(adapter.provider).toBe(p);
		expect(adapter.namespace).toBe("ns");
		expect(adapter.namespaceSeparator).toBe("/");
		expect(adapter.keyPrefix).toBe("cache/");
		expect(adapter.concurrency).toBe(3);
		adapter.namespace = "";
		expect(adapter.namespace).toBeUndefined();
	});
});

describe("object layout", () => {
	it("writes the key prefix, the namespace, the escaped key, and the expiry metadata", async () => {
		const keyPrefix = `${uniqueName("layout")}/`;
		const adapter = new KeyvObjectStorage({ provider: provider(), keyPrefix, namespace: "a%b" });
		const expires = Date.now() + 60_000;
		await adapter.set("../k", "value", expires);

		const objectKey = `${keyPrefix}a%25b::%2E%2E/k`;
		expect(adapter.formatKey("../k")).toBe(objectKey);
		const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: objectKey }));
		expect(await response.Body?.transformToString()).toBe("value");
		expect(response.Metadata).toEqual({ keyvexpires: String(expires) });
		// The emulator removes the space after the semicolon.
		expect(response.ContentType).toMatch(/^text\/plain; ?charset=utf-8$/);
	});

	it("stores values that are not strings when serialization is off", async () => {
		const adapter = new KeyvObjectStorage({ provider: provider(), namespace: uniqueName("raw") });
		const value = { value: { big: 1n, list: [1, "two"] }, expires: undefined };
		await adapter.set("object", value);
		await adapter.set("undefined", undefined);
		expect(await adapter.get("object")).toEqual(value);
		expect(await adapter.get("undefined")).toBeUndefined();
		expect(await adapter.has("undefined")).toBe(true);
	});

	it("emits an error and gives false for a value it cannot store", async () => {
		const adapter = new KeyvObjectStorage({ provider: provider() });
		const errors: unknown[] = [];
		adapter.on("error", (error) => errors.push(error));
		const circular: Record<string, unknown> = {};
		circular.self = circular;
		expect(await adapter.set("circular", circular)).toBe(false);
		expect(await adapter.set("function", () => 1)).toBe(false);
		expect(errors).toHaveLength(2);
		expect(errors[0]).toBeInstanceOf(TypeError);
	});
});

describe("expiry", () => {
	it("get deletes an expired object", async () => {
		const adapter = new KeyvObjectStorage({ provider: provider() });
		const key = uniqueName("expiring");
		await adapter.set(key, "value", Date.now() + 100);
		await delay(200);
		expect(await adapter.get(key)).toBeUndefined();
		await expect(
			client.send(new HeadObjectCommand({ Bucket: bucket, Key: adapter.formatKey(key) })),
		).rejects.toMatchObject({ name: "NotFound" });
	});

	it("set with an elapsed deadline removes the old value", async () => {
		const adapter = new KeyvObjectStorage({ provider: provider() });
		const key = uniqueName("elapsed");
		await adapter.set(key, "old");
		expect(await adapter.set(key, "new", Date.now() - 1)).toBe(true);
		expect(await adapter.provider.head(adapter.formatKey(key))).toBeUndefined();
	});

	it("deleteMany gives false for an expired key and deletes it", async () => {
		const adapter = new KeyvObjectStorage({ provider: provider() });
		const live = uniqueName("live");
		const expired = uniqueName("expired");
		await adapter.set(live, "value");
		await adapter.set(expired, "value", Date.now() + 100);
		await delay(200);
		expect(await adapter.deleteMany([live, expired, uniqueName("missing"), live])).toEqual([
			true,
			false,
			false,
			false,
		]);
		expect(await adapter.provider.head(adapter.formatKey(expired))).toBeUndefined();
	});

	it("iterator skips and deletes expired entries", async () => {
		const adapter = new KeyvObjectStorage({ provider: provider(), namespace: uniqueName("iter") });
		await adapter.set("live", "value");
		await adapter.set("expired", "value", Date.now() + 100);
		await delay(200);
		const entries: unknown[] = [];
		for await (const entry of adapter.iterator()) {
			entries.push(entry);
		}

		expect(entries).toEqual([["live", "value"]]);
		expect(await adapter.provider.head(adapter.formatKey("expired"))).toBeUndefined();
	});
});

describe("batch methods", () => {
	it("never run more than `concurrency` calls at the same time", async () => {
		const { provider: counted, stats } = countingProvider(provider());
		const adapter = new KeyvObjectStorage({
			provider: counted,
			namespace: uniqueName("concurrency"),
			concurrency: 3,
		});
		const keys = Array.from({ length: 12 }, (_value, index) => `key-${index}`);
		expect(await adapter.setMany(keys.map((key) => ({ key, value: key })))).toEqual(
			keys.map(() => true),
		);
		expect(await adapter.getMany(keys)).toEqual(keys);
		expect(await adapter.hasMany(keys)).toEqual(keys.map(() => true));
		expect(stats.peak).toBe(3);
	});

	it("deleteMany uses one batch call when the provider has one", async () => {
		const { provider: counted, stats } = countingProvider(provider());
		const adapter = new KeyvObjectStorage({ provider: counted, namespace: uniqueName("batch") });
		await adapter.setMany([
			{ key: "a", value: "1" },
			{ key: "b", value: "2" },
		]);
		expect(await adapter.deleteMany(["a", "b", "c"])).toEqual([true, true, false]);
		expect(stats.calls.deleteMany).toBe(1);
		expect(stats.calls.delete).toBeUndefined();
	});

	it("deleteMany and clear delete one by one when batch delete is off", async () => {
		const p = provider({ batchDelete: false });
		expect(p.deleteMany).toBeUndefined();
		const adapter = new KeyvObjectStorage({ provider: p, namespace: uniqueName("single") });
		await adapter.setMany([
			{ key: "a", value: "1" },
			{ key: "b", value: "2" },
			{ key: "c", value: "3" },
		]);
		expect(await adapter.deleteMany(["a", "x"])).toEqual([true, false]);
		expect(await adapter.deleteMany(["b", "b"])).toEqual([true, false]);
		await adapter.clear();
		expect(await adapter.getMany(["b", "c"])).toEqual([undefined, undefined]);
	});
});

describe("clear and iterator scope", () => {
	it("clear deletes only the objects under the key prefix and namespace, page by page", async () => {
		const keyPrefix = `${uniqueName("scope")}/`;
		const target = new KeyvObjectStorage({
			provider: provider(),
			keyPrefix,
			namespace: "one",
			listPageSize: 2,
		});
		const sibling = new KeyvObjectStorage({ provider: provider(), keyPrefix, namespace: "two" });
		const outside = new KeyvObjectStorage({ provider: provider(), namespace: "one" });
		const key = faker.string.alphanumeric(10);
		await target.setMany(["a", "b", "c", "d", "e"].map((name) => ({ key: name, value: name })));
		await sibling.set(key, "sibling");
		await outside.set(key, "outside");

		const listed: unknown[] = [];
		for await (const [name] of target.iterator()) {
			listed.push(name);
		}

		expect(listed.sort()).toEqual(["a", "b", "c", "d", "e"]);
		await target.clear();
		expect(await target.getMany(["a", "e"])).toEqual([undefined, undefined]);
		expect(await sibling.get(key)).toBe("sibling");
		expect(await outside.get(key)).toBe("outside");
	});
});

describe("errors", () => {
	const missingBucketAdapter = () => {
		const adapter = new KeyvObjectStorage({
			provider: new S3Provider({ client, bucket: uniqueName("missing-bucket") }),
		});
		const errors: unknown[] = [];
		adapter.on("error", (error) => errors.push(error));
		return { adapter, errors };
	};

	it("emits the error of a missing bucket and gives the fallback values", async () => {
		const { adapter, errors } = missingBucketAdapter();
		expect(await adapter.get("key")).toBeUndefined();
		expect(await adapter.set("key", "value")).toBe(false);
		expect(await adapter.setMany([{ key: "key", value: "value" }])).toEqual([false]);
		await adapter.clear();
		expect(errors.length).toBe(4);
		expect(errors[0]).toMatchObject({ name: "NoSuchBucket" });
	});

	it("emits errors from delete, has, and deleteMany", async () => {
		const failing: ObjectStorageProvider = {
			name: "failing",
			get: async () => {
				throw new Error("get failed");
			},
			head: async () => {
				throw new Error("head failed");
			},
			put: async () => {
				throw new Error("put failed");
			},
			delete: async () => {
				throw new Error("delete failed");
			},
			list: async () => {
				throw new Error("list failed");
			},
			deleteMany: async () => {
				throw new Error("deleteMany failed");
			},
		};
		const adapter = new KeyvObjectStorage({ provider: failing });
		const errors: Error[] = [];
		adapter.on("error", (error) => errors.push(error));
		expect(await adapter.has("key")).toBe(false);
		expect(await adapter.delete("key")).toBe(false);
		expect(await adapter.deleteMany(["a", "b"])).toEqual([false, false]);
		expect(errors.map((error) => error.message)).toEqual([
			"head failed",
			"head failed",
			"head failed",
			"head failed",
		]);
		await expect(adapter.iterator().next()).rejects.toThrow("list failed");
	});

	it("emits the error of a failed batch delete and gives false for each key", async () => {
		const inner = provider();
		const adapter = new KeyvObjectStorage({
			provider: {
				...inner,
				name: inner.name,
				get: (key) => inner.get(key),
				head: (key) => inner.head(key),
				put: (key, body, options) => inner.put(key, body, options),
				delete: (key, options) => inner.delete(key, options),
				list: (options) => inner.list(options),
				deleteMany: async () => {
					throw new Error("batch failed");
				},
			},
			namespace: uniqueName("batch-error"),
		});
		const errors: Error[] = [];
		adapter.on("error", (error) => errors.push(error));
		await adapter.set("a", "1");
		expect(await adapter.deleteMany(["a"])).toEqual([false]);
		expect(errors.map((error) => error.message)).toEqual(["batch failed"]);
	});

	it("still gives a miss when the delete of an expired object fails", async () => {
		const inner = provider();
		const adapter = new KeyvObjectStorage({
			provider: {
				name: inner.name,
				get: (key) => inner.get(key),
				head: (key) => inner.head(key),
				put: (key, body, options) => inner.put(key, body, options),
				delete: async () => {
					throw new Error("delete failed");
				},
				list: (options) => inner.list(options),
			},
		});
		const errors: Error[] = [];
		adapter.on("error", (error) => errors.push(error));
		const key = uniqueName("expired");
		await adapter.set(key, "value", Date.now() + 50);
		await delay(100);
		expect(await adapter.get(key)).toBeUndefined();
		expect(await adapter.has(key)).toBe(false);
		expect(errors.map((error) => error.message)).toEqual(["delete failed", "delete failed"]);
	});
});

describe("clear after a failed delete", () => {
	it("starts no more deletes after one fails", async () => {
		const inner = provider({ batchDelete: false });
		const namespace = uniqueName("stop");
		const setup = new KeyvObjectStorage({ provider: inner, namespace });
		await setup.setMany(
			Array.from({ length: 8 }, (_value, index) => ({ key: `k${index}`, value: "x" })),
		);

		let deletes = 0;
		const adapter = new KeyvObjectStorage({
			provider: {
				name: inner.name,
				get: (key) => inner.get(key),
				head: (key) => inner.head(key),
				put: (key, body, options) => inner.put(key, body, options),
				list: (options) => inner.list(options),
				delete: async (key, options) => {
					deletes++;
					if (deletes === 1) {
						throw new Error("delete failed");
					}

					await delay(20);
					return inner.delete(key, options);
				},
			},
			namespace,
			concurrency: 2,
		});
		const errors: Error[] = [];
		adapter.on("error", (error) => errors.push(error));
		await adapter.clear();
		await delay(200);
		expect(errors.map((error) => error.message)).toEqual(["delete failed"]);
		// The second worker finishes its current delete and then stops.
		expect(deletes).toBeLessThanOrEqual(2);
	});
});

describe("createKeyv", () => {
	it("creates a Keyv instance with a namespace", async () => {
		const namespace = uniqueName("keyv");
		const keyv = createKeyv({ provider: provider(), namespace });
		expect(keyv.namespace).toBe(namespace);
		expect((keyv.store as KeyvObjectStorage).namespace).toBe(namespace);
		await keyv.set("key", { value: 1 });
		expect(await keyv.get("key")).toEqual({ value: 1 });
	});

	it("creates a Keyv instance without a namespace", () => {
		const keyv = createKeyv({ provider: provider() });
		expect(keyv.namespace).toBeUndefined();
		expect((keyv.store as KeyvObjectStorage).namespace).toBeUndefined();
	});

	it("disconnect does not close the client", async () => {
		const adapter = new KeyvObjectStorage({ provider: provider() });
		await adapter.disconnect();
		expect(await adapter.set(uniqueName("after"), "value")).toBe(true);
	});
});
