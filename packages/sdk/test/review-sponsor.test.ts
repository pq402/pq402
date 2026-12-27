import { beforeEach, describe, expect, it } from "vitest";
import { agentFromKeypair, base58Encode, createFacilitator, deriveMlDsa44Keypair, deriveMlDsa65Keypair, mainnetWalletFromSecretKey, MainnetRpc, MemoryPaymentStore, type FacilitatorOptions } from "../src/index.js";
import { FakeRpc } from "./fake-rpc.js";

const fill = (n: number) => new Uint8Array(32).fill(n);
const [wallet, other] = [21, 22].map((n) => mainnetWalletFromSecretKey(fill(n)).address) as [string, string];
const [mint, otherMint] = [base58Encode(fill(77)), base58Encode(fill(78))];
const keypair = deriveMlDsa44Keypair(fill(1));
const account = (amount: string, over: object = {}) => ({ account: { data: { parsed: { info: { mint, owner: wallet, state: "initialized", tokenAmount: { amount }, ...over } } } } });

let genesis: string;
let answer: () => unknown;
let calls: Array<{ method: string; params: unknown[] }>;
beforeEach(() => {
  genesis = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
  answer = () => ({ value: [] });
  calls = [];
});
const mainnetRpc = () =>
  new MainnetRpc({
    url: "https://mainnet.test",
    fetch: async (_url, init) => {
      const call = JSON.parse(String(init!.body)) as (typeof calls)[0];
      calls.push(call);
      return Response.json({ jsonrpc: "2.0", id: 1, result: call.method === "getGenesisHash" ? genesis : answer() });
    },
  });
const facilitator = (options: Partial<FacilitatorOptions> = {}) =>
  createFacilitator({
    keys: { mldsa44: { ...agentFromKeypair(keypair), keypair }, mldsa65: deriveMlDsa65Keypair(fill(2)), ephemeral: false },
    rpc: new FakeRpc(), store: new MemoryPaymentStore(), autoAirdrop: false, ...options,
  });
const sponsor = { mint, minBalance: 100n };
const eligible = (accounts: unknown[], who = wallet) => {
  answer = () => ({ value: accounts });
  return facilitator({ mainnetRpc: mainnetRpc(), reviewSponsor: sponsor }).sponsorsReview(who);
};

describe("the optional review sponsor", () => {
  it("is off by default, and asks nobody", async () => {
    answer = () => ({ value: [account("1000")] });
    expect(await facilitator({ mainnetRpc: mainnetRpc() }).sponsorsReview(wallet)).toBe(false);
    expect(calls).toEqual([]);
  });

  it.each<[string, unknown[], boolean]>([
    ["no account", [], false],
    ["less than the minimum", [account("99")], false],
    ["exactly the minimum", [account("100")], true],
    ["enough over several accounts", [account("60"), account("40")], true],
    ["too little over several accounts", [account("60"), account("39")], false],
    ["more than a number can hold", [account("18446744073709551615")], true],
    ["another mint", [account("1000", { mint: otherMint })], false],
    ["another owner", [account("1000", { owner: other })], false],
    ["a frozen account", [account("1000", { state: "frozen" })], false],
    ["an amount that isn't a whole number", [account("1e9")], false],
    ["an account in another shape", [{}], false],
  ])("decides for a wallet with %s", async (_name, accounts, expected) => {
    expect(await eligible(accounts)).toBe(expected);
    expect(calls.at(-1)).toMatchObject({ method: "getTokenAccountsByOwner", params: [wallet, { mint }, { commitment: "finalized" }] });
  });

  it("says no if the balance can't be read, on another network, and for what isn't a wallet", async () => {
    answer = () => { throw new TypeError("fetch failed"); };
    const down = facilitator({ mainnetRpc: mainnetRpc(), reviewSponsor: sponsor });
    expect(await down.sponsorsReview(wallet)).toBe(false);
    genesis = "devnet";
    expect(await eligible([account("1000")])).toBe(false);
    calls = [];
    expect(await eligible([account("1000")], "not a wallet")).toBe(false);
    expect(calls).toEqual([]);
  });

  it("changes nothing in what the facilitator reports", async () => {
    const [without, with_] = [facilitator({ mainnetRpc: mainnetRpc() }), facilitator({ mainnetRpc: mainnetRpc(), reviewSponsor: sponsor })];
    expect(with_.getSupported()).toEqual(without.getSupported());
    const status = await with_.getStatus();
    expect(Object.keys(status)).toEqual(Object.keys(await without.getStatus()));
    expect(JSON.stringify(status)).not.toContain(mint);
  });

  it("refuses settings that could never work", () => {
    const rpc = mainnetRpc();
    expect(() => facilitator({ reviewSponsor: sponsor })).toThrow("needs mainnetRpc");
    for (const bad of ["", "x", mint.slice(8), `${mint}1`]) expect(() => facilitator({ mainnetRpc: rpc, reviewSponsor: { ...sponsor, mint: bad } }), bad).toThrow("reviewSponsor.mint");
    for (const minBalance of [0n, -1n, 1n << 64n, 100 as never]) expect(() => facilitator({ mainnetRpc: rpc, reviewSponsor: { mint, minBalance } })).toThrow("reviewSponsor.minBalance");
  });
});
