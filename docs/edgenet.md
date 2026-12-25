# Solana Edgenet investigation

Official PQ402 origin: `https://pq402.com`

Hosted facilitator: `https://pq402.com/api/v1`

Live cluster: `https://edgenet.solana.com`

These notes record RPC and wire-format behavior observed while building PQ402. Transaction ids below are real confirmed Edgenet values, not placeholders.

## Cluster

Observed during development:

- `getHealth` → `"ok"`
- `getVersion` → `solana-core: "5.0.0-alpha.2"`, `feature-set: 1495167912`
- `getGenesisHash` → `AE5oKD8UMTERYvmqBFaUepp6YFXUHzaeZfsxm4swKqFC`
- `getRecentBlockhash` is **not** available (`Method not found`). Use `getLatestBlockhash`.
- `getSupply` is **not** available (`Method not found`).
- Feature account `TxV2Dev111111111111111111111111111111111111` exists, owner `Feature111111111111111111111111111111111111`, data starts with `0x01` (activated at slot 0).

## TransactionV2 wire format (verified against a live packet)

A confirmed Edgenet transaction at slot `106761` decoded as:

- Version byte `0x82` (130)
- SIMD-0385 v1 message layout: header, config mask, lifetime specifier, addresses, config values, instruction headers, instruction payloads
- Config mask `0x0c` (compute-unit limit + loaded-accounts data size), values `100000` and `67108864`
- Message length `998`, remaining bytes `3734`
- One typed signature: scheme `0x01`, bump `255`, 1312-byte public key, 2420-byte signature
- Derived System Program PDA matched fee payer `A61tYkwbRSLFH3q9J54zSJ8CTCRMLttbwAJGcmjEhfP4`
- BLAKE3(`"solana-tx-message-v1" || message`) = `941da7845a160243b8036109a0ce925b4ead1c72cda742a789a0fee32b60373c`
- Packet length `4732` bytes, which is above the inactive 4096-byte v1 limit, so Edgenet currently accepts packets larger than 4096 bytes

Address derivation (SIMD-0759), confirmed against that live signer:

```
address = sha256("typed-signer" || 0x01 || sha256(public_key) || bump || SystemProgram || "ProgramDerivedAddress")
```

The ML-DSA context string is the 32-byte typed-signer address.

## RPC quirks

- `getTransaction` and `getBlock` reject v2 packets unless `maxSupportedTransactionVersion` is `2`. Omitting it, or passing `0` or `1`, returns error `-32015`.
- `getSignaturesForAddress` returns the 64-character hex BLAKE3 transaction id.
- `getBlock` with `transactionDetails: "signatures"` returns the base58 index key: `base58(txid || 32 bytes of 0xff)`.
- `getTransaction` accepts both the hex id and the base58 index key.
- `getSignatureStatuses` resolved a finalized hex id when `searchTransactionHistory: true`. The same hex id returned `null` in one probe that omitted that flag. The base58 index key resolved in both forms.
- JSON encoding of a v2 transaction reports `"version": 2`. The `signatures` array contains the raw typed-signature bytes encoded as base58, not a 64-byte Ed25519 signature.
- `sendTransaction` expects base64 wire bytes. An empty payload returns `failed to deserialize transaction`.

## Payment packet constraints used by PQ402

- Dual ML-DSA-44 signatures are `2 × 3734 = 7468` bytes.
- PQ402 sets config mask `0x0c` with a non-zero loaded-accounts data size. An unset bit 3 requests 0 bytes on this format and is not usable for payment transactions.
- `requestAirdrop` is live. A probe airdrop to the System Program id was accepted by RPC and landed as a failed legacy transaction (`ReadonlyLamportChange`), which confirms the faucet endpoint is enabled.
