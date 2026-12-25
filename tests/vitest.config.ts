import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The site's route files import each other through this alias.
  resolve: { alias: { "@": resolve(import.meta.dirname, "../apps/web/src") } },
  test: { include: ["*.test.ts"], testTimeout: 30_000 },
});
