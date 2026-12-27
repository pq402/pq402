import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { isIP } from 'node:net';

/**
 * Requests to addresses that strangers choose. A host name is resolved once, every address it has must be public, and the
 * connection goes to exactly the address that was checked, so a DNS answer that changes in between has no effect.
 */
export type UrlProblem = 'url_malformed' | 'url_too_long' | 'url_not_https' | 'url_has_port' | 'url_has_credentials' | 'url_host_not_public';
const MAX_URL = 500;
/** Names that never lead to a public server. */
const PRIVATE_NAMES = ['localhost', 'local', 'localdomain', 'internal', 'intranet', 'lan', 'home', 'corp', 'private', 'test', 'invalid', 'onion', 'arpa', 'alt'];

/** What the text of a URL tells: HTTPS on port 443, a public host name and no credentials. The URL is returned in its normal form. */
export function checkPublicUrl(value: unknown): { url: string; host: string } | { problem: UrlProblem } {
  if (typeof value !== 'string') return { problem: 'url_malformed' };
  if (value.length > MAX_URL) return { problem: 'url_too_long' };
  // The URL parser drops some of these silently, so what is shown and what is requested could differ.
  if (/[\s\p{Cc}\p{Cf}\\]/u.test(value) || !URL.canParse(value)) return { problem: 'url_malformed' };
  const url = new URL(value);
  if (url.protocol !== 'https:') return { problem: 'url_not_https' };
  if (url.username || url.password || /^https:\/*[^/?#]*@/i.test(value)) return { problem: 'url_has_credentials' };
  if (url.port !== '') return { problem: 'url_has_port' };
  if (!isPublicName(url.hostname)) return { problem: 'url_host_not_public' };
  if (url.href.length > MAX_URL) return { problem: 'url_too_long' };
  return { url: url.href, host: url.hostname };
}

/** The parser has already turned 127.1, 2130706433, 0x7f000001 and 0177.0.0.1 into 127.0.0.1. No IP address is accepted, public or not. */
function isPublicName(host: string): boolean {
  if (host.length > 253 || host.startsWith('[') || isIP(host)) return false;
  const labels = host.split('.');
  if (labels.length < 2 || labels.some((label) => !/^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/.test(label))) return false;
  const top = labels.at(-1)!;
  return /[a-z]/.test(top) && !PRIVATE_NAMES.includes(top);
}

type Block = readonly [bytes: readonly number[], bits: number];
/** 168.63.129.16 is in a public range, and is how a virtual machine on Azure reaches its host. */
const PRIVATE_V4: Block[] = [
  [[0], 8], [[10], 8], [[100, 64], 10], [[127], 8], [[169, 254], 16], [[172, 16], 12], [[168, 63, 129, 16], 32], [[192, 0, 0], 24], [[192, 0, 2], 24], [[192, 31, 196], 24], [[192, 52, 193], 24],
  [[192, 88, 99], 24], [[192, 168], 16], [[192, 175, 48], 24], [[198, 18], 15], [[198, 51, 100], 24], [[203, 0, 113], 24],
  // Multicast, reserved and broadcast.
  [[224], 3],
];
/** Inside 2000::/3, which is all that is public: protocol assignments with Teredo, documentation, 6to4 and segment routing. */
const PRIVATE_V6: Block[] = [[[0x20, 0x01, 0x00], 23], [[0x20, 0x01, 0x0d, 0xb8], 32], [[0x20, 0x02], 16], [[0x26, 0x20, 0x00, 0x4f, 0x80, 0x00], 48], [[0x3f, 0xff, 0x00], 20]];

const inside = (address: readonly number[], [bytes, bits]: Block) => {
  for (let bit = 0; bit < bits; bit += 1) {
    const mask = 0x80 >> (bit % 8);
    if (((address[bit >> 3]! ^ (bytes[bit >> 3] ?? 0)) & mask) !== 0) return false;
  }
  return true;
};

/** Takes an address as DNS gives it. Anything that isn't plain public unicast is false, and so is anything unreadable. */
export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const bytes = address.split('.').map(Number);
    return !PRIVATE_V4.some((block) => inside(bytes, block));
  }
  if (version !== 6 || address.includes('%')) return false;
  const bytes = v6Bytes(address);
  // Everything that maps to IPv4 or into a private network, NAT64 included, is outside 2000::/3.
  return bytes !== null && inside(bytes, [[0x20], 3]) && !PRIVATE_V6.some((block) => inside(bytes, block));
}

function v6Bytes(address: string): number[] | null {
  // The URL parser writes every IPv6 address as groups of hex, also one that ends in dotted IPv4.
  const host = URL.canParse(`http://[${address}]/`) ? new URL(`http://[${address}]/`).hostname.slice(1, -1) : null;
  if (!host) return null;
  const [head, tail] = host.split('::') as [string, string | undefined];
  const groups = (part: string | undefined) => (part ? part.split(':').map((group) => Number.parseInt(group, 16)) : []);
  const [first, last] = [groups(head), groups(tail)];
  const all = tail === undefined ? first : [...first, ...new Array<number>(8 - first.length - last.length).fill(0), ...last];
  return all.length === 8 ? all.flatMap((group) => [group >> 8, group & 0xff]) : null;
}

export type Resolve = (host: string) => Promise<Array<{ address: string }>>;
const resolveAll: Resolve = (host) => lookup(host, { all: true, verbatim: true });

export class UnsafeRequest extends Error {
  constructor(readonly code: string) { super(code); }
}

/** One address for the host, once all of them have passed. IPv4 is preferred, because not every server can reach IPv6. */
export async function publicAddress(host: string, resolve: Resolve = resolveAll): Promise<string> {
  let found: Array<{ address: string }>;
  try { found = await resolve(host); } catch { throw new UnsafeRequest('host_not_found'); }
  if (found.length === 0) throw new UnsafeRequest('host_not_found');
  if (!found.every(({ address }) => isPublicAddress(address))) throw new UnsafeRequest('host_not_public');
  return (found.find(({ address }) => isIP(address) === 4) ?? found[0]!).address;
}

export interface PinnedRequest {
  /** Where to connect. Nothing is resolved again. */
  address: string;
  /** What the certificate has to be for. */
  host: string;
  path: string;
  headers: Record<string, string>;
  body: string;
  signal: AbortSignal;
  /** For tests, which can't use port 443 or a public certificate. */
  tls?: { port: number; ca: string };
}
const MAX_ANSWER_BYTES = 1_024;

/** Sends one POST and returns the status. Redirects aren't followed, and the answer is read up to 1 KB and dropped. */
export function sendPinned({ address, host, path, headers, body, signal, tls }: PinnedRequest): Promise<number> {
  return new Promise((resolve, reject) => {
    const outgoing = request(
      {
        host: address, servername: host, port: tls?.port ?? 443, ca: tls?.ca, method: 'POST', path, agent: false, rejectUnauthorized: true, signal, maxHeaderSize: 16_384,
        headers: { ...headers, host, 'content-length': String(Buffer.byteLength(body)), connection: 'close' },
      },
      (answer) => {
        const status = answer.statusCode ?? 0;
        let size = 0;
        const finish = () => { resolve(status); outgoing.destroy(); };
        answer.on('data', (chunk: Buffer) => { size += chunk.length; if (size > MAX_ANSWER_BYTES) finish(); });
        answer.on('end', finish);
        answer.on('error', reject);
      },
    );
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

export interface PublicPost { status: number | null; latencyMs: number; problem: string | null }
const TIMEOUT_MS = 5_000;

/** Never throws. The problem is a code, because an error message could tell a stranger something about this network. */
export async function postPublic(
  target: string, headers: Record<string, string>, body: string,
  { resolve = resolveAll, send = sendPinned, timeoutMs = TIMEOUT_MS }: { resolve?: Resolve; send?: (input: PinnedRequest) => Promise<number>; timeoutMs?: number } = {},
): Promise<PublicPost> {
  const started = performance.now();
  const done = (status: number | null, problem: string | null): PublicPost => ({ status, problem, latencyMs: Math.round(performance.now() - started) });
  const checked = checkPublicUrl(target);
  if ('problem' in checked) return done(null, checked.problem);
  const url = new URL(checked.url);
  const signal = AbortSignal.timeout(timeoutMs);
  // DNS can't be aborted, so it only has to lose the race.
  const late = new Promise<never>((_, reject) => { signal.addEventListener('abort', () => reject(new UnsafeRequest('timeout')), { once: true }); });
  try {
    const status = await Promise.race([
      publicAddress(checked.host, resolve).then((address) => { signal.throwIfAborted(); return send({ address, host: checked.host, path: url.pathname + url.search, headers, body, signal }); }),
      late,
    ]);
    if (status >= 300 && status < 400) return done(status, 'redirect_not_followed');
    return done(status, status >= 200 && status < 300 ? null : 'http_status');
  } catch (error) {
    if (signal.aborted) return done(null, 'timeout');
    if (error instanceof UnsafeRequest) return done(null, error.code);
    const code = String((error as { code?: unknown }).code ?? '');
    return done(null, /CERT|TLS|SSL|SELF_SIGNED|ISSUER|SIGNATURE/.test(code) ? 'certificate_invalid' : 'connection_failed');
  }
}
