import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BRIDGE_NOTICE, splitAmounts, type CheckoutOrder, type PublicCheckout } from "@pq402xyz/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EDGENET, EMPTY_FORM, formatAmount, formatDecimal, isAddress, MAINNET, MAINNET_NOTICE, parseAmount, parseDecimal, parsePercent, PRESETS, previewOf, readItemHash, safeUrl, settle, shareAmounts, toLinkInput, type BuilderForm,
} from "@/lib/pay-client";
import { CheckoutError, explain, getQuote, matchesShown, orderInput } from "@/lib/pay-client-flow";
import { curlSnippet, reactSnippet, scriptSnippet, sdkSnippet } from "@/lib/pay-client-snippets";
import { forget, readSaved, save, type SavedPayment } from "@/lib/pay-client-store";

// Addresses of programs, so they are nobody's wallet.
const seller = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const other = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const filled = (changes: Partial<BuilderForm> = {}): BuilderForm => settle({ ...EMPTY_FORM, merchantName: "Example Shop", title: "Pro Plan", payTo: seller, price: "29", ...changes });

describe("amounts", () => {
  it("reads decimals exactly, without floating-point numbers", () => {
    expect(parseAmount("29", "USDC")).toBe("29000000");
    expect(parseAmount("0.1", "USDC")).toBe("100000");
    expect(parseAmount("0.000000001", "SOL")).toBe("1");
    // 0.1 + 0.2, and a number that a double rounds.
    expect(parseAmount("0.300000001", "SOL")).toBe("300000001");
    expect(parseAmount("9007199254.740993", "USDC")).toBe("9007199254740993");
    expect(parseAmount(" 1.50 ", "SOL")).toBe("1500000000");
  });
  it.each(["", "0", "0.0", "-1", "+1", "1e3", "1,5", "1,000", ".5", "5.", "0x10", "1.0000000001", "NaN", "１", "1 0", "99999999999999999999"])("refuses %j", (text) => {
    expect(parseAmount(text, "SOL")).toBeNull();
  });
  it("refuses more decimals than USDC has", () => expect(parseAmount("0.0000001", "USDC")).toBeNull());
  it("reads percentages as basis points", () => {
    expect(parsePercent("90")).toBe(9000);
    expect(parsePercent("33.33")).toBe(3333);
    expect(parsePercent("0")).toBeNull();
    expect(parsePercent("100.01")).toBeNull();
    expect(parsePercent("1.005")).toBeNull();
  });
  it("shows what it read", () => {
    expect(formatAmount("29000000", "USDC", MAINNET)).toBe("29.00 USDC");
    expect(formatAmount("5000000", "SOL", EDGENET)).toBe("0.005 Test SOL");
    expect(formatAmount("500000000", "SOL", MAINNET)).toBe("0.5 SOL");
    expect(formatAmount("1234567891234567", "USDC", MAINNET)).toBe("1,234,567,891.234567 USDC");
    for (const units of ["1", "999999999", "1000000000", "123456789012345678"]) expect(String(parseDecimal(formatDecimal(units, 9).replaceAll(",", ""), 9))).toBe(units);
  });
  it("splits like the SDK", () => {
    for (const [total, bps] of [["100", [9000, 1000]], ["7", [3333, 3333, 3334]], ["50000001", [9000, 1000]], ["1000000007", [5001, 2500, 2499]]] as const) {
      const shares = bps.map((share, i) => ({ payTo: [seller, other, "So11111111111111111111111111111111111111112"][i]!, bps: share }));
      expect(shareAmounts(total, shares)).toEqual(splitAmounts(total, shares).map((share) => share.amount));
    }
    expect(shareAmounts("100", [{ payTo: seller, bps: 9000 }])).toBeNull();
  });
});

describe("the terms of a checkout", () => {
  afterEach(() => vi.unstubAllGlobals());
  // `requestQr` signs its authorization from the order, so nothing after this looks at the terms.
  it("refuses a payment flow or transfer method that the SDK doesn't know", async () => {
    const quote = (extra: object) => {
      const order = { checkoutId: "pl_abc", network: MAINNET, total: "5" };
      vi.stubGlobal("fetch", async () => Response.json({ x402Version: 2, resource: { url: "https://pq402.com/pay" }, accepts: [{ scheme: "exact", network: MAINNET, amount: "5", asset: "USDC", payTo: seller, extra: { order, ...extra } }] }, { status: 402 }));
      return getQuote("pl_abc", MAINNET, {});
    };
    expect((await quote({})).terms.amount).toBe("5");
    for (const extra of [{ paymentFlow: "escrow" }, { paymentFlow: 1 }, { assetTransferMethod: "permit2" }]) await expect(quote(extra)).rejects.toMatchObject({ code: "invalid_terms" });
  });
});

describe("presets", () => {
  it("have no wallet and no business name, and need nothing else", () => {
    expect(PRESETS.map((preset) => preset.label)).toEqual(["SaaS Pro Plan", "Agency Invoice #104", "AI Agent Credit Pack", "Marketplace 90/10 Split"]);
    for (const { form } of PRESETS) {
      expect(form.payTo).toBe("");
      expect(form.merchantName).toBe("");
      expect(form.splits.every((share) => share.payTo === "")).toBe(true);
      const { errors } = toLinkInput(form);
      expect(Object.keys(errors!).sort()).toEqual(["merchantName", "payTo", ...(form.splits.length ? ["splits.1.payTo"] : [])].sort());
    }
  });
  it("become the requests that their labels promise", () => {
    const [saas, invoice, credits, split] = PRESETS.map(({ form }) =>
      toLinkInput({ ...form, merchantName: "Example Shop", payTo: seller, splits: form.splits.map((share, i) => (i ? { ...share, payTo: other } : share)) }).input!);
    const total = (input: typeof saas) => String(input!.lineItems.reduce((sum, item) => sum + BigInt(item.unitAmount) * BigInt(item.quantity), 0n));
    expect([total(saas), saas!.asset, saas!.network]).toEqual(["29000000", "USDC", MAINNET]);
    expect([total(invoice), invoice!.asset, invoice!.invoiceNumber]).toEqual(["500000000", "SOL", "104"]);
    expect([total(credits), credits!.network, credits!.mode, credits!.creditLifetimeSeconds]).toEqual(["5000000", EDGENET, "agent-credits", 2_592_000]);
    expect(split!.splits).toEqual([{ payTo: seller, bps: 9000 }, { payTo: other, bps: 1000 }]);
  });
});

describe("the form", () => {
  it("can't hold a combination that the server refuses", () => {
    const credits = filled({ mode: "agent-credits", network: MAINNET, asset: "USDC", splits: [{ payTo: "", percent: "90" }, { payTo: other, percent: "10" }], promoCodes: [{ code: "SAVE", kind: "percent", value: "10" }], requireQavviCapsule: true });
    expect(credits).toMatchObject({ network: EDGENET, asset: "SOL", splits: [], promoCodes: [], requireQavviCapsule: false });
    expect(filled({ requireQavviCapsule: true }).requireQavviCapsule).toBe(true);
    expect(filled({ requireQavviCapsule: true, splits: [{ payTo: "", percent: "90" }, { payTo: other, percent: "10" }] }).requireQavviCapsule).toBe(true);
    expect(filled().requireQavviCapsule).toBe(false);
    expect(filled({ network: EDGENET, requireQavviCapsule: true })).toMatchObject({ asset: "SOL", requireQavviCapsule: false });
  });
  it("leaves out what is off", () => {
    expect(toLinkInput(filled()).input).toEqual({ mode: "product", merchantName: "Example Shop", title: "Pro Plan", network: MAINNET, asset: "USDC", payTo: seller, lineItems: [{ description: "Pro Plan", quantity: 1, unitAmount: "29000000" }] });
  });
  it.each<[string, Partial<BuilderForm>, string]>([
    ["shares that don't add up", { splits: [{ payTo: "", percent: "90" }, { payTo: other, percent: "5" }] }, "splits.0.percent"],
    ["the same wallet twice", { splits: [{ payTo: "", percent: "90" }, { payTo: seller, percent: "10" }] }, "splits.1.payTo"],
    ["a wallet that isn't one", { payTo: "0xabc" }, "payTo"],
    ["a promo code that makes it free", { promoCodes: [{ code: "FREE", kind: "amount", value: "29" }] }, "promoCodes.0.value"],
    ["a full percentage off", { promoCodes: [{ code: "FREE", kind: "percent", value: "100" }] }, "promoCodes.0.value"],
    ["a promo code in two spellings", { promoCodes: [{ code: "SAVE", kind: "percent", value: "5" }, { code: "save", kind: "percent", value: "6" }] }, "promoCodes.1.code"],
    ["a script as a redirect", { redirectUrl: "javascript:alert(1)" }, "redirectUrl"],
    ["a plain HTTP webhook", { webhookUrl: "http://example.com/hook" }, "webhookUrl"],
    ["text that turns around", { title: "Plan \u202Eevil" }, "title"],
    ["a quantity of zero", { mode: "invoice", invoiceNumber: "1", items: [{ description: "Work", quantity: "0", price: "1" }] }, "items.0.quantity"],
    ["a line without a price", { mode: "invoice", invoiceNumber: "1", items: [{ description: "Work", quantity: "1", price: "abc" }] }, "items.0.price"],
  ])("refuses %s", (_, changes, field) => expect(toLinkInput(filled(changes)).errors).toHaveProperty([field]));
  it.each([
    ["99999999999", "SOL", /too large/], ["99999999999", "USDC", /too large/], ["99999999999999999999999", "USDC", /too large/],
    [".5", "USDC", /decimal point, such as 0\.5/], ["0,5", "SOL", /decimal point, such as 0\.5/], ["1,000", "USDC", /decimal point/], ["abc", "USDC", /decimal point/],
    ["", "USDC", /above 0/], ["0", "USDC", /above 0/], ["-1", "USDC", /above 0/], ["0.0000001", "USDC", /up to 6 decimals/],
  ] as const)("says what to change about the price %j in %s", (price, asset, words) => {
    expect(toLinkInput(filled({ price, asset })).errors!.price).toMatch(words);
    expect(toLinkInput(filled({ mode: "invoice", invoiceNumber: "1", asset, items: [{ description: "Work", quantity: "1", price }] })).errors!["items.0.price"]).toMatch(words);
  });
  it("previews an unfinished form without inventing anything", () => {
    const preview = previewOf(EMPTY_FORM);
    expect(preview).toMatchObject({ merchantName: "", title: "", payTo: "", subtotal: "0", receiptId: null, url: "", endpoint: "" });
    expect(previewOf(filled({ mode: "invoice", items: [{ description: "A", quantity: "3", price: "0.1" }] })).subtotal).toBe("300000");
  });
});

describe("an item and a price from the homepage", () => {
  it("fill in the form", () => {
    expect(readItemHash("#title=Pro%20plan%20%26%20more&price=29.5")).toEqual({ title: "Pro plan & more", price: "29.5" });
    expect(readItemHash("#title=Pro%20plan&price=")).toEqual({ title: "Pro plan" });
    expect(readItemHash(`#title=${"a".repeat(80)}&price=0.000001`)).toEqual({ title: "a".repeat(80), price: "0.000001" });
  });
  it("are left out if they aren't valid", () => {
    for (const hash of ["", "#", "#drop-in", "#title=%20&price=0", `#title=${"a".repeat(81)}`, "#title=a%E2%80%AEb", "#title=a%0Ab"]) expect(readItemHash(hash), hash).toEqual({});
    for (const price of ["-1", "+1", "1e3", "0.0000001", ".5", "5.", "1,5", "NaN", "0x10", "%201", "1000000001"]) expect(readItemHash(`#price=${price}`), price).toEqual({});
  });
  it("are all that a link can fill in", () => {
    expect(readItemHash(`#payTo=${other}&merchantName=Shop&network=${EDGENET}&asset=SOL&webhookUrl=https://example.com&price=2&title=A`)).toEqual({ title: "A", price: "2" });
  });
});

describe("an unexpected error", () => {
  it("says that nothing was sent only before a payment is sent", () => {
    expect(explain(new Error("Failed."))).toBe("Failed. Nothing was sent.");
    for (const error of [new Error("Failed."), "odd", undefined]) {
      expect(explain(error, true)).toMatch(/couldn’t read the answer.*may have gone through/);
      expect(explain(error, true)).not.toMatch(/nothing was sent|haven’t paid/i);
    }
  });
  it("keeps the words of a known one", () => expect(explain(new CheckoutError("x", "Known."), true)).toBe("Known."));
});

it("addresses", () => {
  expect(isAddress(other)).toBe(true);
  expect(isAddress("1".repeat(32))).toBe(true);
  for (const bad of ["", "abc", `${other}1`, other.slice(4), "0".repeat(43), "z".repeat(44)]) expect(isAddress(bad), bad).toBe(false);
});
it("only links to public HTTPS addresses", () => {
  expect(safeUrl("https://example.com/thanks?x=1")?.host).toBe("example.com");
  for (const bad of [null, "", "javascript:alert(1)", "data:text/html,x", "http://example.com", "https://user:pw@example.com", "https://example.com:8443", "https://localhost/x", "//example.com"]) expect(safeUrl(bad), String(bad)).toBeNull();
});
it("says the exact words about Mainnet", () => expect(MAINNET_NOTICE).toBe(BRIDGE_NOTICE));

const order: CheckoutOrder = {
  v: 1, checkoutId: "pl_1111111111111111", mode: "product", merchantName: "Example Shop", title: "Pro Plan", invoiceNumber: null, lineItems: [{ description: "Pro Plan", quantity: 1, unitAmount: "100" }],
  subtotal: "100", discount: "0", total: "100", network: MAINNET, asset: "USDC", payTo: seller, splits: null, customerCommitment: null, creditSessionId: null,
};
describe("what is signed", () => {
  it("is only what the page showed", () => {
    const shown = { total: "100", payTo: seller, splits: null };
    expect(matchesShown(order, shown)).toBe(true);
    expect(matchesShown({ ...order, total: "101" }, shown)).toBe(false);
    expect(matchesShown({ ...order, payTo: other }, shown)).toBe(false);
    const shares = [{ payTo: seller, bps: 9000 }, { payTo: other, bps: 1000 }], splits = splitAmounts("100", shares);
    expect(matchesShown({ ...order, splits }, shown)).toBe(false);
    expect(matchesShown({ ...order, splits }, { ...shown, splits: shares })).toBe(true);
    expect(matchesShown(order, { ...shown, splits: shares })).toBe(false);
    expect(matchesShown({ ...order, splits: [splits[0]!, { ...splits[1]!, payTo: seller }] }, { ...shown, splits: shares })).toBe(false);
  });
  it("sends no empty details", () => {
    expect(orderInput(" ", { email: " ", reference: "" })).toEqual({});
    expect(orderInput("SAVE", { email: " a@example.com ", reference: "" })).toEqual({ promoCode: "SAVE", customer: { email: "a@example.com" } });
  });
});

describe("a reload in the middle of a payment", () => {
  const memory = () => { const kept = new Map<string, string>(); return { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key), kept }; };
  const sent = { v: 1, state: "sent", at: 1, order, credit: null, details: null, payment: { url: "https://pq402.com/api/v1/pay/x", payload: { a: 1 }, terms: { b: 2 }, payer: seller, transaction: "t", receiptKey: "k" } } as unknown as Extract<SavedPayment, { state: "sent" }>;
  it("gives back the identical payment, for this checkout only", () => {
    const store = memory();
    expect(save(order.checkoutId, sent, store)).toBe(true);
    expect(readSaved(order.checkoutId, store)).toEqual(sent);
    expect(readSaved("pl_2222222222222222", store)).toBeNull();
    store.setItem("pq402:pay:pl_2222222222222222", store.getItem(`pq402:pay:${order.checkoutId}`)!);
    expect(readSaved("pl_2222222222222222", store)).toBeNull();
    forget(order.checkoutId, store);
    expect(readSaved(order.checkoutId, store)).toBeNull();
  });
  it("ignores what it can't use", () => {
    for (const text of ["", "null", "{", "[]", '{"v":2}', JSON.stringify({ ...sent, payment: { url: "x" } }), JSON.stringify({ ...sent, state: "paid" })]) {
      const store = memory();
      store.setItem(`pq402:pay:${order.checkoutId}`, text);
      expect(readSaved(order.checkoutId, store), text).toBeNull();
    }
  });
  it("survives a browser that blocks storage", () => {
    const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
    expect(save(order.checkoutId, sent, blocked)).toBe(false);
    expect(readSaved(order.checkoutId, blocked)).toBeNull();
    expect(() => forget(order.checkoutId, blocked)).not.toThrow();
    expect(save(order.checkoutId, sent, null)).toBe(false);
  });
});

it("snippets name the link, and Mainnet ones a limit", () => {
  const link = { ...previewOf(filled({ email: "required" })), id: "pl_1111111111111111", url: "https://pq402.com/pay/pl_1111111111111111", endpoint: "https://pq402.com/api/v1/pay/pl_1111111111111111" } as PublicCheckout;
  expect(scriptSnippet(link)).toBe('<script src="https://pq402.com/embed.js" async></script>\n<button type="button" data-pq402-link="pl_1111111111111111">Pay</button>');
  expect(reactSnippet(link)).toContain('linkId="pl_1111111111111111"');
  expect(sdkSnippet(link)).toContain("maxUsdc: 29000000n");
  expect(sdkSnippet(link)).toContain("customer: {");
  expect(sdkSnippet({ ...link, network: EDGENET, customerFields: {} })).not.toContain("maxUsdc");
  expect(curlSnippet(link)).toBe("curl -i https://pq402.com/api/v1/pay/pl_1111111111111111");
});

it("the pages say nothing they mustn't, and load the SDK only on demand", () => {
  const files = ["components/pay/Builder.tsx", "components/pay/BuilderCreated.tsx", "components/pay/Checkout.tsx", "components/pay/CheckoutAgent.tsx", "components/pay/CheckoutDone.tsx", "components/pay/CheckoutQr.tsx", "lib/pay-client.ts", "lib/pay-client-flow.ts", "lib/pay-client-snippets.ts", "lib/pay-client-store.ts", "lib/qr.ts", "lib/wallet-standard.ts"];
  for (const file of files) {
    const source = readFileSync(resolve(import.meta.dirname, "../src", file), "utf8");
    expect(source, file).not.toMatch(/\u2014|dangerouslySetInnerHTML|partner|audited|unhackable/i);
    for (const line of source.split("\n")) if (/^import (?!type).*from '@pq402xyz\/sdk/.test(line)) throw new Error(`${file} loads the SDK at once: ${line}`);
  }
});
