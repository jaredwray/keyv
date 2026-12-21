import type {
	BlockBlobUploadOptions,
	ContainerClient,
	ContainerListBlobFlatSegmentResponse,
	RestError,
} from "@azure/storage-blob";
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

/** The maximum number of sub-requests in one blob batch. */
export const AZURE_DELETE_BATCH_SIZE = 256;

/** Options for {@link AzureBlobProvider}. */
export type AzureBlobProviderOptions = {
	/** A client for a container that exists. The provider does not create the container. */
	containerClient: ContainerClient;
	/**
	 * Use a blob batch to delete many blobs in one call. Set it to `false` when the account does
	 * not support blob batch.
	 * @default true
	 */
	batchDelete?: boolean;
	/**
	 * More upload options, such as `tier`. The provider sets `metadata` and the content type.
	 */
	uploadOptions?: BlockBlobUploadOptions;
};

type AzureError = Partial<Pick<RestError, "statusCode">> & { details?: { errorCode?: string } };

const statusOf = (error: unknown) => (error as AzureError | undefined)?.statusCode;

/**
 * Tells if an error means that the blob does not exist. The SDK sets `details.errorCode` from
 * the `x-ms-error-code` header, also for a HEAD request. A missing container
 * (`ContainerNotFound`) is not a miss.
 */
function isMissingBlob(error: unknown): boolean {
	return statusOf(error) === 404 && (error as AzureError).details?.errorCode === "BlobNotFound";
}

/** Reads a Node.js stream into a UTF-8 string. */
async function readStream(stream: NodeJS.ReadableStream): Promise<string> {
	// Keep a leading U+FEFF. It is part of the stored string, not a byte order mark.
	const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
	let text = "";
	for await (const part of stream) {
		text += decoder.decode(part as Uint8Array, { stream: true });
	}

	return text + decoder.decode();
}

/**
 * A provider for Azure Blob Storage. It uses the Azure Storage Blob SDK (`@azure/storage-blob`)
 * and stores each value as a block blob. It runs in Node.js.
 */
export class AzureBlobProvider implements ObjectStorageProvider {
	public readonly name: string = "azure";
	private readonly _containerClient: ContainerClient;
	private readonly _uploadOptions: BlockBlobUploadOptions;

	/**
	 * Creates a new Azure Blob Storage provider.
	 * @param options - The provider options.
	 * @throws {TypeError} If `containerClient` is missing.
	 */
	constructor(options: AzureBlobProviderOptions) {
		if (!options?.containerClient) {
			throw new TypeError("AzureBlobProvider needs a containerClient.");
		}

		this._containerClient = options.containerClient;
		this._uploadOptions = options.uploadOptions ?? {};
		if (options.batchDelete === false) {
			this.deleteMany = undefined;
		}
	}

	/** The container client. */
	public get containerClient(): ContainerClient {
		return this._containerClient;
	}

	public async get(key: string): Promise<ObjectStorageObject | undefined> {
		try {
			const response = await this._containerClient.getBlockBlobClient(key).download();
			// In Node.js, the SDK always gives the body as a stream.
			const body = await readStream(response.readableStreamBody as NodeJS.ReadableStream);
			return { body, metadata: normalizeMetadata(response.metadata), version: response.etag };
		} catch (error) {
			if (isMissingBlob(error)) {
				return undefined;
			}

			throw error;
		}
	}

	public async head(key: string): Promise<ObjectStorageHead | undefined> {
		try {
			const response = await this._containerClient.getBlockBlobClient(key).getProperties();
			return { metadata: normalizeMetadata(response.metadata), version: response.etag };
		} catch (error) {
			if (isMissingBlob(error)) {
				return undefined;
			}

			throw error;
		}
	}

	public async put(key: string, body: string, options: ObjectStoragePutOptions): Promise<void> {
		const bytes = new TextEncoder().encode(body);
		await this._containerClient.getBlockBlobClient(key).upload(bytes, bytes.byteLength, {
			...this._uploadOptions,
			metadata: options.metadata,
			blobHTTPHeaders: {
				...this._uploadOptions.blobHTTPHeaders,
				blobContentType: options.contentType,
			},
		});
	}

	public async delete(key: string, options?: { version?: string }): Promise<boolean | undefined> {
		try {
			const response = await this._containerClient.getBlockBlobClient(key).deleteIfExists({
				deleteSnapshots: "include",
				conditions: options?.version ? { ifMatch: options.version } : undefined,
			});
			return response.succeeded;
		} catch (error) {
			if (statusOf(error) === 412) {
				return false;
			}

			throw error;
		}
	}

	public deleteMany?: (keys: string[]) => Promise<void> = async (keys) => {
		const batchClient = this._containerClient.getBlobBatchClient();
		for (const batch of chunk(keys, AZURE_DELETE_BATCH_SIZE)) {
			const response = await batchClient.deleteBlobs(
				batch.map((key) => this._containerClient.getBlobClient(key)),
				{ deleteSnapshots: "include" },
			);
			const failed = response.subResponses.filter(
				(sub) => sub.status !== 202 && sub.status !== 404,
			);
			if (failed.length > 0) {
				throw new Error(
					`Azure blob batch delete failed for ${failed.length} blob(s): ${failed
						.map((sub) => `${sub.status} ${sub.errorCode}`)
						.join(", ")}`,
				);
			}
		}
	};

	public async list(options: ObjectStorageListOptions): Promise<ObjectStorageListPage> {
		const iterator = this._containerClient
			.listBlobsFlat({ prefix: options.prefix || undefined, includeMetadata: true })
			.byPage({ continuationToken: options.cursor, maxPageSize: options.limit });
		// The SDK always gives at least one page, also for an empty container.
		const page = (await iterator.next()).value as ContainerListBlobFlatSegmentResponse;
		const entries = page.segment.blobItems.map((item) => ({
			key: item.name,
			metadata: normalizeMetadata(item.metadata),
			version: item.properties.etag,
		}));
		return { entries, cursor: page.continuationToken || undefined };
	}
}
