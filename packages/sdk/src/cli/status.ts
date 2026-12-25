import { parseArgs } from "node:util";
import { decodeReceiptKey, HOSTED_RECEIPT_KEY, NETWORK_LOCAL_SIM, receiptKeyFingerprint, type FacilitatorStatus } from "../index.js";
import { apiBase, callApi, EXIT, printJson, rows, solName, type Command } from "./io.js";

type Status = Partial<FacilitatorStatus> & { replayProtection?: { store?: string; ready?: boolean } };

export const status: Command = {
  summary: "Show whether the facilitator is up",
  help: `Usage: pq402 status [--json] [--api <url>]

Shows the live state of the facilitator, which settles payments on Solana
Edgenet and signs their receipts. Also works with the simulator of pq402 dev:
pq402 status --api http://localhost:4020/api/v1

Options:
  --json       Print the full answer as JSON
  --api <url>  Ask another facilitator (default: https://pq402.com/api/v1)

Exits with 0 if the facilitator can settle payments, and with 1 if it can't or
doesn't answer.`,

  async run(args, io) {
    const { values } = parseArgs({ args, options: { json: { type: "boolean" }, api: { type: "string" } } });
    const api = apiBase(values.api);
    const answer = await callApi(io, `${api}/status`);
    const body = answer.body as Status;
    const replay = body.replayProtection;
    // Without its replay store, a facilitator refuses every payment.
    const healthy = answer.status === 200 && body.ok === true && replay?.ready !== false;

    if (values.json) printJson(io, body);
    else {
      const show = (value: unknown) => (value === undefined || value === null ? "unknown" : String(value));
      const key = decodeReceiptKey(body.receiptPublicKey);
      const print = key && receiptKeyFingerprint(key);
      const lamports = body.facilitator?.balanceLamports;
      const network = body.cluster === NETWORK_LOCAL_SIM ? `${body.cluster}, simulated on this computer` : `Solana ${show(body.cluster)}`;
      rows(io.stdout, [
        ["facilitator", `${healthy ? "healthy" : "not healthy"} (${api}, HTTP ${answer.status})`],
        ["network", `${network}, slot ${show(body.slot)}, version ${show(body.solanaCore)}`],
        ["fee payer", show(body.facilitator?.address)],
        ["balance", lamports ? `${Number(lamports) / 1e9} ${solName(body.cluster)}` : "unknown"],
        ["replay store", replay ? `${show(replay.store)}, ${replay.ready ? "ready" : "not ready"}` : "unknown"],
        ["receipt key", `${show(print)}${print === HOSTED_RECEIPT_KEY ? " (built into this CLI)" : ""}`],
      ]);
    }
    return healthy ? EXIT.ok : EXIT.failed;
  },
};
