import { ContainerClient } from "@azure/storage-blob";
import { describe } from "vitest";
import { AzureBlobProvider } from "../../src/azure.js";
import { liveTests } from "./shared.js";

// The workflow signs in with OIDC and makes a short-lived user delegation SAS for the container.
const containerUrl = process.env.KEYV_LIVE_AZURE_CONTAINER_URL ?? "";
let containerClient: ContainerClient | undefined;
const getContainer = () => {
	containerClient ??= new ContainerClient(containerUrl);
	return containerClient;
};

describe.skipIf(!containerUrl)("Azure Blob Storage live", () => {
	liveTests("Azure", {
		provider: () => new AzureBlobProvider({ containerClient: getContainer() }),
		contract: { missingDeleteResult: false, conditionalDelete: true, deleteManyCount: 257 },
	});
});
