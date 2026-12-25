# Benchmarks

How long ML-DSA-44 takes in `@pq402xyz/sdk`, and where the bytes of a PQ402 payment go. Measured, not estimated.

```bash
pnpm install
pnpm --filter @pq402xyz/sdk build
node benchmarks/ml-dsa-bench.mjs
```

It runs offline and takes a few seconds.

## Time

<!-- bench:times -->
| ML-DSA-44 | Median (ms) | Mean (ms) | 95th percentile (ms) |
|---|---:|---:|---:|
| Sign | 0.24 | 0.29 | 0.60 |
| Verify | 0.10 | 0.10 | 0.10 |

Measured on Apple M4 Max, darwin arm64, Node.js v24.10.0, one thread, 2,000 samples each after 300 warm-up runs, 2026-12-25.
<!-- /bench:times -->

- These are the SDK's own functions, with pure JavaScript cryptography from `@noble/post-quantum`. The network isn't included.
- Signing varies because ML-DSA retries until a signature fits its limits. Every sample signs a new random message as long as a payment's.
- Expect other numbers on other hardware or another Node.js version. If you quote these, name both.

## Bytes

A payment is one Solana TransactionV2 (version `0x82`) with two ML-DSA-44 signers: the payer and the facilitator, who pays the network fee.

<!-- bench:sizes -->
| Part | Bytes |
|---|---:|
| ML-DSA-44 public key | 1,312 |
| ML-DSA-44 signature | 2,420 |
| Signature scheme and address bump | 2 |
| One typed signature | 3,734 |
| **Both typed signatures** | 7,468 |
| Payment message | 164 |
| **Whole transaction** | 7,632 |
| **Edgenet's limit** | 8,192 |
| Left over | 560 |
| Whole transaction, when the seller isn't the facilitator | 7,664 |
<!-- /bench:sizes -->

The sizes come from a real signed transaction and are the same on every computer. CI checks them. [WIRE-FORMAT.md](../docs/WIRE-FORMAT.md) lists every byte.

## More

`pnpm bench` also times key generation, ML-DSA-65 and whole transactions. Its tables are in the [main README](../README.md#benchmarks).
