import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isValidElement } from "react";
import { describe, expect, it } from "vitest";
import spec from "../public/openapi.json";
import { examples } from "@/content/docs/api-examples";
import { hrefOf, idOf, operations, urlOf } from "@/content/docs/openapi";
import { docContent } from "@/content/docs/pages";
import { headings } from "@/lib/docs";

const web = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// Ajv belongs to the repository's own tests, so it is loaded from there.
const { Ajv2020 } = createRequire(resolve(web, "../../tests/package.json"))("ajv/dist/2020.js") as { Ajv2020: new (options: object) => Validator };
type Check = ((value: unknown) => boolean) & { errors?: unknown };
type Validator = { addFormat: (name: string, format: object | boolean) => void; compile: (schema: object) => Check };

type Node = Record<string, unknown>;
const root = spec as unknown as Node;
const at = (ref: string) => ref.split("/").slice(1).reduce<unknown>((node, key) => (node as Node)[key], root) as Node;
const deref = (node: Node): Node => (typeof node.$ref === "string" ? deref(at(node.$ref)) : node);

const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addFormat("date-time", { type: "string", validate: (v: string) => /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v) && !Number.isNaN(Date.parse(v)) });
ajv.addFormat("uri", { type: "string", validate: (v: string) => URL.canParse(v) });
for (const name of ["int32", "int64", "double", "byte", "uuid", "email"]) ajv.addFormat(name, true);
const compiled = new Map<object, Check>();
function problems(schema: Node, value: unknown) {
  let check = compiled.get(schema);
  // The whole file comes along, so that references resolve.
  if (!check) compiled.set(schema, (check = ajv.compile({ ...schema, components: root.components })));
  return check(value) ? null : check.errors;
}
/** The names a schema describes at the top of an object, or null if it doesn't close the list. */
function names(schema: Node): Set<string> {
  const s = deref(schema), out = new Set(Object.keys((s.properties as Node) ?? {}));
  for (const part of [...((s.allOf as Node[]) ?? []), ...((s.oneOf as Node[]) ?? []), ...((s.anyOf as Node[]) ?? [])]) for (const name of names(part)) out.add(name);
  return out;
}
/** A field that no schema mentions would pass, because objects are open. So it is looked for here. */
function strangers(schema: Node, value: unknown, path = "$"): string[] {
  const s = deref(schema);
  if (Array.isArray(value)) return s.items ? value.flatMap((v, i) => strangers(s.items as Node, v, `${path}[${i}]`)) : [];
  if (!value || typeof value !== "object") return [];
  const forms = [s, ...((s.allOf as Node[]) ?? []), ...((s.oneOf as Node[]) ?? []), ...((s.anyOf as Node[]) ?? [])].map(deref);
  const known = names(s), extra = forms.map((f) => f.additionalProperties).find((a) => a !== undefined && a !== false);
  if (!known.size) return [];
  return Object.entries(value).flatMap(([name, v]) => {
    const inside = forms.flatMap((f) => { const p = (f.properties as Node | undefined)?.[name]; return p ? [p as Node] : []; });
    if (!known.has(name)) return extra ? [] : [`${path}.${name}`];
    // Fine if one of the forms knows everything inside.
    const found = inside.map((p) => strangers(p, v, `${path}.${name}`));
    return found.some((f) => !f.length) ? [] : (found[0] ?? []);
  });
}
const schemaOf = (content: unknown, type = "application/json") => ((content as Node | undefined)?.[type] as { schema: Node } | undefined)?.schema;

const pages = Object.keys(docContent).filter((slug) => slug.startsWith("api"));
const idsOf = (slug: string) => headings(docContent[slug]!).map((h) => h.id);

describe("the API reference", () => {
  it("has every operation on exactly one page, where links to it go", () => {
    for (const { method, path, op } of operations) {
      const on = pages.filter((slug) => idsOf(slug).includes(idOf(op)));
      expect(on, `${method} ${path}`).toHaveLength(1);
      expect(hrefOf(method, path)).toBe(`/docs/${on[0]}#${idOf(op)}`);
    }
  });

  it("covers the whole file, apart from preflights", () => {
    const inFile = Object.entries(spec.paths).flatMap(([path, item]) => Object.keys(item).filter((m) => m !== "parameters" && m !== "options").map((m) => `${m.toUpperCase()} ${path.replace(/^\/api\/v1/, "")}`));
    expect(operations.map((o) => `${o.method} ${o.path}`)).toEqual(inFile);
    expect(Object.keys(examples).sort()).toEqual([...inFile].sort());
  });

  it("has unique ids that don't change, because other sites link to them", () => {
    const ids = operations.map((o) => idOf(o.op));
    expect(new Set(ids).size).toBe(ids.length);
    for (const slug of pages) expect(new Set(idsOf(slug)).size, slug).toBe(idsOf(slug).length);
    expect(ids).toEqual(IDS);
  });

  for (const { method, path, op } of operations) {
    it(`${method} ${path} has examples that fit its schemas`, () => {
      const { calls, refused } = examples[`${method} ${path}`]!;
      const item = (spec.paths as unknown as Record<string, { parameters?: Node[] }>)[`/api/v1${path}`]!;
      const parameters = [...(item.parameters ?? []), ...((op.parameters ?? []) as unknown as Node[])].map(deref);
      const answer = (status: number, value: unknown) => {
        const response = op.responses[String(status)];
        expect(response, `${status} is documented`).toBeDefined();
        const content = deref(response as unknown as Node).content, schema = schemaOf(content);
        if (typeof value === "string" && !schema) return expect(schemaOf(content, "image/svg+xml")).toBeDefined();
        expect(schema, `${status} has a schema`).toBeDefined();
        expect(problems(schema!, value), `answer ${status}`).toBeNull();
        expect(strangers(schema!, value), `answer ${status}`).toEqual([]);
      };
      for (const call of calls) {
        const url = new URL(urlOf(path, call));
        expect(url.pathname).not.toMatch(/[{}]/);
        const given: Record<string, Record<string, string>> = { path: call.params ?? {}, query: Object.fromEntries(url.searchParams), header: call.headers ?? {} };
        for (const p of parameters) {
          const value = given[p.in as string]![p.name as string];
          if (p.required) expect(value, `${p.in} ${p.name}`).toBeDefined();
          if (value !== undefined && (p.schema as Node).type === "string") expect(problems(p.schema as Node, value), `${p.in} ${p.name}`).toBeNull();
        }
        for (const name of url.searchParams.keys()) expect(parameters.map((p) => p.name)).toContain(name);
        const body = op.requestBody && schemaOf(deref(op.requestBody as unknown as Node).content);
        if (call.body !== undefined) {
          expect(body, "takes a body").toBeDefined();
          expect(problems(body!, call.body), "body").toBeNull();
          expect(strangers(body!, call.body), "body").toEqual([]);
        } else if (op.requestBody && (deref(op.requestBody as unknown as Node).required ?? false)) expect.fail("needs a body");
        answer(call.status, call.answer);
      }
      if (refused) answer(...refused);
    });
  }

  it("gives a key to every element in a list, which React would warn about", () => {
    // `children` written in JSX may be an array without keys. An array inside it is a list.
    const unkeyed = (node: unknown, inList: boolean): string[] => {
      if (Array.isArray(node)) return node.flatMap((n) => unkeyed(n, true));
      if (!isValidElement(node)) return [];
      const { children, aside, rows } = node.props as Record<string, unknown>;
      return [
        ...(inList && node.key === null ? [String(typeof node.type === "function" ? node.type.name : node.type)] : []),
        ...(Array.isArray(children) ? children.flatMap((c) => unkeyed(c, false)) : unkeyed(children, false)),
        ...unkeyed(aside, false),
        ...(Array.isArray(rows) ? rows.flat().flatMap((c) => unkeyed(c, false)) : []),
      ];
    };
    for (const slug of pages) expect(unkeyed(docContent[slug], false), slug).toEqual([]);
  });

  it("notices an example that doesn't fit", () => {
    const schema = at("#/components/schemas/Receipt");
    const { answer } = examples["POST /settle"]!.calls[0]!, receipt = (answer as { receipt: Node }).receipt;
    expect(problems(schema, receipt)).toBeNull();
    expect(problems(schema, { ...receipt, hash: 1 })).not.toBeNull();
    expect(strangers(schema, { ...receipt, made: "up" })).toEqual(["$.made"]);
  });
});

const IDS = [
  "get-status",
  "get-supported",
  "verify-payment",
  "settle-payment",
  "recover-receipt",
  "get-feed",
  "list-resources",
  "create-payment-link",
  "get-payment-link",
  "set-payment-link-status",
  "create-checkout-session",
  "get-checkout-session",
  "set-checkout-session-fulfillment",
  "get-checkout-terms",
  "pay-checkout",
  "create-checkout-qr",
  "get-qr-label",
  "get-qr-transaction",
  "get-qr-status",
  "get-checkout-receipt",
  "get-fulfillment",
  "get-pay-dashboard",
  "test-pay-webhook",
  "retry-pay-webhook",
  "get-demo",
  "pay-demo",
  "request-test-sol",
  "check-exposure",
  "check-exposure-batch",
  "scan-repository",
  "get-readiness-badge",
  "open-session",
  "call-with-voucher",
  "close-session",
  "open-mcp-stream",
  "end-mcp-session",
  "call-mcp",
  "open-mcp-check-stream",
  "end-mcp-check-session",
  "call-mcp-check",
  "execute-within-agent-policy",
  "get-agent-chat",
  "chat-with-agent",
  "price-quantum-audit",
  "pay-quantum-audit",
  "price-txv2-inspect",
  "pay-txv2-inspect",
  "price-solana-snapshot",
  "pay-solana-snapshot",
  "price-mainnet-audit",
  "pay-mainnet-audit",
  "price-mainnet-snapshot",
  "pay-mainnet-snapshot",
];
