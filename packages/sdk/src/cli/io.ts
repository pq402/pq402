import { callJson, isSecureUrl, NETWORK_LOCAL_SIM, PQ402_API_BASE } from "../index.js";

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

/** Servers choose much of what is printed. Control and invisible characters could rewrite the terminal. */
export function clean(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?");
}

/** What to call the money of a network. Neither kind has any value. */
export function solName(network: unknown): string {
  return network === NETWORK_LOCAL_SIM ? "simulated SOL" : "test SOL";
}

export function say(write: (text: string) => void, ...lines: string[]): void {
  for (const line of lines) write(`${clean(line)}\n`);
}

export function rows(write: (text: string) => void, entries: Array<[label: string, value: string]>): void {
  const width = Math.max(...entries.map(([label]) => label.length));
  say(write, ...entries.map(([label, value]) => `${label.padEnd(width)}  ${value}`));
}

/** JSON.stringify leaves some characters raw that a terminal acts on. Escaping them keeps the value the same. */
export function printJson(io: Io, value: unknown): void {
  const text = JSON.stringify(value, null, 2).replace(/[\u007f-\u009f\p{Cf}\p{Zl}\p{Zp}]/gu, (match) =>
    match.replace(/[^]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`),
  );
  io.stdout(`${text}\n`);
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
  return value.replace(/\/+$/, "");
}

/** Calls a facilitator. Error statuses are returned; no answer, or one that isn't a JSON object, throws. */
export const callApi = (io: Io, url: string, post?: unknown) => callJson(io.fetch, url, post);
