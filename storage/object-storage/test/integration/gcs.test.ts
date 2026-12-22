import { type Bucket, Storage } from "@google-cloud/storage";
import { describe } from "vitest";
import { GcsProvider } from "../../src/gcs.js";
import { integrationTests } from "./shared.js";

// The workflow signs in with Workload Identity Federation. The SDK finds the credentials file
// from GOOGLE_APPLICATION_CREDENTIALS.
const bucketName = process.env.KEYV_INTEGRATION_GCS_BUCKET ?? "";
let bucket: Bucket | undefined;
const getBucket = () => {
	// Always give a project ID. Without one, the SDK asks the Resource Manager API for it before
	// each request, and the identity has no access to that API. Object calls do not use the ID.
	const projectId = process.env.GOOGLE_CLOUD_PROJECT || "keyv-integration";
	bucket ??= new Storage({ projectId }).bucket(bucketName);
	return bucket;
};

describe.skipIf(!bucketName)("Google Cloud Storage integration", () => {
	// Cloud Storage honors `ifGenerationMatch`. The emulator does not, so only this run proves it.
	integrationTests("GCS", {
		provider: () => new GcsProvider({ bucket: getBucket() }),
		contract: { missingDeleteResult: false, conditionalDelete: true },
	});
});
