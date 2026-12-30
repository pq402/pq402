import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

const sdk = resolve(import.meta.dirname, "src");
const tests = resolve(import.meta.dirname, "../../tests");

/** Measures `src/exact` with its tests in `tests/`, which use the official x402 packages and otherwise test the built SDK. */
export default defineConfig({
  root: tests,
  resolve: {
    alias: [
      { find: /^@pq402xyz\/sdk$/, replacement: `${sdk}/index.ts` },
      { find: /^@pq402xyz\/sdk\/x402$/, replacement: `${sdk}/exact/index.ts` },
      { find: /^@pq402xyz\/sdk\/agents$/, replacement: `${sdk}/agents/index.ts` },
      { find: /^vitest$/, replacement: resolve(import.meta.dirname, "node_modules/vitest/dist/index.js") },
    ],
  },
  test: {
    include: ["x402-*.test.ts"],
    testTimeout: 30_000,
    coverage: {
      provider: "v8",
      allowExternal: true,
      include: [`${sdk}/exact/**/*.ts`],
      reporter: ["text"],
      reportsDirectory: resolve(import.meta.dirname, "coverage"),
      // A little below the measured values, as in vitest.config.ts.
      thresholds: { statements: 91, branches: 88, functions: 94, lines: 95 },
    },
  },
});
