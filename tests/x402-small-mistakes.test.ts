import { ed25519 } from "@noble/curves/ed25519.js";
import {
  AccountRole, address, appendTransactionMessageInstructions, blockhash, compileTransaction, createKeyPairSignerFromBytes, createTransactionMessage,
  getBase64EncodedWireTransaction, partiallySignTransaction, pipe, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import {
  base58Encode, base64ToBytes, createPaywall, decodeHeaderJson, encodeHeaderJson, HEADER_PAYMENT_RESPONSE, HEADER_PAYMENT_SIGNATURE, mainnetWalletFromSecretKey, RedisRestPaymentStore,
  type FacilitatorRequest, type PaymentRequirements,
} from "@pq402xyz/sdk";
import { createExactFacilitator, exactFetch, EXACT_USDC, NETWORK_SOLANA_MAINNET, standardExact, type ExactFacilitatorOptions } from "@pq402xyz/sdk/x402";
import { findAssociatedTokenPda } from "@solana-program/token";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SharedStore } from "./support/shared-store.js";
import { DroppedAnswer, startSvmChain, type SvmChain, type SvmWallet } from "./support/svm-chain.js";

/** Each test here notices a small mistake in the code of standard payments that no other test notices. */
const NETWORK = NETWORK_SOLANA_MAINNET;
const USDC = EXACT_USDC[NETWORK];
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const COMPUTE = "ComputeBudget111111111111111111111111111111";
const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const PRICE = 10_000n;
const { READONLY, WRITABLE, READONLY_SIGNER } = AccountRole;

interface Ix { program: string; accounts?: Array<[string, AccountRole]>; data: Uint8Array }

let chain: SvmChain;
let sponsor: SvmWallet;
let buyer: SvmWallet;
let seller: SvmWallet;
let thief: SvmWallet;
let store: SharedStore;

const le = (value: bigint, length: number) => Uint8Array.from({ length }, (_, i) => Number((value >> BigInt(8 * i)) & 255n));
const ata = async (owner: string) => (await findAssociatedTokenPda({ owner: address(owner), mint: address(USDC), tokenProgram: address(TOKEN) }))[0] as string;
const limit = (): Ix => ({ program: COMPUTE, data: Uint8Array.of(2, ...le(60_000n, 4)) });
const price = (): Ix => ({ program: COMPUTE, data: Uint8Array.of(3, ...le(1n, 8)) });
const memo = (value: string): Ix => ({ program: MEMO, data: new TextEncoder().encode(value) });
async function transfer({ owner = buyer.address, from }: { owner?: string; from?: string } = {}): Promise<Ix> {
  return { program: TOKEN, accounts: [[from ?? (await ata(owner)), WRITABLE], [USDC, READONLY], [await ata(seller.address), WRITABLE], [owner, READONLY_SIGNER]], data: Uint8Array.of(12, ...le(PRICE, 8), 6) };
}
const usual = async (note = "nonce"): Promise<Ix[]> => [limit(), price(), await transfer(), memo(note)];

async function build(instructions: Ix[], signers = [buyer]): Promise<string> {
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (tx) => setTransactionMessageFeePayer(address(sponsor.address), tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash(chain.svm.latestBlockhash()), lastValidBlockHeight: 1_000n }, tx),
    (tx) => appendTransactionMessageInstructions(
      instructions.map(({ program, accounts = [], data }) => ({ programAddress: address(program), accounts: accounts.map(([key, role]) => ({ address: address(key), role })), data })), tx),
  );
  const keys = await Promise.all(signers.map(async (wallet) => (await createKeyPairSignerFromBytes(wallet.secretKey)).keyPair));
  return getBase64EncodedWireTransaction(await partiallySignTransaction(keys, compileTransaction(message)));
}

const terms = (change: Partial<PaymentRequirements> = {}, extra: Record<string, unknown> = {}): PaymentRequirements => ({
  scheme: "exact", network: NETWORK, amount: String(PRICE), asset: USDC, payTo: seller.address, maxTimeoutSeconds: 60, ...change, extra: { feePayer: sponsor.address, ...extra },
});
const request = (transaction: string, required = terms()): FacilitatorRequest => ({
  x402Version: 2,
  paymentPayload: { x402Version: 2, resource: { url: "https://shop.example/a" }, accepted: required, payload: { transaction } as never },
  paymentRequirements: required,
});
const facilitator = (options: Partial<ExactFacilitatorOptions> = {}) =>
  createExactFacilitator({ network: NETWORK, feePayer: sponsor.secretKey, rpcUrl: chain.url, store, assets: { [USDC]: 1n }, feeBudget: { lamports: 1_000_000_000n }, confirmTimeoutMs: 300, ...options });

beforeEach(async () => {
  chain = await startSvmChain({ genesisHash: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" });
  [sponsor, buyer, seller, thief] = [1, 2, 3, 4].map((seed) => chain.createWallet(seed)) as [SvmWallet, SvmWallet, SvmWallet, SvmWallet];
  chain.airdrop(sponsor.address, 1_000_000_000n);
  chain.createMint({ address: USDC, decimals: 6 });
  for (const [wallet, amount] of [[buyer, 1_000_000n], [seller, 0n]] as const) await chain.createTokenAccount(wallet.address, USDC, amount);
  store = new SharedStore();
});
afterEach(() => chain.close());

const blindly = () => chain.onCall("getSignatureStatuses", () => ({ context: { slot: 1 }, value: [null] }));
const spent = async () => (await store.readRecord(store.keys().find((id) => id.startsWith("exact-fees:"))!))!.split(" ")[0];
const sends = () => chain.calls.filter(({ method }) => method === "sendTransaction").length;
async function later<T>(ms: number, run: () => Promise<T>): Promise<T> {
  const now = Date.now;
  Date.now = () => now() + ms;
  try {
    return await run();
  } finally {
    Date.now = now;
  }
}

describe("the facilitator", () => {
  it("keeps the money set aside for a payment for as long as it can still land", async () => {
    await chain.createTokenAccount(buyer.address, USDC, PRICE);
    chain.onCall("sendTransaction", () => "accepted");
    expect(await facilitator().settle(request(await build(await usual("first"))))).toMatchObject({ errorReason: "settlement_pending" });
    const second = request(await build(await usual("second")));
    expect(await later(120_000, () => facilitator().settle(second))).toMatchObject({ errorReason: "other_payments_open", transaction: "" });
    expect(sends()).toBe(1);
  });

  it("remembers a refusal for longer than a blockhash can last", async () => {
    await chain.createTokenAccount(buyer.address, USDC, 0n);
    const asked = request(await build(await usual()));
    const reason = "invalid_exact_svm_transaction_simulation_failed";
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: reason });
    await chain.createTokenAccount(buyer.address, USDC, PRICE);
    expect(await later(180_000, () => facilitator().settle(asked))).toMatchObject({ errorReason: reason });
    expect(sends()).toBe(0);
  });

  it("doesn't call a payment valid for other terms once it was sent", async () => {
    blindly();
    const wire = await build(await usual());
    expect(await facilitator().settle(request(wire))).toMatchObject({ errorReason: "settlement_pending" });
    expect(await facilitator().verify(request(wire, terms({ amount: String(PRICE + 1n) })))).toMatchObject({ isValid: false, invalidReason: "duplicate_settlement" });
  });

  it("doesn't repeat a success for other terms, even to the attempt that got it", async () => {
    const wire = await build(await usual());
    const { transaction } = await facilitator().settle({ ...request(wire), attempt: "mine" });
    expect(await facilitator().settle({ ...request(wire, terms({ amount: String(PRICE + 1n) })), attempt: "mine" })).toMatchObject({ success: false, errorReason: "duplicate_settlement", transaction });
  });

  it("gives nothing back if it can't tell whether the pending record was written", async () => {
    const released: unknown[] = [];
    const { readRecord, replaceRecord } = store;
    store.replaceRecord = async (id, from, to, ttl) => {
      const done = await replaceRecord(id, from, to, ttl);
      if (!to?.includes('"pending"')) return done;
      store.readRecord = async (key) => { if (key === id) throw new Error("offline"); return readRecord(key); };
      throw new Error("timed out");
    };
    const asked = request(await build(await usual()));
    const options: Partial<ExactFacilitatorOptions> = { reserve: async () => true, release: async (payment) => released.push(payment) };
    expect(await facilitator(options).settle(asked)).toMatchObject({ errorReason: "payment_store_unavailable" });
    // The record is there, so the next request sends the payment, and it has to be paid for.
    Object.assign(store, { readRecord, replaceRecord });
    expect(await later(62_000, () => facilitator(options).settle(asked))).toMatchObject({ success: true });
    expect([await spent(), released]).toEqual(["10001", []]);
  });

  it("never says that a payment is refused if that can't be recorded", async () => {
    const { replaceRecord } = store;
    store.replaceRecord = async (id, from, to, ttl) => { if (to?.includes('"refused"')) throw new Error("offline"); return replaceRecord(id, from, to, ttl); };
    const dust = facilitator({ assets: { [USDC]: PRICE + 1n } });
    const asked = request(await build(await usual()));
    expect(await dust.settle(asked)).toMatchObject({ errorReason: "payment_store_unavailable" });
    expect(await dust.verify(asked)).toMatchObject({ isValid: false, invalidReason: "payment_store_unavailable" });
  });

  it("doesn't call a payment valid while its record can't be read", async () => {
    store.readRecord = async () => { throw new Error("offline"); };
    expect(await facilitator().verify(request(await build(await usual())))).toMatchObject({ isValid: false, invalidReason: "payment_store_unavailable" });
  });

  it("doesn't send a payment that another one was preferred to, if its slow server comes back", async () => {
    await chain.createTokenAccount(buyer.address, USDC, PRICE);
    let goOn!: () => void;
    const gate = new Promise<void>((resolve) => (goOn = resolve));
    let isFirst = true;
    chain.onCall("simulateTransaction", async ({ run }) => {
      const answer = await run();
      if (isFirst) { isFirst = false; await gate; }
      return answer;
    });
    const slow = facilitator().settle(request(await build(await usual("slow"))));
    await vi.waitFor(() => expect(isFirst).toBe(false), 5_000);
    const second = request(await build(await usual("second")));
    expect(await later(21_000, () => facilitator().settle(second))).toMatchObject({ success: true });
    goOn();
    expect(await slow).toMatchObject({ success: false, transaction: "" });
    expect(sends()).toBe(1);
  });

  it("lets nobody but the buyer hold up the buyer's payments", async () => {
    await chain.createTokenAccount(buyer.address, USDC, PRICE);
    let goOn!: () => void;
    const gate = new Promise<void>((resolve) => (goOn = resolve));
    let isFirst = true;
    chain.onCall("simulateTransaction", async ({ run }) => {
      if (!isFirst) return run();
      isFirst = false;
      await gate;
      return run();
    });
    // Whether the buyer lets the other wallet spend from the account shows only in the simulation.
    const other = facilitator().settle(request(await build([limit(), price(), await transfer({ from: await ata(buyer.address), owner: thief.address })], [thief])));
    await vi.waitFor(() => expect(isFirst).toBe(false), 5_000);
    const mine = await facilitator().settle(request(await build(await usual())));
    goOn();
    await other;
    expect(mine).toMatchObject({ success: true });
  });

  it("holds at most 100 open payments of one account", async () => {
    const claimed = JSON.stringify({ state: "claimed", at: Date.now(), by: "other" });
    const open = Array.from({ length: 100 }, (_, i) => ({ id: `exact:${i}`, by: "other", amount: "1", until: Date.now() + 100_000 }));
    for (const { id } of open.slice(0, 10)) await store.replaceRecord(id, null, claimed, 100);
    const key = `exact-open:${NETWORK}:${await ata(buyer.address)}:${buyer.address}`;
    await store.replaceRecord(key, null, JSON.stringify(open), 100);
    expect(await facilitator().settle(request(await build(await usual())))).toMatchObject({ errorReason: "other_payments_open", transaction: "" });
    await store.replaceRecord(key, JSON.stringify(open), JSON.stringify(open.slice(1)), 100);
    expect(await facilitator().settle(request(await build(await usual())))).toMatchObject({ success: true });
  });

  it("doesn't count a payment that is only processed, because a fork can still drop it", async () => {
    chain.onCall("getSignatureStatuses", async ({ run }) => {
      const answer = (await run()) as { value: Array<{ confirmationStatus: string } | null> };
      if (answer.value[0]) answer.value[0].confirmationStatus = "processed";
      return answer;
    });
    expect(await facilitator().settle(request(await build(await usual())))).toMatchObject({ success: false, errorReason: "settlement_pending" });
  });

  it("asks for the whole history when it looks for a payment", async () => {
    await facilitator().settle(request(await build(await usual())));
    const asked = chain.calls.filter(({ method }) => method === "getSignatureStatuses");
    expect(asked.length).toBeGreaterThan(0);
    // Without it, a node only knows the last few minutes, and "not found" would say that an older payment never landed.
    for (const { params } of asked) expect(params[1]).toEqual({ searchTransactionHistory: true });
  });

  it("doesn't give a payment up before the end of its blockhash is final", async () => {
    chain.onCall("sendTransaction", () => "accepted");
    const asked = request(await build(await usual()));
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "settlement_pending" });
    chain.onCall("getSignatureStatuses", () => ({ context: { slot: 9_000 }, value: [null] }));
    chain.onCall("getEpochInfo", ({ params }) => ((params[0] as { commitment: string }).commitment === "finalized" ? { absoluteSlot: 1, blockHeight: 1 } : { absoluteSlot: 5_000, blockHeight: 5_000 }));
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "settlement_pending" });
  });

  it.each([
    ["the chain doesn't answer", () => chain.onCall("getSignatureStatuses", () => { throw new DroppedAnswer(); }), "BlockhashNotFound", "solana_unavailable"],
    ["only the simulation knows it", () => blindly(), "AlreadyProcessed", "duplicate_settlement"],
  ] as const)("never refuses a payment without a record that may have landed: %s", async (_name, prepare, err, reason) => {
    const asked = request(await build(await usual()));
    expect(await facilitator().settle(asked)).toMatchObject({ success: true });
    store = new SharedStore();
    prepare();
    chain.onCall("simulateTransaction", () => ({ context: { slot: 1 }, value: { err } }));
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: reason, transaction: "" });
    expect((await facilitator().verify(asked)).invalidReason).toBe(reason);
  });

  it("refuses a transfer from someone else's wallet, an account named twice, and an unknown way to move the token", async () => {
    await chain.createTokenAccount(thief.address, USDC, PRICE);
    const theirs = await transfer({ owner: thief.address });
    theirs.accounts![3] = [thief.address, READONLY];
    expect(await facilitator().settle(request(await build([limit(), price(), theirs, { ...memo("x"), accounts: [[buyer.address, READONLY_SIGNER]] }])))).toMatchObject({ errorReason: "invalid_exact_svm_payload_no_transfer_instruction", transaction: "" });
    const wire = Buffer.from(await build(await usual()), "base64");
    // After two signatures, the version, the header and the number of accounts.
    const keys = 1 + 128 + 1 + 3 + 1;
    wire.copy(wire, keys + 3 * 32, keys + 2 * 32, keys + 3 * 32);
    expect(await facilitator().settle(request(wire.toString("base64")))).toMatchObject({ errorReason: "invalid_exact_svm_payload_transaction_could_not_be_decoded", transaction: "" });
    expect(await facilitator().settle(request(await build(await usual()), terms({}, { assetTransferMethod: "permit" })))).toMatchObject({ errorReason: "invalid_payment_requirements", transaction: "" });
  });
});

describe("the buyer's client", () => {
  const shop: typeof fetch = async (input, init) => createPaywall({ networks: [], exact: standardExact({ network: NETWORK, amount: PRICE, payTo: seller.address, facilitator: facilitator() }) })(new Request(input, init), () => new Response("ok"));
  const pay = (target = shop) => exactFetch("https://shop.example/a", undefined, { wallet: mainnetWalletFromSecretKey(buyer.secretKey), network: NETWORK, rpc: chain.url, maxAmount: PRICE, fetch: (input, init) => (String(input).startsWith(chain.url) ? fetch(input, init) : target(input, init)) });

  it("counts a payment only if its own RPC server shows it as confirmed, successful and the same", async () => {
    const elsewhere = decodeHeaderJson<{ payload: { transaction: string } }>((await pay()).payment!.header).payload.transaction;
    // The right ID from the fee payer, for a payment that nobody sent.
    const signing: typeof fetch = async (input, init) => {
      if (!new Request(input, init).headers.has(HEADER_PAYMENT_SIGNATURE)) return shop(input, init);
      const { payload } = decodeHeaderJson<{ payload: { transaction: string } }>(new Request(input, init).headers.get(HEADER_PAYMENT_SIGNATURE)!);
      const transaction = base58Encode(ed25519.sign(base64ToBytes(payload.transaction).slice(129), sponsor.secretKey.slice(0, 32)));
      return new Response("ok", { headers: { [HEADER_PAYMENT_RESPONSE]: encodeHeaderJson({ success: true, transaction, network: NETWORK }) } });
    };
    expect(await pay(signing)).toMatchObject({ paid: "unknown", transaction: expect.stringMatching(/^.{80,}$/) });
    chain.onCall("getTransaction", () => ({ transaction: [elsewhere, "base64"], meta: { err: null } }));
    expect((await pay(signing)).paid).toBe("unknown");
    chain.onCall("getTransaction", async ({ run }) => ({ ...((await run()) as object), meta: { err: { InstructionError: [2, { Custom: 1 }] } } }));
    expect((await pay()).paid).toBe("unknown");
    chain.onCall("getTransaction", null);
    expect((await pay()).paid).toBe("yes");
    for (const { params } of chain.calls.filter(({ method }) => method === "getTransaction")) expect(params[1]).toMatchObject({ commitment: "confirmed" });
  }, 15_000);
});

describe("the paywall", () => {
  it("doesn't take the word of a facilitator without records that a transaction failed", async () => {
    const remote: typeof fetch = async (input) =>
      Response.json(String(input).endsWith("supported")
        ? { kinds: [{ x402Version: 2, scheme: "exact", network: NETWORK, extra: { feePayer: sponsor.address } }] }
        : { success: false, errorReason: "invalid_exact_svm_transaction_failed", transaction: "5".repeat(87), network: NETWORK });
    const shop = createPaywall({ networks: [], exact: standardExact({ network: NETWORK, amount: PRICE, payTo: seller.address, facilitatorUrl: "https://facilitator.example", fetch: remote }) });
    const payment = encodeHeaderJson({ x402Version: 2, accepted: terms(), payload: { transaction: await build(await usual()) } });
    const answer = await shop(new Request("https://shop.example/a", { headers: { [HEADER_PAYMENT_SIGNATURE]: payment } }), () => new Response("ok"));
    expect([answer.status, answer.headers.has("payment-required")]).toEqual([502, false]);
  });
});

describe("the Redis store", () => {
  it("replaces a record over Redis REST only while it is the one that was read, and gives it a lifetime", async () => {
    const commands: string[][] = [];
    const store = new RedisRestPaymentStore({
      url: "https://redis.test",
      token: "test",
      fetch: async (_url, init) => {
        commands.push(JSON.parse(String(init?.body)) as string[]);
        return Response.json({ result: commands.length === 1 ? 1 : 0 });
      },
    });
    expect([await store.replaceRecord("id", null, "new", 60), await store.replaceRecord("id", "old", null, 60)]).toEqual([true, false]);
    // No test here runs Lua, so a change of this script has to be tried on a real Redis first: two servers rely on it not to send one payment twice.
    const script = `
if (redis.call('GET', KEYS[1]) or '') ~= ARGV[1] then return 0 end
if ARGV[2] == '' then redis.call('DEL', KEYS[1]) else redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3]) end
return 1`;
    expect(commands).toEqual([["EVAL", script, "1", "pq402:payment:record:id", "", "new", "60"], ["EVAL", script, "1", "pq402:payment:record:id", "old", "", "60"]]);
  });
});
