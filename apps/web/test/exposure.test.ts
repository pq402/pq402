import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { base58Encode, isOnCurve } from "@pq402xyz/sdk";
import { ed25519 } from "../../../packages/sdk/node_modules/@noble/curves/ed25519.js";
import { checkExposure, mainnetRpc, parseAddress, signedBy, type Rpc, type Verdict } from "@/lib/exposure";
import { resetRateLimiters } from "@/lib/rate-limit";
import { cardLines, sharePost, shortAddress, verdictTitles } from "@/content/check";
import { reportMetadata } from "@/lib/metadata";
import { checkCard, keyArt } from "@/lib/check-card";
import { POST } from "@/app/api/v1/check/route";

const key = (n: number) => base58Encode(ed25519.getPublicKey(new Uint8Array(32).fill(n)));
const wallet = key(1), other = key(2);
const offCurve = (() => { for (let i = 0; ; i++) { const b = new Uint8Array(32).fill(7); b[0] = i; if (!isOnCurve(b)) return base58Encode(b); } })();
const SYSTEM = "11111111111111111111111111111111";
const tx = (...signers: string[]) => ({ transaction: { message: { header: { numRequiredSignatures: signers.length }, accountKeys: [...signers, wallet, SYSTEM] } } });
const rpc = (account: unknown, txs: unknown[]): Rpc => async (method, params) =>
  method === "getAccountInfo" ? { value: account } : method === "getSignaturesForAddress" ? txs.map((_, i) => ({ signature: String(i) })) : txs[Number(params[0])];
const funded = { lamports: 5, owner: SYSTEM, executable: false };

describe("wallet exposure", () => {
  it("is exposed even when the wallet has only received", async () => {
    const r = await checkExposure(wallet, rpc(funded, [tx(other)]));
    expect(r.verdict).toBe("exposed");
    expect(r.chain).toMatchObject({ lamports: 5, history: { signed: false, transactions: 1 } });
  });
  it("finds a signature behind transactions sent by others", async () => {
    const r = await checkExposure(wallet, rpc(funded, [...Array(400).fill(tx(other)), tx(wallet)]));
    expect(r.chain?.history?.signed).toBe(true);
  });
  it("does not claim a wallet never signed when only some transactions were read", async () => {
    const r = await checkExposure(wallet, rpc(funded, Array(40).fill(tx(other))));
    expect(r.chain?.history).toMatchObject({ signed: null, read: 5, transactions: 40 });
  });
  it("does not claim it when a transaction could not be read", async () => {
    expect((await checkExposure(wallet, rpc(funded, [tx(other), null]))).chain?.history?.signed).toBeNull();
  });
  it("tells unused, program-controlled and non-wallet addresses apart", async () => {
    expect((await checkExposure(wallet, rpc(null, []))).verdict).toBe("unused");
    expect((await checkExposure(wallet, rpc(null, [tx(wallet)]))).verdict).toBe("exposed");
    expect((await checkExposure(offCurve, rpc(null, []))).verdict).toBe("no_key");
    expect((await checkExposure(wallet, rpc({ ...funded, executable: true }, []))).verdict).toBe("not_wallet");
  });
  it("never guesses when Mainnet can't be read", async () => {
    const down: Rpc = async () => { throw new Error("429"); };
    expect(await checkExposure(wallet, down)).toMatchObject({ verdict: "unconfirmed", chain: null });
    expect((await checkExposure(offCurve, down)).verdict).toBe("no_key");
    // An empty account with unreadable history may still have been used, so it is not "unused".
    const noHistory: Rpc = async (m) => { if (m === "getAccountInfo") return { value: null }; throw new Error("429"); };
    expect((await checkExposure(wallet, noHistory)).verdict).toBe("unconfirmed");
    expect(await checkExposure(wallet, rpc(funded, []), false)).toMatchObject({ verdict: "exposed", chain: { lamports: 5, history: null } });
  });
  it("counts only required signers", () => {
    expect(signedBy(tx(other), wallet)).toBe(false);
    expect(signedBy(null, wallet)).toBe(false);
  });
  it("accepts only 32-byte addresses", () => {
    expect(parseAddress(` ${wallet} `)).toBe(wallet);
    for (const bad of ["", "hello", "0xabc", wallet.slice(0, 20), null, 5, "1".repeat(200)]) expect(parseAddress(bad)).toBeNull();
  });
});

describe("POST /api/v1/check", () => {
  beforeEach(resetRateLimiters);
  afterEach(() => vi.unstubAllGlobals());
  const post = (body: string) => POST(new Request("https://pq402.com/api/v1/check", { method: "POST", body, headers: { "x-forwarded-for": "203.0.113.9" } }));
  it("refuses bad input without calling Mainnet, and limits each visitor", async () => {
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    for (const bad of ["nope", "null", "{}", '{"address":"abc"}']) expect((await post(bad)).status).toBe(400);
    for (let i = 0; i < 16; i++) await post("{}");
    const blocked = await post("{}");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("sends only read methods and reuses a recent answer", async () => {
    const methods: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_: string, init: RequestInit) => {
      const { method } = JSON.parse(String(init.body)); methods.push(method);
      return Response.json({ result: method === "getAccountInfo" ? { value: funded } : method === "getSignaturesForAddress" ? [{ signature: "a" }] : tx(wallet) });
    }));
    const first = await (await post(JSON.stringify({ address: wallet }))).json();
    expect(first).toMatchObject({ verdict: "exposed", chain: { history: { signed: true } } });
    expect(await (await post(JSON.stringify({ address: wallet }))).json()).toEqual(first);
    expect(methods.sort()).toEqual(["getAccountInfo", "getSignaturesForAddress", "getTransaction"]);
  });
});

it("falls back to the public server when the dedicated one is busy", async () => {
  vi.stubEnv("PQ402_MAINNET_RPC_URL", "https://rpc.example/?api-key=secret");
  const urls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => { urls.push(url); return url.includes("rpc.example") ? new Response("busy", { status: 429 }) : Response.json({ result: 1 }); }));
  expect(await mainnetRpc("getAccountInfo", [])).toBe(1);
  expect(urls).toEqual(["https://rpc.example/?api-key=secret", "https://api.mainnet-beta.solana.com"]);
  vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 403 })));
  await expect(mainnetRpc("getAccountInfo", [])).rejects.not.toThrow(/secret/);
  vi.unstubAllEnvs(); vi.unstubAllGlobals();
});

it("a shared check carries the address in its link only, and says nothing about money", () => {
  for (const verdict of Object.keys(verdictTitles) as Verdict[]) {
    const url = new URL(sharePost(wallet, verdict));
    expect(url.origin + url.pathname).toBe("https://x.com/intent/tweet");
    expect([...url.searchParams.keys()]).toEqual(["text", "url"]);
    expect(url.searchParams.get("url")).toBe(`https://pq402.com/check?wallet=${wallet}`);
    const text = url.searchParams.get("text")!;
    expect(text).toContain("@pq402dev");
    expect(text).not.toMatch(/[1-9A-HJ-NP-Za-km-z]{32,}|\d+(\.\d+)? SOL|hacked|stolen|unsafe/i);
    expect(text.length + 24, verdict).toBeLessThanOrEqual(280);
  }
});

it("the card shows the verdict and a shortened address, never the whole one", () => {
  for (const verdict of Object.keys(verdictTitles) as Verdict[]) {
    const card = JSON.stringify(checkCard(wallet, verdict, "2026-12-25T08:00:00.000Z"));
    for (const words of [verdictTitles[verdict], ...cardLines[verdict], shortAddress(wallet), "pq402.com/check", "2026-12-25 08:00 UTC"]) expect(card).toContain(words);
    expect(card).not.toContain(wallet);
  }
  expect(new Set((Object.keys(verdictTitles) as Verdict[]).map(keyArt)).size).toBe(4); // The two without a key share one.
  expect(JSON.stringify(checkCard(wallet, "unconfirmed", null))).not.toContain("Checked");
});

it("a shared report has its own card and stays out of search engines", () => {
  const meta = reportMetadata(wallet), images = [{ url: `/api/og/check?wallet=${wallet}`, width: 1200, height: 630 }];
  expect(meta).toMatchObject({ robots: { index: false }, openGraph: { url: `/check?wallet=${wallet}`, images }, twitter: { card: "summary_large_image", images } });
  expect(`${String(meta.title)} ${meta.description}`).not.toMatch(/is exposed|Public key exposed/i);
});

it("the card route draws a PNG from what Mainnet says, and guesses nothing when it can't be read", async () => {
  const { GET } = await import("@/app/api/og/check/route");
  const get = (address: string) => GET(new Request(`https://pq402.com/api/og/check?wallet=${address}`));
  expect((await get("not-an-address")).status).toBe(400);
  vi.stubEnv("PQ402_MAINNET_RPC_URL", "");
  vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 503 })));
  const failed = await get(other);
  expect(failed.status).toBe(200);
  expect(failed.headers.get("cache-control")).toBe("no-store");
  await failed.arrayBuffer();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ result: { value: { lamports: 5, owner: "11111111111111111111111111111111", executable: false } } })));
  const drawn = await get(wallet);
  expect(drawn.headers.get("content-type")).toBe("image/png");
  expect(drawn.headers.get("cache-control")).toContain("public");
  const png = Buffer.from(await drawn.arrayBuffer());
  expect([png.toString("latin1", 1, 4), png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual(["PNG", 1200, 630]);
  vi.unstubAllEnvs(); vi.unstubAllGlobals();
});
