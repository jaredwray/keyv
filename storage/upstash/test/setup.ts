import process from "node:process";
import { startUpstashProxy } from "./upstash-proxy.js";

/**
 * Starts the local Upstash REST proxy in front of the `keyv_redis` container from
 * `scripts/docker-compose.yaml`. Set `KEYV_UPSTASH_TEST_URL` and `KEYV_UPSTASH_TEST_TOKEN` to
 * run the tests against a real Upstash database instead.
 *
 * The tests delete all keys in that database. Use a database that holds only test data. The tests
 * do not read `UPSTASH_REDIS_REST_URL`, so they do not delete the data of an application.
 * @returns A function that stops the proxy.
 */
export default async function setup(): Promise<(() => Promise<void>) | undefined> {
	if (process.env.KEYV_UPSTASH_TEST_URL) {
		return undefined;
	}

	const proxy = await startUpstashProxy({
		// Database 6, so the other Redis adapter tests on the same server do not see these keys.
		redisUrl: process.env.KEYV_UPSTASH_REDIS_URL ?? "redis://localhost:6379/6",
		token: "keyv_upstash_token",
		port: 8079,
	});
	return proxy.close;
}
