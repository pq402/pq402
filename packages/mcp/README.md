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

Set these under `env` in the JSON above, next to `args`. A model can't change them.

| Variable | Default | What it sets |
|---|---|---|
| `PQ402_MAX_LAMPORTS` | `10000000` (0.01 SOL) | The most one payment can cost. A model can ask for less, never more |
| `PQ402_KEY_DIR` | `~/.pq402/keys` | Where wallets are saved. An absolute path to a directory that only you can open |
| `PQ402_API` | `https://pq402.com/api/v1` | The facilitator to trust. For a local payment, the default is the simulator that asks for it |

## Work offline

Start the local simulator in a terminal:

```bash
npx @pq402xyz/sdk dev
```

Then ask your agent to pay `http://localhost:4020/protected`. Results and receipts say `local-sim`, because no real payment is made. If your own local server uses the simulator from another port, set `PQ402_API` to `http://localhost:4020/api/v1`.

## Security

- The limit applies to each payment, not to the total. Keep only what you can lose in a wallet.
- Key files are not encrypted. Other users can't read them, except on Windows, where the folder's own permissions apply. An agent that can read your files can read them too.
- A payment is never retried. If one is unproven, the result has its transaction ID. Look it up before paying again.
- What a seller returns is marked as untrusted and cut to 4,000 characters. It can still try to mislead a model, so review what your agent does with it.
- If a URL asks for no payment, only its status is returned. Redirects aren't followed.
- A valid receipt shows that the facilitator saw the payment confirmed. It doesn't show that the seller delivered anything.

Report a problem as described in the [security policy](https://github.com/pq402/pq402/blob/main/SECURITY.md).

## More

- [`@pq402xyz/sdk`](https://github.com/pq402/pq402/tree/main/packages/sdk): the same payments from code or the command line
- [Protocol](https://github.com/pq402/pq402/blob/main/docs/PROTOCOL.md) and [threat model](https://github.com/pq402/pq402/blob/main/docs/THREAT-MODEL.md)
- [Changelog](https://github.com/pq402/pq402/blob/main/CHANGELOG.md)

MIT license.
