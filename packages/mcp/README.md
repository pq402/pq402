# @pq402xyz/mcp

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-pq402-pq402-1fdffc59/badge.svg)](https://www.tensorblock.co/mcp/servers/github-pq402-pq402-1fdffc59)

A [Model Context Protocol](https://modelcontextprotocol.io) server for PQ402. It lets Claude, Cursor and other AI agents pay for HTTP requests with post-quantum Solana transactions, check the receipts, and see whether a Mainnet wallet exposes its public key.

**Beta.** Payments run only on Solana Edgenet, a temporary test network whose SOL has no value, or on a local simulator. It doesn't pay on Mainnet, and it has had no independent security audit.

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

Edgenet can end or be reset at any time. If it isn't running, use the [local simulator](#work-offline).

## Tools

| Tool | What it does | Network |
|---|---|---|
| `pq402_check_wallet` | Shows whether a Mainnet address exposes its Ed25519 key | Sends the address to pq402.com |
| `pq402_status` | Shows whether the facilitator can settle payments, and which key signs its receipts | pq402.com |
| `pq402_keygen` | Creates an ML-DSA-44 wallet. Returns the address, the public key and the file's path, never the seed | None |
| `pq402_verify_receipt` | Checks a receipt's ML-DSA-65 signature and its signer | None |
| `pq402_pay_edgenet` | Requests a URL, pays once if it answers 402, and checks the receipt. Uses a temporary wallet funded with test SOL, or one from `pq402_keygen` | The URL, the facilitator and Edgenet |
| `pq402_policy_status` | From 0.11.0, and only with [spending rules](#spending-rules): shows whether payments are active, and what is left of the daily limits | None |
| `pq402_stop_payments` | From 0.11.0, and only with spending rules: stops all payments until a person resumes them | None |

## Settings

Set these under `env` in the JSON above, next to `args`. A model can't change them. An empty `PQ402_MAX_LAMPORTS` stops the server at start, and so does an empty `PQ402_QAVVI_MAX_LAMPORTS` while the guard is on. So a variable that wasn't filled in can't raise a limit. With Claude Code, put them before the `--`:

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

## Spending rules

From 0.11.0, you can set limits on top of `PQ402_MAX_LAMPORTS`. They are off until you set one, in the same place as the settings above. A value that isn't valid, or is empty, stops the server at start.

Check that they hold: at start, the server's log lists them. A misspelled name is ignored. If your agent has no `pq402_policy_status` tool, no rules are active.

| Variable | What it sets |
|---|---|
| `PQ402_MAX_LAMPORTS_PER_DAY` | The most to pay in any 24 hours, to everyone together |
| `PQ402_MAX_LAMPORTS_PER_SELLER_PER_DAY` | The most to pay one seller in any 24 hours. A seller is the origin of the URL, such as `https://api.example.com`. A dot at the end of the name makes no difference, and `localhost`, `127.0.0.1`, `[::1]` and the other names of this computer, such as `shop.localhost`, are one seller if the port is the same |
| `PQ402_EXPIRES_AT` | No payment is made from this time on. With a time zone, such as `2027-01-31T18:00:00Z` |
| `PQ402_FREEZE_AFTER` | Freezes all payments after this many blocked payments in a row |
| `PQ402_POLICY_DIR` | Where the state is kept. By default `~/.pq402/policy`. An absolute path to a directory that only you can open |

- **Counted:** every payment that was sent, also one whose outcome is unknown. A payment that was held when the server was killed stays counted too, for 48 hours instead of 24, because it isn't known when it left.
- **Blocked:** a price above a daily limit or above `PQ402_MAX_LAMPORTS` counts for the freeze. A sent payment starts the count again. The freeze is an alarm: a seller with high prices can cause one, and a small payment can avoid one. The daily limits are what protects you.
- **Stop:** ask your agent to stop payments, or type `npx -y @pq402xyz/mcp stop`. It works in every app that has spending rules and uses the same folder, for each payment that hasn't been sent. One that was sent can't be recalled. An app without rules, or with another `PQ402_POLICY_DIR`, goes on paying.
- **Resume:** after a stop or a freeze, type `npx -y @pq402xyz/mcp resume` in a terminal and confirm. No tool can do it. Resuming doesn't reset what was spent, and doesn't change an end date. If you set `PQ402_POLICY_DIR`, set it for these commands too.

**Several apps at once** share one state, so their payments count together. Give each app the same rules: an app applies its own limits, and one without rules isn't limited, counted or stopped. One payment is prepared at a time. Another waits up to 10 seconds, and is then refused.

**If payments stay refused because another app is preparing one,** a lock may be stuck. The lock of a killed server is usually removed by itself, but not if the computer's name has changed since, or if another program got its process ID. Quit every app that runs a PQ402 server, then delete the files in the folder whose names start with `lock`. The server doesn't start if it can't write to the folder, for example because the disk is full, or if the folder's file system has no hard links.

**If the state can't be read or written,** nothing is paid. The server's log says why. If the file is damaged, delete `state.json`, which also forgets what was spent in the last 24 hours and ends a freeze. That works at once, also in a server that is running.

**`pq402_policy_status` says `unavailable`** if no payment could be made because of the state or the folder, such as a folder that other users can open, or a lock that has been there for more than 10 minutes. It changes nothing, so it can't notice a full disk.

**What these rules can't do.** They run in this server, on your computer. The blockchain doesn't enforce them. Someone who takes the wallet key can ignore them. So can an agent that can run commands or change files as you: it can edit the settings, delete the state, pay with the key file, or open a terminal of its own and type `resume`. To keep such an agent out, run it as another user or in a sandbox that can't reach `~/.pq402` or your app's settings.

## Optional Qavvi guard

An optional integration with [`@qavvi/capsules`](https://www.npmjs.com/package/@qavvi/capsules), a separate project. Every payment is checked before it is signed, and a payment above your limit is blocked. It is off by default, needs Node.js 22.13 or later, and comes with the first version from 0.9.0. The package isn't installed with this one, so name both:

```json
{
  "mcpServers": {
    "pq402": {
      "command": "npx",
      "args": ["-y", "-p", "@pq402xyz/mcp", "-p", "@qavvi/capsules@0.37.0", "pq402-mcp", "--qavvi-guard"],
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

Then ask your agent to pay `http://localhost:4020/protected`. Results and receipts say `local-sim`. If your own local server uses the simulator from another port, set `PQ402_API` to `http://localhost:4020/api/v1`.

Without `PQ402_API`, the local seller's own address answers as the facilitator, and a dishonest program could only pretend to be a simulator. So the result then says that the seller calls it one, with `simulatedAccordingTo: "seller"`. With `PQ402_API`, that facilitator has to say so too, or nothing is signed.

## Security

- `PQ402_MAX_LAMPORTS` applies to each payment, not to the total. For a total, set [spending rules](#spending-rules). Keep only what you can lose in a wallet.
- Key files are not encrypted. Other users can't read them, except on Windows, where the folder's own permissions apply. An agent that can read your files can read them too.
- A payment is never retried. If one is unproven, the result has its transaction ID and a link that looks it up on Edgenet. Open it before paying again. If it shows no record, look again after two minutes, because the payment can still land. If your app stopped waiting or you cancelled the call, the payment may still have gone through: the ID is in the server's log. From 0.10.0, the server first asks the facilitator for the receipt, once. If it gets one, the outcome is `paid`, even if the seller's answer was lost. With `paid`, `isError` is `true` only if the seller answered with a status of 400 or higher, so a settled payment doesn't look like one to repeat.
- What a seller returns is marked as untrusted and cut to 4,000 characters. Its shorter texts, such as a reason for a refusal, are in a block of their own and in `untrustedText`, never in the server's own statements. All of it can still try to mislead a model, so review what your agent does with it.
- A seller chooses the URL that its receipt names. If that isn't the URL that was paid, the result says so and `receiptUrlMatches` is `false`. The payment is still `paid`.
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
