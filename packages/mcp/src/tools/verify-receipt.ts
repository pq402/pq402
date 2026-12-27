import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  ASSET_USDC,
  decodeHeaderJson,
  decodeReceiptKey,
  equalBytes,
  HOSTED_RECEIPT_KEY,
  NETWORK_LOCAL_SIM,
  receiptKeyFingerprint,
  verifyDeliveryReceipt,
} from "@pq402xyz/sdk";
import { z } from "zod";
import { clean, paidTo, rows } from "../text.js";

const split = z.strictObject({ payTo: z.string(), bps: z.number(), amount: z.string() });

const receiptFields = z.strictObject({
  mode: z.string(),
  network: z.string(),
  transaction: z.string(),
  payer: z.string(),
  payTo: z.string(),
  amount: z.string(),
  asset: z.string(),
  resource: z.string(),
  settledAt: z.string(),
  authorizationHash: z.string().optional(),
  qavviCapsuleReview: z.string().optional(),
  splits: z.array(split).max(3).optional(),
  order: z.string().optional().describe("Digest of the checkout order that was paid for"),
  transactionDigest: z.string().optional().describe("Digest of the exact Mainnet transaction that the payer authorized"),
  messageSha256: z.string().optional(),
  messageBlake3: z.string().optional(),
});

const receiptObject = z.strictObject({
  fields: receiptFields,
  signature: z.string().max(10_000),
  publicKey: z.string().max(10_000),
  hash: z.string(),
});

function parseReceipt(input: string | z.infer<typeof receiptObject>): z.infer<typeof receiptObject> {
  if (typeof input !== "string") return input;
  const text = input.trim();
  try {
    return receiptObject.parse(text.startsWith("{") ? JSON.parse(text) : decodeHeaderJson(text));
  } catch {
    throw new Error("That is not a PQ402 receipt as JSON or base64");
  }
}

const UNKNOWN_SIGNER =
  "The signature is valid, but the signer is unknown. Anyone can sign a receipt with their own key, so don't rely on this one unless you know the key.";
const SIMULATED = "This receipt is from a local simulator. It proves no real payment.";

export function registerVerifyReceipt(server: McpServer): void {
  server.registerTool(
    "pq402_verify_receipt",
    {
      title: "Check a payment receipt",
      description:
        "Checks a PQ402 receipt's ML-DSA-65 signature and who signed it. Works offline. A valid receipt from a trusted signer shows that " +
        "the facilitator saw the payment confirmed. It doesn't show that the seller delivered anything.",
      inputSchema: z.strictObject({
        receipt: z
          .union([receiptObject, z.string().max(40_000)])
          .describe("The receipt as an object, as JSON, or as the base64 value of the X-PQ402-RECEIPT header"),
        trustedKey: z
          .string()
          .refine((key) => decodeReceiptKey(key) !== null, "Not a base64 ML-DSA-65 public key")
          .optional()
          .describe("Trust this key instead of pq402.com's: a facilitator's receiptPublicKey, from a source you trust, not from the receipt"),
      }),
      outputSchema: z.object({
        result: z.enum(["trusted", "unknown_signer", "invalid"]),
        reason: z.string().nullable().describe("Why the receipt is invalid"),
        simulated: z.boolean().describe("True if the receipt is from a local simulator and proves no real payment"),
        signer: z.string().nullable().describe("BLAKE3 hash of the signer's key, in hex"),
        fields: receiptFields.nullable().describe("What the receipt says, or null if it is invalid"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ receipt: input, trustedKey }) => {
      const receipt = parseReceipt(input);
      const { fields } = receipt;
      const { valid, reason = "invalid_receipt" } = verifyDeliveryReceipt(receipt);
      const key = decodeReceiptKey(receipt.publicKey);
      if (!valid || !key) {
        return {
          structuredContent: { result: "invalid" as const, reason, simulated: false, signer: null, fields: null },
          content: [{ type: "text", text: `Invalid receipt: ${reason}. It proves nothing.` }],
        };
      }
      const signer = receiptKeyFingerprint(key);
      const trusted = trustedKey === undefined ? signer === HOSTED_RECEIPT_KEY : equalBytes(key, decodeReceiptKey(trustedKey)!);
      const simulated = [fields.network, fields.mode].includes(NETWORK_LOCAL_SIM);

      const verdict = trusted
        ? `Valid receipt, signed by ${trustedKey === undefined ? "the facilitator at pq402.com" : "the key you gave"}.`
        : UNKNOWN_SIGNER;
      const meaning = simulated
        ? SIMULATED
        : "At most, a receipt shows that the facilitator saw the payment confirmed. It doesn't show that the seller delivered anything.";
      const details = rows([
        ["transaction", clean(fields.transaction)],
        ["network", clean(fields.network)],
        ["payer", clean(fields.payer)],
        ["paid to", paidTo(fields)],
        ["price", `${clean(fields.amount)} ${fields.asset === ASSET_USDC ? "millionths of a USDC" : "lamports"}`],
        ["resource", clean(fields.resource)],
        ["settled at", clean(fields.settledAt)],
        ["signer key", signer],
      ]);
      return {
        structuredContent: { result: trusted ? ("trusted" as const) : ("unknown_signer" as const), reason: null, simulated, signer, fields },
        content: [{ type: "text", text: `${verdict}\n${meaning}\n\n${details}` }],
      };
    },
  );
}
