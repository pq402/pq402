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

## Test

The tests and their vectors are in the [repository](https://github.com/pq402/pq402), not in the published crate.

```sh
cargo test --workspace --locked
```

It needs Rust 1.88 or later.
