import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.js'],
    // Each test starts git and node. 5 seconds is too short on a busy machine.
    testTimeout: 30000,
    pool: 'forks',
  },
});
