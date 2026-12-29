#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig, type Config, type PolicyConfig } from "./config.js";
import { runCommand } from "./commands.js";
import { takeLock } from "./lock.js";
import { privateDir } from "./wallet.js";
import { createServer, type Io } from "./server.js";
import { errorText } from "./text.js";

// Standard output carries the protocol, so everything for people goes to standard error.
const log = (message: string) => console.error(`pq402-mcp: ${message}`);

/** With the guard on, the server doesn't start unless the guard can run. */
async function loadGuard({ qavviMaxLamports }: Config): Promise<Io["createGuard"]> {
  if (qavviMaxLamports === undefined) return undefined;
  const { createQavviEdgenetGuard, requireQavvi } = await import("@pq402xyz/sdk/qavvi");
  await requireQavvi();
  log(`the optional Qavvi guard is on, with a limit of ${qavviMaxLamports} lamports for each payment`);
  return createQavviEdgenetGuard;
}

/** Shows the person which rules hold, so that a misspelled variable is noticed. */
async function startPolicy({ dir, maxLamportsPerDay, maxLamportsPerSellerPerDay, expiresAt, freezeAfter }: PolicyConfig): Promise<void> {
  await privateDir(dir, "PQ402_POLICY_DIR");
  // Better now than at the first payment: it throws if the folder can't be written, or has no hard links.
  await (await takeLock(dir, 0))?.release();
  const rules = [
    maxLamportsPerDay !== undefined && `${maxLamportsPerDay} lamports in 24 hours`,
    maxLamportsPerSellerPerDay !== undefined && `${maxLamportsPerSellerPerDay} lamports for each seller in 24 hours`,
    expiresAt !== undefined && `no payments from ${expiresAt}`,
    freezeAfter !== undefined && `frozen after ${freezeAfter} blocked payments in a row`,
  ];
  log(`spending rules: ${rules.filter(Boolean).join(", ")}. Their state is in ${dir}`);
}

try {
  const [command, ...rest] = process.argv.slice(2);
  if ((command === "stop" || command === "resume") && rest.length === 0) {
    await runCommand(command, process.env, { input: process.stdin, output: process.stderr });
  } else {
    const config = loadConfig(process.env, process.argv.slice(2));
    const server = createServer(config, { fetch, log, createGuard: await loadGuard(config) });
    if (config.policy) await startPolicy(config.policy);
    await server.connect(new StdioServerTransport());
  }
} catch (error) {
  log(errorText(error));
  process.exitCode = 1;
}
