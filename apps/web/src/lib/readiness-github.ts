import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { isWanted, LIMITS } from '../../../../packages/sdk/dist/scan.js';
import type { ReadinessError } from './readiness-types';

/** The parts of a repository that a scan reads, from github.com and codeload.github.com only. Its code is never written to disk or run. */
export class ReadinessProblem extends Error {
  constructor(readonly code: ReadinessError, readonly status: number, message: string) { super(message); }
}
const unavailable = () => new ReadinessProblem('github_unavailable', 502, 'GitHub didn’t answer as expected. Try again in a minute.');
const tooLarge = () => new ReadinessProblem('repo_too_large', 413, 'This repository is too large to scan here. Run npx @pq402xyz/sdk scan on a clone of it.');

const SLUG = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/;

/** `owner/name`, or its address on github.com. Null for anything else: no other host, port, sign-in, path or query. */
export function parseRepo(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 200) return null;
  const text = input.trim();
  const slug = text.startsWith('https://github.com/') ? text.slice('https://github.com/'.length).replace(/\/$/, '') : text;
  const [, owner, rest] = SLUG.exec(slug) ?? [];
  const name = rest?.replace(/\.git$/, '');
  return owner && name && !/^\.+$/.test(name) ? `${owner}/${name}` : null;
}

export const CAPS = {
  /** Of the archive, as sent and unpacked. */
  packedBytes: 120_000_000, unpackedBytes: 400_000_000,
  /** Of the sources and manifests in it. */
  sourceBytes: 30_000_000, files: 8_000,
  milliseconds: 35_000,
};

/** GETs an address on one host. A redirect is followed only within that host, and at most twice. */
async function get(url: string, signal: AbortSignal): Promise<Response> {
  const { host } = new URL(url);
  let next = url;
  for (let hop = 0; hop < 3; hop++) {
    let response: Response;
    try {
      response = await fetch(next, { redirect: 'manual', cache: 'no-store', signal, headers: { 'user-agent': 'pq402-readiness' } });
    } catch { throw unavailable(); }
    if (response.status < 300 || response.status >= 400) return response;
    void response.body?.cancel().catch(() => undefined);
    const target = URL.parse(response.headers.get('location') ?? '', next);
    if (target?.protocol !== 'https:' || target.host !== host || target.username || target.password) throw unavailable();
    next = target.href;
  }
  throw unavailable();
}

async function open(url: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
  const response = await get(url, signal);
  if (response.ok && response.body) return response.body;
  void response.body?.cancel().catch(() => undefined);
  // Git asks for a sign-in both for a private repository and for one that doesn't exist.
  if ([401, 403, 404, 451].includes(response.status)) throw new ReadinessProblem('repo_not_found', 404, 'There is no public repository with that name on GitHub.');
  throw unavailable();
}

/** The newest commit of the default branch, as `git ls-remote` reads it. It needs no token, and doesn't count for GitHub's API limits. */
export async function headCommit(repo: string): Promise<string> {
  const reader = (await open(`https://github.com/${repo}.git/info/refs?service=git-upload-pack`, AbortSignal.timeout(8_000))).getReader();
  let text = '';
  try {
    // HEAD comes first, and the list of every branch and tag after it isn't needed.
    while (text.length < 300) {
      const { done, value } = await reader.read();
      if (done) break;
      text += Buffer.from(value.subarray(0, 300)).toString('latin1');
    }
  } catch { throw unavailable(); }
  void reader.cancel().catch(() => undefined);
  const found = /^001e# service=git-upload-pack\n0000[0-9a-f]{4}([0-9a-f]{40}) (\S+?)\0/.exec(text);
  if (!found) throw unavailable();
  if (found[2] !== 'HEAD') throw new ReadinessProblem('nothing_to_scan', 422, 'This repository has no commits on its default branch.');
  return found[1]!;
}

type Kept = Array<[path: string, content: Uint8Array | 'large']>;

/** Downloads one commit's archive, and keeps its sources and manifests in memory. Throws once a cap is reached: half a scan would give a wrong score. */
export async function readArchive(repo: string, commitSha: string): Promise<Kept> {
  const signal = AbortSignal.timeout(CAPS.milliseconds);
  const body = await open(`https://codeload.github.com/${repo}/tar.gz/${commitSha}`, signal);
  const source = Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]);
  const gunzip = createGunzip();
  let packed = 0;
  source.on('data', (chunk: Uint8Array) => { if ((packed += chunk.length) > CAPS.packedBytes) gunzip.destroy(tooLarge()); });
  source.on('error', () => gunzip.destroy(unavailable()));
  source.pipe(gunzip);
  try {
    return await readTar(gunzip, commitSha);
  } catch (error) {
    throw error instanceof ReadinessProblem ? error : unavailable();
  } finally {
    source.destroy();
    gunzip.destroy();
  }
}

const BLOCK = 512;
const zero = (text: string) => text.split('\0')[0]!;

/** Reads regular files from a tar stream. Links and other special entries are left out, like the scanner does on disk. */
export async function readTar(stream: AsyncIterable<Uint8Array>, commitSha: string): Promise<Kept> {
  const kept: Kept = [];
  let unpacked = 0, sourceBytes = 0;
  let pending = Buffer.alloc(0);
  let longPath: string | null = null, commit: string | null = null;
  /** What is left of the entry being read, with its padding. */
  let left = 0;
  const reading: { entry: { size: number; parts: Buffer[]; done: (data: Buffer) => void } | null } = { entry: null };
  let finished = false;

  const header = (block: Buffer) => {
    if (block.every((byte) => byte === 0)) { finished = true; return; }
    const field = (from: number, to: number) => zero(block.toString('utf8', from, to));
    const size = /^[0-7 ]+$/.test(field(124, 136)) ? parseInt(field(124, 136).trim(), 8) : NaN;
    if (field(257, 262) !== 'ustar' || !Number.isSafeInteger(size)) throw unavailable();
    const type = field(156, 157) || '0';
    const prefix = field(345, 500);
    const path = longPath ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100));
    left = Math.ceil(size / BLOCK) * BLOCK;
    reading.entry = null;
    if (type === 'x' || type === 'g') {
      if (size > 1_000_000) throw unavailable();
      reading.entry = { size, parts: [], done: (data) => {
        const values = readPax(data);
        if (type === 'g') commit = values.get('comment') ?? commit;
        else longPath = values.get('path') ?? null;
      } };
      return;
    }
    longPath = null;
    // The archive has everything in one directory, which isn't part of the repository.
    const inside = path.slice(path.indexOf('/') + 1);
    if (type !== '0' || !path.includes('/') || !isWanted(inside)) return;
    if (kept.length >= CAPS.files) throw tooLarge();
    if (size > LIMITS.fileBytes) { kept.push([inside, 'large']); return; }
    if ((sourceBytes += size) > CAPS.sourceBytes) throw tooLarge();
    reading.entry = { size, parts: [], done: (data) => { kept.push([inside, data]); } };
    if (size === 0) { kept.push([inside, Buffer.alloc(0)]); reading.entry = null; }
  };

  for await (const piece of stream) {
    if ((unpacked += piece.length) > CAPS.unpackedBytes) throw tooLarge();
    if (finished) continue;
    let chunk = pending.length ? Buffer.concat([pending, piece]) : Buffer.from(piece.buffer, piece.byteOffset, piece.byteLength);
    pending = Buffer.alloc(0);
    while (chunk.length && !finished) {
      if (left > 0) {
        const part = chunk.subarray(0, left);
        // Copied, so that a small file doesn't keep the whole chunk in memory.
        const { entry } = reading;
        if (entry) entry.parts.push(Buffer.from(part));
        left -= part.length;
        chunk = chunk.subarray(part.length);
        if (left === 0 && entry) { entry.done(Buffer.concat(entry.parts).subarray(0, entry.size)); reading.entry = null; }
      } else if (chunk.length < BLOCK) {
        pending = Buffer.from(chunk);
        break;
      } else {
        header(chunk.subarray(0, BLOCK));
        chunk = chunk.subarray(BLOCK);
      }
    }
  }
  // GitHub writes the commit into the archive. Without this, an archive of something else could pass for it.
  if (!finished || commit !== commitSha) throw unavailable();
  return kept;
}

/** Records are `<length> <name>=<value>\n`, and the length counts bytes. */
function readPax(data: Buffer): Map<string, string> {
  const values = new Map<string, string>();
  for (let at = 0; at < data.length;) {
    const space = data.indexOf(0x20, at);
    const length = space > at && space - at < 10 ? Number(data.toString('latin1', at, space)) : NaN;
    if (!Number.isSafeInteger(length) || length <= space - at || at + length > data.length) throw unavailable();
    const record = data.toString('utf8', space + 1, at + length - 1);
    const equals = record.indexOf('=');
    if (equals > 0) values.set(record.slice(0, equals), record.slice(equals + 1));
    at += length;
  }
  return values;
}
