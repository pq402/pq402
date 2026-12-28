import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import { GET } from "@/app/skill.md/route";
import * as snippets from "@/content/snippets";
import * as agents from "@/content/docs/samples/agents";
import * as concepts from "@/content/docs/samples/concepts";
import { run } from "../../../packages/sdk/src/cli/run";

const root = resolve(import.meta.dirname, "../../..");
const text = readFileSync(resolve(root, "skills/pq402/SKILL.md"), "utf8");
const blocks = (lang: string) => [...text.matchAll(new RegExp(`\`\`\`${lang}\\n([\\s\\S]*?)\\n\`\`\``, "g"))].map((m) => m[1]!);

it("/skill.md serves the file that is in the repository", async () => {
  const response = GET();
  expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
  expect(Buffer.from(await response.arrayBuffer()).equals(readFileSync(resolve(root, "skills/pq402/SKILL.md")))).toBe(true);
});

it("its frontmatter follows the Agent Skills format", () => {
  const front = text.match(/^---\n([\s\S]*?)\n---\n/)![1]!;
  const fields = Object.fromEntries(front.split("\n").map((line) => { const at = line.indexOf(": "); return [line.slice(0, at), line.slice(at + 2)]; }));
  expect(fields.name).toBe("pq402");
  expect(fields.description!.length).toBeLessThanOrEqual(1024);
  // An unquoted YAML value can't hold a colon and a space.
  for (const value of Object.values(fields)) expect(value).not.toMatch(/: | #/);
  expect(text.split("\n").length).toBeLessThan(500);
});

it("states its limits and safety rules", () => {
  expect(text).toContain("Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.");
  for (const rule of ["in beta and unaudited", "Never retry a payment whose result is unknown", "Never put a key in a prompt or a repo", "Get the person's approval before every Mainnet payment", "Set a limit before you pay"]) expect(text).toContain(rule);
  expect(text).not.toContain("—");
});

it("its code compiles against the SDK, and what it shares with the docs is the same", () => {
  for (const code of [agents.agentFetch, agents.policySign, agents.policyPay, concepts.checkReceipt, snippets.mcpConfig, snippets.mcpClaudeCode]) expect(text).toContain(code);
  const files = new Map(blocks("ts").map((code, i) => [resolve(import.meta.dirname, `../src/content/__skill${i}.ts`), code]));
  expect(files.size).toBeGreaterThan(4);
  const options: ts.CompilerOptions = { strict: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"], types: ["node"] };
  const host = ts.createCompilerHost(options);
  const { fileExists, readFile } = host;
  const getSourceFile = host.getSourceFile.bind(host);
  host.fileExists = (f) => files.has(f) || fileExists(f);
  host.readFile = (f) => files.get(f) ?? readFile(f);
  host.getSourceFile = (f, v, ...rest) => { const code = files.get(f); return code === undefined ? getSourceFile(f, v, ...rest) : ts.createSourceFile(f, code, v); };
  const program = ts.createProgram([...files.keys()], options, host);
  expect(ts.getPreEmitDiagnostics(program).map((d) => `${d.file?.fileName.split("/").pop()}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`)).toEqual([]);
});

it("uses only commands and options that the CLI has", async () => {
  const lines = blocks("bash").flatMap((code) => code.split("\n")).filter((line) => line.startsWith("npx @pq402xyz/sdk "));
  expect(lines.length).toBeGreaterThan(4);
  for (const line of lines) {
    const command = line.split(" ")[2]!;
    let help = "";
    await run([command, "--help"], { stdout: (out: string) => { help += out; }, stderr: () => {} } as unknown as Parameters<typeof run>[1]);
    expect(help, line).toContain(`Usage: pq402 ${command}`);
    for (const [option] of line.matchAll(/--[a-z-]+/g)) expect(help, line).toContain(option);
  }
});

it("names every tool of the MCP server, and its limit", () => {
  const src = resolve(root, "packages/mcp/src");
  const names = (code: string, pattern: RegExp) => [...new Set([...code.matchAll(pattern)].map((m) => m[1]!))].sort();
  const registered = readdirSync(resolve(src, "tools")).map((file) => readFileSync(resolve(src, "tools", file), "utf8")).join("\n");
  expect(names(text, /`(pq402_[a-z_]+)`/g)).toEqual(names(registered, /registerTool\(\s*"(pq402_[a-z_]+)"/g));
  expect(readFileSync(resolve(src, "config.ts"), "utf8")).toContain("PQ402_MAX_LAMPORTS");
  expect(text).toContain("`PQ402_MAX_LAMPORTS`");
});
