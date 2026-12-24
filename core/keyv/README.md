<h1 align="center"><img width="250" src="https://jaredwray.com/images/keyv.svg" alt="keyv"></h1>

> Simple key-value storage with support for multiple backends

[![build](https://github.com/jaredwray/keyv/actions/workflows/tests.yaml/badge.svg)](https://github.com/jaredwray/keyv/actions/workflows/tests.yaml)
[![bun](https://github.com/jaredwray/keyv/actions/workflows/bun-test.yaml/badge.svg)](https://github.com/jaredwray/keyv/actions/workflows/bun-test.yaml)
[![browser](https://github.com/jaredwray/keyv/actions/workflows/browser-compat.yaml/badge.svg)](https://github.com/jaredwray/keyv/actions/workflows/browser-compat.yaml)
[![](https://data.jsdelivr.com/v1/package/npm/keyv/badge)](https://www.jsdelivr.com/package/npm/keyv)
[![codecov](https://codecov.io/gh/jaredwray/keyv/graph/badge.svg?token=bRzR3RyOXZ)](https://codecov.io/gh/jaredwray/keyv)
[![npm](https://img.shields.io/npm/dm/keyv.svg)](https://www.npmjs.com/package/keyv)
[![npm](https://img.shields.io/npm/v/keyv.svg)](https://www.npmjs.com/package/keyv)
 
Keyv provides a consistent interface for key-value storage across multiple backends via storage adapters. It supports TTL based expiry, making it suitable as a cache or a persistent key-value store.

# Features

There are a few existing modules similar to Keyv, however Keyv is different because it:

- Isn't bloated
- Has a simple Promise based API
- Suitable as a TTL based cache or persistent key-value store
- [Easily embeddable](#add-cache-support-to-your-module) inside another module
- Works with any storage that implements the [`Map`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Map) API
- Handles all JSON types plus `Buffer` and `BigInt` via the built-in `KeyvJsonSerializer`
- Supports namespaces
- Wide range of [**efficient, well tested**](#official-storage-adapters) storage adapters
- Connection errors are emitted as `error` events, so with a listener attached a database failure won't crash your app
- Supports the current active LTS version of Node.js or higher

# Table of Contents
- [Usage](#usage)
- [Type-safe Usage](#type-safe-usage)
- [Using Storage Adapters](#using-storage-adapters)
- [Namespaces](#namespaces)
- [Events](#events)
- [Error Handling](#error-handling)
- [Hooks](#hooks)
- [Serialization](#serialization)
- [Official Storage Adapters](#official-storage-adapters)
- [Third-party Storage Adapters](#third-party-storage-adapters)
- [Built-in Adapters: Memory and Bridge](#built-in-adapters-memory-and-bridge)
- [Using BigMap to Scale](#using-bigmap-to-scale)
- [Compression](#compression)
- [Capability Detection](#capability-detection)
- [API](#api)
  - [new Keyv([storage-adapter], [options]) or new Keyv([options])](#new-keyvstorage-adapter-options-or-new-keyvoptions)
  - [.namespace](#namespace)
  - [.ttl](#ttl)
  - [.store](#store)
  - [.serialization](#serialization-1)
  - [.compression](#compression-1)
  - [.encryption](#encryption-1)
  - [.checkExpired](#checkexpired)
  - [.stats](#stats)
  - [.sanitize](#sanitize)
  - [Keyv Instance](#keyv-instance)
	- [.set(key, value, [ttl])](#setkey-value-ttl)
	- [.setMany(entries)](#setmanyentries)
	- [.get(key)](#getkey)
	- [.getMany(keys)](#getmanykeys)
  - [.getRaw(key)](#getrawkey)
  - [.getManyRaw(keys)](#getmanyrawkeys)
  - [.setRaw(key, value)](#setrawkey-value)
  - [.setManyRaw(entries)](#setmanyrawentries)
	- [.delete(key)](#deletekey)
	- [.deleteMany(keys)](#deletemanykeys)
	- [.clear()](#clear)
	- [.has(key)](#haskey)
	- [.hasMany(keys)](#hasmanykeys)
	- [.disconnect()](#disconnect)
	- [.iterator()](#iterator)
- [Bun Support](#bun-support)
- [How to Contribute](#how-to-contribute)
- [License](#license)

# Usage

Install Keyv.

```
npm install --save keyv
```

By default everything is stored in memory, you can optionally also install a storage adapter.

```
npm install --save @keyv/redis
npm install --save @keyv/valkey
npm install --save @keyv/valkey-glide
npm install --save @keyv/mongo
npm install --save @keyv/sqlite
npm install --save @keyv/postgres
npm install --save @keyv/mysql
npm install --save @keyv/etcd
npm install --save @keyv/memcache
npm install --save @keyv/dynamo
npm install --save @keyv/fs
npm install --save @keyv/object-storage
```

First, create a new Keyv instance. 

```js
import Keyv from 'keyv';
```

# Type-safe Usage

You can create a `Keyv` instance with a generic type to enforce type safety for the values stored. Additionally, both the `get` and `set` methods support specifying custom types for specific use cases.

## Example with Instance-level Generic Type:

```ts
const keyv = new Keyv<number>(); // Instance handles only numbers
await keyv.set('key1', 123);
const value = await keyv.get('key1'); // value is inferred as number
```

## Example with Method-level Generic Type:

You can also specify a type directly in the `get` or `set` methods, allowing flexibility for different types of values within the same instance.

```ts
const keyv = new Keyv(); // Generic type not specified at instance level

await keyv.set<string>('key2', 'some string'); // Method-level type for this value
const strValue = await keyv.get<string>('key2'); // Explicitly typed as string

await keyv.set<number>('key3', 456); // Storing a number in the same instance
const numValue = await keyv.get<number>('key3'); // Explicitly typed as number
```

This makes `Keyv` highly adaptable to different data types while maintaining type safety.

# Using Storage Adapters

Once you have created your Keyv instance you can use it as a simple key-value store with `in-memory` by default. To use a storage adapter, create an instance of the adapter and pass it to the Keyv constructor. Here are some examples:

```js
// redis
import KeyvRedis from '@keyv/redis';

const keyv = new Keyv(new KeyvRedis('redis://user:pass@localhost:6379'));
```

You can also pass in a storage adapter with other options such as `ttl` and `namespace` (example using `sqlite`):

```js
//sqlite
import KeyvSqlite from '@keyv/sqlite';

const keyvSqlite = new KeyvSqlite('sqlite://path/to/database.sqlite');
const keyv = new Keyv({ store: keyvSqlite, ttl: 5000, namespace: 'cache' });
```

To handle an event you can do the following:

```js
// Handle DB connection errors
keyv.on('error', err => console.log('Connection Error', err));
```

Now lets do an end-to-end example using `Keyv` and the `Redis` storage adapter:

```js
import Keyv from 'keyv';
import KeyvRedis from '@keyv/redis';

const keyvRedis = new KeyvRedis('redis://user:pass@localhost:6379');
const keyv = new Keyv({ store: keyvRedis });

await keyv.set('foo', 'expires in 1 second', 1000); // true
await keyv.set('foo', 'never expires'); // true
await keyv.get('foo'); // 'never expires'
await keyv.delete('foo'); // true
await keyv.clear(); // undefined
```

It's is just that simple! Keyv is designed to be simple and easy to use.

# Namespaces

You can namespace your Keyv instance to avoid key collisions and allow you to clear only a certain namespace while using the same database.

```js
const users = new Keyv(new KeyvRedis('redis://user:pass@localhost:6379'), { namespace: 'users' });
const cache = new Keyv(new KeyvRedis('redis://user:pass@localhost:6379'), { namespace: 'cache' });

await users.set('foo', 'users'); // true
await cache.set('foo', 'cache'); // true
await users.get('foo'); // 'users'
await cache.get('foo'); // 'cache'
await users.clear(); // undefined
await users.get('foo'); // undefined
await cache.get('foo'); // 'cache'
```

You can also set the namespace on the storage adapter. Keyv uses it when Keyv has no namespace of its own. When both are set, Keyv's namespace wins and is applied to the adapter.

```js
const users = new Keyv(new KeyvRedis('redis://user:pass@localhost:6379', { namespace: 'users' }));
users.namespace; // 'users'
```

# Events

Keyv is an `EventEmitter` (built on [hookified](https://github.com/jaredwray/hookified)) and emits an `'error'` event when an operation fails. Whether the operation also throws depends on whether a listener is attached. See [Error Handling](#error-handling).

```js
const keyv = new Keyv();
keyv.on('error', err => console.log('Connection Error', err));
```

In addition it will emit `clear` and `disconnect` events when the corresponding methods are called.

```js
const keyv = new Keyv();
const handleConnectionError = err => console.log('Connection Error', err);
const handleClear = () => console.log('Cache Cleared');
const handleDisconnect = () => console.log('Disconnected');

keyv.on('error', handleConnectionError);
keyv.on('clear', handleClear);
keyv.on('disconnect', handleDisconnect);
```

# Error Handling

Keyv handles errors the way a Node.js `EventEmitter` does. When an operation fails, for example because the storage adapter cannot reach its database, Keyv emits an `'error'` event:

- **With an `'error'` listener attached**, the listener receives the error and the operation returns a fallback value instead of throwing.
- **With no `'error'` listener attached**, the operation rejects with the error.

```js
const keyv = new Keyv(store); // any storage adapter

// No listener yet: a failed call rejects.
try {
  await keyv.get('foo');
} catch (error) {
  console.error('get failed', error);
}

// With a listener: the listener gets the error and the call returns a fallback value.
keyv.on('error', (error) => console.error('Keyv error', error));
await keyv.get('foo'); // undefined if the store fails
```

These are the fallback values a failed call returns when a listener is attached:

| Method | Returns |
| --- | --- |
| `get`, `getRaw` | `undefined` |
| `getMany`, `getManyRaw` | an array of `undefined` |
| `set`, `setRaw`, `delete`, `has` | `false` |
| `setMany`, `setManyRaw`, `deleteMany`, `hasMany` | an array of `false` |
| `clear`, `disconnect` | `undefined` |
| `iterator` | ends the iteration |

A failed read looks the same as a missing key, so use the `'error'` events when you need to tell them apart. In [stats](#stats), a failed read counts as an error, not a miss.

Storage adapters can also emit `'error'` on their own, outside any Keyv call. The Redis client does this when a connection drops, for example. Keyv forwards these errors to its own `'error'` event, and the same rule applies: with no listener attached the error is thrown, and because no call is waiting for it, it can crash your process. Attach an `'error'` listener whenever you use a storage adapter that connects to a server.

Keyv v5's `throwOnErrors` and `emitErrors` options were removed in v6. See the [v5 to v6 migration guide](https://keyv.org/docs/migration/v5-to-v6/#error-handling-changed-and-throwonerrors-was-removed) for how v5 behaved and what to change.

# Hooks

Keyv supports hooks for all of its operations. Hooks are useful for logging, debugging, and other custom functionality. Each operation fires a `BEFORE_*` hook before it runs and an `AFTER_*` hook after it completes. Here is the list of all the hooks:

```
BEFORE_GET            / AFTER_GET
BEFORE_GET_MANY       / AFTER_GET_MANY
BEFORE_GET_RAW        / AFTER_GET_RAW
BEFORE_GET_MANY_RAW   / AFTER_GET_MANY_RAW
BEFORE_SET            / AFTER_SET
BEFORE_SET_RAW        / AFTER_SET_RAW
BEFORE_SET_MANY       / AFTER_SET_MANY
BEFORE_SET_MANY_RAW   / AFTER_SET_MANY_RAW
BEFORE_DELETE         / AFTER_DELETE
BEFORE_DELETE_MANY    / AFTER_DELETE_MANY
BEFORE_HAS            / AFTER_HAS
BEFORE_HAS_MANY       / AFTER_HAS_MANY
BEFORE_CLEAR          / AFTER_CLEAR
BEFORE_DISCONNECT     / AFTER_DISCONNECT
```

> The older `PRE_*` / `POST_*` hook names (e.g. `PRE_GET`, `POST_SET`) are deprecated aliases that still fire for backward compatibility. Prefer the `BEFORE_*` / `AFTER_*` names going forward.

You can access these by importing `KeyvHooks` from the main Keyv package and registering a handler with `onHook()`:

```js
import Keyv, { KeyvHooks } from 'keyv';

const keyv = new Keyv();
keyv.onHook(KeyvHooks.BEFORE_SET, (data) => {
  console.log(`Setting key ${data.key} to ${data.value}`);
});
```

## Get Hooks

The `AFTER_GET` and `AFTER_GET_RAW` hooks fire on both cache hits and misses. When a cache miss occurs (key doesn't exist or is expired), the hook receives `undefined` as the value.

```js
// AFTER_GET hook - fires on both hits and misses
const keyv = new Keyv();
keyv.onHook(KeyvHooks.AFTER_GET, (data) => {
  if (data.value === undefined) {
    console.log(`Cache miss for key: ${data.key}`);
  } else {
    console.log(`Cache hit for key: ${data.key}`, data.value);
  }
});

await keyv.get('existing-key'); // Logs cache hit with value
await keyv.get('missing-key');  // Logs cache miss with undefined
```

```js
// AFTER_GET_RAW hook - same behavior as AFTER_GET
const keyv = new Keyv();
keyv.onHook(KeyvHooks.AFTER_GET_RAW, (data) => {
  console.log(`Key: ${data.key}, Value:`, data.value);
});

await keyv.getRaw('foo'); // Logs with value or undefined
```

## Set Hooks

```js
// BEFORE_SET hook
const keyv = new Keyv();
keyv.onHook(KeyvHooks.BEFORE_SET, (data) => console.log(`Setting key ${data.key} to ${data.value}`));

// AFTER_SET hook
const keyv = new Keyv();
keyv.onHook(KeyvHooks.AFTER_SET, ({ key, value }) => console.log(`Set key ${key} to ${value}`));
```

In the `BEFORE_SET` hook you can also manipulate the value before it is set. For example, you could add a prefix to all keys.

```js
const keyv = new Keyv();
keyv.onHook(KeyvHooks.BEFORE_SET, (data) => {
  console.log(`Manipulating key ${data.key} and ${data.value}`);
  data.key = `prefix-${data.key}`;
  data.value = `prefix-${data.value}`;
});
```

Now this key will have `prefix-` added to it before it is set.

When the `ttl` is zero or less, `set()` deletes the key. The delete hooks fire between `BEFORE_SET` and `AFTER_SET`. `AFTER_SET` gets `value: undefined`, because Keyv did not write a value.

## Delete Hooks

In the `BEFORE_DELETE` and `AFTER_DELETE` hooks, the value could be a single item or an `Array`. This is based on the fact that `delete` can accept a single key or an `Array` of keys.


# Serialization

By default, Keyv uses its built-in `KeyvJsonSerializer` — a JSON-based serializer with support for `Buffer` and `BigInt` types. This works out of the box with all storage adapters.

## Official Serializers

In addition to the built-in serializer, Keyv offers two official serialization packages:

### SuperJSON

[`@keyv/serialize-superjson`](https://github.com/jaredwray/keyv/tree/main/serialization/superjson) supports `Date`, `RegExp`, `Map`, `Set`, `BigInt`, `undefined`, `Error`, and `URL` types.

```js
import Keyv from 'keyv';
import { superJsonSerializer } from '@keyv/serialize-superjson'; // using the helper function that does new KeyvSuperJsonSerializer()

const keyv = new Keyv({ serialization: superJsonSerializer });
```

### MessagePack (msgpackr)

[`@keyv/serialize-msgpackr`](https://github.com/jaredwray/keyv/tree/main/serialization/msgpackr) is a binary serializer that supports `Date`, `RegExp`, `Map`, `Set`, `Error`, `undefined`, `NaN`, and `Infinity` types.

```js
import Keyv from 'keyv';
import { KeyvMsgpackrSerializer } from '@keyv/serialize-msgpackr';

const keyv = new Keyv({ serialization: new KeyvMsgpackrSerializer() });
```

## Custom Serializers

You can provide your own serializer by implementing the `KeyvSerializationAdapter` interface with `stringify` and `parse` methods:

```typescript
interface KeyvSerializationAdapter {
  stringify: (object: unknown) => string | Promise<string>;
  parse: <T>(data: string) => T | Promise<T>;
}
```

## Disabling Serialization

You can disable serialization entirely by passing `false`. This stores data as raw objects, which works for in-memory `Map` storage where string conversion is not needed:

```js
const keyv = new Keyv({ serialization: false });
```

## Pipeline

When serialization, compression, and/or encryption are configured, Keyv applies them in this order:

**On set:** serialize → compress (optional) → encrypt (optional) → store

**On get:** store → decrypt (optional) → decompress (optional) → parse → value

Compression and encryption operate on the serialized string, so they only run when a serializer is configured. The built-in `KeyvJsonSerializer` is enabled by default, so this works out of the box. If you disable serialization with `serialization: false`, values are passed through to the store as-is and compression is skipped. Encryption isn't skipped: with an encryption adapter set, every write fails instead of storing the value unencrypted. Keyv emits `error`, and `set()` returns `false` when a listener is attached or rejects when none is.

# Official Storage Adapters

The official storage adapters are covered by [over 150 integration tests](https://github.com/jaredwray/keyv/actions/workflows/tests.yaml) to guarantee consistent behaviour. They are lightweight, efficient wrappers over the DB clients making use of indexes and native TTLs where available.

Database | Adapter | Native TTL
---|---|---
Redis | [@keyv/redis](https://github.com/jaredwray/keyv/tree/main/storage/redis) | Yes
Valkey | [@keyv/valkey](https://github.com/jaredwray/keyv/tree/main/storage/valkey) | Yes
Valkey GLIDE | [@keyv/valkey-glide](https://github.com/jaredwray/keyv/tree/main/storage/valkey-glide) | Yes
MongoDB | [@keyv/mongo](https://github.com/jaredwray/keyv/tree/main/storage/mongo) | Yes
SQLite | [@keyv/sqlite](https://github.com/jaredwray/keyv/tree/main/storage/sqlite) | No
PostgreSQL | [@keyv/postgres](https://github.com/jaredwray/keyv/tree/main/storage/postgres) | No
MySQL | [@keyv/mysql](https://github.com/jaredwray/keyv/tree/main/storage/mysql) | No
Etcd | [@keyv/etcd](https://github.com/jaredwray/keyv/tree/main/storage/etcd) | Yes
Memcache | [@keyv/memcache](https://github.com/jaredwray/keyv/tree/main/storage/memcache) | Yes
DynamoDB | [@keyv/dynamo](https://github.com/jaredwray/keyv/tree/main/storage/dynamo) | Yes
File system | [@keyv/fs](https://github.com/jaredwray/keyv/tree/main/storage/fs) | No
Object storage (S3, Azure Blob, GCS, R2) | [@keyv/object-storage](https://github.com/jaredwray/keyv/tree/main/storage/object-storage) | Yes

# Third-party Storage Adapters

We love the community and the third-party storage adapters they have built. They enable Keyv to be used with even more backends and use cases.

You can also use third-party storage adapters or build your own. Keyv will wrap these storage adapters in TTL functionality and handle complex types internally.

```js
import Keyv from 'keyv';
import myAdapter from 'my-adapter';

const keyv = new Keyv({ store: myAdapter });
```

Any store that follows the [`Map`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Map) api will work.

```js
new Keyv({ store: new Map() });
```

For example, [`quick-lru`](https://github.com/sindresorhus/quick-lru) is a completely unrelated module that implements the Map API.

```js
import Keyv from 'keyv';
import QuickLRU from 'quick-lru';

const lru = new QuickLRU({ maxSize: 1000 });
const keyv = new Keyv({ store: lru });
```

View the complete list of third-party storage adapters and learn how to build your own at https://keyv.org/docs/storage-adapters/third-party/

## Storage Adapter Contract (v6)

> The public API above is unchanged — `keyv.set(key, value, ttl)` still takes a relative TTL in milliseconds. The change below only affects authors of custom **storage adapters**.

As of v6, Keyv passes an **absolute `expires`** timestamp (Unix ms since epoch) to a storage adapter's write methods instead of a relative TTL. Keyv computes `expires` once, so adapters never need to derive or parse it:

```ts
import { keyvStorageCapability } from 'keyv';

type KeyvStorageEntry<Value> = { key: string; value: Value; expires?: number };

class MyAdapter {
  // Declare support for the absolute-`expires` contract:
  get capabilities() {
    return keyvStorageCapability(this); // -> { ...detected, expires: true }
  }

  // `expires` is absolute Unix ms; `undefined` means no expiry; `<= Date.now()` means already expired.
  async set(key: string, value: unknown, expires?: number): Promise<boolean> { /* ... */ }
  async setMany<Value>(entries: KeyvStorageEntry<Value>[]): Promise<boolean[] | undefined> { /* ... */ }
  // ...get, delete, clear, has, getMany, deleteMany, hasMany, etc.
}
```

A v6 adapter declares `capabilities.expires === true` (the `keyvStorageCapability(this)` helper sets it for you). Keyv then passes the absolute `expires` to it directly — this takes precedence over structural detection, so an adapter whose methods aren't written with `async` is still used directly rather than bridged. Any **legacy** storage adapter that does *not* declare `capabilities.expires` is treated as a relative-TTL adapter and transparently wrapped by [`KeyvBridgeAdapter`](#built-in-adapters-memory-and-bridge), which converts the absolute `expires` back to a relative TTL before delegating (and deletes outright when the deadline has already elapsed) — so existing third-party adapters keep working unchanged. Stores that expose absolute-expiry primitives (e.g. Redis `PXAT`) use `expires` directly. Map-like stores wrapped via `new Keyv({ store: new Map() })` are unaffected.

> **Adapters should enforce expiry — and Keyv double-checks by default.** Declaring `capabilities.expires === true` means a v6 adapter should enforce expiry itself — ideally via a native mechanism (key expiry, TTL index, lease) so the backend reclaims space, and/or a client-side check on read. On top of that, Keyv core filters expired reads at its own layer by default ([`checkExpired`](#checkexpired) is `true`), using the absolute `expires` in the serialized envelope, so `get`/`getMany`/`has` never surface a key past its deadline even on backends whose native expiry is coarse or lazily swept (e.g. Memcached, DynamoDB). Run `@keyv/test-suite`'s `storageTtlTests` against your adapter to verify its own expiry behaviour.

> **Report each failure once.** When an operation fails, an adapter should either reject, and Keyv then emits the error, or emit `'error'` itself and return a fallback value. It should not do both: Keyv forwards the adapter's `'error'` events, so a failure that is emitted and then rejected reaches Keyv's listeners twice. Errors that happen outside any call, such as a dropped connection, should be emitted. See [Error Handling](#error-handling).

# Built-in Adapters: Memory and Bridge

Keyv ships with two storage adapters built directly into the core package. You rarely instantiate them yourself — Keyv selects and wires up the right one automatically when you create an instance — but knowing how they work explains how the default in-memory store behaves and how legacy or async stores are adapted to the v6 contract. Both are exported from `keyv`:

## KeyvMemoryAdapter

`KeyvMemoryAdapter` is the **default store**. When you create a Keyv instance without a store (`new Keyv()`), it uses `new KeyvMemoryAdapter(new Map())` under the hood. It wraps any synchronous, `Map`-like object — the built-in `Map`, [`quick-lru`](https://github.com/sindresorhus/quick-lru), [`lru.min`](https://github.com/wellwelwel/lru.min), or anything exposing `get`, `set`, `delete`, `clear`, and `has`.

It adds the pieces a raw `Map` does not have:

- **Namespace prefixing** — keys are prefixed with the `namespace` and `namespaceSeparator` (default `::`), so one underlying store can host multiple namespaces. A namespaced `clear()` removes only the current namespace's keys, which it finds with the underlying store's `keys()` method (a standard `Map` has one). A minimal store without `keys()` can't tell namespaces apart, so a namespaced `clear()` throws instead of wiping the **entire** store; call `clear()` without a namespace to empty it.
- **TTL expiry** — the adapter keeps a copy of each entry's expiry in its own `{ value, expires }` wrapper *alongside* the stored value, so it can evict expired entries lazily on `get`, `getMany`, `has`, and `iterator()` without decoding the value. This wrapper is **separate from** the `{ value, expires }` envelope Keyv core builds and runs through serialization/compression/encryption — with the default serializer that encoded payload still contains `expires`, so custom serializer/encryption adapters must still handle the `expires` field; only the adapter's outer copy lives outside the payload. When the underlying store accepts a TTL argument (e.g. QuickLRU), the adapter also passes a derived relative duration so the store can evict on its own.
- **Expired-entry sweep (optional)** — an expired entry that is never read again stays in the store. Set `clearExpiredInterval` (milliseconds) to delete expired entries on a timer, or call `clearExpired()` to delete them now; it resolves with the number deleted. The timer is off by default, uses `unref()` so it won't keep the Node.js process alive, and stops on `disconnect()`. Each tick walks the whole store, except on a store split into internal Maps such as BigMap, where it sweeps one of them per tick. With a namespace, only that namespace's entries are swept. A store without `entries()` can't be swept.
- **Batch and iteration** — `getMany`, `setMany`, `hasMany`, `deleteMany`, and an async `iterator()` (when the store supports `entries()`).
- **v6 contract** — declares `capabilities.expires === true`, so Keyv hands it the absolute `expires` timestamp directly and trusts it to enforce expiry.

```js
import Keyv, { KeyvMemoryAdapter } from 'keyv';

// Wrap any Map-like store. Set the namespace on Keyv or on the adapter. When both are set,
// Keyv's namespace wins and is applied to the adapter.
const keyv = new Keyv({ store: new KeyvMemoryAdapter(new Map()), namespace: 'cache' });

// Or wrap an LRU to bound memory usage
import QuickLRU from 'quick-lru';
const cache = new Keyv({ store: new KeyvMemoryAdapter(new QuickLRU({ maxSize: 1000 })) });

// Delete expired entries every minute, even ones that are never read again
const swept = new Keyv({ store: new KeyvMemoryAdapter(new Map(), { clearExpiredInterval: 60_000 }) });
await swept.disconnect(); // stops the timer
```

## KeyvBridgeAdapter

`KeyvBridgeAdapter` wraps any **promise-based / async store** and adapts it to the v6 storage contract. Keyv applies it automatically when you pass:

- a **legacy storage adapter** — a full async adapter that does *not* declare `capabilities.expires` (i.e. pre-v6 third-party adapters), or
- an **async `Map`-like store** with async `get`, `set`, `delete`, and `clear`. For such a store to actually expire data, its `set(key, value, ttl)` must honor the relative millisecond `ttl` the bridge passes as the third argument — a plain Promise-wrapped `Map` that ignores it won't evict on its own. Keyv's `checkExpired` (on by default) still filters expired entries on read, but they linger in the store until read; for native eviction, prefer a full v6 adapter or a store that honors the `ttl`.

A method that isn't a native `async` function can still return a promise, such as an `async` method compiled to an older target or one written without `async`. So when a store isn't a `Map` and its methods aren't native `async` functions, Keyv calls its `has` once when the store is set. If that returns a promise, the store goes through the bridge. Otherwise Keyv wraps it in `KeyvMemoryAdapter`.

This is why existing third-party adapters keep working unchanged on v6. The bridge:

- **Converts expiry** — Keyv passes an absolute `expires` timestamp; the bridge converts it back to the relative TTL the wrapped store expects. A write whose deadline has already elapsed is deleted instead of stored, so a past `expires` becomes an absent key — matching how the native adapters treat an already-expired write.
- **Delegates when it can** — if the wrapped store implements `getMany`, `setMany`, `has`, `hasMany`, `deleteMany`, `iterator`, or `disconnect`, the bridge calls them directly; otherwise it falls back to looping over the single-key primitives.
- **Handles namespacing both ways** — if the wrapped store manages its own namespace (a full adapter exposing a `namespace` property), the bridge propagates its namespace to the store (or keeps the store's own namespace when the bridge has none) and does *not* prefix keys, avoiding double-namespacing, so the store's native scoped `clear()` and `iterator()` are used. Otherwise the bridge prefixes keys itself, letting one shared store host multiple namespaces. A namespaced `clear()` then finds the namespace's keys with the store's `iterator()`; a store without one can't tell namespaces apart, so `clear()` throws instead of wiping every namespace.
- **Forwards errors** — re-emits `error` events from the wrapped store so connection failures surface on the Keyv instance.

```js
import Keyv, { KeyvBridgeAdapter } from 'keyv';

// Usually automatic — just pass the store:
const keyv = new Keyv({ store: myAsyncStore });

// ...which is equivalent to wrapping it explicitly. A namespace on the Keyv options is applied
// to the adapter. Without one, Keyv keeps the adapter's own namespace:
const explicit = new Keyv({ store: new KeyvBridgeAdapter(myAsyncStore), namespace: 'cache' });
```

# Using BigMap to Scale

## Understanding JavaScript Map Limitations

JavaScript's built-in `Map` object has a practical limit of approximately **16.7 million entries** (2^24). When you try to store more entries than this limit, you'll encounter performance degradation or runtime errors. This limitation is due to how JavaScript engines internally manage Map objects.

For applications that need to cache millions of entries in memory, this becomes a significant constraint. Common scenarios include:
- High-traffic caching layers
- Session stores for large-scale applications
- In-memory data processing of large datasets
- Real-time analytics with millions of data points

## Why BigMap?

`@keyv/bigmap` solves this limitation by using a **distributed hash approach** with multiple internal Map instances. Instead of storing all entries in a single Map, BigMap distributes entries across multiple Maps using a hash function. This allows you to scale beyond the 16.7 million entry limit while maintaining the familiar Map API.

### Key Benefits:
- **Scales beyond Map limits**: Store 20+ million entries without issues
- **Map-compatible API**: Drop-in replacement for standard Map
- **Performance**: Uses efficient DJB2 hashing for fast key distribution
- **Type-safe**: Built with TypeScript and supports generics
- **Customizable**: Configure store size and hash functions

## Using BigMap with Keyv

BigMap can be used directly with Keyv as a storage adapter, providing scalable in-memory storage with full TTL support.

### Installation

```bash
npm install --save keyv @keyv/bigmap
```

### Basic Usage

The simplest way to use BigMap with Keyv is through the `createKeyv` helper function:

```js
import { createKeyv } from '@keyv/bigmap';

const keyv = createKeyv();

// Set values with TTL (time in milliseconds)
await keyv.set('user:1', { name: 'Alice', email: 'alice@example.com' }, 60000); // Expires in 60 seconds

// Get values
const user = await keyv.get('user:1');
console.log(user); // { name: 'Alice', email: 'alice@example.com' }

// Delete values
await keyv.delete('user:1');

// Clear all values
await keyv.clear();
```

To delete expired entries that are never read again, wrap the BigMap in a `KeyvMemoryAdapter` and set its `clearExpiredInterval` option (milliseconds). The option belongs to the memory adapter, so it applies only to `Map`-like stores; other storage adapters handle expiry themselves (`@keyv/sqlite` has its own `clearExpiredInterval`). On a BigMap each tick sweeps one internal Map, so a tick never walks the whole store:

```js
import Keyv, { KeyvMemoryAdapter } from 'keyv';
import { BigMap } from '@keyv/bigmap';

const store = new KeyvMemoryAdapter(new BigMap({ storeSize: 16 }), { clearExpiredInterval: 10_000 });
const keyv = new Keyv({ store });
```

For more details about BigMap, see the [@keyv/bigmap documentation](https://github.com/jaredwray/keyv/tree/main/core/bigmap).

# Compression

Keyv supports `gzip`, `brotli` and `lz4` compression. To enable compression, pass the `compression` option to the constructor. Compression runs on the serialized value, so it requires a serializer — the built-in `KeyvJsonSerializer` is enabled by default. With `serialization: false`, values are stored uncompressed.

```js
import Keyv from 'keyv';
import KeyvGzip from '@keyv/compress-gzip';

const keyvGzip = new KeyvGzip();
const keyv = new Keyv({ compression: keyvGzip });
```

```js
import Keyv from 'keyv';
import KeyvBrotli from '@keyv/compress-brotli';

const keyvBrotli = new KeyvBrotli();
const keyv = new Keyv({ compression: keyvBrotli });
```

```js
import Keyv from 'keyv';
import KeyvLz4 from '@keyv/compress-lz4';

const keyvLz4 = new KeyvLz4();
const keyv = new Keyv({ compression: keyvLz4 });
```

You can also pass a custom compression function to the `compression` option. Following the pattern of the official compression adapters.

## Want to build your own KeyvCompressionAdapter?

Great! Keyv is designed to be easily extended. You can build your own compression adapter by following the pattern of the official compression adapters based on this interface:

```typescript
interface KeyvCompressionAdapter {
	compress(value: string): Promise<string>;
	decompress(value: string): Promise<string>;
}
```

In addition to the interface, you can test it with our compression test suite using @keyv/test-suite:

```js
import { compressionTestSuite } from '@keyv/test-suite';
import { it } from 'vitest';
import KeyvGzip from '@keyv/compress-gzip';

compressionTestSuite(it, new KeyvGzip());
```

# Encryption

Keyv supports pluggable encryption of stored values via the `KeyvEncryptionAdapter` interface. Pass an adapter with `encrypt` and `decrypt` methods using the `encryption` option (or set the [`.encryption`](#encryption-1) property). Encryption runs on the serialized (and optionally compressed) value, so it requires a serializer — the built-in `KeyvJsonSerializer` is enabled by default. With `serialization: false`, writes fail with an error instead of storing values unencrypted.

```typescript
interface KeyvEncryptionAdapter {
  encrypt: (data: string) => string | Promise<string>;
  decrypt: (data: string) => string | Promise<string>;
}
```

```js
import Keyv from 'keyv';

const encryption = {
  encrypt: async (data) => Buffer.from(data).toString('base64'),
  decrypt: async (data) => Buffer.from(data, 'base64').toString('utf8'),
};

const keyv = new Keyv({ encryption });
await keyv.set('foo', 'bar'); // value is encrypted at rest
await keyv.get('foo'); // 'bar'
```

# Capability Detection

Keyv exports helper functions to check whether an object implements the expected interface for a Keyv instance, storage adapter, compression adapter, serialization adapter, or encryption adapter. Each function returns an object with a top-level `compatible` boolean (whether the object fully satisfies the interface) plus a `methods` record describing every method it looked for.

```ts
import {
  detectKeyv,
  detectKeyvStorage,
  detectKeyvCompression,
  detectKeyvSerialization,
  detectKeyvEncryption,
} from 'keyv';
```

Every entry in the `methods` record has the shape `{ exists: boolean, methodType: "sync" | "async" | "none" }`.

## detectKeyv(obj)

Returns a `KeyvCapability`: `{ compatible, methods, properties }`. `compatible` is `true` only when **all** Keyv methods and properties are present.

```ts
import Keyv, { detectKeyv } from 'keyv';

const result = detectKeyv(new Keyv());
result.compatible;              // true — all capabilities present
result.methods.get.exists;      // true
result.methods.get.methodType;  // "async"
result.properties.hooks;        // true
result.properties.stats;        // true

const partial = detectKeyv(new Map());
partial.compatible;             // false — missing getMany, setMany, hooks, stats, etc.
partial.methods.get.exists;     // true
```

## detectKeyvStorage(obj)

Returns a `KeyvStorageCapability`: `{ compatible, store, methods }`. `compatible` is `true` when the object is a usable storage adapter, and `store` reports the detected kind:

- **`"keyvStorage"`** — implements the full async storage adapter interface (`get`, `set`, `delete`, `clear`, `has`, `setMany`, `deleteMany`, `hasMany`, all async)
- **`"mapLike"`** — has synchronous `get`, `set`, `delete`, and `has` (i.e. it behaves like a `Map`)
- **`"asyncMap"`** — has at least async `get`, `set`, `delete`, and `clear`
- **`"none"`** — not a usable store

`methodType` is `"async"` only for native `async` functions, so a store whose methods return promises without being `async` is reported as `"mapLike"`. Keyv still sends such a store through [`KeyvBridgeAdapter`](#keyvbridgeadapter).

```ts
import { detectKeyvStorage } from 'keyv';

// Map-like object
const map = detectKeyvStorage(new Map());
map.compatible;              // true
map.store;                   // "mapLike"
map.methods.get.methodType;  // "sync"

// Async storage adapter
const adapter = {
  get: async () => {}, set: async () => {}, delete: async () => {},
  clear: async () => {}, has: async () => {}, setMany: async () => {},
  deleteMany: async () => {}, hasMany: async () => {},
};
const adapterResult = detectKeyvStorage(adapter);
adapterResult.compatible;             // true
adapterResult.store;                  // "keyvStorage"
adapterResult.methods.get.methodType; // "async"
```

## detectKeyvCompression(obj)

Returns a `KeyvCompressionCapability`: `{ compatible, methods }`. `compatible` is `true` when both `compress` and `decompress` methods are present.

```ts
import { detectKeyvCompression } from 'keyv';

const result = detectKeyvCompression({ compress: (d) => d, decompress: (d) => d });
result.compatible;                // true
result.methods.compress.exists;   // true
result.methods.decompress.exists; // true
```

## detectKeyvSerialization(obj)

Returns a `KeyvSerializationCapability`: `{ compatible, methods }`. `compatible` is `true` when both `stringify` and `parse` methods are present.

```ts
import { detectKeyvSerialization } from 'keyv';

const result = detectKeyvSerialization(JSON);
result.compatible;               // true
result.methods.stringify.exists; // true
result.methods.parse.exists;     // true
```

## detectKeyvEncryption(obj)

Returns a `KeyvEncryptionCapability`: `{ compatible, methods }`. `compatible` is `true` when both `encrypt` and `decrypt` methods are present.

```ts
import { detectKeyvEncryption } from 'keyv';

const result = detectKeyvEncryption({ encrypt: (d) => d, decrypt: (d) => d });
result.compatible;              // true
result.methods.encrypt.exists;  // true
result.methods.decrypt.exists;  // true
```

# API

## new Keyv([storage-adapter], [options]) or new Keyv([options])

Returns a new Keyv instance.

The Keyv instance is also an `EventEmitter` that will emit an `'error'` event if an operation or the storage adapter connection fails. See [Error Handling](#error-handling).

## storage-adapter

Type: `KeyvStorageAdapter`<br />
Default: `undefined`

The storage adapter instance to be used by Keyv.

## .namespace

Type: `String`
Default: `undefined`

This is the namespace for the current instance. When you set it, Keyv also sets it on the storage adapter. When Keyv has no namespace of its own, this returns the namespace set on the storage adapter.

## options

Type: `Object`

The options object is also passed through to the storage adapter. Check your storage adapter docs for any extra options.

## options.namespace

Type: `String`<br />
Default: `undefined`

Namespace for the current instance. When omitted, Keyv uses the namespace set on the storage adapter, if any.

## options.ttl

Type: `Number`<br />
Default: `undefined`

Default TTL. Can be overridden by specififying a TTL on `.set()`.

A value of zero or less means that there is no default TTL. This is different from a TTL of zero or less on `.set()`, which deletes the key.

## options.compression

Type: `KeyvCompressionAdapter`<br />
Default: `undefined`

Compression package to use. See [Compression](#compression) for more details.

## options.serialization

Type: `KeyvSerializationAdapter | false`<br />
Default: `KeyvJsonSerializer` (built-in)

A serialization object with `stringify` and `parse` methods. Set to `false` to disable serialization and store raw objects. See [Serialization](#serialization) for more details.

## options.store

Type: `Storage adapter instance`<br />
Default: `new Map()`

The storage adapter instance to be used by Keyv.

## options.stats

Type: `Boolean`<br />
Default: `false`

Enable statistics tracking (hits, misses, sets, deletes, errors). See [.stats](#stats) for details.

## options.sanitize

Type: `KeyvSanitizeOptions`<br />
Default: `undefined`

Enable sanitization of keys and namespaces by stripping dangerous patterns. See [.sanitize](#sanitize) for details.

## options.encryption

Type: `KeyvEncryptionAdapter`<br />
Default: `undefined`

Encryption adapter used to encrypt and decrypt stored values. See [Encryption](#encryption) for details.

## options.checkExpired

Type: `Boolean`<br />
Default: `true`

When `true` (default), Keyv checks expiry at its own layer on `get`/`getMany`/`has`/`hasMany` in addition to the storage adapter. Set to `false` to trust the storage adapter alone. See [.checkExpired](#checkexpired) for details.

# Keyv Instance

Keys must always be strings. Values can be of any type.

## .set(key, value, [ttl])

Set a value.

By default keys are persistent. You can set an expiry TTL in milliseconds. A fractional TTL is rounded up to a whole millisecond, since stores such as PostgreSQL and Redis only accept whole-millisecond expiry times.

The `ttl` argument has these meanings:

| `ttl` | Result |
| --- | --- |
| `undefined` | Keyv uses the default [`ttl`](#optionsttl) of the instance. If there is no default, the key does not expire. |
| `Infinity` | The key does not expire. Keyv does not use the default `ttl`. |
| More than `0` | The key expires after that number of milliseconds. |
| `0` or less | The entry is already expired. Keyv deletes the key and does not write the value. |

```js
const keyv = new Keyv({ ttl: 5000 });

await keyv.set('foo', 'bar'); // expires after 5 seconds
await keyv.set('foo', 'bar', 1000); // expires after 1 second
await keyv.set('foo', 'bar', Infinity); // does not expire
await keyv.set('foo', 'bar', 0); // deletes 'foo'
```

Thus a calculated TTL such as `expiresAt - Date.now()` is safe. If the time is in the past, Keyv deletes the key. Keyv 6.0.0 to 6.2.0 kept the entry with no expiry when the TTL was zero or less.

Returns a promise which resolves to `true`. It also resolves to `true` when Keyv deletes the key because the `ttl` is zero or less.

## .setMany(entries)

Set multiple values using `KeyvEntry<Value>` objects (`{ key: string, value: Value, ttl?: number }`). The `Value` type is inferred from the entries provided.

The `ttl` of each entry has the same meanings as the `ttl` of [`.set()`](#setkey-value-ttl). Keyv deletes the key of an entry that has a `ttl` of zero or less, and the result for that entry is `true`. If a key is in more than one entry, the last entry for that key decides the result.

## .get(key)

Returns a promise which resolves to the retrieved value, or `undefined` if the key does not exist or is expired. If an array of keys is passed it delegates to `.getMany()` and resolves to an array of values.

## .getMany(keys)

Returns a promise which resolves to an array of retrieved values, with `undefined` for keys that do not exist or are expired.

## .getRaw(key)

Returns a promise which resolves to the raw stored data for the key or `undefined` if the key does not exist or is expired.

## .getManyRaw(keys)

Returns a promise which resolves to an array of raw stored data for the keys or `undefined` if the key does not exist or is expired.

## .setRaw(key, value)

Sets a raw value in the store without wrapping. This is the write-side counterpart to `.getRaw()`. The caller provides the `KeyvValue` envelope directly (`{ value, expires? }`) instead of having Keyv wrap it. The envelope is still serialized before storing so that all read paths (`get()`, `getRaw()`, `has()`, `getManyRaw()`) work consistently. If you need TTL-based expiration, set `expires` on the value directly (e.g. `{ value: 'bar', expires: Date.now() + 60000 }`). The store-level TTL is derived automatically from `value.expires`, rounded up to a whole millisecond. An `expires` that isn't a finite number gives no store-level expiry.

Returns a promise which resolves to `true`.

```js
const keyv = new Keyv();

// Set a raw value with expiration
await keyv.setRaw('foo', { value: 'bar', expires: Date.now() + 60000 });

// Set a raw value without expiration
await keyv.setRaw('foo', { value: 'bar' });

// Round-trip: get raw, modify, set raw
const raw = await keyv.getRaw('foo');
if (raw) {
  raw.value = 'updated';
  await keyv.setRaw('foo', raw);
}
```

## .setManyRaw(entries)

Sets many raw values in the store without wrapping. Each entry should have a `key` and a `value` (`KeyvValue` envelope). Like `setRaw()`, the envelopes are serialized before storing and the store-level TTL is derived from each entry's `value.expires`.

Returns a promise which resolves to an array of booleans.

```js
const keyv = new Keyv();
await keyv.setManyRaw([
  { key: 'foo', value: { value: 'bar' } },
  { key: 'baz', value: { value: 'qux', expires: Date.now() + 60000 } },
]);
```

## .delete(key)

Deletes an entry.

Returns a promise which resolves to `true` if the key existed, `false` if not. An expired entry counts as missing: it is deleted, and the promise resolves to `false`.

## .deleteMany(keys)
Deletes multiple entries.
Returns a promise which resolves to a `boolean[]` with one result per key, as `.delete(key)` returns.

## .clear()

Delete all entries in the current namespace.

Returns a promise which is resolved when the entries have been cleared.

If the store can't limit the delete to the namespace, nothing is deleted and Keyv emits `error` instead. That happens with a `Map`-like store that has no `keys()`, and with an older async store that has no `iterator()` and doesn't manage its own namespace.

## .has(key)

Check if a key exists in the store.

Returns a promise which resolves to `true` if the key exists, `false` if not.

```js
await keyv.set('foo', 'bar');
await keyv.has('foo'); // true
await keyv.has('unknown'); // false
```

## .hasMany(keys)

Check if multiple keys exist in the store.

Returns a promise which resolves to an array of booleans indicating if each key exists.

```js
await keyv.set('foo', 'bar');
await keyv.hasMany(['foo', 'unknown']); // [true, false]
```

## .disconnect()

Disconnect from the storage adapter. Emits a `'disconnect'` event.

Returns a promise which is resolved when the connection has been closed.

```js
await keyv.disconnect();
```

## .iterator()

Iterate over all key-value pairs in the store. Automatically deserializes values, filters out expired entries, and deletes them.

Returns an async generator that yields `[key, value]` pairs. Use with `for await...of`:

```js
for await (const [key, value] of keyv.iterator()) {
  console.log(key, value);
}
```

The iterator works with any storage backend:
- **Map stores**: iterates using the built-in `Symbol.iterator`
- **Storage adapters**: delegates to the adapter's `iterator()` method (e.g., Redis SCAN, SQL cursor)
- **Unsupported stores**: yields nothing if the store does not support iteration

# API - Properties

## .namespace

Type: `String`

The namespace for the current instance. This will define the namespace for the current instance and the storage adapter. If you set the namespace to `undefined` it will no longer do key prefixing. When Keyv has no namespace of its own, it uses the namespace set on the storage adapter, and this property returns it.

```js
const keyv = new Keyv({ namespace: 'my-namespace' });
console.log(keyv.namespace); // 'my-namespace'
```

here is an example of setting the namespace to `undefined`:

```js
const keyv = new Keyv();
console.log(keyv.namespace); // undefined which is default
keyv.namespace = undefined;
console.log(keyv.namespace); // undefined
```

## .ttl

Type: `Number`<br />
Default: `undefined`

Default TTL. Can be overridden by specififying a TTL on `.set()`. If set to `undefined` it will never expire. A value of zero or less becomes `undefined`.

```js
const keyv = new Keyv({ ttl: 5000 });
console.log(keyv.ttl); // 5000
keyv.ttl = undefined;
console.log(keyv.ttl); // undefined (never expires)
```

## .store

Type: `Storage adapter instance`<br />
Default: `new Map()`

The storage adapter instance to be used by Keyv. This will wire up the iterator, events, and more when a set happens. If it is not a valid Map or Storage Adapter it will throw an error. 

```js
import KeyvSqlite from '@keyv/sqlite';
const keyv = new Keyv();
console.log(keyv.store instanceof Map); // true
keyv.store = new KeyvSqlite('sqlite://path/to/database.sqlite');
console.log(keyv.store instanceof KeyvSqlite); // true
```

When you replace the store, Keyv stops forwarding `error` events from the previous store. Keyv does not disconnect the previous store. Do these steps to replace a store safely:

1. Let the pending operations finish. If an operation fails after the replacement, Keyv can return a fallback value without an `error` event.
2. Attach your own `error` listener to the previous store. A custom adapter can throw when it emits `error` and has no listener.
3. Set the new store.
4. Disconnect the previous store if you do not use it again.

```js
const previousStore = keyv.store;
previousStore.on('error', (error) => console.error('Previous store error', error));
keyv.store = new Map();
await previousStore.disconnect?.();
```

## .serialization

Type: `KeyvSerializationAdapter | false | undefined`<br />
Default: `KeyvJsonSerializer` (built-in)

The serialization object used for storing and retrieving values. Set to `false` or `undefined` to disable serialization and use raw object pass-through. See [Serialization](#serialization) for more details.

```js
const keyv = new Keyv();
console.log(keyv.serialization); // KeyvJsonSerializer (default)
keyv.serialization = false; // disable serialization
console.log(keyv.serialization); // undefined
```

## .compression

Type: `KeyvCompressionAdapter`<br />
Default: `undefined`

This is the compression package to use. See [Compression](#compression) for more details. If it is undefined it will not compress (default).

```js
import KeyvGzip from '@keyv/compress-gzip';

const keyv = new Keyv();
console.log(keyv.compression); // undefined
keyv.compression = new KeyvGzip();
console.log(keyv.compression); // KeyvGzip
```

## .encryption

Type: `KeyvEncryptionAdapter`<br />
Default: `undefined`

The encryption adapter used to encrypt and decrypt stored values. If `undefined` (default) values are not encrypted. See [Encryption](#encryption) for more details.

```js
const keyv = new Keyv();
console.log(keyv.encryption); // undefined
keyv.encryption = {
  encrypt: async (data) => Buffer.from(data).toString('base64'),
  decrypt: async (data) => Buffer.from(data, 'base64').toString('utf8'),
};
console.log(keyv.encryption); // the encryption adapter
```

## .checkExpired

Type: `Boolean`<br />
Default: `true`

A read-only property (configured via the `checkExpired` constructor option). When `true` (the default), Keyv checks expiry at its own layer on `get`, `getMany`, `has`, and `hasMany`, deleting any expired entries it encounters. It does this using the absolute `expires` stored in the serialized envelope, so reads stay **millisecond-precise regardless of the adapter**.

This defaults to `true` because some backends can return entries that are already logically expired: Memcached's `exptime` is **second-granular** (a value can linger up to ~1s past a sub-second deadline), and DynamoDB's native TTL is a **background sweep that can lag by hours** before it deletes expired items. Trusting the backend alone would surface those stale reads; the Keyv-layer check closes that gap.

Set it to `false` to trust the storage adapter to handle expiry on its own. That skips the extra decode + expiry check on every read (and lets `has`/`hasMany` use the adapter's native existence check), at the cost of backend-granularity expiry.

```js
const keyv = new Keyv();
console.log(keyv.checkExpired); // true (default)

const trusting = new Keyv({ checkExpired: false });
console.log(trusting.checkExpired); // false
```

## .stats
Type: `KeyvStats`<br />
Default: `KeyvStats` instance with `enabled: false`

The stats property provides access to statistics tracking for cache operations. When enabled via the `stats` option during initialization, it tracks hits, misses, sets, deletes, and errors. It also maintains LRU-bounded per-key frequency maps for each event type, allowing you to see which keys are accessed most.

### Enabling Stats:
```js
const keyv = new Keyv({ stats: true });
console.log(keyv.stats.enabled); // true
```

### Available Statistics:

**Aggregate counters:**
- `hits`: Number of successful cache retrievals
- `misses`: Number of reads that found no value because the key was missing or expired. A read that fails counts in `errors` instead.
- `sets`: Number of set operations
- `deletes`: Number of delete operations
- `errors`: Number of errors encountered

**Per-key LRU frequency maps** (each capped at `maxEntries`, default 1000):
- `hitKeys`: `Map<string, number>` — key to hit count
- `missKeys`: `Map<string, number>` — key to miss count
- `setKeys`: `Map<string, number>` — key to set count
- `deleteKeys`: `Map<string, number>` — key to delete count
- `errorKeys`: `Map<string, number>` — key to error count

### Accessing Stats:
```js
const keyv = new Keyv({ stats: true });

await keyv.set('foo', 'bar');
await keyv.get('foo'); // cache hit
await keyv.get('nonexistent'); // cache miss
await keyv.delete('foo');

console.log(keyv.stats.hits);    // 1
console.log(keyv.stats.misses);  // 1
console.log(keyv.stats.sets);    // 1
console.log(keyv.stats.deletes); // 1

// Per-key frequency maps
console.log(keyv.stats.hitKeys.get('foo'));          // 1
console.log(keyv.stats.missKeys.get('nonexistent')); // 1
```

### Resetting Stats:
```js
keyv.stats.reset();
console.log(keyv.stats.hits); // 0
console.log(keyv.stats.hitKeys.size); // 0
```

### Manual Control:
You can also manually enable/disable stats tracking at runtime. Disabling stats will automatically unsubscribe from events:
```js
const keyv = new Keyv({ stats: false });
keyv.stats.enabled = true; // Enable stats tracking
// ... perform operations ...
keyv.stats.enabled = false; // Disable stats tracking and unsubscribe
```

### Standalone Usage:
You can create a `KeyvStats` instance independently and subscribe it to a Keyv instance:
```js
import { KeyvStats } from 'keyv';

const stats = new KeyvStats({ enabled: true, maxEntries: 500, emitter: keyv });
```

## .sanitize
Type: `KeyvSanitize` (configured via the `sanitize` option: `KeyvSanitizeOptions`)<br />
Default: disabled

The `.sanitize` property is a `KeyvSanitize` adapter. It is configured through the `sanitize` constructor option, a `KeyvSanitizeOptions` object, and is disabled by default.

It detects and strips dangerous patterns from keys and namespaces to protect against SQL injection, MongoDB operator injection, path traversal, and control character attacks. Harmless characters like quotes, slashes, and dollar signs pass through unchanged — only dangerous *patterns* are stripped. Stripping repeats until nothing matches, so `..././etc` becomes `etc` rather than `../etc`.

Results are cached in an LRU cache (10,000 entries) for fast repeated lookups.

### Pattern Categories

| Category | Patterns Stripped | Purpose |
|----------|------------------|---------|
| `sql` | `;` `--` `/*` | Prevents SQL injection |
| `mongo` | leading `$`, `{$` sequences | Prevents MongoDB operator injection |
| `escape` | `\0` `\r` `\n` | Strips null bytes, CRLF injection |
| `path` | `../` `..\` | Prevents path traversal |

### Targets

| Target | Default | Description |
|--------|---------|-------------|
| `keys` | `true` (when enabled) | Sanitize keys on all operations |
| `namespace` | `true` (when enabled) | Sanitize namespace on construction and setter |

### Usage

Enable all sanitization:
```js
const keyv = new Keyv({ sanitize: { keys: true, namespace: true } });
await keyv.set("user;1--", "value");
// Key is stored as "user1"

// Harmless characters pass through
await keyv.set("user's-data", "value");
// Key is stored as "user's-data" (unchanged)
```

Disable all sanitization (default) by omitting `sanitize`, or by setting both targets to `false`:
```js
const keyv = new Keyv({ sanitize: { keys: false, namespace: false } });
```

Granular control per target and category:
```js
const keyv = new Keyv({
  sanitize: {
    keys: { sql: true, mongo: false },     // only SQL patterns on keys
    namespace: { path: true, sql: false },  // only path patterns on namespace
  }
});
```

Disable namespace sanitization only:
```js
const keyv = new Keyv({
  sanitize: { keys: true, namespace: false }
});
```

Change at runtime by updating the options on the existing adapter, or by replacing it:
```js
import { KeyvSanitize } from 'keyv';

// Update options on the existing adapter
keyv.sanitize.updateOptions({ keys: true, namespace: true });   // enable all
keyv.sanitize.updateOptions({ keys: { sql: true, mongo: false } }); // granular

// Or replace the adapter entirely
keyv.sanitize = new KeyvSanitize({ keys: true, namespace: true });
```

Sanitization is applied to all key-accepting methods: `get`, `set`, `delete`, `has`, `getMany`, `setMany`, `deleteMany`, `hasMany`, `getRaw`, `getManyRaw`, `setRaw`, and `setManyRaw`. Namespace sanitization is applied at construction and when the `namespace` setter is used.

A key that is empty after sanitization never reaches the store. `get` and `getRaw` return `undefined`, `set`, `setRaw`, `delete`, and `has` return `false`, and the batch methods put `undefined` or `false` in that key's position.

A namespace that is empty after sanitization, such as `$$` or `;`, becomes `keyv-sanitized`. An empty namespace would turn namespacing off, mixing the instance's keys with unrelated ones and letting `clear()` remove them.

# Bun Support

We make a best effort to support [Bun](https://bun.sh/) as a runtime. Our default and primary target is Node.js, but we run tests against Bun to ensure compatibility. If you encounter any issues while using Keyv with Bun, please report them at our [GitHub issues](https://github.com/jaredwray/keyv/issues).

# How to Contribute

[Open an issue](https://github.com/jaredwray/keyv/issues/new/choose) to report a bug, request a feature, or suggest a correction.
Include the package name, version, and a small example.

Only maintainers and trusted collaborators can open pull requests.
[Read why Jared changed how he accepts open source contributions](https://jaredwray.com/blog/open-source-contributions).

See the [contribution guide](https://github.com/jaredwray/keyv/blob/main/CONTRIBUTING.md) and [Code of Conduct](https://github.com/jaredwray/keyv/blob/main/CODE_OF_CONDUCT.md).
To report a vulnerability in private, follow the [security policy](https://github.com/jaredwray/keyv/blob/main/SECURITY.md).

# License

[MIT © Jared Wray](LICENSE)
