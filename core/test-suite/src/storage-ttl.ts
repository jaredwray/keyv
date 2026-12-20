import { faker } from "@faker-js/faker";
import { delay } from "./helper.js";
import type { StorageFn, StorageTestOptions, TestFunction } from "./types.js";

/** The test context that a {@link TestFunction} gives to each test. */
type TestContext = Parameters<Parameters<TestFunction>[1]>[0];

/**
 * Registers expiry tests directly on the storage adapter: set with an absolute
 * `expires`, has and delete after expiry, and, unless `options.batch` is `false`,
 * setMany and deleteMany. Skipped if `options.ttl` is `false`. Set
 * `options.ttlGranularity` to "seconds" for backends that only support second-level
 * expiry (e.g. etcd leases, DynamoDB TTL) so second-scale deadlines are used.
 * @param test - The test registration function (e.g. vitest `it`)
 * @param store - Factory that returns a fresh {@link KeyvStorageAdapter} instance
 * @param options - Test configuration (missingValue, ttlGranularity, toggle flags)
 */
const storageTtlTests = (test: TestFunction, store: StorageFn, options?: StorageTestOptions) => {
	/* v8 ignore next 3 -- @preserve */
	if (options?.ttl === false) {
		return;
	}

	const missingValue = options?.missingValue;
	const seconds = options?.ttlGranularity === "seconds";
	// Deadline is captured before the write, so keep `ttl` well above one warm write+read.
	// Keep the ms path sub-second (expiryDelay < 1000ms) so second-only backends still fail it.
	const ttl = seconds ? 1000 : 300;
	const expiryDelay = seconds ? 3000 : 600;
	// The storage contract takes an absolute expiry (ms since epoch), not a relative ttl.
	const expiresIn = (ms: number) => Date.now() + ms;

	// Warm the connection before the deadline so cold-connect latency isn't charged to `ttl`.
	const warmStore = async (): Promise<ReturnType<StorageFn>> => {
		const s = store();
		await s.get(faker.string.alphanumeric(10));
		return s;
	};

	// A slow write or read can end after the deadline, and the entry can then be gone. Check the
	// value only when the read ended before the deadline, so that a slow run does not fail.
	const expectBeforeDeadline = async (
		t: TestContext,
		s: ReturnType<StorageFn>,
		key: string,
		expected: unknown,
		expires: number,
	): Promise<void> => {
		const value = await s.get(key);
		/* v8 ignore next 3 -- @preserve only a slow run ends the read after the deadline */
		if (Date.now() >= expires) {
			return;
		}

		t.expect(value).toBe(expected);
	};

	test("set(key, value, expires) expires after the deadline", async (t) => {
		const s = await warmStore();
		const key = faker.string.alphanumeric(10);
		const value = faker.lorem.word();
		const expires = expiresIn(ttl);
		await s.set(key, value, expires);
		await expectBeforeDeadline(t, s, key, value, expires);
		await delay(expiryDelay);
		t.expect(await s.get(key)).toBe(missingValue);
	});

	test("set(key, value, expires) with an already-elapsed deadline does not persist", async (t) => {
		const s = store();
		const key = faker.string.alphanumeric(10);
		// An absolute expiry already in the past can reach an adapter via setRaw or write
		// latency. The write must be accepted (not rejected, e.g. Redis `PX 0`) and the entry
		// must not survive as a live, never-expiring value.
		await s.set(key, faker.lorem.word(), expiresIn(-ttl));
		await delay(expiryDelay);
		t.expect(await s.get(key)).toBe(missingValue);
	});

	test("has(key) returns false for expired key", async (t) => {
		const s = store();
		const key = faker.string.alphanumeric(10);
		await s.set(key, faker.lorem.word(), expiresIn(ttl));
		await delay(expiryDelay);
		t.expect(await s.has(key)).toBe(false);
	});

	test("delete(key) returns false for expired key", async (t) => {
		const s = await warmStore();
		const key = faker.string.alphanumeric(10);
		await s.set(key, faker.lorem.word(), expiresIn(ttl));
		await delay(expiryDelay);
		t.expect(await s.delete(key)).toBe(false);
		t.expect(await s.get(key)).toBe(missingValue);
	});

	test("delete(key) returns true for key that has not expired yet", async (t) => {
		const s = store();
		const key = faker.string.alphanumeric(10);
		await s.set(key, faker.lorem.word(), expiresIn(60_000));
		t.expect(await s.delete(key)).toBe(true);
		t.expect(await s.get(key)).toBe(missingValue);
	});

	// The remaining tests call setMany or deleteMany, so they follow storageBatchTests.
	if (options?.batch === false) {
		return;
	}

	test("deleteMany returns false for expired keys", async (t) => {
		const s = await warmStore();
		const expiredKey = faker.string.alphanumeric(10);
		const liveKey = faker.string.alphanumeric(10);
		const missingKey = faker.string.alphanumeric(10);
		await s.set(expiredKey, faker.lorem.word(), expiresIn(ttl));
		await s.set(liveKey, faker.lorem.word());
		await delay(expiryDelay);
		t.expect(await s.deleteMany([expiredKey, liveKey, missingKey])).toEqual([false, true, false]);
		t.expect(await s.get(liveKey)).toBe(missingValue);
	});

	test("setMany with per-entry expires expires individual entries", async (t) => {
		const s = await warmStore();
		const key1 = faker.string.alphanumeric(10);
		const key2 = faker.string.alphanumeric(10);
		const val1 = faker.lorem.word();
		const val2 = faker.lorem.word();
		const expires = expiresIn(ttl);
		await s.setMany([
			{ key: key1, value: val1, expires },
			{ key: key2, value: val2 },
		]);
		await expectBeforeDeadline(t, s, key1, val1, expires);
		t.expect(await s.get(key2)).toBe(val2);
		await delay(expiryDelay);
		t.expect(await s.get(key1)).toBe(missingValue);
		t.expect(await s.get(key2)).toBe(val2);
	});
};

export { storageTtlTests };
