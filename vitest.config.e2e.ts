import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // Real password hashing (bcrypt cost 12) is slow on busy machines.
    testTimeout: 30_000,
  },
});
