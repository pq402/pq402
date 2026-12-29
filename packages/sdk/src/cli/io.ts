import { trimEndChar } from "../bytes.js";
import { callJson, isSecureUrl, NETWORK_LOCAL_SIM, PQ402_API_BASE } from "../index.js";
import { clean, jsonText } from "./text.js";

export { clean };

/** Everything a command touches outside itself, so tests can replace it. */
export interface Io {
  fetch: typeof fetch;
  stdout(data: string | Uint8Array): void;
  stderr(text: string): void;
  stdin(): Promise<string>;
  /** Settles when the user asks a command that keeps running to stop. */
  untilStopped(): Promise<void>;
}

export interface Command {
  summary: string;
  help: string;
  run(args: string[], io: Io): Promise<number>;
}

/** Listed in `pq402 --help` and in the README. */
export const EXIT = {
  ok: 0,
  failed: 1,
  usage: 2,
  unknownSigner: 3,
  notPaid: 4,
  maybePaid: 5,
} as const;

export class CliError extends Error {
  readonly exitCode: number;
  constructor(exitCode: number, message: string) {
    super(message);
    this.exitCode = exitCode;
  }
}

/** What to call the money of a network. Neither kind has any value. */
export function solName(network: unknown): string {
  return network === NETWORK_LOCAL_SIM ? "simulated SOL" : "test SOL";
}

/** The SDK looks for a simulator on the server that is paid only if its terms are local-sim and nobody named another. */
export function simulatorHint(problem: string, { origin }: URL, api: string | undefined): string {
  const guessed = api === undefined && `${origin}/api/v1` !== PQ402_API_BASE && problem.startsWith(`${origin}/api/v1/status `);
  return guessed ? ". No simulator is there. Add --api with the one that pq402 dev prints, such as http://localhost:4020/api/v1" : "";
}

/** Only a hint: the 402 doesn't have the facilitator's own reason. */
export function commonCauses(reason: string, network: string, amounts: string[]): string {
  if (reason !== "settlement_failed") return "";
  if (network === NETWORK_LOCAL_SIM) return " The output of pq402 dev says why.";
  // Edgenet's rent minimum for an account without data: (128 + 0) bytes * 6,960 lamports.
  const small = amounts.some((amount) => BigInt(amount) < 890_880n);
  return ` Common causes: no confirmation in time (it may still land), ${small ? "" : "or "}too little test SOL in the paying wallet${small ? ", or a price under 890,880 lamports for an address that has never held SOL" : ""}.`;
}

export function say(write: (text: string) => void, ...lines: string[]): void {
  for (const line of lines) write(`${clean(line)}\n`);
}

export function rows(write: (text: string) => void, entries: Array<[label: string, value: string]>): void {
  const width = Math.max(...entries.map(([label]) => label.length));
  say(write, ...entries.map(([label, value]) => `${label.padEnd(width)}  ${value}`));
}

export function printJson(io: Io, value: unknown): void {
  io.stdout(`${jsonText(value)}\n`);
}

export function errorText(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  // fetch reports every network problem as "fetch failed" and keeps the reason in `cause`.
  const cause = error.cause as { message?: string; code?: string } | undefined;
  const reason = cause?.message || cause?.code;
  return reason ? `${error.message}: ${reason}` : error.message;
}

export function parseUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CliError(EXIT.usage, `Not a URL: ${value}`);
  }
  if (!/^https?:$/.test(url.protocol)) throw new CliError(EXIT.usage, `Not an http or https URL: ${value}`);
  return url;
}

export function apiBase(value: string = PQ402_API_BASE): string {
  if (!isSecureUrl(parseUrl(value))) throw new CliError(EXIT.usage, "--api must use https, except on localhost");
  return trimEndChar(value, "/");
}

/** Calls a facilitator. Error statuses are returned; no answer, or one that isn't a JSON object, throws. */
export const callApi = (io: Io, url: string, post?: unknown) => callJson(io.fetch, url, post);
