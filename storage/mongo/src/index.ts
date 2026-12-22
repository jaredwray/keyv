import { Buffer } from "node:buffer";
import { Hookified } from "hookified";
import Keyv, {
	type KeyvAny,
	type KeyvAnyArray,
	type KeyvStorageAdapter,
	type KeyvStorageEntry,
	type KeyvStorageGetResult,
	keyvStorageCapability,
} from "keyv";
import {
	type Document,
	type Filter,
	GridFSBucket,
	type GridFSFile,
	MongoBulkWriteError,
	type MongoClientOptions,
	MongoClient as mongoClient,
	type ObjectId,
	type ReadPreference,
	type WithId,
} from "mongodb";
import type { KeyvMongoConnect, KeyvMongoConnectGridFS, KeyvMongoOptions } from "./types.js";

/**
 * MongoDB storage adapter for Keyv.
 * Provides a persistent key-value store using MongoDB as the backend.
 */
export class KeyvMongo extends Hookified implements KeyvStorageAdapter {
	/** Declares the v6 absolute-`expires` storage contract via `capabilities.expires`. */
	public get capabilities() {
		return keyvStorageCapability(this);
	}

	/**
	 * The MongoDB connection URI.
	 * @default 'mongodb://127.0.0.1:27017'
	 */
	private _url = "mongodb://127.0.0.1:27017";

	/**
	 * The collection name used for storage.
	 * @default 'keyv'
	 */
	private _collection = "keyv";

	/**
	 * The namespace used to prefix keys for multi-tenant separation.
	 */
	private _namespace?: string;

	/**
	 * Whether to use GridFS for storing values.
	 * @default false
	 */
	private _useGridFS = false;

	/**
	 * How many GridFS files a single delete query covers.
	 * @default 1000
	 */
	private _deleteBatchSize = 1000;

	/**
	 * The database name for the MongoDB connection.
	 * @default undefined
	 */
	private _db?: string;

	/**
	 * The MongoDB read preference for GridFS operations.
	 * @default undefined
	 */
	private _readPreference?: ReadPreference;

	/**
	 * Additional MongoClientOptions passed through to the MongoDB driver.
	 */
	private _mongoOptions: MongoClientOptions = {};

	/**
	 * Promise that resolves to the MongoDB connection details once the client has connected
	 * and the required indexes have been created.
	 */
	public connect: Promise<KeyvMongoConnect>;

	/**
	 * Creates a new KeyvMongo instance.
	 * @param url - Configuration options, connection URI string, or undefined for defaults.
	 * @param options - Additional configuration options that override the first parameter.
	 */
	constructor(url?: KeyvMongoOptions | string, options?: KeyvMongoOptions) {
		super({ throwOnEmptyListeners: false });

		let mergedOptions: KeyvMongoOptions = {};

		if (typeof url === "string") {
			this._url = url;
			if (options) {
				mergedOptions = options;
			}
		} else if (url) {
			mergedOptions = { ...url, ...options };
		} else if (options) {
			mergedOptions = options;
		}

		if (mergedOptions.uri !== undefined) {
			this._url = mergedOptions.uri;
		}

		if (mergedOptions.url !== undefined) {
			this._url = mergedOptions.url;
		}

		if (mergedOptions.collection !== undefined) {
			this._collection = mergedOptions.collection;
		}

		if (mergedOptions.namespace !== undefined) {
			this._namespace = mergedOptions.namespace;
		}

		if (mergedOptions.useGridFS !== undefined) {
			this._useGridFS = mergedOptions.useGridFS;
		}

		if (mergedOptions.db !== undefined) {
			this._db = mergedOptions.db;
		}

		if (mergedOptions.readPreference !== undefined) {
			this._readPreference = mergedOptions.readPreference;
		}

		this._mongoOptions = this.extractMongoOptions(mergedOptions);

		this.connect = this.initConnection();
		// Prevent an unhandled promise rejection if the eager connection fails before
		// any operation awaits `this.connect`. Errors are still surfaced via the `error`
		// event and re-thrown for callers that await the promise directly.
		this.connect.catch(() => {});
	}

	/**
	 * Get the MongoDB connection URI.
	 * @returns The MongoDB connection URI.
	 * @default 'mongodb://127.0.0.1:27017'
	 */
	public get url(): string {
		return this._url;
	}

	/**
	 * Set the MongoDB connection URI.
	 * @param value - The MongoDB connection URI to use.
	 */
	public set url(value: string) {
		this._url = value;
	}

	/**
	 * Get the collection name used for storage.
	 * @returns The collection name used for storage.
	 * @default 'keyv'
	 */
	public get collection(): string {
		return this._collection;
	}

	/**
	 * Set the collection name used for storage.
	 * @param value - The collection name to use for storage.
	 */
	public set collection(value: string) {
		this._collection = value;
	}

	/**
	 * Get the namespace for the adapter. If undefined, no namespace prefix is applied.
	 * @returns The current namespace, or `undefined` if no namespace is set.
	 */
	public get namespace(): string | undefined {
		return this._namespace;
	}

	/**
	 * Set the namespace for the adapter. Used for key prefixing and scoping operations like `clear()`.
	 * @param value - The namespace to use, or `undefined` to disable namespacing.
	 */
	public set namespace(value: string | undefined) {
		this._namespace = value;
	}

	/**
	 * Get whether GridFS is used for storing values. This is read-only and can only be set via the constructor
	 * because the MongoDB connection shape differs between GridFS and standard modes.
	 * @returns `true` if GridFS is used for storing values, `false` otherwise.
	 * @default false
	 */
	public get useGridFS(): boolean {
		return this._useGridFS;
	}

	/**
	 * Get the database name for the MongoDB connection.
	 * @returns The database name, or `undefined` if none is set.
	 */
	public get db(): string | undefined {
		return this._db;
	}

	/**
	 * Set the database name for the MongoDB connection.
	 * @param value - The database name to use, or `undefined` to use the driver default.
	 */
	public set db(value: string | undefined) {
		this._db = value;
	}

	/**
	 * Get the MongoDB read preference for GridFS operations.
	 * @returns The configured read preference, or `undefined` if none is set.
	 */
	public get readPreference(): ReadPreference | undefined {
		return this._readPreference;
	}

	/**
	 * Set the MongoDB read preference for GridFS operations.
	 * @param value - The read preference to use, or `undefined` to use the driver default.
	 */
	public set readPreference(value: ReadPreference | undefined) {
		this._readPreference = value;
	}

	/**
	 * Get a value from the store by key. In GridFS mode, also updates the `lastAccessed` timestamp.
	 * @template Value - The type of the stored value.
	 * @param key - The key to retrieve.
	 * @returns The stored value, or `undefined` if the key does not exist or has expired.
	 */
	public async get<Value>(key: string): Promise<KeyvStorageGetResult<Value>> {
		const client = await this.connect;
		const ns = this.getNamespaceValue();

		if (client.useGridFS) {
			return (await this.readKey(client, key)) as KeyvStorageGetResult<Value>;
		}

		const document = await client.store.findOne({
			key: { $eq: key },
			namespace: { $eq: ns },
		});

		if (!document) {
			return undefined;
		}

		// Delete expired entry. The expiresAt filter keeps a value that a set wrote after the read.
		const now = new Date();
		if (this.isDocumentExpired(document, now)) {
			await client.store.deleteOne({ _id: document._id, expiresAt: { $lte: now } });
			return undefined;
		}

		return document.value as KeyvStorageGetResult<Value>;
	}

	/**
	 * Get multiple values from the store at once. In standard mode, uses a single query with the `$in` operator.
	 * In GridFS mode, each key is fetched individually in parallel.
	 * @template Value - The type of the stored values.
	 * @param keys - Array of keys to retrieve.
	 * @returns Array of values in the same order as the input keys. Missing keys return `undefined`.
	 */
	public async getMany<Value>(keys: string[]): Promise<Array<KeyvStorageGetResult<Value>>> {
		if (this._useGridFS) {
			const promises = [];
			for (const key of keys) {
				promises.push(this.get(key));
			}

			const values = await Promise.allSettled(promises);
			const data: Array<KeyvStorageGetResult<Value>> = [];
			for (const value of values) {
				// @ts-expect-error = value is PromiseFulfilledResult<Value>
				data.push(value.value as KeyvStorageGetResult<Value>);
			}

			return data;
		}

		const connect = await this.connect;
		const ns = this.getNamespaceValue();
		const cursor = connect.store
			.find({
				key: { $in: keys },
				namespace: { $eq: ns },
			})
			.project({ _id: 1, value: 1, key: 1, expiresAt: 1 });

		const now = new Date();
		const validMap = new Map<string, KeyvStorageGetResult<Value>>();
		const expiredIds: KeyvAnyArray = [];

		for await (const doc of cursor) {
			if (this.isDocumentExpired(doc, now)) {
				expiredIds.push(doc._id);
			} else {
				validMap.set(doc.key as string, doc.value as KeyvStorageGetResult<Value>);
			}
		}

		if (expiredIds.length > 0) {
			await connect.store.deleteMany({ _id: { $in: expiredIds }, expiresAt: { $lte: now } });
		}

		return keys.map((key) => validMap.get(key) as KeyvStorageGetResult<Value>);
	}

	/**
	 * Set a value in the store.
	 * @param key - The key to set.
	 * @param value - The value to store.
	 * @param expires - Absolute expiry as Unix ms since epoch. If specified, the key will expire at this time.
	 * @returns `true` if the value was set, `false` if an error occurred.
	 */
	public async set(key: string, value: KeyvAny, expires?: number): Promise<boolean> {
		try {
			const expiresAt = typeof expires === "number" ? new Date(expires) : null;
			const ns = this.getNamespaceValue();
			const client = await this.connect;

			if (client.useGridFS) {
				const stream = client.bucket.openUploadStream(key, {
					metadata: {
						expiresAt,
						lastAccessed: new Date(),
						namespace: ns,
					},
				});

				const file = await new Promise<GridFSFile | null>((resolve) => {
					stream.on("finish", () => {
						resolve(stream.gridFSFile);
					});
					stream.on("error", () => {
						resolve(null);
					});
					stream.end(value);
				});

				if (!file) {
					return false;
				}

				// The key's older files hold replaced values. Reads use the newest file, so the
				// new value is served even before they are deleted, and a failed cleanup doesn't
				// fail the write: the next set or delete of the key removes them.
				try {
					await this.deleteFiles(client, this.olderFiles(file, false));
				} catch (error) {
					this.emit("error", error);
				}

				return true;
			}

			await client.store.updateOne(
				{ key: { $eq: key }, namespace: { $eq: ns } },
				{ $set: { key, value, namespace: ns, expiresAt } },
				{ upsert: true },
			);
			return true;
			/* v8 ignore start -- @preserve */
		} catch (error) {
			this.emit("error", error);
			return false;
		}
		/* v8 ignore stop -- @preserve */
	}

	/**
	 * Set multiple values in the store at once. In standard mode, uses a single `bulkWrite` operation.
	 * In GridFS mode, each entry is set individually in parallel.
	 * @template Value - The type of the stored values.
	 * @param entries - Array of entries to set. Each entry has a `key`, `value`, and optional `expires` (absolute Unix ms).
	 * @returns Array of booleans (one per entry) indicating which writes succeeded, in input order.
	 */
	public async setMany<Value>(entries: KeyvStorageEntry<Value>[]): Promise<boolean[] | undefined> {
		if (entries.length === 0) {
			return [];
		}

		if (this._useGridFS) {
			const settled = await Promise.allSettled(
				entries.map(async ({ key, value, expires }) => this.set(key, value, expires)),
			);
			return settled.map((result) => (result.status === "fulfilled" ? result.value : false));
		}

		const client = await this.connect;
		const ns = this.getNamespaceValue();
		const operations = entries.map(({ key, value, expires }) => {
			const expiresAt = typeof expires === "number" ? new Date(expires) : null;
			return {
				updateOne: {
					filter: { key: { $eq: key }, namespace: { $eq: ns } },
					update: {
						$set: { key, value, namespace: ns, expiresAt },
					},
					upsert: true,
				},
			};
		});

		try {
			await client.store.bulkWrite(operations, { ordered: false });
			return entries.map(() => true);
		} catch (error) {
			if (error instanceof MongoBulkWriteError) {
				const results = new Array<boolean>(entries.length).fill(true);
				/* v8 ignore next -- @preserve */
				const errors = Array.isArray(error.writeErrors) ? error.writeErrors : [error.writeErrors];
				for (const writeError of errors) {
					results[writeError.index] = false;
				}

				this.emit("error", error);
				return results;
			}

			this.emit("error", error);
			return entries.map(() => false);
		}
	}

	/**
	 * Delete a key from the store. An expired entry is deleted too, but reported as missing, as
	 * `get` and `has` do.
	 * @param key - The key to delete.
	 * @returns `true` if the key held a value that had not expired and was deleted, `false` if the
	 * key was not found or had expired.
	 */
	public async delete(key: string): Promise<boolean> {
		if (typeof key !== "string") {
			return false;
		}

		const client = await this.connect;
		const ns = this.getNamespaceValue();

		if (client.useGridFS) {
			try {
				// The newest file holds the key's value, so it decides whether the key had expired.
				const newest = await this.findNewestFile(client, key);
				const deleted = await this.deleteFiles(client, {
					filename: { $eq: key },
					"metadata.namespace": { $eq: ns },
				});
				return deleted > 0 && newest !== null && !this.isFileExpired(newest);
			} catch (error) {
				this.emit("error", error);
				return false;
			}
		}

		const document = await client.store.findOneAndDelete(
			{
				key: { $eq: key },
				namespace: { $eq: ns },
			},
			{ projection: { expiresAt: 1 } },
		);
		return document !== null && !this.isDocumentExpired(document);
	}

	/**
	 * Delete multiple keys from the store at once. Each key is deleted individually
	 * so that per-key success/failure information is preserved. Expired entries are deleted too,
	 * but reported as missing.
	 * @param keys - Array of keys to delete.
	 * @returns Array of booleans indicating whether each key held a value that had not expired and
	 * was deleted.
	 */
	public async deleteMany(keys: string[]): Promise<boolean[]> {
		const results = await Promise.all(keys.map(async (key) => this.delete(key)));
		return results;
	}

	/**
	 * Delete all keys in the current namespace.
	 * @returns A promise that resolves once the matching keys have been deleted.
	 */
	public async clear(): Promise<void> {
		const client = await this.connect;
		const ns = this.getNamespaceValue();

		if (client.useGridFS) {
			await this.deleteFiles(client, { "metadata.namespace": { $eq: ns } });
			return;
		}

		await client.store.deleteMany({
			namespace: { $eq: ns },
		});
	}

	/**
	 * Remove all expired files from GridFS. This method only works in GridFS mode
	 * and is a no-op that returns `false` in standard mode.
	 * @returns `true` if running in GridFS mode, `false` otherwise.
	 */
	public async clearExpired(): Promise<boolean> {
		const client = await this.connect;
		if (!client.useGridFS) {
			return false;
		}

		const ns = this.getNamespaceValue();
		const expiredFiles = client.store.find({
			"metadata.expiresAt": {
				$lte: new Date(Date.now()),
			},
			"metadata.namespace": { $eq: ns },
		});

		await this.deleteWithOlderFiles(client, expiredFiles);
		return true;
	}

	/**
	 * Remove all GridFS files that have not been accessed for the specified duration. This method only works
	 * in GridFS mode and is a no-op that returns `false` in standard mode.
	 * @param seconds - The number of seconds of inactivity after which files should be removed.
	 * @returns `true` if running in GridFS mode, `false` otherwise.
	 */
	public async clearUnusedFor(seconds: number): Promise<boolean> {
		const client = await this.connect;
		if (!client.useGridFS) {
			return false;
		}

		const ns = this.getNamespaceValue();
		const lastAccessedFiles = client.store.find({
			"metadata.lastAccessed": {
				$lte: new Date(Date.now() - seconds * 1000),
			},
			"metadata.namespace": { $eq: ns },
		});

		await this.deleteWithOlderFiles(client, lastAccessedFiles);
		return true;
	}

	/**
	 * Iterate over all key-value pairs in the store matching the configured namespace.
	 * Expired entries are skipped and deleted as they are encountered.
	 * @yields A `[key, value]` pair for each non-expired entry.
	 * @returns An async generator of `[key, value]` pairs.
	 */
	public async *iterator() {
		const client = await this.connect;
		const namespaceValue = this.getNamespaceValue();

		if (client.useGridFS) {
			const now = new Date();
			// Each key's newest file comes first, and its older files are skipped.
			const cursor = client.store
				.find({ "metadata.namespace": { $eq: namespaceValue } })
				.sort({ filename: 1, uploadDate: -1, _id: -1 });

			let previousKey: string | undefined;
			for await (const file of cursor) {
				if (file.filename === previousKey) {
					continue;
				}

				previousKey = file.filename as string;
				if (this.isFileExpired(file, now)) {
					await this.deleteFiles(client, this.olderFiles(file, true));
					continue;
				}

				// A set that finished after the cursor found this file deletes it, so a failed read
				// reads the key's newest file instead. A key that can't be read is skipped.
				const value =
					(await this.readFile(client, file._id)) ?? (await this.readKey(client, previousKey));
				if (value !== undefined) {
					yield [file.filename, value];
				}
			}

			return;
		}

		const now = new Date();
		const cursor = client.store.find({ namespace: { $eq: namespaceValue } });

		for await (const doc of cursor) {
			if (this.isDocumentExpired(doc, now)) {
				await client.store.deleteOne({ _id: doc._id, expiresAt: { $lte: now } });
				continue;
			}

			yield [doc.key, doc.value];
		}
	}

	/**
	 * Check if a key exists in the store.
	 * @param key - The key to check.
	 * @returns `true` if the key exists, `false` otherwise.
	 */
	public async has(key: string): Promise<boolean> {
		const client = await this.connect;
		const ns = this.getNamespaceValue();

		if (client.useGridFS) {
			const file = await this.findNewestFile(client, key);
			return file !== null && !this.isFileExpired(file);
		}

		const document = await client.store.count({
			key: { $eq: key },
			namespace: { $eq: ns },
			$or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
		});
		return document !== 0;
	}

	/**
	 * Check if multiple keys exist in the store at once. Uses a single query with the `$in` operator.
	 * @param keys - Array of keys to check.
	 * @returns Array of booleans in the same order as the input keys.
	 */
	public async hasMany(keys: string[]): Promise<boolean[]> {
		const client = await this.connect;
		const ns = this.getNamespaceValue();

		if (client.useGridFS) {
			const files = await client.store
				.find({
					filename: { $in: keys },
					"metadata.namespace": { $eq: ns },
				})
				.sort({ filename: 1, uploadDate: -1, _id: -1 })
				.project({ filename: 1, "metadata.expiresAt": 1 })
				.toArray();

			// A key exists when its newest file, the first one listed for it, hasn't expired.
			const newestFiles = new Map<string, Document>();
			for (const file of files) {
				if (!newestFiles.has(file.filename as string)) {
					newestFiles.set(file.filename as string, file);
				}
			}

			const now = new Date();
			return keys.map((key) => {
				const file = newestFiles.get(key);
				return file !== undefined && !this.isFileExpired(file, now);
			});
		}

		const docs = await client.store
			.find({
				key: { $in: keys },
				namespace: { $eq: ns },
				$or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
			})
			.project({ key: 1 })
			.toArray();
		const existingKeys = new Set(docs.map((d) => d.key as string));
		return keys.map((key) => existingKeys.has(key));
	}

	/**
	 * Close the MongoDB connection.
	 * @returns A promise that resolves once the connection has been closed.
	 */
	public async disconnect(): Promise<void> {
		const client = await this.connect;
		await client.mongoClient.close();
	}

	/**
	 * Returns the namespace value for query filters.
	 * Returns empty string when no namespace is set.
	 */
	private getNamespaceValue(): string {
		return this._namespace ?? "";
	}

	/**
	 * Finds the newest GridFS file for a key in the current namespace, which holds the key's value.
	 * Every set writes a new file and then deletes the older ones, so a key can briefly have more.
	 */
	private async findNewestFile(
		client: KeyvMongoConnectGridFS,
		key: string,
	): Promise<WithId<Document> | null> {
		return client.store.findOne(
			{ filename: { $eq: key }, "metadata.namespace": { $eq: this.getNamespaceValue() } },
			{ sort: { uploadDate: -1, _id: -1 } },
		);
	}

	/**
	 * Builds a filter for the files of `file`'s key that are older than `file`, and for `file`
	 * itself when `including` is set. Files written after `file` never match.
	 */
	private olderFiles(file: Document, including: boolean): Filter<Document> {
		return {
			filename: { $eq: file.filename },
			"metadata.namespace": { $eq: file.metadata?.namespace },
			$or: [
				{ uploadDate: { $lt: file.uploadDate } },
				{
					uploadDate: { $eq: file.uploadDate },
					_id: including ? { $lte: file._id } : { $lt: file._id },
				},
			],
		};
	}

	/**
	 * Deletes the GridFS files that match a filter, along with their chunks. Unlike deleting each
	 * file through the bucket, this takes a few queries per batch of files, and it doesn't fail when
	 * another call has already deleted one of them.
	 * @returns The number of files deleted.
	 */
	private async deleteFiles(
		client: KeyvMongoConnectGridFS,
		filter: Filter<Document>,
	): Promise<number> {
		let deleted = 0;
		await this.inBatches(client.store.find(filter, { projection: { _id: 1 } }), async (files) => {
			const ids = files.map((file) => file._id);
			const { deletedCount } = await client.store.deleteMany({ _id: { $in: ids } });
			await client.chunks.deleteMany({ files_id: { $in: ids } });
			deleted += deletedCount;
		});

		return deleted;
	}

	/**
	 * Deletes each file, with the older files for its key, so an older value can't take its place.
	 * The filters are sent in batches to keep each query small.
	 */
	private async deleteWithOlderFiles(
		client: KeyvMongoConnectGridFS,
		files: AsyncIterable<Document>,
	): Promise<void> {
		await this.inBatches(files, async (batch) => {
			await this.deleteFiles(client, { $or: batch.map((file) => this.olderFiles(file, true)) });
		});
	}

	/**
	 * Hands the items of `source` to `run` in batches of up to {@link _deleteBatchSize} as they
	 * arrive, so a large result is never held in memory at once.
	 */
	private async inBatches<Item>(
		source: AsyncIterable<Item>,
		run: (batch: Item[]) => Promise<void>,
	): Promise<void> {
		let batch: Item[] = [];
		for await (const item of source) {
			batch.push(item);
			if (batch.length === this._deleteBatchSize) {
				await run(batch);
				batch = [];
			}
		}

		if (batch.length > 0) {
			await run(batch);
		}
	}

	/**
	 * Determines whether a document's `expiresAt` has passed. Only a `Date` can expire, because
	 * the delete filters and the TTL index match only a BSON date.
	 */
	private isDocumentExpired(document: Document, now: Date = new Date()): boolean {
		return document.expiresAt instanceof Date && document.expiresAt <= now;
	}

	/**
	 * Determines whether a GridFS file's `metadata.expiresAt` has passed.
	 */
	private isFileExpired(file: Document, now: Date = new Date()): boolean {
		return Boolean(file.metadata?.expiresAt) && new Date(file.metadata.expiresAt as Date) <= now;
	}

	/**
	 * Reads a key's value from its newest GridFS file, and records the read in `lastAccessed`. A set
	 * that finishes during the read deletes the file being read, so a failed read looks up the
	 * newest file once more.
	 * @returns The value, or `undefined` if the key is missing or expired, or both reads fail.
	 */
	private async readKey(client: KeyvMongoConnectGridFS, key: string): Promise<string | undefined> {
		for (let attempt = 0; attempt < 2; attempt++) {
			const file = await this.findNewestFile(client, key);
			if (!file) {
				return undefined;
			}

			// Delete the expired entry, with any older files for the key
			if (this.isFileExpired(file)) {
				await this.deleteFiles(client, this.olderFiles(file, true));
				return undefined;
			}

			await client.store.updateOne(
				{ _id: { $eq: file._id } },
				{
					$set: {
						"metadata.lastAccessed": new Date(),
					},
				},
			);

			const data = await this.readFile(client, file._id);
			if (data !== undefined) {
				return data;
			}
		}

		return undefined;
	}

	/**
	 * Reads a GridFS file's contents as a string.
	 * @returns The contents, or `undefined` if the read fails, as it does when the file was deleted.
	 */
	private async readFile(
		client: KeyvMongoConnectGridFS,
		id: ObjectId,
	): Promise<string | undefined> {
		const stream = client.bucket.openDownloadStream(id);
		return new Promise((resolve) => {
			const chunks: Uint8Array[] = [];
			stream.on("error", () => {
				resolve(undefined);
			});
			stream.on("end", () => {
				resolve(Buffer.concat(chunks).toString("utf8"));
			});
			stream.on("data", (chunk) => {
				chunks.push(chunk as Uint8Array);
			});
		});
	}

	/**
	 * Extracts MongoDB driver options from the provided options, filtering out Keyv-specific properties.
	 */
	private extractMongoOptions(options: KeyvMongoOptions): MongoClientOptions {
		const keyvKeys = new Set([
			"url",
			"collection",
			"namespace",
			"serialize",
			"deserialize",
			"uri",
			"useGridFS",
			"db",
			"readPreference",
			"emitErrors",
		]);

		const mongoOptions: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(options)) {
			if (!keyvKeys.has(key)) {
				mongoOptions[key] = value;
			}
		}

		return mongoOptions as MongoClientOptions;
	}

	/**
	 * Initializes the MongoDB connection, wires up client error events, and sets up indexes.
	 * Connection or setup failures are emitted as an `error` event and re-thrown so that the
	 * `connect` promise rejects instead of hanging.
	 */
	private async initConnection(): Promise<KeyvMongoConnect> {
		try {
			const client = new mongoClient(this._url, this._mongoOptions);
			await client.connect();

			// The driver relays topology `error` events (connection drops, timeouts) on the
			// MongoClient, so forward them to listeners on the adapter.
			client.on("error", (error) => {
				this.emit("error", error);
			});

			const database = client.db(this._db);

			if (this._useGridFS) {
				const bucket = new GridFSBucket(database, {
					readPreference: this._readPreference,
					bucketName: this._collection,
				});
				const store = database.collection(`${this._collection}.files`);

				await store.createIndex({ uploadDate: -1 });
				await store.createIndex({ "metadata.expiresAt": 1 });
				await store.createIndex({ "metadata.lastAccessed": 1 });
				await store.createIndex({ "metadata.filename": 1 });
				// Finds a key's files newest first, as reads and the iterator need.
				await store.createIndex({ "metadata.namespace": 1, filename: 1, uploadDate: -1, _id: -1 });

				return {
					useGridFS: true,
					bucket,
					store,
					chunks: database.collection(`${this._collection}.chunks`),
					db: database,
					mongoClient: client,
				};
			}

			const store = database.collection(this._collection);

			// Migration: drop old single-field unique index on key
			try {
				await store.dropIndex("key_1");
			} catch {
				// Index doesn't exist or already dropped - safe to ignore
			}

			await store.createIndex({ key: 1, namespace: 1 }, { unique: true, background: true });
			await store.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, background: true });

			return { useGridFS: false, store, mongoClient: client };
			/* v8 ignore start -- @preserve */
		} catch (error) {
			this.emit("error", error);
			throw error;
		}
		/* v8 ignore stop -- @preserve */
	}
}

/**
 * Helper function to create a Keyv instance with KeyvMongo as the storage adapter.
 * @param options - Optional {@link KeyvMongoOptions} configuration object or connection URI string.
 * @returns A new Keyv instance backed by MongoDB.
 */
export const createKeyv = (options?: KeyvMongoOptions | string) => {
	const store = new KeyvMongo(options);
	const namespace = typeof options === "object" ? options?.namespace : undefined;
	return new Keyv({ store, namespace });
};

export default KeyvMongo;
export type { KeyvMongoOptions } from "./types.js";
