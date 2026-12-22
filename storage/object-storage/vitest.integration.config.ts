import { defineConfig } from "vitest/config";

// The integration tests use real cloud services. The default run does not include them. Each file
// skips its tests when its service is not configured. See test/integration/README.md.
export default defineConfig({
	test: {
		include: ["test/integration/*.test.ts"],
		testTimeout: 60000,
		hookTimeout: 120000,
	},
});
