import { S3Client, type S3ClientConfig } from "@aws-sdk/client-s3";
import { S3Provider, type S3ProviderOptions } from "./s3.js";

/** Options for {@link createR2Client}. */
export type R2ClientOptions = {
	/** Your Cloudflare account ID. */
	accountId: string;
	/** An R2 API token: its access key ID and secret access key. */
	credentials: NonNullable<S3ClientConfig["credentials"]>;
	/** The jurisdiction of the bucket, when the bucket has one. */
	jurisdiction?: "eu" | "fedramp";
	/** More S3 client configuration. It overrides the values that this function sets. */
	config?: S3ClientConfig;
};

/**
 * Creates an S3 client for the Cloudflare R2 S3 API. It sets the R2 endpoint, the region
 * `"auto"`, and checksums only when an operation requires them.
 * @param options - The R2 account and credentials.
 * @returns An S3 client for R2.
 * @throws {TypeError} If `accountId` or `credentials` is missing.
 */
export function createR2Client(options: R2ClientOptions): S3Client {
	if (!options?.accountId) {
		throw new TypeError("createR2Client needs an accountId.");
	}

	if (!options.credentials) {
		throw new TypeError("createR2Client needs credentials.");
	}

	const host = options.jurisdiction
		? `${options.accountId}.${options.jurisdiction}.r2.cloudflarestorage.com`
		: `${options.accountId}.r2.cloudflarestorage.com`;

	return new S3Client({
		region: "auto",
		endpoint: `https://${host}`,
		credentials: options.credentials,
		requestChecksumCalculation: "WHEN_REQUIRED",
		responseChecksumValidation: "WHEN_REQUIRED",
		...options.config,
	});
}

/** Options for {@link R2Provider}. Give a `client`, or the R2 account and credentials. */
export type R2ProviderOptions = Omit<S3ProviderOptions, "client"> &
	(
		| { client: S3Client; accountId?: never; credentials?: never; jurisdiction?: never }
		| (Omit<R2ClientOptions, "config"> & { client?: never })
	);

/**
 * A provider for Cloudflare R2. It uses the R2 S3-compatible API through `@aws-sdk/client-s3`.
 */
export class R2Provider extends S3Provider {
	public override readonly name: string = "r2";

	/**
	 * Creates a new R2 provider.
	 * @param options - A `client` and `bucket`, or a `bucket` with the R2 account and credentials.
	 */
	constructor(options: R2ProviderOptions) {
		const { accountId, credentials, jurisdiction, client, ...rest } =
			options ?? ({} as R2ProviderOptions);
		super({
			...rest,
			client:
				client ??
				createR2Client({
					accountId: accountId as string,
					credentials: credentials as R2ClientOptions["credentials"],
					jurisdiction,
				}),
		});
	}
}
