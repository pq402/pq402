import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { MAINNET_TOOLS } from "../apps/web/src/lib/agent-chat-rules.js";
import { MAX_AMOUNT } from "../apps/web/src/lib/agent-policy-rules.js";
import { formatSol, paidEndpoints } from "../apps/web/src/lib/paid-endpoints.js";
import { SESSION_ENDPOINTS, SESSION_LIMITS } from "../apps/web/src/lib/session-rules.js";

/**
 * How x402scan reads /openapi.json. These are the rules of its library, @agentcash/discovery 1.7.5 (MIT), written again for the parts
 * that can reject this file. The library itself is 630 KB with three dependencies, so it isn't installed here.
 */
type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const METHODS = ["get", "post", "put", "delete", "patch", "head", "options", "trace"];
const text = (value: unknown) => value === undefined || typeof value === "string";
const requirements = (value: unknown) => value === undefined || (Array.isArray(value) && value.every((entry) => isObject(entry) && Object.values(entry).every((scopes) => Array.isArray(scopes))));

function operationsOf(spec: Json) {
  return Object.entries(spec.paths as Record<string, Json>).flatMap(([path, item]) => METHODS.filter((method) => method in item).map((method) => ({ path, method, operation: item[method] as Json })));
}
/** Any entry here makes the directory drop the whole file. */
function problems(spec: Json): string[] {
  return operationsOf(spec).flatMap(({ path, method, operation }) => {
    const { requestBody: body, parameters, security, summary, description } = operation;
    const bad: string[] = [];
    if (body !== undefined && !(isObject(body) && isObject(body.content))) bad.push("requestBody.content");
    if (parameters !== undefined && !(Array.isArray(parameters) && parameters.every(isObject))) bad.push("parameters");
    if (!requirements(security)) bad.push("security");
    if (!text(summary) || !text(description)) bad.push("summary");
    return bad.map((part) => `${path}.${method}.${part}`);
  });
}
/** Undefined means that the directory can't tell. It then calls the path with every HTTP method. */
function authMode(operation: Json, spec: Json): string | undefined {
  const paid = Boolean(operation["x-payment-info"]);
  if (Array.isArray(operation.security) && operation.security.length === 0 && !paid) return "unprotected";
  const schemes = (spec.components as { securitySchemes: Record<string, Json> }).securitySchemes;
  const names = ((operation.security ?? spec.security ?? []) as Json[]).flatMap((entry) => Object.keys(entry));
  const apiKey = names.some((name) => name === "apiKey" || schemes[name]?.type === "apiKey");
  return paid ? (apiKey ? "apiKey+paid" : "paid") : apiKey ? "apiKey" : undefined;
}
/** The URL that the directory calls, and the operation that it finds again for that URL. */
function lookUp(spec: Json, path: string, method: string) {
  const base = new URL((spec.servers as Array<{ url: string }>)[0]!.url).pathname.replace(/\/$/, "");
  const url = base + path;
  const paths = spec.paths as Record<string, Json>;
  const item = paths[url] ?? Object.entries(paths).find(([key]) => new RegExp(`^${key.replace(/\{[^}]+\}/g, "[^/]+")}$`).test(url))?.[1];
  return { url, operation: item?.[method] as Json | undefined };
}
interface PaymentInfo { price: { mode: string; currency?: string; amount?: string; min?: string; max?: string }; protocols: Json[] }
/** The shape the library accepts. It reads anything else as a price in US dollars, or not at all. */
function readable({ price, protocols }: PaymentInfo): boolean {
  const amounts = [price.amount, price.min, price.max];
  return (price.currency === undefined || /^[A-Z]{3}$/.test(price.currency)) && amounts.every(text) && (price.mode === "fixed" ? price.amount !== undefined : price.mode === "dynamic") && Array.isArray(protocols) && protocols.every(isObject);
}

const root = resolve(import.meta.dirname, "..");
const served = JSON.parse(readFileSync(resolve(root, "apps/web/public/openapi.json"), "utf8")) as Json;
const source = parse(readFileSync(resolve(root, "spec/openapi.yaml"), "utf8")) as Json;
const operations = operationsOf(served);
const find = (name: string) => operations.find(({ path, method }) => `${method.toUpperCase()} ${path}` === name)!.operation;

describe("a directory of x402 APIs", () => {
  it("can read the file that pq402.com serves", () => {
    expect(problems(served)).toEqual([]);
    // The YAML refers to one request body three times. That alone made the directory drop the whole file.
    expect(problems(source)).toEqual(["/verify", "/settle", "/settle/recover"].map((path) => `${path}.post.requestBody.content`));
  });

  it("finds every operation again by its URL", () => {
    for (const { path, method, operation } of operations) {
      const found = lookUp(served, path, method);
      expect(found.url).toMatch(/^\/api\/v1\//);
      expect(found.operation, found.url).toBe(operation);
    }
    expect(lookUp(source, "/status", "get")).toEqual({ url: "/api/v1/status", operation: undefined });
  });

  it("knows without calling it what each operation asks for", () => {
    const modes = operations.map(({ path, method, operation }) => ({ name: `${method.toUpperCase()} ${path}`, mode: authMode(operation, served) }));
    expect(modes.filter(({ mode }) => mode === undefined)).toEqual([]);
    const named = (mode: string) => modes.filter((entry) => entry.mode === mode).map(({ name }) => name);
    expect(named("unprotected")).toEqual(expect.arrayContaining(["POST /api/v1/demo/faucet", "OPTIONS /api/v1/demo/faucet", "DELETE /api/v1/mcp", "POST /api/v1/settle"]));
    // Exactly the operations that take a merchant token.
    const tokens = operationsOf(source).filter(({ operation }) => JSON.stringify(operation.security ?? []).includes("MerchantToken"));
    expect(named("apiKey")).toEqual(tokens.map(({ path, method }) => `${method.toUpperCase()} /api/v1${path}`));
    expect(named("paid")).toEqual(Object.keys(PRICES));
  });

  it("gets the prices that the code charges, and what to send", () => {
    for (const [name, price] of Object.entries(PRICES)) {
      const operation = find(name), info = operation["x-payment-info"] as PaymentInfo;
      expect(readable(info), name).toBe(true);
      expect(info.price, name).toEqual(price);
      expect(operation.requestBody ?? operation.parameters, name).toBeDefined();
    }
  });

  it("isn't told that a standard x402 client can pay", () => {
    // tests/openapi.test.ts compares this with the networks in the real 402 answers.
    for (const { operation } of operations) {
      const info = operation["x-payment-info"] as PaymentInfo | undefined;
      if (info) expect(info.protocols.map((protocol) => Object.keys(protocol))).toEqual([["pq402"]]);
    }
  });
});

const test = (lamports: string | number) => ({ mode: "fixed", currency: "XTS", amount: formatSol(String(lamports)) });
const between = (min: number, max: number) => ({ mode: "dynamic", currency: "XTS", min: formatSol(String(min)), max: formatSol(String(max)) });
const both = (path: string, price: object) => ({ [`GET ${path}`]: price, [`POST ${path}`]: price });
const calls = Object.values(SESSION_ENDPOINTS).map(({ lamports }) => lamports);
const PRICES: Record<string, object> = {
  ...both("/api/v1/pay/{id}", { mode: "dynamic" }),
  ...both("/api/v1/demo/protected", test(1000)),
  "POST /api/v1/sessions/open": between(SESSION_LIMITS.minCap, SESSION_LIMITS.maxCap),
  "POST /api/v1/sessions/call": between(Math.min(...calls), Math.max(...calls)),
  "POST /api/v1/mcp": between(0, Math.max(...calls)),
  "POST /api/v1/agent-policy/execute": between(1, MAX_AMOUNT),
  ...Object.assign({}, ...paidEndpoints.map(({ path, lamports }) => both(path, test(lamports)))) as object,
  ...Object.assign({}, ...Object.values(MAINNET_TOOLS).map(({ path, price }) => both(path, { mode: "fixed", currency: "SOL", amount: formatSol(String(price.SOL)) }))) as object,
};
