<h1 align="center"><img width="250" src="https://jaredwray.com/images/keyv.svg" alt="keyv"></h1>

> Simple key-value storage with support for multiple backends

[![build](https://github.com/jaredwray/keyv/actions/workflows/tests.yaml/badge.svg)](https://github.com/jaredwray/keyv/actions/workflows/tests.yaml)
[![bun](https://github.com/jaredwray/keyv/actions/workflows/bun-test.yaml/badge.svg)](https://github.com/jaredwray/keyv/actions/workflows/bun-test.yaml)
[![browser](https://github.com/jaredwray/keyv/actions/workflows/browser-compat.yaml/badge.svg)](https://github.com/jaredwray/keyv/actions/workflows/browser-compat.yaml)
[![](https://data.jsdelivr.com/v1/package/npm/keyv/badge)](https://www.jsdelivr.com/package/npm/keyv)
[![codecov](https://codecov.io/gh/jaredwray/keyv/graph/badge.svg?token=bRzR3RyOXZ)](https://codecov.io/gh/jaredwray/keyv)
[![npm](https://img.shields.io/npm/dm/keyv.svg)](https://www.npmjs.com/package/keyv)
[![npm](https://img.shields.io/npm/v/keyv.svg)](https://www.npmjs.com/package/keyv) 

# Getting Started

Keyv provides a consistent interface for key-value storage across multiple backends via storage adapters. It supports TTL-based expiry, making it suitable as a cache or a persistent key-value store.

Install Keyv:

```
npm install keyv
```

By default everything is stored in memory. You can optionally install a storage adapter for persistent backends:

```
npm install @keyv/redis
```

Use it:

```js
import Keyv from 'keyv';

const keyv = new Keyv();
await keyv.set('foo', 'bar');
await keyv.get('foo'); // 'bar'
```

For the full API documentation, see the [Keyv README](https://github.com/jaredwray/keyv/blob/main/core/keyv/README.md).

# Project Structure

This monorepo is organized into categorized directories:

```
core/             Core packages
  keyv/             Main Keyv library
  test-suite/       Shared test suite for API compliance
  bigmap/           Scalable in-memory Map
serialization/    Serialization packages
  superjson/        SuperJSON serializer (@keyv/serialize-superjson)
  msgpackr/         MessagePack serializer (@keyv/serialize-msgpackr)
compression/      Compression adapters
  compress-brotli/
  compress-gzip/
  compress-lz4/
storage/          Storage adapters
  redis/  postgres/  mysql/  mongo/  sqlite/
  memcache/  etcd/  valkey/  valkey-glide/  dynamo/  cloudflare-kv/  fs/  upstash/
  object-storage/
website/          Documentation website (keyv.org)
```

# Packages

* [keyv](https://github.com/jaredwray/keyv/tree/main/core/keyv) - Simple key-value storage with support for multiple backends
* [test-suite](https://github.com/jaredwray/keyv/tree/main/core/test-suite) - Test suite for Keyv API compliance
* [bigmap](https://github.com/jaredwray/keyv/tree/main/core/bigmap) - Scalable in-memory Map

## Storage Adapters
* [cloudflare-kv](https://github.com/jaredwray/keyv/tree/main/storage/cloudflare-kv) - Cloudflare Workers KV storage adapter
* [dynamo](https://github.com/jaredwray/keyv/tree/main/storage/dynamo) - DynamoDB storage adapter
* [etcd](https://github.com/jaredwray/keyv/tree/main/storage/etcd) - Etcd storage adapter
* [fs](https://github.com/jaredwray/keyv/tree/main/storage/fs) - File system storage adapter
* [memcache](https://github.com/jaredwray/keyv/tree/main/storage/memcache) - Memcache storage adapter
* [mongo](https://github.com/jaredwray/keyv/tree/main/storage/mongo) - MongoDB storage adapter
* [mysql](https://github.com/jaredwray/keyv/tree/main/storage/mysql) - MySQL/MariaDB storage adapter
* [object-storage](https://github.com/jaredwray/keyv/tree/main/storage/object-storage) - Object storage adapter for Amazon S3, Azure Blob Storage, Google Cloud Storage, and Cloudflare R2
* [postgres](https://github.com/jaredwray/keyv/tree/main/storage/postgres) - PostgreSQL storage adapter
* [redis](https://github.com/jaredwray/keyv/tree/main/storage/redis) - Redis storage adapter
* [sqlite](https://github.com/jaredwray/keyv/tree/main/storage/sqlite) - SQLite storage adapter
* [upstash](https://github.com/jaredwray/keyv/tree/main/storage/upstash) - [Upstash Redis](https://upstash.com/docs/redis/overall/getstarted) storage adapter over HTTP, for serverless and edge runtimes
* [valkey](https://github.com/jaredwray/keyv/tree/main/storage/valkey) - Valkey (Open Source Redis) storage adapter
* [valkey-glide](https://github.com/jaredwray/keyv/tree/main/storage/valkey-glide) - Valkey GLIDE storage adapter

## Compression Adapters

* [compress-brotli](https://github.com/jaredwray/keyv/tree/main/compression/compress-brotli) - Brotli compression adapter
* [compress-gzip](https://github.com/jaredwray/keyv/tree/main/compression/compress-gzip) - Gzip compression adapter
* [compress-lz4](https://github.com/jaredwray/keyv/tree/main/compression/compress-lz4) - LZ4 compression adapter

## Serialization

The default serializer (`KeyvJsonSerializer`) is built into the core `keyv` package. Alternative serializers are available as separate packages:

* [serialize-superjson](https://github.com/jaredwray/keyv/tree/main/serialization/superjson) - SuperJSON serializer with Date, Map, Set, BigInt support (@keyv/serialize-superjson)
* [serialize-msgpackr](https://github.com/jaredwray/keyv/tree/main/serialization/msgpackr) - High-performance MessagePack serializer (@keyv/serialize-msgpackr)

## Third-party Storage Adapters

We love the community and the third-party storage adapters they have built. They enable Keyv to be used with even more backends and use cases.

View the complete list of third-party storage adapters and learn how to build your own at https://keyv.org/docs/storage-adapters/third-party/

# Contributing

[Open an issue](https://github.com/jaredwray/keyv/issues/new/choose) to report a bug, request a feature, or suggest a documentation change.
For bugs, include the package version, a small example, and the expected and actual results.

For questions, include the relevant code and context. We use the `question` label for these issues.
For a new storage adapter, describe the backend and your use case.
We use the `storage adapter` label and allow 30–60 days for community feedback before triage.

Only maintainers and trusted collaborators can open pull requests.
[Read why Jared changed how he accepts open source contributions](https://jaredwray.com/blog/open-source-contributions).

See the [contribution guide](https://github.com/jaredwray/keyv/blob/main/CONTRIBUTING.md) and [Code of Conduct](https://github.com/jaredwray/keyv/blob/main/CODE_OF_CONDUCT.md).
To report a vulnerability in private, follow the [security policy](https://github.com/jaredwray/keyv/blob/main/SECURITY.md).

# Keyv v5 to v6

Keyv v6 is the current stable release, starting with 6.1.0. It includes several major changes such as improved TypeScript support, enhanced hooks system, and streamlined storage adapter interfaces. See the full migration guide at https://keyv.org/docs/migration/v5-to-v6/ (coming from v4? start with https://keyv.org/docs/migration/v4-to-v5/).

Using an AI coding agent? Tell it: *"Upgrade this project to Keyv v6 using https://keyv.org/skills/migrate"*. The migration skill lives in [skills/keyv-migrate](skills/keyv-migrate/SKILL.md) and can also be installed with `npx skills add jaredwray/keyv --skill keyv-migrate`.

The previous documentation site is archived at https://keyv.org/v5/.

No major functionality will be added to Keyv v5. Only maintenance and security fixes will be applied going forward.

# License

[MIT © Jared Wray](./LICENSE)
