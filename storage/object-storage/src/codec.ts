import { jsonSerializer } from "keyv";
import type { ObjectStorageMetadata } from "./types.js";

/** The metadata name that holds the absolute expiry in Unix ms. */
export const EXPIRES_METADATA = "keyvexpires";

/** The metadata name that holds the value kind. It is omitted for kind `s`. */
export const KIND_METADATA = "keyvkind";

/**
 * How a value is stored:
 * - `s`: a well-formed string, stored as is.
 * - `q`: a string with a lone surrogate, stored as JSON so it survives UTF-8.
 * - `u`: `undefined`, stored as an empty body.
 * - `j`: any other value, stored as the output of the keyv `jsonSerializer`.
 */
export type ValueKind = "s" | "q" | "u" | "j";

/** An encoded value. */
export type EncodedValue = { kind: ValueKind; body: string };

const hex = (code: number, width: number) => code.toString(16).toUpperCase().padStart(width, "0");

/**
 * Escapes the characters that object storage services reject or change: `%`, `\`, control
 * characters, lone surrogates, and the characters U+FFFE and U+FFFF.
 */
function escapeCharacters(value: string): string {
	let result = "";
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index);
		if (code >= 0xd8_00 && code <= 0xdb_ff) {
			const next = value.charCodeAt(index + 1);
			if (next >= 0xdc_00 && next <= 0xdf_ff) {
				result += value[index] + value[index + 1];
				index++;
				continue;
			}

			result += `%u${hex(code, 4)}`;
			continue;
		}

		if (code >= 0xdc_00 && code <= 0xdf_ff) {
			result += `%u${hex(code, 4)}`;
			continue;
		}

		if (code === 0xff_fe || code === 0xff_ff) {
			// XML does not permit these characters, so an XML request or response with them fails.
			result += `%u${hex(code, 4)}`;
			continue;
		}

		if (code === 0x25 || code === 0x5c || code < 0x20 || code === 0x7f) {
			result += `%${hex(code, 2)}`;
			continue;
		}

		result += value[index];
	}

	return result;
}

/**
 * Escapes a part of an object key, such as a namespace. The escape is reversible, and two
 * different inputs never give the same output. A `/`-separated segment that is `.` or `..` is
 * escaped, because URL parsing removes these segments.
 * @param value - The text to escape.
 * @returns The escaped text.
 */
export function escapePart(value: string): string {
	return escapeCharacters(value)
		.split("/")
		.map((segment) => (segment === "." ? "%2E" : segment === ".." ? "%2E%2E" : segment))
		.join("/");
}

/**
 * Escapes a Keyv key for use as the last part of an object key. It does the same as
 * {@link escapePart}. It also escapes the empty key, and a final `.` or `/`, which some services
 * reject or treat as a folder.
 * @param key - The Keyv key.
 * @returns The escaped key.
 */
export function escapeKey(key: string): string {
	if (key === "") {
		return "%e";
	}

	const escaped = escapePart(key);
	if (escaped.endsWith(".")) {
		return `${escaped.slice(0, -1)}%2E`;
	}

	if (escaped.endsWith("/")) {
		return `${escaped.slice(0, -1)}%2F`;
	}

	return escaped;
}

/**
 * Reverses {@link escapeKey}.
 * @param value - An escaped key.
 * @returns The original key.
 */
export function unescapeKey(value: string): string {
	if (value === "%e") {
		return "";
	}

	return value.replaceAll(/%u([\dA-F]{4})|%([\dA-F]{2})/g, (_match, unit: string, byte: string) =>
		String.fromCharCode(Number.parseInt(unit ?? byte, 16)),
	);
}

/**
 * Encodes a value for storage.
 * @param value - The value Keyv gave to the adapter: usually a string, or any value when Keyv
 * serialization is off.
 * @returns The value kind and the body text.
 * @throws {TypeError} If the value cannot be stored, such as a function or a circular value.
 */
export function encodeValue(value: unknown): EncodedValue {
	if (typeof value === "string") {
		return value.isWellFormed()
			? { kind: "s", body: value }
			: { kind: "q", body: JSON.stringify(value) };
	}

	if (value === undefined) {
		return { kind: "u", body: "" };
	}

	let body: unknown;
	try {
		body = jsonSerializer.stringify(value);
	} catch (error) {
		throw new TypeError(
			`@keyv/object-storage cannot store this value: ${(error as Error).message}`,
			{
				cause: error,
			},
		);
	}

	if (typeof body !== "string") {
		throw new TypeError(`@keyv/object-storage cannot store a value of type ${typeof value}.`);
	}

	return { kind: "j", body };
}

/**
 * Decodes a stored value.
 * @param metadata - The metadata of the object.
 * @param body - The body of the object.
 * @returns The value.
 */
export function decodeValue(metadata: ObjectStorageMetadata, body: string): unknown {
	switch (metadata[KIND_METADATA]) {
		case "j": {
			return jsonSerializer.parse(body);
		}

		case "q": {
			return JSON.parse(body) as string;
		}

		case "u": {
			return undefined;
		}

		default: {
			return body;
		}
	}
}

/**
 * Makes the metadata for an object.
 * @param kind - The value kind.
 * @param expires - The absolute expiry in Unix ms. A value that is not a finite number means no expiry.
 * @returns The metadata.
 */
export function createMetadata(
	kind: ValueKind,
	expires: number | undefined,
): ObjectStorageMetadata {
	const metadata: ObjectStorageMetadata = {};
	if (typeof expires === "number" && Number.isFinite(expires)) {
		metadata[EXPIRES_METADATA] = String(expires);
	}

	if (kind !== "s") {
		metadata[KIND_METADATA] = kind;
	}

	return metadata;
}

/**
 * Tells if the metadata of an object shows that it expired. An expiry equal to `now` has passed.
 * @param metadata - The metadata of the object.
 * @param now - The current time in Unix ms.
 * @returns `true` if the object expired.
 */
export function isExpired(metadata: ObjectStorageMetadata | undefined, now = Date.now()): boolean {
	const raw = metadata?.[EXPIRES_METADATA];
	if (raw === undefined) {
		return false;
	}

	const expires = Number(raw);
	return Number.isFinite(expires) && expires <= now;
}

/**
 * Makes all metadata names lowercase and all values strings.
 * @param metadata - Metadata from a service. Some services give other value types.
 * @returns The normalized metadata.
 */
export function normalizeMetadata(
	metadata: Record<string, unknown> | null | undefined,
): ObjectStorageMetadata {
	const result: ObjectStorageMetadata = {};
	if (metadata) {
		for (const [name, value] of Object.entries(metadata)) {
			if (value !== undefined && value !== null) {
				result[name.toLowerCase()] = String(value);
			}
		}
	}

	return result;
}
