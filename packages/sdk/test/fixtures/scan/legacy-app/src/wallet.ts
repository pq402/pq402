import { Ed25519Program, Keypair, type TransactionVersion } from "@solana/web3.js";

export class Wallet {
  readonly supportedTransactionVersions: ReadonlySet<TransactionVersion> = new Set(["legacy", 0, 1]);
  readonly keypair = Keypair.generate();

  approve(message: Uint8Array, signature: Uint8Array) {
    return Ed25519Program.createInstructionWithPublicKey({ publicKey: this.keypair.publicKey.toBytes(), message, signature });
  }
}
