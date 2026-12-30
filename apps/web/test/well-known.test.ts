import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { base64ToBytes, BRIDGE_NOTICE, deriveMlDsa65Keypair, signPQ402Webhook, verifyPQ402Webhook } from "@pq402xyz/sdk";
import { ENDPOINTS } from "@/lib/well-known";
import { fill } from "../../../tests/support";

const root = resolve(import.meta.dirname, "../../..");
const read = async () => {
  const { GET } = await import("@/app/.well-known/pq402.json/route");
  return GET(new Request("https://pq402.com/.well-known/pq402.json", { headers: { origin: "https://shop.example" } }));
};

beforeEach(() => {
  vi.resetModules();
  delete (globalThis as { __pq402Facilitator?: unknown }).__pq402Facilitator;
  const seed = (n: number) => Buffer.from(fill(n)).toString("base64");
  for (const [name, value] of Object.entries({ PQ402_MLDSA44_SEED: seed(1), PQ402_MLDSA65_SEED: seed(3), PQ402_MAINNET_RPC_URL: "", PQ402_AUTO_AIRDROP: "false" })) vi.stubEnv(name, value);
});

it("publishes the version, the networks and the key that signs webhooks, and nothing private", async () => {
  const response = await read();
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("application/json");
  expect(response.headers.get("access-control-allow-origin")).toBe("*");
  const text = await response.text();
  const found = JSON.parse(text);
  const { version } = JSON.parse(readFileSync(resolve(root, "packages/sdk/package.json"), "utf8")) as { version: string };
  expect(found).toMatchObject({ name: "PQ402", version, x402Version: 2, apiBase: "https://pq402.com/api/v1" });
  expect(found.notice).toContain(BRIDGE_NOTICE);
  expect(found.networks[0]).toMatchObject({ network: "solana-edgenet-pq", realMoney: false, transferSignature: "ML-DSA-44" });
  // Mainnet is never described as signed with anything but Ed25519.
  for (const item of found.networks) if (item.realMoney) expect(item.transferSignature).toBe("Ed25519");
  const { publicKey, secretKey } = deriveMlDsa65Keypair(fill(3));
  expect(base64ToBytes(found.keys.webhook.publicKey)).toEqual(publicKey);
  for (const secret of [Buffer.from(fill(1)), Buffer.from(fill(3)), Buffer.from(secretKey)]) expect(text).not.toContain(secret.toString("base64"));

  // A receiver can check a real webhook with what it finds here.
  const rawBody = '{"eventId":"evt_wellknown0000001","type":"payment.settled"}';
  const { headers } = signPQ402Webhook({ rawBody, secretKey });
  const [signature, timestamp, keyId] = ["X-PQ402-Signature", "X-PQ402-Timestamp", "X-PQ402-Key-Id"].map((name) => headers[name]!);
  expect(found.keys.webhook.keyId).toBe(keyId);
  expect(await verifyPQ402Webhook({ rawBody, signature: signature!, timestamp: timestamp!, publicKey: found.keys.webhook.publicKey })).toMatchObject({ valid: true });
});

it("names only endpoints that the API has", () => {
  const spec = JSON.parse(readFileSync(resolve(root, "apps/web/public/openapi.json"), "utf8")) as { paths: object };
  for (const path of Object.values(ENDPOINTS)) expect(Object.keys(spec.paths), path).toContain(`/api/v1${path}`);
});
