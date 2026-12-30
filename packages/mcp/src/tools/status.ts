import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  callJson,
  decodeReceiptKey,
  HOSTED_RECEIPT_KEY,
  NETWORK_LOCAL_SIM,
  PQ402_API_BASE,
  receiptKeyFingerprint,
  type FacilitatorStatus,
} from "@pq402xyz/sdk";
import { z } from "zod";
import type { Context } from "../server.js";
import { clean, rows } from "../text.js";

type Status = Partial<FacilitatorStatus> & { replayProtection?: { ready?: unknown } };

const known = (value: unknown) => (value === undefined || value === null ? null : clean(value));

export function registerStatus(server: McpServer, { config, fetch }: Context): void {
  const api = config.api ?? PQ402_API_BASE;
  server.registerTool(
    "pq402_status",
    {
      title: "Show the facilitator's status",
      description: `Shows whether the PQ402 facilitator at ${new URL(api).host} can settle payments now, which network it uses, and which key signs its receipts.`,
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        healthy: z.boolean().describe("Whether it can settle payments"),
        api: z.string(),
        httpStatus: z.number(),
        cluster: z.string().nullable(),
        simulated: z.boolean().describe("True for a local simulator, whose payments aren't real"),
        slot: z.string().nullable(),
        solanaCore: z.string().nullable(),
        feePayer: z.string().nullable(),
        balanceLamports: z.string().nullable(),
        receiptKeyFingerprint: z.string().nullable().describe("BLAKE3 hash of the ML-DSA-65 receipt key, in hex"),
        isHostedReceiptKey: z.boolean().describe("Whether it is pq402.com's key, as built into this server"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async () => {
      const { status, body } = await callJson(fetch, `${api}/status`);
      const live = body as Status;
      const key = decodeReceiptKey(live.receiptPublicKey);
      const fingerprint = key && receiptKeyFingerprint(key);
      const result = {
        // Without its replay store, a facilitator refuses every payment.
        healthy: status === 200 && live.ok === true && live.replayProtection?.ready !== false,
        api,
        httpStatus: status,
        cluster: known(live.cluster),
        simulated: live.cluster === NETWORK_LOCAL_SIM,
        slot: known(live.slot),
        solanaCore: known(live.solanaCore),
        feePayer: known(live.facilitator?.address),
        balanceLamports: known(live.facilitator?.balanceLamports),
        receiptKeyFingerprint: fingerprint,
        isHostedReceiptKey: fingerprint === HOSTED_RECEIPT_KEY,
      };
      const text = rows([
        ["facilitator", `${result.healthy ? "healthy" : "not healthy"} (${api}, HTTP ${status})`],
        ["network", result.simulated ? "local simulator, no real payments" : result.cluster ? `Solana ${result.cluster}` : "unknown"],
        ["slot", result.slot ?? "unknown"],
        ["fee payer", result.feePayer ?? "unknown"],
        ["fee payer's balance", result.balanceLamports ? `${result.balanceLamports} lamports of ${result.simulated ? "simulated" : "test"} SOL` : "unknown"],
        ["receipt key", `${fingerprint ?? "unknown"} (${result.isHostedReceiptKey ? "pq402.com's key" : "not pq402.com's key"})`],
      ]);
      return { structuredContent: result, content: [{ type: "text", text }] };
    },
  );
}
