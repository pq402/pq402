import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import * as snippets from "@/content/snippets";

const root = resolve(import.meta.dirname, "../../..");
const text = readFileSync(resolve(root, "llms.txt"), "utf8");

it("pq402.com serves the llms.txt that is in the repository", () => {
  expect(readFileSync(resolve(root, "apps/web/public/llms.txt"), "utf8")).toBe(text);
});

it("its code is the code on /docs, which is type-checked", () => {
  for (const name of ["pay", "charge", "verifyReceipt", "bridge", "mcpConfig"] as const) {
    expect(text, name).toContain(snippets[name]);
  }
  expect(readFileSync(resolve(root, "packages/sdk/README.md"), "utf8")).toContain(snippets.pay);
  expect(readFileSync(resolve(root, "packages/sdk/README.md"), "utf8")).toContain(snippets.devDropIn);
  expect(readFileSync(resolve(root, "crates/pq402-wire/README.md"), "utf8")).toContain(text.match(/```rust\n([\s\S]*?)```/)![1]);
});

it("lists every API route, and only files that exist", () => {
  const spec = JSON.parse(readFileSync(resolve(root, "apps/web/public/openapi.json"), "utf8")) as { paths: object };
  const routes = Object.keys(spec.paths);
  const listed = [...text.matchAll(/^\| `(?:GET|POST) (\/[^`]+)` \|/gm)].map((m) => m[1]!);
  expect(listed.sort()).toEqual(routes.sort());
  for (const [, path] of text.matchAll(/github\.com\/pq402\/pq402\/(?:blob|tree)\/main\/([^)\s]+)/g)) {
    expect(existsSync(resolve(root, path!)), path).toBe(true);
  }
});
