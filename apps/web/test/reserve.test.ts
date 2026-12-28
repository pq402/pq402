import { afterEach, describe, expect, it, vi } from "vitest";
import { base58Encode } from "@pq402xyz/sdk";
import { tokenConfig, walletConfig } from "@/config/token";
import { advance, classify, emptyState, type ParsedTx } from "@/lib/reserve";
import { units } from "@/components/tools/use-live";
import type { Rpc } from "@/lib/exposure";

const R = "reserve", M = "mint", WSOL = "So11111111111111111111111111111111111111112", SOL = 1_000_000_000;
type Options = { sol?: number; tokens?: [number, number]; wsol?: [number, number]; burn?: { mint?: string; authority?: string; amount: string; inner?: boolean; checked?: boolean }; payer?: string };
function tx({ sol = 0, tokens, wsol, burn, payer = R }: Options): ParsedTx {
  const keys = payer === R ? [R, "x"] : [payer, R], at = keys.indexOf(R);
  const pre = [10 * SOL, 10 * SOL], post = [...pre]; post[at]! += sol - (at === 0 ? 5000 : 0);
  const bal = (i: 0 | 1) => [...(tokens ? [{ mint: M, owner: R, uiTokenAmount: { amount: String(tokens[i]) } }] : []), ...(wsol ? [{ mint: WSOL, owner: R, uiTokenAmount: { amount: String(wsol[i]) } }] : []), { mint: M, owner: "someone", uiTokenAmount: { amount: i ? "0" : "999" } }];
  const ins = burn ? [{ parsed: { type: burn.checked ? "burnChecked" : "burn", info: { mint: burn.mint ?? M, authority: burn.authority ?? R, ...(burn.checked ? { tokenAmount: { amount: burn.amount } } : { amount: burn.amount }) } } }] : [];
  return { meta: { fee: 5000, preBalances: pre, postBalances: post, preTokenBalances: bal(0), postTokenBalances: bal(1), innerInstructions: burn?.inner ? [{ instructions: ins }] : [] }, transaction: { message: { accountKeys: keys.map((pubkey) => ({ pubkey })), instructions: burn?.inner ? [] : ins } } };
}
const kinds = (o: Options) => classify(tx(o), R, M);

describe("reserve activity", () => {
  it("reads deposits, purchases and burns", () => {
    expect(kinds({ sol: 2 * SOL, payer: "fan" })).toEqual([{ kind: "sol_received", lamports: String(2 * SOL) }]);
    expect(kinds({ sol: -SOL, tokens: [0, 500] })).toEqual([{ kind: "bought", tokens: "500", lamports: String(SOL) }]);
    expect(kinds({ wsol: [SOL, 0], tokens: [0, 500] })).toEqual([{ kind: "bought", tokens: "500", lamports: String(SOL) }]);
    expect(kinds({ tokens: [500, 200], burn: { amount: "300" } })).toEqual([{ kind: "burned", tokens: "300" }]);
    expect(kinds({ tokens: [500, 200], burn: { amount: "300", inner: true, checked: true } })).toEqual([{ kind: "burned", tokens: "300" }]);
    expect(kinds({ sol: -SOL, tokens: [0, 0], burn: { amount: "500" } }).map((e) => e.kind)).toEqual(["bought", "burned"]);
  });
  it("does not count gifts as purchases, or other people's or tokens' burns", () => {
    expect(kinds({ tokens: [0, 500], payer: "fan" }).map((e) => e.kind)).toEqual(["tokens_received"]);
    // Opening a token account costs a little SOL. That is not a purchase.
    expect(kinds({ sol: -2_039_280, tokens: [0, 500] }).map((e) => e.kind)).toEqual(["tokens_received"]);
    expect(kinds({ burn: { amount: "300", authority: "fan" } })).toEqual([]);
    expect(kinds({ burn: { amount: "300", mint: "fake" } })).toEqual([]);
  });
  it("shows sales and withdrawals, and never as income", () => {
    expect(kinds({ sol: SOL, tokens: [500, 0] })).toEqual([{ kind: "tokens_sent", tokens: "500", lamports: String(SOL - 5000) }]);
    expect(kinds({ sol: -SOL })).toEqual([{ kind: "sol_sent", lamports: String(SOL) }]);
    expect(kinds({ sol: -SOL, tokens: [500, 0] }).map((e) => e.kind)).toEqual(["tokens_sent", "sol_sent"]);
    expect(kinds({ wsol: [0, SOL], sol: -SOL })).toEqual([]);
  });
});

describe("reserve totals", () => {
  const history = Array.from({ length: 70 }, (_, i) => ({ signature: `s${i}`, slot: 100 + Math.floor(i / 2), err: i === 5 ? {} : null, blockTime: 1 }));
  const rpc = (upTo: number, broken?: string): Rpc => async (method, params) => {
    if (method === "getSignaturesForAddress") return history.slice(0, upTo).reverse();
    if (params[0] === broken) throw new Error("429");
    return tx({ sol: SOL, payer: "fan" });
  };
  it("catches up in steps and counts each transaction once", async () => {
    let state = emptyState(); const complete: boolean[] = [];
    for (let i = 0; i < 4; i++) { const r = await advance(state, R, M, rpc(70)); state = r.state; complete.push(r.complete); }
    expect(complete).toEqual([false, false, true, true]);
    expect(state.received).toBe(String(69 * SOL));
    expect(state.processed).toBe(70);
    expect(state.events).toHaveLength(25);
  });
  it("picks up a second transaction in a slot it already read", async () => {
    let { state } = await advance(emptyState(), R, M, rpc(3));
    ({ state } = await advance(state, R, M, rpc(4)));
    expect(state.received).toBe(String(4 * SOL));
  });
  it("stops at one it can't read, and resumes there", async () => {
    const first = await advance(emptyState(), R, M, rpc(20, "s7"));
    expect(first.complete).toBe(false);
    expect(first.state.processed).toBe(7);
    const second = await advance(first.state, R, M, rpc(20));
    expect(second.complete).toBe(true);
    expect(second.state.received).toBe(String(19 * SOL));
  });
  it("is not confused by a server that is behind", async () => {
    const { state } = await advance(emptyState(), R, M, rpc(20));
    expect((await advance(state, R, M, rpc(10))).state.received).toBe(state.received);
  });
  it("gives no totals when history can't be read", async () => {
    await expect(advance(emptyState(), R, M, async () => { throw new Error("down"); })).rejects.toThrow();
  });
});

describe("before launch", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });
  it("returns no figures and never contacts Mainnet", async () => {
    vi.resetModules();
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    const { getBuybacks, getTreasury } = await import("@/lib/transparency");
    expect(await getTreasury()).toEqual({ status: "not_set" });
    expect(await getBuybacks()).toEqual({ status: "not_set" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("needs both the reserve and the token, and ignores malformed wallets", async () => {
    const a = base58Encode(new Uint8Array(32).fill(3));
    expect(walletConfig({ NEXT_PUBLIC_PQ402_TREASURY_ADDRESS: ` ${a} `, NEXT_PUBLIC_PQ402_RESERVE_ADDRESS: "soon" })).toEqual({ treasury: a, reserve: null });
    expect(tokenConfig({ NEXT_PUBLIC_PQ402_TREASURY_ADDRESS: a }).address).toBeNull();
    vi.resetModules(); vi.stubEnv("NEXT_PUBLIC_PQ402_RESERVE_ADDRESS", a);
    const { getBuybacks } = await import("@/lib/transparency");
    expect(await getBuybacks()).toEqual({ status: "not_set" });
  });
});

it("formats amounts exactly", () => {
  expect(units("1234567890123456789", 9, 4)).toBe("1,234,567,890.1234");
  expect(units("0", 6, 2)).toBe("0");
  expect(units("1", 9, 4)).toBe("<0.0001");
  expect(units("5000000", 6, 2)).toBe("5");
});
