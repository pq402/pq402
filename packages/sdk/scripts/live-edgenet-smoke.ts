import {
  agentFromKeypair,
  createFacilitator,
  createPaymentPayload,
  deriveMlDsa44Keypair,
  EdgenetRpc,
  NETWORK_EDGENET_PQ,
  randomWalletSeed,
  type PaymentRequired,
} from "../src/index.js";
import { base58Encode } from "../src/base58.js";

async function main() {
  const rpc = new EdgenetRpc();
  const version = await rpc.getVersion();
  const health = await rpc.getHealth();
  const slot = await rpc.getSlot();
  const blockhash = await rpc.getLatestBlockhash();

  console.log(JSON.stringify({ step: "rpc", health, version, slot, blockhash }, null, 2));

  const facilitator = createFacilitator({ rpc, autoAirdrop: true });
  const status = await facilitator.getStatus();
  console.log(JSON.stringify({ step: "facilitator-status", status }, null, 2));

  const agentKeys = deriveMlDsa44Keypair(randomWalletSeed());
  const agent = agentFromKeypair(agentKeys);
  const agentAddress = base58Encode(agent.address);
  console.log(JSON.stringify({ step: "agent", address: agentAddress, bump: agent.bump }, null, 2));

  const airdrop = await facilitator.faucet(agentAddress, 1_000_000_000);
  const agentBalance = await rpc.getBalance(agentAddress);
  console.log(JSON.stringify({ step: "airdrop", airdrop, agentBalance: agentBalance.toString() }, null, 2));

  const required: PaymentRequired = {
    x402Version: 2,
    resource: { url: "https://pq402.com/live-smoke" },
    accepts: [
      {
        scheme: "exact",
        network: NETWORK_EDGENET_PQ,
        amount: "1000",
        asset: "SOL",
        payTo: facilitator.payTo,
        maxTimeoutSeconds: 60,
        extra: {
          feePayer: status.facilitator.address,
          feePayerPublicKey: status.facilitator.publicKey,
          feePayerBump: status.facilitator.bump,
          recentBlockhash: (await rpc.getLatestBlockhash()).blockhash,
        },
      },
    ],
  };

  const payload = await createPaymentPayload({
    required,
    requirements: required.accepts[0]!,
    keys: { agent },
  });

  const verified = await facilitator.verify({
    x402Version: 2,
    paymentPayload: payload,
    paymentRequirements: required.accepts[0]!,
  });
  console.log(JSON.stringify({ step: "verify", verified }, null, 2));
  if (!verified.isValid) throw new Error(`verify failed: ${verified.invalidReason}`);

  const settled = await facilitator.settle({
    x402Version: 2,
    paymentPayload: payload,
    paymentRequirements: required.accepts[0]!,
  });
  console.log(JSON.stringify({ step: "settle", settled }, null, 2));
  if (!settled.success) throw new Error(`settle failed: ${settled.errorMessage ?? settled.errorReason}`);

  const landed = await rpc.getTransaction(settled.transaction);
  console.log(
    JSON.stringify(
      {
        step: "confirmed",
        transaction: settled.transaction,
        indexKey: settled.indexKey,
        receiptHash: settled.receipt?.hash,
        landedSlot: (landed as { slot?: number } | null)?.slot ?? null,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
