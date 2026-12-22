# @keyv/object-storage [<img width="100" align="right" src="https://jaredwray.com/images/keyv-symbol.svg" alt="keyv">](https://github.com/jaredwray/keyv)

> Object storage adapter for [Keyv](https://github.com/jaredwray/keyv): Amazon S3, Azure Blob Storage, Google Cloud Storage, and Cloudflare R2

[![build](https://github.com/jaredwray/keyv/actions/workflows/tests.yaml/badge.svg)](https://github.com/jaredwray/keyv/actions/workflows/tests.yaml)
[![codecov](https://codecov.io/gh/jaredwray/keyv/branch/main/graph/badge.svg?token=bRzR3RyOXZ)](https://codecov.io/gh/jaredwray/keyv)
[![GitHub license](https://img.shields.io/github/license/jaredwray/keyv)](https://github.com/jaredwray/keyv/blob/main/LICENSE)
[![npm](https://img.shields.io/npm/v/@keyv/object-storage.svg)](https://www.npmjs.com/package/@keyv/object-storage)
[![npm](https://img.shields.io/npm/dm/@keyv/object-storage)](https://npmjs.com/package/@keyv/object-storage)

Use an object storage bucket as a Keyv store. Object storage is a good fit for large values, such as rendered pages, files, or API responses, because it has no small size limit. Each provider uses the native SDK of its service:

| Service | Provider | Import | SDK |
| --- | --- | --- | --- |
| Amazon S3 | `S3Provider` | `@keyv/object-storage/s3` | `@aws-sdk/client-s3` |
| Azure Blob Storage | `AzureBlobProvider` | `@keyv/object-storage/azure` | `@azure/storage-blob` |
| Google Cloud Storage | `GcsProvider` | `@keyv/object-storage/gcs` | `@google-cloud/storage` |
| Cloudflare R2 | `R2Provider` | `@keyv/object-storage/r2` | `@aws-sdk/client-s3` |

## Features

- One adapter, `KeyvObjectStorage`, with a provider for each service. Each provider uses the native SDK of its service.
- You install only the SDK of the service that you use. The SDKs are optional peer dependencies.
- You give the client and a bucket that exists. The adapter does not create a bucket and does not change access settings, so you can manage your infrastructure as code.
- Expiry to the millisecond. The adapter keeps the expiry in the object metadata and enforces it on each read.
- Namespaces, and a `keyPrefix` option to share a bucket with other data.
- `setMany`, `getMany`, `hasMany`, and `deleteMany`, with a `concurrency` limit. `deleteMany` and `clear` use the batch delete API of S3, R2, and Azure.
- An async `iterator` that reads the bucket page by page.

## Table of Contents

- [Install](#install)
- [Quick Start](#quick-start)
- [Amazon S3](#amazon-s3)
- [Azure Blob Storage](#azure-blob-storage)
- [Google Cloud Storage](#google-cloud-storage)
- [Cloudflare R2](#cloudflare-r2)
- [Other S3-Compatible Services](#other-s3-compatible-services)
- [Expiry and Cleanup](#expiry-and-cleanup)
- [Namespaces and clear()](#namespaces-and-clear)
- [How Values Are Stored](#how-values-are-stored)
- [Options](#options)
- [Provider Options](#provider-options)
- [Properties](#properties)
- [Methods](#methods)
- [Write a Provider](#write-a-provider)
- [Testing](#testing)
- [License](#license)

## Install

Install the adapter, `keyv`, and the SDK of your service:

```shell
# Amazon S3 or Cloudflare R2
npm install --save keyv @keyv/object-storage @aws-sdk/client-s3

# Azure Blob Storage
npm install --save keyv @keyv/object-storage @azure/storage-blob

# Google Cloud Storage
npm install --save keyv @keyv/object-storage @google-cloud/storage
```

## Quick Start

```js
import { S3Client } from '@aws-sdk/client-s3';
import { createKeyv } from '@keyv/object-storage';
import { S3Provider } from '@keyv/object-storage/s3';

const keyv = createKeyv({
  provider: new S3Provider({ client: new S3Client({ region: 'us-east-1' }), bucket: 'my-cache' }),
  namespace: 'app',
});

await keyv.set('foo', 'bar', 60_000); // expires after 60 seconds
const value = await keyv.get('foo');
await keyv.delete('foo');
```

## Amazon S3

```js
import { S3Client } from '@aws-sdk/client-s3';
import Keyv from 'keyv';
import KeyvObjectStorage from '@keyv/object-storage';
import { S3Provider } from '@keyv/object-storage/s3';

const store = new KeyvObjectStorage({
  provider: new S3Provider({ client: new S3Client({ region: 'us-east-1' }), bucket: 'my-cache' }),
});
const keyv = new Keyv({ store, namespace: 'app' });
```

The IAM policy needs `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject`, and `s3:ListBucket` on the bucket. Without `s3:ListBucket`, S3 returns `403` for a missing key, and the adapter emits an `error` event instead of a miss.

A HEAD request has no error body, so S3 cannot tell a missing bucket from a missing key. Thus `has()` and `delete()` give `false` for a bucket that does not exist. Other methods emit an `error` event. Google Cloud Storage has the same limit for each read.

To set encryption or a storage class, use `putObjectInput`:

```js
new S3Provider({ client, bucket: 'my-cache', putObjectInput: { ServerSideEncryption: 'aws:kms' } });
```

## Azure Blob Storage

```js
import { ContainerClient } from '@azure/storage-blob';
import KeyvObjectStorage from '@keyv/object-storage';
import { AzureBlobProvider } from '@keyv/object-storage/azure';

const containerClient = new ContainerClient(process.env.AZURE_STORAGE_CONNECTION_STRING, 'my-cache');
const store = new KeyvObjectStorage({ provider: new AzureBlobProvider({ containerClient }) });
```

The provider stores each value as a block blob. `deleteMany` and `clear` use a blob batch of up to 256 blobs. If your account does not support blob batch, set `batchDelete: false`. The provider runs in Node.js.

## Google Cloud Storage

```js
import { Storage } from '@google-cloud/storage';
import KeyvObjectStorage from '@keyv/object-storage';
import { GcsProvider } from '@keyv/object-storage/gcs';

const bucket = new Storage().bucket('my-cache');
const store = new KeyvObjectStorage({ provider: new GcsProvider({ bucket }) });
```

The Node.js SDK has no batch delete, so `deleteMany` and `clear` delete the objects one by one, with no more than `concurrency` calls at the same time. A read makes two calls: one for the metadata and one for the body of the same generation. If a write replaces the object between the two calls, the provider reads again, for a maximum of three times.

Cloud Storage accepts approximately one write each second to the same object name. Do not use it for a key that changes many times each second.

## Cloudflare R2

`R2Provider` uses the R2 S3-compatible API. Give your account ID and an R2 API token:

```js
import KeyvObjectStorage from '@keyv/object-storage';
import { R2Provider } from '@keyv/object-storage/r2';

const store = new KeyvObjectStorage({
  provider: new R2Provider({
    bucket: 'my-cache',
    accountId: process.env.R2_ACCOUNT_ID,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
    },
    // jurisdiction: 'eu', // for a bucket with a jurisdiction
  }),
});
```

The provider makes an S3 client with the R2 endpoint, the region `auto`, and checksums only when an operation requires them. To configure the client yourself, use `createR2Client` and give the result as `client`:

```js
import { createR2Client, R2Provider } from '@keyv/object-storage/r2';

const client = createR2Client({ accountId, credentials, config: { maxAttempts: 5 } });
const provider = new R2Provider({ client, bucket: 'my-cache' });
```

## Other S3-Compatible Services

`S3Provider` works with other services that have an S3-compatible API, such as DigitalOcean Spaces or MinIO. Configure the S3 client for the service:

```js
import { S3Client } from '@aws-sdk/client-s3';
import { S3Provider } from '@keyv/object-storage/s3';

// DigitalOcean Spaces
const client = new S3Client({
  endpoint: 'https://nyc3.digitaloceanspaces.com',
  region: 'us-east-1',
  credentials: { accessKeyId, secretAccessKey },
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
});
const provider = new S3Provider({ client, bucket: 'my-cache' });
```

If the service does not support `DeleteObjects`, set `batchDelete: false`.

## Expiry and Cleanup

Object storage services do not have an expiry for each object. The adapter keeps the absolute expiry in the object metadata and enforces it:

- `get`, `getMany`, `has`, `hasMany`, and `iterator` do not return an expired entry. They delete it.
- `delete` and `deleteMany` delete an expired entry and return `false` for it.

An expired object that the adapter never reads again stays in the bucket. Add a lifecycle rule to delete old objects. Use a rule that is longer than your longest TTL:

| Service | Lifecycle rule |
| --- | --- |
| Amazon S3 | An expiration rule on the key prefix, N days after creation |
| Cloudflare R2 | An object lifecycle rule on the key prefix, N days after creation |
| Azure Blob Storage | A lifecycle management rule that deletes blobs N days after modification |
| Google Cloud Storage | A `Delete` rule with `daysSinceCustomTime`. The provider sets `customTime` to the expiry of each object with a TTL. It does not set `customTime` for an expiry after the year 9999 |

If versioning or soft delete is on for the bucket, the service keeps deleted data. Turn these features off for a cache bucket, or add a rule for old versions.

## Namespaces and clear()

The object key is the `keyPrefix`, then the namespace and `namespaceSeparator`, then the key:

```
<keyPrefix><namespace>::<key>
```

There is no default namespace. `clear()` deletes all objects under `<keyPrefix><namespace>::`. With no namespace, `clear()` deletes all objects under `keyPrefix`. **With no namespace and no `keyPrefix`, `clear()` deletes all objects in the bucket.** If the bucket holds other data, set a `keyPrefix` or a namespace.

**Do not put the separator in a namespace.** The adapter does not escape the separator in a namespace, as the other Keyv adapters do not. Thus namespace `a` with key `b::x` and namespace `a::b` with key `x` use the same object. Also, `clear()` and `iterator()` of namespace `a` include the objects of namespace `a::b`.

## How Values Are Stored

- Each entry is one object. The body is the value. Keyv gives the value as a serialized string, and the adapter stores it as UTF-8 text.
- The adapter escapes `%`, `\`, control characters, lone surrogates, and the characters U+FFFE and U+FFFF in the key, and the `.` and `..` path segments. Thus each key gives a valid object key, and a key such as `../x` cannot get out of its namespace.
- The metadata `keyvexpires` holds the expiry in Unix milliseconds. The adapter writes it only for an entry with a TTL.
- When Keyv serialization is off, the adapter stores other values as JSON. The metadata `keyvkind` tells how to read them.
- The content type is `text/plain; charset=utf-8`. Use the `contentType` option to change it.

A key, with its prefix and namespace, can have a maximum of 1024 bytes on S3, R2, and Google Cloud Storage, and 1024 characters on Azure Blob Storage. The escape can make a key longer.

## Options

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `provider` | `ObjectStorageProvider` | (necessary) | The provider for your service |
| `namespace` | `string` | `undefined` | The namespace of the keys |
| `namespaceSeparator` | `string` | `"::"` | The text between the namespace and the key |
| `keyPrefix` | `string` | `""` | Text in front of each object key, such as `"cache/"` |
| `concurrency` | `number` | `10` | The maximum number of calls at the same time in a batch method |
| `listPageSize` | `number` | service default | The page size for `clear()` and `iterator()` |
| `contentType` | `string` | `"text/plain; charset=utf-8"` | The content type of the objects |

## Provider Options

**`S3Provider`** (`@keyv/object-storage/s3`)

| Option | Default | Description |
| --- | --- | --- |
| `client` | (necessary) | An `S3Client` |
| `bucket` | (necessary) | The name of a bucket that exists |
| `batchDelete` | `true` | Use `DeleteObjects` for `deleteMany` and `clear` |
| `conditionalDelete` | `false` | Send `If-Match` when the adapter deletes an expired object. Thus a new value that a different client wrote stays. Without it, a read of an expired object can delete a value that a different client wrote at the same time. Set it to `true` for Amazon S3. Use it with a different service only if the service supports `If-Match` on `DeleteObject` |
| `putObjectInput` | `{}` | More `PutObject` input, such as `ServerSideEncryption` or `StorageClass` |

**`R2Provider`** (`@keyv/object-storage/r2`): the `S3Provider` options. Instead of `client`, you can give `accountId`, `credentials`, and an optional `jurisdiction`.

**`AzureBlobProvider`** (`@keyv/object-storage/azure`)

| Option | Default | Description |
| --- | --- | --- |
| `containerClient` | (necessary) | A `ContainerClient` for a container that exists |
| `batchDelete` | `true` | Use a blob batch for `deleteMany` and `clear` |
| `uploadOptions` | `{}` | More upload options, such as `tier` |

**`GcsProvider`** (`@keyv/object-storage/gcs`)

| Option | Default | Description |
| --- | --- | --- |
| `bucket` | (necessary) | A `Bucket` that exists, from `new Storage().bucket(name)` |
| `setCustomTime` | `true` | Set `customTime` to the expiry, for a `daysSinceCustomTime` lifecycle rule |
| `saveOptions` | `{}` | More save options, such as `kmsKeyName` |

## Properties

| Property | Description |
| --- | --- |
| `provider` | The provider (read-only) |
| `namespace` | The namespace. You can change it |
| `namespaceSeparator` | The text between the namespace and the key. You can change it |
| `keyPrefix` | The key prefix (read-only) |
| `concurrency` | The maximum number of calls at the same time. You can change it |

## Methods

| Method | Description |
| --- | --- |
| `set(key, value, expires?)` | Stores a value. `expires` is an absolute Unix timestamp in milliseconds |
| `setMany(entries)` | Stores many values |
| `get(key)` | Gets a value, or `undefined` |
| `getMany(keys)` | Gets many values |
| `has(key)` | Tells if a key exists and did not expire |
| `hasMany(keys)` | Tells if many keys exist |
| `delete(key)` | Deletes a key. Returns `true` if it held a value that did not expire |
| `deleteMany(keys)` | Deletes many keys |
| `clear()` | Deletes all objects under the key prefix and namespace |
| `iterator()` | Gives `[key, value]` pairs for the namespace |
| `formatKey(key)` | Gives the full object key for a key |
| `disconnect()` | Does nothing. You own the client |

A failed operation emits an `error` event and gives `undefined` or `false`. Keyv then resolves to its fallback value if you attach an `error` listener, and rejects if you do not. `iterator()` is different: it throws the error, as the other Keyv adapters do.

## Write a Provider

A provider is an object with the `ObjectStorageProvider` type: `get`, `head`, `put`, `delete`, `list`, and an optional `deleteMany`. The adapter does the Keyv logic: keys, expiry, values, and errors. A provider does only the storage calls. See `src/types.ts` for the contract.

```js
import KeyvObjectStorage from '@keyv/object-storage';

const store = new KeyvObjectStorage({ provider: myProvider });
```

## Testing

The tests run against local emulators in Docker: [S3Mock](https://github.com/adobe/S3Mock) for S3 and R2, [Azurite](https://github.com/Azure/Azurite) for Azure Blob Storage, and [fake-gcs-server](https://github.com/fsouza/fake-gcs-server) for Google Cloud Storage. Start them with `pnpm test:services:start` from the repository root, then run `pnpm test` in this package.

The integration tests use the real services. The `integration-tests` workflow runs them by hand. See [test/integration/README.md](test/integration/README.md) for the setup.

## License

[MIT © Jared Wray](LICENSE)
