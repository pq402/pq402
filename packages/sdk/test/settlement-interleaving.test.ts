import { describe, expect, it } from "vitest";
import {
  agentFromKeypair,
  base58Encode,
  buildBridgeTransaction,
  bytesToBase64,
  createFacilitator,
  createPaymentPayload,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  mainnetWalletFromSecretKey,
  MemoryPaymentStore,
  NETWORK_EDGENET_PQ,
  NETWORK_MAINNET_BRIDGE,
  RedisRestPaymentStore,
  RpcError,
  signBridgeAuthorization,
  type FacilitatorRequest,
  type PaymentStore,
  type SettlementStore,
  type SignedDeliveryReceipt,
} from "../src/index.js";
import { FakeMainnet } from "./fake-mainnet.js";
import { FakeRpc } from "./fake-rpc.js";

/** `PQ402_INTERLEAVINGS=20000` for a longer search. */
const RUNS = Number(process.env.PQ402_INTERLEAVINGS ?? 250);
const DAY = 86_400_000;
const fill = (n: number) => new Uint8Array(32).fill(n);
const keypair = deriveMlDsa44Keypair(fill(1));
const feePayer = agentFromKeypair(keypair);
const keys = { mldsa44: { ...feePayer, keypair }, mldsa65: deriveMlDsa65Keypair(fill(2)), ephemeral: false };
const payTo = base58Encode(feePayer.address);
const terms = {
  scheme: "exact", network: NETWORK_EDGENET_PQ, amount: "1000", asset: "SOL", payTo, maxTimeoutSeconds: 60,
  extra: { feePayer: payTo, feePayerPublicKey: bytesToBase64(feePayer.publicKey), feePayerBump: feePayer.bump, recentBlockhash: base58Encode(fill(5)) },
};
const paymentPayload = await createPaymentPayload({
  required: { x402Version: 2, resource: { url: "https://shop.test/" }, accepts: [terms] }, requirements: terms, keys: { agent: agentFromKeypair(deriveMlDsa44Keypair(fill(3))) },
});
/** One signed transaction, offered for different things. */
const offer = (url: string): FacilitatorRequest => ({ x402Version: 2, paymentPayload: { ...paymentPayload, resource: { url } }, paymentRequirements: terms });
const [A, B, OTHER] = ["https://shop.test/a", "https://shop.test/b", "https://shop.test/other-program"] as const;

/** The same numbers for the same seed, so a failure can be repeated. */
function randomFrom(seed: number) {
  let state = seed + 1;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return { chance: (p: number) => next() < p, pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]! };
}

/** Every step of every program waits here, and one of them at a time goes on. */
class World {
  readonly random: ReturnType<typeof randomFrom>;
  readonly waiting: Array<() => void> = [];
  readonly redis = new Map<string, { value: string; until: number }>();
  /** Who sent the transaction that landed. */
  landed: string | null = null;
  landedAt = 0;
  slot = 1;
  landedSlot = 0;
  /** How often a node said that it didn't know a transaction that had landed. */
  forgotten = 0;
  time = 1_800_000_000_000;
  faults = true;
  private readonly start = this.time;
  constructor(seed: number) { this.random = randomFrom(seed); }

  turn(): Promise<void> { return new Promise((resolve) => this.waiting.push(resolve)); }
  /** Without its blockhash, a transaction can't land anymore. */
  get expired() { return this.time - this.start >= DAY; }

  /** One command to the store: it can be lost, or the answer to it, or it can take effect long after the caller has given up. */
  async command<T>(run: () => T | Promise<T>): Promise<T> {
    await this.turn();
    if (!this.faults || this.random.chance(0.75)) return run();
    const kind = this.random.pick(["lost", "answer lost", "late"]);
    if (kind === "answer lost") await run();
    if (kind === "late") void this.turn().then(run);
    throw new Error("The store didn't answer");
  }

  rpc(who: string): FakeRpc {
    const land = () => { if (!this.expired && !this.landed) [this.landed, this.landedAt, this.landedSlot] = [who, this.time, (this.slot += 1)]; };
    const rpc = new FakeRpc();
    rpc.blockTime = () => Math.floor(this.landedAt / 1000);
    const status = () => (this.landed ? { slot: this.landedSlot, confirmations: 1, err: null, confirmationStatus: "confirmed" as const } : null);
    rpc.getSlot = async () => {
      await this.turn();
      return this.slot;
    };
    rpc.getSignatureStatus = async () => {
      await this.turn();
      if (this.faults && this.random.chance(0.05)) throw new RpcError("The RPC server didn't answer");
      if (this.faults && this.landed && this.random.chance(this.expired ? 0.7 : 0.1)) {
        this.forgotten += 1;
        return null;
      }
      return status();
    };
    rpc.confirm = async () => {
      await this.turn();
      const found = status();
      if (!found || (this.faults && this.random.chance(0.1))) throw new RpcError("Timed out waiting for confirmation");
      return found;
    };
    rpc.sendTransaction = async () => {
      await this.turn();
      if (this.expired) {
        throw this.random.pick([new RpcError("Blockhash not found", -32002), new RpcError("RPC sendTransaction failed (503)", 503), new RpcError("Node is behind", -32005), new DOMException("timed out", "TimeoutError")]);
      }
      if (this.landed && this.random.chance(0.3)) throw new RpcError("RPC sendTransaction failed (502)", 502);
      if (this.landed) throw new RpcError("Transaction simulation failed: This transaction has already been processed", -32002);
      const result = this.random.pick(["refused", "refused", "lands", "lands", "lands, answer lost", "lands late", "never lands"]);
      if (result === "refused") throw new RpcError("Transaction simulation failed: insufficient lamports", -32002);
      if (result.startsWith("lands") && result !== "lands late") land();
      if (result === "lands late") void this.turn().then(land);
      if (result !== "lands") throw new RpcError("The RPC server didn't answer");
      return "sent";
    };
    return rpc;
  }

  get(key: string) {
    const entry = this.redis.get(key);
    return entry && entry.until > this.time ? entry.value : null;
  }
  private put(key: string, value: string, seconds: string) { this.redis.set(key, { value, until: this.time + Number(seconds) * 1000 }); }
  readonly fetch = (async (_url, init) => {
    const sent = JSON.parse(String(init!.body)) as [string, string, ...string[]];
    // A script that only reads.
    const [name, key, ...args] = sent[0] === "EVAL" && sent.length === 4 ? (["GET", sent[3]!] as [string, string, ...string[]]) : sent;
    const result = await this.command((): unknown => {
      if (name === "GET") return this.get(key);
      if (name === "DEL") return Number(this.redis.delete(key));
      if (name === "SET") return this.get(key) === null ? (this.put(key, args[0]!, args[3]!), "OK") : null;
      const [, record, from, to, seconds] = args as [string, string, string, string, string];
      if ((this.get(record) ?? "") !== from) return 0;
      if (to === "") this.redis.delete(record); else this.put(record, to, seconds);
      return 1;
    });
    return { ok: true, json: async () => ({ result }) } as Response;
  }) as typeof fetch;

  /** The store of the facilitators, and what another program sees that only claims and releases in the same place. */
  stores(kind: "memory" | "redis"): { store: SettlementStore; other: PaymentStore } {
    if (kind === "redis") {
      const store = new RedisRestPaymentStore({ url: "https://redis.test", token: "t", fetch: this.fetch });
      const claim = (id: string, seconds: number) => this.command(() => (this.get(`pq402:payment:${id}`) === null ? (this.put(`pq402:payment:${id}`, "session:s1", String(seconds)), true) : false));
      // Sessions and pay links write their own name. Version 0.9.2 writes 1.
      return { store, other: this.random.chance(0.5) ? { claim, release: (id) => store.release(id) } : { claim: (id, seconds) => store.claim(id, seconds), release: (id) => store.release(id) } };
    }
    const memory = new MemoryPaymentStore({ now: () => this.time });
    const store: SettlementStore = {
      claim: (...args) => this.command(() => memory.claim(...args)),
      release: (...args) => this.command(() => memory.release(...args)),
      claimHolder: (...args) => this.command(() => memory.claimHolder(...args)),
      readRecord: (...args) => this.command(() => memory.readRecord(...args)),
      replaceRecord: (...args) => this.command(() => memory.replaceRecord(...args)),
    };
    return { store, other: { claim: (id, seconds) => store.claim(id, seconds), release: (id) => store.release(id) } };
  }

  /** Lets the programs go on in a random order until all are done, and then whatever is still on its way. */
  async run(programs: Array<Promise<unknown>>): Promise<void> {
    let open = programs.length;
    for (const program of programs) void program.finally(() => (open -= 1));
    while (open > 0 || this.waiting.length > 0) {
      await new Promise((resolve) => setImmediate(resolve));
      if (this.waiting.length === 0) continue;
      const [go] = this.waiting.splice(this.waiting.indexOf(this.random.pick(this.waiting)), 1);
      go!();
    }
  }
}

describe.each(["memory", "redis"] as const)("settlements, recoveries and other programs in any order, with the %s store", (kind) => {
  it("give a receipt to at most one set of terms, and only to those that the payment was sent for", async () => {
    const seen = { sentForA: 0, sentForB: 0, sentByOther: 0, reissued: 0, original: 0, refusedAfterLanding: 0, afterADay: 0, forgotten: 0 };
    for (let seed = 0; seed < RUNS; seed += 1) {
      const world = new World(seed);
      const { store, other } = world.stores(kind);
      const receipts: SignedDeliveryReceipt[] = [];
      let delivered = 0;
      const facilitator = (who: string, over: PaymentStore = store) => createFacilitator({ keys, rpc: world.rpc(who), store: over, payTo, autoAirdrop: false, now: () => new Date(world.time) });
      const settle = async (url: string, over?: PaymentStore) => {
        const { success, receipt } = await facilitator(url, over).settle(offer(url));
        if (success) delivered += 1;
        if (receipt) receipts.push(receipt);
      };
      const recover = async (url: string) => {
        const result = await facilitator("nobody").recoverReceipt(offer(url));
        if (result.recovered) { receipts.push(result.receipt); seen[result.reissued ? "reissued" : "original"] += 1; } else if (world.landed) seen.refusedAfterLanding += 1;
      };
      const steps = [() => settle(A), () => settle(A), () => settle(B), () => settle(B), () => settle(OTHER, other), () => recover(A), () => recover(A), () => recover(B)];
      const later = async (step: () => Promise<void>) => {
        for (let turns = world.random.pick([0, 0, 5, 15, 30]); turns > 0; turns -= 1) await world.turn();
        await step();
      };
      await world.run(Array.from({ length: world.random.pick([4, 6, 8]) }, () => later(world.random.pick(steps))));
      if (world.random.chance(0.2)) {
        // Its claims have expired, and the chain still knows the transaction.
        world.time += DAY + 1_000;
        seen.afterADay += 1;
        await world.run([settle(A), settle(B), recover(A), recover(B)]);
        await world.run([recover(A), recover(B)]);
      }
      world.faults = false;
      await world.run([recover(A), recover(B)]);

      expect([seed, delivered > 1]).toEqual([seed, false]);
      for (const { fields } of receipts) expect([seed, fields.resource]).toEqual([seed, world.landed]);
      seen.forgotten += world.forgotten;
      if (world.landed === A) seen.sentForA += 1;
      if (world.landed === B) seen.sentForB += 1;
      if (world.landed === OTHER) seen.sentByOther += 1;
    }
    // Every case that matters came up, so a pass says something.
    for (const [name, count] of Object.entries(seen)) expect(count, name).toBeGreaterThan(10);
  }, 600_000);
});

describe.each(["memory", "redis"] as const)("one Mainnet payment on several servers, with the %s store", (kind) => {
  it("is delivered at most once, whatever answers are lost, next to servers with 0.10.0", async () => {
    const buyer = mainnetWalletFromSecretKey(fill(21));
    const seller = mainnetWalletFromSecretKey(fill(22)).address;
    const chain = new FakeMainnet();
    chain.sol.set(buyer.address, 1_000_000_000n);
    const authorization = signBridgeAuthorization({ payTo: seller, amount: "1000000", asset: "SOL", resource: A, nonce: "AAAAAAAAAAAAAAAAAAAAAA==", expiresAt: new Date(Date.now() + 600_000).toISOString() }, deriveMlDsa65Keypair(fill(24)));
    const wire = await buyer.signTransaction(buildBridgeTransaction({ payer: buyer.address, payTo: seller, asset: "SOL", amount: 1_000_000n, authorizationHash: authorization.hash, recentBlockhash: base58Encode(fill(8)) }));
    await chain.rpc().sendTransaction(wire);
    const [transaction] = [...chain.landed.keys()] as [string];
    const accepted = { scheme: "exact", network: NETWORK_MAINNET_BRIDGE, amount: "1000000", asset: "SOL", payTo: seller, maxTimeoutSeconds: 60 };
    const request: FacilitatorRequest = { x402Version: 2, paymentRequirements: accepted, paymentPayload: { x402Version: 2, resource: { url: A }, accepted, payload: { mode: NETWORK_MAINNET_BRIDGE, transaction, authorization } } };

    const seen = { delivered: 0, byOldServer: 0, lostClaimKept: 0, neverDelivered: 0, recovered: 0 };
    for (let seed = 0; seed < RUNS; seed += 1) {
      const world = new World(seed);
      const { store } = world.stores(kind);
      // 0.10.0 claims without the random part, so it never recognizes a claim as its own.
      const old: SettlementStore = Object.assign(Object.create(store) as SettlementStore, { claim: (id: string, seconds: number, holder: string) => store.claim(id, seconds, holder.slice(0, 70)) });
      const facilitator = (over = store) => createFacilitator({ keys, rpc: world.rpc("nobody"), store: over, mainnetRpc: chain.rpc(), payTo, autoAirdrop: false });
      const receipts: SignedDeliveryReceipt[] = [];
      let delivered = 0;
      const settle = async (over?: SettlementStore) => {
        let lost = false;
        const watched = Object.assign(Object.create(over ?? store) as SettlementStore, { claim: (...args: [string, number, string]) => (over ?? store).claim(...args).catch((error: unknown) => { lost = true; throw error; }) });
        const { success, receipt } = await facilitator(watched).settle(request);
        if (!success) return;
        delivered += 1;
        receipts.push(receipt!);
        if (over) seen.byOldServer += 1;
        if (lost) seen.lostClaimKept += 1;
      };
      const recover = async () => {
        const result = await facilitator().recoverReceipt(request);
        if (result.recovered) receipts.push(result.receipt);
        return result.recovered;
      };
      await world.run(Array.from({ length: world.random.pick([2, 4, 6]) }, () => world.random.pick([() => settle(), () => settle(), () => settle(old), recover])()));
      world.faults = false;
      const claimed = world.random.chance(0.5) ? (await world.run([settle()]), true) : false;
      let found = false;
      await world.run([recover().then((result) => void (found = result))]);
      expect([seed, delivered > 1]).toEqual([seed, false]);
      // Whoever has paid and shown the payment gets a receipt in the end, delivered or not.
      if (claimed) expect([seed, found]).toEqual([seed, true]);
      for (const { fields } of receipts) expect(fields).toMatchObject({ transaction, resource: A, amount: "1000000" });
      seen.delivered += delivered;
      if (claimed && !delivered) seen.neverDelivered += 1;
      if (found) seen.recovered += 1;
    }
    for (const [name, count] of Object.entries(seen)) expect(count, name).toBeGreaterThan(5);
  }, 600_000);
});
