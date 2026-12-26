import { resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import * as snippets from "@/content/snippets";

/** The code people copy from /docs has to compile against the SDK it documents. */
it("every documentation snippet type-checks", () => {
  const dir = resolve(import.meta.dirname, "../src/content");
  const files = new Map(Object.entries(snippets).filter(([, text]) => /from "@pq402xyz\/sdk[/"]/.test(text)).map(([name, text]) => [resolve(dir, `__${name}.${text.includes('</') ? 'tsx' : 'ts'}`), text]));
  expect(files.size).toBe(22);
  const options: ts.CompilerOptions = { strict: true, noEmit: true, jsx: ts.JsxEmit.ReactJSX, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"], types: ["node"], paths: {
    // The site doesn't use these frameworks. The examples do.
    hono: [resolve(dir, "../../../../examples/hono-paywall/node_modules/hono")],
    express: [resolve(dir, "../../../../examples/express-paywall/node_modules/@types/express")],
  } };
  const host = ts.createCompilerHost(options);
  const { fileExists, readFile } = host;
  const getSourceFile = host.getSourceFile.bind(host);
  host.fileExists = (f) => files.has(f) || fileExists(f);
  host.readFile = (f) => files.get(f) ?? readFile(f);
  host.getSourceFile = (f, v, ...rest) => { const text = files.get(f); return text === undefined ? getSourceFile(f, v, ...rest) : ts.createSourceFile(f, text, v); };
  const program = ts.createProgram([...files.keys()], options, host);
  expect(ts.getPreEmitDiagnostics(program).map((d) => `${d.file?.fileName.split("/").pop()}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`)).toEqual([]);
});
