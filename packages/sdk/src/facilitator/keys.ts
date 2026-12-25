import { base64ToBytes, bytesToBase64 } from "../bytes.js";
import {
  ML_DSA44_SECRET_KEY_LEN,
  ML_DSA65_SECRET_KEY_LEN,
} from "../constants.js";
import {
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  generateMlDsa44Keypair,
  generateMlDsa65Keypair,
  mlDsa44PublicKeyFromSecret,
  mlDsa65PublicKeyFromSecret,
  randomWalletSeed,
  type MlDsaKeypair,
} from "../crypto/mldsa.js";
import { findTypedSignerAddress } from "../solana/address.js";
import { signerFromKeypair, type TxV2Signer } from "../solana/txv2.js";

export interface FacilitatorKeys {
  mldsa44: TxV2Signer & { keypair: MlDsaKeypair };
  mldsa65: MlDsaKeypair;
  ephemeral: boolean;
}

interface GlobalKeys {
  __pq402EphemeralKeys?: FacilitatorKeys;
}

function env(name: string): string | undefined {
  if (typeof process === "undefined" || !process.env) return undefined;
  const value = process.env[name];
  return value && value.trim() ? value.trim() : undefined;
}

function decodeSeed(value: string, label: string): Uint8Array {
  const bytes = base64ToBytes(value);
  if (bytes.length !== 32) throw new Error(`${label} must be base64 of 32 bytes`);
  return bytes;
}

function loadMlDsa44(): { keypair: MlDsaKeypair; ephemeral: boolean } {
  const seed = env("PQ402_MLDSA44_SEED");
  if (seed) return { keypair: deriveMlDsa44Keypair(decodeSeed(seed, "PQ402_MLDSA44_SEED")), ephemeral: false };
  const secret = env("PQ402_MLDSA44_SECRET_KEY");
  if (secret) {
    const secretKey = base64ToBytes(secret);
    if (secretKey.length !== ML_DSA44_SECRET_KEY_LEN) {
      throw new Error(`PQ402_MLDSA44_SECRET_KEY must be base64 of ${ML_DSA44_SECRET_KEY_LEN} bytes`);
    }
    return {
      keypair: { secretKey, publicKey: mlDsa44PublicKeyFromSecret(secretKey) },
      ephemeral: false,
    };
  }
  return { keypair: deriveMlDsa44Keypair(randomWalletSeed()), ephemeral: true };
}

function loadMlDsa65(): { keypair: MlDsaKeypair; ephemeral: boolean } {
  const seed = env("PQ402_MLDSA65_SEED");
  if (seed) return { keypair: deriveMlDsa65Keypair(decodeSeed(seed, "PQ402_MLDSA65_SEED")), ephemeral: false };
  const secret = env("PQ402_MLDSA65_SECRET_KEY");
  if (secret) {
    const secretKey = base64ToBytes(secret);
    if (secretKey.length !== ML_DSA65_SECRET_KEY_LEN) {
      throw new Error(`PQ402_MLDSA65_SECRET_KEY must be base64 of ${ML_DSA65_SECRET_KEY_LEN} bytes`);
    }
    return {
      keypair: { secretKey, publicKey: mlDsa65PublicKeyFromSecret(secretKey) },
      ephemeral: false,
    };
  }
  return { keypair: generateMlDsa65Keypair(randomWalletSeed()), ephemeral: true };
}

export function loadFacilitatorKeys(): FacilitatorKeys {
  const loaded44 = loadMlDsa44();
  const loaded65 = loadMlDsa65();
  if (!loaded44.ephemeral && !loaded65.ephemeral) {
    return pack(loaded44.keypair, loaded65.keypair, false);
  }

  const globalState = globalThis as typeof globalThis & GlobalKeys;
  if (!globalState.__pq402EphemeralKeys) {
    const mldsa44 = loaded44.ephemeral ? deriveMlDsa44Keypair(randomWalletSeed()) : loaded44.keypair;
    const mldsa65 = loaded65.ephemeral ? generateMlDsa65Keypair(randomWalletSeed()) : loaded65.keypair;
    globalState.__pq402EphemeralKeys = pack(mldsa44, mldsa65, loaded44.ephemeral || loaded65.ephemeral);
    if (loaded44.ephemeral || loaded65.ephemeral) {
      console.warn(
        "[pq402] Facilitator key env vars are unset; using an ephemeral in-process keypair. Set PQ402_MLDSA44_SEED and PQ402_MLDSA65_SEED for a stable hosted facilitator.",
      );
    }
  }
  return globalState.__pq402EphemeralKeys;
}

function pack(mldsa44: MlDsaKeypair, mldsa65: MlDsaKeypair, ephemeral: boolean): FacilitatorKeys {
  const signer = signerFromKeypair(mldsa44);
  return {
    mldsa44: { ...signer, keypair: mldsa44 },
    mldsa65,
    ephemeral,
  };
}

export function exportKeyMaterial(keys: FacilitatorKeys): {
  mldsa44Address: string;
  mldsa44PublicKey: string;
  mldsa65PublicKey: string;
  bump: number;
} {
  const derived = findTypedSignerAddress(keys.mldsa44.publicKey);
  return {
    mldsa44Address: derived.addressBase58,
    mldsa44PublicKey: bytesToBase64(keys.mldsa44.publicKey),
    mldsa65PublicKey: bytesToBase64(keys.mldsa65.publicKey),
    bump: derived.bump,
  };
}

export { generateMlDsa44Keypair };
