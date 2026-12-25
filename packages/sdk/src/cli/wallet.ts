import { readFile, writeFile } from "node:fs/promises";
import {
  agentFromKeypair,
  base58Encode,
  bytesToHex,
  deriveMlDsa44Keypair,
  hexToBytes,
  randomWalletSeed,
  type TxV2Signer,
} from "../index.js";
import { CliError, errorText, EXIT } from "./io.js";

export interface Wallet {
  address: string;
  signer: TxV2Signer;
}

function walletFromSeed(seed: Uint8Array): Wallet {
  const signer = agentFromKeypair(deriveMlDsa44Keypair(seed));
  return { signer, address: base58Encode(signer.address) };
}

export async function createWalletFile(path: string): Promise<Wallet> {
  const seed = randomWalletSeed();
  const wallet = walletFromSeed(seed);
  const content = { scheme: "ml-dsa-44", address: wallet.address, seed: bytesToHex(seed) };
  try {
    // "wx" fails if anything is already there, so an existing key is never lost.
    await writeFile(path, `${JSON.stringify(content, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  } catch (error) {
    const exists = (error as NodeJS.ErrnoException).code === "EEXIST";
    throw new CliError(EXIT.usage, exists ? `${path} already exists. Choose another file with --out.` : errorText(error));
  }
  return wallet;
}

export async function readWalletFile(path: string): Promise<Wallet> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    throw new CliError(EXIT.usage, errorText(error));
  }
  let wallet: Wallet;
  let saved: { address?: unknown };
  try {
    const parsed = JSON.parse(text) as { address?: unknown; seed: string };
    saved = parsed;
    wallet = walletFromSeed(hexToBytes(parsed.seed));
  } catch {
    // The reason could quote the file, and the file holds the seed.
    throw new CliError(EXIT.usage, `${path} is not a key file made by pq402 keygen`);
  }
  if (saved.address !== wallet.address) throw new CliError(EXIT.usage, `${path} is damaged: its address and seed don't match`);
  return wallet;
}
