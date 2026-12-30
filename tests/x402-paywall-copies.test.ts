import { createPaywall } from "@pq402xyz/sdk";
import { ExactFacilitator } from "@pq402xyz/sdk/x402";
import { describe, expect, it, vi } from "vitest";
import { SharedStore } from "./support/shared-store.js";
import { USDC, PRICE, chain, buyer, seller, store, usual, build, request, facilitator, useChain, blindly, paid, offer, quickly } from "./support/exact.js";
import { until } from "./support/quick-clock.js";

/** Who gets what was paid for, if several requests come with one payment. */
useChain();

describe("the paywall", () => {
  describe("a copy from someone who sees the payment on the chain", () => {
    /** The payment lands at once and is confirmed a second later. Copies come as soon as it has landed. */
    async function race(mine: () => Promise<Response>, copy: () => Promise<Response>) {
      let land!: () => void;
      const landed = new Promise<void>((resolve) => (land = resolve));
      let at = 0;
      chain.onCall("sendTransaction", async ({ run }) => { const id = await run(); at ||= Date.now(); land(); return id; });
      chain.onCall("getSignatureStatuses", async ({ run }) => {
        const answer = (await run()) as { value: Array<{ confirmationStatus: string } | null> };
        if (answer.value[0] && Date.now() - at < 1_000) answer.value[0].confirmationStatus = "processed";
        return answer;
      });
      const buyers = mine();
      await landed;
      const copies: Array<Promise<Response>> = [];
      for (let i = 0; i < 12; i += 1) { copies.push(copy()); await new Promise((resolve) => setTimeout(resolve, 100)); }
      return [(await buyers).status, ...(await Promise.all(copies)).map(({ status }) => status)];
    }
    const patient = { confirmTimeoutMs: 5_000 };
    const shop = (options = {}) => createPaywall({ networks: [], exact: offer({ facilitator: facilitator(patient), ...options }) });
    const ok = () => new Response("ok");
    const ONLY_THE_BUYER = [200, ...Array<number>(12).fill(409)];

    it.each(["the same process", "another process of the seller"])("isn't served instead of the buyer, in %s", async (where) => {
      const wire = await build(await usual());
      const one = shop();
      const two = where === "the same process" ? one : shop();
      expect(await race(() => one(paid(wire), ok), () => two(paid(wire), ok))).toEqual(ONLY_THE_BUYER);
    });

    it("isn't settled instead of the buyer's if it goes straight to the facilitator", async () => {
      const wire = await build(await usual());
      const one = shop();
      let copies = 0;
      const copy = async () => {
        const result = await facilitator(patient).settle({ ...request(wire), ...((copies += 1) % 2 && { attempt: "a guess" }) });
        return new Response(null, { status: result.success ? 200 : 409 });
      };
      expect(await race(() => one(paid(wire), ok), copy)).toEqual(ONLY_THE_BUYER);
    });

    it("waits only a little once the first asker has given up", quickly(async () => {
      blindly();
      const wire = await build(await usual());
      expect((await shop({ facilitator: facilitator() })(paid(wire), ok)).status).toBe(502);
      chain.onCall("getSignatureStatuses", null);
      const at = Date.now();
      // The buyer comes back, to another process.
      expect((await shop()(paid(wire), ok)).status).toBe(200);
      expect(Date.now() - at).toBeLessThan(13_000);
    }));

    it("waits no longer than the first asker could take, if its server stopped and had another clock", quickly(async () => {
      const wire = await build(await usual());
      const now = Date.now;
      let isGone = false;
      const dying: typeof fetch = async (input, init) => {
        if (isGone || String(init?.body).includes("sendTransaction")) { isGone = true; return new Promise<Response>(() => undefined); }
        return fetch(input, init);
      };
      // An hour ahead.
      let shift = 3_600_000;
      Date.now = () => now() + shift;
      try {
        void facilitator({ fetch: dying }).settle(request(wire));
        await until(() => expect(isGone).toBe(true), 5_000);
        shift = 0;
        let isAnswered = false;
        const waiting = shop({ facilitator: facilitator() })(paid(wire), ok).then((answer) => { isAnswered = true; return answer; });
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        expect(isAnswered).toBe(false);
        shift = 11_000;
        expect((await waiting).status).toBe(200);
      } finally {
        Date.now = now;
      }
    }));

    it("isn't served while the first asker needs longer than usual for each step", quickly(async () => {
      const wire = await build(await usual());
      chain.onCall("sendTransaction", async ({ run }) => { const id = await run(); await new Promise((resolve) => setTimeout(resolve, 12_000)); return id; });
      const mine = shop({ facilitator: facilitator() })(paid(wire), ok);
      await until(async () => expect(await chain.tokenBalance(seller.address, USDC)).toBe(PRICE), 5_000);
      const copy = shop({ facilitator: facilitator(), pendingTimeoutMs: 30_000 })(paid(wire), ok);
      expect([(await mine).status, (await copy).status]).toEqual([200, 409]);
    }));

    it("isn't served if the confirmation takes longer than one question of the paywall, which asks again", quickly(async () => {
      const wire = await build(await usual());
      blindly();
      const mine = shop({ facilitator: facilitator({ confirmTimeoutMs: 300 }), pendingTimeoutMs: 60_000 })(paid(wire), ok);
      await until(async () => expect(await chain.tokenBalance(seller.address, USDC)).toBe(PRICE), 5_000);
      const copies = [0, 1].map(() => shop({ facilitator: facilitator({ confirmTimeoutMs: 300 }), pendingTimeoutMs: 60_000 })(paid(wire), ok));
      await new Promise((resolve) => setTimeout(resolve, 6_000));
      chain.onCall("getSignatureStatuses", null);
      expect([(await mine).status, ...(await Promise.all(copies)).map(({ status }) => status)]).toEqual([200, 409, 409]);
    }));

    it("isn't settled between two questions of the paywall", async () => {
      const wire = await build(await usual());
      const ask = (attempt: string) => facilitator().settle({ ...request(wire), attempt });
      blindly();
      expect(await ask("one")).toMatchObject({ errorReason: "settlement_pending" });
      chain.onCall("getSignatureStatuses", null);
      const copy = ask("two");
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      expect([(await ask("one")).success, (await copy).errorReason]).toEqual([true, "duplicate_settlement"]);
    });

    it("doesn't ask again for each copy if the first request got no result", quickly(async () => {
      blindly();
      const wire = await build(await usual());
      const one = shop({ facilitator: facilitator({ confirmTimeoutMs: 300 }), pendingTimeoutMs: 4_000 });
      const settle = vi.spyOn(ExactFacilitator.prototype, "settle");
      const answers = await Promise.all(Array.from({ length: 10 }, () => one(paid(wire), ok)));
      const asked = settle.mock.calls.length;
      settle.mockRestore();
      expect(new Set(answers.map(({ status }) => status))).toEqual(new Set([502]));
      expect(asked).toBeLessThan(5);
    }));

    it("isn't asked for beyond the time that a request may take, whatever one question takes", quickly(async () => {
      blindly();
      const wire = await build(await usual());
      const at = Date.now();
      expect((await shop({ facilitator: facilitator({ confirmTimeoutMs: 4_000 }), pendingTimeoutMs: 7_000 })(paid(wire), ok)).status).toBe(502);
      expect(Date.now() - at).toBeLessThan(7_000);
    }));

    it("costs few store commands, although many calls with the same attempt come at once", async () => {
      const asked = { ...request(await build(await usual())), attempt: "one" };
      const { readRecord, replaceRecord } = store;
      let commands = 0;
      const slowly = async () => { commands += 1; await new Promise((resolve) => setTimeout(resolve, 5 + Math.random() * 10)); };
      store.readRecord = async (id) => { await slowly(); return readRecord(id); };
      store.replaceRecord = async (...change) => { await slowly(); return replaceRecord(...change); };
      blindly();
      const one = facilitator();
      expect(await one.settle(asked)).toMatchObject({ errorReason: "settlement_pending" });
      chain.onCall("getSignatureStatuses", null);
      commands = 0;
      const answers = await Promise.all(Array.from({ length: 20 }, () => one.settle(asked)));
      expect(answers.map(({ errorReason }) => errorReason ?? "success")).toEqual(Array<string>(20).fill("success"));
      expect(commands).toBeLessThan(20 * 12);
    }, 40_000);

    it.each([[30_000, 80_000], [15_000, 65_000]])("gives way to a buyer who comes back after a crash, well before the paywall stops asking, with a wait of %i ms", quickly(async (confirmTimeoutMs, most) => {
      const wire = await build(await usual());
      let isGone = false;
      const dying: typeof fetch = async (input, init) => {
        if (isGone) return new Promise<Response>(() => undefined);
        const answer = await fetch(input, init);
        if (!String(init?.body).includes("sendTransaction")) return answer;
        isGone = true;
        return new Promise<Response>(() => undefined);
      };
      void facilitator({ fetch: dying, confirmTimeoutMs }).settle({ ...request(wire), attempt: "the one that crashed" });
      await until(() => expect(isGone).toBe(true), 5_000);
      const at = Date.now();
      expect((await shop({ facilitator: facilitator({ confirmTimeoutMs }), pendingTimeoutMs: undefined })(paid(wire), ok)).status).toBe(200);
      // It asks for about 92 seconds in both cases.
      expect(Date.now() - at).toBeLessThan(most);
    }));

    it("doesn't start over without end if others keep changing the record", async () => {
      blindly();
      const wire = await build(await usual());
      await facilitator().settle(request(wire));
      const { replaceRecord } = store;
      let changes = 0;
      store.replaceRecord = async (id, from, to, ttl) => {
        const entry = JSON.parse(from ?? "null") as { state?: string } | null;
        if (entry?.state !== "pending" || changes > 200) return replaceRecord(id, from, to, ttl);
        changes += 1;
        await replaceRecord(id, from, JSON.stringify({ ...entry, asker: `other ${changes}`, waits: 0 }), ttl);
        return false;
      };
      expect(await facilitator().settle({ ...request(wire), attempt: "one" })).toMatchObject({ errorReason: "settlement_pending" });
      expect(changes).toBeLessThan(15);
    });

    it("gets an answer in time, however often it loses the place to others", quickly(async () => {
      blindly();
      const wire = await build(await usual());
      const first = facilitator({ confirmTimeoutMs: 1_000 });
      void first.settle({ ...request(wire), attempt: "first" });
      await until(async () => expect(await chain.tokenBalance(seller.address, USDC)).toBe(PRICE), 5_000);
      // Each time the place is free, somebody else is faster.
      const { replaceRecord } = store;
      let losses = 0;
      const copy = facilitator({ confirmTimeoutMs: 1_000, store: Object.assign(new SharedStore(), { readRecord: (id: string) => store.readRecord(id), async replaceRecord(id: string, from: string | null, to: string | null, ttl: number) {
        const entry = JSON.parse(from ?? "null") as { waits?: number } | null;
        if (entry?.waits === undefined) return replaceRecord(id, from, to, ttl);
        losses += 1;
        await replaceRecord(id, from, JSON.stringify({ ...entry, waits: Date.now() + 3_000, asker: `other ${losses}` }), ttl);
        return false;
      } }) });
      const id = store.keys().find((key) => /^exact:/.test(key))!;
      const text = (await store.readRecord(id))!;
      await replaceRecord(id, text, JSON.stringify({ ...(JSON.parse(text) as object), waits: Date.now() + 3_000 }), 60);
      const at = Date.now();
      expect(await copy.settle({ ...request(wire), attempt: "copy" })).toMatchObject({ errorReason: "settlement_pending" });
      expect(losses).toBeGreaterThan(2);
      expect(Date.now() - at).toBeLessThan(18_500);
    }));

    it("can take the place of a first asker whose server stopped, and then keeps it", async () => {
      const wire = await build(await usual());
      // Nothing comes back from the chain for the first one, ever.
      const deaf: typeof fetch = async (input, init) => (String(init?.body).includes("sendTransaction") ? new Promise<Response>(() => undefined) : fetch(input, init));
      const now = Date.now;
      let shift = 0;
      Date.now = () => now() + shift;
      try {
        void shop({ facilitator: facilitator({ fetch: deaf }) })(paid(wire), ok);
        await vi.waitFor(async () => expect(store.keys().some((id) => id.startsWith("exact:"))).toBe(true), 5_000);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        // Before its time is over, another one is only told to ask again.
        shift = 10_000;
        const early = facilitator().settle({ ...request(wire), attempt: "two" });
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        shift = 30_000;
        expect(await early).toMatchObject({ errorReason: "settlement_pending" });
        shift = 62_000;
        blindly();
        expect(await facilitator().settle({ ...request(wire), attempt: "two" })).toMatchObject({ errorReason: "settlement_pending" });
        chain.onCall("getSignatureStatuses", null);
        const [three, two] = await Promise.all(["three", "two"].map((attempt) => facilitator().settle({ ...request(wire), attempt })));
        expect([two!.success, three!.errorReason]).toEqual([true, "duplicate_settlement"]);
      } finally {
        Date.now = now;
      }
    }, 40_000);

    it("can't keep others waiting, however many there are", async () => {
      blindly();
      const wire = await build(await usual());
      const one = shop({ facilitator: facilitator({ confirmTimeoutMs: 1_000 }) });
      const at = Date.now();
      const answers = await Promise.all(Array.from({ length: 21 }, () => one(paid(wire), ok)));
      expect(new Set(answers.map(({ status }) => status))).toEqual(new Set([502]));
      // All together after the first, not one after the other.
      expect(Date.now() - at).toBeLessThan(10_000);
    });
  });

  describe("a buyer who hangs up and asks again", () => {
    /** The answers, and how often the handler ran. The first request is aborted once `isTime` says so. */
    async function hangUp(isTime: (isServed: Promise<void>) => Promise<unknown>, note = "nonce") {
      let served = 0;
      let serve!: () => void;
      const isServed = new Promise<void>((resolve) => (serve = resolve));
      const shop = createPaywall({ networks: [], exact: offer({ pendingTimeoutMs: 20_000 }) });
      const handler = async () => { served += 1; serve(); await new Promise((resolve) => setTimeout(resolve, 20)); return new Response("ok"); };
      const wire = await build(await usual(note));
      const connection = new AbortController();
      const first = shop(new Request(paid(wire), { signal: connection.signal }), handler);
      await isTime(isServed);
      connection.abort();
      const second = shop(paid(wire), handler);
      return { statuses: [(await first).status, (await second).status, (await shop(paid(wire), handler)).status], served: () => served };
    }

    it("is served once, although the first request was settling", async () => {
      const { statuses, served } = await hangUp(() => new Promise<void>((resolve) => chain.onCall("simulateTransaction", ({ run }) => (resolve(), run()))));
      expect([statuses, served()]).toEqual([[502, 200, 409], 1]);
    });

    it("isn't served again once the handler has begun, because the content may have arrived", async () => {
      const { statuses, served } = await hangUp((isServed) => isServed);
      expect([statuses, served()]).toEqual([[200, 409, 409], 1]);
    });

    it("is never served twice, whenever that happens", async () => {
      await chain.createTokenAccount(buyer.address, USDC, 100n * PRICE);
      for (let ms = 0; ms <= 120; ms += 4) {
        const { statuses, served } = await hangUp(() => new Promise((resolve) => setTimeout(resolve, ms)), String(ms));
        expect([ms, served(), statuses.filter((status) => status === 200).length, statuses[2]]).toEqual([ms, 1, 1, 409]);
      }
    }, 60_000);
  });
});
