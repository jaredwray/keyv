import {defineConfig} from 'vitest/config';

export default defineConfig({
	test: {
		// suites share a single database; run sequentially to avoid cross-file interference
		fileParallelism: false,
		maxWorkers: 1,
		maxConcurrency: 1,
		include: ['test/*.ts'],
		coverage: {
			reporter: ['json', 'lcov', 'text'],
			reportOnFailure: true,
			exclude: ['vitest.config.ts', 'dist'],
		},
	},
});
