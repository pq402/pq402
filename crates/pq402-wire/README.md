# pq402-wire

A Rust parser and verifier for PQ402 payments: Solana TransactionV2 (version `0x82`) with two ML-DSA-44 signers.

It is a second implementation of [WIRE-FORMAT.md](https://github.com/pq402/pq402/blob/main/docs/WIRE-FORMAT.md), written from the document and not from the TypeScript SDK. Both run the same [test vectors](https://github.com/pq402/pq402/blob/main/spec/README.md).

These transactions run only on Solana Edgenet, a temporary test network. This crate has had no independent audit, and neither has the ML-DSA library it uses.

## What it checks

- The size limit of 8,192 bytes, before anything is parsed.
- The structure, including the limits in SIMD-0385, with no bytes left over.
- That there are exactly two signers, and neither uses Ed25519.
- That each signer's address is derived from its key and bump, and is off the Ed25519 curve.
- Both ML-DSA-44 signatures.

It also computes the transaction ID, reads a plain transfer, and checks the ML-DSA-65 signature and BLAKE3 hash of a receipt.

## What it doesn't check

A valid result is not proof of payment. The crate doesn't check:

- the amount, the recipient, or what the instructions do. Compare `transfer()` with your own terms.
- the compute and data limits.
- replay, or whether the blockhash is recent.
- whether the transaction was sent, landed or succeeded.

For a receipt, it checks the bytes you give it. You build them from the receipt's fields, as described in [PROTOCOL.md](https://github.com/pq402/pq402/blob/main/docs/PROTOCOL.md#the-receipt), and take the public key from the facilitator.

## Use

```rust
let tx = pq402_wire::verify(&wire)?;
let transfer = tx.transfer().ok_or("not a plain transfer")?;
println!("{} lamports, {}", transfer.lamports, tx.index_key());
```

## Example

The example verifies a real Edgenet settlement on your machine. Its bytes are stored in the repository, so it makes no network requests. It is not in the published crate, so run it from the [repository](https://github.com/pq402/pq402):

```sh
git clone https://github.com/pq402/pq402
cd pq402
cargo run --example verify_txv2
```

```text
Size            7,632 of 8,192 bytes
  Message       164 bytes: header, blockhash, 3 addresses, limits and instructions
  Signatures    2 x 3,734 = 7,468 bytes: scheme, bump, 1,312-byte key, 2,420-byte signature
Signer 0        DNQojCoh8EgXcxag2zNs3t7Ez6BcbE33ZEUbAe7L6qKV (facilitator, fee payer)
  ML-DSA-44     valid
Signer 1        4WNhp1mydpDVZjt2HRkYQPBFv3C4yDSmihfcF8D4JVor (payer)
  ML-DSA-44     valid
Transfer        1,000 lamports to the fee payer
Transaction ID  c665b43b0729f5755fa06d8672084c9c8de635b7b4837ead3a275d0ce758d5b6 (BLAKE3)
```

To check another signed transaction, pass it as hex or base64, or use `-` to read it from stdin:

```sh
cargo run --example verify_txv2 -- - < payment.txt
```

## Test

The tests, their vectors and the example are in the [repository](https://github.com/pq402/pq402), not in the published crate.

```sh
cargo test --workspace --locked
```

It needs Rust 1.88 or later.

On Rust 1.88, Cargo can pick a version of the `keccak` dependency that needs Rust 1.89. This happens in a project whose edition is 2021 or older. If it does, run `cargo update keccak --precise 0.2.2`.
