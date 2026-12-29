import { execFileSync, spawn, type SpawnOptionsWithoutStdio } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as sdk from "@pq402xyz/sdk";
import {
  agentFromKeypair, base58Encode, BRIDGE_NOTICE, bytesToBase64, createFacilitator, createPaywall, deriveMlDsa44Keypair, deriveMlDsa65Keypair, MainnetRpc, mainnetWalletFromSecretKey,
  MemoryPaymentStore, NETWORK_MAINNET_BRIDGE,
} from "@pq402xyz/sdk";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BuildThis } from "@/components/tools/BuildThis";
import { docPages } from "@/content/docs/nav";
import { docContent } from "@/content/docs/pages";
import { MAINNET_TOOLS, TOOLS, type Payment } from "@/lib/agent-chat-rules";
import { CERTIFICATE_TYPE, CERTIFICATE_VERSION, ENDPOINTS, RANGES } from "@/lib/agent-policy-rules";
import { BUDGET_SOURCE, curlCode, docsHref, MAINNET_NOTICE, MAINNET_TAB_SOURCES, MCP_PACKAGE, mcpConfig, mcpPrompt, purchaseOf, sdkCode, sdkFullCode, skillCode, SKILL_URL, sourceHref, STEPS, TAB_SOURCES } from "@/lib/build-this";
import { headings } from "@/lib/docs";
import { quantumAudit, solanaSnapshot } from "@/lib/paid-endpoints";
import { FakeMainnet } from "../../../packages/sdk/test/fake-mainnet.js";
import { receiptKey, StubEdgenet, stubFacilitator } from "./stub-edgenet";

/** Only the test network is a stub, and what the two lookups return. The routes, signatures and receipts are the real ones. */
class Edgenet extends StubEdgenet {
  override async call<T>(method: string): Promise<T> { return method === "simulateTransaction" ? ({ value: { err: null } } as T) : super.call<T>(method); }
}
const rpc = new Edgenet(), facilitator = stubFacilitator(rpc, new MemoryPaymentStore());
vi.mock("@/lib/facilitator", () => ({ getFacilitator: () => facilitator, neverSettle: async () => undefined }));
vi.mock("@/lib/paid-audit", async (original) => ({ ...(await original<object>()), audit: async (address: string) => ({ looked: address }) }));
vi.mock("@/lib/paid-snapshot", () => ({ snapshot: async () => ({ slot: 7 }) }));
const routes: Record<string, (request: Request) => Promise<Response>> = {
  "/api/v1/paid/solana-snapshot": (await import("@/app/api/v1/paid/solana-snapshot/route")).POST,
  "/api/v1/paid/quantum-audit": (await import("@/app/api/v1/paid/quantum-audit/route")).POST,
  "/api/v1/agent-policy/execute": (await import("@/app/api/v1/agent-policy/execute/route")).POST,
  "/api/v1/status": async () => Response.json(await facilitator.getStatus()),
  "/api/v1/demo/faucet": async () => Response.json({ ok: true }),
};
afterEach(() => vi.unstubAllGlobals());
/** Runs a snippet as it is shown. Only the receipt key to trust is the stub's. */
async function runs(code: string): Promise<string> {
  vi.stubGlobal("fetch", (url: string | URL, init?: RequestInit) => routes[new URL(url).pathname]!(new Request(url, init)));
  const js = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  const body = js.replace(/import (\{[^}]*\}) from "@pq402xyz\/sdk";/, "const $1 = sdk;").replace(/export \{\};/, "");
  const lines: string[] = [];
  const trusting: typeof sdk = { ...sdk, verifyReceipt: (input, options) => sdk.verifyReceipt(input, { ...options, trustedKeys: receiptKey.publicKey }) };
  await (new Function("sdk", "console", `return (async () => {${body}\n})();`) as (...args: unknown[]) => Promise<void>)(trusting, { log: (...args: unknown[]) => lines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")) });
  return lines.join("\n");
}

const web = resolve(import.meta.dirname, ".."), root = resolve(web, "../..");
const read = (path: string) => readFileSync(resolve(root, path), "utf8");
const ADDRESS = "So11111111111111111111111111111111111111112";
const paying = (address?: string): Payment => ({ call: { id: "c", name: "check_wallet", input: { address } }, lamports: 2_000_000, state: "settled" });
const snapshot = purchaseOf(), audit = purchaseOf(paying(ADDRESS));
/** Quotes for each language, a new line, a comment, a template and characters that reverse or hide text. */
const HOSTILE = "'; touch pwned; echo '\"}); process.exit(9) //\n`${1}` $(id) \\ \u202e\u2066 \u200b \u2028 </script>";
const hostile = purchaseOf(paying(HOSTILE));

/** Compiles the snippets against the SDK they name. */
function problems(codes: string[]): string[] {
  const dir = resolve(web, "src/content");
  const files = new Map(codes.map((code, i) => [resolve(dir, `__build${i}.mts`), code]));
  const options: ts.CompilerOptions = { strict: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, lib: ["lib.es2022.d.ts", "lib.dom.d.ts"], types: ["node"] };
  const host = ts.createCompilerHost(options);
  const { fileExists, readFile } = host, getSourceFile = host.getSourceFile.bind(host);
  host.fileExists = (f) => files.has(f) || fileExists(f);
  host.readFile = (f) => files.get(f) ?? readFile(f);
  host.getSourceFile = (f, v, ...rest) => { const text = files.get(f); return text === undefined ? getSourceFile(f, v, ...rest) : ts.createSourceFile(f, text, v); };
  return ts.getPreEmitDiagnostics(ts.createProgram([...files.keys()], options, host)).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
}
/** What a real shell passes to curl. */
const curlArgs = (code: string) => execFileSync("sh", ["-c", `curl() { for a in "$@"; do printf '%s\\0' "$a"; done; }\n${code}`], { encoding: "utf8" }).split("\0").slice(0, -1);
const sentBy = (code: string) => { const args = curlArgs(code); return JSON.parse(args[args.indexOf("-d") + 1]!) as unknown; };

describe("the snippets", () => {
  it("use the payment’s endpoint, address and price, and the snapshot without one", () => {
    expect(snapshot).toEqual({ label: "Solana snapshot", endpoint: "mainnet/snapshot", lamports: 1_000_000, address: null, mainnet: null });
    expect(audit).toMatchObject({ endpoint: "mainnet/quantum-audit", lamports: 2_000_000, address: ADDRESS });
    expect(sentBy(curlCode(snapshot))).toEqual({ endpoint: "mainnet/snapshot", amount: "1000000" });
    expect(sentBy(curlCode(audit))).toEqual({ endpoint: "mainnet/quantum-audit", amount: "2000000", input: { address: ADDRESS } });
    expect(sdkCode(audit)).toContain(`{ address: "${ADDRESS}" }`);
    expect(sdkCode(audit)).toContain("maxLamports: 2000000n");
    expect(sdkFullCode(audit)).toContain(`{ endpoint: "mainnet/quantum-audit", amount: "2000000", input: { address: "${ADDRESS}" } }`);
    for (const tool of Object.values(TOOLS)) expect(ENDPOINTS[tool.endpoint].lamports).toBe(tool.lamports);
  });
  it("compile against the SDK, whatever the address holds", () => expect(problems([snapshot, audit, hostile].flatMap((p) => [sdkCode(p), sdkFullCode(p)]))).toEqual([]));
  it.each([["short", sdkCode], ["full", sdkFullCode]] as const)("the %s version buys both, with one payment each", async (_, codeOf) => {
    rpc.sent = [];
    expect(await runs(codeOf(snapshot))).toContain('{"slot":7}');
    expect(rpc.sent).toHaveLength(1);
    expect(await runs(codeOf(audit))).toContain(`{"looked":"${ADDRESS}"}`);
    expect(rpc.sent).toHaveLength(2);
  });
  it("the short version is short", () => {
    for (const purchase of [snapshot, audit, purchaseOf(undefined, "mainnet")]) {
      expect(sdkCode(purchase).trim().split("\n").length).toBeLessThanOrEqual(26);
      expect(sdkFullCode(purchase).length).toBeGreaterThan(sdkCode(purchase).length);
    }
    const html = renderToStaticMarkup(createElement(BuildThis, { network: "mainnet" }));
    expect(html).toContain("Show full example");
    expect(html).not.toContain("payment.json");
  });
  it("sign the certificate the server reads, within its limits", () => {
    const code = sdkFullCode(snapshot);
    expect(code).toContain(`type: "${CERTIFICATE_TYPE}"`);
    expect(code).toContain(`version: ${CERTIFICATE_VERSION},`);
    const source = read("apps/web/src/lib/agent-policy.ts");
    for (const [, text] of code.matchAll(/utf8ToBytes\("([^"]+)"\)/g)) expect(source).toContain(`'${text}'`);
    expect(snapshot.lamports).toBeGreaterThanOrEqual(RANGES.maxPerRequest.min);
    expect(code).toContain(`sessionCap: "${RANGES.sessionCap.min}"`);
  });
  it("keep a hostile address as text", () => {
    expect(sentBy(curlCode(hostile))).toMatchObject({ input: { address: HOSTILE.trim() } });
    const value = (code: string, name: string) => new Function(`${code.split("\n").find((l) => l.startsWith(`const ${name} = `))} return ${name};`)() as unknown;
    expect(value(sdkFullCode(hostile), "order")).toMatchObject({ input: { address: HOSTILE.trim() } });
    expect(value(sdkCode(hostile), "input")).toEqual({ address: HOSTILE.trim() });
    for (const code of [sdkCode(hostile), sdkFullCode(hostile), curlCode(hostile)]) expect(code).toMatch(/^[\n\x20-\x7e]*$/);
    expect(mcpPrompt(hostile)).not.toContain("touch");
    expect(renderToStaticMarkup(createElement(BuildThis, { payment: paying(HOSTILE) }))).not.toContain("</script>");
  });
  it("set up the MCP package with names it has", () => {
    const pkg = JSON.parse(read("packages/mcp/package.json")) as { name: string; bin: object };
    expect(MCP_PACKAGE).toBe(pkg.name);
    expect(Object.keys(pkg.bin)).toHaveLength(1); // so `npx -y` knows what to run
    const { command, args, env } = (JSON.parse(mcpConfig(audit)) as { mcpServers: { pq402: { command: string; args: string[]; env: Record<string, string> } } }).mcpServers.pq402;
    expect([command, ...args]).toEqual(["npx", "-y", pkg.name]);
    expect(env).toEqual({ PQ402_MAX_LAMPORTS: "2000000" });
    expect(read("packages/mcp/src/config.ts")).toContain("env.PQ402_MAX_LAMPORTS");
    expect(mcpPrompt(snapshot)).toContain(`https://pq402.com${solanaSnapshot.path} `);
    // The page says that the paid API costs the same.
    expect(solanaSnapshot.lamports).toBe(String(TOOLS.read_solana.lamports));
    expect(quantumAudit.lamports).toBe(String(TOOLS.check_wallet.lamports));
    expect(mcpPrompt(audit)).toContain(ADDRESS);
  });
  it("install the skill from the public address", () => {
    expect(SKILL_URL).toBe("https://pq402.com/skill.md");
    expect(read(TAB_SOURCES.skill.file)).toMatch(/^---\n(?:.*\n)*?name: pq402\n/);
    expect(read("README.md")).toContain(skillCode);
    expect(curlArgs(skillCode).at(-1)).toBe(SKILL_URL);
  });
});

describe("the links", () => {
  const sources = [...new Map([...STEPS.test, ...STEPS.mainnet, BUDGET_SOURCE, ...Object.values(TAB_SOURCES), ...Object.values(MAINNET_TAB_SOURCES)].map((s) => [s.file + s.docs, s])).values()];
  it.each([...new Set(sources.map((s) => s.file))])("%s is in the repository", (file) => {
    expect(existsSync(resolve(root, file))).toBe(true);
    expect(sourceHref(file)).toBe(`https://github.com/pq402/pq402/blob/main/${file}`);
  });
  it.each([...new Set(sources.map((s) => s.docs))])("/docs/%s is a page, with that heading", (path) => {
    const [slug, hash] = path.split("#") as [string, string?];
    expect(docPages.map((p) => p.slug)).toContain(slug);
    expect(docsHref(path)).toBe(`/docs/${path}`);
    if (hash) expect(headings(docContent[slug]).map((h) => h.id)).toContain(hash);
  });
  it("name the file that does each step", () => {
    const does = ["issueCertificate", "createPaymentPayload", "checkPolicy", "async settle(", "signDeliveryReceipt"];
    STEPS.test.forEach((step, i) => expect(read(step.file), step.title).toContain(does[i]));
    const onMainnet = ["signBridgeAuthorization", "buildBridgeTransaction", "async settle(", "signDeliveryReceipt"];
    STEPS.mainnet.forEach((step, i) => expect(read(step.file), step.title).toContain(onMainnet[i]));
  });
});

it("two panels on a page share no id, and the tabs follow the ARIA pattern", () => {
  const html = renderToStaticMarkup(createElement("div", null, createElement(BuildThis, { payment: paying(ADDRESS) }), createElement(BuildThis, { compact: true })));
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
  expect(new Set(ids).size).toBe(ids.length);
  for (const [, id] of html.matchAll(/aria-(?:controls|labelledby)="([^"]+)"/g)) expect(ids).toContain(id);
  expect(html.match(/role="tab"/g)).toHaveLength(8);
  expect(html).not.toMatch(/—|Edgenet<|Testnet/);
});

describe("on Mainnet", () => {
  const real = (over: Partial<Payment> = {}, address = ADDRESS) => ({ ...paying(address), network: "mainnet" as const, asset: "SOL" as const, amount: 200_000, ...over });
  const first = purchaseOf(undefined, "mainnet"), sol = purchaseOf(real()), usdc = purchaseOf(real({ asset: "USDC", amount: 20_000 }));

  it("names the paid URL, the paid asset and its price", () => {
    expect(first.mainnet).toEqual({ url: "https://pq402.com/api/v1/paid/mainnet/solana-snapshot", asset: "SOL", amount: MAINNET_TOOLS.read_solana.price.SOL });
    expect(purchaseOf(undefined, "mainnet", "USDC").mainnet).toMatchObject({ asset: "USDC", amount: MAINNET_TOOLS.read_solana.price.USDC });
    expect(renderToStaticMarkup(createElement(BuildThis, { network: "mainnet" }))).not.toContain("USDC");
    expect(sol.mainnet).toEqual({ url: `https://pq402.com/api/v1/paid/mainnet/quantum-audit?address=${ADDRESS}`, asset: "SOL", amount: 200_000 });
    expect(sdkCode(sol)).toContain("maxLamports: 200000n, // at most 0.0002 SOL");
    expect(sdkCode(sol)).not.toContain("maxUsdc");
    expect(sdkCode(usdc)).toContain("maxUsdc: 20000n, // at most 0.02 USDC");
    expect(sdkCode(usdc)).not.toContain("maxLamports");
    expect(curlArgs(curlCode(sol))).toEqual(["-i", sol.mainnet!.url]);
    // A payment decides, whatever the chat is set to.
    expect(purchaseOf(paying(ADDRESS), "mainnet").mainnet).toBeNull();
    for (const { path } of Object.values(MAINNET_TOOLS)) expect(existsSync(resolve(web, `src/app${path}/route.ts`))).toBe(true);
  });
  it("compiles, and keeps a hostile address inside the URL", () => {
    const bad = purchaseOf(real({}, HOSTILE));
    expect(problems([first, sol, usdc, bad].flatMap((p) => [sdkCode(p), sdkFullCode(p)]))).toEqual([]);
    expect(new URL(curlArgs(curlCode(bad))[1]!).searchParams.get("address")).toBe(HOSTILE.trim());
    for (const code of [sdkCode(bad), sdkFullCode(bad), curlCode(bad)]) expect(code).toMatch(/^[\n\x20-\x7e]*$/);
  });
  it("says how it settles, in the exact words, and that MCP can’t pay", () => {
    expect(MAINNET_NOTICE).toBe(BRIDGE_NOTICE);
    const html = renderToStaticMarkup(createElement(BuildThis, { network: "mainnet" }));
    expect(html).toContain(BRIDGE_NOTICE);
    expect(html).toContain("can’t pay on Mainnet");
    expect(html).toContain("bridge/authorization.ts");
    expect(html).not.toContain("agent-policy");
    expect(renderToStaticMarkup(createElement(BuildThis))).not.toContain(BRIDGE_NOTICE);
    expect(mcpConfig(first)).not.toContain("PQ402_MAX_LAMPORTS");
  });

  /** A seller on this computer that sends the transfer itself, over a chain in memory and with a throwaway key. No real network is used. */
  async function shop(run: (world: { pay: () => Promise<{ code: number | null; out: string }>; chain: FakeMainnet; saved: string; answer: { mode: "ok" | "lost" | "silent" | "refused" } }) => Promise<void>, codeOf = sdkFullCode) {
    const fill = (n: number) => new Uint8Array(32).fill(n);
    const chain = new FakeMainnet(), buyer = mainnetWalletFromSecretKey(fill(21)), seller = mainnetWalletFromSecretKey(fill(22)).address;
    chain.sol.set(buyer.address, 1_000_000_000n);
    chain.sol.set(seller, 1_000_000_000n);
    const pair = deriveMlDsa44Keypair(fill(1));
    const facilitator = createFacilitator({ keys: { mldsa44: { ...agentFromKeypair(pair), keypair: pair }, mldsa65: deriveMlDsa65Keypair(fill(2)), ephemeral: false }, store: new MemoryPaymentStore(), mainnetRpc: new MainnetRpc({ url: chain.url, fetch: chain.fetch, pollMs: 1 }), payTo: seller, autoAirdrop: false });
    const receiptPublicKey = bytesToBase64(deriveMlDsa65Keypair(fill(2)).publicKey);
    const paywall = createPaywall({ networks: [NETWORK_MAINNET_BRIDGE], payTo: seller, priceLamports: 200_000n, facilitator });
    const answer: { mode: "ok" | "lost" | "silent" | "refused" } = { mode: "ok" };
    const kept = new Map<string, Response>();
    const handle = async (request: Request): Promise<Response> => {
      if (request.url.endsWith("/status")) return Response.json(await facilitator.getStatus());
      if (request.method === "GET") {
        const terms = await (await paywall(request, () => new Response())).json() as { accepts: { extra: Record<string, unknown> }[] };
        Object.assign(terms.accepts[0]!.extra, { submit: "server", receiptPublicKey, recentBlockhash: base58Encode(fill(8)), lastValidBlockHeight: 250 });
        return Response.json(terms, { status: 402 });
      }
      const text = await request.text();
      const { transaction, signedTransaction } = (JSON.parse(text) as { paymentPayload: { payload: { transaction: string; signedTransaction: string } } }).paymentPayload.payload;
      if (answer.mode === "refused") return Response.json({ ok: false, error: "insufficient_funds", message: "The wallet holds too little.", charged: false }, { status: 402 });
      const before = kept.get(transaction);
      if (before) return answer.mode === "silent" ? new Response("", { status: 500 }) : before.clone();
      const rpc = new Request(chain.url, { method: "POST" });
      await chain.fetch(rpc.url, { body: JSON.stringify({ method: "sendTransaction", params: [signedTransaction, {}] }) });
      const paid = await paywall(new Request(request.url, { method: "POST", headers: request.headers, body: text }), () => Response.json({ ok: true, result: { slot: 7 } }));
      kept.set(transaction, paid.clone());
      // The money has moved, and the buyer gets an answer that proves nothing.
      if (answer.mode === "silent") return new Response("", { status: 500 });
      return answer.mode === "lost" ? Response.json({ error: "broken" }, { status: 400 }) : paid;
    };
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk)).on("end", () => {
        const body = chunks.length ? Buffer.concat(chunks) : undefined;
        void handle(new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, body })).then(async (r) => {
          res.writeHead(r.status, Object.fromEntries(r.headers)).end(Buffer.from(await r.arrayBuffer()));
        }, (error: unknown) => res.writeHead(500).end(String(error)));
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const dir = mkdtempSync(join(tmpdir(), "pq402-build-"));
    try {
      symlinkSync(resolve(web, "node_modules"), join(dir, "node_modules"));
      // What is shown, but for the host and the facilitator to trust.
      const code = codeOf(sol).replaceAll("https://pq402.com", origin).replace(", undefined, {", `, undefined, {\n    api: "${origin}/api/v1",`);
      expect(code).not.toContain("pq402.com");
      // The SDK waits two seconds between tries, for about two minutes. Here it doesn't wait. Only that wait is shortened: the
      // clock that fetch keeps for its own limits also runs on setTimeout, and would end a slow answer after less than a second.
      const hurry = "const wait = setTimeout; globalThis.setTimeout = (run, ms, ...rest) => wait(run, ms === 2000 ? 0 : ms, ...rest);\n";
      writeFileSync(join(dir, "pay.mts"), hurry + ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText);
      const pay = () => new Promise<{ code: number | null; out: string }>((done) => {
        const options: SpawnOptionsWithoutStdio = { cwd: dir, env: { NODE_ENV: "test", PATH: process.env.PATH, MAINNET_SECRET_KEY: base58Encode(fill(21)), BRIDGE_SEED: "18".repeat(32) } };
        const child = spawn(process.execPath, [join(dir, "pay.mts")], options);
        let out = "";
        for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => { out += chunk.toString(); });
        child.on("close", (exit) => done({ code: exit, out }));
      });
      await run({ pay, chain, saved: join(dir, "payment.json"), answer });
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("pays once and prints what it bought", () => shop(async ({ pay, chain, saved }) => {
    const { code, out } = await pay();
    expect(out).toContain("slot: 7");
    expect(code).toBe(0);
    expect(chain.landed.size).toBe(1);
    expect(existsSync(saved)).toBe(false);
  }));
  it.each(["ok", "lost", "silent"] as const)("the short version pays once, and names the payment when the answer is %s", (mode) => shop(async ({ pay, chain, answer }) => {
    answer.mode = mode;
    const { code, out } = await pay();
    expect(chain.landed.size).toBe(1);
    expect(out).toContain(`Signed ${[...chain.landed.keys()][0]}`);
    if (mode === "ok") { expect(out).toContain("slot: 7"); expect(code).toBe(0); return; }
    expect(code).not.toBe(0);
    expect(out).toContain(mode === "lost" ? "payment not proven" : "paid: 'unknown'");
    expect(out).not.toContain("Paid in");
  }, sdkCode));
  it("after an answer that proves nothing, the next run claims the same payment", () => shop(async ({ pay, chain, saved, answer }) => {
    answer.mode = "lost";
    const lost = await pay();
    expect(lost.code).not.toBe(0);
    expect(lost.out).toContain("no receipt proves the payment");
    expect(existsSync(saved)).toBe(true);
    answer.mode = "ok";
    const again = await pay();
    expect(again.out).toContain("slot: 7");
    expect(chain.landed.size).toBe(1);
    expect(existsSync(saved)).toBe(false);
  }));
  it("after a BridgePaymentError with an unknown outcome, it never signs a second payment", () => shop(async ({ pay, chain, saved, answer }) => {
    answer.mode = "silent";
    const silent = await pay();
    expect(silent.code).not.toBe(0);
    expect(silent.out).toContain(`Paid: unknown ${[...chain.landed.keys()][0]}`);
    const file = readFileSync(saved, "utf8");
    expect((await pay()).code).not.toBe(0);
    expect(readFileSync(saved, "utf8")).toBe(file);
    answer.mode = "ok";
    expect((await pay()).out).toContain("slot: 7");
    expect(chain.landed.size).toBe(1);
    expect(existsSync(saved)).toBe(false);
  }));
  it("a refusal before payment leaves nothing behind", () => shop(async ({ pay, chain, saved, answer }) => {
    answer.mode = "refused";
    const { code, out } = await pay();
    expect(out).toContain("Nothing was paid: The wallet holds too little.");
    expect(code).toBe(1);
    expect(chain.landed.size).toBe(0);
    expect(existsSync(saved)).toBe(false);
  }));
});
