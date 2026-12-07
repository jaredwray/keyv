import { Hookified } from "hookified";
import Keyv, {
	type KeyvAny,
	type KeyvStorageAdapter,
	type KeyvStorageEntry,
	type KeyvStorageGetResult,
	keyvStorageCapability,
} from "keyv";
import mysql, { type PoolOptions } from "mysql2";
import { createPool } from "./pool.js";
import type { KeyvMysqlKeyColumnOptions, KeyvMysqlOptions } from "./types.js";

const UTF8_MAX_BYTES_PER_CODE_POINT = 4;
const MYSQL_MAX_COMPOSITE_INDEX_BYTES = 3072;
const MAX_TIMER_DELAY_MILLISECONDS = 2_147_483_647;

/**
 * Escapes a MySQL identifier (table/column name) to prevent SQL injection.
 * Handles database-qualified names like "mydb.table" by escaping each segment.
 * Uses backtick escaping as per MySQL standards.
 * @returns {string} The safely escaped MySQL identifier.
 */
function escapeIdentifier(identifier: string): string {
	// Split on '.' to handle database-qualified names (e.g., "mydb.cache")
	// Escape each segment individually, then join with '.'
	return identifier
		.split(".")
		.map((segment) => `\`${segment.replace(/`/g, "``")}\``)
		.join(".");
}

/**
 * Ensures the configured key columns fit within MySQL's composite-index limit.
 * @returns {void}
 */
function validateCompositeIndexLength(keyLength: number, namespaceLength: number): void {
	for (const [name, value] of [
		["keyLength", keyLength],
		["namespaceLength", namespaceLength],
	] as const) {
		if (!Number.isSafeInteger(value) || value <= 0) {
			throw new RangeError(`${name} must be a positive safe integer`);
		}
	}

	const indexByteLength = (keyLength + namespaceLength) * UTF8_MAX_BYTES_PER_CODE_POINT;
	if (indexByteLength > MYSQL_MAX_COMPOSITE_INDEX_BYTES) {
		throw new RangeError(
			`keyLength and namespaceLength require ${indexByteLength} index bytes, exceeding MySQL's ${MYSQL_MAX_COMPOSITE_INDEX_BYTES}-byte composite index limit`,
		);
	}
}

/** A column in an index, as `SHOW INDEX` reports it. */
type IndexColumn = {
	/** The column's name, in lowercase. */
	name: string;
	/** How many leading bytes or characters the index covers, or `null` when it covers all of them. */
	prefixLength: number | null;
};

/**
 * Makes `(namespace, id)` unique, so an upsert only replaces the row with the same namespace and
 * key. The primary key becomes `(namespace, id)` when the table has none, when it is only on
 * Keyv's own `namespace` and `id` columns (such as the primary key on `id` that Keyv v5 created,
 * or one that covers only a prefix of the columns), or when it is the primary key MySQL generated
 * for a table created without one, which is dropped with its `my_row_id` column. The unique
 * `(namespace, id)` index that earlier v6 releases used in place of a primary key is dropped in the
 * same `ALTER TABLE`, so the table always has a primary key, as servers with
 * `sql_require_primary_key` or generated invisible primary keys require. A primary key on any other
 * column was added by the table's owner, so it and its columns are kept, and `(namespace, id)` gets
 * a unique index instead.
 * @returns {Promise<void>} Resolves once `(namespace, id)` is unique.
 */
async function ensurePrimaryKey(
	query: SqlQuery,
	tableEsc: string,
	uniqueIndexName: string,
): Promise<void> {
	const changes = await planKeyChanges(query, tableEsc, uniqueIndexName);
	if (changes.length === 0) {
		return;
	}

	try {
		await query(`ALTER TABLE ${tableEsc} ${changes.join(", ")}`);
	} catch (error) {
		// Another adapter may have migrated the table first.
		if ((await planKeyChanges(query, tableEsc, uniqueIndexName)).length > 0) {
			throw error;
		}
	}
}

/**
 * Lists the `ALTER TABLE` changes {@link ensurePrimaryKey} makes to a table.
 * @returns {Promise<string[]>} The changes, or `[]` when `(namespace, id)` is already unique.
 */
async function planKeyChanges(
	query: SqlQuery,
	tableEsc: string,
	uniqueIndexName: string,
): Promise<string[]> {
	const rows = (await query(
		mysql.format(`SHOW INDEX FROM ${tableEsc} WHERE Key_name IN ('PRIMARY', ?)`, [uniqueIndexName]),
	)) as mysql.RowDataPacket[];
	const primaryKeyRows = rows.filter((row) => row.Key_name === "PRIMARY");
	const uniqueIndexRows = rows.filter((row) => row.Key_name !== "PRIMARY");
	const primaryKey = readIndexColumns(primaryKeyRows);
	const uniqueIndexEsc = `\`${uniqueIndexName.replace(/`/g, "``")}\``;
	const dropUniqueIndex = uniqueIndexRows.length > 0 ? [`DROP INDEX ${uniqueIndexEsc}`] : [];
	if (isNamespaceIdIndex(primaryKey)) {
		return dropUniqueIndex;
	}

	const generated = await hasGeneratedPrimaryKey(query, tableEsc, primaryKey);
	if (
		generated ||
		primaryKey.every((column) => column.name === "namespace" || column.name === "id")
	) {
		return [
			...(primaryKey.length > 0 || generated ? ["DROP PRIMARY KEY"] : []),
			// MySQL won't drop a generated invisible primary key without its column.
			...(generated ? ["DROP COLUMN my_row_id"] : []),
			"ADD PRIMARY KEY (namespace, id)",
			...dropUniqueIndex,
		];
	}

	if (
		isNamespaceIdIndex(readIndexColumns(uniqueIndexRows)) &&
		uniqueIndexRows.every((row) => Number(row.Non_unique) === 0)
	) {
		return [];
	}

	return [...dropUniqueIndex, `ADD UNIQUE INDEX ${uniqueIndexEsc} (namespace, id)`];
}

/**
 * Reads an index's columns from its `SHOW INDEX` rows.
 * @returns {IndexColumn[]} The index's columns in order, or `[]` when there are no rows.
 */
function readIndexColumns(rows: mysql.RowDataPacket[]): IndexColumn[] {
	return [...rows]
		.sort((a, b) => Number(a.Seq_in_index) - Number(b.Seq_in_index))
		.map((row) => ({
			name: String(row.Column_name).toLowerCase(),
			prefixLength: row.Sub_part === null ? null : Number(row.Sub_part),
		}));
}

/**
 * Checks whether an index covers all of `namespace` and then all of `id`, and nothing else. An
 * index on a prefix of either column treats different keys that share the prefix as duplicates.
 * @returns {boolean} `true` for a full `(namespace, id)` index.
 */
function isNamespaceIdIndex(columns: IndexColumn[]): boolean {
	return (
		columns.length === 2 &&
		columns[0].name === "namespace" &&
		columns[1].name === "id" &&
		columns.every((column) => column.prefixLength === null)
	);
}

/**
 * Checks whether a table's primary key is the one MySQL generates for a table created without one.
 * MySQL counts a primary key as generated only when its one column is the table's first and is
 * `my_row_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT INVISIBLE`, so a column the table's owner
 * added with that name is not one. With `show_gipk_in_create_table_and_information_schema` off,
 * MySQL leaves a generated key and its column out of `SHOW INDEX` and `SHOW COLUMNS`, so when no
 * primary key is shown, a `my_row_id` column a query can read but `SHOW COLUMNS` leaves out is one.
 * @returns {Promise<boolean>} `true` when the primary key is MySQL's generated key.
 */
async function hasGeneratedPrimaryKey(
	query: SqlQuery,
	tableEsc: string,
	primaryKey: IndexColumn[],
): Promise<boolean> {
	if (primaryKey.length > 1 || (primaryKey.length === 1 && primaryKey[0].name !== "my_row_id")) {
		return false;
	}

	const columns = (await query(`SHOW COLUMNS FROM ${tableEsc}`)) as mysql.RowDataPacket[];
	if (primaryKey.length === 1) {
		const [first] = columns;
		const extra = String(first.Extra).toLowerCase().split(" ");
		return (
			String(first.Field).toLowerCase() === "my_row_id" &&
			/^bigint(\(\d+\))? unsigned$/i.test(String(first.Type)) &&
			first.Null === "NO" &&
			extra.includes("auto_increment") &&
			extra.includes("invisible")
		);
	}

	if (columns.some((column) => String(column.Field).toLowerCase() === "my_row_id")) {
		return false;
	}

	try {
		await query(`SELECT my_row_id FROM ${tableEsc} LIMIT 0`);
		return true;
	} catch {
		// The table has no my_row_id column.
		return false;
	}
}

/**
 * Ensures a positive cleanup interval fits within Node.js's timer delay limit.
 * @returns {void}
 */
function validateIntervalExpiration(value: number | undefined): void {
	if (
		value !== undefined &&
		value > 0 &&
		(!Number.isFinite(value) || value * 1000 > MAX_TIMER_DELAY_MILLISECONDS)
	) {
		throw new RangeError(
			`intervalExpiration must not exceed ${MAX_TIMER_DELAY_MILLISECONDS / 1000} seconds`,
		);
	}
}

/**
 * Validates and encodes a key or namespace as byte-exact UTF-8 for VARBINARY storage.
 * @returns {Buffer} The UTF-8 encoded key or namespace.
 */
function encodeKeyPart(
	value: string,
	maximumLength: number,
	optionName: "keyLength" | "namespaceLength",
): Buffer {
	const characterLength = Array.from(value).length;
	if (characterLength > maximumLength) {
		throw new RangeError(
			`Value has ${characterLength} characters, exceeding the configured ${optionName} of ${maximumLength}`,
		);
	}

	return Buffer.from(value, "utf8");
}

type QueryType<T> = Promise<
	T extends
		| mysql.RowDataPacket[][]
		| mysql.RowDataPacket[]
		| mysql.ResultSetHeader
		| mysql.ResultSetHeader[]
		? T
		: never
>;

type ConnectionPool = ReturnType<typeof createPool>;
type SqlQuery = (sql: string) => Promise<unknown>;

/**
 * MySQL storage adapter for Keyv.
 * Provides a persistent key-value store using MySQL as the backend.
 */
export class KeyvMysql extends Hookified implements KeyvStorageAdapter {
	/** Declares the v6 absolute-`expires` storage contract via `capabilities.expires`. */
	public get capabilities() {
		return keyvStorageCapability(this);
	}

	/**
	 * The MySQL connection URI.
	 * @default 'mysql://localhost'
	 */
	private _uri: string = "mysql://localhost";

	/**
	 * The table name used for storage.
	 * @default 'keyv'
	 */
	private _table: string = "keyv";

	/**
	 * The maximum key size in Unicode code points for the key column.
	 * @default 255
	 */
	private _keyLength: number = 255;

	/**
	 * The maximum namespace size in Unicode code points for the namespace column.
	 * @default 255
	 */
	private _namespaceLength: number = 255;

	/**
	 * The interval in seconds for application-level cleanup of expired entries.
	 * A value of undefined or 0 disables the automatic cleanup.
	 * @default undefined
	 */
	private _intervalExpiration?: number;

	/** The unref'd timer used for automatic expired-entry cleanup. */
	private _clearExpiredTimer?: ReturnType<typeof setInterval>;

	/** Whether an automatic expired-entry cleanup is currently running. */
	private _clearExpiredRunning = false;

	/**
	 * The number of rows to fetch per iteration batch.
	 * @default 10
	 */
	private _iterationLimit = 10;

	/**
	 * The namespace used to prefix keys for multi-tenant separation.
	 */
	private _namespace?: string;

	/**
	 * Additional mysql2 PoolOptions passed through to the connection pool.
	 */
	private _mysqlOptions: PoolOptions = {};

	/** The connection pool owned by this adapter. */
	private _pool?: ConnectionPool;

	/** Whether this adapter has started closing its connection pool. */
	private _disconnected = false;

	/** Increments whenever a connected adapter begins disconnecting. */
	private _disconnectGeneration = 0;

	/** The in-flight or completed connection pool shutdown. */
	private _disconnectPromise?: Promise<void>;

	/** The adapter's asynchronous schema initialization. */
	private _connected!: Promise<SqlQuery>;

	/** Serializes asynchronous connection and schema configuration changes. */
	private _configurationTransition: Promise<void> = Promise.resolve();

	/** Queries that started before a disconnect was requested. */
	private readonly _pendingQueries = new Set<Promise<unknown>>();

	/**
	 * Query function for executing SQL statements against the MySQL database.
	 */
	public query: <T>(sqlString: string) => QueryType<T>;

	/**
	 * Get the active MySQL connection URI. Use {@link reconnect} to change it asynchronously.
	 * @default 'mysql://localhost'
	 */
	public get uri(): string {
		return this._uri;
	}

	/**
	 * Get the active table name. Use {@link useTable} to change it asynchronously.
	 * @default 'keyv'
	 */
	public get table(): string {
		return this._table;
	}

	/**
	 * Get the active maximum key size. Use {@link resizeKeyColumns} to change it asynchronously.
	 * @default 255
	 */
	public get keyLength(): number {
		return this._keyLength;
	}

	/**
	 * Get the active maximum namespace size. Use {@link resizeKeyColumns} to change it asynchronously.
	 * @default 255
	 */
	public get namespaceLength(): number {
		return this._namespaceLength;
	}

	/**
	 * Get the interval in seconds for application-level cleanup of expired entries.
	 * A value of undefined or 0 disables the automatic cleanup.
	 * @default undefined
	 */
	public get intervalExpiration(): number | undefined {
		return this._intervalExpiration;
	}

	/**
	 * Set the interval in seconds for application-level cleanup of expired entries.
	 */
	public set intervalExpiration(value: number | undefined) {
		validateIntervalExpiration(value);
		this._intervalExpiration = value;
		this.startClearExpiredTimer();
	}

	/**
	 * Replaces this adapter's MySQL connection pool and initializes the currently configured table
	 * on the target connection before switching live operations to it.
	 *
	 * The existing pool remains active while the target connection and schema are prepared. If
	 * preparation fails, the target pool is closed and the adapter continues using its previous
	 * connection. Once the switch succeeds, queries that started on the previous pool are allowed
	 * to settle before that pool is closed. Calling this method after {@link disconnect} reconnects
	 * the adapter and restarts automatic expiration cleanup when configured.
	 *
	 * Runtime configuration changes are serialized with {@link useTable} and
	 * {@link resizeKeyColumns}. Await this method before starting operations that must use the new
	 * connection.
	 *
	 * @param uri - MySQL connection URI for the replacement pool.
	 * @param mysqlOptions - Optional mysql2 pool options applied on top of the URI settings for the
	 * replacement pool. When omitted, the replacement uses only the settings from `uri`.
	 * @returns {Promise<void>} A promise that resolves after the new pool is active and the previous pool is closed.
	 * @throws If the target connection cannot be established or its table cannot be initialized.
	 */
	public reconnect(uri: string, mysqlOptions: PoolOptions = {}): Promise<void> {
		const previousDisconnect = this._disconnectPromise;
		const disconnectGeneration = this._disconnectGeneration;
		return this.enqueueConfigurationTransition(async () => {
			if (previousDisconnect) {
				await previousDisconnect;
			}

			const nextMysqlOptions = { ...mysqlOptions };
			const nextPool = createPool(uri, nextMysqlOptions);
			const nextQuery = this.createPoolQuery(nextPool);
			try {
				await this.initializeTable(nextQuery, this._table, this._keyLength, this._namespaceLength);
			} catch (error) {
				await nextPool.end();
				throw error;
			}

			if (disconnectGeneration !== this._disconnectGeneration) {
				await nextPool.end();
				throw new Error("MySQL adapter was disconnected while reconnecting");
			}

			const previousPool = this._pool;
			const previousConnected = this._connected;
			const previousQueries = [...this._pendingQueries];
			this._uri = uri;
			this._mysqlOptions = nextMysqlOptions;
			this._pool = nextPool;
			this._connected = Promise.resolve(nextQuery);
			this._disconnected = false;
			this._disconnectPromise = undefined;
			this.startClearExpiredTimer();

			await Promise.allSettled([...previousQueries, previousConnected]);
			if (previousPool && previousPool !== nextPool) {
				await previousPool.end();
			}
		});
	}

	/**
	 * Initializes a table on the current connection and then makes it the live storage table.
	 *
	 * The target table receives the same schema creation and v6 migration checks used during
	 * construction. The current table remains active until initialization succeeds, and its data
	 * is not copied, moved, or deleted. If initialization fails, {@link table} remains unchanged.
	 *
	 * Runtime configuration changes are serialized with {@link reconnect} and
	 * {@link resizeKeyColumns}. Await this method before starting operations that must use the new
	 * table. For a deterministic cutover, do not run data operations concurrently with it.
	 *
	 * @param table - Target table name. Database-qualified names such as `database.cache` are
	 * supported and safely escaped.
	 * @returns {Promise<void>} A promise that resolves once the target table is initialized and active.
	 * @throws If the adapter is disconnected or the target table cannot be created or migrated.
	 */
	public useTable(table: string): Promise<void> {
		return this.enqueueConfigurationTransition(async () => {
			this.assertConnected();
			if (table === this._table) {
				return;
			}

			const disconnectGeneration = this._disconnectGeneration;
			const query = await this._connected;
			await this.initializeTable(query, table, this._keyLength, this._namespaceLength);
			if (disconnectGeneration !== this._disconnectGeneration) {
				throw new Error("MySQL adapter was disconnected while changing tables");
			}

			this._table = table;
		});
	}

	/**
	 * Changes the configured key and namespace character limits and resizes the live table's
	 * `VARBINARY` columns in one schema operation.
	 *
	 * Omitted limits retain their current values. Before changing the schema, the method validates
	 * MySQL's 3072-byte composite-index limit and scans existing rows using UTF-8 character counts.
	 * A narrowing change is rejected when any stored key or namespace exceeds the requested limit,
	 * leaving both the schema and the adapter configuration unchanged.
	 *
	 * Runtime configuration changes are serialized with {@link reconnect} and {@link useTable}.
	 * Schema changes can take metadata locks and scan the table, so run this method during a
	 * maintenance window and await it before resuming data operations.
	 *
	 * @param options - New character limits. At least one of `keyLength` or `namespaceLength` may be
	 * supplied; omitted values keep their current limit.
	 * @returns {Promise<void>} A promise that resolves after the columns and live validation limits are updated.
	 * @throws If a limit is invalid, the composite index would exceed MySQL's limit, an existing row
	 * exceeds a requested limit, the adapter is disconnected, or MySQL rejects the schema change.
	 */
	public resizeKeyColumns(options: KeyvMysqlKeyColumnOptions): Promise<void> {
		return this.enqueueConfigurationTransition(async () => {
			this.assertConnected();
			const keyLength = options.keyLength ?? this._keyLength;
			const namespaceLength = options.namespaceLength ?? this._namespaceLength;
			validateCompositeIndexLength(keyLength, namespaceLength);
			if (keyLength === this._keyLength && namespaceLength === this._namespaceLength) {
				return;
			}

			const query = await this._connected;
			const tableEsc = escapeIdentifier(this._table);
			const lengthRows = (await query(
				`SELECT MAX(CHAR_LENGTH(CONVERT(id USING utf8mb4))) AS keyLength, MAX(CHAR_LENGTH(CONVERT(namespace USING utf8mb4))) AS namespaceLength FROM ${tableEsc}`,
			)) as mysql.RowDataPacket[];
			const storedKeyLength = Number(lengthRows[0]?.keyLength ?? 0);
			const storedNamespaceLength = Number(lengthRows[0]?.namespaceLength ?? 0);
			if (storedKeyLength > keyLength) {
				throw new RangeError(
					`Cannot reduce keyLength to ${keyLength}; the table contains a ${storedKeyLength}-character key`,
				);
			}

			if (storedNamespaceLength > namespaceLength) {
				throw new RangeError(
					`Cannot reduce namespaceLength to ${namespaceLength}; the table contains a ${storedNamespaceLength}-character namespace`,
				);
			}

			const keyByteLength = keyLength * UTF8_MAX_BYTES_PER_CODE_POINT;
			const namespaceByteLength = namespaceLength * UTF8_MAX_BYTES_PER_CODE_POINT;
			await query(
				`ALTER TABLE ${tableEsc} MODIFY COLUMN id VARBINARY(${keyByteLength}) NOT NULL, MODIFY COLUMN namespace VARBINARY(${namespaceByteLength}) NOT NULL DEFAULT ''`,
			);
			this._keyLength = keyLength;
			this._namespaceLength = namespaceLength;
		});
	}

	/**
	 * Get the number of rows to fetch per iteration batch.
	 * @default 10
	 */
	public get iterationLimit(): number {
		return this._iterationLimit;
	}

	/**
	 * Set the number of rows to fetch per iteration batch.
	 */
	public set iterationLimit(value: number) {
		this._iterationLimit = value;
	}

	/**
	 * Get the namespace for the adapter. If undefined, no namespace prefix is applied.
	 */
	public get namespace(): string | undefined {
		return this._namespace;
	}

	/**
	 * Set the namespace for the adapter. Used for key prefixing and scoping operations like `clear()`.
	 */
	public set namespace(value: string | undefined) {
		this._namespace = value;
	}

	/**
	 * Creates a new KeyvMysql instance.
	 * @param options - Configuration options or connection URI string
	 */
	constructor(options?: KeyvMysqlOptions | string) {
		super({ throwOnEmptyListeners: false });

		if (typeof options === "string") {
			this._uri = options;
		} else if (options) {
			if (options.uri !== undefined) {
				this._uri = options.uri;
			}

			if (options.table !== undefined) {
				this._table = options.table;
			}

			if (options.keyLength !== undefined) {
				this._keyLength = options.keyLength;
			}

			if (options.namespaceLength !== undefined) {
				this._namespaceLength = options.namespaceLength;
			}

			if (options.intervalExpiration !== undefined) {
				validateIntervalExpiration(options.intervalExpiration);
				this._intervalExpiration = options.intervalExpiration;
			}

			if (options.iterationLimit !== undefined) {
				this._iterationLimit = Number(options.iterationLimit);
			}

			this._mysqlOptions = this.generateMySqlOptions(options);
		}

		validateCompositeIndexLength(this._keyLength, this._namespaceLength);

		const connectionPool = createPool(this._uri, this._mysqlOptions);
		this._pool = connectionPool;
		const query = this.createPoolQuery(connectionPool);
		const connected = this.initializeTable(
			query,
			this._table,
			this._keyLength,
			this._namespaceLength,
		).then(() => query);

		// Prevent an unhandled rejection when an instance is constructed but never
		// queried. Real query failures still surface to callers because `this.query`
		// awaits the same `connected` promise below.
		connected.catch(() => {});
		this._connected = connected;

		this.query = <T>(sqlString: string): QueryType<T> => {
			if (this._disconnected) {
				return Promise.reject(new Error("MySQL adapter is disconnected")) as QueryType<T>;
			}

			const operation = this._connected.then((query) => query(sqlString));
			this._pendingQueries.add(operation);
			void operation.then(
				() => this._pendingQueries.delete(operation),
				() => this._pendingQueries.delete(operation),
			);
			return operation as QueryType<T>;
		};

		this.startClearExpiredTimer();
	}

	/**
	 * Retrieves a value from the store by key.
	 * @param key - The key to retrieve
	 * @returns {Promise<KeyvStorageGetResult<Value>>} The stored value or `undefined` if not found.
	 */
	public async get<Value>(key: string) {
		const ns = this.getNamespaceValue();
		const now = Date.now();
		const sql = `SELECT value, expires FROM ${escapeIdentifier(this._table)} WHERE id = ? AND namespace = ?`;
		const select = mysql.format(sql, [this.encodeKey(key), this.encodeNamespace(ns)]);

		const rows: mysql.RowDataPacket = await this.query(select);
		const row = rows[0];
		if (row === undefined) {
			return undefined as KeyvStorageGetResult<Value>;
		}

		if (row.expires !== null && row.expires !== undefined && row.expires <= now) {
			await this.deleteExpiredKeys([key], ns, now);
			return undefined as KeyvStorageGetResult<Value>;
		}

		// Coerce a SQL NULL value to undefined so the adapter never returns null.
		return (row.value ?? undefined) as KeyvStorageGetResult<Value>;
	}

	/**
	 * Retrieves multiple values from the store by their keys.
	 * @param keys - Array of keys to retrieve
	 * @returns {Promise<Array<KeyvStorageGetResult<Value | undefined>>>} The stored values in input
	 * order, with `undefined` for missing keys.
	 */
	public async getMany<Value>(keys: string[]) {
		if (keys.length === 0) {
			return [];
		}

		const ns = this.getNamespaceValue();
		const now = Date.now();
		const sql = `SELECT CONVERT(id USING utf8mb4) AS id, value, expires FROM ${escapeIdentifier(this._table)} WHERE id IN (?) AND namespace = ?`;
		const select = mysql.format(sql, [
			keys.map((key) => this.encodeKey(key)),
			this.encodeNamespace(ns),
		]);

		const rows: mysql.RowDataPacket[] = await this.query(select);

		const validMap = new Map<string, KeyvStorageGetResult<Value>>();
		const expiredKeys: string[] = [];
		for (const row of rows) {
			if (row.expires !== null && row.expires !== undefined && row.expires <= now) {
				expiredKeys.push(row.id as string);
			} else {
				validMap.set(row.id as string, row.value as KeyvStorageGetResult<Value>);
			}
		}

		if (expiredKeys.length > 0) {
			await this.deleteExpiredKeys(expiredKeys, ns, now);
		}

		// Coerce missing keys and SQL NULL values to undefined so the adapter never returns null.
		return keys.map(
			(key) => (validMap.get(key) ?? undefined) as KeyvStorageGetResult<Value | undefined>,
		);
	}

	/**
	 * Sets a value in the store for the given key.
	 * If the key already exists, it will be updated.
	 * @param key - The key to set
	 * @param value - The value to store
	 * @param expires - Absolute expiry as Unix ms since epoch, or `undefined` for no expiry.
	 * @returns {Promise<boolean>} `true` on success, or `false` if an error occurred.
	 */
	public async set(key: string, value: KeyvAny, expires?: number): Promise<boolean> {
		try {
			const ns = this.getNamespaceValue();
			const sql = `INSERT INTO ${escapeIdentifier(this._table)} (id, value, namespace, expires)
			VALUES(?, ?, ?, ?)
			ON DUPLICATE KEY UPDATE value=?, expires=?;`;
			const insert = [
				this.encodeKey(key),
				value,
				this.encodeNamespace(ns),
				expires ?? null,
				value,
				expires ?? null,
			];
			const upsert = mysql.format(sql, insert);
			await this.query(upsert);
			return true;
			/* v8 ignore start -- @preserve */
		} catch (error) {
			this.emit("error", error);
			return false;
		}
		/* v8 ignore stop -- @preserve */
	}

	/**
	 * Sets multiple key-value pairs at once.
	 * @param entries - Array of `{ key, value, expires? }` entry objects. `expires` is absolute Unix ms.
	 * @returns {Promise<boolean[] | undefined>} Per-entry success values in input order.
	 */
	public async setMany<Value>(entries: KeyvStorageEntry<Value>[]): Promise<boolean[] | undefined> {
		if (entries.length === 0) {
			return [];
		}

		try {
			const ns = this.getNamespaceValue();
			const values = entries.map(({ key, value, expires }) => [
				this.encodeKey(key),
				value,
				this.encodeNamespace(ns),
				expires ?? null,
			]);
			const placeholders = values.map(() => "(?, ?, ?, ?)").join(", ");
			const flatValues = values.flat();
			const sql = `INSERT INTO ${escapeIdentifier(this._table)} (id, value, namespace, expires)
			VALUES ${placeholders}
			ON DUPLICATE KEY UPDATE value=VALUES(value), expires=VALUES(expires);`;
			const upsert = mysql.format(sql, flatValues as mysql.SqlValue[]);
			await this.query(upsert);
			return entries.map(() => true);
		} catch (error) {
			this.emit("error", error);
			return entries.map(() => false);
		}
	}

	/**
	 * Deletes a key-value pair from the store. An expired row is deleted too, but reported as
	 * missing, as `get` and `has` do. MySQL has no `DELETE ... RETURNING`, so a row that has not
	 * expired is deleted first, and an expired one only when there was none.
	 * @param key - The key to delete
	 * @returns {Promise<boolean>} `true` if the key held a value that had not expired and was
	 * deleted; otherwise, `false`.
	 */
	public async delete(key: string) {
		const ns = this.getNamespaceValue();
		const now = Date.now();
		const sql = `DELETE FROM ${escapeIdentifier(this._table)} WHERE id = ? AND namespace = ? AND (expires IS NULL OR expires > ?)`;
		const del = mysql.format(sql, [this.encodeKey(key), this.encodeNamespace(ns), now]);
		const result = await this.query<mysql.ResultSetHeader>(del);
		if (result.affectedRows > 0) {
			return true;
		}

		await this.deleteExpiredKeys([key], ns, now);
		return false;
	}

	/**
	 * Deletes multiple key-value pairs from the store. Expired rows are deleted too, but reported
	 * as missing.
	 * @param key - Array of keys to delete
	 * @returns {Promise<boolean[]>} Per-key deletion results in input order: `true` for each key
	 * that held a value that had not expired.
	 */
	public async deleteMany(key: string[]): Promise<boolean[]> {
		const results: boolean[] = [];
		for (const k of key) {
			results.push(await this.delete(k));
		}

		return results;
	}

	/**
	 * Clears all entries from the store.
	 * If a namespace is set, only entries within that namespace are cleared.
	 * @returns {Promise<void>} Resolves once the matching entries have been deleted.
	 */
	public async clear() {
		const ns = this.getNamespaceValue();
		const sql = `DELETE FROM ${escapeIdentifier(this._table)} WHERE namespace = ?`;
		const del = mysql.format(sql, [this.encodeNamespace(ns)]);

		await this.query(del);
	}

	/**
	 * Returns an async iterator for iterating over all key-value pairs in the store.
	 * Uses keyset pagination (cursor-based) to handle concurrent deletions without skipping entries.
	 * @returns {AsyncGenerator<[string, string], void, unknown>} An async generator of `[key, value]`
	 * tuples.
	 * @yields {[string, string]} A key-value tuple.
	 */
	public async *iterator(): AsyncGenerator<[string, string], void, unknown> {
		const limit = this._iterationLimit || 10;
		const namespaceValue = this.getNamespaceValue();
		const table = escapeIdentifier(this._table);
		let lastKey: string | null = null;

		while (true) {
			let sql: string;
			if (lastKey === null) {
				// First batch: no cursor constraint.
				// Alias the converted key as converted_id so ORDER BY id uses the VARBINARY
				// column (keyset order) rather than the utf8 alias (collation order).
				sql = mysql.format(
					`SELECT CONVERT(id USING utf8mb4) AS converted_id, value, expires FROM ${table} WHERE namespace = ? AND (expires IS NULL OR expires > ?) ORDER BY id LIMIT ?`,
					[this.encodeNamespace(namespaceValue), Date.now(), limit],
				);
			} else {
				// Subsequent batches: use keyset pagination on the VARBINARY id column.
				sql = mysql.format(
					`SELECT CONVERT(id USING utf8mb4) AS converted_id, value, expires FROM ${table} WHERE namespace = ? AND id > ? AND (expires IS NULL OR expires > ?) ORDER BY id LIMIT ?`,
					[this.encodeNamespace(namespaceValue), this.encodeKey(lastKey), Date.now(), limit],
				);
			}

			const entries: mysql.RowDataPacket[] = await this.query(sql);
			if (entries.length === 0) {
				return;
			}

			for (const entry of entries) {
				yield [entry.converted_id, entry.value];
			}

			// Update cursor to the last key processed
			lastKey = entries[entries.length - 1].converted_id;

			// If we got fewer entries than the limit, we've reached the end
			if (entries.length < limit) {
				return;
			}
		}
	}

	/**
	 * Checks if a key exists in the store.
	 * @param key - The key to check
	 * @returns {Promise<boolean>} `true` if the key exists; otherwise, `false`.
	 */
	public async has(key: string) {
		const ns = this.getNamespaceValue();
		const now = Date.now();
		const sql = `SELECT expires FROM ${escapeIdentifier(this._table)} WHERE id = ? AND namespace = ?`;
		const select = mysql.format(sql, [this.encodeKey(key), this.encodeNamespace(ns)]);
		const rows: mysql.RowDataPacket = await this.query(select);
		if (rows.length === 0) {
			return false;
		}

		if (rows[0].expires !== null && rows[0].expires !== undefined && rows[0].expires <= now) {
			await this.deleteExpiredKeys([key], ns, now);
			return false;
		}

		return true;
	}

	/**
	 * Checks whether multiple keys exist in the store.
	 * @param keys - Array of keys to check
	 * @returns {Promise<boolean[]>} Existence results in input order.
	 */
	public async hasMany(keys: string[]): Promise<boolean[]> {
		if (keys.length === 0) {
			return [];
		}

		const ns = this.getNamespaceValue();
		const now = Date.now();
		const sql = `SELECT CONVERT(id USING utf8mb4) AS id, expires FROM ${escapeIdentifier(this._table)} WHERE id IN (?) AND namespace = ?`;
		const select = mysql.format(sql, [
			keys.map((key) => this.encodeKey(key)),
			this.encodeNamespace(ns),
		]);
		const rows: mysql.RowDataPacket[] = await this.query(select);

		const validKeys = new Set<string>();
		const expiredKeys: string[] = [];
		for (const row of rows) {
			if (row.expires !== null && row.expires !== undefined && row.expires <= now) {
				expiredKeys.push(row.id as string);
			} else {
				validKeys.add(row.id as string);
			}
		}

		if (expiredKeys.length > 0) {
			await this.deleteExpiredKeys(expiredKeys, ns, now);
		}

		return keys.map((key) => validKeys.has(key));
	}

	/**
	 * Deletes all expired entries from the store.
	 * Removes rows where the expires column is set and the timestamp is in the past.
	 * @returns {Promise<void>} Resolves once expired entries have been deleted.
	 */
	public async clearExpired(): Promise<void> {
		const sql = `DELETE FROM ${escapeIdentifier(this._table)} WHERE expires IS NOT NULL AND expires < ?`;
		const del = mysql.format(sql, [Date.now()]);
		await this.query(del);
	}

	/**
	 * Disconnects this adapter and closes its connection pool.
	 * @returns {Promise<void>} Resolves once the connection pool has been closed.
	 */
	public disconnect(): Promise<void> {
		this.stopClearExpiredTimer();
		if (!this._disconnected) {
			this._disconnectGeneration++;
		}

		this._disconnected = true;
		this._disconnectPromise ??= (async () => {
			const pending = [...this._pendingQueries];
			pending.push(this._connected, this._configurationTransition);

			await Promise.allSettled(pending);
			await this._pool?.end();
			this._pool = undefined;
		})();
		return this._disconnectPromise;
	}

	/**
	 * Serializes a configuration change after all previously requested changes.
	 * @returns {Promise<void>} The queued configuration transition.
	 */
	private enqueueConfigurationTransition(operation: () => Promise<void>): Promise<void> {
		const transition = this._configurationTransition.then(operation, operation);
		this._configurationTransition = transition.catch(() => {});
		return transition;
	}

	/**
	 * Throws when an operation requires an active connection after disconnect.
	 * @returns {void}
	 */
	private assertConnected(): void {
		if (this._disconnected) {
			throw new Error("MySQL adapter is disconnected");
		}
	}

	/**
	 * Creates a SQL execution function bound to one connection pool.
	 * @returns {SqlQuery} A query function bound to the supplied pool.
	 */
	private createPoolQuery(pool: ConnectionPool): SqlQuery {
		return async (sql: string) => {
			const data = await pool.query(sql);
			return data[0];
		};
	}

	/**
	 * Creates or migrates a table without changing the adapter's published configuration.
	 * @returns {Promise<void>} Resolves once the table is ready for adapter operations.
	 */
	private async initializeTable(
		query: SqlQuery,
		table: string,
		keyLength: number,
		namespaceLength: number,
	): Promise<void> {
		const tableEsc = escapeIdentifier(table);
		const indexNameValue = `${table}_key_namespace_idx`;
		const expiresIndexName = `\`${(`${table}_expires_idx`).replace(/`/g, "``")}\``;
		const keyByteLength = keyLength * UTF8_MAX_BYTES_PER_CODE_POINT;
		const namespaceByteLength = namespaceLength * UTF8_MAX_BYTES_PER_CODE_POINT;
		const createTable = `CREATE TABLE IF NOT EXISTS ${tableEsc}(id VARBINARY(${keyByteLength}) NOT NULL, value TEXT, namespace VARBINARY(${namespaceByteLength}) NOT NULL DEFAULT '', expires BIGINT UNSIGNED DEFAULT NULL, PRIMARY KEY (namespace, id), INDEX ${expiresIndexName} (expires))`;
		await query(createTable);

		const existingKeyColumns = (await query(
			`SHOW COLUMNS FROM ${tableEsc} WHERE Field IN ('id', 'namespace')`,
		)) as mysql.RowDataPacket[];
		const existingIdColumn = existingKeyColumns.find((column) => column.Field === "id");
		const existingNamespaceColumn = existingKeyColumns.find(
			(column) => column.Field === "namespace",
		);
		if (!existingIdColumn) {
			throw new Error(`Table ${table} does not have an id column`);
		}

		/** @returns {number} The configured byte or character width of the column. */
		const getColumnLength = (column: mysql.RowDataPacket): number => {
			const match = /\((\d+)\)/.exec(String(column.Type));
			/* v8 ignore next -- @preserve */
			if (!match) {
				throw new Error(`Cannot determine the width of ${String(column.Field)}`);
			}

			return Number(match[1]);
		};
		/** @returns {number} The byte width required after conversion to `VARBINARY`. */
		const getTargetByteLength = (column: mysql.RowDataPacket): number => {
			const columnLength = getColumnLength(column);
			return String(column.Type).toLowerCase().startsWith("varbinary(")
				? columnLength
				: columnLength * UTF8_MAX_BYTES_PER_CODE_POINT;
		};
		const existingTargetIndexByteLength =
			getTargetByteLength(existingIdColumn) +
			(existingNamespaceColumn
				? getTargetByteLength(existingNamespaceColumn)
				: namespaceByteLength);
		if (existingTargetIndexByteLength > MYSQL_MAX_COMPOSITE_INDEX_BYTES) {
			throw new RangeError(
				`Existing key columns require ${existingTargetIndexByteLength} index bytes, exceeding MySQL's ${MYSQL_MAX_COMPOSITE_INDEX_BYTES}-byte composite index limit`,
			);
		}

		// Migration for existing tables: add namespace column.
		if (!existingNamespaceColumn) {
			try {
				await query(
					`ALTER TABLE ${tableEsc} ADD COLUMN namespace VARBINARY(${namespaceByteLength}) NOT NULL DEFAULT ''`,
				);
			} catch (error) {
				// Error 1060 = another adapter already added the column.
				/* v8 ignore next -- @preserve */
				if ((error as { errno?: number }).errno !== 1060) {
					throw error;
				}
			}
		}

		// Migrate each text column independently, preserving its existing character width.
		const keyColumns = (await query(
			`SHOW COLUMNS FROM ${tableEsc} WHERE Field IN ('id', 'namespace')`,
		)) as mysql.RowDataPacket[];
		const idColumn = keyColumns.find((column) => column.Field === "id");
		const namespaceColumn = keyColumns.find((column) => column.Field === "namespace");
		/* v8 ignore next -- @preserve */
		if (!idColumn || !namespaceColumn) {
			throw new Error(`Table ${table} must have id and namespace columns`);
		}
		const targetIndexByteLength =
			getTargetByteLength(idColumn) + getTargetByteLength(namespaceColumn);
		/* v8 ignore next -- @preserve */
		if (targetIndexByteLength > MYSQL_MAX_COMPOSITE_INDEX_BYTES) {
			throw new RangeError(
				`Existing key columns require ${targetIndexByteLength} index bytes, exceeding MySQL's ${MYSQL_MAX_COMPOSITE_INDEX_BYTES}-byte composite index limit`,
			);
		}

		const idNeedsMigration = !String(idColumn.Type).toLowerCase().startsWith("varbinary(");
		const namespaceNeedsMigration = !String(namespaceColumn.Type)
			.toLowerCase()
			.startsWith("varbinary(");
		if (idNeedsMigration || namespaceNeedsMigration) {
			const modifyVarcharParts: string[] = [];
			const modifyVarbinaryParts: string[] = [];
			if (idNeedsMigration) {
				const idCharacterLength = getColumnLength(idColumn);
				modifyVarcharParts.push(
					`MODIFY COLUMN id VARCHAR(${idCharacterLength}) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL`,
				);
				modifyVarbinaryParts.push(
					`MODIFY COLUMN id VARBINARY(${idCharacterLength * UTF8_MAX_BYTES_PER_CODE_POINT}) NOT NULL`,
				);
			}

			if (namespaceNeedsMigration) {
				const namespaceCharacterLength = getColumnLength(namespaceColumn);
				modifyVarcharParts.push(
					`MODIFY COLUMN namespace VARCHAR(${namespaceCharacterLength}) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT ''`,
				);
				modifyVarbinaryParts.push(
					`MODIFY COLUMN namespace VARBINARY(${namespaceCharacterLength * UTF8_MAX_BYTES_PER_CODE_POINT}) NOT NULL DEFAULT ''`,
				);
			}

			await query(`ALTER TABLE ${tableEsc} ${modifyVarcharParts.join(", ")}`);
			await query(`ALTER TABLE ${tableEsc} ${modifyVarbinaryParts.join(", ")}`);
		}

		// Migration: make (namespace, id) the primary key, or unique beside a primary key the owner added.
		await ensurePrimaryKey(query, tableEsc, indexNameValue);

		// Migration: add expires column
		try {
			await query(`ALTER TABLE ${tableEsc} ADD COLUMN expires BIGINT UNSIGNED DEFAULT NULL`);
		} catch (error) {
			/* v8 ignore next -- @preserve */
			if ((error as { errno?: number }).errno !== 1060) {
				throw error;
			}
		}

		// Migration: create expires index
		try {
			await query(`CREATE INDEX ${expiresIndexName} ON ${tableEsc} (expires)`);
		} catch (error) {
			/* v8 ignore next -- @preserve */
			if ((error as { errno?: number }).errno !== 1061) {
				throw error;
			}
		}
	}

	/**
	 * Returns the namespace value for SQL parameters.
	 * Returns empty string when no namespace is set.
	 * @returns {string} The configured namespace or an empty string.
	 */
	private getNamespaceValue(): string {
		return this._namespace ?? "";
	}

	/**
	 * Validates the configured character limit and encodes a key for storage.
	 * @returns {Buffer} The UTF-8 encoded key.
	 */
	private encodeKey(key: string): Buffer {
		return encodeKeyPart(key, this._keyLength, "keyLength");
	}

	/**
	 * Validates the configured character limit and encodes a namespace for storage.
	 * @returns {Buffer} The UTF-8 encoded namespace.
	 */
	private encodeNamespace(namespace: string): Buffer {
		return encodeKeyPart(namespace, this._namespaceLength, "namespaceLength");
	}

	/**
	 * Starts or restarts the unref'd application-level expiration cleanup timer.
	 * @returns {void}
	 */
	private startClearExpiredTimer(): void {
		this.stopClearExpiredTimer();
		if (this._disconnected) {
			return;
		}

		if (this._intervalExpiration !== undefined && this._intervalExpiration > 0) {
			this._clearExpiredTimer = setInterval(async () => {
				if (this._clearExpiredRunning) {
					return;
				}

				this._clearExpiredRunning = true;
				try {
					await this.clearExpired();
				} catch (error) {
					/* v8 ignore next -- @preserve */
					this.emit("error", error);
				} finally {
					this._clearExpiredRunning = false;
				}
			}, this._intervalExpiration * 1000);
			this._clearExpiredTimer.unref();
		}
	}

	/**
	 * Stops the application-level expiration cleanup timer.
	 * @returns {void}
	 */
	private stopClearExpiredTimer(): void {
		if (this._clearExpiredTimer) {
			clearInterval(this._clearExpiredTimer);
			this._clearExpiredTimer = undefined;
		}
	}

	/**
	 * Deletes rows that were already expired at the time of a preceding read.
	 * @returns {Promise<void>} Resolves once the expired rows have been deleted.
	 */
	private async deleteExpiredKeys(
		keys: string[],
		namespace: string,
		expiresAt: number,
	): Promise<void> {
		const sql = `DELETE FROM ${escapeIdentifier(this._table)} WHERE id IN (?) AND namespace = ? AND expires IS NOT NULL AND expires <= ?`;
		const del = mysql.format(sql, [
			keys.map((key) => this.encodeKey(key)),
			this.encodeNamespace(namespace),
			expiresAt,
		]);
		await this.query(del);
	}

	/**
	 * Extracts mysql2 PoolOptions from the full options object.
	 * Only binds known PoolOptions properties to the result.
	 * @returns {PoolOptions} The mysql2-specific connection pool options.
	 */
	private generateMySqlOptions(options: KeyvMysqlOptions): PoolOptions {
		const connectionOptionsKeys: Array<keyof PoolOptions> = [
			"allowPublicKeyRetrieval",
			"authPlugins",
			"authSwitchHandler",
			"bigNumberStrings",
			"charset",
			"charsetNumber",
			"compress",
			"connectAttributes",
			"connectTimeout",
			"connectionLimit",
			"database",
			"dateStrings",
			"debug",
			"decimalNumbers",
			"disableEval",
			"enableKeepAlive",
			"flags",
			"gracefulEnd",
			"host",
			"idleTimeout",
			"infileStreamFactory",
			"insecureAuth",
			"isServer",
			"jsonStrings",
			"keepAliveInitialDelay",
			"localAddress",
			"maxIdle",
			"maxPreparedStatements",
			"multipleStatements",
			"namedPlaceholders",
			"nestTables",
			"password",
			"password1",
			"password2",
			"password3",
			"passwordSha1",
			"pool",
			"port",
			"queueLimit",
			"resetOnRelease",
			"queryFormat",
			"rowsAsArray",
			"serverPublicKey",
			"socketPath",
			"ssl",
			"stream",
			"stringifyObjects",
			"supportBigNumbers",
			"timezone",
			"trace",
			"typeCast",
			"user",
			"waitForConnections",
		];

		const mysqlOptions: PoolOptions = {};
		for (const key of connectionOptionsKeys) {
			if (key in options) {
				(mysqlOptions as KeyvAny)[key] = (options as KeyvAny)[key];
			}
		}

		return mysqlOptions;
	}
}

/**
 * Helper function to create a Keyv instance with KeyvMysql as the storage adapter.
 * @param options - Optional {@link KeyvMysqlOptions} configuration object or connection URI string.
 * @returns {Keyv} A new Keyv instance backed by MySQL.
 */
export const createKeyv = (options?: KeyvMysqlOptions | string) =>
	new Keyv({ store: new KeyvMysql(options) });

export default KeyvMysql;
export type { KeyvMysqlKeyColumnOptions, KeyvMysqlOptions } from "./types.js";
