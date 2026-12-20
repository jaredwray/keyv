import { KeyvHooks, type KeyvValue } from "./types/keyv.js";

/**
 * Check whether a deserialized entry has expired based on its `expires` timestamp.
 */
export function isDataExpired<Value>(data: KeyvValue<Value>): boolean {
	return typeof data.expires === "number" && Date.now() > data.expires;
}

/**
 * Calculate an absolute expiry timestamp from a TTL value, in whole milliseconds.
 * Returns `undefined` (no expiry) when `ttl` is absent or is not a finite number.
 * Call this only for an entry that is written. For a TTL of zero or less, see {@link isTtlExpired}.
 *
 * @param ttl - Time-to-live in milliseconds, or `undefined`
 * @returns Absolute expiry timestamp (ms since epoch), or `undefined`
 */
export function calculateExpires(ttl: number | undefined): number | undefined {
	if (typeof ttl !== "number" || !Number.isFinite(ttl)) {
		return undefined;
	}

	return toStoreExpires(Date.now() + ttl);
}

/**
 * Convert an absolute expiry into the form stores accept: whole milliseconds, rounded up so an
 * entry never expires early, or `undefined` (no expiry) when it is not a finite number. Stores
 * such as PostgreSQL's `BIGINT` column and Redis's `PXAT` reject a fractional timestamp.
 *
 * @param expires - Absolute expiry timestamp (ms since epoch), or `undefined`
 * @returns The expiry in whole milliseconds, or `undefined` for no expiry
 */
export function toStoreExpires(expires: number | undefined): number | undefined {
	if (typeof expires !== "number" || !Number.isFinite(expires)) {
		return undefined;
	}

	return Math.ceil(expires);
}

/**
 * Resolve the TTL of a write. An explicit `ttl` is used first. Without one, `defaultTtl` is used.
 *
 * - `undefined` means no expiry. This is the result when there is no TTL, and for `NaN`,
 *   `Infinity`, and a value that is not a number.
 * - A positive number is the TTL in milliseconds.
 * - An explicit `ttl` of zero or less is returned as it is. It means that the entry is already
 *   expired (see {@link isTtlExpired}).
 *
 * A `defaultTtl` of zero or less means that there is no default TTL.
 *
 * @param ttl - Explicit TTL in milliseconds, or `undefined`
 * @param defaultTtl - Fallback TTL (typically `Keyv._ttl`), or `undefined`
 * @returns The resolved TTL in milliseconds, or `undefined` for no expiry
 */
export function resolveTtl(
	ttl: number | undefined,
	defaultTtl: number | undefined,
): number | undefined {
	if (ttl === undefined || ttl === null) {
		return typeof defaultTtl === "number" && defaultTtl > 0 && Number.isFinite(defaultTtl)
			? defaultTtl
			: undefined;
	}

	if (typeof ttl !== "number" || Number.isNaN(ttl) || ttl === Number.POSITIVE_INFINITY) {
		return undefined;
	}

	return ttl;
}

/**
 * Check whether a resolved TTL means that the entry is already expired. A TTL of zero or less
 * gives the entry no time to live, so Keyv deletes the key and does not write the entry.
 *
 * @param ttl - A TTL from {@link resolveTtl}
 * @returns `true` when the TTL is zero or less
 */
export function isTtlExpired(ttl: number | undefined): boolean {
	return typeof ttl === "number" && ttl <= 0;
}

/**
 * Derive a store-level TTL from an absolute `expires` timestamp.
 * Returns `undefined` when `expires` is absent, non-finite, or when the derived
 * TTL is zero or negative (i.e. the entry has already expired).
 *
 * @param expires - Absolute expiry timestamp in milliseconds since epoch, or `undefined`
 * @returns The remaining TTL in milliseconds, or `undefined`
 */
export function ttlFromExpires(expires: number | undefined): number | undefined {
	if (typeof expires !== "number" || !Number.isFinite(expires)) {
		return undefined;
	}

	const remaining = expires - Date.now();
	return remaining > 0 ? remaining : undefined;
}

/**
 * Calls a store's `has` once to see whether it returns a promise. A method that is not a native
 * `async` function can still return one, such as an `async` method compiled to an older target.
 * @param store - The store to check
 * @returns `true` when `has` returned a promise
 */
export function returnsPromise(store: { has: (key: string) => unknown }): boolean {
	let result: unknown;
	try {
		result = store.has("keyv-probe");
	} catch {
		// A store that throws here is treated as synchronous.
		return false;
	}

	if (typeof (result as PromiseLike<unknown> | null | undefined)?.then !== "function") {
		return false;
	}

	// Only the kind of result matters, so don't leave a rejection unhandled.
	Promise.resolve(result).catch(() => {});
	return true;
}

/**
 * Scan parallel `keys` and `data` arrays, nullify any expired entries in
 * `data`, and batch-delete the corresponding keys via `keyv.deleteMany()`.
 */
export async function deleteExpiredKeys<Value>(
	keys: string[],
	data: Array<KeyvValue<Value> | undefined | null>,
	keyv: { deleteMany(keys: string[]): Promise<boolean[]> },
): Promise<void> {
	const expiredKeys: string[] = [];
	for (const [index, row] of data.entries()) {
		if (row !== undefined && row !== null && isDataExpired(row)) {
			expiredKeys.push(keys[index]);
			data[index] = undefined;
		}
	}

	if (expiredKeys.length > 0) {
		await keyv.deleteMany(expiredKeys);
	}
}

/**
 * Maps new hook names to their deprecated equivalents so both fire during migration.
 */
export const deprecatedHookAliases = new Map<string, string>([
	[KeyvHooks.BEFORE_SET, KeyvHooks.PRE_SET],
	[KeyvHooks.AFTER_SET, KeyvHooks.POST_SET],
	[KeyvHooks.BEFORE_GET, KeyvHooks.PRE_GET],
	[KeyvHooks.AFTER_GET, KeyvHooks.POST_GET],
	[KeyvHooks.BEFORE_GET_MANY, KeyvHooks.PRE_GET_MANY],
	[KeyvHooks.AFTER_GET_MANY, KeyvHooks.POST_GET_MANY],
	[KeyvHooks.BEFORE_GET_RAW, KeyvHooks.PRE_GET_RAW],
	[KeyvHooks.AFTER_GET_RAW, KeyvHooks.POST_GET_RAW],
	[KeyvHooks.BEFORE_GET_MANY_RAW, KeyvHooks.PRE_GET_MANY_RAW],
	[KeyvHooks.AFTER_GET_MANY_RAW, KeyvHooks.POST_GET_MANY_RAW],
	[KeyvHooks.BEFORE_SET_RAW, KeyvHooks.PRE_SET_RAW],
	[KeyvHooks.AFTER_SET_RAW, KeyvHooks.POST_SET_RAW],
	[KeyvHooks.BEFORE_SET_MANY, KeyvHooks.PRE_SET_MANY],
	[KeyvHooks.AFTER_SET_MANY, KeyvHooks.POST_SET_MANY],
	[KeyvHooks.BEFORE_SET_MANY_RAW, KeyvHooks.PRE_SET_MANY_RAW],
	[KeyvHooks.AFTER_SET_MANY_RAW, KeyvHooks.POST_SET_MANY_RAW],
	[KeyvHooks.BEFORE_DELETE, KeyvHooks.PRE_DELETE],
	[KeyvHooks.AFTER_DELETE, KeyvHooks.POST_DELETE],
	[KeyvHooks.BEFORE_DELETE_MANY, KeyvHooks.PRE_DELETE_MANY],
	[KeyvHooks.AFTER_DELETE_MANY, KeyvHooks.POST_DELETE_MANY],
]);

/**
 * Build the deprecated-hooks map used by Hookified to warn when old PRE_/POST_ hook names are registered.
 */
export function buildDeprecatedHooks(): Map<string, string> {
	return new Map([
		["preSet", "Use KeyvHooks.BEFORE_SET ('before:set') instead"],
		["postSet", "Use KeyvHooks.AFTER_SET ('after:set') instead"],
		["preGet", "Use KeyvHooks.BEFORE_GET ('before:get') instead"],
		["postGet", "Use KeyvHooks.AFTER_GET ('after:get') instead"],
		["preGetMany", "Use KeyvHooks.BEFORE_GET_MANY ('before:getMany') instead"],
		["postGetMany", "Use KeyvHooks.AFTER_GET_MANY ('after:getMany') instead"],
		["preGetRaw", "Use KeyvHooks.BEFORE_GET_RAW ('before:getRaw') instead"],
		["postGetRaw", "Use KeyvHooks.AFTER_GET_RAW ('after:getRaw') instead"],
		["preGetManyRaw", "Use KeyvHooks.BEFORE_GET_MANY_RAW ('before:getManyRaw') instead"],
		["postGetManyRaw", "Use KeyvHooks.AFTER_GET_MANY_RAW ('after:getManyRaw') instead"],
		["preSetRaw", "Use KeyvHooks.BEFORE_SET_RAW ('before:setRaw') instead"],
		["postSetRaw", "Use KeyvHooks.AFTER_SET_RAW ('after:setRaw') instead"],
		["preSetMany", "Use KeyvHooks.BEFORE_SET_MANY ('before:setMany') instead"],
		["postSetMany", "Use KeyvHooks.AFTER_SET_MANY ('after:setMany') instead"],
		["preSetManyRaw", "Use KeyvHooks.BEFORE_SET_MANY_RAW ('before:setManyRaw') instead"],
		["postSetManyRaw", "Use KeyvHooks.AFTER_SET_MANY_RAW ('after:setManyRaw') instead"],
		["preDelete", "Use KeyvHooks.BEFORE_DELETE ('before:delete') instead"],
		["postDelete", "Use KeyvHooks.AFTER_DELETE ('after:delete') instead"],
		["preDeleteMany", "Use KeyvHooks.BEFORE_DELETE_MANY ('before:deleteMany') instead"],
		["postDeleteMany", "Use KeyvHooks.AFTER_DELETE_MANY ('after:deleteMany') instead"],
	]);
}
