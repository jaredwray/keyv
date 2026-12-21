import { describe, expect, it } from "vitest";
import {
	createMetadata,
	decodeValue,
	encodeValue,
	escapeKey,
	escapePart,
	isExpired,
	normalizeMetadata,
	unescapeKey,
} from "../src/codec.js";
import { hardKeys } from "./helpers.js";

describe("key escape", () => {
	it("round-trips each key and gives a different object key for each", () => {
		const keys = [
			...hardKeys,
			"%e",
			"%2E",
			"%25",
			"a%uD800",
			"\u007F",
			"\uDC00x",
			"ok\uD83D\uDE42",
		];
		const escaped = keys.map((key) => escapeKey(key));
		expect(new Set(escaped).size).toBe(keys.length);
		for (const [index, key] of keys.entries()) {
			expect(unescapeKey(escaped[index] as string)).toBe(key);
		}
	});

	it("gives object keys without dot segments, control characters, or a final dot or slash", () => {
		for (const key of hardKeys) {
			const escaped = escapeKey(key);
			expect(escaped).not.toBe("");
			expect(escaped.split("/")).not.toContain(".");
			expect(escaped.split("/")).not.toContain("..");
			const unsafe = [...escaped].filter(
				(character) =>
					character < " " ||
					character === "\u007F" ||
					character === "\\" ||
					character === "\uFFFE" ||
					character === "\uFFFF",
			);
			expect(unsafe).toEqual([]);
			expect(escaped).not.toMatch(/[./]$/);
			expect(escaped.isWellFormed()).toBe(true);
		}
	});

	it("escapes dot segments in a namespace", () => {
		expect(escapePart("../a/./b")).toBe("%2E%2E/a/%2E/b");
		expect(escapePart("a.b")).toBe("a.b");
	});
});

describe("values", () => {
	it("round-trips each kind of value through its metadata", () => {
		const values: unknown[] = ["text", "lone \uD800", undefined, { a: 1n }, [1, null], 42, true];
		for (const value of values) {
			const { kind, body } = encodeValue(value);
			expect(decodeValue(createMetadata(kind, undefined), body)).toEqual(value);
		}
	});

	it("omits the kind for a plain string and writes the expiry when it is finite", () => {
		expect(createMetadata("s", 123)).toEqual({ keyvexpires: "123" });
		expect(createMetadata("j", Number.POSITIVE_INFINITY)).toEqual({ keyvkind: "j" });
	});
});

describe("expiry", () => {
	it("treats an expiry at or before now as expired", () => {
		expect(isExpired({ keyvexpires: "100" }, 100)).toBe(true);
		expect(isExpired({ keyvexpires: "101" }, 100)).toBe(false);
		expect(isExpired({}, 100)).toBe(false);
		expect(isExpired(undefined, 100)).toBe(false);
		expect(isExpired({ keyvexpires: "not a number" }, 100)).toBe(false);
	});

	it("normalizes metadata names to lowercase and values to strings", () => {
		expect(normalizeMetadata({ KeyvExpires: 5, empty: null, missing: undefined })).toEqual({
			keyvexpires: "5",
		});
		expect(normalizeMetadata(undefined)).toEqual({});
	});
});
