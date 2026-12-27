#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig, type Config } from "./config.js";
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

try {
  const config = loadConfig(process.env, process.argv.slice(2));
  await createServer(config, { fetch, log, createGuard: await loadGuard(config) }).connect(new StdioServerTransport());
} catch (error) {
  log(errorText(error));
  process.exitCode = 1;
}
