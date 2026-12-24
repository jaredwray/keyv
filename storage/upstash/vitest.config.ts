import {defineConfig} from 'vitest/config';

export default defineConfig({
	test: {
		// suites share a single database; run sequentially to avoid cross-file interference
		fileParallelism: false,
		maxWorkers: 1,
		maxConcurrency: 1,
		include: ['test/*.test.ts'],
		// Starts a local Upstash REST proxy in front of Redis (see test/upstash-proxy.ts).
		globalSetup: ['test/setup.ts'],
		coverage: {
			reporter: ['json', 'lcov', 'text'],
			reportOnFailure: true,
			exclude: ['vitest.config.ts', 'dist', 'test'],
		},
	},
});
