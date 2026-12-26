# Sources for the technical claims

Checked on 23 December 2026. Recheck before launch, because Solana's proposals are still changing.

| Claim on the page | Source | Note |
|---|---|---|
| A typed ML-DSA-44 signature is 3,734 bytes; two are 7,468 | [SIMD-0759](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md) | 1 scheme + 1 bump + 1,312 key + 2,420 signature. Raw sizes also measured with `@noble/post-quantum` 0.8.1 |
| 8,192-byte limit | [SIMD-0742](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0742-increase-txv1-size-limit.md) | Merged as a draft; active on Edgenet. Mainnet is 4,096. Solana targets January 2027 |
| Legacy transactions stop at 1,232 bytes | [Solana docs, transactions](https://solana.com/docs/core/transactions) | Shown in the byte-budget bar for scale only. Legacy and v1 don't accept ML-DSA-44 at any size |
| ML-DSA-44 is 57 times bigger than Ed25519 | 3,734 against 65 bytes per signer in the v2 layout | Checked in `test/budget.test.ts` |
| Version byte `0x82` | SIMD-0759 (130) | Merged 17 December 2026. [Solana](https://solana.com/upgrades/post-quantum-transaction-signing) says that makes it "accepted for implementation". The file itself still says "Idea" (checked 25 December 2026) |
| `@x402/svm` accepts v0 and v1, not v2 | `@x402/svm` 2.35.0 source | Recheck on every release |
| BLAKE3 transaction ID | [Discussion 763](https://github.com/solana-foundation/solana-improvement-documents/discussions/763), [Edgenet playground](https://github.com/hzpwe/edgenet-playground) | Draft; not in SIMD-0759 itself |
| Solana 3.0 targets February 2027, and 8 KB transactions January 2027 | [Post-quantum signing](https://solana.com/upgrades/post-quantum-transaction-signing) and [timeline](https://solana.com/news/solana-accelerates-post-quantum-roadmap-to-february-including-consensus), checked 25 December 2026 | Targets. The Mainnet feature gate is still to be assigned, and no Agave or Firedancer release includes SIMD-0759 yet |
| Winternitz keys are one-time, and SLH-DSA (FIPS 205) builds on them | [FIPS 205](https://csrc.nist.gov/pubs/fips/205/final) | PQ402 has no Winternitz code, so the table gives no size |
| Edgenet is temporary | [info.json](https://edgenet.solana.com/info.json) | Created 23 December 2026 with a 14-day lifetime, so due to end about 6 January 2027. It went live on 17 December and was reset on the 23rd |
| ML-DSA-65 receipt is 3,309 bytes | Measured with `@noble/post-quantum` 0.8.1 | Signature only |
| A PQ402 payment is 7,632 bytes, 164 of them message | Measured on live Edgenet payments and in `test/tools.test.ts` | With the facilitator as recipient. A separate recipient makes it 7,664 |
| Settles in about 3 seconds | Eight live runs on 23 December 2026: 1.3 to 2.8 seconds from new wallet to receipt | One connection, on Edgenet. Not a guarantee |
| An Ed25519 signer takes 65 bytes in v2 | SIMD-0759 | 1 scheme + 64 signature |
| An unprotected Ed25519 fee payer can be drained or blocked | SIMD-0759, "Attacks against Ed25519 fee payers" | |
| An ordinary Solana address is its Ed25519 public key, exposed even if the wallet has never signed | [Solana docs, accounts](https://solana.com/docs/core/accounts) and `isOnCurve` in the SDK | `/check` decides this from the address. Signing history is shown as context only |
| The risk score, A to F | `src/lib/risk-grade.ts`, `test/risk-grade.test.ts` | Our own rubric: key on Mainnet, and SOL held. Tokens don't count. Signing doesn't count either, since the address is the key. An A means Mainnet has no record, never "safe" |
| The dollar estimate on `/check` | Coinbase's public SOL-USD spot price, read by the server | An estimate, with its source and time. Left out when it can't be read |
| An overspend is blocked before co-signing | `src/app/api/v1/agent-policy/execute/route.ts`, `test/agent-policy.test.ts`, `tests/openapi.test.ts` | The facilitator enforces the owner-signed certificate. Never say that the limit is on-chain, or that the agent's key can't spend elsewhere: a new payment without the certificate isn't covered |
| Paid APIs don't charge for a failed lookup | `src/lib/paid.ts` does the work before it settles; `test/paid.test.ts` | Edgenet test SOL only |
| ML-DSA is NIST FIPS 204, published 2024 | [NIST](https://csrc.nist.gov/pubs/fips/204/final) | |
| Replay protection reserves in Redis, checks the chain, and refuses when Redis is down | `packages/sdk/src/facilitator/core.ts` | Also tested on the live site |
| Every row in the live feed is a real settlement | `apps/web/src/lib/facilitator.ts` records only what `settle` accepted; `apps/web/test/feed.test.ts` | Nothing is seeded. An outage reads as unavailable, not empty |
| Bridge Mode checks a finalized Mainnet transfer, and one transaction unlocks one request | `packages/sdk/src/facilitator/core.ts`, `packages/sdk/test/bridge-mainnet.test.ts` | Always next to "Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt." Never call a Mainnet wallet or transfer quantum-safe |
| Sign 0.24 ms, verify 0.10 ms (medians) | [`benchmarks`](../../benchmarks) on an Apple M4 Max with Node.js v24.10.0 | `test/home.test.ts` keeps the homepage equal to that table. Always name the hardware |
| Both npm packages have signed provenance | `dist.attestations` for 0.6.0 on the npm registry, checked 25 December 2026 | |
| Finalizing usually takes 10 to 30 seconds | [Solana docs, commitment](https://solana.com/docs/rpc) | 32 slots of about 0.4 seconds make 13 seconds, plus landing time |
| Qavvi reviews a stand-in with the same terms, in an Intel TDX worker that signs with ML-DSA-65 | [`@qavvi/capsules`](https://www.npmjs.com/package/@qavvi/capsules) 0.32.0 source: it accepts only a 152-byte SOL or 216-byte USDC v0 message. The payment files are the same in 0.33.0. One live review of each passed with throwaway addresses, 25 December 2026 | A separate project. Never call it a partner, an audit or an endorsement, or say that it reviews the signed transaction |
| Comparison: `@x402/svm` accepts versions 0 and 1, and has no ML-DSA code | `@x402/svm` 2.35.0 on npm, code searched 25 December 2026 | `@x402/mcp` is a separate package |
| Comparison: Coinbase CDP needs an API key and supports MCP payments | [Seller quickstart](https://docs.cdp.coinbase.com/x402/quickstart-for-sellers), [MCP payments](https://docs.cdp.coinbase.com/x402/seller/mcp-payments.md), 25 December 2026 | No Solana transaction version, post-quantum signature, signed receipt or Rust crate mentioned on the four pages read |
| Comparison: PayAI starts without a key, accepts versions 0 and 1, and has an MCP server | [Introduction](https://docs.payai.network/x402/introduction), [supported list](https://facilitator.payai.network/supported) (`transactionVersions: [0,1]`), [build with AI](https://docs.payai.network/x402/build-with-ai.md), 25 December 2026 | 1,000 free credits for each receiving address |
| Comparison: Dexter needs no account for its facilitator, and has the OpenDexter MCP server | [Facilitator](https://dexter.cash/facilitator), [OpenDexter](https://docs.dexter.cash/docs/opendexter-tools/access-modes/), 25 December 2026 | Hosted OpenDexter does need sign-in. Its supported list gives no transaction version |
| Paid answers can be encrypted with ML-KEM-768 and AES-256-GCM, bound to the receipt | `packages/sdk/src/encryption` and its tests; ML-KEM is [FIPS 203](https://csrc.nist.gov/pubs/fips/203/final) | The answer's body only. Never say that the request, payment or receipt is encrypted, or "end-to-end": the server makes the answer |
| Agent sessions pay with off-chain ML-DSA-65 vouchers against a deposit | `packages/sdk/src/sessions`, `apps/web/src/app/api/v1/sessions` and their tests | Edgenet test SOL only. Always say that vouchers are off-chain ML-DSA-65 claims settled against the session deposit. The facilitator holds the deposit and enforces the cap. Never say trustless, on-chain or escrow. Latency: the server took 9.3 ms (median) for a session call, and the full round trip about 151 ms from the US West Coast to the server in Virginia, over 30 live calls on 26 December 2026. In copy, `~9 ms` must say that it is server time only. Never present it as what a caller waits, and never say sub-50 ms. The live measurements on `/agent` show both |
| Unspent session balances are refunded on close, for up to 7 days after the expiry | `apps/web/src/lib/session.ts`, `session-refund.ts` and `session-store.ts`, `apps/web/test/sessions.test.ts` | Nothing is refunded without a close, which needs the session key |
| Webhooks are signed with ML-DSA-65 and refused when too old | `packages/sdk/src/webhooks` and its tests | The hosted site sends them only for PQ402 Pay |
| Drop-in paywalls for Next.js, Hono and Express, and tools for OpenAI and Anthropic models | `packages/sdk/src/middleware`, `packages/sdk/src/agents` and their tests | They follow those APIs' tool formats. Not endorsed by any of them |
| A Qavvi review's digest can be bound into the authorization and receipt | `packages/sdk/src/qavvi/binding.ts`, `packages/sdk/test/qavvi-binding.test.ts` | It names a review of the terms through a stand-in. PQ402 doesn't check the review, and it isn't of the signed transaction |
| PQ402 Pay never holds the money | `apps/web/src/lib/pay-order.ts` and `pay-chain.ts`: the only recipients are the seller's; `tests/openapi.test.ts` checks the balances | Say "no protocol fee in beta". Networks charge their own fee |
| Splits are atomic | One transaction with a transfer for each recipient: `packages/sdk/src/checkout`, `packages/sdk/test/checkout-splits.test.ts` | Two or three recipients |
| A checkout receipt proves each line of the order | It names the order's SHA-256 digest: `verifyCheckoutReceipt` | It doesn't prove delivery, or who the seller is. Sellers aren't verified |
| Customer details are deleted after 90 days, and an unpaid order within three days | `PAY_KEEP` in `apps/web/src/lib/pay-rules.ts` | Exports that a seller has downloaded aren't affected |
| Webhook addresses in private networks are refused | `apps/web/src/lib/ssrf.ts` | |
| Mainnet checkouts work | Tested with generated Ed25519 keys and a stand-in for the RPC server | No real Mainnet checkout had been paid when this was written, 26 December 2026. Never say that one has |
| Batch checks cover up to 25 Mainnet addresses | `apps/web/src/app/api/v1/check/batch` and its tests | Same rubric as one check. Read-only. Addresses aren't cached, stored or logged by the route |
| The migration plan on `/check` | `apps/web/src/lib/check-plan.ts` | Steps for today. It must not say that any Mainnet wallet is quantum-safe |
| Mainnet's minimum balance for an ordinary account is 329,600 lamports, and Edgenet's is 890,880 | `getMinimumBalanceForRentExemption` for 0 bytes on both networks, 26 December 2026 | The Mainnet smoke script reads the live value |

## Confirmed by the project owner

- The second ML-DSA-44 signer is the facilitator, which pays the network fee (23 December 2026).
- Bridge Mode transfers are ordinary Ed25519 Mainnet transactions (23 December 2026).

## Only you can confirm

- The contents and order of v0.8 and v1.0 on the homepage roadmap (from the project owner, 25 December 2026). The v0.8 items were planned as v0.7 until 0.7.0 shipped with other changes. None of them is built. Move an item to Live only after it ships.
