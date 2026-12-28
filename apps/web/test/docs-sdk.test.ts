import { resolve } from "node:path";
import type { ReactNode } from "react";
import ts from "typescript";
import { expect, it } from "vitest";
import { createViteServer } from "vitest/node";
import type * as Docs from "@/lib/docs";
import sdkPackage from "../../../packages/sdk/package.json";
import { HELP, run } from "../../../packages/sdk/src/cli/run";

// Next.js compiles the JSX itself, so tsconfig.json leaves it alone. Here Vite has to.
const server = await createViteServer({ configFile: false, logLevel: "error", appType: "custom", server: { middlewareMode: true, ws: false }, resolve: { alias: { "@": resolve(import.meta.dirname, "../src") } }, optimizeDeps: { noDiscovery: true }, oxc: { jsx: { runtime: "automatic" } } });
const { headings, markdown, cli, sdk } = await (async () => {
  try {
    const page = async (slug: string) => (await server.ssrLoadModule(`/src/content/docs/${slug}.tsx`)).default as ReactNode;
    return { ...((await server.ssrLoadModule("/src/lib/docs.tsx")) as typeof Docs), cli: await page("cli"), sdk: await page("sdk") };
  } finally { await server.close(); }
})();

const reference = markdown(sdk), commandLine = markdown(cli);
const entries = Object.keys(sdkPackage.exports).map((path) => path.replace(/^\./, sdkPackage.name));

it.each(entries)("the SDK page documents every value that %s exports", async (entry) => {
  const words = new Set(reference.match(/[\w$]+/g));
  const names = Object.keys(await import(/* @vite-ignore */ entry)).filter((name) => name !== "default");
  expect(names).not.toEqual([]);
  expect(names.filter((name) => !words.has(name))).toEqual([]);
  expect(reference).toContain(`\`${entry}\``);
});

it("the SDK page documents every type that the entry points export", () => {
  const files = Object.values(sdkPackage.exports).map((e) => resolve(import.meta.dirname, "../../../packages/sdk", e.import.types));
  const program = ts.createProgram(files, { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, skipLibCheck: true, noEmit: true });
  const checker = program.getTypeChecker();
  const names = new Set(files.flatMap((file) => checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(file)!)!).map((symbol) => symbol.name)));
  expect(names).toContain("PreparedPayment");
  const words = new Set(reference.replace(/```[\s\S]*?```/g, "").match(/[\w$]+/g));
  expect([...names].filter((name) => !words.has(name))).toEqual([]);
});

it("the CLI page has a section for every command, with every option of its help", async () => {
  const commands = [...HELP.split("Commands:\n")[1]!.split("\n\n")[0]!.matchAll(/^ {2}([a-z]+) /gm)].map((match) => match[1]!);
  expect(commands).toContain("pay");
  expect(headings(cli).filter((h) => h.level === 2).map((h) => h.id)).toEqual(expect.arrayContaining(commands));
  for (const command of commands) {
    let help = "";
    await run([command, "--help"], { stdout: (text: string) => { help += text; }, stderr: () => {} } as unknown as Parameters<typeof run>[1]);
    const section = commandLine.split(`\n## ${command}\n`)[1]?.split("\n## ")[0] ?? "";
    const options = new Set(help.match(/(?<![\w-])--[a-z][a-z-]*/g));
    expect(help, command).toContain(`pq402 ${command}`);
    expect([...options].filter((option) => !new RegExp(`(?<![\\w-])${option}(?![\\w-])`).test(section)), command).toEqual([]);
  }
});

it("both pages have unique heading IDs, working links to them, and no em dashes", () => {
  for (const [slug, page, text] of [["cli", cli, commandLine], ["sdk", sdk, reference]] as const) {
    const ids = headings(page).map((h) => h.id);
    expect(new Set(ids).size, slug).toBe(ids.length);
    const links = [...text.matchAll(/\]\([^)#\s]*#([\w-]+)\)/g)].filter((m) => m[0].startsWith("](#") || m[0].includes(`/docs/${slug}#`)).map((m) => m[1]!);
    expect(links.filter((id) => !ids.includes(id)), slug).toEqual([]);
    expect(text, slug).not.toContain("—");
  }
});
