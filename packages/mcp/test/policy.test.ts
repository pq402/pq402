import { execFile, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCommand } from "../src/commands.js";
import { loadConfig, type Config, type PolicyConfig } from "../src/config.js";
import { place, takeLock } from "../src/lock.js";
import { sellerOf, ServerPolicy } from "../src/policy.js";
import { createServer, type Io } from "../src/server.js";
import { makeBackend, type Backend } from "./backend.js";

const SHOP = "https://shop.test/report";
const OTHER = "https://other.test/report";
const bin = fileURLToPath(new URL("../dist/bin.js", import.meta.url));
const run = promisify(execFile);

/** Everything is in here. Nothing in these tests may touch the real home folder. */
let root: string;
let dir: string;
let backend: Backend;
let logs: string[];
let open: Client[];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pq402-policy-"));
  dir = join(root, "policy");
  backend = makeBackend();
  logs = [];
  open = [];
});
afterEach(async () => {
  await Promise.all(open.map((client) => client.close()));
  rmSync(root, { recursive: true, force: true });
  vi.useRealTimers();
});

const log = (message: string) => void logs.push(message);

async function connect(rules: Partial<PolicyConfig> | null, config: Partial<Config> = {}, createGuard?: Io["createGuard"]): Promise<Client> {
  const server = createServer(
    { maxLamports: 10_000_000, keyDir: join(root, "keys"), ...(rules && { policy: { dir, ...rules } }), ...config },
    { fetch: async (input, init) => backend.handle(new Request(input, init)), log, createGuard },
  );
  const client = new Client({ name: "test", version: "1" });
  const [here, there] = InMemoryTransport.createLinkedPair();
  await server.connect(there);
  await client.connect(here);
  await client.listTools();
  open.push(client);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
  return {
    isError: result.isError ?? false,
    text: result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n"),
    data: (result.structuredContent ?? {}) as Record<string, unknown> & { outcome?: string; blocked?: { code: string; signed: boolean } },
  };
}
const pay = (client: Client, url = SHOP, args: object = {}) => call(client, "pq402_pay_edgenet", { url, ...args });
const code = async (paid: ReturnType<typeof pay>) => (await paid).data.blocked?.code ?? (await paid).data.outcome;
const status = async (client: Client) => (await call(client, "pq402_policy_status")).data;
/** What a person does in a terminal. */
async function person(answer: string, isTTY = true): Promise<string> {
  const input = Object.assign(new PassThrough(), { isTTY });
  const output = new PassThrough();
  input.end(answer);
  await runCommand("resume", { PQ402_POLICY_DIR: dir }, { input, output });
  return String(output.read());
}

describe("the settings", () => {
  const all = { PQ402_MAX_LAMPORTS_PER_DAY: "5000", PQ402_MAX_LAMPORTS_PER_SELLER_PER_DAY: "2000", PQ402_EXPIRES_AT: "2027-01-31T18:00:00+01:00", PQ402_FREEZE_AFTER: "3" };

  it("change nothing without a rule, and keep the state next to the wallets", () => {
    expect(loadConfig({})).not.toHaveProperty("policy");
    expect(loadConfig({ ...all, PQ402_POLICY_DIR: dir }).policy).toEqual({ dir, maxLamportsPerDay: 5000, maxLamportsPerSellerPerDay: 2000, expiresAt: "2027-01-31T18:00:00+01:00", freezeAfter: 3 });
    expect(loadConfig({ PQ402_FREEZE_AFTER: "1" }).policy).toEqual({ dir: expect.stringMatching(/\.pq402.policy$/), freezeAfter: 1 });
  });

  it.each([
    ...["PQ402_MAX_LAMPORTS_PER_DAY", "PQ402_MAX_LAMPORTS_PER_SELLER_PER_DAY", "PQ402_FREEZE_AFTER"].flatMap((name) => ["", " ", "0", "-1", "1.5", "1e6", "none", "${LIMIT}", "99999999999999999999"].map((value) => [name, value])),
    ...["", "tomorrow", "2027-01-31", "2027-01-31T18:00:00", "2027-02-30T00:00:00Z", "2027-13-01T00:00:00Z", "2027-01-31T25:00:00Z", "1800000000"].map((value) => ["PQ402_EXPIRES_AT", value]),
    ["PQ402_POLICY_DIR", "~/policy"], ["PQ402_POLICY_DIR", ""],
  ])("refuse %s=%j", (name, value) => {
    const others: Record<string, string> = { ...all };
    expect(() => loadConfig({ ...others, [name]: value })).toThrow(name);
  });

  it("refuse a folder without a rule", () => {
    expect(() => loadConfig({ PQ402_POLICY_DIR: dir })).toThrow("does nothing without a spending rule");
  });
});

describe("spending rules", () => {
  it("add no tools and no files unless they are set", async () => {
    const client = await connect(null);
    expect((await client.listTools()).tools.map(({ name }) => name)).toHaveLength(5);
    expect((await pay(client)).data.outcome).toBe("paid");
    expect(existsSync(dir)).toBe(false);
  });

  it("add one tool that only reads and one that only stops, and no way to resume", async () => {
    const { tools } = await (await connect({ freezeAfter: 1 })).listTools();
    const added = Object.fromEntries(tools.slice(5).map(({ name, annotations: a }) => [name, [a?.readOnlyHint, a?.destructiveHint, a?.idempotentHint, a?.openWorldHint]]));
    expect(added).toEqual({ pq402_policy_status: [true, false, true, false], pq402_stop_payments: [false, false, true, false] });
    for (const tool of tools.slice(5)) {
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(tool.description).toContain("Only a person can resume payments");
    }
    expect(tools.map(({ name }) => name).join()).not.toContain("resume");
    expect(tools.find(({ name }) => name === "pq402_pay_edgenet")!.description!.length).toBeLessThan(1_300);
  });

  it("allow a daily limit to the last lamport, also after a restart", async () => {
    const rules = { maxLamportsPerDay: 2000 };
    expect(await code(pay(await connect(rules)))).toBe("paid");
    expect(await code(pay(await connect(rules), OTHER))).toBe("paid");
    const blocked = await pay(await connect(rules));
    expect(blocked.isError).toBe(true);
    expect(blocked.data).toMatchObject({ outcome: "blocked", payment: null, receipt: null, blocked: { code: "over_day_limit", amount: "1000", signed: false } });
    expect(blocked.text).toContain("Nothing was signed, and nothing was paid.");
    expect(blocked.text).toContain("PQ402_MAX_LAMPORTS_PER_DAY");
    expect(backend.chain.landed).toHaveLength(2);
    expect(await status(open[0]!)).toMatchObject({ state: "active", blocked: 1, limits: [{ seller: null, limit: "2000", used: "2000", remaining: "0" }] });
  });

  it("limit each seller by itself", async () => {
    const client = await connect({ maxLamportsPerSellerPerDay: 1000 });
    expect(await code(pay(client))).toBe("paid");
    expect(await code(pay(client))).toBe("over_seller_limit");
    expect(await code(pay(client, "https://shop.test/other-page"))).toBe("over_seller_limit");
    expect(await code(pay(client, OTHER))).toBe("paid");
    expect(await status(client)).toMatchObject({ maxLamportsPerSellerPerDay: "1000" });
  });

  it("take every spelling of one server for one seller, also what an older version saved", async () => {
    const same = [
      ["https://shop.test", "https://SHOP.test/a", "https://shop.test./b", "https://shop.test:443/c"],
      ["http://localhost:4020", "http://localhost:4020/a", "http://127.0.0.1:4020/", "http://[::1]:4020/", "http://sub.localhost.:4020/", "http://127.1:4020/"],
    ];
    for (const [seller, ...urls] of same) for (const url of urls) expect([url, sellerOf(url)]).toEqual([url, seller]);
    const different = ["https://shop.test", "https://www.shop.test", "https://shop.test:8443", "https://localhost.shop.test", "https://127.0.0.1.shop.test", "http://localhost:4020", "http://localhost:4021", "https://localhost:4020"];
    expect(new Set(different.map(sellerOf)).size).toBe(different.length);

    // As 0.11.1 wrote it.
    const entry = (id: string, seller: string) => ({ id, at: Date.now(), sent: true, seller, network: "test", asset: "SOL", amount: "1000" });
    mkdirSync(dir, { mode: 0o700 });
    writeFileSync(join(dir, "state.json"), JSON.stringify({ version: 1, stopped: false, frozen: false, blocked: 0, entries: [entry("1", "https://shop.test."), entry("2", "https://shop.test"), entry("3", "http://127.0.0.1:4020")] }));
    const client = await connect({ maxLamportsPerSellerPerDay: 3000 });
    const used = async () => ((await status(client)).limits as Array<{ seller: string; used: string }>).map((line) => [line.seller, line.used]);
    expect(await used()).toEqual([["https://shop.test", "2000"], ["http://localhost:4020", "1000"]]);
    expect(await code(pay(client, "https://shop.test./report"))).toBe("paid");
    expect(await code(pay(client))).toBe("over_seller_limit");
    expect(await code(pay(client, "https://shop.test./report"))).toBe("over_seller_limit");
    expect(await used()).toEqual([["https://shop.test", "3000"], ["http://localhost:4020", "1000"]]);
    // An older server that shares the folder still finds every spelling that it counts, with the new payment.
    const saved = JSON.parse(readFileSync(join(dir, "state.json"), "utf8")) as { entries: Array<{ seller: string }> };
    expect(saved.entries.map((line) => line.seller)).toEqual(["https://shop.test.", "https://shop.test", "http://127.0.0.1:4020", "https://shop.test."]);
  });

  it("count a payment without proof, and give back one that was never sent", async () => {
    const client = await connect({ maxLamportsPerDay: 1000 }, { qavviMaxLamports: 1000 }, () => () => Promise.reject(new Error("no review")));
    expect(await code(pay(client))).toBe("qavvi_review_failed");
    expect(await status(client)).toMatchObject({ limits: [{ used: "0" }] });
    backend.tamper = () => {
      throw new TypeError("fetch failed");
    };
    const plain = await connect({ maxLamportsPerDay: 1000 });
    expect(await code(pay(plain))).toBe("unproven");
    expect(await code(pay(plain))).toBe("over_day_limit");
    expect(existsSync(join(dir, "lock"))).toBe(false);
  });

  it("end at their date, before a wallet is funded", async () => {
    const client = await connect({ expiresAt: "2026-01-01T00:00:00Z" });
    expect(await code(pay(client))).toBe("policy_expired");
    expect(await status(client)).toMatchObject({ state: "expired" });
    expect(backend.requests).toEqual(["GET https://shop.test/report"]);
  });

  it("freeze after blocked payments in a row, count the limit for one payment, and stay frozen after a restart", async () => {
    const rules = { maxLamportsPerDay: 1000, freezeAfter: 2 };
    const client = await connect(rules);
    // A lower limit of the model's own is a question about the price, not a blocked payment.
    for (let i = 0; i < 3; i += 1) expect((await pay(client, SHOP, { maxLamports: 1 })).isError).toBe(true);
    expect(await status(client)).toMatchObject({ blocked: 0 });
    expect((await pay(client, "https://shop.test/expensive")).text).toContain("PQ402_MAX_LAMPORTS");
    expect(await status(client)).toMatchObject({ state: "active", blocked: 1 });
    expect(await code(pay(client))).toBe("paid");
    expect(await status(client)).toMatchObject({ blocked: 0 });
    expect(await code(pay(client))).toBe("over_day_limit");
    expect(await code(pay(client))).toBe("over_day_limit");
    const later = await connect({ ...rules, maxLamportsPerDay: 9000 });
    expect(await code(pay(later))).toBe("policy_frozen");
    expect(await status(later)).toMatchObject({ state: "frozen" });

    expect(await person("resume\n")).toContain("allowed again");
    expect(await code(pay(later))).toBe("paid");
    expect(await status(later)).toMatchObject({ state: "active", limits: [{ used: "2000" }] });
  });
});

describe("a stop", () => {
  it("holds for every server until a person resumes", async () => {
    const [one, two] = [await connect({ maxLamportsPerDay: 9000 }), await connect({ freezeAfter: 5 })];
    expect((await call(one, "pq402_stop_payments")).data).toEqual({ stopped: true, saved: true });
    expect((await call(two, "pq402_stop_payments")).isError).toBe(false);
    // The person gets the command in the log. The model never does.
    expect(logs.join()).toContain("@pq402xyz/mcp resume");
    for (const client of [one, two, await connect({ freezeAfter: 1 })]) {
      const { data, text } = await pay(client);
      expect(data.blocked).toMatchObject({ code: "policy_stopped", amount: null, signed: false });
      expect(text).toContain("Only a person can resume");
      expect(JSON.stringify([await client.listTools(), await call(client, "pq402_policy_status"), await call(client, "pq402_stop_payments"), text])).not.toMatch(/mcp resume|npx/);
      expect(await status(client)).toMatchObject({ state: "stopped" });
    }
    expect(backend.requests.join()).not.toContain("faucet");

    for (const answer of ["", "yes\n"]) await expect(person(answer)).rejects.toThrow("Nothing was changed");
    await expect(person("resume\n", false)).rejects.toThrow("Only a person can resume");
    expect(await code(pay(one))).toBe("policy_stopped");
    await person("resume\n");
    expect(await code(pay(one))).toBe("paid");
    expect(await person("resume\n")).toContain("aren't stopped or frozen");
  });

  it("made while a person is asked to resume stays, and so does the freeze", async () => {
    const client = await connect({ maxLamportsPerDay: 1, freezeAfter: 1 });
    /** Someone stops payments again once the prompt is there. */
    const resumeWithStop = async () => {
      const input = Object.assign(new PassThrough(), { isTTY: true });
      const output = new PassThrough();
      const resumed = runCommand("resume", { PQ402_POLICY_DIR: dir }, { input, output });
      resumed.catch(() => undefined);
      await vi.waitFor(() => expect(String(output.read() ?? "")).toContain("Type resume"));
      await call(client, "pq402_stop_payments");
      input.end("resume\n");
      await resumed;
    };
    expect(await code(pay(client))).toBe("over_day_limit");
    for (const before of ["frozen", "stopped"]) {
      expect(await status(client)).toMatchObject({ state: before });
      await expect(resumeWithStop()).rejects.toThrow("Payments were stopped again");
      expect(await status(client)).toMatchObject({ state: "stopped" });
    }
    expect(JSON.parse(readFileSync(join(dir, "state.json"), "utf8"))).toMatchObject({ frozen: true });
    // The second stop took the place of the first.
    expect(readdirSync(dir).sort()).toEqual(["state.json", expect.stringMatching(/^stopped\.[0-9a-f-]{36}$/)]);
    await person("resume\n");
    expect(await status(client)).toMatchObject({ state: "active" });
    expect(readdirSync(dir)).toEqual(["state.json"]);
  });

  it.each([["before the freeze ends", 1], ["after the freeze ended", 2]])("made during a resume, %s, stays too", async (_name, moment) => {
    const policy = new ServerPolicy({ dir, freezeAfter: 1 }, log);
    await policy.stop();
    const seen = policy.stops();
    const real = policy.stops.bind(policy);
    let looks = 0;
    let newer: Promise<void> | undefined;
    vi.spyOn(policy, "stops").mockImplementation(() => {
      const now = real();
      if ((looks += 1) === moment) newer = new ServerPolicy({ dir, freezeAfter: 1 }, log).stop();
      return now;
    });
    // Where the last look comes too early to see the newer one, that one still holds.
    await policy.resume(seen).catch((error: unknown) => expect(String(error)).toContain("Payments were stopped again"));
    await newer;
    expect(looks).toBe(2);
    expect(await policy.status()).toMatchObject({ state: "stopped" });
    expect(real()).toHaveLength(1);
    expect(real()).not.toEqual(seen);
  });

  it("isn't lost if a resume fails, or if two come at once", async () => {
    const policy = new ServerPolicy({ dir, freezeAfter: 1 }, log);
    await policy.stop();
    const seen = policy.stops();
    writeFileSync(join(dir, "state.json"), "{");
    await expect(policy.resume(seen)).rejects.toMatchObject({ code: "policy_unavailable" });
    expect(policy.stops()).toEqual(seen);
    await Promise.all(Array.from({ length: 20 }, () => policy.stop()));
    expect(policy.stops()).not.toEqual([]);
    // One old enough to be tidied away, if it were a leftover.
    for (const name of policy.stops()) utimesSync(join(dir, name), 0, 0);
    await (await takeLock(dir, 1000))!.release();
    expect(await code(pay(await connect({ freezeAfter: 1 })))).toBe("policy_unavailable");
    expect(policy.stops()).not.toEqual([]);
  });

  it("holds if its file is a link to nowhere, and never writes through a link", async () => {
    const client = await connect({ freezeAfter: 9 });
    mkdirSync(dir, { mode: 0o700 });
    symlinkSync(join(root, "nowhere"), join(dir, "stopped"));
    expect(await code(pay(client))).toBe("policy_stopped");
    const kept = join(root, "kept");
    writeFileSync(kept, "keep");
    await person("resume\n");
    expect(readdirSync(dir)).toEqual(["state.json"]);
    symlinkSync(kept, join(dir, "stopped"));
    expect((await call(client, "pq402_stop_payments")).data).toMatchObject({ saved: true });
    expect(readFileSync(kept, "utf8")).toBe("keep");
    const files = readdirSync(dir).sort();
    expect(files).toEqual(["state.json", expect.stringMatching(/^stopped\.[0-9a-f-]{36}$/)]);
    expect(statSync(join(dir, files[1]!)).mode & 0o777).toBe(0o600);
  });

  it("typed in a terminal says which apps it doesn't reach, and warns about a folder that nobody used", async () => {
    const stop = async (folder: string) => {
      const output = new PassThrough();
      await runCommand("stop", { PQ402_POLICY_DIR: folder }, { input: new PassThrough(), output });
      return String(output.read());
    };
    await pay(await connect({ freezeAfter: 9 }));
    const known = await stop(dir);
    const unknown = await stop(join(root, "typo"));
    for (const text of [known, unknown]) expect(text).toMatch(/does NOT stop an app without spending rules, or one that sets another PQ402_POLICY_DIR/);
    expect(known).toMatch(/^Payments are stopped/);
    expect(unknown).toMatch(/^WARNING: probably nothing was stopped/);
    expect(unknown).not.toContain("Payments are stopped");
  });

  it("works during a review, which is after the money was held", async () => {
    const stopper = await connect({ freezeAfter: 1 });
    const client = await connect({ maxLamportsPerDay: 1000 }, { qavviMaxLamports: 1000 }, () => async () => {
      await call(stopper, "pq402_stop_payments");
    });
    const { data, text } = await pay(client);
    expect(data.blocked).toMatchObject({ code: "policy_stopped", amount: "1000", signed: true });
    expect(text).toContain("Nothing was sent, and nothing was paid.");
    expect(backend.chain.landed).toEqual([]);
    expect(await status(client)).toMatchObject({ limits: [{ used: "0" }] });
  });

  it("while a seller stalls leaves that payment counted once, also after a restart", async () => {
    const client = await connect({ maxLamportsPerDay: 1000 });
    const stopper = await connect({ freezeAfter: 1 });
    let left!: () => void;
    let answer!: () => void;
    const leaves = new Promise<void>((resolve) => (left = resolve));
    const answers = new Promise<void>((resolve) => (answer = resolve));
    backend.tamper = async () => {
      left();
      await answers;
      throw new TypeError("fetch failed");
    };
    const paying = code(pay(client));
    await leaves;
    expect((await call(stopper, "pq402_stop_payments")).data).toMatchObject({ saved: true });
    answer();
    expect(await paying).toBe("unproven");
    const restarted = await connect({ maxLamportsPerDay: 1000 });
    expect(await status(restarted)).toMatchObject({ state: "stopped", limits: [{ used: "1000" }] });
    await person("resume\n");
    expect(await code(pay(restarted))).toBe("over_day_limit");
    expect(await status(restarted)).toMatchObject({ state: "active", limits: [{ used: "1000" }] });
  });

  it("isn't needed after a cancel during a review, which gives back the money and the lock", async () => {
    const abort = new AbortController();
    let passed!: () => void;
    const passes = new Promise<void>((resolve) => (passed = resolve));
    const client = await connect({ maxLamportsPerDay: 1000 }, { qavviMaxLamports: 1000 }, () => async () => {
      expect(existsSync(join(dir, "lock"))).toBe(true);
      abort.abort();
      // Until the server has heard of it.
      await passes;
    });
    const paying = client.callTool({ name: "pq402_pay_edgenet", arguments: { url: SHOP } }, undefined, { signal: abort.signal });
    await expect(paying).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 20));
    passed();
    await vi.waitFor(() => expect(existsSync(join(dir, "lock"))).toBe(false));
    expect(backend.chain.landed).toEqual([]);
    const next = await connect({ maxLamportsPerDay: 1000 });
    expect(await status(next)).toMatchObject({ limits: [{ used: "0" }] });
    expect(await code(pay(next))).toBe("paid");
    expect(await code(pay(next))).toBe("over_day_limit");
  });

  it("works with a damaged state, and at least here if it can't be saved", async () => {
    mkdirSync(dir, { mode: 0o700 });
    writeFileSync(join(dir, "state.json"), "{");
    const client = await connect({ freezeAfter: 1 });
    expect((await call(client, "pq402_stop_payments")).data).toMatchObject({ saved: true });
    rmSync(dir, { recursive: true });
    writeFileSync(dir, "not a folder");
    const failed = await call(client, "pq402_stop_payments");
    expect([failed.isError, failed.data]).toEqual([true, { stopped: true, saved: false }]);
    rmSync(dir);
    expect(await code(pay(client))).toBe("policy_stopped");
    expect(await code(pay(await connect({ freezeAfter: 1 })))).toBe("paid");
  });
});

describe("the state", () => {
  it("is private and replaced as a whole", async () => {
    await pay(await connect({ maxLamportsPerDay: 5000 }));
    expect(readdirSync(dir)).toEqual(["state.json"]);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, "state.json")).mode & 0o777).toBe(0o600);
    chmodSync(dir, 0o755);
    expect(await code(pay(open[0]!))).toBe("policy_unavailable");
    expect(logs.join()).toContain("Other users can open");
  });

  it.each(["", "{", "null", "[]", "{}", '{"version":99}', "\0\0\0"])("blocks every payment if it is damaged: %j", async (content) => {
    const client = await connect({ maxLamportsPerDay: 5000 });
    expect(await code(pay(client))).toBe("paid");
    writeFileSync(join(dir, "state.json"), content);
    const { data, text } = await pay(client);
    expect(data.blocked).toMatchObject({ code: "policy_unavailable" });
    expect(text).not.toContain(dir);
    expect(logs.join()).toContain(`Look at ${join(dir, "state.json")}`);
    expect(await call(client, "pq402_policy_status")).toMatchObject({ isError: true, data: { state: "unavailable" } });
    expect(readFileSync(join(dir, "state.json"), "utf8")).toBe(content);
    expect(backend.chain.landed).toHaveLength(1);
    await expect(person("resume\n")).rejects.toThrow("If you delete state.json");
  });
});

describe("the folder", () => {
  const unavailable = { isError: true, data: { state: "unavailable" } };
  const problem = async (client: Client) => (await status(client)).state;

  it.runIf(process.platform !== "win32")("isn't called active if no payment could use it", async () => {
    const client = await connect({ maxLamportsPerDay: 5000 });
    // It doesn't exist yet. The status leaves it so.
    expect(await problem(client)).toBe("active");
    expect(existsSync(dir)).toBe(false);
    chmodSync(root, 0o500);
    expect(await call(client, "pq402_policy_status")).toMatchObject(unavailable);
    chmodSync(root, 0o700);
    expect(await code(pay(client))).toBe("paid");
    for (const mode of [0o755, 0o500, 0o600]) {
      chmodSync(dir, mode);
      const shown = await call(client, "pq402_policy_status");
      expect([mode, shown]).toMatchObject([mode, unavailable]);
      expect(shown.text).toContain("so nothing is paid");
      expect([mode, await code(pay(client))]).toEqual([mode, "policy_unavailable"]);
      // Deleting the state wouldn't help, and would forget what was spent.
      await expect(person("resume\n")).rejects.toThrow(/^The state of the spending rules can't be read or written$/);
      chmodSync(dir, 0o700);
      expect(await problem(client)).toBe("active");
    }
  });

  it("isn't called active while an old lock is stuck in it, but is during a payment", async () => {
    const client = await connect({ maxLamportsPerDay: 5000 });
    mkdirSync(dir, { mode: 0o700 });
    const file = join(dir, "lock");
    writeFileSync(file, JSON.stringify({ pid: process.ppid, place: place(), id: "x" }));
    expect(await problem(client)).toBe("active");
    utimesSync(file, 0, 0);
    expect(await call(client, "pq402_policy_status")).toMatchObject(unavailable);
    expect(logs.join()).toContain("another process holds the lock");
    // The next payment clears one whose process has ended.
    const { pid } = spawnSync(process.execPath, ["-e", ""]);
    writeFileSync(file, JSON.stringify({ pid, place: place(), id: "x" }));
    utimesSync(file, 0, 0);
    expect(await problem(client)).toBe("active");
    expect(await code(pay(client))).toBe("paid");
  });

  it("starts from zero in a running server once a person deletes the state", async () => {
    const client = await connect({ maxLamportsPerDay: 1000 });
    expect(await code(pay(client))).toBe("paid");
    expect(await code(pay(client))).toBe("over_day_limit");
    rmSync(join(dir, "state.json"));
    expect(await code(pay(client))).toBe("paid");
  });
});

describe("the lock", () => {
  const payment = { seller: "https://shop.test", network: "test" as const, asset: "SOL", amount: 1000n };
  beforeEach(() => mkdirSync(dir, { mode: 0o700 }));
  const lockOf = (over: object) => writeFileSync(join(dir, "lock"), JSON.stringify({ pid: process.pid, place: place(), id: "x", ...over }));

  it("is held until the payment leaves, and another server waits or refuses", async () => {
    const rules = { dir, maxLamportsPerDay: 1000 };
    const hold = await new ServerPolicy(rules, log).reserve(payment);
    await expect(new ServerPolicy(rules, log, 60).reserve(payment)).rejects.toMatchObject({ code: "policy_unavailable", message: expect.stringContaining("or one was killed while it did") });
    const waiting = new ServerPolicy(rules, log).reserve(payment);
    hold.confirm();
    await hold.release();
    await (await waiting).sent();
    await expect(new ServerPolicy(rules, log).reserve(payment)).rejects.toMatchObject({ code: "over_day_limit" });
    expect(readdirSync(dir)).toEqual(["state.json"]);
  });

  it("lets nothing leave once somebody deleted it", async () => {
    const hold = await new ServerPolicy({ dir, maxLamportsPerDay: 1000 }, log).reserve(payment);
    rmSync(join(dir, "lock"));
    expect(() => hold.confirm()).toThrow(expect.objectContaining({ code: "policy_unavailable" }));
    await hold.release();
  });

  it("of a process that ended is removed, once, by one of many", async () => {
    const { pid } = spawnSync(process.execPath, ["-e", ""]);
    lockOf({ pid });
    // On a busy computer, clearing the old lock alone can take most of a second.
    const locks = await Promise.all(Array.from({ length: 8 }, () => takeLock(dir, 3_000)));
    expect(locks.filter(Boolean)).toHaveLength(1);
    await locks.find(Boolean)!.release();
    lockOf({});
    expect(await takeLock(dir, 10_000)).not.toBeNull();
  });

  /** Runs takeLock and release in a process of its own, which is killed at step `kill`. Returns whether it was. */
  async function killedAt(dir: string, kill: number): Promise<boolean> {
    const lock = JSON.stringify(new URL("../src/lock.ts", import.meta.url).href);
    const code = `
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      let step = 0;
      const point = () => { if (++step === ${kill}) { process.kill(process.pid, "SIGKILL"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); } };
      const around = (object, name) => { const real = object[name].bind(object); object[name] = async (...args) => { point(); const result = await real(...args); point(); return result; }; };
      for (const name of ["link", "rm", "readdir", "readFile"]) around(fs.promises, name);
      const open = fs.promises.open;
      fs.promises.open = async (...args) => { point(); const handle = await open(...args); for (const name of ["writeFile", "sync", "close"]) around(handle, name); point(); return handle; };
      syncBuiltinESMExports();
      const { takeLock } = await import(${lock});
      await (await takeLock(${JSON.stringify(dir)}, 20_000)).release();`;
    const args = ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", code];
    const failed = await run(process.execPath, args).then(() => null, (error: { signal?: string; stderr?: string }) => error);
    if (failed?.signal === "SIGKILL") return true;
    expect(failed).toBeNull();
    return false;
  }

  it.each([["taken", 0], ["cleared after a kill", 1], ["cleared after a kill of the one that cleared it", 2]])("is never stuck after a kill at any step while it is %s", async (_name, dead) => {
    const { pid } = spawnSync(process.execPath, ["-e", ""]);
    const owned = (id: string) => JSON.stringify({ pid, place: place(), id });
    /** Kills one process at this step, in a folder of its own, and returns whether it got that far. */
    const survives = async (step: number) => {
      const own = join(dir, String(step));
      mkdirSync(own, { mode: 0o700 });
      if (dead > 0) writeFileSync(join(own, "lock"), owned("a"));
      if (dead > 1) writeFileSync(join(own, "lock.clearing.a"), owned("b"));
      const killed = await killedAt(own, step);
      const next = await takeLock(own, 20_000);
      expect([step, next?.held()]).toEqual([step, true]);
      await next!.release();
      // Killed before it wrote its name, a draft is only known by its age.
      for (const name of readdirSync(own)) {
        expect([name, readFileSync(join(own, name), "utf8")]).toEqual([expect.stringMatching(/^lock\.[0-9a-f-]{36}$/), ""]);
        utimesSync(join(own, name), 0, 0);
      }
      await (await takeLock(own, 20_000))!.release();
      expect(readdirSync(own)).toEqual([]);
      return killed;
    };
    // Several at a time, until one runs to its end without being killed.
    let steps = 0;
    for (let killed = true; killed; ) {
      const results = await Promise.all(Array.from({ length: 6 }, () => survives((steps += 1))));
      killed = results.every(Boolean);
    }
    expect(steps).toBeGreaterThan(12);
  }, 120_000);

  it("leaves nothing behind if it can't be written, and says so if there are no hard links", async () => {
    chmodSync(dir, 0o500);
    await expect(takeLock(dir, 50)).rejects.toThrow("EACCES");
    chmodSync(dir, 0o700);
    vi.resetModules();
    vi.doMock("node:fs/promises", async (original) => ({ ...(await original<object>()), link: () => Promise.reject(Object.assign(new Error("no"), { code: "ENOTSUP" })) }));
    const { takeLock: without } = await import("../src/lock.js");
    vi.doUnmock("node:fs/promises");
    await expect(without(dir, 50)).rejects.toThrow("has no hard links");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("is never taken from a process that runs, is on another computer, or can't be read", async () => {
    for (const owner of [{ pid: process.ppid }, { pid: 2 ** 30, place: "another computer" }]) {
      lockOf(owner);
      expect(await takeLock(dir, 60)).toBeNull();
    }
    writeFileSync(join(dir, "lock"), "");
    expect(await takeLock(dir, 60)).toBeNull();
  });
});

describe("the built server", () => {
  let http: Server;
  let origin: string;
  beforeEach(async () => {
    backend = makeBackend("local-sim");
    http = createHttpServer((req, res) => {
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const body = chunks.length ? Buffer.concat(chunks) : undefined;
        const response = await backend.handle(new Request(`${origin}${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, body }));
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
      })();
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  });
  afterEach(() => void http.close());

  // HOME too, so that a mistake here can't reach the real folder.
  const env = (more: Record<string, string>) => ({ HOME: root, USERPROFILE: root, PQ402_KEY_DIR: join(root, "keys"), ...more });
  async function start(more: Record<string, string>): Promise<Client> {
    const transport = new StdioClientTransport({ command: process.execPath, args: [bin], env: env(more), stderr: "pipe" });
    transport.stderr?.on("data", (data) => logs.push(String(data)));
    const client = new Client({ name: "test", version: "1" });
    await client.connect(transport);
    open.push(client);
    return client;
  }

  it("shares one limit between processes that pay at the same time", async () => {
    const rules = { PQ402_POLICY_DIR: dir, PQ402_MAX_LAMPORTS_PER_DAY: "5000" };
    const servers = await Promise.all([start(rules), start(rules), start(rules)]);
    expect(logs.join("")).toContain("spending rules: 5000 lamports in 24 hours");
    const outcomes = await Promise.all(servers.flatMap((client) => Array.from({ length: 4 }, () => code(pay(client, `${origin}/protected`)))));
    expect(outcomes.filter((outcome) => outcome === "paid")).toHaveLength(5);
    expect(outcomes.filter((outcome) => outcome === "over_day_limit")).toHaveLength(7);
    expect(backend.chain.landed).toHaveLength(5);

    await run(process.execPath, [bin, "stop"], { env: env({ PQ402_POLICY_DIR: dir }) });
    for (const client of servers) expect(await code(pay(client, `${origin}/protected`))).toBe("policy_stopped");
  });

  it("keeps its state in the home folder by default, and only a terminal can resume", async () => {
    const client = await start({ PQ402_FREEZE_AFTER: "2" });
    await call(client, "pq402_stop_payments");
    expect(readdirSync(join(root, ".pq402", "policy"))).toEqual([expect.stringMatching(/^stopped\.[0-9a-f-]{36}$/)]);
    const resuming = run(process.execPath, [bin, "resume"], { env: env({}) });
    resuming.child.stdin!.end("resume\n");
    await expect(resuming).rejects.toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining("Only a person can resume") });
    expect(await status(client)).toMatchObject({ state: "stopped" });
  });

  it.each([["PQ402_MAX_LAMPORTS_PER_DAY", ""], ["PQ402_FREEZE_AFTER", "0"], ["PQ402_EXPIRES_AT", "soon"]] as const)("doesn't start with %s=%j", async (name, value) => {
    await expect(run(process.execPath, [bin], { env: env({ [name]: value }) })).rejects.toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining(`pq402-mcp: ${name} must be`) });
  });
});
