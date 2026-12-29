import { parseArgs } from "node:util";
import { base58Decode } from "../index.js";
import { apiBase, callApi, CliError, EXIT, printJson, rows, say, type Command } from "./io.js";

/** The answer of `POST /check`. */
interface Exposure {
  address: string;
  verdict: string;
  chain: null | {
    lamports: number;
    kind: string;
    history: null | { transactions: number; capped: boolean; signed: boolean | null; read: number };
  };
  /** Missing in answers from before 0.10.3. */
  backupKey?: string | null;
}

export const VERDICTS = new Map<string, [title: string, ...body: string[]]>([
  ["exposed", [
    "Public key exposed",
    "This address is an Ed25519 public key. A large enough quantum computer could",
    "work out its secret key. None is publicly known to exist.",
  ]],
  ["unused", [
    "Not on-chain yet",
    "Mainnet has no record of this address. It is still an Ed25519 public key, so",
    "its first transaction, sent or received, will publish the key.",
  ]],
  ["no_key", [
    "No private key",
    "This address isn't an Ed25519 public key, so there is no secret key to work",
    "out. A program controls it. The wallets behind it may still be exposed.",
  ]],
  ["not_wallet", [
    "Not a wallet",
    "This address isn't an ordinary wallet, so a wallet report doesn't apply.",
    "Check the wallet that controls it instead.",
  ]],
  ["unconfirmed", [
    "Not confirmed",
    "This address is an Ed25519 public key, but Mainnet's record of it couldn't be",
    "read. The key is exposed if the address has ever been used. Try again later.",
  ]],
]);

const UNREAD = "couldn't be read";
const BACKUP_KEYS = new Map<unknown, string>([
  ["registered", "registered"],
  ["none", "none registered"],
  ["unread", UNREAD],
  ["not_open", "Solana's registry isn't open yet"],
]);

function signedText({ signed, read }: { signed: boolean | null; read: number }): string {
  if (signed) return "yes";
  if (signed === false) return "none found";
  return read ? `none in ${read} sampled` : UNREAD;
}

export function isAddress(value: string): boolean {
  try {
    return value.length <= 44 && base58Decode(value).length === 32;
  } catch {
    return false;
  }
}

export function tooMany(body: unknown): CliError {
  const wait = (body as { retryAfterSeconds?: unknown }).retryAfterSeconds;
  return new CliError(EXIT.failed, `Too many checks right now. Try again in ${String(wait)} seconds.`);
}

export const check: Command = {
  summary: "See whether a Mainnet address exposes its Ed25519 key",
  help: `Usage: pq402 check <mainnet-address> [--json] [--api <url>]

Reports whether a Solana Mainnet address exposes an Ed25519 public key. An
ordinary Solana address is its public key, so a wallet counts as exposed
whether or not it has ever signed.

The address is sent to pq402.com (or to --api), which reads its public record
from a Mainnet server. Never paste a seed phrase or secret key.

Options:
  --json       Print the full answer as JSON
  --api <url>  Use another PQ402 API (default: https://pq402.com/api/v1)

Exits with 0 for any clear answer, exposed or not, and with 1 if Mainnet
couldn't be read.`,

  async run(args, io) {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: { json: { type: "boolean" }, api: { type: "string" } },
    });
    const address = positionals[0]?.trim();
    if (!address || positionals.length !== 1) throw new CliError(EXIT.usage, "Give one Mainnet address");
    // Checked before sending, so a secret pasted by mistake stays on this computer. Not repeated either.
    if (!isAddress(address)) throw new CliError(EXIT.usage, "That isn't a Solana address. Nothing was sent.");

    const { status, body } = await callApi(io, `${apiBase(values.api)}/check`, { address, history: true });
    if (status === 429) throw tooMany(body);
    const result = body as Exposure;
    const verdict = VERDICTS.get(result.verdict);
    if (status !== 200 || !verdict || result.address !== address) {
      throw new CliError(EXIT.failed, `The check failed (HTTP ${status})`);
    }

    if (values.json) printJson(io, result);
    else {
      const [title, ...text] = verdict;
      say(io.stdout, title, ...text, "");
      const { chain } = result;
      const history = chain?.history;
      const backupKey = BACKUP_KEYS.get(result.backupKey);
      rows(io.stdout, [
        ["address", address],
        ...(chain
          ? ([
              ["account", chain.kind],
              ["balance", `${chain.lamports / 1e9} SOL`],
              ["transactions", history ? `${history.transactions}${history.capped ? "+" : ""}` : UNREAD],
              ["has signed", history ? signedText(history) : UNREAD],
            ] as Array<[string, string]>)
          : ([["Mainnet data", UNREAD]] as Array<[string, string]>)),
        ...(backupKey ? ([["backup keys", backupKey]] as Array<[string, string]>) : []),
      ]);
    }
    return result.verdict === "unconfirmed" ? EXIT.failed : EXIT.ok;
  },
};
