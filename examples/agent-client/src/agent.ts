import {
  agentFromKeypair,
  base58Encode,
  base64ToBytes,
  createPq402Client,
  decodeHeaderJson,
  deriveMlDsa44Keypair,
  HEADER_PQ402_RECEIPT,
  HEADER_PQ402_TRANSACTION,
  hexToBytes,
  PQ402_API_BASE,
  randomWalletSeed,
  verifyDeliveryReceipt,
  type FacilitatorStatus,
  type SignedDeliveryReceipt,
} from "@pq402xyz/sdk";

// For the local simulator, set FACILITATOR_URL to http://localhost:4020/api/v1. It has the same demo.
const facilitator = process.env.FACILITATOR_URL ?? PQ402_API_BASE;
const url = process.argv[2] ?? `${facilitator}/demo/protected`;
const maxLamports = BigInt(process.env.MAX_LAMPORTS ?? 2_000_000);

// 1. The agent's own ML-DSA-44 wallet. Without AGENT_SEED, a new one is made and forgotten.
const seed = process.env.AGENT_SEED ? hexToBytes(process.env.AGENT_SEED) : randomWalletSeed();
const agent = agentFromKeypair(deriveMlDsa44Keypair(seed));
const address = base58Encode(agent.address);
console.log("agent      ", address);

if (!process.env.AGENT_SEED) {
  // Test SOL, or simulated SOL. Neither has any value.
  const funded = await fetch(`${facilitator}/demo/faucet`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address }),
  });
  if (!funded.ok) throw new Error(`Faucet failed: ${funded.status} ${await funded.text()}`);
}

// 2. Read the facilitator's receipt key from the facilitator, never from the seller.
const status = (await (await fetch(`${facilitator}/status`)).json()) as FacilitatorStatus;
const receiptKey = base64ToBytes(status.receiptPublicKey);

// 3. Works like fetch. On HTTP 402 it checks the price against the limit, signs a
//    TransactionV2 with ML-DSA-44 and retries. The facilitator co-signs and settles it.
const client = createPq402Client({ keys: { agent }, maxLamports });
const response = await client.fetch(url);
const body = await response.text();
if (!response.ok) throw new Error(`Not paid: ${response.status} ${body.slice(0, 300)}`);

// 4. Verify the ML-DSA-65 receipt, and that it describes this agent's payment.
const encoded = response.headers.get(HEADER_PQ402_RECEIPT);
if (!encoded) throw new Error("The response has no receipt");
const receipt = decodeHeaderJson<SignedDeliveryReceipt>(encoded);
const checked = verifyDeliveryReceipt(receipt, receiptKey);
if (!checked.valid) throw new Error(`Receipt rejected: ${checked.reason}`);
if (receipt.fields.payer !== address) throw new Error("The receipt is for another payer");
if (receipt.fields.transaction !== response.headers.get(HEADER_PQ402_TRANSACTION)) {
  throw new Error("The receipt is for another transaction");
}

console.log("paid       ", receipt.fields.amount, "lamports to", receipt.fields.payTo);
console.log("transaction", receipt.fields.transaction);
console.log("receipt     valid ML-DSA-65 signature from the facilitator");
console.log("resource   ", body.slice(0, 120));
