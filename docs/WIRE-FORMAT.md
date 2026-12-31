# Wire format

The exact bytes of a PQ402 payment. It is a Solana TransactionV2 with two ML-DSA-44 signers and no Ed25519 signer.

The format comes from two Solana proposals. PQ402 follows them and adds only the restrictions described under [Verification](#verification).

- [SIMD-0385](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0385-transaction-v1.md) defines the message layout.
- [SIMD-0759](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md) defines version `0x82`, typed signatures and typed signer addresses. It was merged on 17 December 2026. Solana says that makes it [accepted for implementation](https://solana.com/upgrades/post-quantum-transaction-signing) in Solana 3.0, while the proposal's own status is still "Idea". It isn't active on Mainnet, so the format can still change. [TRANSACTION-V2.md](TRANSACTION-V2.md) lists what it changes in other code.

Code: [`txv2.ts`](../packages/sdk/src/solana/txv2.ts), [`address.ts`](../packages/sdk/src/solana/address.ts), [`txid.ts`](../packages/sdk/src/solana/txid.ts). All integers are little-endian.

## Size

| Part | Recipient is the facilitator | Separate recipient |
|---|---:|---:|
| Message | 164 | 196 |
| Typed signature 0, facilitator | 3,734 | 3,734 |
| Typed signature 1, payer | 3,734 | 3,734 |
| **Total** | **7,632** | **7,664** |
| Left under the 8,192-byte cap | 560 | 528 |

The two signatures take 2 × 3,734 = 7,468 bytes. The 32-byte difference is one more account address.

The 8,192-byte cap is what Edgenet accepts, as proposed in [SIMD-0742](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0742-increase-txv1-size-limit.md), a draft. Under the 4,096-byte limit of SIMD-0385, which also holds for version 2, only one ML-DSA-44 signature fits. PQ402's two-signer payment therefore needs the larger limit on any network it runs on.

## Message

Offsets for the 164-byte form, where the recipient is the facilitator:

| Offset | Bytes | Field | Value |
|---:|---:|---|---|
| 0 | 1 | Version | `82` |
| 1 | 1 | Required signatures | `02` |
| 2 | 1 | Read-only signed accounts | `00` |
| 3 | 1 | Read-only unsigned accounts | `01`, the System Program |
| 4 | 4 | Config mask | `0c000000`: bit 2 is the compute limit, bit 3 the loaded-data limit |
| 8 | 32 | Lifetime | A recent blockhash |
| 40 | 1 | Instruction count | `01` |
| 41 | 1 | Address count | `03` |
| 42 | 32 | Address 0 | Facilitator: fee payer and signer 0 |
| 74 | 32 | Address 1 | Payer: signer 1 |
| 106 | 32 | Address 2 | System Program, all zeros |
| 138 | 4 | Compute-unit limit | `400d0300`, 200,000 |
| 142 | 4 | Loaded-accounts data limit | `00000400`, 262,144 bytes |
| 146 | 1 | Program index | `02` |
| 147 | 1 | Account count | `02` |
| 148 | 2 | Instruction data length | `0c00`, 12 |
| 150 | 2 | Account indexes | `01 00`: from the payer, to the facilitator |
| 152 | 4 | System instruction | `02000000`, transfer |
| 156 | 8 | Lamports | Unsigned 64-bit amount |

With a separate recipient, that address goes in at offset 106. Everything after it moves by 32 bytes, the address count becomes `04`, the program index `03`, and the account indexes `01 02`.

**With a split**, from 0.7.0, the message has one transfer for each of the two or three recipients, and nothing else changes. Addresses 2 and up are the recipients in order, then the System Program. The instruction count is `02` or `03`, and the read-only unsigned count stays `01`. All 4-byte instruction headers (program index, account count, data length) come first, followed by each instruction's account indexes and data. Three recipients make a transaction of 7,764 bytes. [`checkout.json`](../spec/vectors/checkout.json) has whole examples.

Each bit in the config mask adds one 4-byte value, in bit order. Bits 0 and 1 are the two halves of a priority fee and must be set together. Bit 4 is the heap size. PQ402 sets only bits 2 and 3, and an unknown bit is an error.

The loaded-accounts limit has to be set. On this format a missing value means zero, and the payment would fail.

## Typed signature

Two of these follow the message, in signer order, with nothing after them.

| Offset | Bytes | Field |
|---:|---:|---|
| 0 | 1 | Scheme: `01` is ML-DSA-44, `00` is Ed25519 |
| 1 | 1 | Bump |
| 2 | 1,312 | Public key |
| 1,314 | 2,420 | Signature |

Total: 3,734 bytes. An Ed25519 typed signature would be 65: the scheme and 64 bytes. PQ402 refuses those.

## Address

An address is 32 bytes, so it can't hold a 1,312-byte key. It commits to the key instead, as a program-derived address of the System Program:

```text
address = SHA-256(
    "typed-signer" || scheme || SHA-256(public_key) || bump
    || SYSTEM_PROGRAM_ID || "ProgramDerivedAddress"
)
```

The bump is the largest value from 255 down to 0 whose result is **not** a valid Ed25519 point. No Ed25519 key can therefore exist for the address, and ML-DSA-44 is the only way to authorize it.

Wallet keys come from a 32-byte seed:

```text
xi = SHA-256("solana-ml-dsa-44-key-derive-v1" || seed)
(public_key, secret_key) = ML-DSA-44.KeyGen(xi)
```

## Signature

Each signer signs the raw message with ML-DSA-44 from [FIPS 204](https://csrc.nist.gov/pubs/fips/204/final), without pre-hashing. The context string is the signer's own 32-byte address:

```text
signature = ML-DSA-44.Sign(secret_key, message, ctx = address)
```

Signing is randomized by default, so signing the same message twice gives different bytes. Both are valid.

## Transaction ID

```text
id = BLAKE3("solana-tx-message-v1" || message)
```

The ID is 32 bytes, written as 64 hex characters. It covers the message and not the signatures, which matters in two ways:

- It is known before the facilitator signs.
- Signing again gives the same ID, so a second signature can't turn one payment into two.

The prefix isn't in SIMD-0759. It is in the [draft sRFC on transaction IDs](https://github.com/solana-foundation/SRFCs/discussions/19), which proposes this formula for every transaction version and could still change. It was confirmed against live Edgenet transactions, one of which is a [test fixture](../packages/sdk/test/crypto.test.ts).

Edgenet also lists transactions in blocks under an index key:

```text
index_key = base58(id || 32 bytes of 0xff)
```

## Verification

To check a payment without trusting PQ402:

1. The first byte is `82` and the length is at most 8,192.
2. Parse the message. Its end is where the signatures start. Apply the limits in SIMD-0385: at most 12 signers, 64 addresses and 64 instructions, a writable fee payer, no address twice, and every index in range.
3. Read two typed signatures. Both scheme bytes must be `01`, and the second must end exactly at the last byte.
4. For each one, derive the address from its key and bump. It must be off the Ed25519 curve and equal to the address at the same index. Accept any bump that meets this, as SIMD-0759 requires, even if it isn't the largest.
5. Verify each signature over the message, with that address as the context.
6. Hash the message to get the transaction ID, and look it up on Edgenet.

No step uses Ed25519 to authorize anything. The curve appears only in step 4, to prove that an address is not an Ed25519 key.

```ts
import { computeTransactionId, parseTransactionV2, SCHEME_ML_DSA_44, verifyTypedSignature } from "@pq402xyz/sdk";

export function check(wire: Uint8Array): string {
  const tx = parseTransactionV2(wire); // steps 1 to 3
  const ok =
    tx.signatures.length === 2 &&
    tx.signatures.every((s, i) => s.scheme === SCHEME_ML_DSA_44 && verifyTypedSignature(tx, i)); // 4 and 5
  if (!ok) throw new Error("Not a valid dual ML-DSA-44 transaction");
  return computeTransactionId(wire); // 6
}
```

The [inspector](https://pq402.com/inspector) shows the same breakdown for any transaction you paste.

"Zero Ed25519" describes this transaction. It doesn't cover TLS, or how validators reach consensus. See [THREAT-MODEL.md](THREAT-MODEL.md).

## Test vector

Inputs:

| Input | Value |
|---|---|
| Facilitator seed | 32 bytes of `01` |
| Payer seed | 32 bytes of `02` |
| Recipient | The facilitator |
| Lamports | 1,000 |
| Blockhash | 32 bytes of `05` |
| Signing | Deterministic (32 zero bytes of randomness) |

Addresses:

```text
facilitator  9Bq1b5KSDK43XyZbLSVxnx5iFnSiRZmxW1SFQ7kqRmwv  bump 255
payer        Cnbr6hE4vrzQ4qKEJvHpUERPiDBKDE1EfWBtG7yX6K7E  bump 254
```

Message, 164 bytes:

```text
820200010c000000050505050505050505050505050505050505050505050505
0505050505050505010379a396b6db17017ceb8a9960808fa0801cfcc53b72c5
31c81c2a21a7bc539e41af1f17fbaeaab03c39962a153fcf62d58d5cf8910dac
6a0c8a7f4b73a7a4219900000000000000000000000000000000000000000000
00000000000000000000400d03000000040002020c00010002000000e8030000
00000000
```

Results:

```text
transaction ID          0394e583e821b82502eed80d47d37d49e793c8688455239ac29f1ef760b3a061
BLAKE3 of all 7632 bytes  9e2a16f46eff131099005a1b2542e32a03a2439535d1effc79c05adba2f4b086
index key               59tctRJUKctm2bdcuKEPMLqNE4nFqVHLAksTUGxKSwfb9VmhQqLTnm8PMRisx1Cxb9qwEu1vuBKSDzfcXwz5eSr
```

Print it with `pnpm --filter @pq402xyz/sdk vector`. [`docs.test.ts`](../packages/sdk/test/docs.test.ts) rebuilds it and checks the tables above against the code on every run.
