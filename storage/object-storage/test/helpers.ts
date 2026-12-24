import { randomUUID } from "node:crypto";
import { createServer, type RequestOptions, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { json } from "node:stream/consumers";
import { CreateBucketCommand, S3Client } from "@aws-sdk/client-s3";
import { BlobServiceClient, type ContainerClient } from "@azure/storage-blob";
import { type Bucket, Storage } from "@google-cloud/storage";
import { PassThroughClient } from "google-auth-library";
import { expect, it } from "vitest";
import type { KeyvObjectStorage } from "../src/adapter.js";
import type { ObjectStorageProvider } from "../src/types.js";

export const s3Endpoint = "http://localhost:9090";
export const azuriteConnectionString =
	"DefaultEndpointsProtocol=http;AccountName=devstoreaccount1;AccountKey=Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==;BlobEndpoint=http://127.0.0.1:10000/devstoreaccount1;";
export const gcsEndpoint = "http://localhost:4443";

/** A unique bucket name, so test files do not share data. */
export const uniqueName = (prefix: string) => `${prefix}-${randomUUID().slice(0, 18)}`;

/** A local address where no service listens. */
export const unreachableEndpoint = "http://127.0.0.1:1";

/** Creates an S3 client for the S3 emulator. */
export function createS3Client(endpoint = s3Endpoint): S3Client {
	return new S3Client({
		endpoint,
		// Do not retry a call to the unreachable endpoint.
		maxAttempts: endpoint === s3Endpoint ? undefined : 1,
		region: "us-east-1",
		forcePathStyle: true,
		credentials: { accessKeyId: "test", secretAccessKey: "test" },
	});
}

/** Creates a new bucket in the S3 emulator. */
export async function createS3Bucket(client: S3Client): Promise<string> {
	const bucket = uniqueName("keyv-s3");
	await client.send(new CreateBucketCommand({ Bucket: bucket }));
	return bucket;
}

/** Creates a new container in Azurite. */
export async function createAzureContainer(): Promise<ContainerClient> {
	const service = BlobServiceClient.fromConnectionString(azuriteConnectionString);
	const container = service.getContainerClient(uniqueName("keyv-azure"));
	await container.create();
	return container;
}

/** Creates a container client for a port where no service listens. */
export function createUnreachableContainer(): ContainerClient {
	return BlobServiceClient.fromConnectionString(
		azuriteConnectionString.replace("http://127.0.0.1:10000", unreachableEndpoint),
		{ retryOptions: { maxTries: 1 } },
	).getContainerClient("unreachable");
}

/** Creates a storage client for the GCS emulator. */
export function createGcsStorage(apiEndpoint = gcsEndpoint): Storage {
	// The emulator needs no credentials. SDK version 9 calls its auth client for each request,
	// so give it a client that sends requests without credentials.
	return new Storage({
		apiEndpoint,
		projectId: "test",
		retryOptions: { autoRetry: apiEndpoint === gcsEndpoint },
		authClient: new PassThroughClient(),
	});
}

/** Creates a new bucket in the GCS emulator. */
export async function createGcsBucket(storage = createGcsStorage()): Promise<Bucket> {
	const [bucket] = await storage.createBucket(uniqueName("keyv-gcs"));
	return bucket;
}

/**
 * Starts a local server that sends each request to the GCS emulator. The emulator ignores
 * `ifGenerationMatch` on DELETE. This server applies that condition as Cloud Storage does: it gives
 * 412 and keeps the object when the generation is different.
 */
export async function startGcsPreconditionServer(): Promise<{ server: Server; endpoint: string }> {
	// Always connect to the emulator. The incoming request gives only the path.
	const { hostname, port: emulatorPort } = new URL(gcsEndpoint);
	const send = (path: string, options: RequestOptions) =>
		request({ ...options, hostname, port: emulatorPort, path });
	const readGeneration = (path: string) =>
		new Promise<string | undefined>((resolve, reject) => {
			send(path, { method: "GET" })
				.on("response", (result) => {
					json(result).then(
						(body) => resolve((body as { generation?: string }).generation),
						reject,
					);
				})
				.on("error", reject)
				.end();
		});

	const server = createServer(async (incoming, response) => {
		const path = incoming.url as string;
		const [objectPath, query] = path.split("?");
		const expected = new URLSearchParams(query).get("ifGenerationMatch");
		if (incoming.method === "DELETE" && expected !== null) {
			const generation = await readGeneration(objectPath as string);
			if (generation !== undefined && generation !== expected) {
				response.writeHead(412, { "content-type": "application/json" });
				response.end(JSON.stringify({ error: { code: 412, message: "conditionNotMet" } }));
				return;
			}
		}

		const headers = { ...incoming.headers, host: `${hostname}:${emulatorPort}` };
		const outgoing = send(path, { method: incoming.method, headers });
		outgoing.on("response", (result) => {
			response.writeHead(result.statusCode as number, result.headers);
			result.pipe(response);
		});
		outgoing.on("error", (error) => response.destroy(error));
		incoming.pipe(outgoing);
	});
	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", resolve);
	});
	const { port } = server.address() as AddressInfo;
	return { server, endpoint: `http://127.0.0.1:${port}` };
}

/** Keys that object storage services reject or change when the adapter does not escape them. */
export const hardKeys = [
	"plain",
	"with space",
	"plus+sign",
	"percent%41",
	"query?hash#amp&",
	"emoji-🙂",
	"double//slash",
	"/leading-slash",
	"trailing-slash/",
	"trailing-dot.",
	".",
	"..",
	"../escape",
	"a/./b",
	"back\\slash",
	"tab\tand\nnewline",
	"",
	"lone-\uD800-surrogate",
	"xml-\uFFFE-\uFFFF-noncharacters",
];

/** Options for {@link providerContractTests}. */
export type ProviderContractOptions = {
	/** The result of `delete` for an object that does not exist. */
	missingDeleteResult: boolean | undefined;
	/** The provider honors the `version` option of `delete`. */
	conditionalDelete: boolean;
	/** The number of keys that makes `deleteMany` use more than one batch call. */
	deleteManyCount?: number;
	/** Gives the provider with a client for a port where no service listens. */
	unreachable: () => ObjectStorageProvider;
};

/**
 * Registers the tests that each provider must pass against its real service or emulator.
 * @param provider - Gives the provider under test.
 * @param options - What the service does differently.
 */
export function providerContractTests(
	provider: () => ObjectStorageProvider,
	options: ProviderContractOptions,
) {
	const putOptions = { metadata: { keyvexpires: "123" }, contentType: "text/plain" };

	it("get and head return undefined for a missing object", async () => {
		const p = provider();
		expect(await p.get(uniqueName("missing"))).toBeUndefined();
		expect(await p.head(uniqueName("missing"))).toBeUndefined();
	});

	it("put then get and head return the body, the metadata, and a version", async () => {
		const p = provider();
		const key = uniqueName("object");
		await p.put(key, "héllo 🙂", putOptions);
		const object = await p.get(key);
		expect(object?.body).toBe("héllo 🙂");
		expect(object?.metadata).toEqual({ keyvexpires: "123" });
		expect(object?.version).toBeTruthy();
		const head = await p.head(key);
		expect(head?.metadata).toEqual({ keyvexpires: "123" });
		expect(head?.version).toBe(object?.version);
	});

	it("keeps a leading byte order mark in the body", async () => {
		const p = provider();
		const key = uniqueName("bom");
		await p.put(key, "\uFEFFvalue", putOptions);
		expect((await p.get(key))?.body).toBe("\uFEFFvalue");
	});

	it("put replaces the body and the metadata", async () => {
		const p = provider();
		const key = uniqueName("object");
		await p.put(key, "first", putOptions);
		await p.put(key, "second", { metadata: {}, contentType: "text/plain" });
		const object = await p.get(key);
		expect(object?.body).toBe("second");
		expect(object?.metadata).toEqual({});
	});

	it("delete removes an object and gives the documented result for a missing one", async () => {
		const p = provider();
		const key = uniqueName("object");
		await p.put(key, "value", putOptions);
		expect(await p.delete(key)).not.toBe(false);
		expect(await p.head(key)).toBeUndefined();
		expect(await p.delete(key)).toBe(options.missingDeleteResult);
	});

	if (options.conditionalDelete) {
		it("delete with an old version keeps a newer object", async () => {
			const p = provider();
			const key = uniqueName("object");
			await p.put(key, "old", putOptions);
			const old = await p.head(key);
			await p.put(key, "new", putOptions);
			expect(await p.delete(key, { version: old?.version })).toBe(false);
			expect((await p.get(key))?.body).toBe("new");
			const current = await p.head(key);
			expect(await p.delete(key, { version: current?.version })).toBe(true);
			expect(await p.head(key)).toBeUndefined();
			expect(await p.delete(key, { version: current?.version })).toBe(false);
		});
	}

	it("list returns pages under a prefix until no cursor is left", async () => {
		const p = provider();
		const prefix = `${uniqueName("list")}/`;
		const keys = ["a", "b", "c", "d", "e"].map((name) => `${prefix}${name}`);
		await Promise.all(keys.map((key) => p.put(key, key, putOptions)));
		await p.put(`${uniqueName("other")}`, "x", putOptions);

		const listed: string[] = [];
		let cursor: string | undefined;
		let pages = 0;
		do {
			const page = await p.list({ prefix, cursor, limit: 2 });
			expect(page.entries.length).toBeLessThanOrEqual(2);
			listed.push(...page.entries.map((entry) => entry.key));
			cursor = page.cursor;
			pages++;
		} while (cursor);

		expect(listed.sort()).toEqual(keys);
		expect(pages).toBeGreaterThanOrEqual(3);
	});

	it("throws the error of an unreachable service instead of a miss", async () => {
		const p = options.unreachable();
		const putOptions = { metadata: {}, contentType: "text/plain" };
		await expect(p.get("key")).rejects.toThrow();
		await expect(p.head("key")).rejects.toThrow();
		await expect(p.put("key", "value", putOptions)).rejects.toThrow();
		await expect(p.delete("key")).rejects.toThrow();
		await expect(p.list({ prefix: "" })).rejects.toThrow();
		if (p.deleteMany) {
			await expect(p.deleteMany(["key"])).rejects.toThrow();
		}
	});

	if (options.deleteManyCount !== undefined) {
		const count = options.deleteManyCount;
		it(`deleteMany deletes ${count} objects in more than one batch and ignores missing keys`, async () => {
			const p = provider();
			const prefix = `${uniqueName("many")}/`;
			const keys = Array.from({ length: count }, (_value, index) => `${prefix}${index}`);
			for (let index = 0; index < keys.length; index += 50) {
				await Promise.all(keys.slice(index, index + 50).map((key) => p.put(key, "x", putOptions)));
			}

			await p.deleteMany?.([...keys, `${prefix}missing`]);
			const page = await p.list({ prefix });
			expect(page.entries).toEqual([]);
		});
	}
}

/**
 * Registers adapter tests that depend on how the service stores keys.
 * @param store - Gives a new adapter on the provider under test.
 */
export function adapterKeyTests(store: () => KeyvObjectStorage) {
	it("stores and lists keys that services reject or change without the escape", async () => {
		const adapter = store();
		adapter.namespace = uniqueName("keys");
		for (const key of hardKeys) {
			expect(await adapter.set(key, `value of ${key}`)).toBe(true);
		}

		for (const key of hardKeys) {
			expect(await adapter.get(key)).toBe(`value of ${key}`);
		}

		const listed = new Map<string, unknown>();
		for await (const [key, value] of adapter.iterator()) {
			listed.set(key as string, value);
		}

		expect([...listed.keys()].sort()).toEqual([...hardKeys].sort());
		for (const key of hardKeys) {
			expect(listed.get(key)).toBe(`value of ${key}`);
		}
	});

	it("deletes the hard keys with deleteMany and clear", async () => {
		const adapter = store();
		adapter.namespace = uniqueName("batch");
		await adapter.setMany(hardKeys.map((key) => ({ key, value: "value" })));
		expect(await adapter.deleteMany(hardKeys)).toEqual(hardKeys.map(() => true));
		expect(await adapter.hasMany(hardKeys)).toEqual(hardKeys.map(() => false));

		await adapter.setMany(hardKeys.map((key) => ({ key, value: "value" })));
		await adapter.clear();
		expect(await adapter.hasMany(hardKeys)).toEqual(hardKeys.map(() => false));
	});

	it("keeps a '../' key inside its namespace", async () => {
		const adapter = store();
		const other = store();
		adapter.namespace = uniqueName("inner");
		other.namespace = uniqueName("outer");
		await other.set("x", "outer value");
		await adapter.set(`../${other.namespace}::x`, "inner value");
		expect(await other.get("x")).toBe("outer value");
		await adapter.clear();
		expect(await other.get("x")).toBe("outer value");
	});
}
