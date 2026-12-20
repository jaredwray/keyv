import { Hookified } from "hookified";
import {
	type KeyvStorageAdapter,
	type KeyvStorageEntry,
	type KeyvStorageGetResult,
	keyvStorageCapability,
} from "keyv";
import {
	createMetadata,
	decodeValue,
	encodeValue,
	escapeKey,
	escapePart,
	isExpired,
	unescapeKey,
} from "./codec.js";
import { mapWithConcurrency } from "./concurrency.js";
import type {
	KeyvObjectStorageOptions,
	ObjectStorageHead,
	ObjectStorageListEntry,
	ObjectStorageProvider,
} from "./types.js";

const DEFAULT_CONTENT_TYPE = "text/plain; charset=utf-8";

/**
 * A Keyv storage adapter for object storage services, such as Amazon S3, Azure Blob Storage,
 * Google Cloud Storage, and Cloudflare R2. A provider does the calls to the service. This class
 * does the Keyv logic.
 *
 * Object storage services have no expiry for each object. The adapter keeps the absolute expiry
 * in the object metadata and enforces it on each read. A read deletes an expired object. Add a
 * lifecycle rule to the bucket to delete objects that are never read again.
 */
export class KeyvObjectStorage extends Hookified implements KeyvStorageAdapter {
	/** Declares the v6 absolute-`expires` storage contract via `capabilities.expires`. */
	public get capabilities() {
		return keyvStorageCapability(this);
	}

	private readonly _provider: ObjectStorageProvider;
	private _namespace?: string;
	private _namespaceSeparator = "::";
	private readonly _keyPrefix: string;
	private _concurrency = 10;
	private readonly _listPageSize?: number;
	private readonly _contentType: string;

	/**
	 * Creates a new adapter.
	 * @param options - The adapter options. `provider` is necessary.
	 * @throws {TypeError} If an option is not valid.
	 */
	constructor(options: KeyvObjectStorageOptions) {
		super({ throwOnEmptyListeners: false });

		if (!options?.provider) {
			throw new TypeError("@keyv/object-storage needs a provider, such as an S3Provider.");
		}

		this._provider = options.provider;
		this._keyPrefix = options.keyPrefix ?? "";
		this._contentType = options.contentType ?? DEFAULT_CONTENT_TYPE;

		if (options.namespace) {
			this._namespace = options.namespace;
		}

		if (options.namespaceSeparator !== undefined) {
			this.namespaceSeparator = options.namespaceSeparator;
		}

		if (options.concurrency !== undefined) {
			this.concurrency = options.concurrency;
		}

		if (options.listPageSize !== undefined) {
			if (!Number.isInteger(options.listPageSize) || options.listPageSize < 1) {
				throw new TypeError("listPageSize must be an integer of 1 or more.");
			}

			this._listPageSize = options.listPageSize;
		}
	}

	/** The provider that does the storage calls. */
	public get provider(): ObjectStorageProvider {
		return this._provider;
	}

	/** The namespace, or `undefined` when no namespace is set. */
	public get namespace(): string | undefined {
		return this._namespace;
	}

	/** Sets the namespace. An empty string or `undefined` removes it. */
	public set namespace(value: string | undefined) {
		this._namespace = value || undefined;
	}

	/**
	 * The text between the namespace and the key.
	 * @default "::"
	 */
	public get namespaceSeparator(): string {
		return this._namespaceSeparator;
	}

	/**
	 * Sets the text between the namespace and the key.
	 * @throws {TypeError} If the separator is empty or holds a `.` or `..` path segment.
	 */
	public set namespaceSeparator(value: string) {
		if (
			typeof value !== "string" ||
			value === "" ||
			value.split("/").some((segment) => segment === "." || segment === "..")
		) {
			throw new TypeError(
				"namespaceSeparator must be a non-empty string without a '.' or '..' path segment.",
			);
		}

		this._namespaceSeparator = value;
	}

	/** The text in front of each object key. */
	public get keyPrefix(): string {
		return this._keyPrefix;
	}

	/**
	 * The maximum number of storage calls that run at the same time in a batch method.
	 * @default 10
	 */
	public get concurrency(): number {
		return this._concurrency;
	}

	/**
	 * Sets the maximum number of storage calls that run at the same time.
	 * @throws {TypeError} If the value is not an integer of 1 or more.
	 */
	public set concurrency(value: number) {
		if (!Number.isInteger(value) || value < 1) {
			throw new TypeError("concurrency must be an integer of 1 or more.");
		}

		this._concurrency = value;
	}

	/**
	 * Gives the full object key for a Keyv key.
	 * @param key - The Keyv key.
	 * @returns The object key: the key prefix, the namespace and separator, then the escaped key.
	 */
	public formatKey(key: string): string {
		return `${this.listPrefix()}${escapeKey(key)}`;
	}

	/**
	 * Stores a value. The adapter keeps the absolute expiry in the object metadata.
	 * @param key - The key.
	 * @param value - The value. Through Keyv this is usually a serialized string.
	 * @param expires - The absolute expiry in Unix ms, or `undefined` for no expiry.
	 * @returns `true` if the write succeeded, `false` if it failed.
	 */
	public async set(key: string, value: unknown, expires?: number): Promise<boolean> {
		try {
			const objectKey = this.formatKey(key);
			if (typeof expires === "number" && expires <= Date.now()) {
				// The deadline already passed. Remove the old value and store nothing.
				await this._provider.delete(objectKey);
				return true;
			}

			const { kind, body } = encodeValue(value);
			await this._provider.put(objectKey, body, {
				metadata: createMetadata(kind, expires),
				contentType: this._contentType,
				expires: typeof expires === "number" && Number.isFinite(expires) ? expires : undefined,
			});
			return true;
		} catch (error) {
			this.emit("error", error);
			return false;
		}
	}

	/**
	 * Stores many values. Object storage services have no batch write, so the adapter writes the
	 * values one by one, with no more than `concurrency` writes at the same time.
	 * @param entries - The entries, each with an absolute `expires` or `undefined`.
	 * @returns One result for each entry.
	 */
	public async setMany<Value>(entries: KeyvStorageEntry<Value>[]): Promise<boolean[]> {
		return mapWithConcurrency(entries, this._concurrency, ({ key, value, expires }) =>
			this.set(key, value, expires),
		);
	}

	/**
	 * Gets a value. An expired object is deleted and is not returned.
	 * @param key - The key.
	 * @returns The value, or `undefined` if the key does not exist or expired.
	 */
	public async get<Value>(key: string): Promise<KeyvStorageGetResult<Value>> {
		try {
			const objectKey = this.formatKey(key);
			const object = await this._provider.get(objectKey);
			if (object === undefined) {
				return undefined;
			}

			if (isExpired(object.metadata)) {
				await this.deleteExpired(objectKey, object);
				return undefined;
			}

			return decodeValue(object.metadata, object.body) as KeyvStorageGetResult<Value>;
		} catch (error) {
			this.emit("error", error);
			return undefined;
		}
	}

	/**
	 * Gets many values, with no more than `concurrency` reads at the same time.
	 * @param keys - The keys.
	 * @returns The values in key order, with `undefined` for a missing or expired key.
	 */
	public async getMany<Value>(
		keys: string[],
	): Promise<Array<KeyvStorageGetResult<Value | undefined>>> {
		return mapWithConcurrency(keys, this._concurrency, (key) => this.get<Value>(key));
	}

	/**
	 * Tells if a key exists and did not expire. An expired object is deleted.
	 * @param key - The key.
	 * @returns `true` if the key exists and did not expire.
	 */
	public async has(key: string): Promise<boolean> {
		try {
			const objectKey = this.formatKey(key);
			const head = await this._provider.head(objectKey);
			if (head === undefined) {
				return false;
			}

			if (isExpired(head.metadata)) {
				await this.deleteExpired(objectKey, head);
				return false;
			}

			return true;
		} catch (error) {
			this.emit("error", error);
			return false;
		}
	}

	/**
	 * Tells if many keys exist, with no more than `concurrency` calls at the same time.
	 * @param keys - The keys.
	 * @returns One result for each key.
	 */
	public async hasMany(keys: string[]): Promise<boolean[]> {
		return mapWithConcurrency(keys, this._concurrency, (key) => this.has(key));
	}

	/**
	 * Deletes a key. An expired object is deleted too, but the result is `false`.
	 * @param key - The key.
	 * @returns `true` if the key held a value that did not expire.
	 */
	public async delete(key: string): Promise<boolean> {
		try {
			const objectKey = this.formatKey(key);
			// No service tells if a deleted object expired, so read the metadata first.
			const head = await this._provider.head(objectKey);
			if (head === undefined) {
				return false;
			}

			const deleted = await this._provider.delete(objectKey);
			return deleted !== false && !isExpired(head.metadata);
		} catch (error) {
			this.emit("error", error);
			return false;
		}
	}

	/**
	 * Deletes many keys. When the provider has a batch delete API, the adapter uses it.
	 * @param keys - The keys.
	 * @returns One result for each key, as {@link KeyvObjectStorage.delete} gives.
	 */
	public async deleteMany(keys: string[]): Promise<boolean[]> {
		const provider = this._provider;
		if (!provider.deleteMany) {
			// Delete each key once. A repeated key gives `false`, as a second delete of the key does.
			const unique = [...new Set(keys)];
			const results = await mapWithConcurrency(unique, this._concurrency, (key) =>
				this.delete(key),
			);
			const resultOf = new Map(unique.map((key, index) => [key, results[index] as boolean]));
			const seen = new Set<string>();
			return keys.map((key) => {
				if (seen.has(key)) {
					return false;
				}

				seen.add(key);
				return resultOf.get(key) as boolean;
			});
		}

		const objectKeys = keys.map((key) => this.formatKey(key));
		const heads = await mapWithConcurrency(objectKeys, this._concurrency, async (objectKey) => {
			try {
				return await provider.head(objectKey);
			} catch (error) {
				this.emit("error", error);
				return undefined;
			}
		});

		const existing = [...new Set(objectKeys.filter((_objectKey, index) => heads[index]))];
		if (existing.length === 0) {
			return keys.map(() => false);
		}

		try {
			await provider.deleteMany(existing);
		} catch (error) {
			this.emit("error", error);
			return keys.map(() => false);
		}

		// A key that occurs two times counts once, as a delete of the same key two times does.
		const counted = new Set<string>();
		return objectKeys.map((objectKey, index) => {
			const head = heads[index];
			if (head === undefined || counted.has(objectKey)) {
				return false;
			}

			counted.add(objectKey);
			return !isExpired(head.metadata);
		});
	}

	/**
	 * Deletes all objects under the key prefix and namespace. With no namespace and no key prefix,
	 * this deletes all objects in the bucket.
	 */
	public async clear(): Promise<void> {
		try {
			const provider = this._provider;
			let cursor: string | undefined;
			do {
				const page = await provider.list({
					prefix: this.listPrefix(),
					cursor,
					limit: this._listPageSize,
				});
				const keys = page.entries.map((entry) => entry.key);
				if (keys.length > 0) {
					if (provider.deleteMany) {
						await provider.deleteMany(keys);
					} else {
						await mapWithConcurrency(keys, this._concurrency, (key) => provider.delete(key));
					}
				}

				cursor = page.cursor;
			} while (cursor);
		} catch (error) {
			this.emit("error", error);
		}
	}

	/**
	 * Iterates over the entries under the key prefix and namespace. The keys have no prefix or
	 * namespace. Expired entries are skipped and deleted.
	 * @yields `[key, value]` pairs.
	 */
	public async *iterator<Value>(): AsyncGenerator<
		Array<string | Awaited<Value> | undefined>,
		void
	> {
		const prefix = this.listPrefix();
		let cursor: string | undefined;
		do {
			const page = await this._provider.list({ prefix, cursor, limit: this._listPageSize });
			const live: ObjectStorageListEntry[] = [];
			for (const entry of page.entries) {
				if (isExpired(entry.metadata)) {
					await this.deleteExpired(entry.key, entry);
				} else {
					live.push(entry);
				}
			}

			const objects = await mapWithConcurrency(live, this._concurrency, (entry) =>
				this._provider.get(entry.key),
			);

			for (const [index, object] of objects.entries()) {
				/* v8 ignore next 4 -- @preserve another client can delete the object after the listing */
				if (object === undefined) {
					continue;
				}

				const { key } = live[index] as ObjectStorageListEntry;
				if (isExpired(object.metadata)) {
					await this.deleteExpired(key, object);
					continue;
				}

				yield [
					unescapeKey(key.slice(prefix.length)),
					decodeValue(object.metadata, object.body) as Awaited<Value>,
				];
			}

			cursor = page.cursor;
		} while (cursor);
	}

	/** Does nothing. The adapter does not own the client of the service. */
	public async disconnect(): Promise<void> {
		// The user creates and closes the client.
	}

	/** The prefix of all object keys of this adapter: the key prefix, then the namespace. */
	private listPrefix(): string {
		return this._namespace
			? `${this._keyPrefix}${escapePart(this._namespace)}${this._namespaceSeparator}`
			: this._keyPrefix;
	}

	/**
	 * Deletes an expired object. When the provider supports it, the delete occurs only if the
	 * version did not change, so a new value that another client wrote stays.
	 */
	private async deleteExpired(objectKey: string, head: Pick<ObjectStorageHead, "version">) {
		try {
			await this._provider.delete(objectKey, { version: head.version });
		} catch (error) {
			this.emit("error", error);
		}
	}
}
