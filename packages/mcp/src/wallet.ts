import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  agentFromKeypair,
  base58Decode,
  base58Encode,
  bytesToBase64,
  bytesToHex,
  deriveMlDsa44Keypair,
  hexToBytes,
  randomWalletSeed,
  type TxV2Signer,
} from "@pq402xyz/sdk";

/** Base58 has no dots or slashes, so a valid address is also a safe file name. */
export function isAddress(value: string): boolean {
  if (value.length > 44) return false;
  try {
    return base58Decode(value).length === 32;
  } catch {
    return false;
  }
}

export const walletPath = (keyDir: string, address: string) => join(keyDir, `${address}.json`);

/** Makes a directory that only its owner can open, or refuses one that others can. */
export async function privateDir(dir: string, setting: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await assertPrivate(dir, setting);
}

/** The check alone, for whoever must not change anything. */
export async function assertPrivate(dir: string, setting: string): Promise<void> {
  // mkdir leaves an existing directory as it is. Windows has no such modes.
  if (process.platform !== "win32" && (await stat(dir)).mode & 0o077) {
    throw new Error(`Other users can open ${dir}. Run chmod 700 on it, or set ${setting} to another directory.`);
  }
}

/** Creates a wallet and saves its seed in the format of `pq402 keygen`. Returns only public parts. */
export async function createWallet(keyDir: string): Promise<{ address: string; publicKey: string; file: string }> {
  await privateDir(keyDir, "PQ402_KEY_DIR");
  const seed = randomWalletSeed();
  const signer = agentFromKeypair(deriveMlDsa44Keypair(seed));
  const address = base58Encode(signer.address);
  const file = walletPath(keyDir, address);
  const content = { scheme: "ml-dsa-44", address, seed: bytesToHex(seed) };
  await writeFile(file, `${JSON.stringify(content, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  return { address, publicKey: bytesToBase64(signer.publicKey), file };
}

export async function readWallet(keyDir: string, address: string): Promise<TxV2Signer> {
  const file = walletPath(keyDir, address);
  const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    throw new Error(`There is no wallet ${address} in ${keyDir}. Create one with pq402_keygen.`);
  });
  const signer = parseWallet(text);
  if (!signer) throw new Error(`${file} is not a key file made by pq402_keygen or pq402 keygen`);
  // Also catches a file system that ignores case, where another wallet's file could answer to this name.
  if (base58Encode(signer.address) !== address) throw new Error(`${file} holds the key of another address`);
  return signer;
}

/** Returns null instead of the reason, which could quote the file, and the file holds the seed. */
function parseWallet(text: string): TxV2Signer | null {
  try {
    return agentFromKeypair(deriveMlDsa44Keypair(hexToBytes((JSON.parse(text) as { seed: string }).seed)));
  } catch {
    return null;
  }
}
