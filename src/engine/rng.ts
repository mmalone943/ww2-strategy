/** Small, fast, seedable PRNG (mulberry32). Seeding makes games and AI tests reproducible. */
export interface Rng {
  /** Float in [0, 1). */
  next(): number;
  /** Integer 1..6. */
  d6(): number;
  seed(): number;
}

export function createRng(seed = (Math.random() * 2 ** 32) >>> 0): Rng {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    d6: () => 1 + Math.floor(next() * 6),
    seed: () => s,
  };
}
