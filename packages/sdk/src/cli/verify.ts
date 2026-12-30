import { readFile, stat } from "node:fs/promises";
import { parseArgs } from "node:util";
import {
  checkQavviVerdict,
  decodeHeaderJson,
  decodeReceiptKey,
  ASSET_USDC,
  BRIDGE_NOTICE,
  NETWORK_LOCAL_SIM,
  NETWORK_MAINNET_BRIDGE,
  verifyReceipt,
  type SignedDeliveryReceipt,
  type VerifyReceiptOptions,
} from "../index.js";
import { CliError, errorText, EXIT, printJson, rows, say, type Command, type Io } from "./io.js";

/** Far more than a receipt with its order needs. */
const MAX_FILE_BYTES = 1_000_000;

/** Reads `value` as a file, or returns null if no such file can exist. */
async function readIfFile(value: string): Promise<string | null> {
  try {
    if ((await stat(value)).size > MAX_FILE_BYTES) throw new CliError(EXIT.usage, "That file is too large to be a receipt or a key");
    return await readFile(value, "utf8");
  } catch (error) {
    if (error instanceof CliError) throw error;
    // An inline receipt or key is longer than a file name may be.
    if (["ENOENT", "ENAMETOOLONG"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw new CliError(EXIT.usage, errorText(error));
  }
}

/** Indented, deep nesting in a small file prints as gigabytes. */
const isDeep = (value: unknown, levels = 16): boolean =>
  typeof value === "object" && value !== null && (levels === 0 || Object.values(value).some((item) => isDeep(item, levels - 1)));

/** `receipt` is what the input claims, for display. `text` is what gets checked. */
async function readReceipt(argument: string, io: Io): Promise<{ text: string; receipt: SignedDeliveryReceipt }> {
  const text = (argument === "-" ? await io.stdin() : ((await readIfFile(argument)) ?? argument)).trim();
  try {
    const given = text.startsWith("{") ? (JSON.parse(text) as SignedDeliveryReceipt) : decodeHeaderJson<SignedDeliveryReceipt>(text);
    // A receipt of PQ402 Pay comes with its order.
    const receipt = (given as { receipt?: SignedDeliveryReceipt }).receipt ?? given;
    const { fields, signature, publicKey, hash } = receipt;
    if (!isDeep(receipt) && fields && typeof fields === "object" && [signature, publicKey, hash].every((part) => typeof part === "string")) {
      return { text, receipt };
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

const CONSTRAINTS = {
  "max-age": { type: "string" },
  network: { type: "string" },
  asset: { type: "string" },
  "pay-to": { type: "string" },
  "min-amount": { type: "string" },
  amount: { type: "string" },
  resource: { type: "string" },
  order: { type: "string" },
  checkout: { type: "string" },
} as const;

/** An empty value, such as an unset shell variable, must not switch a check off. */
function readConstraints(values: { [Name in keyof typeof CONSTRAINTS]?: string }): VerifyReceiptOptions {
  for (const name of Object.keys(CONSTRAINTS) as Array<keyof typeof CONSTRAINTS>) if (values[name] === "") throw new CliError(EXIT.usage, `--${name} is empty`);
  for (const name of ["max-age", "min-amount", "amount"] as const) {
    if (values[name] !== undefined && !/^[0-9]{1,20}$/.test(values[name])) throw new CliError(EXIT.usage, `--${name} must be a whole number`);
  }
  if (values["max-age"] !== undefined && Number(values["max-age"]) === 0) throw new CliError(EXIT.usage, "--max-age must be above zero");
  if (values.order !== undefined && !/^[0-9a-f]{64}$/.test(values.order)) throw new CliError(EXIT.usage, "--order must be an order digest: 64 lowercase hex characters");
  if ((values.order ?? values.checkout) !== undefined && (values["pay-to"] === undefined || (values["min-amount"] ?? values.amount) === undefined)) {
    throw new CliError(EXIT.usage, "--order and --checkout also need --pay-to, and --min-amount or --amount: anyone can put them in a payment of their own");
  }
  const { "max-age": maxAge, "pay-to": payTo, "min-amount": minAmount, checkout: checkoutId, network, asset, amount, resource, order } = values;
  const given = { maxAgeSeconds: maxAge === undefined ? undefined : Number(maxAge), payTo, minAmount, checkoutId, network, asset, amount, resource, order };
  return Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined));
}

/** The optional Qavvi Capsule review that signed contents name, or null. An older receipt has only the review's digest. */
function qavviOf({ network, ...fields }: SignedDeliveryReceipt["fields"], trusted: boolean) {
  const { qavviVerdict: verdict, qavviCapsuleReview: digest } = fields;
  if (verdict === undefined && digest === undefined) return null;
  // The policy names Mainnet, so no other payment can have one.
  const problem = verdict === undefined ? null : (checkQavviVerdict(fields) ?? (network === NETWORK_MAINNET_BRIDGE ? null : "policy_mismatch"));
  return { verified: trusted && verdict !== undefined && !problem, reason: problem ?? undefined, reviewDigest: digest, verdict: problem === "invalid_verdict" ? null : (verdict ?? null), qavviSignatureChecked: false };
}

export const verify: Command = {
  summary: "Check a receipt offline",
  help: `Usage: pq402 verify <receipt> [options]

Checks a receipt's ML-DSA-65 signature, who signed it, and what you require of
the payment. Works offline: it never uses the network.

<receipt> is a file, the receipt itself, or - to read standard input. It can be
JSON or the base64 value of the X-PQ402-RECEIPT header. If a PQ402 Pay receipt
comes with its order, every line of the order is checked too.

If the receipt names the verdict of an optional review by @qavvi/capsules, it
has to fit the payment: the exact transaction, and the policy, which is computed
again from the terms. Qavvi's own signature isn't checked here.

A receipt carries its own public key, so a matching signature alone doesn't
show who signed. The key must also be the one you trust: the facilitator at
pq402.com, or the one you pass with --key.

A valid receipt shows that the facilitator saw the payment confirmed. It
doesn't show that the seller delivered anything. A receipt from the local
simulator (pq402 dev) says "local-sim" and proves no real payment. Receipts are
public, so a valid one doesn't show that whoever sent it is the payer.

Options:
  --key <key>          Trust this key instead: base64, or a file with base64. A
                       facilitator publishes it as receiptPublicKey in /status.
  --json               Print the result as JSON
  --offline            Accepted for clarity. There is no other way

The receipt also has to match each of these that you give:
  --pay-to <address>   This address was paid. With a split payment, the amounts
                       below then count only its share
  --min-amount <n>     At least this much, in the asset's smallest unit
  --amount <n>         Exactly this much
  --asset <name>       SOL or USDC
  --network <name>     solana-edgenet-pq or solana-mainnet-bridge
  --resource <url>     Paid for exactly this URL
  --order <digest>     Paid for the order with this digest. Needs --pay-to and an amount
  --checkout <id>      Paid for this checkout. Needs --pay-to, an amount, and the order in the input
  --max-age <seconds>  Settled at most this long ago

Exit codes:
  0  Valid, signed by the trusted key, and everything you required matches
  1  Invalid, or something you required doesn't match
  2  Wrong usage, or a receipt that can't be read
  3  Valid signature, but the signer is unknown`,

  async run(args, io) {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: { key: { type: "string" }, json: { type: "boolean" }, offline: { type: "boolean" }, ...CONSTRAINTS },
    });
    if (positionals.length !== 1) throw new CliError(EXIT.usage, "Give one receipt: a file, JSON, base64, or -");
    const { key, json } = values;
    const required = readConstraints(values);
    const trusted = key === undefined ? {} : { trustedKeys: await readKey(key) };
    const { text, receipt } = await readReceipt(positionals[0]!, io);

    const first = verifyReceipt(text, { ...required, ...trusted });
    const known = first.signerTrusted;
    // An unknown signer has an exit code of its own, but only if nothing else is wrong.
    const result = !first.valid && first.reason === "facilitator_key_mismatch" ? verifyReceipt(text, { ...required, trustedKeys: receipt.publicKey }) : first;
    const { signer } = result;
    const qavvi = result.valid ? qavviOf(receipt.fields, known) : null;
    const reason = result.valid ? qavvi?.reason : result.reason;
    const valid = reason === undefined;

    if (json) {
      printJson(io, { valid, trustedSigner: known, reason, signer, fields: receipt.fields, ...(qavvi && { qavvi }) });
    } else if (!valid) {
      if (qavvi) say(io.stdout, `Refused: the signature is valid, but the Qavvi Capsule verdict doesn't fit the payment: ${reason}`);
      else say(io.stdout, result.signatureValid && reason !== "receipt_hash_mismatch" ? `Refused: the signature is valid, but ${reason}` : `Invalid receipt: ${reason}`);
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
        ["signer key", signer!],
      ]);
      if (qavvi) {
        const { verdict } = qavvi;
        say(io.stdout, "", "Qavvi Capsule Review (optional integration with @qavvi/capsules)");
        rows(io.stdout, [
          ["verdict", !verdict ? "none in this receipt, only the review's digest" : known ? "verified: it fits this payment" : "fits this payment, but the signer is unknown"],
          ...(verdict ? ([["verdict ID", verdict.verdictId], ["policy hash", `${verdict.policyHash} (matches the terms)`], ["tx digest", `${verdict.txDigest} (matches the receipt)`], ["reviewed at", verdict.reviewedAt]] as Array<[string, string]>) : []),
          ["review digest", String(qavvi.reviewDigest)],
        ]);
        say(io.stdout, "The payer's client reports the review. Neither PQ402's facilitator nor this command checks Qavvi's own signature.");
      }
      if (!known) say(io.stderr, "Anyone can sign a receipt with their own key. Don't rely on this one unless you know the key.");
    }
    if (!valid) return EXIT.failed;
    return known ? EXIT.ok : EXIT.unknownSigner;
  },
};
