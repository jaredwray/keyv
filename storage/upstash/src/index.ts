import { Redis } from "@upstash/redis";
import { Hookified } from "hookified";
import {
	Keyv,
	type KeyvStorageAdapter,
	type KeyvStorageCapability,
	type KeyvStorageEntry,
	type KeyvStorageGetResult,
	keyvStorageCapability,
} from "keyv";

/**
 * Configuration for {@link KeyvUpstash}. Give `url` and `token` of an Upstash Redis database, or
 * leave them out to read `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` from the environment.
 */
export type KeyvUpstashOptions = {
	/** The REST URL of the Upstash Redis database. */
	url?: string;
	/** The REST token of the Upstash Redis database. */
	token?: string;
	/** Key prefix used to isolate entries belonging to this instance. */
	namespace?: string;
	/** Separator placed between the namespace and key. Defaults to `"::"`. */
	namespaceSeparator?: string;
	/**
	 * The `SCAN` count that `clear()` and `iterator()` use. Each `SCAN` call examines about this
	 * number of keys in the whole database. Defaults to `1000`.
	 */
	clearBatchSize?: number;
};

/**
 * Options for {@link KeyvUpstash} when you give your own `@upstash/redis` client, for example one
 * from `@upstash/redis/cloudflare` or `@upstash/redis/fastly`.
 */
export type KeyvUpstashClientOptions = Pick<
	KeyvUpstashOptions,
	"namespace" | "namespaceSeparator" | "clearBatchSize"
>;

/** The client methods that {@link isRedis} checks for. */
const redisMethods = ["pipeline", "multi", "get", "set", "mget", "scan"] as const;

/** The most keys that `iterator()` reads with one `MGET`, so that one response stays small. */
const maxKeysPerMget = 100;

/**
 * Detects an `@upstash/redis` client. It checks the shape instead of `instanceof`, so it also
 * accepts a client from a different copy of the package.
 * @param value - The value to test.
 * @returns `true` if the value is an `@upstash/redis` client.
 */
function isRedis(value: unknown): value is Redis {
	if (typeof value !== "object" || value === null) {
		return false;
	}

	const candidate = value as Record<string, unknown>;
	return redisMethods.every((method) => typeof candidate[method] === "function");
}

/**
 * Makes sure that a client returns the stored strings as-is. A client with automatic
 * deserialization parses JSON values, and parses `SCAN` keys such as `"123"` into numbers.
 * @param client - The client to check.
 * @returns The client.
 * @throws If the client does not have `automaticDeserialization: false`.
 */
function checkClient(client: Redis): Redis {
	const { opts } = client as unknown as { opts?: { automaticDeserialization?: boolean } };
	if (opts?.automaticDeserialization !== false) {
		throw new Error(
			"KeyvUpstash needs an @upstash/redis client created with `automaticDeserialization: false`.",
		);
	}

	return client;
}

/**
 * Turns an absolute `expires` time into the `SET` expiry option. A value that is not a finite
 * number means no expiry. The time is rounded up to a whole millisecond, and a time at or below
 * zero becomes `1`, a time in the past, so Redis expires the key at once instead of rejecting
 * the command.
 * @param expires - Absolute expiry as Unix ms since epoch.
 * @returns The `{ pxat }` option, or `undefined` for no expiry.
 */
function toExpiry(expires: number | undefined): { pxat: number } | undefined {
	if (typeof expires !== "number" || !Number.isFinite(expires)) {
		return undefined;
	}

	return { pxat: Math.max(1, Math.ceil(expires)) };
}

/**
 * Makes sure that a value is a string before it is stored. Keyv gives strings when its
 * serialization is on. Without serialization, Keyv gives objects, which it cannot read back
 * from a string.
 * @param value - The value to store.
 * @returns The value.
 * @throws If the value is not a string.
 */
function toStoredValue(value: unknown): string {
	if (typeof value !== "string") {
		throw new TypeError("KeyvUpstash stores only strings. Keep Keyv serialization on.");
	}

	return value;
}

/**
 * Throws a client error again, without keys or values in it. On an HTTP error, `@upstash/redis`
 * adds `, command was: <request JSON>` to the message. For a response that is not valid JSON, it
 * adds the response text. Keys and stored values must not go to `error` listeners or logs.
 * @param error - The error from the client.
 * @throws The same error without the command, or a new error for a response that is not valid JSON.
 */
function throwWithoutData(error: unknown): never {
	if (error instanceof Error) {
		// The `cause` of this error also quotes the response, so do not keep it.
		if (error.name === "UpstashJSONParseError") {
			throw new Error("Upstash returned a response that is not valid JSON.");
		}

		const index = error.message.indexOf(", command was: ");
		if (index !== -1) {
			const message = error.message.slice(0, index);
			// The stack contains a copy of the message.
			error.stack = error.stack?.replace(error.message, () => message);
			error.message = message;
		}
	}

	throw error;
}

/**
 * A Keyv storage adapter for [Upstash Redis](https://upstash.com/docs/redis/overall/getstarted).
 * It uses `@upstash/redis`, which sends each command over HTTP, so it works in serverless and edge
 * runtimes that cannot keep a TCP connection open.
 */
export class KeyvUpstash extends Hookified implements KeyvStorageAdapter {
	private _client: Redis;
	private _namespace?: string;
	private _namespaceSeparator = "::";
	private _clearBatchSize = 1000;

	/**
	 * Creates a new KeyvUpstash adapter.
	 * @param clientOrOptions - A {@link KeyvUpstashOptions} object, or an `@upstash/redis` client.
	 * Create the client with `automaticDeserialization: false`, so it returns the stored strings
	 * as-is.
	 * @param options - The namespace and batch options. Use them with a client; with an options
	 * object they override its values.
	 * @throws If the client does not have `automaticDeserialization: false`.
	 */
	constructor(clientOrOptions?: KeyvUpstashOptions | Redis, options?: KeyvUpstashClientOptions) {
		super({ throwOnEmptyListeners: false });

		let settings: KeyvUpstashClientOptions;
		if (isRedis(clientOrOptions)) {
			this._client = checkClient(clientOrOptions);
			settings = { ...options };
		} else {
			const { url, token } = clientOrOptions ?? {};
			this._client =
				url || token
					? new Redis({ url, token, automaticDeserialization: false })
					: Redis.fromEnv({ automaticDeserialization: false });
			settings = { ...clientOrOptions, ...options };
		}

		const { namespace, namespaceSeparator, clearBatchSize } = settings;
		this._namespace = namespace;
		if (namespaceSeparator !== undefined) {
			this._namespaceSeparator = namespaceSeparator;
		}

		if (clearBatchSize !== undefined && clearBatchSize > 0) {
			this._clearBatchSize = clearBatchSize;
		}
	}

	/** Declares the v6 absolute-`expires` storage contract via `capabilities.expires`. */
	public get capabilities(): KeyvStorageCapability {
		return keyvStorageCapability(this);
	}

	/**
	 * Gets the `@upstash/redis` client.
	 * @returns The client in use.
	 */
	public get client(): Redis {
		return this._client;
	}

	/**
	 * Sets the `@upstash/redis` client.
	 * @param value - The client to use.
	 */
	public set client(value: Redis) {
		this._client = checkClient(value);
	}

	/**
	 * Gets the namespace used to prefix keys.
	 * @returns The namespace, or `undefined` if none is set.
	 */
	public get namespace(): string | undefined {
		return this._namespace;
	}

	/**
	 * Sets the namespace used to prefix keys.
	 * @param value - The namespace to use, or `undefined` to remove it.
	 */
	public set namespace(value: string | undefined) {
		this._namespace = value;
	}

	/**
	 * Gets the separator placed between the namespace and key.
	 * @returns The namespace/key separator.
	 */
	public get namespaceSeparator(): string {
		return this._namespaceSeparator;
	}

	/**
	 * Sets the separator placed between the namespace and key.
	 * @param value - The separator to use.
	 */
	public set namespaceSeparator(value: string) {
		this._namespaceSeparator = value;
	}

	/**
	 * Gets the `SCAN` count that `clear()` and `iterator()` use.
	 * @returns The batch size.
	 */
	public get clearBatchSize(): number {
		return this._clearBatchSize;
	}

	/**
	 * Sets the `SCAN` count that `clear()` and `iterator()` use.
	 * @param value - A number above zero. For other values the adapter emits `error` and keeps
	 * the current batch size.
	 */
	public set clearBatchSize(value: number) {
		if (value > 0) {
			this._clearBatchSize = value;
		} else {
			this.emit("error", "clearBatchSize must be greater than 0");
		}
	}

	/**
	 * Gets a value.
	 * @param key - The key to get.
	 * @returns The stored value, or `undefined` if the key does not exist.
	 */
	public async get<Value>(key: string): Promise<KeyvStorageGetResult<Value>> {
		const value = await this._client.get<Value>(this.formatKey(key)).catch(throwWithoutData);
		return (value ?? undefined) as KeyvStorageGetResult<Value>;
	}

	/**
	 * Gets values with one `MGET` command.
	 * @param keys - The keys to get.
	 * @returns The values in key order, with `undefined` for each missing key.
	 */
	public async getMany<Value>(
		keys: string[],
	): Promise<Array<KeyvStorageGetResult<Value | undefined>>> {
		if (keys.length === 0) {
			return [];
		}

		const values = await this._client
			.mget<Value[]>(keys.map((key) => this.formatKey(key)))
			.catch(throwWithoutData);
		return values.map((value) => (value ?? undefined) as KeyvStorageGetResult<Value | undefined>);
	}

	/**
	 * Stores a value. An `expires` time sets the key to expire at that time with `PXAT` (see
	 * {@link toExpiry} for how it is checked and rounded).
	 * @param key - The key to store.
	 * @param value - The value to store (a serialized string when used through Keyv).
	 * @param expires - Absolute expiry as Unix ms since epoch, or `undefined` for no expiry.
	 * @returns `true` when the value is stored.
	 */
	public async set(key: string, value: unknown, expires?: number): Promise<boolean> {
		const expiry = toExpiry(expires);
		const request = expiry
			? this._client.set(this.formatKey(key), toStoredValue(value), expiry)
			: this._client.set(this.formatKey(key), toStoredValue(value));
		return (await request.catch(throwWithoutData)) === "OK";
	}

	/**
	 * Stores values with one pipeline request.
	 * @param entries - The `{ key, value, expires? }` entries to store.
	 * @returns One boolean for each entry, `true` when the entry is stored.
	 */
	public async setMany<Value>(entries: KeyvStorageEntry<Value>[]): Promise<boolean[]> {
		if (entries.length === 0) {
			return [];
		}

		const pipeline = this._client.pipeline();
		for (const { key, value, expires } of entries) {
			const expiry = toExpiry(expires);
			if (expiry) {
				pipeline.set(this.formatKey(key), toStoredValue(value), expiry);
			} else {
				pipeline.set(this.formatKey(key), toStoredValue(value));
			}
		}

		const results = await pipeline.exec().catch(throwWithoutData);
		return results.map((result) => result === "OK");
	}

	/**
	 * Deletes a key.
	 * @param key - The key to delete.
	 * @returns `true` if the key existed and was deleted, `false` otherwise.
	 */
	public async delete(key: string): Promise<boolean> {
		const [deleted] = await this.deleteKeys([key]);
		return deleted;
	}

	/**
	 * Deletes keys with one transaction.
	 * @param keys - The keys to delete.
	 * @returns One boolean for each key, `true` if the key existed and was deleted.
	 */
	public async deleteMany(keys: string[]): Promise<boolean[]> {
		if (keys.length === 0) {
			return [];
		}

		return this.deleteKeys(keys);
	}

	/**
	 * Checks if a key exists.
	 * @param key - The key to check.
	 * @returns `true` if the key exists, `false` otherwise.
	 */
	public async has(key: string): Promise<boolean> {
		return (await this._client.exists(this.formatKey(key)).catch(throwWithoutData)) > 0;
	}

	/**
	 * Checks if keys exist with one pipeline request.
	 * @param keys - The keys to check.
	 * @returns One boolean for each key, `true` if the key exists.
	 */
	public async hasMany(keys: string[]): Promise<boolean[]> {
		if (keys.length === 0) {
			return [];
		}

		const pipeline = this._client.pipeline();
		for (const key of keys) {
			pipeline.exists(this.formatKey(key));
		}

		const results = await pipeline.exec<number[]>().catch(throwWithoutData);
		return results.map((result) => result > 0);
	}

	/**
	 * Deletes the keys in the current namespace. It finds them with `SCAN` and a pattern that
	 * matches the namespace literally (see {@link getKeyPattern}), and deletes each page of keys
	 * before it gets the next page. With no namespace, it deletes the keys that do not contain the
	 * separator.
	 * @returns A promise that resolves when the keys are deleted.
	 */
	public async clear(): Promise<void> {
		let cursor = "0";
		do {
			const [next, keys] = await this._client
				.scan(cursor, {
					match: this.getKeyPattern(),
					count: this._clearBatchSize,
					type: "string",
				})
				.catch(throwWithoutData);
			cursor = next;
			const owned = this.filterScannedKeys(keys);
			if (owned.length > 0) {
				await this._client.del(...owned).catch(throwWithoutData);
			}
		} while (cursor !== "0");
	}

	/**
	 * Iterates over the entries in the current namespace with `SCAN`, and gets the values of each
	 * page of keys with `MGET`, at most {@link maxKeysPerMget} keys at a time. The namespace prefix
	 * is removed from the yielded keys.
	 * @yields `[key, value]` pairs.
	 */
	public async *iterator<Value>(): AsyncGenerator<[string, Value | undefined], void, unknown> {
		let cursor = "0";
		do {
			const [next, keys] = await this._client
				.scan(cursor, {
					match: this.getKeyPattern(),
					count: this._clearBatchSize,
					type: "string",
				})
				.catch(throwWithoutData);
			cursor = next;
			const owned = this.filterScannedKeys(keys);
			for (let start = 0; start < owned.length; start += maxKeysPerMget) {
				const batch = owned.slice(start, start + maxKeysPerMget);
				const values = await this._client.mget<Array<Value | null>>(batch).catch(throwWithoutData);
				for (const [index, key] of batch.entries()) {
					const value = values[index];
					// A key that expired or was deleted between SCAN and MGET has a null value.
					if (value === null || value === undefined) {
						continue;
					}

					yield [this.removeKeyPrefix(key), value];
				}
			}
		} while (cursor !== "0");
	}

	/**
	 * Does nothing. `@upstash/redis` sends each command as an HTTP request and keeps no connection.
	 * @returns A promise that resolves immediately.
	 */
	public async disconnect(): Promise<void> {}

	/**
	 * Adds the namespace and separator to the start of a key.
	 * @param key - The key to format.
	 * @returns `namespace::key` when a namespace is set, otherwise the key.
	 */
	public formatKey(key: string): string {
		return this._namespace ? `${this._namespace}${this._namespaceSeparator}${key}` : key;
	}

	/**
	 * Deletes keys in one `MULTI` transaction, with an `EXISTS` before each `DEL`.
	 * @param keys - The keys to delete.
	 * @returns One boolean for each key, `true` if the key existed and was deleted.
	 */
	private async deleteKeys(keys: string[]): Promise<boolean[]> {
		// Upstash can count an expired key that nothing read since as deleted in the DEL reply.
		// EXISTS treats that key as gone, so its reply gives the result.
		const transaction = this._client.multi();
		for (const key of keys) {
			transaction.exists(this.formatKey(key));
			transaction.del(this.formatKey(key));
		}

		const results = await transaction.exec<number[]>().catch(throwWithoutData);
		return keys.map((_key, index) => results[index * 2] > 0);
	}

	/**
	 * Removes the namespace and separator from the start of a key.
	 * @param key - The stored key.
	 * @returns The key without the namespace prefix.
	 */
	private removeKeyPrefix(key: string): string {
		return this._namespace
			? key.slice(`${this._namespace}${this._namespaceSeparator}`.length)
			: key;
	}

	/**
	 * Builds the `SCAN MATCH` pattern for the keys in the current namespace. The glob
	 * metacharacters (`*`, `?`, `[`, `]`, `\`) in the namespace and separator are escaped, so the
	 * pattern matches them literally. Without the escape, `clear()` on namespace `tenant*` also
	 * deletes the keys of namespace `tenant-prod`.
	 * @returns The pattern, e.g. `"my-namespace::*"`, or `"*"` with no namespace.
	 */
	private getKeyPattern(): string {
		if (!this._namespace) {
			return "*";
		}

		const prefix = `${this._namespace}${this._namespaceSeparator}`;
		return `${prefix.replace(/[*?[\]\\]/g, "\\$&")}*`;
	}

	/**
	 * Keeps the `SCAN` results that belong to this adapter. With a namespace, these are the keys
	 * that start with the namespace prefix. With no namespace, these are the keys that do not
	 * contain the separator, or all keys when the separator is empty.
	 * @param keys - The keys that `SCAN` returned.
	 * @returns The keys that `clear()` and `iterator()` can use.
	 */
	private filterScannedKeys(keys: string[]): string[] {
		if (this._namespace) {
			const prefix = `${this._namespace}${this._namespaceSeparator}`;
			return keys.filter((key) => key.startsWith(prefix));
		}

		if (this._namespaceSeparator === "") {
			return keys;
		}

		return keys.filter((key) => !key.includes(this._namespaceSeparator));
	}
}

export default KeyvUpstash;

/**
 * Creates a Keyv instance with the Upstash Redis adapter.
 * @param clientOrOptions - {@link KeyvUpstashOptions} or an `@upstash/redis` client.
 * @param options - The namespace and batch options, for use with a client.
 * @returns A Keyv instance that uses the Upstash Redis adapter.
 */
export function createKeyv(
	clientOrOptions?: KeyvUpstashOptions | Redis,
	options?: KeyvUpstashClientOptions,
): Keyv {
	const adapter = new KeyvUpstash(clientOrOptions, options);
	return new Keyv({ store: adapter, namespace: adapter.namespace });
}

export { Keyv } from "keyv";
