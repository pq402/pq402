import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  address,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getTransactionDecoder,
  partiallySignTransactionMessageWithSigners,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Blockhash,
} from "@solana/kit";
import { fetchMint, findAssociatedTokenPda, getTransferCheckedInstruction } from "@solana-program/token";
import { ChainRpcError, DroppedAnswer, startSvmChain, TOKEN_2022_PROGRAM_ADDRESS, type SvmChain, type SvmWallet } from "./support/svm-chain.js";

const GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

let chain: SvmChain;
let sponsor: SvmWallet;
let buyer: SvmWallet;
let seller: SvmWallet;

beforeEach(async () => {
  chain = await startSvmChain({ genesisHash: GENESIS });
  [sponsor, buyer, seller] = [chain.createWallet(1), chain.createWallet(2), chain.createWallet(3)];
  chain.airdrop(sponsor.address, 1_000_000_000n);
  chain.createMint({ address: USDC, decimals: 6 });
  await chain.createTokenAccount(buyer.address, USDC, 5_000_000n);
  await chain.createTokenAccount(seller.address, USDC, 0n);
});
afterEach(() => chain.close());

/** What a node answers has another shape for each method. */
type Json = ReturnType<typeof JSON.parse>;

interface RpcAnswer {
  result?: Json;
  error?: { code: number; message: string; data?: Json };
}

async function call(method: string, ...params: unknown[]): Promise<RpcAnswer> {
  const response = await fetch(chain.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  return (await response.json()) as RpcAnswer;
}

/** A transfer whose fee the sponsor pays. Without `sponsored`, the sponsor's signature is left empty. */
async function transfer({ amount = 1_000_000n, sponsored = true, blockhash = chain.svm.latestBlockhash() as string, tokenProgram = TOKEN_PROGRAM, mint = USDC } = {}): Promise<string> {
  const [feePayer, from] = await Promise.all([createKeyPairSignerFromBytes(sponsor.secretKey), createKeyPairSignerFromBytes(buyer.secretKey)]);
  const account = async (owner: string) => (await findAssociatedTokenPda({ owner: address(owner), mint: address(mint), tokenProgram: address(tokenProgram) }))[0];
  const instruction = getTransferCheckedInstruction(
    { source: await account(buyer.address), mint: address(mint), destination: await account(seller.address), authority: from, amount, decimals: 6 },
    { programAddress: address(tokenProgram) },
  );
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (tx) => setTransactionMessageFeePayer(feePayer.address, tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash as Blockhash, lastValidBlockHeight: 10_000n }, tx),
    (tx) => appendTransactionMessageInstructions([instruction], tx),
  );
  const partial = await partiallySignTransactionMessageWithSigners(message);
  if (!sponsored) return getBase64EncodedWireTransaction(partial);
  const [signed] = await feePayer.signTransactions([partial as never]);
  return getBase64EncodedWireTransaction({ ...partial, signatures: { ...partial.signatures, ...signed } } as typeof partial);
}

/** The same transaction with one bit of a signature flipped. Signatures start at the second byte. */
function broken(wire: string, signer: number): string {
  const bytes = Buffer.from(wire, "base64");
  bytes[1 + 64 * signer]! ^= 1;
  return bytes.toString("base64");
}

const send = (wire: string, skipPreflight = false) => call("sendTransaction", wire, { encoding: "base64", skipPreflight });
const simulate = (wire: string, config = {}) => call("simulateTransaction", wire, { encoding: "base64", sigVerify: false, ...config });
const held = async () => [await chain.tokenBalance(buyer.address, USDC), await chain.tokenBalance(seller.address, USDC)];

describe("state", () => {
  it("answers what a client asks about the chain", async () => {
    expect((await call("getGenesisHash")).result).toBe(GENESIS);
    expect((await call("getHealth")).result).toBe("ok");
    expect((await call("getVersion")).result).toEqual({ "solana-core": expect.any(String), "feature-set": expect.any(Number) });
    const { result: slot } = await call("getSlot");
    const { result: height } = await call("getBlockHeight");
    expect(slot).toBeGreaterThan(height);
    const { result } = await call("getLatestBlockhash", { commitment: "confirmed" });
    expect(result).toEqual({ context: { slot, apiVersion: expect.any(String) }, value: { blockhash: chain.svm.latestBlockhash(), lastValidBlockHeight: height + 150 } });
    expect(BigInt((await call("getMinimumBalanceForRentExemption", 165)).result)).toBe(chain.svm.minimumBalanceForRentExemption(165n));
  });

  it("is the same on every start", async () => {
    const other = await startSvmChain({ genesisHash: GENESIS });
    expect(other.svm.latestBlockhash()).toBe(chain.svm.latestBlockhash());
    expect(other.createWallet(2)).toEqual(buyer);
    await other.close();
  });

  it("expires a blockhash", async () => {
    const old = chain.svm.latestBlockhash();
    const { result } = await call("getLatestBlockhash");
    expect((await call("isBlockhashValid", old)).result.value).toBe(true);
    chain.expireBlockhash();
    expect((await call("isBlockhashValid", old)).result.value).toBe(false);
    expect((await call("getBlockHeight")).result).toBeGreaterThan(result.value.lastValidBlockHeight);
  });

  it("reads balances and accounts", async () => {
    chain.airdrop(sponsor.address, 5n);
    expect(chain.balance(sponsor.address)).toBe(1_000_000_005n);
    expect((await call("getBalance", sponsor.address)).result.value).toBe(1_000_000_005);
    expect((await call("getBalance", chain.createWallet(9).address)).result.value).toBe(0);

    const token = await chain.createTokenAccount(buyer.address, USDC, 1_500_000n);
    const { value } = (await call("getAccountInfo", token, { encoding: "base64" })).result;
    expect(value).toMatchObject({ executable: false, lamports: Number(chain.svm.minimumBalanceForRentExemption(165n)), owner: TOKEN_PROGRAM, space: 165, data: [expect.any(String), "base64"] });
    expect(Buffer.from(value.data[0], "base64")).toHaveLength(165);
    const parsed = (await call("getAccountInfo", token, { encoding: "jsonParsed" })).result.value;
    expect(parsed.data).toEqual({
      program: "spl-token",
      space: 165,
      parsed: { type: "account", info: { isNative: false, mint: USDC, owner: buyer.address, state: "initialized", tokenAmount: { amount: "1500000", decimals: 6, uiAmount: 1.5, uiAmountString: "1.5" } } },
    });
    const mint = (await call("getAccountInfo", USDC, { encoding: "jsonParsed" })).result.value;
    expect(mint.data.parsed).toMatchObject({ type: "mint", info: { decimals: 6, mintAuthority: null, supply: "0" } });

    const nobody = chain.createWallet(9).address;
    expect((await call("getAccountInfo", nobody, { encoding: "base64" })).result.value).toBeNull();
    const many = (await call("getMultipleAccounts", [USDC, nobody], { encoding: "base64" })).result.value;
    expect(many).toEqual([expect.objectContaining({ owner: TOKEN_PROGRAM, space: 82 }), null]);
    expect((await call("getAccountInfo", "not an address")).error?.code).toBe(-32602);
    // Too long for base58, which is the default.
    expect((await call("getAccountInfo", token)).error?.code).toBe(-32602);
  });

  it("says that it doesn't have a method, instead of making an answer up", async () => {
    expect(await call("requestAirdrop", buyer.address, 1)).toMatchObject({ error: { code: -32601 } });
    expect(await call("constructor")).toMatchObject({ error: { code: -32601 } });
    expect(chain.calls).toEqual([
      { method: "requestAirdrop", params: [buyer.address, 1] },
      { method: "constructor", params: [] },
    ]);
  });

  it("answers the unmodified @solana/kit", async () => {
    const rpc = createSolanaRpc(chain.url);
    expect((await fetchMint(rpc, address(USDC))).data.decimals).toBe(6);
    expect((await rpc.getAccountInfo(address(USDC), { encoding: "base64" }).send()).value?.space).toBe(82n);
    const wire = await transfer();
    const signature = await rpc.sendTransaction(wire as never, { encoding: "base64" }).send();
    const { value } = await rpc.getSignatureStatuses([signature]).send();
    expect(value[0]).toMatchObject({ err: null, confirmationStatus: "finalized" });
    await expect(rpc.sendTransaction(wire as never, { encoding: "base64" }).send()).rejects.toMatchObject({ context: { __code: -32002 } });
  });
});

describe("simulateTransaction", () => {
  it("runs a transaction whose fee payer hasn't signed, and keeps nothing of it", async () => {
    const wire = await transfer({ sponsored: false });
    const { result } = await simulate(wire);
    expect(result.value.err).toBeNull();
    expect(result.value.unitsConsumed).toBeGreaterThan(0);
    expect(result.value.logs.join("\n")).toContain(`Program ${TOKEN_PROGRAM} success`);
    expect(await held()).toEqual([5_000_000n, 0n]);
    expect(chain.balance(sponsor.address)).toBe(1_000_000_000n);
    // The check of signatures is back on for what is sent.
    expect((await send(wire)).error?.code).toBe(-32003);
  });

  it("checks signatures if it is asked to", async () => {
    const wire = await transfer();
    expect((await simulate(wire, { sigVerify: true })).result.value.err).toBeNull();
    expect((await simulate(broken(wire, 1), { sigVerify: true })).error?.code).toBe(-32003);
    expect((await simulate(await transfer({ sponsored: false }), { sigVerify: true })).error?.code).toBe(-32003);
    expect((await simulate(wire, { sigVerify: true, replaceRecentBlockhash: true })).error?.code).toBe(-32602);
  });

  it("refuses an expired blockhash, unless it is to be replaced", async () => {
    const wire = await transfer({ sponsored: false });
    chain.expireBlockhash();
    expect((await simulate(wire)).result.value).toMatchObject({ err: "BlockhashNotFound", unitsConsumed: 0, logs: [] });
    const { value } = (await simulate(wire, { replaceRecentBlockhash: true })).result;
    expect(value.err).toBeNull();
    expect(value.replacementBlockhash.blockhash).toBe(chain.svm.latestBlockhash());
  });

  it("knows a transaction that has landed, also without the fee payer's signature", async () => {
    await send(await transfer());
    expect((await simulate(await transfer({ sponsored: false }))).result.value.err).toBe("AlreadyProcessed");
  });

  it("reports the instruction that failed", async () => {
    const { value } = (await simulate(await transfer({ amount: 5_000_001n, sponsored: false }))).result;
    expect(value.err).toEqual({ InstructionError: [0, { Custom: 1 }] });
    expect(value.logs.length).toBeGreaterThan(0);
  });
});

describe("sendTransaction", () => {
  it("moves the money and charges the fee payer", async () => {
    const wire = await transfer();
    const { result: signature } = await send(wire);
    expect(await held()).toEqual([4_000_000n, 1_000_000n]);
    expect(chain.balance(sponsor.address)).toBe(1_000_000_000n - 10_000n);

    const { value } = (await call("getSignatureStatuses", [signature, "1".repeat(64)], { searchTransactionHistory: true })).result;
    expect(value).toEqual([{ slot: expect.any(Number), confirmations: null, err: null, status: { Ok: null }, confirmationStatus: "finalized" }, null]);

    const config = { commitment: "confirmed", maxSupportedTransactionVersion: 0 };
    const { result: json } = await call("getTransaction", signature, { ...config, encoding: "json" });
    expect(json).toMatchObject({ slot: value[0].slot, version: 0, transaction: { signatures: [signature, expect.any(String)] }, meta: { err: null, fee: 10_000 } });
    const { accountKeys, header, instructions } = json.transaction.message;
    expect(accountKeys.slice(0, 2)).toEqual([sponsor.address, buyer.address]);
    expect(header.numRequiredSignatures).toBe(2);
    expect(accountKeys[instructions[0].programIdIndex]).toBe(TOKEN_PROGRAM);
    const amounts = (list: Json[]) => Object.fromEntries(list.map((item) => [item.owner, item.uiTokenAmount.amount]));
    expect(amounts(json.meta.preTokenBalances)).toEqual({ [buyer.address]: "5000000", [seller.address]: "0" });
    expect(amounts(json.meta.postTokenBalances)).toEqual({ [buyer.address]: "4000000", [seller.address]: "1000000" });
    expect(json.meta.preBalances[0] - json.meta.postBalances[0]).toBe(10_000);

    const { result: raw } = await call("getTransaction", signature, { ...config, encoding: "base64" });
    expect(raw.transaction).toEqual([wire, "base64"]);
    expect((await call("getTransaction", signature, { encoding: "json" })).error?.code).toBe(-32015);
    expect((await call("getTransaction", "1".repeat(64), config)).result).toBeNull();
  });

  it("moves Token-2022 tokens too", async () => {
    const mint = chain.createWallet(8).address;
    chain.createMint({ address: mint, decimals: 6, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS });
    await chain.createTokenAccount(buyer.address, mint, 7n);
    await chain.createTokenAccount(seller.address, mint, 0n);
    expect((await send(await transfer({ amount: 3n, mint, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS }))).error).toBeUndefined();
    expect(await chain.tokenBalance(seller.address, mint)).toBe(3n);
  });

  it("runs a transaction once", async () => {
    const wire = await transfer();
    const { result: signature } = await send(wire);
    expect((await send(wire)).error).toMatchObject({ code: -32002, message: "Transaction simulation failed: This transaction has already been processed", data: { err: "AlreadyProcessed" } });
    // Without preflight a node answers with the signature again, although nothing happens.
    expect((await send(wire, true)).result).toBe(signature);
    expect(await held()).toEqual([4_000_000n, 1_000_000n]);
    expect(chain.balance(sponsor.address)).toBe(1_000_000_000n - 10_000n);
  });

  it("refuses an expired blockhash", async () => {
    const wire = await transfer();
    chain.expireBlockhash();
    expect((await send(wire)).error).toMatchObject({ code: -32002, data: { err: "BlockhashNotFound" } });
    const { result: signature } = await send(wire, true);
    expect((await call("getSignatureStatuses", [signature])).result.value).toEqual([null]);
    expect(await held()).toEqual([5_000_000n, 0n]);
  });

  it("refuses an underfunded transfer, and charges for it if nobody checked before", async () => {
    const wire = await transfer({ amount: 5_000_001n });
    expect((await send(wire)).error).toMatchObject({ code: -32002, message: "Transaction simulation failed: Error processing Instruction 0: custom program error: 0x1" });
    expect(chain.balance(sponsor.address)).toBe(1_000_000_000n);

    const { result: signature } = await send(wire, true);
    const err = { InstructionError: [0, { Custom: 1 }] };
    expect((await call("getSignatureStatuses", [signature])).result.value[0]).toMatchObject({ err, status: { Err: err } });
    expect((await call("getTransaction", signature, { maxSupportedTransactionVersion: 0 })).result.meta).toMatchObject({ err, fee: 10_000 });
    expect(await held()).toEqual([5_000_000n, 0n]);
    expect(chain.balance(sponsor.address)).toBe(1_000_000_000n - 10_000n);
  });

  it("names an instruction's error that has no number", async () => {
    // The token program refuses an account that isn't one of its own.
    chain.svm.setAccount({ address: address(await chain.createTokenAccount(seller.address, USDC, 0n)), data: new Uint8Array(165), executable: false, lamports: 10_000_000n as never, programAddress: address("11111111111111111111111111111111"), space: 165n });
    expect((await send(await transfer())).error?.data.err).toEqual({ InstructionError: [0, expect.stringMatching(/^[A-Z][A-Za-z]+$/)] });
  });

  it("refuses a fee payer without money", async () => {
    sponsor = chain.createWallet(7);
    expect((await send(await transfer())).error).toMatchObject({ code: -32002, data: { err: "AccountNotFound" } });
  });

  it.each([
    ["the fee payer", 0],
    ["the buyer", 1],
  ])("rejects a bad signature of %s", async (_, signer) => {
    const wire = broken(await transfer(), signer);
    expect((await send(wire)).error?.code).toBe(-32003);
    // Without preflight a node says nothing, and the transaction never lands.
    const { result: signature } = await send(wire, true);
    expect((await call("getSignatureStatuses", [signature])).result.value).toEqual([null]);
    expect(await held()).toEqual([5_000_000n, 0n]);
    // LiteSVM itself refuses it too, so the check here isn't the only one.
    expect(String(chain.svm.sendTransaction(getTransactionDecoder().decode(Buffer.from(wire, "base64"))))).toContain("SignatureFailure");
  });

  it("refuses what isn't a transaction", async () => {
    expect((await send("AAAA")).error?.code).toBe(-32602);
    expect((await send(Buffer.alloc(1_233, 1).toString("base64"))).error?.code).toBe(-32602);
  });
});

describe("onCall", () => {
  const ask = (body: object, init: RequestInit = {}) => chain.fetch(chain.url, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }), ...init });

  it.each(["over HTTP", "in this process"])("loses the answer after the transaction ran, %s", async (way) => {
    chain.onCall("sendTransaction", async ({ run }) => {
      await run();
      throw new DroppedAnswer();
    });
    const params = [await transfer(), { encoding: "base64" }];
    await expect(way === "over HTTP" ? call("sendTransaction", ...params) : ask({ method: "sendTransaction", params })).rejects.toThrow("fetch failed");
    expect(await held()).toEqual([4_000_000n, 1_000_000n]);
    chain.onCall("sendTransaction", null);
    expect((await send(params[0] as string)).error?.data.err).toBe("AlreadyProcessed");
  });

  it("fails, delays and changes an answer", async () => {
    chain.onCall("getHealth", () => {
      throw new ChainRpcError(-32005, "Node is behind by 42 slots");
    });
    expect((await call("getHealth")).error).toEqual({ code: -32005, message: "Node is behind by 42 slots" });
    chain.onCall("getSignatureStatuses", async ({ run }) => ({ ...((await run()) as object), value: [null] }));
    const { result: signature } = await send(await transfer());
    expect((await call("getSignatureStatuses", [signature])).result.value).toEqual([null]);

    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    chain.onCall("getSlot", ({ run }) => gate.then(run));
    await expect(ask({ method: "getSlot" }, { signal: AbortSignal.timeout(20) })).rejects.toMatchObject({ name: "TimeoutError" });
    const late = call("getSlot");
    open();
    expect((await late).result).toEqual(expect.any(Number));
  });

  it("answers in this process as over HTTP, and nobody else's address", async () => {
    const body = { method: "getAccountInfo", params: [USDC, { encoding: "base64" }] };
    expect(await (await ask(body)).json()).toMatchObject(await call(body.method, ...body.params));
    await expect(chain.fetch("http://localhost:1/")).rejects.toThrow("not the test chain");
  });
});
