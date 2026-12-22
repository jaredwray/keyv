import type { Bucket, File, SaveOptions } from "@google-cloud/storage";
import { normalizeMetadata } from "../codec.js";
import type {
	ObjectStorageHead,
	ObjectStorageListOptions,
	ObjectStorageListPage,
	ObjectStorageObject,
	ObjectStorageProvider,
	ObjectStoragePutOptions,
} from "../types.js";

/** Options for {@link GcsProvider}. */
export type GcsProviderOptions = {
	/** A bucket that exists, from `new Storage().bucket(name)`. The provider does not create it. */
	bucket: Bucket;
	/**
	 * Set the `customTime` of an object with an expiry to the expiry time. A bucket lifecycle rule
	 * with `daysSinceCustomTime` can then delete expired objects.
	 * @default true
	 */
	setCustomTime?: boolean;
	/**
	 * More save options, such as `predefinedAcl` or `kmsKeyName`. The provider sets `resumable`,
	 * `contentType`, and `metadata`.
	 */
	saveOptions?: SaveOptions;
};

type GcsError = { code?: number | string; status?: number };

/**
 * Gives the HTTP status of an error. Request errors of SDK version 9 have `status`. Errors of
 * version 7, and some errors of version 9, have the status in `code`.
 */
function statusOf(error: unknown): number {
	const value = error as GcsError | undefined;
	return Number(value?.status ?? value?.code);
}

/** The last millisecond of the year 9999. Cloud Storage rejects a `customTime` after this time. */
const MAX_CUSTOM_TIME = 253_402_300_799_999;

/** The maximum number of times that `get` reads an object that a write replaces during the read. */
const MAX_GET_ATTEMPTS = 3;

type GcsMetadata = { metadata?: Record<string, unknown> | null; generation?: string | number };

/**
 * A provider for Google Cloud Storage. It uses the Google Cloud Storage SDK
 * (`@google-cloud/storage`).
 */
export class GcsProvider implements ObjectStorageProvider {
	public readonly name: string = "gcs";
	private readonly _bucket: Bucket;
	private readonly _setCustomTime: boolean;
	private readonly _saveOptions: SaveOptions;

	/**
	 * Creates a new Google Cloud Storage provider.
	 * @param options - The provider options.
	 * @throws {TypeError} If `bucket` is missing.
	 */
	constructor(options: GcsProviderOptions) {
		if (!options?.bucket) {
			throw new TypeError("GcsProvider needs a bucket.");
		}

		this._bucket = options.bucket;
		this._setCustomTime = options.setCustomTime ?? true;
		this._saveOptions = options.saveOptions ?? {};
	}

	/** The bucket. */
	public get bucket(): Bucket {
		return this._bucket;
	}

	public async get(key: string): Promise<ObjectStorageObject | undefined> {
		for (let attempt = 1; ; attempt++) {
			const head = await this.head(key);
			if (head === undefined) {
				return undefined;
			}

			try {
				// Read the same generation, so the body and the metadata agree.
				const file = this._bucket.file(key, { generation: head.version });
				const [contents] = await file.download();
				// Keep a leading U+FEFF. It is part of the stored string, not a byte order mark.
				const body = new TextDecoder("utf-8", { ignoreBOM: true }).decode(contents);
				return { ...head, body };
			} catch (error) {
				// A write replaced the object after the metadata call, so this generation is gone.
				// The key still has a value. Read the new generation.
				if (statusOf(error) !== 404 || attempt >= MAX_GET_ATTEMPTS) {
					throw error;
				}
			}
		}
	}

	public async head(key: string): Promise<ObjectStorageHead | undefined> {
		try {
			const [metadata] = await this._bucket.file(key).getMetadata();
			return toHead(metadata);
		} catch (error) {
			if (statusOf(error) === 404) {
				return undefined;
			}

			throw error;
		}
	}

	public async put(key: string, body: string, options: ObjectStoragePutOptions): Promise<void> {
		const customTime =
			this._setCustomTime && options.expires !== undefined && options.expires <= MAX_CUSTOM_TIME
				? new Date(options.expires).toISOString()
				: undefined;
		await this._bucket.file(key).save(body, {
			...this._saveOptions,
			resumable: false,
			contentType: options.contentType,
			metadata: {
				...this._saveOptions.metadata,
				contentType: options.contentType,
				metadata: options.metadata,
				...(customTime ? { customTime } : {}),
			},
		});
	}

	public async delete(key: string, options?: { version?: string }): Promise<boolean | undefined> {
		try {
			const file: File = this._bucket.file(key);
			await file.delete(
				(options?.version ? { ifGenerationMatch: options.version } : {}) as Parameters<
					File["delete"]
				>[0],
			);
			return true;
		} catch (error) {
			const status = statusOf(error);
			if (status === 404 || status === 412) {
				return false;
			}

			throw error;
		}
	}

	public async list(options: ObjectStorageListOptions): Promise<ObjectStorageListPage> {
		const [files, nextQuery] = await this._bucket.getFiles({
			prefix: options.prefix || undefined,
			autoPaginate: false,
			maxResults: options.limit,
			pageToken: options.cursor,
		});
		const entries = files.map((file) => ({ key: file.name, ...toHead(file.metadata) }));
		const cursor = (nextQuery as { pageToken?: string } | null | undefined)?.pageToken;
		return { entries, cursor: cursor || undefined };
	}
}

function toHead(metadata: GcsMetadata): ObjectStorageHead {
	return {
		metadata: normalizeMetadata(metadata.metadata),
		// Cloud Storage gives a generation for each object.
		version: String(metadata.generation),
	};
}
