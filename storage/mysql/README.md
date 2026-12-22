# @keyv/mysql [<img width="100" align="right" src="https://jaredwray.com/images/keyv-symbol.svg" alt="keyv">](https://github.com/jaredwray/keyv)

> MySQL/MariaDB storage adapter for Keyv

[![build](https://github.com/jaredwray/keyv/actions/workflows/tests.yaml/badge.svg)](https://github.com/jaredwray/keyv/actions/workflows/tests.yaml)
[![codecov](https://codecov.io/gh/jaredwray/keyv/branch/main/graph/badge.svg?token=bRzR3RyOXZ)](https://codecov.io/gh/jaredwray/keyv)
[![npm](https://img.shields.io/npm/v/@keyv/mysql.svg)](https://www.npmjs.com/package/@keyv/mysql)
[![npm](https://img.shields.io/npm/dm/@keyv/mysql)](https://npmjs.com/package/@keyv/mysql)

MySQL/MariaDB storage adapter for [Keyv](https://github.com/jaredwray/keyv).

## Table of Contents

- [Install](#install)
- [Usage](#usage)
- [Migrating to v6](#migrating-to-v6)
- [Constructor Options](#constructor-options)
- [Properties](#properties)
  - [uri](#uri)
  - [table](#table)
  - [keyLength](#keylength)
  - [namespaceLength](#namespacelength)
  - [iterationLimit](#iterationlimit)
  - [intervalExpiration](#intervalexpiration)
  - [namespace](#namespace-1)
- [Namespace Support](#namespace-support)
- [Methods](#methods)
  - [.get(key)](#getkey)
  - [.getMany(keys)](#getmanykeys)
  - [.set(key, value, expires?)](#setkey-value-expires)
  - [.setMany(entries)](#setmanyentries)
  - [.delete(key)](#deletekey)
  - [.deleteMany(keys)](#deletemanykeys)
  - [.clear()](#clear)
  - [.has(key)](#haskey)
  - [.hasMany(keys)](#hasmanykeys)
  - [.clearExpired()](#clearexpired)
  - [.iterator()](#iterator)
  - [.disconnect()](#disconnect)
- [Connection Pooling](#connection-pooling)
- [SSL](#ssl)
  - [Connections without TLS](#connections-without-tls)
- [PlanetScale](#planetscale)
  - [Password and connection string](#password-and-connection-string)
  - [TLS](#tls)
  - [Branches, safe migrations, and the table](#branches-safe-migrations-and-the-table)
  - [Connection pooling and limits](#connection-pooling-and-limits)
  - [Vitess and PlanetScale limits](#vitess-and-planetscale-limits)
  - [Example](#example)
  - [Troubleshooting](#troubleshooting)
- [Google Cloud SQL for MySQL](#google-cloud-sql-for-mysql)
  - [Connection paths](#connection-paths)
  - [Cloud SQL Node.js Connector](#cloud-sql-nodejs-connector)
  - [Cloud SQL Auth Proxy](#cloud-sql-auth-proxy)
  - [SSL for direct connections](#ssl-for-direct-connections)
  - [Pool size and connection limits](#pool-size-and-connection-limits)
  - [Cloud Run and GKE](#cloud-run-and-gke)
  - [Table, privileges, and expired rows](#table-privileges-and-expired-rows)
- [License](#license)

## Install

```shell
npm install --save keyv @keyv/mysql
```

## Usage

```js
import Keyv from 'keyv';
import KeyvMysql from '@keyv/mysql';

const keyv = new Keyv(new KeyvMysql('mysql://user:pass@localhost:3306/dbname'));
keyv.on('error', handleConnectionError);
```

You can also use the `createKeyv` helper function to create a `Keyv` instance with `KeyvMysql` as the store:

```js
import { createKeyv } from '@keyv/mysql';

const keyv = createKeyv('mysql://user:pass@localhost:3306/dbname');
```

Or with an options object:

```js
import { createKeyv } from '@keyv/mysql';

const keyv = createKeyv({ uri: 'mysql://user:pass@localhost:3306/dbname', table: 'cache', keyLength: 512 });
```

You can specify a custom table with the `table` option and the primary key length with `keyLength`.
To delete expired keys periodically in the background, specify `intervalExpiration` in seconds.

e.g:

```js
import Keyv from 'keyv';
import KeyvMysql from '@keyv/mysql';

const keyv = new Keyv(new KeyvMysql({
  uri: 'mysql://user:pass@localhost:3306/dbname',
  table: 'cache',
  keyLength: 255,
  intervalExpiration: 60
}));
```

## Migrating to v6

### Breaking changes

#### Native namespace support

In v5, namespaces were stored as key prefixes in the `id` column (e.g. `id="myns:mykey"` with `namespace=''`). In v6, the namespace is stored in a dedicated `namespace` column (e.g. `id="mykey"`, `namespace="myns"`). This enables more efficient queries and proper namespace isolation.

The adapter automatically adds the `namespace` column and makes `(namespace, id)` the table's primary key when it connects, so no manual schema changes are needed for new installations. It replaces v5's primary key on `id`, a primary key on only a prefix of `namespace` or `id` (which treats keys that share the prefix as one key), and the primary key MySQL generates for a table created without one, dropping its `my_row_id` column. Each is replaced in a single statement, so the table always has a primary key, as servers with `sql_require_primary_key` or generated invisible primary keys require. A primary key you added on any other column, including a `my_row_id` column of your own, is kept with its column, and `(namespace, id)` gets a unique index instead.

#### `keySize` renamed to `keyLength`

The `keySize` option and property has been renamed to `keyLength` for consistency with the migration script and to better reflect that it controls key length.

```js
// v5
const store = new KeyvMysql({ uri, keySize: 512 });
store.keySize; // 512

// v6
const store = new KeyvMysql({ uri, keyLength: 512 });
store.keyLength; // 512
```

### New features

#### Native TTL support with `expires` column

v6 adds an `expires BIGINT` column to the table. When you store a value with a TTL through Keyv core, Keyv passes an absolute `expires` timestamp (Unix ms) to the adapter's `set`, and the adapter stores it in the column. The adapter does not parse the serialized value. The `intervalExpiration` application timer queries this column directly instead of extracting from JSON, which is significantly more efficient.

The schema migration is automatic on connect — existing tables get the column and index added automatically.

#### `clearExpired()` method

A new utility method that deletes all rows where the `expires` column is set and the timestamp is in the past:

```js
await keyvMysql.clearExpired();
```

#### Bulk operations

v6 adds new methods for efficient multi-key operations:

- `.setMany(entries)` — bulk upsert using `ON DUPLICATE KEY UPDATE`
- `.hasMany(keys)` — bulk existence check

### Running the migration script

If you have existing data from v5, you need to run the migration script to move namespace prefixes from keys into the new `namespace` column. The script ships in the npm package at `scripts/migrate-v6.ts`. Run it from your project root with `tsx`. Node.js refuses to strip TypeScript types from files under `node_modules`, so running the script with plain `node` from there fails with `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`.

Preview the changes first with `--dry-run`:

```shell
npx tsx node_modules/@keyv/mysql/scripts/migrate-v6.ts --uri mysql://user:pass@localhost:3306/dbname --dry-run
```

Dry-run mode only reads schema metadata and previews affected rows; it does not modify the schema or data.

Run the migration:

```shell
npx tsx node_modules/@keyv/mysql/scripts/migrate-v6.ts --uri mysql://user:pass@localhost:3306/dbname
```

You can also specify a custom table and column lengths:

```shell
npx tsx node_modules/@keyv/mysql/scripts/migrate-v6.ts --uri mysql://user:pass@localhost:3306/dbname --table cache
npx tsx node_modules/@keyv/mysql/scripts/migrate-v6.ts --uri mysql://user:pass@localhost:3306/dbname --keyLength 512 --namespaceLength 256
```

From a clone of this repo you can run `node scripts/migrate-v6.ts` in `storage/mysql` with the same flags.

The migration runs inside a transaction and will roll back automatically if anything fails.

The migration script also populates the new `expires` column from existing JSON values in the `value` column.

**Important notes:**
- The script only migrates namespace rows where `namespace = ''` (the default). Rows that already have a namespace value (e.g. from a partial earlier migration) are skipped.
- Keys are split on the first colon — the part before becomes the namespace, the rest becomes the key. Namespaces containing colons are not supported.
- Keyv v5 used `keyv` as the namespace when none was set, so rows written that way migrate into namespace `keyv`. Pass `namespace: 'keyv'` to Keyv afterwards to keep reading them. See the [v5 to v6 migration guide](https://keyv.org/docs/migration/v5-to-v6/#the-default-keyv-namespace-was-removed).
- The `expires` column is populated by extracting `value->'$.expires'` from existing JSON values.

## Constructor Options

`KeyvMysql` accepts a connection URI string or an options object. The options object accepts the following properties along with any [`PoolOptions`](https://sidorares.github.io/node-mysql2/docs) from the `mysql2` library (e.g. `host`, `port`, `user`, `password`, `database`, `connectionLimit`):

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `uri` | `string` | `'mysql://localhost'` | MySQL connection URI |
| `table` | `string` | `'keyv'` | Table name for key-value storage |
| `keyLength` | `number` | `255` | Maximum key length in Unicode code points |
| `namespaceLength` | `number` | `255` | Maximum namespace length in Unicode code points |
| `iterationLimit` | `number` | `10` | Number of rows fetched per batch during iteration |
| `intervalExpiration` | `number` | `undefined` | Interval in seconds for application-level expiration cleanup |

Because MySQL limits an InnoDB composite index to 3072 bytes and each Unicode code point may require four UTF-8 bytes, `keyLength + namespaceLength` must not exceed 768. The constructor, `resizeKeyColumns()`, and migration script reject larger combinations before changing the schema.

## Properties

Connection and schema configuration is exposed through getter-only properties. `uri`, `table`, `keyLength`, and `namespaceLength` cannot be assigned directly because changing them requires asynchronous connection or schema work. Use the awaited `reconnect()`, `useTable()`, and `resizeKeyColumns()` methods instead.

`iterationLimit`, `intervalExpiration`, and `namespace` remain mutable because their setters update live adapter behavior.

### uri

Get the active MySQL connection URI. This property is getter-only; use `reconnect()` to change it.

- Type: `string`
- Default: `'mysql://localhost'`

```js
const store = new KeyvMysql({ uri: 'mysql://user:pass@localhost:3306/dbname' });
console.log(store.uri); // 'mysql://user:pass@localhost:3306/dbname'
```

### table

Get the active table name. This property is getter-only; use `useTable()` to change it.

- Type: `string`
- Default: `'keyv'`

```js
const store = new KeyvMysql({ uri: 'mysql://user:pass@localhost:3306/dbname' });
console.log(store.table); // 'keyv'
```

### keyLength

Get the active maximum key length in Unicode code points. This property is getter-only because it determines the initialized schema; use `resizeKeyColumns()` to change it.

- Type: `number`
- Default: `255`

```js
const store = new KeyvMysql({ uri: 'mysql://user:pass@localhost:3306/dbname', keyLength: 512 });
console.log(store.keyLength); // 512
```

### namespaceLength

Get the active maximum namespace length in Unicode code points. This property is getter-only because it determines the initialized schema; use `resizeKeyColumns()` to change it.

- Type: `number`
- Default: `255`

```js
const store = new KeyvMysql({ uri: 'mysql://user:pass@localhost:3306/dbname', namespaceLength: 512 });
console.log(store.namespaceLength); // 512
```

### iterationLimit

Get or set the number of rows to fetch per iteration batch.

- Type: `number`
- Default: `10`

```js
const store = new KeyvMysql({ uri: 'mysql://user:pass@localhost:3306/dbname', iterationLimit: 50 });
console.log(store.iterationLimit); // 50
```

### intervalExpiration

Get or set the interval in seconds for automatic expiration cleanup. When set to a value greater than 0, the adapter starts an unref'd application timer that periodically deletes expired entries. Changing the value restarts the timer, while `0` or `undefined` disables it. Cleanup runs never overlap, and changing the interval after `disconnect()` does not restart the timer. Values above `2147483.647` seconds are rejected because they exceed Node.js's maximum timer delay. The timer is stopped by `disconnect()` and does not require MySQL `EVENT` or global-variable privileges.

- Type: `number | undefined`
- Default: `undefined` (disabled)

```js
const store = new KeyvMysql({ uri: 'mysql://user:pass@localhost:3306/dbname', intervalExpiration: 60 });
console.log(store.intervalExpiration); // 60
```

Earlier v6 prereleases created a schema event named `keyv_delete_expired_keys`. The adapter no longer creates, changes, or drops server events. If that legacy event exists, a database administrator can remove it once with `DROP EVENT IF EXISTS keyv_delete_expired_keys`.

### namespace

Get or set the namespace for the adapter. Used for key prefixing and scoping operations like `clear()`.

- Type: `string | undefined`
- Default: `undefined`

```js
const store = new KeyvMysql({ uri: 'mysql://user:pass@localhost:3306/dbname' });
store.namespace = 'my-namespace';
console.log(store.namespace); // 'my-namespace'
```

## Namespace Support

The MySQL adapter supports native namespace scoping. When a namespace is set, keys are stored in a dedicated `namespace` column rather than being embedded in the key name. This provides efficient filtering and proper isolation between namespaces.

Keys and namespaces are stored as exact UTF-8 bytes. Comparisons therefore preserve case, accents, Unicode normalization, and trailing spaces regardless of the database's default collation. For example, `AuditKey` and `auditkey`, composed and decomposed forms of `é`, and `key` and `key ` are all distinct. Existing text key columns are converted independently when the adapter initializes, preserving each column's existing character width.

The unique composite index is ordered as `(namespace, id)`, allowing MySQL to use the same index for exact key lookups, namespace clears, and namespace-scoped iteration. Existing `(id, namespace)` indexes created by earlier v6 prereleases are replaced atomically.

```js
import Keyv from 'keyv';
import KeyvMysql from '@keyv/mysql';

const keyvA = new Keyv({ store: new KeyvMysql(uri), namespace: 'cache-a' });
const keyvB = new Keyv({ store: new KeyvMysql(uri), namespace: 'cache-b' });

// These don't conflict despite having the same key name
await keyvA.set('user:1', 'Alice');
await keyvB.set('user:1', 'Bob');

// clear() only affects the namespace it belongs to
await keyvA.clear(); // Only clears 'cache-a' entries
```

## Methods

Runtime configuration methods are serialized with one another. Always await them before starting operations that must use the new configuration. `useTable()` and `resizeKeyColumns()` perform schema work and should be run while application writes are paused for a deterministic cutover.

### .reconnect(uri, mysqlOptions?)

Creates a replacement mysql2 pool, initializes the currently configured table on it, and switches the adapter only after preparation succeeds. The previous pool remains active during preparation and is closed after its already-started queries settle. If preparation fails, the adapter keeps using the previous connection.

Calling `reconnect()` after `disconnect()` reactivates the adapter and restarts automatic expiration cleanup when `intervalExpiration` is configured.

- `uri` *(string)* - MySQL connection URI for the replacement pool.
- `mysqlOptions` *(PoolOptions, optional)* - Replacement mysql2 pool options applied on top of the URI settings. When omitted, the replacement uses only the URI.
- Returns: `Promise<void>`

```js
await keyvMysql.reconnect('mysql://user:pass@replica.example.com:3306/cache', {
  connectionLimit: 20
});
console.log(keyvMysql.uri); // the replica URI
```

### .useTable(table)

Creates or migrates the target table using the same initialization performed by the constructor, then makes it active. The previous table remains active if initialization fails. This method does not copy, move, or delete data from the previous table.

- `table` *(string)* - Target table name. Database-qualified names such as `database.cache` are supported.
- Returns: `Promise<void>`

```js
await keyvMysql.useTable('sessions');
console.log(keyvMysql.table); // 'sessions'
```

### .resizeKeyColumns(options)

Changes the logical character limits and resizes both `VARBINARY` columns in one `ALTER TABLE` operation. Omitted values keep their current limits. Before changing the schema, the adapter validates MySQL's composite-index limit and scans existing UTF-8 keys and namespaces. A narrowing change is rejected if stored data exceeds the requested limit, leaving the schema and active limits unchanged.

- `options.keyLength` *(number, optional)* - New maximum key length in Unicode code points.
- `options.namespaceLength` *(number, optional)* - New maximum namespace length in Unicode code points.
- Returns: `Promise<void>`

```js
await keyvMysql.resizeKeyColumns({
  keyLength: 384,
  namespaceLength: 128
});
console.log(keyvMysql.keyLength); // 384
console.log(keyvMysql.namespaceLength); // 128
```

### .get(key)

Returns the value for the given key. Returns `undefined` if the key does not exist.

```js
const value = await keyvMysql.get('foo');
```

### .getMany(keys)

Returns an array of values for the given keys. Returns `undefined` for any key that does not exist.

```js
const values = await keyvMysql.getMany(['foo', 'bar']);
```

### .set(key, value, expires?)

Sets a value for the given key. If the key already exists, it will be updated. Returns `true` on success, `false` on failure.

- `key` *(string)* - The key to set.
- `value` *(any)* - The value to store.
- `expires` *(number, optional)* - Absolute expiry as a Unix timestamp in milliseconds (`Date.now() + ttl`). `undefined` means no expiry.
- Returns: `Promise<boolean>`

When you call `keyv.set(key, value, ttl)` on a Keyv instance, `ttl` is still relative. Keyv converts it to `expires` before it calls the adapter.

```js
await keyvMysql.set('foo', 'bar');
await keyvMysql.set('foo', 'bar', Date.now() + 5000); // expires in 5 seconds
```

### .setMany(entries)

Set multiple key-value pairs at once using a single atomic `INSERT ... ON DUPLICATE KEY UPDATE` statement. Each entry is a `KeyvStorageEntry<Value>` object (`{ key: string, value: Value, expires?: number }`), where `expires` is an absolute Unix timestamp in milliseconds and `Value` is inferred from the entries provided. Returns a `boolean[]` indicating whether each entry was set successfully. Since the SQL statement is atomic, all entries either succeed (`true`) or all fail (`false`) together. On failure, an `error` event is emitted.

```js
const results = await keyvMysql.setMany([
  { key: 'foo', value: 'bar' },
  { key: 'baz', value: 'qux', expires: Date.now() + 5000 },
]); // [true, true]
```

### .delete(key)

Deletes a key-value pair from the store. Returns `true` if the key existed and was deleted, `false` otherwise. An expired entry is deleted too, but returns `false`.

```js
const deleted = await keyvMysql.delete('foo');
```

### .deleteMany(keys)

Deletes multiple key-value pairs from the store. Returns a `boolean[]` indicating whether each key was deleted. Expired entries are deleted too, but return `false`.

```js
const results = await keyvMysql.deleteMany(['foo', 'bar']); // [true, true]
```

### .clear()

Clears all entries from the store. If a namespace is set, only entries within that namespace are cleared.

```js
await keyvMysql.clear();
```

### .has(key)

Returns `true` if the key exists in the store, `false` otherwise.

```js
const exists = await keyvMysql.has('foo');
```

### .hasMany(keys)

Check if multiple keys exist. Returns an array of booleans in the same order as the input keys.

```js
await keyvMysql.set('foo', 'bar');
await keyvMysql.set('baz', 'qux');

const results = await keyvMysql.hasMany(['foo', 'baz', 'unknown']); // [true, true, false]
```

### .clearExpired()

Deletes all entries where the `expires` column is set and the timestamp is in the past. Useful for periodic cleanup of expired entries.

```js
await keyvMysql.clearExpired();
```

### .iterator()

Returns an async iterator for iterating over all key-value pairs in the store. The iterator uses the namespace configured on the instance. Uses keyset pagination to efficiently handle large datasets.

```js
for await (const [key, value] of keyvMysql.iterator()) {
  console.log(key, value);
}
```

### .disconnect()

Stops the adapter from accepting new queries, waits for queries that have already started, and closes the adapter's connection pool. Repeated calls are safe and wait for the same shutdown.

```js
await keyvMysql.disconnect();
```

## Connection Pooling

Each `KeyvMysql` adapter creates and owns one `mysql2` connection pool. Pools are not shared implicitly between adapter instances, even when those adapters use the same URI and connection options. This keeps connection configuration and shutdown isolated: disconnecting one adapter does not affect another adapter.

Pool options such as `connectionLimit`, `maxIdle`, `idleTimeout`, and `queueLimit` are passed through to `mysql2` and apply separately to each adapter. If an application creates multiple adapters, account for the combined number of database connections.

Call `disconnect()` when an adapter is no longer needed, especially for short-lived instances:

```js
const store = new KeyvMysql({
  uri: 'mysql://user:pass@localhost:3306/dbname',
  connectionLimit: 10,
});
const keyv = new Keyv({ store });

try {
  await keyv.set('foo', 'bar');
} finally {
  await keyv.disconnect();
}
```

## SSL

SSL options are passed through to `mysql2` as part of the options object. The constructor takes a single argument, so include the `uri` alongside the `ssl` configuration:

```js
import Keyv from 'keyv';
import KeyvMysql from '@keyv/mysql';
import fs from 'fs';
import path from 'path';

const keyvMysql = new KeyvMysql({
	uri: 'mysql://user:pass@localhost:3306/dbname',
	ssl: {
		rejectUnauthorized: false,
		ca: fs.readFileSync(path.join(__dirname, '/certs/ca.pem')).toString(),
		key: fs.readFileSync(path.join(__dirname, '/certs/client-key.pem')).toString(),
		cert: fs.readFileSync(path.join(__dirname, '/certs/client-cert.pem')).toString(),
	},
});
const keyv = new Keyv({ store: keyvMysql });
```

### Connections without TLS

The `caching_sha2_password` and `sha256_password` plugins send the password encrypted with the server's RSA public key. On a connection without TLS, `mysql2` does not get this key from the server by default. If the server asks for full authentication, the connection fails with the error code `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`.

To connect, use one of these options:

- Set `ssl` and keep certificate verification on, for example `ssl: { ca: fs.readFileSync('/certs/ca.pem'), verifyIdentity: true }`. This is the recommended option. `verifyIdentity: true` makes `mysql2` verify that the certificate is for the host in `uri`. Do not set `rejectUnauthorized: false`: the example above uses it only for local test servers.
- Set `serverPublicKey` to the server's RSA public key in PEM format. Get the key from a source that you trust.
- Set `allowPublicKeyRetrieval: true`. Use this option only on a network that you trust. Anyone on the network path can replace the key and recover the password.

```js
import fs from 'node:fs';

const keyvMysql = new KeyvMysql({
	uri: 'mysql://user:pass@localhost:3306/dbname',
	serverPublicKey: fs.readFileSync('/certs/server-public-key.pem'),
});
```

Connections over a Unix socket (`socketPath`) and users with `mysql_native_password` do not need these options.

## PlanetScale

`@keyv/mysql` connects to a [PlanetScale](https://planetscale.com/docs/vitess) Vitess database with the same options that it uses for other MySQL servers. This section is for PlanetScale Vitess (MySQL) databases. For PlanetScale Postgres, use `@keyv/postgres`.

The adapter uses the `mysql2` driver over the MySQL protocol. It does not use the [PlanetScale serverless driver for JavaScript](https://planetscale.com/docs/vitess/tutorials/planetscale-serverless-driver) (`@planetscale/database`), which sends queries over HTTP. PlanetScale says that some serverless and edge hosts do not permit outbound TCP connections. On those hosts, `@keyv/mysql` cannot connect.

### Password and connection string

Create a password for the branch that Keyv uses. Do these steps in the PlanetScale dashboard, as [Connection strings](https://planetscale.com/docs/vitess/connecting/connection-strings) describes:

1. Open the database.
2. Click **Connect**.
3. Select the branch.
4. Select the password role.
5. Type a name for the password.
6. Click **Create password**.
7. Copy the username, password, and host. PlanetScale does not show the password again.

You can also use the [CLI](https://planetscale.com/docs/cli/password): `pscale password create <DATABASE_NAME> <BRANCH_NAME> <PASSWORD_NAME> --role admin`. Select these settings for the password:

- **Branch.** A password is for one branch only. It cannot get access to the data or schema of a different branch.
- **Role.** Use the **Admin** role, because the adapter changes the schema when it connects. See [Branches, safe migrations, and the table](#branches-safe-migrations-and-the-table). The Read-only, Write-only, and Read/write roles cannot change the schema. Passwords from the **Connect** button have the `Administrator` (Admin) role. You cannot change the role of a password after you create it. See [Password roles](https://planetscale.com/docs/vitess/security/password-roles).
- **Connection type.** Use **Primary**. Do not use a **Replica** or **Read-only region** password, because the adapter must write. The CLI gives these passwords the `reader` role by default.

Put the values in a URI:

```js
const user = encodeURIComponent(process.env.PLANETSCALE_USERNAME);
const password = encodeURIComponent(process.env.PLANETSCALE_PASSWORD);
const uri = `mysql://${user}:${password}@${process.env.PLANETSCALE_HOST}/${process.env.PLANETSCALE_DATABASE}`;
```

The adapter decodes percent-encoded characters in the user name and password. PlanetScale's [Node.js guide](https://planetscale.com/docs/vitess/tutorials/connect-nodejs-app) adds `?ssl={"rejectUnauthorized":true}` to the URI. `@keyv/mysql` reads only the user, password, host, port, and database from `uri`. It ignores the query string. Set TLS with the `ssl` option.

### TLS

PlanetScale requires SSL. See [Connect a MySQL GUI](https://planetscale.com/docs/vitess/tutorials/connect-mysql-gui). [Connecting to PlanetScale securely](https://planetscale.com/docs/vitess/connecting/secure-connections) tells you to verify the server certificate. PlanetScale signs its certificates with a CA that is in the root store of common systems.

The adapter gives the `ssl` option to `mysql2` without changes. Use this setting:

```js
const store = new KeyvMysql({
	uri,
	ssl: { rejectUnauthorized: true, verifyIdentity: true },
});
```

- `rejectUnauthorized: true` makes Node.js verify the certificate against its built-in CA store. PlanetScale's Node.js guide uses this setting. `mysql2` sets it to `true` for every `ssl` object, unless you set it to `false`.
- `verifyIdentity: true` makes `mysql2` verify that the certificate is for the host in `uri`. `mysql2` does not do this check by default. Together with `rejectUnauthorized: true`, it agrees with the `VERIFY_IDENTITY` mode that PlanetScale tells you to use with the `mysql` client.
- Use the host name from the **Connect** page in `uri`. If the host is an IP address, `mysql2` does not give it to Node.js. Node.js then checks the certificate for `localhost`, and the check fails.

If your runtime must use the system CA file, give it as `ssl.ca`. PlanetScale lists the path for each operating system in [CA root configuration](https://planetscale.com/docs/vitess/connecting/secure-connections#ca-root-configuration). For example, use `/etc/ssl/certs/ca-certificates.crt` on Debian and Ubuntu:

```js
import fs from 'node:fs';

const store = new KeyvMysql({
	uri,
	ssl: {
		ca: fs.readFileSync('/etc/ssl/certs/ca-certificates.crt', 'utf8'),
		verifyIdentity: true,
	},
});
```

PlanetScale tells you to set this path only if your driver needs it. Do not download only the CA that PlanetScale uses now, because PlanetScale can change its CA. Do not set `rejectUnauthorized: false`. Without certificate verification, the connection is open to man-in-the-middle attacks. The [SSL](#ssl) example uses that setting, and it is only for local test servers.

### Branches, safe migrations, and the table

The adapter creates and updates its table itself. The constructor and each `reconnect()` call send `CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ... ADD COLUMN expires`, and `CREATE INDEX` for the `expires` index. `useTable()` sends the same statements when the table name changes. The adapter ignores only the "duplicate column" and "duplicate key name" errors. It sends these DDL statements when the table exists and is current, too. `resizeKeyColumns()` also sends `ALTER TABLE`.

The adapter has no option to skip this work. An operation does not start until this work is complete.

PlanetScale does these things with DDL:

- A new database has one production branch, `main`. Safe migrations are off on production branches by default. See [Connect any application](https://planetscale.com/docs/vitess/tutorials/connect-any-application).
- You can turn on [safe migrations](https://planetscale.com/docs/vitess/schema-changes/safe-migrations) on production and development branches. On a branch with safe migrations on, PlanetScale rejects all DDL that you send to the branch. This is true for each password role, Admin too.
- To change the schema of a branch with safe migrations on, use a [deploy request](https://planetscale.com/docs/vitess/schema-changes/deploy-requests). See [Branching](https://planetscale.com/docs/vitess/schema-changes/branching).

Thus, the adapter starts only on a branch that accepts DDL:

| Branch | Password role | Result |
| --- | --- | --- |
| Development branch, safe migrations off | Admin | The adapter creates the table when it connects first. |
| Production branch, safe migrations off | Admin | The adapter creates the table when it connects first. |
| Any branch, safe migrations on | Any role | Each operation fails, because PlanetScale rejects the DDL. |
| Any branch | Read-only, Write-only, or Read/write | Each operation fails, because the role cannot send DDL. |

You can create the table on a development branch and merge it to production with a deploy request. But the adapter still sends DDL each time that it starts. Thus, it cannot use a branch with safe migrations on. A table that you create before you connect does not help, for the same reason.

Select one of these configurations:

- **A different database for Keyv.** Turn off safe migrations on the production branch of that database. Keep safe migrations on for your application database.
- **Safe migrations off on your production branch.** PlanetScale recommends safe migrations for all production branches, so this removes the protection from all of your tables.

If you turn on safe migrations later, the adapter fails the next time that it starts or calls `reconnect()`.

### Connection pooling and limits

Each `KeyvMysql` adapter has one `mysql2` pool, and `connectionLimit` sets its size. The default is `10`. See [Connection Pooling](#connection-pooling).

- PlanetScale does not meter concurrent connections. See [Plans](https://planetscale.com/docs/planetscale-plans).
- PlanetScale limits the number of simultaneous transactions in each keyspace. This limit is the transaction pool. The limit depends on the cluster size. For example, it is `70` on `PS-10`. See the table in [Transaction pools](https://planetscale.com/docs/plans/planetscale-skus#transaction-pools-vitess).
- Above the limit, queries fail with `transaction pool connection limit exceeded`. See [Vitess system limits](https://planetscale.com/docs/vitess/troubleshooting/planetscale-system-limits).

The adapter runs one statement at a time on each pool connection. It does not start transactions. Thus, Keyv can run a maximum of processes × adapters × `connectionLimit` statements at the same time. Keep this number below the transaction pool of your cluster. Keep space in the pool for the other queries of your application.

PlanetScale can close a connection that stays open for more than 24 hours. It recommends that you close and open long-lived connections again at least one time each day. `mysql2` has no maximum connection age. It closes idle connections after `idleTimeout` only when `maxIdle` is less than `connectionLimit`. A busy connection can stay open for more than a day.

To replace all connections, call `reconnect()` on a timer. `reconnect()` replaces the `mysql2` options. Give it the same options again:

```js
const options = { ssl: { rejectUnauthorized: true, verifyIdentity: true }, connectionLimit: 5 };
const store = new KeyvMysql({ uri, ...options });

setInterval(() => {
	store.reconnect(uri, options).catch((error) => console.error('reconnect failed', error));
}, 12 * 60 * 60 * 1000).unref();
```

### Vitess and PlanetScale limits

The adapter's SQL agrees with the [MySQL compatibility](https://planetscale.com/docs/vitess/troubleshooting/mysql-compatibility) rules of PlanetScale:

- **Primary key.** PlanetScale requires a unique, not-null key on each table. The table has `PRIMARY KEY (namespace, id)` on two complete `VARBINARY` columns. PlanetScale rejects primary keys with [`BLOB` or `TEXT` columns](https://planetscale.com/docs/vitess/schema-changes/schema-lint-errors/blob-in-unique-key) or [prefix lengths](https://planetscale.com/docs/vitess/schema-changes/schema-lint-errors/partial-key-in-unique-key), and this key has neither.
- **Foreign keys, triggers, and events.** The adapter creates no foreign keys, so it works when [foreign key support](https://planetscale.com/docs/vitess/foreign-key-constraints) is off. PlanetScale does not support stored routines, triggers, or events. The adapter uses none. `intervalExpiration` uses an application timer, not a MySQL `EVENT`.

PlanetScale has [query limits](https://planetscale.com/docs/vitess/troubleshooting/planetscale-system-limits#query-limits) that apply to some adapter operations:

- **100,000 rows in each query.** This limit applies to rows that a query returns, updates, or deletes. `clear()` deletes a namespace with one `DELETE`. `clearExpired()` and the `intervalExpiration` timer delete all expired rows with one `DELETE`. Each fails with `Row count exceeded 100000` when more than 100,000 rows match. See [PlanetScale database error reference](https://planetscale.com/docs/vitess/troubleshooting/errors). Set `intervalExpiration` short enough that each run deletes fewer rows.
- **64 MiB for each result set and each query.** `setMany()` sends one `INSERT`. `getMany()` sends one `SELECT`, and then one `DELETE` if it finds expired keys. Keep each batch below this size. The iterator reads `iterationLimit` rows in each query.
- **20 seconds for each transaction.** The [v6 migration script](#running-the-migration-script) runs the namespace `UPDATE` in one transaction. After that transaction, a different `UPDATE` fills `expires`. The script does not run this second `UPDATE` when it finds no namespace rows to migrate. In that case, run the second `UPDATE` yourself, as shown after this list. On a large v5 table, the first `UPDATE` can go above the 20-second limit. Each `UPDATE` can go above the row limit.

This is the `UPDATE` that the script uses to fill `expires`. Replace `keyv` with your table name:

```sql
UPDATE keyv
SET expires = CAST(value->'$.expires' AS UNSIGNED)
WHERE expires IS NULL AND JSON_VALID(value) AND value->'$.expires' IS NOT NULL;
```

If more than 100,000 rows match, add `LIMIT 100000`. Run the statement again until it changes no rows.

This section is for the default unsharded keyspace. No test ran the adapter on a sharded keyspace. See [Keyspaces](https://planetscale.com/docs/vitess/sharding/keyspaces).

### Example

```js
import Keyv from 'keyv';
import KeyvMysql from '@keyv/mysql';

const user = encodeURIComponent(process.env.PLANETSCALE_USERNAME);
const password = encodeURIComponent(process.env.PLANETSCALE_PASSWORD);
const uri = `mysql://${user}:${password}@${process.env.PLANETSCALE_HOST}/${process.env.PLANETSCALE_DATABASE}`;

const store = new KeyvMysql({
	uri,
	ssl: { rejectUnauthorized: true, verifyIdentity: true },
	connectionLimit: 5,
});
const keyv = new Keyv({ store });
keyv.on('error', (error) => console.error('Keyv PlanetScale error', error));

await keyv.set('greeting', 'hello', 60_000);
console.log(await keyv.get('greeting')); // 'hello'

await keyv.disconnect();
```

Use an Admin password for a branch that accepts DDL. See [Branches, safe migrations, and the table](#branches-safe-migrations-and-the-table). When an `error` listener is attached, a failed operation emits `error` and returns a fallback value, such as `undefined` from `get()`. Without a listener, the operation rejects.

### Troubleshooting

- **No TLS.** PlanetScale requires SSL, so a connection without the `ssl` option fails. The adapter ignores `?ssl=...` in `uri`. Set the `ssl` option.
- **CA errors.** The error `self-signed certificate in certificate chain` or `unable to get local issuer certificate` means that Node.js cannot find the CA. If you set `ssl.ca`, use the complete system CA file from [CA root configuration](https://planetscale.com/docs/vitess/connecting/secure-connections#ca-root-configuration).
- **Host name errors.** The error `Hostname/IP does not match certificate's altnames` comes from `verifyIdentity`. It means that the host in `uri` is not the name in the certificate. Use the host from the **Connect** page.
- **Access denied on a branch.** A password works only on its branch. Make sure that the branch in **Settings** > **Passwords** is the branch that you want. PlanetScale disconnects clients that use a deleted password in five minutes or less. A password with IP restrictions refuses connections from other IP ranges. See [Connection strings](https://planetscale.com/docs/vitess/connecting/connection-strings).
- **`branch is missing or sleeping`.** The branch is deleted or [sleeping](https://planetscale.com/docs/plans/database-sleeping). See [PlanetScale database error reference](https://planetscale.com/docs/vitess/troubleshooting/errors).
- **The table is not created.** The error `DDL command denied to user` means that the password role cannot change the schema. Use an Admin password. The error `direct DDL is disabled` ([Branching](https://planetscale.com/docs/vitess/schema-changes/branching)) or `Data Definition Language is not supported on branches with safe migrations enabled.` ([error reference](https://planetscale.com/docs/vitess/troubleshooting/errors)) means that safe migrations are on for the branch. A table from a deploy request does not prevent this error. See [Branches, safe migrations, and the table](#branches-safe-migrations-and-the-table).
- **`Row count exceeded 100000`.** A `clear()` or expiration `DELETE` matched more than 100,000 rows. See [Vitess and PlanetScale limits](#vitess-and-planetscale-limits).
- **`transaction pool connection limit exceeded`.** Decrease `connectionLimit` or the number of processes. You can also use a larger cluster size. See [Connection pooling and limits](#connection-pooling-and-limits).

## Google Cloud SQL for MySQL

`@keyv/mysql` connects to [Cloud SQL for MySQL](https://cloud.google.com/sql/docs/mysql) with the same `mysql2` pool that it uses for other MySQL servers. The adapter reads the user, password, host, port, and database from `uri`. It ignores the query string. It gives the `mysql2` pool options that it knows, such as `stream`, `ssl`, `socketPath`, `connectionLimit`, and `allowPublicKeyRetrieval`, to `mysql2` without changes. An option that you set replaces the value from `uri`. `createKeyv` accepts the same options. Google's [Connect to Cloud SQL for MySQL](https://cloud.google.com/sql/docs/mysql/connect-overview) guide is the reference for the provider details below.

### Connection paths

You can connect in three ways:

| Method | How `mysql2` connects | Encryption | Database login |
| --- | --- | --- | --- |
| Cloud SQL Node.js Connector | Through the `stream` option | The Connector | Password or automatic IAM |
| Cloud SQL Auth Proxy | To a local TCP port or Unix socket | The proxy | Password or automatic IAM |
| Direct connection | To the IP address or DNS name of the instance | The `ssl` option | Password |

Each method can use the public IP address or the private IP address of the instance:

- **Public IP.** The Connector and the Auth Proxy use IAM to authorize the connection. You do not add your client to the authorized networks of the instance. A direct connection must come from an address in the authorized networks. Google recommends the Connector or the Auth Proxy for public IP.
- **Private IP.** The application must be in the VPC network of the instance. On Cloud Run, send traffic to the VPC network with Direct VPC egress or a Serverless VPC Access connector. On GKE, use a VPC-native cluster in the same VPC network. Set `ipType: IpAddressTypes.PRIVATE` on the Connector, or start the Auth Proxy with `--private-ip`. For private IP, the general recommendation of Google is a direct connection with SSL enforced. See [SSL for direct connections](#ssl-for-direct-connections).

### Cloud SQL Node.js Connector

The [Cloud SQL Node.js Connector](https://github.com/GoogleCloudPlatform/cloud-sql-nodejs-connector) gets a short-lived client certificate from the Cloud SQL Admin API and opens a TLS 1.3 connection to port 3307 of the instance. You do not configure authorized networks or SSL. Install it with the adapter:

```shell
npm install --save keyv @keyv/mysql @google-cloud/cloud-sql-connector
```

Give the result of `connector.getOptions()` to `KeyvMysql`:

```js
import { Connector, IpAddressTypes } from '@google-cloud/cloud-sql-connector';
import Keyv from 'keyv';
import KeyvMysql from '@keyv/mysql';

const connector = new Connector();
const clientOpts = await connector.getOptions({
	instanceConnectionName: process.env.INSTANCE_CONNECTION_NAME, // 'my-project:us-central1:my-instance'
	ipType: IpAddressTypes.PUBLIC,
});

const user = encodeURIComponent(process.env.DB_USER);
const password = encodeURIComponent(process.env.DB_PASS);

const keyv = new Keyv({
	store: new KeyvMysql({
		uri: `mysql://${user}:${password}@localhost/${process.env.DB_NAME}`,
		table: 'keyv_cache',
		connectionLimit: 5,
		allowPublicKeyRetrieval: true,
		...clientOpts,
	}),
});
```

- `getOptions()` returns `{ stream }`. `stream` is a function that opens an encrypted connection to the instance. The adapter gives it to `mysql2`, and `mysql2` calls it for each new pool connection. Thus `mysql2` does not use the host and port in `uri`, and `localhost` is only a placeholder.
- `ipType` is `IpAddressTypes.PUBLIC` (the default), `IpAddressTypes.PRIVATE`, or `IpAddressTypes.PSC` (Private Service Connect). JavaScript also accepts the strings `'PUBLIC'`, `'PRIVATE'`, and `'PSC'`. TypeScript accepts only the enum.
- The Connector reads Application Default Credentials. Give their principal the Cloud SQL Client role (`roles/cloudsql.client`). Enable the Cloud SQL Admin API in the project. If a firewall controls egress, allow TCP to port 443 for the Admin API and to port 3307 of the instance.
- Do not set `ssl`. The Connector encrypts the connection and verifies the server certificate.
- Each `KeyvMysql` instance has its own pool of up to `connectionLimit` connections. Create the store one time for each process, not for each request.

`allowPublicKeyRetrieval: true` is necessary for users with the `caching_sha2_password` plugin. Cloud SQL for MySQL 8.4 creates new users with this plugin. `mysql2` thinks that a connection is encrypted only when you set `ssl` or `socketPath`. Thus, when the server asks for full authentication on a Connector connection, `mysql2` asks for the RSA public key of the server. Without this option, the login fails with `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`. The key comes through the encrypted connection of the Connector. Google gives the same instruction for the Auth Proxy in [Required configurations for MySQL 8.4 and later](https://cloud.google.com/sql/docs/mysql/connect-auth-proxy#required_configurations_for_using_the_with_mysql_84_and_later). Users with `mysql_native_password` do not need this option.

#### Automatic IAM database authentication

With `authType: AuthTypes.IAM`, the Connector sends an IAM access token when it requests its client certificate. You do not use a database password:

```js
import { AuthTypes, Connector, IpAddressTypes } from '@google-cloud/cloud-sql-connector';

const connector = new Connector();
const clientOpts = await connector.getOptions({
	instanceConnectionName: process.env.INSTANCE_CONNECTION_NAME,
	ipType: IpAddressTypes.PRIVATE,
	authType: AuthTypes.IAM,
});

// The service account keyv-sa@my-project.iam.gserviceaccount.com logs in as keyv-sa
const keyv = new Keyv({
	store: new KeyvMysql({
		uri: `mysql://keyv-sa@localhost/${process.env.DB_NAME}`,
		table: 'keyv_cache',
		...clientOpts,
	}),
});
```

- Cloud SQL for MySQL removes the `@` and the domain from the IAM email address. For the service account `keyv-sa@my-project.iam.gserviceaccount.com`, the database user is `keyv-sa`. For the user account `test-user@example.com`, it is `test-user`.
- Do not put a password in `uri`. The Connector gets the access token from Application Default Credentials. The principal of those credentials must be the database user in `uri`.

To set up the instance and the principal:

1. Set the `cloudsql_iam_authentication` database flag to `on`. See [Configure instances for IAM database authentication](https://cloud.google.com/sql/docs/mysql/create-edit-iam-instances).
2. Add the principal as a database user: `gcloud sql users create keyv-sa@my-project.iam.gserviceaccount.com --instance=INSTANCE --type=cloud_iam_service_account`. For a user account, use `--type=cloud_iam_user`. See [Add an IAM user or service account to the database](https://cloud.google.com/sql/docs/mysql/add-manage-iam-users).
3. Give the principal the Cloud SQL Client (`roles/cloudsql.client`) and Cloud SQL Instance User (`roles/cloudsql.instanceUser`) roles.
4. Grant database privileges. A new IAM database user has no privileges on a database. The adapter needs the privileges in [Table, privileges, and expired rows](#table-privileges-and-expired-rows). Grant them on the Keyv table only: `GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX ON mydb.keyv_cache TO "keyv-sa";`.

#### Shutdown and `reconnect()`

Disconnect the store before you close the Connector:

```js
await keyv.disconnect();
connector.close();
```

`keyv.disconnect()` closes the `mysql2` pool of the store. `connector.close()` stops the certificate refresh of the Connector and destroys its sockets.

`reconnect(uri, mysqlOptions)` replaces all `mysql2` options. Give it the Connector options again, for example `store.reconnect(uri, { connectionLimit: 5, allowPublicKeyRetrieval: true, ...clientOpts })`. Without `stream`, the new pool connects to the host in `uri`.

### Cloud SQL Auth Proxy

The [Cloud SQL Auth Proxy](https://cloud.google.com/sql/docs/mysql/sql-proxy) is a separate process. It listens on a local TCP port or a Unix socket and opens an encrypted connection to the instance. Run it next to your application, for example as a sidecar container. Do not set `ssl`. The proxy encrypts the connection to Cloud SQL.

With a TCP port:

```shell
./cloud-sql-proxy --port 3306 my-project:us-central1:my-instance
```

```js
const keyv = new Keyv({
	store: new KeyvMysql({
		uri: 'mysql://user:pass@127.0.0.1:3306/dbname',
		table: 'keyv_cache',
		allowPublicKeyRetrieval: true,
	}),
});
```

Google tells you to [set `allowPublicKeyRetrieval=true`](https://cloud.google.com/sql/docs/mysql/connect-auth-proxy#required_configurations_for_using_the_with_mysql_84_and_later) for MySQL 8.4 and later with the Auth Proxy. The reason is the same as for the Connector: `mysql2` cannot see that the proxy encrypts the connection.

With a Unix socket:

```shell
./cloud-sql-proxy --unix-socket /cloudsql my-project:us-central1:my-instance
```

```js
const keyv = new Keyv({
	store: new KeyvMysql({
		uri: 'mysql://user:pass@localhost/dbname',
		socketPath: '/cloudsql/my-project:us-central1:my-instance',
		table: 'keyv_cache',
	}),
});
```

- `socketPath` replaces the host and port of `uri`.
- Google says that Unix socket connections through the Auth Proxy do not support the `caching_sha2_password` plugin. See [Connect using the Cloud SQL Auth Proxy](https://cloud.google.com/sql/docs/mysql/connect-auth-proxy). For a user with this plugin, use a TCP port.
- Add `--private-ip` to connect to the private IP address of the instance.
- Add `--auto-iam-authn` for automatic IAM database authentication. Then put the IAM database user in `uri` without a password, as in [Automatic IAM database authentication](#automatic-iam-database-authentication). The proxy must run as that principal.

### SSL for direct connections

This section applies only when `mysql2` connects to the IP address or DNS name of the instance. The Connector and the Auth Proxy encrypt the connection themselves.

Require SSL on the instance. The default SSL mode, `ALLOW_UNENCRYPTED_AND_ENCRYPTED`, also accepts connections that are not encrypted:

```shell
gcloud sql instances patch INSTANCE --ssl-mode=ENCRYPTED_ONLY
```

`TRUSTED_CLIENT_CERTIFICATE_REQUIRED` also requires a client certificate. With that mode, add the client certificate and its key to `ssl` as `cert` and `key`. On MySQL 8.0 and later, Cloud SQL restarts the instance when you change to or from this mode. See [Enforce SSL/TLS encryption](https://cloud.google.com/sql/docs/mysql/configure-ssl-instance).

Download the server CA certificate of the instance:

```shell
gcloud sql instances describe INSTANCE --format="value(serverCaCert.cert)" > server-ca.pem
```

How you verify the server depends on the server CA mode of the instance. To see the mode, run `gcloud sql instances describe INSTANCE --format="value(settings.ipConfiguration.serverCaMode)"`.

**Per-instance CA (`GOOGLE_MANAGED_INTERNAL_CA`).** Each instance has its own CA, so a certificate that this CA signed identifies the instance. This is the default mode. Give the CA as `ssl.ca`, and connect to the IP address of the instance:

```js
import fs from 'node:fs';

const keyv = new Keyv({
	store: new KeyvMysql({
		uri: `mysql://${user}:${password}@203.0.113.10:3306/${process.env.DB_NAME}`,
		table: 'keyv_cache',
		ssl: { ca: fs.readFileSync('/path/to/server-ca.pem', 'utf8') },
	}),
});
```

`mysql2` sets `rejectUnauthorized` to `true`, so Node.js verifies the CA. `mysql2` does not check the host name unless you set `verifyIdentity: true`. Do not set `verifyIdentity` with an IP address in `uri`, because then Node.js checks the certificate for `localhost`, and the check fails.

**Shared CA (`GOOGLE_MANAGED_CAS_CA`) or customer-managed CA (`CUSTOMER_MANAGED_CAS_CA`).** Other instances can use the same CA, so only the host name identifies your instance. The server certificate has the DNS name of the instance in its SAN. Get the name from the `dnsNames` field of `gcloud sql instances describe INSTANCE`, and add a DNS record for it. Put that name in `uri`, and set `ssl: { ca, verifyIdentity: true }`. See [Server identity verification](https://cloud.google.com/sql/docs/mysql/configure-ssl-instance#server-identity-verification).

Don't use these settings for Cloud SQL in production:

- `ssl: {}` checks the certificate only against Node.js's built-in CAs. Verification fails because the Cloud SQL CAs aren't among them.
- `ssl: { rejectUnauthorized: false }` connects, but it accepts any certificate. The [SSL](#ssl) example uses it only for local test servers.

To rotate the server CA of the instance, keep the current CA in `ssl.ca` until the rotation is complete. `ssl.ca` accepts a PEM file with more than one certificate. Do these steps:

1. Create the upcoming CA: `gcloud sql ssl server-ca-certs create --instance=INSTANCE`.
2. Download the current CA and the upcoming CA into one file: `gcloud sql ssl server-ca-certs list --instance=INSTANCE --format="value(cert)" > server-ca.pem`.
3. Deploy that file to all clients.
4. Rotate: `gcloud sql ssl server-ca-certs rotate --instance=INSTANCE`.

See [Manage SSL/TLS certificates](https://cloud.google.com/sql/docs/mysql/manage-ssl-instance).

### Pool size and connection limits

Each `mysql2` connection uses one connection slot on the instance. The `max_connections` database flag sets the limit. The memory of the machine type sets the default value. Run `SHOW VARIABLES LIKE 'max_connections';` to see the value of your instance. See [Maximum concurrent connections](https://cloud.google.com/sql/docs/mysql/quotas#maximum_concurrent_connections).

Make the pools small enough to stay below that limit:

- `connectionLimit` sets the size of the `mysql2` pool of one store. The `mysql2` default is 10.
- The number of connections can increase to (application instances) × (stores in each instance) × `connectionLimit`. On Cloud Run, the number of application instances can increase to the `--max-instances` value of the service.
- The [concurrency](https://cloud.google.com/run/docs/about-concurrency) of a Cloud Run instance does not add connections. The Google Cloud console uses a default of 80. The Google Cloud CLI and Terraform use 80 times the vCPU count of a new service. Concurrency sets how many requests share the pool of one instance. If `connectionLimit` is smaller than the concurrency, requests wait for a free connection. Keyv statements are short, so a small `connectionLimit` such as 5 is usually sufficient.
- With the built-in Cloud SQL connection of Cloud Run, each Cloud Run instance can open no more than 100 connections to the database. This limit does not apply to the Connector, an Auth Proxy sidecar, or a direct connection.
- `mysql2` closes idle connections after `idleTimeout` (default 60 seconds) only when `maxIdle` is less than `connectionLimit`. Set a lower `maxIdle` to close idle connections after a burst.
- Keep some connections free for other clients, migrations, and administration.

For example, a Cloud Run service with `--max-instances=40` and one store with `connectionLimit: 5` can open 200 connections. Compare that number with the `max_connections` value of your instance.

### Cloud Run and GKE

On Cloud Run:

- Run the service as a dedicated service account. Give it the Cloud SQL Client role (`roles/cloudsql.client`).
- For automatic IAM database authentication, also give the service account the Cloud SQL Instance User role (`roles/cloudsql.instanceUser`), and use it as the database user. Use the Connector or an Auth Proxy sidecar. The built-in Cloud SQL connection does not support `--auto-iam-authn`.
- The Connector gets the credentials of the service account from Application Default Credentials. You do not need a key file.
- For private IP, configure Direct VPC egress or a Serverless VPC Access connector on the service, and set `ipType: IpAddressTypes.PRIVATE`.
- The built-in Cloud SQL connection (`--add-cloudsql-instances`) supplies a Unix socket at `/cloudsql/INSTANCE_CONNECTION_NAME`. Set it as `socketPath`. Google says that Cloud Run uses an embedded Auth Proxy for public IP connections. Thus, expect the `caching_sha2_password` limit of [Auth Proxy Unix sockets](#cloud-sql-auth-proxy). For a user with this plugin, use the Connector.
- Create the `Connector` and the store one time at module scope, not for each request.

On GKE:

- Use [Workload Identity Federation for GKE](https://cloud.google.com/kubernetes-engine/docs/how-to/workload-identity) to give the pod an IAM identity. Give the Kubernetes service account the `roles/iam.workloadIdentityUser` role on an IAM service account, and add the `iam.gke.io/gcp-service-account` annotation to the Kubernetes service account. See [Connect from Google Kubernetes Engine](https://cloud.google.com/sql/docs/mysql/connect-kubernetes-engine).
- Give the IAM service account `roles/cloudsql.client`. For automatic IAM database authentication, also give it `roles/cloudsql.instanceUser`.
- Use the Connector in the application, or run the Auth Proxy as a sidecar container and connect to `127.0.0.1`.
- For private IP, use a VPC-native cluster in the VPC network of the instance.
- When the pod gets `SIGTERM`, call `keyv.disconnect()` and then `connector.close()`.

### Table, privileges, and expired rows

Each new store, each `reconnect()` call, and each `useTable()` call with a new name prepare the table. The adapter sends `CREATE TABLE IF NOT EXISTS`, `SHOW COLUMNS`, `SHOW INDEX`, `ALTER TABLE ... ADD COLUMN expires`, and `CREATE INDEX`. It sends them also when the table exists and is current. MySQL checks the privilege of each statement before it checks the table. An operation does not start until this work is complete.

Thus the database user needs these privileges, also when the table exists:

- `SELECT`, `INSERT`, `UPDATE`, and `DELETE` for the Keyv operations.
- `CREATE`, `ALTER`, and `INDEX` for the table work.

Grant the privileges on the Keyv table, not on the database. A grant on `mydb.*` lets the user change all tables in `mydb`. A table-level grant is sufficient, also when the table does not exist yet:

```sql
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX ON mydb.keyv_cache TO 'keyv'@'%';
```

If you call `useTable()` with a different name, grant the privileges on that table too.

Without `CREATE`, `ALTER`, or `INDEX`, each operation fails with `ER_TABLEACCESS_DENIED_ERROR`, for example `ALTER command denied`. An IAM database user gets no privileges until you grant them.

Other adapter options to set on Cloud SQL:

- `table` defaults to `keyv`. Set a name such as `keyv_cache`, so that the Keyv table stays apart from the tables of your application. A database-qualified name such as `cache.keyv` is also supported.
- `keyLength` (default `255`) and `namespaceLength` (default `255`) set the size of the `VARBINARY` key columns, at 4 bytes for each code point. Their sum must not be more than 768. See [Constructor Options](#constructor-options).
- `intervalExpiration` sets a cleanup timer in seconds. It is an application timer, not a MySQL `EVENT`, so it needs no `EVENT` privilege.

The adapter deletes an expired row when `get`, `getMany`, `has`, or `hasMany` reads it. To delete expired rows that no client reads again, call `clearExpired()` or set `intervalExpiration`:

```js
const keyv = new Keyv({
	store: new KeyvMysql({
		uri,
		table: 'keyv_cache',
		intervalExpiration: 60 * 60, // one hour
		...clientOpts,
	}),
});
```

Each application instance with this option runs its own timer. With many Cloud Run instances, use a long interval. With [request-based billing](https://cloud.google.com/run/docs/configuring/billing-settings), Cloud Run allocates CPU only during request processing, so the timer can stop between requests. In that case, call `clearExpired()` from a scheduled job or use instance-based billing.

## License

[MIT © Jared Wray](LICENSE)
