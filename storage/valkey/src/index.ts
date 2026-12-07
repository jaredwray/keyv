import calculateSlot from "cluster-key-slot";
import { Hookified } from "hookified";
import { type Cluster, Valkey } from "iovalkey";
import Keyv, {
	type KeyvAny,
	type KeyvStorageAdapter,
	type KeyvStorageCapability,
	type KeyvStorageEntry,
	type KeyvStorageGetResult,
	keyvStorageCapability,
} from "keyv";
import type { KeyvUriOptions, KeyvValkeyOptions } from "./types.js";

const CLEAR_BATCH_SIZE = 1000;

/**
 * Valkey storage adapter for Keyv. Supports both standalone and cluster modes
 * using iovalkey as the underlying client. Implements the {@link KeyvStorageAdapter}
 * interface with support for namespacing, TTL, batch operations, and async iteration.
 *
 * Client events (`error`, `connect`, `reconnecting`, `close`) are re-emitted on this
 * adapter via Hookified. `close` is surfaced as `disconnect` to match the Keyv event name.
 *
 * @example
 * ```typescript
 * const store = new KeyvValkey("redis://localhost:6379");
 * await store.set("greeting", "hello");
 * console.log(await store.get("greeting")); // "hello"
 * ```
 */
export class KeyvValkey extends Hookified implements KeyvStorageAdapter {
	/**
	 * The namespace used to prefix keys for multi-tenant separation.
	 * When set, all keys are scoped under this namespace to prevent collisions
	 * between different consumers sharing the same Valkey instance.
	 * @default undefined
	 */
	private _namespace?: string;

	/**
	 * Whether to use Redis/Valkey sets for tracking namespaced keys.
	 * When true, keys are tracked in a set for efficient `clear()` operations.
	 * When false, `clear()` uses cursor-based `SCAN` with the namespace pattern.
	 * @default false
	 */
	private _useSets = false;

	/**
	 * The separator between the namespace and the key in data keys, as in
	 * `namespace:<namespace>::<key>` or `sets:<namespace>::<key>`.
	 * @default "::"
	 */
	private _namespaceSeparator = "::";

	/**
	 * The underlying iovalkey Redis or Cluster client instance used for all
	 * storage operations. Typed as `KeyvAny` internally to avoid cascading type
	 * assertions from iovalkey's return types. The public `client` getter/setter
	 * exposes the proper `Redis | Cluster` type.
	 */
	private _client: KeyvAny;

	/**
	 * Tracks the client instance whose events have already been wired up so that
	 * repeated initialization does not attach duplicate listeners.
	 */
	private _eventsWiredClient: KeyvAny;

	/**
	 * Stable `error` listener so it can be removed when the client is replaced.
	 */
	private readonly _errorHandler = (error: Error) => this.emit("error", error);

	/**
	 * Stable `connect` listener so it can be removed when the client is replaced.
	 */
	private readonly _connectHandler = () => this.emit("connect", this._client);

	/**
	 * Stable `reconnecting` listener so it can be removed when the client is replaced.
	 */
	private readonly _reconnectingHandler = (...args: KeyvAny[]) => {
		this.emit("reconnecting", ...args);
	};

	/**
	 * Stable `close` listener, re-emitted as `disconnect` to match Keyv's event name.
	 */
	private readonly _closeHandler = () => this.emit("disconnect", this._client);

	/**
	 * Creates a new KeyvValkey adapter instance.
	 *
	 * Accepts a connection URI string, a pre-configured iovalkey Redis/Cluster instance,
	 * or a configuration object. When a URI string is provided, a new Redis connection is created.
	 * When an existing Redis/Cluster instance is passed, it is reused directly.
	 *
	 * @param {KeyvUriOptions} uri - Connection URI string (e.g. `"redis://localhost:6379"`),
	 *   a pre-configured iovalkey Redis/Cluster instance, or an options object.
	 * @param {KeyvValkeyOptions} [options] - Additional adapter options such as `useSets`, `namespace`,
	 *   and `namespaceSeparator`.
	 *   Merged with options derived from `uri` when `uri` is a string or plain options object.
	 */
	constructor(uri: KeyvUriOptions, options?: KeyvValkeyOptions) {
		super({ throwOnEmptyListeners: false });

		if (
			typeof uri !== "string" &&
			"options" in uri &&
			uri.options &&
			("family" in uri.options || uri.isCluster)
		) {
			this._client = uri;
		} else {
			options = {
				...(typeof uri === "string" ? { uri } : (uri as KeyvValkeyOptions)),
				...options,
			};
			this._client =
				options.uri === undefined ? new Valkey(options) : new Valkey(options.uri, options);
		}

		if (options !== undefined && options.useSets !== undefined) {
			this._useSets = options.useSets;
		}

		if (options !== undefined && options.namespace !== undefined) {
			this._namespace = options.namespace;
		}

		if (options !== undefined && options.namespaceSeparator !== undefined) {
			this._namespaceSeparator = options.namespaceSeparator;
		}

		this.initClient();
	}

	/**
	 * Declares the v6 absolute-`expires` storage contract via `capabilities.expires`.
	 * @returns {KeyvStorageCapability} The adapter capability descriptor, including `expires: true`.
	 */
	public get capabilities(): KeyvStorageCapability {
		return keyvStorageCapability(this);
	}

	/**
	 * Gets the namespace for the adapter. When set, all keys are prefixed with
	 * this namespace to provide multi-tenant isolation within a shared Valkey instance.
	 * @returns {string | undefined} The current namespace, or `undefined` if no namespace is set.
	 * @default undefined
	 */
	public get namespace(): string | undefined {
		return this._namespace;
	}

	/**
	 * Sets the namespace for the adapter. Used for key prefixing and scoping
	 * operations like `clear()`, `iterator()`, and set-based key tracking.
	 * @param {string | undefined} value - The namespace string to use, or `undefined` to remove namespacing.
	 */
	public set namespace(value: string | undefined) {
		this._namespace = value;
	}

	/**
	 * Gets the separator between the namespace and the key in data keys.
	 * @returns {string} The namespace/key separator.
	 * @default "::"
	 */
	public get namespaceSeparator(): string {
		return this._namespaceSeparator;
	}

	/**
	 * Sets the separator between the namespace and the key in data keys.
	 * @param {string} value - The separator to place between the namespace and the key.
	 */
	public set namespaceSeparator(value: string) {
		this._namespaceSeparator = value;
	}

	/**
	 * Gets whether Valkey sets are used for key management. When enabled, keys are tracked
	 * in a Valkey set per namespace, allowing `clear()` to efficiently remove only the keys
	 * belonging to that namespace without scanning.
	 * @returns {boolean} `true` if set-based key tracking is enabled, `false` otherwise.
	 * @default false
	 */
	public get useSets(): boolean {
		return this._useSets;
	}

	/**
	 * Sets whether Valkey sets are used for key management.
	 * @param {boolean} value - `true` to enable set-based key tracking, `false` to use pattern scanning.
	 */
	public set useSets(value: boolean) {
		this._useSets = value;
	}

	/**
	 * Gets whether Redis sets are used for key management.
	 * @returns {boolean} `true` if set-based key tracking is enabled, `false` otherwise.
	 * @deprecated Use {@link useSets} instead.
	 */
	public get useRedisSets(): boolean {
		return this._useSets;
	}

	/**
	 * Sets whether Redis sets are used for key management.
	 * @param {boolean} value - `true` to enable set-based key tracking, `false` to use pattern scanning.
	 * @deprecated Use {@link useSets} instead.
	 */
	public set useRedisSets(value: boolean) {
		this._useSets = value;
	}

	/**
	 * Gets the underlying iovalkey Redis or Cluster client instance.
	 * Can be used to access the raw client for advanced operations not exposed by the adapter.
	 * @returns {Valkey | Cluster} The iovalkey Valkey or Cluster instance.
	 */
	public get client(): Valkey | Cluster {
		return this._client as Valkey | Cluster;
	}

	/**
	 * Replaces the underlying iovalkey Redis or Cluster client instance. This re-wires the
	 * event listeners so errors from the new client continue to be re-emitted on the adapter.
	 * @param {Valkey | Cluster} value - The new iovalkey Valkey or Cluster instance to use.
	 */
	public set client(value: Valkey | Cluster) {
		this._client = value;
		this.initClient();
	}

	/**
	 * Retrieves the value associated with a key from the Valkey store.
	 * The key is resolved through the namespace prefix before querying.
	 * @template Value - The type of the stored value.
	 * @param {string} key - The key to look up.
	 * @returns {Promise<KeyvStorageGetResult<Value>>} The stored data if found, or `undefined` if the key does not exist.
	 *   Never returns `null`.
	 */
	public async get<Value>(key: string): Promise<KeyvStorageGetResult<Value>> {
		key = this.getKeyName(key);

		const value = await this._client.get(key);
		return value ?? undefined;
	}

	/**
	 * Retrieves the values associated with multiple keys from the Valkey store in a single operation.
	 * In cluster mode, keys are grouped by hash slot to avoid CROSSSLOT errors and each group
	 * is fetched with a separate `MGET` command. In standalone mode, a single `MGET` is used.
	 * @template Value - The type of the stored values.
	 * @param {string[]} keys - An array of keys to look up.
	 * @returns {Promise<Array<KeyvStorageGetResult<Value | undefined>>>} An array of stored data in the same order as the input keys.
	 *   Each element is the stored value or `undefined` if the corresponding key does not exist. Never `null`.
	 */
	public async getMany<Value>(
		keys: string[],
	): Promise<Array<KeyvStorageGetResult<Value | undefined>>> {
		if (keys.length === 0) {
			return [];
		}

		const values = await this.fetchValues(keys.map((key) => this.getKeyName(key)));
		return values as Array<KeyvStorageGetResult<Value | undefined>>;
	}

	/**
	 * Stores a key-value pair in the Valkey store with an optional absolute expiry.
	 * If the value is `undefined`, the operation is skipped and returns `false`.
	 * When `useSets` is enabled, the key is also added to the namespace tracking set
	 * within an atomic transaction. In cluster mode, where the two sit in different hash slots,
	 * the key is added to the set before and after it is written instead.
	 * @param {string} key - The key under which to store the value.
	 * @param {KeyvAny} value - The value to store. If `undefined`, the operation is a no-op.
	 * @param {number} [expires] - Absolute expiry as Unix ms since epoch, or `undefined` for no expiry.
	 *   When provided, the key is set to expire at that timestamp via `PXAT`.
	 * @returns {Promise<boolean>} `true` if the value was stored, `false` if the value was
	 *   `undefined` or an error occurred while storing.
	 */
	public async set(key: string, value: KeyvAny, expires?: number): Promise<boolean> {
		if (value === undefined) {
			return false;
		}

		try {
			key = this.getKeyName(key);

			const set = async (redis: KeyvAny) => {
				if (typeof expires === "number") {
					await redis.set(key, value, "PXAT", expires);
				} else {
					await redis.set(key, value);
				}
			};

			if (this._useSets && this.isCluster()) {
				// The key and the namespace set sit in different hash slots, which a cluster can't
				// update in one transaction. clear() only removes tracked keys, so the key is tracked
				// before it is written, in case a later command fails, and again after, in case a
				// concurrent clear() or delete() untracked it in between.
				await this._client.sadd(this.getSetKey(), key);
				await set(this._client);
				await this._client.sadd(this.getSetKey(), key);
			} else if (this._useSets) {
				const trx = await this._client.multi();
				await set(trx);
				await trx.sadd(this.getSetKey(), key);
				await trx.exec();
			} else {
				await set(this._client);
			}

			return true;
			/* v8 ignore start -- @preserve */
		} catch (error) {
			this.emit("error", error);
			return false;
		}
		/* v8 ignore stop -- @preserve */
	}

	/**
	 * Stores multiple key-value pairs in the Valkey store in a single batched operation.
	 * Entries with `undefined` values are skipped. In cluster mode, entries are grouped by
	 * hash slot and each group is executed as a separate `MULTI/EXEC` transaction to avoid
	 * CROSSSLOT errors. When `useSets` is enabled, each key is also added to the namespace
	 * tracking set within the same transaction; in cluster mode, where the set sits in another
	 * hash slot, the keys are added to it before and after the writes instead.
	 * @template Value - The type of the stored values.
	 * @param {KeyvStorageEntry<Value>[]} entries - An array of `{ key, value, expires? }` entries where
	 *   `expires` is an optional absolute expiry as Unix ms since epoch.
	 * @returns {Promise<boolean[] | undefined>} An array of booleans in the same order as the
	 *   input entries. Each element is `true` if the corresponding entry was stored (entries with
	 *   `undefined` values are reported as `true`), or `false` if it failed.
	 */
	public async setMany<Value>(entries: KeyvStorageEntry<Value>[]): Promise<boolean[] | undefined> {
		if (entries.length === 0) {
			return entries.map(() => true);
		}

		const results = new Array<boolean>(entries.length).fill(false);

		const resolvedEntries: Array<{
			k: string;
			value: KeyvAny;
			expires?: number;
			originalIndex: number;
		}> = [];
		for (let i = 0; i < entries.length; i++) {
			const { key, value, expires } = entries[i];
			if (value === undefined) {
				results[i] = true;
				continue;
			}

			resolvedEntries.push({
				k: this.getKeyName(key),
				value,
				expires,
				originalIndex: i,
			});
		}

		if (resolvedEntries.length === 0) {
			return results;
		}

		const slotMap = new Map<number, typeof resolvedEntries>();
		if (this.isCluster()) {
			for (const entry of resolvedEntries) {
				const slot = calculateSlot(entry.k);
				const group = slotMap.get(slot) ?? [];
				group.push(entry);
				slotMap.set(slot, group);
			}
		} else {
			slotMap.set(0, resolvedEntries);
		}

		// A cluster can't update the namespace set in a transaction with keys from other hash
		// slots, so there the set is updated on its own, before and after the writes; see set().
		const trackInTransaction = this._useSets && !this.isCluster();
		const trackSeparately = this._useSets && !trackInTransaction;
		const trackedKeys = resolvedEntries.map((entry) => entry.k);

		try {
			if (trackSeparately) {
				await this._client.sadd(this.getSetKey(), trackedKeys);
			}

			await Promise.all(
				Array.from(slotMap.values(), async (group) => {
					const trx = this._client.multi();
					for (const { k, value, expires } of group) {
						if (typeof expires === "number") {
							trx.set(k, value, "PXAT", expires);
						} else {
							trx.set(k, value);
						}

						if (trackInTransaction) {
							trx.sadd(this.getSetKey(), k);
						}
					}

					const execResults = await trx.exec();
					/* v8 ignore next -- @preserve */
					if (execResults) {
						const step = trackInTransaction ? 2 : 1;
						for (let j = 0; j < group.length; j++) {
							const result = execResults[j * step];
							// ioredis exec returns [error, reply] tuples
							/* v8 ignore next -- @preserve */
							const success = Array.isArray(result)
								? result[0] === null && result[1] === "OK"
								: result === "OK";
							results[group[j].originalIndex] = success;
						}
					}
				}),
			);

			if (trackSeparately) {
				await this._client.sadd(this.getSetKey(), trackedKeys);
			}
		} catch (error) {
			this.emit("error", error);
		}

		return results;
	}

	/**
	 * Deletes a single key from the Valkey store. Uses `UNLINK` for non-blocking removal.
	 * When `useSets` is enabled, the key is also removed from the namespace tracking set
	 * within an atomic transaction. In cluster mode, where the two sit in different hash slots,
	 * the key is removed from the set between two `UNLINK`s instead.
	 * @param {string} key - The key to delete.
	 * @returns {Promise<boolean>} `true` if the key existed and was deleted, `false` if the key did not exist.
	 */
	public async delete(key: string): Promise<boolean> {
		key = this.getKeyName(key);
		let items = 0;
		const unlink = async (redis: KeyvAny) => redis.unlink(key);

		if (this._useSets && this.isCluster()) {
			// The key and the namespace set sit in different hash slots; see set(). The key is
			// untracked only once it is gone, and unlinked again after, in case a concurrent set()
			// wrote it in between.
			items = await unlink(this._client);
			await this._client.srem(this.getSetKey(), key);
			items += await unlink(this._client);
		} else if (this._useSets) {
			const trx = this._client.multi();
			await unlink(trx);
			await trx.srem(this.getSetKey(), key);
			const r = await trx.exec();
			items = r[0][1];
		} else {
			items = await unlink(this._client);
		}

		return items > 0;
	}

	/**
	 * Deletes multiple keys from the Valkey store. Each key is deleted individually so the
	 * operation is cluster-safe without CROSSSLOT errors. Each element in the returned array
	 * indicates whether that specific key was successfully deleted.
	 * @param {string[]} keys - An array of keys to delete.
	 * @returns {Promise<boolean[]>} An array of booleans in the same order as the input keys.
	 *   Each element is `true` if the corresponding key existed and was deleted, `false` otherwise.
	 */
	public async deleteMany(keys: string[]): Promise<boolean[]> {
		if (keys.length === 0) {
			return [];
		}

		return Promise.all(keys.map(async (key) => this.delete(key)));
	}

	/**
	 * Checks whether a key exists in the Valkey store.
	 * @param {string} key - The key to check for existence.
	 * @returns {Promise<boolean>} `true` if the key exists, `false` otherwise.
	 */
	public async has(key: string): Promise<boolean> {
		key = this.getKeyName(key);
		const value: number = await this._client.exists(key);
		return value !== 0;
	}

	/**
	 * Checks whether multiple keys exist in the Valkey store in a single batched operation.
	 * In cluster mode, keys are grouped by hash slot and each group is checked using
	 * a separate `MULTI/EXEC` transaction with `EXISTS` commands to avoid CROSSSLOT errors.
	 * @param {string[]} keys - An array of keys to check for existence.
	 * @returns {Promise<boolean[]>} An array of booleans in the same order as the input keys.
	 *   Each element is `true` if the corresponding key exists, `false` otherwise.
	 */
	public async hasMany(keys: string[]): Promise<boolean[]> {
		if (keys.length === 0) {
			return [];
		}

		const resolvedKeys = keys.map((key) => this.getKeyName(key));
		const resultMap = new Map<string, boolean>();
		const slotMap = this.getSlotMap(resolvedKeys);

		await Promise.all(
			Array.from(slotMap.entries(), async ([_slot, slotKeys]) => {
				const trx = this._client.multi();
				for (const k of slotKeys) {
					trx.exists(k);
				}

				const results = await trx.exec();
				for (const [index, result] of results.entries()) {
					const r = result as KeyvAny;
					resultMap.set(slotKeys[index], r[0] === null && r[1] > 0);
				}
			}),
		);

		return resolvedKeys.map((k) => resultMap.get(k) ?? false);
	}

	/**
	 * Removes all keys belonging to the current namespace from the Valkey store.
	 * When `useSets` is enabled, retrieves all tracked keys from the namespace set
	 * and removes them along with the set itself using `UNLINK` and `SREM`. The keys are
	 * unlinked before and after they leave the set, so a key that a concurrent `set()` writes
	 * meanwhile is never left stored but untracked.
	 * When `useSets` is disabled, uses cursor-based `SCAN` with the pattern from
	 * {@link getKeyPattern} (`namespace:<namespace>::*`, glob metacharacters escaped)
	 * to find and remove all keys in this namespace in chunked `UNLINK` batches. A namespace that merely shares
	 * a prefix (for example `users` vs `users-archive`) is never touched. One that
	 * extends this namespace with the separator (`users::archive`) is cleared too,
	 * because a pattern cannot tell it apart from a key that contains the separator, so keep
	 * the separator out of namespace names that have to stay apart. With no namespace this matches every key
	 * in the current database. In cluster mode every master node is searched, and keys are
	 * removed one hash slot at a time.
	 * @returns {Promise<void>}
	 */
	public async clear(): Promise<void> {
		if (this._useSets) {
			const setKey = this.getSetKey();
			const keys: string[] = await this._client.smembers(setKey);
			if (keys.length > 0) {
				// Keys are untracked only once they are gone, and unlinked again after, in case a
				// concurrent set() wrote one in between.
				await this.unlinkKeys(keys);
				await this._client.srem(setKey, [...keys]);
				await this.unlinkKeys(keys);
			}

			// Legacy cleanup: clear old "namespace:<ns>" SET key from pre-v6 format
			if (this.namespace) {
				const legacySetKey = `namespace:${this.namespace}`;
				const legacyKeyType: string = await this._client.type(legacySetKey);
				if (legacyKeyType === "set") {
					const legacyKeys: string[] = await this._client.smembers(legacySetKey);
					if (legacyKeys.length > 0) {
						await Promise.all([
							this.unlinkKeys(legacyKeys),
							this._client.srem(legacySetKey, [...legacyKeys]),
						]);
					}

					await this._client.unlink(legacySetKey);
				}
			}
		} else {
			const match = this.getKeyPattern();
			await Promise.all(
				this.getNodes().map(async (node) => {
					let cursor = "0";
					do {
						const [nextCursor, keys] = await node.scan(
							cursor,
							"MATCH",
							match,
							"COUNT",
							CLEAR_BATCH_SIZE,
						);
						cursor = nextCursor;
						if (keys.length > 0) {
							await this.unlinkKeys(keys);
						}
					} while (cursor !== "0");
				}),
			);
		}
	}

	/**
	 * Creates an async generator that iterates over all key-value pairs within the adapter's
	 * configured namespace. The namespace is not passed in; it uses the namespace set on the
	 * instance, so only keys for the current namespace are returned (matched with the pattern
	 * from {@link getKeyPattern}). Uses the `SCAN` command
	 * for cursor-based iteration to avoid blocking the server, fetching values in batches with `MGET`.
	 * In cluster mode every master node is scanned, and values are fetched one hash slot at a time.
	 * @template Value - The type of the stored values.
	 * @returns {AsyncGenerator<[string, Value | undefined], void, unknown>} An async generator
	 *   yielding `[key, value]` tuples for each matching entry. The internal namespace prefix is
	 *   stripped from each yielded key, and missing values are returned as `undefined` (never `null`).
	 */
	public async *iterator<Value>(): AsyncGenerator<[string, Value | undefined], void, unknown> {
		const keyPrefix = this.getKeyPrefix();
		const prefix = keyPrefix ? `${keyPrefix}${this._namespaceSeparator}` : "";
		const match = this.getKeyPattern();
		// In cluster mode each master holds its own keys, so every master is scanned.
		for (const node of this.getNodes()) {
			let cursor = "0";
			do {
				const [curs, keys] = await node.scan(cursor, "MATCH", match);
				cursor = curs;
				if (keys.length > 0) {
					const values = await this.fetchValues(keys);
					for (const [i] of keys.entries()) {
						const key = prefix ? keys[i].slice(prefix.length) : keys[i];
						yield [key, values[i] as Value | undefined];
					}
				}
			} while (cursor !== "0");
		}
	}

	/**
	 * Disconnects the underlying iovalkey client from the Valkey server.
	 * After calling this method, the adapter can no longer perform operations
	 * and any subsequent calls will throw an error.
	 * @returns {Promise<void>}
	 */
	public async disconnect(): Promise<void> {
		return this._client.disconnect();
	}

	/**
	 * Wires the underlying iovalkey client events (`error`, `connect`, `reconnecting`, `close`)
	 * so they are re-emitted on this adapter via Hookified. `close` is re-emitted as `disconnect`.
	 * Listeners are only attached once per client instance, so repeated calls (such as when the
	 * client is replaced) do not create duplicates. When the client is replaced, the listeners
	 * are removed from the previous client to avoid leaking listeners and re-emitting events from
	 * a discarded client.
	 * @returns {void}
	 */
	private initClient(): void {
		if (this._eventsWiredClient === this._client) {
			return;
		}

		if (this._eventsWiredClient) {
			this._eventsWiredClient.removeListener("error", this._errorHandler);
			this._eventsWiredClient.removeListener("connect", this._connectHandler);
			this._eventsWiredClient.removeListener("reconnecting", this._reconnectingHandler);
			this._eventsWiredClient.removeListener("close", this._closeHandler);
		}

		this._eventsWiredClient = this._client;

		this._client.on("error", this._errorHandler);
		this._client.on("connect", this._connectHandler);
		this._client.on("reconnecting", this._reconnectingHandler);
		this._client.on("close", this._closeHandler);
	}

	/**
	 * Returns the key used for the Valkey SET that tracks all data keys in this namespace.
	 * Only used when `useSets` is enabled. The `sets:` prefix ensures this SET key
	 * never collides with data keys from other adapters or non-useSets configurations.
	 * @returns {string} The SET tracking key (e.g. `"sets:myns"` or `"sets"` when no namespace).
	 */
	private getSetKey(): string {
		if (this.namespace) {
			return `sets:${this.namespace}`;
		}

		return "sets";
	}

	/**
	 * Returns the key prefix used for scoping data keys. When `useSets` is enabled,
	 * keys use the `sets:` prefix to isolate them from non-useSets keys. When disabled
	 * and a namespace is set, keys use the `namespace:` prefix. When no namespace is
	 * set and `useSets` is disabled, keys are stored without a prefix.
	 * @returns {string} The key prefix, or empty string if no namespace and useSets is disabled.
	 */
	private getKeyPrefix(): string {
		if (this._useSets) {
			if (this.namespace) {
				return `sets:${this.namespace}`;
			}

			return "sets";
		}

		if (this.namespace) {
			return `namespace:${this.namespace}`;
		}

		return "";
	}

	/**
	 * Resolves a logical key to its fully qualified storage key by prefixing it
	 * with the appropriate prefix and {@link namespaceSeparator} (e.g. `"sets:myns::mykey"` or
	 * `"namespace:myns::mykey"`).
	 * When no prefix is configured, returns the key as-is.
	 * @param {string} key - The logical key to resolve.
	 * @returns {string} The fully qualified key for use in Valkey commands.
	 */
	private getKeyName(key: string): string {
		const prefix = this.getKeyPrefix();
		if (prefix) {
			return `${prefix}${this._namespaceSeparator}${key}`;
		}

		return key;
	}

	/**
	 * Builds the `SCAN MATCH` pattern that selects every data key in the current
	 * namespace. Glob metacharacters in the prefix and separator (`*`, `?`, `[`, `]`, `\`) are
	 * escaped so they are matched literally, and the separator is part of the pattern so a
	 * namespace that merely shares a prefix (for example `users` vs `users-archive`) is never
	 * selected. A namespace that extends this one with the separator (`users::archive`) cannot be
	 * told apart from a key containing the separator. `clear()` (with `useSets: false`) and
	 * `iterator()` use this pattern. With no prefix this matches every key in the database.
	 * @returns {string} The glob pattern, e.g. `"namespace:myns::*"`, or `"*"` with no prefix.
	 */
	private getKeyPattern(): string {
		const prefix = this.getKeyPrefix();
		if (!prefix) {
			return "*";
		}

		const literal = `${prefix}${this._namespaceSeparator}`;
		return `${literal.replace(/[*?[\]\\]/g, "\\$&")}*`;
	}

	/**
	 * Checks whether the underlying iovalkey client is a Cluster instance.
	 * Used internally to determine whether operations need cluster-safe handling
	 * such as hash slot grouping for multi-key commands.
	 * @returns {boolean} `true` if the client is a Cluster instance, `false` for standalone.
	 */
	private isCluster(): boolean {
		return this._client.isCluster === true;
	}

	/**
	 * Returns the clients that together hold every key: each master node in cluster mode, or the
	 * one client in standalone mode. `SCAN` only sees the node it runs on.
	 * @returns {Valkey[]} The clients to search.
	 */
	private getNodes(): Valkey[] {
		return this.isCluster() ? (this._client as Cluster).nodes("master") : [this._client as Valkey];
	}

	/**
	 * Fetches the values of full key names with `MGET`, one command per hash slot in cluster mode.
	 * @param {string[]} keys - The full key names.
	 * @returns {Promise<Array<string | undefined>>} The values in key order, `undefined` when missing.
	 */
	private async fetchValues(keys: string[]): Promise<Array<string | undefined>> {
		const values = new Map<string, string | undefined>();
		await Promise.all(
			Array.from(this.getSlotMap(keys).values(), async (slotKeys) => {
				const slotValues: Array<string | null> = await this._client.mget(slotKeys);
				for (const [index, value] of slotValues.entries()) {
					values.set(slotKeys[index], value ?? undefined);
				}
			}),
		);

		return keys.map((key) => values.get(key));
	}

	/**
	 * Removes full key names with chunked `UNLINK` batches, grouped by hash slot in cluster mode.
	 * @param {string[]} keys - The full key names.
	 * @returns {Promise<void>}
	 */
	private async unlinkKeys(keys: string[]): Promise<void> {
		await Promise.all(
			Array.from(this.getSlotMap(keys).values(), async (slotKeys) => {
				for (let i = 0; i < slotKeys.length; i += CLEAR_BATCH_SIZE) {
					await this._client.unlink(slotKeys.slice(i, i + CLEAR_BATCH_SIZE));
				}
			}),
		);
	}

	/**
	 * Groups an array of keys by their Redis hash slot for cluster-safe multi-key operations.
	 * In cluster mode, keys that map to different hash slots cannot be used in the same
	 * `MULTI/EXEC` transaction, so they must be grouped and processed separately.
	 * In standalone (non-cluster) mode, all keys are assigned to slot 0 for a single batch.
	 * @param {string[]} keys - The keys to group by hash slot.
	 * @returns {Map<number, string[]>} A map from hash slot number to the array of keys in that slot.
	 */
	private getSlotMap(keys: string[]): Map<number, string[]> {
		const slotMap = new Map<number, string[]>();
		if (this.isCluster()) {
			for (const key of keys) {
				const slot = calculateSlot(key);
				const slotKeys = slotMap.get(slot) ?? [];
				slotKeys.push(key);
				slotMap.set(slot, slotKeys);
			}
		} else {
			slotMap.set(0, keys);
		}

		return slotMap;
	}
}

/**
 * Creates a new {@link Keyv} instance pre-configured with the Valkey storage adapter.
 * This is a convenience factory function that handles adapter instantiation and wiring.
 * @param {KeyvUriOptions} [connect="redis://localhost:6379"] - Connection configuration.
 *   Can be a Redis URI string (e.g. `"redis://localhost:6379"`), an options object, or an
 *   existing iovalkey Redis/Cluster instance.
 * @param {KeyvValkeyOptions} [options] - Additional adapter options such as `useSets` and `namespace`.
 * @returns {Keyv} A fully configured Keyv instance backed by the Valkey adapter.
 * @example
 * ```typescript
 * const keyv = createKeyv("redis://localhost:6379");
 * await keyv.set("greeting", "hello");
 * console.log(await keyv.get("greeting")); // "hello"
 * ```
 */
export function createKeyv(connect?: KeyvUriOptions, options?: KeyvValkeyOptions): Keyv {
	connect ??= "redis://localhost:6379";
	const adapter = new KeyvValkey(connect, options);
	// Use the adapter's resolved namespace so it is preserved whether the namespace
	// was provided via the connect options object or the separate options argument.
	const keyv = new Keyv({ store: adapter, namespace: adapter.namespace });
	return keyv;
}

export default KeyvValkey;
export type { KeyvUriOptions, KeyvValkeyOptions } from "./types.js";
