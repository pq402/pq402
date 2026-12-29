import { writeFileSync } from "node:fs";
import type { AgentPayment } from "@pq402xyz/sdk/agents";

/** Saves what was paid, with the receipt, in a file that only you can read. The tool ignores errors from `onPayment`, so this prints the payment if it can't. */
export function savePayment(payment: AgentPayment): void {
  const text = JSON.stringify(payment, null, 2);
  const file = `payment-${payment.transaction}.json`;
  try {
    writeFileSync(file, text, { mode: 0o600 });
    console.log("saved      ", file);
  } catch {
    console.error(`Couldn't save ${file}. Keep this:\n${text}`);
  }
}
