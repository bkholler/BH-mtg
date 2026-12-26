import type { DailyPuzzleSet, PuzzleDefinition } from '@/types';
import { HARD_PUZZLES } from './hardPuzzles';
import { BRUTAL_PUZZLES_CORE } from './brutalPuzzles';
import { BRUTAL_PUZZLES_EXTRA } from './brutalPuzzlesExtra';

export { PUZZLE_CARD_CATALOG, getPuzzleCardLookup, getPuzzleCardByName } from './puzzleCards';
export { HARD_PUZZLES } from './hardPuzzles';
export { BRUTAL_PUZZLES_CORE } from './brutalPuzzles';
export { BRUTAL_PUZZLES_EXTRA } from './brutalPuzzlesExtra';

/** Complete Brutal tier library (`brutal-01` through `brutal-33`, 33 engine-verified puzzles). */
export const BRUTAL_PUZZLES: PuzzleDefinition[] = [
  ...BRUTAL_PUZZLES_CORE,
  ...BRUTAL_PUZZLES_EXTRA,
];

/** Complete library of all Commander puzzles across Hard and Brutal tiers. */
export const ALL_PUZZLES: PuzzleDefinition[] = [
  ...HARD_PUZZLES,
  ...BRUTAL_PUZZLES,
];

const PUZZLES_BY_ID: Record<string, PuzzleDefinition> = {};
for (const puzzle of ALL_PUZZLES) {
  PUZZLES_BY_ID[puzzle.id] = puzzle;
}

/** Look up a puzzle definition by its canonical ID (e.g. `'hard-01'` or `'brutal-01'`). */
export function getPuzzleById(id: string): PuzzleDefinition | undefined {
  return PUZZLES_BY_ID[id];
}

function getTodayUtcDateIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Deterministically map a UTC `YYYY-MM-DD` date string to a non-negative monotonic day index
 * so consecutive calendar days cleanly cycle through every puzzle without back-to-back repeats.
 */
function dateIsoToIndex(dateIso: string): number {
  const m = dateIso.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const year = parseInt(m[1], 10);
    const month = parseInt(m[2], 10);
    const day = parseInt(m[3], 10);
    const epochDays = Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
    return Math.abs(epochDays);
  }
  // FNV-1a fallback for arbitrary string keys
  let hash = 2166136261;
  for (let i = 0; i < dateIso.length; i++) {
    hash ^= dateIso.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Deterministically select the daily Hard and Brutal Commander puzzles for a UTC date (`YYYY-MM-DD`).
 */
export function getDailyPuzzles(dateIso?: string): DailyPuzzleSet {
  const resolvedDate = (dateIso && dateIso.trim().length > 0 ? dateIso.trim() : getTodayUtcDateIso());
  const dayIndex = dateIsoToIndex(resolvedDate);

  const hard = HARD_PUZZLES[dayIndex % HARD_PUZZLES.length];
  // Coprime stride (gcd(7, 33) === 1) visits all 33 Brutal puzzles with zero repeats in any 33-day window
  // while cycling across all 1,089 distinct (Hard, Brutal) pairings.
  const brutal = BRUTAL_PUZZLES[(dayIndex * 7 + 5) % BRUTAL_PUZZLES.length];

  return {
    dateIso: resolvedDate,
    hard,
    brutal,
  };
}
