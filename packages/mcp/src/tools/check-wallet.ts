import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { callJson, PQ402_API_BASE } from "@pq402xyz/sdk";
import { z } from "zod";
import type { Context } from "../server.js";
import { rows } from "../text.js";
import { isAddress } from "../wallet.js";

const VERDICTS = {
  exposed:
    "Public key exposed. This address is an Ed25519 public key. A large enough quantum computer could work out its secret key. None is publicly known to exist.",
  unused:
    "Not on-chain yet. Mainnet has no record of this address. It is still an Ed25519 public key, so its first transaction, sent or received, will publish the key.",
  no_key:
    "No private key. This address isn't an Ed25519 public key, so there is no secret key to work out. A program controls it. The wallets behind it may still be exposed.",
  not_wallet:
    "Not a wallet. This address isn't an ordinary wallet, so a wallet report doesn't apply. Check the wallet that controls it instead.",
  unconfirmed:
    "Not confirmed. This address is an Ed25519 public key, but Mainnet's record of it couldn't be read. The key is exposed if the address has ever been used. Try again later.",
} as const;

const UNREAD = "couldn't be read";

const BACKUP_KEYS = {
  registered: "registered",
  none: "none registered",
  unread: UNREAD,
  not_open: "Solana's registry isn't open yet",
} as const;

const exposure = z.object({
  address: z.string(),
  verdict: z.enum(Object.keys(VERDICTS) as Array<keyof typeof VERDICTS>),
  chain: z
    .object({
      lamports: z.number(),
      kind: z.string().max(40).regex(/^[a-z ]+$/),
      history: z
        .object({
          transactions: z.number(),
          capped: z.boolean().describe("There are more transactions than were counted"),
          signed: z.boolean().nullable().describe("Whether the address has signed one. Null if only a sample was read"),
          read: z.number().describe("How many transactions were read to find a signature"),
        })
        .nullable(),
    })
    .nullable()
    .describe("What Mainnet shows, or null if it couldn't be read"),
  backupKey: z
    .enum(Object.keys(BACKUP_KEYS) as Array<keyof typeof BACKUP_KEYS>)
    .nullish()
    .catch(null)
    .describe("Whether Solana's key registry has post-quantum backup keys for this wallet. They don't protect its funds today"),
});

type History = NonNullable<NonNullable<z.infer<typeof exposure>["chain"]>["history"]>;

function signedText({ signed, read }: History): string {
  if (signed) return "yes";
  if (signed === false) return "none found";
  return read ? `none in ${read} sampled` : UNREAD;
}

export function registerCheckWallet(server: McpServer, { config, fetch }: Context): void {
  const api = config.api ?? PQ402_API_BASE;
  server.registerTool(
    "pq402_check_wallet",
    {
      title: "Check a wallet's quantum exposure",
      description:
        `Reports whether a Solana Mainnet address exposes an Ed25519 public key. Sends the address to ${new URL(api).host}, ` +
        "which reads its public record. Only pass a public address, never a seed phrase or secret key.",
      inputSchema: z.strictObject({
        // Checked before sending, so a secret pasted by mistake stays on this computer. Not repeated either.
        address: z
          .string()
          .refine(isAddress, "That isn't a Solana address. Nothing was sent.")
          .describe("A Solana Mainnet address in base58"),
      }),
      outputSchema: exposure,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ address }) => {
      const { status, body } = await callJson(fetch, `${api}/check`, { address, history: true });
      if (status === 429) {
        const wait = (body as { retryAfterSeconds?: unknown }).retryAfterSeconds;
        throw new Error(`Too many checks right now. Try again ${typeof wait === "number" ? `in ${wait} seconds` : "later"}.`);
      }
      const { data } = exposure.safeParse(body);
      if (status !== 200 || data?.address !== address) throw new Error(`The check failed (HTTP ${status})`);

      const { chain } = data;
      const history = chain?.history;
      const details = rows([
        ["address", address],
        ...(chain
          ? ([
              ["account", chain.kind],
              ["balance", `${chain.lamports / 1e9} SOL`],
              ["transactions", history ? `${history.transactions}${history.capped ? "+" : ""}` : UNREAD],
              ["has signed", history ? signedText(history) : UNREAD],
            ] as Array<[string, string]>)
          : ([["Mainnet data", UNREAD]] as Array<[string, string]>)),
        ...(data.backupKey ? ([["backup keys", BACKUP_KEYS[data.backupKey]]] as Array<[string, string]>) : []),
      ]);
      return {
        structuredContent: data,
        content: [{ type: "text", text: `${VERDICTS[data.verdict]}\n\n${details}` }],
      };
    },
  );
}
