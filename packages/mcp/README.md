# @pq402xyz/mcp

A [Model Context Protocol](https://modelcontextprotocol.io) server for PQ402. It lets Claude, Cursor and other AI agents pay for HTTP requests with post-quantum Solana transactions, check the receipts, and see whether a Mainnet wallet exposes its public key.

**Beta.** Payments run on Solana Edgenet, a temporary test network whose SOL has no value, or on a local simulator. It doesn't pay on Mainnet, and it has had no independent security audit.

Requires Node.js 20.19 or later.

## Set up

**Claude Desktop:** open Settings, Developer, Edit Config, and add this to `claude_desktop_config.json`. Then restart Claude Desktop.

```json
{
  "mcpServers": {
    "pq402": {
      "command": "npx",
      "args": ["-y", "@pq402xyz/mcp"]
    }
  }
}
```

**Cursor:** put the same JSON in `~/.cursor/mcp.json`, or in `.cursor/mcp.json` for one project.

**Claude Code:**

```bash
claude mcp add pq402 -- npx -y @pq402xyz/mcp
```

Then ask, for example: "Pay for https://pq402.com/api/v1/demo/protected and verify the receipt."

## Tools

| Tool | What it does | Network |
|---|---|---|
| `pq402_check_wallet` | Shows whether a Mainnet address exposes its Ed25519 key | Sends the address to pq402.com |
| `pq402_status` | Shows whether the facilitator can settle payments, and which key signs its receipts | pq402.com |
| `pq402_keygen` | Creates an ML-DSA-44 wallet. Returns the address, the public key and the file's path, never the seed | None |
| `pq402_verify_receipt` | Checks a receipt's ML-DSA-65 signature and its signer | None |
| `pq402_pay_edgenet` | Requests a URL, pays once if it answers 402, and checks the receipt. Uses a temporary wallet funded with test SOL, or one from `pq402_keygen` | The URL, the facilitator and Edgenet |

## Settings

Set these under `env` in the JSON above, next to `args`. A model can't change them. With Claude Code, put them before the `--`:

```bash
claude mcp add pq402 --env PQ402_MAX_LAMPORTS=1000000 -- npx -y @pq402xyz/mcp
```

| Variable | Default | What it sets |
|---|---|---|
| `PQ402_MAX_LAMPORTS` | `10000000` (0.01 SOL) | The most one payment can cost. A model can ask for less, never more |
| `PQ402_KEY_DIR` | `~/.pq402/keys` | Where wallets are saved. An absolute path to a directory that only you can open |
| `PQ402_QAVVI_GUARD` | off | `1` turns on the [optional Qavvi guard](#optional-qavvi-guard). The same as the `--qavvi-guard` option |
| `PQ402_QAVVI_MAX_LAMPORTS` | the value of `PQ402_MAX_LAMPORTS` | The most one payment can cost under that guard |
| `PQ402_API` | `https://pq402.com/api/v1` | The facilitator to trust. For a local payment, the default is the simulator that asks for it |

## Optional Qavvi guard

An optional integration with [`@qavvi/capsules`](https://www.npmjs.com/package/@qavvi/capsules), a separate project. Every payment is checked before it is signed, and a payment above your limit is blocked. It is off by default, needs Node.js 22.13 or later, and comes with the first version from 0.9.0. The package isn't installed with this one, so name both:

```json
{
  "mcpServers": {
    "pq402": {
      "command": "npx",
      "args": ["-y", "-p", "@pq402xyz/mcp", "-p", "@qavvi/capsules@0.32.0", "pq402-mcp", "--qavvi-guard"],
      "env": { "PQ402_QAVVI_MAX_LAMPORTS": "1000000" }
    }
  }
}
```

1. PQ402 compares every byte of the transaction with the payment.
2. The policy check in `@qavvi/capsules` runs on this computer. A payment above the limit stops here, with the exact reason, and nothing is sent to Qavvi.
3. Qavvi's Intel TDX worker makes the same check and signs it. The payer, recipient, amount and blockhash go to qavvi.xyz, encrypted for the worker.

- **It fails closed.** If the package is missing, the server doesn't start. If Qavvi can't be reached, nothing is signed.
- **A blocked call** has the outcome `blocked`, with a `code` (`qavvi_policy_refused` or `qavvi_review_failed`) and the `reason`. A payment that passed has `qavviReview` in its result. The receipt doesn't name the review.
- **Qavvi sees a stand-in** with the same payer, recipient, amount and blockhash, not the transaction that is signed. The review's challenge commits to that transaction.
- **It works only on Edgenet.** Payments to a local simulator are blocked while the guard is on.
- PQ402 hasn't audited `@qavvi/capsules`. It runs in the same process as the wallet key.

## Work offline

Start the local simulator in a terminal:

```bash
npx @pq402xyz/sdk dev
```

Then ask your agent to pay `http://localhost:4020/protected`. Results and receipts say `local-sim`, because no real payment is made. If your own local server uses the simulator from another port, set `PQ402_API` to `http://localhost:4020/api/v1`.

## Security

- The limit applies to each payment, not to the total. Keep only what you can lose in a wallet.
- Key files are not encrypted. Other users can't read them, except on Windows, where the folder's own permissions apply. An agent that can read your files can read them too.
- A payment is never retried. If one is unproven, the result has its transaction ID and a link that looks it up on Edgenet. Open it before paying again. If it shows no record, look again after two minutes, because the payment can still land. If your app stopped waiting or you cancelled the call, the payment may still have gone through: the ID is in the server's log. From 0.10.0, the server first asks the facilitator for the receipt, once. If it gets one, the outcome is `paid`, even if the seller's answer was lost. With `paid`, `isError` is `true` only if the seller answered with a status of 400 or higher, so a settled payment doesn't look like one to repeat.
- What a seller returns is marked as untrusted and cut to 4,000 characters. It can still try to mislead a model, so review what your agent does with it.
- An app may show the model only the text of a result, which leaves out the full receipt. The payment tool has already checked it.
- If a URL asks for no payment, only its status is returned. Redirects aren't followed.
- A valid receipt shows that the facilitator saw the payment confirmed. It doesn't show that the seller delivered anything.

Report a problem as described in the [security policy](https://github.com/pq402/pq402/blob/main/SECURITY.md).

## More

- [MCP server guide](https://pq402.com/docs/mcp): setup, a walkthrough and every tool
- [`@pq402xyz/sdk`](https://github.com/pq402/pq402/tree/main/packages/sdk): the same payments from code or the command line
- [Protocol](https://github.com/pq402/pq402/blob/main/docs/PROTOCOL.md) and [threat model](https://github.com/pq402/pq402/blob/main/docs/THREAT-MODEL.md)
- [Changelog](https://github.com/pq402/pq402/blob/main/CHANGELOG.md)

MIT license.
