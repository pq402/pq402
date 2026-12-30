import { writeFileSync } from "node:fs";
import type { AgentPayment } from "@pq402xyz/sdk/agents";

/**
 * Saves what was paid, with the receipt and the full URL, in a new file that only you can read. The tool ignores errors
 * from `onPayment`, so this prints the payment if it can't, also if the file already exists.
 */
export function savePayment(payment: AgentPayment): void {
  const text = JSON.stringify(payment, null, 2);
  const file = `payment-${payment.transaction}.json`;
  try {
    writeFileSync(file, text, { mode: 0o600, flag: "wx" });
    console.log("saved      ", file);
  } catch {
    console.error(`Couldn't save ${file}. Keep this:\n${text}`);
  }
}

/** `payment` is null only if none was sent. The status and the error code don't show that: a 404 can be paid too. */
export function warnIfSent(payment: Pick<AgentPayment, "paid" | "transaction"> | null): void {
  if (!payment) return;
  const { paid, transaction } = payment;
  console.error(paid === "yes" ? `Don't pay again. It was paid with the transaction ${transaction}.` : `Don't pay again. It may have been paid: look up the transaction ${transaction} first.`);
}
