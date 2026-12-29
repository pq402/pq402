import { describe, expect, it } from "vitest";
import {
  AIRDROP_LAMPORTS_MAX,
  agentFromKeypair,
  attachSignature,
  base58Encode,
  buildDualSignedPaymentMessage,
  computeTransactionId,
  concatBytes,
  createFacilitator,
  createPaymentPayload,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  bytesToBase64,
  MAX_TX_V2_BYTES,
  NETWORK_EDGENET_PQ,
  NETWORK_LOCAL_SIM,
  serializeMessageV2,
  serializeTransactionV2,
  signTransactionV2Message,
  transactionIndexKey,
  unsignedTypedSignatures,
  type FacilitatorRequest,
  type PaymentRequirements,
} from "../src/index.js";
import { base58Decode } from "../src/base58.js";
import { u32Le, u64Le } from "../src/bytes.js";
import { LocalLedger } from "../src/cli/dev/ledger.js";
import { SYSTEM_PROGRAM } from "../src/constants.js";

const fill = (n: number) => new Uint8Array(32).fill(n);
const feePayerKeypair = deriveMlDsa44Keypair(fill(1));
const feePayer = agentFromKeypair(feePayerKeypair);
const agent = agentFromKeypair(deriveMlDsa44Keypair(fill(3)));
const name = { feePayer: base58Encode(feePayer.address), agent: base58Encode(agent.address), shop: base58Encode(fill(7)) };
const SLOT = 400;
const PREFLIGHT = -32002;

async function chain({ fund = 1_000_000 } = {}) {
  const clock = { ms: 1_000_000 };
  const ledger = new LocalLedger({ url: "http://localhost:4020/rpc", now: () => clock.ms });
  if (fund) {
    await ledger.requestAirdrop(name.feePayer, fund);
    await ledger.requestAirdrop(name.agent, fund);
  }
  const balances = () => Promise.all([name.feePayer, name.agent, name.shop].map((address) => ledger.getBalance(address)));
  return { ledger, clock, balances };
}

function payment(recentBlockhash: string, lamports = 1000n): Uint8Array {
  const { message } = buildDualSignedPaymentMessage({
    feePayer: feePayer.address,
    payer: agent.address,
    payTo: fill(7),
    lamports,
    recentBlockhash,
  });
  return signTransactionV2Message(message, [feePayer, agent]);
}

/** Accounts: 0 fee payer, 1 agent, 2 shop, 3 a read-only account, 4 System Program. */
function custom(recentBlockhash: string, transfers: Array<[from: number, to: number, lamports: bigint]>, extra = {}) {
  const message = serializeMessageV2({
    numRequiredSignatures: 2,
    numReadonlySignedAccounts: 0,
    numReadonlyUnsignedAccounts: 2,
    lifetimeSpecifier: base58Decode(recentBlockhash),
    addresses: [feePayer.address, agent.address, fill(7), fill(9), SYSTEM_PROGRAM],
    instructions: transfers.map(([from, to, lamports]) => ({
      programIndex: 4,
      accountIndexes: [from, to],
      data: concatBytes(u32Le(2), u64Le(lamports)),
    })),
    ...extra,
  });
  return signTransactionV2Message(message, [feePayer, agent]);
}

describe("the simulator's chain", () => {
  it("answers every method of EdgenetRpc", async () => {
    const { ledger, clock, balances } = await chain();
    expect(await ledger.getHealth()).toBe("ok");
    expect((await ledger.getVersion())["solana-core"]).toBe("local-sim");
    clock.ms += 10 * SLOT;
    expect(await ledger.getSlot()).toBe(10);
    // The clock started at 1,000 seconds, and ten slots take four.
    expect(await ledger.call("getBlockTime", [10])).toBe(1_004);
    const { blockhash, lastValidBlockHeight } = await ledger.getLatestBlockhash();
    expect(lastValidBlockHeight).toBe(160);

    const wire = payment(blockhash);
    const id = await ledger.sendTransaction(wire);
    expect(id).toBe(computeTransactionId(wire));
    expect((await ledger.confirm(id)).confirmationStatus).toBe("finalized");
    expect(await ledger.getSignatureStatus(transactionIndexKey(id))).toMatchObject({ slot: 10, err: null });
    expect(await ledger.getSignatureStatus("ab".repeat(32))).toBeNull();
    expect(await ledger.getTransaction(transactionIndexKey(id))).toMatchObject({
      version: 2,
      transaction: [bytesToBase64(wire), "base64"],
      meta: { err: null, fee: 10_000 },
    });
    expect(await balances()).toEqual([990_000n, 999_000n, 1000n]);
  });

  it("takes the fee from the fee payer and creates or destroys nothing else", async () => {
    const { ledger, balances } = await chain();
    const { blockhash } = await ledger.getLatestBlockhash();
    await ledger.sendTransaction(custom(blockhash, [[1, 2, 5n], [1, 0, 7n], [1, 1, 11n]]));
    expect(await balances()).toEqual([990_007n, 999_988n, 5n]);
  });

  it("applies all of a transaction or none of it", async () => {
    const { ledger, balances } = await chain();
    const { blockhash } = await ledger.getLatestBlockhash();
    const refusals: Array<[Uint8Array, RegExp]> = [
      [custom(blockhash, [[1, 2, 600_000n], [1, 2, 600_000n]]), /Insufficient funds: \w+ has 400000 lamports and needs 600000/],
      [custom(blockhash, [[0, 2, 990_001n]]), /Insufficient funds/],
      [custom(blockhash, [[1, 2, 5n], [2, 1, 5n]]), /must sign/],
      [custom(blockhash, [[1, 2, 5n], [1, 3, 5n]]), /read-only/],
      [custom(blockhash, [], { instructions: [{ programIndex: 4, accountIndexes: [1], data: u32Le(1) }] }), /only System transfers/],
    ];
    for (const [wire, reason] of refusals) {
      await expect(ledger.sendTransaction(wire)).rejects.toMatchObject({ code: PREFLIGHT, message: expect.stringMatching(reason) });
      expect(await ledger.getSignatureStatus(computeTransactionId(wire))).toBeNull();
    }
    expect(await balances()).toEqual([1_000_000n, 1_000_000n, 0n]);
  });

  it("refuses a transaction whose fee can't be paid", async () => {
    const { ledger } = await chain({ fund: 9_999 });
    const { blockhash } = await ledger.getLatestBlockhash();
    await expect(ledger.sendTransaction(payment(blockhash, 1n))).rejects.toMatchObject({ code: PREFLIGHT });
  });

  it("refuses config the simulator doesn't model", async () => {
    const { ledger } = await chain();
    const { blockhash } = await ledger.getLatestBlockhash();
    const wire = payment(blockhash);
    const message = wire.slice(0, wire.length - 2 * 3734);
    message[4] = 0x0f;
    const priority = signTransactionV2Message(concatBytes(message.slice(0, 170), new Uint8Array(8), message.slice(170)), [feePayer, agent]);
    await expect(ledger.sendTransaction(priority)).rejects.toThrow(/supports only/);
  });

  it("runs a transaction once, by any signature", async () => {
    const { ledger, balances } = await chain();
    const { blockhash } = await ledger.getLatestBlockhash();
    // Signing is randomized, so the bytes differ and the transaction ID doesn't.
    const sends = await Promise.allSettled([payment(blockhash), payment(blockhash)].map((wire) => ledger.sendTransaction(wire)));
    expect(sends.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
    expect((sends[1] as PromiseRejectedResult).reason).toMatchObject({
      code: PREFLIGHT,
      message: "Transaction simulation failed: This transaction has already been processed",
    });
    expect(await balances()).toEqual([990_000n, 999_000n, 1000n]);
  });

  it("expires a blockhash after 150 slots and never knew any other", async () => {
    const { ledger, clock } = await chain();
    const old = (await ledger.getLatestBlockhash()).blockhash;
    clock.ms += 150 * SLOT;
    await ledger.sendTransaction(payment(old, 1n));
    clock.ms += SLOT;
    const notFound = { code: PREFLIGHT, message: "Transaction simulation failed: Blockhash not found" };
    await expect(ledger.sendTransaction(payment(old, 2n))).rejects.toMatchObject(notFound);
    await expect(ledger.sendTransaction(payment(base58Encode(fill(5))))).rejects.toMatchObject(notFound);
  });

  it("gives out a new blockhash each time, and keeps a limited number", async () => {
    const { ledger } = await chain();
    const first = (await ledger.getLatestBlockhash()).blockhash;
    const second = (await ledger.getLatestBlockhash()).blockhash;
    for (let i = 0; i < 9_999; i += 1) await ledger.getLatestBlockhash();
    await expect(ledger.sendTransaction(payment(first))).rejects.toThrow("Blockhash not found");
    await ledger.sendTransaction(payment(second));
  });

  it("refuses bad signatures, Ed25519 signers, large and malformed transactions", async () => {
    const { ledger, balances } = await chain();
    const { blockhash } = await ledger.getLatestBlockhash();
    const good = payment(blockhash);
    const messageLength = good.length - 2 * 3734;
    const changed = (index: number) => Object.assign(good.slice(), { [index]: good[index]! ^ 1 });
    const unsigned = serializeTransactionV2(good.slice(0, messageLength), unsignedTypedSignatures([feePayer, agent]));
    const otherKey = concatBytes(good.slice(0, messageLength + 3734), good.slice(messageLength, messageLength + 3734));
    const ed25519 = concatBytes(good.slice(0, messageLength + 3734), new Uint8Array(65));
    const cases: Array<[Uint8Array, number]> = [
      [changed(good.length - 1), -32003],
      [changed(messageLength + 3733), -32003],
      [changed(messageLength + 1), -32003],
      [attachSignature(unsigned, 1, agent), -32003],
      [otherKey, -32003],
      [ed25519, -32003],
      [new Uint8Array(MAX_TX_V2_BYTES + 1).fill(0x82), -32602],
      [concatBytes(good, new Uint8Array(1)), -32602],
      [concatBytes(Uint8Array.of(0x81), good.slice(1)), -32602],
      [new Uint8Array(), -32602],
    ];
    for (const [index, [wire, code]] of cases.entries()) {
      await expect(ledger.sendTransaction(wire), `case ${index}`).rejects.toMatchObject({ code });
    }
    await expect(ledger.sendTransaction(ed25519)).rejects.toThrow("Signer 1 uses Ed25519");
    expect(await balances()).toEqual([1_000_000n, 1_000_000n, 0n]);
  });

  it("refuses bad parameters and unknown methods", async () => {
    const { ledger } = await chain();
    const bad: Array<[string, unknown[], number]> = [
      ["getBalance", ["nope"], -32602],
      ["getBalance", ["1".repeat(100_000)], -32602],
      ["requestAirdrop", [name.agent, 0], -32602],
      ["requestAirdrop", [name.agent, 1.5], -32602],
      ["requestAirdrop", [name.agent, AIRDROP_LAMPORTS_MAX + 1], -32602],
      ["sendTransaction", ["", {}], -32602],
      ["getSignatureStatuses", [], -32602],
      ["getSignatureStatuses", [["0OIl"]], -32602],
      ["getSupply", [], -32601],
    ];
    for (const [method, params, code] of bad) await expect(ledger.call(method, params)).rejects.toMatchObject({ code });
    const id = await ledger.sendTransaction(payment((await ledger.getLatestBlockhash()).blockhash));
    await expect(ledger.call("getTransaction", [id])).rejects.toMatchObject({ code: -32015 });
  });

  it("forgets old history, but nothing that could still be sent again", async () => {
    const { ledger, clock } = await chain();
    const id = await ledger.sendTransaction(payment((await ledger.getLatestBlockhash()).blockhash));
    const first = await ledger.requestAirdrop(name.shop, 1);
    for (let i = 0; i < 1_100; i += 1) await ledger.requestAirdrop(name.shop, 1);
    expect(await ledger.getSignatureStatus(first)).toBeNull();
    expect(await ledger.getSignatureStatus(id)).not.toBeNull();
    clock.ms += 151 * SLOT;
    await ledger.requestAirdrop(name.shop, 1);
    expect(await ledger.getSignatureStatus(id)).toBeNull();
  });
});

describe("simulated and Edgenet payments", () => {
  /** The same keys on both sides, so only the chain and the network name can tell them apart. */
  const keys = { mldsa44: { ...feePayer, keypair: feePayerKeypair }, mldsa65: deriveMlDsa65Keypair(fill(2)), ephemeral: false };
  type Network = typeof NETWORK_EDGENET_PQ | typeof NETWORK_LOCAL_SIM;

  async function side(network: Network) {
    const { ledger, balances } = await chain();
    const facilitator = createFacilitator({ keys, rpc: ledger, network, payTo: name.shop, autoAirdrop: false });
    const terms: PaymentRequirements = {
      scheme: "exact",
      network,
      amount: "1000",
      asset: "SOL",
      payTo: name.shop,
      maxTimeoutSeconds: 60,
      extra: {
        feePayer: name.feePayer,
        feePayerPublicKey: bytesToBase64(feePayer.publicKey),
        feePayerBump: feePayer.bump,
        recentBlockhash: (await ledger.getLatestBlockhash()).blockhash,
      },
    };
    const paymentPayload = await createPaymentPayload({
      required: { x402Version: 2, resource: { url: "http://localhost/x" }, accepts: [terms] },
      requirements: terms,
      keys: { agent },
    });
    const request: FacilitatorRequest = { x402Version: 2, paymentPayload, paymentRequirements: terms };
    return { facilitator, request, balances };
  }

  it.each<[Network, Network]>([
    [NETWORK_LOCAL_SIM, NETWORK_EDGENET_PQ],
    [NETWORK_EDGENET_PQ, NETWORK_LOCAL_SIM],
  ])("a %s payment is no use on %s", async (from, to) => {
    const { request } = await side(from);
    const target = await side(to);
    expect(await target.facilitator.settle(request)).toMatchObject({ success: false, errorReason: "unsupported_network" });

    const relabeled = structuredClone(request);
    relabeled.paymentRequirements.network = to;
    relabeled.paymentPayload.accepted.network = to;
    expect(await target.facilitator.settle(relabeled)).toMatchObject({ success: false, errorReason: "mode_mismatch" });

    // With every label changed, the signed blockhash still belongs to the other chain.
    (relabeled.paymentPayload.payload as { mode: string }).mode = to;
    expect(await target.facilitator.settle(relabeled)).toMatchObject({
      success: false,
      errorReason: "settlement_failed",
      errorMessage: "Transaction simulation failed: Blockhash not found",
    });
    expect(await target.balances()).toEqual([1_000_000n, 1_000_000n, 0n]);
    expect((await target.facilitator.settle(target.request)).success).toBe(true);
  });

  it("a simulated facilitator won't start on Edgenet's RPC server", () => {
    expect(() => createFacilitator({ keys, network: NETWORK_LOCAL_SIM })).toThrow(/rpc/);
  });
});
