import { MemoryPaymentStore, type SettlementStore } from "@pq402xyz/sdk";

/** Stands in for a store that several servers share. Mainnet refuses `MemoryPaymentStore` itself, which forgets when a server restarts. */
export class SharedStore implements SettlementStore {
  private readonly inner = new MemoryPaymentStore();
  /** Makes every call fail, as a store that is down does. */
  down = false;
  private ask<T>(run: () => Promise<T>): Promise<T> {
    return this.down ? Promise.reject(new Error("The store is down")) : run();
  }
  claim = (id: string, ttl: number, holder?: string) => this.ask(() => this.inner.claim(id, ttl, holder));
  release = (id: string) => this.ask(() => this.inner.release(id));
  claimHolder = (id: string) => this.ask(() => this.inner.claimHolder(id));
  readRecord = (id: string) => this.ask(() => this.inner.readRecord(id));
  replaceRecord = (id: string, from: string | null, to: string | null, ttl: number) => this.ask(() => (this.seen.add(id), this.inner.replaceRecord(id, from, to, ttl)));
  private readonly seen = new Set<string>();
  /** The names of all records so far. */
  keys = () => [...this.seen];
}
