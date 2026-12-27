import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/live/**/*.acceptance.ts'],
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 180_000,
  },
});
