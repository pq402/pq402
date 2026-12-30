import { randomUUID } from "node:crypto";
import { readFileSync, readlinkSync } from "node:fs";
import { link, lstat, open, readdir, readFile, rm } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const POLL_MS = 25;
/** A draft this old is from a killed process, even if it doesn't say whose it is. No lock is waited for that long. */
const OLD_MS = 3_600_000;

/** Much longer than a payment is prepared or reviewed. */
const STUCK_MS = 600_000;

export interface Lock {
  /** False if somebody deleted or replaced the file. Reads it without waiting, for the last check before a payment. */
  held(): boolean;
  release(): Promise<void>;
}

/** Locks that this process holds. A lock with this process ID that isn't here is from an earlier process. */
const mine = new Set<string>();

/** Process IDs mean something only on one computer, and on Linux only in one container. */
export function place(): string {
  try {
    return `${hostname()} ${readlinkSync("/proc/self/ns/pid")}`;
  } catch {
    return hostname();
  }
}

interface Owned {
  id: string;
  content: string;
  /** Puts the file in place with its whole content, or returns false if there is one. */
  place(file: string): Promise<boolean>;
  discard(): Promise<void>;
}

/** Written completely before it gets its real name, so a process that is killed never leaves a lock without its owner. */
async function own(dir: string): Promise<Owned> {
  const id = randomUUID();
  const draft = join(dir, `lock.${id}`);
  const content = JSON.stringify({ pid: process.pid, place: place(), id });
  const discard = () => rm(draft, { force: true }).catch(() => undefined);
  // Before the file exists, so that this process never takes it for an abandoned one.
  mine.add(id);
  try {
    const handle = await open(draft, "wx", 0o600);
    try {
      await handle.writeFile(content);
      // Without this, a power cut could leave a lock that is empty.
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    await discard();
    mine.delete(id);
    throw error;
  }
  return {
    id,
    content,
    discard,
    async place(file) {
      try {
        await link(draft, file);
        return true;
      } catch (error) {
        const { code = "" } = error as NodeJS.ErrnoException;
        if (code === "EEXIST") return false;
        // Nothing else creates a file at once with its content, so there is no weaker lock to fall back to.
        if (["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EINVAL"].includes(code)) {
          throw new Error(`The file system of ${dir} has no hard links, which the lock needs. Set PQ402_POLICY_DIR to a directory on another one`, { cause: error });
        }
        throw error;
      }
    },
  };
}

/** The ID in a lock whose process has certainly ended. If in doubt, null. */
function abandonedId(content: string | null): string | null {
  let owner: { pid?: unknown; place?: unknown; id?: unknown } | null;
  try {
    owner = JSON.parse(content ?? "null") as typeof owner;
  } catch {
    return null;
  }
  // The ID becomes part of a file name.
  if (typeof owner?.pid !== "number" || typeof owner.id !== "string" || !/^[\w-]{1,64}$/.test(owner.id) || owner.place !== place()) return null;
  if (owner.pid === process.pid) return mine.has(owner.id) ? null : owner.id;
  try {
    process.kill(owner.pid, 0);
    return null;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH" ? owner.id : null;
  }
}

const read = (file: string) => readFile(file, "utf8").catch(() => null);

/**
 * Removes a file whose process has ended. Only the holder of `lock.clearing.<its ID>` may do that, or a slow one could
 * remove the lock that came after it. The holder may be killed too, so its own file is cleared in the same way.
 * An ID is never used twice, so a file that comes too late guards nothing and does no harm.
 */
async function clearAbandoned(dir: string, file: string): Promise<void> {
  const id = abandonedId(await read(file));
  if (id === null) return;
  const clearing = join(dir, `lock.clearing.${id}`);
  const me = await own(dir);
  try {
    if (!(await me.place(clearing))) return await clearAbandoned(dir, clearing);
    try {
      if (abandonedId(await read(file)) === id) await rm(file, { force: true });
    } finally {
      await rm(clearing, { force: true });
    }
  } finally {
    await me.discard();
    mine.delete(me.id);
  }
}

/** Whether an old lock is there that `takeLock` won't clear by itself. Changes nothing. */
export async function isStuck(dir: string): Promise<boolean> {
  const file = join(dir, "lock");
  const info = await lstat(file).catch(() => null);
  return info !== null && Date.now() - info.mtimeMs > STUCK_MS && abandonedId(await read(file)) === null;
}

/** Removes what killed processes left. Only for the holder of the lock: no file with another ID matters to it. */
async function tidy(dir: string): Promise<void> {
  for (const name of await readdir(dir)) {
    // Never a stop, whose file has to stay until a person resumes.
    if (!name.startsWith("lock.")) continue;
    const file = join(dir, name);
    const old = async () => Date.now() - (await lstat(file)).mtimeMs > OLD_MS;
    if (abandonedId(await read(file)) !== null || (await old().catch(() => false))) await rm(file, { force: true }).catch(() => undefined);
  }
}

/** One holder at a time, across processes. Returns null if another one keeps it for longer than `waitMs`. */
export async function takeLock(dir: string, waitMs: number): Promise<Lock | null> {
  const file = join(dir, "lock");
  const end = performance.now() + waitMs;
  const { id, content, place: put, discard } = await own(dir);
  let taken = false;
  try {
    while (!(taken = await put(file))) {
      await clearAbandoned(dir, file);
      if (performance.now() > end) return null;
      await sleep(POLL_MS);
    }
  } finally {
    await discard();
    if (!taken) mine.delete(id);
  }
  await tidy(dir).catch(() => undefined);
  const held = () => {
    try {
      return readFileSync(file, "utf8") === content;
    } catch {
      return false;
    }
  };
  return {
    held,
    async release() {
      try {
        if (mine.has(id) && held()) await rm(file, { force: true });
      } finally {
        // If the file is still there, the next one to look sees that nobody holds it.
        mine.delete(id);
      }
    },
  };
}
