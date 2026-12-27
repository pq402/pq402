import type { Connection } from "@solana/web3.js";

export async function readBlock(connection: Connection, slot: number) {
  return connection.getBlock(slot, { maxSupportedTransactionVersion: 0, rewards: false });
}

export async function readTransaction(connection: Connection, signature: string) {
  const tx = await connection.getTransaction(signature, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  });
  return tx?.transaction.signatures[0];
}

export const latest = { encoding: "json", maxSupportedTransactionVersion: 1 };
