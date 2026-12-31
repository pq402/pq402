# Solana 3.0 readiness scan

`pq402 scan` reads TypeScript, JavaScript and Rust code, and lists what won't work with Solana's larger transactions, TransactionV2 (`0x82`) or ML-DSA-44 wallets. Each finding has a file, a line, the reason and what to do.

```bash
npx @pq402xyz/sdk scan path/to/repository
```

It works offline, never runs the code it reads, and never follows symbolic links.

**The score only measures findings by these rules. It isn't an audit, and 100 doesn't prove that a project is ready.** Solana Mainnet doesn't run TransactionV2 yet, and its rules can still change. The rules read text, not types, so they can miss things and can be wrong.

## Where Solana stands

Checked on 26 December 2026.

| Format | Limit | Signatures | Mainnet |
|---|---:|---|---|
| Legacy and version 0 | 1,232 bytes | Ed25519 | Live |
| Version 1, [SIMD-0385](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0385-transaction-v1.md) | 4,096 bytes | Ed25519 | Live |
| Version 2, [SIMD-0759](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md) | The same as version 1 | Ed25519 or ML-DSA-44 | Not active |

The 8,192-byte limit isn't in SIMD-0759. It comes from [SIMD-0742](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0742-increase-txv1-size-limit.md), a draft that would raise it for version 1, and so for version 2. Edgenet already uses it.

No current stable release that we read can build or parse version 2: `@solana/kit` 8.7.0, `@solana/web3.js` 3.2.1, `@x402/svm` 2.35.0 and the Rust crate `solana-message` 6.0.0. Kit and web3.js have test builds that can, under the npm tag `experimental`. Some findings therefore need a library update first.

[TRANSACTION-V2.md](TRANSACTION-V2.md) explains each change, with code before and after.

## Rules

| Rule | Finds | Severity | Matters | |
|---|---|---|---|---|
| `rpc-block-version-0` | Block reads stop at transaction version 0 | high | Now | [Source](https://solana.com/docs/rpc/http/getblock) |
| `rpc-version-0` | Transaction reads stop at version 0 | medium | Now | [Source](https://solana.com/docs/rpc/http/gettransaction) |
| `rpc-version-1` | Reads stop at transaction version 1 | medium | After activation | [Source](https://solana.com/docs/rpc/http/getblock) |
| `legacy-size-limit` | Transaction size capped at 1,232 bytes | medium | Now | [Source](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0385-transaction-v1.md) |
| `v1-size-limit` | Transaction size capped at 4,096 bytes | low | After activation | [Source](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0742-increase-txv1-size-limit.md) |
| `version-byte` | Parser compares with version byte 0x81 only | medium | After activation | [Source](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md) |
| `signature-length` | Signature assumed to be 64 bytes | medium | After activation | [Source](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md) |
| `first-signature-id` | First signature used as the transaction ID | medium | After activation | [Source](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md) |
| `curve-check` | On-curve check may decide who can sign | medium | After activation | [Source](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md) |
| `ata-owner-curve` | Token account lookup refuses off-curve owners | medium | After activation | [Source](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md) |
| `ed25519-verify` | Signature checked with Ed25519 only | medium | After activation | [Source](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md) |
| `ed25519-program` | Relies on the Ed25519 signature program | medium | After activation | [Source](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md) |
| `wallet-versions` | Wallet doesn't list transaction version 2 | low | After activation | [Source](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md) |
| `x402-svm` | @x402/svm has no version 2 or ML-DSA-44 | medium | After activation | [Source](https://www.npmjs.com/package/@x402/svm) |
| `ed25519-signing` | Makes or loads Ed25519 keys | info | After activation | [Source](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md) |

There is no rule for 32-byte addresses, because an address stays 32 bytes in version 2. What changes is that an ML-DSA-44 wallet's address isn't its public key.

A finding in a test, story, fixture or benchmark is listed in the JSON report, and doesn't count.

## Score

The score starts at 100. Each rule with a finding takes points off once, then a little more for each further file, up to a maximum:

| Severity | First file | Each further file | At most |
|---|---:|---:|---:|
| High | 20 | 5 | 40 |
| Medium | 10 | 2 | 20 |
| Low | 4 | 1 | 8 |
| Info | 0 | 0 | 0 |

It never goes under 0. The same files always give the same report, byte for byte: it has no date and no absolute path. Without Solana code there is no score.

## Options

| Option | What it does |
|---|---|
| `--format text\|markdown\|json` | The format of the report. The default is `text` |
| `--output <file>` | Writes the report to a file |
| `--fail-under <score>` | Exits with 1 if the score is lower, if the scan is incomplete, or if there is no Solana code |

It exits with 0 when the scan is done, and with 2 for wrong usage or if there is nothing to read.

To hide a finding, name its rule in a comment at the end of the line, or alone on the line above. You can name several, with commas. The report says how many findings are hidden.

```ts
const MAX_TX_SIZE = 1232; // pq402-scan-ignore legacy-size-limit -- we only send version 0
// pq402-scan-ignore-file ed25519-verify
```

The second form covers the whole file.

## What it reads

- Files that end in `.ts`, `.tsx`, `.js`, `.jsx`, `.mts`, `.cts`, `.mjs`, `.cjs` or `.rs`, and `package.json` and `Cargo.toml`. Not `.d.ts` or `.min.js`.
- Only Solana code: the file imports a Solana package, or a manifest in its directory or above, inside the scanned path, mentions Solana.
- Not `node_modules`, `target`, `dist`, `build`, `out`, `coverage`, `vendor`, or a directory whose name starts with a dot.
- Not what a `.gitignore` inside the scanned path names. It understands `#`, `!`, `*`, `?`, `**` and slashes. It leaves out a pattern with `[`, and scans those files.
- At most 20,000 files of 5 MB each. A file with a line over 20,000 characters counts as bundled, and is skipped. If a limit is reached or a file can't be read, the report says that it is incomplete.

## On pq402.com

[pq402.com/readiness](https://pq402.com/readiness) lists scores of public Solana repositories, and scans any other public GitHub repository with this same engine. The API does it too:

```sh
curl https://pq402.com/api/v1/readiness/scan -H 'content-type: application/json' -d '{"repo":"owner/name"}'
```

- **A score is of one commit.** The report names its SHA and the time of the scan, and each finding links to its line at that commit. Only the default branch is read.
- **The code is read in memory, and never run or stored.** The report is kept for 6 hours, and the latest score of a repository for 30 days.
- **It reads GitHub's archive of the commit.** Files that a repository leaves out of its archives, with `export-ignore` in `.gitattributes`, are missing there. A scan of a clone reads them, so the two can differ.
- **Large repositories are refused**, not scored in part. Scan them with the command.
- It is the same static heuristic check, **not a security audit** of the projects listed.

A README badge shows the latest score. It never starts a scan, so scan the repository on the page first:

```md
[![Solana 3.0 Readiness](https://pq402.com/api/v1/readiness/badge?repo=owner/name)](https://pq402.com/readiness?repo=owner/name)
```

## GitHub Action

The action has the scanner in one file, so it installs nothing. It needs Node.js 20.19 or later on the runner, which GitHub's own runners have.

```yaml
permissions:
  contents: read

jobs:
  readiness:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - uses: pq402/pq402/.github/actions/solana3-scan@main # better: the full hash of a commit
        with:
          path: .
          fail-under: "60"
```

| Input | Default | |
|---|---|---|
| `path` | `.` | A directory or file inside the workspace |
| `fail-under` | None | Fails the job, like `--fail-under` |
| `format` | `markdown` | The format of the report file |

The findings go to the job summary. The outputs are `score`, `findings` (how many count, without tests and information) and `report` (the path of the report file).
