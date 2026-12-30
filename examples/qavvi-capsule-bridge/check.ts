// A sample seller inside this process, for `npm run agent:check`. The keys are new each time and the wallet refuses to sign.
import { randomBytes } from "node:crypto";
import { base58Encode, bytesToBase64, deriveMlDsa65Keypair, mainnetWalletFromSecretKey, NETWORK_MAINNET_BRIDGE } from "@pq402xyz/sdk";
import type { Settings } from "./agent.js";

const PRICE = 1_000_000n; // 0.001 SOL

export function samplePayment(): Settings & { walletAsked: () => boolean } {
  const url = "https://shop.example/report";
  const api = "https://shop.example/api/v1";
  const newAddress = () => mainnetWalletFromSecretKey(randomBytes(32)).address;
  const receiptPublicKey = bytesToBase64(deriveMlDsa65Keypair(randomBytes(32)).publicKey);
  // The seller names the blockhash, so this needs no RPC server. It is random: no transaction with it can ever land.
  const extra = { receiptPublicKey, submit: "server", recentBlockhash: base58Encode(randomBytes(32)), lastValidBlockHeight: 1 };
  const terms = { scheme: "exact", network: NETWORK_MAINNET_BRIDGE, amount: String(PRICE), asset: "SOL", payTo: newAddress(), maxTimeoutSeconds: 60, extra };
  let asked = false;
  return {
    url,
    // Only for the seller. The review is a real request to qavvi.xyz.
    fetch: async (input, init) => {
      if (init?.body) throw new Error("The sample must never get a payment");
      if (String(input) === `${api}/status`) return Response.json({ receiptPublicKey, modes: [NETWORK_MAINNET_BRIDGE] });
      return Response.json({ x402Version: 2, resource: { url }, accepts: [terms] }, { status: 402 });
    },
    mainnet: {
      wallet: {
        address: newAddress(),
        signTransaction: () => {
          asked = true;
          throw new Error("This wallet never signs");
        },
      },
      authorizationKey: deriveMlDsa65Keypair(randomBytes(32)),
      api,
      maxPerCall: { lamports: PRICE },
      budget: { lamports: PRICE },
    },
    walletAsked: () => asked,
  };
}
