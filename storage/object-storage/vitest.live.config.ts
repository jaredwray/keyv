import { defineConfig } from "vitest/config";

// The live tests use real cloud services. The default run does not include them. Each file
// skips its tests when its service is not configured. See test/live/README.md.
export default defineConfig({
	test: {
		include: ["test/live/*.test.ts"],
		testTimeout: 60000,
		hookTimeout: 120000,
	},
});
