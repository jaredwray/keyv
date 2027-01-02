# @keyv/postgres [<img width="100" align="right" src="https://jaredwray.com/images/keyv-symbol.svg" alt="keyv">](https://github.com/jaredwray/keyv)

> PostgreSQL storage adapter for Keyv

[![build](https://github.com/jaredwray/keyv/actions/workflows/tests.yaml/badge.svg)](https://github.com/jaredwray/keyv/actions/workflows/tests.yaml)
[![codecov](https://codecov.io/gh/jaredwray/keyv/branch/main/graph/badge.svg?token=bRzR3RyOXZ)](https://codecov.io/gh/jaredwray/keyv)
[![npm](https://img.shields.io/npm/v/@keyv/postgres.svg)](https://www.npmjs.com/package/@keyv/postgres)
[![npm](https://img.shields.io/npm/dm/@keyv/postgres)](https://npmjs.com/package/@keyv/postgres)

PostgreSQL storage adapter for [Keyv](https://github.com/jaredwray/keyv).

Requires Postgres 9.5 or newer for `ON CONFLICT` support to allow performant upserts. [Why?](https://stackoverflow.com/questions/17267417/how-to-upsert-merge-insert-on-duplicate-update-in-postgresql/17267423#17267423)

## Table of Contents

- [Install](#install)
- [Usage](#usage)
- [Migrating to v6](#migrating-to-v6)
- [Constructor Options](#constructor-options)
- [Properties](#properties)
  - [capabilities](#capabilities)
  - [uri](#uri)
  - [table](#table)
  - [keyLength](#keylength)
  - [namespaceLength](#namespacelength)
  - [schema](#schema)
  - [ssl](#ssl)
  - [iterationLimit](#iterationlimit)
  - [useUnloggedTable](#useunloggedtable)
  - [clearExpiredInterval](#clearexpiredinterval)
  - [namespace](#namespace)
- [Methods](#methods)
  - [.get(key)](#getkey)
  - [.getMany(keys)](#getmanykeys)
  - [.set(key, value, expires?)](#setkey-value-expires)
  - [.setMany(entries)](#setmanyentries)
  - [.delete(key)](#deletekey)
  - [.deleteMany(keys)](#deletemanykeys)
  - [.has(key)](#haskey)
  - [.hasMany(keys)](#hasmanykeys)
  - [.clear()](#clear)
  - [.clearExpired()](#clearexpired)
  - [.iterator()](#iterator)
  - [.disconnect()](#disconnect)
- [Events and Hooks](#events-and-hooks)
- [Using an Unlogged Table for Performance](#using-an-unlogged-table-for-performance)
- [Connection Pooling](#connection-pooling)
- [SSL/TLS Connections](#ssltls-connections)
- [Amazon RDS for PostgreSQL](#amazon-rds-for-postgresql)
- [Supabase](#supabase)
- [Prisma Postgres](#prisma-postgres)
- [Google Cloud SQL for PostgreSQL](#google-cloud-sql-for-postgresql)
- [Azure Database for PostgreSQL](#azure-database-for-postgresql)
- [Testing](#testing)
- [License](#license)

# Install

```shell
npm install --save keyv @keyv/postgres
```

# Usage

```js
import Keyv from 'keyv';
import KeyvPostgres from '@keyv/postgres';

const store = new KeyvPostgres('postgresql://user:pass@localhost:5432/dbname');
store.on('error', (error) => {
  console.error(error);
});
const keyv = new Keyv({ store });
```

You can specify the `table` and `schema` options:

```js
const keyvPostgres = new KeyvPostgres({ uri: 'postgresql://user:pass@localhost:5432/dbname', table: 'cache', schema: 'keyv' });
const keyv = new Keyv({ store: keyvPostgres });
```

You can also use the `createKeyv` helper function to create `Keyv` with `KeyvPostgres` store:

```js
import { createKeyv } from '@keyv/postgres';

const keyv = createKeyv({ uri: 'postgresql://user:pass@localhost:5432/dbname', table: 'cache', schema: 'keyv' });
```

# Migrating to v6

## Breaking changes

v6 changes how namespaces are stored and which base class the adapter extends. Configuration is now exposed through dedicated [properties](#properties) (getters/setters) on the instance rather than a generic options bag. The sections below describe the changes and how to migrate existing data.

### Native namespace support

In v5, namespaces were stored as key prefixes in the `key` column (e.g. `key="myns:mykey"` with `namespace=NULL`). In v6, the namespace is stored in a dedicated `namespace` column (e.g. `key="mykey"`, `namespace="myns"`). This enables more efficient queries and proper namespace isolation.

The adapter automatically adds the `namespace` column and creates the appropriate index when it connects, so no manual schema changes are needed for new installations.

### Hookified integration

The adapter now extends [Hookified](https://hookified.org) instead of a custom EventEmitter. Use `on` / `once` / `emit` for events. Connection and query failures emit `error`. Middleware hooks (`onHook`, `hook`) are available but are **not** invoked automatically on `get`/`set` — Keyv core owns those hooks. See [Events and Hooks](#events-and-hooks).

### `keySize` renamed to `keyLength`, `dialect` removed

The v5 `keySize` option is now `keyLength`, and the `dialect` option is gone. TypeScript rejects both old names. In JavaScript, v6 does not read them and passes them on to the `pg` pool config, so an old `keySize` has no effect.

```js
// v5
const store = new KeyvPostgres({ uri, keySize: 512 });

// v6
const store = new KeyvPostgres({ uri, keyLength: 512 });
```

`keyLength` only sets the key column size when the adapter creates the table. An existing table keeps its current key column. The [migration script](#running-the-migration-script) is different: it resizes the key column to `--keyLength` (default `255`). If you used a custom `keySize` in v5, pass the same value with `--keyLength`.

## New features

### Native TTL support with `expires` column

v6 adds an `expires BIGINT` column to the table. Keyv core converts a relative TTL into an absolute Unix-ms timestamp and passes it to `set`/`setMany`; the adapter stores that timestamp in the column. It does **not** parse expiry out of the serialized value. A partial index is created on `expires` for efficient cleanup queries.

The schema migration is automatic on connect — existing tables get the column added via `ADD COLUMN IF NOT EXISTS`. Legacy rows still need the [migration script](#running-the-migration-script) so namespaced keys and existing JSON `expires` values are rewritten.

### `clearExpired()` method

A new utility method that deletes all rows where the `expires` column is set and the timestamp is in the past:

```js
await store.clearExpired();
```

### `clearExpiredInterval` option

Set an interval (in milliseconds) to automatically call `clearExpired()` on a schedule. Disabled by default (`0`). The timer uses `unref()` so it won't keep the Node.js process alive.

```js
const store = new KeyvPostgres({
  uri: 'postgresql://user:pass@localhost:5432/dbname',
  clearExpiredInterval: 60_000, // clean up every 60 seconds
});
```

### Bulk operations

New methods for efficient multi-key operations:

- `.setMany(entries)` — bulk upsert using PostgreSQL `UNNEST`
- `.getMany(keys)` — bulk retrieve using `ANY`
- `.deleteMany(keys)` — bulk delete using `ANY`
- `.hasMany(keys)` — bulk existence check

### `createKeyv()` helper

A convenience function to create a `Keyv` instance with `KeyvPostgres` as the store in one call:

```js
import { createKeyv } from '@keyv/postgres';

const keyv = createKeyv({ uri: 'postgresql://user:pass@localhost:5432/dbname' });
```

### Improved iterator

The iterator now uses cursor-based (keyset) pagination instead of `OFFSET`. This handles concurrent deletions during iteration without skipping entries and is more efficient for large datasets.

## Running the migration script

If you have existing data from v5, you need to run the migration script to move namespace prefixes from keys into the new `namespace` column. The script ships in the npm package at `scripts/migrate-v6.ts`. Run it from your project root with `tsx`. Node.js refuses to strip TypeScript types from files under `node_modules`, so running the script with plain `node` from there fails with `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`.

Preview the changes first with `--dry-run`. Dry-run mode only reads schema metadata and previews affected rows; it does not modify the schema or data:

```shell
npx tsx node_modules/@keyv/postgres/scripts/migrate-v6.ts --uri postgresql://user:pass@localhost:5432/dbname --dry-run
```

Run the migration:

```shell
npx tsx node_modules/@keyv/postgres/scripts/migrate-v6.ts --uri postgresql://user:pass@localhost:5432/dbname
```

You can also specify a custom table, schema, and column lengths:

```shell
npx tsx node_modules/@keyv/postgres/scripts/migrate-v6.ts --uri postgresql://user:pass@localhost:5432/dbname --table cache --schema keyv
npx tsx node_modules/@keyv/postgres/scripts/migrate-v6.ts --uri postgresql://user:pass@localhost:5432/dbname --keyLength 512 --namespaceLength 512
```

From a clone of this repo you can run `node scripts/migrate-v6.ts` in `storage/postgres` with the same flags.

The data rewrite runs inside a transaction and will roll back automatically if it fails.

**Important notes:**
- Dry-run does not add columns, drop the legacy primary key, or rewrite rows.
- The script drops the legacy single-column primary key on `key` **before** rewriting rows. That is required so two namespaces can share the same unprefixed key (for example `ns1:foo` and `ns2:foo` both become `key=foo` with different `namespace` values).
- After the data rewrite it creates the unique `(key, COALESCE(namespace, ''))` index and the partial `expires` index, matching what the adapter creates on connect.
- The script only migrates rows where `namespace IS NULL` (or all colon-prefixed keys if the column does not exist yet). Rows that already have a namespace value (e.g. from a partial earlier migration) are skipped.
- Keys are split on the first colon — the part before becomes the namespace, the rest becomes the key. Namespaces containing colons are not supported.
- Keyv v5 used `keyv` as the namespace when none was set, so rows written that way migrate into namespace `keyv`. Pass `namespace: 'keyv'` to Keyv afterwards to keep reading them. See the [v5 to v6 migration guide](https://keyv.org/docs/migration/v5-to-v6/#the-default-keyv-namespace-was-removed).
- The `expires` column is populated from legacy JSON envelopes (`{"value":...,"expires":...}`). Non-JSON values (compressed, encrypted, custom serializers) are left with `expires` NULL; new writes from Keyv v6 store expiry in the column directly.

# Constructor Options

`KeyvPostgres` accepts a connection URI string or an options object. The options object accepts the following properties along with any [`PoolConfig`](https://node-postgres.com/apis/pool) properties from the `pg` library (e.g. `max`, `idleTimeoutMillis`, `connectionTimeoutMillis`):

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `uri` | `string` | `'postgresql://localhost:5432'` | PostgreSQL connection URI |
| `table` | `string` | `'keyv'` | Table name for key-value storage |
| `keyLength` | `number` | `255` | Maximum key column length (VARCHAR length) |
| `namespaceLength` | `number` | `255` | Maximum namespace column length (VARCHAR length) |
| `schema` | `string` | `'public'` | PostgreSQL schema name (created automatically if it doesn't exist) |
| `ssl` | `boolean \| ConnectionOptions` | `undefined` | SSL/TLS configuration passed to the `pg` driver (`true`/`false` or a Node.js `tls.ConnectionOptions` object) |
| `iterationLimit` | `number` | `10` | Number of rows fetched per batch during iteration |
| `useUnloggedTable` | `boolean` | `false` | Use a PostgreSQL UNLOGGED table for better write performance |
| `clearExpiredInterval` | `number` | `0` | Interval in milliseconds to automatically clear expired entries (0 = disabled) |

# Properties

All configuration options are exposed as properties with getters and setters on the `KeyvPostgres` instance. `namespace`, `iterationLimit`, and `clearExpiredInterval` take effect immediately. `uri` and `ssl` are applied when the connection pool is created (constructor); changing them later does not reconnect. `table`, `schema`, `keyLength`, `namespaceLength`, and `useUnloggedTable` are used to create/migrate the table at construction — changing `table`/`schema` afterward retargets subsequent queries but does not create the new table.

## capabilities

Read-only capability descriptor from Keyv core. Declares the v6 absolute-`expires` storage contract (`expires: true`) so Keyv does not wrap the adapter in a relative-TTL bridge.

- Type: `KeyvStorageCapability` (from `keyv`)
- Default: computed from the instance (`compatible`, `store: 'keyvStorage'`, method map, `expires: true`)

```js
const store = new KeyvPostgres({ uri: 'postgresql://user:pass@localhost:5432/dbname' });
console.log(store.capabilities.expires); // true
```

## uri

Get or set the PostgreSQL connection URI. The URI is used when the connection pool is created, so changing it afterwards does not reconnect; `disconnect()` still releases the pool the adapter connected with.

- Type: `string`
- Default: `'postgresql://localhost:5432'`

```js
const store = new KeyvPostgres({ uri: 'postgresql://user:pass@localhost:5432/dbname' });
console.log(store.uri); // 'postgresql://user:pass@localhost:5432/dbname'
```

## table

Get or set the table name used for storage.

- Type: `string`
- Default: `'keyv'`

```js
const store = new KeyvPostgres({ uri: 'postgresql://user:pass@localhost:5432/dbname' });
console.log(store.table); // 'keyv'
store.table = 'cache';
```

## keyLength

Get or set the maximum key length (VARCHAR length) for the key column.

- Type: `number`
- Default: `255`

```js
const store = new KeyvPostgres({ uri: 'postgresql://user:pass@localhost:5432/dbname', keyLength: 512 });
console.log(store.keyLength); // 512
```

## namespaceLength

Get or set the maximum namespace length (VARCHAR length) for the namespace column.

- Type: `number`
- Default: `255`

```js
const store = new KeyvPostgres({ uri: 'postgresql://user:pass@localhost:5432/dbname', namespaceLength: 512 });
console.log(store.namespaceLength); // 512
```

## schema

Get or set the PostgreSQL schema name. Non-public schemas are created automatically if they don't exist.

- Type: `string`
- Default: `'public'`

```js
const store = new KeyvPostgres({ uri: 'postgresql://user:pass@localhost:5432/dbname', schema: 'keyv' });
console.log(store.schema); // 'keyv'
```

## ssl

Get or set the SSL configuration for the PostgreSQL connection. Passed directly to the `pg` driver.

- Type: `boolean | ConnectionOptions | undefined`
- Default: `undefined`

```js
const store = new KeyvPostgres({
  uri: 'postgresql://user:pass@localhost:5432/dbname',
  ssl: { rejectUnauthorized: false },
});
console.log(store.ssl); // { rejectUnauthorized: false }
```

## iterationLimit

Get or set the number of rows to fetch per iteration batch.

- Type: `number`
- Default: `10`

```js
const store = new KeyvPostgres({ uri: 'postgresql://user:pass@localhost:5432/dbname', iterationLimit: 50 });
console.log(store.iterationLimit); // 50
```

## useUnloggedTable

Get or set whether to use a PostgreSQL unlogged table for better write performance. Unlogged tables are faster but data is lost on crash.

- Type: `boolean`
- Default: `false`

```js
const store = new KeyvPostgres({ uri: 'postgresql://user:pass@localhost:5432/dbname', useUnloggedTable: true });
console.log(store.useUnloggedTable); // true
```

## clearExpiredInterval

Get or set the interval in milliseconds between automatic expired-entry cleanup runs. When set to a value greater than 0, the adapter will automatically call `clearExpired()` at the specified interval. The timer uses `unref()` so it won't keep the Node.js process alive. Setting to 0 disables the automatic cleanup. An interval longer than about 24.8 days (2,147,483,647 ms, the longest delay Node.js timers accept) runs cleanup at that limit.

- Type: `number`
- Default: `0` (disabled)

```js
// Clean up expired entries every 60 seconds
const store = new KeyvPostgres({ uri: 'postgresql://user:pass@localhost:5432/dbname', clearExpiredInterval: 60_000 });
console.log(store.clearExpiredInterval); // 60000

// Disable it later
store.clearExpiredInterval = 0;
```

## namespace

Get or set the namespace for the adapter. Used for key prefixing and scoping operations like `clear()`. An empty string is the same as no namespace: the adapter uses the default namespace.

- Type: `string | undefined`
- Default: `undefined`

```js
const store = new KeyvPostgres({ uri: 'postgresql://user:pass@localhost:5432/dbname' });
store.namespace = 'my-namespace';
console.log(store.namespace); // 'my-namespace'
```

# Methods

## .get(key)

Get a value by key. Returns `undefined` if the key does not exist or has expired. A SQL `NULL` value is normalized to `undefined` (the adapter never returns `null`).

- `key` *(string)* - The key to retrieve.
- Returns: `Promise<Value | undefined>`

```js
const value = await store.get('foo'); // 'bar'
```

## .getMany(keys)

Get multiple values at once. Returns an array of values in the same order as the keys, with `undefined` for missing, expired, or SQL `NULL` entries (never `null`).

- `keys` *(string[])* - The keys to retrieve.
- Returns: `Promise<Array<Value | undefined>>`

```js
const values = await store.getMany(['foo', 'baz']); // ['bar', 'qux']
```

## .set(key, value, expires?)

Set a key-value pair. Returns `true` on success, `false` on failure (an `error` event is also emitted).

- `key` *(string)* - The key to set.
- `value` *(any)* - The value to store.
- `expires` *(number, optional)* - Absolute expiry as Unix milliseconds since epoch. `undefined` means no expiry. A value `<= Date.now()` is already expired.
- Returns: `Promise<boolean>`

When you call `keyv.set(key, value, ttl)` on a Keyv instance, core converts the relative TTL into this absolute `expires` timestamp before it reaches the adapter. Do not pass a relative TTL to `KeyvPostgres#set` directly.

```js
await store.set('foo', 'bar');
await store.set('foo', 'bar', Date.now() + 5000); // expires in 5 seconds
```

## .setMany(entries)

Set multiple key-value pairs at once using a single atomic PostgreSQL `INSERT ... UNNEST ... ON CONFLICT` statement. Each entry is a `KeyvStorageEntry<Value>` object (`{ key: string, value: Value, expires?: number }`), where `expires` is an absolute Unix-ms timestamp and `Value` is inferred from the entries provided. Returns a `boolean[]` indicating whether each entry was set successfully. Since the SQL statement is atomic, all entries either succeed (`true`) or all fail (`false`) together. On failure, an `error` event is emitted. An empty input returns `[]`. When a key is in more than one entry, the adapter writes the last entry for that key.

- `entries` *(KeyvStorageEntry[])* - The entries to upsert.
- Returns: `Promise<boolean[]>`

```js
const results = await store.setMany([
  { key: 'foo', value: 'bar' },
  { key: 'baz', value: 'qux', expires: Date.now() + 5000 },
]); // [true, true]
```

## .delete(key)

Delete a key. Returns `true` if the key existed, `false` otherwise. An expired entry is deleted too, but returns `false`.

- `key` *(string)* - The key to delete.
- Returns: `Promise<boolean>`

```js
const deleted = await store.delete('foo'); // true
```

## .deleteMany(keys)

Delete multiple keys at once. Returns a `boolean[]` indicating whether each key existed. Expired entries are deleted too, but return `false`.

- `keys` *(string[])* - The keys to delete.
- Returns: `Promise<boolean[]>`

```js
const results = await store.deleteMany(['foo', 'baz']); // [true, true]
```

## .has(key)

Check if a key exists. Expired entries are deleted on check and reported as missing.

- `key` *(string)* - The key to check.
- Returns: `Promise<boolean>`

```js
const exists = await store.has('foo'); // true
```

## .hasMany(keys)

Check if multiple keys exist. Returns an array of booleans in the same order as the input keys. Expired entries are deleted on check and reported as missing.

- `keys` *(string[])* - The keys to check.
- Returns: `Promise<boolean[]>`

```js
await store.set('foo', 'bar');
await store.set('baz', 'qux');

const results = await store.hasMany(['foo', 'baz', 'unknown']); // [true, true, false]
```

## .clear()

Clear all keys in the current namespace. If no namespace is set, or the namespace is an empty string, only keys in the default namespace are removed. The default namespace holds the rows that have SQL `NULL` or an empty string in the `namespace` column.

- Returns: `Promise<void>`

```js
await store.clear();
```

## .clearExpired()

Utility helper method to delete all expired entries from the store. This removes any rows where the `expires` column is set and the timestamp is in the past. This is useful for periodic cleanup of expired data.

- Returns: `Promise<void>`

```js
await store.clearExpired();
```

## .iterator()

Iterate over all key-value pairs. The iterator uses the namespace configured on the instance. Uses cursor-based pagination controlled by the `iterationLimit` property. SQL `NULL` values are yielded as `undefined` (never `null`). Expired rows are skipped.

- Returns: `AsyncGenerator<[string, string | undefined]>`

```js
const iterator = store.iterator();
for await (const [key, value] of iterator) {
  console.log(key, value);
}
```

## .disconnect()

Disconnect from the PostgreSQL database and release this instance's connection-pool reference. The shared `pg.Pool` is closed when the last adapter using it disconnects. Also stops the automatic expired-entry cleanup interval if running.

The reference released is the one taken when the adapter connected, even if `uri` or `ssl` changed since. It is released only once, so calling `disconnect()` again has no further effect.

- Returns: `Promise<void>`

```js
await store.disconnect();
```

# Events and Hooks

`KeyvPostgres` extends [Hookified](https://hookified.org) with `throwOnEmptyListeners: false`, so emitting `error` with no listeners does not throw.

**Events** (`on`, `once`, `emit`):

- `error` — connection failures (constructor init) and query failures (`set` / `setMany`). Listen on the **adapter**, not only on the wrapping `Keyv` instance.
- `error` — also an idle connection of the pool that fails, for example when the server closes it during a restart or a failover. `pg` removes that connection from the pool, and the next operation opens a new one. Adapters that share a pool each emit the error.

```js
const store = new KeyvPostgres('postgresql://user:pass@localhost:5432/dbname');
store.on('error', (error) => {
  console.error(error);
});
```

**Hooks** (`onHook`, `hook`): available for custom middleware. The adapter does not call `hook()` on `get`/`set`/`delete` — those hooks belong to Keyv core. Register a hook and invoke it yourself when you need adapter-level middleware:

```js
store.onHook('audit', (action, key) => {
  console.log(action, key);
});
await store.hook('audit', 'set', 'foo');
```

# Using an Unlogged Table for Performance

By default, the adapter creates a logged table. If you want to use an unlogged table for performance, you can pass the `useUnloggedTable` option to the constructor.

```js
const keyvPostgres = new KeyvPostgres({ uri: 'postgresql://user:pass@localhost:5432/dbname', useUnloggedTable: true });
const keyv = new Keyv({ store: keyvPostgres });
```

From the [PostgreSQL documentation](https://www.postgresql.org/docs/current/sql-createtable.html#SQL-CREATETABLE-UNLOGGED):

If specified, the table is created as an unlogged table. Data written to unlogged tables is not written to the write-ahead log (see Chapter 28), which makes them considerably faster than ordinary tables. However, they are not crash-safe: an unlogged table is automatically truncated after a crash or unclean shutdown. The contents of an unlogged table are also not replicated to standby servers. Any indexes created on an unlogged table are automatically unlogged as well.

If this is specified, any sequences created together with the unlogged table (for identity or serial columns) are also created as unlogged.

# Connection Pooling

The adapter automatically uses the default settings on the `pg` package for connection pooling. You can override these settings by passing the options to the constructor such as setting the `max` pool size.

```js
const keyv = new Keyv({ store: new KeyvPostgres({ uri: 'postgresql://user:pass@localhost:5432/dbname', max: 20 }) });
```

Adapters that share the same URI and pool options reuse a single `pg.Pool`. `disconnect()` releases this instance's reference; the underlying pool is closed only when the last adapter using it disconnects.

# SSL/TLS Connections

You can configure SSL/TLS connections by passing the `ssl` option. This is passed directly to the underlying `pg` driver.

```js
const keyvPostgres = new KeyvPostgres({
  uri: 'postgresql://user:pass@localhost:5432/dbname',
  ssl: {
    rejectUnauthorized: false,
  },
});
const keyv = new Keyv({ store: keyvPostgres });
```

For more details on SSL configuration, see the [node-postgres SSL documentation](https://node-postgres.com/features/ssl).

# Amazon RDS for PostgreSQL

`@keyv/postgres` connects to Amazon RDS for PostgreSQL with the same `uri` and `ssl` options it uses for any PostgreSQL server. The adapter passes `uri` to `pg` as its `connectionString` and passes `ssl` to `pg` unchanged, so the TLS settings below are standard `pg` settings. `createKeyv` accepts the same options.

## Connection URI

The endpoint and port are on the **Connectivity & security** tab of the DB instance in the RDS console. Put them in a regular PostgreSQL URI along with the database user, password, and database name:

```js
const uri = 'postgresql://user:pass@mydb.123456789012.us-east-1.rds.amazonaws.com:5432/dbname';
```

If the user name or password contains reserved URI characters such as `@`, `:`, `/`, or `#`, encode it first:

```js
const password = encodeURIComponent(process.env.RDS_PASSWORD);
const uri = `postgresql://keyv:${password}@mydb.123456789012.us-east-1.rds.amazonaws.com:5432/dbname`;
```

RDS for PostgreSQL 15 and later reject connections that don't use SSL, because the `rds.force_ssl` parameter defaults to `1`. On earlier versions it defaults to `0`. Encrypt and verify the connection in production either way.

## Verifying the server certificate with the RDS CA bundle

RDS signs its server certificates with Amazon RDS certificate authorities, and Node.js does not trust those by default. Download the CA bundle from [Using SSL/TLS to encrypt a connection to a DB instance](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.SSL.html). `global-bundle.pem` covers every commercial AWS Region, and each Region also has its own bundle. Pass the bundle as `ssl.ca`:

```js
import fs from 'node:fs';
import Keyv from 'keyv';
import KeyvPostgres from '@keyv/postgres';

const keyvPostgres = new KeyvPostgres({
  uri: 'postgresql://user:pass@mydb.123456789012.us-east-1.rds.amazonaws.com:5432/dbname',
  ssl: {
    ca: fs.readFileSync('/path/to/global-bundle.pem').toString(),
  },
});
const keyv = new Keyv({ store: keyvPostgres });
```

`rejectUnauthorized` defaults to `true`, so Node.js checks that the certificate was signed by an RDS CA and that it was issued for the hostname in `uri`. Connect with the RDS endpoint hostname. An IP address or your own DNS alias fails the hostname check.

Don't use these settings for RDS in production:

- `ssl: true` encrypts the connection but checks the certificate only against Node.js's built-in CAs. Verification fails because the RDS CAs aren't among them.
- `ssl: { rejectUnauthorized: false }` connects, but accepts any certificate, so it does not protect against an attacker in the middle. The [SSL/TLS Connections](#ssltls-connections) sample uses it, and it is only suitable for local or test servers.

## Configuring TLS in the URI

`pg` also reads SSL settings from query parameters on the URI, so you can configure TLS there instead of with the `ssl` option:

```js
const keyvPostgres = new KeyvPostgres(
  'postgresql://user:pass@mydb.123456789012.us-east-1.rds.amazonaws.com:5432/dbname?sslmode=verify-full&sslrootcert=/path/to/global-bundle.pem',
);
```

- Use `sslmode=verify-full`, which verifies both the CA and the hostname. `pg` 8 treats `prefer`, `require`, and `verify-ca` as `verify-full` and logs a security warning. As a result, `sslmode=require` without `sslrootcert` fails against RDS for the same reason `ssl: true` does.
- `sslrootcert` is a file path, and `pg` reads the bundle from that file.
- When the URI has SSL parameters, `pg` builds its SSL settings from the URI and ignores the `ssl` option. Configure TLS in one place, either on the URI or with `ssl`.

# Supabase

`@keyv/postgres` connects to a Supabase project's Postgres database with the same `uri` and `ssl` options it uses for any PostgreSQL server. The adapter passes `uri` to `pg` as its `connectionString`, passes `ssl` to `pg` unchanged, and passes options it doesn't recognize, such as `max`, to `pg.Pool`. `createKeyv` accepts the same options. Supabase's [Connect to your database](https://supabase.com/docs/guides/database/connecting-to-postgres) guide is the reference for the provider details below.

## Connection string

Open your project in the Supabase Dashboard and click **Connect** at the top of the page. Choose a connection method, copy its string, and replace `[YOUR-PASSWORD]` with your database password. Supabase offers these Postgres connection strings:

| Method | Host and port | Username | Network |
| --- | --- | --- | --- |
| Direct connection | `db.<project-ref>.supabase.co:5432` | `postgres` | IPv6, or IPv4 with the IPv4 add-on |
| Shared pooler (Supavisor), session mode | `<pooler-host>:5432` | `postgres.<project-ref>` | IPv4 |
| Shared pooler (Supavisor), transaction mode | `<pooler-host>:6543` | `postgres.<project-ref>` | IPv4 |
| Dedicated pooler (paid plans), transaction mode | `db.<project-ref>.supabase.co:6543` | `postgres` | IPv6, or IPv4 with the IPv4 add-on |

Copy the host, port, and username from the dialog instead of typing them. The shared pooler host includes a cluster index (`aws-0`, `aws-1`, and so on), so it can't be worked out from the region. Shared pooler usernames are `postgres.<project-ref>`. The direct connection and the dedicated pooler use `postgres`.

The IPv4 add-on is not dual-stack. It replaces the IPv6 address on `db.<project-ref>.supabase.co` with an IPv4 address, for both the direct connection and the dedicated pooler.

Keep the connection string in an environment variable. If the password contains reserved URI characters such as `@`, `:`, `/`, `#`, `?`, or `&`, percent-encode it first:

```js
import Keyv from 'keyv';
import KeyvPostgres from '@keyv/postgres';

const password = encodeURIComponent(process.env.SUPABASE_DB_PASSWORD);
const uri = `postgresql://${process.env.SUPABASE_DB_USER}:${password}@${process.env.SUPABASE_DB_HOST}:${process.env.SUPABASE_DB_PORT ?? 5432}/postgres`;

const keyv = new Keyv({ store: new KeyvPostgres({ uri, schema: 'keyv' }) });
keyv.on('error', (error) => console.error('Supabase error', error));
```

This connects without TLS settings. Add them as shown in [Verifying the server certificate](#verifying-the-server-certificate) before you use it in production.

## Direct connection or Supavisor pooler

Pick the connection method based on where your application runs, as Supabase recommends:

- **A long-running server that can reach the direct host:** use the direct connection. There is no pooler between you and Postgres, and the adapter's own `pg.Pool` keeps connections open and reuses them. Without the IPv4 add-on, that host is IPv6-only. With the add-on it is IPv4-only.
- **A long-running server on an IPv4-only network, and no IPv4 add-on:** use the shared pooler in session mode. The direct host is IPv6-only, so the connection fails.
- **Serverless functions or many short-lived instances:** use transaction mode, and set a small `max` so each instance holds few connections. Supabase suggests `max: 1` for serverless functions, with the client created once at module scope rather than per request.

Session mode gives each client connection its own Postgres connection for as long as it stays open, so it behaves like the direct connection. Transaction mode returns the Postgres connection to Supavisor's pool after every transaction. Supabase lists what that breaks in [Transaction mode limitations](https://supabase.com/docs/guides/database/connecting-to-postgres#transaction-mode-limitations): prepared statements, session state such as `SET`, session-level advisory locks, `LISTEN`/`NOTIFY` and temporary tables, `WITH HOLD` cursors, and query pipelining.

`@keyv/postgres` works with transaction mode as it is:

- **No prepared statements.** For node-postgres, Supabase's [Disabling prepared statements](https://supabase.com/docs/guides/troubleshooting/disabling-prepared-statements-qL8lEL) says to leave out the query `name`, because only named queries create prepared statements. The adapter runs every statement with `pool.query(text, values)` and never sets `name`.
- **No session state.** The adapter doesn't use `SET`, `LISTEN`, advisory locks, temporary tables, cursors, or `BEGIN`/`COMMIT`. Each statement runs as its own transaction. `setMany` is a single `INSERT ... SELECT FROM UNNEST(...)` statement, so it stays atomic.
- **No pipelined statements.** Each call is `pool.query(text, values)`: the pool checks out a client, sends that one statement, and releases the client when it finishes. `pg` 8 pipelines only when several queries are already in flight on one client, which is what `pipeline: true` enables. `pool.query()` never queues a second query on that client, so the option does not change these calls, and transaction mode's pipelining limit does not apply to them. The adapter forwards `pipeline` to `pg.Pool` along with other pool options such as `max`.

Each adapter that shares a `uri` and pool options uses one `pg.Pool`, as described in [Connection Pooling](#connection-pooling). On a serverless platform, pass `max` with the other options:

```js
const keyv = new Keyv({
  store: new KeyvPostgres({
    uri: process.env.SUPABASE_DB_URL,
    schema: 'keyv',
    max: 1,
  }),
});
```

Here `SUPABASE_DB_URL` holds the transaction mode string from the **Connect** dialog, with the password filled in and percent-encoded.

## Verifying the server certificate

Supabase doesn't reject connections without SSL unless you turn on **Enforce SSL on incoming connections** in the **SSL Configuration** section of the database settings. See [Postgres SSL Enforcement](https://supabase.com/docs/guides/platform/ssl-enforcement). Changing that setting restarts the database. Whether or not you turn it on, configure TLS on the client.

Supabase signs its database certificates with its own certificate authority, which Node.js does not trust by default. Download the CA certificate from the same **SSL Configuration** section and pass it as `ssl.ca`:

```js
import fs from 'node:fs';
import Keyv from 'keyv';
import KeyvPostgres from '@keyv/postgres';

const keyv = new Keyv({
  store: new KeyvPostgres({
    uri: process.env.SUPABASE_DB_URL,
    schema: 'keyv',
    ssl: {
      ca: fs.readFileSync(process.env.SUPABASE_CA_CERT_PATH).toString(),
    },
  }),
});
```

`rejectUnauthorized` defaults to `true`, so Node.js checks that the certificate was signed by the Supabase CA and was issued for the host in `uri`. The dashboard's SSL Configuration section offers one CA certificate, `prod-ca-2021.crt`. Use that file for the direct connection and for either pooler, and connect to the host from the **Connect** dialog, not an IP address.

Don't use these settings for Supabase in production:

- `ssl: true` checks the certificate only against Node.js's built-in CAs. Verification fails because the Supabase CA isn't among them.
- `ssl: { rejectUnauthorized: false }` connects, but accepts any certificate, so it does not protect against an attacker in the middle.

### `sslmode` on the connection string

Supabase's docs recommend `sslmode=require`, which in `libpq` encrypts the connection without verifying the server. `pg` 8 reads it differently: it treats `prefer`, `require`, and `verify-ca` as `verify-full`, logs a security warning, and verifies the certificate against Node.js's built-in CAs. So `?sslmode=require` on its own fails against Supabase, the same way `ssl: true` does. To verify against the Supabase CA in the URI, add `sslrootcert`, which is a file path that `pg` reads:

```js
const rootCert = encodeURIComponent(process.env.SUPABASE_CA_CERT_PATH);
const keyvPostgres = new KeyvPostgres(
  `${process.env.SUPABASE_DB_URL}?sslmode=verify-full&sslrootcert=${rootCert}`,
);
```

The strings in the **Connect** dialog have no query string, so `?` starts these parameters. If `SUPABASE_DB_URL` already has one, join with `&` instead. `pg` percent-decodes `sslrootcert` and reads that path. When the URI has SSL parameters, `pg` builds its SSL settings from the URI and ignores the `ssl` option, so configure TLS in one place. See [Configuring TLS in the URI](#configuring-tls-in-the-uri).

## Choosing `schema` and `table`

The adapter creates its schema and table when it connects, with `CREATE SCHEMA IF NOT EXISTS` and `CREATE TABLE IF NOT EXISTS`. It then adds missing columns and creates its indexes, so the database user needs permission to create them. The `postgres` user from the **Connect** dialog has it.

Set `schema` to something other than `public`, such as `keyv`. Supabase's Data API serves tables in the `public` schema over REST, and on existing projects new tables in `public` get privileges for the `anon` and `authenticated` roles by default. Tables created outside the Dashboard don't have Row Level Security turned on. Together, that can make a `public.keyv` table readable and writable by anyone with your project's publishable (anon) key. A schema that you haven't added to the Data API's exposed schemas isn't served at all. See [Securing your API](https://supabase.com/docs/guides/api/securing-your-api).

`table` defaults to `keyv`. Change it if your schema already has a table with that name. The adapter quotes both identifiers, so mixed case and other characters are kept as you write them.

## Expired entries and `clearExpiredInterval`

Keyv stores each entry's absolute expiry time in the `expires` column. Postgres has no TTL, so an expired row stays until something deletes it. The adapter deletes an expired row when `get`, `getMany`, `has`, or `hasMany` reads it. To delete expired rows that are never read again, call `clearExpired()` yourself, or set `clearExpiredInterval` to run it on a timer:

```js
const keyv = new Keyv({
  store: new KeyvPostgres({
    uri: process.env.SUPABASE_DB_URL,
    schema: 'keyv',
    clearExpiredInterval: 60 * 60 * 1000, // one hour
  }),
});
```

Each run is one `DELETE` statement, which can use the adapter's partial index on `expires`. Every process with this option set runs its own timer, so with many instances, set it on one of them or use a longer interval. The timer is unreffed, so it doesn't keep a process alive, and it doesn't fire while a serverless function is frozen between invocations.

## `useUnloggedTable` on a managed host

Leave `useUnloggedTable` off on Supabase unless losing every entry at once is acceptable. Postgres doesn't write unlogged tables to the write-ahead log, which makes writes faster, but:

- Postgres empties an unlogged table after a crash or unclean shutdown. On a managed host you don't control when the server restarts or fails over.
- Standbys and read replicas, which are built from the write-ahead log, have the table but not its rows. Neither does a point-in-time restore.

The option only applies when the adapter creates the table. Setting it on an existing table changes nothing, and turning it off later leaves the table unlogged. See [Using an Unlogged Table for Performance](#using-an-unlogged-table-for-performance).

# Prisma Postgres

`@keyv/postgres` connects to a [Prisma Postgres](https://www.prisma.io/postgres) database with the same `uri` and `ssl` options that it uses for any PostgreSQL server. The adapter passes `uri` to `pg` as its `connectionString` and passes `ssl` to `pg` unchanged. It passes options that it does not know, such as `max`, to `pg.Pool`. `createKeyv` accepts the same options. The Prisma guide [Connecting to your database](https://www.prisma.io/docs/postgres/database/connecting-to-your-database) is the reference for the provider details below.

## Connection strings

Each Prisma Postgres database has a direct connection string and a pooled connection string. The user, password, port, and database name are the same in the two strings. Only the host is different:

| Method | Host and port | What it connects to |
| --- | --- | --- |
| Direct connection | `db.prisma.io:5432` | The Postgres server |
| Pooled connection | `pooled.db.prisma.io:5432` | PgBouncer in transaction mode |

The Prisma guide shows how to get the two strings from the Prisma Console. If you do not have an account, this command creates a temporary database and prints its direct connection string:

```shell
npx create-db@latest
```

To get the pooled connection string from a direct connection string, change the host to `pooled.db.prisma.io`.

Keep the connection string in an environment variable:

```js
import Keyv from 'keyv';
import KeyvPostgres from '@keyv/postgres';

const keyv = new Keyv({ store: new KeyvPostgres({ uri: process.env.DATABASE_URL, schema: 'keyv' }) });
keyv.on('error', (error) => console.error('Prisma Postgres error', error));
```

## Direct host or pooled host

The adapter works with the two hosts. Select the host from where your application runs:

- **One server process that stays in operation:** use the direct host or the pooled host. The `pg.Pool` of the adapter keeps a small number of connections open and uses them again.
- **Serverless functions or many short-lived instances:** use the pooled host, and set a small `max`. Each instance has its own `pg.Pool`, and the direct host accepts only a small number of connections.

When too many clients connect to the direct host, Postgres refuses the new connections. The operations fail with errors such as `too many connections for role "prisma_migration"` and `remaining connection slots are reserved for roles with the SUPERUSER attribute`. Prisma gives the limits for each plan in [Connection pooling](https://www.prisma.io/docs/postgres/database/connection-pooling#connection-limits).

The pooled host gives a Postgres connection to a client for one transaction only. The same Prisma page says that `SET` commands, prepared statements, advisory locks, and temporary tables do not stay after a transaction. It also says that `LISTEN`/`NOTIFY` needs the direct host, and that the pooled host stops a query after 10 minutes.

`@keyv/postgres` works with the pooled host as it is:

- **No prepared statements.** The adapter sends each statement with `pool.query(text, values)` and does not set a query `name`.
- **No session state.** The adapter does not use `SET`, `LISTEN`, advisory locks, temporary tables, cursors, or `BEGIN`/`COMMIT`. Each statement is its own transaction. `setMany` is one `INSERT ... SELECT FROM UNNEST(...)` statement, so it stays atomic.
- **Setup statements.** The adapter creates its schema, table, and indexes through the pooled host. A direct connection for setup is not necessary.

On a serverless platform, pass `max` with the other options:

```js
const keyv = new Keyv({
  store: new KeyvPostgres({
    uri: process.env.DATABASE_URL,
    schema: 'keyv',
    max: 1,
  }),
});
```

Here `DATABASE_URL` contains the pooled connection string. Create the client one time at module scope, not for each request.

## TLS settings

Prisma Postgres accepts only TLS connections. The connection strings from Prisma end with `?sslmode=require`. If you remove that parameter and do not set `ssl`, the connection fails with `read ECONNRESET`. `?sslmode=disable` fails with the same error.

A public certificate authority signs the server certificate, and Node.js trusts that authority by default. You do not need a CA file or the `ssl.ca` option. These settings connect and make sure that the certificate is correct for the host in `uri`:

- **`?sslmode=verify-full` on the URI.** `pg` makes sure that the CA and the hostname are correct. Use this setting.
- **`?sslmode=require` on the URI.** `pg` 8 uses `require` as `verify-full`, so the result is the same. `pg` also logs a security warning.
- **`ssl: true` with a URI that has no `sslmode`.** The result is the same as `verify-full`.

To remove the warning, change `sslmode` to `verify-full`:

```js
const url = new URL(process.env.DATABASE_URL);
url.searchParams.set('sslmode', 'verify-full');

const keyvPostgres = new KeyvPostgres({ uri: url.toString(), schema: 'keyv' });
```

Do not use `ssl: { rejectUnauthorized: false }`. It connects, but it accepts any certificate. When the URI has SSL parameters, `pg` makes its SSL settings from the URI and ignores the `ssl` option. Thus, configure TLS in one place. See [Configuring TLS in the URI](#configuring-tls-in-the-uri).

## Schema and table

When the adapter connects, it creates its schema and table with `CREATE SCHEMA IF NOT EXISTS` and `CREATE TABLE IF NOT EXISTS`. It then adds columns that are not there and creates its indexes. The user in the Prisma Postgres connection string has permission to do this.

Set `schema` to a name other than `public`, such as `keyv`. A separate schema keeps the Keyv table apart from the tables of your application. `table` defaults to `keyv`.

## Expired entries

The adapter deletes an expired row when `get`, `getMany`, `has`, or `hasMany` reads it. To delete expired rows that no client reads again, call `clearExpired()` or set `clearExpiredInterval`:

```js
const keyv = new Keyv({
  store: new KeyvPostgres({
    uri: process.env.DATABASE_URL,
    schema: 'keyv',
    clearExpiredInterval: 60 * 60 * 1000, // one hour
  }),
});
```

Each run is one `DELETE` statement, so it works on the direct host and on the pooled host. Each process that has this option runs its own timer. See [Expired entries and `clearExpiredInterval`](#expired-entries-and-clearexpiredinterval) for more data.

## Unlogged tables

Prisma Postgres creates an unlogged table when you set `useUnloggedTable: true`. Do not set this option unless you can lose all entries at the same time. Postgres empties an unlogged table after a crash or an unclean shutdown, and on a managed host you do not control when the server starts again. See [`useUnloggedTable` on a managed host](#useunloggedtable-on-a-managed-host).

# Google Cloud SQL for PostgreSQL

`@keyv/postgres` connects to [Cloud SQL for PostgreSQL](https://cloud.google.com/sql/docs/postgres) with the same `pg` pool that it uses for any PostgreSQL server. The adapter passes `uri` to `pg` as its `connectionString` and passes `ssl` to `pg` unchanged. It passes options that it does not know, such as `max` and `stream`, to `pg.Pool`. `createKeyv` accepts the same options. Google's [Connect to Cloud SQL for PostgreSQL](https://cloud.google.com/sql/docs/postgres/connect-overview) guide is the reference for the provider details below.

## Connection paths

You can connect in three ways:

| Method | How `pg` connects | Encryption | Database login |
| --- | --- | --- | --- |
| Cloud SQL Node.js Connector | Through a `stream` function in the pool options | The Connector | Password or automatic IAM |
| Cloud SQL Auth Proxy | To a local TCP port or Unix socket | The proxy | Password or automatic IAM |
| Direct connection | To the IP address of the instance | The `ssl` option | Password |

Each method can use the public IP address or the private IP address of the instance:

- **Public IP.** The Connector and the Auth Proxy use IAM to authorize the connection. You do not add your client to the authorized networks of the instance. A direct connection must come from an address in the authorized networks. Encrypt it as [SSL for direct connections](#ssl-for-direct-connections) shows.
- **Private IP.** The application must be in the VPC network of the instance. On Cloud Run, send traffic to the VPC network with Direct VPC egress or a Serverless VPC Access connector. On GKE, use a VPC-native cluster in the same VPC network. Set `ipType: 'PRIVATE'` on the Connector, or start the Auth Proxy with `--private-ip`.

Google recommends the Connector or the Auth Proxy for public IP and for private IP, because they encrypt the connection and use IAM for authorization.

## The user, password, and database go in `uri`

`pg` applies the values from `uri` over the other pool options. Thus the `user`, `password`, `database`, `host`, and `port` options have no effect, because the values from `uri` replace them. This is also true for the default `uri`, `postgresql://localhost:5432`: without a `uri`, `pg` logs in as the `PGUSER` environment variable or the operating system user.

Put the user, password, and database name in `uri`. Percent-encode the user and the password:

```js
const user = encodeURIComponent(process.env.DB_USER);
const password = encodeURIComponent(process.env.DB_PASS);
const uri = `postgresql://${user}:${password}@localhost/${process.env.DB_NAME}`;
```

## Cloud SQL Node.js Connector

The [Cloud SQL Node.js Connector](https://github.com/GoogleCloudPlatform/cloud-sql-nodejs-connector) gets a short-lived client certificate from the Cloud SQL Admin API and opens a TLS 1.3 connection to the instance. You do not configure authorized networks or SSL. Install it with the adapter:

```shell
npm install --save keyv @keyv/postgres @google-cloud/cloud-sql-connector
```

Give the result of `connector.getOptions()` to `KeyvPostgres`:

```js
import { Connector } from '@google-cloud/cloud-sql-connector';
import Keyv from 'keyv';
import KeyvPostgres from '@keyv/postgres';

const connector = new Connector();
const clientOpts = await connector.getOptions({
  instanceConnectionName: process.env.INSTANCE_CONNECTION_NAME, // 'my-project:us-central1:my-instance'
  ipType: 'PUBLIC',
});

const user = encodeURIComponent(process.env.DB_USER);
const password = encodeURIComponent(process.env.DB_PASS);

const keyv = new Keyv({
  store: new KeyvPostgres({
    uri: `postgresql://${user}:${password}@localhost/${process.env.DB_NAME}`,
    schema: 'keyv',
    max: 5,
    ...clientOpts,
  }),
});
```

- `getOptions()` returns `{ stream }`. `stream` is a function that opens an encrypted connection to the instance. The adapter passes it to `pg.Pool`, and `pg` calls it for each new connection. Thus `pg` does not use the host and port in `uri`, and `localhost` is only a placeholder.
- `ipType` is `'PUBLIC'` (the default), `'PRIVATE'`, or `'PSC'` (Private Service Connect). In TypeScript, you can use the `IpAddressTypes` enum.
- The Connector reads Application Default Credentials. Give their principal the Cloud SQL Client role (`roles/cloudsql.client`). Enable the Cloud SQL Admin API in the project.
- The adapter does not share a `pg.Pool` when the options contain a function. Each `KeyvPostgres` instance with `stream` has its own pool of up to `max` connections. Create the store one time for each process, not for each request.

The Connector encrypts the connection and verifies the server certificate. Thus `pg` must not start a second TLS session on that connection:

- Do not set `ssl`.
- Do not add `sslmode` to `uri`.
- Do not set the `PGSSLMODE` environment variable.

### Automatic IAM database authentication

With `authType: 'IAM'`, the Connector logs in as an IAM principal, and you do not use a database password:

```js
import { AuthTypes, Connector, IpAddressTypes } from '@google-cloud/cloud-sql-connector';

const connector = new Connector();
const clientOpts = await connector.getOptions({
  instanceConnectionName: process.env.INSTANCE_CONNECTION_NAME,
  ipType: IpAddressTypes.PRIVATE,
  authType: AuthTypes.IAM,
});

// The service account keyv-sa@my-project.iam.gserviceaccount.com logs in as keyv-sa@my-project.iam
const user = encodeURIComponent('keyv-sa@my-project.iam');

const keyv = new Keyv({
  store: new KeyvPostgres({
    uri: `postgresql://${user}@localhost/${process.env.DB_NAME}`,
    schema: 'keyv',
    ...clientOpts,
  }),
});
```

- For a service account, the database user name is the email address of the service account without `.gserviceaccount.com`. For a user account, it is the full email address. Percent-encode the `@` in `uri`.
- Do not put a password in `uri`. The Connector gets an access token from Application Default Credentials. The principal of those credentials must be the database user in `uri`.

To set up the instance and the principal:

1. Set the `cloudsql.iam_authentication` database flag to `on`. See [Configure instances for IAM database authentication](https://cloud.google.com/sql/docs/postgres/create-edit-iam-instances).
2. Add the principal as a database user: `gcloud sql users create keyv-sa@my-project.iam --instance=INSTANCE --type=cloud_iam_service_account`. For a user account, use `--type=cloud_iam_user` and the full email address.
3. Give the principal the Cloud SQL Client (`roles/cloudsql.client`) and Cloud SQL Instance User (`roles/cloudsql.instanceUser`) roles.
4. Grant database privileges. A new IAM database user has no privileges on a database. To let the adapter create the `keyv` schema, connect as `postgres` and run `GRANT CREATE ON DATABASE mydb TO "keyv-sa@my-project.iam";`.

### Shutdown

Disconnect the store before you close the Connector:

```js
await keyv.disconnect();
connector.close();
```

`keyv.disconnect()` closes the `pg.Pool` of the store. `connector.close()` stops the certificate refresh of the Connector and destroys its sockets.

## Cloud SQL Auth Proxy

The [Cloud SQL Auth Proxy](https://cloud.google.com/sql/docs/postgres/sql-proxy) is a separate process. It listens on a local TCP port or a Unix socket and opens an encrypted connection to the instance. Run it next to your application, for example as a sidecar container. The adapter connects to the proxy with a regular `uri`. Do not set `ssl`. The connection from the application to the proxy stays on the host or in the pod, and the proxy encrypts the connection to Cloud SQL.

With a TCP port:

```shell
./cloud-sql-proxy --port 5432 my-project:us-central1:my-instance
```

```js
const keyv = new Keyv({
  store: new KeyvPostgres({ uri: 'postgresql://user:pass@127.0.0.1:5432/dbname', schema: 'keyv' }),
});
```

With a Unix socket:

```shell
./cloud-sql-proxy --unix-socket /cloudsql my-project:us-central1:my-instance
```

```js
const keyv = new Keyv({
  store: new KeyvPostgres({
    uri: 'postgresql://user:pass@localhost/dbname?host=/cloudsql/my-project:us-central1:my-instance',
    schema: 'keyv',
  }),
});
```

- The `host` query parameter replaces the host of the URI. `pg` adds `/.s.PGSQL.5432` to the directory.
- The built-in Cloud SQL connection of Cloud Run (`--add-cloudsql-instances`) supplies the same socket at `/cloudsql/INSTANCE_CONNECTION_NAME`, so the same `uri` works there. That connection does not support `--auto-iam-authn`.
- Add `--private-ip` to connect to the private IP address of the instance.
- Add `--auto-iam-authn` for automatic IAM database authentication. Then put the IAM database user in `uri` without a password, as in [Automatic IAM database authentication](#automatic-iam-database-authentication). The proxy must run as that principal.

## SSL for direct connections

This section applies only when `pg` connects to the IP address of the instance. The Connector and the Auth Proxy encrypt the connection themselves.

Require SSL on the instance. The default SSL mode, `ALLOW_UNENCRYPTED_AND_ENCRYPTED`, also accepts connections that are not encrypted:

```shell
gcloud sql instances patch INSTANCE --ssl-mode=ENCRYPTED_ONLY
```

Use `ENCRYPTED_ONLY` or `TRUSTED_CLIENT_CERTIFICATE_REQUIRED` when clients connect directly over public IP, and also over private IP. `TRUSTED_CLIENT_CERTIFICATE_REQUIRED` also requires a client certificate. With that mode, add the client certificate and its key to `ssl` as `cert` and `key`. The Connector and the Auth Proxy work with all three modes.

Download the server CA certificate of the instance:

```shell
gcloud sql instances describe INSTANCE --format="value(serverCaCert.cert)" > server-ca.pem
```

How you verify the server depends on the server CA mode of the instance. To see the mode, run `gcloud sql instances describe INSTANCE --format="value(settings.ipConfiguration.serverCaMode)"`.

**Per-instance CA (`GOOGLE_MANAGED_INTERNAL_CA`).** The server certificate has `PROJECT_ID:INSTANCE_ID` in its subject CN, and it does not have the IP address of the instance. Node.js checks the hostname by default, so `ssl: { ca }` and `?sslmode=verify-full` fail with `Hostname/IP does not match certificate's altnames`. Each instance has its own CA, so a certificate that this CA signed identifies the instance. Replace the hostname check with a CN check, as the Connector does:

```js
import fs from 'node:fs';

const expectedCN = 'my-project:my-instance'; // PROJECT_ID:INSTANCE_ID

const keyv = new Keyv({
  store: new KeyvPostgres({
    uri: `postgresql://${user}:${password}@203.0.113.10:5432/${process.env.DB_NAME}`,
    schema: 'keyv',
    ssl: {
      ca: fs.readFileSync('/path/to/server-ca.pem').toString(),
      checkServerIdentity: (host, cert) =>
        cert.subject?.CN === expectedCN
          ? undefined
          : new Error(`Unexpected Cloud SQL server certificate CN: ${cert.subject?.CN}`),
    },
  }),
});
```

`rejectUnauthorized` stays `true`, so Node.js verifies the CA before it calls `checkServerIdentity`.

**Shared CA (`GOOGLE_MANAGED_CAS_CA`) or customer-managed CA (`CUSTOMER_MANAGED_CAS_CA`).** The server certificate has the DNS name of the instance in its SAN. Get the name from the `dnsNames` field of `gcloud sql instances describe INSTANCE`, and add a DNS record for it. Connect to that name with `ssl: { ca }` or with `?sslmode=verify-full&sslrootcert=/path/to/server-ca.pem`, and keep the default hostname check. Other instances use the same CA, so only the hostname identifies your instance.

Don't use these settings for Cloud SQL in production:

- `ssl: true` and `?sslmode=require` check the certificate only against Node.js's built-in CAs. Verification fails because the Cloud SQL CAs aren't among them. `pg` 8 treats `require` as `verify-full`.
- `ssl: { rejectUnauthorized: false }` connects, but it accepts any certificate.

When the URI has SSL parameters, `pg` ignores the `ssl` option. See [Configuring TLS in the URI](#configuring-tls-in-the-uri).

## Pool size and connection limits

Each `pg` connection uses one connection slot on the instance. The `max_connections` database flag sets the limit. Its default value depends on the memory of the instance:

| Instance memory | Default `max_connections` |
| --- | --- |
| Tiny, about 0.5 GB | 25 |
| Small, about 1.7 GB | 50 |
| 3.75 GB to less than 6 GB | 100 |
| 6 GB to less than 7.5 GB | 200 |
| 7.5 GB to less than 15 GB | 400 |
| 15 GB to less than 30 GB | 500 |
| 30 GB to less than 60 GB | 600 |
| 60 GB to less than 120 GB | 800 |
| 120 GB or more | 1,000 |

Google lists these values in [Configure database flags](https://cloud.google.com/sql/docs/postgres/flags). Run `SHOW max_connections;` to see the value of your instance.

Make the pools small enough to stay below that limit:

- `max` sets the size of the `pg.Pool` of one store. The `pg` default is 10.
- The number of connections can increase to (application instances) × (stores in each instance) × `max`. On Cloud Run, the number of application instances can increase to the `--max-instances` value of the service.
- The [concurrency](https://cloud.google.com/run/docs/about-concurrency) of a Cloud Run instance does not add connections. The Google Cloud console uses a default of 80. The Google Cloud CLI and Terraform use 80 times the vCPU count of a new service. Concurrency sets how many requests share the pool of one instance. If `max` is smaller than the concurrency, requests wait for a free connection. Keyv statements are short, so a small `max` such as 5 is usually sufficient.
- With the built-in Cloud SQL connection of Cloud Run, each Cloud Run instance can open no more than 100 connections to the database.
- Keep some connections free for other clients, migrations, and administration.

For example, a Cloud Run service with `--max-instances=40` and one store with `max: 5` can open 200 connections. That fits in the limit of 400 on an instance with 7.5 GB of memory. The adapter also passes other `pg.Pool` options, such as `idleTimeoutMillis` and `connectionTimeoutMillis`, to `pg`.

## Cloud Run and GKE

On Cloud Run:

- Run the service as a dedicated service account. Give it the Cloud SQL Client role (`roles/cloudsql.client`).
- For automatic IAM database authentication, also give the service account the Cloud SQL Instance User role (`roles/cloudsql.instanceUser`), and use it as the database user.
- The Connector gets the credentials of the service account from Application Default Credentials. You do not need a key file.
- For private IP, configure Direct VPC egress or a Serverless VPC Access connector on the service, and set `ipType: 'PRIVATE'`.
- Create the `Connector` and the store one time at module scope, not for each request.

On GKE:

- Use [Workload Identity Federation for GKE](https://cloud.google.com/kubernetes-engine/docs/how-to/workload-identity) to give the pod an IAM identity. Give the Kubernetes service account the `roles/iam.workloadIdentityUser` role on an IAM service account, and add the `iam.gke.io/gcp-service-account` annotation to the Kubernetes service account.
- Give the IAM service account `roles/cloudsql.client`. For automatic IAM database authentication, also give it `roles/cloudsql.instanceUser`.
- Use the Connector in the application, or run the Auth Proxy as a sidecar container and connect to `127.0.0.1`.
- For private IP, use a VPC-native cluster in the VPC network of the instance.
- When the pod gets `SIGTERM`, call `keyv.disconnect()` and then `connector.close()`.

## Schema, table, and expired rows

When the adapter connects, it creates its schema, table, and indexes. Set `schema` to a name such as `keyv`, so that the Keyv table stays apart from the tables of your application. `table` defaults to `keyv`.

For a schema other than `public`, each new store runs `CREATE SCHEMA IF NOT EXISTS`. Thus the database user needs the `CREATE` privilege on the database. PostgreSQL checks this privilege also when the schema exists. The owner of the database has this privilege. An IAM database user gets it only when you grant it.

The adapter deletes an expired row when `get`, `getMany`, `has`, or `hasMany` reads it. To delete expired rows that no client reads again, call `clearExpired()` or set `clearExpiredInterval`:

```js
const keyv = new Keyv({
  store: new KeyvPostgres({
    uri,
    schema: 'keyv',
    clearExpiredInterval: 60 * 60 * 1000, // one hour
    ...clientOpts,
  }),
});
```

Each application instance with this option runs its own timer. With many Cloud Run instances, use a long interval. See [Expired entries and `clearExpiredInterval`](#expired-entries-and-clearexpiredinterval) for more data. Do not set `useUnloggedTable: true` unless you can lose all entries at the same time. See [`useUnloggedTable` on a managed host](#useunloggedtable-on-a-managed-host).

# Azure Database for PostgreSQL

`@keyv/postgres` connects to [Azure Database for PostgreSQL Flexible Server](https://learn.microsoft.com/en-us/azure/postgresql/overview) with the same `pg` pool that it uses for any PostgreSQL server. The adapter passes `uri` to `pg` as its `connectionString` and passes `ssl` to `pg` unchanged. It passes options that it does not know, such as `max` and `password`, to `pg.Pool`. `createKeyv` accepts the same options.

The host name of a server is `<server-name>.postgres.database.azure.com`. PostgreSQL listens on port `5432`. The optional built-in PgBouncer listens on port `6432` of the same host.

## Public access and private access

You select the network option when you create the server:

| Option | Who can connect | What to configure |
| --- | --- | --- |
| Public access | Clients with an IP address that a firewall rule allows | Firewall rules, which are empty by default |
| Private access (VNet integration) | Clients in the virtual network of the server or in a connected network | A delegated subnet and a private DNS zone |

- **Public access.** Add the outbound IP address of your application to the firewall rules. The rules accept only IPv4 addresses, and a change can take up to five minutes. The option that allows all Azure services also allows the resources of other Azure customers. See [Public access](https://learn.microsoft.com/en-us/azure/postgresql/network/concepts-networking-public).
- **Private access.** Link the private DNS zone to the virtual network of your application. Without that link, the application cannot resolve the host name. See [Private access](https://learn.microsoft.com/en-us/azure/postgresql/network/concepts-networking-private).
- **Private endpoint.** A server with public access can also have a [private endpoint](https://learn.microsoft.com/en-us/azure/postgresql/network/concepts-networking-private-link). Microsoft recommends this alternative to VNet integration. Link the private DNS zone `privatelink.postgres.database.azure.com` so that the host name resolves to the private address.

Use the full host name in `uri` with each option. The IP address of the server can change, and an IP address fails the hostname check of TLS.

## Connection string with verified TLS

Put the user, password, and database name in `uri`. Percent-encode the user and the password:

```js
import fs from 'node:fs';
import Keyv from 'keyv';
import KeyvPostgres from '@keyv/postgres';

const user = encodeURIComponent(process.env.DB_USER);
const password = encodeURIComponent(process.env.DB_PASS);

const keyv = new Keyv({
  store: new KeyvPostgres({
    uri: `postgresql://${user}:${password}@mydb.postgres.database.azure.com:5432/${process.env.DB_NAME}`,
    schema: 'keyv',
    ssl: {
      ca: fs.readFileSync('/path/to/azure-postgres-ca.pem').toString(),
      rejectUnauthorized: true,
    },
  }),
});
keyv.on('error', (error) => console.error('Azure PostgreSQL error', error));
```

Flexible Server requires TLS 1.2 or 1.3 by default. The server refuses a connection that has no `ssl` option and no `sslmode`. `rejectUnauthorized` defaults to `true`. The example shows it only to make the setting clear.

### Root certificates for Azure

Azure uses certificates from two root CAs: DigiCert Global Root G2 and Microsoft RSA Root CA 2017. Put the two root certificates in one PEM file:

```shell
curl -o digicert-g2.pem https://cacerts.digicert.com/DigiCertGlobalRootG2.crt.pem
curl -o microsoft-rsa-2017.crt "https://www.microsoft.com/pkiops/certs/Microsoft%20RSA%20Root%20Certificate%20Authority%202017.crt"
openssl x509 -inform DER -in microsoft-rsa-2017.crt -out microsoft-rsa-2017.pem
cat digicert-g2.pem microsoft-rsa-2017.pem > azure-postgres-ca.pem
```

- **`ssl: { ca }`** replaces the default CA list of Node.js. Include the two roots, because a file with only one root can fail after a certificate rotation.
- **`ssl: true`** also verifies the CA and the hostname. The default CA list of Node.js contains the two roots, so you do not need a CA file. Use `ssl: { ca }` to trust only the CAs of Azure.
- Do not put intermediate certificates or the server certificate in the file. Azure replaces them without an announcement, and then the connection fails.
- Do not use `ssl: { rejectUnauthorized: false }`. It connects, but it accepts any certificate.
- For a server in a China region, also include DigiCert Global Root CA. Microsoft still lists that root for China and for a rotation extension. The default CA list of Node.js does not contain that root. For those servers, use `ssl: { ca }` and do not use `ssl: true`.

Microsoft lists the current root CAs in [TLS in Azure Database for PostgreSQL](https://learn.microsoft.com/en-us/azure/postgresql/security/security-tls). Azure does not support client certificates, so do not set `ssl.cert` or `ssl.key`.

### `sslmode` in an Azure connection string

You can configure TLS in `uri` instead of with the `ssl` option:

```js
const keyvPostgres = new KeyvPostgres(
  'postgresql://user:pass@mydb.postgres.database.azure.com:5432/dbname?sslmode=verify-full&sslrootcert=/path/to/azure-postgres-ca.pem',
);
```

- **`sslmode=verify-full`** verifies the CA and the hostname. Without `sslrootcert`, `pg` uses the default CA list of Node.js.
- **`sslmode=require`** is common in Azure examples. `pg` 8 uses `require` as `verify-full` and logs a security warning. Change it to `verify-full` to remove the warning.
- When the URI has SSL parameters, `pg` ignores the `ssl` option. See [Configuring TLS in the URI](#configuring-tls-in-the-uri).

## Microsoft Entra ID without a password

With [Microsoft Entra authentication](https://learn.microsoft.com/en-us/azure/postgresql/security/security-entra-concepts), an access token replaces the database password. Install the Azure Identity library with the adapter:

```shell
npm install --save keyv @keyv/postgres @azure/identity
```

`pg` accepts an async function as `password` and calls it for each new connection:

```js
import fs from 'node:fs';
import { DefaultAzureCredential } from '@azure/identity';
import Keyv from 'keyv';
import KeyvPostgres from '@keyv/postgres';

const credential = new DefaultAzureCredential();

const keyv = new Keyv({
  store: new KeyvPostgres({
    uri: '', // necessary: a connection string replaces the password function
    host: 'mydb.postgres.database.azure.com',
    port: 5432,
    database: process.env.DB_NAME,
    user: 'my-app-identity',
    password: async () => {
      const { token } = await credential.getToken('https://ossrdbms-aad.database.windows.net/.default');
      return token;
    },
    ssl: {
      ca: fs.readFileSync('/path/to/azure-postgres-ca.pem').toString(),
      rejectUnauthorized: true,
    },
    schema: 'keyv',
    max: 5,
  }),
});
keyv.on('error', (error) => console.error('Azure PostgreSQL error', error));
```

**Set `uri` to an empty string.** `pg` applies the values from a connection string over the other pool options. This includes an empty password, so `pg` does not call the `password` function when `uri` has a value. If you omit `uri`, the adapter uses its default, `postgresql://localhost:5432`, and the result is the same. With `uri: ''`, `pg` reads `host`, `port`, `database`, `user`, and `password` from the options.

- `user` is the name of the database role. For a managed identity or a service principal, it is the display name. For a user, it is the User Principal Name. For a group, it is the group name. Do not percent-encode it here.
- `DefaultAzureCredential` uses the managed identity of the application in Azure and your developer login on a local computer. For a user-assigned managed identity, set `managedIdentityClientId` in its options or set the `AZURE_CLIENT_ID` environment variable.
- If `getToken()` fails, the connection fails. The store emits `error` when the first connection fails. A later failure does not emit on the store. Keyv emits `error` when it has a listener.

### Database role for the identity

1. Enable Microsoft Entra authentication on the server and add a Microsoft Entra administrator. See [Use Microsoft Entra ID for authentication](https://learn.microsoft.com/en-us/azure/postgresql/security/security-entra-configure).
2. Connect to the `postgres` database as that administrator and create a role for the identity:

   ```sql
   select * from pgaadauth_create_principal('my-app-identity', false, false);
   ```

3. Let the role create the `keyv` schema in the database of your application:

   ```sql
   GRANT CREATE ON DATABASE mydb TO "my-app-identity";
   ```

### Token lifetime and dedicated pools

PostgreSQL examines the token only when a connection opens. An open connection continues to work after its token expires. Each new connection calls the `password` function again, so it gets a valid token. For managed identities and service principals, the Azure Identity library keeps tokens in memory. Thus most calls do not send a request to Microsoft Entra ID.

The adapter shares a `pg.Pool` between stores only when it can make a cache key from the pool options. It cannot do this when an option contains a function, such as `password` or `ssl.checkServerIdentity`. The same is true for an object that is not a plain object, such as `ssl.secureContext`. A CA certificate in a string or a `Buffer` does not prevent a shared pool.

Thus each `KeyvPostgres` instance with a `password` function has its own pool of up to `max` connections:

- Create the store one time for each process, not for each request.
- Call `await keyv.disconnect()` when you no longer need the store. The adapter keeps its reference to a dedicated pool until you call `disconnect()`, which closes the pool.

## Built-in PgBouncer on port 6432

Flexible Server includes [PgBouncer](https://learn.microsoft.com/en-us/azure/postgresql/connectivity/concepts-pgbouncer) on the General Purpose and Memory Optimized tiers. The Burstable tier does not support it. Set the `pgbouncer.enabled` server parameter to `true`, and change the port in `uri` to `6432`:

```js
const keyv = new Keyv({
  store: new KeyvPostgres({
    uri: `postgresql://${user}:${password}@mydb.postgres.database.azure.com:6432/${process.env.DB_NAME}`,
    schema: 'keyv',
    ssl: { ca: fs.readFileSync('/path/to/azure-postgres-ca.pem').toString() },
    max: 5,
  }),
});
```

With Microsoft Entra ID, set `port: 6432` instead. The TLS settings are the same for the two ports.

The `pgbouncer.pool_mode` server parameter sets when PgBouncer can give a PostgreSQL connection to a different client:

- **Transaction mode (the default).** PgBouncer releases the connection after each transaction. Use this mode for Keyv. The adapter does not use named prepared statements, `SET`, `LISTEN`, advisory locks, or temporary tables. Each operation sends statements that do not depend on session state. The setup statements also work through PgBouncer.
- **Session mode.** PgBouncer holds one PostgreSQL connection for each open client connection. The idle connections of `pg.Pool` also hold one each, so this mode gives little benefit to Keyv.

Some `pg` options do not work through PgBouncer:

- `statement_timeout`, `lock_timeout`, `idle_in_transaction_session_timeout`, and most settings in `options` are startup parameters. PgBouncer refuses the connection with `unsupported startup parameter`.
- To limit the time of a query, use `query_timeout`. `pg` applies it in the client. You can also set `statement_timeout` on the database role with `ALTER ROLE`.
- If you add a name to `pgbouncer.ignore_startup_parameters`, the connection opens, but the setting has no effect.

One process that stays in operation can use port `5432`, because `pg.Pool` keeps its connections open. Use port `6432` for serverless functions or many application instances. A small server accepts few connections: a B1ms server has 35 for users by default. See [Limits](https://learn.microsoft.com/en-us/azure/postgresql/configure-maintain/concepts-limits).

## Keyv options for Flexible Server

| Option | Default | Recommendation for Flexible Server |
| --- | --- | --- |
| `schema` | `'public'` | Use a separate schema, such as `keyv` |
| `table` | `'keyv'` | Change it when two caches use the same schema |
| `clearExpiredInterval` | `0` (disabled) | Set an interval, such as one hour |
| `useUnloggedTable` | `false` | Keep `false` with high availability or read replicas |

### Table setup and cleanup

When the adapter connects, it creates its schema, table, and indexes. For a schema other than `public`, the database user needs the `CREATE` privilege on the database, also when the schema exists. From PostgreSQL 15, only the database owner can create tables in `public` by default. Thus a separate schema is also the better option for a Microsoft Entra role.

The adapter deletes an expired row when `get`, `getMany`, `has`, or `hasMany` reads it. To delete expired rows that no client reads again, set `clearExpiredInterval`:

```js
const keyv = new Keyv({
  store: new KeyvPostgres({
    uri,
    schema: 'keyv',
    table: 'cache',
    clearExpiredInterval: 60 * 60 * 1000, // one hour
    ssl: true,
  }),
});
```

Each application instance with this option runs its own timer. With many instances, use a long interval. See [Expired entries and `clearExpiredInterval`](#expired-entries-and-clearexpiredinterval) for more data.

### High availability and read replicas

With [high availability](https://learn.microsoft.com/en-us/azure/postgresql/high-availability/concepts-high-availability), Azure sends the write-ahead log to a standby server and waits for the standby before it confirms a write. After a failover, the host name stays the same, so `uri` does not change.

A failover closes the open connections. If `pg.Pool` has an idle connection at that time, the store emits an `error` event for it. `pg` removes that connection from the pool, and the next operation opens a new one. A Keyv instance that has no `error` listener throws the error, and Node.js then stops the process. Add an `error` listener to Keyv, as in the examples above.

`useUnloggedTable: true` makes writes faster, because PostgreSQL does not write the rows to the write-ahead log. On Flexible Server, this has a cost:

- **High availability.** The standby has the table, but not its rows. The table is empty after each failover, also after a planned failover for maintenance.
- **Scale operations.** Microsoft says that [near-zero downtime scaling](https://learn.microsoft.com/en-us/azure/postgresql/scale/concepts-scaling-resources) loses all the data in unlogged tables.
- **Read replicas.** A query on an unlogged table fails on a read replica.

Set `useUnloggedTable: true` only if you can lose all entries at the same time. See [`useUnloggedTable` on a managed host](#useunloggedtable-on-a-managed-host).

Connect Keyv to the primary server, not to a [read replica](https://learn.microsoft.com/en-us/azure/postgresql/read-replica/concepts-read-replicas) or a read-only virtual endpoint. The adapter runs its setup statements when it connects, and `get` deletes expired rows. These statements fail on a read-only server, with a logged table and with an unlogged table.

# Testing

When testing you can use our `docker compose` postgresql instance by having docker installed and running. This will start a postgres server, run the tests, and stop the server:

At the root of the Keyv mono repo:
```shell
pnpm test:services:start
```

To just test the postgres adapter go to the postgres directory (storage/postgres) and run:
```shell
pnpm test
```

# License

[MIT © Jared Wray](LICENSE)
