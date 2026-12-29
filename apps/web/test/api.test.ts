import { beforeEach, describe, expect, it } from "vitest";
import { protectedRateLimiter, resetRateLimiters } from "../src/lib/rate-limit";
import { GET as getSupported } from "../src/app/api/v1/supported/route";
import { GET as getProtected, POST as postProtected } from "../src/app/api/v1/demo/protected/route";
import { POST as postVerify } from "../src/app/api/v1/verify/route";
import { POST as postSettle } from "../src/app/api/v1/settle/route";
import { POST as postFaucet } from "../src/app/api/v1/demo/faucet/route";
import { OPTIONS as optionsStatus } from "../src/app/api/v1/status/route";
import {
  decodeHeaderJson,
  deriveMlDsa65Keypair,
  HEADER_PAYMENT_REQUIRED,
  NETWORK_MAINNET_BRIDGE,
  signBridgeAuthorization,
  type PaymentRequired,
} from "@pq402xyz/sdk";

describe("/api/v1 routes", () => {
  beforeEach(() => {
    resetRateLimiters();
  });

  it("returns CORS headers on OPTIONS", async () => {
    const response = optionsStatus(new Request("https://pq402.com/api/v1/status", { method: "OPTIONS" }));
    expect(response.status).toBe(204);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  it("reflects the official pq402.com origin on CORS preflight", async () => {
    const response = optionsStatus(
      new Request("https://pq402.com/api/v1/status", {
        method: "OPTIONS",
        headers: { origin: "https://pq402.com" },
      }),
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("https://pq402.com");
  });

  it("lists supported PQ402 schemes and networks", async () => {
    const response = await getSupported(
      new Request("https://pq402.com/api/v1/supported", {
        headers: { origin: "https://pq402.com" },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("https://pq402.com");
    const body = await response.json();
    expect(body.origin).toBe("https://pq402.com");
    expect(body.apiBase).toBe("https://pq402.com/api/v1");
    expect(body.kinds.map((kind: { network: string }) => kind.network)).toEqual([
      "solana-edgenet-pq",
    ]);
  });

  it("returns HTTP 402 for the demo paywall", async () => {
    const response = await getProtected(new Request("http://localhost:3000/api/v1/demo/protected"));
    expect(response.status).toBe(402);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const header = response.headers.get(HEADER_PAYMENT_REQUIRED);
    expect(header).toBeTruthy();
    const required = decodeHeaderJson<PaymentRequired>(header!);
    expect(required.x402Version).toBe(2);
    expect(required.accepts.length).toBeGreaterThan(0);
  });

  it("rejects an invalid verify payload", async () => {
    const response = await postVerify(
      new Request("http://localhost:3000/api/v1/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ x402Version: 2 }),
      }),
    );
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.isValid).toBe(false);
  });

  it("refuses a Mainnet Bridge authorization as payment on every route", async () => {
    const unpaid = await getProtected(new Request("http://localhost:3000/api/v1/demo/protected"));
    const required = decodeHeaderJson<PaymentRequired>(unpaid.headers.get(HEADER_PAYMENT_REQUIRED)!);
    expect(required.accepts.map((item) => item.network)).toEqual(["solana-edgenet-pq"]);
    const bridgeRequirement = { ...required.accepts[0]!, network: NETWORK_MAINNET_BRIDGE };
    const authorization = signBridgeAuthorization(
      { payTo: bridgeRequirement.payTo, amount: bridgeRequirement.amount, asset: "SOL", resource: required.resource.url, nonce: "n", expiresAt: "2099-01-01T00:00:00Z" },
      deriveMlDsa65Keypair(new Uint8Array(32).fill(4)),
    );
    const paymentPayload = { x402Version: 2, resource: required.resource, accepted: bridgeRequirement, payload: { mode: NETWORK_MAINNET_BRIDGE, authorization } };
    const post = (path: string) =>
      new Request(`http://localhost:3000/api/v1/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ x402Version: 2, paymentPayload, paymentRequirements: bridgeRequirement }),
      });
    const verified = await postVerify(post("verify"));
    expect(verified.status).toBe(400);
    expect((await verified.json()).invalidReason).toBe("bridge_transfer_unconfirmed");
    const settled = await postSettle(post("settle"));
    expect(settled.status).toBe(400);
    expect((await settled.json()).success).toBe(false);
    expect((await postProtected(post("demo/protected"))).status).toBe(402);
  });

  it("answers malformed settle bodies with 400", async () => {
    for (const body of ["{}", "null", "[]"]) {
      const response = await postSettle(
        new Request("http://localhost:3000/api/v1/settle", { method: "POST", body }),
      );
      expect(response.status).toBe(400);
    }
  });

  it("answers a body of null with the documented error", async () => {
    const request = (path: string) => new Request(`http://localhost:3000/api/v1/${path}`, { method: "POST", body: "null" });
    const verified = await postVerify(request("verify"));
    expect([verified.status, await verified.json()]).toEqual([400, { isValid: false, invalidReason: "invalid_payload" }]);
    const settled = await postSettle(request("settle"));
    expect([settled.status, await settled.json()]).toEqual([400, { success: false, errorReason: "invalid_payload", transaction: "", network: "" }]);
  });

  it("rate limits the paid demo route", async () => {
    for (let i = 0; i < 60; i += 1) protectedRateLimiter.check("203.0.113.60");
    const response = await getProtected(
      new Request("https://pq402.com/api/v1/demo/protected", { headers: { "x-forwarded-for": "203.0.113.60" } }),
    );
    expect(response.status).toBe(429);
  });

  it("rate limits the public faucet, verify, and settle routes", async () => {
    const cases = [
      { limit: 10, path: "/api/v1/demo/faucet", post: postFaucet },
      { limit: 60, path: "/api/v1/verify", post: postVerify },
      { limit: 30, path: "/api/v1/settle", post: postSettle },
    ] as const;

    for (const item of cases) {
      resetRateLimiters();
      for (let i = 0; i < item.limit; i += 1) {
        const allowed = await item.post(
          new Request(`https://pq402.com${item.path}`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.50" },
            body: "{",
          }),
        );
        expect(allowed.status).toBe(400);
      }
      const blocked = await item.post(
        new Request(`https://pq402.com${item.path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": "203.0.113.50, 10.0.0.8",
            origin: "https://pq402.com",
          },
          body: "{",
        }),
      );
      expect(blocked.status).toBe(429);
      expect(blocked.headers.get("Retry-After")).toMatch(/^[1-9][0-9]*$/);
      expect(blocked.headers.get("Access-Control-Allow-Origin")).toBe("https://pq402.com");
      expect(await blocked.json()).toMatchObject({
        ok: false,
        error: "rate_limited",
        retryAfterSeconds: Number(blocked.headers.get("Retry-After")),
      });
    }
  });

  it("rejects a faucet request without an address", async () => {
    const response = await postFaucet(
      new Request("http://localhost:3000/api/v1/demo/faucet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
    );
    expect(response.status).toBe(400);
  });

  it("refuses a very long faucet address at once", async () => {
    const started = performance.now();
    const response = await postFaucet(
      new Request("http://localhost:3000/api/v1/demo/faucet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: "z".repeat(131_072) }),
      }),
    );
    expect([response.status, (await response.json()).error]).toEqual([400, "invalid_address"]);
    // Decoding it takes several seconds.
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
