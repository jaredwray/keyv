import { type EventListener, Hookified, type IEventEmitter } from "hookified";
import {
	detectKeyvStorage,
	hasKeyvStorageMethods,
	type KeyvStorageCapability,
} from "../capabilities.js";
import type { KeyvStorageAdapter, KeyvStorageGetResult } from "../types/adapters.js";
import {
	type KeyvAny,
	type KeyvAnyArray,
	KeyvEvents,
	type KeyvStorageEntry,
} from "../types/keyv.js";
import { isDataExpired, ttlFromExpires } from "../utils.js";

/**
 * Configuration options for KeyvBridgeAdapter.
 */
export type KeyvBridgeAdapterOptions = {
	/**
	 * The namespace to use for keys.
	 * When set, all keys will be prefixed with the namespace followed by the namespace separator.
	 */
	namespace?: string;
	/**
	 * The separator between the namespace and the key. Defaults to `::`.
	 */
	namespaceSeparator?: string;
};

/**
 * Interface for a promise-based store that can be used with KeyvBridgeAdapter.
 * The store must implement get, set, delete, and clear as async operations.
 * Optional methods (has, hasMany, getMany, setMany, deleteMany, iterator, disconnect)
 * will be delegated to the store if present, otherwise fallback implementations are used.
 */
export type KeyvBridgeStore = {
	/** Store configuration/options (e.g. dialect, url) */
	opts?: KeyvAny;
	/** Namespace the store scopes its keys under, when it manages its own namespacing. */
	namespace?: string;
	/** Retrieves a value by key */
	get(key: string): Promise<KeyvAny>;
	/** Sets a value with a key and optional TTL */
	set(key: string, value: KeyvAny, ttl?: number): Promise<KeyvAny>;
	/** Deletes a key from the store */
	delete(key: string): Promise<boolean>;
	/** Clears all entries from the store */
	clear(): Promise<void>;
	/** Checks if a key exists in the store */
	has?(key: string): Promise<boolean>;
	/** Checks if multiple keys exist in the store */
	hasMany?(keys: string[]): Promise<boolean[]>;
	/** Retrieves multiple values by keys */
	getMany?(keys: string[]): Promise<KeyvAnyArray>;
	/** Sets multiple entries at once */
	setMany?(entries: KeyvAnyArray): Promise<KeyvAny>;
	/** Deletes multiple keys at once */
	deleteMany?(keys: string[]): Promise<boolean | boolean[]>;
	/** Iterates over all entries, optionally filtered by namespace */
	iterator?(namespace?: string): AsyncGenerator<KeyvAny>;
	/** Disconnects from the store */
	disconnect?(): Promise<void>;
	/** Subscribe to events (e.g. error events from v5 adapters) */
	on?(event: string, listener: (...args: KeyvAnyArray) => void): KeyvAny;
};

type DetachableErrorSource = {
	off?: (event: string, listener: (...args: KeyvAnyArray) => void) => KeyvAny;
	removeListener?: (event: string, listener: (...args: KeyvAnyArray) => void) => KeyvAny;
};

/**
 * Data structure returned when parsing a prefixed key.
 */
export type KeyPrefixData = {
	/** The namespace extracted from the key, if present */
	namespace?: string;
	/** The key without the namespace prefix */
	key: string;
};

/**
 * A bridge storage adapter for Keyv that wraps any promise-based store.
 *
 * This class provides a unified interface for using various async stores
 * with Keyv, handling namespace prefixing, TTL-based expiration, and batch operations.
 * If the underlying store implements optional methods (has, hasMany, getMany, etc.),
 * the bridge will delegate to them. Otherwise, it falls back to using primitives.
 *
 * @example
 * ```typescript
 * // Using with a promise-based store
 * const bridge = new KeyvBridgeAdapter(myAsyncStore, { namespace: 'cache' });
 *
 * // Using with Keyv
 * const keyv = new Keyv({ store: new KeyvBridgeAdapter(myAsyncStore) });
 * ```
 */
export class KeyvBridgeAdapter extends Hookified implements KeyvStorageAdapter {
	private _store: KeyvBridgeStore;
	private _namespace?: string;
	private _namespaceSeparator = "::";
	private readonly _capabilities: KeyvStorageCapability;
	/**
	 * Whether the wrapped store manages its own namespace (exposes a `namespace` property).
	 * When true the bridge propagates its namespace to the store and does not prefix keys,
	 * so the store's native, namespace-scoped operations (notably `clear()`) are used directly.
	 */
	private readonly _storeHandlesNamespace: boolean;

	private _errorSource?: KeyvBridgeStore;

	private _errorListener?: (error: KeyvAny) => void;

	/**
	 * Creates a new KeyvBridgeAdapter instance.
	 * @param store - The underlying promise-based store to bridge
	 * @param options - Configuration options for the adapter
	 */
	constructor(store: KeyvBridgeStore, options?: KeyvBridgeAdapterOptions) {
		// Keyv removes its `error` listener when it replaces this adapter. A later error must not throw.
		super({ throwOnHookError: false, throwOnEmptyListeners: false });
		this._store = store;

		// Detect optional methods at construction time
		this._capabilities = detectKeyvStorage(store);
		// Only a full storage adapter that exposes a `namespace` manages its own namespacing,
		// whether or not its methods are native `async` functions. Stores with fewer methods —
		// even if they expose `namespace` — stay on the bridge's key-prefixing path so a single
		// shared store can host multiple namespaces.
		this._storeHandlesNamespace = hasKeyvStorageMethods(this._capabilities) && "namespace" in store;

		if (options?.namespaceSeparator !== undefined) {
			this._namespaceSeparator = options.namespaceSeparator;
		}

		if (options?.namespace) {
			this._namespace = options.namespace;
		}

		if (this._storeHandlesNamespace) {
			if (options?.namespace === undefined) {
				// Keep the namespace the store was configured with instead of clearing it.
				this._namespace = this._store.namespace;
			} else {
				// Hand our namespace to a store that scopes its own keys. An empty one clears it.
				this._store.namespace = this._namespace;
			}
		}
	}

	private detachSource(
		source: KeyvBridgeStore | undefined,
		handler: ((error: KeyvAny) => void) | undefined,
	): void {
		if (!source || !handler) {
			return;
		}

		const detachable = source as DetachableErrorSource;
		const detach = detachable.off ?? detachable.removeListener;
		if (typeof detach === "function") {
			detach.call(source, KeyvEvents.ERROR, handler);
		}
	}

	private attachStoreErrorListener(target: KeyvBridgeStore = this._store): void {
		if (this._errorSource === target) {
			this._store = target;
			return;
		}

		const oldStore = this._store;
		const oldSource = this._errorSource;
		const oldHandler = this._errorListener;

		if (typeof target.on !== "function") {
			this._store = target;
			this._errorSource = undefined;
			this._errorListener = undefined;
			this.detachSource(oldSource, oldHandler);
			return;
		}

		const handler = (error: KeyvAny): void => {
			if (
				this._store === target &&
				this._errorListener === handler &&
				this.listenerCount(KeyvEvents.ERROR) > 0
			) {
				this.emit(KeyvEvents.ERROR, error);
			}
		};

		this._store = target;
		this._errorSource = target;
		this._errorListener = handler;

		try {
			target.on(KeyvEvents.ERROR, handler);
		} catch (error) {
			const stillCurrent = this._errorListener === handler;
			if (stillCurrent) {
				this._store = oldStore;
				this._errorSource = oldSource;
				this._errorListener = oldHandler;
			}

			const detachable = target as DetachableErrorSource;
			const rollback = detachable.off ?? detachable.removeListener;
			if (typeof rollback === "function") {
				try {
					rollback.call(target, KeyvEvents.ERROR, handler);
				} catch {
					// Preserve the original registration error.
				}
			}

			if (!stillCurrent) {
				try {
					this.detachSource(oldSource, oldHandler);
				} catch {
					// Preserve the original registration error.
				}
			}

			throw error;
		}

		if (this._errorListener !== handler) {
			this.detachSource(target, handler);
			this.detachSource(oldSource, oldHandler);
			return;
		}

		this.detachSource(oldSource, oldHandler);
	}

	private detachStoreErrorListener(): void {
		const oldSource = this._errorSource;
		const oldHandler = this._errorListener;
		this._errorSource = undefined;
		this._errorListener = undefined;
		this.detachSource(oldSource, oldHandler);
	}

	public override on(event: string | symbol, listener: EventListener): IEventEmitter {
		super.on(event, listener);
		if (event === KeyvEvents.ERROR) {
			try {
				this.attachStoreErrorListener();
			} catch (error) {
				super.off(event, listener);
				throw error;
			}
		}

		return this;
	}

	public override prependListener(
		eventName: string | symbol,
		listener: EventListener,
	): IEventEmitter {
		super.prependListener(eventName, listener);
		if (eventName === KeyvEvents.ERROR) {
			try {
				this.attachStoreErrorListener();
			} catch (error) {
				super.off(eventName, listener);
				throw error;
			}
		}

		return this;
	}

	public override off(event: string | symbol, listener: EventListener): IEventEmitter {
		super.off(event, listener);
		if (event === KeyvEvents.ERROR && this.listenerCount(KeyvEvents.ERROR) === 0) {
			this.detachStoreErrorListener();
		}

		return this;
	}

	public override removeAllListeners(event?: string | symbol): IEventEmitter {
		super.removeAllListeners(event);
		if (
			(event === undefined || event === KeyvEvents.ERROR) &&
			this.listenerCount(KeyvEvents.ERROR) === 0
		) {
			this.detachStoreErrorListener();
		}

		return this;
	}

	/**
	 * Gets the underlying store instance.
	 */
	public get store() {
		return this._store;
	}

	/**
	 * Sets the underlying store instance.
	 */
	public set store(store: KeyvBridgeStore) {
		if (this.listenerCount(KeyvEvents.ERROR) === 0) {
			this._store = store;
			return;
		}

		this.attachStoreErrorListener(store);
	}

	/**
	 * Gets the capabilities of the underlying store, with `expires: true` to declare that
	 * the bridge accepts an absolute `expires` timestamp (which it converts to a ttl for the
	 * wrapped legacy store).
	 */
	public get capabilities(): KeyvStorageCapability {
		return { ...this._capabilities, expires: true };
	}

	/**
	 * Gets the separator between the namespace and the key. Defaults to `::`.
	 */
	public get namespaceSeparator() {
		return this._namespaceSeparator;
	}

	/**
	 * Sets the separator between the namespace and the key.
	 */
	public set namespaceSeparator(separator: string) {
		this._namespaceSeparator = separator;
	}

	/**
	 * Gets the current namespace.
	 */
	public get namespace(): string | undefined {
		return this._namespace;
	}

	/**
	 * Sets the namespace. When the wrapped store manages its own namespace, the value is
	 * propagated to it so its native scoped operations stay in sync.
	 */
	public set namespace(namespace: string | undefined) {
		if (this._storeHandlesNamespace) {
			this._store.namespace = namespace;
		}

		this._namespace = namespace;
	}

	/**
	 * Creates a prefixed key by combining the namespace and key with the separator.
	 * @param key - The base key
	 * @param namespace - Optional namespace to prefix the key with
	 * @returns The prefixed key if namespace is provided, otherwise the original key
	 */
	public getKeyPrefix(key: string, namespace?: string) {
		// When the wrapped store manages its own namespace, the bridge must not also prefix
		// keys — that would double-namespace. The store applies the namespace itself.
		if (this._storeHandlesNamespace) {
			return key;
		}

		if (namespace) {
			return `${namespace}${this._namespaceSeparator}${key}`;
		}

		return key;
	}

	/**
	 * Parses a prefixed key to extract the namespace and original key.
	 * @param key - The prefixed key to parse
	 * @returns An object containing the namespace (if present) and the original key
	 */
	public getKeyPrefixData(key: string): KeyPrefixData {
		if (this._namespace && key.startsWith(`${this._namespace}${this._namespaceSeparator}`)) {
			return {
				namespace: this._namespace,
				key: key.slice(this._namespace.length + this._namespaceSeparator.length),
			};
		}

		return { key };
	}

	/**
	 * Retrieves a value from the store by key.
	 * Automatically handles namespace prefixing and TTL expiration.
	 * @param key - The key to retrieve
	 * @returns The stored data, or undefined if not found or expired
	 */
	public async get<T>(key: string): Promise<KeyvStorageGetResult<T>> {
		const keyPrefix = this.getKeyPrefix(key, this._namespace);
		const data = await this._store.get(keyPrefix);
		if (data === undefined || data === null) {
			return undefined;
		}

		// Check if it is expired
		if (isDataExpired(data)) {
			await this._store.delete(keyPrefix);
			return undefined;
		}

		return data as KeyvStorageGetResult<T>;
	}

	/**
	 * Retrieves multiple values from the store by their keys.
	 * Delegates to the store's native getMany if available.
	 * @param keys - Array of keys to retrieve
	 * @returns Array of stored data in the same order as the input keys
	 */
	public async getMany<T>(keys: string[]): Promise<Array<KeyvStorageGetResult<T | undefined>>> {
		if (this._capabilities.methods.getMany.exists) {
			const prefixedKeys = keys.map((key) => this.getKeyPrefix(key, this._namespace));
			/* v8 ignore next -- @preserve */
			const results = (await this._store.getMany?.(prefixedKeys)) ?? [];
			const values: Array<KeyvStorageGetResult<T | undefined>> = [];
			for (const [index, data] of results.entries()) {
				if (data === undefined || data === null) {
					values.push(undefined as KeyvStorageGetResult<T | undefined>);
					continue;
				}

				if (isDataExpired(data)) {
					await this._store.delete(prefixedKeys[index]);
					values.push(undefined as KeyvStorageGetResult<T | undefined>);
					continue;
				}

				values.push(data as KeyvStorageGetResult<T | undefined>);
			}

			return values;
		}

		const values: Array<KeyvStorageGetResult<T | undefined>> = [];
		for (const key of keys) {
			const data = await this.get<T>(key);
			values.push(data as KeyvStorageGetResult<T | undefined>);
		}

		return values;
	}

	/**
	 * Stores a value in the store with an optional absolute expiry.
	 * The wrapped store's `set(key, value, ttl?)` expects a relative duration, so the absolute
	 * `expires` is converted to a remaining ttl (`undefined` when already expired or absent).
	 * The value is passed through unchanged — the bridge does not wrap it in an envelope — so
	 * expiry is enforced by the wrapped legacy store's own ttl handling. (The read-side
	 * {@link isDataExpired} check only fires when a caller stores a raw `{ value, expires }`
	 * object directly; when Keyv core drives the bridge the value arrives already encoded.)
	 * @param key - The key to store the value under
	 * @param value - The value to store
	 * @param expires - Optional absolute expiry as Unix ms since epoch
	 * @returns Always returns true indicating success
	 */
	public async set(key: string, value: KeyvAny, expires?: number): Promise<boolean> {
		const keyPrefix = this.getKeyPrefix(key, this._namespace);
		// `ttlFromExpires` returns undefined for both "no expiry" and "already expired", so an
		// elapsed deadline would otherwise be stored with no ttl and persist forever (the bridge
		// embeds no envelope to expire it on read). Delete instead, so a past `expires` yields an
		// absent key — consistent with how the native adapters treat an already-expired write.
		if (typeof expires === "number" && expires <= Date.now()) {
			await this._store.delete(keyPrefix);
			return true;
		}

		const result = await this._store.set(keyPrefix, value, ttlFromExpires(expires));
		if (typeof result === "boolean") {
			return result;
		}

		return true;
	}

	/**
	 * Stores multiple entries in the store at once.
	 * Delegates to the store's native setMany if available, otherwise loops over set.
	 * @param entries - Array of entries containing key, value, and optional absolute `expires`
	 * @returns One boolean per entry, `false` where the store reported that the write failed
	 */
	public async setMany<Value>(entries: KeyvStorageEntry<Value>[]): Promise<boolean[] | undefined> {
		if (this._capabilities.methods.setMany.exists) {
			const now = Date.now();
			const isExpired = (entry: KeyvStorageEntry<Value>) =>
				typeof entry.expires === "number" && entry.expires <= now;
			// Already-expired entries must not persist (see `set`); batch the live ones and
			// delete the elapsed ones rather than writing them with no ttl.
			const live = entries.filter((entry) => !isExpired(entry));
			let liveResults: unknown;
			if (live.length > 0) {
				liveResults = await this._store.setMany?.(
					live.map((entry) => ({
						key: this.getKeyPrefix(entry.key, this._namespace),
						value: entry.value,
						ttl: ttlFromExpires(entry.expires),
					})),
				);
			}

			for (const entry of entries) {
				if (isExpired(entry)) {
					await this._store.delete(this.getKeyPrefix(entry.key, this._namespace));
				}
			}

			// A legacy store's setMany returns nothing (v5 typed it `Promise<void>`), one boolean for
			// the batch, or one per entry. Only an explicit `false` counts as a failed write.
			let liveIndex = 0;
			return entries.map((entry) => {
				if (isExpired(entry)) {
					return true;
				}

				const result = Array.isArray(liveResults) ? liveResults[liveIndex] : liveResults;
				liveIndex++;
				return result !== false;
			});
		}

		const results: boolean[] = [];
		for (const entry of entries) {
			results.push(await this.set(entry.key, entry.value, entry.expires));
		}

		return results;
	}

	/**
	 * Checks if a key exists in the store and is not expired.
	 * Delegates to the store's native has if available.
	 * @param key - The key to check
	 * @returns True if the key exists and is not expired, false otherwise
	 */
	public async has(key: string): Promise<boolean> {
		if (this._capabilities.methods.has.exists) {
			const keyPrefix = this.getKeyPrefix(key, this._namespace);
			/* v8 ignore next -- @preserve */
			return this._store.has?.(keyPrefix) ?? false;
		}

		const data = await this.get(key);
		return data !== undefined;
	}

	/**
	 * Checks if multiple keys exist in the store and are not expired.
	 * Delegates to the store's native hasMany if available.
	 * @param keys - Array of keys to check
	 * @returns Array of booleans indicating existence for each key
	 */
	public async hasMany(keys: string[]): Promise<boolean[]> {
		if (this._capabilities.methods.hasMany.exists) {
			const prefixedKeys = keys.map((key) => this.getKeyPrefix(key, this._namespace));
			/* v8 ignore next -- @preserve */
			return this._store.hasMany?.(prefixedKeys) ?? [];
		}

		const results: boolean[] = [];
		for (const key of keys) {
			results.push(await this.has(key));
		}

		return results;
	}

	/**
	 * Deletes a value from the store by key.
	 * @param key - The key to delete
	 * @returns True if the key was deleted, false otherwise
	 */
	public async delete(key: string): Promise<boolean> {
		const keyPrefix = this.getKeyPrefix(key, this._namespace);
		return this._store.delete(keyPrefix);
	}

	/**
	 * Deletes multiple keys from the store at once.
	 * Delegates to the store's native deleteMany if available.
	 * @param keys - Array of keys to delete
	 * @returns Array of booleans indicating success for each key
	 */
	public async deleteMany(keys: string[]): Promise<boolean[]> {
		if (this._capabilities.methods.deleteMany.exists) {
			const prefixedKeys = keys.map((key) => this.getKeyPrefix(key, this._namespace));
			/* v8 ignore next -- @preserve */
			const result = (await this._store.deleteMany?.(prefixedKeys)) ?? [];
			// Normalize: some stores return a single boolean instead of an array
			return Array.isArray(result) ? result : keys.map(() => result);
		}

		const results: boolean[] = [];
		for (const key of keys) {
			try {
				const keyPrefix = this.getKeyPrefix(key, this._namespace);
				const result = await this._store.delete(keyPrefix);
				results.push(result);
			} catch (error) {
				this.emit(KeyvEvents.ERROR, error);
				results.push(false);
			}
		}

		return results;
	}

	/**
	 * Clears entries from the store. With no namespace, the whole store is cleared. With a
	 * namespace, only that namespace's entries are removed: a store that manages its own
	 * namespace clears them itself, and otherwise the bridge finds them with the store's
	 * `iterator()`. A store with neither can't tell namespaces apart, so this throws rather
	 * than call the store's `clear()` and delete every namespace's entries.
	 * @throws {Error} If a namespace is set and the store neither manages it nor has `iterator()`.
	 */
	public async clear(): Promise<void> {
		// With no namespace the whole store is cleared. A store that manages its own namespace
		// scopes clear() to the namespace the bridge propagated to it, so delegate directly.
		if (!this._namespace || this._storeHandlesNamespace) {
			await this._store.clear();
			return;
		}

		if (!this._capabilities.methods.iterator.exists) {
			throw new Error(
				`Can't clear namespace "${this._namespace}": the store has no iterator() to find that namespace's keys, and its clear() would delete every namespace. Give the store an iterator(), or clear it without a namespace.`,
			);
		}

		const prefix = `${this._namespace}${this._namespaceSeparator}`;
		const keysToDelete: string[] = [];
		/* v8 ignore next -- @preserve */
		for await (const entry of this._store.iterator?.(this._namespace) ?? []) {
			const key = Array.isArray(entry) ? entry[0] : entry;
			if (typeof key === "string" && key.startsWith(prefix)) {
				keysToDelete.push(key);
			}
		}

		for (const key of keysToDelete) {
			await this._store.delete(key);
		}
	}

	/**
	 * Creates an async iterator for iterating over store entries.
	 * If the underlying store does not support iteration, returns an empty generator.
	 * @returns An async generator yielding [key, value] pairs
	 */
	public async *iterator<Value>(): AsyncGenerator<
		Array<string | Awaited<Value> | undefined>,
		void
	> {
		if (!this._capabilities.methods.iterator.exists) {
			return;
		}

		const namespace = this._namespace;
		// A namespace-managing store already scopes its iterator, so the bridge must not also
		// filter/strip a prefix it never applied.
		const prefix =
			namespace && !this._storeHandlesNamespace
				? `${namespace}${this._namespaceSeparator}`
				: undefined;

		/* v8 ignore next -- @preserve */
		for await (const entry of this._store.iterator?.(this._namespace) ?? []) {
			const [key, data] = Array.isArray(entry) ? entry : [entry];

			// Filter by namespace if set
			if (prefix && typeof key === "string" && !key.startsWith(prefix)) {
				continue;
			}

			// Check expiration
			if (data && isDataExpired(data)) {
				await this._store.delete(key);
				continue;
			}

			// Extract the key without namespace prefix
			const keyWithoutPrefix = prefix && typeof key === "string" ? key.slice(prefix.length) : key;

			yield [keyWithoutPrefix, data];
		}
	}

	/**
	 * Disconnects from the underlying store.
	 * No-op if the store does not support disconnect.
	 */
	public async disconnect(): Promise<void> {
		if (this._capabilities.methods.disconnect.exists) {
			await this._store.disconnect?.();
		}
	}
}
