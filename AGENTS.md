# Instructions for coding agents

**Adding PQ402 to another project?** Read [llms.txt](llms.txt), also at <https://pq402.com/llms.txt>. It has tested code for paying, charging, checking receipts, the MCP server, the Rust crate and the hosted API. The rest of this file is about changing this repository.

## Set up and test

Node.js 22.18 or later, or 24, with pnpm 10. Rust is only needed for `crates`.

```bash
pnpm install
pnpm lint
pnpm typecheck
pnpm test
cargo test --workspace --locked
```

- `pnpm typecheck` and `pnpm test` build the SDK first. Don't run two commands that build it at the same time.
- One SDK test file: `pnpm --filter @pq402xyz/sdk exec vitest run test/docs.test.ts`.
- These work offline. `pnpm test:live` sends a real Edgenet payment, so run it only when asked.
- [CONTRIBUTING.md](CONTRIBUTING.md) lists every check CI runs.

## Where things are

| Path | What it is |
|---|---|
| `packages/sdk` | `@pq402xyz/sdk`. All payment logic lives here |
| `packages/mcp` | `@pq402xyz/mcp`, built on the SDK |
| `packages/adapters` | `@pq402xyz/adapters`, the payment tool for agent frameworks, built on the SDK |
| `crates/pq402-wire` | A second implementation in Rust. It shares no code with the SDK, only the vectors |
| `skills/pq402` | The agent skill. The site serves the same file at `/skill.md`. Change it with the SDK or MCP server |
| `spec` | Test vectors, which are generated, and the OpenAPI description |
| `apps/web` | pq402.com and the hosted facilitator (Next.js) |
| `docs` | Protocol, wire format and threat model. Tests compare them with the code |

## Rules

- **Never claim more than is true.** Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. Don't call a Mainnet wallet or transfer quantum-safe, or PQ402 audited.
- **Never invent numbers, payments or test results.** Benchmark tables come from the scripts.
- **Fail closed.** If a check can't run, refuse the payment.
- **Never retry a payment whose result is unknown.** It may have gone through.
- **Never commit or print seeds, keys, tokens or RPC URLs.**
- **Don't edit `spec/vectors` by hand.** Change the code, run `pnpm vectors`, and read the diff. The SDK and the Rust crate must both pass.
- **Changed bytes, error codes or routes?** Change `docs` and `spec` in the same commit.
- **Fixed a security bug?** Add a test that fails without the fix.
- `llms.txt` and `apps/web/public/llms.txt` must be identical. A test checks this.
