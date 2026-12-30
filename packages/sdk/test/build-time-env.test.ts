import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import type * as Sdk from "../src/index.js";

// esbuild comes with tsup, which builds the SDK.
const { buildSync } = createRequire(createRequire(import.meta.url).resolve("tsup"))("esbuild") as {
  buildSync(options: object): { outputFiles: Array<{ text: string }> };
};

afterEach(() => vi.unstubAllEnvs());

/** Bundlers replace `process.env.PQ402_PAY_TO` as text, so the name has to stand in the code. Otherwise the facilitator's own address is paid. */
it("pays the address that a bundler put in place of PQ402_PAY_TO", async () => {
  vi.stubEnv("PQ402_PAY_TO", undefined);
  const payTo = "11111111111111111111111111111112";
  const dir = mkdtempSync(join(tmpdir(), "pq402-"));
  try {
    const { outputFiles } = buildSync({
      entryPoints: [join(import.meta.dirname, "../src/index.ts")],
      bundle: true,
      format: "esm",
      platform: "node",
      target: "es2022",
      define: { "process.env.PQ402_PAY_TO": JSON.stringify(` ${payTo} `) },
      write: false,
    });
    const file = join(dir, "sdk.mjs");
    writeFileSync(file, outputFiles[0]!.text);
    const sdk = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as typeof Sdk;

    const seed = new Uint8Array(32).fill(1);
    const [mldsa44, mldsa65] = [sdk.deriveMlDsa44Keypair(seed), sdk.deriveMlDsa65Keypair(seed)];
    const keys = { mldsa44: { ...mldsa44, ...sdk.findTypedSignerAddress(mldsa44.publicKey) }, mldsa65, ephemeral: false } as unknown as Sdk.FacilitatorKeys;
    expect(sdk.createFacilitator({ keys }).payTo).toBe(payTo);

    // With a facilitator elsewhere, the paywall reads the variable itself, and throws if there is none.
    expect(() => sdk.createPaywall({ priceLamports: 1000, facilitatorUrl: "https://facilitator.example" })).not.toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
