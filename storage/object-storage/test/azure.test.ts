import { BlobServiceClient, type ContainerClient } from "@azure/storage-blob";
import {
	keyvApiTests,
	keyvIteratorTests,
	keyvTestSuite,
	keyvValueTests,
	storageTestSuite,
} from "@keyv/test-suite";
import Keyv, { type KeyvOptions } from "keyv";
import { beforeAll, describe, expect, it } from "vitest";
import { AzureBlobProvider } from "../src/azure.js";
import KeyvObjectStorage from "../src/index.js";
import {
	adapterKeyTests,
	azuriteConnectionString,
	createAzureContainer,
	createUnreachableContainer,
	providerContractTests,
	uniqueName,
} from "./helpers.js";

let containerClient: ContainerClient;

beforeAll(async () => {
	containerClient = await createAzureContainer();
});

const provider = () => new AzureBlobProvider({ containerClient });
const store = () => new KeyvObjectStorage({ provider: provider() });

/** Keyv with serialization off. */
class RawKeyv extends Keyv {
	constructor(options?: KeyvOptions) {
		super({ serialization: false, ...options });
	}
}

describe("AzureBlobProvider contract", () => {
	providerContractTests(provider, {
		missingDeleteResult: false,
		conditionalDelete: true,
		deleteManyCount: 257,
		unreachable: () => new AzureBlobProvider({ containerClient: createUnreachableContainer() }),
	});
});

describe("Azure compliance", () => {
	keyvTestSuite(it, Keyv, store);
	keyvIteratorTests(it, Keyv, store);
	storageTestSuite(it, store);
});

describe("Azure with serialization off", () => {
	keyvApiTests(it, RawKeyv as typeof Keyv, store);
	keyvValueTests(it, RawKeyv as typeof Keyv, store);
});

describe("Azure keys", () => {
	adapterKeyTests(store);
});

describe("AzureBlobProvider", () => {
	it("needs a container client", () => {
		expect(() => new AzureBlobProvider({} as never)).toThrow(TypeError);
	});

	it("passes upload options and sets the content type", async () => {
		const p = new AzureBlobProvider({
			containerClient,
			uploadOptions: { blobHTTPHeaders: { blobCacheControl: "no-store" } },
			batchDelete: false,
		});
		expect(p.containerClient).toBe(containerClient);
		expect(p.deleteMany).toBeUndefined();
		const key = uniqueName("headers");
		await p.put(key, "value", { metadata: {}, contentType: "text/plain" });
		const properties = await containerClient.getBlobClient(key).getProperties();
		expect(properties.cacheControl).toBe("no-store");
		expect(properties.contentType).toBe("text/plain");
	});

	it("throws when the batch delete fails for a blob", async () => {
		const p = provider();
		const key = uniqueName("leased");
		await p.put(key, "value", { metadata: {}, contentType: "text/plain" });
		// A blob with an active lease cannot be deleted without the lease ID.
		const lease = containerClient.getBlobClient(key).getBlobLeaseClient();
		await lease.acquireLease(15);
		try {
			await expect(p.deleteMany?.([key, uniqueName("missing")])).rejects.toThrow(
				/1 blob\(s\): 412 LeaseIdMissing/,
			);
		} finally {
			await lease.releaseLease();
		}
	});

	it("emits the error of a missing container instead of a miss", async () => {
		const missing = BlobServiceClient.fromConnectionString(
			azuriteConnectionString,
		).getContainerClient(uniqueName("missing"));
		const adapter = new KeyvObjectStorage({
			provider: new AzureBlobProvider({ containerClient: missing }),
		});
		const errors: unknown[] = [];
		adapter.on("error", (error) => errors.push(error));
		expect(await adapter.get("key")).toBeUndefined();
		expect(await adapter.set("key", "value")).toBe(false);
		expect(errors).toHaveLength(2);
		expect(errors[0]).toMatchObject({ statusCode: 404 });
	});
});
