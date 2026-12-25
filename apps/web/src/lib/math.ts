export const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
/** Position of `v` inside [from, to], clamped to 0..1. */
export const within = (v: number, from: number, to: number) => clamp((v - from) / (to - from));
