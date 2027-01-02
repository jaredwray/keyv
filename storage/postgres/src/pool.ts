import { Buffer } from "node:buffer";
import pg, { type Pool, type PoolConfig } from "pg";

type CachedPool = {
	pool: Pool;
	refs: number;
};

/** Receives an error that `pg` emits on a pool. */
export type PoolErrorListener = (error: Error) => void;

/**
 * The `error` listeners of each pool. The pool has a `WeakRef` to each listener. Thus the
 * garbage collector can remove an adapter that did not disconnect.
 */
const poolErrorListeners = new WeakMap<Pool, Set<WeakRef<PoolErrorListener>>>();

/**
 * Removes the `WeakRef` of a listener after the garbage collector removed the listener. A test
 * cannot start the garbage collector, so the coverage report ignores the callback.
 */
/* v8 ignore start -- @preserve */
const collectedListeners = new FinalizationRegistry<() => void>((remove) => {
	remove();
});
/* v8 ignore stop -- @preserve */

/**
 * Creates a `pg.Pool` with one `error` listener. `pg` emits `error` on the pool when an idle
 * connection fails, for example when the server closes it. Node.js throws an `error` event
 * that has no listener, and that stops the process. The listener sends the error to the
 * listeners from {@link onPoolError}.
 * @param {string} uri - The PostgreSQL connection URI.
 * @param {PoolConfig} options - The pool configuration.
 * @returns {Pool} The new pool.
 */
function createPool(uri: string, options: PoolConfig): Pool {
	const created = new pg.Pool({ connectionString: uri, ...options });
	const listeners = new Set<WeakRef<PoolErrorListener>>();
	poolErrorListeners.set(created, listeners);
	created.on("error", (error: Error) => {
		for (const reference of listeners) {
			reference.deref()?.(error);
		}
	});
	return created;
}

/**
 * Adds a listener for the errors that `pg` emits on a pool from {@link pool}. The pool does not
 * keep the listener alive, so the caller must keep a reference to it.
 * @param {Pool} connection - A pool that {@link pool} returned.
 * @param {PoolErrorListener} listener - The function that receives each error.
 * @returns {() => void} A function that removes the listener.
 */
export const onPoolError = (connection: Pool, listener: PoolErrorListener): (() => void) => {
	const listeners = poolErrorListeners.get(connection) as Set<WeakRef<PoolErrorListener>>;
	const reference = new WeakRef(listener);
	const remove = () => {
		listeners.delete(reference);
	};

	listeners.add(reference);
	collectedListeners.register(listener, remove, reference);
	return () => {
		collectedListeners.unregister(reference);
		remove();
	};
};

/**
 * Serializes a pool configuration value into a canonical cache key fragment.
 * Returns `undefined` when the value contains functions, symbols, non-finite numbers,
 * circular references, or non-plain objects such as custom TLS contexts, so callers
 * bypass shared pool caching instead of colliding on dropped fields.
 */
function serializeCacheValue(value: unknown, seen: Set<object>): string | undefined {
	if (value === null || typeof value === "boolean" || typeof value === "string") {
		return JSON.stringify(value);
	}

	if (typeof value === "number") {
		return Number.isFinite(value) ? JSON.stringify(value) : undefined;
	}

	if (typeof value !== "object") {
		return undefined;
	}

	if (seen.has(value)) {
		return undefined;
	}

	if (Buffer.isBuffer(value)) {
		return `{"$buffer":${JSON.stringify(value.toString("base64"))}}`;
	}

	if (Array.isArray(value)) {
		seen.add(value);
		const items: string[] = [];
		for (const item of value) {
			const serialized = serializeCacheValue(item, seen);
			if (serialized === undefined) {
				seen.delete(value);
				return undefined;
			}

			items.push(serialized);
		}

		seen.delete(value);
		return `[${items.join(",")}]`;
	}

	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) {
		return undefined;
	}

	if (Object.getOwnPropertySymbols(value).length > 0) {
		return undefined;
	}

	seen.add(value);
	const record = value as Record<string, unknown>;
	const entries: string[] = [];
	for (const key of Object.keys(record).sort()) {
		const entryValue = record[key];
		if (entryValue === undefined) {
			continue;
		}

		const serialized = serializeCacheValue(entryValue, seen);
		if (serialized === undefined) {
			seen.delete(value);
			return undefined;
		}

		entries.push(`${JSON.stringify(key)}:${serialized}`);
	}

	seen.delete(value);
	return `{${entries.join(",")}}`;
}

/**
 * Generates a deterministic cache key from a URI and pool configuration, or `undefined`
 * when the configuration contains values that cannot be serialized safely for sharing.
 * @param {string} uri - The PostgreSQL connection URI.
 * @param {PoolConfig} options - The pool configuration to fold into the key.
 * @returns {string | undefined} A stable cache key, or `undefined` to bypass pool sharing.
 */
function getCacheKey(uri: string, options: PoolConfig): string | undefined {
	const serialized = serializeCacheValue(options, new Set<object>());
	return serialized === undefined ? undefined : `${uri}::${serialized}`;
}

/**
 * Creates a manager for PostgreSQL connection pools with explicit lifecycle control.
 * Pools are shared by URI + config — multiple adapter instances connecting
 * to the same database with the same configuration reuse a single pg.Pool.
 * Configurations with functions or non-plain objects bypass sharing and receive a dedicated pool.
 * Each `getPool` call takes a reference; `endPool` or `releasePool` releases one. The underlying
 * pool is closed only when the last reference is released.
 * @returns {object} A pool manager exposing `getPool`, `endPool`, `releasePool`, and `endAllPools`.
 */
export const createPoolManager = () => {
	const pools = new Map<string | symbol, CachedPool>();

	/**
	 * Releases one reference to a cached pool, ending and removing it when none remain.
	 * @param {string | symbol} key - The pool's cache key.
	 * @param {CachedPool} cached - The cached pool entry.
	 * @returns {Promise<void>} Resolves once the pool has been closed, or immediately if other
	 * references remain.
	 */
	const release = async (key: string | symbol, cached: CachedPool) => {
		cached.refs -= 1;
		if (cached.refs > 0) {
			return;
		}

		pools.delete(key);
		await cached.pool.end();
	};

	return {
		/**
		 * Returns the pool for the given URI and config, creating and caching it on first use.
		 * Configurations that cannot be serialized safely receive an unshared pool that is still
		 * closed by `releasePool` and `endAllPools`.
		 * @param {string} uri - The PostgreSQL connection URI.
		 * @param {PoolConfig} [options] - Optional pool configuration. Defaults to an empty object.
		 * @returns {Pool} The `pg.Pool` for the (URI, config) pair.
		 */
		getPool(uri: string, options: PoolConfig = {}): Pool {
			const key = getCacheKey(uri, options);
			if (key === undefined) {
				const created = createPool(uri, options);
				pools.set(Symbol("uncached-pool"), { pool: created, refs: 1 });
				return created;
			}

			const existing = pools.get(key);
			if (existing) {
				existing.refs += 1;
				return existing.pool;
			}

			const created = createPool(uri, options);
			pools.set(key, { pool: created, refs: 1 });
			return created;
		},
		/**
		 * Releases one reference to the cached pool for the given URI and config.
		 * The pool is ended and removed only when its reference count reaches zero.
		 * @param {string} uri - The PostgreSQL connection URI.
		 * @param {PoolConfig} [options] - Optional pool configuration identifying the pool. Defaults to an empty object.
		 * @returns {Promise<void>} Resolves once the matching pool has been closed, or immediately
		 * if other adapters still hold a reference (or no pool exists).
		 */
		async endPool(uri: string, options: PoolConfig = {}) {
			const key = getCacheKey(uri, options);
			if (key === undefined) {
				return;
			}

			const existing = pools.get(key);
			if (!existing) {
				return;
			}

			await release(key, existing);
		},
		/**
		 * Releases one reference to the given pool, found by identity rather than by URI and
		 * config, so a caller whose settings changed after `getPool` still releases the pool it
		 * got. A pool that is not cached is ignored.
		 * @param {Pool} pool - A pool returned by `getPool`.
		 * @returns {Promise<void>} Resolves once the pool has been closed, or immediately if other
		 * references remain.
		 */
		async releasePool(pool: Pool) {
			for (const [key, cached] of pools) {
				if (cached.pool === pool) {
					await release(key, cached);
					return;
				}
			}
		},
		/**
		 * Ends every cached pool and clears the cache.
		 * @returns {Promise<void>} Resolves once all pools have been closed.
		 */
		async endAllPools() {
			const endings: Array<Promise<void>> = [];
			for (const [, cached] of pools) {
				endings.push(cached.pool.end());
			}

			await Promise.all(endings);
			pools.clear();
		},
	};
};

const poolManager = createPoolManager();

/**
 * Gets a shared PostgreSQL connection pool for the given URI and configuration,
 * creating it on first use and reusing it for subsequent calls with the same arguments.
 * Each call takes a reference that must be released with {@link endPool}.
 * @param {string} uri - The PostgreSQL connection URI.
 * @param {PoolConfig} [options] - Optional pool configuration. Defaults to an empty object.
 * @returns {Pool} The shared `pg.Pool` for the (URI, config) pair.
 */
export const pool = (uri: string, options: PoolConfig = {}): Pool =>
	poolManager.getPool(uri, options);

/**
 * Releases one reference to the shared pool for the given URI and configuration.
 * The pool is closed when the last reference is released.
 * @param {string} uri - The PostgreSQL connection URI.
 * @param {PoolConfig} [options] - Optional pool configuration identifying the pool. Defaults to an empty object.
 * @returns {Promise<void>} Resolves once the matching pool has been closed, or immediately
 * if other adapters still hold a reference.
 */
export const endPool = async (uri: string, options: PoolConfig = {}) =>
	poolManager.endPool(uri, options);

/**
 * Releases one reference to a shared pool returned by {@link pool}, whatever URI and configuration
 * it was created with. The pool is closed when the last reference is released.
 * @param {Pool} connection - The pool to release.
 * @returns {Promise<void>} Resolves once the pool has been closed, or immediately if other
 * adapters still hold a reference.
 */
export const releasePool = async (connection: Pool) => poolManager.releasePool(connection);

/**
 * Ends all shared pools and clears the pool cache.
 * @returns {Promise<void>} Resolves once all pools have been closed.
 */
/* v8 ignore start -- @preserve */
export const endAllPools = async () => poolManager.endAllPools();
/* v8 ignore stop -- @preserve */
