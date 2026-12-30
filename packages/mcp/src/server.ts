import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { createQavviEdgenetGuard } from "@pq402xyz/sdk/qavvi";
import { version } from "../package.json";
import type { Config } from "./config.js";
import { ServerPolicy } from "./policy.js";
import { registerCheckWallet } from "./tools/check-wallet.js";
import { registerKeygen } from "./tools/keygen.js";
import { registerPay } from "./tools/pay.js";
import { registerPolicy } from "./tools/policy.js";
import { registerStatus } from "./tools/status.js";
import { registerVerifyReceipt } from "./tools/verify-receipt.js";
import { errorText } from "./text.js";

/** Everything a tool touches outside itself, so tests can replace it. */
export interface Io {
  fetch: typeof fetch;
  log(message: string): void;
  /** Makes the optional Qavvi guard. Needed if the configuration turns it on. */
  createGuard?: typeof createQavviEdgenetGuard;
}

export interface Context extends Io {
  config: Config;
  policy?: ServerPolicy;
}

const TIMEOUT_MS = 60_000;

export function createServer(config: Config, io: Io): McpServer {
  if (config.qavviMaxLamports !== undefined && !io.createGuard) throw new Error("The Qavvi guard is on, but it isn't loaded");
  const server = new McpServer(
    { name: "pq402", title: "PQ402", version },
    {
      instructions:
        "PQ402 makes post-quantum Solana payments over HTTP 402. It is beta software without an independent audit. " +
        "Payments run only on Solana Edgenet, a temporary test network whose SOL has no value, or on a local simulator. Never on Mainnet.",
    },
  );
  const policy = config.policy && new ServerPolicy(config.policy, io.log);
  const context: Context = {
    config,
    policy,
    log: io.log,
    createGuard: io.createGuard,
    // Every request ends, and none follows a redirect to an address nobody checked.
    fetch: (input, init) =>
      io
        .fetch(input, { redirect: "error", ...init, signal: init?.signal ?? AbortSignal.timeout(TIMEOUT_MS) })
        .catch((error: unknown) => {
          throw new Error(errorText(error));
        }),
  };
  registerCheckWallet(server, context);
  registerStatus(server, context);
  registerKeygen(server, context);
  registerVerifyReceipt(server);
  registerPay(server, context);
  if (policy) registerPolicy(server, policy, config.policy?.maxLamportsPerSellerPerDay, io.log);
  return server;
}
