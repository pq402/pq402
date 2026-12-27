import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { DEFAULT_MAX_LAMPORTS, isSecureUrl } from "@pq402xyz/sdk";

/** Set by the person who runs the server. A model can't change any of it. */
export interface Config {
  /** Undefined unless the operator chose one, so the SDK can pick the simulator for a local payment. */
  api?: string;
  maxLamports: number;
  keyDir: string;
  /** The most that one payment may cost under the optional Qavvi guard. Undefined: the guard is off. */
  qavviMaxLamports?: number;
}

export function loadConfig(env: Record<string, string | undefined>, argv: string[] = []): Config {
  // A misspelled option must not start a server without the guard that someone asked for.
  if (argv.some((arg) => arg !== "--qavvi-guard")) throw new Error("The only option is --qavvi-guard. Everything else is set with environment variables");
  const maxLamports = env.PQ402_MAX_LAMPORTS ? lamports("PQ402_MAX_LAMPORTS", env.PQ402_MAX_LAMPORTS) : Number(DEFAULT_MAX_LAMPORTS);
  return {
    api: env.PQ402_API ? apiBase(env.PQ402_API) : undefined,
    maxLamports,
    keyDir: env.PQ402_KEY_DIR ? directory(env.PQ402_KEY_DIR) : join(homedir(), ".pq402", "keys"),
    qavviMaxLamports: qavviLimit(env, argv.length > 0, maxLamports),
  };
}

function qavviLimit({ PQ402_QAVVI_GUARD: flag, PQ402_QAVVI_MAX_LAMPORTS: limit }: Record<string, string | undefined>, asked: boolean, maxLamports: number): number | undefined {
  if (flag && flag !== "0" && flag !== "1") throw new Error("PQ402_QAVVI_GUARD must be 1 or 0");
  if (asked || flag === "1") return limit ? lamports("PQ402_QAVVI_MAX_LAMPORTS", limit) : maxLamports;
  if (limit) throw new Error("PQ402_QAVVI_MAX_LAMPORTS does nothing without --qavvi-guard or PQ402_QAVVI_GUARD=1");
  return undefined;
}

function apiBase(value: string): string {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || !isSecureUrl(url)) throw new Error("PQ402_API must be an https URL, or http on localhost");
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("PQ402_API must be a plain base URL, without a login, query or fragment");
  }
  let end = url.href.length;
  while (url.href[end - 1] === "/") end -= 1;
  return url.href.slice(0, end);
}

function lamports(name: string, value: string): number {
  const amount = Number(value);
  if (!/^[0-9]+$/.test(value) || amount < 1 || !Number.isSafeInteger(amount)) {
    throw new Error(`${name} must be a whole number of lamports, 1 or more`);
  }
  return amount;
}

function directory(value: string): string {
  // An app starts the server in a folder of its own choice, and nothing expands ~ in its settings.
  if (!isAbsolute(value)) throw new Error("PQ402_KEY_DIR must be an absolute path");
  return value;
}
