import { agentFromKeypair, base58Encode, computeTransactionId, createFacilitator, deriveMlDsa44Keypair, deriveMlDsa65Keypair, EdgenetRpc, MemoryPaymentStore, RpcError, type Facilitator, type SignatureStatus } from "@pq402xyz/sdk";

export const seed = (n: number) => new Uint8Array(32).fill(n);
/** Stands in for the network only. Every signature, voucher and refund rule around it is the real code. */
export class StubEdgenet extends EdgenetRpc {
  sent: string[] = [];
  landed = new Map<string, SignatureStatus>();
  down = false;
  /** Edgenet takes a transaction, but nobody hears that it landed. */
  silent = false;
  override async getLatestBlockhash() { this.check(); return { blockhash: base58Encode(crypto.getRandomValues(new Uint8Array(32))), lastValidBlockHeight: 1150 }; }
  override async getBalance() { this.check(); return 1_000_000_000n; }
  override async getSignatureStatus(id: string) { this.check(); return this.silent ? null : (this.landed.get(id) ?? null); }
  override async sendTransaction(wire: Uint8Array) {
    this.check();
    const id = computeTransactionId(wire);
    this.sent.push(id);
    this.landed.set(id, { slot: 1, confirmations: 1, err: null, confirmationStatus: "confirmed" });
    return id;
  }
  override async confirm(id: string) {
    const status = await this.getSignatureStatus(id);
    if (!status) throw new RpcError("https://rpc.example/?key=secret timed out");
    return status;
  }
  override async call<T>(method: string): Promise<T> {
    this.check();
    if (method === "isBlockhashValid") return { value: true } as T;
    if (method === "getBlockHeight") return 1000 as T;
    if (method === "getMinimumBalanceForRentExemption") return 890_880 as T;
    return { absoluteSlot: 9, blockHeight: 8, epoch: 1, slotIndex: 1, slotsInEpoch: 10 } as T;
  }
  private check() { if (this.down) throw new Error("https://rpc.example/?key=secret"); }
}

export const receiptKey = deriveMlDsa65Keypair(seed(12));
export function stubFacilitator(rpc: EdgenetRpc, store: MemoryPaymentStore): Facilitator {
  const keypair = deriveMlDsa44Keypair(seed(11));
  return createFacilitator({ keys: { ephemeral: false, mldsa44: { ...agentFromKeypair(keypair), keypair }, mldsa65: receiptKey }, rpc, store, autoAirdrop: false });
}
