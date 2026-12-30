import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { base58Encode, EdgenetRpc, type EdgenetSignRequest } from "@pq402xyz/sdk";
import { createQavviEdgenetGuard } from "@pq402xyz/sdk/qavvi";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig, type Config } from "../src/config.js";
import { createServer, type Io } from "../src/server.js";
import { makeBackend, seed, type Backend } from "./backend.js";

const SHOP = "https://shop.test/report";
type CreateGuard = NonNullable<Io["createGuard"]>;

let backend: Backend;
let client: Client | undefined;
let logs: string[];
beforeEach(() => {
  backend = makeBackend();
  logs = [];
});
afterEach(async () => {
  await client?.close();
  client = undefined;
  vi.unstubAllGlobals();
});

async function pay(config: Partial<Config>, createGuard?: CreateGuard, args: object = {}) {
  const server = createServer(
    { maxLamports: 10_000_000, keyDir: "/nonexistent", ...config },
    { fetch: async (input, init) => backend.handle(new Request(input, init)), log: (message) => logs.push(message), createGuard },
  );
  client = new Client({ name: "test", version: "1" });
  const [here, there] = InMemoryTransport.createLinkedPair();
  await server.connect(there);
  await client.connect(here);
  const { tools } = await client.listTools();
  const result = (await client.callTool({ name: "pq402_pay_edgenet", arguments: { url: SHOP, ...args } })) as CallToolResult;
  const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n---\n");
  return { isError: result.isError ?? false, data: result.structuredContent, text, description: tools.find((tool) => tool.name === "pq402_pay_edgenet")!.description };
}

/** The real guard and the real package. Only the genesis hash comes from here. */
const rpc = new EdgenetRpc();
rpc.call = async () => base58Encode(seed(99)) as never;
const realGuard: CreateGuard = (options) => createQavviEdgenetGuard({ ...options, rpc });
const nothingPaid = () => {
  expect(backend.chain.landed).toEqual([]);
  expect(backend.requests.filter((request) => request.startsWith("POST https://shop.test"))).toEqual([]);
  expect(logs).toEqual([]);
};

describe("the optional Qavvi guard", () => {
  it("is off by default", async () => {
    const createGuard = vi.fn(realGuard);
    const { data, description } = await pay({}, createGuard);
    expect(data).toMatchObject({ outcome: "paid" });
    expect(data).not.toHaveProperty("qavviReview");
    expect(description).not.toContain("Qavvi");
    expect(createGuard).not.toHaveBeenCalled();
  });

  it("sees the exact payment before it is signed, and the result reports its review", async () => {
    const seen: EdgenetSignRequest[] = [];
    // Stands in for a review by Qavvi's worker, which a test can't reach.
    const createGuard: CreateGuard = ({ maxLamports, onReview }) => async (request) => {
      expect(backend.chain.landed).toEqual([]);
      seen.push(request);
      const { transaction, payer, amount } = request;
      await onReview?.({ reviewIds: ["1d".repeat(32)], transaction, payer, amount, maxLamports: String(maxLamports), challenge: "ab".repeat(32), workerPin: "cd".repeat(32), reviewedAt: Date.UTC(2026, 11, 26), expiresAt: Date.UTC(2030, 0, 1) });
    };
    const { isError, data, text, description } = await pay({ qavviMaxLamports: 1_000 }, createGuard);
    expect(isError).toBe(false);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ amount: "1000", transaction: backend.chain.landed[0] });
    expect(data).toMatchObject({ outcome: "paid", receiptValid: true, qavviReview: { reviewIds: ["1d".repeat(32)], challenge: "ab".repeat(32), workerPin: "cd".repeat(32), maxLamports: "1000", reviewedAt: "2026-12-26T00:00:00.000Z" } });
    expect(text).toContain("passed before signing");
    expect(description).toContain("above 1000 lamports is blocked");
  });

  it("blocks a payment above the limit with the policy's exact reason, and asks no server of Qavvi's", async () => {
    const request = vi.fn(() => Promise.reject(new Error("must not be called")));
    vi.stubGlobal("fetch", request);
    const { isError, data, text } = await pay({ qavviMaxLamports: 999 }, realGuard);
    expect(isError).toBe(true);
    expect(data).toMatchObject({
      outcome: "blocked", payment: null, receipt: null,
      blocked: { code: "qavvi_policy_refused", reason: "Transfer exceeds the lamport limit.", amount: "1000", maxLamports: "999", signed: false },
    });
    expect(text).toContain("Nothing was signed, and nothing was paid. Transfer exceeds the lamport limit.");
    expect(request).not.toHaveBeenCalled();
    nothingPaid();
  });

  it("can't be loosened by the model", async () => {
    expect((await pay({ qavviMaxLamports: 999 }, realGuard, { maxLamports: 5_000 })).data).toMatchObject({ outcome: "blocked" });
    await client!.close();
    const extra = await pay({ qavviMaxLamports: 999 }, realGuard, { qavviMaxLamports: 5_000 });
    expect([extra.isError, extra.text]).toEqual([true, expect.stringContaining("Unrecognized key")]);
    nothingPaid();
  });

  it("signs nothing if Qavvi can't be reached", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("fetch failed")));
    const { isError, data } = await pay({ qavviMaxLamports: 1_000 }, realGuard);
    expect(isError).toBe(true);
    expect(data).toMatchObject({ outcome: "blocked", blocked: { code: "qavvi_review_failed", amount: "1000", signed: false } });
    expect((data as { blocked: { reason: string } }).blocked.reason).not.toBe("");
    nothingPaid();
  });

  it("blocks payments to a local simulator, which it can't review", async () => {
    backend = makeBackend("local-sim");
    const { data } = await pay({ qavviMaxLamports: 1_000 }, realGuard, { url: "http://localhost:4020/protected" });
    expect(data).toMatchObject({ blocked: { code: "qavvi_review_failed", reason: expect.stringContaining("only payments on solana-edgenet-pq") } });
    nothingPaid();
  });

  it("never runs without the guard it was told to use", () => {
    expect(() => createServer({ maxLamports: 1, keyDir: "/x", qavviMaxLamports: 1 }, { fetch, log: () => undefined })).toThrow("isn't loaded");
  });
});

describe("its settings", () => {
  const limit = (env: Record<string, string>, argv?: string[]) => loadConfig(env, argv).qavviMaxLamports;

  it("come from an option or the environment, and use the server's limit without one of their own", () => {
    expect(limit({})).toBeUndefined();
    expect(limit({ PQ402_QAVVI_GUARD: "0" })).toBeUndefined();
    expect(limit({}, ["--qavvi-guard"])).toBe(10_000_000);
    expect(limit({ PQ402_QAVVI_GUARD: "1", PQ402_MAX_LAMPORTS: "5000" })).toBe(5_000);
    expect(limit({ PQ402_QAVVI_MAX_LAMPORTS: "7" }, ["--qavvi-guard"])).toBe(7);
  });

  it("are refused if they are unclear, so nobody runs unguarded by mistake", () => {
    expect(() => limit({}, ["--qavi-guard"])).toThrow("--qavvi-guard");
    expect(() => limit({ PQ402_QAVVI_GUARD: "true" })).toThrow("must be 1 or 0");
    expect(() => limit({ PQ402_QAVVI_MAX_LAMPORTS: "7" })).toThrow("does nothing without");
    for (const value of ["", "0", "-1", "1e3"]) expect(() => limit({ PQ402_QAVVI_MAX_LAMPORTS: value }, ["--qavvi-guard"])).toThrow("PQ402_QAVVI_MAX_LAMPORTS must be");
  });
});

describe("the built server", () => {
  const bin = fileURLToPath(new URL("../dist/bin.js", import.meta.url));
  /** Makes Node.js answer as if the optional package weren't installed. */
  const hook = `export async function resolve(name, context, next) {
    if (name.startsWith("@qavvi/capsules")) throw Object.assign(new Error("Cannot find package '@qavvi/capsules'"), { code: "ERR_MODULE_NOT_FOUND" });
    return next(name, context);
  }`;
  const js = (code: string) => `data:text/javascript,${encodeURIComponent(code)}`;
  const without = ["--import", js(`import { register } from "node:module"; register(${JSON.stringify(js(hook))});`)];

  it("doesn't start with the guard if @qavvi/capsules is missing, and says how to get it", async () => {
    await expect(promisify(execFile)(process.execPath, [...without, bin, "--qavvi-guard"])).rejects.toMatchObject({
      code: 1, stdout: "", stderr: expect.stringContaining("npm install @qavvi/capsules"),
    });
  });

  it.each([["with the guard and the package", [bin], { PQ402_QAVVI_GUARD: "1" }, true], ["without either", [...without, bin], {}, false]] as const)("starts %s", async (_name, args, env, on) => {
    const dir = mkdtempSync(join(tmpdir(), "pq402-mcp-"));
    const transport = new StdioClientTransport({ command: process.execPath, args: [...args], env: { PQ402_KEY_DIR: dir, ...env }, stderr: "pipe" });
    let stderr = "";
    transport.stderr?.on("data", (data) => (stderr += data));
    client = new Client({ name: "test", version: "1" });
    try {
      await client.connect(transport);
      expect((await client.listTools()).tools).toHaveLength(5);
      expect(stderr.includes("optional Qavvi guard is on")).toBe(on);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
