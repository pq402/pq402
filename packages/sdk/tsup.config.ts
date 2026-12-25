import { rmSync } from "node:fs";
import { defineConfig, type Options } from "tsup";

export default defineConfig((): Options[] => {
  // tsup runs both builds at once. With `clean`, one could delete files the other has just written.
  rmSync("dist", { recursive: true, force: true });
  return [
    {
      entry: { index: "src/index.ts", qavvi: "src/qavvi/index.ts" },
      format: ["esm", "cjs"],
      dts: true,
      sourcemap: true,
      splitting: false,
      treeshake: true,
      target: "es2022",
      outExtension({ format }) {
        return { js: format === "cjs" ? ".cjs" : ".js" };
      },
    },
    {
      entry: { cli: "src/cli/bin.ts" },
      format: ["esm"],
      target: "node20.19",
      esbuildPlugins: [
        {
          // The CLI loads the library next to it instead of carrying a second copy.
          name: "external-sdk",
          setup(build) {
            build.onResolve({ filter: /^(\.\.\/)+index\.js$/ }, () => ({ path: "./index.js", external: true }));
          },
        },
      ],
    },
  ];
});
