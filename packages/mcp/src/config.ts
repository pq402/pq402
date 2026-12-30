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
  /** The user's spending rules. Undefined unless one is set. */
  policy?: PolicyConfig;
}

export interface PolicyConfig {
  /** Holds the state that every server with these rules shares. */
  dir: string;
  maxLamportsPerDay?: number;
  maxLamportsPerSellerPerDay?: number;
  expiresAt?: string;
  freezeAfter?: number;
}

export function loadConfig(env: Record<string, string | undefined>, argv: string[] = []): Config {
  // A misspelled option must not start a server without the guard that someone asked for.
  if (argv.some((arg) => arg !== "--qavvi-guard")) throw new Error("The only option is --qavvi-guard. The commands stop and resume are typed alone. Everything else is set with environment variables");
  // For a limit, an empty value is an error: nobody should lose one to a variable that wasn't filled in.
  const maxLamports = env.PQ402_MAX_LAMPORTS === undefined ? Number(DEFAULT_MAX_LAMPORTS) : lamports("PQ402_MAX_LAMPORTS", env.PQ402_MAX_LAMPORTS);
  return {
    api: env.PQ402_API ? apiBase(env.PQ402_API) : undefined,
    maxLamports,
    keyDir: env.PQ402_KEY_DIR ? directory("PQ402_KEY_DIR", env.PQ402_KEY_DIR) : join(homedir(), ".pq402", "keys"),
    qavviMaxLamports: qavviLimit(env, argv.length > 0, maxLamports),
    ...policy(env),
  };
}

/** An empty value is an error here too, also for the folder. */
function policy(env: Record<string, string | undefined>): { policy?: PolicyConfig } {
  const day = env.PQ402_MAX_LAMPORTS_PER_DAY;
  const seller = env.PQ402_MAX_LAMPORTS_PER_SELLER_PER_DAY;
  const { PQ402_EXPIRES_AT: end, PQ402_FREEZE_AFTER: freeze } = env;
  if ([day, seller, end, freeze].every((value) => value === undefined)) {
    if (env.PQ402_POLICY_DIR !== undefined) throw new Error("PQ402_POLICY_DIR does nothing without a spending rule, such as PQ402_MAX_LAMPORTS_PER_DAY");
    return {};
  }
  return {
    policy: {
      dir: policyDir(env),
      ...(day !== undefined && { maxLamportsPerDay: lamports("PQ402_MAX_LAMPORTS_PER_DAY", day) }),
      ...(seller !== undefined && { maxLamportsPerSellerPerDay: lamports("PQ402_MAX_LAMPORTS_PER_SELLER_PER_DAY", seller) }),
      ...(end !== undefined && { expiresAt: time("PQ402_EXPIRES_AT", end) }),
      ...(freeze !== undefined && { freezeAfter: count("PQ402_FREEZE_AFTER", freeze) }),
    },
  };
}

export function policyDir({ PQ402_POLICY_DIR: dir }: Record<string, string | undefined>): string {
  return dir === undefined ? join(homedir(), ".pq402", "policy") : directory("PQ402_POLICY_DIR", dir);
}

function count(name: string, value: string): number {
  const amount = Number(value);
  if (!/^[0-9]+$/.test(value) || amount < 1 || !Number.isSafeInteger(amount)) throw new Error(`${name} must be a whole number, 1 or more`);
  return amount;
}

function time(name: string, value: string): string {
  const [, day] = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.exec(value) ?? [];
  // Date turns February 30 into March 2.
  const real = day !== undefined && !Number.isNaN(Date.parse(value)) && new Date(`${day}T00:00:00Z`).toISOString().startsWith(day);
  if (!real) throw new Error(`${name} must be a date and time with a time zone, such as 2027-01-31T18:00:00Z`);
  return value;
}

function qavviLimit({ PQ402_QAVVI_GUARD: flag, PQ402_QAVVI_MAX_LAMPORTS: limit }: Record<string, string | undefined>, asked: boolean, maxLamports: number): number | undefined {
  if (flag && flag !== "0" && flag !== "1") throw new Error("PQ402_QAVVI_GUARD must be 1 or 0");
  if (asked || flag === "1") return limit === undefined ? maxLamports : lamports("PQ402_QAVVI_MAX_LAMPORTS", limit);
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
    throw new Error(`${name} must be a whole number of lamports, 1 or more${value === "" ? ". It is empty: fill it in or remove it" : ""}`);
  }
  return amount;
}

function directory(name: string, value: string): string {
  // An app starts the server in a folder of its own choice, and nothing expands ~ in its settings.
  if (!isAbsolute(value)) throw new Error(`${name} must be an absolute path`);
  return value;
}
