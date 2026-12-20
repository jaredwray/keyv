import {
	DeleteObjectCommand,
	DeleteObjectsCommand,
	GetObjectCommand,
	HeadObjectCommand,
	ListObjectsV2Command,
	PutObjectCommand,
	type PutObjectCommandInput,
	type S3Client,
} from "@aws-sdk/client-s3";
import { normalizeMetadata } from "../codec.js";
import { chunk } from "../concurrency.js";
import type {
	ObjectStorageHead,
	ObjectStorageListOptions,
	ObjectStorageListPage,
	ObjectStorageObject,
	ObjectStorageProvider,
	ObjectStoragePutOptions,
} from "../types.js";

/** The maximum number of keys in one `DeleteObjects` call. */
export const S3_DELETE_BATCH_SIZE = 1000;

/** Options for {@link S3Provider}. */
export type S3ProviderOptions = {
	/** An S3 client that you create and configure. The provider does not close it. */
	client: S3Client;
	/** The name of a bucket that exists. The provider does not create it. */
	bucket: string;
	/**
	 * Use `DeleteObjects` to delete many objects in one call. Set it to `false` for a service that
	 * does not support `DeleteObjects`.
	 * @default true
	 */
	batchDelete?: boolean;
	/**
	 * Send `If-Match` when the adapter deletes an expired object, so a new value that another
	 * client wrote stays. Set it to `true` only when the service supports conditional deletes.
	 * @default false
	 */
	conditionalDelete?: boolean;
	/**
	 * More `PutObject` input, such as `ServerSideEncryption` or `StorageClass`. The provider sets
	 * `Bucket`, `Key`, `Body`, `ContentType`, and `Metadata`.
	 */
	putObjectInput?: Partial<PutObjectCommandInput>;
};

type StreamingBody = { transformToString(encoding?: string): Promise<string> };

type S3Error = { name?: string; $metadata?: { httpStatusCode?: number } };

const statusOf = (error: unknown) => (error as S3Error | undefined)?.$metadata?.httpStatusCode;
const nameOf = (error: unknown) => (error as S3Error | undefined)?.name;

/** Tells if an error from `GetObject` means that the object does not exist. */
function isMissingObject(error: unknown): boolean {
	return (
		nameOf(error) === "NoSuchKey" || (statusOf(error) === 404 && nameOf(error) !== "NoSuchBucket")
	);
}

/** Tells if an error from `HeadObject` means that the object does not exist. */
function isMissingHead(error: unknown): boolean {
	return nameOf(error) === "NotFound" || statusOf(error) === 404;
}

/**
 * A provider for Amazon S3 and services with an S3-compatible API. It uses the AWS SDK for
 * JavaScript v3 (`@aws-sdk/client-s3`).
 */
export class S3Provider implements ObjectStorageProvider {
	public readonly name: string = "s3";
	private readonly _client: S3Client;
	private readonly _bucket: string;
	private readonly _conditionalDelete: boolean;
	private readonly _putObjectInput: Partial<PutObjectCommandInput>;

	/**
	 * Creates a new S3 provider.
	 * @param options - The provider options.
	 * @throws {TypeError} If `client` or `bucket` is missing.
	 */
	constructor(options: S3ProviderOptions) {
		if (!options?.client) {
			throw new TypeError("S3Provider needs a client.");
		}

		if (!options.bucket) {
			throw new TypeError("S3Provider needs a bucket.");
		}

		this._client = options.client;
		this._bucket = options.bucket;
		this._conditionalDelete = options.conditionalDelete ?? false;
		this._putObjectInput = options.putObjectInput ?? {};
		if (options.batchDelete === false) {
			this.deleteMany = undefined;
		}
	}

	/** The S3 client. */
	public get client(): S3Client {
		return this._client;
	}

	/** The bucket name. */
	public get bucket(): string {
		return this._bucket;
	}

	public async get(key: string): Promise<ObjectStorageObject | undefined> {
		try {
			const response = await this._client.send(
				new GetObjectCommand({ Bucket: this._bucket, Key: key }),
			);
			// Always read the body, so the SDK releases the connection. A GetObject response always has a body.
			const body = await (response.Body as StreamingBody).transformToString("utf-8");
			return { body, metadata: normalizeMetadata(response.Metadata), version: response.ETag };
		} catch (error) {
			if (isMissingObject(error)) {
				return undefined;
			}

			throw error;
		}
	}

	public async head(key: string): Promise<ObjectStorageHead | undefined> {
		try {
			const response = await this._client.send(
				new HeadObjectCommand({ Bucket: this._bucket, Key: key }),
			);
			return { metadata: normalizeMetadata(response.Metadata), version: response.ETag };
		} catch (error) {
			if (isMissingHead(error)) {
				return undefined;
			}

			throw error;
		}
	}

	public async put(key: string, body: string, options: ObjectStoragePutOptions): Promise<void> {
		await this._client.send(
			new PutObjectCommand({
				...this._putObjectInput,
				Bucket: this._bucket,
				Key: key,
				Body: body,
				ContentType: options.contentType,
				Metadata: options.metadata,
			}),
		);
	}

	public async delete(key: string, options?: { version?: string }): Promise<boolean | undefined> {
		const ifMatch = this._conditionalDelete ? options?.version : undefined;
		try {
			await this._client.send(
				new DeleteObjectCommand({ Bucket: this._bucket, Key: key, IfMatch: ifMatch }),
			);
		} catch (error) {
			if (ifMatch !== undefined && (statusOf(error) === 412 || statusOf(error) === 404)) {
				return false;
			}

			throw error;
		}

		// A conditional delete succeeds only when the object exists with that ETag. Without a
		// condition, S3 does not tell if the object existed.
		return ifMatch === undefined ? undefined : true;
	}

	public deleteMany?: (keys: string[]) => Promise<void> = async (keys) => {
		for (const batch of chunk(keys, S3_DELETE_BATCH_SIZE)) {
			const response = await this._client.send(
				new DeleteObjectsCommand({
					Bucket: this._bucket,
					Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
				}),
			);
			const errors = (response.Errors ?? []).filter((error) => error.Code !== "NoSuchKey");
			if (errors.length > 0) {
				throw new Error(
					`S3 DeleteObjects failed for ${errors.length} object(s): ${JSON.stringify(errors)}`,
				);
			}
		}
	};

	public async list(options: ObjectStorageListOptions): Promise<ObjectStorageListPage> {
		const response = await this._client.send(
			new ListObjectsV2Command({
				Bucket: this._bucket,
				Prefix: options.prefix || undefined,
				ContinuationToken: options.cursor,
				MaxKeys: options.limit,
				EncodingType: "url",
			}),
		);
		const urlEncoded = response.EncodingType === "url";
		// A service that ignores `EncodingType` returns the keys as they are.
		const entries = (response.Contents ?? []).map((object) => {
			const key = object.Key as string;
			return {
				key: urlEncoded ? decodeURIComponent(key.replaceAll("+", " ")) : key,
				version: object.ETag,
			};
		});
		return {
			entries,
			cursor: response.IsTruncated ? response.NextContinuationToken : undefined,
		};
	}
}
