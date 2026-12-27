import { expect, it } from "vitest";
import { createReceiptProof, deriveMlDsa44Keypair, deriveMlDsa65Keypair, findTypedSignerAddress, mainnetWalletFromSecretKey, NETWORK_EDGENET_PQ, signDeliveryReceipt } from "../src/index.js";
import { createReceiptGate } from "../src/receipts/gate.js";

it("one buyer with one receipt can't fill the default nonce store for everyone", async () => {
  const fill = (n: number) => new Uint8Array(32).fill(n);
  const signer = deriveMlDsa65Keypair(fill(2));
  const seller = mainnetWalletFromSecretKey(fill(31)).address;
  const url = "https://shop.test/report";
  const [attacker, honest] = [5, 6].map((n) => deriveMlDsa44Keypair(fill(n)));
  const make = (key: typeof attacker) => {
    const receipt = signDeliveryReceipt({ mode: NETWORK_EDGENET_PQ, network: NETWORK_EDGENET_PQ, transaction: "ab".repeat(32), payer: findTypedSignerAddress(key!.publicKey).addressBase58, payTo: seller, amount: "1000", asset: "SOL", resource: url, settledAt: new Date().toISOString() }, signer);
    return () => createReceiptProof({ receipt, key: key!, url }) as Record<string, string>;
  };
  const maxAge = 300;
  const gate = createReceiptGate({ origin: "https://shop.test", payTo: seller, network: NETWORK_EDGENET_PQ, asset: "SOL", minAmount: 1000, trustedKeys: signer.publicKey, proofMaxAgeSeconds: maxAge });
  const ask = async (headers: Record<string, string>) => {
    const result = await gate({ method: "GET", target: "/report", header: (name) => headers[name] });
    return "access" in result ? "open" : ((await result.answer.json()) as { error: string }).error;
  };
  const [bad, good] = [make(attacker), make(honest)];
  expect(await ask(good())).toBe("open");
  for (let i = 0; i < 1_000; i += 1) expect(await ask(bad())).toBe("open");
  expect(await ask(bad())).toBe("nonce_store_unavailable");
  expect(await ask(good())).toBe("open");
}, 60_000);
