import { HeadObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import {
	keyvApiTests,
	keyvIteratorTests,
	keyvTestSuite,
	keyvValueTests,
	storageTestSuite,
} from "@keyv/test-suite";
import Keyv, { type KeyvOptions } from "keyv";
import { beforeAll, describe, expect, it } from "vitest";
import KeyvObjectStorage from "../src/index.js";
import { S3Provider } from "../src/s3.js";
import {
	adapterKeyTests,
	createS3Bucket,
	createS3Client,
	providerContractTests,
	uniqueName,
	unreachableEndpoint,
} from "./helpers.js";

const client: S3Client = createS3Client();
let bucket: string;

beforeAll(async () => {
	bucket = await createS3Bucket(client);
});

const provider = () => new S3Provider({ client, bucket });
const store = () => new KeyvObjectStorage({ provider: provider() });

/** Keyv with serialization off. */
class RawKeyv extends Keyv {
	constructor(options?: KeyvOptions) {
		super({ serialization: false, ...options });
	}
}

describe("S3Provider contract", () => {
	providerContractTests(provider, {
		missingDeleteResult: undefined,
		conditionalDelete: false,
		deleteManyCount: 1001,
		unreachable: () =>
			new S3Provider({ client: createS3Client(unreachableEndpoint), bucket: "unreachable" }),
	});
});

describe("S3Provider with conditionalDelete", () => {
	providerContractTests(() => new S3Provider({ client, bucket, conditionalDelete: true }), {
		missingDeleteResult: undefined,
		conditionalDelete: true,
		unreachable: () =>
			new S3Provider({
				client: createS3Client(unreachableEndpoint),
				bucket: "unreachable",
				conditionalDelete: true,
			}),
	});
});

describe("S3 compliance", () => {
	keyvTestSuite(it, Keyv, store);
	keyvIteratorTests(it, Keyv, store);
	storageTestSuite(it, store);
});

describe("S3 with serialization off", () => {
	keyvApiTests(it, RawKeyv as typeof Keyv, store);
	keyvValueTests(it, RawKeyv as typeof Keyv, store);
});

describe("S3 keys", () => {
	adapterKeyTests(store);
});

describe("S3Provider", () => {
	it("needs a client and a bucket", () => {
		expect(() => new S3Provider(undefined as never)).toThrow(TypeError);
		expect(() => new S3Provider({ client } as never)).toThrow(TypeError);
	});

	it("exposes its client and bucket, and passes putObjectInput to PutObject", async () => {
		const p = new S3Provider({ client, bucket, putObjectInput: { CacheControl: "no-store" } });
		expect(p.client).toBe(client);
		expect(p.bucket).toBe(bucket);
		const key = uniqueName("put-input");
		await p.put(key, "value", { metadata: {}, contentType: "text/plain" });
		const { CacheControl } = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
		expect(CacheControl).toBe("no-store");
	});

	it("lists keys of a service that ignores EncodingType", async () => {
		// Remove EncodingType from each request, as a service that does not support it would.
		const plain = createS3Client();
		plain.middlewareStack.add(
			(next) => async (args) => {
				if (args.input && typeof args.input === "object" && "EncodingType" in args.input) {
					delete (args.input as { EncodingType?: string }).EncodingType;
				}

				return next(args);
			},
			{ step: "initialize" },
		);
		const p = new S3Provider({ client: plain, bucket });
		const prefix = `${uniqueName("plain")}/`;
		const keys = ["with space", "plus+sign", "emoji-🙂"].map((key) => `${prefix}${key}`);
		await Promise.all(
			keys.map((key) => p.put(key, "x", { metadata: {}, contentType: "text/plain" })),
		);
		const page = await p.list({ prefix });
		expect(page.entries.map((entry) => entry.key).sort()).toEqual([...keys].sort());
	});

	it("throws when DeleteObjects reports a failed key, and ignores NoSuchKey", async () => {
		// Add per-key errors to the DeleteObjects output, as S3 does for a key that it cannot delete.
		const reporting = createS3Client();
		reporting.middlewareStack.add(
			(next) => async (args) => {
				const result = await next(args);
				const output = result.output as { Errors?: unknown[] };
				const input = args.input as { Delete?: { Objects?: { Key?: string }[] } };
				output.Errors = (input.Delete?.Objects ?? []).map(({ Key }) => ({
					Key,
					Code: Key?.startsWith("denied") ? "AccessDenied" : "NoSuchKey",
				}));
				return result;
			},
			{ step: "initialize" },
		);
		const p = new S3Provider({ client: reporting, bucket });
		await expect(p.deleteMany?.([uniqueName("missing")])).resolves.toBeUndefined();
		await expect(p.deleteMany?.([uniqueName("missing"), uniqueName("denied")])).rejects.toThrow(
			/1 object\(s\).*AccessDenied/,
		);
	});
});
