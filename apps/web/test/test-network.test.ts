import { EdgenetRpc, MemoryPaymentStore, RpcError } from "@pq402xyz/sdk";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { offered, TEST_NETWORK_DUE_TO_END } from "@/lib/test-network-rules";
import { stubFacilitator } from "./stub-edgenet";

/** A network that can go down, hang, stall and come back. Everything else is the real code. */
class Net extends EdgenetRpc {
  mode: "up" | "down" | "hang" | "stalled" | "unhealthy" | "limited" = "up";
  calls = 0;
  slot = 100;
  override async call<T>(method: string): Promise<T> {
    this.calls += 1;
    if (this.mode === "down") throw new Error("connect ECONNREFUSED https://rpc.example/?key=secret");
    if (this.mode === "limited") throw new RpcError("RPC failed (429)", 429);
    if (this.mode === "hang") return new Promise<T>(() => undefined);
    if (method === "getHealth") return (this.mode === "unhealthy" ? "behind" : "ok") as T;
    if (method === "getSlot") return (this.mode === "stalled" ? this.slot : (this.slot += 1)) as T;
    if (method === "getVersion") return { "solana-core": "5", "feature-set": 1 } as T;
    if (method === "getBalance") return { value: 1_000_000_000 } as T;
    throw new Error(method);
  }
}
const world = vi.hoisted(() => ({ facilitator: null as unknown, store: null as unknown }));
vi.mock("@/lib/facilitator", () => ({ getFacilitator: () => world.facilitator, paymentStore: () => world.store, getReplayProtection: async () => ({ store: "memory", ready: true }) }));

/** The one shared key, as Redis would keep it. */
const kept = new Map<string, string>();
let storeCalls = 0;
const redis = vi.fn(async (_url: unknown, init?: RequestInit) => {
  const [command, key, value] = JSON.parse(String(init!.body)) as string[];
  storeCalls += 1;
  if (command === "SET") { if (kept.has(key!)) return Response.json({ result: null }); kept.set(key!, value!); return Response.json({ result: "OK" }); }
  if (command === "GET") return Response.json({ result: kept.get(key!) ?? null });
  kept.delete(key!);
  return Response.json({ result: 1 });
});

let net: Net;
beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers({ now: Date.parse("2026-12-30T00:00:00Z") });
  for (const key of ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"]) vi.stubEnv(key, "");
  kept.clear(); storeCalls = 0;
  net = new Net();
  const store = new MemoryPaymentStore();
  world.store = store; world.facilitator = stubFacilitator(net, store);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const withStore = () => { vi.stubEnv("KV_REST_API_URL", "https://store.example"); vi.stubEnv("KV_REST_API_TOKEN", "t"); vi.stubGlobal("fetch", redis); };
/** A server of its own, with nothing in memory. */
const server = async () => { vi.resetModules(); const { testNetwork } = await import("@/lib/test-network"); return testNetwork; };
const after = async <T>(ms: number, ask: () => Promise<T>) => { await vi.advanceTimersByTimeAsync(ms); return ask(); };
const settle = async <T>(work: Promise<T>, ms: number) => { await vi.advanceTimersByTimeAsync(ms); return work; };

describe("whether the test network is available", () => {
  it("asks once for everyone, at most every ten seconds", async () => {
    const ask = await server();
    expect(await Promise.all(Array.from({ length: 30 }, ask))).toEqual(Array(30).fill("up"));
    await after(9_000, ask);
    expect(net.calls).toBe(2);
    await after(1_000, ask);
    expect(net.calls).toBe(4);
  });
  it("needs more than one failed check, over 20 seconds", async () => {
    const ask = await server();
    net.mode = "down";
    const seen: string[] = [await ask()];
    for (let i = 0; i < 6; i += 1) seen.push(await after(4_000, ask));
    expect(seen).toEqual(["up", "up", "up", "up", "up", "down", "down"]);
  });
  it("isn't switched off by one failure, however long nobody asks", async () => {
    const ask = await server();
    net.mode = "down";
    expect(await ask()).toBe("up");
    net.mode = "up";
    expect(await after(600_000, ask)).toBe("up");
    net.mode = "down";
    expect(await after(10_000, ask)).toBe("up");
  });
  it("stays on while the network flaps, because every good check starts the count again", async () => {
    const ask = await server();
    for (let i = 0; i < 20; i += 1) {
      net.mode = i % 4 === 3 ? "up" : "down";
      expect(await after(4_000, ask), `check ${i}`).toBe("up");
      if (net.mode === "up") await vi.advanceTimersByTimeAsync(6_000);
    }
  });
  it("comes back by itself with the first good check, before and after the date it was due to end", async () => {
    const ask = await server();
    const down = async () => { net.mode = "down"; for (let i = 0; i < 8; i += 1) await after(4_000, ask); return ask(); };
    expect(await down()).toBe("down");
    net.mode = "up";
    expect(await after(10_000, ask)).toBe("up");
    vi.setSystemTime(TEST_NETWORK_DUE_TO_END + 1);
    expect(await after(10_000, ask)).toBe("up");
    expect(await down()).toBe("ended");
    net.mode = "up";
    expect(await after(10_000, ask)).toBe("up");
  });
  it("is listed by /status until it has ended, also through an outage", async () => {
    const { GET } = await import("@/app/api/v1/status/route");
    const status = async () => { const answer = await GET(new Request("https://pq402.com/api/v1/status")); const { testNetwork, modes } = (await answer.json()) as { testNetwork: string; modes: string[] }; return [answer.status, testNetwork, modes]; };
    expect(await status()).toEqual([200, "up", ["solana-edgenet-pq"]]);
    net.mode = "down";
    const failing = async () => { for (let i = 0; i < 5; i += 1) await after(10_001, status); return after(10_001, status); };
    expect(await failing()).toEqual([503, "down", ["solana-edgenet-pq"]]);
    vi.setSystemTime(TEST_NETWORK_DUE_TO_END + 1);
    expect(await failing()).toEqual([503, "ended", []]);
    net.mode = "up";
    expect(await after(10_001, status)).toEqual([200, "up", ["solana-edgenet-pq"]]);
    expect(offered(["solana-edgenet-pq", "solana-mainnet-bridge"], "ended")).toEqual(["solana-mainnet-bridge"]);
  });
  it.each(["hang", "stalled", "unhealthy"] as const)("counts a network that is %s as failing", async (mode) => {
    const ask = await server();
    await ask();
    net.mode = mode;
    let state = "";
    for (let i = 0; i < 16; i += 1) { const answer = after(4_000, ask); await vi.advanceTimersByTimeAsync(8_000); state = await answer; }
    expect(state).toBe("down");
  });
  it("takes HTTP 429 for neither a failure nor a recovery", async () => {
    const ask = await server();
    net.mode = "down";
    await ask();
    net.mode = "limited";
    for (let i = 0; i < 10; i += 1) expect(await after(10_000, ask)).toBe("up");
    // The failure before the limit was long ago, so this is the first one again.
    net.mode = "down";
    expect(await after(10_000, ask)).toBe("up");
    for (let i = 0; i < 6; i += 1) await after(4_000, ask);
    expect(await ask()).toBe("down");
    net.mode = "limited";
    expect(await after(10_000, ask)).toBe("down");
    net.mode = "up";
    expect(await after(10_000, ask)).toBe("up");
  });
  it("tells a server that has just started what the others know, and forgets it when the network is back", async () => {
    withStore();
    const first = await server();
    net.mode = "down";
    expect(await first()).toBe("up");
    expect(kept.size).toBe(1);
    await vi.advanceTimersByTimeAsync(3_600_000);
    // One request is enough here, with a second look after a second.
    const second = await server();
    expect(await settle(second(), 1_000)).toBe("down");
    net.mode = "up";
    expect(await after(10_000, second)).toBe("up");
    expect(kept.size).toBe(0);
    net.mode = "down";
    const third = await server();
    expect(await settle(third(), 1_000)).toBe("up");
  });
  it("doesn't let one bad second on a new server count, even with an old failure on record", async () => {
    withStore();
    const first = await server();
    net.mode = "down";
    await first();
    await vi.advanceTimersByTimeAsync(3_600_000);
    const answer = (await server())();
    await vi.advanceTimersByTimeAsync(500);
    net.mode = "up";
    expect(await settle(answer, 1_000)).toBe("up");
    expect(kept.size).toBe(0);
  });
  it("decides by itself when the store is down, and asks the store once for each good check", async () => {
    withStore();
    const ask = await server();
    for (let i = 0; i < 12; i += 1) await after(10_000, ask);
    expect(storeCalls).toBe(12);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("store down"); }));
    net.mode = "down";
    let state = "";
    for (let i = 0; i < 9; i += 1) state = await after(4_000, ask);
    expect(state).toBe("down");
  });
});

describe("the routes", () => {
  const goDown = async () => { const { testNetwork } = await import("@/lib/test-network"); net.mode = "down"; await testNetwork(); for (let i = 0; i < 6; i += 1) await after(4_000, testNetwork); };
  const status = async () => (await import("@/app/api/v1/status/route")).GET(new Request("https://pq402.com/api/v1/status"));

  it("says it in /status, which still has the receipt key and doesn't wait for a network that hangs", async () => {
    const up = await status();
    const healthy = await up.json();
    expect([up.status, healthy.testNetwork]).toEqual([200, "up"]);
    await goDown();
    await vi.advanceTimersByTimeAsync(20_000);
    net.mode = "hang";
    const response = await settle(status(), 4_000);
    const body = await response.json();
    expect([response.status, response.headers.get("Cache-Control"), body.testNetwork, body.ok, body.health]).toEqual([503, "no-store", "down", false, null]);
    expect([body.receiptPublicKey, body.facilitator.address, body.payTo, body.rpcUrl]).toEqual([healthy.receiptPublicKey, healthy.facilitator.address, healthy.payTo, healthy.rpcUrl]);
    expect(Object.keys(body).sort()).toEqual(Object.keys(healthy).sort());
    expect(JSON.stringify(body)).not.toMatch(/ECONN|key=secret/);
  });
  it("gives no test SOL while the network is gone, and says why", async () => {
    const faucet = vi.fn();
    Object.assign(world.facilitator as object, { faucet });
    await goDown();
    const { POST } = await import("@/app/api/v1/demo/faucet/route");
    const response = await POST(new Request("https://pq402.com/api/v1/demo/faucet", { method: "POST", body: JSON.stringify({ address: "AbTTdKwHfXn6qmxVcesUk3g8pyeo3TZsu7zP4wVKyQ9h" }) }));
    expect([response.status, await response.json()]).toEqual([503, { error: "faucet_unavailable", message: "The Solana test network isn’t answering. Tools that use test SOL are paused. They start again by themselves when the network answers." }]);
    expect(faucet).not.toHaveBeenCalled();
  });
});

describe("what the page shows", () => {
  const load = async (body?: object) => {
    const client = await import("@/lib/test-network-client");
    if (body) client.readTestNetwork(body);
    // The store's browser side, without a browser.
    vi.doMock("@/lib/test-network-client", () => ({ ...client, useTestNetwork: () => viewOf(body) }));
    const { TestNetworkNotice } = await import("@/components/tools/TestNetworkNotice");
    return (props: object = {}) => renderToStaticMarkup(createElement(TestNetworkNotice as FunctionComponent<object>, props));
  };
  const viewOf = (body?: { testNetwork?: string; modes?: string[] }) => ({ state: body?.testNetwork ?? "up", mainnet: Boolean(body?.modes?.length) });
  afterEach(() => { vi.doUnmock("@/lib/test-network-client"); });

  it("is nothing while the network is up", async () => { expect((await load())()).toBe(""); });
  it("says that it is down or has ended, and what still works", async () => {
    const down = (await load({ testNetwork: "down", modes: ["solana-mainnet-bridge"] }))();
    expect(down).toContain("isn’t answering");
    for (const href of ["/pay", "/check", "/readiness", "/verify"]) expect(down).toContain(`href="${href}"`);
    vi.resetModules();
    const ended = (await load({ testNetwork: "ended", modes: [] }))();
    expect(ended).toContain("has ended");
    // Mainnet isn't promised when it is off as well.
    expect(ended).not.toContain('href="/pay"');
    expect(down + ended).not.toMatch(/edgenet|testnet|—/i);
  });
  it("renders every tool without a trace of it while the network is up", async () => {
    const tools = await Promise.all([
      import("@/components/tools/SandboxTool").then((m) => m.SandboxTool), import("@/components/tools/AgentSession").then((m) => m.AgentSession), import("@/components/tools/AgentTool").then((m) => m.AgentTool),
      import("@/components/tools/DirectoryTool").then((m) => m.DirectoryTool), import("@/components/tools/WalletTool").then((m) => m.WalletTool), import("@/components/tools/PlaygroundTool").then((m) => m.PlaygroundTool),
      import("@/components/Demo").then((m) => m.Demo), import("@/components/tools/StatusTool").then((m) => m.StatusTool),
    ]);
    for (const tool of tools) expect(renderToStaticMarkup(createElement(tool))).not.toMatch(/data-off|test network has ended|Tools that use test SOL|Still working/);
  });
});

describe("looking up a transaction", () => {
  const ID = "ab".repeat(32);
  /** What PQ402's /status says, or null if PQ402 can't be reached, and what the test network answers. */
  const world = (testNetwork: string | null, network: () => Response) => vi.stubGlobal("fetch", async (input: string) => {
    if (new URL(input, "https://pq402.com").origin === "https://edgenet.solana.com") return network();
    if (input !== "/api/v1/status" || testNetwork === null) throw new TypeError("Failed to fetch");
    return Response.json({ testNetwork, modes: [] }, { status: testNetwork === "up" ? 200 : 503 });
  });
  const gone = () => { throw new TypeError("Failed to fetch"); };
  const failure = async (work: () => Promise<unknown>) => work().then(() => "", (error: Error) => error.message);

  it.each([
    ["ended", /^The Solana test network has ended, so transaction IDs can’t be looked up\. You can still check a receipt in the Receipt Verifier, or paste a transaction’s bytes/],
    ["down", /^The Solana test network isn’t answering, .* Try again later\.$/],
    ["up", /^The Solana test network didn’t answer\. Try again in a moment\.$/],
  ])("says what is wrong when the network is %s, and doesn't blame the connection", async (state, expected) => {
    vi.useRealTimers();
    for (const network of [gone, () => new Response("Bad gateway", { status: 502 }), () => new Response("<html>"), () => Response.json({}), () => Response.json({ error: "gone" })]) {
      world(state, network);
      const { verifyInput, checkOnEdgenet, SAMPLE_RECEIPT } = await import("@/lib/verify-proof");
      const { lookUp, lookUpLatest } = await import("@/lib/look-up");
      const lookups = [() => verifyInput(ID), () => checkOnEdgenet(SAMPLE_RECEIPT), () => lookUp(ID), () => lookUpLatest("address")];
      for (const work of lookups) {
        const said = await failure(work);
        expect(said).toMatch(expected);
        expect(said).not.toMatch(/connection|edgenet|testnet|—/i);
      }
    }
  });
  it("mentions the connection only when PQ402 can't be reached either", async () => {
    vi.useRealTimers();
    world(null, gone);
    const { lookUp } = await import("@/lib/look-up");
    expect(await failure(() => lookUp(ID))).toContain("Check your connection");
  });
  it("passes on what the network answers, and doesn't ask PQ402", async () => {
    vi.useRealTimers();
    const { lookUp } = await import("@/lib/look-up");
    world(null, () => Response.json({ error: { code: -32602, message: "Invalid param" } }));
    expect(await failure(() => lookUp(ID))).toBe("The test network could not look that up: Invalid param");
    world(null, () => new Response("", { status: 429 }));
    expect(await failure(() => lookUp(ID))).toContain("could not look that up");
    world(null, () => Response.json({ result: null }));
    expect(await lookUp(ID)).toBeNull();
  });
  it("says that a reset can be why an ID is unknown", () => {
    expect(readFileSync(resolve(import.meta.dirname, "../src/components/tools/InspectorTool.tsx"), "utf8")).toContain("Older transactions are gone if the network was reset.");
  });
  it("is what the inspector uses, also for the latest payment, whose address comes with a 503", () => {
    const code = readFileSync(resolve(import.meta.dirname, "../src/components/tools/InspectorTool.tsx"), "utf8");
    expect(code).toContain("chain.lookUp(read.id)");
    expect(code).toContain("chain.lookUpLatest(address)");
    expect(code).not.toContain("r.ok");
  });
});

describe("the live feed", () => {
  const items = [{ id: "ab".repeat(32), mode: "solana-edgenet-pq", bytes: 7664, asset: "SOL", settledAt: "2026-12-30T00:00:00Z", link: "/inspector?tx=1" }];
  const html = async (state: string, listed: object[]) => {
    vi.resetModules();
    const client = await import("@/lib/test-network-client");
    vi.doMock("@/lib/test-network-client", () => ({ ...client, useTestNetwork: () => ({ state, mainnet: true }) }));
    vi.doMock("@/components/tools/use-live", () => ({ useLive: () => ({ data: { available: true, items: listed }, failed: false, refresh: async () => {} }) }));
    const { LiveFeed } = await import("@/components/LiveFeed");
    return renderToStaticMarkup(createElement(LiveFeed, { rows: 25 }));
  };
  afterEach(() => { vi.doUnmock("@/lib/test-network-client"); vi.doUnmock("@/components/tools/use-live"); });

  it("says why its button is off, and what became of the payments in it", async () => {
    const ended = await html("ended", items);
    expect(ended).toContain("The test network has ended, so no new test payments can be made. Its payments below settled while it was running. They can’t be looked up any more.");
    expect(ended).toContain('data-off="true"');
    expect(await html("down", items)).toContain("The test network isn’t answering, so test payments are paused. Its payments below can’t be looked up right now.");
  });
  it("speaks of payments only if there are some, and doesn't ask for a first one", async () => {
    const mainnet = [{ ...items[0], mode: "solana-mainnet-bridge", asset: "USDC" }];
    for (const listed of [[], mainnet]) expect(await html("ended", listed)).not.toMatch(/payments below|Settle the first one/);
  });
  it("shows none of it while the network is up", async () => {
    expect(await html("up", items)).not.toMatch(/has ended|isn’t answering/);
    expect(await html("up", [])).toContain("Settle the first one");
  });
});

describe("a payment the network never confirmed", () => {
  afterEach(() => { vi.doUnmock("@pq402xyz/sdk"); });
  it("isn't called failed in the demo, and its ID is there", async () => {
    const real = await vi.importActual<object>("@pq402xyz/sdk");
    const lost = () => Response.json({ error: "settlement_failed" }, { status: 402, headers: { "X-PQ402-TRANSACTION": "tx123" } });
    vi.doMock("@pq402xyz/sdk", () => ({ ...real, createPq402Client: () => ({ fetch: async () => lost() }) }));
    vi.stubGlobal("fetch", async (url: string) => (url.endsWith("faucet") ? Response.json({ signature: "s" }) : Response.json({ accepts: [{ scheme: "exact", network: "solana-edgenet-pq", amount: "1", asset: "SOL", payTo: "p" }] }, { status: 402 })));
    const { runLivePayment } = await import("@/lib/live-payment");
    const message = await runLivePayment().then(() => "", (error: Error) => error.message);
    expect(message).toMatch(/may still settle.*tx123/);
    expect(message).not.toMatch(/fail|Run it again/);
  });
});

describe("the agent while the test network is gone", () => {
  const nothing = () => {};
  const html = async (network: "mainnet" | "test", state: "up" | "down" | "ended") => {
    vi.resetModules();
    const client = await import("@/lib/test-network-client");
    vi.doMock("@/lib/test-network-client", () => ({ ...client, useTestNetwork: () => ({ state, mainnet: true }) }));
    const { AgentChatView } = await import("@/components/tools/AgentChat");
    const idle = () => Promise.resolve();
    const engine = { setBudget: nothing, send: () => Promise.resolve(true), getAnswer: idle, run: idle, tryFree: () => Promise.resolve(true), reset: nothing, setNetwork: nothing, setWallet: nothing, setAsset: nothing, setLimit: nothing, resume: idle };
    const chat = { chat: true, usedUp: false, unanswered: false, budget: { cap: 10_000_000, maxPerRequest: 5_000_000 }, session: null, certificate: null, agentAddress: null, entries: [], busy: null, messagesLeft: 8, network, mainnet: true, wallet: null, assets: ["SOL" as const], asset: "SOL" as const, limit: 200_000 };
    const out = renderToStaticMarkup(createElement(AgentChatView, { state: chat, engine }));
    vi.doUnmock("@/lib/test-network-client");
    return out;
  };
  const task = (out: string) => /<button[^>]*>(?=<span>Read Solana right now)/.exec(out)![0];
  it.each(["down", "ended"] as const)("pauses the free try and keeps Mainnet when it is %s", async (state) => {
    const real = await html("mainnet", state);
    // An outage passes, so the button stays and says why it is off. After the end there is nothing left to try.
    if (state === "down") {
      expect(real).toMatch(/<button[^>]*aria-disabled="true"[^>]*>Try it free/);
      expect(real).toContain("The Solana test network");
    } else expect(real).not.toMatch(/Try it free|test SOL/);
    expect(task(real)).toContain('aria-disabled="false"');
    const test = await html("test", state);
    if (state === "down") expect(task(test)).toContain('aria-disabled="true"');
    else expect(test).not.toMatch(/Read Solana right now|type="radio"/);
    expect(test).toContain("Connect wallet");
  });
  it("shows no trace of it while the network is up", async () => {
    const out = await html("mainnet", "up");
    expect(out).not.toMatch(/isn’t answering|has ended/);
    expect(out).not.toMatch(/aria-disabled="true"[^>]*>Try it free/);
  });
});
