import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { access, constants, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createSpendingPolicy, type PolicyPayment, type PolicyStatus, type PolicyStore, type SpendingPolicy, type SpendingRules } from "@pq402xyz/sdk/agents";
import type { PolicyConfig } from "./config.js";
import { isStuck, takeLock, type Lock } from "./lock.js";
import { errorText } from "./text.js";
import { assertPrivate, privateDir } from "./wallet.js";

/** How long a payment waits for one that another app is preparing. */
const LOCK_WAIT_MS = 10_000;

/** Whoever sees one of these texts may be a model, so each says what only a person can do. */
const REASONS: Record<string, string> = {
  policy_stopped: "Payments are stopped. Only a person can resume them",
  policy_frozen: "Payments are frozen after too many blocked ones. Only a person can resume them",
  policy_expired: "The end date of the user's spending rules has passed. Only the user can change it, with PQ402_EXPIRES_AT",
  over_day_limit: "The price is more than what is left of the user's limit for 24 hours. Only the user can change it, with PQ402_MAX_LAMPORTS_PER_DAY",
  over_seller_limit: "The price is more than what is left of the user's limit for this seller in 24 hours. Only the user can change it, with PQ402_MAX_LAMPORTS_PER_SELLER_PER_DAY",
};

const BUSY = "Another app is preparing a payment under the same spending rules, or one was killed while it did. If this goes on, the user can read this server's log";

/** This computer, also as an IPv4 address inside an IPv6 one. */
const THIS_COMPUTER = /^((.+\.)?localhost|127(\.\d+){3}|\[::1\]|\[::ffff:7f[0-9a-f]{2}:[0-9a-f]+\])$/;

/**
 * Whose limit a payment counts against: the origin of the URL, in one spelling. A name with a dot at its end reaches the
 * same server as without, and this computer has several names, so each would otherwise have a limit of its own.
 */
export function sellerOf(url: string): string {
  const { protocol, hostname, port } = new URL(url);
  const name = hostname.replace(/\.+$/, "");
  return `${protocol}//${THIS_COMPUTER.test(name) ? "localhost" : name}${port && `:${port}`}`;
}

type Entries = Array<{ id?: unknown; seller?: unknown } | null>;

/** Changes the sellers in a saved state. Anything damaged stays as it is, so that the policy refuses it. */
function withSellers(text: string, change: (seller: string, id: unknown) => string): string {
  let state: { entries?: Entries } | null;
  try {
    state = JSON.parse(text) as typeof state;
  } catch {
    return text;
  }
  if (!Array.isArray(state?.entries)) return text;
  for (const entry of state.entries) if (typeof entry?.seller === "string" && URL.canParse(entry.seller)) entry.seller = change(entry.seller, entry.id);
  return JSON.stringify(state);
}

/** The spending rules didn't let a payment through. Nothing was sent. */
export class PolicyRefusal extends Error {
  /** Whether the saved state itself can't be used, and not just its folder or lock. */
  damaged = false;
  constructor(readonly code: string, detail = "The state of the spending rules can't be read or written") {
    super(REASONS[code] ?? detail);
  }
}

function refusal(error: unknown): PolicyRefusal {
  if (error instanceof PolicyRefusal) return error;
  const { code } = error as { code?: unknown };
  return typeof code === "string" && code in REASONS ? new PolicyRefusal(code) : new PolicyRefusal("policy_unavailable");
}

export interface Hold {
  /** Throws a `PolicyRefusal` unless the payment may still leave. */
  confirm(): void;
  sent(): Promise<void>;
  release(): Promise<void>;
}

/**
 * The spending rules, shared by every server process that uses the same folder. The SDK's policy is made for one
 * process, so each use here takes a lock, reads the file anew, and keeps the lock until the payment leaves or is given up.
 * Each stop is a file of its own, whose name starts with "stopped", and payments are stopped while there is one. That
 * needs no lock, and it works even if the state is damaged.
 */
export class ServerPolicy {
  /** Set if the stop couldn't be saved. Then it holds at least for this process. */
  private stoppedHere = false;
  constructor(
    private readonly config: PolicyConfig,
    private readonly log: (message: string) => void,
    private readonly lockWaitMs = LOCK_WAIT_MS,
  ) {
    // Refuses wrong rules at start, not at the first payment.
    this.open(this.store());
  }

  /**
   * The file keeps each seller as it was spelled, and `origin` is the spelling of a new payment. Every spelling counts for
   * one seller only while the state is read, so older servers that share the folder still find what they count.
   */
  private store(origin?: string): PolicyStore {
    const file = join(this.config.dir, "state.json");
    const spelled = new Map<unknown, string>();
    const oneSpelling = (text: string) =>
      withSellers(text, (seller, id) => {
        spelled.set(id, seller);
        return sellerOf(seller);
      });
    return {
      read: () =>
        readFile(file, "utf8").then(oneSpelling, (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return null;
          throw error;
        }),
      write: async (state) => {
        const next = `${file}.tmp`;
        await rm(next, { force: true });
        try {
          const handle = await open(next, "wx", 0o600);
          try {
            await handle.writeFile(withSellers(state, (seller, id) => spelled.get(id) ?? origin ?? seller));
            await handle.sync();
          } finally {
            await handle.close();
          }
          await rename(next, file);
        } catch (error) {
          await rm(next, { force: true }).catch(() => undefined);
          throw error;
        }
      },
    };
  }

  private open(store: PolicyStore): SpendingPolicy {
    const { maxLamportsPerDay: day, maxLamportsPerSellerPerDay: seller, expiresAt, freezeAfter } = this.config;
    const test: SpendingRules = {
      ...(day !== undefined && { perDay: { lamports: BigInt(day) } }),
      ...(seller !== undefined && { perSellerPerDay: { lamports: BigInt(seller) } }),
    };
    return createSpendingPolicy({
      ...(Object.keys(test).length > 0 && { test }),
      ...(expiresAt !== undefined && { expiresAt }),
      ...(freezeAfter !== undefined && { freezeAfter }),
      store,
    });
  }

  /** The files of the stops that hold now. Throws if it can't tell. */
  stops(): string[] {
    try {
      return readdirSync(this.config.dir).filter((name) => /^stopped(\.|$)/.test(name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  private isStopped(): boolean {
    return this.stoppedHere || this.stops().length > 0;
  }

  private assertNotStopped(): void {
    if (this.isStopped()) throw new PolicyRefusal("policy_stopped");
  }

  private async lock(): Promise<Lock> {
    await privateDir(this.config.dir, "PQ402_POLICY_DIR");
    const lock = await takeLock(this.config.dir, this.lockWaitMs);
    if (lock) return lock;
    throw this.busy();
  }

  private busy(): PolicyRefusal {
    this.log(`another process holds the lock in ${this.config.dir}. If no other PQ402 server is running, delete the files there whose names start with "lock"`);
    return new PolicyRefusal("policy_unavailable", BUSY);
  }

  /** Throws if no payment could use the folder. Changes nothing, so it can't notice a full disk. */
  private async assertUsable(): Promise<void> {
    const { dir } = this.config;
    const { R_OK, W_OK, X_OK } = constants;
    const missing = (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return true;
    };
    if (await access(dir).then(() => false, missing)) {
      // The next payment makes it, if it can.
      let parent = dirname(dir);
      while (await access(parent).then(() => false, missing)) parent = dirname(parent);
      return access(parent, W_OK | X_OK);
    }
    await assertPrivate(dir, "PQ402_POLICY_DIR");
    await access(dir, R_OK | W_OK | X_OK);
    if (await isStuck(dir)) throw this.busy();
  }

  private failed(error: unknown): PolicyRefusal {
    const refused = refusal(error);
    if (refused !== error && refused.code === "policy_unavailable") this.log(`nothing is paid, because the state of the spending rules can't be used. Look at ${join(this.config.dir, "state.json")}: ${errorText(error)}`);
    return refused;
  }

  /** Holds the amount and the lock. The caller must end it with `sent` or `release`. */
  async reserve(payment: PolicyPayment): Promise<Hold> {
    let lock: Lock | undefined;
    try {
      this.assertNotStopped();
      lock = await this.lock();
      const held = lock;
      const hold = await this.open(this.store(payment.seller)).reserve({ ...payment, seller: sellerOf(payment.seller) });
      const end = (last: () => Promise<void>) => async () => {
        try {
          // Without the lock, another process may have written since.
          if (held.held()) await last();
          else this.log("the lock of the spending rules was removed during a payment, which stays counted");
        } catch (error) {
          // The money stays counted, which is the safe side.
          this.log(`the spending rules couldn't be updated after a payment: ${errorText(error)}`);
        } finally {
          await held.release().catch(() => undefined);
        }
      };
      return {
        confirm: () => {
          try {
            this.assertNotStopped();
            if (!held.held()) throw new Error("the lock was removed");
            hold.confirm();
          } catch (error) {
            throw this.failed(error);
          }
        },
        sent: end(() => hold.sent()),
        release: end(() => hold.release()),
      };
    } catch (error) {
      await lock?.release().catch(() => undefined);
      throw this.failed(error);
    }
  }

  /** Counts a payment above the user's limit for one payment. */
  async refused(payment: PolicyPayment): Promise<void> {
    try {
      const lock = await this.lock();
      try {
        await this.open(this.store()).refused(payment, "over_call_limit");
      } finally {
        await lock.release();
      }
    } catch (error) {
      this.log(`a blocked payment couldn't be counted: ${errorText(error)}`);
    }
  }

  /** Works at once in every process that shares the folder, for each payment that hasn't left. */
  async stop(): Promise<void> {
    this.stoppedHere = true;
    await privateDir(this.config.dir, "PQ402_POLICY_DIR");
    const before = this.stops();
    const handle = await open(join(this.config.dir, `stopped.${randomUUID()}`), "wx", 0o600);
    // The file stops payments by being there, so an error from here on doesn't undo it.
    try {
      await handle.writeFile(`${new Date().toISOString()}\n`);
      await handle.sync();
    } catch {
      // Only the time is missing.
    } finally {
      await handle.close().catch(() => undefined);
    }
    // From here on the file says it, so that a person can resume without a restart.
    this.stoppedHere = false;
    // Older ones only, so that the newest always stays.
    for (const name of before) await rm(join(this.config.dir, name), { force: true }).catch(() => undefined);
  }

  /** Only for the command that a person types. No tool may call this. Ends a freeze and the stops that the person saw, and no newer one. */
  async resume(seen: string[]): Promise<void> {
    const lock = await this.lock();
    try {
      const assertNoNewer = () => {
        if (this.stops().some((name) => !seen.includes(name))) throw new Error("Payments were stopped again in the meantime, so they stay stopped. To resume, type the command again");
      };
      assertNoNewer();
      await this.open(this.store()).resume();
      // Last, so that a resume that is killed or fails before this leaves payments stopped.
      for (const name of seen) await rm(join(this.config.dir, name), { force: true });
      assertNoNewer();
    } finally {
      await lock.release();
    }
  }

  /** Needs no lock, because the file is only ever replaced as a whole. */
  async status(): Promise<PolicyStatus> {
    try {
      const readOnly: PolicyStore = { read: this.store().read, write: async () => undefined };
      const status = await this.open(readOnly).status().catch(async (error: unknown) => {
        await this.assertUsable();
        throw Object.assign(this.failed(error), { damaged: true });
      });
      if (this.isStopped()) return { ...status, state: "stopped" };
      if (status.state === "active") await this.assertUsable();
      return status;
    } catch (error) {
      throw this.failed(error);
    }
  }

  /** Before anything is asked for on a payment's behalf, such as test SOL for a temporary wallet. */
  async assertActive(): Promise<void> {
    const { state } = await this.status();
    if (state !== "active") throw new PolicyRefusal(`policy_${state}`);
  }
}
