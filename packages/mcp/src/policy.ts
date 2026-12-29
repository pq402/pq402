import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { createSpendingPolicy, type PolicyPayment, type PolicyStatus, type PolicyStore, type SpendingPolicy, type SpendingRules } from "@pq402xyz/sdk/agents";
import type { PolicyConfig } from "./config.js";
import { takeLock, type Lock } from "./lock.js";
import { errorText } from "./text.js";
import { privateDir } from "./wallet.js";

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

/** The spending rules didn't let a payment through. Nothing was sent. */
export class PolicyRefusal extends Error {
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
    this.open(this.store);
  }

  private get store(): PolicyStore {
    const file = join(this.config.dir, "state.json");
    return {
      read: () =>
        readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return null;
          throw error;
        }),
      write: async (state) => {
        const next = `${file}.tmp`;
        await rm(next, { force: true });
        try {
          const handle = await open(next, "wx", 0o600);
          try {
            await handle.writeFile(state);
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
    this.log(`another process holds the lock in ${this.config.dir}. If no other PQ402 server is running, delete the files there whose names start with "lock"`);
    throw new PolicyRefusal("policy_unavailable", "Another app is preparing a payment under the same spending rules, or one was killed while it did. If this goes on, the user can read this server's log");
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
      const hold = await this.open(this.store).reserve(payment);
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
        await this.open(this.store).refused(payment, "over_call_limit");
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
      await this.open(this.store).resume();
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
      const readOnly: PolicyStore = { read: this.store.read, write: async () => undefined };
      const status = await this.open(readOnly).status();
      return this.isStopped() ? { ...status, state: "stopped" } : status;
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
