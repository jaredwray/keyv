import type { S3Client } from "@aws-sdk/client-s3";
import { describe } from "vitest";
import { createR2Client, R2Provider } from "../../src/r2.js";
import { integrationTests } from "./shared.js";

const accountId = process.env.KEYV_INTEGRATION_R2_ACCOUNT_ID ?? "";
const bucket = process.env.KEYV_INTEGRATION_R2_BUCKET ?? "";
const accessKeyId = process.env.KEYV_INTEGRATION_R2_ACCESS_KEY_ID ?? "";
const secretAccessKey = process.env.KEYV_INTEGRATION_R2_SECRET_ACCESS_KEY ?? "";
let client: S3Client | undefined;
const getClient = () => {
	client ??= createR2Client({ accountId, credentials: { accessKeyId, secretAccessKey } });
	return client;
};

describe.skipIf(!(accountId && bucket && accessKeyId && secretAccessKey))(
	"Cloudflare R2 integration",
	() => {
		// Do not test the conditional delete. The R2 documentation does not list If-Match for DeleteObject.
		integrationTests("R2", {
			provider: () => new R2Provider({ client: getClient(), bucket }),
			contract: { missingDeleteResult: undefined, conditionalDelete: false, deleteManyCount: 1001 },
		});
	},
);
