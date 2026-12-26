import js from "@eslint/js";
import next from "@next/eslint-plugin-next";
import hooks from "eslint-plugin-react-hooks";
import { defineConfig, globalIgnores } from "eslint/config";
import ts from "typescript-eslint";

export default defineConfig(
  globalIgnores(["**/dist/", "target/", "**/coverage/", "**/.next/", "**/node_modules/", "**/next-env.d.ts", "**/.snippets-*/", "apps/web/public/"]),
  js.configs.recommended,
  ts.configs.recommended,
  {
    // TypeScript already reports undefined names.
    files: ["**/*.{ts,tsx}"],
    rules: {
      "no-undef": "off",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    },
  },
  {
    files: ["**/*.mjs"],
    languageOptions: { globals: { console: "readonly", process: "readonly", Buffer: "readonly", URL: "readonly", fetch: "readonly", Response: "readonly", setTimeout: "readonly" } },
  },
  {
    // Payment code: an unhandled promise or a wrongly used one can lose a payment.
    files: ["packages/*/src/**/*.ts", "apps/web/src/lib/**/*.ts", "apps/web/src/app/api/**/*.ts"],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/switch-exhaustiveness-check": "error",
      eqeqeq: "error",
    },
  },
  {
    files: ["apps/web/**/*.{ts,tsx}"],
    plugins: { "react-hooks": hooks, "@next/next": next },
    settings: { next: { rootDir: "apps/web" } },
    rules: {
      ...next.configs.recommended.rules,
      ...next.configs["core-web-vitals"].rules,
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
      // Pages load in full on purpose, so the scroll and motion code always starts clean.
      "@next/next/no-html-link-for-pages": "off",
    },
  },
);
