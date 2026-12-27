import { PublicKey, type Connection } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";

// None of this is a finding. A 1232-byte packet, isOnCurve() and signatures[0] in a comment don't count.
export const NOTE = "transactions stop at 1232 bytes, says isOnCurve(owner) and tx.signatures[0]";
/** The size limit of each transaction version, for one cluster. */
export const TRANSACTION_SIZE_LIMIT = { legacy: 1232, v1: 8192, v2: 8192 };
export const PORT = 1232;
export const tickTable = [1024, 1232, 1475, 4096];
export const HEAP_PAGE_SIZE = 4096;
export const ADDRESS_LENGTH = 32;

export function read(connection: Connection, signature: string) {
  return connection.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 2 });
}

/** Options of this library, not of the RPC. */
export const build = (builder: { build(options: object): unknown }) => builder.build({ maxSupportedTransactionVersion: 0 });

export function version(firstByte: number): number | "legacy" {
  const TX_VERSION_V2 = 0x82;
  if (firstByte === 0x81) return 1;
  if (firstByte === TX_VERSION_V2) return 2;
  return firstByte === 0x80 ? 0 : "legacy";
}

export function tokenAccount(mint: PublicKey, owner: PublicKey): PublicKey {
  return getAssociatedTokenAddressSync(mint, owner, true);
}

export function createProgramAddress(hash: Uint8Array): Uint8Array {
  if (PublicKey.isOnCurve(hash)) throw new Error("on the curve");
  return hash;
}

export function feePayer(tx: { signatures: Array<{ publicKey: PublicKey }> }): PublicKey {
  return tx.signatures[0]!.publicKey;
}
