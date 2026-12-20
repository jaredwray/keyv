import { describe, expect, it } from "vitest";
import KeyvObjectStorage from "../src/index.js";
import { createR2Client, R2Provider } from "../src/r2.js";
import { createS3Bucket, createS3Client, uniqueName } from "./helpers.js";

const credentials = { accessKeyId: "id", secretAccessKey: "secret" };

describe("createR2Client", () => {
	it("uses the R2 endpoint, the region auto, and checksums only when required", async () => {
		const client = createR2Client({ accountId: "abc123", credentials });
		const endpoint = await client.config.endpoint?.();
		expect(`${endpoint?.protocol}//${endpoint?.hostname}`).toBe(
			"https://abc123.r2.cloudflarestorage.com",
		);
		expect(await client.config.region()).toBe("auto");
		expect(await client.config.requestChecksumCalculation()).toBe("WHEN_REQUIRED");
		expect(await client.config.responseChecksumValidation()).toBe("WHEN_REQUIRED");
		expect(await client.config.credentials()).toMatchObject(credentials);
	});

	it("puts the jurisdiction in the endpoint", async () => {
		const client = createR2Client({ accountId: "abc123", credentials, jurisdiction: "eu" });
		const endpoint = await client.config.endpoint?.();
		expect(endpoint?.hostname).toBe("abc123.eu.r2.cloudflarestorage.com");
	});

	it("lets config override the defaults", async () => {
		const client = createR2Client({ accountId: "abc123", credentials, config: { maxAttempts: 7 } });
		expect(await client.config.maxAttempts()).toBe(7);
	});

	it("needs an account ID and credentials", () => {
		expect(() => createR2Client({ accountId: "", credentials })).toThrow(TypeError);
		expect(() => createR2Client({ accountId: "abc", credentials: undefined as never })).toThrow(
			TypeError,
		);
	});
});

describe("R2Provider", () => {
	it("creates its client from the account and credentials", () => {
		const provider = new R2Provider({ bucket: "cache", accountId: "abc123", credentials });
		expect(provider.name).toBe("r2");
		expect(provider.bucket).toBe("cache");
		expect(provider.client.config.region).toBeTypeOf("function");
	});

	it("needs a client or the account and credentials", () => {
		expect(() => new R2Provider(undefined as never)).toThrow(TypeError);
		expect(() => new R2Provider({ bucket: "cache" } as never)).toThrow(TypeError);
	});

	it("works with a client that you give", async () => {
		const client = createS3Client();
		const bucket = await createS3Bucket(client);
		const provider = new R2Provider({ client, bucket });
		expect(provider.client).toBe(client);
		const adapter = new KeyvObjectStorage({ provider, namespace: uniqueName("r2") });
		expect(await adapter.set("key", "value")).toBe(true);
		expect(await adapter.get("key")).toBe("value");
	});
});
