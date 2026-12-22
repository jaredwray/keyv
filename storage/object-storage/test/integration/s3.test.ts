import { S3Client } from "@aws-sdk/client-s3";
import { describe } from "vitest";
import { S3Provider } from "../../src/s3.js";
import { integrationTests } from "./shared.js";

// The workflow gets temporary AWS credentials and sets AWS_REGION. The SDK reads both from the environment.
const bucket = process.env.KEYV_INTEGRATION_S3_BUCKET ?? "";
let client: S3Client | undefined;
const getClient = () => {
	client ??= new S3Client({});
	return client;
};

describe.skipIf(!bucket)("Amazon S3 integration", () => {
	integrationTests("S3", {
		provider: () => new S3Provider({ client: getClient(), bucket }),
		contractProvider: () =>
			new S3Provider({ client: getClient(), bucket, conditionalDelete: true }),
		contract: { missingDeleteResult: undefined, conditionalDelete: true, deleteManyCount: 1001 },
	});
});
