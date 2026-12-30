import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { PQ402_API_BASE } from "@pq402xyz/sdk";
import { z } from "zod";
import type { Context } from "../server.js";
import { rows } from "../text.js";
import { createWallet } from "../wallet.js";

export function registerKeygen(server: McpServer, { config }: Context): void {
  server.registerTool(
    "pq402_keygen",
    {
      title: "Create a test wallet",
      description:
        "Creates an ML-DSA-44 wallet and saves its key to a new file on this computer. Returns the address, the public key and the file's path, " +
        "never the seed. The file is not encrypted. The wallet works only on Solana Edgenet and the local simulator: never send Mainnet funds to it. " +
        "It starts empty. pq402_pay_edgenet doesn't need one: without it, a temporary wallet is funded and used.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        address: z.string(),
        publicKey: z.string().describe("ML-DSA-44 public key in base64"),
        file: z.string().describe("Where the key is saved. Don't open it: it holds the seed"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async () => {
      const wallet = await createWallet(config.keyDir);
      const text = [
        rows([["address", wallet.address], ["key file", wallet.file]]),
        "The key file is not encrypted. Anyone who has it can spend from the wallet, so keep it private.",
        "The wallet works only on Solana Edgenet and the local simulator. Never send Mainnet funds to it.",
        `It is empty. To add test SOL, which has no value, POST {"address":"${wallet.address}"} to ${config.api ?? PQ402_API_BASE}/demo/faucet. Until then, paying from it fails.`,
      ].join("\n\n");
      return { structuredContent: wallet, content: [{ type: "text", text }] };
    },
  );
}
