# Security policy

**PQ402 is beta software and has had no independent security audit.** The [threat model](docs/THREAT-MODEL.md) says what it protects, what it doesn't, and who you have to trust.

## Report a vulnerability

Email **[dev@pq402.com](mailto:dev@pq402.com)** with "Security" in the subject. Please don't open a public issue, because that tells everyone before there is a fix.

Include what you can:

- What an attacker could do.
- The version, commit or URL.
- Steps or code that show it. A failing test is ideal.

Never send private keys, seeds or tokens, not even your own. If you found someone else's, say where, without copying it.

## What happens next

We'll confirm that we have your report, tell you whether we can reproduce it, and agree with you when to publish. We'll credit you in the changelog if you'd like. PQ402 is a small project, so we don't promise fixed response times, and there is no paid bounty.

## In scope

- `@pq402xyz/sdk`: signing, parsing, verification, replay protection, paywalls, the client and the `pq402` command.
- `@pq402xyz/mcp`: its spending limit, how it stores wallets, and what it lets a model or a seller do.
- `@pq402xyz/adapters`: its limits, its hold after an unknown payment, and what it lets a model or a seller do.
- `pq402-wire`, the Rust crate.
- `https://pq402.com` and `https://pq402.com/api/v1`.
- The examples and workflows in this repository.

We especially want to hear about ways to:

- take a resource without paying, or use a payment twice
- make the facilitator sign anything but a payment
- make a client sign something it didn't agree to
- forge or alter a receipt

## Out of scope

- Limits already listed in [THREAT-MODEL.md](docs/THREAT-MODEL.md#known-limits), unless you can do more with them than it says.
- Solana Edgenet itself, and the libraries PQ402 uses. Please report those to their maintainers.
- Flooding the site or the faucet. Please don't test this on the live service.

## Testing safely

Use your own wallets and Edgenet test SOL, or run everything locally. Don't look at or change other people's data. If you follow this policy in good faith, we won't take legal action against you.

## Supported versions

| Version of `@pq402xyz/sdk`, `@pq402xyz/mcp`, `@pq402xyz/adapters` and `pq402-wire` | Gets security fixes |
|---|---|
| 0.12.x | Yes |
| 0.11.x | Yes |
| 0.10.x and earlier | No. Please upgrade |

Fixes go into new releases, so use the latest 0.12.x or 0.11.x. A range such as `^0.11.0` doesn't update to 0.12.x by itself, so change it in your `package.json`. The site and API at pq402.com always run the current code.

To check that a package from a [GitHub release](https://github.com/pq402/pq402/releases) was built by this repository's release workflow, download it with its `.intoto.jsonl` file (releases from 0.10.0 on have one), and use the [GitHub CLI](https://cli.github.com):

```bash
gh attestation verify pq402xyz-sdk-0.11.1.tgz --bundle pq402xyz-sdk-0.11.1.tgz.intoto.jsonl --digest-alg sha512 --repo pq402/pq402
```
