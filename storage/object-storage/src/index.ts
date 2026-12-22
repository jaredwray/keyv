import { Keyv } from "keyv";
import { KeyvObjectStorage } from "./adapter.js";
import type { KeyvObjectStorageOptions } from "./types.js";

export { KeyvObjectStorage } from "./adapter.js";
export type {
	KeyvObjectStorageOptions,
	ObjectStorageHead,
	ObjectStorageListEntry,
	ObjectStorageListOptions,
	ObjectStorageListPage,
	ObjectStorageMetadata,
	ObjectStorageObject,
	ObjectStorageProvider,
	ObjectStoragePutOptions,
} from "./types.js";

/**
 * Creates a Keyv instance with the object storage adapter.
 * @param options - The adapter options. `provider` is necessary.
 * @returns A Keyv instance.
 */
export function createKeyv(options: KeyvObjectStorageOptions): Keyv {
	const adapter = new KeyvObjectStorage(options);

	if (options.namespace) {
		return new Keyv(adapter, { namespace: options.namespace });
	}

	const keyv = new Keyv(adapter);
	keyv.namespace = undefined;
	return keyv;
}

export default KeyvObjectStorage;
export { Keyv } from "keyv";
