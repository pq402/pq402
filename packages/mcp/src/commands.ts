import { existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { policyDir } from "./config.js";
import { PolicyRefusal, ServerPolicy } from "./policy.js";

interface Terminal {
  input: NodeJS.ReadableStream & { isTTY?: boolean };
  output: NodeJS.WritableStream;
}

/** `pq402-mcp stop` and `pq402-mcp resume`, for a person at a terminal. They need the folder, but not the limits. */
export async function runCommand(name: "stop" | "resume", env: Record<string, string | undefined>, { input, output }: Terminal): Promise<void> {
  const dir = policyDir(env);
  const say = (text: string) => void output.write(`${text}\n`);
  const policy = new ServerPolicy({ dir }, say);
  if (name === "stop") {
    // A server with spending rules makes the folder when it starts.
    const known = existsSync(dir);
    await policy.stop();
    if (!known) say(`WARNING: probably nothing was stopped. ${dir} didn't exist, so no app has used it for its spending rules.`);
    say(`${known ? "Payments are stopped" : "The stop was saved"} for every app that has spending rules and keeps them in ${dir}. A payment that was already sent can't be recalled.`);
    say("This does NOT stop an app without spending rules, or one that sets another PQ402_POLICY_DIR. For that one, set the same PQ402_POLICY_DIR and type this again. To be sure, quit the app.");
    return;
  }
  // An agent's shell usually has no terminal. One that makes its own gets past this, as the README says.
  if (!input.isTTY) throw new Error("Only a person can resume payments. Type this command in a terminal yourself");
  // Before the prompt, so that a stop that comes while it waits isn't undone.
  const seen = policy.stops();
  const { state } = await policy.status().catch((error: unknown) => {
    if (!(error instanceof PolicyRefusal && error.damaged)) throw error;
    throw new Error(`${error.message}. If you delete state.json in ${dir}, the server starts again without what was spent in the last 24 hours`);
  });
  if (state === "active") return say(`Payments aren't stopped or frozen in ${dir}. If yours are, set PQ402_POLICY_DIR to the folder that your app uses.`);
  say(`Payments are ${state} in ${dir}. Resuming doesn't reset what was spent.`);
  const lines = createInterface({ input, output, terminal: false });
  // Without an answer the input ends, and nothing is resumed.
  const answer = await Promise.race([lines.question("Type resume to allow payments again: "), new Promise<string>((resolve) => lines.once("close", () => resolve("")))]);
  lines.close();
  if (answer.trim() !== "resume") throw new Error("Nothing was changed");
  await policy.resume(seen);
  say("Payments are allowed again, within the limits that your app sets.");
}
