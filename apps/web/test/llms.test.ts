import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import * as samples from "@/content/docs/samples/agents";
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
  for (const code of [samples.agentPolicy, samples.agentPolicyControl, samples.agentPolicyStore]) expect(readFileSync(resolve(root, "packages/sdk/README.md"), "utf8")).toContain(code);
  expect(readFileSync(resolve(root, "crates/pq402-wire/README.md"), "utf8")).toContain(text.match(/```rust\n([\s\S]*?)```/)![1]);
});

it("newcomers are sent to the simulator if the test network isn't running, in words that stay true when it ends", () => {
  const read = (path: string) => readFileSync(resolve(root, path), "utf8");
  for (const path of ["llms.txt", "README.md", "packages/sdk/README.md", "skills/pq402/SKILL.md"]) {
    expect(read(path), path).toMatch(/can end or (be )?reset( it)? at any time|test network (that )?has ended|, which has ended/);
    expect(read(path), path).toContain("npx @pq402xyz/sdk dev");
  }
  for (const path of ["llms.txt", "skills/pq402/SKILL.md"]) expect(read(path), path).toMatch(/Never switch to Mainnet/);
  for (const page of ["quickstart", "networks", "paywalls", "agents", "mcp", "go-live"]) expect(read(`apps/web/src/content/docs/${page}.tsx`), page).toMatch(/(isn’t running|test payments without it|can’t get test SOL)[^]{0,120}local simulator|local simulator[^]{0,200}can’t get test SOL/);
  // A date that Solana can move is never given as certain.
  for (const page of ["quickstart", "networks"]) expect(read(`apps/web/src/content/docs/${page}.tsx`), page).not.toMatch(/due to end/);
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
