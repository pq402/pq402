import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as sdk from "@pq402xyz/sdk";
import { expect, it } from "vitest";
import { AgentChatView, answerFirst } from "@/components/tools/AgentChat";
import { money } from "@/components/tools/AgentChatPayments";
import { QuantumProof, readBytes, shades, verdict } from "@/components/tools/QuantumProof";
import { CHAT_LIMITS, type ChatState, type Entry, type Payment, type Signed } from "@/lib/agent-chat-rules";
import { SAMPLE_RECEIPT as sampleReceipt } from "@/lib/sample-receipt";

const idle = () => Promise.resolve();
const engine = { setBudget() {}, send: () => Promise.resolve(true), getAnswer: idle, run: idle, tryFree: () => Promise.resolve(true), reset() {}, setNetwork() {}, setWallet() {}, setAsset() {}, setLimit() {}, resume: idle };
const base: ChatState = { chat: false, usedUp: false, unanswered: false, budget: { cap: 10_000_000, maxPerRequest: 5_000_000 }, session: null, certificate: null, agentAddress: null, entries: [], busy: null, messagesLeft: CHAT_LIMITS.messages, network: "test", mainnet: false, wallet: null, assets: ["SOL"], asset: "SOL", limit: 200_000 };
/** Without the spans that keep an algorithm's name on one line. */
const show = (state: Partial<ChatState>, compact = false) => renderToStaticMarkup(createElement(AgentChatView, { state: { ...base, ...state }, engine, compact })).replace(/<span[^>]*>(ML-DSA-\d\d)<\/span>/g, "$1");
const paid = (payment: Partial<Payment>): Entry => ({ id: "p", kind: "payment", payment: { call: { id: "c", name: "check_wallet", input: {} }, lamports: 2_000_000, state: "price", ...payment } });
const bought = { transaction: sampleReceipt.fields.transaction, data: {}, receipt: sampleReceipt, receiptValid: true };

it("without a model there are tasks and an address, and nothing that looks like a chat with an AI", () => {
  for (const chat of [false, null]) {
    const html = show({ chat });
    expect(html).toContain("Pick a task");
    expect(html).toContain("Audit any Solana wallet");
    expect(html).not.toMatch(/<textarea|Talk to|Claude|API key|coming soon/i);
  }
});

it("with a model it says who reads the messages", () => {
  const html = show({ chat: true });
  expect(html).toContain("<textarea");
  expect(html).toContain("processed by Anthropic’s Claude");
  expect(html).toContain("8 messages left");
});

it("a preset’s answer is never shown as the model’s", () => {
  expect(show({ entries: [{ id: "a", kind: "agent", by: "preset", text: "x" }] })).toContain("Preset task, no AI");
  expect(show({ entries: [{ id: "a", kind: "agent", by: "model", text: "x" }] })).not.toContain("Preset task");
});

it("the budget is locked while the agent works, and nothing is called signed before it is", () => {
  expect(show({})).toContain('type="radio"');
  const busy = show({ busy: "signing" });
  expect(busy).not.toContain('type="radio"');
  expect(busy).not.toContain("Signed budget");
  expect(busy).toContain("Start over");
});

it("each state of a payment shows only what is known", () => {
  const settled = show({ entries: [paid({ state: "settled", bought, ms: 1 })] });
  expect(settled).toContain("Paid</small>");
  expect(settled).toContain("/verify#receipt=");
  expect(settled).toContain(`/verify?tx=${bought.transaction}`);

  const refused = show({ entries: [paid({ state: "refused", reason: "Above the limit.", ms: 1 })] });
  expect(refused).toContain("Refused by the signed budget");
  expect(refused).toContain("Above the limit.");
  expect(refused).not.toContain("Settled on");

  const sent = { transaction: bought.transaction, reason: "Why." };
  expect(show({ entries: [paid({ ...sent, state: "unknown" })] })).toContain(`/verify?tx=${bought.transaction}`);
  for (const state of ["refused", "failed"] as const) expect(show({ entries: [paid({ ...sent, state })] })).not.toContain(bought.transaction);

  // Turned down in the browser, stopped, or never confirmed: no steps are claimed.
  for (const state of ["refused", "failed", "unknown"] as const) {
    const html = show({ entries: [paid({ state, reason: "Why." })] });
    expect(html).toContain("Why.");
    expect(html).not.toMatch(/signed budget<|Settled on|Nothing was paid|price received|Post-quantum/);
  }
});

it("a receipt that doesn’t verify is said to be so", () => {
  const html = show({ entries: [paid({ state: "settled", bought: { ...bought, receiptValid: false }, reason: "Don’t rely on it.", ms: 1 })] });
  expect(html).toContain("Not valid for this payment");
  expect(html).toContain("Don’t rely on it.");
  expect(html).not.toContain("ML-DSA-65 signature valid");
});

/** Real signatures from the SDK, made for this file. */
function sign(step: Signed["step"], signMs: number | null): Signed {
  const seed = sdk.randomWalletSeed(), message = sdk.utf8ToBytes(`test ${step}`), small = step === "payment";
  const keys = small ? sdk.deriveMlDsa44Keypair(seed) : sdk.deriveMlDsa65Keypair(seed);
  const signature = (small ? sdk.signMlDsa44 : sdk.signMlDsa65)(message, keys.secretKey);
  return { step, scheme: small ? "ML-DSA-44" : "ML-DSA-65", message: sdk.bytesToBase64(message), publicKey: sdk.bytesToBase64(keys.publicKey), signature: sdk.bytesToBase64(signature), signMs };
}
const signed = [sign("receipt", null), sign("budget", 12.4), sign("payment", 3.21)];
const proof = (some: Signed[]) => renderToStaticMarkup(createElement(QuantumProof, { signed: some }));

it("signatures are in order, with sizes counted from their bytes", () => {
  const html = proof(signed);
  expect(html.indexOf("signed by you")).toBeLessThan(html.indexOf("signed by the agent"));
  expect(html.indexOf("signed by the agent")).toBeLessThan(html.indexOf("signed by PQ402"));
  expect(html).toContain("ML-DSA-65, 3,309 bytes, signed in 12 ms");
  expect(html).toContain("ML-DSA-44, 2,420 bytes, signed in 3.2 ms");
  expect(html.match(/signed in/g)).toHaveLength(2);
  for (const { signature } of signed) expect(html).toContain(sdk.bytesToHex(sdk.base64ToBytes(signature)).slice(0, 16));
  const short = { ...signed[1]!, signature: sdk.bytesToBase64(new Uint8Array(10)) };
  expect(proof([short])).toContain("ML-DSA-65, 10 bytes");
});

it("only signatures that exist are shown, and no result before a check", () => {
  const html = proof([signed[1]!]);
  expect(html).toContain("signed by you");
  expect(html).not.toMatch(/signed by the agent|signed by PQ402|Valid|valid|Checked/);
  expect(proof([])).toBe("");
  expect(proof([{ ...signed[1]!, signature: "%%" }])).toContain("ML-DSA-65");
});

it("each result says what the check returned, a wrong or missing answer included", () => {
  expect(verdict("budget", { flip: false, valid: true, ms: 4.26 })).toBe("Valid. Checked in this tab in 4.3 ms.");
  expect(verdict("budget", { flip: false, valid: false, ms: 4 })).toContain("Not valid for this budget");
  expect(verdict("payment", { flip: true, valid: false, ms: 4 })).toContain("Not valid. One byte of the payment was changed");
  expect(verdict("payment", { flip: true, valid: true, ms: 4 })).toContain("Still valid");
  expect(verdict("receipt", { flip: false, error: "No key" })).toBe("The signature couldn’t be checked: No key. Try again.");
});

it("a drawing has one color per byte, is stable, and differs between signatures", () => {
  const [one, two] = [signed[0]!, signed[1]!].map(({ signature }) => shades(readBytes(signature)!));
  expect(one).toHaveLength(3309);
  expect(shades(readBytes(signed[0]!.signature)!)).toEqual(one);
  expect(one!.filter((shade, i) => shade !== two![i]).length).toBeGreaterThan(1000);
  expect(new Set(one)).toEqual(new Set([0, 1, 2, 3, 4, 5]));
});

it("the newest payment is open and older ones are closed, with the links above the signatures", () => {
  const pay = (id: string): Entry => ({ ...paid({ state: "settled", bought, ms: 1, signed }), id });
  const html = show({ entries: [pay("old"), pay("new")] });
  const rail = html.slice(html.indexOf("Payments, newest first"));
  expect(rail.match(/<details[^>]*>/g)).toEqual(['<details open="">', "<details>"]);
  expect(rail.indexOf("/verify#receipt=")).toBeLessThan(rail.indexOf("Post-quantum from budget to receipt"));
  expect(show({})).toContain("three post-quantum signatures here");
});

it("a Mainnet payment shows its live step, its own asset, and never calls the transfer post-quantum", () => {
  const live = (stage: Payment["stage"], more: Partial<Payment> = {}) => show({ entries: [paid({ network: "mainnet", asset: "USDC", amount: 20_000, state: "paying", stage, ...more })] });
  const words = {
    price: "HTTP 402, asking for the price", authorizing: "Signing your post-quantum authorization, ML-DSA-65", approving: "Approve in your wallet. Solana settles this transfer with Ed25519.",
    settling: "Waiting for Mainnet to finalize, typically 10 to 30 seconds", receipt: "Checking the post-quantum receipt, ML-DSA-65",
  } as const;
  for (const [stage, text] of Object.entries(words)) {
    const html = live(stage as Payment["stage"]);
    const working = html.match(/<li data-mark="working">.*?<\/li>/)?.[0];
    expect(working).toContain(text);
    expect(html).toContain("0.02 USDC");
    expect(html).not.toMatch(/0\.002 test SOL|post-quantum (payment|transfer|wallet)/i);
  }
  const transaction = "5".repeat(88);
  const done = live(undefined, { state: "settled", bought: { ...bought, transaction }, signed: [signed[2]!, signed[0]!] });
  expect(done).toContain(`https://explorer.solana.com/tx/${transaction}`);
  expect(done).toContain("Authorization</b>, signed in this tab");
  expect(done).not.toMatch(/signed by you|from budget to receipt|post-quantum (payment|transfer|wallet)/i);
  for (const state of ["refused", "failed", "unknown"] as const) expect(live("settling", { state, reason: "Why." })).not.toMatch(/Finalized|Approved in|price received/);
});

it("amounts are exact", () => {
  expect([money(20_000, "USDC"), money(100_000, "USDC"), money(200_000, "SOL"), money(1_000_000_000, "SOL"), money(1, "SOL")]).toEqual(["0.02 USDC", "0.10 USDC", "0.0002 SOL", "1.00 SOL", "0.000000001 SOL"]);
});

it("on Mainnet the wallet comes first and the test budget is gone, and prices are in the chosen asset", () => {
  const html = show({ network: "mainnet", mainnet: true, assets: ["SOL", "USDC"], asset: "USDC", limit: 50_000 });
  expect(html).toContain("Connect wallet");
  expect(html).toContain("two post-quantum signatures here");
  expect(html).toContain("<b>0.02 USDC</b>");
  expect(html).toContain("0.05 USDC per payment, 0.25 USDC in total");
  expect(html).not.toMatch(/Total budget|See a payment refused|test network/);
  expect(show({ network: "test", mainnet: true })).toContain("Total budget");
  // Nothing is said about the network before the server has answered.
  expect(show({ mainnet: null })).not.toMatch(/Test SOL<|Total budget|Solana test network/);
});

it("a Mainnet payment without a known result stays open and can be checked again, and its return doesn’t lock the settings", () => {
  const entries: Entry[] = [{ ...paid({ network: "mainnet", asset: "SOL", amount: 200_000, state: "unknown", reason: "Why." }), id: "u" }];
  const html = show({ network: "mainnet", mainnet: true, entries });
  expect(html).toContain("Check again");
  expect(html).toContain("Earlier payment, not confirmed");
  expect(html).not.toContain("Start over");
  expect(show({ entries: [...entries, { ...paid({ state: "settled", bought }), id: "n" }] })).not.toContain("<details>");
  expect(show({ entries: [paid({ state: "unknown", reason: "Why." })] })).not.toContain("Check again");
});

it("an open Mainnet payment can be looked up before its result is known", () => {
  const transaction = "4".repeat(88), user: Entry = { id: "q", kind: "user", text: "x" };
  for (const more of [{ state: "paying", stage: "settling" }, { state: "unknown", ms: 1 }] as const) {
    const html = show({ network: "mainnet", mainnet: true, entries: [user, paid({ network: "mainnet", asset: "SOL", amount: 200_000, transaction, ...more })] });
    expect(html).toContain(`https://explorer.solana.com/tx/${transaction}`);
    expect(html).toContain("Copy transaction ID");
    expect(html).not.toMatch(/Earlier payment|<dt>Receipt/);
  }
});

it("with SOL alone, no other asset is named", () => {
  const html = show({ network: "mainnet", mainnet: true, wallet: { name: "Test", address: "1".repeat(32), signTransaction: async (bytes) => bytes } });
  expect(html).toContain("<b>0.0002 SOL</b>");
  expect(html).not.toMatch(/USDC|Pay with/);
});

it("a chat used up for today offers the tasks and says until when", () => {
  const html = show({ chat: true, usedUp: true });
  expect(html).toContain("The chat is used up until midnight UTC. The tasks still work.");
  expect(html).toContain("Pick a task");
  expect(html).toContain("Read Solana right now");
  expect(html).not.toMatch(/<textarea|Talk to|Claude/);
  expect(show({ chat: false, usedUp: false })).not.toContain("used up");
});

it("an answer that is still owed can be asked for, with the payment on the page", () => {
  const html = show({ chat: true, unanswered: true, entries: [paid({ state: "settled", bought }), { id: "d", kind: "agent", by: "data", text: "x" }] });
  expect(html).toContain("Get the answer</button>");
  expect(html).toContain("/verify#receipt=");
  expect(html).toContain("Purchased data, no AI");
  expect(show({ chat: true })).not.toContain("Get the answer");
});

it("without a wallet the free try stays until a payment starts", () => {
  const user: Entry = { id: "q", kind: "user", text: "x" }, notice: Entry = { id: "n", kind: "notice", text: "Connect a wallet." };
  const real = { network: "mainnet", mainnet: true } as const;
  expect(show({ ...real, entries: [user, notice] })).toContain("Try it free");
  expect(show({ ...real, entries: [user, paid({ network: "mainnet", state: "failed", reason: "x" })] })).not.toContain("Try it free");
});

it("the answer stands before the payment it rests on, within its own turn", () => {
  const say = (id: string, kind: "user" | "agent"): Entry => (kind === "user" ? { id, kind, text: id } : { id, kind, text: id, by: "model" });
  const pay = (id: string): Entry => ({ ...paid({}), id });
  expect(answerFirst([pay("old"), say("q1", "user"), pay("p1"), say("a1", "agent"), say("q2", "user"), pay("p2")]).map(({ id }) => id)).toEqual(["old", "q1", "a1", "p1", "q2", "p2"]);
});

it("a refusal can be seen before and after a payment", () => {
  for (const entries of [[], [paid({ state: "settled", bought })]]) expect(show({ entries })).toContain("See a payment refused");
});

it("offers the free try only for a run that lacked a wallet, and only while it is the last thing said", () => {
  const notice: Entry = { id: "n", kind: "notice", text: "Connect a wallet.", free: true };
  const state = { network: "mainnet", mainnet: true, entries: [notice] } as const;
  expect(show({ ...state, entries: [notice] })).toContain("Try it free with test SOL");
  expect(show({ ...state, entries: [{ ...notice, free: undefined }] })).not.toContain("Try it free with test SOL");
  expect(show({ ...state, entries: [notice, { id: "u", kind: "user", text: "x" }] })).not.toContain("Try it free with test SOL");
  expect(show({ ...state, entries: [notice], wallet: { name: "Test", address: "w", signTransaction: () => Promise.reject(new Error("no")) } })).not.toContain("Try it free with test SOL");
});
