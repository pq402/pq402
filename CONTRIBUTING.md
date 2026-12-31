# Contributing

Bug reports, tests and fixes are welcome. For a security problem, follow [SECURITY.md](SECURITY.md) instead of opening an issue. For a large change, open an issue first so we can agree on the approach.

## Set up

You need Node.js 22.18 or later, or 24, and pnpm 10. The published SDK itself runs on Node.js 20.19 or later.

```bash
git clone https://github.com/pq402/pq402
cd pq402
pnpm install
pnpm build
pnpm test
```

For the Rust crate, install [rustup](https://rustup.rs) and the version in `crates/pq402-wire/Cargo.toml` or later, with `clippy` and `rustfmt`. Then run `cargo test --workspace --locked`. You don't need Rust to work on the rest.

| Path | What it is |
|---|---|
| `packages/sdk` | `@pq402xyz/sdk`: cryptography, transactions, client, paywalls, facilitator and the `pq402` command, including the local simulator |
| `packages/mcp` | `@pq402xyz/mcp`: the MCP server for AI apps. It uses the SDK for everything it signs or checks |
| `packages/adapters` | `@pq402xyz/adapters`: the payment tool for the Vercel AI SDK, LangChain.js and the Anthropic SDK, built on the SDK |
| `crates/pq402-wire` | Rust parser and verifier for transactions and receipts |
| `crates/pq402-wire-tests` | Its tests, kept out of the published crate |
| `skills/pq402` | The agent skill, also served at `pq402.com/skill.md` |
| `spec` | Test vectors and the OpenAPI spec |
| `tests` | Conformance, fuzz and OpenAPI tests, and tests of the docs and the examples |
| `apps/web` | pq402.com and the hosted facilitator |
| `examples` | Standalone programs that use the SDK |
| `benchmarks` | ML-DSA-44 timings and the transaction byte budget |
| `scripts` | The README's benchmark tables, the package checks and the size check |
| `docs` | Protocol, wire format, threat model and the guide to version 2 transactions |

## Before you open a pull request

These are the checks CI runs:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm --filter @pq402/example-nextjs-402-route build
pnpm test:dist
pnpm vectors --check
pnpm bench --check
node benchmarks/ml-dsa-bench.mjs --check
pnpm --filter @pq402xyz/sdk exec vitest run --coverage
pnpm --filter @pq402xyz/sdk exec vitest run --coverage --config vitest.exact.config.ts
node scripts/size.mjs
node scripts/build-scan-action.mjs --check
```

If you changed Rust code or the vectors:

```bash
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
RUSTDOCFLAGS="-D warnings" cargo doc --workspace --no-deps --locked
```

`pnpm test` includes everything in `tests`. The coverage limits are in `packages/sdk/vitest.config.ts`, and those for standard x402 payments in `vitest.exact.config.ts` next to it. The size budgets are at the top of `scripts/size.mjs`.

`pnpm test` works offline. `pnpm test:dist` checks the built packages, and pays the local simulator with the built command. `pnpm test:live` sends a real payment on Edgenet, so it needs that network to be up. CI doesn't run it.

## Change the wire format, receipts or refusals

The files in `spec/vectors` are the contract between the TypeScript SDK and the Rust crate. Each one lists inputs and the exact answer both must give.

1. Change the code, and `docs/WIRE-FORMAT.md` or `docs/PROTOCOL.md` with it.
2. Run `pnpm vectors` to write the files again, and read the diff. If a vector changed that you didn't mean to change, the code has a bug.
3. Run `pnpm test`, then `cargo test --workspace --locked`. Both must pass with the same files.
4. Commit the vectors with the code. CI runs `pnpm vectors --check` and fails if they differ.

[spec/README.md](spec/README.md) describes the format of each file, and how to test an implementation in another language.

## Pull requests

- Branch from `main`, and keep each pull request to one change.
- Write the title as a short instruction, such as "Refuse receipts with extra fields".
- Say what problem it solves, and how you tested it. The template has a checklist.
- Every CI job must pass.
- Add user-visible changes to [CHANGELOG.md](CHANGELOG.md) under Unreleased.

## Rules for changes

- **Test the behavior you change.** A security fix needs a test that fails without it.
- **Keep the documents true.** Tests compare `docs/PROTOCOL.md` and `docs/WIRE-FORMAT.md` with the code. If you change an error code or a byte, change the document in the same commit.
- **Generate the vectors.** `pnpm vectors` writes `spec/vectors`. If a vector changes, both the SDK and the Rust crate must pass with it.
- **Measure numbers.** The README's tables come from `pnpm bench --write`, and those in `benchmarks` from `node benchmarks/ml-dsa-bench.mjs --write`. Don't edit them by hand.
- **Fail closed.** If a check can't run, refuse the payment.
- **Add dependencies to the SDK only when there's no good alternative.** It has three, all from the `@noble` family.
- **Never commit secrets.** `.env.local` is ignored. `.env.example` holds names only.
- **Claim only what works today.** Say "planned" when something is planned.

## Releasing

For maintainers. npm and crates.io trust [`release.yml`](.github/workflows/release.yml) to publish, so there is no token to store or leak.

1. Set the same version in `packages/sdk/package.json`, `packages/mcp/package.json`, `packages/adapters/package.json` and `crates/pq402-wire/Cargo.toml`, run `cargo update --workspace`, and give it a section in [CHANGELOG.md](CHANGELOG.md). Then:
   - In `packages/mcp/package.json` and `packages/adapters/package.json`, set the SDK range to the new version. For a new minor version, also add it to the range in each of the `examples`, which is the one of `@pq402xyz/adapters` in `agent-frameworks`. Run `pnpm install --lockfile-only` to update `pnpm-lock.yaml`.
   - Under `apps/web/src/content`, change the version in `docs/cli.tsx` (twice), `docs/sdk.tsx`, `docs/samples/agents.ts`, `home.ts` (twice) and `proof.ts`. Also change it in `skills/pq402/SKILL.md`.
   - Texts that say "after" the last version should say "from" the new one, also in both copies of `llms.txt`.
   - For a new minor version, change the supported versions in [SECURITY.md](SECURITY.md).
   - If the roadmap in `home.ts` plans something else for this version, move that to a later one, there and in `schemes.ts`, `apps/web/CLAIMS.md` and `apps/web/test/home.test.ts`.
   - Build the SDK, then run `node scripts/readiness-baseline.mjs`. It needs Node.js 24 and the network, and scans ten public repositories again.
   - Until the day is known, write `Unreleased` as the date in the changelog. A tag fails while it says that.

   `pnpm test` finds most of what was forgotten.
2. When CI passes on `main`, run the Release workflow on `main`. By hand on a branch, it does everything except publish. Its “crate” option, on `main` only, publishes the Rust crate on its own. If that version is already on crates.io, it only checks that sign-in works.
3. Push the tag, such as `v0.3.1`. The workflow runs every check again, publishes the packages to npm with provenance and the crate to crates.io, and creates the GitHub release with the packages and their signed provenance. If it stops halfway, run the failed jobs again: it skips a version that is already on npm with the same contents.
4. Deploy pq402.com only when npm shows the new version, because `/proof` tells visitors to install exactly that one.

A new package needs one step by hand before its first release, because npm trusts a workflow only for a package that exists. A maintainer runs `npm stage publish --provenance=false` in its folder, which creates it on npm with the placeholder version `0.0.0-stage`, and rejects the staged version. Then add `release.yml` of `pq402/pq402` as its trusted publisher, with `npm publish` allowed. npm drops a trusted publisher that hasn't published within two days, so do this just before the tag.

By contributing, you agree that your work is released under the [MIT license](LICENSE).
