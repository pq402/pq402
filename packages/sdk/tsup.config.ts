import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { defineConfig, type Options } from "tsup";

/** The CLI and the subpaths load the library next to them instead of carrying a second copy of it and its state. */
const externalSdk = (extension: ".js" | ".cjs"): NonNullable<Options["esbuildPlugins"]>[number] => ({
  name: "external-sdk",
  setup(build) {
    build.onResolve({ filter: /^(\.\.\/)+index\.js$/ }, () => ({ path: `./index${extension}`, external: true }));
    build.onResolve({ filter: /^\.\.\/receipts\/gate\.js$/ }, () => ({ path: `./receipt-gate${extension}`, external: true }));
    build.onResolve({ filter: /^\.\.\/exact\/index\.js$/ }, () => ({ path: `./x402${extension}`, external: true }));
    build.onResolve({ filter: /^\.\/drop-in\.js$/ }, () => ({ path: `./drop-in${extension}`, external: true }));
  },
});

export default defineConfig((): Options[] => {
  // tsup runs all builds at once. With `clean`, one could delete files another has just written.
  rmSync("dist", { recursive: true, force: true });
  mkdirSync("dist");
  // Both formats have the same types, so the package holds them once. An ES module may import CommonJS types, but not the
  // other way round, so the CommonJS ones are the full ones.
  for (const name of ["index", "qavvi", "next", "hono", "express", "agents", "x402", "react"]) {
    writeFileSync(`dist/${name}.d.ts`, `export * from "./${name}.cjs";\n`);
  }
  return [
    // One build for each format, because the library's file name differs between them. Only one gets source maps,
    // because they are more than half of the package and hold the same sources.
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
          x402: "src/exact/index.ts",
          // Not in package.json's exports. The three framework subpaths load it.
          "receipt-gate": "src/receipts/gate.ts",
          "drop-in": "src/middleware/drop-in.ts",
        },
        format: [format],
        dts: format === "cjs",
        sourcemap: format === "esm",
        // The package has a size budget. Names stay readable in a stack trace, and the source maps have the original code.
        minifyWhitespace: true,
        minifySyntax: true,
        // Node prints the whole source line when an error isn't caught.
        esbuildOptions: (options) => void (options.lineLimit = 160),
        splitting: false,
        treeshake: true,
        target: "es2022",
        esbuildPlugins: [externalSdk(extension)],
        outExtension: () => ({ js: extension }),
      };
    }),
    // Apart from the others, because tree shaking would drop the "use client" line.
    ...(["esm", "cjs"] as const).map((format): Options => ({
      entry: { react: "src/react/index.ts" },
      format: [format],
      dts: format === "cjs",
      sourcemap: format === "esm",
      minifyWhitespace: true,
      minifySyntax: true,
      splitting: false,
      target: "es2022",
      external: ["react"],
      banner: { js: '"use client";' },
      outExtension: () => ({ js: format === "cjs" ? ".cjs" : ".js" }),
    })),
    {
      // pq402.com picks files with `scan`. Not in package.json's exports.
      entry: { cli: "src/cli/bin.ts", scan: "src/cli/scan/index.ts" },
      dts: { entry: { scan: "src/cli/scan/index.ts" } },
      format: ["esm"],
      target: "node20.19",
      // The command isn't imported by anyone, and the package has a size budget.
      minify: true,
      esbuildPlugins: [externalSdk(".js")],
    },
  ];
});
