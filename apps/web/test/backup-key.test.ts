import { afterEach, describe, expect, it, vi } from "vitest";
import { base58Decode, base58Encode, isOnCurve } from "@pq402xyz/sdk";
import { ed25519 } from "../../../packages/sdk/node_modules/@noble/curves/ed25519.js";
import { readBackupKey, registryAddress, registryProgram } from "@/lib/backup-key";
import { checkExposure, type Rpc } from "@/lib/exposure";
import { gradeOf } from "@/lib/risk-grade";
import { planFor } from "@/lib/check-plan";
import { backupKeys, withHistory } from "@/content/check";

const key = (n: number) => base58Encode(ed25519.getPublicKey(new Uint8Array(32).fill(n)));
const wallet = key(1), other = key(2), PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const SYSTEM = "11111111111111111111111111111111";
const { address: registry, bump } = registryAddress(wallet, PROGRAM);

/** The 74 bytes of docs/PROTOCOL.md: version, bump, wallet, root, updated_slot. */
function bytes({ version = 1, at = bump, owner = wallet, root = 9, length = 74 } = {}) {
  const data = Buffer.alloc(74);
  data[0] = version; data[1] = at; data.set(base58Decode(owner), 2); data.fill(root, 34, 66); data.writeBigUInt64LE(5n, 66);
  return Buffer.concat([data, Buffer.alloc(8)]).subarray(0, length);
}
const account = (data = bytes(), owner = PROGRAM) => ({ lamports: 520_150, owner, executable: false, data: [data.toString("base64"), "base64"] });
const answers = (value: unknown): Rpc => async () => ({ value });
const read = (value: unknown) => readBackupKey(wallet, answers(value), PROGRAM);

afterEach(() => vi.unstubAllEnvs());

describe("backup keys in Solana's registry", () => {
  it("derives the registry address as Solana does", () => {
    // Worked out by a separate implementation that also gives the address of Raydium's pool authority on Mainnet.
    expect({ wallet, registry, bump }).toEqual({ wallet: "AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9", registry: "9g9WVRtrT2ZTC4DjJrxCVxFF3hrHB6uUtNR4mwdQw52i", bump: 254 });
    expect(isOnCurve(base58Decode(registry))).toBe(false);
  });
  it("asks nothing until a real program ID is set", async () => {
    const rpc = vi.fn<Rpc>();
    for (const value of ["", "  ", "not an address", SYSTEM]) {
      vi.stubEnv("PQ402_KEY_REGISTRY_PROGRAM_ID", value);
      expect(registryProgram()).toBeNull();
      expect(await readBackupKey(wallet, rpc)).toBe("not_open");
    }
    expect(rpc).not.toHaveBeenCalled();
    vi.stubEnv("PQ402_KEY_REGISTRY_PROGRAM_ID", ` ${PROGRAM} `);
    expect(registryProgram()).toBe(PROGRAM);
  });
  it("reads the wallet's own account", async () => {
    const rpc = vi.fn<Rpc>(answers(account()));
    expect(await readBackupKey(wallet, rpc, PROGRAM)).toBe("registered");
    expect(rpc).toHaveBeenCalledExactlyOnceWith("getAccountInfo", [registry, { encoding: "base64", commitment: "confirmed" }]);
  });
  it("finds none without an account, or when someone only sent SOL to its address", async () => {
    expect(await read(null)).toBe("none");
    expect(await read(account(Buffer.alloc(0), SYSTEM))).toBe("none");
  });
  it.each([
    ["another program's account", account(bytes(), other)], ["another wallet", account(bytes({ owner: other }))], ["another version", account(bytes({ version: 2 }))],
    ["an uninitialized account", account(bytes({ version: 0 }))], ["another bump", account(bytes({ at: bump - 1 }))], ["an empty root", account(bytes({ root: 0 }))],
    ["too few bytes", account(bytes({ length: 73 }))], ["too many bytes", account(bytes({ length: 75 }))], ["no data", { ...account(), data: null }], ["no answer", undefined],
  ])("never takes %s for a registration", async (_, value) => expect(await read(value)).toBe("unread"));
  it("is unread when Mainnet doesn't answer", async () => {
    expect(await readBackupKey(wallet, async () => { throw new Error("429"); }, PROGRAM)).toBe("unread");
  });
});

describe("the wallet check with a registry", () => {
  const funded = { lamports: 5e9, owner: SYSTEM, executable: false };
  const rpc = (main: unknown, inRegistry: unknown): Rpc => async (method, params) => (method === "getAccountInfo" ? { value: params[0] === registry ? inRegistry : main } : []);

  it("reports it without changing the verdict or the grade", async () => {
    const before = await checkExposure(wallet, rpc(funded, null), false);
    expect(before.backupKey).toBe("not_open");
    vi.stubEnv("PQ402_KEY_REGISTRY_PROGRAM_ID", PROGRAM);
    const none = await checkExposure(wallet, rpc(funded, null), false), has = await checkExposure(wallet, rpc(funded, account()), false);
    expect([none.backupKey, has.backupKey]).toEqual(["none", "registered"]);
    for (const result of [none, has]) expect([result.verdict, gradeOf(result)]).toEqual([before.verdict, gradeOf(before)]);
  });
  it("has no answer for programs and program-controlled addresses", async () => {
    vi.stubEnv("PQ402_KEY_REGISTRY_PROGRAM_ID", PROGRAM);
    expect((await checkExposure(wallet, rpc({ ...funded, executable: true }, null), false)).backupKey).toBeNull();
    expect((await checkExposure(registry, rpc(funded, null), false)).backupKey).toBeNull();
  });
  it("fills an unread answer from the fuller one", async () => {
    vi.stubEnv("PQ402_KEY_REGISTRY_PROGRAM_ID", PROGRAM);
    const full = await checkExposure(wallet, rpc({ ...funded, lamports: 6e9 }, account()));
    const quick = { ...(await checkExposure(wallet, rpc(funded, undefined), false)) };
    expect(quick.backupKey).toBe("unread");
    expect(withHistory(quick, full)).toMatchObject({ backupKey: "registered", chain: { lamports: 5e9 } });
  });
});

describe("the plan and the words", () => {
  const where = (...args: Parameters<typeof planFor>) => planFor(...args).stages.filter(({ steps }) => steps.some(({ title }) => title === "Register backup keys")).map(({ when }) => when);
  it("puts registering where it belongs", () => {
    for (const status of [undefined, null, "not_open", "unread"] as const) expect(where("exposed", status)).toEqual(["When Solana’s key registry opens"]);
    expect(where("exposed", "none")).toEqual(["Now"]);
    expect(where("exposed", "registered")).toEqual([]);
    expect(where("no_key")).toEqual([]);
  });
  it("never says that a registered wallet is protected", () => {
    const text = JSON.stringify([backupKeys, planFor("exposed", "none"), planFor("exposed", "registered")]);
    expect(text).not.toMatch(/quantum-safe\b(?! upgrade)|\bprotected\b|\bsecure\b|—/i);
    expect(backupKeys.registered.body).toContain("can’t sign Mainnet transactions today");
  });
});
