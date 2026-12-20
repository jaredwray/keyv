import type { Bucket } from "@google-cloud/storage";
import {
	keyvApiTests,
	keyvIteratorTests,
	keyvTestSuite,
	keyvValueTests,
	storageTestSuite,
} from "@keyv/test-suite";
import Keyv, { type KeyvOptions } from "keyv";
import { beforeAll, describe, expect, it } from "vitest";
import { GcsProvider } from "../src/gcs.js";
import KeyvObjectStorage from "../src/index.js";
import {
	adapterKeyTests,
	createGcsBucket,
	createGcsStorage,
	providerContractTests,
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

describe("GcsProvider contract", () => {
	// fake-gcs-server ignores `ifGenerationMatch` on DELETE, so the emulator cannot prove the
	// conditional delete. Cloud Storage honors it.
	providerContractTests(provider, {
		missingDeleteResult: false,
		conditionalDelete: false,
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
