import { computeTransactionId, EdgenetRpc, RpcError } from "../src/index.js";
import type { SignatureStatus } from "../src/solana/rpc.js";
import { base58Encode } from "../src/base58.js";

const CONFIRMED: SignatureStatus = { slot: 1, confirmations: 1, err: null, confirmationStatus: "confirmed" };

/** In-memory chain. Pass one instance to several facilitators to model several servers. */
export class FakeRpc extends EdgenetRpc {
  readonly sent: Uint8Array[] = [];
  readonly landed = new Set<string>();
  /** Thrown by sendTransaction before anything is broadcast. */
  sendError: Error | null = null;
  confirmError: Error | null = null;

  /** When the block of any transaction was made, in seconds, or null if the node doesn't know. */
  blockTime: () => number | null = () => Math.floor(Date.now() / 1000);

  override async call<T>(method: string): Promise<T> {
    if (method !== "getBlockTime") throw new Error(`Unexpected call ${method}`);
    return this.blockTime() as T;
  }
  override async getLatestBlockhash() {
    return { blockhash: base58Encode(new Uint8Array(32).fill(5)), lastValidBlockHeight: 1 };
  }
  override async getBalance() {
    return 1_000_000_000n;
  }
  override async getSignatureStatus(id: string) {
    return this.landed.has(id) ? CONFIRMED : null;
  }
  override async sendTransaction(wire: Uint8Array) {
    if (this.sendError) throw this.sendError;
    const id = computeTransactionId(wire);
    if (this.landed.has(id)) {
      throw new RpcError("Transaction simulation failed: This transaction has already been processed", -32002);
    }
    this.sent.push(wire);
    this.landed.add(id);
    return id;
  }
  override async confirm(id: string) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (this.confirmError) throw this.confirmError;
    // Airdrops have IDs of another form, and always land.
    if (/^[0-9a-f]{64}$/.test(id) && !this.landed.has(id)) throw new RpcError("Timed out waiting for confirmation");
    return CONFIRMED;
  }
}
