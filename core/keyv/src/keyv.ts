import { Hookified } from "hookified";
import { KeyvBridgeAdapter, type KeyvBridgeStore } from "./adapters/bridge.js";
import { type KeyvMapType, KeyvMemoryAdapter } from "./adapters/memory.js";
import { detectKeyvStorage } from "./capabilities.js";
import { KeyvJsonSerializer } from "./json-serializer.js";
import type { KeyvSanitizeAdapter } from "./sanitize.js";
import { KeyvSanitize } from "./sanitize.js";
import { KeyvStats } from "./stats.js";
import type {
	KeyvCompressionAdapter,
	KeyvEncryptionAdapter,
	KeyvSerializationAdapter,
	KeyvStorageAdapter,
	KeyvStorageGetResult,
} from "./types/adapters.js";
import {
	type KeyvAny,
	type KeyvAnyArray,
	type KeyvEntry,
	KeyvEvents,
	KeyvHooks,
	type KeyvMapAny,
	type KeyvOptions,
	type KeyvTelemetryEvent,
	type KeyvValue,
} from "./types/keyv.js";
import {
	buildDeprecatedHooks,
	calculateExpires,
	deleteExpiredKeys,
	deprecatedHookAliases,
	isDataExpired,
	isTtlExpired,
	resolveTtl,
	returnsPromise,
	toStoreExpires,
	ttlFromExpires,
} from "./utils.js";

/**
 * The namespace Keyv uses when sanitizing a namespace leaves nothing. An empty namespace would
 * turn namespacing off, mixing the instance's keys with unrelated ones and letting `clear()`
 * remove them.
 */
const emptiedNamespace = "keyv-sanitized";

export class Keyv<GenericValue = KeyvAny> extends Hookified {
	/**
	 * Keyv Constructor
	 * @param {KeyvStorageAdapter | KeyvOptions | Map<any, any> | any} store  to be provided or just the options
	 * @param {Omit<KeyvOptions, 'store'>} [options] if you provide the store you can then provide the Keyv Options
	 */
	constructor(
		store?: KeyvStorageAdapter | KeyvOptions | KeyvMapAny,
		options?: Omit<KeyvOptions, "store">,
	);
	/**
	 * Keyv Constructor
	 * @param {KeyvOptions} options to be provided
	 */
	constructor(options?: KeyvOptions);
	/**
	 * Keyv Constructor
	 * @param {KeyvStorageAdapter | KeyvOptions} store
	 * @param {Omit<KeyvOptions, 'store'>} [options] if you provide the store you can then provide the Keyv Options
	 */
	constructor(store?: KeyvStorageAdapter | KeyvOptions, options?: Omit<KeyvOptions, "store">) {
		const mergedOptions = Keyv.resolveOptions(store, options);

		super({
			throwOnHookError: false,
			throwOnEmptyListeners: true,
		});

		this.deprecatedHooks = buildDeprecatedHooks();
		this._compression = mergedOptions.compression;
		this._encryption = mergedOptions.encryption;
		this.initSerialization(mergedOptions);
		this.initSanitize(mergedOptions);
		this.initNamespace(mergedOptions.namespace);
		this.initStats(mergedOptions);

		this.setStore(mergedOptions.store || new KeyvMemoryAdapter(new Map()));

		this.setTtl(mergedOptions.ttl);
		this._checkExpired = mergedOptions.checkExpired ?? true;
	}

	// --- Properties ---

	/**
	 * Stats manager for tracking cache operation metrics (hits, misses, sets, deletes, errors).
	 * @default this is disabled.
	 */
	private _stats!: KeyvStats;

	/**
	 * Default time to live in milliseconds. Can be overridden per-key via {@link set}.
	 */
	private _ttl?: number;

	/**
	 * Key prefix namespace used to isolate keys across different Keyv instances sharing the same store.
	 */
	private _namespace?: string;

	/**
	 * The underlying storage adapter. Defaults to an in-memory {@link Map}.
	 */
	private _store!: KeyvStorageAdapter;

	/**
	 * Pluggable serialization adapter with `stringify` and `parse` methods.
	 * When `undefined`, the built-in {@link KeyvJsonSerializer} is used.
	 */
	private _serialization: KeyvSerializationAdapter | undefined;

	/**
	 * Pluggable compression adapter with `compress` and `decompress` methods.
	 */
	private _compression: KeyvCompressionAdapter | undefined;

	/**
	 * Pluggable encryption adapter with `encrypt` and `decrypt` methods.
	 */
	private _encryption: KeyvEncryptionAdapter | undefined;

	/**
	 * Sanitization handler for keys and namespaces. By default it is disabled.
	 */
	private _sanitize!: KeyvSanitizeAdapter;

	/**
	 * When true, Keyv checks expiry at its layer on get/getMany/has/hasMany.
	 * Defaults to true so reads stay millisecond-precise even on adapters whose
	 * native expiry is coarse or lazily swept (e.g. Memcached, DynamoDB).
	 */
	private _checkExpired = true;

	private _onStoreError: (error: KeyvAny) => void = this.createStoreErrorListener();

	private _pendingSharedStoreError?: {
		previousListener: (error: KeyvAny) => void;
		nextListener: (error: KeyvAny) => void;
		suppressedErrors: unknown[];
	};

	private createStoreErrorListener(): (error: KeyvAny) => void {
		const listener = (error: KeyvAny): void => {
			const pending = this._pendingSharedStoreError;
			if (pending && this._onStoreError === pending.nextListener) {
				if (listener === pending.previousListener) {
					pending.suppressedErrors.push(error);
					this._storeErrors++;
					this.emit(KeyvEvents.ERROR, error);
					return;
				}

				if (
					listener === pending.nextListener &&
					pending.suppressedErrors.length > 0 &&
					Object.is(pending.suppressedErrors.at(-1), error)
				) {
					pending.suppressedErrors.pop();
					return;
				}
			}

			if (this._onStoreError !== listener) {
				return;
			}

			this._storeErrors++;
			this.emit(KeyvEvents.ERROR, error);
		};
		return listener;
	}

	/**
	 * The number of `error` events that the storage adapter emitted. Some adapters do not reject
	 * when an operation fails: they emit `error` and resolve. Keyv compares this count before and
	 * after a store call to find that the call possibly failed (see {@link deleteExpired}).
	 */
	private _storeErrors = 0;

	/**
	 * Get the current storage adapter.
	 * @returns {KeyvStorageAdapter} The current storage adapter.
	 */
	public get store(): KeyvStorageAdapter {
		return this._store;
	}

	/**
	 * Set the storage adapter.
	 * @param {KeyvStorageAdapter | Map<any, any> | any} store The storage adapter to set.
	 */
	public set store(store: KeyvStorageAdapter | KeyvMapAny) {
		this.setStore(store);
	}

	/**
	 * Get the current compression adapter.
	 * @returns {KeyvCompressionAdapter | undefined} The current compression adapter.
	 */
	public get compression(): KeyvCompressionAdapter | undefined {
		return this._compression;
	}

	/**
	 * Set the compression adapter.
	 * @param {KeyvCompressionAdapter | undefined} compress The compression adapter to set.
	 */
	public set compression(compress: KeyvCompressionAdapter | undefined) {
		this._compression = compress;
	}

	/**
	 * Get the current encryption adapter.
	 * @returns {KeyvEncryptionAdapter | undefined} The current encryption adapter.
	 */
	public get encryption(): KeyvEncryptionAdapter | undefined {
		return this._encryption;
	}

	/**
	 * Set the encryption adapter.
	 * @param {KeyvEncryptionAdapter | undefined} encryption The encryption adapter to set.
	 */
	public set encryption(encryption: KeyvEncryptionAdapter | undefined) {
		this._encryption = encryption;
	}

	/**
	 * Get the current namespace. When Keyv has no namespace of its own, this is the namespace
	 * configured on the storage adapter.
	 * @returns {string | undefined} The current namespace.
	 */
	public get namespace(): string | undefined {
		return this._namespace ?? this._store.namespace;
	}

	/**
	 * Set the current namespace.
	 * @param {string | undefined} namespace The namespace to set.
	 */
	public set namespace(namespace: string | undefined) {
		this._namespace =
			namespace && this._sanitize.enabled ? this.cleanNamespace(namespace) : namespace;
		this._store.namespace = this._namespace;
	}

	/**
	 * Get the current TTL.
	 * @returns {number} The current TTL in milliseconds.
	 */
	public get ttl(): number | undefined {
		return this._ttl;
	}

	/**
	 * Set the current TTL.
	 * @param {number} ttl The TTL to set in milliseconds.
	 */
	public set ttl(ttl: number | undefined) {
		this.setTtl(ttl);
	}

	/**
	 * Get the current serialization adapter. If `undefined`, serialization is not enabled.
	 * @returns {KeyvSerializationAdapter | undefined} The current serialization adapter.
	 */
	public get serialization(): KeyvSerializationAdapter | undefined {
		return this._serialization;
	}

	/**
	 * Set the current serialization adapter. Pass a `KeyvSerializationAdapter` to enable
	 * custom serialization, or `undefined` to disable serialization entirely.
	 * @param {KeyvSerializationAdapter | undefined} serialization The serialization adapter to set.
	 */
	public set serialization(serialization: KeyvSerializationAdapter | false | undefined) {
		this._serialization = serialization === false ? undefined : serialization;
	}

	/**
	 * Get the current sanitize adapter. Sanitization is disabled by default. To
	 * enable it `sanitize.keys` or `sanitize.namespace` to true or set KeyvSanitizePatterns
	 * to each.
	 * @returns {KeyvSanitizeAdapter} The current sanitize adapter.
	 */
	public get sanitize(): KeyvSanitizeAdapter {
		return this._sanitize;
	}

	/**
	 * Set the sanitize adapter directly and will run sanitization on namespace, including a
	 * namespace kept from the storage adapter, and apply the result to the adapter.
	 * @param {KeyvSanitizeAdapter} value The sanitize adapter to use.
	 */
	public set sanitize(value: KeyvSanitizeAdapter) {
		this._sanitize = value;
		if (this._namespace && this._sanitize.enabled) {
			this._namespace = this.cleanNamespace(this._namespace);
			this._store.namespace = this._namespace;
		}

		this.sanitizeStoreNamespace();
	}

	/**
	 * Get the stats. This is just for this instance
	 * @returns {KeyvStats} The current stats.
	 */
	public get stats(): KeyvStats {
		return this._stats;
	}

	/**
	 * Set the stats. When setting a new instance it will unsubscribe the old listeners
	 * and subscribe the new instance.
	 * @param {KeyvStats} stats The stats instance to set.
	 */
	public set stats(stats: KeyvStats) {
		this._stats.unsubscribe();
		this._stats = stats;
		this._stats.subscribe(this);
	}

	/**
	 * Get whether Keyv checks expiry at its own layer on get/getMany/has/hasMany.
	 * When true (default), expired entries are filtered (and deleted) by Keyv regardless of
	 * the adapter. Set to false to trust the storage adapter to handle expiry on its own.
	 * @returns {boolean} `true` if Keyv checks expiry at its layer.
	 */
	public get checkExpired(): boolean {
		return this._checkExpired;
	}

	/**
	 * Resolves a store to a fully-compliant KeyvStorageAdapter:
	 * 1. If the store declares the v6 `capabilities.expires` contract, use it directly (this takes
	 *    precedence over structural detection, so a full adapter whose async methods aren't written
	 *    with the `async` keyword is not mis-bridged).
	 * 2. If the store implements the full async storage interface (but doesn't declare `expires`),
	 *    treat it as a legacy relative-`ttl` adapter and wrap it in KeyvBridgeAdapter.
	 * 3. If the store is map-like (get/set/delete/has that aren't native `async` functions), wrap it
	 *    in KeyvMemoryAdapter. A store other than a Map is first asked once, through `has`, whether
	 *    it returns promises; if it does, wrap it in KeyvBridgeAdapter instead.
	 * 4. If the store has async get/set/delete/clear, wrap it in KeyvBridgeAdapter.
	 * 5. Otherwise, emit an error and fall back to a default in-memory KeyvMemoryAdapter.
	 *
	 * NOTE: this is used for internal but provided public for custom adapter testing
	 * @param {unknown} store The store to resolve.
	 * @returns {KeyvStorageAdapter} A fully-compliant storage adapter.
	 */
	public resolveStore(store: KeyvAny): KeyvStorageAdapter {
		// A v6 adapter explicitly declaring the absolute-`expires` contract is authoritative and
		// used directly, even when structural detection would classify it as `asyncMap` (e.g. its
		// methods return promises without the `async` keyword). Without this it would be bridged
		// and wrongly handed a relative ttl where its contract expects an absolute `expires`.
		if ((store as KeyvStorageAdapter | undefined)?.capabilities?.expires === true) {
			return store as KeyvStorageAdapter;
		}

		const cap = detectKeyvStorage(store);

		if (cap.store === "keyvStorage") {
			// Full async adapter without the `expires` capability → legacy relative-`ttl` adapter;
			// the bridge converts the absolute `expires` back to a ttl before delegating.
			return new KeyvBridgeAdapter(store as KeyvBridgeStore);
		}

		if (cap.store === "mapLike") {
			// Map-like only means the methods aren't native `async` functions. They can still return
			// promises, so unless the store is a Map, ask it once which kind it is.
			if (!(store instanceof Map) && returnsPromise(store as KeyvMapType)) {
				return new KeyvBridgeAdapter(store as KeyvBridgeStore);
			}

			return new KeyvMemoryAdapter(store as KeyvMapType);
		}

		if (cap.store === "asyncMap") {
			return new KeyvBridgeAdapter(store as KeyvBridgeStore);
		}

		this.emit(
			KeyvEvents.ERROR,
			new Error(
				"Could not use the provided storage adapter, falling back to KeyvMemoryAdapter with Map",
			),
		);
		return new KeyvMemoryAdapter(new Map());
	}

	/**
	 * Sets the storage adapter by resolving it via {@link resolveStore}, then wires up
	 * error forwarding and namespace propagation. Keyv's namespace, when set, is applied to the
	 * adapter. Without one, the adapter keeps the namespace it was configured with.
	 *
	 * Keyv does not forward errors from the replaced adapter and does not disconnect it. Before you
	 * replace an adapter, let its pending operations finish and attach your own `error` listener to
	 * it. Disconnect it after the replacement.
	 * @param {KeyvStorageAdapter | Map<any, any> | any} store The storage adapter to set.
	 */
	public setStore(store: KeyvStorageAdapter | KeyvMapAny): void {
		const nextStore = this.resolveStore(store);
		const previousStore = this._store;
		if (previousStore === nextStore) {
			let attachedSameStore = false;
			let swappedPreviousListener: ((error: KeyvAny) => void) | undefined;
			let swappedNextListener: ((error: KeyvAny) => void) | undefined;
			const expectedListenerBefore = this._onStoreError;
			const detach = nextStore.off ?? nextStore.removeListener;

			if (typeof nextStore.on === "function") {
				const listenersFn = (nextStore as { listeners?: (event: string) => unknown[] }).listeners;
				if (typeof listenersFn === "function") {
					if (!listenersFn.call(nextStore, KeyvEvents.ERROR).includes(this._onStoreError)) {
						try {
							nextStore.on(KeyvEvents.ERROR, this._onStoreError);
							attachedSameStore = true;
						} catch (error) {
							if (this._onStoreError === expectedListenerBefore && typeof detach === "function") {
								try {
									detach.call(nextStore, KeyvEvents.ERROR, this._onStoreError);
								} catch {
									// Preserve the original registration error.
								}
							}

							throw error;
						}

						if (this._onStoreError !== expectedListenerBefore) {
							if (typeof detach === "function") {
								detach.call(nextStore, KeyvEvents.ERROR, expectedListenerBefore);
							}

							return;
						}
					}
				} else if (typeof detach === "function") {
					swappedPreviousListener = this._onStoreError;
					swappedNextListener = this.createStoreErrorListener();
					this._onStoreError = swappedNextListener;
					try {
						nextStore.on(KeyvEvents.ERROR, swappedNextListener);
					} catch (error) {
						if (this._onStoreError === swappedNextListener) {
							this._onStoreError = swappedPreviousListener;
						}

						try {
							detach.call(nextStore, KeyvEvents.ERROR, swappedNextListener);
						} catch {
							// Preserve the original registration error.
						}

						if (this._onStoreError !== swappedPreviousListener) {
							try {
								detach.call(nextStore, KeyvEvents.ERROR, swappedPreviousListener);
							} catch {
								// Preserve the original registration error.
							}
						}

						throw error;
					}

					if (this._onStoreError !== swappedNextListener) {
						detach.call(nextStore, KeyvEvents.ERROR, swappedNextListener);
						detach.call(nextStore, KeyvEvents.ERROR, swappedPreviousListener);
						return;
					}
				}
			}

			const activeListener = swappedNextListener ?? expectedListenerBefore;
			try {
				if (this._namespace !== undefined) {
					this._store.namespace = this._namespace;
				} else {
					this.sanitizeStoreNamespace();
				}
			} catch (error) {
				if (swappedPreviousListener && swappedNextListener && typeof detach === "function") {
					if (this._onStoreError === swappedNextListener) {
						this._onStoreError = swappedPreviousListener;
					}

					try {
						detach.call(nextStore, KeyvEvents.ERROR, swappedNextListener);
					} catch {
						// Preserve the original namespace error.
					}

					if (this._onStoreError !== swappedPreviousListener) {
						try {
							detach.call(nextStore, KeyvEvents.ERROR, swappedPreviousListener);
						} catch {
							// Preserve the original namespace error.
						}
					}
				} else if (attachedSameStore && typeof detach === "function") {
					try {
						detach.call(nextStore, KeyvEvents.ERROR, expectedListenerBefore);
					} catch {
						// Preserve the original namespace error.
					}
				}

				throw error;
			}

			if (this._onStoreError !== activeListener) {
				if (typeof detach === "function") {
					detach.call(nextStore, KeyvEvents.ERROR, activeListener);
					if (swappedPreviousListener) {
						detach.call(nextStore, KeyvEvents.ERROR, swappedPreviousListener);
					}
				}

				return;
			}

			if (swappedPreviousListener && typeof detach === "function") {
				detach.call(nextStore, KeyvEvents.ERROR, swappedPreviousListener);
			}

			return;
		}

		const previousListener = this._onStoreError;
		const nextListener = this.createStoreErrorListener();
		const rollbackNext = nextStore.off ?? nextStore.removeListener;
		const detachPrevious = previousStore?.off ?? previousStore?.removeListener;
		let attachedNext = false;

		let previousWrapped: unknown;
		let nextWrapped: unknown;
		try {
			previousWrapped = (previousStore as { store?: unknown } | undefined)?.store;
			nextWrapped = (nextStore as { store?: unknown }).store;
		} catch {
			previousWrapped = undefined;
			nextWrapped = undefined;
		}

		this._store = nextStore;
		this._onStoreError = nextListener;

		if (typeof nextStore.on === "function") {
			const previousPending = this._pendingSharedStoreError;
			const sharedPending =
				previousWrapped !== undefined && previousWrapped === nextWrapped
					? {
							previousListener,
							nextListener,
							suppressedErrors: [] as unknown[],
						}
					: undefined;
			if (sharedPending) {
				this._pendingSharedStoreError = sharedPending;
			}

			try {
				nextStore.on(KeyvEvents.ERROR, nextListener);
				attachedNext = true;
			} catch (error) {
				const stillCurrent = this._onStoreError === nextListener;
				if (stillCurrent) {
					this._store = previousStore;
					this._onStoreError = previousListener;
				}

				if (typeof rollbackNext === "function") {
					try {
						rollbackNext.call(nextStore, KeyvEvents.ERROR, nextListener);
					} catch {
						// Preserve the original registration error.
					}
				}

				if (!stillCurrent && previousStore && typeof detachPrevious === "function") {
					try {
						detachPrevious.call(previousStore, KeyvEvents.ERROR, previousListener);
					} catch {
						// Preserve the original registration error.
					}
				}

				throw error;
			} finally {
				if (sharedPending && this._pendingSharedStoreError === sharedPending) {
					this._pendingSharedStoreError = previousPending;
				}
			}

			if (this._onStoreError !== nextListener) {
				if (typeof rollbackNext === "function") {
					rollbackNext.call(nextStore, KeyvEvents.ERROR, nextListener);
				}

				if (previousStore && typeof detachPrevious === "function") {
					detachPrevious.call(previousStore, KeyvEvents.ERROR, previousListener);
				}

				return;
			}
		}

		try {
			if (this._namespace !== undefined) {
				this._store.namespace = this._namespace;
			} else {
				this.sanitizeStoreNamespace();
			}
		} catch (error) {
			const stillCurrent = this._onStoreError === nextListener;
			if (stillCurrent) {
				this._store = previousStore;
				this._onStoreError = previousListener;
			}

			if (attachedNext && typeof rollbackNext === "function") {
				try {
					rollbackNext.call(nextStore, KeyvEvents.ERROR, nextListener);
				} catch {
					// Preserve the original namespace error.
				}
			}

			if (!stillCurrent && previousStore && typeof detachPrevious === "function") {
				try {
					detachPrevious.call(previousStore, KeyvEvents.ERROR, previousListener);
				} catch {
					// Preserve the original namespace error.
				}
			}

			throw error;
		}

		if (this._onStoreError !== nextListener) {
			if (attachedNext && typeof rollbackNext === "function") {
				rollbackNext.call(nextStore, KeyvEvents.ERROR, nextListener);
			}

			if (previousStore && typeof detachPrevious === "function") {
				detachPrevious.call(previousStore, KeyvEvents.ERROR, previousListener);
			}

			return;
		}

		if (previousStore && typeof detachPrevious === "function") {
			detachPrevious.call(previousStore, KeyvEvents.ERROR, previousListener);
		}
	}

	/**
	 * Sets the default TTL. A value of zero or less, or `undefined`, means that there is no
	 * default TTL. This is different from a TTL of zero or less on {@link set}, which deletes
	 * the key.
	 * @param {number | undefined} ttl The default TTL to set in milliseconds.
	 */
	public setTtl(ttl?: number): void {
		if (typeof ttl === "number" && ttl <= 0) {
			this._ttl = undefined;
			return;
		}

		this._ttl = ttl;
	}

	/**
	 * Get the value of a key. If an array of keys is passed in it will return an array of values
	 * delegating to {@link getMany}.
	 * @param {string | string[]} key passing in a single key or multiple as an array
	 * @returns {Promise<Value | undefined | Array<Value | undefined>>} the value of the key, or
	 * `undefined` if the key does not exist or is expired. When an array of keys is passed in it
	 * returns an array of values in the same order (with `undefined` for missing keys).
	 */
	public async get<Value = GenericValue>(key: string): Promise<Value | undefined>;
	public async get<Value = GenericValue>(key: string[]): Promise<Array<Value | undefined>>;
	public async get<Value = GenericValue>(
		key: string | string[],
	): Promise<Value | undefined | Array<Value | undefined>> {
		const isArray = Array.isArray(key);

		if (isArray) {
			return this.getMany<Value>(key as string[]);
		}

		key = this._sanitize.enabled ? this._sanitize.cleanKey(key as string) : (key as string);
		if (key === "") {
			return undefined;
		}

		await this.hookWithDeprecated(KeyvHooks.BEFORE_GET, { key });
		// biome-ignore lint/suspicious/noImplicitAnyLet: need to fix
		let rawData;
		try {
			rawData = await this._store.get<Value>(key as string);
		} catch (error) {
			this.emit(KeyvEvents.ERROR, error);
			this.emitTelemetry(KeyvEvents.STAT_ERROR, key as string);
			await this.hookWithDeprecated(KeyvHooks.AFTER_GET, { key, value: undefined });
			return undefined;
		}

		let data: KeyvValue<Value> | undefined;
		if (this._checkExpired) {
			[data] = await this.decodeWithExpire<Value>(key as string, rawData);
		} else {
			data = await this.decode<Value>(rawData);
		}

		if (data === undefined) {
			await this.hookWithDeprecated(KeyvHooks.AFTER_GET, {
				key,
				value: undefined,
			});
			this.emitTelemetry(KeyvEvents.STAT_MISS, key as string);
			return undefined;
		}

		await this.hookWithDeprecated(KeyvHooks.AFTER_GET, {
			key,
			value: data,
		});
		this.emitTelemetry(KeyvEvents.STAT_HIT, key as string);
		return data.value;
	}

	/**
	 * Reads many keys from the store, preferring its native `getMany` and falling back to parallel
	 * single `get`s when an adapter does not implement it. A directly-used v6 adapter is not
	 * structurally required to provide `getMany` (the bridge and memory adapters always do), so
	 * this keeps `getMany`/`getManyRaw` working regardless of the resolved adapter.
	 * @param keys - the keys to read
	 * @returns the raw store results in the same order as `keys`
	 */
	private async storeGetMany<Value>(
		keys: string[],
	): Promise<Array<KeyvStorageGetResult<Value | undefined>>> {
		if (typeof this._store.getMany === "function") {
			return this._store.getMany<Value>(keys);
		}

		return Promise.all(keys.map(async (key) => this._store.get<Value>(key)));
	}

	/**
	 * Runs a batch operation without the keys or entries whose key is empty, then returns its results
	 * in the original order with `fallback` for each empty key. As with the single-key methods, an
	 * empty key never reaches hooks, telemetry or the store.
	 * @param items - the keys or entries of the batch
	 * @param fallback - the result for an item whose key is empty
	 * @param run - runs the batch operation on the items whose key is not empty
	 * @returns one result per item, in the same order as `items`
	 */
	private async skipEmptyKeys<Item extends string | { key: string }, Result>(
		items: Item[],
		fallback: Result,
		run: (items: Item[]) => Promise<Result[]>,
	): Promise<Result[]> {
		const isEmpty = (item: Item) => (typeof item === "string" ? item : item.key) === "";
		const kept = items.filter((item) => !isEmpty(item));
		if (kept.length === items.length) {
			return run(items);
		}

		const results = kept.length > 0 ? await run(kept) : [];
		let next = 0;
		return items.map((item) => (isEmpty(item) ? fallback : results[next++]));
	}

	/**
	 * Get many values for an array of keys.
	 * @param {string[]} keys the keys to get
	 * @returns {Promise<Array<Value | undefined>>} an array of values in the same order as the
	 * keys, with `undefined` for keys that do not exist or are expired.
	 */
	public async getMany<Value = GenericValue>(keys: string[]): Promise<Array<Value | undefined>> {
		keys = this._sanitize.enabled ? this._sanitize.cleanKeys(keys) : keys;
		return this.skipEmptyKeys(keys, undefined, async (keys) => {
			await this.hookWithDeprecated(KeyvHooks.BEFORE_GET_MANY, { keys });

			let rawData: Array<KeyvStorageGetResult<Value | undefined>>;
			try {
				rawData = await this.storeGetMany<Value>(keys);
			} catch (error) {
				this.emit(KeyvEvents.ERROR, error);
				this.emitTelemetry(KeyvEvents.STAT_ERROR, keys);
				const failed: Array<Value | undefined> = keys.map(() => undefined);
				await this.hookWithDeprecated(KeyvHooks.AFTER_GET_MANY, failed);
				return failed;
			}

			let deserialized: Array<KeyvValue<Value> | undefined>;
			if (this._checkExpired) {
				deserialized = await this.decodeWithExpire<Value>(keys, rawData as unknown[]);
			} else {
				deserialized = await Promise.all(
					(rawData as unknown[]).map(async (row) => this.decode<Value>(row)),
				);
			}

			const result: Array<Value | undefined> = deserialized.map((row) =>
				row !== undefined ? row.value : undefined,
			);

			await this.hookWithDeprecated(KeyvHooks.AFTER_GET_MANY, result);
			for (let i = 0; i < result.length; i++) {
				if (result[i] === undefined) {
					this.emitTelemetry(KeyvEvents.STAT_MISS, keys[i]);
				} else {
					this.emitTelemetry(KeyvEvents.STAT_HIT, keys[i]);
				}
			}

			return result as Array<Value | undefined>;
		});
	}

	/**
	 * Get the raw value of a key. This is the replacement for setting raw to true in the get() method.
	 * @param {string} key the key to get
	 * @returns {Promise<KeyvStorageGetResult<Value>>} will return a KeyvStorageGetResult<Value> or undefined
	 * if the key does not exist or is expired.
	 */
	public async getRaw<Value = GenericValue>(key: string): Promise<KeyvStorageGetResult<Value>> {
		key = this._sanitize.enabled ? this._sanitize.cleanKey(key) : key;
		if (key === "") {
			return undefined;
		}

		await this.hookWithDeprecated(KeyvHooks.BEFORE_GET_RAW, { key });
		let rawData: KeyvStorageGetResult<Value>;
		try {
			rawData = await this._store.get<Value>(key);
		} catch (error) {
			this.emit(KeyvEvents.ERROR, error);
			this.emitTelemetry(KeyvEvents.STAT_ERROR, key);
			await this.hookWithDeprecated(KeyvHooks.AFTER_GET_RAW, { key, value: undefined });
			return undefined;
		}

		let data: KeyvValue<Value> | undefined;
		if (this._checkExpired) {
			[data] = await this.decodeWithExpire<Value>(key, rawData);
		} else {
			data = await this.decode<Value>(rawData);
		}

		if (data === undefined) {
			await this.hookWithDeprecated(KeyvHooks.AFTER_GET_RAW, {
				key,
				value: undefined,
			});
			this.emitTelemetry(KeyvEvents.STAT_MISS, key);
			return undefined;
		}

		this.emitTelemetry(KeyvEvents.STAT_HIT, key);

		await this.hookWithDeprecated(KeyvHooks.AFTER_GET_RAW, {
			key,
			value: data,
		});

		return data;
	}

	/**
	 * Get the raw values of many keys. This is the replacement for setting raw to true in the getMany() method.
	 * @param {string[]} keys the keys to get
	 * @returns {Promise<Array<KeyvStorageGetResult<Value>>>} will return an array of KeyvStorageGetResult<Value> or undefined if the key does not exist or is expired.
	 */
	public async getManyRaw<Value = GenericValue>(
		keys: string[],
	): Promise<Array<KeyvStorageGetResult<Value>>> {
		/* v8 ignore next -- @preserve */
		keys = this._sanitize.enabled ? this._sanitize.cleanKeys(keys) : keys;
		return this.skipEmptyKeys(keys, undefined, async (keys) => {
			await this.hookWithDeprecated(KeyvHooks.BEFORE_GET_MANY_RAW, { keys });

			if (keys.length === 0) {
				const result: Array<KeyvStorageGetResult<Value>> = [];
				await this.hookWithDeprecated(KeyvHooks.AFTER_GET_MANY_RAW, {
					keys,
					values: result,
				});
				return result;
			}

			let rawData: Array<KeyvStorageGetResult<Value | undefined>>;
			try {
				rawData = await this.storeGetMany<Value>(keys);
			} catch (error) {
				this.emit(KeyvEvents.ERROR, error);
				this.emitTelemetry(KeyvEvents.STAT_ERROR, keys);
				const failed: Array<KeyvStorageGetResult<Value>> = keys.map(() => undefined);
				await this.hookWithDeprecated(KeyvHooks.AFTER_GET_MANY_RAW, { keys, values: failed });
				return failed;
			}

			let result: Array<KeyvValue<Value> | undefined>;
			if (this._checkExpired) {
				result = await this.decodeWithExpire<Value>(keys, rawData as unknown[]);
			} else {
				result = await Promise.all(
					(rawData as unknown[]).map(async (row) => this.decode<Value>(row)),
				);
			}

			// Add in hits and misses
			for (let i = 0; i < result.length; i++) {
				if (result[i] === undefined) {
					this.emitTelemetry(KeyvEvents.STAT_MISS, keys[i]);
				} else {
					this.emitTelemetry(KeyvEvents.STAT_HIT, keys[i]);
				}
			}

			// Trigger the after get many raw hook
			await this.hookWithDeprecated(KeyvHooks.AFTER_GET_MANY_RAW, {
				keys,
				values: result,
			});
			return result as Array<KeyvStorageGetResult<Value>>;
		});
	}

	/**
	 * Set an item to the store. A `ttl` of zero or less means that the entry is already expired:
	 * Keyv deletes the key and does not write the value.
	 * @param {string} key the key to use
	 * @param {Value} value the value of the key
	 * @param {number} [ttl] time to live in milliseconds. Overrides the instance-level `ttl`.
	 * Use `undefined` for the instance-level `ttl`, and `Infinity` for no expiry.
	 * @returns {Promise<boolean>} `true` if it was set successfully, or if the key was deleted
	 * because the `ttl` was zero or less. `false` on failure.
	 */
	public async set<Value = GenericValue>(
		key: string,
		value: Value,
		ttl?: number,
	): Promise<boolean> {
		key = this._sanitize.enabled ? this._sanitize.cleanKey(key) : key;
		if (key === "") {
			return false;
		}

		const data = { key, value, ttl };
		await this.hookWithDeprecated(KeyvHooks.BEFORE_SET, data);

		data.ttl = resolveTtl(data.ttl, this._ttl);

		if (isTtlExpired(data.ttl)) {
			// The entry is already expired. Delete the key so that an earlier value does not stay.
			// Keyv does not write the value, thus it does not examine the value.
			const notDeleted = await this.deleteExpired([data.key], false);
			await this.hookWithDeprecated(KeyvHooks.AFTER_SET, { key, value: undefined, ttl });
			return notDeleted.length === 0;
		}

		if (typeof data.value === "symbol") {
			this.emit(KeyvEvents.ERROR, "symbol cannot be serialized");
			this.emitTelemetry(KeyvEvents.STAT_ERROR, key);
			return false;
		}

		const expires = calculateExpires(data.ttl);

		const formattedValue = { value: data.value, expires };

		let result = true;
		let encodedValue: unknown = formattedValue;

		try {
			encodedValue = await this.encode(formattedValue);
			result = await this._store.set(data.key, encodedValue, expires);
		} catch (error) {
			result = false;
			this.emit(KeyvEvents.ERROR, error);
			this.emitTelemetry(KeyvEvents.STAT_ERROR, key);
		}

		await this.hookWithDeprecated(KeyvHooks.AFTER_SET, {
			key,
			value: encodedValue,
			ttl,
		});

		if (result) {
			this.emitTelemetry(KeyvEvents.STAT_SET, key);
		}

		return result;
	}

	/**
	 * Set many items to the store. An entry with a `ttl` of zero or less is already expired: Keyv
	 * deletes its key and does not write its value. When a key is in more than one entry, the last
	 * entry for that key decides if the key is written or deleted.
	 * @param {Array<KeyvEntry<Value>>} entries the entries to set
	 * @returns {Promise<boolean[]>} an array of booleans, one per entry: `true` if it was set
	 * successfully, or if its key was deleted because the `ttl` was zero or less. `false` on failure.
	 */
	public async setMany<Value = GenericValue>(entries: KeyvEntry<Value>[]): Promise<boolean[]> {
		entries = entries.map((e) => ({
			...e,
			key: this._sanitize.enabled ? this._sanitize.cleanKey(e.key) : e.key,
		}));
		return this.skipEmptyKeys(entries, false, async (entries) => {
			const data = { entries };
			await this.hookWithDeprecated(KeyvHooks.BEFORE_SET_MANY, data);
			entries = data.entries;

			const ttls = entries.map((entry) => resolveTtl(entry.ttl, this._ttl));

			// The keys to delete: each key whose last entry is already expired.
			const expiredKeys = new Set<string>();
			for (const [index, entry] of entries.entries()) {
				if (isTtlExpired(ttls[index])) {
					expiredKeys.add(entry.key);
				} else {
					expiredKeys.delete(entry.key);
				}
			}

			// The entries to write. An entry is not written when it is expired, or when a later entry
			// for the same key is expired.
			const liveIndexes: number[] = [];
			for (const [index, entry] of entries.entries()) {
				if (!isTtlExpired(ttls[index]) && !expiredKeys.has(entry.key)) {
					liveIndexes.push(index);
				}
			}

			let results: boolean[] = entries.map(() => true);

			// Do not call the store when each entry is expired: there is nothing to write.
			if (liveIndexes.length > 0 || entries.length === 0) {
				const liveKeys = liveIndexes.map((index) => entries[index].key);

				try {
					const serializedEntries = await Promise.all(
						liveIndexes.map(async (index) => {
							const { key, value } = entries[index];
							const expires = calculateExpires(ttls[index]);

							/* v8 ignore next -- @preserve */
							if (typeof value === "symbol") {
								this.emit(KeyvEvents.ERROR, "symbol cannot be serialized");
								this.emitTelemetry(KeyvEvents.STAT_ERROR, key);
								throw new Error("symbol cannot be serialized");
							}

							const formattedValue = { value, expires };
							const encodedValue = await this.encode(formattedValue);
							return { key, value: encodedValue, expires };
						}),
					);
					// biome-ignore lint/style/noNonNullAssertion: guaranteed by resolveStore
					const storeResult = await this._store.setMany!(serializedEntries);
					if (Array.isArray(storeResult)) {
						if (liveIndexes.length === entries.length) {
							results = storeResult as boolean[];
						} else {
							for (const [position, index] of liveIndexes.entries()) {
								results[index] = storeResult[position] as boolean;
							}
						}
					}

					this.emitTelemetry(KeyvEvents.STAT_SET, liveKeys);
				} catch (error) {
					this.emit(KeyvEvents.ERROR, error);
					this.emitTelemetry(KeyvEvents.STAT_ERROR, liveKeys);

					for (const index of liveIndexes) {
						results[index] = false;
					}
				}
			}

			if (expiredKeys.size > 0) {
				const notDeleted = new Set(await this.deleteExpired([...expiredKeys], true));
				for (const [index, entry] of entries.entries()) {
					if (notDeleted.has(entry.key)) {
						results[index] = false;
					}
				}
			}

			await this.hookWithDeprecated(KeyvHooks.AFTER_SET_MANY, { entries, values: results });

			return results;
		});
	}

	/**
	 * Set a raw value to the store without wrapping or serialization. This is the write-side counterpart to getRaw().
	 * The value should be a KeyvValue object with { value, expires? }. If you need TTL-based expiration,
	 * set `expires` on the value directly (e.g. `{ value: 'bar', expires: Date.now() + 60000 }`).
	 * The store-level expiry is derived automatically from `value.expires`, rounded up to a whole millisecond
	 * (a non-finite `expires` means no store-level expiry).
	 * @param {string} key the key to set
	 * @param {KeyvValue<Value>} value the raw value envelope to store
	 * @returns {Promise<boolean>} `true` if it was set successfully, `false` on failure.
	 */
	public async setRaw<Value = GenericValue>(
		key: string,
		value: KeyvValue<Value>,
	): Promise<boolean> {
		key = this._sanitize.enabled ? this._sanitize.cleanKey(key) : key;
		if (key === "") {
			return false;
		}

		const data = { key, value };
		await this.hookWithDeprecated(KeyvHooks.BEFORE_SET_RAW, data);

		// `expires` is the canonical value passed to the store, in whole milliseconds; `ttl` is
		// derived only for the public AFTER_SET_RAW hook payload below.
		const expires = toStoreExpires(data.value.expires);
		const ttl = ttlFromExpires(expires);

		let result = true;

		try {
			const encodedValue = await this.encode(data.value);
			const storeResult = await this._store.set(data.key, encodedValue, expires);

			if (typeof storeResult === "boolean") {
				result = storeResult;
			}
		} catch (error) {
			result = false;
			this.emit(KeyvEvents.ERROR, error);
			this.emitTelemetry(KeyvEvents.STAT_ERROR, key);
		}

		await this.hookWithDeprecated(KeyvHooks.AFTER_SET_RAW, {
			key,
			value: data.value,
			ttl,
		});

		if (result) {
			this.emitTelemetry(KeyvEvents.STAT_SET, key);
		}

		return result;
	}

	/**
	 * Set many raw values to the store without wrapping or serialization. This is the write-side counterpart to getManyRaw().
	 * Each entry's value should be a KeyvValue object with { value, expires? }. If you need TTL-based expiration,
	 * set `expires` on each value directly. The store-level expiry is derived automatically from `value.expires`,
	 * rounded up to a whole millisecond (a non-finite `expires` means no store-level expiry).
	 * @param {KeyvEntry<KeyvValue<Value>>[]} entries the raw entries to set
	 * @returns {Promise<boolean[]>} an array of booleans, one per entry: `true` if set successfully, `false` on failure.
	 */
	public async setManyRaw<Value = GenericValue>(
		entries: KeyvEntry<KeyvValue<Value>>[],
	): Promise<boolean[]> {
		entries = entries.map((e) => ({
			...e,
			/* v8 ignore next -- @preserve */
			key: this._sanitize.enabled ? this._sanitize.cleanKey(e.key) : e.key,
		}));
		return this.skipEmptyKeys(entries, false, async (entries) => {
			let results: boolean[] = [];

			await this.hookWithDeprecated(KeyvHooks.BEFORE_SET_MANY_RAW, { entries });

			try {
				const rawEntries = await Promise.all(
					entries.map(async ({ key, value }) => {
						const encodedValue = await this.encode(value);
						return { key, value: encodedValue, expires: toStoreExpires(value.expires) };
					}),
				);
				const storeResult = await this._store.setMany(rawEntries);
				results = Array.isArray(storeResult) ? (storeResult as boolean[]) : entries.map(() => true);
				this.emitTelemetry(
					KeyvEvents.STAT_SET,
					entries.map((e) => e.key),
				);
			} catch (error) {
				this.emit(KeyvEvents.ERROR, error);
				this.emitTelemetry(
					KeyvEvents.STAT_ERROR,
					entries.map((e) => e.key),
				);

				results = entries.map(() => false);
			}

			await this.hookWithDeprecated(KeyvHooks.AFTER_SET_MANY_RAW, {
				entries,
				results,
			});

			return results;
		});
	}

	/**
	 * Delete an entry. If an array of keys is passed in it will delete many entries
	 * delegating to {@link deleteMany}.
	 * @param {string} key the key to be deleted
	 * @returns {Promise<boolean>} `true` if the key held a value that had not expired, `false` if it
	 * was missing or expired, or the delete failed. An expired entry is still removed.
	 */
	public async delete(key: string): Promise<boolean>;
	/**
	 * Delete multiple entries
	 * @param {string[]} keys the keys to be deleted
	 * @returns {Promise<boolean[]>} an array of booleans, `true` for each key that held a value that
	 * had not expired.
	 */
	public async delete(keys: string[]): Promise<boolean[]>;
	public async delete(key: string | string[]): Promise<boolean | boolean[]> {
		if (Array.isArray(key)) {
			return this.deleteMany(key);
		}

		key = this._sanitize.enabled ? this._sanitize.cleanKey(key) : key;
		if (key === "") {
			return false;
		}

		const { result } = await this.deleteKey(key);
		return result;
	}

	/**
	 * Delete many items from the store
	 * @param {string[]} keys the keys to be deleted
	 * @returns {Promise<boolean[]>} an array of booleans, `true` for each key that held a value that
	 * had not expired. Expired entries are still removed.
	 */
	public async deleteMany(keys: string[]): Promise<boolean[]> {
		/* v8 ignore next -- @preserve */
		keys = this._sanitize.enabled ? this._sanitize.cleanKeys(keys) : keys;
		return this.skipEmptyKeys(keys, false, async (keys) => (await this.deleteKeys(keys)).results);
	}

	/**
	 * Check if a key exists. If an array of keys is passed in it will check many keys
	 * delegating to {@link hasMany}.
	 * @param {string | string[]} key the key (or keys) to check
	 * @returns {Promise<boolean | boolean[]>} `true` if the key exists, `false` if not. When an
	 * array of keys is passed in it returns an array of booleans in the same order.
	 */
	public async has(key: string[]): Promise<boolean[]>;
	public async has(key: string): Promise<boolean>;
	public async has(key: string | string[]): Promise<boolean | boolean[]> {
		if (Array.isArray(key)) {
			return this.hasMany(key);
		}

		key = this._sanitize.enabled ? this._sanitize.cleanKey(key) : key;
		if (key === "") {
			return false;
		}

		await this.hookWithDeprecated(KeyvHooks.BEFORE_HAS, { key });

		let result = false;
		try {
			if (this._checkExpired) {
				const rawData = await this._store.get(key);
				if (rawData !== undefined && rawData !== null) {
					const [data] = await this.decodeWithExpire(key, rawData);
					result = data !== undefined;
				}
			} else {
				result = await this._store.has(key);
			}
		} catch (error) {
			this.emit(KeyvEvents.ERROR, error);
			this.emitTelemetry(KeyvEvents.STAT_ERROR, key as string);
		}

		await this.hookWithDeprecated(KeyvHooks.AFTER_HAS, { key, value: result });
		return result;
	}

	/**
	 * Check if many keys exist
	 * @param {string[]} keys the keys to check
	 * @returns {Promise<boolean[]>} an array of booleans in the same order as the keys, `true` if the key exists.
	 */
	public async hasMany(keys: string[]): Promise<boolean[]> {
		keys = this._sanitize.enabled ? this._sanitize.cleanKeys(keys) : keys;
		return this.skipEmptyKeys(keys, false, async (keys) => {
			await this.hookWithDeprecated(KeyvHooks.BEFORE_HAS_MANY, { keys });

			let results: boolean[] = [];
			try {
				if (this._checkExpired) {
					// Use storeGetMany (not this._store.getMany directly): a directly-used v6 adapter is
					// not structurally required to implement getMany, and this branch is now the default.
					const rawData = await this.storeGetMany(keys);
					const deserialized = await this.decodeWithExpire(keys, rawData as unknown[]);
					results = deserialized.map((row) => row !== undefined);
				} else {
					results = await this._store.hasMany(keys);
				}
			} catch (error) {
				this.emit(KeyvEvents.ERROR, error);
				this.emitTelemetry(KeyvEvents.STAT_ERROR, keys);
				results = keys.map(() => false);
			}

			await this.hookWithDeprecated(KeyvHooks.AFTER_HAS_MANY, { keys, values: results });
			return results;
		});
	}

	/**
	 * Clear the store. If a namespace is set only entries in that namespace are removed. When the
	 * store can't limit the removal to the namespace, nothing is removed and `error` is emitted.
	 * Emits a `clear` event.
	 * @returns {Promise<void>} resolves once the entries have been cleared.
	 */
	public async clear(): Promise<void> {
		this.emit("clear");

		await this.hook(KeyvHooks.BEFORE_CLEAR, { namespace: this.namespace });

		try {
			await this._store.clear();
		} catch (error) {
			this.emit(KeyvEvents.ERROR, error);
			this.emitTelemetry(KeyvEvents.STAT_ERROR);
		}

		await this.hook(KeyvHooks.AFTER_CLEAR, { namespace: this.namespace });
	}

	/**
	 * Will disconnect the store. This is only available if the store has a disconnect method
	 * @returns {Promise<void>}
	 */
	public async disconnect(): Promise<void> {
		this.emit("disconnect");

		await this.hook(KeyvHooks.BEFORE_DISCONNECT, { namespace: this.namespace });

		try {
			if (this._store.disconnect) {
				await this._store.disconnect();
			}
		} catch (error) {
			this.emit(KeyvEvents.ERROR, error);
		}

		await this.hook(KeyvHooks.AFTER_DISCONNECT, { namespace: this.namespace });
	}

	/**
	 * Iterate over all key-value pairs in the store. Automatically deserializes values,
	 * filters out expired entries, and deletes them from the store.
	 * @returns {AsyncGenerator<Array<string | unknown>, void>} An async generator yielding `[key, value]` pairs.
	 */
	public async *iterator(): AsyncGenerator<[string, KeyvAny], void> {
		/* v8 ignore next 3 -- @preserve */
		if (this._store.iterator === undefined) {
			return;
		}

		try {
			for await (const [key, raw] of this._store.iterator()) {
				const data = await this.decode(raw);
				if (data === undefined) {
					continue;
				}

				if (this._checkExpired && isDataExpired(data)) {
					await this.delete(key as string);
					continue;
				}

				yield [key as string, data.value];
			}
		} catch (error) {
			// Like the other methods: with an `error` listener the iteration ends, without one it rejects.
			this.emit(KeyvEvents.ERROR, error);
			this.emitTelemetry(KeyvEvents.STAT_ERROR);
		}
	}

	/**
	 * Encodes a value for storage. Pipeline: serialize → compress → encrypt.
	 * If serialization is not configured, returns the data as-is, skipping compression. With an
	 * encryption adapter set, it throws instead, since the value can't be encrypted and storing it
	 * unencrypted would defeat the adapter.
	 * @param {KeyvValue<T>} data The value envelope to encode.
	 * @returns {Promise<unknown>} The encoded value.
	 * @throws {Error} If an encryption adapter is set while serialization is disabled.
	 */
	public async encode<T>(data: KeyvValue<T>): Promise<unknown> {
		if (!this._serialization) {
			if (this._encryption?.encrypt) {
				throw new Error(
					"Encryption needs serialization, which is disabled, so Keyv won't store the value unencrypted. Remove `serialization: false` or the encryption adapter.",
				);
			}

			return data;
		}

		let result: string = await this._serialization.stringify(data);

		if (this._compression?.compress) {
			result = await this._compression.compress(result);
		}

		if (this._encryption?.encrypt) {
			result = await this._encryption.encrypt(result);
		}

		return result;
	}

	/**
	 * Decodes a stored value. Pipeline: decrypt → decompress → deserialize (reverse of encode).
	 * If serialization is not configured, returns the data as a KeyvValue or undefined for strings.
	 * @param {unknown} data The raw data from the store.
	 * @returns {Promise<KeyvValue<T> | undefined>} The decoded value envelope, or undefined on failure.
	 */
	public async decode<T>(data: unknown): Promise<KeyvValue<T> | undefined> {
		if (data === undefined || data === null) {
			return undefined;
		}

		if (!this._serialization) {
			if (this._encryption?.decrypt || this._encryption?.encrypt) {
				this.emit(
					KeyvEvents.ERROR,
					new Error(
						"Encryption needs serialization, which is disabled, so Keyv won't read unencrypted values. Remove `serialization: false` or the encryption adapter.",
					),
				);
				return undefined;
			}

			return typeof data === "string" ? undefined : (data as KeyvValue<T>);
		}

		try {
			let result: unknown = data;

			if (this._encryption?.decrypt) {
				if (typeof result !== "string") {
					throw new Error("Encrypted value must be a string.");
				}

				result = await this._encryption.decrypt(result);
			}

			if (this._compression?.decompress) {
				if (typeof result !== "string") {
					throw new Error("Compressed value must be a string.");
				}

				result = await this._compression.decompress(result);
			}

			if (typeof result === "string") {
				return await this._serialization.parse<KeyvValue<T>>(result);
			}

			return result as KeyvValue<T>;
		} catch (error) {
			this.emit(KeyvEvents.ERROR, error);
			return undefined;
		}
	}

	/**
	 * Deserializes raw data from the store, checks for expiry, and deletes expired keys.
	 * Accepts a single key/value or arrays. Returns an array of decoded KeyvValue objects
	 * (undefined for missing or expired entries).
	 * @param {string | string[]} keys the key(s) to process
	 * @param {unknown | unknown[]} rawData the raw data from the store
	 * @returns {Promise<Array<KeyvValue<Value> | undefined>>} decoded values with expired entries removed
	 */
	public async decodeWithExpire<Value>(
		keys: string | string[],
		rawData: unknown | unknown[],
	): Promise<Array<KeyvValue<Value> | undefined>> {
		const keyArray = Array.isArray(keys) ? keys : [keys];
		const dataArray = Array.isArray(keys) ? (rawData as unknown[]) : [rawData];

		const results: Array<KeyvValue<Value> | undefined> = [];

		for (const row of dataArray) {
			if (row === undefined || row === null) {
				results.push(undefined);
				continue;
			}

			const deserialized = await this.decode<Value>(row);

			if (deserialized === undefined || deserialized === null) {
				results.push(undefined);
				continue;
			}

			results.push(deserialized);
		}

		await deleteExpiredKeys(keyArray, results, this);

		return results;
	}

	/**
	 * Deletes the keys of a write that is already expired, with the delete hooks and telemetry.
	 *
	 * Some adapters do not reject when a delete fails: they emit `error` and resolve to `false`,
	 * which is also the result for a key that does not exist. An `error` event has no link to an
	 * operation, thus it can also come from a different call. When the store emits `error` during
	 * the delete, Keyv asks the store which keys it still holds.
	 *
	 * Keyv does not receive the errors of a replaced store. When the store is replaced during the
	 * delete, Keyv cannot confirm the result and reports each key as not deleted.
	 * @param {string[]} keys the keys to delete. They must be sanitized and must not be empty.
	 * @param {boolean} many `true` to delete with {@link deleteKeys}, `false` to delete the one
	 * key with {@link deleteKey}
	 * @returns {Promise<string[]>} the keys that Keyv did not delete
	 */
	private async deleteExpired(keys: string[], many: boolean): Promise<string[]> {
		// Each replacement of the store sets a new listener, also when the same store is set again later.
		const storeListener = this._onStoreError;
		let storeErrors = this._storeErrors;
		const { failed } = many ? await this.deleteKeys(keys) : await this.deleteKey(keys[0]);
		if (failed || this._onStoreError !== storeListener) {
			return keys;
		}

		if (this._storeErrors === storeErrors) {
			return [];
		}

		storeErrors = this._storeErrors;
		try {
			const held = await this._store.hasMany(keys);
			// A second `error` means that the answer of the store is not reliable.
			if (this._onStoreError === storeListener && this._storeErrors === storeErrors) {
				return keys.filter((_key, index) => held[index]);
			}
		} catch (error) {
			this.emit(KeyvEvents.ERROR, error);
		}

		return keys;
	}

	/**
	 * Deletes one key from the store. Fires the delete hooks and the telemetry events.
	 * The key must be sanitized and must not be empty.
	 * @param {string} key the key to delete
	 * @returns `result` is `true` if the key held a value that had not expired. `failed` is `true`
	 * if the store rejected, which `result` does not show.
	 */
	private async deleteKey(key: string): Promise<{ result: boolean; failed: boolean }> {
		await this.hookWithDeprecated(KeyvHooks.BEFORE_DELETE, { key });

		let result = true;
		let failed = false;

		try {
			result = await this._store.delete(key);
		} catch (error) {
			result = false;
			failed = true;
			this.emit(KeyvEvents.ERROR, error);
			this.emitTelemetry(KeyvEvents.STAT_ERROR, key);
		}

		await this.hookWithDeprecated(KeyvHooks.AFTER_DELETE, {
			key,
			value: result,
		});
		this.emitTelemetry(KeyvEvents.STAT_DELETE, key);

		return { result, failed };
	}

	/**
	 * Deletes many keys from the store. Fires the delete hooks and the telemetry events.
	 * The keys must be sanitized and must not be empty.
	 * @param {string[]} keys the keys to delete
	 * @returns `results` has one boolean for each key, `true` if the key held a value that had
	 * not expired. `failed` is `true` if the store rejected, which `results` does not show.
	 */
	private async deleteKeys(keys: string[]): Promise<{ results: boolean[]; failed: boolean }> {
		await this.hookWithDeprecated(KeyvHooks.BEFORE_DELETE_MANY, { keys });
		// Legacy: keep firing BEFORE_DELETE for backward compat
		await this.hookWithDeprecated(KeyvHooks.BEFORE_DELETE, { key: keys });

		let results: boolean[];
		let failed = false;

		try {
			results = await this._store.deleteMany(keys);
			this.emitTelemetry(KeyvEvents.STAT_DELETE, keys);
		} catch (error) {
			failed = true;
			this.emit(KeyvEvents.ERROR, error);
			this.emitTelemetry(KeyvEvents.STAT_ERROR, keys);
			results = keys.map(() => false);
		}

		await this.hookWithDeprecated(KeyvHooks.AFTER_DELETE_MANY, { keys, values: results });
		// Legacy: keep firing AFTER_DELETE for backward compat
		await this.hookWithDeprecated(KeyvHooks.AFTER_DELETE, {
			key: keys,
			value: results,
		});

		return { results, failed };
	}

	/**
	 * Fires a hook under its new name and also under the deprecated alias (if any),
	 * so that integrations still subscribing to the old PRE_/POST_ names keep working.
	 */
	private async hookWithDeprecated(event: string, ...args: KeyvAnyArray): Promise<void> {
		await this.hook(event, ...args);
		const deprecated = deprecatedHookAliases.get(event);
		if (deprecated && this.getHooks(deprecated)?.length) {
			await this.hook(deprecated, ...args);
		}
	}

	/**
	 * Emit a telemetry event for cache operations.
	 * @param {KeyvEvents} event the telemetry event type
	 * @param {string | string[]} [key] the cache key or keys (emits one event per key)
	 */
	private emitTelemetry(event: KeyvEvents, key?: string | string[]): void {
		if (key === undefined) {
			this.emit(event, {
				event: event.replace("stat:", ""),
				namespace: this.namespace,
				timestamp: Date.now(),
			} as KeyvTelemetryEvent);
			return;
		}

		const keys = Array.isArray(key) ? key : [key];
		for (const k of keys) {
			this.emit(event, {
				event: event.replace("stat:", ""),
				key: k,
				namespace: this.namespace,
				timestamp: Date.now(),
			} as KeyvTelemetryEvent);
		}
	}

	/**
	 * Merges the overloaded constructor arguments into a single KeyvOptions object.
	 */
	private static resolveOptions(
		store?: KeyvStorageAdapter | KeyvOptions,
		options?: Omit<KeyvOptions, "store">,
	): KeyvOptions {
		options ??= {};
		// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
		store ??= {} as KeyvOptions;
		const merged: KeyvOptions = { ...options };
		if (store && (store as KeyvStorageAdapter).get) {
			merged.store = store as KeyvStorageAdapter;
		} else {
			Object.assign(merged, store);
		}

		return merged;
	}

	/**
	 * Initializes the serialization adapter from options.
	 */
	private initSerialization(options: KeyvOptions): void {
		if (options.serialization === false) {
			this._serialization = undefined;
		} else {
			this._serialization = options.serialization ?? new KeyvJsonSerializer();
		}
	}

	/**
	 * Initializes the sanitization handler from options.
	 */
	private initSanitize(options: KeyvOptions): void {
		const sanitize = new KeyvSanitize();
		if (options.sanitize) {
			sanitize.updateOptions(options.sanitize);
		}

		this._sanitize = sanitize;
	}

	/**
	 * Initializes the stats manager from options.
	 */
	private initStats(options: KeyvOptions): void {
		this._stats = new KeyvStats({
			emitter: this,
			enabled: options.stats ?? false,
		});
	}

	/**
	 * Initializes the namespace, applying sanitization if enabled.
	 */
	private initNamespace(namespace?: string): void {
		this._namespace = namespace;
		if (this._namespace && this._sanitize.enabled) {
			this._namespace = this.cleanNamespace(this._namespace);
		}
	}

	/**
	 * Sanitizes a namespace. When sanitizing leaves nothing, it returns {@link emptiedNamespace} so
	 * the instance keeps a namespace of its own.
	 */
	private cleanNamespace(namespace: string): string {
		return this._sanitize.cleanNamespace(namespace) || emptiedNamespace;
	}

	/**
	 * Sanitizes the namespace kept from the storage adapter when Keyv has none of its own.
	 */
	private sanitizeStoreNamespace(): void {
		if (this._namespace === undefined && this._store.namespace && this._sanitize.enabled) {
			this._store.namespace = this.cleanNamespace(this._store.namespace);
		}
	}
}

export default Keyv;
