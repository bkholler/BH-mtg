import type { CardVfxPulse } from './types';

/** Canonical normalized keys for supported MTG tabletop keywords. */
export type CanonicalKeyword =
  | 'flying'
  | 'trample'
  | 'deathtouch'
  | 'lifelink'
  | 'first-strike'
  | 'double-strike'
  | 'vigilance'
  | 'haste'
  | 'hexproof'
  | 'shroud'
  | 'indestructible'
  | 'menace'
  | 'reach'
  | 'defender'
  | 'flash'
  | 'ward';

const KEYWORD_CLASS_MAP: Record<CanonicalKeyword, string> = {
  flying: 'vfx-kw-flying',
  trample: 'vfx-kw-trample',
  deathtouch: 'vfx-kw-deathtouch',
  lifelink: 'vfx-kw-lifelink',
  'first-strike': 'vfx-kw-first-strike',
  'double-strike': 'vfx-kw-double-strike',
  vigilance: 'vfx-kw-vigilance',
  haste: 'vfx-kw-haste',
  hexproof: 'vfx-kw-hexproof',
  shroud: 'vfx-kw-shroud',
  indestructible: 'vfx-kw-indestructible',
  menace: 'vfx-kw-menace',
  reach: 'vfx-kw-reach',
  defender: 'vfx-kw-defender',
  flash: 'vfx-kw-flash',
  ward: 'vfx-kw-ward',
};

/**
 * Priority order for the single diegetic rim aura rendered via `::after`
 * so multi-keyword Commanders stay matte and readable instead of clashing.
 * `flying` is orthogonal (elevation-only) and always composes alongside the top rim.
 */
const RIM_KEYWORD_PRIORITY: Record<Exclude<CanonicalKeyword, 'flying'>, number> = {
  indestructible: 15,
  hexproof: 14,
  shroud: 13,
  ward: 12,
  deathtouch: 11,
  lifelink: 10,
  'double-strike': 9,
  'first-strike': 8,
  haste: 7,
  trample: 6,
  menace: 5,
  vigilance: 4,
  reach: 3,
  defender: 2,
  flash: 1,
};

/**
 * Normalize an arbitrary MTG keyword string (e.g. "First Strike", "Ward {2}", "Flying")
 * into its canonical keyword key if recognized.
 */
export function normalizeKeywordKey(raw: string): CanonicalKeyword | null {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[_—–-]+/g, ' ')
    .replace(/\s+/g, ' ');

  if (!cleaned) return null;
  if (cleaned === 'flying') return 'flying';
  if (cleaned === 'trample') return 'trample';
  if (cleaned === 'deathtouch') return 'deathtouch';
  if (cleaned === 'lifelink') return 'lifelink';
  if (cleaned === 'first strike') return 'first-strike';
  if (cleaned === 'double strike') return 'double-strike';
  if (cleaned === 'vigilance') return 'vigilance';
  if (cleaned === 'haste') return 'haste';
  if (cleaned === 'hexproof' || cleaned.startsWith('hexproof from')) return 'hexproof';
  if (cleaned === 'shroud') return 'shroud';
  if (cleaned === 'indestructible') return 'indestructible';
  if (cleaned === 'menace') return 'menace';
  if (cleaned === 'reach') return 'reach';
  if (cleaned === 'defender') return 'defender';
  if (cleaned === 'flash') return 'flash';
  if (cleaned === 'ward' || cleaned.startsWith('ward ')) return 'ward';

  return null;
}

/**
 * Returns deterministic, space-separated CSS class names for a battlefield card's
 * keyword diegetic aura and active one-shot mechanic pulse.
 *
 * Emits `.vfx-kw-flying` (elevation-only) plus at most 1 priority-ranked diegetic
 * rim class so multi-keyword cards never clash visually or fight inline target rings.
 */
export function getCardVfxClass(keywords: string[], pulse?: CardVfxPulse): string {
  let hasFlying = false;
  let topRim: Exclude<CanonicalKeyword, 'flying'> | null = null;
  let topRimPriority = 0;

  for (const kw of keywords) {
    const key = normalizeKeywordKey(kw);
    if (!key) continue;
    if (key === 'flying') {
      hasFlying = true;
      continue;
    }
    const priority = RIM_KEYWORD_PRIORITY[key];
    if (priority > topRimPriority) {
      topRim = key;
      topRimPriority = priority;
    }
  }

  const classes: string[] = [];
  if (hasFlying) classes.push(KEYWORD_CLASS_MAP.flying);
  if (topRim) classes.push(KEYWORD_CLASS_MAP[topRim]);
  if (pulse) classes.push(`vfx-pulse-${pulse}`);

  return classes.join(' ');
}
