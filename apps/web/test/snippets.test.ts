import { resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import * as snippets from "@/content/snippets";

/** The code people copy from /docs has to compile against the SDK it documents. */
it("every documentation snippet type-checks", () => {
  const dir = resolve(import.meta.dirname, "../src/content");
  const files = new Map(Object.entries(snippets).filter(([, text]) => text.includes("@pq402xyz/sdk\"")).map(([name, text]) => [resolve(dir, `__${name}.ts`), text]));
  expect(files.size).toBe(8);
  const options: ts.CompilerOptions = { strict: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"], types: ["node"] };
  const host = ts.createCompilerHost(options);
  const { fileExists, readFile } = host;
  const getSourceFile = host.getSourceFile.bind(host);
  host.fileExists = (f) => files.has(f) || fileExists(f);
  host.readFile = (f) => files.get(f) ?? readFile(f);
  host.getSourceFile = (f, v, ...rest) => { const text = files.get(f); return text === undefined ? getSourceFile(f, v, ...rest) : ts.createSourceFile(f, text, v); };
  const program = ts.createProgram([...files.keys()], options, host);
  expect(ts.getPreEmitDiagnostics(program).map((d) => `${d.file?.fileName.split("/").pop()}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`)).toEqual([]);
});
