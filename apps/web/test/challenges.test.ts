import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { challenges, challengeUrl, falconSaving, highlights, libraryScore, place, programs, scoreOf } from "@/content/challenges";

const page = readFileSync(resolve(import.meta.dirname, "../src/app/quantum/challenges/page.tsx"), "utf8");

it("lists all ten challenges, and a score for each one that has a leaderboard", () => {
  expect(challenges.map((c) => c.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  expect(challenges.filter((c) => !c.score).map((c) => c.id)).toEqual([1, 10]);
  expect(challenges.map((c) => c.score && [c.score.value, c.score.rank])).toEqual([undefined, [167_070, 15], [29_634, 17], [95_438, 4], [263_870, 27], [56_657, 12], [2_428, 23], [1_158_034, 16], [296_297, 8], undefined]);
  for (const { score } of challenges) if (score) expect(score.rank).toBeLessThanOrEqual(score.of);
  expect(challengeUrl(4)).toBe("https://solana.com/quantum/readiness-challenges/challenge/4");
});

it("works out the Falcon-512 saving and the ordinals from the scores", () => {
  expect([libraryScore, scoreOf(4).value, falconSaving]).toEqual([173_169, 95_438, 45]);
  expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 27].map(place)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "27th"]);
  expect(highlights.items.map((i) => i.value)).toEqual(["10", "95,438", "296,297", "2,428"]);
});

it("states the limits, and links both programs on the network they run on", () => {
  for (const words of ["Unaudited.", "It isn’t an audit or an endorsement of PQ402 by Solana.", "They hold no real money."]) expect(page).toContain(words);
  for (const { address, href } of Object.values(programs)) expect(href).toBe(`https://explorer.solana.com/address/${address}?cluster=devnet`);
  expect(page + JSON.stringify(challenges)).not.toMatch(/—|Edgenet|Testnet|quantum-safe|crates\.io/);
});
