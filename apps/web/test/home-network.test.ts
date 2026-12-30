import * as sdk from "@pq402xyz/sdk";
import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeOneByte, checkPayment } from "@/components/proof/check-payment.mjs";
import { SavedPayment, Settlement } from "@/components/site/console/SettlePanel";
import { facts, FILE, record } from "@/content/proof";
import { TEST_NETWORK_DUE_TO_END } from "@/lib/test-network-rules";

/** The whole home page, built at `builtAt`. Without `state`, the server hasn't said anything yet. */
async function home(builtAt: number, state?: "up" | "down" | "ended"): Promise<string> {
  vi.resetModules();
  vi.setSystemTime(builtAt);
  if (state) {
    const client = await import("@/lib/test-network-client");
    vi.doMock("@/lib/test-network-client", () => ({ ...client, useTestNetwork: () => ({ state, mainnet: true }) }));
  }
  const { default: Page } = await import("@/app/page");
  const { NetworkAtBuild } = await import("@/components/site/ByNetwork");
  // As the root layout does it.
  return renderToStaticMarkup(createElement(NetworkAtBuild, { ended: builtAt >= TEST_NETWORK_DUE_TO_END, children: createElement(Page as FunctionComponent) }));
}
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const BEFORE = TEST_NETWORK_DUE_TO_END - 86_400_000, AFTER = TEST_NETWORK_DUE_TO_END + 1;
/** What only works, or is only true, while the network runs. */
const NEEDS_IT = [/free test SOL/, /with test SOL/, /Pay test SOL/, /already runs them/, /run on Solana’s test network/, /Use the test network/, /On the test network/, /on the test network/, /Test network/, /Run live tx/, /Try it free/, /sdk pay https/, /isn’t answering/, /Test settlement/];

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.doUnmock("@/lib/test-network-client"); });

describe("the home page and the test network", () => {
  it("offers test payments while the network runs, and through a short outage", async () => {
    for (const html of [await home(BEFORE), await home(BEFORE, "up"), await home(BEFORE, "down")]) {
      const said = text(html);
      for (const words of ["or with free test SOL", "already runs them on the test network", "Test network fees paid by PQ402", "Run live tx", "sdk pay https://pq402.com"]) expect(said).toContain(words);
      expect(said).not.toMatch(/has ended|Saved payment/);
    }
  });
  it.each([["says nothing yet", AFTER, undefined], ["says so on a page built before", BEFORE, "ended"]] as const)("promises nothing that needs the network when it is over and the server %s", async (_, builtAt, state) => {
    const html = await home(builtAt, state), said = text(html);
    for (const words of NEEDS_IT) expect(said).not.toMatch(words);
    expect(html).not.toMatch(/href="\/(inspector|sandbox|playground|wallet|directory)/);
    for (const words of ["which has ended", "Saved payment", facts.day, "Check the payment", "npx @pq402xyz/sdk dev", "Receipts signed with ML-DSA-65"]) expect(said).toContain(words);
    expect(said).not.toMatch(/edgenet|testnet|—/i);
  });
  it("brings the words back if the network was extended and still answers", async () => {
    const said = text(await home(AFTER, "up"));
    expect(said).toContain("Run live tx");
    expect(said).not.toMatch(/has ended|Saved payment/);
  });
  it("tells the server's first answer from none at all, also when it says up", async () => {
    vi.resetModules();
    const { ByNetwork, NetworkAtBuild } = await import("@/components/site/ByNetwork");
    const show = () => renderToStaticMarkup(createElement(NetworkAtBuild, { ended: true, children: createElement(ByNetwork, { up: "runs", ended: "over" }) }));
    expect(show()).toBe("over");
    vi.doMock("react", async (original) => ({ ...(await original<object>()), useSyncExternalStore: (_: unknown, read: () => unknown) => read() }));
    vi.resetModules();
    const live = await import("@/lib/test-network-client");
    expect(live.useTestNetwork()).toBe(live.NOT_ASKED);
    live.readTestNetwork({ testNetwork: "nonsense" });
    expect(live.useTestNetwork()).toBe(live.NOT_ASKED);
    live.readTestNetwork({ testNetwork: "up", modes: [] });
    expect(live.useTestNetwork()).not.toBe(live.NOT_ASKED);
    expect(live.useTestNetwork()).toEqual({ state: "up", mainnet: false });
    vi.doUnmock("react");
  });
});

describe("the saved payment in the product window", () => {
  const saved = { file: FILE, day: facts.day, settledAt: "2026-12-28T00:00:00Z", amount: facts.amount, transaction: facts.transaction, bytes: sdk.base64ToBytes(record.transaction.wire).length, checks: checkPayment(record, sdk).map(({ id, name }) => ({ id, name })) };
  const show = (run: Parameters<typeof SavedPayment>[0]["run"]) => text(renderToStaticMarkup(createElement(SavedPayment, { saved, run, check: () => {} })));

  it("is called saved and dated, and nothing counts as passed before the check has run", () => {
    for (const said of [show(null), show({ flip: false })]) {
      expect(said).toContain("Saved payment");
      expect(said).toContain(facts.day);
      expect(said).toContain("The network has ended");
      expect(said).not.toMatch(/passed|valid|settling|your payment/i);
    }
  });
  it("shows what the real check returns, for the real file and for a changed one", () => {
    const good = show({ flip: false, checks: checkPayment(record, sdk) });
    expect(good).toContain(`${saved.checks.length} of ${saved.checks.length} passed`);
    expect(good).toContain("Signatures valid");
    const bad = show({ flip: false, checks: checkPayment(changeOneByte(record, sdk), sdk) });
    expect(bad).toContain("This file doesn’t prove the payment");
    expect(bad).not.toMatch(/Signatures valid|Every check passed/);
  });
  it("says so when the file doesn't load, and offers another try", () => {
    const said = show({ flip: false, error: "The payment file didn’t load. Check your connection and try again." });
    expect(said).toContain("didn’t load");
    expect(said).toContain("Try again");
    expect(said).not.toMatch(/passed|Signatures valid/);
  });
  it("doesn't send older test payments to a lookup that can't work", () => {
    const item = { id: "ab".repeat(32), mode: "solana-edgenet-pq" as const, scheme: "", bytes: 7632, asset: "SOL" as const, link: "", settledAt: "2026-12-30T00:00:00Z" };
    const one = (ended: boolean) => renderToStaticMarkup(createElement(Settlement, { item, when: "1 d ago", ended, onReceipt: () => {} }));
    expect(one(false)).toContain("/inspector?tx=");
    expect(one(true)).not.toContain("/inspector");
    expect(one(true)).toContain("can’t be looked up any more");
  });
});
