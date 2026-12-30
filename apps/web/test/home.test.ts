import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { base58Encode, deriveMlDsa44Keypair, deriveMlDsa65Keypair, signMlDsa44, signMlDsa65 } from "@pq402xyz/sdk";
import { explorerLinks, tokenConfig, walletConfig } from "@/config/token";
import { benchmarks, roadmap } from "@/content/home";
import { schemeTable } from "@/content/schemes";

const root = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

it("the benchmark strip shows the figures in benchmarks/README.md, with their hardware", () => {
  const readme = root("benchmarks/README.md");
  const [sign, verify, wire, ed25519] = benchmarks.items.map((m) => m.value);
  expect(readme).toContain(`| Sign | ${sign} |`);
  expect(readme).toContain(`| Verify | ${verify} |`);
  expect(readme).toContain(`| **Whole transaction** | ${wire} |`);
  expect(ed25519).toBe("0");
  expect(benchmarks.note).toBe("Measured on Apple M4 Max · Node.js v24.10.0");
  expect(readme).toMatch(/Measured on Apple M4 Max,.*Node\.js v24\.10\.0/);
  expect(benchmarks.action.href).toBe("https://github.com/pq402/pq402/tree/main/benchmarks");
});

it("the roadmap calls only the released version live", () => {
  const { version } = JSON.parse(root("packages/sdk/package.json")) as { version: string };
  expect(roadmap.stages.map((s) => [s.version, s.label])).toEqual([[`v${version}`, "Live"], ["v0.13", "Planned"], ["v1.0", "Target"]]);
  // A planned version that has shipped with other changes needs a new number.
  for (const stage of roadmap.stages.slice(1)) expect(`v${version}.`).not.toContain(`${stage.version}.`);
  const live = roadmap.stages[0]!.points.join(" ");
  expect(live).toContain("Transfers settle with Ed25519");
  expect(live).not.toMatch(/winternitz|WOTS|routing|native/i);
  expect(roadmap.note).toContain("are planned and not available yet");
  expect(JSON.stringify(roadmap)).not.toMatch(/audited|guarantee|unhackable/i);
});

it("the launch slot takes the launch-day names first and stays empty without a contract address", () => {
  const [a, b] = [5, 6].map((n) => base58Encode(new Uint8Array(32).fill(n))) as [string, string];
  const pump = `https://pump.fun/coin/${a}`;
  expect(tokenConfig({ NEXT_PUBLIC_PQ402_CA: a, NEXT_PUBLIC_PQ402_TOKEN_CA: b, NEXT_PUBLIC_PQ402_PUMP_URL: pump })).toEqual({ address: a, pumpUrl: pump });
  expect(tokenConfig({ NEXT_PUBLIC_PQ402_PUMP_URL: pump, NEXT_PUBLIC_PQ402_TREASURY: a })).toEqual({ address: null, pumpUrl: null });
  // A mistyped address shows nothing. It doesn't fall back to an older one.
  expect(tokenConfig({ NEXT_PUBLIC_PQ402_CA: `${a}x!`, NEXT_PUBLIC_PQ402_TOKEN_CA: b }).address).toBeNull();
  expect(walletConfig({ NEXT_PUBLIC_PQ402_TREASURY: a, NEXT_PUBLIC_PQ402_RESERVE: b })).toEqual({ treasury: a, reserve: b });
});

it("the token's explorer links carry its exact address", () => {
  const address = base58Encode(new Uint8Array(32).fill(5));
  expect(explorerLinks(address).map((l) => l.href)).toEqual([`https://dexscreener.com/solana/${address}`, `https://solscan.io/token/${address}`]);
});

it("the scheme table gives real sizes and never calls Ed25519 or an unbuilt vault safe", () => {
  const [ed25519, mldsa44, mldsa65, winternitz] = schemeTable.rows;
  const seed = new Uint8Array(32).fill(1);
  const bytes = (n: number) => n.toLocaleString("en-US");
  const key44 = deriveMlDsa44Keypair(seed);
  const signature44 = signMlDsa44(seed, key44.secretKey);
  expect(ed25519).toMatchObject({ name: "Ed25519", safe: "No", size: "64 bytes" });
  expect(mldsa44!.size).toBe(`${bytes(signature44.length)} bytes`);
  expect(mldsa44!.sizeNote).toContain(bytes(2 + key44.publicKey.length + signature44.length));
  expect(mldsa65!.size).toBe(`${bytes(signMlDsa65(seed, deriveMlDsa65Keypair(seed).secretKey).length)} bytes`);
  expect(winternitz!.role).toContain("hasn’t built it");
  expect(winternitz!.standard).not.toMatch(/FIPS/);
});
