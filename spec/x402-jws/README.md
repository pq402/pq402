# ML-DSA-65 vectors for x402 signed offers and receipts

Test vectors for the JWS format of the x402 `offer-receipt` extension with `alg` `ML-DSA-65`, as proposed in [x402-foundation/x402#4599](https://github.com/x402-foundation/x402/pull/4599). They were written against commit `2a54a71`. The pull request is open, so the format can still change. This isn't the format of PQ402's own receipts.

They cover offers and receipts only, not the `http-message-signatures` part of the pull request.

**The keys are test keys with public seeds. Never use them for anything else.**

## Run them

```bash
npm install @noble/post-quantum@0.8.1
node generate.ts --check
```

That makes every file again, compares it byte for byte, and decides each vector with `@noble/post-quantum` and with `node:crypto`. It needs Node.js 22.18 or later. `node:crypto` has ML-DSA only with OpenSSL 3.5 or later, as in Node.js 24. Without it, the script says that the second check didn't run.

`node generate.ts` writes the files. `--spec path/to/extension-offer-and-receipt.md` also compares each quote, the key and the Appendix A receipt with the specification.

Everything is fixed: the seeds are `000102…1f`, as in Appendix A, and `202122…3f`, and signing is the deterministic variant of FIPS 204. `receipt-valid` is the receipt of Appendix A.

## A file

| Field | Meaning |
|---|---|
| `receipt` or `offer` | The object as it is on the wire |
| `resolvedKeys` | The JWK that each `kid` resolves to. A `kid` that isn't listed doesn't resolve |
| `context` | What the verifier knows: its time and limits, and the payment or `accepts` |
| `decoded` | Header and payload as text, only for reading |
| `expected.verdict` | `accept` or `reject` |
| `expected.layer` | What rejects it. Every earlier layer passes |
| `expected.reason` | A name for the reason. The specification defines no error codes, so yours can differ |
| `expected.signatureValid` | What ML-DSA-65 alone says, with no other rule applied |
| `expected.signatureKey` | The key that `signatureValid` is about: the one that `kid` resolves to, or the header's `jwk` |
| `expected.requirement` | How strongly the specification asks for the verdict, as below |
| `specification` | The text it rests on |

**A signature check alone catches only the `signature` cases.** Every other negative has a valid signature.

| `requirement` | Meaning |
|---|---|
| `must-reject` | The specification says that verifiers must reject it, or the signature is invalid |
| `must` | The specification says that the check must be made |
| `implied` | The artifact breaks a requirement, but no text says that a verifier must reject it |
| `verifier-policy` | The verifier decides. These show one policy, with the limits in `context` |
| `not-required` | Nothing asks for a rejection, so it is accepted. Not a negative vector |

## The cases

| Vector | Rejected by | Requirement |
|---|---|---|
| `receipt-valid`, `receipt-valid-with-header-jwk`, `receipt-valid-with-transaction`, `offer-valid` | Accepted | `must` |
| `wrong-public-key` | Signature | `must-reject` |
| `signature-bit-flipped` | Signature | `must-reject` |
| `payload-bit-flipped` | Signature | `must-reject` |
| `signature-too-short`, `signature-too-long`, `signature-empty` | Signature | `must-reject` |
| `ml-dsa-44-signature-labeled-65` | Signature | `must-reject` |
| `context-not-empty` | Signature | `must-reject` |
| `payload-reordered-after-signing` | Signature | `must-reject` |
| `key-alg-differs-from-header`, `header-alg-differs-from-key` | Key or header, §3.3.1 | `must-reject` |
| `resolved-key-contains-priv`, `header-jwk-contains-priv` | Key or header, §3.3.1 | `must-reject` |
| `header-jwk-differs-from-kid` | Key or header, §4.5 and §5.5 step 4 | `must-reject` |
| `kid-missing` | Key or header, §3.3 | `implied` |
| `signer-not-authorized` | Application, §4.5.1 | `must` |
| `offer-network-mismatch`, `offer-asset-mismatch` | Application, §4.1 | `must` |
| `offer-expired` | Application, §4.6 | `verifier-policy` |
| `receipt-too-old`, `receipt-issued-in-future` | Application, §5.5 step 7 | `verifier-policy` |
| `receipt-for-another-transaction` | Application, §5.5 step 8 | `verifier-policy` |
| `receipt-network-mismatch` | Application, no step in the specification | `verifier-policy` |
| `payload-not-canonical-but-signed` | Accepted | `not-required` |
| `receipt-without-transaction-reused` | Accepted | `not-required` |

A receipt has no field for the asset, so only an offer has an asset case.

## License

MIT. From [PQ402](https://github.com/pq402/pq402), which also runs them with the RustCrypto `ml-dsa` crate.
