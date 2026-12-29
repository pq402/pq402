import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { PolicyStatus } from "@pq402xyz/sdk/agents";
import { z } from "zod";
import { PolicyRefusal, type ServerPolicy } from "../policy.js";
import { clean, errorText, rows } from "../text.js";

const RESUME = "Only a person can resume payments, and the server's README says how. No tool can, so don't try: tell the user";

const statusSchema = z.object({
  state: z.enum(["active", "stopped", "frozen", "expired", "unavailable"]).describe("Payments are made only while this is active"),
  problem: z.string().nullable().describe("Why the state is unavailable"),
  expiresAt: z.string().nullable().describe("No payment is made from this time on"),
  blocked: z.number().nullable().describe("Blocked payments in a row"),
  freezeAfter: z.number().nullable().describe("How many blocked payments in a row freeze all payments"),
  limits: z
    .array(
      z.object({
        network: z.string(),
        asset: z.string(),
        seller: z.string().nullable().describe("Null for the limit on everyone together"),
        limit: z.string().describe("Lamports in any 24 hours"),
        used: z.string().describe("Paid or held in the last 24 hours, with payments whose outcome is unknown. One that the server didn't finish counts for 48 hours"),
        remaining: z.string(),
      }),
    )
    .describe("The daily limits"),
  maxLamportsPerSellerPerDay: z.string().nullable().describe("The limit for each seller, also those that weren't paid yet"),
});

const describeState = ({ state }: PolicyStatus) =>
  state === "active" ? "active" : state === "expired" ? "expired. Only the user can change the end date, with PQ402_EXPIRES_AT" : `${state}. ${RESUME}`;

export function registerPolicy(server: McpServer, policy: ServerPolicy, perSeller: number | undefined, log: (message: string) => void): void {
  const maxLamportsPerSellerPerDay = perSeller === undefined ? null : String(perSeller);
  server.registerTool(
    "pq402_policy_status",
    {
      title: "Show the user's spending rules",
      description:
        "Shows whether payments are active, stopped, frozen or past their end date, and what is left of the user's limits for 24 hours. Changes nothing. " +
        "The limits are shared with other apps that use the same rules. Only the user can change them. " + `${RESUME}.`,
      inputSchema: z.strictObject({}),
      outputSchema: statusSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      let status: PolicyStatus;
      try {
        status = await policy.status();
      } catch (error) {
        if (!(error instanceof PolicyRefusal)) throw error;
        const structuredContent = { state: "unavailable", problem: error.message, expiresAt: null, blocked: null, freezeAfter: null, limits: [], maxLamportsPerSellerPerDay };
        return { isError: true, structuredContent, content: [{ type: "text", text: `${error.message}, so nothing is paid. The reason is in this server's log, which only the user can open.` }] };
      }
      const { expiresAt, blocked, freezeAfter } = status;
      const limits = status.limits.map((line) => ({ ...line, seller: line.seller === null ? null : clean(line.seller) }));
      const text = rows([
        ["payments", describeState(status)],
        ...limits.map(({ seller, limit, used, remaining }): [string, string] => [
          `24 hours, ${seller ?? "everyone together"}`,
          `${used} of ${limit} lamports used, ${remaining} left`,
        ]),
        ...(maxLamportsPerSellerPerDay === null ? [] : [["24 hours, any other seller", `${maxLamportsPerSellerPerDay} lamports`] as [string, string]]),
        ["end date", expiresAt ?? "none"],
        ["blocked in a row", freezeAfter === null ? `${blocked}` : `${blocked}. ${freezeAfter} freeze all payments`],
      ]);
      return { structuredContent: { ...status, limits, problem: null, maxLamportsPerSellerPerDay }, content: [{ type: "text", text }] };
    },
  );
  server.registerTool(
    "pq402_stop_payments",
    {
      title: "Stop all payments",
      description:
        "Stops every PQ402 payment that hasn't been sent, here and in other apps that share the user's spending rules. " +
        "Use it when the user asks, or when payments look wrong. It can't recall a payment that was already sent. " + `${RESUME}.`,
      inputSchema: z.strictObject({}),
      outputSchema: z.object({ stopped: z.literal(true), saved: z.boolean().describe("False if it holds only for this server, until it restarts") }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        await policy.stop();
      } catch (error) {
        const text = `This server makes no more payments, but the stop couldn't be saved: ${errorText(error)}. Other apps may still pay, and so may this one after a restart. Tell the user now.`;
        return { isError: true, structuredContent: { stopped: true, saved: false }, content: [{ type: "text", text }] };
      }
      // Only here, where a person looks and a model doesn't.
      log("payments are stopped. To resume, type `npx -y @pq402xyz/mcp resume` in a terminal, with the same PQ402_POLICY_DIR if you set one");
      const text = `Payments are stopped. A payment that was already sent can't be recalled. ${RESUME}.`;
      return { structuredContent: { stopped: true, saved: true }, content: [{ type: "text", text }] };
    },
  );
}
