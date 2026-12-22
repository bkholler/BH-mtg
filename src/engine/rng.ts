/**
 * Deterministic Mulberry32 PRNG utilities for reproducible shuffles,
 * random selections, and Undo snapshots.
 */

export interface RngStep<T> {
  value: T;
  nextSeed: number;
}

/** Advance a 32-bit unsigned seed via Mulberry32 and return a float in [0, 1). */
export function nextRandom(seed: number): RngStep<number> {
  const nextSeed = (seed + 0x6d2b79f5) >>> 0;
  let t = nextSeed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return { value, nextSeed };
}

/** Return a deterministic integer in [0, maxExclusive). */
export function nextInt(seed: number, maxExclusive: number): RngStep<number> {
  if (maxExclusive <= 1) {
    return { value: 0, nextSeed: seed >>> 0 };
  }
  const { value, nextSeed } = nextRandom(seed);
  return {
    value: Math.floor(value * maxExclusive),
    nextSeed,
  };
}

/** Deterministically Fisher-Yates shuffle an array without mutating the input. */
export function shuffleArray<T>(items: readonly T[], seed: number): RngStep<T[]> {
  const result = [...items];
  let currentSeed = seed >>> 0;
  for (let i = result.length - 1; i > 0; i--) {
    const step = nextInt(currentSeed, i + 1);
    currentSeed = step.nextSeed;
    const j = step.value;
    const tmp = result[i];
    result[i] = result[j];
    result[j] = tmp;
  }
  return { value: result, nextSeed: currentSeed };
}

/** Hash a string into a deterministic 32-bit unsigned seed. */
export function hashStringToSeed(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
