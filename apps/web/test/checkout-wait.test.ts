import { NETWORK_MAINNET_BRIDGE, type PublicCheckout } from "@pq402xyz/sdk";
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Checkout } from "@/components/pay/Checkout";
import { submit } from "@/lib/pay-client-flow";
import { dropCode, keepCode, readCodes, readSaved, save, type SavedPayment } from "@/lib/pay-client-store";
import { hasLeft } from "@/lib/pay-client-window";
import { openPage, type Page } from "./mini-dom";

/** The real checkout, with its effects and its clock. Only PQ402's answers and the windows are made up. */
const id = "pl_1111111111111111", origin = "https://pq402.com", seller = "https://shop.example";
const view = {
  id, kind: "link", status: "active", mode: "product", network: NETWORK_MAINNET_BRIDGE, asset: "SOL", payTo: "11111111111111111111111111111111", subtotal: "5000000", merchantName: "Shop", title: "Widget",
  lineItems: [{ description: "Widget", quantity: 1, unitAmount: "5000000" }], customerFields: {}, splits: null, fulfillment: null, expiresAt: null, requireQavviCapsule: false, acceptsPromoCodes: false,
} as unknown as PublicCheckout;
const order = { checkoutId: id };
const sent = { v: 1, state: "sent", at: 1, order, credit: null, details: null, payment: { url: "u", payload: {}, terms: {}, payer: "p", transaction: "TRANSACTION", receiptKey: "k" } } as unknown as Extract<SavedPayment, { state: "sent" }>;
const code = { v: 1, state: "qr", at: 1, order, details: null, attemptId: "qa_1" } as unknown as Extract<SavedPayment, { state: "qr" }>;

const flow = vi.hoisted(() => ({ api: vi.fn(), submit: vi.fn(), requestQr: vi.fn(), getReceipt: vi.fn() }));
vi.mock("@/lib/pay-client-flow", async (original) => ({ ...(await original<object>()), ...flow }));
const { CheckoutError } = await vi.importActual<typeof import("@/lib/pay-client-flow")>("@/lib/pay-client-flow");
const offline = () => new CheckoutError("offline", "Couldn’t reach PQ402.");
const qr = { attemptId: "qa_1", url: "solana:https%3A%2F%2Fpq402.com%2Fapi%2Fv1%2Fpay%2Fqr%2Fqa_1", expiresAt: "2099-01-01T00:00:00Z" };

type Opened = { closed: boolean; location: { origin: string; href: string; pathname: string }; focus: ReturnType<typeof vi.fn>; close: () => void; postMessage: ReturnType<typeof vi.fn>; name?: string };
let opened: Opened[], kept: Map<string, string>, opener: object | null, page: Page | undefined, answer: () => unknown, status: string;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  opened = []; opener = null; kept = new Map(); page = undefined; status = "active"; answer = () => ({ state: "waiting" });
  flow.api.mockReset().mockImplementation(async (path: string) => { if (path.includes("/status")) return answer(); throw offline(); });
  flow.submit.mockReset().mockImplementation(() => new Promise(() => undefined));
  flow.requestQr.mockReset().mockResolvedValue({ saved: code, qr });
  vi.stubGlobal("fetch", () => new Promise(() => undefined));
});
afterEach(async () => { await page?.close(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const open = async (framed = true, parent?: object, change: object = {}) => {
  await page?.close();
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) };
  const window: Record<string, unknown> = {
    location: { origin, hash: "", hostname: "pq402.com" }, sessionStorage: storage, localStorage: storage, opener,
    // As in a browser: a window that is there is found by its name, and an address loads in it.
    open: (url: string, name: string) => {
      const there = opened.find((one) => one.name === name && !one.closed);
      const location = url ? { origin, href: `${origin}${url}`, pathname: url } : { origin: "null", href: "about:blank", pathname: "blank" };
      if (there) { if (url) Object.defineProperty(there, "location", { configurable: true, value: location }); return there; }
      const next: Opened = { closed: false, location, focus: vi.fn(), close() { next.closed = true; }, postMessage: vi.fn(), name };
      opened.push(next);
      return next;
    },
  };
  window.self = window; window.top = framed ? {} : window; window.parent = parent ?? window;
  page = await openPage(createElement(Checkout, { checkout: { ...view, status, ...change } as PublicCheckout, embed: parent !== undefined }), window, vi.stubGlobal);
  return page;
};
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const tells = (from: object, data: object, change: object = {}) => page!.send("message", { source: from, origin, data: { source: "pq402-window", id, ...data }, ...change });
const says = (from: object, payment: object | null) => tells(from, { sent: payment && JSON.stringify(payment) });
const showsCode = (from: object, change: object = {}) => tells(from, { qr: JSON.stringify(code) }, change);
const goElsewhere = (one: Opened) => { Object.defineProperty(one, "location", { configurable: true, get() { throw new Error("SecurityError"); } }); };
const NEW = /^Pay .* in a new window$/, QR = /^Show QR code/, AGENT = "Pay with an agent";
const offers = () => page!.controls().filter((name) => NEW.test(name) || QR.test(name) || name === AGENT || /Open the window again/.test(name));

it("a payment that the window handed over survives a reload of the frame", async () => {
  await open();
  await page!.click(NEW);
  await says(opened[0]!, sent);
  await open();
  expect(page!.text()).toContain("Don’t pay again yet");
  expect(offers()).toEqual([]);
});
it("and is forgotten once the window says that nothing was charged", async () => {
  await open();
  await page!.click(NEW);
  await says(opened[0]!, sent);
  await says(opened[0]!, null);
  expect(readSaved(id)).toBeNull();
  await open();
  expect(page!.text()).not.toContain("Don’t pay again yet");
});
it("the window’s refusal deletes no QR code, and the end of a code deletes no payment of the window", async () => {
  await open();
  await page!.click(QR);
  await page!.click(NEW);
  await says(opened[0]!, null);
  expect(readCodes(id)).toHaveLength(1);
  await says(opened[0]!, sent);
  answer = () => ({ state: "expired" });
  await pass(2_500);
  expect(readSaved(id)?.state).toBe("sent");
  expect(readCodes(id)).toEqual([]);
});

it("a paid QR code isn’t forgotten because its receipt can’t be found yet", async () => {
  await open(false);
  await page!.click(QR);
  const receiptId = "ab".repeat(32);
  answer = () => ({ state: "paid", receiptId });
  flow.getReceipt.mockRejectedValue(new CheckoutError("receipt_not_found", "There is no such receipt."));
  await pass(2_500);
  expect(page!.text()).toContain("Your payment arrived, so don’t pay again.");
  expect(readCodes(id)).toHaveLength(1);
  expect(offers()).toEqual([]);
});
it("a QR code that PQ402 doesn’t know any more proves nothing, so the buyer is asked", async () => {
  await open(false);
  await page!.click(QR);
  answer = () => { throw new CheckoutError("qr_not_found", ""); };
  await pass(2_500);
  for (let i = 0; i < 2; i += 1) {
    expect(page!.text()).toContain("PQ402 doesn’t know your last QR code any more, so this page can’t tell whether you paid with it. If you approved a payment on your phone, don’t pay again.");
    expect(offers()).toEqual([]);
    if (!i) await open(false);
  }
  await page!.click(/^I didn’t pay with it$/);
  expect(readCodes(id)).toEqual([]);
  expect(offers()).toHaveLength(2);
});

it("a window on another site is gone: its payment is taken over", async () => {
  await open();
  await page!.click(NEW);
  await says(opened[0]!, sent);
  goElsewhere(opened[0]!);
  await page!.click(/Open the window again/);
  expect(opened).toHaveLength(1);
  expect(submit).toHaveBeenCalledWith(id, sent);
  expect(page!.text()).toContain("Confirming the payment");
});
it("also without a click", async () => {
  await open();
  await page!.click(NEW);
  await says(opened[0]!, sent);
  goElsewhere(opened[0]!);
  await pass(3_000);
  expect(submit).toHaveBeenCalledWith(id, sent);
});
it("and if it sent nothing, a new one opens", async () => {
  await open();
  await page!.click(NEW);
  goElsewhere(opened[0]!);
  await page!.click(/Open the window again/);
  expect(opened).toHaveLength(2);
  expect(opened[0]!.focus).not.toHaveBeenCalled();
  // The buyer goes back to the checkout in the first window and pays there after all.
  await says(opened[0]!, sent);
  expect(readSaved(id)?.state).toBe("sent");
  // The other window can't take that back.
  await says(opened[1]!, null);
  expect(readSaved(id)?.state).toBe("sent");
});
it("a window that still shows the checkout, or loads it, is only brought to the front", async () => {
  await open();
  await page!.click(NEW);
  await page!.click(/Open the window again/);
  expect(opened).toHaveLength(1);
  expect(opened[0]!.focus).toHaveBeenCalledOnce();
  const at = (location: object, closed = false) => hasLeft({ closed, location } as Window, id, origin);
  expect(at({ origin: "null", href: "about:blank" })).toBe(false);
  const here = { origin, href: `${origin}/pay/${id}#x`, pathname: `/pay/${id}` };
  expect([at(here), at(here, true), at({ ...here, origin: seller })]).toEqual([false, true, true]);
  // Another page of this site, or another checkout.
  expect([at({ ...here, pathname: "/pay" }), at({ ...here, pathname: "/pay/pl_2222222222222222" })]).toEqual([true, true]);
});

it("nothing else can be paid while a window is open, and everything again once it is closed", async () => {
  await open();
  expect(offers()).toHaveLength(3);
  await page!.click(NEW);
  expect(offers()).toEqual(["Open the window again"]);
  opened[0]!.closed = true;
  await pass(3_000);
  expect(offers()).toHaveLength(3);
});
it("nothing else can be paid while a QR code may be paid, also if the agent’s code was open", async () => {
  await open(false);
  await page!.click(QR);
  await page!.click(/^Pay with an agent$/);
  answer = () => ({ state: "processing" });
  await pass(2_500);
  expect(page!.text()).toContain("Your payment is being confirmed. Don’t pay again.");
  expect(page!.controls()).not.toContain(AGENT);
  answer = () => ({ state: "failed" });
  await pass(2_500);
  expect(page!.controls()).toContain(AGENT);
});
it("a code from before a reload leaves nothing else to pay with", async () => {
  kept.set(`pq402:pay:${id}`, JSON.stringify(code));
  await open(false);
  expect(page!.text()).toContain("Checking whether your last QR code was paid.");
  expect(offers()).toEqual([]);
});

it("one failed look keeps the QR code, a second one in a row hides it, and an answer brings it back", async () => {
  await open(false);
  await page!.click(QR);
  const shown = () => page!.root.seen.some((one) => one.getAttribute("aria-label") === "QR code to pay with a phone wallet");
  expect(shown()).toBe(true);
  answer = () => { throw offline(); };
  await pass(2_500);
  expect(shown()).toBe(true);
  expect(page!.controls()).toContain(AGENT);
  await pass(2_500);
  expect(shown()).toBe(false);
  expect(page!.text()).toContain("If you approved the payment on your phone, don’t pay again. Your wallet shows it if you did.");
  expect(offers()).toEqual([]);
  answer = () => ({ state: "waiting" });
  await pass(2_500);
  expect(shown()).toBe(true);
  // Only failures in a row count.
  answer = () => { throw offline(); };
  await pass(2_500);
  expect(shown()).toBe(true);
});

it("the unknown state doesn’t claim that this page has the only copy", async () => {
  await open();
  save(id, sent);
  await open();
  expect(page!.text()).toContain("Keep this tab open until you see your receipt.");
  expect(page!.text()).not.toMatch(/only here/);
});

const DOUBT = "can’t tell whether you paid there. If you approved a payment, don’t pay again.";
it("a QR code that the window showed is watched once the window is closed, until it is certainly unpaid", async () => {
  await open();
  await page!.click(NEW);
  await showsCode(opened[0]!);
  // The window looks itself while it is open.
  await pass(3_000);
  expect(flow.api).not.toHaveBeenCalled();
  opened[0]!.closed = true;
  await pass(3_000);
  expect(page!.text()).toContain("Checking whether your last QR code was paid. If you approved a payment on your phone, don’t pay again.");
  expect(offers()).toEqual([]);
  // Also in a frame that is loaded again, and while PQ402 is silent.
  await open();
  answer = () => { throw offline(); };
  await pass(10_000);
  expect(page!.text()).toContain("don’t pay again");
  expect(offers()).toEqual([]);
  answer = () => ({ state: "expired" });
  await pass(2_500);
  expect(page!.text()).toContain("The QR code expired before it was paid.");
});
it("then everything can be paid again, also after a reload", async () => {
  await open();
  await page!.click(NEW);
  await showsCode(opened[0]!);
  opened[0]!.closed = true;
  answer = () => ({ state: "expired" });
  await pass(3_000);
  expect(offers()).toHaveLength(3);
  // Nothing brings the code back, not even what the window does next.
  answer = () => ({ state: "waiting" });
  await tells(opened[0]!, { open: true });
  await pass(3_000);
  expect(offers()).toHaveLength(3);
  await open();
  expect(offers()).toHaveLength(3);
});
it("a phone’s payment with the window’s code ends in its receipt", async () => {
  await open();
  await page!.click(NEW);
  await showsCode(opened[0]!);
  opened[0]!.closed = true;
  answer = () => ({ state: "paid", receiptId: "ab".repeat(32) });
  flow.getReceipt.mockRejectedValue(offline());
  await pass(3_000);
  expect(flow.getReceipt).toHaveBeenCalledWith("ab".repeat(32), expect.objectContaining({ attemptId: "qa_1" }));
  expect(page!.text()).toContain("Your payment arrived, so don’t pay again.");
  expect(offers()).toEqual([]);
});
it("a code is taken only from the window that was opened, on this site and for this checkout", async () => {
  await open();
  await page!.click(NEW);
  await showsCode({});
  await showsCode(opened[0]!, { origin: seller });
  await tells(opened[0]!, { id: "pl_2222222222222222", qr: JSON.stringify(code) });
  await tells(opened[0]!, { qr: JSON.stringify({ ...code, order: { checkoutId: "pl_2222222222222222" } }) });
  opened[0]!.closed = true;
  await pass(3_000);
  expect(offers()).toHaveLength(3);
});

it("a frame that is loaded again finds its window, and learns what it pays after that", async () => {
  await open();
  await page!.click(NEW);
  await open();
  expect(page!.text()).toContain(DOUBT);
  expect(offers()).toEqual([]);
  // It isn't known here yet, so its messages count for nothing.
  await says(opened[0]!, sent);
  expect(readSaved(id)).toBeNull();
  await page!.click(/^Go back to that window$/);
  expect(opened).toHaveLength(1);
  expect(opened[0]!.focus).toHaveBeenCalled();
  expect(opened[0]!.postMessage).toHaveBeenCalledWith({ source: "pq402-frame", id, ask: true }, origin);
  await tells(opened[0]!, { open: true });
  expect(offers()).toEqual(["Open the window again"]);
  await says(opened[0]!, sent);
  opened[0]!.closed = true;
  await pass(3_000);
  expect(submit).toHaveBeenCalledWith(id, sent);
});
it("a window that is found and closed unpaid leaves nobody stuck, but one that never answered does leave the question", async () => {
  await open();
  await page!.click(NEW);
  await open();
  await page!.click(/^Go back to that window$/);
  opened[0]!.closed = true;
  await pass(3_000);
  expect(page!.text()).toContain(DOUBT);
  await page!.click(/^I didn’t pay there$/);
  await page!.click(NEW);
  await open();
  await page!.click(/^Go back to that window$/);
  await tells(opened[1]!, { open: true });
  opened[1]!.closed = true;
  await pass(3_000);
  expect(offers()).toHaveLength(3);
});
it("a window that is gone after a reload opens no new one, and the buyer can say that nothing was paid", async () => {
  await open();
  await page!.click(NEW);
  opened[0]!.closed = true;
  await open();
  await page!.click(/^Go back to that window$/);
  expect(opened.every((one) => one.closed)).toBe(true);
  expect(page!.text()).toContain(`That window is closed or doesn’t show this checkout any more, so this page ${DOUBT}`);
  expect(offers()).toEqual([]);
  await page!.click(/^I didn’t pay there$/);
  expect(offers()).toHaveLength(3);
  await open();
  expect(offers()).toHaveLength(3);
});
describe("a link that was paused after a payment that may have landed", () => {
  const PAUSED = "The seller has paused payments. If you already paid, don’t pay again: your payment still counts.";
  /** What the buyer has to see first is above the pause, and nothing on the page says that nothing was paid. */
  const above = (notice: string) => {
    const text = page!.text();
    expect(text.indexOf(notice)).toBeGreaterThan(-1);
    expect(text.indexOf(PAUSED)).toBeGreaterThan(text.indexOf(notice));
    expect(text).not.toMatch(/nothing was (charged|paid)/i);
    expect(offers()).toEqual([]);
  };
  it("says so without any doubt too", async () => {
    status = "paused";
    await open(false);
    expect(page!.text()).toContain(PAUSED);
    expect(page!.text()).not.toMatch(/nothing was (charged|paid)/i);
  });
  it("still asks about the window that was open, and finds it", async () => {
    await open();
    await page!.click(NEW);
    status = "paused";
    await open();
    above(DOUBT);
    await page!.click(/^Go back to that window$/);
    await tells(opened[0]!, { open: true });
    expect(page!.text()).toContain("Finish the payment in the other window.");
    await says(opened[0]!, sent);
    opened[0]!.closed = true;
    await pass(3_000);
    expect(submit).toHaveBeenCalledWith(id, sent);
  });
  it("lets the buyer say that nothing was paid there", async () => {
    await open();
    await page!.click(NEW);
    status = "paused";
    await open();
    await page!.click(/^I didn’t pay there$/);
    expect(page!.text()).not.toContain(DOUBT);
    expect(page!.text()).toContain(PAUSED);
  });
  it("keeps looking for a QR code that the buyer says they didn’t pay with", async () => {
    kept.set(`pq402:pay:${id}`, JSON.stringify(code));
    status = "paused";
    await open(false);
    expect(page!.text()).toContain("Checking whether your last QR code was paid.");
    await pass(2_500);
    await page!.click(/^I didn’t pay with it$/);
    above("You said you didn’t pay with your last QR code. It can still be paid until it expires.");
    answer = () => ({ state: "paid", receiptId: "ab".repeat(32) });
    flow.getReceipt.mockRejectedValue(offline());
    await pass(2_500);
    expect(flow.getReceipt).toHaveBeenCalledWith("ab".repeat(32), expect.objectContaining({ attemptId: "qa_1" }));
    expect(page!.text()).toContain("Your payment arrived, so don’t pay again.");
    expect(page!.text()).not.toContain(PAUSED);
  });
});
describe("a session that can’t be paid for a while keeps the window it opened", () => {
  const session = "cs_1111111111111111", payment = { ...sent, order: { checkoutId: session } };
  const openSession = (change: object = {}) => open(true, undefined, { id: session, kind: "session", ...change });
  const reports = (data: object) => tells(opened[0]!, { id: session, ...data });
  beforeEach(() => { status = "open"; flow.api.mockImplementation(async () => ({ session: { ...view, id: session, kind: "session", status, receiptId: null } })); });
  /** The window is the only way to pay, and what it reports counts. */
  const followed = async () => {
    expect(page!.text()).toContain("Finish the payment in the other window.");
    expect(page!.text()).not.toContain(DOUBT);
    expect(offers()).toEqual(["Open the window again"]);
    await reports({ sent: JSON.stringify(payment) });
    expect(readSaved(session)).toEqual(payment);
    opened[0]!.closed = true;
    await pass(3_000);
    expect(submit).toHaveBeenCalledWith(session, payment);
  };
  it("when a reloaded frame found it while a payment was processing, and the session is open again", async () => {
    await openSession();
    await page!.click(NEW);
    status = "processing";
    await openSession();
    expect(page!.text()).toContain(DOUBT);
    await page!.click(/^Go back to that window$/);
    await reports({ open: true });
    expect(page!.text()).toContain("A payment is being confirmed");
    status = "open";
    await pass(4_500);
    expect(page!.text()).not.toContain("A payment is being confirmed");
    await page!.click(/^Open the window again$/);
    expect(opened).toHaveLength(1);
    await followed();
  });
  it("when it comes back from another page after the session has expired", async () => {
    await openSession({ expiresAt: new Date(Date.now() + 60_000).toISOString() });
    await page!.click(NEW);
    const { location } = opened[0]!;
    goElsewhere(opened[0]!);
    await pass(3_000);
    expect(offers()).toHaveLength(3);
    await pass(60_000);
    expect(page!.text()).toContain("This checkout has expired");
    expect(offers()).toEqual([]);
    Object.defineProperty(opened[0]!, "location", { configurable: true, value: location });
    await reports({ open: true });
    await followed();
  });
});
it("a window that shows another site after a reload can’t be asked, so the buyer is", async () => {
  await open();
  await page!.click(NEW);
  await open();
  goElsewhere(opened[0]!);
  await page!.click(/^Go back to that window$/);
  expect(opened).toHaveLength(1);
  expect(page!.text()).toContain("That window is closed or doesn’t show this checkout any more");
  expect(offers()).toEqual([]);
});
it("what is kept about a window has to look like it", async () => {
  for (const text of ["{", "null", JSON.stringify({ name: "shop", open: true, qr: code }), JSON.stringify({ open: true })]) {
    kept.set(`pq402:window:${id}`, text);
    await open();
    expect(offers()).toHaveLength(3);
  }
});

it("the window tells its frame about a QR code, and everything again to a frame that asks", async () => {
  const frame = (at = origin) => ({ location: { origin: at }, self: 1, top: 2, closed: false, postMessage: vi.fn() });
  const first = frame(), second = frame();
  opener = first;
  await open(false);
  await page!.click(QR);
  const qrMessage = [{ source: "pq402-window", id, qr: JSON.stringify(code) }, origin];
  expect(first.postMessage.mock.calls).toEqual([[{ source: "pq402-window", id, open: true }, origin], qrMessage]);
  const ask = (from: object, change: object = {}, data: object = {}) => page!.send("message", { source: from, origin, data: { source: "pq402-frame", id, ask: true, ...data }, ...change });
  const top = { ...frame(), self: 1, top: 1 }, foreign = frame(seller);
  await ask(top); await ask(foreign); await ask(second, { origin: seller }); await ask(second, {}, { id: "pl_2222222222222222" });
  for (const one of [top, foreign, second]) expect(one.postMessage).not.toHaveBeenCalled();
  first.closed = true;
  await ask(second);
  expect(second.postMessage.mock.calls).toEqual([[{ source: "pq402-window", id, open: true }, origin], qrMessage]);
});

const DECLINED = () => new CheckoutError("transaction_refused", "Refused by the network.");
/** A wallet payment, as far as the page knows after a reload. */
const resend = async () => { await page!.click(/^Check payment$/); };
it("a refused payment doesn’t make the page forget its QR code", async () => {
  await open(false);
  await page!.click(QR);
  save(id, sent);
  expect([readSaved(id)?.state, readCodes(id)]).toEqual(["sent", [code]]);
  await open(false);
  // The payment that may have gone through comes first.
  expect(page!.text()).toContain("Don’t pay again yet");
  flow.submit.mockRejectedValue(DECLINED());
  answer = () => { throw offline(); };
  await resend();
  expect(readSaved(id)).toBeNull();
  expect(page!.text()).toContain("Checking whether your last QR code was paid.");
  expect(offers()).toEqual([]);
  answer = () => ({ state: "processing" });
  await pass(2_500);
  expect(page!.text()).toContain("Your payment is being confirmed. Don’t pay again.");
});
it("a code that is still shown is looked at first after a refused payment, and then everything is offered next to it", async () => {
  await open();
  await page!.click(QR);
  await page!.click(NEW);
  await says(opened[0]!, sent);
  opened[0]!.closed = true;
  let reply = (_: unknown) => {};
  answer = () => new Promise((done) => { reply = done; });
  flow.submit.mockRejectedValue(DECLINED());
  await pass(3_000);
  expect(page!.text()).toContain("Refused by the network.");
  expect(offers()).toEqual([]);
  await act(async () => { reply({ state: "waiting" }); });
  expect(page!.root.seen.some((one) => one.getAttribute("aria-label") === "QR code to pay with a phone wallet")).toBe(true);
  expect(offers().some((name) => NEW.test(name))).toBe(true);
});
it("a QR code that arrives after the page went on is neither kept nor shown", async () => {
  await open();
  await page!.click(NEW);
  await page!.close();
  let arrive = (_: unknown) => {};
  flow.requestQr.mockImplementation(() => new Promise((done) => { arrive = done; }));
  await open(false);
  await page!.click(QR);
  await page!.close();
  save(id, sent);
  await act(async () => { arrive({ saved: code, qr }); });
  expect([readSaved(id)?.state, readCodes(id)]).toEqual(["sent", []]);
});
it("a code in the old place is still found, and moves when the place is needed", () => {
  vi.stubGlobal("window", { sessionStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) } });
  const old = () => { kept.clear(); kept.set(`pq402:pay:${id}`, JSON.stringify(code)); }, second = { ...code, attemptId: "qa_2" };
  old();
  expect(readCodes(id)).toEqual([code]);
  save(id, sent);
  expect([readSaved(id), readCodes(id)]).toEqual([sent, [code]]);
  old();
  keepCode(id, second);
  dropCode(id, "qa_1");
  expect([readSaved(id), readCodes(id)]).toEqual([null, [second]]);
  dropCode(id, "qa_2");
  expect([...kept]).toEqual([]);
  for (const text of ["{", "5", "null", "[5, null, {}]", JSON.stringify([sent]), JSON.stringify([{ ...code, order: { checkoutId: "pl_2222222222222222" } }])]) { kept.set(`pq402:qr:${id}`, text); expect(readCodes(id), text).toEqual([]); }
});

const WAY_OUT = /^I didn’t pay with it$/, WARNING = "It can still be paid until it expires. If you did approve a payment on your phone, don’t pay again.";
it("what was kept or sent can’t say that a code is unpaid", async () => {
  const claims = { ...code, clear: true, waived: true, qr };
  answer = () => { throw offline(); };
  kept.set(`pq402:qr:${id}`, JSON.stringify([claims]));
  await open(false);
  expect(offers()).toEqual([]);
  kept.clear();
  await open();
  await page!.click(NEW);
  await tells(opened[0]!, { qr: JSON.stringify(claims) });
  opened[0]!.closed = true;
  await pass(3_000);
  expect(offers()).toEqual([]);
});
it("a buyer who didn’t pay with a code can go on, with a warning, and the code is still watched", async () => {
  await open();
  await page!.click(NEW);
  await showsCode(opened[0]!);
  opened[0]!.closed = true;
  answer = () => { throw offline(); };
  await pass(3_000);
  // Not before PQ402 has said that it isn’t paid yet.
  expect(page!.controls().some((name) => WAY_OUT.test(name))).toBe(false);
  answer = () => ({ state: "waiting" });
  await pass(2_500);
  expect(offers()).toEqual([]);
  await page!.click(WAY_OUT);
  expect(page!.text()).toContain(WARNING);
  expect(offers()).toHaveLength(3);
  await page!.click(/^Pay with an agent$/);
  expect(page!.text()).toContain(WARNING);
  // It was paid after all.
  answer = () => ({ state: "processing" });
  await pass(2_500);
  expect(page!.text()).toContain("Your payment is being confirmed. Don’t pay again.");
  expect(offers()).toEqual([]);
});
it("and is asked again when nobody can tell any more: after silence, a reload or another attempt", async () => {
  kept.set(`pq402:qr:${id}`, JSON.stringify([code]));
  await open(false);
  await page!.click(WAY_OUT);
  expect(offers()).toHaveLength(2);
  answer = () => { throw offline(); };
  await pass(5_000);
  expect(offers()).toEqual([]);
  answer = () => ({ state: "waiting" });
  await pass(2_500);
  expect(page!.text()).toContain(WARNING);
  expect(offers()).toHaveLength(2);
  // A second code takes nothing away from the first.
  const second = { ...code, attemptId: "qa_2" };
  flow.requestQr.mockResolvedValue({ saved: second, qr: { ...qr, attemptId: "qa_2" } });
  await page!.click(QR);
  expect(readCodes(id)).toEqual([code, second]);
  expect(page!.text()).toContain(WARNING);
  await open(false);
  expect(page!.text()).not.toContain(WARNING);
  expect(offers()).toEqual([]);
});
it("a waived code that expires leaves without a word", async () => {
  kept.set(`pq402:qr:${id}`, JSON.stringify([code]));
  await open(false);
  await page!.click(WAY_OUT);
  answer = () => ({ state: "expired" });
  await pass(2_500);
  expect(page!.text()).not.toMatch(/QR code expired|last QR code/);
  expect(readCodes(id)).toEqual([]);
});
it("a code whose receipt the page has shown already isn’t a new payment", async () => {
  const receiptId = "ab".repeat(32);
  kept.set(`pq402:pay:${id}`, JSON.stringify({ v: 1, state: "paid", at: 1, redirectUrl: null, credit: null, details: null, receipt: { id: receiptId, order: { ...order, network: NETWORK_MAINNET_BRIDGE, asset: "SOL", total: "5", merchantName: "Shop" }, receipt: { hash: receiptId, fields: {} } } }));
  kept.set(`pq402:qr:${id}`, JSON.stringify([code]));
  await open(false);
  answer = () => ({ state: "paid", receiptId });
  await page!.click(/^Make another payment$/);
  await pass(0);
  expect(flow.getReceipt).not.toHaveBeenCalled();
  expect(offers()).toHaveLength(2);
});

it("after a wallet payment that didn’t happen, a shown code is looked at before anything is offered", async () => {
  await open(false);
  const decline = async () => { throw new Error("Declined"); };
  const wallet = { version: "1.0.0", name: "Test", icon: "", chains: ["solana:mainnet"], accounts: [], features: { "standard:connect": { connect: decline }, "solana:signTransaction": { signTransaction: decline } } };
  await page!.send("wallet-standard:register-wallet", { detail: (api: { register: (one: object) => void }) => api.register(wallet) });
  await page!.click(QR);
  let reply = (_: unknown) => {};
  answer = () => new Promise((done) => { reply = done; });
  await page!.click(/^Pay with Test$/);
  expect(page!.root.seen.some((one) => one.getAttribute("role") === "alert")).toBe(true);
  expect(offers()).toEqual([]);
  await act(async () => { reply({ state: "waiting" }); });
  expect(offers()).toEqual([AGENT]);
});

describe("in a seller's dialog, which stays open while a payment is confirmed", () => {
  /** What the page around the checkout is told, last. The dialog of embed.js and of the React button closes without a question unless it is true. */
  let told: { type: string; busy?: boolean }[];
  const busy = () => told.filter(({ type }) => type === "busy").at(-1)?.busy;
  const embed = async () => {
    told = [];
    const parent = { postMessage: (message: (typeof told)[number], to: string) => { if (message.type !== "ready") expect(to).toBe(seller); told.push(message); } };
    await open(true, parent);
    await page!.send("message", { source: parent, origin: seller, data: { source: "pq402-embed", version: 1, type: "hello", id } });
  };

  it.each([["after it was closed", (one: Opened) => one.close()], ["after it went to another site", goElsewhere]])("also when the frame takes the payment over from its window %s", async (_, leave) => {
    await embed();
    expect(busy()).not.toBe(true);
    await page!.click(NEW);
    expect(busy()).toBe(true);
    await says(opened[0]!, sent);
    leave(opened[0]!);
    await pass(5_000);
    expect(flow.submit).toHaveBeenCalledTimes(1);
    expect(page!.text()).toContain("Confirming the payment");
    expect(busy()).toBe(true);
  });
  it("also once the page has stopped asking, and until the payment was certainly refused", async () => {
    await embed();
    await page!.click(NEW);
    await says(opened[0]!, sent);
    flow.submit.mockRejectedValue(new CheckoutError("invalid_answer", "PQ402 couldn’t read the answer.", "unknown"));
    opened[0]!.close();
    await pass(5_000);
    expect(page!.text()).toContain("Don’t pay again yet");
    expect(busy()).toBe(true);
    flow.submit.mockRejectedValue(new CheckoutError("payment_expired", "Nothing was paid.", false));
    await page!.click(/^Check payment$/);
    expect(page!.text()).not.toContain("Don’t pay again yet");
    expect(busy()).toBe(false);
  });
  it("but not when the window was closed before anything was signed", async () => {
    await embed();
    await page!.click(NEW);
    opened[0]!.close();
    await pass(5_000);
    expect(flow.submit).not.toHaveBeenCalled();
    expect(busy()).toBe(false);
  });
});
