import { resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import * as snippets from "@/content/snippets";
import * as accept from "@/content/docs/samples/accept";
import * as agents from "@/content/docs/samples/agents";
import * as concepts from "@/content/docs/samples/concepts";
import * as reference from "@/content/docs/samples/reference";

/** The code people copy from /docs has to compile against the SDK it documents. */
it("every documentation snippet type-checks", () => {
  const dir = resolve(import.meta.dirname, "../src/content");
  const all = [["", snippets], ["accept_", accept], ["agents_", agents], ["concepts_", concepts], ["reference_", reference]] as const;
  const named = all.flatMap(([from, set]) => Object.entries(set as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string").map(([name, text]) => [from + name, text] as const));
  const files = new Map(named.filter(([, text]) => /from "@pq402xyz\/sdk[/"]/.test(text)).map(([name, text]) => [resolve(dir, `__${name}.${text.includes('</') ? 'tsx' : 'ts'}`), text]));
  files.set(resolve(dir, "facilitator.ts"), reference.exactFacilitator); // another sample imports it
  expect(files.size).toBeGreaterThan(24);
  const options: ts.CompilerOptions = { strict: true, noEmit: true, jsx: ts.JsxEmit.ReactJSX, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"], types: ["node"], paths: {
    // The site doesn't use these frameworks. The examples do.
    hono: [resolve(dir, "../../../../examples/hono-paywall/node_modules/hono")],
    "@hono/node-server": [resolve(dir, "../../../../examples/hono-paywall/node_modules/@hono/node-server")],
    "hono/bearer-auth": [resolve(dir, "../../../../examples/hono-paywall/node_modules/hono/dist/middleware/bearer-auth/index.d.ts")],
    "hono/body-limit": [resolve(dir, "../../../../examples/hono-paywall/node_modules/hono/dist/middleware/body-limit/index.d.ts")],
    "hono/cors": [resolve(dir, "../../../../examples/hono-paywall/node_modules/hono/dist/middleware/cors/index.d.ts")],
    express: [resolve(dir, "../../../../examples/express-paywall/node_modules/@types/express")],
    fastify: [resolve(dir, "../../../../tests/node_modules/fastify")],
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
