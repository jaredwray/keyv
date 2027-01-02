# @keyv/redis [<img width="100" align="right" src="https://jaredwray.com/images/keyv-symbol.svg" alt="keyv">](https://github.com/jaredwray/keyv)

> Redis storage adapter for Keyv

[![build](https://github.com/jaredwray/keyv/actions/workflows/tests.yaml/badge.svg)](https://github.com/jaredwray/keyv/actions/workflows/tests.yaml)
[![codecov](https://codecov.io/gh/jaredwray/keyv/branch/main/graph/badge.svg?token=bRzR3RyOXZ)](https://codecov.io/gh/jaredwray/keyv)
[![npm](https://img.shields.io/npm/v/@keyv/redis.svg)](https://www.npmjs.com/package/@keyv/redis)
[![npm](https://img.shields.io/npm/dm/@keyv/redis)](https://npmjs.com/package/@keyv/redis)

Redis storage adapter for [Keyv](https://github.com/jaredwray/keyv).

# Features
* Built on top of [@redis/client](https://npmjs.com/package/@redis/client).
* TTL is handled directly by Redis via absolute `PXAT` expiry, with an automatic relative `PX` fallback for servers older than 6.2 (see [Expiration and TTL](#expiration-and-ttl)).
* Supports Redis Clusters.
* Url connection string support or pass in your Redis Options
* Easily add in your own Redis client.
* Namespace support for key management.
* Unlink as default delete method for performance.
* Access to the Redis client for advanced use cases.
* Keyv and Redis Libraries are exported for advanced use cases.
* `createKeyv` function for easy creation of Keyv instances.
* jsDoc comments for easy documentation.
* CJS / ESM and TypeScript supported out of the box.

# Table of Contents
* [Usage](#usage)
* [Migrating from v5 to v6](#migrating-from-v5-to-v6)
* [Migrating from v4 to v5](#migrating-from-v4-to-v5)
* [Using the createKeyv function](#using-the-createkeyv-function)
* [Using the createKeyvNonBlocking function](#using-the-createkeyvnonblocking-function)
* [Namespaces](#namespaces)
* [Fixing Double Prefixing of Keys](#fixing-double-prefixing-of-keys)
* [Using Generic Types](#using-generic-types)
* [Performance Considerations](#performance-considerations)
* [Expiration and TTL](#expiration-and-ttl)
* [High Memory Usage on Redis Server](#high-memory-usage-on-redis-server)
* [Gracefully Handling Errors and Timeouts](#gracefully-handling-errors-and-timeouts)
* [Using Cacheable with Redis](#using-cacheable-with-redis)
* [Clustering](#clustering)
* [Sentinel](#sentinel)
* [TLS Support](#tls-support)
* [Redis Cloud](#redis-cloud)
* [Amazon ElastiCache](#amazon-elasticache)
* [Upstash](#upstash)
* [Azure Managed Redis and Azure Cache for Redis](#azure-managed-redis-and-azure-cache-for-redis)
* [Google Cloud Memorystore](#google-cloud-memorystore)
* [Dragonfly](#dragonfly)
* [KiviDB](#kividb)
* [Keyv Redis Options](#keyv-redis-options)
* [API](#api)
* [Events](#events)
* [Migrating from v3 to v4](#migrating-from-v3-to-v4)
* [About Redis Sets and its Support in v4](#about-redis-sets-and-its-support-in-v4)
* [Using with NestJS](#using-with-nestjs)
* [Benchmarks](#benchmarks)
* [License](#license)

# Installation

```bash
npm install --save keyv @keyv/redis
```

# Usage

Here is a standard use case where we implement `Keyv` and `@keyv/redis`:

```js
import Keyv from 'keyv';
import KeyvRedis from '@keyv/redis';

const keyv = new Keyv(new KeyvRedis('redis://user:pass@localhost:6379'));
keyv.on('error', handleConnectionError);
```

Here is the same example but with the `Keyv` instance created with the `createKeyv` function:

```js
import { createKeyv } from '@keyv/redis';

const keyv = createKeyv('redis://user:pass@localhost:6379');
```

You only have to import the `@keyv/redis` library if you are using the `createKeyv` function. 🎉 Otherwise, you can import `Keyv` and `@keyv/redis` independently.

Here you can pass in the Redis options directly:

```js
import Keyv from 'keyv';
import KeyvRedis from '@keyv/redis';

const uri = "redis://localhost:6379";

// NOTE: please use the settings that you need to configure. Check out Keyv Redis Options section
const options = {
  namespace: "test",
  namespaceSeparator: "->",
  clearBatchSize: 100,
  useUnlink: true,
  noNamespaceAffectsAll: true,
};

const keyvRedis = new KeyvRedis(uri, options);

const keyv = new Keyv(keyvRedis);
```

Or you can create a new Redis instance and pass it in with `KeyvOptions` such as setting the `store`:

```js
import Keyv from 'keyv';
import KeyvRedis, { createClient } from '@keyv/redis';

const redis = createClient({ url: 'redis://user:pass@localhost:6379' });
const keyvRedis = new KeyvRedis(redis);
const keyv = new Keyv({ store: keyvRedis});
```

# Migrating from v5 to v6

`@keyv/redis` v6 tracks Keyv's shared version. The adapter already implemented the v6 storage contract (`capabilities.expires`); these are the redis-specific things to know:

* **`@redis/client` is now v6.** `createClient`, `createCluster`, and `createSentinel` are still exported from this package. `createClient` takes a `RedisClientOptions` object (`{ url: 'redis://...' }`), not a URI string.
* **Adapters receive absolute `expires`, not relative `ttl`.** When you call `keyv.set(key, value, 1000)`, Keyv converts that millisecond ttl to a Unix-ms deadline and passes it to the adapter. Direct adapter calls should pass `expires` (`Date.now() + ttl`), not a relative ttl.
* **Keyv no longer prefixes keys.** Namespacing lives on the adapter (`namespace` + `namespaceSeparator`, default `::`). You do not need `useKeyPrefix: false` — that option was removed from Keyv.
* **`keyPrefixSeparator` is now `namespaceSeparator`.** The option, getter, and setter were renamed to match the other adapters. In plain JavaScript the old option is ignored and the store uses `::`, so rename it wherever you set it. The adapter emits the Node.js warning `KEYV_REDIS_KEY_PREFIX_SEPARATOR` once per process when it gets the old option.
* **Keys written by v5 need matching settings.** v5's default setup, `new Keyv(new KeyvRedis(uri))`, applied its default `keyv` namespace twice, once in Keyv and once in the adapter, so `foo` was stored as `keyv::keyv:foo`. Read those keys with `new Keyv(new KeyvRedis(uri, { namespaceSeparator: '::keyv:' }), { namespace: 'keyv' })`. The [v5 to v6 migration guide](https://keyv.org/docs/migration/v5-to-v6/#the-default-keyv-namespace-was-removed) lists the settings for other v5 setups.
* **`createKeyv` accepts cluster and sentinel options** the same way the `KeyvRedis` constructor does.
* **A failure is reported once.** When the adapter rejects because of `throwOnConnectError` or `throwOnErrors`, it no longer also emits `error`. A failed connection rejects with the connection error as the rejection's `cause`. See [Gracefully Handling Errors and Timeouts](#gracefully-handling-errors-and-timeouts).

# Migrating from v4 to v5

The major change from v4 to v5 is that we are now using v5 of the `@redis/client` library which has a new API. This means that some methods have changed but it should be a drop-in replacement for most use cases.

# Keyv Redis Options

You can pass in options to the `KeyvRedis` constructor. Here are the available options:

```typescript
export type KeyvRedisOptions = {
	/**
	 * Namespace for the current instance.
	 */
	namespace?: string;
	/**
	 * Separator to use between namespace and key.
	 */
	namespaceSeparator?: string;
	/**
	 * Number of keys to delete in a single batch.
	 */
	clearBatchSize?: number;
	/**
	 * Enable Unlink instead of using Del for clearing keys. This is more performant but may not be supported by all Redis versions.
	 */
	useUnlink?: boolean;

	/**
	 * Whether to allow clearing all keys when no namespace is set.
	 * If set to true and no namespace is set, iterate() will return all keys.
	 * @default false
	 */
	noNamespaceAffectsAll?: boolean;

	/**
	 * Throw an error if the client is not connected when trying to connect. By default this is
	 * `true` so a failed Redis connection throws.
	 * @default true
	 */
	throwOnConnectError?: boolean;

	/**
	 * Throw an error if any operation fails. When `false`, failures emit an `error` event
	 * and return no-op responses (`undefined` for gets, `false` for writes/deletes).
	 * @default false
	 */
	throwOnErrors?: boolean;

	/**
	 * Timeout in milliseconds for the full connect handshake (TCP plus Redis HELLO / AUTH).
	 * When undefined, the Redis client default is used. If set, a connection that does not
	 * succeed within this time throws, the in-flight attempt is aborted, and leftover sockets
	 * are not left open. Aborting destroys the client, which rejects the commands it had
	 * queued: a client you passed in connects again on the next operation, and a client Keyv
	 * constructed is replaced. When Keyv constructs the client, this is also passed as
	 * `socket.connectTimeout` unless that option is already set. Auto-reconnect is disabled
	 * unless you pass `socket.reconnectStrategy`. A TCP connect that is still pending can't be
	 * aborted, so on a client you pass in, set `socket.connectTimeout` no higher than this.
	 * @default undefined
	 */
	connectionTimeout?: number;
};
```
You can pass these options when creating a new `KeyvRedis` instance:

```js
import Keyv from 'keyv';
import KeyvRedis from '@keyv/redis';

const keyvRedis = new KeyvRedis('redis://user:pass@localhost:6379', {
  namespace: 'my-namespace',
  namespaceSeparator: ':',
  clearBatchSize: 1000,
  useUnlink: true,
  noNamespaceAffectsAll: false,
  connectionTimeout: 200
});

const keyv = new Keyv({ store: keyvRedis });
```

You can also set these options after the fact by using the `KeyvRedis` instance properties:

```js
import {createKeyv} from '@keyv/redis';

const keyv = createKeyv('redis://user:pass@localhost:6379');
keyv.store.namespace = 'my-namespace';
```

See [API](#api) for the full property and method list. Missing keys and swallowed errors return `undefined` (never `null`). Events are emitted through [Hookified](https://hookified.org) — see [Events](#events).

# Using the `createKeyv` function

The `createKeyv` function is a convenience function that creates a new `Keyv` instance with the `@keyv/redis` store. It applies `namespace` on both Keyv and the adapter so keys are prefixed once. Here is an example of how to use it:

```js
import { createKeyv } from '@keyv/redis';
const keyv = createKeyv('redis://user:pass@localhost:6379');
```

To use a namespace you can do it here and this will set Keyv up correctly to avoid the double namespace issue:

```js
import { createKeyv } from '@keyv/redis';
const keyv = createKeyv('redis://user:pass@localhost:6379', {namespace: 'my-namespace'});
```

# Using the `createKeyvNonBlocking` function

The `createKeyvNonBlocking` function is a convenience function that creates a new `Keyv` instance with the `@keyv/redis` store. It does what `createKeyv` does but also turns off the adapter's `throwOnConnectError` and `throwOnErrors`, the Redis offline queue, and the reconnect strategy, so that when used as a secondary cache in libraries such as [cacheable](https://npmjs.org/package/cacheable) it does not block the primary cache. This is useful when you want to use Redis as a secondary cache and do not want to block the primary cache on connection errors or timeouts when using `nonBlocking`. Concurrent operations share the in-flight Redis connect so they are not dropped while the client is still opening. Here is an example of how to use it:

```js
import { createKeyvNonBlocking } from '@keyv/redis';
const keyv = createKeyvNonBlocking('redis://user:pass@localhost:6379');
keyv.on('error', (error) => console.error('Redis error', error));
```

As with any Keyv instance, attach an `error` listener so a failed operation returns a fallback value instead of rejecting. See [Gracefully Handling Errors and Timeouts](#gracefully-handling-errors-and-timeouts).

With a URI or client options, `createKeyvNonBlocking` creates the client with the offline queue and reconnect already off. When Redis is down, an operation fails as soon as its connection attempt does and returns its fallback value, instead of waiting for Redis to come back. A refused connection fails immediately. A host that doesn't respond waits for the socket's `connectTimeout` (5 seconds by default), which the `connectionTimeout` option can shorten.

node-redis fixes a client's reconnect strategy when the client is created, so a client you pass in keeps its own. Create it with `socket: { reconnectStrategy: false }` to get the same behavior. Its offline queue is still turned off:

```js
import { createClient, createKeyvNonBlocking } from '@keyv/redis';
const client = createClient({ url: 'redis://localhost:6379', socket: { reconnectStrategy: false } });
const keyv = createKeyvNonBlocking(client);
```

Cluster and sentinel connections keep their own offline queue and reconnect settings. Only the throw settings change.

# Namespaces

By default namespacing is turned off, this is done because it causes much more memory / performance usage for Redis.

Redis does **not** treat colons (`:`) or namespaces as special—there are no hierarchical keys or namespace mechanics internally. The dramatic memory savings you see when removing prefixes like `namespace:` come from one thing: **key length**. Redis stores every key as a full string in memory, wrapped in an SDS structure and allocated by jemalloc. Longer keys (e.g., `namespace:key123`) fall into larger jemalloc size classes, require more bytes for the SDS header, and cause more fragmentation. Shorter keys (e.g., `key123`) fit into much smaller slabs, pack tightly, and result in far more stable and predictable memory usage.

This means the colon is not the issue—**the extra characters are.** A key that goes from ~18 bytes to ~6 bytes can use *half the memory per key* once overhead, allocator classes, and fragmentation are considered. Multiply that by hundreds of thousands or millions of keys, and memory usage becomes significantly smaller and much more stable simply because the keys are shorter.

## How to use Namespaces

You can set a namespace for your keys. This is useful if you want to manage your keys in a more organized way. Here is an example of how to set a `namespace` with the `store` option:

```js
import Keyv from 'keyv';
import KeyvRedis, { createClient } from '@keyv/redis';

const redis = createClient({ url: 'redis://user:pass@localhost:6379' });
const keyvRedis = new KeyvRedis(redis);
const keyv = new Keyv({ store: keyvRedis, namespace: 'my-namespace' });
```

To make this easier, you can use the `createKeyv` function which will automatically set the `namespace` option to the `KeyvRedis` instance:

```js
import { createKeyv } from '@keyv/redis';
const keyv = createKeyv('redis://user:pass@localhost:6379', { namespace: 'my-namespace' });
```

This will prefix all keys with `my-namespace::` (the default `namespaceSeparator` is `::`). You can also set the namespace after the fact:

```js
keyv.namespace = 'my-namespace';
```

`clear()` and `iterator()` only touch keys that start with the namespace and separator (`my-namespace::`). Both are matched literally, so `*`, `?`, `[`, `]` and `\` in them have no special meaning to `SCAN`: clearing `tenant*` leaves `tenant-prod` alone. Clearing `my-namespace` does also clear a namespace that extends it with the separator, such as `my-namespace::archive`, because a key can contain the separator too. Keep the separator out of namespace names if you need them kept apart.

NOTE: If you plan to do many clears or deletes, it is recommended to read the [Performance Considerations](#performance-considerations) section.

# Fixing Double Prefixing of Keys

In v6, Keyv does not prefix keys. The Redis adapter owns namespacing, so this:

```js
import Keyv from 'keyv';
import KeyvRedis from '@keyv/redis';

const keyv = new Keyv(new KeyvRedis('redis://user:pass@localhost:6379'), { namespace: 'my-namespace' });
```

stores keys as `my-namespace::key`. `createKeyv` does the same wiring for you:

```js
import { createKeyv } from '@keyv/redis';
const keyv = createKeyv('redis://user:pass@localhost:6379', { namespace: 'my-namespace' });
```

If you are upgrading from v5, drop `useKeyPrefix` — it no longer exists. Do not also set Redis client's `keyPrefix`; use the adapter `namespace` instead so `SCAN`/`clear`/`iterator` stay in sync.

## Using Generic Types

When initializing `KeyvRedis`, you can specify the type of the values you are storing and you can also specify types when calling methods:

```typescript
import Keyv from 'keyv';
import KeyvRedis, { createClient } from '@keyv/redis';


type User = {
  id: number
  name: string
}

const redis = createClient({ url: 'redis://user:pass@localhost:6379' });

const keyvRedis = new KeyvRedis<User>(redis);
const keyv = new Keyv({ store: keyvRedis });

await keyv.set("user:1", { id: 1, name: "Alice" })
const user = await keyv.get("user:1")
console.log(user.name) // 'Alice'

// specify types when calling methods
const user = await keyv.get<User>("user:1")
console.log(user.name) // 'Alice'
```

# Performance Considerations

With namespaces being prefix based it is critical to understand some of the performance considerations we have made:
* `clear()` - We use the `SCAN` command to iterate over keys. This is a non-blocking command that is more efficient than `KEYS`. In addition we are using `UNLINK` by default instead of `DEL`. Even with that if you are iterating over a large dataset it can still be slow. It is highly recommended to use the `namespace` option to limit the keys that are being cleared and if possible to not use the `clear()` method in high performance environments. If you don't set namespaces, you can enable `noNamespaceAffectsAll` to clear all keys using the `FLUSHDB` command which is faster and can be used in production environments.

* `delete()` - By default we are now using `UNLINK` instead of `DEL` for deleting keys. This is a non-blocking command that is more efficient than `DEL`. If you are deleting a large number of keys it is recommended to use the `deleteMany()` method instead of `delete()`.

* `clearBatchSize` - The `clearBatchSize` option is set to `1000` by default. This is because Redis has a limit of 1000 keys that can be deleted in a single batch. If no namespace is defined and noNamespaceAffectsAll is set to `true` this option will be ignored and the `FLUSHDB` command will be used instead.

* `useUnlink` - This option is set to `true` by default. This is because `UNLINK` is a non-blocking command that is more efficient than `DEL`. If you are not using `UNLINK` and are doing a lot of deletes it is recommended to set this option to `true`.

* `setMany`, `getMany`, `deleteMany` - These methods are more efficient than their singular counterparts. These will be used by default in the `Keyv` library such as when using `keyv.delete(string[])` it will use `deleteMany()`.

If you want to see even better performance please see the [Using Cacheable with Redis](#using-cacheable-with-redis) section as it has non-blocking and in-memory primary caching that goes along well with this library and Keyv.

# Expiration and TTL

Keyv hands this adapter an **absolute** expiry — a Unix timestamp in milliseconds — computed once on the Keyv host. The adapter writes it to Redis with `SET ... PXAT`, the absolute-expiry option. Because the deadline is absolute, it is immune to clock skew and to any latency between Keyv computing the expiry and Redis receiving the command: a key set to expire at `T` expires at `T` no matter how long the write takes to arrive.

`PXAT` was added in **Redis 6.2**. For older servers the adapter automatically falls back to the relative `PX` option (the remaining lifetime in milliseconds):

* On the **first** expiring write, the adapter runs `INFO server` once, parses `redis_version`, and caches whether the server is 6.2+. Every later write reuses that cached answer, so detection costs one `INFO` round-trip per connection, not per write.
* **6.2 or newer** → the write uses `PXAT: expires` (absolute).
* **Older than 6.2** → the write uses `PX: max(1, expires - Date.now())` (relative, computed at write time). An expiry already in the past becomes `PX: 1` because Redis rejects `SET ... PX 0`.
* If the version **cannot be determined** — for example a cluster where `INFO` isn't directly available, or a transient error reading it — the adapter assumes `PXAT` is supported, since such deployments are overwhelmingly modern. The cached result means it won't keep retrying `INFO` on every write.

The same detection and fallback apply to `setMany`, including the per-hash-slot grouping used in cluster mode. No configuration is required; you always call `keyv.set(key, value, ttl)` with a relative millisecond `ttl` (or rely on the `ttl` option) and the adapter chooses the correct Redis option for your server.

The relative `PX` fallback re-derives the remaining lifetime store-side, so on pre-6.2 servers a large write-to-Redis latency could in theory shorten the effective TTL by that latency. On 6.2+ (`PXAT`) there is no such window. If you need the skew-immune absolute behaviour, run Redis 6.2 or later.

# High Memory Usage on Redis Server

This is because we are using `UNLINK` by default instead of `DEL`. This is a non-blocking command that is more efficient than `DEL` but will slowly remove the memory allocation. 

If you are deleting or clearing a large number of keys you can disable this by setting the `useUnlink` option to `false`. This will use `DEL` instead of `UNLINK` and should reduce the memory usage.

```js
const keyv = new Keyv(new KeyvRedis('redis://user:pass@localhost:6379', { useUnlink: false }));
// Or
keyv.store.useUnlink = false;
```

# Gracefully Handling Errors and Timeouts

Attach an `error` listener to the Keyv instance when you use `@keyv/redis`. Keyv handles errors the way a Node.js `EventEmitter` does: when an operation fails, it emits `error`, and then

- **with a listener attached**, the operation returns a fallback value, such as `undefined` from `get` or `false` from `set`;
- **with no listener attached**, the operation rejects with the error.

The Redis client also reports connection problems as `error` events outside any Keyv call, for example when a connection drops. Keyv forwards these to its own `error` event. With no listener attached, such an error is thrown with no call to catch it, which can crash your process.

```js
import Keyv from 'keyv';
import KeyvRedis from '@keyv/redis';
const keyv = new Keyv(new KeyvRedis('redis://user:pass@localhost:6379'));
keyv.on('error', (error) => {
  console.error('error', error);
});
```

See [Error Handling](https://github.com/jaredwray/keyv/tree/main/core/keyv#error-handling) in the Keyv README for the fallback value each method returns.

The adapter has its own options that decide whether `KeyvRedis` rejects or reports a failure as an `error` event:

- `throwOnConnectError` (default `true`): reject when the connection fails, with the connection error as the rejection's `cause`. When it is `false`, the adapter emits the connection error as an `error` event instead.
- `throwOnErrors` (default `false`): reject when an operation fails. When it is `false`, the adapter emits `error` and returns a no-op value on `get`, `getMany`, `set`, `setMany`, `delete`, and `deleteMany` if the connection is lost.

The adapter reports each failure once: when it rejects, it does not also emit `error`. Used through Keyv, a rejection from the adapter is handled by the rule above: Keyv emits `error`, then returns a fallback value if a listener is attached or rejects if none is.

There is a default `Reconnect Strategy` if you pass in just a `uri` connection string we will automatically create a Redis client for you with the following reconnect strategy:

```typescript
export const defaultReconnectStrategy = (attempts: number): number | Error => {
	// Exponential backoff base: double each time, capped at 2s.
	// Parentheses make it clear we do (2 ** attempts) first, then * 100
	const backoff = Math.min((2 ** attempts) * 100, 2000);

	// Add random jitter of up to ±50ms to avoid thundering herds:
	const jitter = (Math.random() - 0.5) * 100;

	return backoff + jitter;
};
```

# Using Cacheable with Redis

If you are wanting to see even better performance with Redis, you can use [Cacheable](https://npmjs.org/package/cacheable) which is a multi-layered cache library that has in-memory primary caching and non-blocking secondary caching. Here is an example of how to use it with Redis:

```js
import KeyvRedis from '@keyv/redis';
import Cacheable from 'cacheable';

const secondary = new KeyvRedis('redis://user:pass@localhost:6379');

const cache = new Cacheable( { secondary } );
```

For even higher performance you can set the `nonBlocking` option to `true`:

```js
const cache = new Cacheable( { secondary, nonBlocking: true } );
```

This will make it so that the secondary does not block the primary cache and will be very fast. 🚀

> **Note:** `cacheable` 2 depends on Keyv v5 and wraps a store like this one in its own v5 `Keyv`. A v5 `Keyv` passes a relative `ttl` where a v6 adapter expects an absolute `expires`, so entries expire at the wrong time, usually at once. Check which Keyv version your `cacheable` needs with `npm view cacheable dependencies.keyv`, and keep this setup on v5 until it supports v6. See [Libraries That Embed Keyv v5](https://keyv.org/docs/migration/v5-to-v6/#libraries-that-embed-keyv-v5).

# Clustering

If you are using a Redis Cluster, you can pass in the `redisOptions` directly. Here is an example of how to do that:

```js
import Keyv from 'keyv';
import KeyvRedis, { createCluster } from '@keyv/redis';

const cluster = createCluster({
    rootNodes: [
      {
        url: 'redis://127.0.0.1:7000',
      },
      {
        url: 'redis://127.0.0.1:7001',
      },
      {
        url: 'redis://127.0.0.1:7002',
      },
    ],
});

const keyv = new Keyv({ store: new KeyvRedis(cluster) });
```

You can learn more about the `createCluster` function in the [documentation](https://github.com/redis/node-redis/blob/master/docs/clustering.md) at https://github.com/redis/node-redis/tree/master/docs.

# Sentinel

If you are using Sentinel to provide high availability for your Redis instances, you can pass in the sentinel options directly to the `KeyvRedis` constructor:

```js
import Keyv from 'keyv';
import KeyvRedis from '@keyv/redis';

const keyv = new Keyv({
  store: new KeyvRedis({
    name: 'mymaster',
    sentinelRootNodes: [
      { host: '127.0.0.1', port: 26379 },
      { host: '127.0.0.1', port: 26380 },
      { host: '127.0.0.1', port: 26381 },
    ],
  }),
});
```

For TypeScript users, the `RedisSentinelOptions` type is exported from the package:

```typescript
import KeyvRedis, { type RedisSentinelOptions } from '@keyv/redis';

const sentinelOptions: RedisSentinelOptions = {
  name: 'mymaster',
  sentinelRootNodes: [
    { host: '127.0.0.1', port: 26379 },
    { host: '127.0.0.1', port: 26380 },
    { host: '127.0.0.1', port: 26381 },
  ],
};

const keyvRedis = new KeyvRedis(sentinelOptions);
```

You can learn more about Sentinel configuration in the [documentation](https://github.com/redis/node-redis/blob/master/docs/sentinel.md) at https://github.com/redis/node-redis/tree/master/docs.

# TLS Support

Here is an example of how to use TLS using the `redisOptions`:

```js
import Keyv from 'keyv';
import KeyvRedis from '@keyv/redis';

const tlsOptions = {
    socket: {
      host: 'localhost',
      port: 6379,
      tls: true,  // Enable TLS connection
      rejectUnauthorized: false,  // Ignore self-signed certificate errors (for testing)
      
      // Alternatively, provide CA, key, and cert for mutual authentication
      ca: fs.readFileSync('/path/to/ca-cert.pem'),
      cert: fs.readFileSync('/path/to/client-cert.pem'),  // Optional for client auth
      key: fs.readFileSync('/path/to/client-key.pem'),    // Optional for client auth
    }
};

const keyv = new Keyv({ store: new KeyvRedis(tlsOptions) });
```

# Redis Cloud

You connect to Redis Cloud the same way you connect to any Redis server, with a URI or with Redis client options. `KeyvRedis` creates a client from a URI string. It passes an options object, unchanged except for `connectionTimeout` when you set it, to `createClient` from `@redis/client`. That means `url`, `username`, `password`, and every `socket` TLS option work exactly as documented for `@redis/client`. `createKeyv` accepts the same arguments.

## Endpoint and credentials

The database endpoint (host and port) is on the database's **Configuration** tab in the Redis Cloud console: in the **Access** section for Essentials databases, or the **General** section for Pro databases. By default the database has a user named `default`. To see its password, use **Default user** > **Configure** for an Essentials database, or the **Security** section of the **Configuration** tab for a Pro database. If you turned on role-based access control and turned off the default user, use the username and password of a data access role instead.

With TLS turned on, the URI uses the `rediss://` scheme (two `s`'s). Without `redis_ca.pem`, the URI below fails to connect when the database's certificate was issued by a Redis Cloud CA, so trust that CA as shown in [Trusting `redis_ca.pem`](#trusting-redis_capem).

```js
import Keyv from 'keyv';
import KeyvRedis from '@keyv/redis';

const url = new URL(`rediss://${process.env.REDIS_HOST}:${process.env.REDIS_PORT}`);
url.username = process.env.REDIS_USERNAME;
url.password = process.env.REDIS_PASSWORD;

const keyv = new Keyv(new KeyvRedis(url.toString()));
keyv.on('error', (error) => console.error('Redis error', error));
```

Set `REDIS_USERNAME`, `REDIS_PASSWORD`, `REDIS_HOST`, and `REDIS_PORT` from the console. The username is `default` unless you use a data access role. Setting `url.password` percent-encodes reserved URI characters such as `@`, `:`, `/`, and `#`, so pass the password as stored. A `redis://` URI connects without TLS, which a TLS-enabled database refuses.

## Turning on TLS

TLS is off by default. Turn it on from the **Security** section of the database's **Configuration** tab. It is available on paid Essentials and Pro plans, but not on the Free plan. Redis Cloud recommends TLS for any database reached over its public endpoint. Once TLS is on, every connection must use it.

## Trusting `redis_ca.pem`

Download the Redis Cloud CA bundle, `redis_ca.pem`, with **Download server certificate** on the database's **Configuration** tab, or from **Account Settings** > **Security**. The file holds several certificates, including Redis Cloud's own root CAs, which Node.js does not trust by default. Without the bundle, a `rediss://` URI checks the certificate only against Node.js's built-in CAs, which fails for databases whose certificates were issued by a Redis Cloud CA. Pass the whole file as `socket.ca`. Node.js loads every certificate in it.

```js
import fs from 'node:fs';
import Keyv from 'keyv';
import KeyvRedis from '@keyv/redis';

const url = new URL(`rediss://${process.env.REDIS_HOST}:${process.env.REDIS_PORT}`);
url.username = process.env.REDIS_USERNAME;
url.password = process.env.REDIS_PASSWORD;

const keyv = new Keyv(new KeyvRedis({
  url: url.toString(),
  socket: {
    tls: true,
    ca: fs.readFileSync('/path/to/redis_ca.pem'),
  },
}));
keyv.on('error', (error) => console.error('Redis error', error));
```

You can set the host, port, and credentials as separate options instead of a `url`. `password` here is the raw password, not percent-encoded, because it is not part of a URI:

```js
const keyv = new Keyv(new KeyvRedis({
  username: process.env.REDIS_USERNAME,
  password: process.env.REDIS_PASSWORD,
  socket: {
    host: process.env.REDIS_HOST,
    port: Number(process.env.REDIS_PORT),
    tls: true,
    ca: fs.readFileSync('/path/to/redis_ca.pem'),
  },
}));
```

Keep these points in mind:

- Leave `rejectUnauthorized` unset so Node.js verifies the certificate. The [TLS Support](#tls-support) sample sets it to `false`, which is only suitable for a local server with a self-signed certificate.
- Connect with the endpoint hostname from the console, not an IP address. The certificate check compares hostnames.
- `socket.tls` must match the URI scheme, so it must be `true` with `rediss://`. Otherwise `@redis/client` throws.
- A URI string gets the adapter's [`defaultReconnectStrategy`](#helpers). With an options object, `@redis/client` uses its own reconnect behavior unless you set `socket.reconnectStrategy`, for example to `defaultReconnectStrategy`, which you can import from `@keyv/redis`.

## Mutual TLS

If the database requires client authentication (**Mutual TLS** in the TLS settings), add the client certificate and private key you registered there to the same `socket` options:

```js
const keyv = new Keyv(new KeyvRedis({
  username: process.env.REDIS_USERNAME,
  password: process.env.REDIS_PASSWORD,
  socket: {
    host: process.env.REDIS_HOST,
    port: Number(process.env.REDIS_PORT),
    tls: true,
    ca: fs.readFileSync('/path/to/redis_ca.pem'),
    cert: fs.readFileSync('/path/to/client.crt'),
    key: fs.readFileSync('/path/to/client.key'),
  },
}));
```

Other hosted Redis services that give you a single, non-cluster endpoint follow the same pattern: a `rediss://` URI or `socket.tls: true`, plus the provider's CA certificate if Node.js doesn't already trust it. Services that run in cluster mode need cluster options instead, even when they show a single endpoint. Amazon ElastiCache Serverless is one of them; see [Amazon ElastiCache](#amazon-elasticache).

# Amazon ElastiCache

`@keyv/redis` connects to Amazon ElastiCache for Valkey and ElastiCache for Redis OSS, on node-based clusters and on Serverless caches. Valkey speaks the Redis protocol, so this adapter works with either engine. `KeyvRedis` passes an options object to `createCluster` from `@redis/client` when it has `rootNodes`, and to `createClient` otherwise, unchanged except for `connectionTimeout` when you set it. So `username`, `password`, `socket`, `defaults`, and `pingInterval` below are standard `@redis/client` options. `createKeyv` accepts the same arguments.

## Node-based or Serverless: which endpoint

The endpoints are on the cache's page in the ElastiCache console. Which one you use, and how you connect, depends on how the cache was created:

| Deployment | Endpoint | Connect with |
| --- | --- | --- |
| Node-based, cluster mode disabled | **Primary endpoint** | Client options or a URI |
| Node-based, cluster mode enabled | **Configuration endpoint** | Cluster options (`rootNodes`) |
| Serverless | **Endpoint** | Cluster options (`rootNodes`) |

- **Cluster mode disabled.** The primary endpoint always points to the current primary node, including after a failover, so use it for Keyv, which writes as well as reads. The reader endpoint only reaches read replicas, which reject writes, and a node endpoint stays with one node when its role changes. A cluster with a single node has no primary endpoint, so use the node's endpoint.
- **Cluster mode enabled.** The client sends `CLUSTER SLOTS` to the configuration endpoint to learn which shard owns which hash slots, then connects to each shard's primary.
- **Serverless.** A Serverless cache always runs in cluster mode and only supports cluster-mode clients. Its endpoint reports a single node that owns every hash slot, so `createCluster` opens one connection, but the cache still enforces cluster rules: a command or transaction whose keys are in different hash slots fails with `CROSSSLOT`. `KeyvRedis` splits `getMany`, `setMany`, `hasMany`, and `deleteMany` into one command per hash slot only when it is connected through `createCluster`. With a URI or client options, those calls fail with `CROSSSLOT`.

The Serverless endpoint takes connections on port 6379. Port 6380 serves reads from replicas. `@redis/client` only connects to the primaries that `CLUSTER SLOTS` lists unless you set `useReplicas: true`.

## TLS and `rediss://`

Serverless caches always encrypt connections with TLS. On a node-based cluster, TLS is the **Encryption in transit** setting, which both AUTH tokens and RBAC users require. With TLS on, connect with a `rediss://` URI (two `s`'s) or `socket.tls: true`. A plain `redis://` connection to a TLS endpoint fails.

ElastiCache certificates are issued through AWS Certificate Manager and chain to public certificate authorities that Node.js trusts by default. Unlike [Redis Cloud](#trusting-redis_capem), you don't pass a `ca`. Leave `rejectUnauthorized` unset so Node.js checks the certificate, and connect with the endpoint hostname, not an IP address, so the hostname check passes. ElastiCache doesn't support mutual TLS, so there is no client certificate to configure.

## AUTH token or RBAC user

ElastiCache has two ways to require a password:

- **AUTH token** (node-based clusters only). A single password that you set when you choose **Valkey AUTH default user access** or **Redis OSS AUTH default user access** as the cluster's access control. Connect with `password` set to the token and no `username`, which authenticates as the `default` user.
- **Role-based access control (RBAC)** (Valkey 7.2 and later, Redis OSS 6.0 and later, and the only option for Serverless). Create a user in **User management** with password authentication and an access string, add it to a user group in **User group management**, and assign the group to the cache. Connect with the user's **user name** (not its user ID) as `username` and one of its passwords as `password`.

An RBAC user needs to read and write Keyv's keys and run `SCAN`, which `clear()` and `iterator()` use. The access string `on ~* +@all` allows every command on every key. To limit a user to one Keyv namespace, set `namespace` on the Keyv instance or as `KeyvRedis`'s second argument. It is not a client option, so putting it next to `username` or in `defaults` does nothing. With the default separator, the namespace `cache` stores keys as `cache::<key>`, which the pattern in `on ~cache::* +@all` matches. Keep access strings in the ElastiCache configuration. They can't contain passwords, so keep the password itself in an environment variable or AWS Secrets Manager.

Redis OSS adds a user named `default` to every user group. That user can run every command on every key and has no password, so a key pattern on your own user is not the only access to the cache until you replace `default` with a disabled user or one that has a password. A Valkey user group turns this `default` user off.

A node-based cluster without access control, or a Serverless cache without a user group, lets anyone who can reach the endpoint connect as `default` with no password. Only the network rules in [VPC and security groups](#vpc-and-security-groups) protect it. Serverless caches with a public endpoint require IAM authentication, which uses short-lived tokens instead of a password and isn't covered here.

## Node-based cluster with cluster mode disabled

Connect to the primary endpoint with client options:

```ts
import Keyv from 'keyv';
import KeyvRedis from '@keyv/redis';

const keyv = new Keyv(new KeyvRedis({
  username: process.env.ELASTICACHE_USERNAME,
  password: process.env.ELASTICACHE_PASSWORD,
  socket: {
    host: process.env.ELASTICACHE_HOST,
    port: Number(process.env.ELASTICACHE_PORT ?? 6379),
    tls: true,
  },
}));
keyv.on('error', (error) => console.error('ElastiCache error', error));

await keyv.set('greeting', 'hello', 60_000);
console.log(await keyv.get('greeting')); // 'hello'
await keyv.disconnect();
```

Set `ELASTICACHE_HOST` to the primary endpoint without the port, such as `master.my-cache.abc123.use1.cache.amazonaws.com`. Set `ELASTICACHE_USERNAME` and `ELASTICACHE_PASSWORD` for an RBAC user, or only `ELASTICACHE_PASSWORD` for an AUTH token.

A URI works too. Setting `url.password` percent-encodes reserved characters such as the `#` an AUTH token may contain, so pass the password as stored:

```ts
const url = new URL(`rediss://${process.env.ELASTICACHE_HOST}:${process.env.ELASTICACHE_PORT ?? 6379}`);
url.username = process.env.ELASTICACHE_USERNAME ?? '';
url.password = process.env.ELASTICACHE_PASSWORD ?? '';

const keyv = new Keyv(new KeyvRedis(url.toString()));
```

## Cluster mode enabled and Serverless

Use cluster options for a node-based cluster with cluster mode enabled and for every Serverless cache. Put the endpoint in `rootNodes`, and the TLS setting and credentials in `defaults`:

```ts
import Keyv from 'keyv';
import KeyvRedis from '@keyv/redis';

const keyv = new Keyv(new KeyvRedis({
  rootNodes: [{ url: `rediss://${process.env.ELASTICACHE_HOST}:${process.env.ELASTICACHE_PORT ?? 6379}` }],
  defaults: {
    username: process.env.ELASTICACHE_USERNAME,
    password: process.env.ELASTICACHE_PASSWORD,
    socket: { tls: true },
  },
}));
keyv.on('error', (error) => console.error('ElastiCache error', error));

await keyv.setMany([
  { key: 'user:1', value: 'Ada' },
  { key: 'user:2', value: 'Grace' },
]);
console.log(await keyv.getMany(['user:1', 'user:2'])); // ['Ada', 'Grace']
await keyv.disconnect();
```

Set `ELASTICACHE_HOST` to the configuration endpoint, such as `clustercfg.my-cache.abc123.use1.cache.amazonaws.com`, or the Serverless endpoint, such as `my-cache-abc123.serverless.use1.cache.amazonaws.com`. For a Serverless cache without a user group, leave out `username` and `password`.

- `@redis/client` only uses `rootNodes` to connect to the endpoint and read the slot map. It creates the connections to the shards from `defaults` plus the host and port that `CLUSTER SLOTS` returns, so TLS and credentials only in `rootNodes` aren't used for them. Put them in `defaults`.
- `socket.tls` in `defaults` matches the `rediss://` scheme in `rootNodes`. If they disagree, `@redis/client` throws.
- `@redis/client` connects to each node by the hostname ElastiCache reports, so the certificate hostname check passes without any address mapping.

## Failover and unresponsive nodes

During a failover or node replacement, ElastiCache closes connections, and `@redis/client` reconnects. Commands sent before a connection drops reject, and a Keyv instance with an `error` listener returns its fallback value for them, such as `undefined` from `get`.

A node that stops responding while its TCP connection stays open is harder to notice. `@redis/client` gives each command a timeout (`commandOptions.timeout`, 5 seconds by default), but that timeout only covers the time before the command is written to the socket, for example while the client reconnects. Once the command is written, the command timeout does not limit how long the client waits for a reply.

`socket.socketTimeout` is the idle timeout on the socket. It closes the connection after that many milliseconds with no data sent or received, and commands waiting on it reject with a socket timeout error. A command that has already been written, with nothing else going out, hits this when the node goes quiet. Node.js counts a write as activity, and `pingInterval` writes `PING` on a timer, so each ping refreshes `socketTimeout` even when the node never replies. Leave `pingInterval` unset when you want `socketTimeout` to bound a silent node. It is useful on its own for a server that closes idle clients. ElastiCache's default parameter group leaves idle connections open (`timeout` is `0`).

`socket.reconnectStrategy` decides whether to reconnect after the socket closes. `@redis/client`'s own strategy does not reconnect after a socket timeout, which leaves a cluster's node connection closed until you restart the client. Pass `defaultReconnectStrategy`, which `@keyv/redis` exports and uses for URI strings. It waits and retries after a socket timeout too.

For a cluster or Serverless cache, both settings go in `defaults`:

```ts
import Keyv from 'keyv';
import KeyvRedis, { defaultReconnectStrategy } from '@keyv/redis';

const keyv = new Keyv(new KeyvRedis({
  rootNodes: [{ url: `rediss://${process.env.ELASTICACHE_HOST}:${process.env.ELASTICACHE_PORT ?? 6379}` }],
  defaults: {
    username: process.env.ELASTICACHE_USERNAME,
    password: process.env.ELASTICACHE_PASSWORD,
    socket: {
      tls: true,
      socketTimeout: 3000,
      reconnectStrategy: defaultReconnectStrategy,
    },
  },
}));
keyv.on('error', (error) => console.error('ElastiCache error', error));
```

For a cluster with cluster mode disabled, put `socketTimeout` and `reconnectStrategy` in `socket`. If Keyv is a cache in front of another data source and should never hold up a request, also see [Using the `createKeyvNonBlocking` function](#using-the-createkeyvnonblocking-function) and [Gracefully Handling Errors and Timeouts](#gracefully-handling-errors-and-timeouts).

## VPC and security groups

Node-based clusters run in subnets of your VPC, and Serverless caches with the VPC connection type are reached through VPC endpoints in subnets you choose. They have no public address, so your application must run in the same VPC or in a network connected to it, for example through VPC peering, AWS Transit Gateway, or a VPN. An AWS Lambda function must be attached to the VPC. Serverless caches running Valkey 9.0 or later can use a public endpoint instead, which requires IAM authentication and TLS 1.3.

The cache's security group must allow inbound TCP from your application:

- **Node-based clusters:** port 6379, or the port you chose when you created the cluster.
- **Serverless:** ports 6379 and 6380. AWS recommends opening 6380 even if you don't read from replicas, because some clients connect to it anyway.

Use your application's security group as the rule's source rather than a CIDR range, so the rule follows the application as its addresses change. When a security group or route blocks the connection, the connection attempt waits for `socket.connectTimeout` (5 seconds by default) and then fails, and the adapter rejects or emits `error` as described in [Gracefully Handling Errors and Timeouts](#gracefully-handling-errors-and-timeouts). Set the adapter's `connectionTimeout` option to fail sooner. When Keyv builds the client, that value is also written to `socket.connectTimeout`, and `socket.reconnectStrategy` is set to `false` unless you already passed one. Pair it with the `reconnectStrategy` in [Failover and unresponsive nodes](#failover-and-unresponsive-nodes) when the client should reconnect after a later disconnect.

# Upstash

`@keyv/redis` connects to Upstash Redis over TCP, the Redis protocol, like any other Redis server. Use a URI or client options. `KeyvRedis` creates a client from a URI string, and passes an options object to `createClient` from `@redis/client`, unchanged except for `connectionTimeout` when you set it. So `url`, `socket`, and `pingInterval` below are standard `@redis/client` options. `createKeyv` accepts the same arguments. Upstash's [Connect Your Client](https://upstash.com/docs/redis/howto/connectclient) page is the reference for the provider details below.

`@keyv/redis` doesn't speak Upstash's HTTP REST API. It can't run where Node.js sockets aren't available, such as Cloudflare Workers, Vercel Edge Functions, and other edge runtimes. For those runtimes, use [`@keyv/upstash`](https://github.com/jaredwray/keyv/tree/main/storage/upstash). See [Edge and serverless runtimes](#edge-and-serverless-runtimes).

## Endpoint and token

Open the database in the Upstash Console. The **Connect** section's **TCP** tab shows the endpoint, the port, and a connection string. The console shows a **Token** and no separate password: the token is the password of the `default` user. The `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` values in the same section are for HTTP clients, not for `@keyv/redis`.

TLS is always on for Upstash Redis and can't be turned off, so the URI uses the `rediss://` scheme (two `s`'s):

```js
import Keyv from 'keyv';
import KeyvRedis from '@keyv/redis';

const url = new URL(`rediss://${process.env.UPSTASH_REDIS_HOST}:${process.env.UPSTASH_REDIS_PORT ?? 6379}`);
url.username = 'default';
url.password = process.env.UPSTASH_REDIS_TOKEN;

const keyv = new Keyv(new KeyvRedis(url.toString()));
keyv.on('error', (error) => console.error('Upstash error', error));

await keyv.set('greeting', 'hello', 60_000);
console.log(await keyv.get('greeting')); // 'hello'
await keyv.disconnect();
```

Set `UPSTASH_REDIS_HOST` to the endpoint without the port, and `UPSTASH_REDIS_TOKEN` to the token. You can also keep the whole `rediss://default:<token>@<endpoint>:<port>` string from the **TCP** tab in one environment variable and pass it as the URI.

Keep these points in mind:

- A `redis://` URI connects without TLS, and Upstash resets the connection. Upstash's [ECONNRESET troubleshooting](https://upstash.com/docs/redis/troubleshooting/econn_reset) page covers this.
- Upstash's own Node.js example connects with a plain `rediss://` URI and no CA file, so you don't pass a `ca`. Leave `rejectUnauthorized` unset so Node.js verifies the certificate, and connect with the endpoint hostname, not an IP address.
- The **Read-Only Token** option switches the connection string to the `default_ro` user. Keyv writes as well as reads, so use the `default` user, or an ACL user that can run the commands Keyv sends, including `SCAN` for `clear()` and `iterator()`.

## Standalone, not cluster

Upstash [does not support sharding](https://upstash.com/docs/redis/help/faq), so a database is one endpoint that you reach with a URI or client options. Don't pass `rootNodes` or a client from `createCluster`. `KeyvRedis` sends `getMany`, `setMany`, `hasMany`, and `deleteMany` as one command or transaction each, which a standalone server accepts across any keys.

A [Global Database](https://upstash.com/docs/redis/features/globaldatabase) still has a single endpoint. Upstash sends writes to the primary region and can serve reads from a read region, and replication is eventually consistent, so a `get` right after a `set` can briefly return the old value or `undefined`.

## Idle connections and reconnecting

A `KeyvRedis` instance holds one long-lived TCP connection. Upstash doesn't document a fixed idle timeout, but the connection can still close: Upstash notes that clients may disconnect and reconnect when you upgrade the database, and a NAT gateway or load balancer between your application and Upstash can drop a connection that has been quiet. These `@redis/client` settings help:

- **TCP keepalive** is on by default in `@redis/client` (`socket.keepAlive`), and the first probe goes out after 30 seconds of silence (`socket.keepAliveInitialDelay`, `30000`).
- **`pingInterval`** sends `PING` on that interval, in milliseconds, so the connection carries traffic even when Keyv doesn't. Upstash's [billing page](https://upstash.com/docs/redis/overall/billing) lists `PING` among the commands it doesn't bill.
- **`socket.reconnectStrategy`** decides whether to reconnect after the connection closes. A URI string gets the adapter's [`defaultReconnectStrategy`](#helpers). With an options object, `@redis/client` uses its own strategy, which doesn't reconnect after a socket timeout. Pass `defaultReconnectStrategy`, which `@keyv/redis` exports, to reconnect in every case.

```js
import Keyv from 'keyv';
import KeyvRedis, { defaultReconnectStrategy } from '@keyv/redis';

const url = new URL(`rediss://${process.env.UPSTASH_REDIS_HOST}:${process.env.UPSTASH_REDIS_PORT ?? 6379}`);
url.username = 'default';
url.password = process.env.UPSTASH_REDIS_TOKEN;

const keyv = new Keyv(new KeyvRedis({
  url: url.toString(),
  pingInterval: 60_000,
  socket: {
    tls: true,
    reconnectStrategy: defaultReconnectStrategy,
  },
}));
keyv.on('error', (error) => console.error('Upstash error', error));
```

`connectionTimeout` is the second argument to `KeyvRedis` and to `createKeyv`, not a field of the client options. Putting it next to `url` or `pingInterval` does nothing: the adapter never reads it from there. When it is set, Keyv writes it to `socket.connectTimeout` unless that is already set, and sets `socket.reconnectStrategy` to `false` unless that is already set. A URI string has no reconnect strategy of its own to keep, so a URI plus `connectionTimeout` does not reconnect. The `defaultReconnectStrategy` a URI would otherwise get is replaced. To bound the handshake and still reconnect, pass client options with `reconnectStrategy` as the first argument and the adapter options as the second:

```js
import Keyv from 'keyv';
import KeyvRedis, { defaultReconnectStrategy } from '@keyv/redis';

const url = new URL(`rediss://${process.env.UPSTASH_REDIS_HOST}:${process.env.UPSTASH_REDIS_PORT ?? 6379}`);
url.username = 'default';
url.password = process.env.UPSTASH_REDIS_TOKEN;

const keyv = new Keyv(new KeyvRedis({
  url: url.toString(),
  pingInterval: 60_000,
  socket: {
    tls: true,
    reconnectStrategy: defaultReconnectStrategy,
  },
}, {
  connectionTimeout: 5_000,
}));
```

`socket.socketTimeout` is covered in [Failover and unresponsive nodes](#failover-and-unresponsive-nodes). Each `PING` refreshes it, so don't combine it with `pingInterval` when you rely on it to detect a server that stopped responding.

Commands sent while the client reconnects wait in its offline queue. If Keyv is a cache in front of another data source and shouldn't hold up a request, see [Using the `createKeyvNonBlocking` function](#using-the-createkeyvnonblocking-function) and [Gracefully Handling Errors and Timeouts](#gracefully-handling-errors-and-timeouts).

## Free tier and command limits

Upstash bills and limits by the number of commands, and commands sent over TCP count the same as REST requests. Check the [Pricing & Billing](https://upstash.com/docs/redis/overall/billing) page and the [pricing page](https://upstash.com/pricing/redis) for current numbers, since they change. When this guide was written, the free tier allowed one database with 250 MB of data and 500K commands a month, and every plan had a commands-per-second limit above which Upstash throttles requests.

How Keyv's operations count:

- `get`, `set`, `has`, and `delete` send one command each. Before its first `set` with a TTL or its first `setMany`, the adapter also sends `INFO server` once to check for `PXAT` support. Upstash doesn't bill `INFO`.
- `getMany` sends one `MGET`. `setMany`, `hasMany`, and `deleteMany` send a `MULTI`/`EXEC` transaction with one command per key, and Upstash bills a transaction of N commands as N + 2.
- `clear()` sends a `SCAN` for each batch of `clearBatchSize` keys plus an `UNLINK` (or `DEL`) for the keys it found. `iterator()` sends a `SCAN` and an `MGET` for each batch. On a large database, these add up.

What happens at a limit depends on which limit it is. The [FAQ](https://upstash.com/docs/redis/help/faq) says a database over its commands-per-second limit is throttled and the commands wait. The same page says commands past a free database's included requests return an exception, but that answer still names 10,000 requests a day, which is not the 500K monthly commands on the billing page. Use the billing page for the number. A pay-as-you-go database with a monthly budget is rate-limited once it reaches the budget. With an `error` listener attached, Keyv turns a failed command into a fallback value, such as `undefined` from `get`, as described in [Gracefully Handling Errors and Timeouts](#gracefully-handling-errors-and-timeouts).

Upstash's eviction is off by default, so a full database rejects writes. Turn eviction on in the console when you use the database only as a cache. See [Eviction](https://upstash.com/docs/redis/features/eviction).

## Edge and serverless runtimes

`@keyv/redis` uses Node.js sockets (`node:net` and `node:tls`) through `@redis/client`. It has no HTTP client, so it can't call Upstash's REST API, and it can't run in edge runtimes that don't provide those modules, including Cloudflare Workers, Vercel Edge Functions, and Fastly Compute. Upstash's client for those runtimes is [`@upstash/redis`](https://upstash.com/docs/redis/sdks/ts/overview). For those runtimes, use [`@keyv/upstash`](https://github.com/jaredwray/keyv/tree/main/storage/upstash). It is the Keyv adapter for `@upstash/redis`, and it is in this repository.

[`keyv-upstash`](https://github.com/mahdavipanah/keyv-upstash) is a third-party package that wraps `@upstash/redis` for Keyv. It isn't maintained in this repository, and its last publish predates Keyv v6. It isn't a supported way to reach Upstash from this adapter.

Serverless functions on Node.js, such as AWS Lambda, can use `@keyv/redis` over TCP. Create the Keyv instance once at module scope so warm invocations reuse its connection. Many concurrent instances each hold a connection, and Upstash rejects new ones with `ERR max concurrent connections exceeded` when a database reaches its connection limit. See [max concurrent connections](https://upstash.com/docs/redis/troubleshooting/max_concurrent_connections).

# Azure Managed Redis and Azure Cache for Redis

`@keyv/redis` connects to Azure Managed Redis and to Azure Cache for Redis like any other Redis server. `KeyvRedis` passes an options object to `createCluster` from `@redis/client` when it has `rootNodes`, and to `createClient` otherwise, unchanged except for `connectionTimeout` when you set it. So `password`, `socket`, `defaults`, `nodeAddressMap`, `pingInterval`, and `credentialsProvider` below are standard `@redis/client` options. `createKeyv` accepts the same arguments.

Azure Cache for Redis Basic, Standard, and Premium tiers retire on September 30, 2028, and the Enterprise and Enterprise Flash tiers on March 31, 2027. Microsoft recommends moving to Azure Managed Redis now. Use Azure Managed Redis for new caches. See [Migrating from Azure Cache for Redis](#migrating-from-azure-cache-for-redis).

## Host name, port, and client

| Service | Host name | Port | Connect with |
| --- | --- | --- | --- |
| Azure Managed Redis, OSS cluster policy | `<name>.<region>.redis.azure.net` | `10000`, plus shard ports in the `85XX` range | Cluster options (`rootNodes`) |
| Azure Managed Redis, Enterprise or Non-clustered policy | `<name>.<region>.redis.azure.net` | `10000` | A URI or client options |
| Azure Cache for Redis Basic, Standard, or Premium without clustering | `<name>.redis.cache.windows.net` | `6380` (TLS) or `6379` (non-TLS) | A URI or client options |
| Azure Cache for Redis Premium with clustering | `<name>.redis.cache.windows.net` | `6380` (TLS) or `6379` (non-TLS), plus shard ports in the `150XX` (TLS) or `130XX` (non-TLS) range | Cluster options (`rootNodes`) |

- **Azure Managed Redis** uses port `10000` for TLS and non-TLS connections. TLS is required by default, and a cache accepts one mode at a time. With the OSS cluster policy, the client also connects to each shard on a port in the `85XX` range. Those ports change over time, so don't hardcode them: the client reads them from the cluster. See [TLS configuration](https://learn.microsoft.com/en-us/azure/redis/tls-configuration) and [Use client tools](https://learn.microsoft.com/en-us/azure/redis/how-to-redis-cli-tool).
- **Azure Cache for Redis** uses port `6380` for TLS and `6379` for non-TLS. Non-TLS access is off by default on new caches. A clustered Premium cache uses the same host name and port as a non-clustered one, and the client connects to shards on `150XX` ports with TLS or `130XX` ports without it. The Enterprise and Enterprise Flash tiers use a `<name>.<region>.redisenterprise.cache.azure.net` host name and port `10000`, with the OSS or Enterprise cluster policy described for Azure Managed Redis. See [Use redis-cli](https://learn.microsoft.com/en-us/azure/azure-cache-for-redis/cache-how-to-redis-cli-tool) and [Scale an Azure Cache for Redis instance](https://learn.microsoft.com/en-us/azure/azure-cache-for-redis/cache-how-to-scale).

The cache's **Overview** page in the Azure portal shows the host name. For Azure Managed Redis, **Properties** also shows the clustering policy.

## Access keys

This guide's main examples authenticate with an access key, which you pass as the password with no username:

- **Azure Managed Redis:** **Settings** > **Authentication** > **Access keys**. Access key authentication is off by default on a new cache, so turn on **Access Keys Authentication** on that tab first. Either the primary or the secondary key works. See [Create an Azure Managed Redis instance](https://learn.microsoft.com/en-us/azure/redis/quickstart-create-managed-redis) and [Configure Azure Managed Redis](https://learn.microsoft.com/en-us/azure/redis/configure).
- **Azure Cache for Redis:** **Show access keys** on the **Overview** page, or **Settings** > **Authentication** > **Access keys**.

Microsoft recommends Microsoft Entra ID over access keys for both services. `@keyv/redis` supports it too; see [Microsoft Entra ID](#microsoft-entra-id).

## Enterprise or Non-clustered policy, and non-clustered Azure Cache for Redis

These caches have one endpoint. Connect with a `rediss://` URI (two `s`'s):

```js
import Keyv from 'keyv';
import KeyvRedis, { defaultReconnectStrategy } from '@keyv/redis';

const url = new URL(`rediss://${process.env.AZURE_REDIS_HOST}:${process.env.AZURE_REDIS_PORT ?? 10000}`);
url.password = process.env.AZURE_REDIS_ACCESS_KEY;

const keyv = new Keyv(new KeyvRedis({
  url: url.toString(),
  pingInterval: 60_000,
  socket: {
    tls: true,
    reconnectStrategy: defaultReconnectStrategy,
  },
}));
keyv.on('error', (error) => console.error('Azure Redis error', error));

await keyv.set('greeting', 'hello', 60_000);
console.log(await keyv.get('greeting')); // 'hello'
await keyv.disconnect();
```

Set `AZURE_REDIS_HOST` to the host name without the port, `AZURE_REDIS_PORT` to `6380` for Azure Cache for Redis, and `AZURE_REDIS_ACCESS_KEY` to the key. Setting `url.password` percent-encodes any reserved characters in the key. `createKeyv` takes the same options object. A bare URI string, such as `createKeyv(url.toString())`, also connects, but it doesn't set `pingInterval`; see [Idle connections and timeouts](#idle-connections-and-timeouts).

Microsoft's [Node.js quickstart](https://learn.microsoft.com/en-us/azure/redis/nodejs-get-started) connects with `tls: true` and no CA file, so you don't pass a `ca`. Leave `rejectUnauthorized` unset so Node.js verifies the certificate, and connect with the host name, not an IP address.

## OSS cluster policy and clustered Premium caches

Azure Managed Redis uses the OSS cluster policy by default. Use cluster options for it and for a clustered Premium cache. A standalone client gets `MOVED` errors from these caches, and it can't run multi-key requests that span hash slots. Put the endpoint in `rootNodes`, and the TLS setting and credentials in `defaults`:

```js
import net from 'node:net';
import Keyv from 'keyv';
import KeyvRedis, { defaultReconnectStrategy } from '@keyv/redis';

const host = process.env.AZURE_REDIS_HOST;

const keyv = new Keyv(new KeyvRedis({
  rootNodes: [{ url: `rediss://${host}:${process.env.AZURE_REDIS_PORT ?? 10000}` }],
  defaults: {
    password: process.env.AZURE_REDIS_ACCESS_KEY,
    pingInterval: 60_000,
    socket: {
      tls: true,
      reconnectStrategy: defaultReconnectStrategy,
    },
  },
  nodeAddressMap(address) {
    const [nodeHost, port] = address.split(':');
    return { host: net.isIP(nodeHost) ? host : nodeHost, port: Number(port) };
  },
}));
keyv.on('error', (error) => console.error('Azure Redis error', error));

await keyv.setMany([
  { key: 'user:1', value: 'Ada' },
  { key: 'user:2', value: 'Grace' },
]);
console.log(await keyv.getMany(['user:1', 'user:2'])); // ['Ada', 'Grace']
await keyv.disconnect();
```

For a clustered Premium cache, set `AZURE_REDIS_PORT` to `6380`.

- `@redis/client` creates the shard connections from `defaults` plus the address the cluster reports, so TLS and credentials only in `rootNodes` aren't used for them. Put them in `defaults`.
- Microsoft's [Node.js quickstart](https://learn.microsoft.com/en-us/azure/redis/nodejs-get-started) uses the same `nodeAddressMap`, which swaps an IP address the cluster reports for the cache's host name. Without it, the client connects to the shard's IP address, and Node.js rejects the certificate because it was issued for the host name. In TypeScript, declare the parameter as `address: string`.
- `KeyvRedis` splits `getMany`, `setMany`, `hasMany`, and `deleteMany` into one command per hash slot, and `clear()` scans every primary shard, only when it is connected through cluster options.

## Enterprise cluster policy and multi-key operations

With the Enterprise policy, the cache routes every request through a single endpoint, so it looks non-clustered to the client. Microsoft documents that only `DEL`, `MSET`, `MGET`, `EXISTS`, `UNLINK`, and `TOUCH` can span hash slots under it. With active geo-replication, only `MGET`, `EXISTS`, and `TOUCH` can, because multi-key writes such as `DEL` and `UNLINK` must stay in one slot. See [Choose a clustering policy](https://learn.microsoft.com/en-us/azure/redis/choose-clustering-policy) and [Multi-key commands](https://learn.microsoft.com/en-us/azure/redis/architecture#multi-key-commands).

`get`, `set`, `has`, and `delete` use one key each, and `getMany` sends one `MGET`. `clear()` deletes the keys it finds with one `UNLINK` or `DEL` per batch, so it works without geo-replication but can fail on a geo-replicated cache. With a URI or client options, `setMany`, `hasMany`, and `deleteMany` each send a `MULTI`/`EXEC` transaction. Redis requires every key in a transaction on a clustered database to be in the same hash slot ([Multi-key operations](https://redis.io/docs/latest/operate/rs/databases/durability-ha/clustering/#multikey-operations)), so these calls can fail when their keys are in different slots. If you use them, choose the OSS policy with cluster options, or the Non-clustered policy, which Azure offers for caches of 25 GB and smaller.

Choose the policy before you create the cache. The OSS and Enterprise policies can't be changed afterward. A Non-clustered cache can move to a clustered policy later, unless it's in an active geo-replication group.

## Microsoft Entra ID

`@redis/client` takes a `credentialsProvider` option, and `KeyvRedis` passes it through. [`@redis/entraid`](https://www.npmjs.com/package/@redis/entraid) provides one that gets a Microsoft Entra token and re-authenticates each connection before the token expires, which Microsoft requires. Microsoft's [Node.js quickstart](https://learn.microsoft.com/en-us/azure/redis/nodejs-get-started) uses it with `createCluster`. `@redis/entraid` lists `@redis/client` at its own version as a peer dependency (6.2.1 requires `^6.2.1`, and 6.3.1 requires `^6.3.1`), so install the release that matches the `@redis/client` that `@keyv/redis` uses:

```bash
npm ls @redis/client                              # for example, @redis/client@6.2.1
npm install @redis/entraid@6.2.1 @azure/identity
```

Then replace `password` in `defaults` with the provider. For a single endpoint, add it to the client options and leave the key out of `url`: `@redis/client` uses a password in the URL instead of `credentialsProvider`.

```js
import { DefaultAzureCredential } from '@azure/identity';
import { EntraIdCredentialsProviderFactory, REDIS_SCOPE_DEFAULT } from '@redis/entraid';

const credentialsProvider = EntraIdCredentialsProviderFactory.createForDefaultAzureCredential({
  credential: new DefaultAzureCredential(),
  scopes: REDIS_SCOPE_DEFAULT,
  options: {},
  tokenManagerConfig: { expirationRefreshRatio: 0.8 },
});

// In the cluster example: defaults: { credentialsProvider, pingInterval: 60_000, socket: { ... } }
```

Give the identity your application runs as access to the cache under **Authentication** > **Microsoft Entra Authentication**. On Azure Cache for Redis, turn on **Enable Microsoft Entra Authentication** there first. Entra ID works only over TLS, and Azure Cache for Redis supports it on Basic, Standard, and Premium but not Enterprise. See [Entra ID for Azure Managed Redis](https://learn.microsoft.com/en-us/azure/redis/entra-for-authentication) and [Entra ID for Azure Cache for Redis](https://learn.microsoft.com/en-us/azure/azure-cache-for-redis/cache-azure-active-directory-for-authentication).

## Idle connections and timeouts

Azure Managed Redis and Azure Cache for Redis both close connections that have been idle for 10 minutes, so set `pingInterval` to less than that. The examples use one minute. Microsoft recommends a connect timeout of five seconds, which is `@redis/client`'s default `socket.connectTimeout`. A very short timeout can make a slow connection fail over and over. See connection resilience for [Azure Managed Redis](https://learn.microsoft.com/en-us/azure/redis/best-practices-connection) and [Azure Cache for Redis](https://learn.microsoft.com/en-us/azure/azure-cache-for-redis/cache-best-practices-connection).

`connectionTimeout` is the second argument to `KeyvRedis` and `createKeyv`, not a client option. When you set it, Keyv also sets `socket.reconnectStrategy` to `false` unless you passed one, so pass `defaultReconnectStrategy` as the examples do to keep reconnecting. Server maintenance and scaling can drop connections, and `@redis/client` reconnects. With an `error` listener attached, a command that fails in the meantime returns its fallback value, such as `undefined` from `get`. See [Gracefully Handling Errors and Timeouts](#gracefully-handling-errors-and-timeouts) and [Failover and unresponsive nodes](#failover-and-unresponsive-nodes).

## Migrating from Azure Cache for Redis

Microsoft's [retirement FAQ](https://learn.microsoft.com/en-us/azure/azure-cache-for-redis/retirement-faq) says Basic, Standard, and Premium caches stay available until September 30, 2028 and are disabled from October 1, 2028. To move a Keyv store, per Microsoft's [migration guide](https://learn.microsoft.com/en-us/azure/redis/migrate/migrate-basic-standard-premium-self-service):

- Change the host name from `<name>.redis.cache.windows.net` to `<name>.<region>.redis.azure.net`, the TLS port from `6380` to `10000`, and the access key to one from the new cache.
- Azure Managed Redis is clustered by default. A non-clustered Basic or Standard cache needed only a URI. With the OSS policy, switch to the cluster options in [OSS cluster policy and clustered Premium caches](#oss-cluster-policy-and-clustered-premium-caches).
- Azure Managed Redis doesn't support IP-based firewall rules or virtual network injection. Use Azure Private Link for network isolation. See [Understand the differences](https://learn.microsoft.com/en-us/azure/redis/migrate/migrate-basic-standard-premium-understand).
- Keep your `namespace` and `namespaceSeparator` settings unchanged so Keyv builds the same keys on the new cache.

From the Enterprise or Enterprise Flash tier, the port stays `10000` and the host name changes from `<name>.<region>.redisenterprise.cache.azure.net` to `<name>.<region>.redis.azure.net`. See [Migrate from Redis Enterprise](https://learn.microsoft.com/en-us/azure/redis/migrate/migrate-redis-enterprise-overview).

## Troubleshooting

- **TLS errors.** A `redis://` URI, or `socket.tls` that doesn't match the URI scheme, fails against a cache that requires TLS. Use `rediss://` and `socket.tls: true`. An error such as `Hostname/IP does not match certificate's altnames` usually means the client connected by IP address: connect with the host name, and use `nodeAddressMap` with cluster options. Azure Managed Redis supports only TLS 1.2 and 1.3.
- **Connection timeouts.** Check the port (`10000` for Azure Managed Redis, `6380` for Azure Cache for Redis with TLS). With the OSS cluster policy or a clustered Premium cache, the shard ports must be reachable too. For a private endpoint, connect to `<name>.<region>.redis.azure.net`, not the `privatelink` name, from inside the linked virtual network. Azure Cache for Redis firewall rules must include your client's IP address. For Azure Managed Redis, `az redisenterprise test-connection --name <cache-name> --resource-group <resource-group> --auth accesskey --access-key <key>` tests the endpoint with an access key. Without `--auth`, it uses Microsoft Entra ID. See [Troubleshoot connectivity](https://learn.microsoft.com/en-us/azure/redis/troubleshoot-connectivity) and [Configure Azure Cache for Redis](https://learn.microsoft.com/en-us/azure/azure-cache-for-redis/cache-configure).
- **`MOVED` errors.** The cache uses the OSS cluster policy or Premium clustering, and you connected with a URI or client options. Use cluster options.
- **`CROSSSLOT` errors.** A multi-key call spans hash slots. With cluster options, `KeyvRedis` splits its own multi-key calls by slot. Under the Enterprise policy, see [Enterprise cluster policy and multi-key operations](#enterprise-cluster-policy-and-multi-key-operations).
- **Authentication errors (`WRONGPASS`, `NOAUTH`).** Access key authentication is off by default on new Azure Managed Redis caches. Turn it on, or use [Microsoft Entra ID](#microsoft-entra-id).
- **`SELECT` errors.** Azure Managed Redis has one database and blocks `SELECT` with an error such as `ERR unknown command`. A clustered Premium cache only has database `0` and doesn't allow `SELECT`. Leave the database number out of the URI.

# Google Cloud Memorystore

`@keyv/redis` connects to Memorystore for Redis, Memorystore for Redis Cluster, and Memorystore for Valkey. All three use the Redis protocol. Memorystore for Redis Cluster, Memorystore for Valkey, and Memorystore for Redis 6.x and later support the commands that the adapter sends. Older Redis versions have [limits](#endpoint-port-and-client). See the supported command lists for [Memorystore for Redis](https://docs.cloud.google.com/memorystore/docs/redis/supported-commands), [Memorystore for Redis Cluster](https://docs.cloud.google.com/memorystore/docs/cluster/supported-commands), and [Memorystore for Valkey](https://docs.cloud.google.com/memorystore/docs/valkey/supported-commands). `KeyvRedis` passes an options object to `createCluster` from `@redis/client` when it has `rootNodes`, and to `createClient` otherwise. It changes the object only to apply `connectionTimeout` when you set it. So `password`, `socket`, `defaults`, `RESP`, and `credentialsProvider` below are standard `@redis/client` options. `createKeyv` accepts the same arguments.

This repository also has [`@keyv/valkey`](https://github.com/jaredwray/keyv/tree/main/storage/valkey) and [`@keyv/valkey-glide`](https://github.com/jaredwray/keyv/tree/main/storage/valkey-glide), which use Valkey clients. This guide uses `@keyv/redis` for all three Memorystore services.

## Endpoint, port, and client

| Service | Endpoint | Port | Connect with |
| --- | --- | --- | --- |
| Memorystore for Redis | Primary endpoint | `6379`, or `6378` with in-transit encryption | A URI or client options |
| Memorystore for Redis Cluster | Discovery endpoint | `6379`, plus node ports `11000`–`13047` | Cluster options (`rootNodes`) |
| Memorystore for Valkey, Cluster Mode Enabled | Discovery endpoint | `6379`, plus node ports `11000`–`13047` | Cluster options (`rootNodes`) |
| Memorystore for Valkey, Cluster Mode Disabled | Primary endpoint | `6379` | A URI or client options |

Each endpoint is a private IP address and a port. There is no host name.

- **Memorystore for Redis.** The instance details page in the console shows the primary endpoint. `gcloud redis instances describe INSTANCE_ID --region=REGION` shows it as `host` and `port`. Use the primary endpoint. Keyv writes, and the read endpoint of an instance with read replicas is for reads. See [Connect to a Redis instance](https://docs.cloud.google.com/memorystore/docs/redis/connect-redis-instance) and [Enable in-transit encryption](https://docs.cloud.google.com/memorystore/docs/redis/enabling-in-transit-encryption).
- **Memorystore for Redis Cluster.** The **Connect to this instance** section of the cluster page shows the discovery endpoint. `gcloud redis clusters describe` shows it under `discoveryEndpoints`. Each cluster also has a data endpoint. Memorystore uses it to connect your client to the nodes, so don't connect to it directly. See [View your cluster's discovery endpoint](https://docs.cloud.google.com/memorystore/docs/cluster/connect-cluster-instance#view_your_clusters_discovery_endpoint).
- **Memorystore for Valkey.** `gcloud memorystore instances describe` lists the endpoints. Use the entry with `connectionType: CONNECTION_TYPE_DISCOVERY` for Cluster Mode Enabled, or `CONNECTION_TYPE_PRIMARY` for Cluster Mode Disabled. The reader endpoint of a Cluster Mode Disabled instance load-balances read queries across replicas, so don't use it for Keyv. An instance is Cluster Mode Enabled unless you set its mode when you create it. See [Connect to an instance](https://docs.cloud.google.com/memorystore/docs/valkey/connect-instance) and the [product overview](https://docs.cloud.google.com/memorystore/docs/valkey/product-overview).

Memorystore for Redis [supports Redis 3.2, 4.0, 5.0, 6.x, 7.0, and 7.2](https://docs.cloud.google.com/memorystore/docs/redis/supported-versions), and 7.2 is the default. Use 6.x or later. On earlier versions, these problems occur:

- `@redis/client` 6 uses RESP3, so it sends [`HELLO`](https://redis.io/docs/latest/commands/hello/) when it connects. Redis added `HELLO` in 6.0, so on 5.0 and earlier the connection fails with `ERR unknown command`. To connect, add `RESP: 2` to the client options, which is the first argument.
- `clear()` and `iterator()` send `SCAN` with the `TYPE` option, which [Redis added in 6.0](https://redis.io/docs/latest/commands/scan/). On 5.0 and earlier, these two methods fail with `ERR syntax error`.
- `delete()` sends `UNLINK`, which [Redis added in 4.0](https://redis.io/docs/latest/commands/unlink/). On 3.2, add `useUnlink: false` to the adapter options, which are the second argument: `new KeyvRedis({ RESP: 2, socket: { ... } }, { useUnlink: false })`.

You can upgrade an instance to a newer version.

## Network access

Memorystore has no public endpoint. Your application must run in a network that can reach the private IP address:

- **Memorystore for Redis** [always uses internal IP addresses](https://docs.cloud.google.com/memorystore/docs/redis/networking). It connects to your VPC network through direct peering or private services access. Clients must use the instance's authorized network. Access from an on-premises network through Cloud VPN or Cloud Interconnect needs private services access. You can't change the connection mode of an instance.
- **Memorystore for Redis Cluster** and **Memorystore for Valkey** use Private Service Connect endpoints, which a service connection policy creates in your network. Clients in other regions can connect, and Google documents setups for Shared VPC, multiple VPC networks, and on-premises networks. Your firewall must allow TCP port `6379` and ports `11000`–`13047`. The client gets the node ports from the discovery endpoint and then connects to each node. See [Memorystore for Redis Cluster networking](https://docs.cloud.google.com/memorystore/docs/cluster/networking) and [Memorystore for Valkey networking](https://docs.cloud.google.com/memorystore/docs/valkey/networking).

How to connect from each Google Cloud environment:

- **Compute Engine.** Create the VM in the authorized network of the instance, or in the network of the Private Service Connect endpoints.
- **Google Kubernetes Engine.** Use a cluster in the same network. For a Memorystore for Redis instance that uses private services access, the GKE cluster must be VPC-native (IP aliases). See [Connect from a GKE cluster](https://docs.cloud.google.com/memorystore/docs/redis/connect-redis-instance#connect-cluster).
- **Cloud Run and Cloud Run functions.** These need egress to the VPC network. Google recommends Direct VPC egress, which you turn on with `--network` and `--subnet` on `gcloud run deploy`. The subnet must be `/26` or larger. A Serverless VPC Access connector also works. See Memorystore for Redis's guides for [Cloud Run](https://docs.cloud.google.com/memorystore/docs/redis/connect-redis-instance-cloud-run) and [Cloud Run functions](https://docs.cloud.google.com/memorystore/docs/redis/connect-redis-instance-functions), and [Direct VPC egress](https://docs.cloud.google.com/run/docs/configuring/vpc-direct-vpc). Each service's supported environments page lists the requirements: [Memorystore for Redis](https://docs.cloud.google.com/memorystore/docs/redis/supported-environments), [Memorystore for Redis Cluster](https://docs.cloud.google.com/memorystore/docs/cluster/supported-environments), and [Memorystore for Valkey](https://docs.cloud.google.com/memorystore/docs/valkey/supported-environments).
- **Your own computer.** For development, Google documents an [SSH tunnel through a Compute Engine VM](https://docs.cloud.google.com/memorystore/docs/redis/connect-redis-instance#connect_from_a_local_machine_by_using_port_forwarding) for Memorystore for Redis. A tunnel to a cluster doesn't work, because the client connects to the node addresses that the cluster reports.

Create the Keyv instance one time, at module scope, so that requests share its connection.

## AUTH and access tokens

- **Memorystore for Redis.** AUTH is optional. When you turn it on, Memorystore makes a 36-character AUTH string. Get it from the **Security** section of the instance details page, or with `gcloud redis instances get-auth-string INSTANCE_ID --region=REGION`. Send it as `password`, with no `username`. To change the string, turn AUTH off and on again. Connections that are already authenticated stay open, but a reconnect must use the new string. See [About Redis AUTH](https://docs.cloud.google.com/memorystore/docs/redis/about-redis-auth) and [Manage Redis AUTH](https://docs.cloud.google.com/memorystore/docs/redis/manage-redis-auth).
- **Memorystore for Redis Cluster and Memorystore for Valkey.** Basic token-based authentication makes a `default` user and a token for it. Turn it on when you create the instance: `--auth-mode=token-auth` on `gcloud beta redis clusters create`, or `--authorization-mode=token-auth` on `gcloud memorystore instances create`. Send the `default` user's token as `password`. For other users, send the user name as `username` and the token as `password`. Each user can have two tokens, so you can change tokens without downtime. You can't turn this mode off after you turn it on. See basic token-based authentication for [Memorystore for Redis Cluster](https://docs.cloud.google.com/memorystore/docs/cluster/manage-basic-auth) and [Memorystore for Valkey](https://docs.cloud.google.com/memorystore/docs/valkey/manage-basic-auth). These two services also support [IAM authentication](#iam-authentication).

Keep the AUTH string or token in an environment variable or in Secret Manager, not in your code. Without in-transit encryption, the `AUTH` command and its value are not encrypted.

## In-transit encryption and the server CA

In-transit encryption is TLS 1.2 or later. When it is on, Memorystore blocks clients that don't use TLS. Google requires you to install the Memorystore CA certificates on each client, unless you use a customer-managed CA that the client already trusts:

- **Memorystore for Redis.** You can turn on in-transit encryption only when you create the instance, and you can't turn it off. The port changes to `6378`. To get the CAs, use **Download** or **Download All** under **TLS server certificate** on the instance details page. `gcloud redis instances describe` also shows them. The server certificate changes every 180 days, which drops connections for a few seconds. On Redis 7.0 and later, the change doesn't drop connections. A new CA is available five years before the old one expires. See [About in-transit encryption](https://docs.cloud.google.com/memorystore/docs/redis/in-transit-encryption).
- **Memorystore for Redis Cluster** and **Memorystore for Valkey** keep port `6379`. The default CA mode is a per-instance CA. Download it with `gcloud redis clusters get-cluster-certificate-authority CLUSTER_ID` or `gcloud memorystore instances get-certificate-authority INSTANCE_ID`. A shared CA mode uses one CA bundle for each region. With a customer-managed CA from Certificate Authority Service, clients that already trust your CA need no download. See [About in-transit encryption](https://docs.cloud.google.com/memorystore/docs/cluster/about-in-transit-encryption), [Manage in-transit encryption for Memorystore for Redis Cluster](https://docs.cloud.google.com/memorystore/docs/cluster/manage-in-transit-encryption), and [Manage in-transit encryption for Memorystore for Valkey](https://docs.cloud.google.com/memorystore/docs/valkey/manage-in-transit-encryption).

Put every CA that Memorystore shows into one file, such as `server_ca.pem`. Pass the file as `socket.ca`. Node.js loads each certificate in the file. When Memorystore adds a new CA, add it to the file before the old one expires.

Connect to the endpoint IP address. Node.js then checks that the certificate is for that address. Google's own [Go](https://docs.cloud.google.com/memorystore/docs/cluster/client-library-connection#in-transit_encryption_client_library_code_sample) and [Python](https://docs.cloud.google.com/memorystore/docs/valkey/client-library-code-samples#iam_auth_and_in_transit_encryption) samples also connect to the IP address with only the CA file. Leave `rejectUnauthorized` unset. The [TLS Support](#tls-support) sample sets it to `false`, which turns off the certificate check.

## Memorystore for Redis and Cluster Mode Disabled Valkey

Use client options:

```js
import fs from 'node:fs';
import Keyv from 'keyv';
import KeyvRedis, { defaultReconnectStrategy } from '@keyv/redis';

const keyv = new Keyv(new KeyvRedis({
  password: process.env.MEMORYSTORE_AUTH,
  socket: {
    host: process.env.MEMORYSTORE_HOST,
    port: Number(process.env.MEMORYSTORE_PORT ?? 6378),
    tls: true,
    ca: fs.readFileSync('/path/to/server_ca.pem'),
    reconnectStrategy: defaultReconnectStrategy,
  },
}, {
  connectionTimeout: 5_000,
}));
keyv.on('error', (error) => console.error('Memorystore error', error));

await keyv.set('greeting', 'hello', 60_000);
console.log(await keyv.get('greeting')); // 'hello'
await keyv.disconnect();
```

Set these environment variables:

- `MEMORYSTORE_HOST`: the primary endpoint IP address, such as `10.0.0.3`.
- `MEMORYSTORE_PORT`: `6379` for Valkey, and for Redis without in-transit encryption. The example uses `6378`, the port of Memorystore for Redis with in-transit encryption, when this variable is unset.
- `MEMORYSTORE_AUTH`: the AUTH string or the `default` user's token. Leave it unset when the instance has no authentication. For a user other than `default`, add `username`.

Notes:

- `password` is the raw value. It is not percent-encoded, because it is not part of a URI.
- `connectionTimeout` is an adapter option, so it goes in the second argument. Without it, an operation waits with no limit while the client tries to reconnect to an endpoint that it can't reach. With it and an `error` listener, the operation returns its fallback value, such as `undefined` from `get`, after the timeout.
- `connectionTimeout` also turns off reconnect unless you set `socket.reconnectStrategy`. `defaultReconnectStrategy` keeps reconnect on, with exponential backoff. Google recommends backoff, because the server certificate change drops connections.

Without in-transit encryption, remove `tls` and `ca`. Use port `6379`. A URI also works:

```js
const url = new URL(`redis://${process.env.MEMORYSTORE_HOST}:6379`);
url.password = process.env.MEMORYSTORE_AUTH ?? '';

const keyv = new Keyv(new KeyvRedis(url.toString()));
```

With these options, `KeyvRedis` uses one connection to one server. `getMany` sends one `MGET`, and `setMany`, `hasMany`, and `deleteMany` each send one `MULTI`/`EXEC` transaction. `clear()` and `iterator()` scan the one server.

## Memorystore for Redis Cluster and Cluster Mode Enabled Valkey

Use cluster options. Put the discovery endpoint in `rootNodes`. Put the TLS settings and credentials in `defaults`:

```js
import fs from 'node:fs';
import Keyv from 'keyv';
import KeyvRedis, { defaultReconnectStrategy } from '@keyv/redis';

const keyv = new Keyv(new KeyvRedis({
  rootNodes: [{ url: `rediss://${process.env.MEMORYSTORE_HOST}:${process.env.MEMORYSTORE_PORT ?? 6379}` }],
  defaults: {
    password: process.env.MEMORYSTORE_TOKEN,
    socket: {
      tls: true,
      ca: fs.readFileSync('/path/to/server_ca.pem'),
      reconnectStrategy: defaultReconnectStrategy,
    },
  },
}, {
  connectionTimeout: 5_000,
}));
keyv.on('error', (error) => console.error('Memorystore error', error));

await keyv.setMany([
  { key: 'user:1', value: 'Ada' },
  { key: 'user:2', value: 'Grace' },
]);
console.log(await keyv.getMany(['user:1', 'user:2'])); // ['Ada', 'Grace']
await keyv.disconnect();
```

Set `MEMORYSTORE_HOST` to the discovery endpoint IP address. Set `MEMORYSTORE_TOKEN` to the `default` user's token, or leave it unset when the instance has no authentication. Without in-transit encryption, use `redis://`. Also remove `tls` and `ca`. Keep `connectionTimeout`: if the firewall blocks the node ports, the cluster connection waits with no limit without it.

- `@redis/client` uses `rootNodes` only to read the slot map. It makes the node connections from `defaults` and the addresses in the slot map. Thus, put TLS settings and credentials in `defaults`, not in `rootNodes`.
- `socket.tls` in `defaults` must match the `rediss://` scheme in `rootNodes`. If they don't match, `@redis/client` throws an error.
- With cluster options, `KeyvRedis` splits `getMany`, `setMany`, `hasMany`, and `deleteMany` into one command for each hash slot. `clear()` and `iterator()` scan each primary node. With `noNamespaceAffectsAll`, `clear()` sends `FLUSHDB` to each primary node.
- A client that connects to the discovery endpoint with client options or a URI gets `MOVED` errors for keys on other shards. Always use cluster options for these services.

## IAM authentication

Memorystore for Redis Cluster and Memorystore for Valkey accept an IAM access token as the AUTH password. Memorystore for Redis uses AUTH strings instead. `@redis/client` supports IAM authentication through its `credentialsProvider` option, and `KeyvRedis` passes it through:

- For Memorystore for Redis Cluster, give your application's principal `roles/redis.dbConnectionUser`.
- For Memorystore for Valkey, give it `roles/memorystore.dbConnectionUser`.
- The principal must be a user account or a service account. Google groups and domains are not supported.
- By default, an access token expires one hour after you get it. A token that you generate can last up to 12 hours. Each new connection must send a valid token. A connection that is already authenticated stays open after its token expires.
- You can leave out the user name, or use `default` or the email address of the IAM principal.
- Google recommends in-transit encryption with IAM authentication, because the token is a password.

Google recommends that you get a token for each new connection. A provider with the type `async-credentials-provider` does this: `@redis/client` calls it each time it connects or reconnects, for each node. This example uses [`google-auth-library`](https://github.com/googleapis/google-auth-library-nodejs), which finds credentials through [Application Default Credentials](https://docs.cloud.google.com/docs/authentication/application-default-credentials):

```js
import { GoogleAuth } from 'google-auth-library';

const auth = new GoogleAuth({ scopes: 'https://www.googleapis.com/auth/cloud-platform' });

const credentialsProvider = {
  type: 'async-credentials-provider',
  async credentials() {
    const token = await auth.getAccessToken();
    if (!token) {
      throw new Error('No Google Cloud access token');
    }

    return { password: token };
  },
};

// In the cluster example: defaults: { credentialsProvider, socket: { ... } }
```

Remove `password` from `defaults` when you add `credentialsProvider`. In TypeScript, write `type: 'async-credentials-provider' as const`. Google's auth libraries cache access tokens, so don't cache the token again in your code. On Compute Engine, the VM needs the `cloud-platform` access scope. IAM authentication limits how fast clients can open connections, so keep the reconnect backoff of `defaultReconnectStrategy`. See [About IAM authentication](https://docs.cloud.google.com/memorystore/docs/cluster/about-iam-auth), [Manage IAM authentication](https://docs.cloud.google.com/memorystore/docs/cluster/manage-iam-auth), and [IAM authentication for Memorystore for Valkey](https://docs.cloud.google.com/memorystore/docs/valkey/about-iam-auth).

## Troubleshooting

- **Connection timeouts.** The client can't reach the private IP address. This occurs from outside the VPC network, and from Cloud Run without Direct VPC egress or a connector. Each connection attempt stops after `socket.connectTimeout` (5 seconds by default), and then the reconnect strategy tries again. Set the adapter's `connectionTimeout` option, as in the examples, so that the operation stops. Run the application in the network, as described in [Network access](#network-access). For a cluster, also allow ports `11000`–`13047` in the firewall. See [Gracefully Handling Errors and Timeouts](#gracefully-handling-errors-and-timeouts).
- **Socket closed or `ECONNRESET`.** The client didn't use TLS, but the instance has in-transit encryption. Use `socket.tls: true` or `rediss://`. For Memorystore for Redis, also use port `6378`.
- **`self-signed certificate in certificate chain` or `unable to get local issuer certificate`.** Node.js doesn't trust the server CA. Pass the file with all the CAs as `socket.ca`. In a cluster, put `ca` in `defaults`. If `ca` is only in `rootNodes`, discovery succeeds, but the node connections fail. They try again with no limit until `connectionTimeout` stops them. If the error starts after a CA rotation, download the CAs again.
- **`Hostname/IP does not match certificate's altnames`.** The client connected to a different address than the endpoint, for example `localhost` through an SSH tunnel. Connect to the endpoint IP address. Through a tunnel, check the certificate against the endpoint address: `checkServerIdentity: (_, cert) => tls.checkServerIdentity(process.env.MEMORYSTORE_HOST, cert)`, with `tls` from `node:tls`.
- **`NOAUTH` errors.** Authentication is on, but the client sent no password or token. **`WRONGPASS`** means the password, token, or user name is wrong, or the user is disabled. For IAM, it can also mean that the token is not valid or expired, or that the principal doesn't have the role. Memorystore for Redis 3.2 to 5.0 returns `ERR invalid password` instead. See the error tables for [Redis AUTH](https://docs.cloud.google.com/memorystore/docs/redis/about-redis-auth#troubleshoot) and [IAM authentication](https://docs.cloud.google.com/memorystore/docs/cluster/manage-iam-auth#error_messages).
- **`ERR_IAM_EXHAUSTED` or `ERR_IAM_OTHER`.** The IAM backend rejected the connection for a time. Reconnect with backoff. `ERR_IAM_OTHER` can also mean that the user name is not valid.
- **`MOVED` or `CROSSSLOT` errors.** The instance is a cluster, but the client used a URI or client options. Use cluster options, as in [Memorystore for Redis Cluster and Cluster Mode Enabled Valkey](#memorystore-for-redis-cluster-and-cluster-mode-enabled-valkey).
- **`ERR unknown command` for `HELLO`, or `ERR syntax error` from `clear()` or `iterator()`.** The Memorystore for Redis instance runs Redis 5.0 or earlier. Upgrade it to 6.x or later. See the version list in [Endpoint, port, and client](#endpoint-port-and-client).

# Dragonfly

`@keyv/redis` connects to [Dragonfly](https://www.dragonflydb.io/docs/getting-started) and [Dragonfly Cloud](https://www.dragonflydb.io/cloud) as it does to any Redis server. Dragonfly uses the Redis protocol and supports the commands that Keyv needs. `KeyvRedis` passes an options object to `createCluster` from `@redis/client` when it has `rootNodes`, and to `createClient` otherwise. It changes the object only to apply `connectionTimeout` when you set it. So `username`, `password`, `socket`, `defaults`, and `nodeAddressMap` below are standard `@redis/client` options. `createKeyv` accepts the same arguments.

## Deployments and client types

| Deployment | Port | Connect with |
| --- | --- | --- |
| Dragonfly Cloud, Emulated Single-Shard | `6385` or `6379`, as in the **Connection URI** | A URI or client options |
| Dragonfly Cloud, Dragonfly Swarm Multi-Shard | `6385` or `6379`, as in the **Connection URI** | Cluster options (`rootNodes`) |
| Self-hosted, default mode | `6379`, or the value of `--port` | A URI or client options |
| Self-hosted, `--cluster_mode=emulated` | `6379`, or the value of `--port` | A URI or client options. Cluster options also work. |
| Self-hosted, `--cluster_mode=yes` | The port of each node | Cluster options (`rootNodes`) |

## Dragonfly Cloud

Select the data store in the Dragonfly Cloud console. When its status is **Active**, the details drawer shows the passkey and a **Connection URI**. The passkey is the password of the `default` user. See [Data Stores](https://www.dragonflydb.io/docs/cloud/datastores) and [Redis Clients](https://www.dragonflydb.io/docs/cloud/connect/redis-clients).

A data store with a public network uses TLS and a passkey by default, so the URI is `rediss://default:<password>@<endpoint>:6385` (two `s`'s in the scheme). A data store with a private network has TLS and the passkey off by default. Use `redis://` when TLS is off.

```js
import Keyv from 'keyv';
import KeyvRedis, { defaultReconnectStrategy } from '@keyv/redis';

const url = new URL(`rediss://${process.env.DRAGONFLY_HOST}:${process.env.DRAGONFLY_PORT ?? 6385}`);
url.username = 'default';
url.password = process.env.DRAGONFLY_PASSWORD;

const keyv = new Keyv(new KeyvRedis({
  url: url.toString(),
  socket: {
    tls: true,
    reconnectStrategy: defaultReconnectStrategy,
  },
}, {
  connectionTimeout: 5_000,
}));
keyv.on('error', (error) => console.error('Dragonfly error', error));

await keyv.set('greeting', 'hello', 60_000);
console.log(await keyv.get('greeting')); // 'hello'
await keyv.disconnect();
```

Set `DRAGONFLY_HOST`, `DRAGONFLY_PORT`, and `DRAGONFLY_PASSWORD` from the **Connection URI**.

- When you set `url.password`, `URL` percent-encodes reserved characters such as `@`, so pass the passkey as the console shows it. You can also pass the full **Connection URI** as a string: `new KeyvRedis(process.env.DRAGONFLY_URL)`.
- The Dragonfly Cloud client examples connect without a CA file. You don't pass a `ca`. Leave `rejectUnauthorized` unset, and connect with the endpoint host name.
- `connectionTimeout` is an adapter option, so it goes in the second argument. See [Connection errors and disconnect](#connection-errors-and-disconnect).
- New data stores accept connections from all IP addresses. To limit them, use **Access** > **IP Allowlist** in the menu of the data store.

## Self-hosted Dragonfly

This command starts Dragonfly from its official image, with a password for the `default` user:

```bash
docker run -p 6379:6379 --ulimit memlock=-1 docker.dragonflydb.io/dragonflydb/dragonfly --requirepass="$DRAGONFLY_PASSWORD"
```

Then connect with a URI:

```js
import { createKeyv } from '@keyv/redis';

const url = new URL('redis://localhost:6379');
url.password = process.env.DRAGONFLY_PASSWORD;

const keyv = createKeyv(url.toString(), { namespace: 'cache' });
keyv.on('error', (error) => console.error('Dragonfly error', error));
```

Dragonfly has no password by default, and it listens on all network interfaces unless you set `--bind`. Set a password or an ACL user before other computers can connect to it. See [Getting Started](https://www.dragonflydb.io/docs/getting-started) for the other install methods.

## Self-hosted TLS

Start the server with `--tls`, `--tls_cert_file`, and `--tls_key_file`. The server port then refuses connections without TLS. If Node.js does not trust the CA that issued the certificate, pass the CA as `socket.ca`:

```js
import fs from 'node:fs';
import Keyv from 'keyv';
import KeyvRedis, { defaultReconnectStrategy } from '@keyv/redis';

const keyv = new Keyv(new KeyvRedis({
  username: process.env.DRAGONFLY_USERNAME ?? 'default',
  password: process.env.DRAGONFLY_PASSWORD,
  socket: {
    host: process.env.DRAGONFLY_HOST,
    port: Number(process.env.DRAGONFLY_PORT ?? 6379),
    tls: true,
    ca: fs.readFileSync('/path/to/ca.crt'),
    reconnectStrategy: defaultReconnectStrategy,
  },
}, {
  namespace: 'cache',
  connectionTimeout: 5_000,
}));
keyv.on('error', (error) => console.error('Dragonfly error', error));
```

`password` here is the raw value. It is not percent-encoded, because it is not part of a URI. If the server also has `--tls_ca_cert_file`, it requires a client certificate. Add `cert` and `key` to `socket`, as in [Mutual TLS](#mutual-tls). See [Using Dragonfly with TLS](https://www.dragonflydb.io/docs/managing-dragonfly/using-tls).

## Self-hosted ACL users

`--requirepass` sets the password of the `default` user, which can run every command. To limit Keyv to one namespace, make an [ACL](https://www.dragonflydb.io/docs/managing-dragonfly/acl) user and pass its name as `username`:

```bash
ACL SETUSER keyv ON >your-password ~cache::* +GET +MGET +SET +EXISTS +UNLINK +SCAN +MULTI +EXEC +INFO
```

The pattern `~cache::*` matches the keys of the namespace `cache` with the default separator. Some options need more commands:

- `useUnlink: false` needs `+DEL`.
- Cluster options need `+CLUSTER`.
- `noNamespaceAffectsAll: true` needs `+FLUSHDB` when you call `clear()` without a namespace.

`INFO` is optional. Without it, the adapter uses `PXAT`, which Dragonfly supports. In Dragonfly Cloud, use **Access** > **ACL Rules** in the menu of the data store.

## Emulated cluster mode or standalone

The client that `KeyvRedis` uses depends only on the first argument. The adapter does not detect the mode of the server:

- **A URI, client options, or a client from `createClient`.** `KeyvRedis` uses one connection to one server. This works in the default mode and with `--cluster_mode=emulated`.
- **Cluster options or a client from `createCluster`.** The client sends `CLUSTER SLOTS` to find the nodes. In the default mode, Dragonfly rejects this command with `ERR Cluster is disabled`, and the connection fails.

With `--cluster_mode=emulated`, one Dragonfly server answers cluster commands and reports that it owns all the hash slots. It still accepts commands and transactions with keys in different hash slots. Thus, a URI or client options is the simpler selection for a single server. Use cluster options with an emulated cluster when the same code must also connect to a Redis Cluster or to Dragonfly Swarm:

```js
import Keyv from 'keyv';
import KeyvRedis, { defaultReconnectStrategy } from '@keyv/redis';

const keyv = new Keyv(new KeyvRedis({
  rootNodes: [{ url: `rediss://${process.env.DRAGONFLY_HOST}:${process.env.DRAGONFLY_PORT ?? 6385}` }],
  defaults: {
    username: 'default',
    password: process.env.DRAGONFLY_PASSWORD,
    socket: {
      tls: true,
      reconnectStrategy: defaultReconnectStrategy,
    },
  },
}, {
  connectionTimeout: 5_000,
}));
keyv.on('error', (error) => console.error('Dragonfly error', error));

await keyv.setMany([
  { key: 'user:1', value: 'Ada' },
  { key: 'user:2', value: 'Grace' },
]);
console.log(await keyv.getMany(['user:1', 'user:2'])); // ['Ada', 'Grace']
await keyv.disconnect();
```

This example uses the Dragonfly Cloud defaults: TLS, port `6385`, and the `default` user. For a self-hosted server, use the host, port, TLS, and credentials of that server. Use `redis://` and leave out `socket.tls` when the server has no TLS. Leave out `username` when the server has only `--requirepass`.

- `@redis/client` uses `rootNodes` only to read the slot map. Put TLS settings and credentials in `defaults`, because the node connections use only `defaults` and the address that the server reports. For a private CA, add `ca` to `defaults.socket`.
- An emulated cluster reports the IP address on which it accepted the connection. In a Docker container, that is the address of the container, which the client possibly can't reach. With TLS, the certificate check fails if the certificate does not include that address. To correct this, start the server with `--cluster_announce_ip` set to the host name that clients use. Set `--announce_port` also if the port is different.
- If you can't change the server flags, map the address in the client. An emulated cluster has one node. Add this option next to `rootNodes`: `nodeAddressMap: () => ({ host: process.env.DRAGONFLY_HOST, port: Number(process.env.DRAGONFLY_PORT ?? 6385) })`. Use `6379` instead of `6385` for a self-hosted server on the default port.

Dragonfly Swarm and self-hosted servers with `--cluster_mode=yes` divide the hash slots between nodes. Always use cluster options for them. With a URI, commands fail with `MOVED` or `CROSSSLOT`. A self-hosted cluster also needs a configuration on each node before it accepts commands. See [Cluster Mode](https://www.dragonflydb.io/docs/managing-dragonfly/cluster-mode).

## Multi-key commands, namespaces, and deletion

The client type changes the commands that the adapter sends:

| Method | URI or client options | Cluster options |
| --- | --- | --- |
| `getMany` | One `MGET` | One `MGET` for each hash slot |
| `setMany`, `hasMany`, `deleteMany` | One `MULTI`/`EXEC` transaction | One transaction for each hash slot |
| `clear()` | `SCAN`, then one `UNLINK` for each batch | `SCAN` on each primary node, then one `UNLINK` for each hash slot in a batch |

On an emulated cluster, cluster options thus send more commands to the same server. For example, `getMany` with 50 keys can send up to 50 `MGET` commands.

- **Namespaces.** The adapter adds `namespace` and `namespaceSeparator` (default `::`) before each key. `clear()` and `iterator()` only change or read keys with that prefix. The `keyPrefixSeparator` option from v5 is now `namespaceSeparator`. The adapter ignores the old name and emits a warning. See [Migrating from v5 to v6](#migrating-from-v5-to-v6).
- **`clear()` without a namespace.** It deletes the keys that do not contain the separator. With `noNamespaceAffectsAll: true`, it sends `FLUSHDB`, which deletes all the keys in the database.
- **`useUnlink`.** The default is `true`, and Dragonfly supports `UNLINK`. With `useUnlink: false`, the adapter sends `DEL`. Dragonfly [documents the two commands as equivalent](https://www.dragonflydb.io/docs/command-reference/generic/unlink), so you don't usually change this option.

## Expiration and eviction

Before its first `set` with a TTL or its first `setMany`, the adapter sends `INFO server` and reads `redis_version`. Dragonfly reports a Redis version there, in addition to its own `dragonfly_version`. For example, Dragonfly 2.2.1 reports `redis_version:7.4.0`. That is later than 6.2, so the adapter uses `PXAT`. No configuration is necessary. See [Expiration and TTL](#expiration-and-ttl).

A TTL deletes a key at a set time. Eviction deletes keys when the server has no more memory. Dragonfly does not evict keys by default:

- **Without eviction**, a full server rejects writes with `ERR Out of memory`. With an `error` listener, Keyv emits `error` and `set` returns `false`.
- **With eviction**, the server deletes keys to make space, and `get` returns `undefined` for them. Use this when Keyv is only a cache. Start a self-hosted server with `--cache_mode=true`, or set the [eviction policy](https://www.dragonflydb.io/docs/cloud/datastores#eviction-policy) of a Dragonfly Cloud data store to **Cache**.

## Connection errors and disconnect

Always attach an `error` listener. With a listener, a failed operation returns its fallback value, such as `undefined` from `get`. Without one, it rejects. See [Gracefully Handling Errors and Timeouts](#gracefully-handling-errors-and-timeouts).

- **`throwOnConnectError`** (default `true`) makes the adapter reject when a connection attempt fails, with the connection error as the `cause`. But while the client continues to reconnect, the attempt does not fail, and the operation waits. A URI string without `connectionTimeout` thus waits with no limit when the server is down, and also when the password is incorrect.
- **`connectionTimeout`** stops that wait. It also turns off reconnect unless you set `socket.reconnectStrategy`, so the examples set `defaultReconnectStrategy`.
- **`disconnect()`** closes the connection after the commands in progress complete. Call `await keyv.disconnect()` when your application stops. `await keyv.store.disconnect(true)` closes the socket immediately. If you use the Keyv instance again, it opens a new connection.

When Dragonfly is a secondary cache that must not delay a request, use `createKeyvNonBlocking`:

```js
import { createKeyvNonBlocking } from '@keyv/redis';

const keyv = createKeyvNonBlocking(process.env.DRAGONFLY_URL, { connectionTimeout: 1_000 });
keyv.on('error', (error) => console.error('Dragonfly error', error));
```

Set `DRAGONFLY_URL` to the **Connection URI**, or to `redis://localhost:6379` for a local server without TLS.

It turns off `throwOnConnectError`, `throwOnErrors`, the offline queue, and reconnect. When the server is down, an operation returns its fallback value when the connection attempt fails. The next operation tries to connect again. With cluster options, it changes only the two throw settings, so `connectionTimeout` is necessary there. See [Using the `createKeyvNonBlocking` function](#using-the-createkeyvnonblocking-function).

## Dragonfly errors

- **`ERR Cluster is disabled`, or `All the root nodes are unavailable`.** You used cluster options, but the server runs in the default mode. Use a URI or client options, or start the server with `--cluster_mode=emulated`. `All the root nodes are unavailable` can also mean that the server is down or refused the credentials. The `error` event shows the reason.
- **`Redis timed out after 5000ms` with cluster options.** The client can't connect to the address that the server reports. Set `--cluster_announce_ip` or `nodeAddressMap`, as in [Emulated cluster mode or standalone](#emulated-cluster-mode-or-standalone). The adapter does not forward the `node-error` event, which has the cause. To see it, add `keyv.store.client.on('node-error', console.error)` before the first operation.
- **`MOVED` or `CROSSSLOT`.** The server is part of a multi-shard cluster, but you used a URI or client options. Use cluster options.
- **`ERR Bad TLS header`.** The server uses TLS, but the client does not. Use `rediss://` or `socket.tls: true`.
- **`NOAUTH` or `WRONGPASS`.** The password is missing, or the user name or password is incorrect.
- **`NOPERM`.** The ACL user can't run the command or can't use the key. Compare its rules with [Self-hosted ACL users](#self-hosted-acl-users), and make sure that its key pattern matches your `namespace` and `namespaceSeparator`.

# KiviDB

`@keyv/redis` connects to [KiviDB](https://kividb.io/docs) as it does to any Redis server. KiviDB uses the Redis protocol and supports the commands that Keyv needs. A self-hosted server listens on port `6380` by default. See [Install with Docker](https://kividb.io/docs/install/docker).

## Docker

This command starts KiviDB 1.3.3 from its official image:

```bash
docker run -d -p 127.0.0.1:6380:6380 kividb/kividb:v1.3.3
```

The image starts with `--protected-mode no`, so a client on the host can connect. The bind `127.0.0.1` publishes the port on the local host only. Then connect with a URI:

```js
import { createKeyv } from '@keyv/redis';

const keyv = createKeyv('redis://localhost:6380', { namespace: 'cache' });
keyv.on('error', (error) => console.error('KiviDB error', error));

await keyv.set('greeting', 'hello', 60_000);
console.log(await keyv.get('greeting')); // 'hello'
await keyv.disconnect();
```

KiviDB has no password by default. Set a password before other computers can connect to the server. Pin a version tag when you deploy. The `latest` tag is the default build. That build has no TLS.

## Password

Arguments after the image name replace the default command. Protected mode then turns on. Set a password when you pass your own flags:

```bash
docker run -d -p 127.0.0.1:6380:6380 kividb/kividb:v1.3.3 --requirepass "$KIVIDB_PASSWORD"
```

Then connect with a URI:

```js
import { createKeyv } from '@keyv/redis';

const url = new URL('redis://localhost:6380');
url.password = process.env.KIVIDB_PASSWORD;

const keyv = createKeyv(url.toString(), { namespace: 'cache' });
keyv.on('error', (error) => console.error('KiviDB error', error));
```

When you set `url.password`, `URL` percent-encodes reserved characters such as `@`. Pass the password as the server has it. `--requirepass` sets the password of the `default` user. If the password is absent, the server returns `NOAUTH`. If the password is incorrect, the server returns `WRONGPASS`.

## TLS

The default image has no TLS. Use the `v1.3.3-tls` image. TLS clients connect on `--tls-port`. `--port 0` turns off the plaintext port. The default build stops if you pass `--tls-port`.

Make `certs/server.crt` and `certs/server.key` readable by user ID 1000. The container runs as that user.

```bash
docker run -d -p 127.0.0.1:6381:6381 \
  -v "$PWD/certs:/certs:ro" \
  kividb/kividb:v1.3.3-tls \
  --port 0 \
  --tls-port 6381 \
  --tls-cert-file /certs/server.crt \
  --tls-key-file /certs/server.key \
  --requirepass "$KIVIDB_PASSWORD"
```

If Node.js does not trust the CA that issued the certificate, pass the CA as `socket.ca`:

```js
import fs from 'node:fs';
import Keyv from 'keyv';
import KeyvRedis, { defaultReconnectStrategy } from '@keyv/redis';

const url = new URL('rediss://localhost:6381');
url.password = process.env.KIVIDB_PASSWORD;

const keyv = new Keyv(new KeyvRedis({
  url: url.toString(),
  socket: {
    tls: true,
    ca: fs.readFileSync('/path/to/ca.crt'),
    reconnectStrategy: defaultReconnectStrategy,
  },
}, {
  namespace: 'cache',
  connectionTimeout: 5_000,
}));
keyv.on('error', (error) => console.error('KiviDB error', error));
```

Use `rediss://` (two `s`'s) and `socket.tls: true`. A `redis://` URI to the TLS port fails. Connect with the host name that the certificate contains. Leave `rejectUnauthorized` unset, so Node.js checks the certificate.

`connectionTimeout` is an adapter option, so it goes in the second argument. See [TLS Support](#tls-support).

If the server also has `--tls-ca-cert-file`, it requires a client certificate. Add `cert` and `key` to `socket`, as in [Mutual TLS](#mutual-tls). See [TLS](https://github.com/kividbio/kividb/blob/master/docs/CONFIGURATION.md#tls).

Always attach an `error` listener. With a listener, a failed operation returns its fallback value, such as `undefined` from `get`. Without one, it rejects. See [Gracefully Handling Errors and Timeouts](#gracefully-handling-errors-and-timeouts).

# API

`KeyvRedis` extends [Hookified](https://hookified.org) (`on`, `once`, `emit`, hooks) and implements the Keyv storage adapter contract. Missing keys and swallowed errors return `undefined` (never `null`).

## Properties
* **capabilities** - Adapter capability descriptor. `capabilities.expires` is `true` (absolute Unix-ms `expires` on `set` / `setMany`).
* **client** - The Redis client, cluster, or sentinel connection. Assigning a new connection re-wires Hookified event listeners and resets PXAT detection. Type: `RedisClientConnectionType`.
* **namespace** - Namespace used to prefix keys. `undefined` means no prefixing. Default: `undefined`.
* **namespaceSeparator** - Separator between namespace and key. May be `""`. Default: `"::"`.
* **clearBatchSize** - `SCAN` / delete batch size. Must be greater than `0` or an `error` event is emitted. Default: `1000`.
* **useUnlink** - Use `UNLINK` instead of `DEL`. Default: `true`.
* **noNamespaceAffectsAll** - When no namespace is set, `clear()` / `iterator()` affect all keys (including namespaced ones). Default: `false`.
* **throwOnConnectError** - Throw when connect fails, with the connection error as the `cause`, instead of emitting `error`. Default: `true`.
* **throwOnErrors** - Throw on operation failures instead of emitting `error` and returning a no-op. Default: `false`.
* **connectionTimeout** - Timeout in milliseconds for the full connect handshake (TCP plus Redis HELLO / AUTH). `undefined` uses the Redis client default. On expiry the in-flight connect is aborted so sockets and timers are not left active. Aborting destroys the client, which rejects the commands it had queued: a client you passed in connects again on the next operation, and a client Keyv constructed is replaced. When Keyv constructs the client, this is also passed as `socket.connectTimeout` unless that option is already set. Auto-reconnect is disabled unless you pass `socket.reconnectStrategy`. A TCP connect that is still pending can't be aborted, so on a client you pass in, set `socket.connectTimeout` no higher than `connectionTimeout`.

## Methods
* **constructor([connect], [options])** - `connect` is a URI string, client/cluster/sentinel options (`KeyvRedisConnect`), or an existing connection. See [Keyv Redis Options](#keyv-redis-options).
* **getClient()** - Return the ready client, connecting first if needed. Concurrent callers share the in-flight connect and wait until `isReady` (not only `isOpen`). On `connectionTimeout`, the hung handshake is aborted so sockets are not left open, and a client you passed in connects again on the next call. Returns `Promise<RedisClientConnectionType>`.
* **set(key, value, [expires])** - Set a key. `expires` is an absolute Unix timestamp in milliseconds. Returns `Promise<boolean>`. Through Keyv, pass a relative millisecond `ttl` to `keyv.set` — Keyv converts it to `expires`.
* **setMany(entries)** - Set `KeyvStorageEntry` objects (`{ key, value, expires? }`) via `MULTI/EXEC`. Returns `Promise<boolean[]>` (per-entry success). Cluster mode groups by hash slot.
* **get(key)** - Get a key. Returns the value or `undefined` if missing (Redis `null` is mapped to `undefined`).
* **getMany(keys)** - Get multiple keys. Each missing entry is `undefined`.
* **has(key)** - Returns `Promise<boolean>`.
* **hasMany(keys)** - Returns `Promise<boolean[]>`.
* **delete(key)** - Returns `Promise<boolean>`.
* **deleteMany(keys)** - Returns `Promise<boolean[]>`.
* **clear()** - Clear keys in the namespace. With no namespace, clears un-prefixed keys unless `noNamespaceAffectsAll` is `true` (`FLUSHDB`).
* **iterator()** - Async generator of `[key, value]` pairs. Uses the instance namespace. Missing values are `undefined`.
* **disconnect([force])** - Graceful `close()` (`QUIT`) when `force` is false; `destroy()` when `true`.
* **createKeyPrefix(key, [namespace])** - Returns `namespace::key` (or `key` when namespace is omitted).
* **getKeyWithoutPrefix(key, [namespace])** - Strips a leading namespace prefix.
* **isCluster()** - `true` if the connection is a Redis cluster.
* **isSentinel()** - `true` if the connection is a Redis sentinel.
* **getMasterNodes()** - Cluster master node clients, or `[client]` when standalone.

## Helpers
* **createKeyv([connect], [options])** - Keyv instance with this adapter. Applies `namespace` on both Keyv and the store. `connect` accepts the same `KeyvRedisConnect` types as the constructor (including cluster/sentinel). Defaults to `"redis://localhost:6379"` when `connect` is omitted.
* **createKeyvNonBlocking([connect], [options])** - Same as `createKeyv`, then disables throws, the offline queue, and reconnect for secondary-cache use. A client passed in keeps its own reconnect strategy, and cluster and sentinel connections only have their throw settings changed. See [Using the `createKeyvNonBlocking` function](#using-the-createkeyvnonblocking-function). Concurrent operations wait for the shared in-flight connect instead of being dropped.
* **defaultReconnectStrategy(attempts)** - Default socket reconnect delay when a URI string is passed to the constructor. Exponential backoff capped at 2s, plus up to ±50ms of jitter. Returns a delay in milliseconds.

# Events

`KeyvRedis` extends Hookified and re-emits these events from the Redis client onto the adapter:

| Event | Payload | When |
| --- | --- | --- |
| `error` | `Error` (or a string for invalid `clearBatchSize`) | Client errors, and connect or operation failures that the adapter does not reject (see `throwOnConnectError` and `throwOnErrors`) |
| `connect` | the Redis connection | The client connects |
| `disconnect` | the Redis connection | The client disconnects |
| `reconnecting` | reconnect info from `@redis/client` | The client is reconnecting |

```js
import {createKeyv} from '@keyv/redis';

const keyv = createKeyv('redis://user:pass@localhost:6379');
const store = keyv.store;

store.on('error', (error) => {
  console.error('adapter error', error);
});

store.on('connect', () => {
  console.log('Redis connected');
});

store.once('disconnect', () => {
  console.log('Redis disconnected');
});

store.on('reconnecting', () => {
  console.log('Redis reconnecting');
});
```

`error`, `connect`, `disconnect`, and `reconnecting` are re-emitted on the adapter. Other Redis-client-only events (for example `ready`) can still be listened on `store.client`:

```js
store.client.on('ready', () => {
  console.log('Redis client ready');
});
```

Client events: https://www.npmjs.com/package/redis#events

# Migrating from v3 to v4

> **Note:** This section applies to versions before v6. Keyv v6 removed the `useKeyPrefix` option: TypeScript rejects it and JavaScript ignores it. In v6 the adapter owns namespacing, so leave the option out. See [Fixing Double Prefixing of Keys](#fixing-double-prefixing-of-keys).

Overall the API is the same as v3 with additional options and performance improvements. Here are the main changes:
* The `ioredis` library has been removed in favor of the `redis` aka `node-redis` library. If you want to use ioredis you can use `@keyv/valkey`
* The `useUnlink` option has been added to use `UNLINK` instead of `DEL` and set to true by default.
* The `clearBatchSize` option has been added to set the number of keys to delete in a single batch.
* The `clear()` and `delete()` methods now use `UNLINK` instead of `DEL`. If you want to use `DEL` you can set the `useUnlink` option to `false`.
* BREAKING: We no longer support redis sets. This is due to the fact that it caused significant performance issues and was not a good fit for the library.
* BREAKING: YOUR PREVIOUS KEYS WILL NOT BE VALID. This is because of the fixe of the namespace support and how it is handled. Now, when using `keyv` with `@keyv/redis` as the storage adapter you can do the following:

```js
import Keyv from 'keyv';
import KeyvRedis from '@keyv/redis';

const redis = new KeyvRedis('redis://user:pass@localhost:6379');
const keyv = new Keyv({ store: redis, namespace: 'my-namespace', useKeyPrefix: false });
```

This will make it so the storage adapter `@keyv/redis` will handle the namespace and not the `keyv` instance. If you leave it on it will just look duplicated like `my-namespace:my-namespace:key`.

# About Redis Sets and its Support in v4

We no longer support redis sets. This is due to the fact that it caused significant performance issues and was not a good fit for the library.

# Using with NestJS

> You can integrate `@keyv/redis` with NestJS by creating a custom `CacheModule`. This allows you to use Keyv as a cache store in your application.

> **Note:** `cache-manager` 7 depends on Keyv v5. It reads expiry data with `store.get(key, { raw: true })`, which a v6 `Keyv` ignores, so `ttl()` and the refresh logic in `wrap()` stop working with a v6 store. Check which Keyv version your `cache-manager` needs with `npm view cache-manager dependencies.keyv`. See [Libraries That Embed Keyv v5](https://keyv.org/docs/migration/v5-to-v6/#libraries-that-embed-keyv-v5).

### 1. Install Dependencies

```bash
npm install @keyv/redis keyv @nestjs/cache-manager cache-manager cacheable
```

### 2. Create a Cache Module

Create a file `cache.module.ts`:

```ts
import { Module } from '@nestjs/common';
import { CacheModule as NestCacheModule } from '@nestjs/cache-manager';
import { createKeyv } from '@keyv/redis';

@Module({
  imports: [
    NestCacheModule.registerAsync({
      useFactory: () => ({
        stores: [createKeyv('redis://localhost:6379')],
      }),
    }),
  ],
  providers: [],
  exports: [],
})
export class CacheModule {}
```

### 3. Import the Cache Module in AppModule
Update `app.module.ts`:

```ts
import { Module } from '@nestjs/common';
import { CacheModule } from './modules/config/cache/cache.module';

@Module({
  imports: [
    CacheModule, // Import your custom cache module
    // other modules...
  ],
})
export class AppModule {}
```

### 4. Create the Cache Service
Create a file `cache.service.ts`:

```ts
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable } from '@nestjs/common';
import { Cache } from 'cache-manager';

@Injectable()
export class CacheService {
  constructor(@Inject(CACHE_MANAGER) private cacheManager: Cache) {}

  async get<T>(key: string): Promise<T | undefined> {
    return this.cacheManager.get<T>(key);
  }

  async set<T>(key: string, value: T, ttl?: number): Promise<boolean> {
    await this.cacheManager.set(key, value, ttl);
    return true;
  }

  async delete(key: string): Promise<void> {
    await this.cacheManager.del(key);
  }
}
```

### 5. Register CacheService in CacheModule
Update `cache.module.ts`:

```ts
import { Module } from '@nestjs/common';
import { CacheModule as NestCacheModule } from '@nestjs/cache-manager';
import { createKeyv } from '@keyv/redis';
import { CacheService } from './services/cache.service';

@Module({
  imports: [
    NestCacheModule.registerAsync({
      useFactory: () => ({
        stores: [createKeyv('redis://localhost:6379')],
      }),
    }),
  ],
  providers: [CacheService],
  exports: [CacheService],
})
export class CacheModule {}
```
### 6. Import CacheModule in the Target Module (e.g. TaskModule)
```ts
import { Module } from '@nestjs/common';
import { TaskService } from './task.service';
import { TaskRepository } from './repositories/task.repository';
import { CacheModule } from 'src/modules/config/cache/cache.module';

@Module({
  imports: [CacheModule],
  providers: [TaskService, TaskRepository],
})
export class TaskModule {}
```

### 7. Using the Cache in a Service

```ts
import { Injectable, NotFoundException } from '@nestjs/common';
import { TaskRepository } from '../repositories/task.repository';
import { TaskDto } from '../dto/task.dto';
import { CacheService } from 'src/modules/config/cache/services/cache.service';

@Injectable()
export class TaskService {
  constructor(
    private readonly taskRepository: TaskRepository,
    private readonly cache: CacheService, // Inject the CacheService
  ) {}

  async findById(id: number): Promise<TaskDto> {
    const cacheKey = `task:${id}`;

    // 1. Try to get from cache
    const cached = await this.cache.get<TaskDto>(cacheKey);
    
	if (cached) {
      return cached;
    }

    // 2. If not found in cache, fetch from database
    const task = await this.taskRepository.findById(id);

    if (!task) {
      throw new NotFoundException('Task not found');
    }

    // 3. Set in cache for future requests
    await this.cache.set(cacheKey, task, 300 * 1000); // 5 minutes TTL
    return task;
  }
}
```


You can learn more about caching in NestJS in the [official documentation](https://docs.nestjs.com/techniques/caching#in-memory-cache).


---


# Benchmarks

The benchmark runs the cache workload from [issue 2313](https://github.com/jaredwray/keyv/issues/2313) through the Redis adapter.
Each server starts with 200,000 keys and 1 KiB values.
Four client threads use 48 connections for the first run and 500 for the second.
Each run lasts 15 seconds, plus the time to finish outstanding requests.

Each connection sends one write with a ten-minute expiry for every nine reads.
One read verifies the value from the last write. The other eight reads check random keys from the connection's key range.
The table reports verified commands per second across all connections.
A failed command or an incorrect value stops the benchmark before it updates the README.

Build the adapter and the benchmark client from the repository root.

```bash
pnpm build:keyv
pnpm --filter @keyv/redis build
pnpm --filter @keyv/redis benchmark:build
```

Use Docker Engine 28 or later for the isolated bridge.
On a shared runner, set `COMPOSE_PROJECT_NAME` to a unique name for each job.
Run the client on the private Compose network. The three servers publish no host ports.
The client image contains the compiled benchmark files. The client runs as a non-root user with a read-only filesystem.

```bash
docker compose -f scripts/docker-compose-redis-benchmark.yaml run --build --rm client
```

For the CPU allocation in issue 2313, use a Linux host with eight available CPUs.
Set `BENCH_SERVER_CPUS=0-3` and `BENCH_CLIENT_CPUS=4-7` for the Compose command.

To update the table after all six runs succeed, give the client write access to this README.

```bash
docker compose -f scripts/docker-compose-redis-benchmark.yaml run --build --rm \
  --user "$(id -u):$(id -g)" \
  -v "$PWD/storage/redis/README.md:/benchmark/README.md" \
  client node runner/readme.mjs
```

To run the client directly on a developer machine, add the local Compose file. It selects a standard bridge.
It publishes the Redis, Valkey, and KiviDB ports on `127.0.0.1` at 16379, 16370, and 16381.

```bash
docker compose -f scripts/docker-compose-redis-benchmark.yaml \
  -f scripts/docker-compose-redis-benchmark-local.yaml up -d redis valkey kividb
pnpm --filter @keyv/redis benchmark
```

The host client accepts `REDIS_URI`, `VALKEY_URI`, and `KIVIDB_URI` for other benchmark servers.

Stop the benchmark servers after the run.

```bash
docker compose -f scripts/docker-compose-redis-benchmark.yaml down --volumes
```

<!-- BENCHMARK-RESULTS-START -->
The client used Node.js 24.21.0 on linux/x64. Its CPU allocation was 2.
The servers and client shared those two CPUs.
The run used the executables from the pinned Redis 8.10.2, Valkey 9.1.3, and KiviDB 1.2.2 images.

| Server | Connections | Verified reads | Verified writes | Operations/s |
| --- | ---: | ---: | ---: | ---: |
| Redis | 48 | 250578 | 27842 | 18536 |
| Redis | 500 | 268380 | 29820 | 19660 |
| Valkey | 48 | 126027 | 14003 | 9312 |
| Valkey | 500 | 206874 | 22986 | 15161 |
| KiviDB | 48 | 246591 | 27399 | 18167 |
| KiviDB | 500 | 270558 | 30062 | 19764 |
<!-- BENCHMARK-RESULTS-END -->

## Custom benchmark servers

The host client can also run the benchmark on other servers that use the Redis protocol (RESP).
Each custom server gets the same workload and the same reply checks as the default servers.
The benchmark does not start a custom server. Start each custom server before the run.

| Variable | Description |
| --- | --- |
| `BENCH_EXTRA_SERVERS` | A JSON array of custom servers. Each entry has a `name` and a `uri`. The default is an empty array. |
| `BENCH_EXTRA_ONLY` | Set to `true` to run only the custom servers. The default is `false`. |

```bash
BENCH_EXTRA_SERVERS='[
  {"name":"NazoState","uri":"redis://localhost:6382"},
  {"name":"Dragonfly","uri":"redis://localhost:6383"}
]' BENCH_EXTRA_ONLY=true pnpm --filter @keyv/redis benchmark
```

The custom servers run after the default servers, in the sequence of the array.
The benchmark examines the two variables before the first run. An incorrect value stops the benchmark.

* A `name` starts with a letter, a digit, or an underscore.
* A `name` has a maximum of 32 letters, digits, spaces, dots, underscores, and hyphens.
* Each `name` is different from the other names and from `Redis`, `Valkey`, and `KiviDB`. Letter case makes no difference.
* A `uri` uses the `redis://` or `rediss://` scheme.
* `BENCH_EXTRA_ONLY` is `true` or `false`. The value `true` needs a minimum of one custom server.

A `uri` can contain a user name and a password. The benchmark does not write a `uri` to its output.
An error message gives only the server name, the connection count, and the stage of the run.

The results table in this README is only for the default servers.
The `benchmark:readme` script stops if one of the two variables has a value.
The Compose client does not read the two variables. Use the host client for custom servers.

# License

[MIT © Jared Wray](LICENSE)
