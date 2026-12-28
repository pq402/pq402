import { base58Encode, buildBridgeTransaction, mainnetWalletFromSecretKey } from "@pq402xyz/sdk";
import { expect, it } from "vitest";
import { checkPriorityFee, MAX_PRIORITY_FEE_LAMPORTS } from "../src/lib/mainnet-fee";

const BUDGET = 0, SYSTEM = 1, MEMO = 2;
const programs = [Uint8Array.from([3, 6, 70, 111, 229, 33, 23, 50, 255, 236, 173, 186, 114, 195, 155, 231, 188, 140, 229, 187, 197, 247, 18, 107, 44, 67, 155, 58, 64, 0, 0, 0]), new Uint8Array(32), new Uint8Array(32).fill(5)];
const number = (kind: number, value: bigint, size: number) => [kind, ...Array.from({ length: size }, (_, i) => Number((value >> BigInt(8 * i)) & 255n))];
const limit = (units: bigint) => [BUDGET, number(2, units, 4)] as const, price = (micro: bigint) => [BUDGET, number(3, micro, 8)] as const;
type Instruction = readonly [program: number, data: number[], accounts?: number[]];
const wire = (...instructions: Instruction[]) => Uint8Array.from([
  1, ...new Uint8Array(64), 1, 0, 0, programs.length, ...programs.flatMap((key) => [...key]), ...new Uint8Array(32), instructions.length,
  ...instructions.flatMap(([program, data, accounts = []]) => [program, accounts.length, ...accounts, data.length, ...data]),
]);
const check = (...instructions: Instruction[]) => checkPriorityFee(wire(...instructions), base58Encode);

it("is 0.001 SOL, and names the ComputeBudget program", () => {
  expect(MAX_PRIORITY_FEE_LAMPORTS).toBe(1_000_000n);
  expect(base58Encode(programs[BUDGET]!)).toBe("ComputeBudget111111111111111111111111111111");
});

it("accepts exactly the cap and refuses a fraction of a lamport more", () => {
  expect(check(limit(100_000n), price(10_000_000n))).toBe("ok");
  expect(check(limit(100_000n), price(10_000_001n))).toBe("too_high");
  // One unit at 10^12 is the cap. One millionth of a lamport more rounds up to the next lamport.
  expect(check(limit(1n), price(1_000_000_000_000n))).toBe("ok");
  expect(check(limit(1n), price(1_000_000_000_001n))).toBe("too_high");
  expect(check(price(2n ** 64n - 1n), limit(1_400_000n))).toBe("too_high");
});

it("counts Solana's own default when no limit is set", () => {
  // 3,000 each for the price and the transfer, and 200,000 for the memo.
  const most = 1_000_000_000_000n / 206_000n;
  expect(check(price(most), [SYSTEM, [2]], [MEMO, []])).toBe("ok");
  expect(check(price(most + 1n), [SYSTEM, [2]], [MEMO, []])).toBe("too_high");
});

it("never counts more units than a transaction can have", () => {
  const most = 1_000_000_000_000n / 1_400_000n;
  const memo: Instruction = [MEMO, []];
  for (const units of [[limit(2n ** 32n - 1n)], Array.from({ length: 8 }, () => memo)]) {
    expect(check(...units, price(most))).toBe("ok");
    expect(check(...units, price(most + 1n))).toBe("too_high");
  }
});

it("costs nothing without a price", () => { expect(check(limit(1_400_000n), [MEMO, []])).toBe("ok"); });

it.each<[string, Instruction[]]>([
  ["two prices", [price(1n), price(1n)]], ["two limits", [limit(1n), limit(1n)]], ["a short price", [[BUDGET, number(3, 1n, 7)]]], ["a long limit", [[BUDGET, number(2, 1n, 5)]]],
  ["no data", [[BUDGET, []]]], ["an unknown kind", [[BUDGET, number(0, 1n, 8)]]], ["an account", [[BUDGET, number(3, 1n, 8), [1]]]],
])("refuses %s", (_, instructions) => { expect(check(...instructions)).toBe("invalid"); });

it("refuses bytes that it can't read whole", () => {
  const good = wire(price(1n));
  expect(checkPriorityFee(good.subarray(0, -1), base58Encode)).toBe("invalid");
  expect(checkPriorityFee(Uint8Array.from([...good, 0]), base58Encode)).toBe("invalid");
  expect(checkPriorityFee(good.map((byte, i) => (i === 65 ? 0x80 : byte)), base58Encode)).toBe("invalid");
});

it("accepts what PQ402 builds", () => {
  const [payer, payTo] = [31, 41].map((n) => mainnetWalletFromSecretKey(new Uint8Array(32).fill(n)).address) as [string, string];
  for (const asset of ["SOL", "USDC"]) expect(checkPriorityFee(buildBridgeTransaction({ payer, payTo, asset, amount: 1n, authorizationHash: "a".repeat(64), recentBlockhash: payer }), base58Encode)).toBe("ok");
});
