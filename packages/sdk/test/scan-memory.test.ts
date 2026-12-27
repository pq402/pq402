import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterAll, expect, it } from "vitest";
import { isWanted, LIMITS } from "../src/cli/scan/files.js";
import { scan, scanMemory } from "../src/cli/scan/scan.js";

const root = join(import.meta.dirname, "fixtures/scan");
const made: string[] = [];
afterAll(() => { for (const path of made) rmSync(path, { recursive: true, force: true }); });

const everything = (base: string) =>
  readdirSync(base, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => [relative(base, join(entry.parentPath, entry.name)).split("\\").join("/"), readFileSync(join(entry.parentPath, entry.name)) as Uint8Array] as const);

it("gives the same result from memory as from disk, whole or with only the files it wants, in any order", () => {
  const files = everything(root);
  const expected = scan(root);
  expect(expected.findings.length).toBeGreaterThan(5);
  expect(scanMemory(files)).toEqual(expected);
  expect(scanMemory(files.filter(([path]) => isWanted(path)).reverse())).toEqual(expected);
});

it("follows .gitignore, skips dependencies, and keeps the order", () => {
  const base = mkdtempSync(join(tmpdir(), "pq402-memory-"));
  made.push(base);
  const code = 'import { Connection } from "@solana/web3.js";\nconst MAX_TX_SIZE = 1232;\n';
  const content: Record<string, string> = {
    "package.json": '{"dependencies":{"@solana/web3.js":"1.98.0"}}', ".gitignore": "generated/\n*.gen.ts\n!keep.gen.ts\n",
    "src/a.ts": code, "src-b/a.ts": code, "generated/a.ts": code, "src/x.gen.ts": code, "src/keep.gen.ts": code, "node_modules/m/a.ts": code,
    ".hidden/a.ts": code, "src/test/a.ts": code, "src/.gitignore": "/only.ts", "src/only.ts": code, "deep/only.ts": code, "readme.md": "1232", "__proto__/a.ts": code,
  };
  for (const [path, text] of Object.entries(content)) { mkdirSync(dirname(join(base, path)), { recursive: true }); writeFileSync(join(base, path), text); }
  const found = scanMemory(Object.entries(content).map(([path, text]) => [path, Buffer.from(text)] as const));
  expect(found).toEqual(scan(base));
  expect([...new Set(found.findings.map(({ file }) => file))].sort()).toEqual(["__proto__/a.ts", "deep/only.ts", "src-b/a.ts", "src/a.ts", "src/keep.gen.ts", "src/test/a.ts"]);
});

it("is incomplete with a file that is too large, and survives paths that make no sense", () => {
  const file = Buffer.from("export {};\n");
  expect(scanMemory([["a.ts", file], ["b.ts", "large"]])).toMatchObject({ complete: false, scanned: 1, skipped: { large: 1 } });
  expect(scanMemory([["a.ts", file], ["a.ts/b.ts", file], ["../../etc/x.ts", file], ["", file], ["//x.ts", file]]).complete).toBe(true);
  expect(scanMemory([[`${"d/".repeat(LIMITS.depth + 1)}x.ts`, file]]).complete).toBe(false);
  expect(scanMemory([])).toMatchObject({ scanned: 0, score: null });
});

it("wants sources, manifests and .gitignore, outside dependencies", () => {
  expect(["a.ts", "x/b.rs", "x/package.json", "Cargo.toml", "x/.gitignore"].every(isWanted)).toBe(true);
  expect(["a.md", "a.d.ts", "a.min.js", "node_modules/a.ts", "x/target/a.rs", ".git/a.ts"].some(isWanted)).toBe(false);
});
