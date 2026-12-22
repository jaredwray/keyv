import { randomUUID } from "node:crypto";
import {
	keyvApiTests,
	keyvIteratorTests,
	keyvTestSuite,
	keyvValueTests,
	storageTestSuite,
} from "@keyv/test-suite";
import Keyv, { type KeyvOptions } from "keyv";
import { afterAll, describe, it } from "vitest";
import KeyvObjectStorage from "../../src/index.js";
import type { ObjectStorageProvider } from "../../src/types.js";
import {
	adapterKeyTests,
	type ProviderContractOptions,
	providerContractTests,
} from "../helpers.js";

/**
 * The start of each object key that an integration run writes. A unique prefix lets runs share a bucket,
 * and lets the run remove only its own objects.
 */
export const runPrefix = `keyv-integration/${process.env.GITHUB_RUN_ID ?? "local"}-${randomUUID().slice(0, 8)}/`;

/** Keyv with serialization off. */
class RawKeyv extends Keyv {
	constructor(options?: KeyvOptions) {
		super({ serialization: false, ...options });
	}
}

/** Options for {@link integrationTests}. */
export type IntegrationTestOptions = {
	/** Gives the provider for the adapter tests. */
	provider: () => ObjectStorageProvider;
	/** Gives the provider for the contract tests. The default is `provider`. */
	contractProvider?: () => ObjectStorageProvider;
	/** What the service does differently. */
	contract: Omit<ProviderContractOptions, "keyPrefix" | "unreachable">;
};

/**
 * Registers the provider contract, the Keyv compliance suites, and the key tests against a real
 * service. All objects go under {@link runPrefix}, and the tests remove them at the end.
 * @param name - The name of the service in the test names.
 * @param options - The providers and what the service does differently.
 */
export function integrationTests(name: string, options: IntegrationTestOptions) {
	const store = () =>
		new KeyvObjectStorage({ provider: options.provider(), keyPrefix: `${runPrefix}suite/` });

	afterAll(async () => {
		const cleanup = new KeyvObjectStorage({ provider: options.provider(), keyPrefix: runPrefix });
		// Without a listener, the adapter does not throw the error of `clear`.
		const errors: unknown[] = [];
		cleanup.on("error", (error) => errors.push(error));
		await cleanup.clear();
		if (errors.length > 0) {
			throw errors[0];
		}
	});

	describe(`${name} contract`, () => {
		providerContractTests(options.contractProvider ?? options.provider, {
			...options.contract,
			keyPrefix: `${runPrefix}contract/`,
		});
	});

	describe(`${name} compliance`, () => {
		keyvTestSuite(it, Keyv, store);
		keyvIteratorTests(it, Keyv, store);
		storageTestSuite(it, store);
	});

	describe(`${name} with serialization off`, () => {
		keyvApiTests(it, RawKeyv as typeof Keyv, store);
		keyvValueTests(it, RawKeyv as typeof Keyv, store);
	});

	describe(`${name} keys`, () => {
		adapterKeyTests(store);
	});
}
