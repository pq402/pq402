# What version 2 transactions change in wallets, indexers and apps

Solana plans a new transaction format, version 2. Its signers can use ML-DSA-44, a post-quantum signature scheme, and not only Ed25519. Version 2 isn't active on Mainnet yet, and its rules can still change.

In short:

- **Existing transactions and wallets keep working.** Legacy, version 0 and version 1 transactions don't change, and neither do Ed25519 addresses.
- **Code that reads other people's transactions has to change.** One version 2 transaction makes a whole block unreadable for a client that asks for version 1 at most.
- **A signature is no longer always 64 bytes**, and the first signature is no longer a safe transaction ID.
- **An ML-DSA-44 wallet's address looks like a program's address.** It is off the Ed25519 curve, so many address checks and token account helpers refuse it.
- **If you only send your own legacy, version 0 or version 1 transactions, and never read others,** cases 5 and 6 can still affect you: someone may ask you to pay an ML-DSA-44 wallet.

## What is live, merged and still a draft

Checked on 31 December 2026.

| What | State | Date | Source |
|---|---|---|---|
| Version 1, up to 4,096 bytes | **Live** on Mainnet, Devnet and Testnet | Mainnet: 15 September 2026 | [Solana](https://solana.com/upgrades/larger-transaction-sizes), [SIMD-0385](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0385-transaction-v1.md) (status: Activated) |
| Version 2, typed signatures and ML-DSA-44 | **Merged, not active.** No feature gate for Mainnet. Target: February 2027 | Merged 17 December 2026 | [SIMD-0759](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md) (status: Idea), [Solana](https://solana.com/upgrades/post-quantum-transaction-signing) |
| 8,192-byte limit | **Draft.** Target: January 2027 | Merged as a draft 30 November 2026 | [SIMD-0742](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0742-increase-txv1-size-limit.md) (status: Draft), [timeline](https://solana.com/news/solana-accelerates-post-quantum-roadmap-to-february-including-consensus) |
| 12,288-byte limit | **Open pull request.** Target: February 2027 | Opened 23 December 2026 | [SIMD-0791](https://github.com/solana-foundation/solana-improvement-documents/pull/791), same timeline |
| Transaction ID made from the message | **Draft** | 17 December 2026 | [sRFC discussion 19](https://github.com/solana-foundation/SRFCs/discussions/19) |
| How RPC methods use that ID | **Open pull request** | Opened 18 December 2026 | [RPC spec 120](https://github.com/solana-rpc/specs/pull/120) |
| Edgenet, a test cluster with version 2 and 8,192 bytes | **Running**, and temporary | This run began 23 December 2026, with a planned life of 14 days | [Edgenet](https://edgenet.solana.com/info.json) |

Two of these are easy to misread:

- **"Accepted".** Solana's page says that the merge of SIMD-0759 "means it is accepted for implementation". The header of the proposal itself still says `Idea`, not `Accepted`, which is a separate status in the [SIMD process](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0001-simd-process.md).
- **8,192 bytes.** This isn't part of version 2. SIMD-0759 gives version 2 the same limit as version 1, which is 4,096 bytes today. Solana's page on the [larger limit](https://solana.com/upgrades/doubling-transaction-sizes) still says "Not scheduled", while the later timeline names January 2027.

**Libraries.** The stable releases of `@solana/kit` (8.7.0) and `@solana/web3.js` (3.2.1 and 1.99.0) don't read version 2. Both projects publish test builds that do, under the npm tag `experimental`. Their interfaces can change.

## The format in one minute

Version 2 is laid out like version 1, with two differences: the first byte is `0x82`, and each signature starts with a byte that names its scheme.

| Scheme | Algorithm | Bump | Public key | Signature | Total |
|---|---|---:|---:|---:|---:|
| `0x00` | Ed25519 | none | none | 64 | 65 bytes |
| `0x01` | ML-DSA-44 | 1 | 1,312 | 2,420 | 3,734 bytes |

An address stays 32 bytes. For ML-DSA-44 it is a program-derived address of the System Program, made from a hash of the public key. Source: [SIMD-0759](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md).

Several fixes below need to find where the message ends and read what follows. This small reader does that for versions 1 and 2. **It only reads.** It doesn't check signatures, or every rule that a validator applies. Once your library can read version 2, use the library.

```ts
// reader.ts
export type TypedSignature = {
  scheme: number;
  address: Uint8Array;
  bump?: number;
  publicKey?: Uint8Array;
  signature: Uint8Array;
};

export function readTransaction(tx: Uint8Array) {
  let at = 0;
  const take = (length: number) => {
    if (at + length > tx.length) throw new Error("Transaction is cut off");
    return tx.subarray(at, (at += length));
  };
  const u8 = () => take(1)[0]!;
  const uint = (length: number) => take(length).reduceRight((sum, byte) => sum * 256n + BigInt(byte), 0n);

  const version = u8();
  if (version !== 0x81 && version !== 0x82) throw new Error("Not a version 1 or 2 transaction");
  const signers = u8();
  take(2); // read-only counts
  const mask = Number(uint(4));
  if (mask > 0b11111) throw new Error("Unknown config bit");
  if ((mask & 0b11) === 0b01 || (mask & 0b11) === 0b10) throw new Error("Half a priority fee");
  take(32); // recent blockhash
  const instructionCount = u8();
  const addresses = Array.from({ length: u8() }, () => take(32));
  if (signers === 0 || signers > addresses.length) throw new Error("Wrong number of signers");

  // A value that isn't set is zero in versions 1 and 2, except the heap.
  const config = {
    priorityFeeLamports: mask & 0b11 ? uint(8) : 0n,
    computeUnitLimit: mask & 0b100 ? Number(uint(4)) : 0,
    loadedAccountsBytes: mask & 0b1000 ? Number(uint(4)) : 0,
    heapBytes: mask & 0b10000 ? Number(uint(4)) : 32_768,
  };
  const headers = Array.from({ length: instructionCount }, () => ({
    program: u8(), accounts: u8(), data: Number(uint(2)),
  }));
  for (const header of headers) take(header.accounts + header.data);
  const message = tx.subarray(0, at);

  const signatures = addresses.slice(0, signers).map((address): TypedSignature => {
    const scheme = version === 0x82 ? u8() : 0;
    if (scheme === 0) return { scheme, address, signature: take(64) };
    if (scheme === 1) return { scheme, address, bump: u8(), publicKey: take(1_312), signature: take(2_420) };
    throw new Error(`Unknown signature scheme ${scheme}`);
  });
  if (at !== tx.length) throw new Error("Bytes left over after the signatures");
  return { version: version & 0x7f, message, config, signatures };
}
```

## 1. Block and transaction reads stop at version 1

**Who:** indexers, explorers, webhooks, and apps that watch for payments.

Today:

```ts
// blocks-today.ts
type Rpc = (method: string, params: unknown[]) => Promise<any>;

export const readBlock = (rpc: Rpc, slot: number) =>
  rpc("getBlock", [slot, { encoding: "base64", maxSupportedTransactionVersion: 1 }]);
```

**Why it breaks.** The number is the highest version your client can read. It isn't a filter. If a block has one transaction above it, the whole call fails with error `-32015` and you get none of the block. An indexer that retries the same block stops there.

**Fix.** Ask for 2 once your decoder can read it. Until then, record the slot and go on, so that you can read it again later. Any other error still has to stop you.

```ts
// blocks-fix.ts
type Rpc = (method: string, params: unknown[]) => Promise<any>;

/** `highest` is the highest version that your own decoder can read. */
export async function readBlock(rpc: Rpc, slot: number, highest: 1 | 2) {
  try {
    const block = await rpc("getBlock", [slot, { encoding: "base64", maxSupportedTransactionVersion: highest }]);
    return { slot, block };
  } catch (error) {
    if ((error as { code?: number }).code !== -32015) throw error;
    return { slot, unreadable: true as const }; // store the slot, and read it again after the update
  }
}
```

A request with `transactionDetails` set to `signatures` or `none` doesn't fail on the version.

Source: [`getBlock`](https://solana.com/docs/rpc/http/getblock), [Solana on reading version 2](https://solana.com/upgrades/post-quantum-transaction-signing). `getTransaction` follows the same rule.

## 2. Version checks treat 0x82 as something else

**Who:** parsers, wallets, relayers, and anything that decodes raw bytes.

Today:

```ts
// version-today.ts
export const versionOf = (tx: Uint8Array) => (tx[0] === 0x81 ? 1 : "legacy or 0");
```

**Why it breaks.** Versions 1 and 2 put the version in the first byte. Legacy and version 0 start with the number of signatures. A parser that knows only `0x81` takes `0x82` for such a number, and reads the rest wrongly. `VersionedTransaction.deserialize` in `@solana/web3.js` 1.99.0 does this, and ends with "Reached end of buffer unexpectedly", which says nothing about the version. `@solana/kit` 8.7.0 also refuses, but names the version.

**Fix.** Name every version you know, and refuse the others by name.

```ts
// version-fix.ts
export function versionOf(tx: Uint8Array): "legacy" | 0 | 1 | 2 {
  const first = tx[0] ?? 0;
  if (first === 0x81) return 1;
  if (first === 0x82) return 2;
  if (first === 0 || first >= 0x80) throw new Error(`Unknown transaction format 0x${first.toString(16)}`);
  const message = tx[1 + first * 64]; // legacy and version 0: the signatures come first
  if (message === undefined) throw new Error("Transaction is cut off");
  if (message < 0x80) return "legacy";
  if (message === 0x80) return 0;
  throw new Error(`Unknown message version ${message & 0x7f}`);
}
```

Source: [SIMD-0759, Transaction format](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md#transaction-format), [SIMD-0385, VersionByte](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0385-transaction-v1.md#versionbyte).

## 3. Signatures are assumed to be 64 bytes

**Who:** parsers, databases, message queues and validation code.

Today:

```ts
// signatures-today.ts
/** Works for version 1, where the signatures are the last bytes. */
export function signaturesOf(tx: Uint8Array): Uint8Array[] {
  const count = tx[1]!;
  const start = tx.length - count * 64;
  return Array.from({ length: count }, (_, i) => tx.slice(start + i * 64, start + (i + 1) * 64));
}
```

**Why it breaks.** An Ed25519 signature takes 65 bytes in version 2, with its scheme. An ML-DSA-44 signature takes 3,734 bytes, with its scheme, bump and public key. The code above doesn't throw. It returns 64 bytes from the middle of a signature.

**Fix.** Read the message to its end, then take each length from its scheme.

```ts
// signatures-fix.ts
import { readTransaction } from "./reader.ts";

export const signaturesOf = (tx: Uint8Array) => readTransaction(tx).signatures;
```

Look for the same assumption in places that aren't parsers:

- A database column such as `VARCHAR(88)` or `BINARY(64)`. On Edgenet, the JSON form of a version 2 transaction has the whole typed signature in `signatures`, which is about 5,100 base58 characters for ML-DSA-44.
- A type such as `[u8; 64]` for "a signature", and generated code for gRPC streams.
- An array of signatures without the scheme. Store the scheme next to each one.

Source: [SIMD-0759, Signature schemes](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md#signature-schemes).

## 4. The first signature is used as the transaction ID

**Who:** everyone who stores, links to, or looks up transactions, and above all code that credits a payment once.

Today:

```ts
// id-today.ts
import bs58 from "bs58";

export const transactionId = (signatures: Uint8Array[]) => bs58.encode(signatures[0]!);
```

**Why it breaks.** SIMD-0759 says that RPC providers and indexers should no longer assume that the first signature is 64 bytes, "or that it uniquely identifies the transaction". ML-DSA signing uses fresh randomness by default. The same key can therefore sign the same message twice and get two valid signatures. If you count payments by signature, one payment can look like two.

**Fix.** Put the ID behind one function. **The formula for version 2 is from a draft and can change.** It hashes the message, so signing again gives the same ID. Edgenet uses it today.

```ts
// id-fix.ts
import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import bs58 from "bs58";
import { readTransaction } from "./reader.ts";
import { versionOf } from "./version-fix.ts";

/** Draft: https://github.com/solana-foundation/SRFCs/discussions/19 */
const PREFIX = new TextEncoder().encode("solana-tx-message-v1");

export function transactionId(tx: Uint8Array): string {
  const version = versionOf(tx);
  if (version === 2) {
    return bytesToHex(blake3.create().update(PREFIX).update(readTransaction(tx).message).digest());
  }
  const first = version === 1 ? readTransaction(tx).signatures[0]!.signature : tx.subarray(1, 65);
  return bs58.encode(first);
}

/** For input checks. An ID in hex can have a 0, which base58 doesn't. */
export const looksLikeTransactionId = (text: string) =>
  /^[0-9a-f]{64}$/.test(text) || /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(text);
```

- The draft proposes the same formula for every version. The function above keeps today's ID for legacy, version 0 and version 1, because that is what RPC servers use now.
- If you can, take the ID that the RPC returns and store it as text without a fixed length.
- On Edgenet, `getBlock` with `transactionDetails: "signatures"` returns another form: base58 of the 32-byte ID followed by 32 bytes of `0xff`. It looks like an old signature, and it isn't one.

Source: [SIMD-0759, Impact](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md#impact), [sRFC discussion 19](https://github.com/solana-foundation/SRFCs/discussions/19), [RPC spec 120](https://github.com/solana-rpc/specs/pull/120), [FIPS 204](https://csrc.nist.gov/pubs/fips/204/final).

## 5. Addresses off the curve are refused

**Who:** wallets, exchanges, payment forms and address books.

Today:

```ts
// address-today.ts
import { PublicKey } from "@solana/web3.js";

export function checkRecipient(address: PublicKey) {
  if (!PublicKey.isOnCurve(address.toBytes())) throw new Error("This is a program address, not a wallet");
}
```

**Why it breaks.** An ML-DSA-44 address must be off the curve, so that no Ed25519 key can sign for it. The check refuses every ML-DSA-44 wallet. Off the curve used to mean "no private key". Now it means "no Ed25519 key".

**Fix.** Don't decide from the curve alone. From 32 bytes you can't tell an ML-DSA-44 wallet from a program's address, and the account doesn't record which it is. The owner can show you the public key and bump, and you can derive the address from them.

```ts
// address-fix.ts
import { sha256 } from "@noble/hashes/sha2.js";
import { PublicKey, SystemProgram } from "@solana/web3.js";

export type MlDsa44Key = { publicKey: Uint8Array; bump: number };

export function belongsToKey(address: PublicKey, { publicKey, bump }: MlDsa44Key): boolean {
  if (publicKey.length !== 1_312 || !Number.isInteger(bump) || bump < 0 || bump > 255) return false;
  const seeds = [new TextEncoder().encode("typed-signer"), Uint8Array.of(1), sha256(publicKey), Uint8Array.of(bump)];
  try {
    return PublicKey.createProgramAddressSync(seeds, SystemProgram.programId).equals(address);
  } catch {
    return false; // this bump gives an address on the curve, which isn't allowed
  }
}

export function kindOf(address: PublicKey, key?: MlDsa44Key): "ed25519" | "ml-dsa-44" | "unknown" {
  if (PublicKey.isOnCurve(address.toBytes())) return "ed25519";
  return key && belongsToKey(address, key) ? "ml-dsa-44" : "unknown";
}
```

- For `unknown`, warn and ask. Don't refuse, and don't call it a program.
- `belongsToKey` shows that the address was made from this key. It doesn't show that the person has the secret key. Only a signature does.
- `ed25519` means that the address can be an Ed25519 key. It doesn't prove that somebody holds it.

Source: [SIMD-0759, Why the address must be off-curve](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md#why-the-address-must-be-off-curve).

## 6. Token account helpers throw

**Who:** anything that sends tokens to a wallet address.

Today:

```ts
// token-today.ts
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import type { PublicKey } from "@solana/web3.js";

export const tokenAccountOf = (mint: PublicKey, owner: PublicKey) => getAssociatedTokenAddressSync(mint, owner);
```

**Why it breaks.** In `@solana/spl-token` 0.4.15 this function throws `TokenOwnerOffCurveError` for an owner that is off the curve, unless its third argument, `allowOwnerOffCurve`, is `true`.

**Fix.** Pass `true` when you know that the address is a wallet. The check exists to stop tokens from going to an address that nobody controls, such as another token account, so don't switch it off everywhere.

```ts
// token-fix.ts
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import type { PublicKey } from "@solana/web3.js";
import { belongsToKey, type MlDsa44Key } from "./address-fix.ts";

/** Without a key that matches, an owner off the curve is still refused. */
export const tokenAccountOf = (mint: PublicKey, owner: PublicKey, key?: MlDsa44Key) =>
  getAssociatedTokenAddressSync(mint, owner, key !== undefined && belongsToKey(owner, key));
```

- If the user confirmed the address in some other way, that can take the place of the key.
- For a Token-2022 mint, pass its program ID as the fourth argument, as you do today.
- `findAssociatedTokenPda` in `@solana-program/token` (read in 0.16.1 and 0.19.0) has no curve check. It works for these wallets, and also for a wrong address, so check the owner yourself.
- `assertValidTokenTransferDestination` in `@solana-program/token` 0.19.0 checks a recipient before a transfer. It allows one off the curve by default, and refuses it only with `allowOffCurve: false`, so leave that out for ML-DSA-44 wallets.

Source: [the helper's code](https://github.com/solana-program/token-2022/blob/main/clients/js-legacy/src/state/mint.ts), [SIMD-0759, Typed signer addresses](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md#typed-signer-addresses).

## 7. Size limits are fixed numbers

**Who:** transaction builders, relayers, RPC proxies, and queues with a maximum message size.

Today:

```ts
// size-today.ts
export function checkSize(tx: Uint8Array) {
  if (tx.length > 1_232) throw new Error("Transaction too large");
}
```

**Why it breaks.** 1,232 bytes is the limit of legacy and version 0 only. One ML-DSA-44 signature with its key takes 3,734 bytes, so no transaction that has one fits.

**Fix.** Choose the limit by version. Make the larger number a setting for each cluster, because it is due to change.

```ts
// size-fix.ts
import { versionOf } from "./version-fix.ts";

/** `large` is the cluster's limit for versions 1 and 2: 4,096 on Mainnet today, 8,192 on Edgenet. */
export function checkSize(tx: Uint8Array, large: number) {
  const version = versionOf(tx);
  const limit = version === 1 || version === 2 ? large : 1_232;
  if (tx.length > limit) throw new Error(`Transaction has ${tx.length} bytes, and the limit is ${limit}`);
}
```

- With 4,096 bytes, one ML-DSA-44 signer leaves 362 bytes for the message. Two don't fit: they take 7,468 bytes. Two need the draft 8,192-byte limit.
- In base64, 4,096 bytes are 5,464 characters and 8,192 bytes are 10,924. Check request limits in proxies too.
- Versions 1 and 2 have no address lookup tables. Each address takes 32 bytes in the message.

Source: [SIMD-0385, Transaction Constraints](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0385-transaction-v1.md#transaction-constraints), [SIMD-0759, Transaction size](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md#transaction-size), [SIMD-0742](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0742-increase-txv1-size-limit.md).

## 8. Fees and compute limits are read from instructions

**Who:** fee sponsors, relayers, indexers and wallets that show a fee. **This already matters for version 1, which is live.**

Today:

```ts
// fee-today.ts
type Instruction = { programId: string; data: Uint8Array };

/** The compute unit price from the Compute Budget program, in millionths of a lamport. */
export function priorityPrice(instructions: Instruction[]): bigint {
  const found = instructions.find(
    (i) => i.programId === "ComputeBudget111111111111111111111111111111" && i.data[0] === 3,
  );
  return found ? new DataView(found.data.buffer, found.data.byteOffset).getBigUint64(1, true) : 0n;
}
```

**Why it breaks.** Versions 1 and 2 put these values in the message, and ignore Compute Budget instructions. This code finds no price and returns 0, whatever the real fee is. A sponsor with a fee cap would then approve any priority fee.

**Fix.** For versions 1 and 2, read the message.

```ts
// fee-fix.ts
import { readTransaction } from "./reader.ts";

/** Lamports for the whole transaction, not a price for each compute unit. */
export const priorityFeeLamports = (tx: Uint8Array) => readTransaction(tx).config.priorityFeeLamports;
```

When you build version 1 or 2, set the compute unit limit and the loaded accounts limit. If you leave them out they are 0, and the transaction fails.

Source: [SIMD-0385, TransactionConfigMask](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0385-transaction-v1.md#transactionconfigmask), [Solana on version 1](https://solana.com/upgrades/larger-transaction-sizes).

## 9. Signatures are checked with Ed25519 and the address

**Who:** relayers, co-signers, and servers that check a transaction before they send it.

Today:

```ts
// verify-today.ts
import { ed25519 } from "@noble/curves/ed25519.js";

export const verify = (message: Uint8Array, signature: Uint8Array, address: Uint8Array) =>
  ed25519.verify(signature, message, address);
```

**Why it breaks.** The address of an ML-DSA-44 signer is a hash, not its key, and the signature isn't an Ed25519 signature. Depending on the library, the check returns `false` or throws.

**Fix.** Choose the check by scheme. For ML-DSA-44, first derive the address from the key that came with the signature. Without that step, anyone could attach a key of their own. The address is also the context of the signature.

```ts
// verify-fix.ts
import { ed25519 } from "@noble/curves/ed25519.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { PublicKey } from "@solana/web3.js";
import { belongsToKey } from "./address-fix.ts";
import { readTransaction } from "./reader.ts";

export function verifyTransaction(tx: Uint8Array): boolean {
  const { message, signatures } = readTransaction(tx);
  return signatures.every(({ scheme, address, bump, publicKey, signature }) => {
    if (scheme === 0) return ed25519.verify(signature, message, address, { zip215: false });
    if (!publicKey || bump === undefined) return false;
    return (
      belongsToKey(new PublicKey(address), { publicKey, bump }) &&
      ml_dsa44.verify(signature, message, publicKey, { context: address })
    );
  });
}
```

**Sign-in and signed messages aren't covered.** SIMD-0759 defines signatures of transactions only. We found no agreed format for an ML-DSA-44 wallet to sign a login or a text. There is an [experiment](https://github.com/solana-foundation/solana-web3.js/pull/4181) in `@solana/web3.js`. Until there is a standard, keep the scheme and the public key next to the signature in your own API, and don't assume that the address is the key.

Source: [SIMD-0759, Signature verification](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md#signature-verification).

## 10. Apps and wallets don't agree on version 2

**Who:** wallets, wallet adapters, and apps that build transactions for a connected wallet.

Today:

```ts
// wallet-today.ts
type Version = "legacy" | 0 | 1 | 2;

export const chooseVersion = (supported: readonly Version[]) => (supported.includes(1) ? 1 : 0);
```

**Why it breaks.** An ML-DSA-44 signer can sign only version 2. This app builds version 1 or 0, and the wallet has to refuse it. In `@solana/wallet-standard-features` 1.5.0, the type of `supportedTransactionVersions` also ends at 1.

**Fix.** Let the signer decide, and say clearly when it can't work.

```ts
// wallet-fix.ts
type Version = "legacy" | 0 | 1 | 2;

export function chooseVersion(supported: readonly Version[], signer: "ed25519" | "ml-dsa-44"): Version {
  if (signer === "ml-dsa-44") {
    if (supported.includes(2)) return 2;
    throw new Error("This account needs version 2 transactions, and the wallet doesn't support them yet");
  }
  return supported.includes(1) ? 1 : supported.includes(0) ? 0 : "legacy";
}
```

- **Wallets:** list 2 only when the wallet can really show and sign version 2. Apps start to send it as soon as you do.
- **Apps:** use the account's `address`. Don't build the address from its `publicKey`: an ML-DSA-44 key has 1,312 bytes, and `new PublicKey()` throws for it.
- How a wallet tells an app which scheme an account uses isn't settled. [A proposal for Wallet Standard](https://github.com/anza-xyz/wallet-standard/pull/103) was closed without a merge in December 2026.

Source: [SIMD-0759, Backwards Compatibility](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md#backwards-compatibility).

## Onchain programs

Most programs need no change: an ML-DSA-44 signer is an ordinary signer. We have no tested code for this section. Look for these two cases:

- **A program that refuses signers off the curve** also refuses every ML-DSA-44 signer. Check `is_signer`, and leave the curve out. [Solana names this exception](https://solana.com/upgrades/post-quantum-transaction-signing).
- **A program that needs an Ed25519 program instruction** can't get one from an ML-DSA-44 key, and SIMD-0759 adds no program like it. Where you can, let the wallet sign the transaction itself.

## What doesn't change

From [SIMD-0759](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md):

- Legacy, version 0 and version 1 transactions, with their encoding and size limits.
- The length of an address, program-derived addresses, account locks, and calls between programs.
- The fee for each signature. An ML-DSA-44 signature counts as one.
- Existing accounts. An Ed25519 address doesn't become post-quantum. Its owner has to move the funds to a new address.

## A short test plan

1. Search your code for `1232`, `64`, `88`, `0x81`, `isOnCurve`, `allowOwnerOffCurve`, `signatures[0]` and `maxSupportedTransactionVersion`.
2. Give your parser a version 2 transaction. It should read it, or refuse it by name. [`transaction-v2.json`](../spec/vectors/transaction-v2.json) has valid and invalid ones.
3. Give your indexer a block with a version 2 transaction in it, and check that it goes on to the next one.
4. Send the same message with two different ML-DSA-44 signatures, and check that you count it once.
5. Send tokens to an address off the curve, and check what your user sees.
6. Read the table at the top again before you ship. The drafts can change.

The code was run on 31 December 2026 with Node.js 24.10, `@solana/web3.js` 1.99.0, `@solana/spl-token` 0.4.15, `@noble/curves` 2.5.2, `@noble/hashes` 2.5.1, `@noble/post-quantum` 0.8.1 and `bs58` 4.0.1.

To search a repository for most of these patterns, there is the [readiness scanner](READINESS-SCAN.md) in this repository.
