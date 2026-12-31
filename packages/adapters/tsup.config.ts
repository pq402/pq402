import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/ai-sdk.ts", "src/langchain.ts", "src/anthropic.ts"],
  format: ["esm"],
  dts: true,
  target: "es2022",
  clean: true,
});
