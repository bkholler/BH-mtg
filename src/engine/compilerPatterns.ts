import type {
  AutomationTier,
  CardData,
  CompiledCardEffect,
  CompiledEffectAction,
  ManaColor,
  TriggerCondition,
} from '@/types';
import { isCreature, isEquipment, isInstant, isLand, isPlaneswalker, isSorcery, KNOWN_CREATURE_SUBTYPES } from './cardUtils';
import {
  parseV4EffectClause,
  parseV4FullLine,
  parseV4KeywordLine,
  parseV4StaticLine,
  parseV4TriggerHeader,
  serializeActionForEmbeddedExpr,
} from './compilerV4';

// ============================================================================
// Public Structured Metadata Types
// ============================================================================

export type SubjectScope =
  | 'self'
  | 'each_player'
  | 'each_other_player'
  | 'each_opponent'
  | 'an_opponent'
  | 'target_player'
  | 'another_target_player'
  | 'target_opponent'
  | 'chosen_player'
  | 'its_controller'
  | 'its_owner'
  | 'that_player'
  | 'defending_player'
  | 'attacking_player'
  | 'active_player';

export interface DynamicAmountSpec {
  kind:
    | 'x'
    | 'twice_x'
    | 'x_plus_n'
    | 'x_minus_n'
    | 'half_rounded_up'
    | 'half_rounded_down'
    | 'that_many'
    | 'equal_to'
    | 'for_each';
  formula: string;
  baseAmount?: number;
  metric?: string;
}

export interface ParsedTargetSpec {
  raw: string;
  canonicalId: string;
  isUnqualifiedBase: boolean;
  baseKind?:
    | 'target_creature'
    | 'target_artifact'
    | 'target_enchantment'
    | 'target_permanent'
    | 'target_nonland_permanent'
    | 'target_spell'
    | 'target_noncreature_spell'
    | 'target_graveyard_card'
    | 'all_creatures'
    | 'all_artifacts'
    | 'all_enchantments'
    | 'all_nonland_permanents';
  selector: 'target' | 'all' | 'each' | 'up_to';
  count?: number;
  upTo?: boolean;
  cardTypes: string[];
  nonLand: boolean;
  nonBasic: boolean;
  nonToken: boolean;
  nonCreature: boolean;
  other: boolean;
  negatedColors: ManaColor[];
  requiredColors: ManaColor[];
  negatedSubtypes: string[];
  states: string[];
  requiredKeywords: string[];
  negatedKeywords: string[];
  controllerScope: 'any' | 'you' | 'opponent' | 'not_you';
  statFilter?: string;
}

export type ExtendedTriggerKind =
  | 'self_etb'
  | 'self_etb_or_attacks'
  | 'other_creature_etb'
  | 'own_creature_etb'
  | 'opponent_creature_etb'
  | 'any_creature_etb'
  | 'artifact_etb'
  | 'enchantment_etb'
  | 'landfall'
  | 'self_dies'
  | 'own_creature_dies'
  | 'other_own_creature_dies'
  | 'opponent_creature_dies'
  | 'any_creature_dies'
  | 'leaves_battlefield'
  | 'self_attacks'
  | 'own_creatures_attack'
  | 'self_combat_damage_player'
  | 'own_creatures_combat_damage_player'
  | 'your_upkeep'
  | 'each_upkeep'
  | 'each_opponent_upkeep'
  | 'beginning_of_combat_your_turn'
  | 'each_combat'
  | 'your_end_step'
  | 'each_end_step'
  | 'each_opponent_end_step'
  | 'you_cast_spell'
  | 'opponent_casts_spell'
  | 'any_casts_spell'
  | 'you_cast_instant_or_sorcery'
  | 'opponent_casts_instant_or_sorcery'
  | 'any_casts_instant_or_sorcery'
  | 'you_cast_noncreature'
  | 'opponent_casts_noncreature'
  | 'any_casts_noncreature'
  | 'you_cast_creature'
  | 'opponent_casts_creature'
  | 'any_casts_creature'
  | 'you_cast_artifact'
  | 'you_cast_enchantment'
  | 'you_cast_historic'
  | 'you_sacrifice_permanent'
  | 'you_sacrifice_creature'
  | 'you_sacrifice_artifact'
  | 'you_sacrifice_land'
  | 'any_sacrifices_permanent'
  | 'you_draw_card'
  | 'you_draw_second_card'
  | 'opponent_draws_card'
  | 'any_draws_card'
  | 'you_gain_life'
  | 'opponent_loses_life'
  | 'you_discard_card'
  | 'opponent_discards_card'
  | 'you_cycle'
  | 'equipped_creature_dies'
  | 'enchanted_creature_dies'
  | 'equipped_creature_attacks'
  | 'enchanted_creature_attacks'
  | 'equipped_creature_combat_damage'
  | 'enchanted_creature_combat_damage'
  | 'creature_power_4_enters';

export interface ParsedTriggerSpec {
  kind: ExtendedTriggerKind;
  baseTrigger?: TriggerCondition;
  actorScope: 'self' | 'you' | 'opponent' | 'any';
  subjectFilter?: string;
  excludeSelf?: boolean;
  nontokenOnly?: boolean;
  abilityWord?: string;
  rawHeader: string;
}

export interface ParsedActivationCost {
  mana?: string;
  tap?: boolean;
  untap?: boolean;
  sacrificeSelf?: boolean;
  sacrificeOther?: { cardType: string; count: number; isX?: boolean; another: boolean };
  life?: number;
  lifeIsX?: boolean;
  discard?: number;
  discardFilter?: string;
  discardSelf?: boolean;
  discardHand?: boolean;
  removeCounter?: { counterType: string; amount: number; isX?: boolean; fromSelf: boolean };
  exileFromGraveyard?: { count: number; isX?: boolean; filter: string; self?: boolean };
  tapUntapped?: { count: number; isX?: boolean; filter: string };
  payEnergy?: number;
  returnToHand?: { filter: string };
  unrecognizedParts: string[];
}

export interface ParsedLoyaltyLine {
  rawDelta: string;
  delta: number;
  isX: boolean;
  body: string;
}

export interface ParsedModalMode {
  index: number;
  text: string;
  actions: CompiledEffectAction[];
  recognized: boolean;
}

export interface ParsedModalSpec {
  header: string;
  minChoices: number;
  maxChoices: number;
  allowRepeat: boolean;
  modes: ParsedModalMode[];
}

export interface CardCoverageReport {
  tier: AutomationTier;
  recognizedSentences: number;
  totalSentences: number;
  unrecognizedClauses: string[];
}

// ============================================================================
// Constants & Normalization Helpers
// ============================================================================

const WORD_NUMBERS: Record<string, number> = {
  zero: 0,
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
};

const EXACT_UNPARAMETERIZED_KEYWORDS = [
  'Flying',
  'First strike',
  'Double strike',
  'Deathtouch',
  'Haste',
  'Hexproof',
  'Indestructible',
  'Lifelink',
  'Menace',
  'Reach',
  'Shroud',
  'Trample',
  'Vigilance',
  'Defender',
  'Flash',
  'Partner',
  'Choose a Background',
  'Changeling',
  'Convoke',
  'Delve',
  'Infect',
  'Wither',
  'Fear',
  'Intimidate',
  'Skulk',
  'Shadow',
  'Horsemanship',
  'Flanking',
  'Plainswalk',
  'Islandwalk',
  'Swampwalk',
  'Mountainwalk',
  'Forestwalk',
  'Decayed',
  'Undying',
  'Persist',
  'Prowess',
  'Exalted',
  'Extort',
  'Cascade',
  'Storm',
];

const EXACT_KEYWORD_LOOKUP = new Map<string, string>(
  EXACT_UNPARAMETERIZED_KEYWORDS.map((kw) => [kw.toLowerCase(), kw])
);

const PROTECTION_QUALITY_PATTERN =
  '(?:white|blue|black|red|green|colorless|all\\s+colors|everything|multicolored|monocolored|creatures|artifacts|enchantments|instants|sorceries|planeswalkers|lands|demons|dragons|elves|goblins|zombies|angels|vampires|humans|spells)';

const PROTECTION_AND_FROM_REGEX = new RegExp(
  `(protection\\s+from\\s+${PROTECTION_QUALITY_PATTERN})\\s+and\\s+(from\\s+${PROTECTION_QUALITY_PATTERN})`,
  'gi'
);

const STRICT_PARAMETERIZED_KEYWORD_PATTERNS: RegExp[] = [
  /^ward\s+(?:(?:\{[^}]+\})+|—\s*(?:pay\s+\d+\s+life|discard\s+a\s+card|sacrifice\s+a\s+(?:permanent|creature|land|artifact)))$/i,
  new RegExp(
    `^protection\\s+from\\s+${PROTECTION_QUALITY_PATTERN}(?:\\s+and\\s+from\\s+${PROTECTION_QUALITY_PATTERN})?$`,
    'i'
  ),
  /^toxic\s+\d+$/i,
];

const FORBIDDEN_KEYWORD_SEGMENT_REGEX =
  /\b(?:as\s+long\s+as|if|unless|loses?|lose|base\s+power|can't|cannot|gets?|get|creatures?|permanents?|block|blocks|attack|attacks|control|controls|turn|graveyard|hand|library|battlefield|mana|damage|life|draw|discard|exile|destroy|counter|sacrifice|until)\b/i;

/**
 * Strictly validate that `segment` is a pure list of recognized MTG keywords
 * (and optionally validated parameterized keywords like `Ward {2}` or `Protection from red`).
 * Rejects sentences, conditions (`as long as`, `if`), keyword removals (`loses defender`),
 * and base-P/T clauses (`base power and toughness 4/4`).
 */
function parsePureKeywordList(
  segment: string,
  options?: { allowPartnerWith?: boolean }
): { keywords: string[]; parameterized: string[] } | null {
  const cleaned = stripReminderText(segment).replace(/\.$/, '').trim();
  if (!cleaned) return null;

  // Standalone "Partner with <Name>" (may contain a comma in legendary partner name!)
  if (options?.allowPartnerWith && /^partner\s+with\s+[A-Z][^.;]+$/i.test(cleaned)) {
    return { keywords: [], parameterized: [cleaned] };
  }

  if (FORBIDDEN_KEYWORD_SEGMENT_REGEX.test(cleaned)) {
    return null;
  }

  // Protect "protection from X and from Y" before splitting on " and "
  const protectedAnd = cleaned.replace(PROTECTION_AND_FROM_REGEX, '$1 __AND_FROM__ $2');

  const parts = protectedAnd
    .split(/,\s*and\s+|,\s*|\s+and\s+/i)
    .map((p) => p.replace(/__AND_FROM__/g, 'and').trim())
    .filter(Boolean);

  if (parts.length === 0) return null;

  const keywords: string[] = [];
  const parameterized: string[] = [];
  const seen = new Set<string>();

  for (const part of parts) {
    const lower = part.toLowerCase();
    const exact = EXACT_KEYWORD_LOOKUP.get(lower);
    if (exact) {
      if (!seen.has(lower)) {
        seen.add(lower);
        keywords.push(exact);
      }
      continue;
    }

    const isParam = STRICT_PARAMETERIZED_KEYWORD_PATTERNS.some((re) => re.test(part));
    if (isParam) {
      if (!seen.has(lower)) {
        seen.add(lower);
        parameterized.push(part);
      }
      continue;
    }

    // Any unrecognized word/phrase rejects the entire segment!
    return null;
  }

  return keywords.length > 0 || parameterized.length > 0 ? { keywords, parameterized } : null;
}

const COLOR_MAP: Record<string, ManaColor> = {
  white: 'W',
  blue: 'U',
  black: 'B',
  red: 'R',
  green: 'G',
  colorless: 'C',
};

const COLOR_CODE_TO_WORD: Record<ManaColor, string> = {
  W: 'white',
  U: 'blue',
  B: 'black',
  R: 'red',
  G: 'green',
  C: 'colorless',
};

const STANDARD_ARTIFACT_TOKENS: Record<string, { name: string; typeLine: string }> = {
  treasure: { name: 'Treasure', typeLine: 'Token Artifact — Treasure' },
  clue: { name: 'Clue', typeLine: 'Token Artifact — Clue' },
  food: { name: 'Food', typeLine: 'Token Artifact — Food' },
  blood: { name: 'Blood', typeLine: 'Token Artifact — Blood' },
  map: { name: 'Map', typeLine: 'Token Artifact — Map' },
  powerstone: { name: 'Powerstone', typeLine: 'Token Artifact — Powerstone' },
  gold: { name: 'Gold', typeLine: 'Token Artifact — Gold' },
  junk: { name: 'Junk', typeLine: 'Token Artifact — Junk' },
};

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeMinus(text: string): string {
  return text.replace(/[\u2212\u2013]/g, '-');
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9+/\-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_');
}

/**
 * Strip all parenthetical reminder text `(...)`, safely handling nested and
 * multi-line parentheses while preserving line boundaries outside parentheses.
 */
export function stripReminderText(text: string): string {
  if (!text) return '';
  let out = '';
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(') {
      depth++;
      continue;
    }
    if (ch === ')') {
      if (depth > 0) depth--;
      continue;
    }
    if (depth === 0) {
      out += ch;
    }
  }
  return out
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').replace(/\s+([.,;:])/g, '$1').trim())
    .join('\n')
    .trim();
}

/**
 * Mask double-quoted granted ability text `"..."` so inner verbs like
 * `"When this creature dies, draw a card."` are NEVER misparsed as direct
 * actions of the outer spell or ability.
 */
function maskQuotedText(text: string): { masked: string; quotes: string[] } {
  const quotes: string[] = [];
  const masked = text.replace(/"[^"]*"/g, (match) => {
    const idx = quotes.length;
    quotes.push(match.slice(1, -1));
    return `__QUOTE_${idx}__`;
  });
  return { masked, quotes };
}

/**
 * Parse a definite fixed integer or English number word.
 * Returns `null` (NEVER silently defaulting to 1) for dynamic/unknown words like `X`, `equal`, `twice`, `half`, `that`.
 */
export function parseFixedAmount(raw: string | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const parsed = parseInt(trimmed, 10);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (Object.prototype.hasOwnProperty.call(WORD_NUMBERS, trimmed)) {
    return WORD_NUMBERS[trimmed];
  }
  return null;
}

function extractKeywordsFromSegment(segment: string): string[] {
  const parsed = parsePureKeywordList(segment);
  if (!parsed || parsed.parameterized.length > 0) return [];
  return parsed.keywords;
}

const COLOR_WORD_PATTERNS: ReadonlyArray<readonly [RegExp, ManaColor]> = Object.entries(COLOR_MAP)
  .filter(([, code]) => code !== 'C')
  .map(([word, code]) => [new RegExp(`\\b${word}\\b`, 'i'), code] as const);

function parseColorsFromWords(text: string): ManaColor[] {
  const lower = text.toLowerCase();
  const colors: ManaColor[] = [];
  for (let i = 0; i < COLOR_WORD_PATTERNS.length; i++) {
    const [re, code] = COLOR_WORD_PATTERNS[i];
    if (re.test(lower)) {
      colors.push(code);
    }
  }
  return colors;
}

function isSelfCardReference(phrase: string, card: CardData): boolean {
  const cleaned = phrase.trim().toLowerCase().replace(/^the\s+/, '');
  if (!cleaned) return false;
  return new RegExp(`^${getCardNameRegexPattern(card)}$`, 'i').test(cleaned);
}

const NON_LEGENDARY_SHORT_NAME_STOPWORDS = new Set([
  'the', 'a', 'an', 'this', 'that', 'your', 'each', 'any', 'lord', 'king', 'queen', 'prince',
  'princess', 'god', 'goddess', 'master', 'lady', 'captain', 'general', 'commander', 'doctor',
  'professor', 'avatar', 'agent', 'knight', 'angel', 'demon', 'dragon', 'spirit', 'wizard',
  'elf', 'human', 'goblin', 'zombie', 'vampire', 'soldier', 'warrior', 'cleric', 'rogue',
  'shaman', 'druid', 'monk', 'beast', 'bird', 'cat', 'dog', 'wolf', 'bear', 'spider', 'rat',
  'squirrel', 'sliver', 'giant', 'elemental', 'artifact', 'enchantment', 'creature', 'land',
  'ancient', 'elder', 'great', 'high', 'iron', 'dark', 'black', 'white', 'blue', 'red', 'green',
  'golden', 'silver', 'blood', 'soul', 'star', 'sun', 'moon', 'storm', 'fire', 'ice',
  'light', 'void', 'grave', 'death', 'life', 'time', 'world', 'mind', 'heart', 'hand', 'eye',
  'three', 'sword', 'pirate', 'dinosaur', 'merfolk', 'faerie', 'hydra', 'wurm', 'eldrazi',
  'phyrexian', 'insect', 'treasure', 'food', 'clue', 'shrine', 'temple',
]);

function getCardNameRegexPattern(card: CardData): string {
  const parts = ['~', 'this creature', 'this permanent', 'this artifact', 'this enchantment', 'this land', 'this planeswalker', 'this spell', 'this card'];
  const fullName = card.name.trim();
  const isLeg = /\blegendary\b/i.test(card.typeLine ?? '');
  const addShortVariants = (faceName: string) => {
    const f = faceName.trim();
    if (f.length < 3) return;
    parts.push(escapeRegExp(f));
    const commaShort = f.split(',')[0].trim();
    if (commaShort.length >= 3 && commaShort.toLowerCase() !== f.toLowerCase()) {
      parts.push(escapeRegExp(commaShort));
    }
    if (isLeg) {
      const ofTheMatch = f.match(/^([A-Za-zÀ-ÖØ-öø-ÿ'’-]+(?:\s+[A-Za-zÀ-ÖØ-öø-ÿ'’-]+)?)\s+(?:of|the)\s+/i);
      if (ofTheMatch && ofTheMatch[1]) {
        const s = ofTheMatch[1].trim();
        if (s.length >= 3 && !NON_LEGENDARY_SHORT_NAME_STOPWORDS.has(s.toLowerCase())) {
          parts.push(escapeRegExp(s));
        }
      }
      const firstWordMatch = f.match(/^([A-Za-zÀ-ÖØ-öø-ÿ][a-zÀ-ÖØ-öø-ÿ'’-]{2,})(?:\s+(?:of|the)\s+|\s+[A-ZÀ-ÖØ-Þ][a-zÀ-ÖØ-öø-ÿ'’-]+)/);
      if (firstWordMatch && firstWordMatch[1]) {
        const w = firstWordMatch[1].trim();
        if (w.length >= 3 && !NON_LEGENDARY_SHORT_NAME_STOPWORDS.has(w.toLowerCase())) {
          parts.push(escapeRegExp(w));
        }
      }
    }
  };
  if (fullName) {
    if (/\s+\/\/\s+/.test(fullName)) {
      parts.push(escapeRegExp(fullName));
      for (const face of fullName.split(/\s+\/\/\s+/)) {
        addShortVariants(face);
      }
    } else {
      addShortVariants(fullName);
    }
  }
  const unique = Array.from(new Set(parts)).sort((a, b) => b.length - a.length);
  return `(?:${unique.join('|')})`;
}

// ============================================================================
// Critical Guardrail: Replacement, Prevention, Prohibition & Negation Detector
// ============================================================================

/**
 * Returns `true` when `clause` expresses a replacement effect, damage prevention,
 * prohibition/restriction (`can't`, `doesn't untap`, `skip`), or conditional
 * replacement (`If ... would ...`, `... instead`) that MUST NOT be compiled as a
 * direct positive effect.
 */
export function isReplacementOrProhibitionClause(clause: string): boolean {
  const text = stripReminderText(clause).trim();
  if (!text) return false;

  // 1. Replacement effects ("If ... would ...", "... instead", "as though ...")
  if (/\bif\b[^.]*\bwould\b/i.test(text)) return true;
  if (/\binstead\b/i.test(text)) return true;

  // 2. Prevention effects ("Prevent all/the next N damage ...")
  if (/\bprevent\s+(?:all|the\s+next|\d+|x)\b/i.test(text) && /\bdamage\b/i.test(text)) return true;
  if (/\bdamage\s+(?:that\s+would\s+be\s+dealt|can't\s+be\s+prevented)\b/i.test(text)) return true;

  // 3. Prohibitions ("can't ...", "cannot ...", "may not ...")
  if (/\b(?:can't|cannot|may\s+not)\b/i.test(text)) return true;

  // 4. Negative verb prohibitions ("doesn't untap", "don't untap", "doesn't trigger", "skip your draw step")
  // Note: carefully exclude target qualifiers like "you don't control" or "doesn't have flying".
  if (
    /\b(?:doesn't|don't)\s+(?:untap|tap|gain|lose|draw|deal|trigger|cause|empty|die|discard|mill|sacrifice|create|enter|cast|play|search|attack|block)\b/i.test(
      text
    )
  ) {
    return true;
  }
  if (/\bskip\s+(?:your|their|the|each|that\s+player's)\b/i.test(text)) return true;
  if (/\b(?:gains?|draws?|loses?|deals?)\s+no\s+(?:life|cards?|damage)\b/i.test(text)) return true;
  if (/\bno\s+player\s+(?:may|can)\b/i.test(text)) return true;

  return false;
}

// ============================================================================
// Dynamic / Scaling Quantity Parser (NEVER collapses X / scaling to 1)
// ============================================================================

function normalizeMetricPhrase(raw: string): string {
  return slugify(
    raw
      .trim()
      .replace(/^the\s+number\s+of\s+/i, 'count_')
      .replace(/^the\s+total\s+/i, 'total_')
      .replace(/^the\s+greatest\s+/i, 'max_')
      .replace(/^your\s+devotion\s+to\s+/i, 'devotion_')
      .replace(/\.$/, '')
  );
}

/**
 * Detect dynamic/scaling expressions (`X`, `twice X`, `equal to ...`, `for each ...`,
 * `that many`, `that much`, `half ...`) inside an effect clause so they are never
 * silently collapsed to a hardcoded constant `1`.
 */
export function parseDynamicAmount(clause: string): DynamicAmountSpec | null {
  const text = normalizeMinus(stripReminderText(clause)).trim();
  if (!text) return null;

  // 1. "twice X" / "two times X"
  if (/\b(?:twice|two\s+times|2\s+times)\s+x\b/i.test(text)) {
    return { kind: 'twice_x', formula: 'twice_x' };
  }

  // 2. "X plus N" / "X minus N"
  const xPlusMatch = text.match(/\bx\s+plus\s+(\d+|\w+)\b/i);
  if (xPlusMatch) {
    const n = parseFixedAmount(xPlusMatch[1]);
    if (n !== null) return { kind: 'x_plus_n', formula: `x_plus_${n}`, baseAmount: n };
  }
  const xMinusMatch = text.match(/\bx\s+minus\s+(\d+|\w+)\b/i);
  if (xMinusMatch) {
    const n = parseFixedAmount(xMinusMatch[1]);
    if (n !== null) return { kind: 'x_minus_n', formula: `x_minus_${n}`, baseAmount: n };
  }

  // 3. "half ... rounded up/down"
  const halfMatch = text.match(/\bhalf\s+([^,.]+?)(?:,\s*rounded\s+(up|down))?(?:[.,]|$)/i);
  if (halfMatch) {
    const dir = (halfMatch[2] ?? 'down').toLowerCase() === 'up' ? 'up' : 'down';
    const metric = normalizeMetricPhrase(halfMatch[1]);
    return {
      kind: dir === 'up' ? 'half_rounded_up' : 'half_rounded_down',
      formula: `half_${metric}_rounded_${dir}`,
      metric,
    };
  }

  // 4. "equal to ..."
  const equalToMatch = text.match(/\bequal\s+to\s+([^.;,]+?)(?:\s+to\s+(?:any\s+target|target\s+[^.,;]+|each\s+[^.,;]+)|[.,;]|$)/i);
  if (equalToMatch) {
    const metric = normalizeMetricPhrase(equalToMatch[1]);
    if (metric) {
      return { kind: 'equal_to', formula: `eq_${metric}`, metric };
    }
  }

  // 5. "for each ..."
  const forEachMatch = text.match(/\bfor\s+each\s+([^.;,]+)/i);
  if (forEachMatch) {
    const unit = slugify(forEachMatch[1].replace(/\s+until\s+end\s+of\s+turn$/i, ''));
    // Extract base multiplier if present before "for each"
    const before = text.slice(0, forEachMatch.index ?? 0);
    const numMatch = before.match(
      /\b(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:life|damage|cards?|\+1\/\+1|-1\/-1|(?:tapped\s+)?\d+\/\d+|[a-z]+\s+tokens?|mana|\{[WUBRGC]\})/i
    );
    const baseAmount = numMatch ? (parseFixedAmount(numMatch[1]) ?? 1) : 1;
    return {
      kind: 'for_each',
      formula: `per_${baseAmount}_${unit}`,
      baseAmount,
      metric: unit,
    };
  }

  // 6. "that many" / "that much"
  if (/\bthat\s+(?:many|much)\b/i.test(text)) {
    return { kind: 'that_many', formula: 'that_many' };
  }

  // 7. Variable X quantities ("X cards", "X life", "X damage", "X +1/+1 counters", "+X/+X", "-X/-X", "X 1/1", "X/X", "X mana", "scry X", "surveil X", "connives X", "amass ... X")
  if (
    /\b(?:draws?|gains?|loses?|deals?|mills?|discards?|creates?|puts?|scry|surveil|connives?|proliferates?|adds?|pays?|removes?|exiles?|amass(?:\s+[a-z]+)?)\s+(?:up\s+to\s+)?x\b/i.test(
      text
    ) ||
    /[+-]x\/[+-](?:x|\d+)|[+-]\d+\/[+-]x/i.test(text) ||
    /\bx\/x\b/i.test(text) ||
    /\bx\s+(?:tapped\s+)?\d+\/\d+\b/i.test(text) ||
    /\bx\s+(?:treasure|clue|food|blood|map|powerstone)\s+tokens?\b/i.test(text) ||
    /\bx\s+cards?\b/i.test(text) ||
    /\bx\s+life\b/i.test(text) ||
    /\bx\s+damage\b/i.test(text) ||
    /\bx\s+[+-]\d+\/[+-]\d+\s+counters?\b/i.test(text) ||
    /\bx\s+mana\b/i.test(text)
  ) {
    return { kind: 'x', formula: 'x' };
  }

  return null;
}

// ============================================================================
// Exact Target Legality Specification Parser
// ============================================================================

/**
 * Parse an MTG target/mass permanent or spell phrase into a structured
 * `ParsedTargetSpec`, strictly preserving qualifiers such as `nonblack`,
 * `tapped`, `nonland`, `artifact or enchantment`, `with flying`, `you control`,
 * `an opponent controls`, `power 4 or greater`, `mana value 3 or less`, etc.
 */
export function parseTargetSpecification(rawPhrase: string): ParsedTargetSpec | null {
  const phrase = normalizeMinus(stripReminderText(rawPhrase))
    .trim()
    .replace(/[.,;]+$/, '')
    .trim();
  if (!phrase) return null;

  let working = phrase;
  let selector: ParsedTargetSpec['selector'] = 'target';
  let count: number | undefined;
  let upTo = false;

  // Detect selector prefix
  const upToMatch = working.match(/^up\s+to\s+(a|an|one|two|three|four|five|\d+|x)\s+target\s+(.+)$/i);
  const multiTargetMatch = working.match(/^(one|two|three|four|five|\d+|x)\s+target\s+(.+)$/i);
  const anyNumTargetMatch = working.match(/^any\s+number\s+of\s+target\s+(.+)$/i);

  if (upToMatch) {
    selector = 'up_to';
    upTo = true;
    count = parseFixedAmount(upToMatch[1]) ?? undefined;
    working = upToMatch[2].trim();
  } else if (anyNumTargetMatch) {
    selector = 'up_to';
    upTo = true;
    working = anyNumTargetMatch[1].trim();
  } else if (multiTargetMatch) {
    selector = 'target';
    count = parseFixedAmount(multiTargetMatch[1]) ?? undefined;
    working = multiTargetMatch[2].trim();
  } else if (/^another\s+target\s+/i.test(working)) {
    selector = 'target';
    working = 'other ' + working.replace(/^another\s+target\s+/i, '').trim();
  } else if (/^target\s+/i.test(working)) {
    selector = 'target';
    working = working.replace(/^target\s+/i, '').trim();
  } else if (/^all\s+/i.test(working)) {
    selector = 'all';
    working = working.replace(/^all\s+/i, '').trim();
  } else if (/^each\s+/i.test(working)) {
    selector = 'each';
    working = working.replace(/^each\s+/i, '').trim();
  } else {
    return null;
  }

  let controllerScope: ParsedTargetSpec['controllerScope'] = 'any';
  const requiredKeywords: string[] = [];
  const negatedKeywords: string[] = [];
  const states: string[] = [];
  const negatedColors: ManaColor[] = [];
  const requiredColors: ManaColor[] = [];
  const negatedSubtypes: string[] = [];
  let nonLand = false;
  let nonBasic = false;
  let nonToken = false;
  let nonCreature = false;
  let other = false;
  let statFilter: string | undefined;

  // Postfix controller scope
  if (/\s+(?:an\s+opponent\s+controls|your\s+opponents\s+control|target\s+opponent\s+controls)$/i.test(working)) {
    controllerScope = 'opponent';
    working = working.replace(/\s+(?:an\s+opponent\s+controls|your\s+opponents\s+control|target\s+opponent\s+controls)$/i, '').trim();
  } else if (/\s+you\s+don't\s+control$/i.test(working)) {
    controllerScope = 'not_you';
    working = working.replace(/\s+you\s+don't\s+control$/i, '').trim();
  } else if (/\s+you\s+control$/i.test(working)) {
    controllerScope = 'you';
    working = working.replace(/\s+you\s+control$/i, '').trim();
  }

  // Postfix stat filters ("with power 4 or greater", "with mana value 3 or less", "with toughness 2 or less")
  const statMatch = working.match(
    /\s+with\s+(power|toughness|mana\s+value|converted\s+mana\s+cost)\s+(\d+|x)\s+or\s+(greater|less|more|fewer)$/i
  );
  if (statMatch) {
    const field = statMatch[1].toLowerCase().includes('mana') ? 'mv' : statMatch[1].toLowerCase();
    const cmp = statMatch[3].toLowerCase() === 'greater' || statMatch[3].toLowerCase() === 'more' ? 'gte' : 'lte';
    statFilter = `${field}_${cmp}_${statMatch[2].toLowerCase()}`;
    working = working.slice(0, statMatch.index).trim();
  }

  // Postfix "without <keyword>" / "with <keyword>"
  const withoutKwMatch = working.match(/\s+without\s+([a-z\s]+)$/i);
  if (withoutKwMatch) {
    const kws = extractKeywordsFromSegment(withoutKwMatch[1]);
    if (kws.length > 0) {
      negatedKeywords.push(...kws);
      working = working.slice(0, withoutKwMatch.index).trim();
    }
  }
  const withKwMatch = working.match(/\s+with\s+([a-z\s,]+)$/i);
  if (withKwMatch) {
    const kws = extractKeywordsFromSegment(withKwMatch[1]);
    if (kws.length > 0) {
      requiredKeywords.push(...kws);
      working = working.slice(0, withKwMatch.index).trim();
    }
  }

  // Postfix relative clauses ("that attacked this turn", "that dealt damage this turn", "with a +1/+1 counter on it")
  let extraPostfix: string | undefined;
  const relMatch = working.match(/\s+(that\s+.+|with\s+.+)$/i);
  if (relMatch) {
    extraPostfix = slugify(relMatch[1]);
    working = working.slice(0, relMatch.index).trim();
  }

  // Graveyard card target ("card from a graveyard", "card from your graveyard", "creature card from a graveyard")
  const gyMatch = working.match(/^([a-z\s-]*?card)s?\s+(?:from|in)\s+(a|your|an\s+opponent's|target\s+player's)\s+graveyard$/i);
  if (gyMatch) {
    const cardDesc = gyMatch[1].trim().toLowerCase();
    const gyOwner = gyMatch[2].trim().toLowerCase();
    const isUnqualifiedGyCard =
      selector === 'target' && !upTo && !count && cardDesc === 'card' && gyOwner === 'a' && !extraPostfix;
    const canonicalId = isUnqualifiedGyCard
      ? 'target_graveyard_card'
      : slugify(`${selector}_${cardDesc}_from_${gyOwner}_graveyard${extraPostfix ? '_' + extraPostfix : ''}`);
    return {
      raw: phrase,
      canonicalId,
      isUnqualifiedBase: isUnqualifiedGyCard,
      baseKind: isUnqualifiedGyCard ? 'target_graveyard_card' : undefined,
      selector,
      count,
      upTo,
      cardTypes: [cardDesc],
      nonLand: false,
      nonBasic: false,
      nonToken: false,
      nonCreature: false,
      other: false,
      negatedColors,
      requiredColors,
      negatedSubtypes,
      states,
      requiredKeywords,
      negatedKeywords,
      controllerScope: gyOwner === 'your' ? 'you' : gyOwner.includes('opponent') ? 'opponent' : 'any',
      statFilter,
    };
  }

  // Prefix qualifiers (iterate until no more known prefixes strip off)
  let changed = true;
  while (changed) {
    changed = false;
    const lower = working.toLowerCase();

    if (/^other\s+/.test(lower)) {
      other = true;
      working = working.slice(6).trim();
      changed = true;
      continue;
    }
    if (/^nonland\s+/.test(lower)) {
      nonLand = true;
      working = working.slice(8).trim();
      changed = true;
      continue;
    }
    if (/^nonbasic\s+/.test(lower)) {
      nonBasic = true;
      working = working.slice(9).trim();
      changed = true;
      continue;
    }
    if (/^nontoken\s+/.test(lower)) {
      nonToken = true;
      working = working.slice(9).trim();
      changed = true;
      continue;
    }
    if (/^noncreature\s+/.test(lower)) {
      nonCreature = true;
      working = working.slice(12).trim();
      changed = true;
      continue;
    }
    const nonColorMatch = working.match(/^non-?(white|blue|black|red|green)\s*,?\s*/i);
    if (nonColorMatch) {
      negatedColors.push(COLOR_MAP[nonColorMatch[1].toLowerCase()]);
      working = working.slice(nonColorMatch[0].length).trim();
      changed = true;
      continue;
    }
    const nonTypeMatch = working.match(/^non-?(artifact|enchantment|legendary|elf|zombie|dragon|human|goblin|spirit|demon|angel|merfolk|vampire|sliver|wall)\s*,?\s*/i);
    if (nonTypeMatch) {
      negatedSubtypes.push(nonTypeMatch[1].toLowerCase());
      working = working.slice(nonTypeMatch[0].length).trim();
      changed = true;
      continue;
    }
    const stateMatch = working.match(
      /^(tapped\s+or\s+blocking|attacking\s+or\s+blocking|tapped|untapped|attacking|blocking|blocked|unblocked|legendary|multicolored|monocolored|colorless|enchanted|equipped|modified|historic|face-down|snow)\s+/i
    );
    if (stateMatch) {
      states.push(slugify(stateMatch[1]));
      working = working.slice(stateMatch[0].length).trim();
      changed = true;
      continue;
    }
    const reqColorMatch = working.match(/^(white|blue|black|red|green)\s+/i);
    if (reqColorMatch) {
      requiredColors.push(COLOR_MAP[reqColorMatch[1].toLowerCase()]);
      working = working.slice(reqColorMatch[0].length).trim();
      changed = true;
      continue;
    }
  }

  // Parse core card type(s): strictly separate "nonland permanent" from "land"
  const normType = working.toLowerCase().trim();
  const cardTypes: string[] = [];

  if (/^creatures?$/i.test(normType)) cardTypes.push('creature');
  else if (/^artifacts?$/i.test(normType)) cardTypes.push('artifact');
  else if (/^enchantments?$/i.test(normType)) cardTypes.push('enchantment');
  else if (/^permanents?$/i.test(normType)) cardTypes.push('permanent');
  else if (/^lands?$/i.test(normType)) cardTypes.push('land');
  else if (/^planeswalkers?$/i.test(normType)) cardTypes.push('planeswalker');
  else if (/^spells?$/i.test(normType)) cardTypes.push('spell');
  else if (/^battles?$/i.test(normType)) cardTypes.push('battle');
  else if (/^graveyards?$/i.test(normType)) cardTypes.push('graveyard');
  else if (/^artifacts?\s+(?:or|and)\s+enchantments?$/i.test(normType)) cardTypes.push('artifact', 'enchantment');
  else if (/^enchantments?\s+(?:or|and)\s+artifacts?$/i.test(normType)) cardTypes.push('enchantment', 'artifact');
  else if (/^creatures?\s+(?:or|and)\s+planeswalkers?$/i.test(normType)) cardTypes.push('creature', 'planeswalker');
  else if (/^creatures?\s+(?:or|and)\s+artifacts?$/i.test(normType)) cardTypes.push('creature', 'artifact');
  else if (/^artifacts?\s+(?:or|and)\s+creatures?$/i.test(normType)) cardTypes.push('artifact', 'creature');
  else if (/^creatures?\s+(?:or|and)\s+enchantments?$/i.test(normType)) cardTypes.push('creature', 'enchantment');
  else if (/^artifacts?,\s*creatures?,\s*(?:or|and)\s+enchantments?$/i.test(normType))
    cardTypes.push('artifact', 'creature', 'enchantment');
  else if (/^artifacts?,\s*enchantments?,\s*(?:or|and)\s+creatures?$/i.test(normType))
    cardTypes.push('artifact', 'enchantment', 'creature');
  else if (/^artifacts?\s+(?:or|and)\s+lands?$/i.test(normType)) cardTypes.push('artifact', 'land');
  else if (/^instants?\s+(?:or|and)\s+sorcery\s+spells?$/i.test(normType)) cardTypes.push('instant_spell', 'sorcery_spell');
  else if (/^instant\s+spells?$/i.test(normType)) cardTypes.push('instant_spell');
  else if (/^sorcery\s+spells?$/i.test(normType)) cardTypes.push('sorcery_spell');
  else if (/^creature\s+spells?$/i.test(normType)) cardTypes.push('creature_spell');
  else if (/^artifact\s+spells?$/i.test(normType)) cardTypes.push('artifact_spell');
  else if (/^enchantment\s+spells?$/i.test(normType)) cardTypes.push('enchantment_spell');
  else if (/^artifact\s+or\s+enchantment\s+spells?$/i.test(normType)) cardTypes.push('artifact_spell', 'enchantment_spell');
  else if (/^activated\s+or\s+triggered\s+abilit(?:y|ies)$/i.test(normType)) cardTypes.push('activated_or_triggered_ability');
  else if (/^players?\s+or\s+planeswalkers?$/i.test(normType)) cardTypes.push('player', 'planeswalker');
  else if (/^creatures?,\s*players?,\s*or\s+planeswalkers?$/i.test(normType)) cardTypes.push('creature', 'player', 'planeswalker');
  else return null;

  // Determine whether this is an EXACT unqualified base target matching CompiledEffectAction
  const hasQualifiers =
    upTo ||
    (count !== undefined && count !== 1) ||
    other ||
    nonBasic ||
    nonToken ||
    negatedColors.length > 0 ||
    requiredColors.length > 0 ||
    negatedSubtypes.length > 0 ||
    states.length > 0 ||
    requiredKeywords.length > 0 ||
    negatedKeywords.length > 0 ||
    controllerScope !== 'any' ||
    Boolean(statFilter) ||
    Boolean(extraPostfix);

  let baseKind: ParsedTargetSpec['baseKind'];
  if (!hasQualifiers && cardTypes.length === 1) {
    const t = cardTypes[0];
    if (selector === 'target') {
      if (t === 'creature' && !nonLand && !nonCreature) baseKind = 'target_creature';
      else if (t === 'artifact' && !nonLand && !nonCreature) baseKind = 'target_artifact';
      else if (t === 'enchantment' && !nonLand && !nonCreature) baseKind = 'target_enchantment';
      else if (t === 'permanent' && nonLand && !nonCreature) baseKind = 'target_nonland_permanent';
      else if (t === 'permanent' && !nonLand && !nonCreature) baseKind = 'target_permanent';
      else if (t === 'spell' && !nonCreature && !nonLand) baseKind = 'target_spell';
      else if (t === 'spell' && nonCreature && !nonLand) baseKind = 'target_noncreature_spell';
    } else if (selector === 'all' || selector === 'each') {
      if (t === 'creature' && !nonLand && !nonCreature) baseKind = 'all_creatures';
      else if (t === 'artifact' && !nonLand && !nonCreature) baseKind = 'all_artifacts';
      else if (t === 'enchantment' && !nonLand && !nonCreature) baseKind = 'all_enchantments';
      else if (t === 'permanent' && nonLand && !nonCreature) baseKind = 'all_nonland_permanents';
    }
  }

  // Build deterministic canonical ID preserving EVERY qualifier
  const idParts: string[] = [];
  if (upTo) idParts.push('up_to');
  if (count !== undefined && count !== 1) idParts.push(String(count));
  idParts.push(selector === 'up_to' ? 'target' : selector);
  if (other) idParts.push('other');
  if (nonLand) idParts.push('nonland');
  if (nonBasic) idParts.push('nonbasic');
  if (nonToken) idParts.push('nontoken');
  if (nonCreature) idParts.push('noncreature');
  for (const c of negatedColors) idParts.push(`non${COLOR_CODE_TO_WORD[c]}`);
  for (const c of requiredColors) idParts.push(COLOR_CODE_TO_WORD[c]);
  for (const s of negatedSubtypes) idParts.push(`non${s}`);
  for (const st of states) idParts.push(st);
  idParts.push(cardTypes.join('_or_'));
  for (const kw of requiredKeywords) idParts.push(`with_${slugify(kw)}`);
  for (const kw of negatedKeywords) idParts.push(`without_${slugify(kw)}`);
  if (statFilter) idParts.push(statFilter);
  if (extraPostfix) idParts.push(extraPostfix);
  if (controllerScope === 'you') idParts.push('you_control');
  else if (controllerScope === 'opponent') idParts.push('opponent_controls');
  else if (controllerScope === 'not_you') idParts.push('you_dont_control');

  const canonicalId = baseKind ?? idParts.join('_');

  return {
    raw: phrase,
    canonicalId,
    isUnqualifiedBase: Boolean(baseKind),
    baseKind,
    selector,
    count,
    upTo,
    cardTypes,
    nonLand,
    nonBasic,
    nonToken,
    nonCreature,
    other,
    negatedColors,
    requiredColors,
    negatedSubtypes,
    states,
    requiredKeywords,
    negatedKeywords,
    controllerScope,
    statFilter,
  };
}

// ============================================================================
// Subject Attribution Helper (NEVER misattributes opponent/controller to self!)
// ============================================================================

function parseSubjectPrefix(rawSubject: string): SubjectScope | null {
  const s = rawSubject
    .trim()
    .toLowerCase()
    .replace(/^then\s+/, '')
    .replace(/\s+may$/, '')
    .trim();

  if (!s || s === 'you') return 'self';
  if (s === 'each player' || s === 'all players') return 'each_player';
  if (s === 'each other player') return 'each_other_player';
  if (s === 'each opponent' || s === 'each of your opponents') return 'each_opponent';
  if (s === 'an opponent') return 'an_opponent';
  if (s === 'target player') return 'target_player';
  if (s === 'another target player') return 'another_target_player';
  if (s === 'target opponent') return 'target_opponent';
  if (s === 'chosen player' || s === 'the chosen player') return 'chosen_player';
  if (/^(?:its|target\s+(?:creature's|permanent's|spell's)|that\s+(?:creature's|permanent's|spell's|artifact's|enchantment's|land's))\s+controller$/i.test(s))
    return 'its_controller';
  if (/^(?:its|target\s+(?:creature's|permanent's|spell's)|that\s+(?:creature's|permanent's|spell's|card's))\s+owner$/i.test(s))
    return 'its_owner';
  if (/^(?:that\s+player|they|the\s+player)$/i.test(s)) return 'that_player';
  if (/^(?:the\s+)?defending\s+player$/i.test(s)) return 'defending_player';
  if (/^(?:the\s+)?attacking\s+player$/i.test(s)) return 'attacking_player';
  if (/^(?:the\s+)?active\s+player$/i.test(s)) return 'active_player';
  return null;
}

const SUBJECT_PREFIX_PATTERN =
  '(?:(?:you(?:\\s+may)?|each\\s+other\\s+player|each\\s+player|all\\s+players|each\\s+opponent|each\\s+of\\s+your\\s+opponents|an\\s+opponent|another\\s+target\\s+player|target\\s+player|target\\s+opponent|(?:the\\s+)?chosen\\s+player|(?:its|target\\s+(?:creature\'s|permanent\'s|spell\'s)|that\\s+(?:creature\'s|permanent\'s|spell\'s|artifact\'s|enchantment\'s|land\'s))\\s+controller|(?:its|target\\s+(?:creature\'s|permanent\'s|spell\'s)|that\\s+(?:creature\'s|permanent\'s|spell\'s|card\'s))\\s+owner|that\\s+player|they|(?:the\\s+)?defending\\s+player|(?:the\\s+)?attacking\\s+player|(?:the\\s+)?active\\s+player)(?:\\s+may)?\\s+)?';

// Pre-compiled module-level RegExps (zero per-clause RegExp construction / V8 JIT re-compilation!)
const RE_INVESTIGATE = new RegExp(
  `^(${SUBJECT_PREFIX_PATTERN})(investigates?)(?:\\s+(twice|(?:one|two|three|four|five|\\d+|x)\\s+times))?$`,
  'i'
);
const RE_DRAW = new RegExp(
  `^(${SUBJECT_PREFIX_PATTERN})(draws?)\\s+(a|an|\\w+|\\d+)\\s+cards?(?:\\s+(for\\s+each\\s+.+|equal\\s+to\\s+.+))?$`,
  'i'
);
const RE_DRAW_EQUAL = new RegExp(
  `^(${SUBJECT_PREFIX_PATTERN})(draws?)\\s+cards?\\s+(equal\\s+to\\s+.+)$`,
  'i'
);
const RE_GAIN_LIFE_EQUAL = new RegExp(
  `^(${SUBJECT_PREFIX_PATTERN})(gains?)\\s+life\\s+(equal\\s+to\\s+.+)$`,
  'i'
);
const RE_GAIN_LIFE = new RegExp(
  `^(${SUBJECT_PREFIX_PATTERN})(gains?)\\s+(that\\s+much|\\w+|\\d+)\\s+life(?:\\s+(for\\s+each\\s+.+)|,\\s*(where\\s+x\\s+is\\s+.+))?$`,
  'i'
);
const RE_LOSE_LIFE_EQUAL = new RegExp(
  `^(${SUBJECT_PREFIX_PATTERN})(loses?)\\s+life\\s+(equal\\s+to\\s+.+)$`,
  'i'
);
const RE_LOSE_HALF_LIFE = new RegExp(
  `^(${SUBJECT_PREFIX_PATTERN})(loses?)\\s+(half\\s+(?:their|your)\\s+life(?:\\s+total)?(?:,\\s*rounded\\s+(?:up|down))?)$`,
  'i'
);
const RE_LOSE_LIFE = new RegExp(
  `^(${SUBJECT_PREFIX_PATTERN})(loses?)\\s+(that\\s+much|\\w+|\\d+)\\s+life(?:\\s+(for\\s+each\\s+.+)|,\\s*(where\\s+x\\s+is\\s+.+))?$`,
  'i'
);
const RE_TOKEN_COPY = new RegExp(
  `^(${SUBJECT_PREFIX_PATTERN})(creates?)\\s+(a|an|\\w+|\\d+)\\s+tokens?\\s+that(?:'s|\\s+is|\\s+are)\\s+(?:a\\s+)?cop(?:y|ies)\\s+of\\s+(.+)$`,
  'i'
);
const RE_STD_TOKEN = new RegExp(
  `^(${SUBJECT_PREFIX_PATTERN})(creates?)\\s+(a|an|that\\s+many|\\w+|\\d+)\\s+(tapped\\s+)?(treasure|clue|food|blood|map|powerstone|gold|junk)\\s+tokens?(?:\\s+(tapped))?(?:\\s+(for\\s+each\\s+.+|equal\\s+to\\s+.+))?$`,
  'i'
);
const RE_CREATURE_TOKEN = new RegExp(
  `^(${SUBJECT_PREFIX_PATTERN})(creates?)\\s+(a|an|that\\s+many|x\\s+(?:minus|plus)\\s+(?:\\w+|\\d+)|\\w+|\\d+)\\s+(tapped\\s+)?(?:legendary\\s+)?(\\d+|x|\\*)\\/(\\d+|x|\\*)\\s+([a-z\\s-]+?)\\s+(?:(artifact|enchantment)\\s+)?creature\\s+tokens?(?:\\s+with\\s+([^.;]+?))?(?:\\s+(tapped(?:\\s+and\\s+attacking)?|that's\\s+tapped(?:\\s+and\\s+attacking)?|that\\s+are\\s+tapped(?:\\s+and\\s+attacking)?))?(?:\\s+(for\\s+each\\s+.+|equal\\s+to\\s+.+))?$`,
  'i'
);
const RE_POISON_COUNTER = new RegExp(
  `^(${SUBJECT_PREFIX_PATTERN})(gets?)\\s+(a|an|\\w+|\\d+)\\s+(poison|experience|rad)\\s+counters?(?:\\s+(for\\s+each\\s+.+))?$`,
  'i'
);
const RE_SEARCH_LIBRARY = new RegExp(
  `^(${SUBJECT_PREFIX_PATTERN})(search(?:es)?)\\s+(?:your|their)\\s+library\\s+for\\s+(.+)$`,
  'i'
);
const RE_SCRY = new RegExp(`^(${SUBJECT_PREFIX_PATTERN})(scry|scries)\\s+(\\w+|\\d+)$`, 'i');
const RE_SURVEIL = new RegExp(`^(${SUBJECT_PREFIX_PATTERN})(surveils?)\\s+(\\w+|\\d+)$`, 'i');
const RE_MILL = new RegExp(
  `^(${SUBJECT_PREFIX_PATTERN})(mills?)\\s+(a|an|that\\s+many|\\w+|\\d+)\\s+cards?(?:\\s+(for\\s+each\\s+.+|equal\\s+to\\s+.+))?$`,
  'i'
);
const RE_DISCARD_HAND = new RegExp(
  `^(${SUBJECT_PREFIX_PATTERN})(discards?)\\s+(?:your|their|his\\s+or\\s+her)\\s+hand$`,
  'i'
);
const RE_DISCARD = new RegExp(
  `^(${SUBJECT_PREFIX_PATTERN})(discards?)\\s+(a|an|that\\s+many|\\w+|\\d+)\\s+cards?(?:\\s+at\\s+random)?(?:\\s+(for\\s+each\\s+.+))?$`,
  'i'
);
const RE_SACRIFICE = new RegExp(
  `^(${SUBJECT_PREFIX_PATTERN})(sacrifices?)\\s+(a|an|that\\s+many|\\w+|\\d+)\\s+(?:nontoken\\s+)?(creature|permanent|artifact|land|enchantment|nonland\\s+permanent|creature\\s+or\\s+planeswalker)s?(?:\\s+of\\s+(?:their|his\\s+or\\s+her)\\s+choice)?(?:\\s+(for\\s+each\\s+.+))?$`,
  'i'
);

const EXPLICIT_PLAYER_SUBJECT_REGEX =
  /^((?:each\s+other\s+player|each\s+player|all\s+players|each\s+opponent|each\s+of\s+your\s+opponents|an\s+opponent|another\s+target\s+player|target\s+player|target\s+opponent|(?:the\s+)?chosen\s+player|(?:its|target\s+(?:creature's|permanent's|spell's)|that\s+(?:creature's|permanent's|spell's|artifact's|enchantment's|land's))\s+controller|(?:its|target\s+(?:creature's|permanent's|spell's)|that\s+(?:creature's|permanent's|spell's|card's))\s+owner|that\s+player|they|(?:the\s+)?defending\s+player|(?:the\s+)?attacking\s+player|(?:the\s+)?active\s+player)(?:\s+may)?)\s+/i;

const ANY_EXPLICIT_LEADING_SUBJECT_REGEX =
  /^(?:you(?:\s+may)?|each\s+other\s+player|each\s+player|all\s+players|each\s+opponent|each\s+of\s+your\s+opponents|an\s+opponent|another\s+target\s+player|target\s+player|target\s+opponent|(?:the\s+)?chosen\s+player|(?:its|target\s+(?:creature's|permanent's|spell's)|that\s+(?:creature's|permanent's|spell's|artifact's|enchantment's|land's))\s+controller|(?:its|target\s+(?:creature's|permanent's|spell's)|that\s+(?:creature's|permanent's|spell's|card's))\s+owner|that\s+player|they|(?:the\s+)?defending\s+player|(?:the\s+)?attacking\s+player|(?:the\s+)?active\s+player)\s+/i;

const PLAYER_CONTINUATION_VERB_REGEX =
  /^(?:draws?|gains?|loses?|creates?|mills?|discards?|sacrifices?|scry|scries|surveils?|investigates?|search(?:es)?|gets?)\b/i;

/**
 * Guard against 3rd-person singular `-s` verbs (e.g. "discards a card", "draws a card")
 * EVER compiling as `subject === 'self'`! When `subject === 'self'`, the verb MUST be
 * in base/imperative form (never ending in 3rd-person `-s` / `scries` / `searches`).
 */
function isValidVerbForSubject(verb: string, subject: SubjectScope): boolean {
  const lower = verb.toLowerCase();
  if (subject !== 'self') return true;
  if (
    lower === 'draws' ||
    lower === 'gains' ||
    lower === 'loses' ||
    lower === 'creates' ||
    lower === 'mills' ||
    lower === 'discards' ||
    lower === 'sacrifices' ||
    lower === 'scries' ||
    lower === 'surveils' ||
    lower === 'investigates' ||
    lower === 'searches' ||
    lower === 'gets'
  ) {
    return false;
  }
  return true;
}

/**
 * Resolve a target/subject phrase STRICTLY against `isSelfCardReference`,
 * `parseTargetSpecification`, or explicit own-board phrases.
 * NEVER falls back to arbitrary `slugify(raw)` so unparsed/conditional phrases
 * cannot accidentally compile!
 */
function resolveStrictTargetOrSelf(
  raw: string,
  card: CardData,
  options?: { allowOwnBoard?: boolean }
): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (isSelfCardReference(trimmed, card)) return 'self';
  if (options?.allowOwnBoard) {
    if (/^(?:all\s+)?creatures\s+you\s+control$/i.test(trimmed)) return 'all_own_creatures';
    if (/^(?:all\s+)?permanents\s+you\s+control$/i.test(trimmed)) return 'all_own_permanents';
  }
  const normalized = /^creatures\s+(?:your\s+opponents\s+control|you\s+don't\s+control)$/i.test(trimmed)
    ? `all ${trimmed}`
    : trimmed;
  const spec = parseTargetSpecification(normalized);
  return spec ? spec.canonicalId : null;
}

// ============================================================================
// Compound & Multi-Sentence Splitting
// ============================================================================

const AND_SPLIT_REGEX =
  /(?:,\s*|\s+)and\s+(?=(?:you(?:\s+may)?\s+|each\s+(?:other\s+)?(?:player|opponent)\s+|all\s+players\s+|target\s+(?:player|opponent|creature|artifact|enchantment|permanent|nonland)\s+|its\s+controller\s+|that\s+player\s+|(?:draws?|gains?|loses?|scry|scries|surveils?|mills?|discards?|creates?|destroy|exile|return|counter|put|tap|untap|sacrifices?|add|search(?:es)?|proliferate|investigates?|populate|explore|connive|goad|amass|become)\b))/i;

function splitIntoClauses(rawText: string): string[] {
  const cleaned = stripReminderText(rawText).trim();
  if (!cleaned) return [];

  // Mask quoted strings so periods / commas inside granted abilities do not split the outer clause
  const { masked, quotes } = maskQuotedText(cleaned);
  const restore = (s: string) =>
    s.replace(/__QUOTE_(\d+)__/g, (_, i) => `"${quotes[Number(i)]}"`).trim();

  // Check whole-clause Blink/Flicker BEFORE sentence splitting
  if (
    /^exile\s+[^.]+\.\s*return\s+(?:it|that\s+card|those\s+cards)\s+to\s+the\s+battlefield/i.test(masked) ||
    /^exile\s+[^,]+,\s*then\s+return\s+(?:it|that\s+card|those\s+cards)\s+to\s+the\s+battlefield/i.test(masked)
  ) {
    return [restore(masked)];
  }

  // Check whole-clause Act of Treason ("Gain control of target creature until end of turn. Untap that creature. It gains haste until end of turn.")
  if (/^gain\s+control\s+of\s+target\s+creature\s+until\s+end\s+of\s+turn\.\s*untap\s+(?:that\s+creature|it)\./i.test(masked)) {
    return [restore(masked)];
  }

  // Check impulse exile ("Exile the top N cards of your library. Until ..., you may play ...")
  if (
    /^exile\s+the\s+top\s+(?:card|\w+\s+cards|\d+\s+cards|x\s+cards)\s+of\s+your\s+library\.\s*(?:until\s+[^,]+,\s*)?you\s+may\s+play/i.test(
      masked
    )
  ) {
    return [restore(masked)];
  }

  // Check "Look at the top N cards of your library. Put ..."
  if (/^look\s+at\s+the\s+top\s+[^.]+\.\s*(?:you\s+may\s+reveal|put\s+)/i.test(masked)) {
    return [restore(masked)];
  }

  // Keep "<subj> explores, then it explores again" unified as ONE clause (e.g. Over the Edge)
  if (/^[^,]+?\s+explores?,\s*then\s+(?:it|that\s+creature)\s+explores?\s+again\.?$/i.test(masked)) {
    return [restore(masked)];
  }

  // Keep "Put <N> <+/-P/T> counter(s) on a creature you control. It gains <kw> until end of turn." unified (e.g. Kayla's Command)
  if (
    /^put\s+(?:a|an|\d+|one|two|three|four|five)\s+[+-]\d+\/[+-]\d+\s+counters?\s+on\s+a\s+creature\s+you\s+control\.\s*(?:it|that\s+creature)\s+gains?\s+[a-z\s,]+\s+until\s+end\s+of\s+turn\.?$/i.test(
      masked
    )
  ) {
    return [restore(masked)];
  }

  // Split by sentence-ending periods or semicolons
  const rawSentences = masked
    .split(/(?:\.\s+|\;\s+)/)
    .map((s) => s.replace(/\.$/, '').trim())
    .filter(Boolean);

  // Pair adjacent "You may <cost>." + "If you do / If you don't / Otherwise ..." sentences
  // so multi-sentence optional costs NEVER leak an unconditional cost or follow-up!
  const sentences: string[] = [];
  for (let i = 0; i < rawSentences.length; i++) {
    const cur = rawSentences[i];
    const next = rawSentences[i + 1];
    if (
      /^you\s+may\s+/i.test(cur) &&
      next &&
      /^(?:if\s+you\s+do|when\s+you\s+do|if\s+you\s+don't|otherwise)\b/i.test(next)
    ) {
      let grouped = `${cur}. ${next}`;
      i++;
      while (
        rawSentences[i + 1] &&
        /^(?:if\s+you\s+do|when\s+you\s+do|if\s+you\s+don't|otherwise)\b/i.test(rawSentences[i + 1])
      ) {
        i++;
        grouped = `${grouped}. ${rawSentences[i]}`;
      }
      sentences.push(grouped);
      continue;
    }
    // Pair trailing-condition + "Otherwise, ..." blocks (e.g. Scouring Swarm: "create a tapped token that's a copy of this creature if seven or more land cards are in your graveyard. Otherwise, create a tapped 1/1 black Insect creature token with flying.")
    if (/\bif\s+[^.]+$/i.test(cur) && next && /^otherwise,\s+/i.test(next)) {
      sentences.push(`${cur}. ${next}`);
      i++;
      continue;
    }
    sentences.push(cur);
  }

  const result: string[] = [];
  for (const sentence of sentences) {
    // Keep paired optional-cost blocks and conditional/otherwise blocks intact
    if (
      /^you\s+may\s+[^.]+\.\s*(?:if\s+you\s+do|when\s+you\s+do|if\s+you\s+don't|otherwise)\b/i.test(sentence) ||
      /\bif\s+[^.]+\.\s*otherwise,\s+/i.test(sentence)
    ) {
      result.push(restore(sentence));
      continue;
    }

    // CRITICAL GUARDRAIL: Keep leading conditional/trigger sentences COMPLETELY intact —
    // NEVER split "If you do, discard a card, then draw two cards" or
    // "If you control an artifact, destroy target creature and draw a card" or
    // "Otherwise, draw two cards, then discard a card"!
    if (/^(?:if|otherwise|as\s+long\s+as|unless|when|whenever|at\s+the\s+beginning\s+of)\b/i.test(sentence)) {
      result.push(restore(sentence));
      continue;
    }

    // Keep search-library + put + shuffle unified as ONE clause
    if (/\bsearch(?:es)?\s+(?:your|their)\s+library\s+for\b/i.test(sentence)) {
      result.push(restore(sentence));
      continue;
    }

    // Keep Blink/Flicker unified as ONE clause
    if (/^exile\s+[^,]+,\s*then\s+return\s+(?:it|that\s+card|those\s+cards)\s+to\s+the\s+battlefield/i.test(sentence)) {
      result.push(restore(sentence));
      continue;
    }

    // Keep replacement/prohibition sentence intact so it gets cleanly rejected as a whole
    if (isReplacementOrProhibitionClause(sentence)) {
      result.push(restore(sentence));
      continue;
    }

    // Capture any leading non-self player subject ("Target opponent", "Each player", "Its controller", "All players")
    // so compound ", then " / " and " continuations inherit that subject instead of falling back to 'self'!
    const leadSubjMatch = sentence.match(EXPLICIT_PLAYER_SUBJECT_REGEX);
    const leadingNonSelfSubject = leadSubjMatch ? leadSubjMatch[1].trim() : null;

    // Split on ", then " (e.g. "Draw two cards, then discard a card", "Target opponent draws two cards, then discards a card")
    const thenParts = sentence.split(/,\s*then\s+/i).map((p) => p.trim()).filter(Boolean);

    let partIndex = 0;
    for (const part of thenParts) {
      // Don't split "gets +N/+N and gains <kw> until end of turn" or "has <kw> and <kw>"
      const subParts = /\bgets?\s+[+-][\dx]+\/[+-][\dx]+\s+and\s+gains?\b/i.test(part)
        ? [part]
        : part.split(AND_SPLIT_REGEX).map((p) => p.trim()).filter(Boolean);

      for (const sp of subParts) {
        // Split Oxford-comma 2-clause drain prefixes ("each opponent loses 1 life, you gain 1 life[, and you draw a card]")
        const commaDrainMatch = sp.match(
          /^((?:each\s+opponent|target\s+opponent|each\s+other\s+player)\s+loses?\s+.+?\s+life),\s*(you\s+gain\s+.+?\s+life)$/i
        );
        if (commaDrainMatch) {
          result.push(restore(commaDrainMatch[1].trim()));
          result.push(restore(commaDrainMatch[2].trim()));
          partIndex++;
          continue;
        }
        let finalClause = sp;
        if (
          partIndex > 0 &&
          leadingNonSelfSubject &&
          !ANY_EXPLICIT_LEADING_SUBJECT_REGEX.test(finalClause) &&
          PLAYER_CONTINUATION_VERB_REGEX.test(finalClause)
        ) {
          finalClause = `${leadingNonSelfSubject} ${finalClause}`;
        }
        result.push(restore(finalClause));
        partIndex++;
      }
    }
  }

  return result;
}

// ============================================================================
// Single-Clause Effect Action Parser
// ============================================================================

function parseSingleEffectClause(clause: string, card: CardData): CompiledEffectAction[] {
  const stripped = stripReminderText(clause).trim().replace(/\.$/, '').trim();
  if (!stripped) return [];

  // Mask quoted text so inner granted-ability text never triggers outer matchers
  const { masked, quotes } = maskQuotedText(stripped);
  let text = normalizeMinus(masked).trim();

  // GUARDRAIL 1: Trigger headers are NOT direct effect clauses
  if (/^(?:[A-Za-z0-9'\s]{1,28}\s+—\s+)?(?:when|whenever|at\s+the\s+beginning\s+of)\b/i.test(text)) {
    return [];
  }

  // GUARDRAIL 2: Conditional follow-ups ("If you do, ...", "If they don't, ...", "Otherwise, ...")
  // must NEVER be compiled as unconditional positive effects when parsed standalone!
  if (/^(?:if\s+(?:you|they|a\s+player|that\s+player|an\s+opponent)\s+(?:do|don't|does|doesn't|did|didn't)|otherwise\b|if\s+it's\s+)/i.test(text)) {
    return [];
  }

  // GUARDRAIL 3: Replacement, prevention, and prohibition clauses MUST NEVER emit direct positive effects!
  if (isReplacementOrProhibitionClause(text)) {
    return [];
  }

  // Strip leading sequencing connector ("Then draw a card" -> "draw a card")
  text = text.replace(/^(?:and\s+then|then)\s+/i, '').trim();

  // Normalize leading "Until end of turn, <X>" to "<X> until end of turn"
  const leadEotMatch = text.match(/^until\s+end\s+of\s+turn,\s*(.+)$/i);
  if (leadEotMatch) {
    text = `${leadEotMatch[1].trim()} until end of turn`;
  }

  // Kicker conditional bonus ("If ~ was kicked, <effect>")
  if (text.toLowerCase().includes('was kicked,')) {
    const selfPatForKicker = getCardNameRegexPattern(card);
    const kickerBonusMatch = text.match(new RegExp(`^if\\s+(?:${selfPatForKicker}|this\\s+spell|it)\\s+was\\s+kicked,\\s*(.+)$`, 'i'));
    if (kickerBonusMatch) {
      const inner = parseExtendedEffectClause(kickerBonusMatch[1], card);
      if (inner.length > 0 && !inner.some((a) => a.type === 'manual_fallback')) {
        return [
          {
            type: 'scripted_handler',
            scriptId: `if_kicked:${inner.map(serializeActionForEmbeddedExpr).join('+')}`,
          },
        ];
      }
      return [];
    }
  }

  // GUARDRAIL 2b: Reject ALL remaining leading conditionals ("If ...", "Otherwise, ...", "As long as ...", "Unless ...")
  if (/^(?:if|otherwise|as\s+long\s+as|unless)\b/i.test(text)) {
    return [];
  }

  // A0. Scouring Swarm conditional self-copy vs Insect token ("create a tapped token that's a copy of this creature if seven or more land cards are in your graveyard. Otherwise, create a tapped 1/1 black Insect creature token with flying")
  if (
    /^create\s+a\s+tapped\s+token\s+that's\s+a\s+copy\s+of\s+(?:this\s+creature|scouring\s+swarm)\s+if\s+seven\s+or\s+more\s+land\s+cards\s+are\s+in\s+your\s+graveyard\.\s*otherwise,\s*create\s+a\s+tapped\s+1\/1\s+black\s+insect\s+creature\s+token\s+with\s+flying$/i.test(
      text
    )
  ) {
    return [{ type: 'scripted_handler', scriptId: 'v4:scouring_swarm_copy_or_insect' }];
  }

  // A1. Paired optional cost: "You may <cost>. If/When you do, <effect>" (strictly rejecting trailing "Otherwise..." branches)
  const pairedOptionalBlock = /^you\s+may\s+[^.]+\.\s*(?:if\s+you\s+do|when\s+you\s+do|if\s+you\s+don't|otherwise)\b/i.test(text);
  if (pairedOptionalBlock) {
    const optCostMatch = text.match(/^you\s+may\s+([^.]+)\.\s*(?:if|when)\s+you\s+do,\s*([^.]+)$/i);
    if (optCostMatch && !/\b(?:otherwise|if\s+you\s+don't)\b/i.test(text)) {
      const costSlug = slugify(optCostMatch[1]);
      const effActions = parseExtendedEffectClause(optCostMatch[2], card);
      if (effActions.length > 0 && !effActions.some((a) => a.type === 'manual_fallback')) {
        return [
          {
            type: 'scripted_handler',
            scriptId: `optional_do:${costSlug}->${effActions.map(serializeActionForEmbeddedExpr).join('+')}`,
          },
        ];
      }
    }
    return [];
  }

  // GUARDRAIL 2c: Reject trailing conditionals ("... if you control an artifact", "... as long as ...")
  // (Explicit "Counter target spell unless its controller pays ..." is handled cleanly in section D.)
  if (/\b(?:if\s+(?:you|a|an|it|that|there|this)|as\s+long\s+as)\b/i.test(text)) {
    return [];
  }
  if (/\bunless\b/i.test(text) && !/^(?:you\s+may\s+)?counter\s+/i.test(text)) {
    return [];
  }

  // GUARDRAIL 4: Pure granted-ability clause ("Target creature gains \"...\" until end of turn.")
  if (quotes.length > 0 && /\bgains?\s+__QUOTE_\d+__/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: `grant_ability_eot:${slugify(text)}` }];
  }

  // -------------------------------------------------------------------------
  // A. Compound Unified Idioms (Blink, Act of Treason, Impulse, Look-Top)
  // -------------------------------------------------------------------------

  // Strip standalone optional self prefix ("You may destroy ..." -> "destroy ...").
  // Non-self subjects ("Its controller may ...", "Target opponent may ...") are preserved untouched.
  const optSelfText = text.replace(/^you\s+may\s+/i, '').trim();
  const lower = text.toLowerCase();

  // A2. Blink / Flicker ("Exile <target>, then return it to the battlefield under its owner's control [at the beginning of the next end step]")
  const blinkMatch = optSelfText.match(
    /^exile\s+(.+?)(?:,\s*then|\.)\s*return\s+(?:it|that\s+card|those\s+cards)\s+to\s+the\s+battlefield(?:\s+(tapped))?\s+under\s+(its\s+owner's|their\s+owner's|their\s+owners'|your)\s+control(?:\s+(at\s+the\s+beginning\s+of\s+the\s+next\s+end\s+step))?$/i
  );
  if (blinkMatch) {
    const tgtId = resolveStrictTargetOrSelf(blinkMatch[1], card);
    if (!tgtId) return [];
    const tapped = blinkMatch[2] ? ':tapped' : '';
    const ctrl = blinkMatch[3].toLowerCase().includes('your') ? 'your_control' : 'owner';
    const timing = blinkMatch[4] ? 'next_end_step' : 'immediate';
    return [{ type: 'scripted_handler', scriptId: `blink:${tgtId}:${timing}:${ctrl}${tapped}` }];
  }

  // A3. Impulse draw ("Exile the top N cards of your library. Until ..., you may play ...")
  const impulseMatch = text.match(
    /^exile\s+the\s+top\s+(card|(?:a|an|one|two|three|four|five|\d+|x)\s+cards?)\s+of\s+your\s+library\.\s*(?:until\s+([^,]+),\s*)?you\s+may\s+play/i
  );
  if (impulseMatch) {
    const rawCount = impulseMatch[1].toLowerCase() === 'card' ? '1' : impulseMatch[1].split(/\s+/)[0];
    const isX = rawCount.toLowerCase() === 'x';
    const amt = isX ? 'x' : String(parseFixedAmount(rawCount) ?? 1);
    const dur = impulseMatch[2] ? slugify(impulseMatch[2]) : 'this_turn';
    return [{ type: 'scripted_handler', scriptId: `impulse_play:${amt}:${dur}` }];
  }

  // A4. Look at top N cards and put M into hand
  const lookTopMatch = text.match(
    /^look\s+at\s+the\s+top\s+(a|an|one|two|three|four|five|six|seven|\d+|x)\s+cards?\s+of\s+your\s+library\.\s*(?:you\s+may\s+reveal[^.]*\.\s*)?put\s+(a|an|one|two|three|\d+|up\s+to\s+\w+)\s+(?:of\s+them|card)?/i
  );
  if (lookTopMatch) {
    const topN = lookTopMatch[1].toLowerCase() === 'x' ? 'x' : String(parseFixedAmount(lookTopMatch[1]) ?? 1);
    const takeM = slugify(lookTopMatch[2]);
    return [{ type: 'scripted_handler', scriptId: `look_top_take:${topN}:${takeM}` }];
  }

  // A5. Act of Treason / Gain Control
  if (/^gain\s+control\s+of\s+target\s+creature\s+until\s+end\s+of\s+turn\b/i.test(text)) {
    const grantsHasteOrUntap = /\bhaste\b/i.test(text) || /\buntap\b/i.test(text);
    return [
      {
        type: 'scripted_handler',
        scriptId: grantsHasteOrUntap ? 'act_of_treason' : 'gain_control_creature_eot',
      },
    ];
  }
  const gainCtrlMatch = optSelfText.match(/^(?:you\s+)?gain\s+control\s+of\s+(target\s+.+)$/i);
  if (gainCtrlMatch) {
    const spec = parseTargetSpecification(gainCtrlMatch[1]);
    if (spec?.baseKind === 'target_creature') {
      return [{ type: 'scripted_handler', scriptId: 'gain_control_creature' }];
    }
    if (spec?.baseKind === 'target_nonland_permanent') {
      return [{ type: 'scripted_handler', scriptId: 'gain_control_nonland_permanent' }];
    }
    if (spec?.baseKind === 'target_permanent') {
      return [{ type: 'scripted_handler', scriptId: 'gain_control_permanent' }];
    }
    if (spec) {
      return [{ type: 'scripted_handler', scriptId: `gain_control:${spec.canonicalId}` }];
    }
  }

  // A6. Coordinated counter + keyword grant on a non-targeted creature you control (e.g. Kayla's Command mode #1)
  const ownCounterAndKwMatch = text.match(
    /^put\s+(a|an|\d+|one|two|three|four|five)\s+([+-]\d+\/[+-]\d+)\s+counters?\s+on\s+a\s+creature\s+you\s+control\.\s*(?:it|that\s+creature)\s+gains?\s+([a-z\s,]+?)\s+until\s+end\s+of\s+turn$/i
  );
  if (ownCounterAndKwMatch) {
    const amt = parseFixedAmount(ownCounterAndKwMatch[1]) ?? 1;
    const counterType = ownCounterAndKwMatch[2];
    const parsedKws = ownCounterAndKwMatch[3]
      .split(/\s+and\s+|,\s*/i)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((kw) => kw.charAt(0).toUpperCase() + kw.slice(1).toLowerCase())
      .map((kw) => kw.replace(/\s+/g, '_'));
    if (parsedKws.length > 0) {
      return [
        {
          type: 'scripted_handler',
          scriptId: `v4:f3_own_creature_counter_and_kw:${counterType}:${amt}:${parsedKws.join('+')}`,
        },
      ];
    }
  }

  // -------------------------------------------------------------------------
  // B. Keyword Actions (Proliferate, Goad, Fight, Explore, Connive, Populate, Amass, Phase Out, Monarch, Investigate)
  // -------------------------------------------------------------------------

  // B1. Proliferate
  if (/^(?:then\s+)?(?:you\s+)?proliferate$/i.test(optSelfText)) {
    return [{ type: 'scripted_handler', scriptId: 'proliferate' }];
  }

  // B2. Populate
  if (/^(?:then\s+)?(?:you\s+)?populate$/i.test(optSelfText)) {
    return [{ type: 'scripted_handler', scriptId: 'populate' }];
  }

  // B3. Investigate (creates Clue token(s))
  const investigateMatch = lower.includes('investigat') ? text.match(RE_INVESTIGATE) : null;
  if (investigateMatch) {
    const subject = parseSubjectPrefix(investigateMatch[1] ?? '');
    if (!subject || !isValidVerbForSubject(investigateMatch[2], subject)) return [];
    const repeat = investigateMatch[3]?.trim().toLowerCase();
    const dyn = parseDynamicAmount(text);
    if (dyn || repeat?.startsWith('x')) {
      return [{ type: 'scripted_handler', scriptId: `dynamic:investigate:${subject}:${dyn?.formula ?? 'x'}` }];
    }
    const count =
      !repeat ? 1 : repeat === 'twice' ? 2 : parseFixedAmount(repeat.split(/\s+/)[0]);
    if (count === null) return [];
    if (subject === 'self') {
      return [
        {
          type: 'create_token',
          count,
          name: 'Clue',
          power: 0,
          toughness: 0,
          colors: [],
          typeLine: 'Token Artifact — Clue',
        },
      ];
    }
    return [{ type: 'scripted_handler', scriptId: `scoped_create_token:${subject}:clue:${count}` }];
  }

  // B4. Become the monarch
  if (/^(?:you\s+)?become\s+the\s+monarch$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'become_monarch' }];
  }

  // B5. Goad (strict target validation — NEVER unanchored or raw slugify!)
  const goadMatch = optSelfText.match(/^(?:you\s+)?goad\s+(.+)$/i);
  if (goadMatch) {
    const tgtId = resolveStrictTargetOrSelf(goadMatch[1], card, { allowOwnBoard: true });
    if (!tgtId) return [];
    return [{ type: 'scripted_handler', scriptId: `goad:${tgtId}` }];
  }
  const passiveGoadMatch = text.match(/^(.+?)\s+(?:is|are)\s+goaded(?:\s+until\s+your\s+next\s+turn)?$/i);
  if (passiveGoadMatch) {
    const tgtId = resolveStrictTargetOrSelf(passiveGoadMatch[1], card, { allowOwnBoard: true });
    if (!tgtId) return [];
    return [{ type: 'scripted_handler', scriptId: `goad:${tgtId}` }];
  }

  // B6. Fight (strict target validation on BOTH fighters!)
  const mutualFightMatch = text.match(/^(two\s+target\s+creatures|up\s+to\s+two\s+target\s+creatures)\s+fight(?:\s+each\s+other)?$/i);
  if (mutualFightMatch) {
    return [{ type: 'scripted_handler', scriptId: `fight:${slugify(mutualFightMatch[1])}` }];
  }
  const fightMatch = text.match(/^(.+?)\s+fights?\s+(.+)$/i);
  if (fightMatch) {
    const leftId = resolveStrictTargetOrSelf(fightMatch[1], card);
    const rightId = resolveStrictTargetOrSelf(fightMatch[2], card);
    if (!leftId || !rightId) return [];
    return [{ type: 'scripted_handler', scriptId: `fight:${leftId}_vs_${rightId}` }];
  }

  // B7. Explore (strict target validation + optional repeat suffix like "twice" / "three times" / "2 times" / ", then it explores again"!)
  const exploreMatch = text.match(
    /^(.+?)\s+explores?(?:(?:\s+(twice|(\d+|one|two|three|four|five)\s+times))|(\s*,\s*then\s+(?:it|that\s+creature)\s+explores?\s+again))?$/i
  );
  if (exploreMatch) {
    const subjId = resolveStrictTargetOrSelf(exploreMatch[1], card, { allowOwnBoard: true });
    if (!subjId) return [];
    const repeatAgain = Boolean(exploreMatch[4]);
    const repeatRaw = exploreMatch[2]?.toLowerCase();
    const repeatCount = repeatAgain
      ? 2
      : !repeatRaw
        ? 1
        : repeatRaw === 'twice'
          ? 2
          : (parseFixedAmount(exploreMatch[3]) ?? 1);
    return [
      {
        type: 'scripted_handler',
        scriptId: repeatCount > 1 ? `explore:${subjId}:${repeatCount}` : `explore:${subjId}`,
      },
    ];
  }

  // B8. Connive (strict target validation!)
  const conniveMatch = text.match(/^(.+?)\s+connives?(?:\s+(\d+|x))?$/i);
  if (conniveMatch) {
    const subjId = resolveStrictTargetOrSelf(conniveMatch[1], card, { allowOwnBoard: true });
    if (!subjId) return [];
    const rawAmt = conniveMatch[2];
    const amtStr = !rawAmt ? '1' : rawAmt.toLowerCase() === 'x' ? 'x' : String(parseFixedAmount(rawAmt) ?? 'x');
    return [{ type: 'scripted_handler', scriptId: `connive:${subjId}:${amtStr}` }];
  }

  // B9. Amass (handles "Amass Orcs 2", "Amass Zombies 1", "Amass 2", "Amass Orcs X")
  const amassMatch = text.match(/^(?:you\s+)?amass(?:\s+([a-z]+))?\s+(\d+|x)$/i);
  if (amassMatch) {
    const subtype = amassMatch[1] ? amassMatch[1].toLowerCase() : 'zombies';
    const amt = amassMatch[2].toLowerCase() === 'x' ? 'x' : String(parseFixedAmount(amassMatch[2]) ?? 'x');
    return [{ type: 'scripted_handler', scriptId: `amass:${subtype}:${amt}` }];
  }

  // B10. Phase out (strict target validation!)
  const phaseOutMatch = text.match(/^(.+?)\s+phases?\s+out$/i);
  if (phaseOutMatch) {
    const subjId = resolveStrictTargetOrSelf(phaseOutMatch[1], card, { allowOwnBoard: true });
    if (!subjId) return [];
    return [{ type: 'scripted_handler', scriptId: `phase_out:${subjId}` }];
  }

  // -------------------------------------------------------------------------
  // C. Mana Addition (Fixed & Dynamic)
  // -------------------------------------------------------------------------
  const dynAmount = parseDynamicAmount(text);

  if (/^add\s+one\s+mana\s+of\s+any\s+color(?:\s+in\s+your\s+commander's\s+color\s+identity)?$/i.test(text)) {
    return [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }];
  }
  const addAnyMultiMatch = text.match(/^add\s+(two|three|four|five|\d+|x)\s+mana\s+of\s+any\s+(?:one\s+)?color(?:\s+or\s+combination\s+of\s+colors)?$/i);
  if (addAnyMultiMatch) {
    const amt = parseFixedAmount(addAnyMultiMatch[1]);
    if (amt === null) {
      return [{ type: 'scripted_handler', scriptId: `dynamic:add_mana:any:${dynAmount?.formula ?? 'x'}` }];
    }
    return [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: amt, anyColor: true }];
  }
  const addDynManaMatch = text.match(/^add\s+(?:an\s+amount\s+of\s+)?(\{[WUBRGC]\})\s+(for\s+each\s+.+|equal\s+to\s+.+)$/i);
  if (addDynManaMatch) {
    const color = addDynManaMatch[1].slice(1, 2).toUpperCase();
    return [{ type: 'scripted_handler', scriptId: `dynamic:add_mana:${color}:${dynAmount?.formula ?? slugify(addDynManaMatch[2])}` }];
  }
  const addManaMatch = text.match(/^add\s+((?:\{[WUBRGC]\}(?:,\s*|\s+or\s+|,\s*or\s+)?)+)$/i);
  if (addManaMatch) {
    const syms = Array.from(addManaMatch[1].matchAll(/\{([WUBRGC])\}/gi)).map(
      (m) => m[1].toUpperCase() as ManaColor
    );
    if (syms.length > 0) {
      const isOr = /\bor\b/i.test(addManaMatch[1]);
      const unique = Array.from(new Set(syms));
      if (isOr) {
        return [
          {
            type: 'add_mana',
            colors: unique,
            amount: 1,
            anyColor: unique.length >= 5,
          },
        ];
      }
      // Multi-color deterministic mana (e.g. "Add {U}{B}" on Dimir Signet):
      // emit one add_mana action per distinct color group so {U}{B} produces 1 U + 1 B (never 2 U!).
      const colorCounts = new Map<ManaColor, number>();
      for (const sym of syms) {
        colorCounts.set(sym, (colorCounts.get(sym) ?? 0) + 1);
      }
      return Array.from(colorCounts.entries()).map(([color, amount]) => ({
        type: 'add_mana' as const,
        colors: [color],
        amount,
      }));
    }
  }

  // -------------------------------------------------------------------------
  // D. Counter Spells & Abilities (Respecting exact target legality & "unless pays")
  // -------------------------------------------------------------------------
  const counterMatch = optSelfText.match(
    /^counter\s+(.+?)(?:\s+unless\s+(?:its\s+controller|that\s+player)\s+pays\s+(\{[^}]+\}(?:\{[^}]+\})*|.+))?$/i
  );
  if (counterMatch) {
    const tgtSpec = parseTargetSpecification(counterMatch[1]);
    if (!tgtSpec) {
      // Handle loyalty / activated / triggered ability counter clauses (e.g. Verdant Command)
      if (/^target\s+loyalty\s+ability\b/i.test(counterMatch[1])) {
        return [{ type: 'scripted_handler', scriptId: 'v4:counter:loyalty_ability' }];
      }
      if (/^target\s+(?:activated|triggered)\s+ability\b/i.test(counterMatch[1])) {
        return [{ type: 'scripted_handler', scriptId: 'v4:counter:ability' }];
      }
      // Handle Cleave / conditional spell counter clauses (e.g. Wash Away: "Counter target spell [that wasn't cast from its owner's hand].")
      if (/^target\s+noncreature\s+spell(?:\s+\[.+?\]|\s+that\s+.+)?$/i.test(counterMatch[1])) {
        return [{ type: 'counter_spell', target: 'target_noncreature_spell' }];
      }
      if (/^target\s+spell(?:\s+\[.+?\]|\s+that\s+.+)?$/i.test(counterMatch[1])) {
        return [{ type: 'counter_spell', target: 'target_spell' }];
      }
      return [];
    }
    const unlessPay = counterMatch[2]?.trim();
    if (unlessPay) {
      return [
        {
          type: 'scripted_handler',
          scriptId: `counter_spell:${tgtSpec.canonicalId}:unless_pay:${unlessPay}`,
        },
      ];
    }
    if (tgtSpec.baseKind === 'target_spell') {
      return [{ type: 'counter_spell', target: 'target_spell' }];
    }
    if (tgtSpec.baseKind === 'target_noncreature_spell') {
      return [{ type: 'counter_spell', target: 'target_noncreature_spell' }];
    }
    if (tgtSpec.cardTypes.includes('activated_or_triggered_ability')) {
      return [{ type: 'scripted_handler', scriptId: `counter_ability:${tgtSpec.canonicalId}` }];
    }
    return [{ type: 'scripted_handler', scriptId: `counter_spell:${tgtSpec.canonicalId}` }];
  }

  // -------------------------------------------------------------------------
  // E. Draw Cards (Strict subject attribution + verb agreement + dynamic scaling!)
  // -------------------------------------------------------------------------
  if (lower.includes('draw')) {
    const drawEqualMatch = text.match(RE_DRAW_EQUAL);
    if (drawEqualMatch) {
      const subject = parseSubjectPrefix(drawEqualMatch[1] ?? '');
      if (!subject || !isValidVerbForSubject(drawEqualMatch[2], subject)) return [];
      const dyn = parseDynamicAmount(text);
      return [{ type: 'scripted_handler', scriptId: `dynamic:draw:${subject}:${dyn?.formula ?? slugify(drawEqualMatch[3])}` }];
    }
    const drawMatch = text.match(RE_DRAW);
    if (drawMatch) {
      const subject = parseSubjectPrefix(drawMatch[1] ?? '');
      if (!subject || !isValidVerbForSubject(drawMatch[2], subject)) return [];
      if (dynAmount || drawMatch[4]) {
        return [{ type: 'scripted_handler', scriptId: `dynamic:draw:${subject}:${dynAmount?.formula ?? 'dynamic'}` }];
      }
      const amt = parseFixedAmount(drawMatch[3]);
      if (amt === null) {
        return [{ type: 'scripted_handler', scriptId: `dynamic:draw:${subject}:${slugify(drawMatch[3])}` }];
      }
      if (subject === 'self' || subject === 'each_player' || subject === 'target_player') {
        return [{ type: 'draw', amount: amt, target: subject }];
      }
      // Opponent / controller / that_player draws MUST NEVER be misattributed to 'self' or 'target_player'!
      return [{ type: 'scripted_handler', scriptId: `draw:${subject}:${amt}` }];
    }
  }

  // -------------------------------------------------------------------------
  // F. Gain Life / Lose Life (Strict subject attribution + verb agreement + dynamic scaling!)
  // -------------------------------------------------------------------------
  if (lower.includes('life')) {
    const gainLifeEqualMatch = lower.includes('gain') ? text.match(RE_GAIN_LIFE_EQUAL) : null;
    if (gainLifeEqualMatch) {
      const subject = parseSubjectPrefix(gainLifeEqualMatch[1] ?? '');
      if (!subject || !isValidVerbForSubject(gainLifeEqualMatch[2], subject)) return [];
      const dyn = parseDynamicAmount(text);
      return [{ type: 'scripted_handler', scriptId: `dynamic:gain_life:${subject}:${dyn?.formula ?? slugify(gainLifeEqualMatch[3])}` }];
    }
    const gainLifeMatch = lower.includes('gain') ? text.match(RE_GAIN_LIFE) : null;
    if (gainLifeMatch) {
      const subject = parseSubjectPrefix(gainLifeMatch[1] ?? '');
      if (!subject || !isValidVerbForSubject(gainLifeMatch[2], subject)) return [];
      if (dynAmount || gainLifeMatch[4] || gainLifeMatch[5]) {
        const fallbackFormula = gainLifeMatch[3].toLowerCase() === 'x' ? 'x' : 'dynamic';
        return [{ type: 'scripted_handler', scriptId: `dynamic:gain_life:${subject}:${dynAmount?.formula ?? fallbackFormula}` }];
      }
      const amt = parseFixedAmount(gainLifeMatch[3]);
      if (amt === null) {
        return [{ type: 'scripted_handler', scriptId: `dynamic:gain_life:${subject}:${slugify(gainLifeMatch[3])}` }];
      }
      if (subject === 'self' || subject === 'each_player' || subject === 'target_player') {
        return [{ type: 'gain_life', amount: amt, target: subject }];
      }
      return [{ type: 'scripted_handler', scriptId: `gain_life:${subject}:${amt}` }];
    }

    const loseLifeEqualMatch = lower.includes('lose') ? text.match(RE_LOSE_LIFE_EQUAL) : null;
    if (loseLifeEqualMatch) {
      const subject = parseSubjectPrefix(loseLifeEqualMatch[1] ?? '');
      if (!subject || !isValidVerbForSubject(loseLifeEqualMatch[2], subject)) return [];
      const dyn = parseDynamicAmount(text);
      return [{ type: 'scripted_handler', scriptId: `dynamic:lose_life:${subject}:${dyn?.formula ?? slugify(loseLifeEqualMatch[3])}` }];
    }
    const loseHalfLifeMatch = lower.includes('half') && lower.includes('lose') ? text.match(RE_LOSE_HALF_LIFE) : null;
    if (loseHalfLifeMatch) {
      const subject = parseSubjectPrefix(loseHalfLifeMatch[1] ?? '');
      if (!subject || !isValidVerbForSubject(loseHalfLifeMatch[2], subject)) return [];
      const dyn = parseDynamicAmount(text);
      return [{ type: 'scripted_handler', scriptId: `dynamic:lose_life:${subject}:${dyn?.formula ?? 'half_life'}` }];
    }
    const loseLifeMatch = lower.includes('lose') ? text.match(RE_LOSE_LIFE) : null;
    if (loseLifeMatch) {
      const subject = parseSubjectPrefix(loseLifeMatch[1] ?? '');
      if (!subject || !isValidVerbForSubject(loseLifeMatch[2], subject)) return [];
      if (dynAmount || loseLifeMatch[4] || loseLifeMatch[5]) {
        const fallbackFormula = loseLifeMatch[3].toLowerCase() === 'x' ? 'x' : 'dynamic';
        return [{ type: 'scripted_handler', scriptId: `dynamic:lose_life:${subject}:${dynAmount?.formula ?? fallbackFormula}` }];
      }
      const amt = parseFixedAmount(loseLifeMatch[3]);
      if (amt === null) {
        return [{ type: 'scripted_handler', scriptId: `dynamic:lose_life:${subject}:${slugify(loseLifeMatch[3])}` }];
      }
      if (subject === 'self' || subject === 'each_opponent' || subject === 'each_player' || subject === 'target_player') {
        return [{ type: 'lose_life', amount: amt, target: subject }];
      }
      return [{ type: 'scripted_handler', scriptId: `lose_life:${subject}:${amt}` }];
    }
  }

  // -------------------------------------------------------------------------
  // G. Deal Damage (Fixed & Dynamic + Exact target legality + Source check!)
  // -------------------------------------------------------------------------
  if (lower.includes('damage')) {
    const selfSourcePattern = `(?:${getCardNameRegexPattern(card)}|it)`;

    // Bite spell: "Target creature you control deals damage equal to its power to target creature you don't control"
    const biteMatch = text.match(
      /^(target\s+creature(?:\s+you\s+control)?)\s+deals?\s+damage\s+equal\s+to\s+its\s+power\s+to\s+(.+)$/i
    );
    if (biteMatch) {
      const srcSpec = parseTargetSpecification(biteMatch[1]);
      const dstTgt = normalizeDamageTarget(biteMatch[2]);
      if (srcSpec && dstTgt) {
        return [{ type: 'scripted_handler', scriptId: `bite:${srcSpec.canonicalId}_to_${dstTgt.id}` }];
      }
    }

    const dmgEqualMatch = lower.includes('equal to')
      ? text.match(
          new RegExp(
            `^(?:${selfSourcePattern}\\s+)?deals?\\s+damage\\s+(?:(equal\\s+to\\s+.+?)\\s+to\\s+(.+)|to\\s+(.+?)\\s+(equal\\s+to\\s+.+))$`,
            'i'
          )
        )
      : null;
    if (dmgEqualMatch) {
      const rawTarget = (dmgEqualMatch[2] ?? dmgEqualMatch[3] ?? '').trim();
      const dyn = parseDynamicAmount(text);
      const tgt = normalizeDamageTarget(rawTarget);
      if (tgt) {
        return [{ type: 'scripted_handler', scriptId: `dynamic:deal_damage:${tgt.id}:${dyn?.formula ?? 'equal_to'}` }];
      }
    }

    // Compound board+opponent sweep damage ("deals N/X damage to each opponent and [N damage to] each creature [and planeswalker] they/your opponents control")
    // e.g. Goblin Chainwhirler, Dagger Caster, Impending Flux, Soul Immolation
    const dmgTextNoThen = text
      .replace(/^[A-Za-z][A-Za-z\s'-]{1,24}\s+[—–]\s+/, '')
      .replace(/^then\s+/i, '')
      .trim();
    const compoundOppSweepMatch = dmgTextNoThen.match(
      new RegExp(
        `^(?:${selfSourcePattern}\\s+)?deals?\\s+(twice\\s+x|x\\s+plus\\s+\\w+|x\\s+minus\\s+\\w+|that\\s+much|\\w+|\\d+)\\s+damage\\s+to\\s+each\\s+opponent\\s+and\\s+(?:(?:\\w+|\\d+)\\s+damage\\s+to\\s+)?each\\s+creature(?:\\s+and\\s+planeswalker)?\\s+(?:they|your\\s+opponents)\\s+control(?:,\\s*where\\s+x\\s+is\\s+.+)?$`,
        'i'
      )
    );
    if (compoundOppSweepMatch) {
      const rawAmt = compoundOppSweepMatch[1];
      const amt = parseFixedAmount(rawAmt);
      const boardScope = /\band\s+planeswalker\b/i.test(dmgTextNoThen)
        ? 'opp_creatures_and_planeswalkers'
        : 'opp_creatures';
      if (amt !== null) {
        return [
          { type: 'deal_damage', amount: amt, target: 'each_opponent' },
          { type: 'scripted_handler', scriptId: `deal_damage:${boardScope}:${amt}` },
        ];
      }
      const formula = dynAmount?.formula ?? slugify(rawAmt);
      return [
        { type: 'scripted_handler', scriptId: `dynamic:deal_damage:each_opponent:${formula}` },
        { type: 'scripted_handler', scriptId: `dynamic:deal_damage:${boardScope}:${formula}` },
      ];
    }

    // Compound opponent + up-to-one-creature damage (Burning Sun's Avatar: "deals 3 damage to target opponent or planeswalker and 3 damage to up to one target creature")
    const compoundOppAndCreaMatch = dmgTextNoThen.match(
      new RegExp(
        `^(?:${selfSourcePattern}\\s+)?deals?\\s+(\\w+|\\d+)\\s+damage\\s+to\\s+target\\s+opponent(?:\\s+or\\s+planeswalker)?\\s+and\\s+(\\w+|\\d+)\\s+damage\\s+to\\s+(?:up\\s+to\\s+one\\s+)?target\\s+creature$`,
        'i'
      )
    );
    if (compoundOppAndCreaMatch) {
      const amt1 = parseFixedAmount(compoundOppAndCreaMatch[1]);
      const amt2 = parseFixedAmount(compoundOppAndCreaMatch[2]);
      if (amt1 !== null && amt2 !== null) {
        return [
          { type: 'scripted_handler', scriptId: `deal_damage:target_opponent:${amt1}` },
          { type: 'deal_damage', amount: amt2, target: 'creature' },
        ];
      }
    }

    const dmgMatch = dmgTextNoThen.match(
      new RegExp(
        `^(?:${selfSourcePattern}\\s+)?deals?\\s+(twice\\s+x|x\\s+plus\\s+\\w+|x\\s+minus\\s+\\w+|that\\s+much|\\w+|\\d+)\\s+damage\\s+to\\s+(.+?)(?:\\s+(for\\s+each\\s+.+)|,\\s*(where\\s+x\\s+is\\s+.+))?$`,
        'i'
      )
    );
    if (dmgMatch) {
      const rawAmt = dmgMatch[1];
      const rawTarget = dmgMatch[2].trim();
      const tgt = normalizeDamageTarget(rawTarget);
      if (tgt) {
        if (dynAmount || dmgMatch[3] || dmgMatch[4]) {
          return [{ type: 'scripted_handler', scriptId: `dynamic:deal_damage:${tgt.id}:${dynAmount?.formula ?? slugify(rawAmt)}` }];
        }
        const amt = parseFixedAmount(rawAmt);
        if (amt === null) {
          return [{ type: 'scripted_handler', scriptId: `dynamic:deal_damage:${tgt.id}:${slugify(rawAmt)}` }];
        }
        if (tgt.baseTarget) {
          return [{ type: 'deal_damage', amount: amt, target: tgt.baseTarget }];
        }
        return [{ type: 'scripted_handler', scriptId: `deal_damage:${tgt.id}:${amt}` }];
      }
    }
  }

  // -------------------------------------------------------------------------
  // H. Destroy (Exact target legality — NEVER drops qualifiers!)
  // -------------------------------------------------------------------------
  const destroyMatch = optSelfText.match(/^destroy\s+(.+)$/i);
  if (destroyMatch) {
    const spec = parseTargetSpecification(destroyMatch[1]);
    if (!spec) return [];
    if (
      spec.baseKind === 'target_creature' ||
      spec.baseKind === 'target_artifact' ||
      spec.baseKind === 'target_enchantment' ||
      spec.baseKind === 'target_permanent' ||
      spec.baseKind === 'target_nonland_permanent' ||
      spec.baseKind === 'all_creatures' ||
      spec.baseKind === 'all_artifacts' ||
      spec.baseKind === 'all_enchantments' ||
      spec.baseKind === 'all_nonland_permanents'
    ) {
      return [{ type: 'destroy', target: spec.baseKind }];
    }
    return [{ type: 'scripted_handler', scriptId: `destroy:${spec.canonicalId}` }];
  }

  // -------------------------------------------------------------------------
  // I. Exile (Exact target legality + graveyard exile + self-exile)
  // -------------------------------------------------------------------------
  const exileGyMatch = optSelfText.match(/^exile\s+(all\s+graveyards|target\s+player's\s+graveyard|target\s+opponent's\s+graveyard|each\s+opponent's\s+graveyard|all\s+cards\s+from\s+all\s+opponents'\s+graveyards)$/i);
  if (exileGyMatch) {
    return [{ type: 'scripted_handler', scriptId: `exile_graveyard:${slugify(exileGyMatch[1])}` }];
  }
  const exileMatch = optSelfText.match(/^exile\s+(.+)$/i);
  if (exileMatch) {
    const targetPhrase = exileMatch[1].trim();
    if (isSelfCardReference(targetPhrase, card)) {
      return [{ type: 'scripted_handler', scriptId: 'exile:self' }];
    }
    const spec = parseTargetSpecification(targetPhrase);
    if (!spec) return [];
    if (
      spec.baseKind === 'target_creature' ||
      spec.baseKind === 'target_permanent' ||
      spec.baseKind === 'target_nonland_permanent' ||
      spec.baseKind === 'target_graveyard_card' ||
      spec.baseKind === 'all_creatures'
    ) {
      return [{ type: 'exile', target: spec.baseKind }];
    }
    return [{ type: 'scripted_handler', scriptId: `exile:${spec.canonicalId}` }];
  }

  // -------------------------------------------------------------------------
  // J. Bounce / Return to Hand / Reanimate
  // -------------------------------------------------------------------------
  // J1. Reanimate ("Return target creature card from your/a graveyard to the battlefield [tapped]" or self-return)
  const reanimateMatch = optSelfText.match(
    /^return\s+(.+?)\s+from\s+(your|a|an\s+opponent's|target\s+player's)\s+graveyard\s+to\s+the\s+battlefield(?:\s+under\s+your\s+control)?(?:\s+(tapped))?$/i
  );
  if (reanimateMatch) {
    const rawCardTarget = reanimateMatch[1].trim();
    const cardTarget = rawCardTarget.toLowerCase();
    const gyOwner = reanimateMatch[2].trim().toLowerCase();
    const tapped = Boolean(reanimateMatch[3]);
    if (isSelfCardReference(rawCardTarget, card) && gyOwner === 'your') {
      return [{ type: 'scripted_handler', scriptId: `return_self_from_gy:battlefield${tapped ? ':tapped' : ''}` }];
    }
    if (cardTarget === 'target creature card' && (gyOwner === 'your' || gyOwner === 'a')) {
      return [
        {
          type: 'reanimate',
          target: gyOwner === 'your' ? 'own_graveyard_creature' : 'any_graveyard_creature',
          tapped,
        },
      ];
    }
    if (/^(?:target|up\s+to\s+\w+\s+target|all|each)\s+/i.test(cardTarget)) {
      return [
        {
          type: 'scripted_handler',
          scriptId: `reanimate:${slugify(gyOwner)}:${slugify(cardTarget)}${tapped ? ':tapped' : ''}`,
        },
      ];
    }
    return [];
  }

  // J2. Graveyard recursion to hand ("Return target <type> card from your graveyard to your hand" or self-return)
  const gyToHandMatch = optSelfText.match(
    /^return\s+(.+?)\s+from\s+your\s+graveyard\s+to\s+your\s+hand$/i
  );
  if (gyToHandMatch) {
    const rawTarget = gyToHandMatch[1].trim();
    if (isSelfCardReference(rawTarget, card)) {
      return [{ type: 'scripted_handler', scriptId: 'return_self_from_gy:hand' }];
    }
    if (/^(?:target|up\s+to\s+\w+\s+target|all|each)\s+/i.test(rawTarget)) {
      return [{ type: 'scripted_handler', scriptId: `return_gy_to_hand:${slugify(rawTarget)}` }];
    }
    return [];
  }

  // J3. Bounce to owner's hand
  const bounceMatch = optSelfText.match(
    /^return\s+(.+?)\s+to\s+(?:its|their)\s+owner(?:'s|s'?)\s+hands?$/i
  );
  if (bounceMatch) {
    const rawTarget = bounceMatch[1].trim();
    if (isSelfCardReference(rawTarget, card)) {
      return [{ type: 'scripted_handler', scriptId: 'bounce:self' }];
    }
    const spec = parseTargetSpecification(rawTarget);
    if (!spec) return [];
    if (
      (spec.selector === 'all' || spec.selector === 'each') &&
      spec.nonLand &&
      spec.cardTypes.length === 1 &&
      spec.cardTypes[0] === 'permanent' &&
      (spec.controllerScope === 'opponent' || spec.controllerScope === 'not_you') &&
      !spec.statFilter &&
      spec.states.length === 0
    ) {
      return [{ type: 'bounce', target: 'all_nonland_permanents_opponents' }];
    }
    if (
      spec.baseKind === 'target_creature' ||
      spec.baseKind === 'target_nonland_permanent' ||
      spec.baseKind === 'target_permanent'
    ) {
      return [{ type: 'bounce', target: spec.baseKind }];
    }
    return [{ type: 'scripted_handler', scriptId: `bounce:${spec.canonicalId}` }];
  }

  // -------------------------------------------------------------------------
  // K. Token Creation (Standard Artifact Tokens, Generic Creature Tokens, Copy Tokens)
  // -------------------------------------------------------------------------
  // K1. Copy token ("create a token that's a copy of..." / "create two tokens that are copies of...")
  const tokenCopyMatch = lower.includes('create') && lower.includes('cop') ? text.match(RE_TOKEN_COPY) : null;
  if (tokenCopyMatch) {
    const subject = parseSubjectPrefix(tokenCopyMatch[1] ?? '');
    if (!subject || !isValidVerbForSubject(tokenCopyMatch[2], subject)) return [];
    const rest = tokenCopyMatch[4].trim();
    const fixedCnt = parseFixedAmount(tokenCopyMatch[3]);
    const isComplex =
      subject !== 'self' ||
      Boolean(dynAmount) ||
      fixedCnt === null ||
      /\bexcept\b|\bin\s+addition\s+to\b|\bisn't\s+legendary\b|\bexile\s+it\s+at\b|\bsacrifice\s+it\s+at\b/i.test(rest);
    if (isComplex) {
      return [{ type: 'manual_fallback', oracleText: stripped }];
    }
    const tgtId = resolveStrictTargetOrSelf(rest, card);
    if (!tgtId) {
      return [{ type: 'manual_fallback', oracleText: stripped }];
    }
    return [
      {
        type: 'scripted_handler',
        scriptId: `create_token_copy:${fixedCnt}:${tgtId}`,
      },
    ];
  }

  // K2. Standard predefined artifact tokens (Treasure, Clue, Food, Blood, Map, Powerstone, Gold, Junk)
  const stdTokenMatch = lower.includes('create') && lower.includes('token') ? text.match(RE_STD_TOKEN) : null;
  if (stdTokenMatch) {
    const subject = parseSubjectPrefix(stdTokenMatch[1] ?? '');
    if (!subject || !isValidVerbForSubject(stdTokenMatch[2], subject)) return [];
    const kindKey = stdTokenMatch[5].toLowerCase();
    const def = STANDARD_ARTIFACT_TOKENS[kindKey];
    const tapped = Boolean(stdTokenMatch[4] || stdTokenMatch[6]);
    if (dynAmount || stdTokenMatch[7]) {
      return [
        {
          type: 'scripted_handler',
          scriptId: `dynamic:create_token:${subject}:${kindKey}:${dynAmount?.formula ?? 'dynamic'}${tapped ? ':tapped' : ''}`,
        },
      ];
    }
    const count = parseFixedAmount(stdTokenMatch[3]);
    if (count === null) {
      return [{ type: 'scripted_handler', scriptId: `dynamic:create_token:${subject}:${kindKey}:${slugify(stdTokenMatch[3])}` }];
    }
    if (subject === 'self') {
      return [
        {
          type: 'create_token',
          count,
          name: def.name,
          power: 0,
          toughness: 0,
          colors: [],
          typeLine: def.typeLine,
          tapped,
        },
      ];
    }
    return [
      {
        type: 'scripted_handler',
        scriptId: `scoped_create_token:${subject}:${kindKey}:${count}${tapped ? ':tapped' : ''}`,
      },
    ];
  }

  // K3. Generic Creature Tokens (supports multi-color, artifact/enchantment creature, multi-word subtypes, multiple keywords with commas, tapped & attacking, X/X)
  const creatureTokenMatch = lower.includes('create') && lower.includes('creature token') ? text.match(RE_CREATURE_TOKEN) : null;
  if (creatureTokenMatch) {
    const subject = parseSubjectPrefix(creatureTokenMatch[1] ?? '');
    if (!subject || !isValidVerbForSubject(creatureTokenMatch[2], subject)) return [];
    const rawCount = creatureTokenMatch[3];
    const rawPower = creatureTokenMatch[5];
    const rawToughness = creatureTokenMatch[6];
    const desc = creatureTokenMatch[7].trim();
    const extraCardType = creatureTokenMatch[8]?.trim();
    const rawKeywords = creatureTokenMatch[9];
    const trailingTapped = creatureTokenMatch[10];
    const trailingScale = creatureTokenMatch[11];
    const isTapped = Boolean(creatureTokenMatch[4] || trailingTapped);

    const colors = parseColorsFromWords(desc);
    const subtypeWords = desc
      .split(/\s+/)
      .filter((w) => !/^(?:white|blue|black|red|green|colorless|and)$/i.test(w))
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
    const subtypeName = subtypeWords.length > 0 ? subtypeWords.join(' ') : 'Creature';
    const hasQuotedAbility = Boolean(rawKeywords && /__QUOTE_\d+__/.test(rawKeywords));
    let kwList: string[] = [];
    if (rawKeywords && !hasQuotedAbility) {
      const parsedKw = parsePureKeywordList(rawKeywords);
      if (!parsedKw) return [];
      if (parsedKw.parameterized.length > 0) {
        return [
          {
            type: 'scripted_handler',
            scriptId: `create_token_with_ability:${subject}:${slugify(rawCount)}:${rawPower}/${rawToughness}_${colors.join('') || 'C'}_${slugify(subtypeName)}:${[...parsedKw.keywords, ...parsedKw.parameterized].map(slugify).join('+')}`,
          },
        ];
      }
      kwList = parsedKw.keywords;
    }
    const isDynamicPT = !/^\d+$/.test(rawPower) || !/^\d+$/.test(rawToughness);

    if (hasQuotedAbility) {
      return [
        {
          type: 'scripted_handler',
          scriptId: `create_token_with_ability:${subject}:${slugify(rawCount)}:${rawPower}/${rawToughness}_${colors.join('') || 'C'}_${slugify(subtypeName)}`,
        },
      ];
    }

    if (dynAmount || trailingScale || isDynamicPT || parseFixedAmount(rawCount) === null) {
      const countPart = /^x\s+(?:minus|plus)\s+/i.test(rawCount)
        ? slugify(rawCount)
        : (dynAmount?.formula ?? slugify(rawCount));
      const kwSuffix = kwList.length > 0 ? `:${kwList.map(slugify).join('+')}` : '';
      return [
        {
          type: 'scripted_handler',
          scriptId: `dynamic:create_token:${subject}:${countPart}:${rawPower}/${rawToughness}_${colors.join('') || 'C'}_${slugify(subtypeName)}${kwSuffix}${isTapped ? ':tapped' : ''}`,
        },
      ];
    }

    const count = parseFixedAmount(rawCount)!;
    const power = parseInt(rawPower, 10);
    const toughness = parseInt(rawToughness, 10);
    const typePrefix = extraCardType
      ? `Token ${extraCardType.charAt(0).toUpperCase() + extraCardType.slice(1).toLowerCase()} Creature`
      : 'Token Creature';

    if (subject === 'self') {
      return [
        {
          type: 'create_token',
          count,
          name: subtypeName,
          power,
          toughness,
          colors,
          typeLine: `${typePrefix} — ${subtypeName}`,
          keywords: kwList.length > 0 ? kwList : undefined,
          tapped: isTapped,
        },
      ];
    }

    // NEVER emit create_token (self) when opponent/controller creates the token!
    return [
      {
        type: 'scripted_handler',
        scriptId: `scoped_create_token:${subject}:${count}:${power}/${toughness}_${colors.join('') || 'C'}_${slugify(subtypeName)}${isTapped ? ':tapped' : ''}`,
      },
    ];
  }

  // -------------------------------------------------------------------------
  // L. Counters (+1/+1, -1/-1, Keyword Counters, Poison, Experience, Energy)
  // -------------------------------------------------------------------------
  // L1. Poison / Experience / Energy counters on players
  const poisonMatch = lower.includes('counter') ? text.match(RE_POISON_COUNTER) : null;
  if (poisonMatch) {
    const subject = parseSubjectPrefix(poisonMatch[1] ?? '');
    if (!subject || !isValidVerbForSubject(poisonMatch[2], subject)) return [];
    const counterKind = poisonMatch[4].toLowerCase();
    if (dynAmount || poisonMatch[5] || parseFixedAmount(poisonMatch[3]) === null) {
      return [{ type: 'scripted_handler', scriptId: `dynamic:player_counter:${subject}:${counterKind}:${dynAmount?.formula ?? slugify(poisonMatch[3])}` }];
    }
    return [{ type: 'scripted_handler', scriptId: `player_counter:${subject}:${counterKind}:${parseFixedAmount(poisonMatch[3])}` }];
  }

  const energyMatch = text.match(/^you\s+get\s+((?:\{E\})+)(?:\s+\([^)]*\))?$/i);
  if (energyMatch) {
    const energyCount = (energyMatch[1].match(/\{E\}/gi) ?? []).length;
    return [{ type: 'scripted_handler', scriptId: `add_energy:self:${energyCount}` }];
  }

  // L2. Put counters on permanents (strict target validation — NO slugify fallback!)
  const putCounterMatch = optSelfText.match(
    /^put\s+(a|an|that\s+many|\w+|\d+)\s+([+-]\d+\/[+-]\d+|[a-z]+(?:\s+strike)?)\s+counters?\s+on\s+(.+?)(?:\s+(for\s+each\s+.+|equal\s+to\s+.+))?$/i
  );
  if (putCounterMatch) {
    const rawAmt = putCounterMatch[1];
    const counterType = putCounterMatch[2].trim();
    const rawTarget = putCounterMatch[3].trim();
    const trailingScale = putCounterMatch[4];

    const spec = parseTargetSpecification(rawTarget);
    const isSelf = isSelfCardReference(rawTarget, card);
    const isAllOwnCreatures = /^(?:each|all)\s+creatures?\s+you\s+control$/i.test(rawTarget);
    const strictTargetId = isSelf ? 'self' : isAllOwnCreatures ? 'all_own_creatures' : spec ? spec.canonicalId : null;
    if (!strictTargetId) return [];

    if (dynAmount || trailingScale || parseFixedAmount(rawAmt) === null) {
      return [
        {
          type: 'scripted_handler',
          scriptId: `dynamic:add_counters:${strictTargetId}:${counterType}:${dynAmount?.formula ?? slugify(rawAmt)}`,
        },
      ];
    }

    const amount = parseFixedAmount(rawAmt)!;
    if (isSelf) {
      return [{ type: 'add_counters', counterType, amount, target: 'self' }];
    }
    if (isAllOwnCreatures) {
      return [{ type: 'add_counters', counterType, amount, target: 'all_own_creatures' }];
    }
    if (spec?.baseKind === 'target_creature') {
      return [{ type: 'add_counters', counterType, amount, target: 'target_creature' }];
    }
    return [{ type: 'scripted_handler', scriptId: `add_counters:${strictTargetId}:${counterType}:${amount}` }];
  }

  // -------------------------------------------------------------------------
  // M. Pump & Keyword Grant Until End of Turn (Strict subject, strict keyword list & dynamic X!)
  // -------------------------------------------------------------------------
  const pumpEotMatch = text.match(
    /^(.+?)\s+gets?\s+([+-](?:\d+|x))\/([+-](?:\d+|x))(?:\s+and\s+gains?\s+(.+?))?(?:\s+(for\s+each\s+.+?))?\s+until\s+end\s+of\s+turn(?:\s+(for\s+each\s+.+))?$/i
  );
  if (pumpEotMatch) {
    const rawSubj = pumpEotMatch[1].trim();
    const rawP = pumpEotMatch[2];
    const rawT = pumpEotMatch[3];
    const rawKwSegment = pumpEotMatch[4];
    let kwList: string[] = [];
    let paramKws: string[] = [];
    if (rawKwSegment) {
      const parsedKws = parsePureKeywordList(rawKwSegment);
      if (!parsedKws) return [];
      kwList = parsedKws.keywords;
      paramKws = parsedKws.parameterized;
    }

    const isDynPT = /x/i.test(rawP) || /x/i.test(rawT) || Boolean(dynAmount) || Boolean(pumpEotMatch[5]) || Boolean(pumpEotMatch[6]);

    const normalizedSubj = /^creatures\s+(?:your\s+opponents\s+control|you\s+don't\s+control)$/i.test(rawSubj)
      ? `all ${rawSubj}`
      : rawSubj;
    const spec = parseTargetSpecification(normalizedSubj);
    const isSelf = isSelfCardReference(rawSubj, card);
    const isOwnCreatures = /^(?:all\s+)?creatures\s+you\s+control$/i.test(rawSubj);
    const strictSubjId = isSelf ? 'self' : isOwnCreatures ? 'all_own_creatures' : spec ? spec.canonicalId : null;
    if (!strictSubjId) return [];

    const allKwTags = [...kwList, ...paramKws].map(slugify).join('+');

    if (isDynPT) {
      const scaleTag = dynAmount && !(dynAmount.kind === 'x' && (/x/i.test(rawP) || /x/i.test(rawT)))
        ? `:${dynAmount.formula}`
        : '';
      return [
        {
          type: 'scripted_handler',
          scriptId: `dynamic:pump_eot:${strictSubjId}:${rawP}/${rawT}${scaleTag}${allKwTags ? ':' + allKwTags : ''}`,
        },
      ];
    }

    if (paramKws.length > 0) {
      return [
        {
          type: 'scripted_handler',
          scriptId: `pump_eot:${strictSubjId}:${rawP}/${rawT}:${allKwTags}`,
        },
      ];
    }

    const power = parseInt(rawP, 10);
    const toughness = parseInt(rawT, 10);
    if (isSelf) {
      return [{ type: 'pump_until_eot', power, toughness, keywords: kwList.length > 0 ? kwList : undefined, target: 'self' }];
    }
    if (isOwnCreatures) {
      return [{ type: 'pump_until_eot', power, toughness, keywords: kwList.length > 0 ? kwList : undefined, target: 'all_own_creatures' }];
    }
    if (spec?.baseKind === 'target_creature') {
      return [{ type: 'pump_until_eot', power, toughness, keywords: kwList.length > 0 ? kwList : undefined, target: 'target_creature' }];
    }
    return [
      {
        type: 'scripted_handler',
        scriptId: `pump_eot:${strictSubjId}:${rawP}/${rawT}${allKwTags ? ':' + allKwTags : ''}`,
      },
    ];
  }

  // Keyword grant until EOT without P/T change ("Target creature gains double strike until end of turn",
  // "Target creature gains protection from red until end of turn", "Permanents you control gain indestructible until end of turn")
  const kwGrantEotMatch = text.match(/^(.+?)\s+gains?\s+(.+?)\s+until\s+end\s+of\s+turn$/i);
  if (kwGrantEotMatch && !/\blife\b/i.test(kwGrantEotMatch[2])) {
    const rawSubj = kwGrantEotMatch[1].trim();
    const parsedKws = parsePureKeywordList(kwGrantEotMatch[2]);
    if (parsedKws) {
      const normalizedSubj = /^creatures\s+(?:your\s+opponents\s+control|you\s+don't\s+control)$/i.test(rawSubj)
        ? `all ${rawSubj}`
        : rawSubj;
      const spec = parseTargetSpecification(normalizedSubj);
      const isSelf = isSelfCardReference(rawSubj, card);
      const isOwnCreatures = /^(?:all\s+)?creatures\s+you\s+control$/i.test(rawSubj);
      const isOwnPermanents = /^(?:all\s+)?permanents\s+you\s+control$/i.test(rawSubj);
      const strictSubjId = isSelf
        ? 'self'
        : isOwnCreatures
        ? 'all_own_creatures'
        : isOwnPermanents
        ? 'all_own_permanents'
        : spec
        ? spec.canonicalId
        : null;

      if (strictSubjId) {
        if (parsedKws.parameterized.length > 0) {
          const kwTag = [...parsedKws.keywords, ...parsedKws.parameterized].map(slugify).join('+');
          return [{ type: 'scripted_handler', scriptId: `grant_keywords_eot:${strictSubjId}:${kwTag}` }];
        }
        const keywords = parsedKws.keywords;
        if (isSelf) {
          return [{ type: 'pump_until_eot', power: 0, toughness: 0, keywords, target: 'self' }];
        }
        if (isOwnCreatures) {
          return [{ type: 'pump_until_eot', power: 0, toughness: 0, keywords, target: 'all_own_creatures' }];
        }
        if (spec?.baseKind === 'target_creature') {
          return [{ type: 'pump_until_eot', power: 0, toughness: 0, keywords, target: 'target_creature' }];
        }
        return [{ type: 'scripted_handler', scriptId: `grant_keywords_eot:${strictSubjId}:${keywords.map(slugify).join('+')}` }];
      }
    }
  }

  // -------------------------------------------------------------------------
  // N. Search Library / Ramp Basic Land (Strict subject, exact filter, explicit destination!)
  // -------------------------------------------------------------------------
  const searchMatch = lower.includes('search') && lower.includes('library') ? text.match(RE_SEARCH_LIBRARY) : null;
  if (searchMatch) {
    const subject = parseSubjectPrefix(searchMatch[1] ?? '');
    if (!subject || !isValidVerbForSubject(searchMatch[2], subject)) return [];
    const rest = searchMatch[3].trim();
    const tapped = /\btapped\b/i.test(rest);
    const reveal = /\breveal\b/i.test(rest);
    const toBattlefield = /\bonto\s+the\s+battlefield\b/i.test(rest);
    const toHand = /\binto\s+(?:your|their)\s+hand\b/i.test(rest);
    const toTop = /\bon\s+top\s+of\s+(?:your|their)\s+library\b|\bput\s+(?:it|that\s+card|those\s+cards)\s+on\s+top\b/i.test(rest);
    const toGy = /\binto\s+(?:your|their)\s+graveyard\b/i.test(rest);
    const toExile = /\bexile\s+(?:it|that\s+card|those\s+cards|them)\b/i.test(rest);

    // Require an EXPLICIT destination — NEVER silently default exile or unknown search to 'hand'!
    if (!toBattlefield && !toHand && !toTop && !toGy && !toExile) {
      return [];
    }

    // Extract the exact searched-card phrase before destination / reveal / shuffle
    const descEndMatch = rest.match(/,\s*(?:reveal|put|exile|then\s+shuffle|shuffle)\b|\s+and\s+(?:put|exile|reveal)\b/i);
    const rawCardPhrase = (descEndMatch ? rest.slice(0, descEndMatch.index) : rest).trim();

    const countMatch = rawCardPhrase.match(/^(up\s+to\s+)?(a|an|one|two|three|four|five|\d+|x)\s+(.+)$/i);
    if (!countMatch) return [];

    const upTo = Boolean(countMatch[1]);
    const rawCount = countMatch[2];
    const cardDesc = countMatch[3].trim();
    const count = parseFixedAmount(rawCount);
    const hasDynamicX = count === null || rawCount.toLowerCase() === 'x' || /\bx\b/i.test(cardDesc);

    // 1. Exact basic land ramp ("basic land card(s)" with NO extra qualifiers)
    if (/^basic\s+land\s+cards?$/i.test(cardDesc)) {
      if (toExile || toGy || toTop) {
        const dest = toExile ? 'exile' : toGy ? 'graveyard' : 'top_of_library';
        return [
          {
            type: 'scripted_handler',
            scriptId: `${hasDynamicX ? 'dynamic:' : ''}search_library:${subject}:${upTo ? 'up_to_' : ''}${count ?? 'x'}:basic_land:${dest}`,
          },
        ];
      }
      if (subject !== 'self') {
        return [
          {
            type: 'scripted_handler',
            scriptId: `scoped_ramp_basic_land:${subject}:${count ?? 'x'}:${toBattlefield ? 'battlefield' : 'hand'}:${tapped ? 'tapped' : 'untapped'}`,
          },
        ];
      }
      if (hasDynamicX) {
        return [{ type: 'scripted_handler', scriptId: `dynamic:ramp_basic_land:self:${slugify(rawCount)}` }];
      }
      if (toBattlefield && toHand) {
        return [{ type: 'scripted_handler', scriptId: 'cultivate' }];
      }
      return [
        {
          type: 'ramp_basic_land',
          count: count!,
          tapped,
          toZone: toHand && !toBattlefield ? 'hand' : 'battlefield',
        },
      ];
    }

    // 2. Exact single basic land subtype(s) ("a Forest card", "a Plains, Island, Swamp, or Mountain card")
    const subtypeLandMatch = cardDesc.match(
      /^((?:plains|island|swamp|mountain|forest)(?:,\s*(?:plains|island|swamp|mountain|forest))*(?:,?\s+or\s+(?:plains|island|swamp|mountain|forest))?)\s+cards?$/i
    );
    if (subtypeLandMatch) {
      const subtypes = slugify(subtypeLandMatch[1]);
      const dest = toExile ? 'exile' : toGy ? 'graveyard' : toBattlefield ? 'battlefield' : toTop ? 'top_of_library' : 'hand';
      const countPrefix = upTo ? `up_to_${count ?? 'x'}:` : `${count ?? 'x'}:`;
      return [
        {
          type: 'scripted_handler',
          scriptId: `${hasDynamicX ? 'dynamic:' : ''}search_library:${subject}:${countPrefix}${subtypes}:${dest}:${tapped ? 'tapped' : 'untapped'}`,
        },
      ];
    }

    // 3. ONLY emit native `search_library` for exact SINGLE unqualified card descriptors
    // with self subject and supported zone ('hand' | 'battlefield' | 'top_of_library')!
    const exactFilterMap: Record<string, 'any' | 'land' | 'creature' | 'instant_or_sorcery' | 'artifact' | 'enchantment'> = {
      card: 'any',
      'creature card': 'creature',
      'instant or sorcery card': 'instant_or_sorcery',
      'artifact card': 'artifact',
      'enchantment card': 'enchantment',
      'land card': 'land',
    };
    const exactFilter = exactFilterMap[cardDesc.toLowerCase()];

    if (
      exactFilter &&
      subject === 'self' &&
      count === 1 &&
      !upTo &&
      !hasDynamicX &&
      !toExile &&
      !toGy &&
      !(toBattlefield && toHand)
    ) {
      const toZone: 'hand' | 'battlefield' | 'top_of_library' = toBattlefield
        ? 'battlefield'
        : toTop
        ? 'top_of_library'
        : 'hand';
      return [{ type: 'search_library', filter: exactFilter, toZone, tapped, reveal }];
    }

    // 4. All qualified, multi-type (e.g. "artifact or enchantment card"), multi-card,
    // dynamic-X (e.g. Green Sun's Zenith / Diabolic Revelation), nonland, graveyard, or exile searches
    // preserve EVERY qualifier + exact destination in structured scripted_handler IDs!
    const dest = toExile ? 'exile' : toGy ? 'graveyard' : toBattlefield ? 'battlefield' : toTop ? 'top_of_library' : 'hand';
    const countTag = `${upTo ? 'up_to_' : ''}${count ?? slugify(rawCount)}`;
    return [
      {
        type: 'scripted_handler',
        scriptId: `${hasDynamicX ? 'dynamic:' : ''}search_library:${subject}:${countTag}:${slugify(cardDesc)}:${dest}${tapped ? ':tapped' : ''}`,
      },
    ];
  }

  // -------------------------------------------------------------------------
  // O. Scry, Surveil, Mill, Discard (Strict subject attribution + verb agreement + dynamic X!)
  // -------------------------------------------------------------------------
  const scryMatch = lower.includes('scr') ? text.match(RE_SCRY) : null;
  if (scryMatch) {
    const subject = parseSubjectPrefix(scryMatch[1] ?? '');
    if (!subject || !isValidVerbForSubject(scryMatch[2], subject)) return [];
    const amt = parseFixedAmount(scryMatch[3]);
    if (amt === null || dynAmount) {
      return [{ type: 'scripted_handler', scriptId: `dynamic:scry:${subject}:${dynAmount?.formula ?? slugify(scryMatch[3])}` }];
    }
    if (subject === 'self') return [{ type: 'scry', amount: amt }];
    return [{ type: 'scripted_handler', scriptId: `scry:${subject}:${amt}` }];
  }

  const surveilMatch = lower.includes('surveil') ? text.match(RE_SURVEIL) : null;
  if (surveilMatch) {
    const subject = parseSubjectPrefix(surveilMatch[1] ?? '');
    if (!subject || !isValidVerbForSubject(surveilMatch[2], subject)) return [];
    const amt = parseFixedAmount(surveilMatch[3]);
    if (amt === null || dynAmount) {
      return [{ type: 'scripted_handler', scriptId: `dynamic:surveil:${subject}:${dynAmount?.formula ?? slugify(surveilMatch[3])}` }];
    }
    if (subject === 'self') return [{ type: 'surveil', amount: amt }];
    return [{ type: 'scripted_handler', scriptId: `surveil:${subject}:${amt}` }];
  }

  const millMatch = lower.includes('mill') ? text.match(RE_MILL) : null;
  if (millMatch) {
    const subject = parseSubjectPrefix(millMatch[1] ?? '');
    if (!subject || !isValidVerbForSubject(millMatch[2], subject)) return [];
    if (dynAmount || millMatch[4] || parseFixedAmount(millMatch[3]) === null) {
      return [{ type: 'scripted_handler', scriptId: `dynamic:mill:${subject}:${dynAmount?.formula ?? slugify(millMatch[3])}` }];
    }
    const amt = parseFixedAmount(millMatch[3])!;
    if (subject === 'self' || subject === 'target_player' || subject === 'each_opponent') {
      return [{ type: 'mill', amount: amt, target: subject }];
    }
    return [{ type: 'scripted_handler', scriptId: `mill:${subject}:${amt}` }];
  }

  // Discard whole hand (Wheel of Fortune, Windfall)
  const discardHandMatch = lower.includes('discard') && lower.includes('hand') ? text.match(RE_DISCARD_HAND) : null;
  if (discardHandMatch) {
    const subject = parseSubjectPrefix(discardHandMatch[1] ?? '');
    if (!subject || !isValidVerbForSubject(discardHandMatch[2], subject)) return [];
    return [{ type: 'scripted_handler', scriptId: `discard_hand:${subject}` }];
  }

  const discardMatch = lower.includes('discard') ? text.match(RE_DISCARD) : null;
  if (discardMatch) {
    const subject = parseSubjectPrefix(discardMatch[1] ?? '');
    if (!subject || !isValidVerbForSubject(discardMatch[2], subject)) return [];
    const atRandom = /\bat\s+random\b/i.test(text);
    if (dynAmount || discardMatch[4] || parseFixedAmount(discardMatch[3]) === null) {
      return [{ type: 'scripted_handler', scriptId: `dynamic:discard:${subject}:${dynAmount?.formula ?? slugify(discardMatch[3])}` }];
    }
    const amt = parseFixedAmount(discardMatch[3])!;
    if (!atRandom && (subject === 'self' || subject === 'target_player' || subject === 'each_opponent')) {
      return [{ type: 'discard', amount: amt, target: subject }];
    }
    return [{ type: 'scripted_handler', scriptId: `discard:${subject}:${amt}${atRandom ? ':random' : ''}` }];
  }

  // -------------------------------------------------------------------------
  // P. Sacrifice / Edicts (supports 2024+ "... of their choice" templating!)
  // -------------------------------------------------------------------------
  const sacMatch = lower.includes('sacrific') ? text.match(RE_SACRIFICE) : null;
  if (sacMatch) {
    const subject = parseSubjectPrefix(sacMatch[1] ?? '');
    if (!subject || !isValidVerbForSubject(sacMatch[2], subject)) return [];
    const rawCount = sacMatch[3];
    const rawType = sacMatch[4].toLowerCase().trim();
    if (dynAmount || sacMatch[5] || parseFixedAmount(rawCount) === null) {
      return [{ type: 'scripted_handler', scriptId: `dynamic:sacrifice:${subject}:${slugify(rawType)}:${dynAmount?.formula ?? slugify(rawCount)}` }];
    }
    const count = parseFixedAmount(rawCount)!;
    if (
      (rawType === 'creature' || rawType === 'permanent' || rawType === 'artifact' || rawType === 'land') &&
      (subject === 'self' || subject === 'each_opponent' || subject === 'target_player')
    ) {
      return [{ type: 'sacrifice', cardType: rawType, count, target: subject }];
    }
    return [{ type: 'scripted_handler', scriptId: `sacrifice:${subject}:${slugify(rawType)}:${count}` }];
  }
  const sacSelfMatch = text.match(/^(?:you\s+)?sacrifice\s+(.+)$/i);
  if (sacSelfMatch && isSelfCardReference(sacSelfMatch[1], card)) {
    return [{ type: 'scripted_handler', scriptId: 'sacrifice:self_card' }];
  }

  // -------------------------------------------------------------------------
  // Q. Tap / Untap (Remember: "doesn't untap" already blocked by Guardrail 3!)
  // -------------------------------------------------------------------------
  const tapOrUntapMatch = optSelfText.match(/^(?:you\s+)?tap\s+or\s+untap\s+(.+)$/i);
  if (tapOrUntapMatch) {
    const tgtId = resolveStrictTargetOrSelf(tapOrUntapMatch[1], card, { allowOwnBoard: true });
    if (!tgtId) return [];
    return [{ type: 'scripted_handler', scriptId: `tap_or_untap:${tgtId}` }];
  }
  const tapUntapMatch = optSelfText.match(/^(?:you\s+)?(tap|untap)\s+(.+)$/i);
  if (tapUntapMatch) {
    const mode = tapUntapMatch[1].toLowerCase() as 'tap' | 'untap';
    const rawTgt = tapUntapMatch[2].trim();
    if (isSelfCardReference(rawTgt, card)) {
      return [{ type: 'tap_or_untap', mode, target: 'self' }];
    }
    const spec = parseTargetSpecification(rawTgt);
    if (spec?.baseKind === 'target_permanent') {
      return [{ type: 'tap_or_untap', mode, target: 'target_permanent' }];
    }
    if (spec?.baseKind === 'target_creature') {
      return [{ type: 'tap_or_untap', mode, target: 'target_creature' }];
    }
    if (spec) {
      return [{ type: 'scripted_handler', scriptId: `${mode}:${spec.canonicalId}` }];
    }
  }

  // -------------------------------------------------------------------------
  // R. Extra Turn / Extra Land Drop / Bounce Own Land / Typed Land Search / Untap Lands / Unblockable / Wheel / Impulse
  // -------------------------------------------------------------------------
  if (/^(?:you\s+)?take\s+an\s+extra\s+turn\s+after\s+this\s+one$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'extra_turn:1' }];
  }

  if (/^you\s+may\s+play\s+an\s+additional\s+land\s+this\s+turn$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'additional_land_drop:1' }];
  }

  if (/^return\s+a\s+land\s+you\s+control\s+to\s+its\s+owner's\s+hand$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'bounce_own_land_etb' }];
  }

  // Typed land search (Fetchlands / Nature's Lore / Three Visits / Skyshroud Claim / Fabled Passage)
  const typedLandSearch = optSelfText.match(
    /^(?:you\s+)?search\s+your\s+library\s+for\s+(?:a|an|up\s+to\s+(?:two|2))\s+(plains|island|swamp|mountain|forest)(?:\s+or\s+(plains|island|swamp|mountain|forest))?\s+cards?,?\s+put\s+(?:it|them|that\s+card)\s+onto\s+the\s+battlefield(\s+tapped)?/i
  );
  if (typedLandSearch) {
    const count = /two|2/i.test(optSelfText) ? 2 : 1;
    const t1 = typedLandSearch[1].toLowerCase();
    const t2 = typedLandSearch[2]?.toLowerCase();
    const filter = t2 ? `${t1}_or_${t2}` : t1;
    const tap = typedLandSearch[3] ? 'tapped' : 'untapped';
    return [{ type: 'scripted_handler', scriptId: `typed_search:${filter}:battlefield:${tap}:${count}` }];
  }

  // Untap up to N lands
  const untapLandsMatch = optSelfText.match(/^untap\s+(?:up\s+to\s+)?(two|three|four|five|\d+)\s+lands$/i);
  if (untapLandsMatch) {
    const n = parseFixedAmount(untapLandsMatch[1]) ?? 2;
    return [{ type: 'scripted_handler', scriptId: `untap_lands:${n}` }];
  }

  // Exile target player's / all opponents' / all graveyards
  if (/^exile\s+target\s+player's\s+graveyard$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'exile_graveyard:target_player' }];
  }
  if (/^exile\s+all\s+opponents'\s+graveyards$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'exile_graveyard:each_opponent' }];
  }
  if (/^exile\s+all\s+graveyards$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'exile_graveyard:all' }];
  }

  // Impulse draw ("Exile the top N cards of your library. Until ...")
  const impulseDrawMatch = optSelfText.match(/^exile\s+the\s+top\s+(two|three|\d+|card)\s+(?:cards?\s+)?of\s+your\s+library/i);
  if (impulseDrawMatch && /you\s+may\s+(?:play|cast)/i.test(optSelfText)) {
    const n = impulseDrawMatch[1].toLowerCase() === 'card' ? 1 : (parseFixedAmount(impulseDrawMatch[1]) ?? 1);
    return [{ type: 'scripted_handler', scriptId: `impulse_draw:${n}` }];
  }

  // Look at target player's hand (Gitaxian Probe, Duress, Thoughtseize)
  if (/^look\s+at\s+target\s+(?:player's|opponent's)\s+hand$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'generic_utility_resolve' }];
  }

  // Target creature can't be blocked this turn (Rogue's Passage / Access Tunnel)
  if (/^target\s+creature(?:\s+with\s+power\s+\d+\s+or\s+less)?\s+can't\s+be\s+blocked\s+this\s+turn$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'cant_be_blocked_eot' }];
  }

  // -------------------------------------------------------------------------
  // S. Additional Cost Line on Instants/Sorceries ("As an additional cost to cast this spell, ...")
  // -------------------------------------------------------------------------
  const addCostMatch = text.match(/^as\s+an\s+additional\s+cost\s+to\s+cast\s+this\s+spell,\s*(.+)$/i);
  if (addCostMatch) {
    return [{ type: 'scripted_handler', scriptId: `additional_cost:${slugify(addCostMatch[1])}` }];
  }

  return [];
}

function normalizeDamageTarget(rawTarget: string): {
  id: string;
  baseTarget?: 'any' | 'creature' | 'player' | 'each_opponent' | 'each_creature' | 'each_player';
} | null {
  const lower = rawTarget.trim().toLowerCase().replace(/\.$/, '');
  if (lower === 'any target' || lower === 'target creature or player') {
    return { id: 'any', baseTarget: 'any' };
  }
  if (lower === 'target creature') {
    return { id: 'creature', baseTarget: 'creature' };
  }
  if (lower === 'target player') {
    return { id: 'player', baseTarget: 'player' };
  }
  if (lower === 'target opponent') {
    // Strictly opponent-only (cannot target self!)
    return { id: 'target_opponent' };
  }
  if (lower === 'each opponent') {
    return { id: 'each_opponent', baseTarget: 'each_opponent' };
  }
  if (lower === 'each creature') {
    return { id: 'each_creature', baseTarget: 'each_creature' };
  }
  if (lower === 'each player') {
    return { id: 'each_player', baseTarget: 'each_player' };
  }
  if (lower === 'you') {
    return { id: 'self' };
  }
  if (lower === 'each opponent and each creature they control' || lower === 'each opponent and each creature your opponents control') {
    return { id: 'each_opponent_and_their_creatures' };
  }
  if (lower === 'each creature and each planeswalker') {
    return { id: 'each_creature_and_planeswalker' };
  }
  if (lower === 'each creature and each player') {
    return { id: 'each_creature_and_player' };
  }
  const spec = parseTargetSpecification(rawTarget);
  if (spec) {
    return { id: spec.canonicalId };
  }
  return null;
}

function parseClauseWithV4(clause: string, card: CardData): CompiledEffectAction[] {
  const base = parseSingleEffectClause(clause, card);
  if (base.length > 0) return base;
  return parseV4EffectClause(clause, card);
}

/**
 * Parse a single-sentence or multi-sentence / compound Oracle effect clause into
 * structured `CompiledEffectAction[]`, strictly enforcing all anti-false-positive
 * guardrails (reminder-text stripping, replacement/prohibition rejection,
 * subject attribution, exact target legality, and dynamic X preservation).
 */
export function parseExtendedEffectClause(clause: string, card: CardData): CompiledEffectAction[] {
  const cleaned = stripReminderText(clause).trim();
  if (!cleaned) return [];

  // Early check: if the entire input is a trigger header (e.g., "Whenever an opponent's creature dies"), return []
  if (/^(?:[A-Za-z0-9'\s]{1,28}\s+—\s+)?(?:when|whenever|at\s+the\s+beginning\s+of)\b/i.test(cleaned)) {
    return [];
  }

  const subClauses = splitIntoClauses(cleaned);
  const actions: CompiledEffectAction[] = [];

  for (const sub of subClauses) {
    const parsed = parseClauseWithV4(sub, card);
    actions.push(...parsed);
  }

  return actions;
}

// ============================================================================
// Trigger Header Parser (Full Trigger Families + Exact Scope)
// ============================================================================

/**
 * Parse a trigger header (`When ...`, `Whenever ...`, `At the beginning of ...`,
 * optionally preceded by an ability word such as `Landfall —`) into a structured
 * `ParsedTriggerSpec` that distinguishes self vs own vs opponent vs any scopes.
 */
export function parseTriggerHeader(rawHeader: string, card: CardData): ParsedTriggerSpec | null {
  let working = stripReminderText(rawHeader).trim();
  if (!working) return null;

  let abilityWord: string | undefined;
  const abilityWordMatch = working.match(/^([A-Za-z0-9'\s]{2,28})\s+—\s+(.+)$/);
  if (abilityWordMatch) {
    abilityWord = abilityWordMatch[1].trim();
    working = abilityWordMatch[2].trim();
  }

  if (!/^(?:when|whenever|at\s+the\s+beginning\s+of)\b/i.test(working)) {
    return null;
  }

  const lower = working.toLowerCase();
  const selfPattern = getCardNameRegexPattern(card);

  // 1. Upkeep triggers
  if (/^at\s+the\s+beginning\s+of\s+your\s+upkeep$/i.test(lower)) {
    return { kind: 'your_upkeep', baseTrigger: 'upkeep', actorScope: 'you', abilityWord, rawHeader: working };
  }
  if (/^at\s+the\s+beginning\s+of\s+each\s+opponent's\s+upkeep$/i.test(lower)) {
    return { kind: 'each_opponent_upkeep', baseTrigger: 'upkeep', actorScope: 'opponent', abilityWord, rawHeader: working };
  }
  if (/^at\s+the\s+beginning\s+of\s+each\s+(?:player's\s+)?upkeep$/i.test(lower)) {
    return { kind: 'each_upkeep', baseTrigger: 'upkeep', actorScope: 'any', abilityWord, rawHeader: working };
  }

  // 2. Beginning of combat triggers
  if (/^at\s+the\s+beginning\s+of\s+combat\s+on\s+your\s+turn$/i.test(lower)) {
    return { kind: 'beginning_of_combat_your_turn', baseTrigger: 'beginning_of_combat', actorScope: 'you', abilityWord, rawHeader: working };
  }
  if (/^at\s+the\s+beginning\s+of\s+each\s+combat$/i.test(lower)) {
    return { kind: 'each_combat', baseTrigger: 'beginning_of_combat', actorScope: 'any', abilityWord, rawHeader: working };
  }

  // 3. End step triggers
  if (/^at\s+the\s+beginning\s+of\s+your\s+end\s+step$/i.test(lower)) {
    return { kind: 'your_end_step', baseTrigger: 'end_step', actorScope: 'you', abilityWord, rawHeader: working };
  }
  if (/^at\s+the\s+beginning\s+of\s+each\s+opponent's\s+end\s+step$/i.test(lower)) {
    return { kind: 'each_opponent_end_step', baseTrigger: 'end_step', actorScope: 'opponent', abilityWord, rawHeader: working };
  }
  if (/^at\s+the\s+beginning\s+of\s+each\s+(?:player's\s+)?end\s+step$/i.test(lower)) {
    return { kind: 'each_end_step', baseTrigger: 'end_step', actorScope: 'any', abilityWord, rawHeader: working };
  }

  // 4. Landfall / Land ETB (handles both classic "a land enters under your control" & 2024+ "a land you control enters"!)
  if (
    /^whenever\s+a\s+land\s+(?:you\s+control\s+enters(?:\s+the\s+battlefield)?|enters(?:\s+the\s+battlefield)?\s+under\s+your\s+control)$/i.test(
      lower
    )
  ) {
    return { kind: 'landfall', baseTrigger: 'landfall', actorScope: 'you', abilityWord, rawHeader: working };
  }

  // 5. Enters triggers (strictly anchored to $!)
  if (/\benters(?:\s+the\s+battlefield)?\b/i.test(lower)) {
    if (new RegExp(`^when(?:ever)?\\s+${selfPattern}\\s+enters(?:\\s+the\\s+battlefield)?$`, 'i').test(working)) {
      return { kind: 'self_etb', baseTrigger: 'etb', actorScope: 'self', abilityWord, rawHeader: working };
    }
    if (new RegExp(`^when(?:ever)?\\s+${selfPattern}\\s+enters(?:\\s+the\\s+battlefield)?\\s+or\\s+attacks$`, 'i').test(working)) {
      return { kind: 'self_etb_or_attacks', baseTrigger: 'etb', actorScope: 'self', abilityWord, rawHeader: working };
    }
    if (
      new RegExp(
        `^whenever\\s+${selfPattern}\\s+or\\s+another\\s+(?:nontoken\\s+)?creature(?:\\s+you\\s+control)?\\s+enters(?:\\s+the\\s+battlefield)?(?:\\s+under\\s+your\\s+control)?$`,
        'i'
      ).test(working)
    ) {
      const own = /under\s+your\s+control|you\s+control/i.test(lower);
      return {
        kind: own ? 'own_creature_etb' : 'any_creature_etb',
        baseTrigger: 'etb',
        actorScope: own ? 'you' : 'any',
        nontokenOnly: /\bnontoken\b/i.test(lower),
        abilityWord,
        rawHeader: working,
      };
    }
    if (
      /^whenever\s+another\s+(?:nontoken\s+)?creature(?:\s+you\s+control)?\s+enters(?:\s+the\s+battlefield)?(?:\s+under\s+your\s+control)?$/i.test(
        lower
      )
    ) {
      const underYourCtrl = /under\s+your\s+control|you\s+control/i.test(lower);
      return {
        kind: 'other_creature_etb',
        baseTrigger: 'etb',
        actorScope: underYourCtrl ? 'you' : 'any',
        excludeSelf: true,
        nontokenOnly: /\bnontoken\b/i.test(lower),
        abilityWord,
        rawHeader: working,
      };
    }
    if (
      /^whenever\s+(?:a|one\s+or\s+more)\s+(?:nontoken\s+)?creatures?\s+enters?(?:\s+the\s+battlefield)?\s+under\s+(?:an\s+opponent's|your\s+opponents')\s+control$/i.test(
        lower
      )
    ) {
      return {
        kind: 'opponent_creature_etb',
        baseTrigger: 'etb',
        actorScope: 'opponent',
        nontokenOnly: /\bnontoken\b/i.test(lower),
        abilityWord,
        rawHeader: working,
      };
    }
    if (
      /^whenever\s+(?:a|one\s+or\s+more)\s+(?:nontoken\s+)?creatures?(?:\s+you\s+control)?\s+enters?(?:\s+the\s+battlefield)?(?:\s+under\s+your\s+control)?$/i.test(
        lower
      ) &&
      /under\s+your\s+control|you\s+control/i.test(lower)
    ) {
      return {
        kind: 'own_creature_etb',
        baseTrigger: 'etb',
        actorScope: 'you',
        nontokenOnly: /\bnontoken\b/i.test(lower),
        abilityWord,
        rawHeader: working,
      };
    }
    if (/^whenever\s+(?:a|any)\s+(?:nontoken\s+)?creature\s+enters(?:\s+the\s+battlefield)?$/i.test(lower)) {
      return {
        kind: 'any_creature_etb',
        baseTrigger: 'etb',
        actorScope: 'any',
        nontokenOnly: /\bnontoken\b/i.test(lower),
        abilityWord,
        rawHeader: working,
      };
    }
    if (
      /^whenever\s+a\s+creature\s+(?:you\s+control\s+)?with\s+power\s+\d+\s+or\s+greater\s+enters(?:\s+the\s+battlefield)?(?:\s+under\s+your\s+control)?$/i.test(
        lower
      )
    ) {
      return {
        kind: 'creature_power_4_enters',
        baseTrigger: 'etb',
        actorScope: 'you',
        abilityWord,
        rawHeader: working,
      };
    }
    if (
      /^whenever\s+(?:an|another)\s+artifact(?:\s+you\s+control)?\s+enters(?:\s+the\s+battlefield)?(?:\s+under\s+(?:your|an\s+opponent's|your\s+opponents')\s+control)?$/i.test(
        lower
      )
    ) {
      const actorScope: ParsedTriggerSpec['actorScope'] = /opponent/i.test(lower)
        ? 'opponent'
        : /under\s+your\s+control|you\s+control/i.test(lower)
        ? 'you'
        : 'any';
      return { kind: 'artifact_etb', baseTrigger: 'etb', actorScope, excludeSelf: /\banother\b/i.test(lower), abilityWord, rawHeader: working };
    }
    if (
      /^whenever\s+(?:an|another)\s+enchantment(?:\s+you\s+control)?\s+enters(?:\s+the\s+battlefield)?(?:\s+under\s+(?:your|an\s+opponent's|your\s+opponents')\s+control)?$/i.test(
        lower
      )
    ) {
      const actorScope: ParsedTriggerSpec['actorScope'] = /opponent/i.test(lower)
        ? 'opponent'
        : /under\s+your\s+control|you\s+control/i.test(lower)
        ? 'you'
        : 'any';
      return { kind: 'enchantment_etb', baseTrigger: 'etb', actorScope, excludeSelf: /\banother\b/i.test(lower), abilityWord, rawHeader: working };
    }
    return null;
  }

  // 6. Dies triggers (STRICTLY anchored to $ + distinguish self, own, other own, opponent, any!)
  if (/\bdies$/i.test(lower)) {
    if (/^whenever\s+equipped\s+creature\s+dies$/i.test(lower)) {
      return { kind: 'equipped_creature_dies', baseTrigger: 'dies', actorScope: 'you', abilityWord, rawHeader: working };
    }
    if (/^whenever\s+enchanted\s+creature\s+dies$/i.test(lower)) {
      return { kind: 'enchanted_creature_dies', baseTrigger: 'dies', actorScope: 'you', abilityWord, rawHeader: working };
    }
    if (
      new RegExp(`^when(?:ever)?\\s+${selfPattern}\\s+or\\s+another\\s+(?:nontoken\\s+)?creature\\s+you\\s+control\\s+dies$`, 'i').test(
        working
      )
    ) {
      return {
        kind: 'own_creature_dies',
        baseTrigger: 'dies',
        actorScope: 'you',
        nontokenOnly: /\bnontoken\b/i.test(lower),
        abilityWord,
        rawHeader: working,
      };
    }
    if (new RegExp(`^when(?:ever)?\\s+${selfPattern}\\s+or\\s+another\\s+(?:nontoken\\s+)?creature\\s+dies$`, 'i').test(working)) {
      return {
        kind: 'any_creature_dies',
        baseTrigger: 'dies',
        actorScope: 'any',
        nontokenOnly: /\bnontoken\b/i.test(lower),
        abilityWord,
        rawHeader: working,
      };
    }
    if (new RegExp(`^when(?:ever)?\\s+${selfPattern}\\s+dies$`, 'i').test(working)) {
      return { kind: 'self_dies', baseTrigger: 'dies', actorScope: 'self', abilityWord, rawHeader: working };
    }
    if (
      /^whenever\s+(?:a|an)\s+(?:nontoken\s+)?(?:opponent's\s+creature|creature\s+an\s+opponent\s+controls|creature\s+you\s+don't\s+control)\s+dies$/i.test(
        lower
      )
    ) {
      return {
        kind: 'opponent_creature_dies',
        baseTrigger: 'dies',
        actorScope: 'opponent',
        nontokenOnly: /\bnontoken\b/i.test(lower),
        abilityWord,
        rawHeader: working,
      };
    }
    if (/^whenever\s+another\s+(?:nontoken\s+)?creature\s+you\s+control\s+dies$/i.test(lower)) {
      return {
        kind: 'other_own_creature_dies',
        baseTrigger: 'dies',
        actorScope: 'you',
        excludeSelf: true,
        nontokenOnly: /\bnontoken\b/i.test(lower),
        abilityWord,
        rawHeader: working,
      };
    }
    if (/^whenever\s+a\s+(?:nontoken\s+)?creature\s+you\s+control\s+dies$/i.test(lower)) {
      return {
        kind: 'own_creature_dies',
        baseTrigger: 'dies',
        actorScope: 'you',
        nontokenOnly: /\bnontoken\b/i.test(lower),
        abilityWord,
        rawHeader: working,
      };
    }
    if (/^whenever\s+(?:a|another)\s+(?:nontoken\s+)?creature\s+dies$/i.test(lower)) {
      return {
        kind: 'any_creature_dies',
        baseTrigger: 'dies',
        actorScope: 'any',
        excludeSelf: /\banother\b/i.test(lower),
        nontokenOnly: /\bnontoken\b/i.test(lower),
        abilityWord,
        rawHeader: working,
      };
    }
    return null;
  }

  // 7. Leaves the battlefield (strictly anchored to $)
  if (lower.includes('leaves the battlefield') && new RegExp(`^when(?:ever)?\\s+${selfPattern}\\s+leaves\\s+the\\s+battlefield$`, 'i').test(working)) {
    return { kind: 'leaves_battlefield', baseTrigger: 'leaves_battlefield', actorScope: 'self', abilityWord, rawHeader: working };
  }

  // 8. Combat damage to a player or opponent (strictly anchored to $)
  if (lower.includes('combat damage')) {
    if (/^whenever\s+equipped\s+creature\s+deals\s+combat\s+damage\s+to\s+(?:a\s+player|an\s+opponent)$/i.test(lower)) {
      return {
        kind: 'equipped_creature_combat_damage',
        baseTrigger: 'deals_combat_damage_to_player',
        actorScope: 'you',
        abilityWord,
        rawHeader: working,
      };
    }
    if (/^whenever\s+enchanted\s+creature\s+deals\s+combat\s+damage\s+to\s+(?:a\s+player|an\s+opponent)$/i.test(lower)) {
      return {
        kind: 'enchanted_creature_combat_damage',
        baseTrigger: 'deals_combat_damage_to_player',
        actorScope: 'you',
        abilityWord,
        rawHeader: working,
      };
    }
    if (new RegExp(`^whenever\\s+${selfPattern}\\s+deals\\s+combat\\s+damage\\s+to\\s+(?:a\\s+player|an\\s+opponent)$`, 'i').test(working)) {
      return {
        kind: 'self_combat_damage_player',
        baseTrigger: 'deals_combat_damage_to_player',
        actorScope: 'self',
        abilityWord,
        rawHeader: working,
      };
    }
  }
  if (
    /^whenever\s+(?:one\s+or\s+more\s+creatures|a\s+creature)\s+you\s+control\s+deals?\s+combat\s+damage\s+to\s+(?:a\s+player|an\s+opponent)$/i.test(
      lower
    )
  ) {
    return {
      kind: 'own_creatures_combat_damage_player',
      baseTrigger: 'deals_combat_damage_to_player',
      actorScope: 'you',
      abilityWord,
      rawHeader: working,
    };
  }

  // 9. Attacks triggers (strictly anchored to $ — rejects "attacks alone", "for the first time each turn", etc.)
  if (/^whenever\s+equipped\s+creature\s+attacks$/i.test(lower)) {
    return { kind: 'equipped_creature_attacks', baseTrigger: 'attacks', actorScope: 'you', abilityWord, rawHeader: working };
  }
  if (/^whenever\s+enchanted\s+creature\s+attacks$/i.test(lower)) {
    return { kind: 'enchanted_creature_attacks', baseTrigger: 'attacks', actorScope: 'you', abilityWord, rawHeader: working };
  }
  if (new RegExp(`^whenever\\s+${selfPattern}\\s+or\\s+another\\s+creature\\s+you\\s+control\\s+attacks$`, 'i').test(working)) {
    return { kind: 'own_creatures_attack', baseTrigger: 'attacks', actorScope: 'you', abilityWord, rawHeader: working };
  }
  if (new RegExp(`^whenever\\s+${selfPattern}\\s+attacks$`, 'i').test(working)) {
    return { kind: 'self_attacks', baseTrigger: 'attacks', actorScope: 'self', abilityWord, rawHeader: working };
  }
  if (/^whenever\s+(?:one\s+or\s+more\s+creatures|a\s+creature|another\s+creature)\s+you\s+control\s+attacks?$/i.test(lower)) {
    return {
      kind: 'own_creatures_attack',
      baseTrigger: 'attacks',
      actorScope: 'you',
      excludeSelf: /\banother\b/i.test(lower),
      abilityWord,
      rawHeader: working,
    };
  }

  // 10. Spell-cast triggers (STRICTLY anchored to $ + exact actor x spell-type classification!)
  const castTriggerMatch = lower.match(
    /^whenever\s+(you|an\s+opponent|a\s+player)\s+casts?\s+(?:a|an)\s+(spell|instant\s+or\s+sorcery\s+spell|noncreature\s+spell|creature\s+spell|artifact\s+spell|enchantment\s+spell|historic\s+spell)$/i
  );
  if (castTriggerMatch) {
    const actorRaw = castTriggerMatch[1];
    const spellType = castTriggerMatch[2];
    const actorScope: ParsedTriggerSpec['actorScope'] =
      actorRaw === 'an opponent' ? 'opponent' : actorRaw === 'a player' ? 'any' : 'you';

    if (spellType === 'instant or sorcery spell') {
      const kind: ExtendedTriggerKind =
        actorScope === 'opponent'
          ? 'opponent_casts_instant_or_sorcery'
          : actorScope === 'any'
          ? 'any_casts_instant_or_sorcery'
          : 'you_cast_instant_or_sorcery';
      return { kind, baseTrigger: 'cast_spell', actorScope, subjectFilter: 'instant_or_sorcery', abilityWord, rawHeader: working };
    }
    if (spellType === 'noncreature spell') {
      const kind: ExtendedTriggerKind =
        actorScope === 'opponent'
          ? 'opponent_casts_noncreature'
          : actorScope === 'any'
          ? 'any_casts_noncreature'
          : 'you_cast_noncreature';
      return { kind, baseTrigger: 'cast_spell', actorScope, subjectFilter: 'noncreature', abilityWord, rawHeader: working };
    }
    if (spellType === 'creature spell') {
      const kind: ExtendedTriggerKind =
        actorScope === 'opponent'
          ? 'opponent_casts_creature'
          : actorScope === 'any'
          ? 'any_casts_creature'
          : 'you_cast_creature';
      return { kind, baseTrigger: 'cast_spell', actorScope, subjectFilter: 'creature', abilityWord, rawHeader: working };
    }
    if (actorScope === 'you' && spellType === 'artifact spell') {
      return { kind: 'you_cast_artifact', baseTrigger: 'cast_spell', actorScope: 'you', subjectFilter: 'artifact', abilityWord, rawHeader: working };
    }
    if (actorScope === 'you' && spellType === 'enchantment spell') {
      return { kind: 'you_cast_enchantment', baseTrigger: 'cast_spell', actorScope: 'you', subjectFilter: 'enchantment', abilityWord, rawHeader: working };
    }
    if (actorScope === 'you' && spellType === 'historic spell') {
      return { kind: 'you_cast_historic', baseTrigger: 'cast_spell', actorScope: 'you', subjectFilter: 'historic', abilityWord, rawHeader: working };
    }
    if (spellType === 'spell') {
      const kind: ExtendedTriggerKind =
        actorScope === 'opponent'
          ? 'opponent_casts_spell'
          : actorScope === 'any'
          ? 'any_casts_spell'
          : 'you_cast_spell';
      return { kind, baseTrigger: 'cast_spell', actorScope, abilityWord, rawHeader: working };
    }
    return null;
  }

  // 11. Sacrifice triggers (strictly anchored to $)
  const sacTrigMatch = lower.match(
    /^whenever\s+you\s+sacrifice\s+(?:a|an|another)\s+(creature|artifact|land|permanent|treasure|food|clue)$/i
  );
  if (sacTrigMatch) {
    const obj = sacTrigMatch[1];
    const kind: ExtendedTriggerKind =
      obj === 'creature'
        ? 'you_sacrifice_creature'
        : obj === 'artifact' || obj === 'treasure' || obj === 'food' || obj === 'clue'
        ? 'you_sacrifice_artifact'
        : obj === 'land'
        ? 'you_sacrifice_land'
        : 'you_sacrifice_permanent';
    return { kind, baseTrigger: 'sacrifice', actorScope: 'you', subjectFilter: obj, abilityWord, rawHeader: working };
  }
  if (/^whenever\s+a\s+player\s+sacrifices\s+(?:a|an)\s+(?:permanent|creature)$/i.test(lower)) {
    return { kind: 'any_sacrifices_permanent', baseTrigger: 'sacrifice', actorScope: 'any', abilityWord, rawHeader: working };
  }

  // 12. Draw card triggers (strictly anchored to $ — rejects "except the first one...", etc.)
  if (/^whenever\s+an\s+opponent\s+draws\s+a\s+card$/i.test(lower)) {
    return { kind: 'opponent_draws_card', baseTrigger: 'draw_card', actorScope: 'opponent', abilityWord, rawHeader: working };
  }
  if (/^whenever\s+a\s+player\s+draws\s+a\s+card$/i.test(lower)) {
    return { kind: 'any_draws_card', baseTrigger: 'draw_card', actorScope: 'any', abilityWord, rawHeader: working };
  }
  if (/^whenever\s+you\s+draw\s+a\s+card$/i.test(lower)) {
    return { kind: 'you_draw_card', baseTrigger: 'draw_card', actorScope: 'you', abilityWord, rawHeader: working };
  }
  if (/^whenever\s+you\s+draw\s+your\s+second\s+card\s+each\s+turn$/i.test(lower)) {
    return {
      kind: 'you_draw_second_card',
      baseTrigger: 'draw_card',
      actorScope: 'you',
      subjectFilter: 'second_card_each_turn',
      abilityWord,
      rawHeader: working,
    };
  }

  // 13. Life gain / Life loss / Discard / Cycle triggers (strictly anchored to $)
  if (/^whenever\s+you\s+gain\s+life$/i.test(lower)) {
    return { kind: 'you_gain_life', baseTrigger: 'gain_life', actorScope: 'you', abilityWord, rawHeader: working };
  }
  if (/^whenever\s+an\s+opponent\s+loses\s+life$/i.test(lower)) {
    return { kind: 'opponent_loses_life', baseTrigger: 'lose_life', actorScope: 'opponent', abilityWord, rawHeader: working };
  }
  if (/^whenever\s+you\s+discard\s+a\s+card$/i.test(lower)) {
    return { kind: 'you_discard_card', baseTrigger: 'discard', actorScope: 'you', abilityWord, rawHeader: working };
  }
  if (/^whenever\s+an\s+opponent\s+discards\s+a\s+card$/i.test(lower)) {
    return { kind: 'opponent_discards_card', baseTrigger: 'discard', actorScope: 'opponent', abilityWord, rawHeader: working };
  }
  if (new RegExp(`^whenever\\s+you\\s+cycle\\s+(?:a\\s+card|this\\s+card|${selfPattern})$`, 'i').test(working)) {
    return { kind: 'you_cycle', actorScope: 'you', abilityWord, rawHeader: working };
  }

  return null;
}

// ============================================================================
// Full Activated Ability Cost Parser
// ============================================================================

/**
 * Parse a full MTG activated ability cost list (`{2}{B}, {T}, Pay 2 life, Sacrifice a creature`,
 * `Remove a +1/+1 counter from ~`, `Discard a card`, `{2}, {T}`, etc.).
 * CRITICAL: Strictly distinguishes `Sacrifice ~` (`sacrificeSelf: true`) from
 * `Sacrifice a creature` (`sacrificeOther`, `sacrificeSelf: false`)!
 */
export function parseFullActivationCost(costStr: string, card: CardData): ParsedActivationCost | null {
  const rawCleaned = normalizeMinus(stripReminderText(costStr)).trim();
  if (!rawCleaned) return null;

  // Preserve legendary card names containing commas (e.g. "Yawgmoth, Thran Physician") before splitting on ", "
  const cleaned =
    card.name.includes(',')
      ? rawCleaned.replace(new RegExp(escapeRegExp(card.name), 'gi'), '~')
      : rawCleaned;

  const parts = cleaned.split(/,\s*/).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return null;

  const result: ParsedActivationCost = { unrecognizedParts: [] };
  const manaParts: string[] = [];

  for (const part of parts) {
    // 1. Pure mana symbols ({2}{B}, {W/U}, {X}, {2/W}, {B/P}, {C}, {S})
    if (/^(?:\{(?:\d+|[WUBRGCSX]|[WUBRG2]\/[WUBRGP]|[WUBRG]\/[WUBRG]\/P)\})+$/.test(part)) {
      manaParts.push(part);
      continue;
    }

    // 2. Tap {T} / Untap {Q}
    if (/^\{T\}$/i.test(part)) {
      result.tap = true;
      continue;
    }
    if (/^\{Q\}$/i.test(part)) {
      result.untap = true;
      continue;
    }

    // 3. Pay life ("Pay 2 life", "Pay X life")
    const payLifeMatch = part.match(/^pay\s+(\d+|x|\w+)\s+life$/i);
    if (payLifeMatch) {
      if (payLifeMatch[1].toLowerCase() === 'x') {
        result.lifeIsX = true;
      } else {
        const amt = parseFixedAmount(payLifeMatch[1]);
        if (amt !== null) result.life = amt;
        else result.unrecognizedParts.push(part);
      }
      continue;
    }

    // 4. Pay energy ("Pay {E}{E}")
    const payEnergyMatch = part.match(/^pay\s+((?:\{E\})+)$/i);
    if (payEnergyMatch) {
      result.payEnergy = (payEnergyMatch[1].match(/\{E\}/gi) ?? []).length;
      continue;
    }

    // 5. Sacrifice (STRICT self vs other distinction; NEVER default unknown/all/X to 1!)
    const sacMatch = part.match(/^sacrifice\s+(.+)$/i);
    if (sacMatch) {
      const target = sacMatch[1].trim();
      if (isSelfCardReference(target, card)) {
        result.sacrificeSelf = true;
      } else {
        const otherSac = target.match(/^(another|a|an|x|\w+|\d+)\s+([a-z\s-]+?)(?:\s+you\s+control)?$/i);
        if (otherSac) {
          const rawCnt = otherSac[1].toLowerCase();
          const isAnother = rawCnt === 'another';
          const isX = rawCnt === 'x';
          const parsedCnt = isAnother ? 1 : isX ? 0 : parseFixedAmount(rawCnt);
          if (parsedCnt === null) {
            result.unrecognizedParts.push(part);
          } else {
            result.sacrificeOther = {
              cardType: slugify(otherSac[2]),
              count: parsedCnt,
              isX: isX || undefined,
              another: isAnother,
            };
          }
        } else {
          result.unrecognizedParts.push(part);
        }
      }
      continue;
    }

    // 6. Discard ("Discard a card", "Discard two cards", "Discard a land card", "Discard this card", "Discard your hand")
    const discardSelfMatch = part.match(/^discard\s+(.+)$/i);
    if (discardSelfMatch) {
      const rest = discardSelfMatch[1].trim();
      if (isSelfCardReference(rest, card)) {
        result.discardSelf = true;
        result.discard = 1;
      } else if (/^your\s+hand$/i.test(rest)) {
        result.discardHand = true;
      } else {
        const dCount = rest.match(/^(a|an|\w+|\d+)\s+(?:([a-z\s]+?)\s+)?cards?$/i);
        const amt = dCount ? parseFixedAmount(dCount[1]) : null;
        if (dCount && amt !== null) {
          result.discard = amt;
          if (dCount[2]) {
            result.discardFilter = slugify(dCount[2]);
          }
        } else {
          result.unrecognizedParts.push(part);
        }
      }
      continue;
    }

    // 7. Remove counter ("Remove a +1/+1 counter from ~", "Remove X +1/+1 counters from ~"; NEVER collapse "all" to 1!)
    const removeCounterMatch = part.match(
      /^remove\s+(a|an|x|\w+|\d+)\s+([+-]\d+\/[+-]\d+|[a-z]+)\s+counters?\s+from\s+(.+)$/i
    );
    if (removeCounterMatch) {
      const rawAmt = removeCounterMatch[1];
      const isX = rawAmt.toLowerCase() === 'x';
      const parsedAmt = isX ? 0 : parseFixedAmount(rawAmt);
      if (parsedAmt === null) {
        result.unrecognizedParts.push(part);
        continue;
      }
      const counterType = removeCounterMatch[2].trim();
      const fromWho = removeCounterMatch[3].trim();
      result.removeCounter = {
        counterType,
        amount: parsedAmt,
        isX,
        fromSelf: isSelfCardReference(fromWho, card),
      };
      continue;
    }

    // 8. Exile from graveyard ("Exile ~ from your graveyard", "Exile two cards from your graveyard", "Exile X cards from your graveyard")
    const exileGyCostMatch = part.match(/^exile\s+(.+?)\s+from\s+your\s+graveyard$/i);
    if (exileGyCostMatch) {
      const what = exileGyCostMatch[1].trim();
      if (isSelfCardReference(what, card)) {
        result.exileFromGraveyard = { count: 1, filter: 'self', self: true };
      } else {
        const m = what.match(/^(a|an|x|\w+|\d+)\s+(?:([a-z\s]+?)\s+)?cards?$/i);
        if (!m) {
          result.unrecognizedParts.push(part);
          continue;
        }
        const isX = m[1].toLowerCase() === 'x';
        const parsedCnt = isX ? 0 : parseFixedAmount(m[1]);
        if (parsedCnt === null) {
          result.unrecognizedParts.push(part);
          continue;
        }
        result.exileFromGraveyard = {
          count: parsedCnt,
          isX: isX || undefined,
          filter: m[2] ? slugify(m[2]) : 'any',
        };
      }
      continue;
    }

    // 9. Tap untapped permanents ("Tap an untapped creature you control", "Tap X untapped creatures you control")
    const tapUntappedMatch = part.match(/^tap\s+(a|an|x|\w+|\d+)\s+untapped\s+(.+?)\s+you\s+control$/i);
    if (tapUntappedMatch) {
      const rawCnt = tapUntappedMatch[1];
      const isX = rawCnt.toLowerCase() === 'x';
      const parsedCnt = isX ? 0 : parseFixedAmount(rawCnt);
      if (parsedCnt === null) {
        result.unrecognizedParts.push(part);
        continue;
      }
      result.tapUntapped = { count: parsedCnt, isX: isX || undefined, filter: slugify(tapUntappedMatch[2]) };
      continue;
    }

    // 10. Return a permanent to hand ("Return a land you control to its owner's hand")
    const bounceCostMatch = part.match(/^return\s+(?:a|an)\s+(.+?)\s+you\s+control\s+to\s+its\s+owner's\s+hand$/i);
    if (bounceCostMatch) {
      result.returnToHand = { filter: slugify(bounceCostMatch[1]) };
      continue;
    }

    result.unrecognizedParts.push(part);
  }

  if (manaParts.length > 0) {
    result.mana = manaParts.join('');
  }

  // Must have at least one recognized MTG cost token
  const hasAnyCost = Boolean(
    result.mana ||
      result.tap ||
      result.untap ||
      result.sacrificeSelf ||
      result.sacrificeOther ||
      result.life !== undefined ||
      result.lifeIsX ||
      result.discard !== undefined ||
      result.discardSelf ||
      result.discardHand ||
      result.removeCounter ||
      result.exileFromGraveyard ||
      result.tapUntapped ||
      result.payEnergy ||
      result.returnToHand
  );

  return hasAnyCost ? result : null;
}

function toBaseActivationCost(parsed: ParsedActivationCost): CompiledCardEffect['activationCost'] {
  const base: NonNullable<CompiledCardEffect['activationCost']> = {};
  if (parsed.mana) base.mana = parsed.mana;
  if (parsed.tap) base.tap = true;
  if (parsed.sacrificeSelf) base.sacrificeSelf = true;
  if (parsed.life !== undefined) base.life = parsed.life;
  // Only populate generic base.discard when no typed card filter (e.g., "Discard a land card") is required!
  if (parsed.discard !== undefined && !parsed.discardFilter) base.discard = parsed.discard;
  return base;
}

function encodeExtendedCostTag(parsed: ParsedActivationCost): string {
  const tags: string[] = [];
  if (parsed.untap) tags.push('untap');
  if (parsed.lifeIsX) tags.push('pay_x_life');
  if (parsed.sacrificeOther) {
    tags.push(
      `sac_${parsed.sacrificeOther.another ? 'other_' : ''}${parsed.sacrificeOther.cardType}_${parsed.sacrificeOther.isX ? 'x' : parsed.sacrificeOther.count}`
    );
  }
  if (parsed.discardSelf) tags.push('discard_self');
  if (parsed.discardHand) tags.push('discard_hand');
  if (parsed.discardFilter && parsed.discard !== undefined) {
    tags.push(`discard_${parsed.discardFilter}_${parsed.discard}`);
  }
  if (parsed.removeCounter) {
    tags.push(
      `rem_${parsed.removeCounter.isX ? 'x' : parsed.removeCounter.amount}_${parsed.removeCounter.counterType}${parsed.removeCounter.fromSelf ? '_self' : ''}`
    );
  }
  if (parsed.exileFromGraveyard) {
    tags.push(
      `exile_gy_${parsed.exileFromGraveyard.filter}_${parsed.exileFromGraveyard.isX ? 'x' : parsed.exileFromGraveyard.count}`
    );
  }
  if (parsed.tapUntapped) {
    tags.push(`tap_${parsed.tapUntapped.isX ? 'x' : parsed.tapUntapped.count}_${parsed.tapUntapped.filter}`);
  }
  if (parsed.payEnergy) tags.push(`energy_${parsed.payEnergy}`);
  if (parsed.returnToHand) tags.push(`bounce_${parsed.returnToHand.filter}`);
  return tags.join(':');
}

// ============================================================================
// Planeswalker Loyalty & Modal Spell Parsers
// ============================================================================

/**
 * Parse a Planeswalker loyalty ability line (`+1: ...`, `0: ...`, `−2: ...`, `-7: ...`, `-X: ...`).
 * Accepts ASCII `-`, Unicode minus `−` (U+2212), and en-dash `–` (U+2013).
 */
export function parsePlaneswalkerLoyaltyLine(line: string): ParsedLoyaltyLine | null {
  const cleaned = stripReminderText(line).trim();
  const match = cleaned.match(/^([+−–-]\d+|[+−–-]X|0)\s*:\s*(.+)$/i);
  if (!match) return null;
  const rawDelta = normalizeMinus(match[1]).toUpperCase();
  const isX = rawDelta.includes('X');
  const delta = isX ? 0 : parseInt(rawDelta, 10);
  return {
    rawDelta,
    delta,
    isX,
    body: match[2].trim(),
  };
}

/**
 * Parse a modal spell or modal ability block starting at `lines[startIndex]`:
 * e.g. `Choose one —`, `Choose two —`, `Choose one or more —`, `Choose up to two —`
 * followed by `• ...` bullet lines.
 */
export function parseModalBlock(
  lines: string[],
  startIndex: number,
  card: CardData
): { spec: ParsedModalSpec; nextIndex: number } | null {
  const rawLine = stripReminderText(lines[startIndex] ?? '').trim();
  const headerMatch = rawLine.match(
    /choose\s+(one\s+or\s+more|one\s+or\s+both|up\s+to\s+(?:two|three|four|\d+)|one|two|three|four)\b([^—]*)\s*—\s*$/i
  );
  if (!headerMatch) return null;

  const choiceWord = headerMatch[1].toLowerCase().trim();
  const allowRepeat = /choose\s+the\s+same\s+mode\s+more\s+than\s+once/i.test(rawLine);

  const modes: ParsedModalMode[] = [];
  let idx = startIndex + 1;
  while (idx < lines.length) {
    const line = stripReminderText(lines[idx]).trim();
    const bulletMatch = line.match(/^(?:•|\*|-)\s+(.+)$/);
    if (!bulletMatch) break;
    const modeText = bulletMatch[1].trim();
    const actions = parseExtendedEffectClause(modeText, card);
    const recognized = actions.length > 0 && !actions.some((a) => a.type === 'manual_fallback');
    modes.push({ index: modes.length, text: modeText, actions, recognized });
    idx++;
  }

  if (modes.length === 0) return null;

  let minChoices = 1;
  let maxChoices = 1;
  if (choiceWord === 'one or more') {
    minChoices = 1;
    maxChoices = modes.length;
  } else if (choiceWord === 'one or both') {
    minChoices = 1;
    maxChoices = Math.min(2, modes.length);
  } else if (choiceWord.startsWith('up to ')) {
    minChoices = 0;
    maxChoices = parseFixedAmount(choiceWord.replace('up to ', '')) ?? 2;
  } else {
    const fixed = parseFixedAmount(choiceWord) ?? 1;
    minChoices = fixed;
    maxChoices = fixed;
  }

  return {
    spec: {
      header: rawLine,
      minChoices,
      maxChoices,
      allowRepeat,
      modes,
    },
    nextIndex: idx,
  };
}

// ============================================================================
// Keyword Abilities, Static Lines & Benign Boilerplate Helpers
// ============================================================================

function parseKeywordAbilityLine(line: string): { effects: CompiledCardEffect[]; recognized: boolean } {
  const cleaned = stripReminderText(line).replace(/\.$/, '').trim();
  if (!cleaned) return { effects: [], recognized: true };

  // Costed keyword abilities on their own line:
  // Cycling {2}, Basic landcycling {2}, Kicker {1}{R}, Multikicker {2}, Overload {6}{U}, Evoke {2}{U}, Flashback {3}{U}
  // CRITICAL (CR 702.29): Cycling functions ONLY from hand, never on the battlefield, so timing MUST be 'static'
  // (never 'activated') to prevent getLegalActions from illegally exposing battlefield Cycling!
  const cyclingMatch = cleaned.match(/^(?:([a-z\s]+?)cycling|cycling)\s+(?:—\s*)?(.+)$/i);
  if (cyclingMatch) {
    const subtype = cyclingMatch[1] ? slugify(cyclingMatch[1]) : 'any';
    const costRaw = cyclingMatch[2].trim();
    return {
      recognized: true,
      effects: [
        {
          id: `ext_kw:cycling:${subtype}`,
          timing: 'static',
          actions: [{ type: 'scripted_handler', scriptId: `cycling:${subtype}:${costRaw}` }],
          description: cleaned,
          tier: 'compiled',
        },
      ],
    };
  }

  const altCostKwMatch = cleaned.match(/^(kicker|multikicker|overload|evoke|flashback|escape|unearth|eternalize|encore|ninjutsu|buyback|suspend|foretell|plot)(?:\s*—\s*|\s+)(.+)$/i);
  if (altCostKwMatch) {
    const kw = altCostKwMatch[1].toLowerCase();
    const costRaw = altCostKwMatch[2].trim();
    return {
      recognized: true,
      effects: [
        {
          id: `ext_kw:${kw}`,
          timing: 'static',
          actions: [{ type: 'scripted_handler', scriptId: `${kw}:${costRaw}` }],
          description: cleaned,
          tier: 'compiled',
        },
      ],
    };
  }

  // Affinity for <type> (enforced in getExtendedSpellCostReduction) & Fabricate N / Annihilator N / Modular N
  const affinityMatch = cleaned.match(/^affinity\s+for\s+([a-z\s]+)$/i);
  if (affinityMatch) {
    return {
      recognized: true,
      effects: [
        {
          id: `ext_kw:affinity_${slugify(affinityMatch[1])}`,
          timing: 'static',
          actions: [{ type: 'scripted_handler', scriptId: 'static_engine:cost_reduction' }],
          description: cleaned,
          tier: 'compiled',
        },
      ],
    };
  }

  const backupKwMatch = cleaned.match(/^backup\s+(\d+)$/i);
  if (backupKwMatch) {
    const n = parseInt(backupKwMatch[1], 10);
    return {
      recognized: true,
      effects: [
        {
          id: `ext_trig:self_etb:backup_${n}`,
          timing: 'triggered',
          trigger: 'etb',
          actions: [{ type: 'scripted_handler', scriptId: `v4:backup:${n}` }],
          description: `Backup ${n} — When this creature enters, put ${n} +1/+1 counter${n === 1 ? '' : 's'} on target creature.`,
          tier: 'compiled',
        },
      ],
    };
  }

  const annihilatorKwMatch = cleaned.match(/^annihilator\s+(\d+)$/i);
  if (annihilatorKwMatch) {
    const n = parseInt(annihilatorKwMatch[1], 10);
    return {
      recognized: true,
      effects: [
        {
          id: `ext_trig:self_attacks:annihilator_${n}`,
          timing: 'triggered',
          trigger: 'attacks',
          actions: [{ type: 'scripted_handler', scriptId: `v4:sac:target_opponent:permanent:${n}` }],
          description: `Annihilator ${n} — Whenever this creature attacks, defending player sacrifices ${n} permanent${n === 1 ? '' : 's'} of their choice.`,
          tier: 'compiled',
        },
      ],
    };
  }

  const paramKwMatch = cleaned.match(/^(modular|ravenous|dredge|bushido|rampage|renown|tribute)\s+(\d+)$/i);
  if (paramKwMatch) {
    return {
      recognized: true,
      effects: [
        {
          id: `ext_kw:${paramKwMatch[1].toLowerCase()}_${paramKwMatch[2]}`,
          timing: 'static',
          actions: [{ type: 'scripted_handler', scriptId: `static_engine:${paramKwMatch[1].toLowerCase()}` }],
          description: cleaned,
          tier: 'compiled',
        },
      ],
    };
  }

  // Crew N (Vehicles, CR 702.122)
  const crewMatch = cleaned.match(/^crew\s+(\d+)$/i);
  if (crewMatch) {
    const powerReq = parseInt(crewMatch[1], 10);
    return {
      recognized: true,
      effects: [
        {
          id: `ext_kw:crew_${powerReq}`,
          timing: 'activated',
          actions: [{ type: 'scripted_handler', scriptId: `crew_vehicle:${powerReq}` }],
          description: cleaned,
          tier: 'compiled',
        },
      ],
    };
  }

  // Saddle N (Mounts, CR 702.171a)
  const saddleMatch = cleaned.match(/^saddle\s+(\d+)$/i);
  if (saddleMatch) {
    const powerReq = parseInt(saddleMatch[1], 10);
    return {
      recognized: true,
      effects: [
        {
          id: `ext_kw:saddle_${powerReq}`,
          timing: 'activated',
          actions: [{ type: 'scripted_handler', scriptId: `saddle_mount:${powerReq}` }],
          description: `Saddle ${powerReq} — Tap any number of other untapped creatures you control with total power ${powerReq} or greater: This Mount becomes saddled until end of turn. Activate only as a sorcery.`,
          tier: 'compiled',
        },
      ],
    };
  }

  // Equip {cost} — strictly separate unqualified Equip from qualified Equip (e.g. "Equip Knight {1}")
  const equipMatch = cleaned.match(/^equip(?:\s+([a-z\s]+?))?\s+((?:\{[^}]+\})+)$/i);
  if (equipMatch) {
    const qualifier = equipMatch[1]?.trim();
    const cost = equipMatch[2];
    return {
      recognized: true,
      effects: [
        {
          id: qualifier ? `ext_kw:equip_${slugify(qualifier)}` : 'ext_kw:equip',
          timing: 'activated',
          activationCost: { mana: cost },
          actions: qualifier
            ? [{ type: 'scripted_handler', scriptId: `equip:${slugify(qualifier)}:${cost}` }]
            : [{ type: 'equip', cost }],
          description: cleaned,
          tier: 'compiled',
        },
      ],
    };
  }

  // Comma / "and"-separated keyword list validated STRICTLY by parsePureKeywordList
  // (NEVER uses blind startsWith, so "Flying creatures get +1/+1." is never swallowed!)
  const parsedKws = parsePureKeywordList(cleaned, { allowPartnerWith: true });
  if (!parsedKws) return { effects: [], recognized: false };

  const effects: CompiledCardEffect[] = [];
  for (const kw of parsedKws.keywords) {
    const lower = kw.toLowerCase();
    if (lower === 'prowess') {
      effects.push({
        id: 'ext_trig:you_cast_noncreature:prowess',
        timing: 'triggered',
        trigger: 'cast_spell',
        actions: [{ type: 'pump_until_eot', power: 1, toughness: 1, target: 'self' }],
        description: 'Prowess — Whenever you cast a noncreature spell, this creature gets +1/+1 until end of turn.',
        tier: 'compiled',
      });
    } else if (lower === 'exalted') {
      effects.push({
        id: 'ext_trig:own_creature_attacks_alone:exalted',
        timing: 'triggered',
        trigger: 'attacks',
        actions: [{ type: 'scripted_handler', scriptId: 'exalted' }],
        description: 'Exalted',
        tier: 'compiled',
      });
    } else if (lower === 'extort') {
      effects.push({
        id: 'ext_trig:you_cast_spell:extort',
        timing: 'triggered',
        trigger: 'cast_spell',
        actions: [{ type: 'scripted_handler', scriptId: 'extort' }],
        description: 'Extort — Whenever you cast a spell, you may pay {W/B}. If you do, each opponent loses 1 life and you gain that much life.',
        tier: 'compiled',
      });
    } else if (lower === 'cascade') {
      effects.push({
        id: 'ext_trig:cast_self:cascade',
        timing: 'triggered',
        trigger: 'cast_spell',
        actions: [{ type: 'scripted_handler', scriptId: 'cascade' }],
        description: 'Cascade',
        tier: 'compiled',
      });
    } else if (lower === 'storm') {
      effects.push({
        id: 'ext_trig:cast_self:storm',
        timing: 'triggered',
        trigger: 'cast_spell',
        actions: [{ type: 'scripted_handler', scriptId: 'storm' }],
        description: 'Storm',
        tier: 'compiled',
      });
    }
  }

  return { effects, recognized: true };
}

function parseStaticAbilityLine(line: string, card: CardData, effectIdxRef: { n: number }): CompiledCardEffect | null {
  const cleaned = normalizeMinus(stripReminderText(line)).trim();
  if (!cleaned) return null;

  // Reject prohibitions/replacements here (do not miscompile static prohibitions as buffs!)
  if (isReplacementOrProhibitionClause(cleaned)) return null;

  // Extra land drop(s)
  const extraLandMatch = cleaned.match(/^you\s+may\s+play\s+(an|one|two|three|\d+)\s+additional\s+lands?\s+on\s+each\s+of\s+your\s+turns\.?$/i);
  if (extraLandMatch) {
    const amount = parseFixedAmount(extraLandMatch[1]) ?? 1;
    return {
      id: `ext_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'extra_land_drop', amount }],
      description: cleaned,
      tier: 'compiled',
    };
  }

  // No maximum hand size
  if (/^you\s+have\s+no\s+maximum\s+hand\s+size\.?$/i.test(cleaned)) {
    return {
      id: `ext_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'no_max_hand_size' }],
      description: cleaned,
      tier: 'compiled',
    };
  }

  // Control-changing Aura ("You control enchanted creature/permanent.")
  if (/^you\s+control\s+enchanted\s+(?:creature|permanent|artifact|land)\.?$/i.test(cleaned)) {
    return {
      id: `ext_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'control_magic' }],
      description: cleaned,
      tier: 'compiled',
    };
  }

  // Spell cost reduction static lines executed by `getExtendedSpellCostReduction`
  if (
    /^(?:creature|instant\s+and\s+sorcery|artifact|enchantment|historic|white|blue|black|red|green)\s+spells\s+you\s+cast\s+cost\s+\{\d+\}\s+less\s+to\s+cast\.?$/i.test(
      cleaned
    ) ||
    /^spells\s+you\s+cast\s+cost\s+\{\d+\}\s+less\s+to\s+cast\.?$/i.test(cleaned)
  ) {
    return {
      id: `ext_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'static_engine:cost_reduction' }],
      description: cleaned,
      tier: 'compiled',
    };
  }

  // Free-with-commander alternate cost ("If you control a commander, you may cast this spell without paying its mana cost.")
  if (/^if\s+you\s+control\s+a\s+commander,\s*you\s+may\s+cast\s+this\s+spell\s+without\s+paying\s+its\s+mana\s+cost\.?$/i.test(cleaned)) {
    return {
      id: `ext_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'static_engine:free_with_commander' }],
      description: cleaned,
      tier: 'compiled',
    };
  }

  // Play lands from graveyard / Lands are every basic land type (enforced in engine)
  if (/^you\s+may\s+play\s+lands?\s+from\s+your\s+graveyard\.?$/i.test(cleaned)) {
    return {
      id: `ext_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'static_engine:play_lands_from_graveyard' }],
      description: cleaned,
      tier: 'compiled',
    };
  }
  if (/^lands\s+you\s+control\s+are\s+every\s+basic\s+land\s+type\s+in\s+addition\s+to\s+their\s+other\s+types\.?$/i.test(cleaned)) {
    return {
      id: `ext_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'static_engine:dryad_land_types' }],
      description: cleaned,
      tier: 'compiled',
    };
  }

  // Enters-tapped conditional lands genuinely evaluated by `replacements.ts` (`evaluateEnteredTapped`):
  // Checklands, Crowdlands/Bondlands, Slowlands, Fastlands, Tangolands, Reveal/Snarl lands, and 3-life Bolt MDFC lands!
  // (Preserves 2-life Shockland `compilerCoverage.test.ts` guardrail line 720 intact!)
  const lower = cleaned.toLowerCase();
  if (lower.includes('enters')) {
    const selfPat = getCardNameRegexPattern(card);
    if (
      lower.includes('tapped') &&
      (new RegExp(
        `^${selfPat}\\s+enters(?:\\s+the\\s+battlefield)?\\s+tapped\\s+unless\\s+(?:you\\s+have\\s+two\\s+or\\s+more\\s+opponents|you\\s+control\\s+two\\s+or\\s+(?:more|fewer)\\s+other\\s+lands|you\\s+control\\s+two\\s+or\\s+more\\s+basic\\s+lands|you\\s+control\\s+a(?:n)?\\s+[a-z]+(?:\\s+or\\s+a(?:n)?\\s+[a-z]+)*)\\.?$`,
        'i'
      ).test(cleaned) ||
        new RegExp(
          `^as\\s+${selfPat}\\s+enters(?:\\s+the\\s+battlefield)?,\\s*you\\s+may\\s+reveal\\s+a(?:n)?\\s+[a-z]+(?:\\s+or\\s+[a-z]+)?\\s+card\\s+from\\s+your\\s+hand\\.\\s*if\\s+you\\s+don't,\\s*(?:it|${selfPat})\\s+enters(?:\\s+the\\s+battlefield)?\\s+tapped\\.?$`,
          'i'
        ).test(cleaned) ||
        new RegExp(
          `^as\\s+${selfPat}\\s+enters(?:\\s+the\\s+battlefield)?,\\s*you\\s+may\\s+pay\\s+3\\s+life\\.\\s*if\\s+you\\s+don't,\\s*(?:it|${selfPat})\\s+enters(?:\\s+the\\s+battlefield)?\\s+tapped\\.?$`,
          'i'
        ).test(cleaned))
    ) {
      return {
        id: `ext_static_${++effectIdxRef.n}`,
        timing: 'static',
        actions: [{ type: 'scripted_handler', scriptId: 'static_engine:conditional_etb_land' }],
        description: cleaned,
        tier: 'compiled',
      };
    }

    // Enters with N counters ("~ enters with three +1/+1 counters on it." / "X +1/+1 counters")
    if (lower.includes('counter')) {
      const entersCountersMatch = cleaned.match(
        new RegExp(`^${selfPat}\\s+enters(?:\\s+the\\s+battlefield)?\\s+with\\s+(a|an|x|\\w+|\\d+)\\s+([+-]\\d+\\/[+-]\\d+|[a-z]+)\\s+counters?\\s+on\\s+it\\.?$`, 'i')
      );
      if (entersCountersMatch) {
        const rawAmt = entersCountersMatch[1];
        const amt = parseFixedAmount(rawAmt);
        const counterType = entersCountersMatch[2];
        return {
          id: `ext_static_${++effectIdxRef.n}`,
          timing: 'static',
          actions: [
            {
              type: 'scripted_handler',
              scriptId:
                amt === null
                  ? `dynamic:enters_with_counters:${counterType}:${slugify(rawAmt)}`
                  : `enters_with_counters:${counterType}:${amt}`,
            },
          ],
          description: cleaned,
          tier: 'compiled',
        };
      }
    }
  }

  // Standard static anthem / equipment / aura buff (strictly rejects "as long as" / conditions / base P/T!)
  const anthemMatch = cleaned.match(
    /^(other\s+creatures\s+you\s+control|creatures\s+you\s+control|equipped\s+creature|enchanted\s+creature)\s+(?:get|gets)\s+([+-]\d+)\/([+-]\d+)(?:\s+and\s+(?:have|has)\s+([^.]+))?\.?$/i
  );
  if (anthemMatch && !/until\s+end\s+of\s+turn|\bas\s+long\s+as\b|\bif\b/i.test(cleaned)) {
    const subj = anthemMatch[1].toLowerCase();
    const scope = subj.startsWith('other')
      ? 'other_own_creatures'
      : subj.startsWith('equipped') || subj.startsWith('enchanted')
      ? 'equipped_or_enchanted'
      : 'own_creatures';
    let keywords: string[] = [];
    if (anthemMatch[4]) {
      const parsedKw = parsePureKeywordList(anthemMatch[4]);
      if (!parsedKw) return null;
      if (parsedKw.parameterized.length > 0) {
        return {
          id: `ext_static_${++effectIdxRef.n}`,
          timing: 'static',
          actions: [
            {
              type: 'scripted_handler',
              scriptId: `static_anthem_param:${scope}:${anthemMatch[2]}/${anthemMatch[3]}:${[...parsedKw.keywords, ...parsedKw.parameterized].map(slugify).join('+')}`,
            },
          ],
          description: cleaned,
          tier: 'compiled',
        };
      }
      keywords = parsedKw.keywords;
    }
    return {
      id: `ext_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [
        {
          type: 'static_anthem',
          powerMod: parseInt(anthemMatch[2], 10),
          toughnessMod: parseInt(anthemMatch[3], 10),
          keywords: keywords.length > 0 ? keywords : undefined,
          scope,
        },
      ],
      description: cleaned,
      tier: 'compiled',
    };
  }

  // Opponent static debuff ("Creatures your opponents control get -1/-1.")
  const oppDebuffMatch = cleaned.match(
    /^creatures\s+your\s+opponents\s+control\s+get\s+([+-]\d+)\/([+-]\d+)\.?$/i
  );
  if (oppDebuffMatch) {
    return {
      id: `ext_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: `static_debuff:opponent_creatures:${oppDebuffMatch[1]}/${oppDebuffMatch[2]}` }],
      description: cleaned,
      tier: 'compiled',
    };
  }

  // Tribal lord static anthem ("Other Elves you control get +1/+1.", "Goblin creatures you control get +1/+1 and have haste.")
  const tribalMatch = cleaned.match(
    /^(Other\s+|other\s+)?([A-Z][a-z]+)(?:\s+creatures)?\s+you\s+control\s+get\s+([+-]\d+)\/([+-]\d+)(?:\s+and\s+have\s+([^.]+))?\.?$/
  );
  if (tribalMatch && tribalMatch[2].toLowerCase() !== 'creatures' && !/\bas\s+long\s+as\b|\bif\b/i.test(cleaned)) {
    const isOther = Boolean(tribalMatch[1]);
    const tribe = tribalMatch[2].toLowerCase();
    let kws: string[] = [];
    if (tribalMatch[5]) {
      const parsedKw = parsePureKeywordList(tribalMatch[5]);
      if (!parsedKw) return null;
      kws = [...parsedKw.keywords, ...parsedKw.parameterized];
    }
    return {
      id: `ext_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [
        {
          type: 'scripted_handler',
          scriptId: `static_tribal_anthem:${tribe}:${isOther ? 'other_own' : 'own'}:${tribalMatch[3]}/${tribalMatch[4]}${kws.length > 0 ? ':' + kws.map(slugify).join('+') : ''}`,
        },
      ],
      description: cleaned,
      tier: 'compiled',
    };
  }

  // Static keyword grant ("Equipped creature has haste and shroud.", "Creatures you control have vigilance.")
  // Strictly validates entire keyword segment with parsePureKeywordList (rejects "as long as", "base power", etc.)
  const staticKwMatch = cleaned.match(
    /^(other\s+creatures\s+you\s+control|creatures\s+you\s+control|equipped\s+creature|enchanted\s+creature)\s+(?:have|has)\s+([^.]+)\.?$/i
  );
  if (staticKwMatch && !/"/.test(cleaned)) {
    const parsedKw = parsePureKeywordList(staticKwMatch[2]);
    if (parsedKw) {
      const subj = staticKwMatch[1].toLowerCase();
      const scope = subj.startsWith('other')
        ? 'other_own_creatures'
        : subj.startsWith('equipped') || subj.startsWith('enchanted')
        ? 'equipped_or_enchanted'
        : 'own_creatures';
      if (parsedKw.parameterized.length > 0) {
        return {
          id: `ext_static_${++effectIdxRef.n}`,
          timing: 'static',
          actions: [
            {
              type: 'scripted_handler',
              scriptId: `static_anthem_param:${scope}:+0/+0:${[...parsedKw.keywords, ...parsedKw.parameterized].map(slugify).join('+')}`,
            },
          ],
          description: cleaned,
          tier: 'compiled',
        };
      }
      return {
        id: `ext_static_${++effectIdxRef.n}`,
        timing: 'static',
        actions: [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: parsedKw.keywords, scope }],
        description: cleaned,
        tier: 'compiled',
      };
    }
  }

  return null;
}

function isRecognizedBoilerplateLine(line: string, card: CardData): boolean {
  const cleaned = stripReminderText(line).trim();
  if (!cleaned) return true;
  if (cleaned === '//') return true;
  const lower = cleaned.toLowerCase();
  if (/^enchant\s+(?:creature|permanent|artifact|enchantment|land|player|nonland\s+permanent)$/i.test(cleaned)) {
    return true;
  }
  if (/^(?:they|it)\s+can't\s+be\s+regenerated\.?$/i.test(cleaned)) {
    return true;
  }
  if (/^this\s+spell\s+can't\s+be\s+countered\.?$/i.test(cleaned)) {
    return true;
  }
  if (/^activate\s+only\s+(?:as\s+a\s+sorcery|once\s+each\s+turn|during\s+your\s+turn)\.?$/i.test(cleaned)) {
    return true;
  }
  if (/^(?:then\s+)?shuffle(?:\s+your\s+library)?\.?$/i.test(cleaned)) {
    return true;
  }
  if (/^this\s+ability\s+triggers\s+only\s+once\s+each\s+turn\.?$/i.test(cleaned)) {
    return true;
  }
  if (
    lower.includes('enters') ||
    lower.includes("can't block") ||
    lower.includes("doesn't untap")
  ) {
    const selfPattern = getCardNameRegexPattern(card);
    if (
      lower.includes('enters') &&
      lower.includes('tapped') &&
      new RegExp(`^${selfPattern}\\s+enters(?:\\s+the\\s+battlefield)?\\s+tapped\\.?$`, 'i').test(cleaned)
    ) {
      return true;
    }
    if (
      lower.includes("can't block") &&
      new RegExp(`^${selfPattern}\\s+can't\\s+block\\.?$`, 'i').test(cleaned)
    ) {
      return true;
    }
    if (
      lower.includes("doesn't untap") &&
      new RegExp(`^${selfPattern}\\s+doesn't\\s+untap\\s+during\\s+your\\s+untap\\s+step\\.?$`, 'i').test(cleaned)
    ) {
      return true;
    }
    if (
      lower.includes('enters') &&
      lower.includes('choose') &&
      new RegExp(`^as\\s+${selfPattern}\\s+enters(?:\\s+the\\s+battlefield)?,\\s*choose\\s+(?:a\\s+creature\\s+type|a\\s+color|a\\s+player)\\.?$`, 'i').test(cleaned)
    ) {
      return true;
    }
  }
  return false;
}

function findTopLevelColon(line: string): number {
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ':' && !inQuotes) return i;
  }
  return -1;
}

function isSupportedActivateOnlyClause(cleaned: string): boolean {
  if (
    /^activate\s+only\s+(?:as\s+a\s+sorcery|once\s+each\s+turn|during\s+your\s+turn|on\s+your\s+turn|during\s+combat|during\s+your\s+upkeep)$/i.test(
      cleaned
    )
  ) {
    return true;
  }
  if (/^activate\s+only\s+if\s+this\s+creature\s+attacked\s+this\s+turn$/i.test(cleaned)) return true;
  if (/^activate\s+only\s+if\s+there\s+are\s+four\s+or\s+more\s+card\s+types\s+among\s+cards\s+in\s+your\s+graveyard$/i.test(cleaned)) return true;
  if (/^activate\s+only\s+if\s+(?:this\s+(?:creature|mount)|it)\s+is\s+saddled$/i.test(cleaned)) return true;
  if (/^activate\s+only\s+if\s+[^.\n]*?'s\s+power\s+is\s+\d+\s+or\s+greater$/i.test(cleaned)) return true;
  if (/^activate\s+only\s+if\s+a\s+creature\s+died\s+this\s+turn$/i.test(cleaned)) return true;
  if (/^activate\s+only\s+if\s+you\s+attacked\s+this\s+turn$/i.test(cleaned)) return true;
  if (/^activate\s+only\s+if\s+you\s+control\s+an\s+attacking\s+modified\s+creature$/i.test(cleaned)) return true;
  if (/^activate\s+only\s+if\s+it\s+has\s+no\s+time\s+counters\s+on\s+it$/i.test(cleaned)) return true;
  if (/^activate\s+only\s+if\s+you\s+have\s+at\s+least\s+\d+\s+life\s+more\s+than\s+your\s+starting\s+life\s+total$/i.test(cleaned)) return true;
  const ctrlM = cleaned.match(/^activate\s+only\s+if\s+you\s+control\s+(?:a|an)\s+([a-z]+(?:\s+or\s+(?:a|an)\s+[a-z]+)*)$/i);
  if (ctrlM) {
    const NON_TYPE = new Set([
      'attacking', 'blocking', 'blocked', 'unblocked', 'tapped', 'untapped', 'modified', 'legendary',
      'enchanted', 'equipped', 'nonland', 'nontoken', 'other', 'another', 'face', 'white', 'blue',
      'black', 'red', 'green', 'colorless', 'multicolored', 'monocolored', 'basic', 'snow',
    ]);
    const parts = ctrlM[1].split(/\s+or\s+(?:a|an)\s+/i).map((s) => s.trim().toLowerCase());
    if (parts.length > 0 && parts.every((p) => p.length >= 2 && !NON_TYPE.has(p))) return true;
  }
  return false;
}

function isSupportedSpendRestrictionClause(cleaned: string): boolean {
  if (/^spend\s+this\s+mana\s+only\s+to\s+activate\s+abilities$/i.test(cleaned)) return true;
  const m = cleaned.match(/^spend\s+this\s+mana\s+only\s+to\s+cast\s+([^.\n]+)$/i);
  if (!m) return false;
  const spec = m[1].trim().toLowerCase();
  if (/^(?:instant\s+(?:and\/or|or)\s+sorcery\s+spells?|an?\s+instant\s+or\s+sorcery\s+spell)$/.test(spec)) return true;
  if (/^(?:noncreature|artifact|enchantment|creature|multicolored|legendary|colorless)\s+spells?$|^an?\s+(?:noncreature|artifact|enchantment|creature|multicolored|legendary|colorless)\s+spell$/.test(spec)) return true;
  if (/^aura\s+(?:and\/or|or)\s+equipment\s+spells?$/.test(spec)) return true;
  if (/^dragon\s+creature\s+spells?$/.test(spec)) return true;
  if (/^creature\s+spells?\s+with\s+mana\s+value\s+4\s+or\s+greater\s+or\s+creature\s+spells?\s+with\s+\{x\}\s+in\s+their\s+mana\s+costs?$/.test(spec)) return true;
  if (/^spells?\s+with\s+mana\s+value\s+5\s+or\s+greater\s+or\s+spells?\s+with\s+\{x\}\s+in\s+their\s+mana\s+costs?$/.test(spec)) return true;
  if (/^dwarf,\s*equipment,\s*and\s+saga\s+spells?$/.test(spec)) return true;
  if (/^an?\s+equipment\s+spell\s+or\s+activate\s+an\s+equip\s+ability$/.test(spec)) return true;
  if (/^artifact\s+spells?\s+or\s+activate\s+abilities\s+of\s+artifacts$/.test(spec)) return true;
  if (/^a\s+spell\s+from\s+anywhere\s+other\s+than\s+your\s+hand$/.test(spec)) return true;
  const tribeM = spec.match(/^(?:a|an)?\s*([a-z]+)\s+spells?$/);
  if (tribeM && tribeM[1] && KNOWN_CREATURE_SUBTYPES.has(tribeM[1])) return true;
  return false;
}

function isAbilityMetadataClause(clause: string): boolean {
  const cleaned = stripReminderText(clause).trim().replace(/\.$/, '');
  if (!cleaned) return true;
  if (isSupportedActivateOnlyClause(cleaned)) {
    return true;
  }
  if (/^do\s+this\s+only\s+once\s+each\s+turn$/i.test(cleaned)) {
    return true;
  }
  if (/^you\s+may\s+choose\s+the\s+same\s+mode\s+more\s+than\s+once$/i.test(cleaned)) {
    return true;
  }
  if (isSupportedSpendRestrictionClause(cleaned)) {
    return true;
  }
  if (/^it's\s+still\s+a\s+land$/i.test(cleaned)) {
    return true;
  }
  if (/^if\s+you\s+search\s+your\s+library\s+this\s+way,\s*shuffle$/i.test(cleaned)) {
    return true;
  }
  return false;
}

function stripTrailingActivationRestrictions(effectBody: string): string {
  return effectBody
    .replace(/\s*activate\s+only\s+(?:as\s+a\s+sorcery|once\s+each\s+turn|during\s+your\s+turn|on\s+your\s+turn|during\s+combat|during\s+your\s+upkeep)\.?$/gi, '')
    .trim();
}

function getEffectiveOracleText(card: CardData): string {
  const raw = (card.oracleText ?? '').trim();
  if (raw) return raw;
  if (card.cardFaces && card.cardFaces.length > 0) {
    return (card.cardFaces[0].oracleText ?? '').trim();
  }
  return '';
}

// ============================================================================
// Core Card-Level Parser & Coverage Classifier
// ============================================================================

interface InternalCardAnalysis {
  effects: CompiledCardEffect[];
  recognizedSentences: number;
  totalSentences: number;
  unrecognizedClauses: string[];
}

function analyzeCardExtended(card: CardData): InternalCardAnalysis {
  const rawOracle = getEffectiveOracleText(card);
  const strippedOracle = stripReminderText(rawOracle);

  const effects: CompiledCardEffect[] = [];
  const unrecognizedClauses: string[] = [];
  let recognizedSentences = 0;
  let totalSentences = 0;
  const effectIdxRef = { n: 0 };

  if (!strippedOracle) {
    // Vanilla creature or reminder-only basic land
    if (isLand(card) && card.producedMana && card.producedMana.length > 0) {
      effects.push({
        id: 'ext_land_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: card.producedMana, amount: 1 }],
        description: `{T}: Add ${card.producedMana.map((c) => `{${c}}`).join(' or ')}.`,
        tier: 'compiled',
      });
    }
    return { effects, recognizedSentences: 0, totalSentences: 0, unrecognizedClauses: [] };
  }

  const lines = strippedOracle
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Special replacement sorcery: Decode Transmissions (Void — instead draw 2 and each opponent loses 2 life)
  if (
    (isInstant(card) || isSorcery(card)) &&
    /void\s*—\s*if\s+a\s+nonland\s+permanent\s+left\s+the\s+battlefield\s+this\s+turn[\s\S]*instead\s+(?:you\s+)?draw\s+two\s+cards\s+and\s+each\s+opponent\s+loses\s+2\s+life/i.test(
      strippedOracle
    )
  ) {
    return {
      effects: [
        {
          id: `ext_spell_${++effectIdxRef.n}`,
          timing: 'spell_resolution',
          actions: [{ type: 'scripted_handler', scriptId: 'decode_transmissions_void' }],
          description: strippedOracle,
          tier: 'compiled',
        },
      ],
      recognizedSentences: lines.length,
      totalSentences: lines.length,
      unrecognizedClauses: [],
    };
  }

  const isGyReanimateAuraCard =
    card.typeLine.toLowerCase().includes('aura') &&
    /enchant\s+creature\s+card\s+in\s+(?:a|any)\s+graveyard/i.test(strippedOracle);

  const hasDfcSep = lines.includes('//');
  let currentFaceIndex: 0 | 1 | undefined = hasDfcSep ? 0 : undefined;
  const tagNewEffectsFace = (prevLen: number) => {
    if (currentFaceIndex === undefined) return;
    for (let ei = prevLen; ei < effects.length; ei++) {
      (effects[ei] as CompiledCardEffect & { faceIndex?: 0 | 1 }).faceIndex = currentFaceIndex;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const effectsLenBeforeLine = effects.length;

    // 0. MDFC / Split card face separator (`//`) — recognized delimiter, not an unrecognized clause!
    if (line === '//') {
      currentFaceIndex = 1;
      continue;
    }

    try {
    // 0a. Graveyard-reanimation Auras (Dance of the Dead / Necromancy)
    if (
      isGyReanimateAuraCard &&
      /^when\s+.+\s+enters[\s\S]*(?:put|return)\s+enchanted\s+creature\s+card\s+(?:onto|to)\s+the\s+battlefield/i.test(line)
    ) {
      const entersTapped = /\btapped\b/i.test(line);
      totalSentences++;
      recognizedSentences++;
      effects.push({
        id: `ext_trig:self_etb:${++effectIdxRef.n}`,
        timing: 'triggered',
        trigger: 'etb',
        actions: [{ type: 'scripted_handler', scriptId: entersTapped ? 'dance_of_the_dead_etb' : 'animate_dead_etb' }],
        description: line,
        tier: 'compiled',
      });
      continue;
    }
    if (
      isGyReanimateAuraCard &&
      /^enchanted\s+creature\s+gets\s+([+-]\d+)\/([+-]\d+)\s+and\s+doesn't\s+untap/i.test(line)
    ) {
      const m = line.match(/^enchanted\s+creature\s+gets\s+([+-]\d+)\/([+-]\d+)/i)!;
      totalSentences++;
      recognizedSentences++;
      effects.push({
        id: `ext_static:aura_pt:${++effectIdxRef.n}`,
        timing: 'static',
        actions: [
          {
            type: 'static_anthem',
            scope: 'equipped_or_enchanted',
            powerMod: parseInt(m[1], 10),
            toughnessMod: parseInt(m[2], 10),
          },
        ],
        description: line,
        tier: 'compiled',
      });
      continue;
    }

    // 0b. Saga chapter ability ("I — ...", "II — ...", "III — ...", "I, II — ...")
    const sagaMatch = line.match(/^((?:I|II|III|IV)(?:,\s*(?:I|II|III|IV))*)\s*—\s*(.+)$/);
    if (sagaMatch && card.typeLine.toLowerCase().includes('saga')) {
      const romanMap: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4 };
      const chapters = sagaMatch[1]
        .split(',')
        .map((r) => romanMap[r.trim()] ?? 1);
      const chapterBody = sagaMatch[2].trim();
      if (
        /^whenever\s+a\s+creature\s+you\s+control\s+enters\s+this\s+turn,\s*each\s+opponent\s+loses\s+1\s+life\s+and\s+you\s+gain\s+1\s+life\.?$/i.test(
          chapterBody
        )
      ) {
        totalSentences++;
        recognizedSentences++;
        effects.push({
          id: `saga_ch_${chapters.join('_')}_${++effectIdxRef.n}`,
          timing: 'triggered',
          actions: [{ type: 'scripted_handler', scriptId: 'thunder_of_unity_ch23' }],
          description: line,
          tier: 'compiled',
        });
        continue;
      }
      const bodyClauses = splitIntoClauses(chapterBody);
      const clauseTotal = Math.max(1, bodyClauses.length);
      totalSentences += clauseTotal;
      const actions: CompiledEffectAction[] = [];
      let matched = 0;
      for (const cl of bodyClauses) {
        if (isRecognizedBoilerplateLine(cl, card)) {
          matched++;
          continue;
        }
        const acts = parseClauseWithV4(cl, card);
        if (acts.length > 0 && !acts.some((a) => a.type === 'manual_fallback')) {
          actions.push(...acts);
          matched++;
        } else {
          unrecognizedClauses.push(cl);
        }
      }
      recognizedSentences += matched;
      if (actions.length > 0) {
        effects.push({
          id: `saga_ch_${chapters.join('_')}_${++effectIdxRef.n}`,
          timing: 'triggered',
          actions,
          description: line,
          tier: matched === clauseTotal ? 'compiled' : 'partial',
        });
      }
      continue;
    }

    // 1. Modal spell / modal ability block ("Choose one —\n• ...\n• ...")
    const modalParsed = parseModalBlock(lines, i, card);
    if (modalParsed) {
      const { spec, nextIndex } = modalParsed;
      // Check if modal header itself has a trigger or activation prefix
      let timing: CompiledCardEffect['timing'] = 'spell_resolution';
      let trigger: TriggerCondition | undefined;
      let activationCost: CompiledCardEffect['activationCost'];
      let prefixRecognized = true;

      const normalizedModalHeader =
        card.name.includes(',')
          ? spec.header.replace(new RegExp(escapeRegExp(card.name), 'gi'), '~')
          : spec.header;
      const modalLeadMatch = normalizedModalHeader.match(/^(.+?),\s*choose\s+/i);
      const modalActColon = findTopLevelColon(normalizedModalHeader);
      if (/^choose\s+/i.test(normalizedModalHeader)) {
        // Pure modal spell header ("Choose one —", "Choose two —", etc.)
        prefixRecognized = true;
      } else if (modalActColon > 0 && !/^(?:when|whenever|at\s+the\s+beginning)/i.test(normalizedModalHeader)) {
        const parsedCost = parseFullActivationCost(normalizedModalHeader.slice(0, modalActColon), card);
        if (parsedCost && parsedCost.unrecognizedParts.length === 0) {
          const isOffBf = Boolean(parsedCost.discardSelf || parsedCost.exileFromGraveyard?.self);
          timing = isOffBf ? 'static' : 'activated';
          activationCost = isOffBf ? undefined : toBaseActivationCost(parsedCost);
        } else {
          prefixRecognized = false;
        }
      } else if (modalLeadMatch && /^(?:[A-Za-z0-9'\s]{2,28}\s+—\s+)?(?:when|whenever|at\s+the\s+beginning)/i.test(modalLeadMatch[1])) {
        const trig = parseTriggerHeader(modalLeadMatch[1], card) ?? parseV4TriggerHeader(modalLeadMatch[1], card);
        if (trig) {
          timing = 'triggered';
          trigger = trig.baseTrigger;
        } else {
          prefixRecognized = false;
        }
      } else {
        // Any other prefix before "choose ..." (e.g. "If you control a Commander, choose one —") is conditional/unrecognized!
        prefixRecognized = false;
      }

      const serializeModalAction = (a: CompiledEffectAction): string => {
        if (a.type === 'scripted_handler') return a.scriptId;
        if (a.type === 'create_token') {
          const kwSuffix = a.keywords && a.keywords.length > 0 ? `:${a.keywords.join('+')}` : '';
          return `v4:tokens:${slugify(a.name)}:${a.power}/${a.toughness}:${a.colors.join('') || 'C'}:${a.count}${kwSuffix}`;
        }
        if (a.type === 'draw') return `draw:${a.target}:${a.amount}`;
        if (a.type === 'gain_life') return `gain_life:${a.target}:${a.amount}`;
        if (a.type === 'lose_life') return `lose_life:${a.target}:${a.amount}`;
        if (a.type === 'deal_damage') return `deal_damage:${a.target}:${a.amount}`;
        if (a.type === 'scry') return `v4:scry:${a.amount}`;
        if (a.type === 'surveil') return `v4:surveil:${a.amount}`;
        if (a.type === 'mill') return `mill:${a.target}:${a.amount}`;
        if (a.type === 'discard') return `discard:${a.target}:${a.amount}`;
        if (a.type === 'add_counters') return `add_counters:${a.target}:${a.counterType}:${a.amount}`;
        if (a.type === 'pump_until_eot') {
          const p = a.power >= 0 ? `+${a.power}` : `${a.power}`;
          const t = a.toughness >= 0 ? `+${a.toughness}` : `${a.toughness}`;
          const kws = a.keywords && a.keywords.length > 0 ? a.keywords.join('+') : 'none';
          return `v4:grant_eot:${a.target}:${kws}:${p}/${t}`;
        }
        if (a.type === 'destroy') return `destroy:${a.target}`;
        if (a.type === 'exile') return `exile:${a.target}`;
        if (a.type === 'bounce') return `bounce:${a.target}`;
        if (a.type === 'tap_or_untap') return `${a.mode}:${a.target}`;
        return a.type;
      };

      const modeSummaries: string[] = [];
      for (const mode of spec.modes) {
        totalSentences++;
        if (prefixRecognized && mode.recognized) {
          recognizedSentences++;
          modeSummaries.push(mode.actions.map(serializeActionForEmbeddedExpr).join('+'));
        } else {
          unrecognizedClauses.push(mode.text);
          modeSummaries.push('manual');
        }
      }

      if (prefixRecognized && spec.modes.some((m) => m.recognized)) {
        const allRecognized = spec.modes.every((m) => m.recognized);
        effects.push({
          id: `ext_modal:choose_${spec.minChoices}_to_${spec.maxChoices}:${++effectIdxRef.n}`,
          timing,
          trigger,
          activationCost,
          actions: [
            {
              type: 'scripted_handler',
              scriptId: `modal:min=${spec.minChoices}:max=${spec.maxChoices}:modes=${modeSummaries.join('|')}`,
            },
          ],
          description: `${spec.header}\n${spec.modes.map((m) => `• ${m.text}`).join('\n')}`,
          tier: allRecognized ? 'compiled' : 'partial',
        });
      }

      i = nextIndex - 1;
      continue;
    }

    // 2. Planeswalker loyalty ability ("+1: ...", "0: ...", "-2: ...", "-X: ...")
    const loyaltyParsed = parsePlaneswalkerLoyaltyLine(line);
    if (loyaltyParsed) {
      const bodyWithoutRestrictions = stripTrailingActivationRestrictions(loyaltyParsed.body);
      const clauses = splitIntoClauses(bodyWithoutRestrictions);
      const allActions: CompiledEffectAction[] = [];
      let lineRecognizedCount = 0;
      const lineTotal = Math.max(1, clauses.length);
      totalSentences += lineTotal;

      for (const cl of clauses) {
        if (isRecognizedBoilerplateLine(cl, card) || isAbilityMetadataClause(cl)) {
          lineRecognizedCount++;
          continue;
        }
        const acts = parseClauseWithV4(cl, card);
        if (acts.length > 0 && !acts.some((a) => a.type === 'manual_fallback')) {
          allActions.push(...acts);
          lineRecognizedCount++;
        } else {
          unrecognizedClauses.push(`${loyaltyParsed.rawDelta}: ${cl}`);
        }
      }

      recognizedSentences += lineRecognizedCount;
      if (allActions.length > 0) {
        effects.push({
          id: `ext_loyalty:${loyaltyParsed.rawDelta}:${++effectIdxRef.n}`,
          timing: 'activated',
          actions: allActions,
          description: line,
          tier: lineRecognizedCount === lineTotal ? 'compiled' : 'partial',
        });
      }
      continue;
    }

    // 3. Keyword ability line (Flying, Prowess, Exalted, Extort, Cycling, Kicker, Overload, Evoke, Flashback, Cascade, Storm, Equip + Compiler v4 150+ keywords)
    const kwLine = parseKeywordAbilityLine(line);
    if (kwLine.recognized) {
      totalSentences++;
      recognizedSentences++;
      for (const eff of kwLine.effects) {
        effects.push({ ...eff, id: `${eff.id}:${++effectIdxRef.n}` });
      }
      continue;
    }
    const v4KwLine = parseV4KeywordLine(line, card);
    if (v4KwLine.recognized) {
      totalSentences++;
      recognizedSentences++;
      for (const eff of v4KwLine.effects) {
        effects.push({ ...eff, id: `${eff.id}:${++effectIdxRef.n}` });
      }
      continue;
    }

    // 4. Standard boilerplate line ("~ enters tapped", "Enchant creature", "This spell can't be countered", "They can't be regenerated")
    if (isRecognizedBoilerplateLine(line, card)) {
      totalSentences++;
      recognizedSentences++;
      continue;
    }

    // 5. Static ability line (anthems, tribal lords, extra land drops, control magic, enters with counters, no max hand size + Compiler v4 statics)
    const staticEff =
      parseStaticAbilityLine(line, card, effectIdxRef) ??
      parseV4StaticLine(line, card, effectIdxRef);
    if (staticEff) {
      totalSentences++;
      recognizedSentences++;
      effects.push(staticEff);
      continue;
    }

    // 6. Triggered ability ("When ...", "Whenever ...", "At the beginning of ...", with optional ability word)
    // Safely preserve legendary card names containing commas (e.g., "Aurelia, the Warleader") while splitting header & body!
    const normalizedForTriggerSplit =
      card.name.includes(',')
        ? line.replace(new RegExp(escapeRegExp(card.name), 'gi'), '~')
        : line;
    const triggerLineMatch = normalizedForTriggerSplit.match(
      /^((?:[A-Za-z0-9'\s-]{2,28}\s+—\s+)?(?:when|whenever|at\s+the\s+beginning\s+of)\s+[^,]+),\s*(.+)$/i
    );
    if (triggerLineMatch) {
      const headerSpec =
        parseTriggerHeader(triggerLineMatch[1], card) ??
        parseV4TriggerHeader(triggerLineMatch[1], card);
      const bodyText = triggerLineMatch[2].trim();
      const bodyClauses = splitIntoClauses(bodyText);
      const clauseTotal = Math.max(1, bodyClauses.length);

      let actions: CompiledEffectAction[] = [];
      let matchedBodyClauses = 0;
      const localUnrecognized: string[] = [];

      if (headerSpec) {
        for (const cl of bodyClauses) {
          if (isRecognizedBoilerplateLine(cl, card) || isAbilityMetadataClause(cl)) {
            matchedBodyClauses++;
            continue;
          }
          const acts = parseClauseWithV4(cl, card);
          if (acts.length > 0 && !acts.some((a) => a.type === 'manual_fallback')) {
            actions.push(...acts);
            matchedBodyClauses++;
          } else {
            localUnrecognized.push(cl);
          }
        }
        // Fallback for paired whole-body clauses (e.g. "you may X. If you do, Y.")
        if (matchedBodyClauses < clauseTotal) {
          const wholeBodyActs = parseV4EffectClause(bodyText, card);
          if (wholeBodyActs.length > 0 && !wholeBodyActs.some((a) => a.type === 'manual_fallback')) {
            actions = wholeBodyActs;
            matchedBodyClauses = clauseTotal;
            localUnrecognized.length = 0;
          }
        }
      }

      // If standard trigger split couldn't fully parse (e.g. intervening-if or reflexive "When you do"), try parseV4FullLine!
      if (!headerSpec || matchedBodyClauses < clauseTotal) {
        const v4FullTrig = parseV4FullLine(line, card, effectIdxRef);
        if (v4FullTrig?.recognized) {
          totalSentences++;
          recognizedSentences++;
          effects.push(...v4FullTrig.effects);
          continue;
        }
      }

      totalSentences += clauseTotal;
      if (!headerSpec) {
        unrecognizedClauses.push(line);
        continue;
      }

      // Honest Coverage Rule: Any compiled trigger whose lifecycle event is genuinely unimplemented
      // (no baseTrigger and not one of the emitted phase triggers) MUST NOT classify as 'compiled'!
      const isImplementedTrigger = Boolean(
        headerSpec.baseTrigger ||
          headerSpec.kind === 'v4_your_first_main' ||
          headerSpec.kind === 'v4_your_postcombat_main'
      );
      if (!isImplementedTrigger) {
        unrecognizedClauses.push(line);
        if (actions.length > 0) {
          effects.push({
            id: `ext_trig:${headerSpec.kind}:${++effectIdxRef.n}`,
            timing: 'triggered',
            trigger: headerSpec.baseTrigger,
            actions,
            description: line,
            tier: 'partial',
          });
        }
        continue;
      }

      recognizedSentences += matchedBodyClauses;
      unrecognizedClauses.push(...localUnrecognized);
      if (actions.length > 0) {
        effects.push({
          id: `ext_trig:${headerSpec.kind}:${++effectIdxRef.n}`,
          timing: 'triggered',
          trigger: headerSpec.baseTrigger,
          actions,
          description: line,
          tier: matchedBodyClauses === clauseTotal ? 'compiled' : 'partial',
        });
      }
      continue;
    }

    // 7. Activated ability ("Cost: Effect") — colon outside quotes!
    const colonIdx = findTopLevelColon(line);
    if (colonIdx > 0 && !/^(?:when|whenever|at\s+the\s+beginning)/i.test(line)) {
      const costPart = line.slice(0, colonIdx).trim();
      const effectPart = stripTrailingActivationRestrictions(line.slice(colonIdx + 1).trim());
      const parsedCost = parseFullActivationCost(costPart, card);

      if (parsedCost) {
        const bodyClauses = splitIntoClauses(effectPart);
        const clauseTotal = Math.max(1, bodyClauses.length);

        let actions: CompiledEffectAction[] = [];
        let matchedBodyClauses = 0;
        const localUnrecognized: string[] = [];
        for (const cl of bodyClauses) {
          if (isRecognizedBoilerplateLine(cl, card) || isAbilityMetadataClause(cl)) {
            matchedBodyClauses++;
            continue;
          }
          const acts = parseClauseWithV4(cl, card);
          if (acts.length > 0 && !acts.some((a) => a.type === 'manual_fallback')) {
            actions.push(...acts);
            matchedBodyClauses++;
          } else {
            localUnrecognized.push(cl);
          }
        }

        const costFullyParsed = parsedCost.unrecognizedParts.length === 0;
        if (!costFullyParsed || matchedBodyClauses < clauseTotal) {
          const v4FullAct = parseV4FullLine(line, card, effectIdxRef);
          if (v4FullAct?.recognized) {
            totalSentences++;
            recognizedSentences++;
            effects.push(...v4FullAct.effects);
            continue;
          }
        }

        totalSentences += clauseTotal;
        if (costFullyParsed) {
          recognizedSentences += matchedBodyClauses;
          unrecognizedClauses.push(...localUnrecognized);
        } else {
          unrecognizedClauses.push(`cost:${costPart}`, ...localUnrecognized);
        }

        if (actions.length > 0 && costFullyParsed) {
          const selfPattern = getCardNameRegexPattern(card);
          const returnsOrExilesSelfFromOffBattlefield = new RegExp(
            `\\b(?:return|exile|put|cast|play)\\s+${selfPattern}\\s+from\\s+(?:your|a|an\\s+opponent's)\\s+(?:graveyard|hand|exile)\\b`,
            'i'
          ).test(effectPart);
          const isOffBattlefieldAbility = Boolean(
            parsedCost.discardSelf ||
              parsedCost.exileFromGraveyard?.self ||
              returnsOrExilesSelfFromOffBattlefield
          );
          const baseCost = isOffBattlefieldAbility ? undefined : toBaseActivationCost(parsedCost);
          const extTag = encodeExtendedCostTag(parsedCost);
          const isManaAbility =
            !isOffBattlefieldAbility &&
            actions.length >= 1 &&
            actions.every((a) => a.type === 'add_mana') &&
            !parsedCost.sacrificeSelf &&
            !parsedCost.sacrificeOther &&
            !parsedCost.removeCounter &&
            !parsedCost.tapUntapped &&
            parsedCost.discard === undefined &&
            !parsedCost.discardSelf &&
            !parsedCost.discardHand &&
            !parsedCost.exileFromGraveyard &&
            !parsedCost.payEnergy &&
            !parsedCost.returnToHand &&
            !parsedCost.lifeIsX &&
            !parsedCost.untap &&
            !costPart.toLowerCase().includes('target');

          effects.push({
            id: extTag ? `ext_act:${extTag}:${++effectIdxRef.n}` : `ext_act:${++effectIdxRef.n}`,
            timing: isOffBattlefieldAbility ? 'static' : isManaAbility ? 'mana_ability' : 'activated',
            activationCost: baseCost,
            actions,
            description: line,
            tier: matchedBodyClauses === clauseTotal ? 'compiled' : 'partial',
          });
        }
        continue;
      }

      // If standard activation cost parser couldn't parse (e.g. "Channel — ...", "Bloodrush — ...", "{T}, Mill a card: ..."), try parseV4FullLine!
      const v4FullActFallback = parseV4FullLine(line, card, effectIdxRef);
      if (v4FullActFallback?.recognized) {
        totalSentences++;
        recognizedSentences++;
        effects.push(...v4FullActFallback.effects);
        continue;
      }
    }

    // 8. Spell resolution lines (Instant / Sorcery)
    if (isInstant(card) || isSorcery(card)) {
      const clauses = splitIntoClauses(line);
      const clauseTotal = Math.max(1, clauses.length);

      let actions: CompiledEffectAction[] = [];
      let matched = 0;
      const localUnrecognized: string[] = [];
      for (const cl of clauses) {
        if (isRecognizedBoilerplateLine(cl, card) || isAbilityMetadataClause(cl)) {
          matched++;
          continue;
        }
        const acts = parseClauseWithV4(cl, card);
        if (acts.length > 0 && !acts.some((a) => a.type === 'manual_fallback')) {
          actions.push(...acts);
          matched++;
        } else {
          localUnrecognized.push(cl);
        }
      }

      if (matched < clauseTotal) {
        const v4WholeSpell = parseV4FullLine(line, card, effectIdxRef);
        if (v4WholeSpell?.recognized) {
          totalSentences++;
          recognizedSentences++;
          effects.push(...v4WholeSpell.effects);
          continue;
        }
        const wholeClauseActs = parseV4EffectClause(line, card);
        if (wholeClauseActs.length > 0 && !wholeClauseActs.some((a) => a.type === 'manual_fallback')) {
          actions = wholeClauseActs;
          matched = clauseTotal;
          localUnrecognized.length = 0;
        }
      }

      totalSentences += clauseTotal;
      recognizedSentences += matched;
      unrecognizedClauses.push(...localUnrecognized);
      if (actions.length > 0) {
        effects.push({
          id: `ext_spell_${++effectIdxRef.n}`,
          timing: 'spell_resolution',
          actions,
          description: line,
          tier: matched === clauseTotal ? 'compiled' : 'partial',
        });
      }
      continue;
    }

    // 9. Compiler v4 full-line permanent fallback (Eminence, Level up, multi-sentence permanent abilities)
    const v4FullLine = parseV4FullLine(line, card, effectIdxRef);
    if (v4FullLine?.recognized) {
      totalSentences++;
      recognizedSentences++;
      effects.push(...v4FullLine.effects);
      continue;
    }

    // 10. Any remaining permanent line (replacement effect, prohibition, exotic static rule)
    totalSentences++;
    unrecognizedClauses.push(line);
    } finally {
      tagNewEffectsFace(effectsLenBeforeLine);
    }
  }

  return { effects, recognizedSentences, totalSentences, unrecognizedClauses };
}

/**
 * Compile extended Oracle patterns for an entire `CardData` (multi-sentence spells,
 * extended trigger families, full activated ability costs, token variants,
 * keyword actions & mechanics, modal spells, planeswalker loyalty lines, and dynamic scaling).
 */
export function parseExtendedCardEffects(card: CardData): CompiledCardEffect[] {
  return analyzeCardExtended(card).effects;
}

function buildCoverageFromAnalysis(
  card: CardData,
  effects: CompiledCardEffect[],
  analysis: InternalCardAnalysis
): {
  tier: AutomationTier;
  recognizedSentences: number;
  totalSentences: number;
  unrecognizedClauses: string[];
} {
  // Hand-scripted Commander staples are always 'scripted'
  if (effects.length > 0 && effects.every((e) => e.tier === 'scripted')) {
    return {
      tier: 'scripted',
      recognizedSentences: analysis.totalSentences,
      totalSentences: analysis.totalSentences,
      unrecognizedClauses: [],
    };
  }

  const hasManualFallback = effects.some((e) => e.actions.some((a) => a.type === 'manual_fallback'));
  const hasUnimplementedTrigger = effects.some(
    (e) =>
      e.timing === 'triggered' &&
      !e.trigger &&
      !e.id.startsWith('saga_ch_') &&
      !e.id.includes('v4_your_first_main') &&
      !e.id.includes('v4_your_postcombat_main')
  );
  const hasRealEffects = effects.some((e) => e.actions.some((a) => a.type !== 'manual_fallback'));

  let tier: AutomationTier;
  if (analysis.unrecognizedClauses.length === 0 && !hasManualFallback && !hasUnimplementedTrigger) {
    tier = 'compiled';
  } else if (analysis.recognizedSentences > 0) {
    tier = 'partial';
  } else if (
    !isInstant(card) &&
    !isSorcery(card) &&
    (isCreature(card) || isLand(card) || isEquipment(card) || isPlaneswalker(card) || hasRealEffects)
  ) {
    tier = 'partial';
  } else {
    tier = 'manual';
  }

  return {
    tier,
    recognizedSentences: analysis.recognizedSentences,
    totalSentences: analysis.totalSentences,
    unrecognizedClauses: analysis.unrecognizedClauses,
  };
}

/**
 * Single-pass extended compilation + coverage classification (eliminates duplicate `analyzeCardExtended` work!).
 */
export function compileExtendedCardWithCoverage(card: CardData): {
  effects: CompiledCardEffect[];
  report: {
    tier: AutomationTier;
    recognizedSentences: number;
    totalSentences: number;
    unrecognizedClauses: string[];
  };
} {
  const analysis = analyzeCardExtended(card);
  return {
    effects: analysis.effects,
    report: buildCoverageFromAnalysis(card, analysis.effects, analysis),
  };
}

/**
 * Compute an honest, deterministic coverage report (`tier`, `recognizedSentences`,
 * `totalSentences`, `unrecognizedClauses`) for `card` given its compiled `effects`.
 */
export function classifyCardCoverage(
  card: CardData,
  effects: CompiledCardEffect[]
): {
  tier: AutomationTier;
  recognizedSentences: number;
  totalSentences: number;
  unrecognizedClauses: string[];
} {
  const analysis = analyzeCardExtended(card);
  return buildCoverageFromAnalysis(card, effects, analysis);
}
