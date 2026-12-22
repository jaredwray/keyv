import type { Server } from "node:http";
import type { Bucket } from "@google-cloud/storage";
import {
	keyvApiTests,
	keyvIteratorTests,
	keyvTestSuite,
	keyvValueTests,
	storageTestSuite,
} from "@keyv/test-suite";
import Keyv, { type KeyvOptions } from "keyv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GcsProvider } from "../src/gcs.js";
import KeyvObjectStorage from "../src/index.js";
import {
	adapterKeyTests,
	createGcsBucket,
	createGcsStorage,
	providerContractTests,
	startGcsPreconditionServer,
	uniqueName,
	unreachableEndpoint,
} from "./helpers.js";

let bucket: Bucket;

beforeAll(async () => {
	bucket = await createGcsBucket();
});

const provider = () => new GcsProvider({ bucket });
const store = () => new KeyvObjectStorage({ provider: provider() });

/** Keyv with serialization off. */
class RawKeyv extends Keyv {
	constructor(options?: KeyvOptions) {
		super({ serialization: false, ...options });
	}
}

/**
 * Gives the bucket with a `file` that does a write immediately before a download. This is the
 * sequence when a different client replaces the object between the two calls of a read.
 * @param write - The write of the different client.
 * @param times - The number of downloads that the write comes before.
 */
function replaceBeforeDownload(write: () => Promise<void>, times: number): Bucket {
	let left = times;
	const racing = Object.create(bucket) as Bucket;
	racing.file = (name, options) => {
		const file = bucket.file(name, options);
		if (options?.generation !== undefined && left > 0) {
			left--;
			const download = file.download.bind(file);
			file.download = (async () => {
				await write();
				return download();
			}) as typeof file.download;
		}

		return file;
	};

	return racing;
}

describe("GcsProvider contract", () => {
	let server: Server;
	let conditionalBucket: Bucket;

	beforeAll(async () => {
		const started = await startGcsPreconditionServer();
		server = started.server;
		conditionalBucket = createGcsStorage(started.endpoint).bucket(bucket.name);
	});

	afterAll(() => {
		server.closeAllConnections();
		server.close();
	});

	providerContractTests(() => new GcsProvider({ bucket: conditionalBucket }), {
		missingDeleteResult: false,
		conditionalDelete: true,
		unreachable: () =>
			new GcsProvider({ bucket: createGcsStorage(unreachableEndpoint).bucket("unreachable") }),
	});
});

describe("GCS compliance", () => {
	keyvTestSuite(it, Keyv, store);
	keyvIteratorTests(it, Keyv, store);
	storageTestSuite(it, store);
});

describe("GCS with serialization off", () => {
	keyvApiTests(it, RawKeyv as typeof Keyv, store);
	keyvValueTests(it, RawKeyv as typeof Keyv, store);
});

describe("GCS keys", () => {
	adapterKeyTests(store);
});

describe("GcsProvider", () => {
	it("needs a bucket", () => {
		expect(() => new GcsProvider({} as never)).toThrow(TypeError);
	});

	it("sets customTime to the expiry so lifecycle rules can use it", async () => {
		const p = new GcsProvider({ bucket });
		expect(p.bucket).toBe(bucket);
		const key = uniqueName("custom-time");
		const expires = Date.now() + 60_000;
		await p.put(key, "value", { metadata: {}, contentType: "text/plain", expires });
		const [metadata] = await bucket.file(key).getMetadata();
		expect(new Date(metadata.customTime as string).getTime()).toBe(expires);
		expect(metadata.contentType).toBe("text/plain");
	});

	it("does not set customTime when setCustomTime is off", async () => {
		const p = new GcsProvider({
			bucket,
			setCustomTime: false,
			saveOptions: { metadata: { cacheControl: "no-store" } },
		});
		const key = uniqueName("no-custom-time");
		await p.put(key, "value", {
			metadata: {},
			contentType: "text/plain",
			expires: Date.now() + 60_000,
		});
		const [metadata] = await bucket.file(key).getMetadata();
		expect(metadata.customTime).toBeUndefined();
		expect(metadata.cacheControl).toBe("no-store");
	});

	it("stores an entry whose expiry is after the year 9999, without customTime", async () => {
		const adapter = store();
		const key = uniqueName("far-expiry");
		// The last millisecond of the year 9999 is 253402300799999.
		expect(await adapter.set(key, "value", 253_402_300_800_000)).toBe(true);
		expect(await adapter.set(`${key}-max`, "value", Number.MAX_SAFE_INTEGER)).toBe(true);
		expect(await adapter.get(key)).toBe("value");
		expect(await adapter.get(`${key}-max`)).toBe("value");
		const [metadata] = await bucket.file(adapter.formatKey(key)).getMetadata();
		expect(metadata.customTime).toBeUndefined();
	});

	it("get gives the new value when a write replaces the object during the read", async () => {
		const key = uniqueName("replaced");
		const putOptions = { metadata: {}, contentType: "text/plain" };
		const writer = new GcsProvider({ bucket });
		await writer.put(key, "old", putOptions);
		const racing = replaceBeforeDownload(() => writer.put(key, "new", putOptions), 1);
		expect((await new GcsProvider({ bucket: racing }).get(key))?.body).toBe("new");
	});

	it("get throws when a write replaces the object during each read", async () => {
		const key = uniqueName("replaced");
		const putOptions = { metadata: {}, contentType: "text/plain" };
		const writer = new GcsProvider({ bucket });
		await writer.put(key, "old", putOptions);
		const racing = replaceBeforeDownload(() => writer.put(key, "new", putOptions), Infinity);
		await expect(new GcsProvider({ bucket: racing }).get(key)).rejects.toMatchObject({
			status: 404,
		});
	});

	it("emits the error of a missing bucket on a write", async () => {
		const adapter = new KeyvObjectStorage({
			provider: new GcsProvider({ bucket: createGcsStorage().bucket(uniqueName("missing")) }),
		});
		const errors: unknown[] = [];
		adapter.on("error", (error) => errors.push(error));
		expect(await adapter.set("key", "value")).toBe(false);
		await adapter.clear();
		expect(errors).toHaveLength(2);
	});
});
