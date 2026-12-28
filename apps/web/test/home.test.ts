import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { deriveMlDsa44Keypair, deriveMlDsa65Keypair, signMlDsa44, signMlDsa65 } from "@pq402xyz/sdk";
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
  expect(roadmap.stages.map((s) => [s.version, s.label])).toEqual([[`v${version}`, "Live"], ["v0.10", "Planned"], ["v1.0", "Target"]]);
  const live = roadmap.stages[0]!.points.join(" ");
  expect(live).toContain("Transfers settle with Ed25519");
  expect(live).not.toMatch(/winternitz|WOTS|routing|native/i);
  expect(roadmap.note).toContain("are planned and not available yet");
  expect(JSON.stringify(roadmap)).not.toMatch(/audited|guarantee|unhackable/i);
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
