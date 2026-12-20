/** User metadata of an object. The provider gives the names in lowercase. */
export type ObjectStorageMetadata = Record<string, string>;

/** The metadata and version of an object, without its body. */
export type ObjectStorageHead = {
	/** The user metadata of the object. */
	metadata: ObjectStorageMetadata;
	/** An opaque version token, such as an ETag or a GCS generation. */
	version?: string;
};

/** An object with its body. */
export type ObjectStorageObject = ObjectStorageHead & {
	/** The body of the object, decoded as UTF-8. */
	body: string;
};

/** One object in a list page. */
export type ObjectStorageListEntry = {
	/** The full object key. */
	key: string;
	/** The user metadata. It is present only when the service returns it in a listing. */
	metadata?: ObjectStorageMetadata;
	/** An opaque version token, when the listing returns one. */
	version?: string;
};

/** One page of a listing. */
export type ObjectStorageListPage = {
	/** The objects in this page. A page can hold fewer objects than the limit. */
	entries: ObjectStorageListEntry[];
	/** The cursor for the next page. It is `undefined` when no more pages exist. */
	cursor?: string;
};

/** Options for {@link ObjectStorageProvider.put}. */
export type ObjectStoragePutOptions = {
	/** The user metadata to write. Names are lowercase letters and digits only. */
	metadata: ObjectStorageMetadata;
	/** The content type of the body. */
	contentType: string;
	/** The absolute expiry in Unix ms. A provider can use it for a native cleanup feature. */
	expires?: number;
};

/** Options for {@link ObjectStorageProvider.list}. */
export type ObjectStorageListOptions = {
	/** Only list objects whose key starts with this prefix. An empty string lists all objects. */
	prefix: string;
	/** The cursor from the previous page. */
	cursor?: string;
	/** The maximum number of objects in the page. The provider uses its default when omitted. */
	limit?: number;
};

/**
 * The contract between {@link KeyvObjectStorage} and an object storage service. A provider does
 * the storage calls only. The adapter does the Keyv logic: keys, expiry, values, and errors.
 *
 * - `get` and `head` return `undefined` only when the object does not exist. All other failures
 *   throw the error of the service.
 * - `delete` returns `true` when it deleted the object, `false` when the object did not exist or
 *   the version condition failed, and `undefined` when the service does not tell.
 * - `deleteMany` exists only when the service has a batch delete API. It ignores missing objects
 *   and throws when a different failure occurs.
 * - Providers do not emit events. The adapter catches errors and emits them.
 */
export type ObjectStorageProvider = {
	/** A short name for the provider, such as `"s3"`. */
	readonly name: string;
	/** Reads an object with its body and metadata. */
	get(key: string): Promise<ObjectStorageObject | undefined>;
	/** Reads the metadata of an object without its body. */
	head(key: string): Promise<ObjectStorageHead | undefined>;
	/** Writes an object. A write replaces an object that has the same key. */
	put(key: string, body: string, options: ObjectStoragePutOptions): Promise<void>;
	/**
	 * Deletes an object. When `options.version` is set and the service supports it, the provider
	 * deletes the object only if its version is the same.
	 */
	delete(key: string, options?: { version?: string }): Promise<boolean | undefined>;
	/** Deletes many objects with the batch API of the service. */
	deleteMany?(keys: string[]): Promise<void>;
	/** Lists one page of objects. */
	list(options: ObjectStorageListOptions): Promise<ObjectStorageListPage>;
};

/** Options for {@link KeyvObjectStorage}. */
export type KeyvObjectStorageOptions = {
	/** The provider that does the storage calls, such as an `S3Provider`. */
	provider: ObjectStorageProvider;
	/** The namespace. Keys of different namespaces do not collide. */
	namespace?: string;
	/** The text between the namespace and the key. Defaults to `"::"`. */
	namespaceSeparator?: string;
	/**
	 * Text in front of each object key, such as `"cache/"`. Use it to share a bucket with other
	 * data. `clear()` deletes only the objects under this prefix. Defaults to `""`.
	 */
	keyPrefix?: string;
	/** The maximum number of storage calls that run at the same time in a batch method. Defaults to `10`. */
	concurrency?: number;
	/** The page size for listings in `clear()` and `iterator()`. Defaults to the provider default. */
	listPageSize?: number;
	/** The content type of the objects. Defaults to `"text/plain; charset=utf-8"`. */
	contentType?: string;
};
