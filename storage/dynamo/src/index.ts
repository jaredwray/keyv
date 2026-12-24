import {
	CreateTableCommand,
	DescribeTableCommand,
	DynamoDB,
	type DynamoDBClientConfig,
	ResourceInUseException,
	ResourceNotFoundException,
	UpdateTimeToLiveCommand,
	waitUntilTableExists,
} from "@aws-sdk/client-dynamodb";
import {
	type BatchGetCommandInput,
	type BatchWriteCommandInput,
	type DeleteCommandInput,
	DynamoDBDocument,
	type GetCommandInput,
	type PutCommandInput,
	type ScanCommandInput,
	type ScanCommandOutput,
} from "@aws-sdk/lib-dynamodb";
import { Hookified } from "hookified";
import {
	Keyv,
	type KeyvStorageAdapter,
	type KeyvStorageEntry,
	type KeyvStorageGetResult,
	keyvStorageCapability,
} from "keyv";

export class KeyvDynamo extends Hookified implements KeyvStorageAdapter {
	/** Declares the v6 absolute-`expires` storage contract via `capabilities.expires`. */
	public get capabilities() {
		return keyvStorageCapability(this);
	}

	private _namespace?: string;
	private _opts: Omit<KeyvDynamoOptions, "tableName"> & { tableName: string };
	private _client: DynamoDBDocument;
	private readonly _tableReady: Promise<void>;
	private _namespaceSeparator = "::";

	/**
	 * Creates a new KeyvDynamo adapter.
	 * @param options - A {@link KeyvDynamoOptions} object, or a DynamoDB endpoint URL string
	 * (equivalent to passing `{ endpoint }`). Because the options extend `DynamoDBClientConfig`,
	 * any AWS SDK client option (`region`, `credentials`, etc.) is also accepted. Defaults to
	 * `{ tableName: "keyv" }`.
	 */
	constructor(options: KeyvDynamoOptions | string) {
		super({ throwOnEmptyListeners: false });
		options ??= {};
		if (typeof options === "string") {
			options = { endpoint: options };
		}

		// `uri` is an alias for `endpoint`; `endpoint` wins when both are set.
		const { uri, ...rest } = options;

		this._opts = {
			tableName: "keyv",
			...rest,
			endpoint: rest.endpoint ?? uri,
		};

		if (this._opts.namespace) {
			this._namespace = this._opts.namespace;
		}

		if (this._opts.namespaceSeparator !== undefined) {
			this._namespaceSeparator = this._opts.namespaceSeparator;
		}

		this._client = DynamoDBDocument.from(new DynamoDB(this._opts));

		this._tableReady = this.ensureTable(this._opts.tableName).catch((error: unknown) => {
			this.emit("error", error);
		});
	}

	/**
	 * Gets the namespace used to prefix keys.
	 * @returns The configured namespace, or `undefined` if none is set.
	 */
	public get namespace(): string | undefined {
		return this._namespace;
	}

	/**
	 * Sets the namespace used to prefix keys.
	 * @param value - The namespace to use, or `undefined` to clear it.
	 */
	public set namespace(value: string | undefined) {
		this._namespace = value;
	}

	/**
	 * Gets the underlying DynamoDB Document client instance.
	 * @returns The `DynamoDBDocument` client used for all operations.
	 */
	public get client(): DynamoDBDocument {
		return this._client;
	}

	/**
	 * Sets the underlying DynamoDB Document client instance.
	 * @param value - The `DynamoDBDocument` client to use for all operations.
	 */
	public set client(value: DynamoDBDocument) {
		this._client = value;
	}

	/**
	 * Gets the DynamoDB table name.
	 * @returns The name of the table used for storage.
	 */
	public get tableName(): string {
		return this._opts.tableName;
	}

	/**
	 * Gets the DynamoDB endpoint URL, if configured.
	 * @returns The endpoint URL, or `undefined` if none is configured.
	 */
	public get endpoint(): string | undefined {
		return this._opts.endpoint as string | undefined;
	}

	/**
	 * Gets the separator placed between the namespace and key.
	 * @default '::'
	 * @returns The namespace/key separator.
	 */
	public get namespaceSeparator(): string {
		return this._namespaceSeparator;
	}

	/**
	 * Sets the separator placed between the namespace and key.
	 * @param value - The separator to place between the namespace and key.
	 */
	public set namespaceSeparator(value: string) {
		this._namespaceSeparator = value;
	}

	/**
	 * Creates a prefixed key by prepending the namespace and separator.
	 * @param key - The key to prefix
	 * @param namespace - The namespace to prepend. If not provided, the key is returned as-is.
	 * @returns The prefixed key (e.g., `'namespace::key'`), or the original key if no namespace is given.
	 */
	public createKeyPrefix(key: string, namespace?: string): string {
		if (namespace) {
			return `${namespace}${this._namespaceSeparator}${key}`;
		}

		return key;
	}

	/**
	 * Removes the namespace prefix from the start of a key.
	 * @param key - The key to strip the prefix from
	 * @param namespace - The namespace prefix to remove. If not provided, the key is returned as-is.
	 * @returns The key without the namespace prefix, or the key unchanged if it does not start with it.
	 */
	public removeKeyPrefix(key: string, namespace?: string): string {
		if (namespace) {
			const prefix = `${namespace}${this._namespaceSeparator}`;
			if (key.startsWith(prefix)) {
				return key.slice(prefix.length);
			}
		}

		return key;
	}

	/**
	 * Formats a key by prepending the namespace if one is set. A key that already starts with the
	 * namespace prefix gets it again, so it stays distinct from the key without it.
	 * @param key - The key to format
	 * @returns The formatted key with namespace prefix, or the original key if no namespace is set.
	 */
	public formatKey(key: string): string {
		return this.createKeyPrefix(key, this._namespace);
	}

	/**
	 * Stores a value in DynamoDB.
	 * @param key - The key to store
	 * @param value - The value to store
	 * @param expires - Absolute expiry as Unix ms since epoch, or `undefined` for no expiry.
	 * @returns `true` if the value was stored, `false` if the write failed.
	 */
	public async set(key: string, value: unknown, expires?: number): Promise<boolean> {
		try {
			await this._tableReady;

			const putInput: PutCommandInput = {
				TableName: this._opts.tableName,
				Item: this.createItem(key, value, expires),
			};

			await this._client.put(putInput);
			return true;
			/* v8 ignore start -- @preserve */
		} catch (error) {
			this.emit("error", error);
			return false;
		}
		/* v8 ignore stop -- @preserve */
	}

	/**
	 * Stores multiple values in DynamoDB.
	 * @template Value - The type of the values being stored.
	 * @param entries - An array of `{ key, value, expires? }` entries, where `expires` is an
	 * absolute Unix ms timestamp (or `undefined` for no expiry).
	 * @returns An array of booleans, one per entry, indicating which writes succeeded.
	 */
	public async setMany<Value>(entries: KeyvStorageEntry<Value>[]): Promise<boolean[] | undefined> {
		try {
			await this._tableReady;

			if (entries.length === 0) {
				return entries.map(() => true);
			}

			const putRequests = entries.map(({ key, value, expires }) => ({
				PutRequest: { Item: this.createItem(key, value, expires) },
			}));

			const results = new Array<boolean>(entries.length).fill(true);

			// Build a map from formatted key to original index for unprocessed item lookup
			const keyToIndex = new Map<string, number>();
			for (let idx = 0; idx < putRequests.length; idx++) {
				const id = putRequests[idx].PutRequest.Item.id as string;
				keyToIndex.set(id, idx);
			}

			// BatchWrite supports max 25 items per request
			const chunkSize = 25;
			for (let i = 0; i < putRequests.length; i += chunkSize) {
				const chunk = putRequests.slice(i, i + chunkSize);
				const batchWriteInput: BatchWriteCommandInput = {
					RequestItems: {
						[this._opts.tableName]: chunk,
					},
				};

				const response = await this._client.batchWrite(batchWriteInput);
				const unprocessed = response.UnprocessedItems?.[this._opts.tableName];
				if (unprocessed) {
					for (const item of unprocessed) {
						const id = item.PutRequest?.Item?.id as string | undefined;
						const index = id ? keyToIndex.get(id) : undefined;
						if (index !== undefined) {
							results[index] = false;
						}
					}
				}
			}

			return results;
			/* v8 ignore start -- @preserve */
		} catch (error) {
			this.emit("error", error);
			return entries.map(() => false);
		}
		/* v8 ignore stop -- @preserve */
	}

	/**
	 * Retrieves a value from DynamoDB.
	 * @template Value - The expected type of the stored value.
	 * @param key - The key to retrieve
	 * @returns The stored value, or `undefined` if the key does not exist or has expired.
	 */
	public async get<Value>(key: string): Promise<KeyvStorageGetResult<Value>> {
		try {
			await this._tableReady;

			const getInput: GetCommandInput = {
				TableName: this._opts.tableName,
				Key: {
					id: this.formatKey(key),
				},
			};
			const { Item } = await this._client.get(getInput);
			if (!Item) {
				return undefined as KeyvStorageGetResult<Value>;
			}

			if (this.isExpired(Item)) {
				await this.deleteExpired(key);
				return undefined as KeyvStorageGetResult<Value>;
			}

			return Item.value as KeyvStorageGetResult<Value>;
			/* v8 ignore start -- @preserve */
		} catch (error) {
			this.emit("error", error);
			return undefined as KeyvStorageGetResult<Value>;
		}
		/* v8 ignore stop -- @preserve */
	}

	/**
	 * Retrieves multiple values from DynamoDB.
	 * @template Value - The expected type of the stored values.
	 * @param keys - An array of keys to retrieve
	 * @returns An array of stored values corresponding to each key, with `undefined` for
	 * keys that are missing or expired.
	 */
	public async getMany<Value>(
		keys: string[],
	): Promise<Array<KeyvStorageGetResult<Value | undefined>>> {
		try {
			await this._tableReady;

			const formattedKeys = keys.map((key) => this.formatKey(key));
			const allItems: Record<string, unknown>[] = [];

			// BatchGetItem supports max 100 keys per request
			const chunkSize = 100;
			for (let i = 0; i < formattedKeys.length; i += chunkSize) {
				const chunk = formattedKeys.slice(i, i + chunkSize);
				let unprocessedKeys: BatchGetCommandInput["RequestItems"] | undefined = {
					[this._opts.tableName]: {
						Keys: chunk.map((key) => ({ id: key })),
					},
				};

				while (unprocessedKeys && Object.keys(unprocessedKeys).length > 0) {
					const batchGetInput: BatchGetCommandInput = {
						RequestItems: unprocessedKeys,
					};
					const result = await this._client.batchGet(batchGetInput);
					const items = result.Responses?.[this._opts.tableName] ?? [];
					allItems.push(...items);
					unprocessedKeys =
						result.UnprocessedKeys && Object.keys(result.UnprocessedKeys).length > 0
							? result.UnprocessedKeys
							: undefined;
				}
			}

			const now = Date.now();
			const itemMap = new Map(allItems.map((item) => [item?.id, item]));
			const expiredKeys: string[] = [];
			const results = formattedKeys.map((formattedKey, index) => {
				const item = itemMap.get(formattedKey);
				if (!item) {
					return undefined as KeyvStorageGetResult<Value>;
				}

				if (this.isExpired(item, now)) {
					expiredKeys.push(keys[index]);
					return undefined as KeyvStorageGetResult<Value>;
				}

				return item.value as KeyvStorageGetResult<Value>;
			});

			// Delete expired entries
			await Promise.all(expiredKeys.map(async (key) => this.deleteExpired(key)));

			return results;
			/* v8 ignore start -- @preserve */
		} catch (error) {
			this.emit("error", error);
			return keys.map(() => undefined as KeyvStorageGetResult<Value>);
		}
		/* v8 ignore stop -- @preserve */
	}

	/**
	 * Deletes a key from DynamoDB. An expired item is deleted too, but reported as missing, as
	 * `get` and `has` do.
	 * @param key - The key to delete
	 * @returns `true` if the key held a value that had not expired and was deleted, `false`
	 * otherwise.
	 */
	public async delete(key: string): Promise<boolean> {
		try {
			await this._tableReady;

			const deleteInput: DeleteCommandInput = {
				TableName: this._opts.tableName,
				Key: {
					id: this.formatKey(key),
				},
				ReturnValues: "ALL_OLD",
			};

			const { Attributes } = await this._client.delete(deleteInput);
			return Attributes?.value !== undefined && !this.isExpired(Attributes);
			/* v8 ignore start -- @preserve */
		} catch (error) {
			this.emit("error", error);
			return false;
		}
		/* v8 ignore stop -- @preserve */
	}

	/**
	 * Deletes multiple keys from DynamoDB. Expired items are deleted too, but reported as missing.
	 * @param keys - An array of keys to delete
	 * @returns An array of booleans indicating whether each key held a value that had not expired
	 * and was deleted.
	 */
	public async deleteMany(keys: string[]): Promise<boolean[]> {
		try {
			await this._tableReady;

			if (keys.length === 0) {
				return [];
			}

			const results = await Promise.all(keys.map(async (key) => this.delete(key)));

			return results;
			/* v8 ignore start -- @preserve */
		} catch (error) {
			this.emit("error", error);
			return keys.map(() => false);
		}
		/* v8 ignore stop -- @preserve */
	}

	/**
	 * Clears data from DynamoDB. If a namespace is set, only keys with
	 * the namespace prefix are deleted. Otherwise, all keys are deleted.
	 * The whole table is scanned, one page at a time, since a single scan returns at most 1 MB.
	 * @returns A promise that resolves once the matching keys have been deleted.
	 */
	public async clear(): Promise<void> {
		try {
			await this._tableReady;

			let lastEvaluatedKey: Record<string, unknown> | undefined;
			do {
				const scanResult = await this._client.scan({
					TableName: this._opts.tableName,
					ProjectionExpression: "id",
					ExclusiveStartKey: lastEvaluatedKey,
				});

				lastEvaluatedKey = scanResult.LastEvaluatedKey as Record<string, unknown> | undefined;

				const keys = this.extractKey(scanResult).map((id) =>
					this.removeKeyPrefix(id, this._namespace),
				);

				await this.deleteMany(keys);
			} while (lastEvaluatedKey);
			/* v8 ignore start -- @preserve */
		} catch (error) {
			this.emit("error", error);
		}
		/* v8 ignore stop -- @preserve */
	}

	/**
	 * Checks whether a key exists in DynamoDB.
	 * @param key - The key to check
	 * @returns `true` if the key exists, `false` otherwise.
	 */
	public async has(key: string): Promise<boolean> {
		try {
			await this._tableReady;

			const getInput: GetCommandInput = {
				TableName: this._opts.tableName,
				Key: {
					id: this.formatKey(key),
				},
			};
			const { Item } = await this._client.get(getInput);
			if (!Item) {
				return false;
			}

			if (this.isExpired(Item)) {
				await this.deleteExpired(key);
				return false;
			}

			return Item.value !== undefined;
			/* v8 ignore start -- @preserve */
		} catch {
			return false;
		}
		/* v8 ignore stop -- @preserve */
	}

	/**
	 * Checks whether multiple keys exist in DynamoDB.
	 * @param keys - An array of keys to check
	 * @returns An array of booleans indicating whether each key exists.
	 */
	public async hasMany(keys: string[]): Promise<boolean[]> {
		try {
			await this._tableReady;

			const formattedKeys = keys.map((key) => this.formatKey(key));
			const allItems: Record<string, unknown>[] = [];

			// BatchGetItem supports max 100 keys per request
			const chunkSize = 100;
			for (let i = 0; i < formattedKeys.length; i += chunkSize) {
				const chunk = formattedKeys.slice(i, i + chunkSize);
				let unprocessedKeys: BatchGetCommandInput["RequestItems"] | undefined = {
					[this._opts.tableName]: {
						Keys: chunk.map((key) => ({ id: key })),
					},
				};

				while (unprocessedKeys && Object.keys(unprocessedKeys).length > 0) {
					const batchGetInput: BatchGetCommandInput = {
						RequestItems: unprocessedKeys,
					};
					const result = await this._client.batchGet(batchGetInput);
					const items = result.Responses?.[this._opts.tableName] ?? [];
					allItems.push(...items);
					unprocessedKeys =
						result.UnprocessedKeys && Object.keys(result.UnprocessedKeys).length > 0
							? result.UnprocessedKeys
							: undefined;
				}
			}

			const now = Date.now();
			const itemMap = new Map(allItems.map((item) => [item?.id, item]));
			const expiredKeys: string[] = [];
			const results = formattedKeys.map((formattedKey, index) => {
				const item = itemMap.get(formattedKey);
				if (!item || item.value === undefined) {
					return false;
				}

				if (this.isExpired(item, now)) {
					expiredKeys.push(keys[index]);
					return false;
				}

				return true;
			});

			await Promise.all(expiredKeys.map(async (key) => this.deleteExpired(key)));

			return results;
			/* v8 ignore start -- @preserve */
		} catch {
			return keys.map(() => false);
		}
		/* v8 ignore stop -- @preserve */
	}

	/**
	 * Disconnects from the DynamoDB client. This is a no-op for DynamoDB
	 * since it uses HTTP requests and does not maintain a persistent connection.
	 * @returns A promise that resolves immediately.
	 */
	public async disconnect(): Promise<void> {
		// DynamoDB uses HTTP requests, no persistent connection to close.
	}

	/**
	 * Iterates over all key-value pairs in the store matching the configured namespace.
	 * Keys are returned without the namespace prefix. Does not require a namespace to be
	 * passed; it uses the namespace configured on the adapter.
	 * @template Value - The expected type of the stored values.
	 * @yields `[key, value]` pairs as an async generator.
	 */
	public async *iterator<Value>(): AsyncGenerator<
		Array<string | Awaited<Value> | undefined>,
		void
	> {
		await this._tableReady;

		const prefix = this._namespace ? `${this._namespace}${this._namespaceSeparator}` : "";
		let lastEvaluatedKey: Record<string, unknown> | undefined;

		do {
			const scanParams: ScanCommandInput = {
				TableName: this._opts.tableName,
				ExclusiveStartKey: lastEvaluatedKey,
			};

			if (prefix) {
				scanParams.FilterExpression = "begins_with(id, :prefix)";
				scanParams.ExpressionAttributeValues = { ":prefix": prefix };
			}

			const scanResult = await this._client.scan(scanParams);

			lastEvaluatedKey = scanResult.LastEvaluatedKey as Record<string, unknown> | undefined;

			const now = Date.now();
			for (const item of scanResult.Items ?? []) {
				/* v8 ignore next 3 -- @preserve */
				if (this.isExpired(item, now)) {
					await this.deleteExpired(this.removeKeyPrefix(item.id as string, this._namespace));
					continue;
				}

				yield [
					this.removeKeyPrefix(item.id as string, this._namespace),
					item.value as Awaited<Value>,
				];
			}
		} while (lastEvaluatedKey);
	}

	/**
	 * Extracts keys from a DynamoDB scan result, filtering by namespace.
	 * @param output - The scan command output
	 * @param keyProperty - The property name for the key field (default: 'id')
	 * @returns An array of matching keys.
	 */
	public extractKey(output: ScanCommandOutput, keyProperty = "id"): string[] {
		const prefix = this._namespace ? `${this._namespace}${this._namespaceSeparator}` : "";
		return (output.Items ?? [])
			.map((item) => item[keyProperty])
			.filter((key) => key.startsWith(prefix));
	}

	/**
	 * Ensures the DynamoDB table exists and is active.
	 * @param tableName - The table name to check or create
	 * @returns A promise that resolves once the table exists and is active.
	 */
	public async ensureTable(tableName: string): Promise<void> {
		try {
			const response = await this._client.send(new DescribeTableCommand({ TableName: tableName }));
			// Table exists but may be in CREATING status - wait if needed
			if (response.Table?.TableStatus !== "ACTIVE") {
				await waitUntilTableExists(
					{ client: this._client, maxWaitTime: 60 },
					{ TableName: tableName },
				);
			}
		} catch (error) {
			if (
				error instanceof ResourceNotFoundException ||
				(error as Error).name === "ResourceNotFoundException"
			) {
				await this.createTable(tableName);
			} else {
				throw error;
			}
		}
	}

	/**
	 * Creates a new DynamoDB table with TTL support.
	 * @param tableName - The table name to create
	 * @returns A promise that resolves once the table has been created and is active.
	 */
	public async createTable(tableName: string): Promise<void> {
		try {
			// Check if the table already exists before attempting to create it
			const response = await this._client.send(new DescribeTableCommand({ TableName: tableName }));

			/* v8 ignore start -- @preserve */
			// Table already exists - wait for it to become active if needed
			if (response.Table?.TableStatus !== "ACTIVE") {
				await waitUntilTableExists(
					{ client: this._client, maxWaitTime: 60 },
					{ TableName: tableName },
				);
			}

			return;
		} catch (error) {
			// Table does not exist, proceed to create it
			if (
				!(error instanceof ResourceNotFoundException) &&
				(error as Error).name !== "ResourceNotFoundException"
			) {
				throw error;
			}
			/* v8 ignore stop */
		}

		try {
			await this._client.send(
				new CreateTableCommand({
					TableName: tableName,
					KeySchema: [{ AttributeName: "id", KeyType: "HASH" }],
					AttributeDefinitions: [{ AttributeName: "id", AttributeType: "S" }],
					BillingMode: "PAY_PER_REQUEST",
				}),
			);

			await waitUntilTableExists(
				{ client: this._client, maxWaitTime: 60 },
				{ TableName: tableName },
			);

			try {
				await this._client.send(
					new UpdateTimeToLiveCommand({
						TableName: tableName,
						TimeToLiveSpecification: {
							AttributeName: "expiresAt",
							Enabled: true,
						},
					}),
				);
			} catch {
				// TTL may already be enabled by a concurrent creator - safe to ignore
			}
		} catch (error) {
			/* v8 ignore next -- @preserve */
			if (
				error instanceof ResourceInUseException ||
				(error as Error).name === "ResourceInUseException"
			) {
				await waitUntilTableExists(
					{ client: this._client, maxWaitTime: 60 },
					{ TableName: tableName },
				);

				// Ensure TTL is enabled even when we lost the table creation race
				try {
					await this._client.send(
						new UpdateTimeToLiveCommand({
							TableName: tableName,
							TimeToLiveSpecification: {
								AttributeName: "expiresAt",
								Enabled: true,
							},
						}),
					);
				} catch {
					// TTL may already be enabled - safe to ignore
				}
			} else {
				throw error;
			}
		}
	}

	/**
	 * Deletes an item only if it is still expired, so a value written after the read is kept.
	 * The condition matches {@link isExpired}.
	 * @param key - The key, before the namespace prefix is added.
	 */
	private async deleteExpired(key: string): Promise<void> {
		const now = Date.now();
		try {
			await this._client.delete({
				TableName: this._opts.tableName,
				Key: { id: this.formatKey(key) },
				ConditionExpression:
					"expiresAtMs <= :now OR (attribute_not_exists(expiresAtMs) AND expiresAt <= :limit)",
				ExpressionAttributeValues: { ":now": now, ":limit": now / 1000 + 1 },
			});
		} catch (error) {
			if ((error as Error).name !== "ConditionalCheckFailedException") {
				this.emit("error", error);
			}
		}
	}

	/**
	 * Builds the DynamoDB item stored for a key. An item with an expiry records it twice:
	 * `expiresAt` in seconds, which DynamoDB TTL reads, and `expiresAtMs` in milliseconds. An item
	 * without an expiry has neither attribute, so it is kept until it is deleted.
	 * @param key - The key, before the namespace prefix is added.
	 * @param value - The value to store.
	 * @param expires - Absolute expiry as Unix ms since epoch, or `undefined` for no expiry.
	 * @returns The item to write.
	 */
	private createItem(key: string, value: unknown, expires?: number): Record<string, unknown> {
		const item: Record<string, unknown> = { id: this.formatKey(key), value };
		if (typeof expires === "number") {
			item.expiresAt = Math.ceil(expires / 1000);
			item.expiresAtMs = expires;
		}

		return item;
	}

	/**
	 * Determines whether a stored item has expired, based on its `expiresAtMs`
	 * (millisecond) or `expiresAt` (second) fields.
	 * @param item - The raw DynamoDB item to inspect.
	 * @param now - The reference timestamp in milliseconds. Defaults to `Date.now()`.
	 * @returns `true` if the item has expired, `false` if it is still valid or has no expiry.
	 */
	private isExpired(item: Record<string, unknown>, now: number = Date.now()): boolean {
		if (typeof item.expiresAtMs === "number") {
			return item.expiresAtMs <= now;
		}
		if (typeof item.expiresAt === "number") {
			return (item.expiresAt - 1) * 1000 <= now;
		}
		return false;
	}
}

export default KeyvDynamo;

/**
 * Configuration options for the {@link KeyvDynamo} adapter. Extends
 * [`DynamoDBClientConfig`](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/client/dynamodb/),
 * so any AWS SDK client option (`endpoint`, `region`, `credentials`, etc.) is also accepted.
 */
export type KeyvDynamoOptions = {
	/** Key prefix used to isolate entries belonging to this instance. */
	namespace?: string;
	/** Separator placed between the namespace and key. Defaults to `"::"`. */
	namespaceSeparator?: string;
	/** The DynamoDB table name. Created automatically if it does not exist. Defaults to `"keyv"`. */
	tableName?: string;
	/** Alias for `endpoint`. `endpoint` takes precedence when both are set. */
	uri?: string;
} & DynamoDBClientConfig;

/**
 * Creates a Keyv instance with the DynamoDB adapter.
 * @param options - Options for the adapter including DynamoDB client configuration and table settings.
 * @returns A Keyv instance with the DynamoDB adapter
 */
export function createKeyv(options?: KeyvDynamoOptions | string): Keyv {
	const adapter = new KeyvDynamo(options ?? {});

	if (typeof options === "object" && options?.namespace) {
		adapter.namespace = options.namespace;
		const keyv = new Keyv(adapter, {
			namespace: options.namespace,
		});

		return keyv;
	}

	const keyv = new Keyv(adapter);
	keyv.namespace = undefined; // Ensure no namespace is set
	return keyv;
}

export { Keyv } from "keyv";
