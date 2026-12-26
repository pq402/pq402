import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import {
  decodeHeaderJson,
  decodeReceiptKey,
  equalBytes,
  HOSTED_RECEIPT_KEY,
  ASSET_USDC,
  BRIDGE_NOTICE,
  NETWORK_LOCAL_SIM,
  NETWORK_MAINNET_BRIDGE,
  receiptKeyFingerprint,
  verifyDeliveryReceipt,
  type SignedDeliveryReceipt,
} from "../index.js";
import { CliError, errorText, EXIT, printJson, rows, say, type Command, type Io } from "./io.js";

/** Reads `value` as a file, or returns null if no such file can exist. */
async function readIfFile(value: string): Promise<string | null> {
  try {
    return await readFile(value, "utf8");
  } catch (error) {
    // An inline receipt or key is longer than a file name may be.
    if (["ENOENT", "ENAMETOOLONG"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw new CliError(EXIT.usage, errorText(error));
  }
}

async function readReceipt(argument: string, io: Io): Promise<SignedDeliveryReceipt> {
  const text = (argument === "-" ? await io.stdin() : ((await readIfFile(argument)) ?? argument)).trim();
  try {
    const receipt = text.startsWith("{")
      ? (JSON.parse(text) as SignedDeliveryReceipt)
      : decodeHeaderJson<SignedDeliveryReceipt>(text);
    const { fields, signature, publicKey, hash } = receipt;
    if (fields && typeof fields === "object" && [signature, publicKey, hash].every((part) => typeof part === "string")) {
      return receipt;
    }
  } catch {
    // Reported below, with the same message as JSON of another shape.
  }
  throw new CliError(EXIT.usage, "That is not a file with a PQ402 receipt, or a receipt as JSON or base64");
}

async function readKey(argument: string): Promise<Uint8Array> {
  const key = decodeReceiptKey((await readIfFile(argument)) ?? argument);
  if (!key) throw new CliError(EXIT.usage, "--key is not a base64 ML-DSA-65 public key, or a file with one");
  return key;
}

export const verify: Command = {
  summary: "Check a receipt offline",
  help: `Usage: pq402 verify <receipt> [--key <key>] [--json]

Checks a receipt's ML-DSA-65 signature and who signed it. Works offline.

<receipt> is a file, the receipt itself, or - to read standard input. It can be
JSON or the base64 value of the X-PQ402-RECEIPT header.

A receipt carries its own public key, so a matching signature alone doesn't
show who signed. The key must also be the one you trust: the facilitator at
pq402.com, or the one you pass with --key.

A valid receipt shows that the facilitator saw the payment confirmed. It
doesn't show that the seller delivered anything. A receipt from the local
simulator (pq402 dev) says "local-sim" and proves no real payment.

Options:
  --key <key>  Trust this key instead: base64, or a file with base64. A
               facilitator publishes it as receiptPublicKey in /status.
  --json       Print the result as JSON

Exits with 0 if the receipt is valid and the signer trusted, 1 if it is
invalid, 2 if it can't be read, and 3 if the signature is valid but the signer
is unknown.`,

  async run(args, io) {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: { key: { type: "string" }, json: { type: "boolean" } },
    });
    if (positionals.length !== 1) throw new CliError(EXIT.usage, "Give one receipt: a file, JSON, base64, or -");
    const trusted = values.key === undefined ? null : await readKey(values.key);
    const receipt = await readReceipt(positionals[0]!, io);

    const { valid, reason } = verifyDeliveryReceipt(receipt);
    const signer = receiptKeyFingerprint(receipt.publicKey);
    const key = decodeReceiptKey(receipt.publicKey);
    const known = valid && key !== null && (trusted ? equalBytes(key, trusted) : signer === HOSTED_RECEIPT_KEY);

    if (values.json) {
      printJson(io, { valid, trustedSigner: known, reason, signer, fields: receipt.fields });
    } else if (!valid) {
      say(io.stdout, `Invalid receipt: ${reason}`);
    } else {
      const { fields } = receipt;
      say(io.stdout, known ? "Valid receipt from the trusted facilitator" : "Valid signature, but the signer is unknown");
      if (fields.network === NETWORK_MAINNET_BRIDGE) say(io.stdout, BRIDGE_NOTICE);
      if (fields.network === NETWORK_LOCAL_SIM) say(io.stdout, "Simulated: it came from a local simulator (pq402 dev) and proves no real payment");
      rows(io.stdout, [
        ["transaction", fields.transaction],
        ["network", fields.network],
        ["payer", fields.payer],
        ["paid to", fields.splits ? fields.splits.map((item) => `${item.payTo} (${item.amount})`).join(", ") : fields.payTo],
        ["price", `${fields.amount} ${fields.asset === ASSET_USDC ? "millionths of a USDC" : "lamports"}`],
        ["resource", fields.resource],
        ["settled at", fields.settledAt],
        ["signer key", signer],
      ]);
      if (!known) say(io.stderr, "Anyone can sign a receipt with their own key. Don't rely on this one unless you know the key.");
    }
    if (!valid) return EXIT.failed;
    return known ? EXIT.ok : EXIT.unknownSigner;
  },
};
