import { rmSync } from "node:fs";
import { defineConfig, type Options } from "tsup";

/** The CLI and the subpaths load the library next to them instead of carrying a second copy of it and its state. */
const externalSdk = (path: "./index.js" | "./index.cjs"): NonNullable<Options["esbuildPlugins"]>[number] => ({
  name: "external-sdk",
  setup(build) {
    build.onResolve({ filter: /^(\.\.\/)+index\.js$/ }, () => ({ path, external: true }));
  },
});

export default defineConfig((): Options[] => {
  // tsup runs all builds at once. With `clean`, one could delete files another has just written.
  rmSync("dist", { recursive: true, force: true });
  return [
    // One build for each format, because the library's file name differs between them.
    ...(["esm", "cjs"] as const).map((format): Options => {
      const extension = format === "cjs" ? ".cjs" : ".js";
      return {
        entry: {
          index: "src/index.ts",
          qavvi: "src/qavvi/index.ts",
          next: "src/middleware/next.ts",
          hono: "src/middleware/hono.ts",
          express: "src/middleware/express.ts",
          agents: "src/agents/index.ts",
        },
        format: [format],
        dts: true,
        sourcemap: true,
        splitting: false,
        treeshake: true,
        target: "es2022",
        esbuildPlugins: [externalSdk(`./index${extension}`)],
        outExtension: () => ({ js: extension }),
      };
    }),
    // Apart from the others, because tree shaking would drop the "use client" line.
    ...(["esm", "cjs"] as const).map((format): Options => ({
      entry: { react: "src/react/index.ts" },
      format: [format],
      dts: true,
      sourcemap: true,
      splitting: false,
      target: "es2022",
      external: ["react"],
      banner: { js: '"use client";' },
      outExtension: () => ({ js: format === "cjs" ? ".cjs" : ".js" }),
    })),
    {
      entry: { cli: "src/cli/bin.ts" },
      format: ["esm"],
      target: "node20.19",
      esbuildPlugins: [externalSdk("./index.js")],
    },
  ];
});
