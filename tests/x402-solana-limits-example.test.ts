import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { USDC_MINT } from "@pq402xyz/sdk";
import { createSpendingPolicy, type PolicyStore, type SpendingPolicyOptions } from "@pq402xyz/sdk/agents";
import { NETWORK_SOLANA_DEVNET, NETWORK_SOLANA_MAINNET } from "@pq402xyz/sdk/x402";
import { limitPayments, type HookContext, type HookRequirements, type PaymentLimits } from "../examples/x402-solana-limits/limit-payments.js";
import { standInClient, startShop } from "../examples/x402-solana-limits/stand-in.js";

const folder = resolve(import.meta.dirname, "../examples/x402-solana-limits");
const PAY_TO = "7cVfgArCheMR6Cs4t6vz5rfnqd56vZq4ndaBrY5xkxXy";
const BUYER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const FEE_PAYER = "2wKupLR9q6wXYppw8Gr2NvWxKBUqm4PPJKkQfoxHDBg4";
const SHOP = "https://shop.example";
const terms = (change: object = {}): HookRequirements => ({ scheme: "exact", network: NETWORK_SOLANA_MAINNET, asset: USDC_MINT, amount: "40", payTo: PAY_TO, extra: { feePayer: FEE_PAYER }, ...change });
const at = (requestUrl = `${SHOP}/a`, change: Partial<HookContext> = {}): HookContext => ({ requestUrl, responseUrl: requestUrl, ...change });
function setup(rules: Partial<SpendingPolicyOptions> = {}, limits: Partial<PaymentLimits> = {}) {
  const policy = createSpendingPolicy({ mainnet: { perDay: { usdc: 1_000n }, perSellerPerDay: { usdc: 100n } }, ...rules });
  const hook = limitPayments({ policy, buyer: BUYER, maxPerPayment: 50n, allowedOrigins: [SHOP, "https://other.example"], ...limits });
  const ask = async (requirements = terms(), context = at()) => {
    const decision = await hook(requirements, context);
    return decision.abort ? decision.reason.split(":")[0] : "ok";
  };
  const used = async () => (await policy.status()).limits[0]!.used;
  return { policy, hook, ask, used };
}
/** A store whose next write waits until it is let go. */
function slowStore() {
  let text: string | null = null;
  let gate: Promise<void> | undefined;
  let entered = () => {};
  const store: PolicyStore = {
    read: async () => text,
    write: async (state) => { const wait = gate; gate = undefined; if (wait) { entered(); await wait; } text = state; },
  };
  return { store, block() { let open!: () => void; gate = new Promise((done) => (open = done)); return { open, reached: new Promise<void>((done) => (entered = done)) }; } };
}

describe("examples/x402-solana-limits", () => {
  it("limits one payment, one seller and 24 hours", async () => {
    const { ask, used } = setup({ mainnet: { perDay: { usdc: 120n }, perSellerPerDay: { usdc: 100n } } });
    expect(await ask(terms({ amount: "51" }))).toBe("over_call_limit");
    expect([await ask(), await ask(), await ask()]).toEqual(["ok", "ok", "over_seller_limit"]);
    expect(await ask(terms({ amount: "41" }), at("https://other.example/"))).toBe("over_day_limit");
    expect(await ask(terms(), at("https://other.example/"))).toBe("ok");
    expect(await used()).toBe("120");
  });

  it("refuses unknown networks, tokens, amounts and receivers, and counts nothing", async () => {
    const { ask, used } = setup();
    const wrong = [
      { network: NETWORK_SOLANA_DEVNET }, { network: "solana-devnet" }, { network: "solana:other" }, { network: undefined }, { scheme: "upto" },
      { asset: "So11111111111111111111111111111111111111112" }, { asset: "USDC" }, { asset: undefined },
      ...["", "0", "-1", "1.5", "0x10", " 1", "1e1", "040", "9".repeat(21), 40, 40n, null, undefined].map((amount) => ({ amount })),
      ...["", "abc", `${PAY_TO} `, "0".repeat(44), null, undefined].map((payTo) => ({ payTo })),
    ];
    for (const change of wrong) expect(await ask(terms(change)), String(Object.entries(change))).toBe("unsupported_terms");
    // Fits the digits, but not the 64 bits of a token amount.
    const wide = setup({}, { maxPerPayment: 10n ** 30n });
    expect(await wide.ask(terms({ amount: "18446744073709551616" }))).toBe("policy_unavailable");
    expect(await used()).toBe("0");
    expect(await ask(terms({ network: "solana" }))).toBe("ok");
  });

  it("never lets the seller make the buyer pay the network fee", async () => {
    const { ask, hook, used } = setup();
    expect(await hook(terms({ extra: { feePayer: BUYER } }), at())).toEqual({ abort: true, reason: "unsupported_terms: The buyer would have to pay the network fee. Nothing was paid." });
    for (const extra of [undefined, null, {}, ...[undefined, null, "", "abc", ` ${BUYER}`, [BUYER], { toString: () => BUYER }].map((feePayer) => ({ feePayer }))]) {
      expect(await ask(terms({ extra })), JSON.stringify(extra)).toBe("unsupported_terms");
    }
    expect(await used()).toBe("0");
  });

  it("refuses arguments that it can't read", async () => {
    const { hook, used } = setup();
    for (const args of [[undefined, undefined], [null, at()], [terms(), undefined], [terms(), {}]]) {
      expect(await hook(...(args as [HookRequirements, HookContext]))).toMatchObject({ abort: true });
    }
    expect(await used()).toBe("0");
  });

  it("knows a seller by the URL that was requested, in every spelling", async () => {
    const { ask, policy } = setup();
    expect(await ask(terms(), at("HTTPS://SHOP.example:443/x"))).toBe("ok");
    expect(await ask(terms(), at("https://shop.example./y"))).toBe("ok");
    expect(await ask(terms(), at(`${SHOP}/z`))).toBe("over_seller_limit");
    expect((await policy.status()).limits.filter(({ seller }) => seller !== null)).toMatchObject([{ seller: SHOP, used: "80" }]);
    for (const url of ["https://evil.example/", "http://shop.example/", "https://shop.example:8443/", "https://shop.example@evil.example/"]) {
      expect(await ask(terms(), at(url)), url).toBe("origin_not_allowed");
    }
    for (const url of ["/a", "", undefined as never, null as never]) expect(await ask(terms(), { requestUrl: url, responseUrl: SHOP })).toBe("invalid_url");
    expect(await ask(terms(), at(SHOP, { responseUrl: "https://other.example/" }))).toBe("redirect_refused");
    // What the server calls itself doesn't matter.
    expect(await ask(terms(), { ...at("https://evil.example/"), declaredResource: { url: SHOP } } as HookContext)).toBe("origin_not_allowed");
  });

  it("applies the policy's limit for a seller in the spelling of the allowlist", async () => {
    const origin = "http://127.0.0.1:4020";
    const { ask } = setup({ mainnet: { perDay: { usdc: 1_000n }, sellers: { [origin]: { usdc: 40n } } } }, { allowedOrigins: [origin] });
    expect([await ask(terms(), at("http://localhost:4020/")), await ask(terms(), at("http://[::1]:4020/"))]).toEqual(["ok", "over_seller_limit"]);
  });

  it("can allow only some receivers", async () => {
    const { ask } = setup({}, { allowedPayTo: [PAY_TO] });
    expect([await ask(), await ask(terms({ payTo: USDC_MINT }))]).toEqual(["ok", "receiver_not_allowed"]);
  });

  it("parallel payments can't share the same money", async () => {
    const { ask, used } = setup();
    const results = await Promise.all(Array.from({ length: 20 }, () => ask()));
    expect(results.filter((result) => result === "ok")).toHaveLength(2);
    expect(await used()).toBe("80");
  });

  it("stops, freezes, resumes and expires", async () => {
    const { ask, policy } = setup({ freezeAfter: 2 });
    for (const amount of ["51", "51"]) await ask(terms({ amount }));
    expect(await ask()).toBe("policy_frozen");
    await policy.resume();
    // An approval ends the row.
    expect([await ask(terms({ amount: "51" })), await ask(), await ask(terms({ amount: "51" })), await ask()]).toEqual(["over_call_limit", "ok", "over_call_limit", "ok"]);
    await policy.stop();
    expect(await ask(terms({ amount: "1" }))).toBe("policy_stopped");
    expect(await setup({ expiresAt: "2020-01-01T00:00:00Z" }).ask()).toBe("policy_expired");
  });

  it("a stop while the policy saves the payment refuses it and frees its money", async () => {
    const slow = slowStore();
    const { ask, policy, used } = setup({ store: slow.store });
    const { open, reached } = slow.block();
    const asked = ask();
    await reached;
    const stopping = policy.stop();
    open();
    expect(await asked).toBe("policy_stopped");
    await stopping;
    expect(await used()).toBe("0");
  });

  it("an abort ends the wait and frees the money, and an earlier one asks for nothing", async () => {
    const slow = slowStore();
    const { ask, policy, used } = setup({ store: slow.store });
    const reason = new Error("changed my mind");
    const reserve = vi.spyOn(policy, "reserve");
    await expect(ask(terms(), at(SHOP, { signal: AbortSignal.abort(reason) }))).rejects.toBe(reason);
    expect(reserve).not.toHaveBeenCalled();
    const { open, reached } = slow.block();
    const controller = new AbortController();
    const asked = ask(terms(), at(SHOP, { signal: controller.signal }));
    await reached;
    controller.abort(reason);
    // The store still hangs.
    await expect(asked).rejects.toBe(reason);
    open();
    await vi.waitFor(async () => expect(await used()).toBe("0"));
  });

  it("an abort right after the policy held the money still frees it", async () => {
    const hold = { confirm: vi.fn(), sent: vi.fn(async () => undefined), release: vi.fn(async () => undefined) };
    let answer!: (value: typeof hold) => void;
    const policy = { reserve: () => new Promise((done) => (answer = done)), refused: async () => undefined } as never;
    const controller = new AbortController();
    const asked = limitPayments({ policy, buyer: BUYER, maxPerPayment: 50n, allowedOrigins: [SHOP] })(terms(), at(SHOP, { signal: controller.signal }));
    answer(hold);
    controller.abort(new Error("changed my mind"));
    await expect(asked).rejects.toThrow("changed my mind");
    expect([hold.release.mock.calls.length, hold.confirm.mock.calls.length, hold.sent.mock.calls.length]).toEqual([1, 0, 0]);
  });

  it("an approved payment stays counted after an abort", async () => {
    const { ask, used } = setup();
    const controller = new AbortController();
    expect(await ask(terms(), at(SHOP, { signal: controller.signal }))).toBe("ok");
    controller.abort();
    expect(await used()).toBe("40");
  });

  it("refuses when the store fails, and never quotes its error", async () => {
    const { hook } = setup({ store: { read: async () => { throw new Error("secret"); }, write: async () => undefined } });
    const decision = await hook(terms(), at());
    expect(decision).toMatchObject({ abort: true, reason: expect.stringMatching(/^policy_unavailable: /) });
    expect(JSON.stringify(decision)).not.toContain("secret");
    const broken = limitPayments({ policy: { reserve: () => { throw new Error("secret"); }, refused: async () => undefined } as never, buyer: BUYER, maxPerPayment: 50n, allowedOrigins: [SHOP] });
    expect(await broken(terms(), at())).toEqual({ abort: true, reason: "policy_unavailable: The spending policy couldn't check this payment. Nothing was paid." });
  });

  it("keeps counting when an approval can't be saved, and after more than 1,000 payments", async () => {
    let writes = 0;
    let text: string | null = null;
    const { ask, used } = setup({ store: { read: async () => text, write: async (state) => { if (++writes === 2) throw new Error("full"); text = state; } } });
    expect([await ask(), await ask(), await ask()]).toEqual(["ok", "ok", "over_seller_limit"]);
    expect(await used()).toBe("80");
    const many = setup({ mainnet: { perDay: { usdc: 1_005n } } });
    for (let i = 0; i < 1_005; i += 1) expect(await many.ask(terms({ amount: "1" }))).toBe("ok");
    expect(await many.ask(terms({ amount: "1" }))).toBe("over_day_limit");
  });

  it("throws at start for limits that would protect nothing", () => {
    const wrong = [{ policy: {} }, { policy: undefined }, { maxPerPayment: 5 }, { maxPerPayment: -1n }, { maxPerPayment: undefined }, { allowedOrigins: [] }, { allowedOrigins: SHOP }, { allowedOrigins: [`${SHOP}/`] }, { allowedOrigins: ["http://shop.example"] }, { allowedOrigins: ["shop"] }, { allowedOrigins: [SHOP, `${SHOP}.`] }, { allowedOrigins: ["http://localhost:1", "http://127.0.0.1:1"] }, { buyer: undefined }, { buyer: "abc" }, { allowedPayTo: ["abc"] }, { allowedPayTo: PAY_TO }];
    for (const limits of wrong) expect(() => setup({}, limits as never), JSON.stringify(limits, (_, value) => (typeof value === "bigint" ? String(value) : value))).toThrow();
  });

  describe("with the stand-in shop", () => {
    let shop: Awaited<ReturnType<typeof startShop>>;
    beforeEach(async () => { shop = await startShop(); });
    afterEach(() => shop.close());
    it("signs only what was approved", async () => {
      const origin = `http://localhost:${shop.port}`;
      const { hook } = setup({}, { allowedOrigins: [origin] });
      const client = standInClient(hook);
      expect(await (await client.fetch(`${origin}/40`)).text()).toBe("Paid content");
      await expect(client.fetch(`${origin}/51`)).rejects.toThrow("Payment aborted by beforePayment hook: over_call_limit");
      expect(client.signed()).toBe(1);
    });
  });

  it("npm start shows every limit", () => {
    const { status, stdout, stderr } = spawnSync(process.execPath, ["--import=tsx", "index.ts"], { cwd: folder, encoding: "utf8", env: { PATH: process.env.PATH } });
    expect([status, stderr]).toEqual([0, ""]);
    expect([...stdout.matchAll(/^ {2}(Paid content|Refused: \w+)/gm)].map(([, result]) => result)).toEqual([
      "Paid content", "Paid content", "Refused: over_seller_limit", "Refused: over_seller_limit", "Refused: over_call_limit", "Refused: policy_frozen", "Paid content", "Refused: policy_stopped",
    ]);
    expect(stdout).toContain("Policy stopped. Signed 3 times. Counted 90000 of 1000000 millionths of a USDC.");
  });
});
