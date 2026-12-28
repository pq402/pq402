import { ed25519 } from "@noble/curves/ed25519.js";
import { base58Decode, base58Encode, MainnetRpc, USDC_MINT, usdcAccount } from "../src/index.js";
import { base64ToBytes, bytesToBase64 } from "../src/bytes.js";
import { parseLegacyTransaction, type MainnetTransaction } from "../src/bridge/mainnet.js";

const GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const FEE = 6_000n;

/**
 * A Mainnet RPC server in memory, reached over JSON-RPC as the real one is. It checks Ed25519 signatures
 * and moves the money of plain SOL and USDC transfers.
 */
export class FakeMainnet {
  readonly url = "https://mainnet.test/?api-key=secret";
  genesis = GENESIS;
  health = "ok";
  height = 100;
  blockhashValid = true;
  /** Whether new transactions become final at once, stay confirmed, or never land. */
  mode: "finalized" | "confirmed" | "lost" = "finalized";
  /** Throws for methods that should fail. */
  before: (method: string) => void = () => undefined;
  now = () => Date.now();
  readonly calls: string[] = [];
  readonly sol = new Map<string, bigint>();
  /** By owner. */
  readonly usdc = new Map<string, bigint>();
  readonly landed = new Map<string, { status: string; err: unknown; tx: MainnetTransaction; wire: Uint8Array }>();

  readonly fetch: typeof fetch = async (_url, init) => {
    const { method, params } = JSON.parse(String(init!.body)) as { method: string; params: unknown[] };
    this.calls.push(method);
    try {
      this.before(method);
      return Response.json({ jsonrpc: "2.0", id: 1, result: this.answer(method, params) });
    } catch (error) {
      if (error instanceof TypeError) throw error;
      return Response.json({ jsonrpc: "2.0", id: 1, error });
    }
  };

  rpc(): MainnetRpc {
    return new MainnetRpc({ url: this.url, fetch: this.fetch, pollMs: 1 });
  }

  private answer(method: string, params: unknown[]): unknown {
    const [first, second] = params as [never, { skipPreflight?: boolean; commitment?: string; encoding?: string }];
    switch (method) {
      case "getGenesisHash":
        return this.genesis;
      case "getHealth":
        return this.health;
      case "getBlockHeight":
        return this.height;
      case "getEpochInfo":
        return { absoluteSlot: this.height + 1, blockHeight: this.height, epoch: 1, slotIndex: 1, slotsInEpoch: 432_000 };
      case "isBlockhashValid":
        return { value: this.blockhashValid };
      case "getMinimumBalanceForRentExemption":
        return 890_880;
      case "simulateTransaction":
        return { value: { err: null, logs: [] } };
      case "getMultipleAccounts":
        return { value: (first as string[]).map((address) => this.account(address)) };
      case "getSignaturesForAddress":
        return [...this.landed]
          .filter(([, { tx }]) => tx.transaction.message.accountKeys.includes(first))
          .map(([signature, { status, err, tx }]) => ({ signature, err, confirmationStatus: status, blockTime: tx.blockTime }));
      case "getLatestBlockhash":
        return { value: { blockhash: base58Encode(new Uint8Array(32).fill(8)), lastValidBlockHeight: this.height + 150 } };
      case "getSignatureStatuses": {
        const entry = this.landed.get(first[0]);
        return { context: { slot: this.height + 1 }, value: [entry ? { slot: 1, confirmations: null, err: entry.err, confirmationStatus: entry.status } : null] };
      }
      case "getTransaction": {
        const entry = this.landed.get(first);
        // Base64 is only for finding a payment in a list, which says itself what is final.
        if (second.commitment !== "finalized" && second.encoding !== "base64") throw { code: -1, message: "the test expects finalized" };
        if (!entry || (second.commitment === "finalized" && entry.status !== "finalized")) return null;
        return second.encoding === "base64" ? { transaction: [bytesToBase64(entry.wire), "base64"], meta: { err: entry.err } } : entry.tx;
      }
      case "sendTransaction":
        return this.send(base64ToBytes(first), second.skipPreflight);
      default:
        throw { code: -32601, message: "Method not found" };
    }
  }

  /** A wallet, or the USDC account of one. */
  private account(address: string): unknown {
    const owner = [...this.usdc.keys()].find((wallet) => usdcAccount(wallet) === address);
    if (owner) {
      const info = { mint: USDC_MINT, owner, state: "initialized" };
      return { lamports: 2_039_280, owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: { parsed: { type: "account", info } } };
    }
    return this.sol.has(address) ? { lamports: Number(this.sol.get(address)), owner: "11111111111111111111111111111111" } : null;
  }

  private send(wire: Uint8Array, skipPreflight?: boolean): string {
    const { signature, messageBytes, message } = parseLegacyTransaction(wire);
    const id = base58Encode(signature);
    const keys = message.accountKeys;
    if (!ed25519.verify(signature, messageBytes, base58Decode(keys[0]!))) throw { code: -32003, message: "bad signature" };
    if (this.landed.has(id)) {
      if (skipPreflight) return id;
      throw { code: -32002, message: "This transaction has already been processed" };
    }
    if (this.mode === "lost") return id;
    const owners = new Map([...this.usdc.keys(), ...keys.filter((key) => key !== USDC_MINT)].map((owner) => [usdcAccount(owner), owner]));
    const balances = () => keys.map((key) => this.sol.get(key) ?? 0n);
    const tokens = () =>
      keys.flatMap((key, accountIndex) => {
        const owner = owners.get(key);
        return owner && this.usdc.has(owner)
          ? [{ accountIndex, mint: USDC_MINT, owner, uiTokenAmount: { amount: String(this.usdc.get(owner)) } }]
          : [];
      });
    const [preBalances, preTokenBalances] = [balances(), tokens()];
    const move = (ledger: Map<string, bigint>, from: string, to: string, amount: bigint) => {
      if ((ledger.get(from) ?? 0n) < amount) throw { code: -32002, message: "Transaction simulation failed: insufficient funds" };
      ledger.set(from, ledger.get(from)! - amount);
      ledger.set(to, (ledger.get(to) ?? 0n) + amount);
    };
    move(this.sol, keys[0]!, "fees", FEE);
    for (const { programIdIndex, accounts, data } of message.instructions) {
      const view = new DataView(data.buffer, data.byteOffset);
      if (keys[programIdIndex] === "11111111111111111111111111111111") move(this.sol, keys[accounts[0]!]!, keys[accounts[1]!]!, view.getBigUint64(4, true));
      if (keys[programIdIndex]!.startsWith("Tokenkeg")) move(this.usdc, owners.get(keys[accounts[0]!]!)!, owners.get(keys[accounts[2]!]!)!, view.getBigUint64(1, true));
    }
    this.landed.set(id, {
      status: this.mode,
      err: null,
      wire,
      tx: {
        blockTime: Math.floor(this.now() / 1000),
        transaction: {
          signatures: [id],
          message: {
            accountKeys: keys,
            header: { numRequiredSignatures: 1 },
            instructions: message.instructions.map((item) => ({ ...item, data: base58Encode(item.data) })),
          },
        },
        meta: {
          err: null,
          preBalances: preBalances.map(Number),
          postBalances: balances().map(Number),
          preTokenBalances,
          postTokenBalances: tokens(),
        },
      },
    });
    return id;
  }
}
