import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    // Example projects for `pq402 scan` have test files of their own, which are only read.
    exclude: ["test/fixtures/**", "node_modules/**"],
    testTimeout: 30_000,
    // Only runs with `vitest run --coverage`.
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      reporter: ["text"],
      // A little below the measured values, to catch a drop. Raise them when coverage goes up.
      thresholds: { statements: 85, branches: 76, functions: 88, lines: 88 },
    },
  },
});
