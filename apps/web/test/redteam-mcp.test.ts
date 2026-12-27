import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentFromKeypair, bytesToBase64, createSessionClient, deriveMlDsa44Keypair, deriveMlDsa65Keypair, generateKemKeypair, MemoryPaymentStore, sessionRequestHash, signSessionVoucher, type Facilitator, type SessionView,
} from "@pq402xyz/sdk";
import { MCP_VERSION, META } from "../src/lib/mcp-rules";
import { resetRateLimiters } from "../src/lib/rate-limit";
import { receiptKey, seed, stubFacilitator, StubEdgenet } from "./stub-edgenet";

let chain: StubEdgenet, facilitator: Facilitator, payments: MemoryPaymentStore;
vi.mock("@/lib/facilitator", () => ({ getFacilitator: () => facilitator, paymentStore: () => payments }));
vi.mock("../src/lib/facilitator", () => ({ getFacilitator: () => facilitator, paymentStore: () => payments }));
const mcp = await import("../src/app/api/v1/mcp/route");
const sessions = { open: (await import("../src/app/api/v1/sessions/open/route")).POST, call: (await import("../src/app/api/v1/sessions/call/route")).POST, close: (await import("../src/app/api/v1/sessions/close/route")).POST };
type Json = Record<string, unknown>;

const wallet = agentFromKeypair(deriveMlDsa44Keypair(seed(21))), key = deriveMlDsa65Keypair(seed(22));
const hosted = (async (url: string, init: RequestInit) => sessions[url.split("/").at(-1) as keyof typeof sessions](new Request(url, init))) as typeof fetch;
const client = () => createSessionClient({ wallet, sessionKey: key, receiptKey: bytesToBase64(receiptKey.publicKey), api: "http://localhost/api/v1", fetch: hosted, retryDelayMs: 0 });
const PRICE = { "edgenet/slot": 0, "txv2/size": 0, "mldsa44/address": 0 };
const sign = (session: SessionView, nonce: number, amount: number, endpoint: string, input: object = {}, kem?: string, signer = key) =>
  signSessionVoucher({ network: "solana-edgenet-pq", sessionId: session.id, facilitator: session.facilitator, nonce, amount: String(amount), endpoint, requestHash: sessionRequestHash(endpoint, input, kem) }, signer);
async function call(name: string, input: unknown, meta: Json, raw?: string) {
  const body = raw ?? JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: input, _meta: { [META.version]: MCP_VERSION, [META.capabilities]: {}, ...meta } } });
  const response = await mcp.POST(new Request("http://localhost/api/v1/mcp", { method: "POST", headers: { "content-type": "application/json", "MCP-Protocol-Version": MCP_VERSION, "Mcp-Method": "tools/call", "Mcp-Name": name }, body }));
  const { result, error } = (await response.json()) as { result?: { structuredContent: Json; isError: boolean; _meta: Json }; error?: Json };
  return { status: response.status, error, sold: result?.isError === false, code: result?.structuredContent.error, value: result?.structuredContent, session: result?._meta[META.session] as Json | undefined };
}

beforeEach(async () => {
  vi.unstubAllEnvs();
  for (const name of ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "VERCEL", "VERCEL_URL", "VERCEL_BRANCH_URL"]) vi.stubEnv(name, "");
  resetRateLimiters();
  chain = new StubEdgenet(); payments = new MemoryPaymentStore(); facilitator = stubFacilitator(chain, payments);
  const { SESSION_ENDPOINTS } = await import("../src/lib/session-rules");
  for (const name of Object.keys(PRICE) as (keyof typeof PRICE)[]) PRICE[name] = Number(SESSION_ENDPOINTS[name].lamports);
});

describe("attacks on the paid MCP endpoint", () => {
  const input = { signers: 2, otherAccounts: 1, instructions: 1, accountRefs: 2, dataBytes: 12 };
  it("holds: a voucher buys only its tool, input, key and price, once", async () => {
    const { session } = await client().open({ cap: 1_000_000 });
    const [slot, size] = [PRICE["edgenet/slot"], PRICE["txv2/size"]];
    const kem = bytesToBase64(generateKemKeypair().publicKey), other = bytesToBase64(generateKemKeypair().publicKey);
    const good = sign(session, 1, size, "txv2/size", input);
    for (const [why, name, args, voucher, kemKey] of [
      ["another tool", "edgenet_slot", {}, good, undefined], ["another input", "txv2_size", { ...input, signers: 3 }, good, undefined], ["another endpoint named", "txv2_size", input, sign(session, 1, slot, "edgenet/slot"), undefined],
      ["too little", "txv2_size", input, sign(session, 1, size - 1, "txv2/size", input), undefined], ["nothing", "txv2_size", input, sign(session, 1, 0, "txv2/size", input), undefined], ["two calls' price", "txv2_size", input, sign(session, 2, 2 * size, "txv2/size", input), undefined],
      ["a stranger's key", "txv2_size", input, sign(session, 1, size, "txv2/size", input, undefined, deriveMlDsa65Keypair(seed(99))), undefined], ["an added key", "txv2_size", input, good, kem], ["a swapped key", "txv2_size", input, sign(session, 1, size, "txv2/size", input, kem), other],
      ["a removed key", "txv2_size", input, sign(session, 1, size, "txv2/size", input, kem), undefined], ["another session", "txv2_size", input, sign({ ...session, id: "0".repeat(64) }, 1, size, "txv2/size", input), undefined],
    ] as const) expect(await call(name, args, { [META.voucher]: voucher, ...(kemKey && { [META.kem]: kemKey }) }), why).toMatchObject({ sold: false });
    for (const voucher of [null, 0, "", false, [], {}, { fields: null }, { ...good, signature: "" }, { fields: { ...good.fields, amount: size }, signature: good.signature }]) expect((await call("txv2_size", input, { [META.voucher]: voucher })).sold, JSON.stringify(voucher)?.slice(0, 40)).toBe(false);
    // Nothing above moved the ledger. Then ten at once, over both ways in, are charged once.
    const all = await Promise.all(Array.from({ length: 10 }, () => call("txv2_size", input, { [META.voucher]: good })));
    expect(all.filter((one) => one.session?.repeated === false)).toHaveLength(1);
    const rest = (await (await sessions.call(new Request("http://localhost/api/v1/sessions/call", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: "txv2/size", input, voucher: good }) }))).json()) as Json;
    expect(rest).toMatchObject({ repeated: true, session: { spent: String(size) } });
  });

  it("holds: names that come twice or as __proto__ sell nothing else", async () => {
    const { session } = await client().open({ cap: 1_000_000 });
    const good = sign(session, 1, PRICE["edgenet/slot"], "edgenet/slot");
    const meta = JSON.stringify({ [META.version]: MCP_VERSION, [META.capabilities]: {}, [META.voucher]: good });
    const send = (params: string) => call("txv2_size", undefined, {}, `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":${params}}`);
    expect((await send(`{"name":"edgenet_slot","name":"txv2_size","arguments":${JSON.stringify(input)},"_meta":${meta}}`)).sold).toBe(false);
    expect((await send(`{"name":"txv2_size","arguments":{"__proto__":${JSON.stringify(input)}},"_meta":${meta}}`)).sold).toBe(false);
    expect((await send(`{"name":"txv2_size","__proto__":{"arguments":{}},"_meta":{"__proto__":${meta}}}`)).sold).toBe(false);
  });
});
