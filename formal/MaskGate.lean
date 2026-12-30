/-
  MaskGate.lean  —  a plain Lean 4 model of pq402-wire's `check_config` mask gate
  (crates/pq402-wire/src/transaction.rs, fn check_config).

  Rust gate (the structural part, before any 4-byte values are read):
      if mask >> 5 != 0            { return Err("unknown config bit") }
      if matches!(mask & 0b11, 0b01 | 0b10) { return Err("half a priority fee") }

  We model `mask` as a Nat and mirror the two rejection conditions exactly,
  using Lean's own `>>>` and `&&&` on Nat (same operators as the Rust source).
-/

namespace Pq402.MaskGate

/-- `true`  = the mask passes the structural gate (no error);
    `false` = rejected. Mirrors `check_config`'s two guards. -/
def gateAccepts (mask : Nat) : Bool :=
  if mask >>> 5 != 0 then false
  else if (mask &&& 3 = 1) || (mask &&& 3 = 2) then false
  else true

/-- THEOREM 1: every mask with any bit at position 5 or higher is rejected
    (`mask >> 5 != 0`  ⇔  `mask ≥ 32`). This is the "unknown config bit" guard. -/
theorem rejects_high_bits (mask : Nat) (h : mask ≥ 32) :
    gateAccepts mask = false := by
  unfold gateAccepts
  have : mask >>> 5 != 0 := by
    simp [Nat.shiftRight_eq_div_pow]
    omega
  simp [this]

/-- THEOREM 2: for a well-ranged mask (bits 0..4 only), the gate accepts it
    exactly when the low two bits are 00 or 11 — never a lone priority-fee half.
    Proved by `decide`, which the kernel checks by enumerating all 32 cases. -/
theorem accepts_iff_valid_low_bits (mask : Nat) (h : mask < 32) :
    gateAccepts mask = true ↔ (mask &&& 3 = 0 ∨ mask &&& 3 = 3) := by
  -- reduce to a finite check over the 32 possible masks, using only the core
  -- `Nat.decidableBallLT` instance (no Mathlib) so the kernel enumerates all cases
  have key : ∀ m, m < 32 → (gateAccepts m = true ↔ (m &&& 3 = 0 ∨ m &&& 3 = 3)) := by
    decide
  exact key mask h

/-- THEOREM 3: a lone priority-fee half (low bits = 01 or 10) is always rejected. -/
theorem rejects_half_fee (mask : Nat) (h : mask &&& 3 = 1 ∨ mask &&& 3 = 2) :
    gateAccepts mask = false := by
  unfold gateAccepts
  rcases h with h | h <;> simp [h] <;> split <;> simp_all

end Pq402.MaskGate
