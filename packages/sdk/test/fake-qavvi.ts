import { USDC_MINT } from "../src/index.js";

/** Evidence in the shape of Qavvi's, with the same policy that its package sends for these terms. Nothing in it is signed. */
export function fakeEvidence(asked: { sender: string; recipient: string; lamports?: string; amount?: string; challenge: string }, id = "1d".repeat(32), issuedAt = Date.parse("2026-12-26T12:00:00.123Z")) {
  const { sender, recipient, lamports, amount, challenge } = asked;
  const parties = { genesisHash: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d", sender, recipient };
  return {
    version: "qavvi-private-solana-review-v1",
    capsule: { evidence: { receipt: { id, issuedAt, expiresAt: issuedAt + 90_000 } } },
    challenge,
    policy: lamports === undefined ? { ...parties, kind: "spl-transfer", mint: USDC_MINT, decimals: 6, maxAmount: amount } : { ...parties, maxLamports: lamports },
  };
}
