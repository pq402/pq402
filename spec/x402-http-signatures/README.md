# ML-DSA-65 vectors for x402 HTTP message signatures

18 test vectors for `ml-dsa-65` in the x402 `http-message-signatures` extension, as proposed by johnInarti in [x402-foundation/x402#4599](https://github.com/x402-foundation/x402/pull/4599). They were written against commit `2a54a71`. The pull request is open, so the format can still change. Vectors for offers and receipts are in [`x402-jws`](../x402-jws).

**The keys are test keys with public seeds. Never use them for anything else.**

```bash
npm install @noble/post-quantum@0.8.1
node generate.ts --check
```

This needs Node.js 24. It makes `vectors.json` again, compares it byte for byte, and decides each vector. Every ML-DSA-65 check runs in `@noble/post-quantum` and in `node:crypto`. The parsing and the rules have one implementation, in the same script. `--spec path/to/http-message-signatures.md` also compares the quotes and the appendix.

| Vectors | Verdict |
|---|---|
| `response-valid` (the appendix), `response-valid-without-alg-parameter`, `response-valid-two-signatures`, `request-valid` | Accept |
| `ed25519-only-signer-without-ml-dsa-key`, `ed25519-only-verifier-without-ml-dsa` | Accept, the rule doesn't apply |
| `response-ed25519-only-from-ml-dsa-signer`, `request-ed25519-only-from-ml-dsa-signer`, `two-signatures-ml-dsa-invalid` | Reject: a valid `ml-dsa-65` signature is required |
| `signature-bit-flipped`, `signature-too-short`, `signature-with-prefix`, `status-changed`, `base-prehashed`, `context-not-empty` | Reject: invalid signature |
| `alg-parameter-differs`, `key-alg-ml-dsa-44` | Reject: wrong algorithm |
| `ml-dsa-covers-less` | Reject in our reading. The text doesn't say |

`signerKeys` holds every key the signer publishes. `verifier.reliesOn` lists the components that the verifier uses. `expected.validLabels` lists the signatures that are valid on their own. `expected.requirement` is `not-stated` where the text leaves the verdict open.

MIT. Prepared with AI assistance (Claude).
