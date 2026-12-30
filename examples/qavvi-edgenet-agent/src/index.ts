// Three purchases on Solana Edgenet, with free test SOL: one that is reviewed and paid, and two that are never signed.
import { agentFromKeypair, base58Encode, deriveMlDsa44Keypair, EdgenetRpc, randomWalletSeed } from "@pq402xyz/sdk";
import { QavviPolicyError, type QavviEdgenetReview } from "@pq402xyz/sdk/qavvi";
import { createReviewedTool, REVIEW_LIMIT } from "./agent.js";
import { PRICE, HIGH_PRICE, startSeller } from "./seller.js";

const sol = (lamports: bigint | number | string) => `${Number(lamports) / 1e9} test SOL`;
const line = (name: string, text: string) => console.log(`  ${name.padEnd(12)}${text}`);
function check(ok: boolean, what: string): asserts ok {
  if (!ok) throw new Error(what);
}

// A new address for the seller. Nobody keeps its key, and test SOL has no value.
const payTo = process.env.PQ402_PAY_TO ?? base58Encode(agentFromKeypair(deriveMlDsa44Keypair(randomWalletSeed())).address);
const seller = await startSeller(payTo);
const rpc = new EdgenetRpc();
const reviews: QavviEdgenetReview[] = [];
const refusals: unknown[] = [];
const events = {
  onReview(review: QavviEdgenetReview) {
    reviews.push(review);
    line("reviewed", "payer, recipient and amount, by Qavvi's Intel TDX worker, signed with ML-DSA-65");
  },
  onRefused: (reason: unknown) => void refusals.push(reason),
};

try {
  console.log("\n1. The agent buys a report");
  line("price", sol(PRICE));
  // Give a model `tool.anthropic`, `tool.openai` or `tool.openaiChat`. These calls stand in for the model's.
  const tool = createReviewedTool(seller.origin, events);
  const bought = await tool.execute({ url: `${seller.origin}/report`, method: "GET" });
  const { payment } = bought;
  check(bought.ok && payment?.paid === "yes", `Not paid: ${JSON.stringify(bought.error ?? bought)}`);
  check(payment.receiptVerified, `The receipt doesn't prove the payment: ${payment.receiptProblem}`);
  check(reviews.length === 1 && reviews[0]!.transaction === payment.transaction, "The paid transaction isn't the one that the review's challenge commits to");
  const status = await rpc.getSignatureStatus(payment.transaction);
  check(status !== null && status.err === null, "Solana Edgenet doesn't know the transaction");
  line("signed", "the transfer, with ML-DSA-44");
  line("paid", `transaction ${payment.transaction}, slot ${status.slot}`);
  line("matches", "the review's challenge commits to exactly this transaction");
  line("receipt", "valid, signed with ML-DSA-65");
  line("got", String(bought.body));

  console.log("\n2. A seller asks for more than the review allows");
  line("price", `${sol(HIGH_PRICE)}. The review's limit is ${sol(REVIEW_LIMIT)}`);
  const refused = await tool.execute({ url: `${seller.origin}/expensive`, method: "GET" });
  check(!refused.ok && refused.payment === null && refusals[0] instanceof QavviPolicyError, `Refused for another reason: ${JSON.stringify(refused.error)}`);
  line("refused", "above the limit. Nothing was signed or sent");

  console.log("\n3. The reviewer can't be reached");
  line("price", sol(PRICE));
  const real = globalThis.fetch;
  let blocked = 0;
  globalThis.fetch = async (input, init) => {
    if (new URL(input instanceof Request ? input.url : input).hostname === "qavvi.xyz") {
      blocked += 1;
      throw new TypeError("offline for this demo");
    }
    return real(input, init);
  };
  const unreviewed = await tool.execute({ url: `${seller.origin}/report`, method: "GET" }).finally(() => { globalThis.fetch = real; });
  check(!unreviewed.ok && unreviewed.payment === null && blocked > 0 && refusals.length === 2 && !(refusals[1] instanceof QavviPolicyError), `Refused for another reason: ${String(refusals[1])}`);
  check(seller.payments() === 1, "The seller should have got one payment, for the first report");
  line("refused", "no review, no signature. Nothing was sent");
  console.log();
} catch (error) {
  console.error(`\nThe demo stopped. ${(error as Error).message}`);
  process.exitCode = 1;
} finally {
  seller.close();
}
