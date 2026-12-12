import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['bench/**/*.bench.ts'],
    environment: 'node',
    fileParallelism: false,
    // Each benchmark repeats its measurement many times; the default 5 s per test is for unit tests.
    testTimeout: 300_000,
    // Print the timing tables even when everything passes.
    reporters: ['verbose'],
  },
});
