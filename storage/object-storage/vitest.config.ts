import {defineConfig} from 'vitest/config';

export default defineConfig({
  test: {
    // The emulators run in Docker. Give the network calls room.
    testTimeout: 30000,
    hookTimeout: 30000,
    include: ['test/*.test.ts'],
    coverage: {
      reporter: ['json', 'lcov', 'text'],
      reportOnFailure: true,
      exclude: ['src/types.ts', 'dist', 'vitest.config.ts', 'tsdown.config.ts'],
    },
  },
});
