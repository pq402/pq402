import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryPaymentStore, verifyDeliveryReceipt, type Facilitator } from "@pq402xyz/sdk";
import { beforeEach, expect, it, vi } from "vitest";
import { LimitsView, verdict } from "@/components/tools/LimitsTool";
import { createLimitsAgent, MAX_PAID, type LimitsState } from "@/lib/limits-client";
import { codeParts, codeText, DEFAULTS, defaultRules, ITEM, LAST_END, policyRules, readRules, toLamports, type Rules } from "@/lib/limits-rules";
import { pressGuard, SETTLE_MS } from "@/lib/press-guard";
import { resetSnapshot } from "@/lib/paid-snapshot";
import { resetRateLimiters } from "@/lib/rate-limit";
import { decodeReceipt } from "@/lib/receipt-link";
import { stubFacilitator, StubEdgenet } from "./stub-edgenet";

/** The SDK, its policy, the paid API and the facilitator are the real ones. Only the two Solana networks are stand-ins. */
let chain: StubEdgenet, facilitator: Facilitator;
vi.mock("@/lib/facilitator", () => ({ getFacilitator: () => facilitator }));
vi.mock("../src/lib/facilitator", () => ({ getFacilitator: () => facilitator }));
const { POST } = await import("../src/app/api/v1/paid/solana-snapshot/route");

type Json = Record<string, unknown>;
/** Runs instead of the paid API, or passes on. */
let intercept: (body: Json, pass: () => Promise<Response>) => Promise<Response>;
let faucet: () => Response, paidRequests: number, storage: Map<string, string>, full: boolean, state: LimitsState;
let onState: (state: LimitsState) => void;

beforeEach(() => {
  vi.unstubAllGlobals();
  resetRateLimiters(); resetSnapshot();
  chain = new StubEdgenet(); facilitator = stubFacilitator(chain, new MemoryPaymentStore());
  vi.spyOn(chain, "getHealth").mockResolvedValue("ok"); vi.spyOn(chain, "getSlot").mockResolvedValue(7); vi.spyOn(chain, "getVersion").mockResolvedValue({ "solana-core": "5.0.0" } as never);
  intercept = (_, pass) => pass(); faucet = () => Response.json({ ok: true, signature: "f" }); paidRequests = 0; storage = new Map(); full = false; onState = () => {};
  vi.stubGlobal("location", { origin: "http://localhost" });
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { if (full) throw new DOMException("full", "QuotaExceededError"); storage.set(k, v); }, removeItem: (k: string) => void storage.delete(k) });
  // Pauses are over at once. The time limits on an answer, 5 seconds and more, never run out.
  vi.stubGlobal("setTimeout", ((run: () => void, ms = 0) => { if (ms < 5_000) queueMicrotask(run); return 0; }) as unknown as typeof setTimeout);
  vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "http://localhost"), body = typeof init.body === "string" ? (JSON.parse(init.body) as Json) : {};
    const rpc = (result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result });
    if (url.pathname.endsWith("/status")) return Response.json(await facilitator.getStatus());
    if (url.pathname.endsWith("/faucet")) return faucet();
    if (url.pathname === ITEM.path) {
      if (body.paymentPayload) paidRequests += 1;
      return intercept(body, () => POST(new Request(url, init)));
    }
    switch (body.method) {
      case "getGenesisHash": return rpc("AE5oKD8UMTERYvmqBFaUepp6YFXUHzaeZfsxm4swKqFC");
      case "getSignatureStatuses": return rpc({ value: ((body.params as string[][])[0]!).map((id) => chain.landed.get(id) ?? null) });
      case "getEpochInfo": return rpc({ absoluteSlot: 1000, blockHeight: 900, epoch: 2, slotIndex: 108, slotsInEpoch: 432 });
      case "getRecentPrioritizationFees": return rpc([{ slot: 1, prioritizationFee: 0 }]);
      default: return rpc(null);
    }
  });
});

const open = (rules: Partial<Rules> = {}) => {
  const agent = createLimitsAgent((next) => { state = next; onState(next); });
  agent.load();
  if (Object.keys(rules).length) agent.setRules({ ...state.rules, ...rules });
  return agent;
};
const states = () => state.rows.map((row) => row.state);

it("buys within the rules, then blocks with the rule that refused it, and freezes", async () => {
  await open().run();
  expect(states()).toEqual(["paid", "paid", "blocked", "blocked", "blocked"]);
  expect(state.rows.slice(2).map((row) => row.rule)).toEqual(["over_seller_limit", "over_seller_limit", "over_seller_limit"]);
  // Nothing was sent for a blocked payment.
  expect(paidRequests).toBe(2);
  expect(chain.sent).toEqual(state.rows.slice(0, 2).map((row) => row.transaction));
  expect(state.status).toMatchObject({ state: "frozen", blocked: 3, freezeAfter: 3, seller: { used: "2000000", limit: "2000000" }, day: { used: "2000000", limit: "5000000" } });
  expect(state.busy).toBeNull();
  const receipt = decodeReceipt(state.rows[0]!.receipt!.split("#receipt=")[1]!);
  expect(verifyDeliveryReceipt(receipt).valid).toBe(true);
  expect(receipt.fields).toMatchObject({ transaction: state.rows[0]!.transaction, amount: "1000000" });
});

it.each([
  ["perPayment", "0.0005", "over_call_limit"], ["perDay", "0", "over_day_limit"], ["ends", "2020-01-01T00:00", "policy_expired"],
] as const)("with %s at %s nothing leaves", async (rule, value, reason) => {
  await open({ [rule]: value }).run();
  expect(new Set(state.rows.map((row) => row.rule))).toEqual(new Set([reason]));
  expect(state.rows).toHaveLength(reason === "policy_expired" ? 1 : 3);
  expect(paidRequests).toBe(0);
});

it("never pays more than three times in one run", async () => {
  await open({ perSeller: "0.1", perDay: "0.1" }).run();
  expect(states()).toEqual(Array(MAX_PAID).fill("paid"));
  expect(state.end).toBe("bought");
});

it("only a person ends a freeze, and that gives no money back", async () => {
  const agent = open();
  await agent.run();
  await agent.run();
  expect(state.rows.at(-1)).toMatchObject({ state: "blocked", rule: "policy_frozen" });
  await agent.resume();
  expect(state.status).toMatchObject({ state: "active", blocked: 0, seller: { used: "2000000" } });
  // A higher limit counts from what was already spent.
  agent.setRules({ ...state.rules, perSeller: "0.003" });
  const before = state.rows.length;
  await agent.run();
  expect(states().slice(before)).toEqual(["paid", "blocked", "blocked", "blocked"]);
});

it("a stop holds a payment that is being prepared", async () => {
  const agent = open();
  intercept = async (body, pass) => { if (!body.paymentPayload) await agent.stop(); return pass(); };
  await agent.run();
  expect(state.rows).toMatchObject([{ state: "blocked", rule: "policy_stopped" }]);
  expect(state.status!.state).toBe("stopped");
  expect(paidRequests).toBe(0);
  // Another set of rules doesn't lift it.
  agent.setRules({ ...state.rules, perDay: "0.05" });
  await agent.run();
  expect(paidRequests).toBe(0);
});

it("a payment that had already left is still reported after a stop", async () => {
  const agent = open();
  intercept = async (body, pass) => { if (body.paymentPayload) await agent.stop(); return pass(); };
  await agent.run();
  expect(states()).toEqual(["paid"]);
  expect(state.status).toMatchObject({ state: "stopped", seller: { used: "1000000" } });
});

it("a reload while a payment is on its way keeps it counted, looks it up and doesn’t pay again", async () => {
  const first = open();
  // The page is gone from the moment the payment has left. The server still settles it.
  const left = new Promise<void>((resolve) => { intercept = async (body, pass) => { const answer = await pass(); if (!body.paymentPayload) return answer; resolve(); return new Promise<Response>(() => {}); }; });
  void first.run();
  await left;
  expect(JSON.parse(storage.get("pq402:limits")!).rows).toMatchObject([{ state: "paying" }]);
  const found = new Promise<void>((resolve) => { onState = (next) => { if (next.rows[0]?.state === "paid" && next.status) resolve(); }; });
  open();
  await found;
  expect(state.rows).toMatchObject([{ state: "paid", transaction: chain.sent[0] }]);
  expect(state.rows[0]!.receipt).toBeUndefined();
  expect(state.status!.seller.used).toBe("1000000");
  expect(paidRequests).toBe(1);
});

it("a stop and the rules survive a reload", async () => {
  const agent = open({ perDay: "0.004" });
  await agent.stop();
  const ready = new Promise<void>((resolve) => { onState = (next) => { if (next.status) resolve(); }; });
  open();
  await ready;
  expect(state.rules.perDay).toBe("0.004");
  expect(state.status!.state).toBe("stopped");
});

it("without the test network it says that nothing was paid, and tries no further", async () => {
  chain.down = true;
  await open().run();
  expect(states()).toEqual(["failed"]);
  expect(state.rows[0]!.text).toContain("Nothing was paid");
  expect(state.rows[0]!.text).not.toMatch(/secret|rpc/i);
  expect(state).toMatchObject({ end: "failed", busy: null });
});
it("without a facilitator or a faucet nothing is paid", async () => {
  intercept = async () => { throw new TypeError("fetch failed"); };
  await open().run();
  expect(state.rows).toMatchObject([{ state: "failed", text: "PQ402 didn’t answer. Nothing was paid." }]);
  faucet = () => Response.json({ error: "faucet_unavailable", message: "The faucet is down." }, { status: 503 });
  storage.clear();
  await open().run();
  expect(state).toMatchObject({ rows: [], end: "failed", problem: "The faucet is down." });
});
it("a payment without an answer isn’t called paid until the test network shows it", async () => {
  intercept = async (body, pass) => { if (!body.paymentPayload) return pass(); throw new TypeError("connection lost"); };
  await open().run();
  expect(state.end).toBe("unknown");
  await vi.waitFor(() => expect(state.rows[0]!.text).toContain("doesn’t show it yet"));
  expect(states()).toEqual(["unknown"]);
  expect(state.status!.seller.used).toBe("1000000");
});

it("damaged rules pay nothing, and a new start repairs them", async () => {
  storage.set("pq402:limits:policy", "{");
  const agent = open();
  await agent.run();
  expect(state.rows).toMatchObject([{ state: "blocked", rule: "policy_unavailable" }]);
  expect(state.status!.state).toBe("unavailable");
  agent.reset();
  await vi.waitFor(() => expect(state.status?.state).toBe("active"));
  expect(state.rows).toEqual([]);
});

it("damaged purchases and rules don’t break the page, and a stop or a freeze stays", async () => {
  for (const hold of ["stopped", "frozen"] as const) {
    storage.clear();
    const agent = open({ perSeller: "0" });
    if (hold === "stopped") await agent.stop(); else await agent.run();
    expect(state.status!.state).toBe(hold);
    const good = { id: 1, lamports: "1000000", state: "paid", text: "Bought." };
    for (const [saved, rows, notice] of [
      ["{", 0, /rules were damaged.*purchases were damaged/], ["5", 0, /rules were damaged.*purchases were damaged/], [JSON.stringify({ rules: { ...typed, perDay: 5 }, rows: [null] }), 0, /rules were damaged.*purchases were damaged/],
      [JSON.stringify({ rules: typed, rows: [good, null, { ...good, id: "2" }, { ...good, lamports: 1 }, { ...good, state: "toString" }, { ...good, state: "blocked" }, { ...good, receipt: "javascript:1" }] }), 1, /^Some saved purchases/],
      [JSON.stringify({ rules: typed, rows: [good] }), 1, /^$/],
    ] as const) {
      storage.set("pq402:limits", saved);
      open();
      expect(state.rows).toHaveLength(rows);
      expect(state.notice).toMatch(notice);
      await vi.waitFor(() => expect(state.status?.state).toBe(hold));
      expect(() => show(state)).not.toThrow();
      expect(show(state)).toContain(state.notice);
      // The repaired state was saved.
      open();
      expect(state.notice).toBe("");
      await vi.waitFor(() => expect(state.status?.state).toBe(hold));
    }
  }
});

it("a rule with an error doesn’t hide the policy after a reload, or after a new start", async () => {
  const first = open({ perDay: "0.004" });
  await first.run();
  first.setRules({ ...state.rules, perDay: "x" });
  const agent = open();
  await vi.waitFor(() => expect(state.status).toMatchObject({ state: "frozen", day: { used: "2000000", limit: "4000000" } }));
  expect(state.rules.perDay).toBe("x");
  expect(state.errors.perDay).toBeTruthy();
  expect(show(state)).toContain("4_000_000n");
  const before = state.rows.length;
  await agent.run();
  expect(state.rows).toHaveLength(before);
  agent.reset();
  await vi.waitFor(() => expect(state.status).toMatchObject({ state: "active", day: { used: "0" } }));
});

it("stops at the first payment that can’t be counted, and says so once", async () => {
  const agent = open();
  await vi.waitFor(() => expect(state.status).toBeTruthy());
  full = true;
  await agent.run();
  expect(state.rows).toMatchObject([{ state: "blocked", rule: "policy_unavailable" }]);
  expect(paidRequests).toBe(0);
  const said = verdict(state);
  expect(said.text).toContain("can’t be saved in this tab");
  expect(said.text + state.rows[0]!.text).not.toMatch(/nothing (was|is) paid/i);
});
it("says when a stop or a resume couldn’t be saved, and a full storage doesn’t hide a saved stop", async () => {
  const agent = open();
  await agent.stop();
  full = true;
  await agent.resume();
  expect(state.notice).toContain("still pays nothing");
  expect(state.status!.state).toBe("stopped");
  open();
  await vi.waitFor(() => expect(state.status?.state).toBe("stopped"));
});
it("an unsaved stop holds, and says that a reload ends it", async () => {
  const agent = open();
  await vi.waitFor(() => expect(state.status).toBeTruthy());
  full = true;
  await agent.stop();
  expect(state).toMatchObject({ status: { state: "stopped" }, stopping: false });
  expect(state.notice).toContain("a reload ends it");
});

it("says that the SDK’s script didn’t load, and loads it on another try", async () => {
  vi.resetModules();
  vi.doMock("@pq402xyz/sdk/agents", () => { throw new Error("Failed to load chunk /_next/1.js"); });
  const { createLimitsAgent: create } = await import("@/lib/limits-client");
  const agent = create((next) => { state = next; });
  agent.load();
  await vi.waitFor(() => expect(state.script).toBe("failed"));
  const html = show(state);
  expect(html).toMatch(/aria-disabled="false"[^>]*>Try again</);
  expect(html).toContain("Part of this page didn’t load");
  expect(html).toContain("Policy: Not loaded");
  expect(html).not.toMatch(/>Ready<|_next/);
  await agent.run();
  expect(state.rows).toEqual([]);
  vi.doUnmock("@pq402xyz/sdk/agents"); vi.resetModules();
  agent.retry();
  expect(show(state)).toMatch(/aria-disabled="true"[^>]*>Try again</);
  await vi.waitFor(() => expect(state).toMatchObject({ script: null, status: { state: "active" } }));
  expect(show(state)).toMatch(/aria-disabled="false"[^>]*>Let the agent buy</);
});

it("a second press on a button that has just changed does nothing", () => {
  let now = 0;
  const guard = pressGuard(() => now);
  guard.shows("Resume");
  expect(guard.allows()).toBe(true);
  now = 50; guard.shows("Let the agent buy");
  now = 300; expect(guard.allows()).toBe(false);
  // Fast presses don't add up to one that counts.
  now = 300 + SETTLE_MS - 1; expect(guard.allows()).toBe(false);
  now += SETTLE_MS; guard.shows("Let the agent buy");
  expect(guard.allows()).toBe(true);
});

it.each(["Etc/GMT+12", "UTC", "Etc/GMT-14"])("an end time that the policy can’t use is refused in %s", async (zone) => {
  const before = process.env.TZ;
  process.env.TZ = zone;
  try {
    const { createSpendingPolicy } = await import("@pq402xyz/sdk/agents");
    for (const ends of ["9999-12-31T23:59", "2100-01-01T00:00", "275760-01-01T00:00"]) expect(readRules({ ...typed, ends })).toEqual({ values: null, errors: { ends: "Choose a time before 2100." } });
    for (const ends of [LAST_END, "0001-01-01T00:00"]) expect(() => createSpendingPolicy(policyRules(readRules({ ...typed, ends }).values!))).not.toThrow();
  } finally { if (before === undefined) delete process.env.TZ; else process.env.TZ = before; }
});

it("reads amounts exactly and refuses what isn’t one", () => {
  expect(["0.001", ".5", "0,002", "1", "0.000000001"].map(toLamports)).toEqual([1_000_000n, 500_000_000n, 2_000_000n, 1_000_000_000n, 1n]);
  expect(["", ".", "-1", "1e3", "0.0000000001", "abc"].map(toLamports)).toEqual(Array(6).fill(null));
  const { values, errors } = readRules({ perPayment: "x", perSeller: "2", perDay: "0.1", ends: "", freezeAfter: "0" });
  expect(values).toBeNull();
  expect(Object.keys(errors).sort()).toEqual(["ends", "freezeAfter", "perPayment", "perSeller"]);
});

it("the code sets the rules that the page uses", async () => {
  const { values } = readRules({ ...defaultRules(), ends: "2027-01-02T10:00", perSeller: "0.0025" });
  const code = codeText(codeParts(values!));
  const body = code.replace(/import[\s\S]*?;\n/, "").replaceAll("export ", "");
  const seen: Json[] = [];
  new Function("createSpendingPolicy", "createPq402Fetch", body)((options: Json) => (seen.push(options), options), (options: Json) => seen.push(options));
  expect(seen[0]).toEqual(policyRules(values!));
  expect(seen[1]).toMatchObject({ maxPerCall: 1_000_000n, policy: seen[0] });
  const { createSpendingPolicy, createPq402Fetch } = await import("@pq402xyz/sdk/agents");
  expect(() => createPq402Fetch({ ...(seen[1] as unknown as Parameters<typeof createPq402Fetch>[0]), policy: createSpendingPolicy(seen[0] as never) })).not.toThrow();
});

const typed = { ...DEFAULTS, ends: "2027-01-02T10:00" };
const idle: LimitsState = { rules: typed, errors: {}, values: readRules(typed).values, script: null, notice: "", rows: [], status: { state: "active", blocked: 0, freezeAfter: 3, day: { used: "0", limit: "5000000" }, seller: { used: "0", limit: "2000000" } }, busy: null, stopping: false, end: null, problem: "" };
const actions = { setRules() {}, run() {}, stop() {}, resume() {}, retry() {}, reset() {}, warm() {} };
const show = (change: Partial<LimitsState>) => renderToStaticMarkup(createElement(LimitsView, { state: { ...idle, ...change }, off: false, actions }));
const at = (name: "frozen" | "stopped") => ({ status: { ...idle.status!, state: name, blocked: 3 } });

it("every field has a label, and the buttons say what they do now", () => {
  const html = show({});
  for (const [, id] of html.matchAll(/<input id="([^"]+)"/g)) expect(html).toContain(`<label for="${id}">`);
  expect(html.match(/<input /g)).toHaveLength(5);
  expect(html).toMatch(/aria-disabled="false"[^>]*>Let the agent buy</);
  for (const name of ["frozen", "stopped"] as const) {
    const held = show(at(name));
    expect(held).toMatch(/>Resume</);
    expect(held).toContain("Only you can resume");
    expect(held).toMatch(/aria-disabled="true"[^>]*>Stop</);
  }
  expect(show({ busy: "buying" })).toMatch(/aria-disabled="false"[^>]*>Stop</);
  expect(show({ errors: { perDay: "Enter an amount." } })).toMatch(/aria-invalid="true" aria-describedby="[^"]*perDay-error"/);
});
it("says what happened, and claims a payment only when there is one", () => {
  expect(verdict({ ...idle, ...at("frozen") }).title).toBe("Frozen after 3 blocked payments");
  expect(verdict(idle).title).toBe("Ready");
  expect(verdict({ ...idle, status: { ...idle.status!, seller: { used: "2000000", limit: "2000000" } } }).title).toBe("Today’s limit is used up");
  const blocked = { id: 1, lamports: "1000000", state: "blocked", rule: "over_day_limit", text: "Why." } as const;
  const html = show({ rows: [blocked], busy: "buying" });
  expect(html).toContain("Blocked by your daily limit.");
  expect(html).toContain("Nothing was paid.");
  expect(html).not.toContain("/verify");
});
it("offers to start over whenever it says so", () => {
  const unreadable = { status: { ...idle.status!, state: "unavailable" } } as Partial<LimitsState>;
  expect(verdict({ ...idle, ...unreadable }).text).toContain("Start over");
  expect(show(unreadable)).toMatch(/<button[^>]*>Start over</);
  expect(show({})).not.toContain("Start over");
});
it("uses the words that people know for the network", () => {
  const html = show({}) + show(at("frozen"));
  expect(html).toContain("Solana test network · Test SOL");
  expect(html).not.toMatch(/Edgenet|Solana Testnet|—|PQPAY|token/i);
});
it.each(["down", "ended"] as const)("while the test network is %s it offers no run, and the rules and the code still work", async (network) => {
  vi.resetModules();
  const client = await import("@/lib/test-network-client");
  vi.doMock("@/lib/test-network-client", () => ({ ...client, useTestNetwork: () => ({ state: network, mainnet: false }) }));
  const { LimitsTool } = await import("@/components/tools/LimitsTool");
  const page = renderToStaticMarkup(createElement(LimitsTool));
  vi.doUnmock("@/lib/test-network-client");
  expect(page).toContain(network === "down" ? "isn’t answering" : "due to end on 6 January 2027");
  expect(page).toContain("You can still set your rules here and copy the code.");
  expect(page).toContain('href="/docs/local"');
  expect(page).not.toMatch(/>Ready<|Edgenet|Solana Testnet|—/i);
  const html = renderToStaticMarkup(createElement(LimitsView, { state: idle, off: true, actions }));
  expect(html).toMatch(/aria-disabled="true"[^>]*>Let the agent buy</);
  expect(html).toContain("perDay: { lamports: ");
  expect(html).not.toMatch(/readonly/i);
});
it("without the test network it never asks for another try, and still says what is known", () => {
  for (const change of [{}, { end: "failed", problem: "Try again in a minute." }, { end: "bought" }, { status: { ...idle.status!, seller: { used: "2000000", limit: "2000000" } } }] as Partial<LimitsState>[]) {
    expect(verdict({ ...idle, ...change }, true)).toMatchObject({ title: "The agent can’t buy right now", tone: "quiet" });
  }
  expect(verdict({ ...idle, end: "unknown" }, true).title).toBe("The payment isn’t confirmed");
  expect(verdict({ ...idle, ...at("stopped") }, true).title).toBe("You stopped the agent");
  expect(verdict({ ...idle, errors: { perDay: "Enter an amount." } }, true).title).toBe("Check your rules");
  // A run that is still going ends by itself.
  expect(verdict({ ...idle, busy: "funding" }, true).title).toBe("Getting test SOL");
});
