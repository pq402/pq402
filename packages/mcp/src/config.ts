import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { DEFAULT_MAX_LAMPORTS, isSecureUrl } from "@pq402xyz/sdk";

/** Set by the person who runs the server. A model can't change any of it. */
export interface Config {
  /** Undefined unless the operator chose one, so the SDK can pick the simulator for a local payment. */
  api?: string;
  maxLamports: number;
  keyDir: string;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  return {
    api: env.PQ402_API ? apiBase(env.PQ402_API) : undefined,
    maxLamports: env.PQ402_MAX_LAMPORTS ? lamports(env.PQ402_MAX_LAMPORTS) : Number(DEFAULT_MAX_LAMPORTS),
    keyDir: env.PQ402_KEY_DIR ? directory(env.PQ402_KEY_DIR) : join(homedir(), ".pq402", "keys"),
  };
}

function apiBase(value: string): string {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || !isSecureUrl(url)) throw new Error("PQ402_API must be an https URL, or http on localhost");
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("PQ402_API must be a plain base URL, without a login, query or fragment");
  }
  return url.href.replace(/\/+$/, "");
}

function lamports(value: string): number {
  const amount = Number(value);
  if (!/^[0-9]+$/.test(value) || amount < 1 || !Number.isSafeInteger(amount)) {
    throw new Error("PQ402_MAX_LAMPORTS must be a whole number of lamports, 1 or more");
  }
  return amount;
}

function directory(value: string): string {
  // An app starts the server in a folder of its own choice, and nothing expands ~ in its settings.
  if (!isAbsolute(value)) throw new Error("PQ402_KEY_DIR must be an absolute path");
  return value;
}
