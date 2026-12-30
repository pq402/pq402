import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { ed25519 } from "@noble/curves/ed25519.js";
import {
  address,
  getAddressDecoder,
  getBase58Decoder,
  getBase58Encoder,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  getTransactionDecoder,
  lamports,
  type Address,
  type Blockhash,
  type Transaction,
} from "@solana/kit";
import {
  AccountState,
  findAssociatedTokenPda,
  getMintDecoder,
  getMintEncoder,
  getTokenDecoder,
  getTokenEncoder,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import { FailedTransactionMetadata, LiteSVM, SimulatedTransactionInfo, TransactionMetadata } from "litesvm";
import * as errors from "litesvm/dist/internal.js";

/**
 * A Solana chain for tests: LiteSVM executes every transaction, with signature and blockhash checks on, behind the JSON-RPC
 * methods that a client, a seller and a facilitator call. Nothing here touches the network, and nothing succeeds without running.
 */
export const TOKEN_2022_PROGRAM_ADDRESS = address("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
/** A real node takes a transaction for this many blocks after its blockhash. */
const BLOCKHASH_BLOCKS = 150n;
const MAX_TRANSACTION_BYTES = 1_232;
const MINT_BYTES = 82;
const TOKEN_ACCOUNT_BYTES = 165;
const NOT_FOR_RENT = 18_446_744_073_709_551_615n;

/** An error that the RPC server answers with. A handler of `onCall` can throw it too. */
export class ChainRpcError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

/** Thrown by a handler of `onCall`, it cuts the connection without an answer. */
export class DroppedAnswer extends Error {}

export interface SvmChainCall {
  method: string;
  params: unknown[];
}

/** `run` does what the method really does. What the handler returns is the answer. */
export type SvmChainHandler = (call: SvmChainCall & { run: () => Promise<unknown> }) => unknown;

export interface SvmWallet {
  address: string;
  /** The seed and then the public key, as Solana's tools store it. */
  secretKey: Uint8Array;
}

interface Landed {
  slot: bigint;
  blockTime: bigint;
  wire: Uint8Array;
  transaction: Transaction;
  err: unknown;
  meta: TransactionMetadata;
  fee: bigint;
  before: Balances;
  after: Balances;
}

interface Balances {
  lamports: bigint[];
  tokens: unknown[];
}

const base58 = (bytes: Uint8Array) => getBase58Decoder().decode(bytes);
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const invalid = (message: string) => new ChainRpcError(-32602, message);

/** Real nodes send numbers above 2^53 as plain JSON numbers. */
const toJson = (value: unknown) =>
  JSON.stringify(value, (_, item: unknown) => (typeof item === "bigint" ? `\u0000${item}` : item)).replace(/"\\u0000(\d+)"/g, "$1");

function addressOf(value: unknown): Address {
  try {
    return address(value as string);
  } catch {
    throw invalid("Invalid param: Invalid");
  }
}

/** LiteSVM gives most errors as numbers, whose names its package only has as types. Their text has the name. */
function nameOf(failed: FailedTransactionMetadata): string {
  const name = /err: (?:InstructionError\(\d+, )?(\w+)/.exec(String(failed))?.[1];
  if (!name) throw new Error(`LiteSVM gave an unknown error: ${String(failed)}`);
  return name;
}

/** LiteSVM's error in the JSON that a node answers with. */
function errorJson(failed: FailedTransactionMetadata): unknown {
  const err: unknown = failed.err();
  if (typeof err === "number") return nameOf(failed);
  if (err instanceof errors.TransactionErrorInstructionError) {
    const inner: unknown = err.err();
    return { InstructionError: [err.index, inner instanceof errors.InstructionErrorCustom ? { Custom: inner.code } : nameOf(failed)] };
  }
  if (err instanceof errors.TransactionErrorDuplicateInstruction) return { DuplicateInstruction: err.index };
  if (err instanceof errors.TransactionErrorInsufficientFundsForRent) return { InsufficientFundsForRent: { account_index: err.accountIndex } };
  return { ProgramExecutionTemporarilyRestricted: { account_index: (err as { accountIndex: number }).accountIndex } };
}

function errorText(err: unknown): string {
  const known: Record<string, string> = {
    AlreadyProcessed: "This transaction has already been processed",
    BlockhashNotFound: "Blockhash not found",
    InsufficientFundsForFee: "Insufficient funds for fee",
    AccountNotFound: "Attempt to debit an account but found no record of a prior credit.",
  };
  if (typeof err === "string") return known[err] ?? err;
  const [index, inner] = (err as { InstructionError?: [number, unknown] }).InstructionError ?? [];
  if (index === undefined) return JSON.stringify(err);
  const custom = (inner as { Custom?: number }).Custom;
  return `Error processing Instruction ${index}: ${custom === undefined ? String(inner) : `custom program error: 0x${custom.toString(16)}`}`;
}

function uiTokenAmount(amount: bigint, decimals: number) {
  const digits = amount.toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const rest = digits.slice(digits.length - decimals).replace(/0+$/, "");
  const uiAmountString = decimals > 0 && rest ? `${whole}.${rest}` : whole;
  return { amount: amount.toString(), decimals, uiAmount: Number(uiAmountString), uiAmountString };
}

const option = <T>(value: { __option: "Some"; value: T } | { __option: "None" }) => (value.__option === "Some" ? value.value : null);

export type SvmChain = Awaited<ReturnType<typeof startSvmChain>>;

export async function startSvmChain(options: { genesisHash: string }) {
  const svm = new LiteSVM();
  const firstSlot = svm.getClock().slot;
  const calls: SvmChainCall[] = [];
  const handlers = new Map<string, SvmChainHandler>();
  const landed = new Map<string, Landed>();
  /** By the hash of the message, which is how a node knows a transaction it has seen. */
  const seen = new Set<string>();

  const slot = () => svm.getClock().slot;
  /** Fewer blocks than slots, as on a real chain, so that nobody can mix them up. */
  const blockHeight = () => slot() - firstSlot + 1_000n;
  const context = () => ({ slot: slot(), apiVersion: "0.0.0" });
  const messageId = (transaction: Transaction) => createHash("sha256").update(new Uint8Array(transaction.messageBytes)).digest("hex");
  const compiled = (transaction: Transaction) => {
    const message = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes);
    if (message.version === 1) throw invalid("This test chain takes only legacy and version 0 transactions");
    return message;
  };

  function decode(text: unknown, encoding: unknown = "base58"): { wire: Uint8Array; transaction: Transaction } {
    if (encoding !== "base64" && encoding !== "base58") throw invalid(`unsupported encoding: ${String(encoding)}. Supported encodings: base58, base64`);
    let wire: Uint8Array;
    try {
      wire = encoding === "base64" ? new Uint8Array(Buffer.from(text as string, "base64")) : new Uint8Array(getBase58Encoder().encode(text as string));
    } catch {
      throw invalid(`invalid ${encoding} encoding`);
    }
    if (wire.length > MAX_TRANSACTION_BYTES) throw invalid(`decoded solana_transaction::versioned::VersionedTransaction too large: ${wire.length} bytes (max: ${MAX_TRANSACTION_BYTES} bytes)`);
    let transaction: Transaction;
    try {
      transaction = getTransactionDecoder().decode(wire);
    } catch {
      throw invalid("failed to deserialize solana_transaction::versioned::VersionedTransaction");
    }
    compiled(transaction);
    return { wire, transaction };
  }

  /** Every signature that the message asks for is there and valid. */
  const isSigned = ({ messageBytes, signatures }: Transaction) =>
    Object.entries(signatures).every(([signer, signature]) => {
      try {
        return signature !== null && ed25519.verify(new Uint8Array(signature), new Uint8Array(messageBytes), new Uint8Array(getBase58Encoder().encode(signer)), { zip215: false });
      } catch {
        return false;
      }
    });

  /** A node knows a repeated transaction by its message, even if the fee payer's signature is still empty. LiteSVM looks only at that signature. */
  const isRepeated = (transaction: Transaction) => seen.has(messageId(transaction)) && compiled(transaction).lifetimeToken === svm.latestBlockhash();

  /** Runs the transaction without keeping what it does. The one switch for signatures is off only inside this call, which nothing can interrupt. */
  function simulate(transaction: Transaction) {
    if (isRepeated(transaction)) return { err: "AlreadyProcessed" as unknown, meta: null };
    svm.withSigverify(false);
    try {
      const result = svm.simulateTransaction(transaction);
      if (result instanceof SimulatedTransactionInfo) return { err: null, meta: result.meta() };
      return { err: errorJson(result), meta: result.meta() };
    } finally {
      svm.withSigverify(true);
    }
  }

  function innerInstructions(meta: TransactionMetadata) {
    return meta.innerInstructions().flatMap((list, index) =>
      list.length === 0
        ? []
        : [
            {
              index,
              instructions: list.map((item) => {
                const instruction = item.instruction();
                return {
                  programIdIndex: instruction.programIdIndex(),
                  accounts: [...instruction.accounts()],
                  data: base58(instruction.data()),
                  stackHeight: item.stackHeight(),
                };
              }),
            },
          ],
    );
  }

  function simulationJson(result: ReturnType<typeof simulate>, inner = false) {
    const { err, meta } = result;
    const data = meta?.returnData().data();
    return {
      err,
      logs: meta?.logs() ?? [],
      accounts: null,
      unitsConsumed: meta?.computeUnitsConsumed() ?? 0n,
      returnData: meta && data?.length ? { programId: base58(meta.returnData().programId()), data: [base64(data), "base64"] } : null,
      innerInstructions: inner ? (meta ? innerInstructions(meta) : []) : null,
      replacementBlockhash: null as unknown,
    };
  }

  function tokenAccount(at: Address) {
    const account = svm.getAccount(at);
    if (!account.exists || (account.programAddress !== TOKEN_PROGRAM_ADDRESS && account.programAddress !== TOKEN_2022_PROGRAM_ADDRESS)) return null;
    // Token-2022 marks accounts that are longer because of extensions with a 2.
    if (account.data.length !== TOKEN_ACCOUNT_BYTES && account.data[TOKEN_ACCOUNT_BYTES] !== 2) return null;
    const token = getTokenDecoder().decode(account.data);
    const mint = svm.getAccount(token.mint);
    return { ...token, program: account.programAddress, decimals: mint.exists ? getMintDecoder().decode(mint.data).decimals : 0 };
  }

  function balancesOf(accounts: readonly Address[]): Balances {
    const tokens = accounts.flatMap((at, accountIndex) => {
      const token = tokenAccount(at);
      return token ? [{ accountIndex, mint: token.mint, owner: token.owner, programId: token.program, uiTokenAmount: uiTokenAmount(token.amount, token.decimals) }] : [];
    });
    return { lamports: accounts.map((at) => svm.getBalance(at) ?? 0n), tokens };
  }

  /** What a leader does with a transaction. It lands if it ran, even if it failed, and then the fee is gone. */
  function land(wire: Uint8Array, transaction: Transaction, signature: string): void {
    if (!isSigned(transaction) || isRepeated(transaction)) return;
    const { staticAccounts } = compiled(transaction);
    const before = balancesOf(staticAccounts);
    const result = svm.sendTransaction(transaction);
    const failed = result instanceof FailedTransactionMetadata;
    const after = balancesOf(staticAccounts);
    const fee = before.lamports[0]! - after.lamports[0]!;
    // LiteSVM keeps no history of a transaction that it turned away before it ran.
    if (failed && svm.getTransaction(signature as never) === null) return;
    svm.warpToSlot(slot() + 1n);
    seen.add(messageId(transaction));
    const meta = failed ? result.meta() : result;
    landed.set(signature, { slot: slot(), blockTime: svm.getClock().unixTimestamp, wire, transaction, err: failed ? errorJson(result) : null, meta, fee: feeOf(transaction, fee), before, after });
  }

  /** The fee payer's balance also changes if it sends or gets SOL, so the fee is worked out: the signatures and the priority fee. */
  function feeOf(transaction: Transaction, spent: bigint): bigint {
    const { header, instructions, staticAccounts } = compiled(transaction);
    let limit: bigint | undefined;
    let price = 0n;
    for (const { programAddressIndex, data } of instructions) {
      if (staticAccounts[programAddressIndex] !== "ComputeBudget111111111111111111111111111111" || !data) continue;
      const view = Buffer.from(data);
      if (view[0] === 2) limit = BigInt(view.readUInt32LE(1));
      if (view[0] === 3) price = view.readBigUInt64LE(1);
    }
    const signatures = 5_000n * BigInt(header.numSignerAccounts);
    if (price === 0n) return signatures;
    // Without a limit it depends on the node's defaults, so what was spent has to do.
    return limit === undefined ? spent : signatures + (limit * price + 999_999n) / 1_000_000n;
  }

  function accountJson(at: Address, config: { encoding?: string; dataSlice?: unknown } = {}) {
    if (config.dataSlice) throw invalid("This test chain has no dataSlice");
    const account = svm.getAccount(at);
    if (!account.exists) return null;
    const { encoding = "base58" } = config;
    const shared = { executable: account.executable, lamports: account.lamports, owner: account.programAddress, rentEpoch: NOT_FOR_RENT, space: account.data.length };
    if (encoding === "jsonParsed") {
      const program = account.programAddress === TOKEN_PROGRAM_ADDRESS ? "spl-token" : "spl-token-2022";
      const token = tokenAccount(at);
      if (token) {
        const info = { isNative: false, mint: token.mint, owner: token.owner, state: AccountState[token.state]!.toLowerCase(), tokenAmount: uiTokenAmount(token.amount, token.decimals) };
        return { ...shared, data: { program, parsed: { type: "account", info }, space: account.data.length } };
      }
      if (account.programAddress === TOKEN_PROGRAM_ADDRESS && account.data.length === MINT_BYTES) {
        const mint = getMintDecoder().decode(account.data);
        const info = { decimals: mint.decimals, freezeAuthority: option(mint.freezeAuthority), isInitialized: mint.isInitialized, mintAuthority: option(mint.mintAuthority), supply: mint.supply.toString() };
        return { ...shared, data: { program, parsed: { type: "mint", info }, space: account.data.length } };
      }
      // As a node does with an account it can't parse.
      return { ...shared, data: [base64(account.data), "base64"] };
    }
    if (encoding === "base64") return { ...shared, data: [base64(account.data), "base64"] };
    if (encoding !== "base58") throw invalid(`This test chain has no ${encoding} encoding`);
    if (account.data.length > 128) throw invalid("Encoded binary (base 58) data should be less than 128 bytes, please use Base64 encoding.");
    return { ...shared, data: base58(account.data) };
  }

  function transactionJson(found: Landed, encoding: string) {
    const { transaction, meta, err, before, after } = found;
    const message = compiled(transaction);
    const body = {
      signatures: Object.values(transaction.signatures).map((signature) => base58(new Uint8Array(signature!))),
      message: {
        accountKeys: message.staticAccounts,
        header: {
          numRequiredSignatures: message.header.numSignerAccounts,
          numReadonlySignedAccounts: message.header.numReadonlySignerAccounts,
          numReadonlyUnsignedAccounts: message.header.numReadonlyNonSignerAccounts,
        },
        recentBlockhash: message.lifetimeToken,
        instructions: message.instructions.map(({ programAddressIndex, accountIndices = [], data }) => ({
          programIdIndex: programAddressIndex,
          accounts: accountIndices,
          data: base58(new Uint8Array(data ?? [])),
          stackHeight: 1,
        })),
        ...(message.version === 0 && { addressTableLookups: [] }),
      },
    };
    return {
      slot: found.slot,
      blockTime: found.blockTime,
      version: message.version,
      transaction: encoding === "base64" ? [base64(found.wire), "base64"] : body,
      meta: {
        err,
        status: err === null ? { Ok: null } : { Err: err },
        fee: found.fee,
        preBalances: before.lamports,
        postBalances: after.lamports,
        preTokenBalances: before.tokens,
        postTokenBalances: after.tokens,
        innerInstructions: innerInstructions(meta),
        logMessages: meta.logs(),
        loadedAddresses: { writable: [], readonly: [] },
        computeUnitsConsumed: meta.computeUnitsConsumed(),
        rewards: [],
      },
    };
  }

  type Config = Record<string, unknown> | undefined;
  const methods: Record<string, (params: unknown[]) => unknown> = {
    getGenesisHash: () => options.genesisHash,
    getHealth: () => "ok",
    getVersion: () => ({ "solana-core": "0.0.0", "feature-set": 0 }),
    getSlot: () => slot(),
    getBlockHeight: () => blockHeight(),
    getEpochInfo: () => ({ absoluteSlot: slot(), blockHeight: blockHeight(), epoch: 0, slotIndex: slot(), slotsInEpoch: 432_000, transactionCount: landed.size }),
    getFirstAvailableBlock: () => firstSlot,
    getLatestBlockhash: () => ({ context: context(), value: { blockhash: svm.latestBlockhash(), lastValidBlockHeight: blockHeight() + BLOCKHASH_BLOCKS } }),
    isBlockhashValid: ([blockhash]) => ({ context: context(), value: blockhash === svm.latestBlockhash() }),
    getBalance: ([at]) => ({ context: context(), value: svm.getBalance(addressOf(at)) ?? 0n }),
    getAccountInfo: ([at, config]) => ({ context: context(), value: accountJson(addressOf(at), config as Config) }),
    getMultipleAccounts: ([list, config]) => ({ context: context(), value: (list as unknown[]).map((at) => accountJson(addressOf(at), { encoding: "base64", ...(config as Config) })) }),
    getMinimumBalanceForRentExemption: ([size]) => svm.minimumBalanceForRentExemption(BigInt(size as number)),
    simulateTransaction: ([text, given]) => {
      const config = (given ?? {}) as { encoding?: string; sigVerify?: boolean; replaceRecentBlockhash?: boolean; accounts?: unknown; innerInstructions?: boolean };
      if (config.accounts) throw invalid("This test chain returns no accounts from a simulation");
      if (config.sigVerify && config.replaceRecentBlockhash) throw invalid("sigVerify may not be used with replaceRecentBlockhash");
      let { transaction } = decode(text, config.encoding);
      if (config.sigVerify && !isSigned(transaction)) throw new ChainRpcError(-32003, "Transaction signature verification failure");
      const blockhash = svm.latestBlockhash();
      if (config.replaceRecentBlockhash) {
        const messageBytes = getCompiledTransactionMessageEncoder().encode({ ...compiled(transaction), lifetimeToken: blockhash as Blockhash } as never);
        transaction = { ...transaction, messageBytes } as unknown as Transaction;
      }
      const value = simulationJson(simulate(transaction), config.innerInstructions);
      if (config.replaceRecentBlockhash) value.replacementBlockhash = { blockhash, lastValidBlockHeight: blockHeight() + BLOCKHASH_BLOCKS };
      return { context: context(), value };
    },
    sendTransaction: ([text, given]) => {
      const config = (given ?? {}) as { encoding?: string; skipPreflight?: boolean };
      const { wire, transaction } = decode(text, config.encoding);
      const first = Object.values(transaction.signatures)[0];
      const signature = base58(first ? new Uint8Array(first) : new Uint8Array(64));
      if (!config.skipPreflight) {
        if (!isSigned(transaction)) throw new ChainRpcError(-32003, "Transaction signature verification failure");
        const result = simulate(transaction);
        if (result.err !== null) throw new ChainRpcError(-32002, `Transaction simulation failed: ${errorText(result.err)}`, simulationJson(result));
      }
      // Without preflight a node only passes the transaction on. It answers the same whether or not a leader will take it.
      land(wire, transaction, signature);
      return signature;
    },
    getSignatureStatuses: ([list]) => ({
      context: context(),
      value: (list as string[]).map((signature) => {
        const found = landed.get(signature);
        return found ? { slot: found.slot, confirmations: null, err: found.err, status: found.err === null ? { Ok: null } : { Err: found.err }, confirmationStatus: "finalized" } : null;
      }),
    }),
    getTransaction: ([signature, given]) => {
      const config = (typeof given === "string" ? { encoding: given } : (given ?? {})) as { encoding?: string; maxSupportedTransactionVersion?: number };
      const { encoding = "json" } = config;
      if (encoding !== "json" && encoding !== "base64") throw invalid(`This test chain has no ${encoding} encoding`);
      const found = landed.get(signature as string);
      if (!found) return null;
      if (compiled(found.transaction).version === 0 && config.maxSupportedTransactionVersion === undefined) {
        throw new ChainRpcError(-32015, 'Transaction version (0) is not supported by the requesting client. Please try the request again with the following configuration parameter: "maxSupportedTransactionVersion": 0');
      }
      return transactionJson(found, encoding);
    },
  };

  /** Throws a `DroppedAnswer` if there is to be no answer. */
  async function answer(text: string): Promise<string> {
    let id: unknown = null;
    try {
      let request: { id?: unknown; method?: unknown; params?: unknown };
      try {
        request = JSON.parse(text) as typeof request;
      } catch {
        throw new ChainRpcError(-32700, "Parse error");
      }
      id = request?.id ?? null;
      const { method, params = [] } = request ?? {};
      if (typeof method !== "string" || !Array.isArray(params)) throw new ChainRpcError(-32600, "Invalid request");
      calls.push({ method, params });
      const known = Object.hasOwn(methods, method) ? methods[method]! : null;
      const run = async () => {
        if (!known) throw new ChainRpcError(-32601, "Method not found");
        return known(params);
      };
      const handler = handlers.get(method);
      const result = await (handler ? handler({ method, params, run }) : run());
      return toJson({ jsonrpc: "2.0", result, id });
    } catch (error) {
      if (error instanceof DroppedAnswer) throw error;
      const { code, message, data } = error instanceof ChainRpcError ? error : new ChainRpcError(-32603, `Internal error: ${String(error)}`);
      return toJson({ jsonrpc: "2.0", error: { code, message, ...(data !== undefined && { data }) }, id });
    }
  }

  const server = createServer((request, response) => {
    void (async () => {
      const parts: Buffer[] = [];
      for await (const part of request) parts.push(part as Buffer);
      const text = await answer(Buffer.concat(parts).toString());
      response.writeHead(200, { "content-type": "application/json" }).end(text);
    })().catch(() => request.socket.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  /** The same server without a socket. It answers only its own address. */
  const chainFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    if (new URL(request.url).origin !== url) throw new TypeError(`fetch failed: ${request.url} is not the test chain`);
    // From the caller's options, because Node.js can collect the signal of a new Request.
    const signal = init?.signal ?? request.signal;
    signal.throwIfAborted();
    const aborted = new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason as Error), { once: true }));
    const text = await Promise.race([answer(await request.text()), aborted]).catch((error: unknown) => {
      throw error instanceof DroppedAnswer ? new TypeError("fetch failed") : error;
    });
    return new Response(text, { headers: { "content-type": "application/json" } });
  };

  const ata = async (owner: string, mint: string, tokenProgram: string) =>
    (await findAssociatedTokenPda({ owner: address(owner), mint: address(mint), tokenProgram: address(tokenProgram) }))[0];
  const programOf = (mint: string) => {
    const account = svm.getAccount(address(mint));
    if (!account.exists) throw new Error(`There is no mint ${mint}`);
    return account.programAddress;
  };
  const put = (at: string, data: Uint8Array, programAddress: string) =>
    svm.setAccount({ address: address(at), data, executable: false, lamports: lamports(svm.minimumBalanceForRentExemption(BigInt(data.length))), programAddress: address(programAddress), space: BigInt(data.length) });

  return {
    url,
    fetch: chainFetch,
    svm,
    /** Every request, in the order it came. */
    calls,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
    createWallet(seedByte: number): SvmWallet {
      const seed = new Uint8Array(32).fill(seedByte);
      const publicKey = ed25519.getPublicKey(seed);
      return { address: getAddressDecoder().decode(publicKey), secretKey: new Uint8Array([...seed, ...publicKey]) };
    },
    /** Adds lamports out of nothing. */
    airdrop(to: string, amount: bigint | number): void {
      const account = svm.getAccount(address(to));
      const { data, programAddress, executable } = account.exists ? account : { data: new Uint8Array(), programAddress: address("11111111111111111111111111111111"), executable: false };
      svm.setAccount({ address: address(to), data, programAddress, executable, lamports: lamports((svm.getBalance(address(to)) ?? 0n) + BigInt(amount)), space: BigInt(data.length) });
    },
    /** A mint at exactly this address, such as that of USDC. Nobody can mint more of it. */
    createMint({ address: at, decimals, tokenProgram = TOKEN_PROGRAM_ADDRESS }: { address: string; decimals: number; tokenProgram?: string }): void {
      put(at, new Uint8Array(getMintEncoder().encode({ mintAuthority: null, supply: 0n, decimals, isInitialized: true, freezeAuthority: null })), tokenProgram);
    },
    /** The associated token account of `owner`, with this balance. Returns its address. */
    async createTokenAccount(owner: string, mint: string, amount: bigint | number, tokenProgram: string = programOf(mint)): Promise<string> {
      const at = await ata(owner, mint, tokenProgram);
      const data = getTokenEncoder().encode({ mint: address(mint), owner: address(owner), amount: BigInt(amount), delegate: null, state: AccountState.Initialized, isNative: null, delegatedAmount: 0n, closeAuthority: null });
      put(at, new Uint8Array(data), tokenProgram);
      return at;
    },
    /** What the associated token account holds. Zero without one. */
    async tokenBalance(owner: string, mint: string): Promise<bigint> {
      return tokenAccount(await ata(owner, mint, programOf(mint)))?.amount ?? 0n;
    },
    balance: (at: string): bigint => svm.getBalance(address(at)) ?? 0n,
    /** Transactions with the blockhash before this can't land any more. */
    expireBlockhash(): void {
      svm.expireBlockhash();
      svm.warpToSlot(slot() + BLOCKHASH_BLOCKS + 1n);
    },
    /** Lets `handler` answer a method, until it is replaced or removed with null. */
    onCall(method: string, handler: SvmChainHandler | null): void {
      if (handler) handlers.set(method, handler);
      else handlers.delete(method);
    },
  };
}
