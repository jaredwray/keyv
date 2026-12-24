# @keyv/upstash [<img width="100" align="right" src="https://jaredwray.com/images/keyv-symbol.svg" alt="keyv">](https://github.com/jaredwray/keyv)

> Upstash Redis storage adapter for [Keyv](https://github.com/jaredwray/keyv)

[![build](https://github.com/jaredwray/keyv/actions/workflows/tests.yaml/badge.svg)](https://github.com/jaredwray/keyv/actions/workflows/tests.yaml)
[![codecov](https://codecov.io/gh/jaredwray/keyv/branch/main/graph/badge.svg?token=bRzR3RyOXZ)](https://codecov.io/gh/jaredwray/keyv)
[![GitHub license](https://img.shields.io/github/license/jaredwray/keyv)](https://github.com/jaredwray/keyv/blob/main/LICENSE)
[![npm](https://img.shields.io/npm/v/@keyv/upstash.svg)](https://www.npmjs.com/package/@keyv/upstash)
[![npm](https://img.shields.io/npm/dm/@keyv/upstash)](https://npmjs.com/package/@keyv/upstash)

Use [Upstash Redis](https://upstash.com/docs/redis/overall/getstarted) as a Keyv storage backend. The adapter uses [`@upstash/redis`](https://github.com/upstash/redis-js), which sends each command as an HTTP request. Thus it works in serverless and edge runtimes (Vercel, Cloudflare Workers, AWS Lambda) that cannot keep a TCP connection open.

## Features

- Works over HTTP, with no connection to open or close
- Native TTL with `PXAT`
- Namespace support for key isolation across multiple Keyv instances
- `setMany`, `getMany`, `deleteMany`, and `hasMany` batch operations in one request each
- Async `iterator` support with namespace-aware filtering
- `createKeyv` helper for quick setup

## Table of Contents

- [Install](#install)
- [Quick Start with createKeyv](#quick-start-with-createkeyv)
- [Usage](#usage)
- [Usage with an Existing Client](#usage-with-an-existing-client)
- [Usage with Namespaces](#usage-with-namespaces)
- [Commands per Call](#commands-per-call)
- [Options](#options)
- [Errors](#errors)
- [Properties](#properties)
- [Methods](#methods)
- [License](#license)

## Install

```shell
npm install --save keyv @keyv/upstash
```

## Quick Start with createKeyv

```js
import { createKeyv } from '@keyv/upstash';

// With no options, the adapter uses Redis.fromEnv()
const keyv = createKeyv();

// set a value
await keyv.set('foo', 'bar');

// get a value
const value = await keyv.get('foo');

// set with TTL (milliseconds)
await keyv.set('foo', 'bar', 60000);

// delete a value
await keyv.delete('foo');
```

## Usage

Give the REST URL and token of your Upstash Redis database. Do this in runtimes that have no `process.env`, such as Cloudflare Workers without Node.js compatibility, because `Redis.fromEnv()` cannot read it there.

```js
import Keyv from 'keyv';
import KeyvUpstash from '@keyv/upstash';

const store = new KeyvUpstash({
  url: 'https://your-database.upstash.io',
  token: 'your-token',
});

const keyv = new Keyv(store);

await keyv.set('foo', 'bar');
const value = await keyv.get('foo'); // 'bar'
```

## Usage with an Existing Client

You can give an `@upstash/redis` client. Create it with `automaticDeserialization: false`. Keyv stores serialized strings, and the client must return them as stored. The constructor throws an error for a client without this setting.

```js
import Keyv from 'keyv';
import KeyvUpstash from '@keyv/upstash';
import { Redis } from '@upstash/redis';

const redis = Redis.fromEnv({ automaticDeserialization: false });
const keyv = new Keyv(new KeyvUpstash(redis));
```

Give the namespace options as the second argument:

```js
const store = new KeyvUpstash(redis, { namespace: 'cache', namespaceSeparator: ':' });
// or
const keyv = createKeyv(redis, { namespace: 'cache' });
```

This is also how you use the edge builds of `@upstash/redis`. In Cloudflare Workers, read the credentials from the `env` binding:

```js
import Keyv from 'keyv';
import KeyvUpstash from '@keyv/upstash';
import { Redis } from '@upstash/redis/cloudflare';

export default {
  async fetch(request, env) {
    const redis = Redis.fromEnv(env, { automaticDeserialization: false });
    const keyv = new Keyv(new KeyvUpstash(redis, { namespace: 'cache' }));
    // ...
  },
};
```

In Fastly Compute, pass the backend name:

```js
import { Redis } from '@upstash/redis/fastly';

const redis = new Redis({
  url: '<UPSTASH_REDIS_REST_URL>',
  token: '<UPSTASH_REDIS_REST_TOKEN>',
  backend: 'upstash',
  automaticDeserialization: false,
});
const store = new KeyvUpstash(redis);
```

## Usage with Namespaces

```js
import Keyv from 'keyv';
import KeyvUpstash from '@keyv/upstash';

// Keyv gives its namespace to the adapter, which stores `foo` as `namespace1::foo`.
// Give each Keyv instance its own adapter.
const keyv1 = new Keyv(new KeyvUpstash(), { namespace: 'namespace1' });
const keyv2 = new Keyv(new KeyvUpstash(), { namespace: 'namespace2' });

// keys are isolated by namespace
await keyv1.set('foo', 'bar1');
await keyv2.set('foo', 'bar2');

const value1 = await keyv1.get('foo'); // 'bar1'
const value2 = await keyv2.get('foo'); // 'bar2'
```

## Commands per Call

Upstash bills each Redis command. Batch methods send one HTTP request, but every command in it counts.

| Method | Commands |
|---|---|
| `get`, `set`, `has` | 1 |
| `getMany(keys)` | 1 (`MGET`) |
| `setMany(entries)` | one `SET` per entry |
| `hasMany(keys)` | one `EXISTS` per key |
| `delete(key)` | 4 (`MULTI`, `EXISTS`, `DEL`, `EXEC`) |
| `deleteMany(keys)` | `2N + 2` for `N` keys |
| `clear()` | one `SCAN` per batch of about `clearBatchSize` keys in the database, plus one `DEL` per batch that has keys to delete |
| `iterator()` | one `SCAN` per batch of about `clearBatchSize` keys in the database, plus one `MGET` for each group of up to 100 keys that it reads |

`delete` and `deleteMany` check each key with `EXISTS` before the `DEL`, so the result is right for a key that has expired but was not yet removed.

`SCAN` examines all keys in the database, not only the keys in your namespace. The default `clearBatchSize` is `1000`.

## Options

| Option | Type | Default | Description |
|---|---|---|---|
| `url` | `string` | — | The REST URL of the Upstash Redis database. |
| `token` | `string` | — | The REST token of the Upstash Redis database. |
| `namespace` | `string` | `undefined` | Key prefix for namespace isolation. |
| `namespaceSeparator` | `string` | `'::'` | Separator placed between the namespace and key. |
| `clearBatchSize` | `number` | `1000` | The `SCAN` count that `clear()` and `iterator()` use. |

When you do not give `url` and `token`, the adapter uses `Redis.fromEnv()`.

## Errors

On an HTTP error, `@upstash/redis` adds the command to the error message. For a response that is not valid JSON, it adds the response text. Both can contain keys and values. The adapter removes them before the error goes to your code.

The adapter does not change the errors of your own `.client` calls. With auto-pipelining, the client sends calls from the same moment in one request. Thus such an error can contain commands of the adapter. To prevent this, give the adapter its own client.

## Properties

### .client

The underlying `@upstash/redis` client.

| Type | Default |
|---|---|
| `Redis` | Made from the options |

### .namespace

Key prefix for namespace isolation. When set, all keys are stored as `<namespace><namespaceSeparator><key>`.

| Type | Default |
|---|---|
| `string \| undefined` | `undefined` |

### .namespaceSeparator

The separator between the namespace and key.

| Type | Default |
|---|---|
| `string` | `'::'` |

### .clearBatchSize

The `SCAN` count that `clear()` and `iterator()` use. A value that is not above zero emits `error` and does not change it.

| Type | Default |
|---|---|
| `number` | `1000` |

## Methods

### constructor(clientOrOptions?, options?)

Creates a new `KeyvUpstash` instance. Give a `KeyvUpstashOptions` object or an `@upstash/redis` client. The optional second argument takes `namespace`, `namespaceSeparator`, and `clearBatchSize`, for use with a client.

### .get(key)

Gets a value. Returns the stored value, or `undefined` if the key does not exist.

### .getMany(keys)

Gets multiple values with one `MGET`. Returns an array of values (`undefined` for missing keys).

### .set(key, value, expires?)

Stores a string value with an optional absolute `expires` timestamp (Unix ms since epoch). The key expires at that time with `PXAT`. The time is rounded up to a whole millisecond. A time at or below zero expires the key at once, and a value that is not a finite number stores the key with no expiry.

### .setMany(entries)

Stores multiple `{ key, value, expires? }` entries in one pipeline request. Returns a `boolean[]` with per-entry success.

### .delete(key)

Deletes a key. Returns `true` if the key existed, `false` otherwise.

### .deleteMany(keys)

Deletes multiple keys in one transaction. Returns a `boolean[]` that tells which keys existed.

### .has(key)

Returns `true` if a key exists, `false` otherwise.

### .hasMany(keys)

Returns a `boolean[]` that tells if each key exists.

### .clear()

Deletes the keys in the current namespace. It finds them with `SCAN`, and matches the namespace literally. With no namespace, it deletes the keys that do not contain the separator.

### .iterator()

Returns an async iterator over `[key, value]` pairs in the current namespace. The namespace prefix is removed from the returned keys.

```js
for await (const [key, value] of store.iterator()) {
  console.log(key, value);
}
```

### .disconnect()

Does nothing. `@upstash/redis` uses HTTP requests, so there is no connection to close.

### .formatKey(key)

Returns the stored key: `<namespace><namespaceSeparator><key>`, or the key when no namespace is set.

## License

[MIT © Jared Wray](LICENSE)
