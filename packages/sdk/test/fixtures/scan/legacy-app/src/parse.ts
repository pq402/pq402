import { PublicKey } from "@solana/web3.js";
import nacl from "tweetnacl";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";

export function isV1(firstByte: number): boolean {
  return firstByte === 0x81;
}

export function signaturesEnd(signatures: Uint8Array[]): number {
  return 1 + signatures.length * 64;
}

export function checkLogin(message: Uint8Array, signature: Uint8Array, owner: PublicKey): boolean {
  if (signature.length !== 64) return false;
  return nacl.sign.detached.verify(message, signature, owner.toBytes());
}

export function canSign(address: PublicKey): boolean {
  return PublicKey.isOnCurve(address.toBytes());
}

export function tokenAccount(mint: PublicKey, owner: PublicKey): PublicKey {
  return getAssociatedTokenAddressSync(mint, owner);
}
