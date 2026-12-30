# Formal verification

A Lean 4 proof of the structural config-mask gate in `pq402-wire` (`check_config`),
the check that runs before any per-bit value is read.

## What is proven (`MaskGate.lean`)
Two structural guards, then accept:
- reject if any bit at position 5 or higher is set (`mask >> 5 != 0`) — unknown config bit;
- reject if the low two bits are `01` or `10` — a lone priority-fee half;
- otherwise accept.

The theorems characterise acceptance exactly: the gate accepts **iff** there are no high
bits and the low two bits are `00` or `11`.

## Guarantees
- Kernel-checked Lean 4, **0 `sorry`**.
- Axioms: only Lean's standard `propext`, `Classical.choice`, `Quot.sound` (`#print axioms`).
- No Mathlib. Toolchain pinned `leanprover/lean4:v4.36.0`.

## Scope
This proves the structural gate only; the subsequent per-bit value reads are out of scope.
A port of this proof into the `lean-svm` `SolanaM`/`SvmState` framework is in progress.

## Check it
```
lean MaskGate.lean          # compiles, exit 0
```
`Check.lean` prints the axiom dependencies.
