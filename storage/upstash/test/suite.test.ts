import process from "node:process";
import { keyvIteratorTests, keyvTestSuite, storageTestSuite } from "@keyv/test-suite";
import Keyv from "keyv";
import { afterAll, it } from "vitest";
import KeyvUpstash from "../src/index.js";

const url = process.env.KEYV_UPSTASH_TEST_URL || "http://localhost:8079";
const token = process.env.KEYV_UPSTASH_TEST_TOKEN || "keyv_upstash_token";

const store = () => new KeyvUpstash({ url, token });

afterAll(async () => {
	await store().clear();
});

// The shared suite registers tests via the provided function; vitest's `it` is required here.
keyvTestSuite(it, Keyv, store);
keyvIteratorTests(it, Keyv, store);
storageTestSuite(it, store);
