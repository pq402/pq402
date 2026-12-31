import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import * as sdk from "@pq402xyz/sdk";
import { wallet } from "./support.js";

/** The examples have to work when Solana's test network doesn't. Each one runs here with nothing but the local simulator. */
const root = resolve(import.meta.dirname, "..");
const seller = sdk.base58Encode(wallet(5).address);
const running: ChildProcess[] = [];
let api = "";

/** Starts a program and waits for a line of its output. Its environment holds only what is given. */
function start(cwd: string, args: string[], env: Record<string, string>, ready: RegExp): Promise<string> {
  const child = spawn(process.execPath, args, { cwd, env: { PATH: process.env.PATH ?? "", ...env } });
  running.push(child);
  return new Promise((done, fail) => {
    let output = "";
    const read = (data: Buffer) => { output += data; const found = ready.exec(output); if (found) done(found[1] ?? found[0]); };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("close", (code) => fail(new Error(`Stopped with ${code}: ${output}`)));
  });
}
/** An example that isn't told to use the simulator would ask Solana's test network. Here it can reach only this computer. */
const OFFLINE = `--import data:text/javascript,${encodeURIComponent('const real = fetch; globalThis.fetch = async (url, init) => { if (new URL(url.url ?? url).hostname !== "localhost") throw new TypeError("fetch failed"); return real(url, init); };')}`;
/** The agent signs with a blockhash of the test network. This answers for it, and nothing else leaves this computer. */
const BLOCKHASH = `--import data:text/javascript,${encodeURIComponent(`const real = fetch; globalThis.fetch = async (url, init) => { if (new URL(url.url ?? url).hostname === "localhost") return real(url, init); const { id, method } = JSON.parse(init.body); if (method !== "getLatestBlockhash") throw new TypeError("fetch failed"); return Response.json({ jsonrpc: "2.0", id, result: { context: { slot: 1 }, value: { blockhash: "${seller}", lastValidBlockHeight: 100 } } }); };`)}`;
const example = (name: string) => resolve(root, "examples", name);
const tsx = (name: string, file: string, args: string[], env: Record<string, string>, ready: RegExp) =>
  start(example(name), [resolve(example(name), "node_modules/tsx/dist/cli.mjs"), file, ...args], env, ready);
async function freePort(): Promise<string> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return String(port);
}

beforeAll(async () => {
  api = `${await start(root, [resolve(root, "packages/sdk/dist/cli.js"), "dev", "--port", "0"], {}, /http:\/\/localhost:\d+/)}/api/v1`;
});
afterAll(() => { for (const child of running) child.kill(); });

it.each([["express-paywall"], ["hono-paywall"]])("%s takes a simulated payment", async (name) => {
  const url = await tsx(name, "src/server.ts", [], { PQ402_LOCAL_SIM: "1", PQ402_PAY_TO: seller, FACILITATOR_URL: api, PORT: await freePort() }, /http:\/\/localhost:\d+\/report/);
  // The last lines of the output come from the agent example, which pays it.
  expect(await tsx("agent-client", "src/agent.ts", [url], { FACILITATOR_URL: api }, /resource .*Paid content.*/)).toContain("Paid content from");
});

it("nextjs-402-route takes a simulated payment", async () => {
  vi.stubEnv("PQ402_LOCAL_SIM", "1");
  vi.stubEnv("PQ402_PAY_TO", seller);
  vi.stubEnv("FACILITATOR_URL", api);
  try {
    const { GET, POST } = (await import(resolve(example("nextjs-402-route"), "app/api/report/route.ts"))) as Record<string, (request: Request) => Promise<Response>>;
    const url = "http://localhost:3003/api/report";
    const agent = wallet(2);
    await fetch(`${api}/demo/faucet`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: sdk.base58Encode(agent.address) }) });
    const client = sdk.createPq402Client({ keys: { agent }, fetch: async (input, init) => { const request = new Request(input, init); return (request.method === "GET" ? GET! : POST!)(request); } });
    const paid = await client.fetch(url);
    expect([paid.status, await paid.json()]).toMatchObject([200, { report: "Paid content from Next.js" }]);
  } finally { vi.unstubAllEnvs(); }
});

it.each([["express-paywall"], ["hono-paywall"]])("%s takes no simulated money unless it is told to, and never in production", async (name) => {
  const run = async (env: Record<string, string>, ready: RegExp) => tsx(name, "src/server.ts", [], { NODE_OPTIONS: OFFLINE, PQ402_PAY_TO: seller, FACILITATOR_URL: api, PORT: await freePort(), ...env }, ready);
  // Forgotten: it asks for test SOL, and the simulator's money is refused.
  const url = await run({}, /http:\/\/localhost:\d+\/report/);
  const { accepts } = (await (await fetch(url)).json()) as { accepts: Array<{ network: string }> };
  expect(accepts.map(({ network }) => network)).toEqual(["solana-edgenet-pq"]);
  await expect(tsx("agent-client", "src/agent.ts", [url], { NODE_OPTIONS: BLOCKHASH, FACILITATOR_URL: api }, /resource .*/)).rejects.toThrow("Not paid: 402");
  // Left on: it says so, and doesn't start where NODE_ENV is production.
  expect(await run({ PQ402_LOCAL_SIM: "1" }, /this route takes simulated money/)).toContain("simulated");
  await expect(run({ PQ402_LOCAL_SIM: "1", NODE_ENV: "production" }, /http:\/\/localhost:\d+\/report/)).rejects.toThrow("PQ402_LOCAL_SIM takes simulated money. Unset it in production");
  // The hosted facilitator can't be asked to take simulated money.
  await expect(run({ PQ402_LOCAL_SIM: "1", FACILITATOR_URL: sdk.PQ402_API_BASE }, /http:\/\/localhost:\d+\/report/)).rejects.toThrow("needs the facilitatorUrl of a simulator on localhost");
}, 30_000);

it("nextjs-402-route takes no simulated money unless it is told to, and never in production", async () => {
  const load = async (env: Record<string, string>) => {
    vi.resetModules();
    for (const [key, value] of Object.entries({ PQ402_PAY_TO: seller, FACILITATOR_URL: api, ...env })) vi.stubEnv(key, value);
    return (await import(resolve(example("nextjs-402-route"), "app/api/report/route.ts"))) as { GET(request: Request): Promise<Response> };
  };
  const real = fetch;
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => { if (!input.startsWith(api)) throw new TypeError("fetch failed"); return real(input, init); });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    const { GET } = await load({ PQ402_LOCAL_SIM: "" });
    expect(await (await GET(new Request("http://localhost:3003/api/report"))).json()).toMatchObject({ accepts: [{ network: "solana-edgenet-pq" }] });
    expect(warn).not.toHaveBeenCalled();
    await load({ PQ402_LOCAL_SIM: "1" });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("simulated money"));
    await expect(load({ PQ402_LOCAL_SIM: "1", NODE_ENV: "production" })).rejects.toThrow("Unset it in production");
  } finally { vi.unstubAllEnvs(); vi.unstubAllGlobals(); warn.mockRestore(); }
});

it("agent-client pays the simulator's own demo, by itself and as a tool", async () => {
  expect(await tsx("agent-client", "src/agent.ts", [], { FACILITATOR_URL: api }, /receipt +valid ML-DSA-65[^]*resource .*/)).toContain("resource");
  expect(await tsx("agent-client", "src/tool.ts", [], { FACILITATOR_URL: api }, /"network": "local-sim"/)).toContain("local-sim");
});

it("their READMEs start with the simulator, at the address the code uses", () => {
  for (const [name, file] of [["express-paywall", "src/server.ts"], ["hono-paywall", "src/server.ts"], ["nextjs-402-route", "app/api/report/route.ts"], ["agent-client", "src/agent.ts"]] as const) {
    const readme = readFileSync(resolve(example(name), "README.md"), "utf8");
    expect(readme.indexOf("npx @pq402xyz/sdk dev"), name).toBeGreaterThan(0);
    expect(readme, name).toContain("http://localhost:4020/api/v1");
    expect(readFileSync(resolve(example(name), file), "utf8"), name).toContain("http://localhost:4020/api/v1");
    expect(readme, name).toMatch(/can end or reset (that network|it) at any time/);
  }
});

it.each([["ai-sdk"], ["langchain"], ["anthropic"]])("agent-frameworks buys from the simulator with %s", async (framework) => {
  const url = api.replace(/\/api\/v1$/, "/protected");
  const output = await tsx("agent-frameworks", `src/${framework}.ts`, [url], { NODE_OPTIONS: OFFLINE }, /[\s\S]*reserved: '\d+'/);
  expect(output).toMatch(/paid: yes, \d+ lamports, transaction \w+, receipt: yes/);
  expect(output).toContain("This text is scripted");
});
