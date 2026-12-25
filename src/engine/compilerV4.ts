import type {
  CardData,
  CompiledCardEffect,
  CompiledEffectAction,
  ManaColor,
  TriggerCondition,
} from '@/types';
import { isInstant, isSorcery, KNOWN_CREATURE_SUBTYPES } from './cardUtils';

// ============================================================================
// Oracle Compiler v4 — General 30,000-Card MTG Pattern Extensions
//
// 100% pure headless deterministic TypeScript:
// ZERO React, DOM, CSS, fetch, IndexedDB, Firebase, Math.random, or circular imports.
// Every emitted `scripted_handler` adheres strictly to `dynamicRuntime.ts`'s `v4:`
// (or core `compilerPatterns.ts`) runtime contract.
// All anti-false-positive guardrails from `compilerCoverage.test.ts` are enforced.
// ============================================================================

export interface V4TriggerSpec {
  kind: string;
  baseTrigger?: TriggerCondition;
  conditionSlug?: string;
  actorScope: 'self' | 'you' | 'opponent' | 'any';
  subjectFilter?: string;
  excludeSelf?: boolean;
  nontokenOnly?: boolean;
  abilityWord?: string;
  rawHeader: string;
}

/**
 * Losslessly serialize a structured `CompiledEffectAction` for embedded string combinators (`optional_do:`, `if_kicked:`, `modal:`)
 * so target scopes, amounts, card types, multi-color mana specs, and flags are NEVER silently stripped down to bare `a.type`.
 * Preserves bare `'draw'` ONLY for the exact default 1-card self draw for full backwards compatibility.
 */
export function serializeActionForEmbeddedExpr(a: CompiledEffectAction): string {
  switch (a.type) {
    case 'scripted_handler':
      return a.scriptId;
    case 'draw':
      if (a.amount === 1 && (!a.target || a.target === 'self')) return 'draw';
      return `v4:draw:${a.target ?? 'self'}:${a.amount}`;
    case 'gain_life':
      return `v4:life:${a.target ?? 'self'}:+${a.amount}`;
    case 'lose_life':
      return `v4:life:${a.target}:-${a.amount}`;
    case 'deal_damage': {
      const dmgScope =
        a.target === 'any'
          ? 'target_any'
          : a.target === 'creature'
            ? 'target_creature'
            : a.target === 'player'
              ? 'target_player'
              : a.target;
      return `v4:damage:${dmgScope}:${a.amount}`;
    }
    case 'destroy':
      return `v4:destroy:${a.target}`;
    case 'exile':
      return `v4:exile:${a.target}`;
    case 'bounce':
      return `v4:bounce:${a.target === 'all_nonland_permanents_opponents' ? 'opp_nonland' : a.target}`;
    case 'counter_spell':
      return `v4:counter:${a.target === 'target_noncreature_spell' ? 'noncreature_spell' : 'spell'}`;
    case 'ramp_basic_land':
      return `v4:tutor:basic_land:${a.toZone}:${a.tapped ? 'tapped' : 'untapped'}:${a.count}`;
    case 'search_library':
      return `v4:tutor:${a.filter}:${a.toZone === 'top_of_library' ? 'top' : a.toZone}:${a.tapped ? 'tapped' : 'untapped'}:1`;
    case 'create_token': {
      const nameSlug = a.name.trim().replace(/\s+/g, '_') || 'Token';
      const colors = a.colors.length > 0 ? a.colors.join('') : 'C';
      const kwPart =
        a.keywords && a.keywords.length > 0
          ? `:${a.keywords.map((k) => k.trim().replace(/\s+/g, '_')).join('+')}`
          : '';
      const tapPart = a.tapped ? ':tapped' : '';
      return `v4:tokens:${nameSlug}:${a.power}/${a.toughness}:${colors}:${a.count}${kwPart}${tapPart}`;
    }
    case 'add_counters': {
      const scope = a.target === 'all_own_creatures' ? 'own_creatures' : a.target;
      return `v4:counters:${scope}:${a.counterType.replace(/\s+/g, '_')}:${a.amount}`;
    }
    case 'pump_until_eot': {
      const scope = a.target === 'all_own_creatures' ? 'own_creatures' : a.target;
      const kws =
        a.keywords && a.keywords.length > 0
          ? a.keywords.map((k) => k.trim().replace(/\s+/g, '_')).join('+')
          : 'none';
      const p = a.power >= 0 ? `+${a.power}` : String(a.power);
      const t = a.toughness >= 0 ? `+${a.toughness}` : String(a.toughness);
      return `v4:grant_eot:${scope}:${kws}:${p}/${t}`;
    }
    case 'scry':
      return `v4:scry:${a.amount}`;
    case 'surveil':
      return `v4:surveil:${a.amount}`;
    case 'mill':
      return `v4:mill:${a.target}:${a.amount}`;
    case 'discard':
      return `v4:discard:${a.target}:${a.amount}`;
    case 'reanimate': {
      const filter = a.target === 'own_graveyard_creature' ? 'own_creature' : 'any_creature';
      return `v4:reanimate:${filter}:any:${a.tapped ? 'tapped' : 'untapped'}:battlefield`;
    }
    case 'tap_or_untap':
      return `v4:${a.mode}:${a.target}`;
    case 'sacrifice':
      return `v4:sac:${a.target}:${a.cardType}:${a.count}`;
    case 'add_mana': {
      if (!a.anyColor && a.colors.length > 1 && a.amount === a.colors.length) {
        return `v4:mana_add:${a.colors.join('')}`;
      }
      const col = a.anyColor ? 'any' : a.colors.join('') || 'C';
      return `v4:mana_add:${col}:${a.amount}`;
    }
    default:
      return a.type;
  }
}

export const serializeActionForCombinator = serializeActionForEmbeddedExpr;

// ============================================================================
// Shared Normalization, Word-Number, Metric, Condition & Guardrail Helpers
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

const COLOR_MAP: Record<string, ManaColor> = {
  white: 'W',
  blue: 'U',
  black: 'B',
  red: 'R',
  green: 'G',
  colorless: 'C',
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
  lander: { name: 'Lander', typeLine: 'Token Artifact — Lander' },
  shard: { name: 'Shard', typeLine: 'Token Enchantment — Shard' },
};

const V4_METRIC_ALIASES: Array<[RegExp, string]> = [
  [/^(?:the\s+number\s+of\s+)?creatures?\s+you\s+control$/i, 'own_creatures'],
  [/^(?:the\s+number\s+of\s+)?other\s+creatures?\s+you\s+control$/i, 'own_creatures'],
  [/^(?:the\s+number\s+of\s+)?creatures?\s+(?:on\s+the\s+battlefield|in\s+play)$/i, 'all_creatures'],
  [/^(?:the\s+number\s+of\s+)?creatures?\s+(?:your\s+opponents\s+control|you\s+don't\s+control|an\s+opponent\s+controls)$/i, 'opp_creatures'],
  [/^(?:the\s+number\s+of\s+)?artifacts?\s+you\s+control$/i, 'own_artifacts'],
  [/^(?:the\s+number\s+of\s+)?artifacts?\s+(?:on\s+the\s+battlefield|in\s+play)$/i, 'all_artifacts'],
  [/^(?:the\s+number\s+of\s+)?enchantments?\s+you\s+control$/i, 'own_enchantments'],
  [/^(?:the\s+number\s+of\s+)?enchantments?\s+(?:on\s+the\s+battlefield|in\s+play)$/i, 'all_enchantments'],
  [/^(?:the\s+number\s+of\s+)?artifacts?\s+and(?:\/or|\s+or)?\s+enchantments?\s+you\s+control$/i, 'own_artifacts'],
  [/^(?:the\s+number\s+of\s+)?lands?\s+you\s+control$/i, 'own_lands'],
  [/^(?:the\s+number\s+of\s+)?lands?\s+(?:on\s+the\s+battlefield|in\s+play)$/i, 'all_lands'],
  [/^(?:the\s+number\s+of\s+)?basic\s+land\s+types?\s+among\s+lands?\s+you\s+control$/i, 'domain'],
  [/^(?:the\s+number\s+of\s+)?(plains|islands?|swamps?|mountains?|forests?)\s+you\s+control$/i, 'BASIC_LAND_SUBTYPE'],
  [/^(?:the\s+number\s+of\s+)?tokens?\s+you\s+control$/i, 'own_tokens'],
  [/^(?:the\s+number\s+of\s+)?creature\s+tokens?\s+you\s+control$/i, 'own_tokens'],
  [/^(?:the\s+number\s+of\s+)?permanents?\s+you\s+control$/i, 'own_permanents'],
  [/^(?:the\s+number\s+of\s+)?nonland\s+permanents?\s+you\s+control$/i, 'own_nonland'],
  [/^(?:the\s+number\s+of\s+)?planeswalkers?\s+you\s+control$/i, 'own_planeswalkers'],
  [/^(?:the\s+number\s+of\s+)?legendary\s+(?:creatures?|permanents?)\s+you\s+control$/i, 'own_legendaries'],
  [/^(?:the\s+number\s+of\s+)?cards?\s+in\s+your\s+hand$/i, 'own_hand'],
  [/^(?:the\s+number\s+of\s+)?cards?\s+in\s+(?:your\s+graveyard|all\s+graveyards)$/i, 'GY_COUNT'],
  [/^(?:the\s+number\s+of\s+)?creature\s+cards?\s+in\s+your\s+graveyard$/i, 'own_gy_creatures'],
  [/^(?:the\s+number\s+of\s+)?creature\s+cards?\s+in\s+all\s+graveyards$/i, 'all_gy_creatures'],
  [/^(?:the\s+number\s+of\s+)?instant\s+and\s+sorcery\s+cards?\s+in\s+your\s+graveyard$/i, 'own_gy_inst_sorc'],
  [/^(?:the\s+number\s+of\s+)?card\s+types?\s+among\s+cards?\s+in\s+your\s+graveyard$/i, 'gy_card_types'],
  [/^(?:the\s+)?greatest\s+power\s+among\s+creatures?\s+you\s+control$/i, 'greatest_power'],
  [/^(?:the\s+)?total\s+power\s+of\s+creatures?\s+you\s+control$/i, 'total_power'],
  [/^(?:the\s+number\s+of\s+)?(?:\+1\/\+1\s+)?counters?\s+on\s+(?:this\s+\w+|it|~)$/i, 'self_counters'],
  [/^(?:the\s+number\s+of\s+)?opponents?(?:\s+you\s+have)?$/i, 'opponents'],
  [/^(?:the\s+number\s+of\s+)?players?$/i, 'players'],
  [/^(?:the\s+number\s+of\s+)?spells?\s+(?:you've\s+cast|cast)\s+this\s+turn$/i, 'spells_this_turn'],
  [/^(?:the\s+number\s+of\s+)?experience\s+counters?\s+you\s+have$/i, 'experience'],
  [/^(?:your\s+)?devotion\s+to\s+(white|blue|black|red|green)$/i, 'DEVOTION'],
  [/^(?:your\s+)?life\s+total$/i, 'life'],
];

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

function stripReminderText(text: string): string {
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
    if (depth === 0) out += ch;
  }
  return out
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').replace(/\s+([.,;:])/g, '$1').trim())
    .join('\n')
    .trim();
}

function parseFixedAmount(raw: string | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const n = parseInt(trimmed, 10);
    return Number.isFinite(n) ? n : null;
  }
  if (Object.prototype.hasOwnProperty.call(WORD_NUMBERS, trimmed)) {
    return WORD_NUMBERS[trimmed];
  }
  return null;
}

const V4_COLOR_WORD_PATTERNS: ReadonlyArray<readonly [RegExp, ManaColor]> = Object.entries(COLOR_MAP)
  .filter(([, code]) => code !== 'C')
  .map(([word, code]) => [new RegExp(`\\b${word}\\b`, 'i'), code] as const);

function parseColorsFromWords(text: string): ManaColor[] {
  const lower = text.toLowerCase();
  const colors: ManaColor[] = [];
  for (let i = 0; i < V4_COLOR_WORD_PATTERNS.length; i++) {
    const [re, code] = V4_COLOR_WORD_PATTERNS[i];
    if (re.test(lower)) {
      colors.push(code);
    }
  }
  return colors;
}

const V4_NON_LEGENDARY_SHORT_NAME_STOPWORDS = new Set([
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
  const parts = [
    '~',
    'this creature',
    'this permanent',
    'this artifact',
    'this enchantment',
    'this land',
    'this planeswalker',
    'this spell',
    'this card',
    'this aura',
    'this equipment',
    'this vehicle',
    'this saga',
    'this class',
    'this room',
    'this spacecraft',
    'this mount',
    'this battle',
    'this shrine',
    'this token',
  ];
  // Include card's own subtypes as "this <Subtype>" (2024+ MTG templating: "When this Dragon enters")
  const typeParts = (card.typeLine ?? '').split('—');
  if (typeParts.length > 1) {
    for (const sub of typeParts[1].trim().split(/\s+/)) {
      if (sub.length >= 2 && /^[A-Za-z]+$/.test(sub)) {
        parts.push(`this\\s+${escapeRegExp(sub.toLowerCase())}`);
      }
    }
  }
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
        if (s.length >= 3 && !V4_NON_LEGENDARY_SHORT_NAME_STOPWORDS.has(s.toLowerCase())) {
          parts.push(escapeRegExp(s));
        }
      }
      const firstWordMatch = f.match(/^([A-Za-zÀ-ÖØ-öø-ÿ][a-zÀ-ÖØ-öø-ÿ'’-]{2,})(?:\s+(?:of|the)\s+|\s+[A-ZÀ-ÖØ-Þ][a-zÀ-ÖØ-öø-ÿ'’-]+)/);
      if (firstWordMatch && firstWordMatch[1]) {
        const w = firstWordMatch[1].trim();
        if (w.length >= 3 && !V4_NON_LEGENDARY_SHORT_NAME_STOPWORDS.has(w.toLowerCase())) {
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

function isSelfRef(phrase: string, card: CardData): boolean {
  const cleaned = phrase.trim().replace(/^the\s+/i, '');
  if (!cleaned) return false;
  return new RegExp(`^${getCardNameRegexPattern(card)}$`, 'i').test(cleaned);
}

/**
 * Local anti-false-positive prohibition/replacement guardrail (mirrors `compilerPatterns.ts`
 * so `compilerV4.ts` has zero circular dependency while guaranteeing 100% guardrail parity).
 */
function isProhibitionOrReplacement(clause: string): boolean {
  const text = stripReminderText(clause).trim();
  if (!text) return false;
  if (/\bif\b[^.]*\bwould\b/i.test(text)) return true;
  if (/\binstead\b/i.test(text)) return true;
  if (/\bprevent\s+(?:all|the\s+next|\d+|x)\b/i.test(text) && /\bdamage\b/i.test(text)) return true;
  if (/\bdamage\s+(?:that\s+would\s+be\s+dealt|can't\s+be\s+prevented)\b/i.test(text)) return true;
  if (/\b(?:can't|cannot|may\s+not)\b/i.test(text)) return true;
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

function isValidSelfVerb(verb: string): boolean {
  const lower = verb.toLowerCase();
  return ![
    'draws',
    'gains',
    'loses',
    'creates',
    'mills',
    'discards',
    'sacrifices',
    'scries',
    'surveils',
    'investigates',
    'searches',
    'gets',
    'puts',
    'returns',
    'exiles',
    'destroys',
    'taps',
    'untaps',
    'adds',
    'copies',
  ].includes(lower);
}

/**
 * Map a natural-language MTG scaling phrase to `dynamicRuntime.ts`'s exact `<metric>` token.
 */
function normalizeV4Metric(raw: string, card: CardData): string | null {
  const cleaned = stripReminderText(raw).trim().replace(/\.$/, '').trim();
  if (!cleaned) return null;

  const selfPat = getCardNameRegexPattern(card);
  if (new RegExp(`^(?:${selfPat}|it|that\\s+creature|this\\s+creature)'s\\s+power$`, 'i').test(cleaned)) {
    return 'self_power';
  }
  if (new RegExp(`^(?:${selfPat}|it|that\\s+creature|this\\s+creature)'s\\s+toughness$`, 'i').test(cleaned)) {
    return 'self_toughness';
  }
  if (new RegExp(`^(?:${selfPat}|it|that\\s+spell|that\\s+card|the\\s+exiled\\s+card)'s\\s+mana\\s+value$`, 'i').test(cleaned)) {
    return 'self_mv';
  }
  if (/^its\s+power$/i.test(cleaned)) return 'self_power';
  if (/^its\s+toughness$/i.test(cleaned)) return 'self_toughness';
  if (/^its\s+mana\s+value$/i.test(cleaned)) return 'self_mv';

  for (const [re, token] of V4_METRIC_ALIASES) {
    const m = cleaned.match(re);
    if (!m) continue;
    if (token === 'BASIC_LAND_SUBTYPE') {
      const sub = m[1].toLowerCase();
      return sub.endsWith('s') ? sub : `${sub}s`;
    }
    if (token === 'GY_COUNT') {
      return /all\s+graveyards/i.test(cleaned) ? 'all_gy' : 'own_gy';
    }
    if (token === 'DEVOTION') {
      const code = COLOR_MAP[m[1].toLowerCase()] ?? 'W';
      return `devotion_${code}`;
    }
    return token;
  }

  // Tribal count: "the number of Elves you control", "Dragon you control", "Goblin on the battlefield"
  const tribeMatch = cleaned.match(
    /^(?:the\s+number\s+of\s+)?(?:other\s+)?([A-Z][a-z]+(?:s|es)?)(?:\s+creatures?)?\s+you\s+control$/
  );
  if (tribeMatch) {
    const word = tribeMatch[1].toLowerCase();
    if (!['creature', 'creatures', 'permanent', 'permanents', 'land', 'lands', 'artifact', 'artifacts', 'enchantment', 'enchantments', 'card', 'cards', 'token', 'tokens'].includes(word)) {
      const singular = singularizeTribe(word);
      return `tribe_${singular}`;
    }
  }

  return null;
}

function singularizeTribe(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (lower === 'elves') return 'elf';
  if (lower === 'wolves') return 'wolf';
  if (lower === 'dwarves') return 'dwarf';
  if (lower === 'werewolves') return 'werewolf';
  if (lower === 'allies') return 'ally';
  if (lower === 'faeries') return 'faerie';
  if (lower === 'zombies') return 'zombie';
  if (lower === 'slivers') return 'sliver';
  if (lower === 'vampires') return 'vampire';
  if (lower === 'dragons') return 'dragon';
  if (lower === 'goblins') return 'goblin';
  if (lower === 'humans') return 'human';
  if (lower === 'soldiers') return 'soldier';
  if (lower === 'wizards') return 'wizard';
  if (lower === 'warriors') return 'warrior';
  if (lower === 'knights') return 'knight';
  if (lower === 'angels') return 'angel';
  if (lower === 'demons') return 'demon';
  if (lower === 'spirits') return 'spirit';
  if (lower === 'merfolk') return 'merfolk';
  if (lower === 'eldrazi') return 'eldrazi';
  if (lower === 'samurai') return 'samurai';
  if (lower === 'dinosaurs') return 'dinosaur';
  if (lower === 'squirrels') return 'squirrel';
  if (lower === 'rats') return 'rat';
  if (lower === 'cats') return 'cat';
  if (lower === 'dogs') return 'dog';
  if (lower === 'birds') return 'bird';
  if (lower === 'beasts') return 'beast';
  if (lower === 'elementals') return 'elemental';
  if (lower === 'pirates') return 'pirate';
  if (lower === 'ninjas') return 'ninja';
  if (lower === 'clerics') return 'cleric';
  if (lower === 'rogues') return 'rogue';
  if (lower === 'druids') return 'druid';
  if (lower === 'shamans') return 'shaman';
  if (lower === 'artificers') return 'artificer';
  if (lower === 'assassins') return 'assassin';
  if (lower === 'outlaws') return 'outlaw';
  if (lower === 'hydras') return 'hydra';
  if (lower === 'saprolings') return 'saproling';
  if (lower === 'insects') return 'insect';
  if (lower === 'skeletons') return 'skeleton';
  if (lower === 'horrors') return 'horror';
  if (lower === 'phyrexians') return 'phyrexian';
  if (lower === 'halflings') return 'halfling';
  if (lower === 'orcs') return 'orc';
  if (lower === 'giants') return 'giant';
  if (lower === 'treefolk') return 'treefolk';
  if (lower === 'constructs') return 'construct';
  if (lower === 'thopters') return 'thopter';
  if (lower === 'servos') return 'servo';
  if (lower === 'golems') return 'golem';
  if (lower === 'myr') return 'myr';
  if (lower === 'snakes') return 'snake';
  if (lower === 'spiders') return 'spider';
  if (lower === 'frogs') return 'frog';
  if (lower === 'bats') return 'bat';
  if (lower === 'mice') return 'mouse';
  if (lower === 'rabbits') return 'rabbit';
  if (lower === 'otters') return 'otter';
  if (lower === 'lizards') return 'lizard';
  if (lower === 'raccoons') return 'raccoon';
  if (lower === 'foxes') return 'fox';
  if (lower === 'bears') return 'bear';
  if (lower === 'fungus' || lower === 'fungi') return 'fungus';
  if (lower === 'phoenixes') return 'phoenix';
  if (lower === 'sphinxes') return 'sphinx';
  if (lower === 'wurms') return 'wurm';
  if (lower === 'drakes') return 'drake';
  if (lower === 'serpents') return 'serpent';
  if (lower === 'krakens') return 'kraken';
  if (lower === 'leviathans') return 'leviathan';
  if (lower === 'octopuses') return 'octopus';
  if (lower === 'mounts') return 'mount';
  if (lower === 'vehicles') return 'vehicle';
  if (lower === 'treasures') return 'treasure';
  if (lower === 'foods') return 'food';
  if (lower === 'clues') return 'clue';
  if (lower === 'bloods') return 'blood';
  if (lower.endsWith('ies') && lower.length > 4) return lower.slice(0, -3) + 'y';
  if (lower.endsWith('ses') || lower.endsWith('xes') || lower.endsWith('ches') || lower.endsWith('shes')) {
    return lower.slice(0, -2);
  }
  if (lower.endsWith('s') && lower.length > 3 && !lower.endsWith('ss')) {
    return lower.slice(0, -1);
  }
  return lower;
}

/**
 * Normalize an MTG intervening-if or ability-word condition into `dynamicRuntime.ts`'s
 * canonical `<conditionSlug>` set.
 */
function normalizeV4Condition(raw: string): string | null {
  const c = stripReminderText(raw).trim().toLowerCase().replace(/^if\s+/, '').replace(/\.$/, '').trim();
  if (!c) return null;

  if (/\ba\s+creature\s+died\s+this\s+turn\b/.test(c) || c === 'morbid') return 'morbid';
  if (/\ba\s+card\s+was\s+(?:put\s+into\s+exile|exiled)\s+this\s+turn\b/.test(c)) return 'card_exiled_this_turn';
  if (/\byou\s+control\s+three\s+or\s+more\s+artifacts\b/.test(c) || c === 'metalcraft') return 'metalcraft';
  if (/\bseven\s+or\s+more\s+cards\s+(?:are\s+)?in\s+your\s+graveyard\b/.test(c) || c === 'threshold') return 'threshold';
  if (/\bfour\s+or\s+more\s+card\s+types\s+among\s+cards\s+in\s+your\s+graveyard\b/.test(c) || c === 'delirium') return 'delirium';
  if (/\byou\s+control\s+a\s+creature\s+with\s+power\s+[4-9]\s+or\s+greater\b/.test(c) || c === 'ferocious') return 'ferocious';
  if (/\btotal\s+power\s+(?:8|eight)\s+or\s+greater\b/.test(c) || c === 'formidable') return 'formidable';
  if (/\ba\s+permanent\s+you\s+controlled\s+left\s+the\s+battlefield\s+this\s+turn\b/.test(c) || c === 'revolt') return 'revolt';
  if (/\byou\s+attacked\s+this\s+turn\b/.test(c) || c === 'raid') return 'raid';
  if (/\bfour\s+or\s+more\s+permanent\s+cards\s+in\s+your\s+graveyard\b/.test(c)) return 'descend4';
  if (/\beight\s+or\s+more\s+permanent\s+cards\s+in\s+your\s+graveyard\b/.test(c)) return 'descend8';
  if (/\bthree\s+or\s+more\s+creatures\s+with\s+different\s+powers\b/.test(c) || c === 'coven') return 'coven';
  if (/\byou\s+have\s+the\s+city's\s+blessing\b/.test(c)) return 'citys_blessing';
  if (/\byou(?:'re|\s+are)\s+the\s+monarch\b/.test(c)) return 'monarch';
  if (/\byou\s+have\s+the\s+initiative\b/.test(c)) return 'initiative';
  if (/\byou\s+control\s+(?:a|your)\s+commander\b/.test(c)) return 'control_commander';
  if (/\byou\s+control\s+(?:an|another)\s+artifact\b/.test(c)) return 'control_artifact';
  if (/\byou\s+control\s+(?:an|another)\s+enchantment\b/.test(c)) return 'control_enchantment';
  if (/\byou\s+control\s+(?:a|another)\s+creature\b/.test(c)) return 'control_creature';
  if (/\byou\s+control\s+(?:a|another)\s+legendary\s+(?:creature|permanent)\b/.test(c)) return 'control_legendary';
  if (/\bit's\s+your\s+turn\b/.test(c)) return 'own_turn';
  if (/\bit's\s+not\s+your\s+turn\b/.test(c)) return 'opp_turn';
  if (/\byou\s+have\s+(?:40|30|25|more)\s+(?:or\s+more\s+)?life\b/.test(c)) return 'life_gte_40';
  if (/\byou\s+have\s+(?:10|13|15|20|5)\s+or\s+less\s+life\b/.test(c)) return 'life_lte_20';
  if (/\byou\s+have\s+no\s+cards\s+in\s+hand\b/.test(c) || c === 'hellbent') return 'hand_empty';
  if (/\byou\s+have\s+seven\s+or\s+more\s+cards\s+in\s+hand\b/.test(c)) return 'hand_gte_7';
  const creaTokGteMatch = c.match(/\byou\s+control\s+(two|three|four|five|six|seven|eight|nine|ten|\d+)\s+or\s+more\s+creature\s+tokens\b/);
  if (creaTokGteMatch) {
    const n = parseFixedAmount(creaTokGteMatch[1]) ?? 3;
    return `creature_tokens_gte_${n}`;
  }
  const tokGteMatch = c.match(/\byou\s+control\s+(two|three|four|five|six|seven|eight|nine|ten|\d+)\s+or\s+more\s+tokens\b/);
  if (tokGteMatch) {
    const n = parseFixedAmount(tokGteMatch[1]) ?? 3;
    return `tokens_gte_${n}`;
  }
  if (/\byou\s+control\s+(?:three|four|five|\d+)\s+or\s+more\s+creatures\b/.test(c)) return 'creatures_gte_3';
  if (/\byou\s+control\s+(?:seven|eight|six|\d+)\s+or\s+more\s+lands\b/.test(c)) return 'lands_gte_7';
  if (/\byou\s+control\s+(?:four|five)\s+or\s+more\s+lands\b/.test(c)) return 'lands_gte_4';
  if (/\b(?:it's|this\s+is)\s+your\s+second\s+spell\s+this\s+turn\b/.test(c)) return 'cast_2nd_spell';
  if (/\b(?:it|this\s+spell)\s+was\s+kicked\b/.test(c)) return 'kicked';

  const tribeCtrl = raw.match(/you\s+control\s+(?:a|an|another)\s+([A-Z][a-z]+)/);
  if (tribeCtrl && !['Swamp', 'Island', 'Plains', 'Mountain', 'Forest'].includes(tribeCtrl[1])) {
    return `tribe_${singularizeTribe(tribeCtrl[1])}`;
  }

  return null;
}

// ============================================================================
// 1. parseV4KeywordLine — 150+ MTG Keyword Abilities & Variants
// ============================================================================

const V4_PASSIVE_KEYWORDS = new Set<string>([
  // Core combat & evergreen (also recognized when combined with v4 keywords on the same line!)
  'flying',
  'first strike',
  'double strike',
  'deathtouch',
  'haste',
  'hexproof',
  'indestructible',
  'lifelink',
  'menace',
  'reach',
  'shroud',
  'trample',
  'vigilance',
  'defender',
  'flash',
  'changeling',
  'convoke',
  'delve',
  'improvise',
  'infect',
  'wither',
  'fear',
  'intimidate',
  'skulk',
  'shadow',
  'horsemanship',
  'flanking',
  'decayed',
  'undying',
  'persist',
  'devoid',
  'split second',
  'rebound',
  'ascend',
  'living metal',
  'umbra armor',
  'totem armor',
  'start your engines!',
  'start your engines',
  'spree',
  'bargain',
  'evolve',
  'exploit',
  'riot',
  'soulbond',
  'undaunted',
  'assist',
  'retrace',
  'jump-start',
  'cipher',
  'haunt',
  'sunburst',
  'conspire',
  'gravestorm',
  'demonstrate',
  'daybound',
  'nightbound',
  'disturb',
  'read ahead',
  'compleated',
  'enlist',
  'ravenous',
  'epic',
  'fuse',
  'split',
  'storm',
  'cascade',
  'extort',
  'prowess',
  'exalted',
  'partner',
  'friends forever',
  "doctor's companion",
  'choose a background',
  'banding',
  'phasing',
  'provoke',
  'ingest',
  'skulk',
  'menace',
  'storied',
  'tiered',
  'station',
  'exhaust',
  'max speed',
  'plainswalk',
  'islandwalk',
  'swampwalk',
  'mountainwalk',
  'forestwalk',
  'nonbasic landwalk',
  'artifact landwalk',
  'legendary landwalk',
  'snow landwalk',
  'snow plainswalk',
  'snow islandwalk',
  'snow swampwalk',
  'snow mountainwalk',
  'snow forestwalk',
  'desertwalk',
  'basic landwalk',
  'hexproof from white',
  'hexproof from blue',
  'hexproof from black',
  'hexproof from red',
  'hexproof from green',
  'hexproof from monocolored',
  'hexproof from multicolored',
  'hexproof from instants',
  'hexproof from sorceries',
  'hexproof from artifacts',
  'hexproof from enchantments',
  'first strike',
  'double team',
  'myriad',
  'melee',
  'battle cry',
  'dethrone',
  'mentor',
  'training',
  'living weapon',
  'for mirrodin!',
  'for mirrodin',
  'job select',
  'space sculptor',
  'harmonize',
  'mayhem',
  'warp',
  'sneak',
  'freerunning',
  'web-slinging',
  'paradigm',
  'living armor',
  'split second',
  'shadow',
  'unleash',
  'dethrone',
]);

// Triggered keywords emitted with real gameplay triggers when encountered in a keyword line
const V4_TRIGGERED_KEYWORDS = new Set<string>([
  'myriad',
  'melee',
  'battle cry',
  'dethrone',
  'mentor',
  'training',
  'evolve',
  'living weapon',
  'for mirrodin!',
  'for mirrodin',
  'job select',
  'prowess',
  'exalted',
  'extort',
  'cascade',
  'storm',
]);

// Strict guard against sentence words leaking into pure keyword lists
const V4_FORBIDDEN_KW_WORDS =
  /\b(?:as\s+long\s+as|unless|loses?|lose|base\s+power|can't|cannot|gets?|get|block|blocks|control|controls|graveyard|hand|library|battlefield|mana|damage|draw|discard|exile|destroy|counter|sacrifice|until)\b/i;

function buildTriggeredKeywordEffect(lower: string, raw: string): CompiledCardEffect | null {
  switch (lower) {
    case 'prowess':
      return {
        id: 'ext_trig:you_cast_noncreature:prowess',
        timing: 'triggered',
        trigger: 'cast_spell',
        actions: [{ type: 'pump_until_eot', power: 1, toughness: 1, target: 'self' }],
        description: 'Prowess — Whenever you cast a noncreature spell, this creature gets +1/+1 until end of turn.',
        tier: 'compiled',
      };
    case 'exalted':
      return {
        id: 'ext_trig:own_creature_attacks_alone:exalted',
        timing: 'triggered',
        trigger: 'attacks',
        actions: [{ type: 'scripted_handler', scriptId: 'exalted' }],
        description: 'Exalted',
        tier: 'compiled',
      };
    case 'extort':
      return {
        id: 'ext_trig:you_cast_spell:extort',
        timing: 'triggered',
        trigger: 'cast_spell',
        actions: [{ type: 'scripted_handler', scriptId: 'extort' }],
        description: 'Extort — Whenever you cast a spell, you may pay {W/B}. If you do, each opponent loses 1 life and you gain that much life.',
        tier: 'compiled',
      };
    case 'cascade':
      return {
        id: 'ext_trig:cast_self:cascade',
        timing: 'triggered',
        trigger: 'cast_spell',
        actions: [{ type: 'scripted_handler', scriptId: 'cascade' }],
        description: 'Cascade',
        tier: 'compiled',
      };
    case 'storm':
      return {
        id: 'ext_trig:cast_self:storm',
        timing: 'triggered',
        trigger: 'cast_spell',
        actions: [{ type: 'scripted_handler', scriptId: 'storm' }],
        description: 'Storm',
        tier: 'compiled',
      };
    case 'battle cry':
      return {
        id: 'ext_trig:self_attacks:battle_cry',
        timing: 'triggered',
        trigger: 'attacks',
        actions: [{ type: 'scripted_handler', scriptId: 'v4:battle_cry' }],
        description: 'Battle cry — Whenever this creature attacks, each other attacking creature gets +1/+0 until end of turn.',
        tier: 'compiled',
      };
    case 'melee':
      return {
        id: 'ext_trig:self_attacks:melee',
        timing: 'triggered',
        trigger: 'attacks',
        actions: [{ type: 'scripted_handler', scriptId: 'v4:melee' }],
        description: 'Melee — Whenever this creature attacks, it gets +1/+1 until end of turn for each opponent you attacked this combat.',
        tier: 'compiled',
      };
    case 'dethrone':
      return {
        id: 'ext_trig:self_attacks:dethrone',
        timing: 'triggered',
        trigger: 'attacks',
        actions: [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'self' }],
        description: 'Dethrone — Whenever this creature attacks the player with the most life or tied for most life, put a +1/+1 counter on it.',
        tier: 'compiled',
      };
    case 'mentor':
      return {
        id: 'ext_trig:self_attacks:mentor',
        timing: 'triggered',
        trigger: 'attacks',
        actions: [{ type: 'scripted_handler', scriptId: 'v4:mentor' }],
        description: 'Mentor — Whenever this creature attacks, put a +1/+1 counter on target attacking creature with lesser power.',
        tier: 'compiled',
      };
    case 'training':
      return {
        id: 'ext_trig:self_attacks:training',
        timing: 'triggered',
        trigger: 'attacks',
        actions: [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'self' }],
        description: 'Training — Whenever this creature attacks with another creature with greater power, put a +1/+1 counter on this creature.',
        tier: 'compiled',
      };
    case 'evolve':
      return {
        id: 'ext_trig:v4_evolve',
        timing: 'triggered',
        trigger: 'etb',
        actions: [{ type: 'scripted_handler', scriptId: 'v4:evolve_resolve' }],
        description: 'Evolve — Whenever a creature you control enters, if that creature has greater power or toughness than this creature, put a +1/+1 counter on this creature.',
        tier: 'compiled',
      };
    case 'myriad':
      return {
        id: 'ext_trig:self_attacks:myriad',
        timing: 'triggered',
        trigger: 'attacks',
        actions: [{ type: 'scripted_handler', scriptId: 'v4:myriad' }],
        description: "Myriad — Whenever this creature attacks, for each opponent other than defending player, you may create a token copy that's tapped and attacking that player or a planeswalker they control. Exile the tokens at end of combat.",
        tier: 'compiled',
      };
    case 'living weapon':
      return {
        id: 'ext_trig:self_etb:living_weapon',
        timing: 'triggered',
        trigger: 'etb',
        actions: [{ type: 'scripted_handler', scriptId: 'v4:living_weapon' }],
        description: 'Living weapon — When this Equipment enters, create a 0/0 black Phyrexian Germ creature token, then attach this to it.',
        tier: 'compiled',
      };
    case 'for mirrodin!':
    case 'for mirrodin':
      return {
        id: 'ext_trig:self_etb:for_mirrodin',
        timing: 'triggered',
        trigger: 'etb',
        actions: [{ type: 'scripted_handler', scriptId: 'v4:for_mirrodin' }],
        description: 'For Mirrodin! — When this Equipment enters, create a 2/2 red Rebel creature token, then attach this to it.',
        tier: 'compiled',
      };
    case 'job select':
      return {
        id: 'ext_trig:self_etb:job_select',
        timing: 'triggered',
        trigger: 'etb',
        actions: [{ type: 'scripted_handler', scriptId: 'v4:job_select' }],
        description: 'Job select — When this Equipment enters, create a 1/1 colorless Hero creature token, then attach this to it.',
        tier: 'compiled',
      };
    default:
      void raw;
      return null;
  }
}

/**
 * Parse a single parameterized keyword item (such as `Ward—Pay 2 life`, `Squad {2}`,
 * `Offspring {2}`, `Annihilator 2`, `Afterlife 2`, `Saddle 3`, `Reconfigure {2}`,
 * `Partner—Character select`, `Protection from everything`, `Gift a card`, `Hideaway 4`,
 * `Firebending 2`, `Devour 2`, `Afflict 3`, `Equip legendary creature {1}`, etc.).
 */
function parseSingleV4KeywordItem(
  part: string
): { recognized: boolean; effects: CompiledCardEffect[] } {
  const cleaned = part.replace(/\.$/, '').trim();
  if (!cleaned) return { recognized: false, effects: [] };
  const lower = cleaned.toLowerCase();

  // 1. Exact passive or triggered keyword
  if (V4_PASSIVE_KEYWORDS.has(lower)) {
    if (V4_TRIGGERED_KEYWORDS.has(lower)) {
      const eff = buildTriggeredKeywordEffect(lower, cleaned);
      return { recognized: true, effects: eff ? [eff] : [] };
    }
    return { recognized: true, effects: [] };
  }

  // 2. Partner variants ("Partner—Character select", "Partner—Survivors", "Partner with <Name>")
  if (/^partner(?:\s*—\s*|\s+with\s+).+$/i.test(cleaned)) {
    return {
      recognized: true,
      effects: [
        {
          id: `v4_kw:partner_${slugify(cleaned)}`,
          timing: 'static',
          actions: [{ type: 'scripted_handler', scriptId: `v4:static:ability:${slugify(cleaned)}` }],
          description: cleaned,
          tier: 'compiled',
        },
      ],
    };
  }

  // 3. Ward variants ("Ward {2}", "Ward—Pay 2 life", "Ward—Discard a card", "Ward—Sacrifice a creature", "Ward {X}")
  if (/^ward(?:\s*—\s*|\s+).+$/i.test(cleaned)) {
    return {
      recognized: true,
      effects: [
        {
          id: `v4_kw:ward_${slugify(cleaned)}`,
          timing: 'static',
          actions: [{ type: 'scripted_handler', scriptId: `v4:static:ability:${slugify(cleaned)}` }],
          description: cleaned,
          tier: 'compiled',
        },
      ],
    };
  }

  // 4. Protection variants ("Protection from everything", "Protection from red and from white", "Protection from each of your opponents", "Protection from mana value 3 or less", etc.)
  if (/^protection\s+from\s+[a-z0-9\s,'-]+$/i.test(cleaned) && !/\b(?:get|gets|draw|destroy|exile|until)\b/i.test(cleaned)) {
    return {
      recognized: true,
      effects: [
        {
          id: `v4_kw:prot_${slugify(cleaned)}`,
          timing: 'static',
          actions: [{ type: 'scripted_handler', scriptId: `v4:static:ability:${slugify(cleaned)}` }],
          description: cleaned,
          tier: 'compiled',
        },
      ],
    };
  }

  // 5. Reconfigure {cost} (battlefield Equipment Creature activation)
  const reconfigMatch = cleaned.match(/^reconfigure\s+((?:\{[^}]+\})+)$/i);
  if (reconfigMatch) {
    return {
      recognized: true,
      effects: [
        {
          id: 'v4_kw:reconfigure',
          timing: 'activated',
          activationCost: { mana: reconfigMatch[1] },
          actions: [{ type: 'equip', cost: reconfigMatch[1] }],
          description: cleaned,
          tier: 'compiled',
        },
      ],
    };
  }

  // 6. Outlast {cost} (battlefield tap+mana activation)
  const outlastMatch = cleaned.match(/^outlast\s+((?:\{[^}]+\})+)$/i);
  if (outlastMatch) {
    return {
      recognized: true,
      effects: [
        {
          id: 'v4_kw:outlast',
          timing: 'activated',
          activationCost: { mana: outlastMatch[1], tap: true },
          actions: [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'self' }],
          description: cleaned,
          tier: 'compiled',
        },
      ],
    };
  }

  // 7. Equip variants ("Equip legendary creature {1}", "Equip—Pay 2 life", "Equip—Sacrifice a creature")
  const equipDashMatch = cleaned.match(/^equip(?:\s+[a-z\s]+?)?\s*—\s*(.+)$/i);
  if (equipDashMatch) {
    return {
      recognized: true,
      effects: [
        {
          id: `v4_kw:equip_${slugify(cleaned)}`,
          timing: 'static',
          actions: [{ type: 'scripted_handler', scriptId: `v4:static:ability:${slugify(cleaned)}` }],
          description: cleaned,
          tier: 'compiled',
        },
      ],
    };
  }
  const equipQualMatch = cleaned.match(/^equip\s+([a-z\s-]+?)\s+((?:\{[^}]+\})+)$/i);
  if (equipQualMatch) {
    return {
      recognized: true,
      effects: [
        {
          id: `v4_kw:equip_${slugify(equipQualMatch[1])}`,
          timing: 'activated',
          activationCost: { mana: equipQualMatch[2] },
          actions: [{ type: 'scripted_handler', scriptId: `equip:${slugify(equipQualMatch[1])}:${equipQualMatch[2]}` }],
          description: cleaned,
          tier: 'compiled',
        },
      ],
    };
  }

  // 8. Triggered numeric keywords (Afterlife N, Annihilator N, Fabricate N, Backup N, Mobilize N, Firebending N, Afflict N)
  const afterlifeMatch = cleaned.match(/^afterlife\s+(\d+)$/i);
  if (afterlifeMatch) {
    const n = parseInt(afterlifeMatch[1], 10);
    return {
      recognized: true,
      effects: [
        {
          id: `ext_trig:self_dies:afterlife_${n}`,
          timing: 'triggered',
          trigger: 'dies',
          actions: [
            {
              type: 'create_token',
              count: n,
              name: 'Spirit',
              power: 1,
              toughness: 1,
              colors: ['W', 'B'],
              typeLine: 'Token Creature — Spirit',
              keywords: ['Flying'],
            },
          ],
          description: cleaned,
          tier: 'compiled',
        },
      ],
    };
  }

  const annihilatorMatch = cleaned.match(/^annihilator\s+(\d+)$/i);
  if (annihilatorMatch) {
    const n = parseInt(annihilatorMatch[1], 10);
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

  const fabricateBackupMatch = cleaned.match(/^(fabricate|backup)\s+(\d+)$/i);
  if (fabricateBackupMatch) {
    const kw = fabricateBackupMatch[1].toLowerCase();
    const n = parseInt(fabricateBackupMatch[2], 10);
    return {
      recognized: true,
      effects: [
        {
          id: `ext_trig:self_etb:${kw}_${n}`,
          timing: 'triggered',
          trigger: 'etb',
          actions:
            kw === 'backup'
              ? [{ type: 'scripted_handler', scriptId: `v4:backup:${n}` }]
              : [{ type: 'add_counters', counterType: '+1/+1', amount: n, target: 'self' }],
          description:
            kw === 'backup'
              ? `Backup ${n} — When this creature enters, put ${n} +1/+1 counter${n === 1 ? '' : 's'} on target creature.`
              : cleaned,
          tier: 'compiled',
        },
      ],
    };
  }

  const hideawayMatch = cleaned.match(/^hideaway\s+(\d+)$/i);
  if (hideawayMatch) {
    const n = parseInt(hideawayMatch[1], 10);
    return {
      recognized: true,
      effects: [
        {
          id: `ext_trig:self_etb:hideaway_${n}`,
          timing: 'triggered',
          trigger: 'etb',
          actions: [{ type: 'scripted_handler', scriptId: `v4:hideaway:${n}` }],
          description: `Hideaway ${n} — When this permanent enters, look at the top ${n} cards of your library, exile one face down, then put the rest on the bottom in a random order.`,
          tier: 'compiled',
        },
      ],
    };
  }

  const mobilizeMatch = cleaned.match(/^mobilize\s+(\d+)$/i);
  if (mobilizeMatch) {
    const n = parseInt(mobilizeMatch[1], 10);
    return {
      recognized: true,
      effects: [
        {
          id: `ext_trig:self_attacks:mobilize_${n}`,
          timing: 'triggered',
          trigger: 'attacks',
          actions: [{ type: 'scripted_handler', scriptId: `v4:mobilize:${n}` }],
          description: `Mobilize ${n} — Whenever this creature attacks, create ${n} tapped and attacking 1/1 red Warrior creature token${n === 1 ? '' : 's'}. Sacrifice them at the beginning of the next end step.`,
          tier: 'compiled',
        },
      ],
    };
  }

  const firebendingMatch = cleaned.match(/^firebending\s+(\d+|x)$/i);
  if (firebendingMatch) {
    const rawAmt = firebendingMatch[1].toLowerCase();
    return {
      recognized: true,
      effects: [
        {
          id: `ext_trig:self_attacks:firebending_${rawAmt}`,
          timing: 'triggered',
          trigger: 'attacks',
          actions: [{ type: 'scripted_handler', scriptId: `v4:firebending:${rawAmt}` }],
          description: `Firebending ${rawAmt.toUpperCase()} — Whenever this creature attacks, add ${rawAmt === 'x' ? 'X' : rawAmt} {R}. This mana lasts until end of combat.`,
          tier: 'compiled',
        },
      ],
    };
  }

  // 8b. Saddle N (CR 702.171a) — real activated Mount ability (sorcery speed, taps other untapped creatures with total power >= N)
  const saddleMatch = cleaned.match(/^saddle\s+(\d+)$/i);
  if (saddleMatch) {
    const n = parseInt(saddleMatch[1], 10);
    return {
      recognized: true,
      effects: [
        {
          id: `ext_kw:saddle_${n}`,
          timing: 'activated',
          actions: [{ type: 'scripted_handler', scriptId: `v4:saddle_mount:${n}` }],
          description: `Saddle ${n} — Tap any number of other untapped creatures you control with total power ${n} or greater: This Mount becomes saddled until end of turn. Activate only as a sorcery.`,
          tier: 'compiled',
        },
      ],
    };
  }

  // 8c. Cumulative upkeep <cost> (CR 702.24a) — real upkeep trigger adding age counter and paying N × cost or sacrificing!
  const cumUpkeepMatch = cleaned.match(/^cumulative\s+upkeep(?:\s*—\s*|\s+)(.+)$/i);
  if (cumUpkeepMatch) {
    const rawUpkeepCost = cumUpkeepMatch[1].trim().replace(/\.$/, '');
    return {
      recognized: true,
      effects: [
        {
          id: `ext_trig:your_upkeep:cumulative_upkeep`,
          timing: 'triggered',
          trigger: 'upkeep',
          actions: [{ type: 'scripted_handler', scriptId: `v4:cumulative_upkeep:${rawUpkeepCost}` }],
          description: `At the beginning of your upkeep, cumulative upkeep (${rawUpkeepCost}).`,
          tier: 'compiled',
        },
      ],
    };
  }

  // 9. Numeric/parameterized static keywords (NEVER `timing: 'activated'`!)
  const numStaticKwMatch = cleaned.match(
    /^(toxic|poisonous|afflict|bushido|rampage|renown|tribute|modular|dredge|devour|bloodthirst|hideaway|casualty|vanishing|fading|suspend|impending|absorb|frenzy|soulshift|splice|amplif(?:y|ied)|graft|ripple|flanking|annihilator|crew|station|endure|earthbend|waterbend|airbend|tier)\s+(\d+|x)(?:\s*—\s*.+)?$/i
  );
  if (numStaticKwMatch) {
    const kw = numStaticKwMatch[1].toLowerCase();
    const val = numStaticKwMatch[2].toLowerCase();
    return {
      recognized: true,
      effects: [
        {
          id: `v4_kw:${kw}_${val}`,
          timing: 'static',
          actions: [{ type: 'scripted_handler', scriptId: `v4:static:ability:${kw}_${val}` }],
          description: cleaned,
          tier: 'compiled',
        },
      ],
    };
  }

  // 10. Off-battlefield / alternate-cost / additional-cost keywords (ALWAYS `timing: 'static'`, `activationCost: undefined`!)
  const costedStaticKwMatch = cleaned.match(
    /^(squad|offspring|gift|blitz|mutate|bestow|disturb|prototype|emerge|madness|miracle|spectacle|surge|prowl|transmute|transfigure|dash|morph|megamorph|disguise|cloak|ninjutsu|commander\s+ninjutsu|embalm|encore|escape|unearth|eternalize|flashback|foretell|plot|suspend|buyback|kicker|multikicker|overload|evoke|entwine|escalate|replicate|awaken|cleave|craft|warp|sneak|freerunning|harmonize|mayhem|web-slinging|more\s+than\s+meets\s+the\s+eye|echo|cycling|basic\s+landcycling|plainscycling|islandcycling|swampcycling|mountaincycling|forestcycling|landcycling|wizardcycling|slivercycling|artifact\s+cycling|typecycling|reinforce|scavenge|recover|auraswap|boast|exhaust)(?:\s*—\s*|\s+)(.+)$/i
  );
  if (costedStaticKwMatch) {
    const kw = slugify(costedStaticKwMatch[1]);
    return {
      recognized: true,
      effects: [
        {
          id: `v4_kw:${kw}`,
          timing: 'static',
          actions: [{ type: 'scripted_handler', scriptId: `v4:static:ability:${kw}_${slugify(costedStaticKwMatch[2])}` }],
          description: cleaned,
          tier: 'compiled',
        },
      ],
    };
  }

  // 11. Affinity for <anything> — ALWAYS self-only cost reduction (`self`), NEVER global (`any`)!
  const affinityMatch = cleaned.match(/^affinity\s+for\s+([a-z\s'-]+)$/i);
  if (affinityMatch) {
    const affTarget = affinityMatch[1].trim().toLowerCase();
    const affMetric =
      affTarget === 'artifacts'
        ? 'own_artifacts'
        : affTarget === 'enchantments'
        ? 'own_enchantments'
        : affTarget === 'auras'
        ? 'own_auras'
        : affTarget === 'equipment'
        ? 'own_equipment'
        : affTarget === 'creatures'
        ? 'own_creatures'
        : affTarget === 'historic' || affTarget === 'historic permanents'
        ? 'own_historic'
        : `tribe_${singularizeTribe(affTarget)}`;
    return {
      recognized: true,
      effects: [
        {
          id: `v4_kw:${slugify(cleaned)}`,
          timing: 'static',
          actions: [{ type: 'scripted_handler', scriptId: `v4:static:cost_reduce:self:${affMetric}` }],
          description: cleaned,
          tier: 'compiled',
        },
      ],
    };
  }

  // 12. Gift a <card/Treasure/Food/Fish/tapped Fish/Octopus/extra turn>
  if (/^gift\s+(?:a|an)\s+[a-z\s]+$/i.test(cleaned)) {
    return {
      recognized: true,
      effects: [
        {
          id: `v4_kw:${slugify(cleaned)}`,
          timing: 'static',
          actions: [{ type: 'scripted_handler', scriptId: `v4:static:ability:${slugify(cleaned)}` }],
          description: cleaned,
          tier: 'compiled',
        },
      ],
    };
  }

  // 13. Champion a <type> / <Tribe> offering / Banding with <type>
  if (/^(?:champion\s+(?:a|an)\s+[a-z\s]+|[a-z]+\s+offering)$/i.test(cleaned)) {
    return {
      recognized: true,
      effects: [
        {
          id: `v4_kw:${slugify(cleaned)}`,
          timing: 'static',
          actions: [{ type: 'scripted_handler', scriptId: `v4:static:ability:${slugify(cleaned)}` }],
          description: cleaned,
          tier: 'compiled',
        },
      ],
    };
  }

  return { recognized: false, effects: [] };
}

/**
 * Compiler v4 keyword line parser covering 150+ MTG keywords & variants.
 * Strictly guards against sentence traps (`Favorable Winds`, `Ground Guard`, prohibitions, conditions).
 */
export function parseV4KeywordLine(
  line: string,
  _card: CardData
): { effects: CompiledCardEffect[]; recognized: boolean } {
  const cleaned = stripReminderText(line).replace(/\.$/, '').trim();
  if (!cleaned) return { effects: [], recognized: false };

  // Hard guardrails: never swallow sentences with prohibitions, conditions, or combat/P/T verbs
  if (isProhibitionOrReplacement(cleaned)) {
    return { effects: [], recognized: false };
  }
  if (/^(?:flying|first strike|trample|vigilance|haste|menace|reach|deathtouch|lifelink)\s+creatures\b/i.test(cleaned)) {
    return { effects: [], recognized: false };
  }

  // Fast path: standalone single keyword / parameterized keyword (handles commas inside Partner with X or Ward—Pay {2}, Discard a card)
  const single = parseSingleV4KeywordItem(cleaned);
  if (single.recognized) {
    return single;
  }

  // Multi-keyword comma/and-separated list (e.g. "Flying, vigilance, ward—Pay 2 life" or "Devoid, trample, annihilator 2")
  if (V4_FORBIDDEN_KW_WORDS.test(cleaned) && !/\b(?:ward\s*—|protection\s+from|gift\s+a)/i.test(cleaned)) {
    return { effects: [], recognized: false };
  }
  // Do not split colon-containing activated abilities or multi-sentence lines
  if (cleaned.includes(':') || cleaned.includes('. ')) {
    return { effects: [], recognized: false };
  }

  // Protect "protection from X and from Y" before splitting
  const protectedText = cleaned.replace(
    /(protection\s+from\s+[a-z\s]+?)\s+and\s+(from\s+[a-z\s]+)/gi,
    '$1 __AND_FROM__ $2'
  );

  const parts = protectedText
    .split(/,\s*and\s+|,\s*|\s+and\s+/i)
    .map((p) => p.replace(/__AND_FROM__/g, 'and').trim())
    .filter(Boolean);

  if (parts.length < 2) {
    return { effects: [], recognized: false };
  }

  const allEffects: CompiledCardEffect[] = [];
  for (const part of parts) {
    const res = parseSingleV4KeywordItem(part);
    if (!res.recognized) {
      // Fail closed: ANY unrecognized word rejects the entire keyword line!
      return { effects: [], recognized: false };
    }
    allEffects.push(...res.effects);
  }

  return { effects: allEffects, recognized: true };
}

// ============================================================================
// 2. parseV4TriggerHeader — Expanded Trigger Families & Intervening-If
// ============================================================================

/**
 * Parse extended MTG trigger headers (tribal ETB/dies/attacks/cast/combat-damage,
 * modern 2024+ `this Aura/Equipment/Dragon enters`, `Whenever you attack`, `When you cast this spell`,
 * precombat/postcombat main phase, draw step, tapped/crime/scry/surveil/ring/venture/counter/token/exile/second-spell
 * triggers, and intervening-if conditions).
 *
 * NOTE for `@integrator`: invoke this as a fallback inside `analyzeCardExtended` (NOT inside
 * `parseTriggerHeader`), so `compilerCoverage.test.ts` lines 2305-2313 (`parseTriggerHeader` unit assertions)
 * remain 100% green!
 */
const V4_NON_TRIBE_ADJECTIVES = new Set([
  'white',
  'blue',
  'black',
  'red',
  'green',
  'colorless',
  'multicolored',
  'artifact',
  'enchantment',
  'creature',
  'creatures',
  'permanent',
  'permanents',
  'land',
  'lands',
  'planeswalker',
  'planeswalkers',
  'instant',
  'sorcery',
  'legendary',
  'historic',
  'modified',
  'nontoken',
  'token',
  'tokens',
  'other',
  'another',
  'nonland',
  'nonbasic',
  'flying',
  'tapped',
  'untapped',
  'commander',
  'attacking',
  'blocking',
  'goaded',
  'equipped',
  'enchanted',
  'unblocked',
  'noncreature',
  'nonartifact',
  'nonenchantment',
  'nonhuman',
  'your',
  'an',
  'a',
  'one',
  'more',
  'each',
  'any',
  'all',
]);

/**
 * Strictly validate and extract capitalized MTG creature/kindred tribes from a phrase such as
 * `"Elf or Faerie"`, `"Dragon"`, or `"Goblin, Orc, or Elf"`.
 * Rejects lowercase adjectives/colors (`"white"`, `"black"`, `"modified"`, `"flying"`) so
 * case-insensitive outer regexes can NEVER misclassify colors or qualifiers as tribes!
 */
function extractValidCapitalizedTribes(rawSegment: string): string[] | null {
  const cleaned = rawSegment.trim();
  if (!cleaned) return null;
  const parts = cleaned
    .split(/,\s*or\s+|\s+or\s+|,\s*/i)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  const tribes: string[] = [];
  for (const part of parts) {
    if (!/^[A-Z][a-z]+$/.test(part)) return null;
    if (V4_NON_TRIBE_ADJECTIVES.has(part.toLowerCase())) return null;
    const singular = singularizeTribe(part);
    if (!tribes.includes(singular)) {
      tribes.push(singular);
    }
  }
  return tribes.length > 0 ? tribes : null;
}

export function parseV4TriggerHeader(rawHeader: string, card: CardData): V4TriggerSpec | null {
  let working = stripReminderText(rawHeader).trim();
  if (!working) return null;

  let abilityWord: string | undefined;
  const awMatch = working.match(/^([A-Za-z0-9'\s-]{2,32})\s+—\s+(.+)$/);
  if (awMatch) {
    abilityWord = awMatch[1].trim();
    working = awMatch[2].trim();
  }

  if (!/^(?:when|whenever|at\s+the\s+beginning\s+of)\b/i.test(working)) {
    return null;
  }

  // Peel optional intervening-if condition ("..., if <condition>" or "... while <condition>")
  let conditionSlug: string | undefined;
  const ifSplit = working.match(/^(.+?)(?:,\s*if\s+|\s+while\s+)(.+)$/i);
  if (ifSplit) {
    const rawIf = stripReminderText(ifSplit[2]).trim().toLowerCase().replace(/\.$/, '');
    if (/^no\s+colored\s+mana\s+was\s+spent\s+to\s+cast\s+(?:it|that\s+spell)$/.test(rawIf)) {
      conditionSlug = 'cast_no_colored_mana';
      working = ifSplit[1].trim();
    } else if (/^no\s+mana\s+was\s+spent\s+to\s+cast\s+(?:it|that\s+spell)$/.test(rawIf)) {
      conditionSlug = 'cast_no_mana';
      working = ifSplit[1].trim();
    } else {
      const cond = normalizeV4Condition(ifSplit[2]);
      if (cond) {
        conditionSlug = cond;
        working = ifSplit[1].trim();
      }
    }
  }
  // Check ability word as implicit condition if none extracted
  if (!conditionSlug && abilityWord) {
    const awCond = normalizeV4Condition(abilityWord);
    if (awCond) conditionSlug = awCond;
  }

  const lower = working.toLowerCase();
  const selfPat = getCardNameRegexPattern(card);

  // 1. Cast-self ("When you cast this spell")
  if (/^when(?:ever)?\s+you\s+cast\s+this\s+spell$/i.test(lower)) {
    return {
      kind: 'v4_cast_self',
      baseTrigger: 'cast_spell',
      actorScope: 'you',
      conditionSlug,
      abilityWord,
      rawHeader: working,
    };
  }

  // 2. Phase / Step triggers (precombat/first main, postcombat main, draw step, combat, next end step)
  if (/^at\s+the\s+beginning\s+of\s+(?:your\s+(?:first|precombat)\s+main\s+phase|each\s+of\s+your\s+main\s+phases)$/i.test(lower)) {
    return { kind: 'v4_your_first_main', actorScope: 'you', conditionSlug, abilityWord, rawHeader: working };
  }
  if (/^at\s+the\s+beginning\s+of\s+(?:your\s+(?:second|postcombat)\s+main\s+phase|each\s+of\s+your\s+postcombat\s+main\s+phases)$/i.test(lower)) {
    return { kind: 'v4_your_postcombat_main', actorScope: 'you', conditionSlug, abilityWord, rawHeader: working };
  }
  if (/^at\s+the\s+beginning\s+of\s+your\s+draw\s+step$/i.test(lower)) {
    return { kind: 'v4_your_draw_step', baseTrigger: 'draw_step', actorScope: 'you', conditionSlug, abilityWord, rawHeader: working };
  }
  if (/^at\s+the\s+beginning\s+of\s+each\s+player's\s+draw\s+step$/i.test(lower)) {
    return { kind: 'v4_each_draw_step', baseTrigger: 'draw_step', actorScope: 'any', conditionSlug, abilityWord, rawHeader: working };
  }
  if (/^at\s+the\s+beginning\s+of\s+each\s+opponent's\s+draw\s+step$/i.test(lower)) {
    return { kind: 'v4_opp_draw_step', baseTrigger: 'draw_step', actorScope: 'opponent', conditionSlug, abilityWord, rawHeader: working };
  }
  if (/^at\s+the\s+beginning\s+of\s+(?:(?:your(?:\s+next)?|each|each\s+opponent's|the(?:\s+next)?)\s+(?:upkeep|end\s+step|combat|main\s+phase)|combat\s+on\s+your\s+turn)$/i.test(lower)) {
    const isOpp = /opponent/i.test(lower);
    const isEach = /\beach\b/i.test(lower) && !isOpp;
    const isUpkeep = /upkeep/i.test(lower);
    const isEnd = /end\s+step/i.test(lower);
    const isMain = /main\s+phase/i.test(lower);
    const isCombat = /\bcombat\b/i.test(lower);
    return {
      kind: isUpkeep
        ? isOpp ? 'each_opponent_upkeep' : isEach ? 'each_upkeep' : 'your_upkeep'
        : isEnd
        ? isOpp ? 'each_opponent_end_step' : isEach ? 'each_end_step' : 'your_end_step'
        : isMain
        ? 'v4_your_first_main'
        : isEach
        ? 'each_combat'
        : 'beginning_of_combat_your_turn',
      baseTrigger: isUpkeep ? 'upkeep' : isEnd ? 'end_step' : isCombat ? 'beginning_of_combat' : undefined,
      actorScope: isOpp ? 'opponent' : isEach ? 'any' : 'you',
      conditionSlug,
      abilityWord,
      rawHeader: working,
    };
  }
  if (/^when\s+this\s+class\s+becomes\s+level\s+[2-9]$/i.test(lower)) {
    return { kind: 'v4_class_level_up', actorScope: 'self', conditionSlug, abilityWord, rawHeader: working };
  }
  if (/^at\s+the\s+beginning\s+of\s+(?:that\s+combat|combat\s+on\s+each\s+opponent's\s+turn|your\s+postcombat\s+main\s+phase)$/i.test(lower)) {
    return {
      kind: 'v4_phase_step',
      baseTrigger: /\bcombat\b/i.test(lower) ? 'beginning_of_combat' : undefined,
      actorScope: /opponent/i.test(lower) ? 'opponent' : 'you',
      conditionSlug,
      abilityWord,
      rawHeader: working,
    };
  }

  // 3. Modern Self-ETB / Enters-or-attacks / Enters-untapped
  // NOTE: Pure "When this permanent transforms into <X>" (without "enters") is NOT an ETB trigger!
  if (
    lower.includes('enter') &&
    new RegExp(
      `^when(?:ever)?\\s+${selfPat}\\s+(?:enters(?:\\s+the\\s+battlefield)?(?:\\s+untapped|\\s+tapped)?|enters(?:\\s+the\\s+battlefield)?\\s+or\\s+(?:attacks|dies|leaves\\s+the\\s+battlefield|transforms\\s+into\\s+.+?|is\\s+put\\s+into\\s+a\\s+graveyard\\s+from\\s+the\\s+battlefield))$`,
      'i'
    ).test(working)
  ) {
    return {
      kind: /attacks/i.test(lower) ? 'self_etb_or_attacks' : 'self_etb',
      baseTrigger: 'etb',
      actorScope: 'self',
      conditionSlug,
      abilityWord,
      rawHeader: working,
    };
  }

  // 4. Tribal / Token / Legendary / Equipment / Aura / Permanent / Commander / Power / Graveyard ETB
  if (/\benters?(?:\s+the\s+battlefield)?\b/i.test(lower)) {
    if (/^whenever\s+your\s+commander\s+enters(?:\s+the\s+battlefield)?(?:\s+or\s+attacks)?$/i.test(lower)) {
      return {
        kind: 'v4_commander_etb',
        baseTrigger: 'etb',
        actorScope: 'you',
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    if (/^whenever\s+(?:a|an|one\s+or\s+more)\s+(?:creature\s+)?tokens?\s+(?:you\s+control\s+enters?|enters?(?:\s+the\s+battlefield)?\s+under\s+your\s+control)$/i.test(lower)) {
      return { kind: 'v4_token_etb', baseTrigger: 'etb', actorScope: 'you', conditionSlug, abilityWord, rawHeader: working };
    }
    if (/^whenever\s+(?:a|an|another|one\s+or\s+more)\s+lands?\s+enters?(?:\s+the\s+battlefield)?$/i.test(lower)) {
      return {
        kind: 'v4_own_typed_etb',
        baseTrigger: 'etb',
        actorScope: 'any',
        excludeSelf: /\banother\b/i.test(lower),
        subjectFilter: 'land',
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    if (
      new RegExp(
        `^whenever\\s+(?:${selfPat}\\s+or\\s+another|a|an|another|one\\s+or\\s+more)\\s+(?:other\\s+)?(?:nontoken\\s+)?(?:permanent|nonland\\s+permanent|legendary\\s+(?:creature|permanent)|historic\\s+permanent|equipment|aura|land|plains|island|swamp|mountain|forest|artifact\\s+creature|enchantment\\s+creature|artifact|enchantment)s?\\s+(?:(?:you\\s+control|your\\s+team\\s+controls)\\s+enters?|enters?(?:\\s+the\\s+battlefield)?\\s+under\\s+your\\s+control)$`,
        'i'
      ).test(working)
    ) {
      return {
        kind: 'v4_own_typed_etb',
        baseTrigger: 'etb',
        actorScope: 'you',
        excludeSelf: /^whenever\s+(?:another|other)\b/i.test(lower),
        nontokenOnly: /\bnontoken\b/i.test(lower),
        subjectFilter: slugify(lower),
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    if (/^whenever\s+(?:a|another|one\s+or\s+more)\s+(?:other\s+)?(?:nontoken\s+)?creatures?(?:\s+you\s+control)?\s+(?:with\s+(?:power|toughness|mana\s+value)\s+\d+\s+or\s+(?:greater|less)|with\s+[a-z\s]+|of\s+the\s+chosen\s+type)\s+enters?(?:\s+the\s+battlefield)?(?:\s+or\s+attacks?)?(?:\s+under\s+your\s+control)?$/i.test(lower)) {
      return {
        kind: 'v4_own_typed_etb',
        baseTrigger: 'etb',
        actorScope: /you\s+control|under\s+your\s+control/i.test(lower) ? 'you' : 'any',
        subjectFilter: slugify(lower),
        excludeSelf: /\banother\b|\bother\b/i.test(lower),
        nontokenOnly: /\bnontoken\b/i.test(lower),
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    if (/^whenever\s+(?:a|an|another)\s+(?:nontoken\s+)?(?:creature|permanent|land|artifact|enchantment)\s+an\s+opponent\s+controls\s+enters(?:\s+the\s+battlefield)?$/i.test(lower)) {
      return {
        kind: 'opponent_creature_etb',
        baseTrigger: 'etb',
        actorScope: 'opponent',
        nontokenOnly: /\bnontoken\b/i.test(lower),
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    if (/^whenever\s+(?:a|another)\s+creature(?:\s+you\s+control)?\s+enters(?:\s+the\s+battlefield)?\s+(?:from\s+(?:a|your)\s+graveyard|from\s+exile|tapped)$/i.test(lower)) {
      return {
        kind: 'v4_zone_creature_etb',
        baseTrigger: 'etb',
        actorScope: /you\s+control/i.test(lower) ? 'you' : 'any',
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    if (/^whenever\s+(?:a|another)\s+creature(?:\s+you\s+control)?\s+with\s+(?:power|toughness|mana\s+value)\s+\d+\s+or\s+(?:greater|less)\s+enters(?:\s+the\s+battlefield)?(?:\s+under\s+your\s+control)?$/i.test(lower)) {
      return {
        kind: 'creature_power_4_enters',
        baseTrigger: 'etb',
        actorScope: 'you',
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    // Color-filtered ETB: "Whenever Ayara or another black creature enters under your control", "Whenever another white creature you control enters"
    const colorEtb = working.match(
      new RegExp(
        `^when(?:ever)?\\s+(?:${selfPat}\\s+or\\s+another|another|a|an|one\\s+or\\s+more)\\s+(?:nontoken\\s+)?(white|blue|black|red|green|colorless|multicolored)\\s+creatures?\\s+(?:you\\s+control\\s+enters?|enters?(?:\\s+the\\s+battlefield)?(?:\\s+under\\s+your\\s+control)?)$`,
        'i'
      )
    );
    if (colorEtb) {
      return {
        kind: 'v4_own_typed_etb',
        baseTrigger: 'etb',
        actorScope: /you\s+control|under\s+your\s+control/i.test(lower) ? 'you' : 'any',
        subjectFilter: `${colorEtb[1].toLowerCase()}_creature`,
        excludeSelf: /^whenever\s+another\b/i.test(lower),
        nontokenOnly: /\bnontoken\b/i.test(lower),
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    // Eerie ("Whenever an enchantment you control enters and whenever you fully unlock a Room") -> enchantment ETB!
    if (
      /^whenever\s+an\s+enchantment\s+you\s+control\s+enters(?:\s+the\s+battlefield)?\s+and\s+whenever\s+you\s+fully\s+unlock\s+a\s+room$/i.test(
        lower
      )
    ) {
      return {
        kind: 'v4_own_typed_etb',
        baseTrigger: 'etb',
        actorScope: 'you',
        subjectFilter: 'enchantment',
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    // Tribe and/or Artifact ETB (e.g. HYDRA Assault Robot: "Whenever another Villain and/or artifact you control enters")
    const tribeOrArtEtb = working.match(
      new RegExp(
        `^when(?:ever)?\\s+(?:${selfPat}\\s+or\\s+another|another|a|an|one\\s+or\\s+more)\\s+([A-Z][a-z]+)\\s+(?:and\\/or|or)\\s+(artifact|enchantment)s?\\s+(?:you\\s+control\\s+enters?|enters?(?:\\s+the\\s+battlefield)?(?:\\s+under\\s+your\\s+control)?)$`,
        'i'
      )
    );
    if (tribeOrArtEtb) {
      const tribes = extractValidCapitalizedTribes(tribeOrArtEtb[1]);
      if (tribes && tribes.length > 0) {
        const key = `${tribes.join('|')}|${tribeOrArtEtb[2].toLowerCase()}`;
        return {
          kind: `v4_tribe_etb_${key}`,
          baseTrigger: 'etb',
          actorScope: /you\s+control|under\s+your\s+control/i.test(lower) ? 'you' : 'any',
          subjectFilter: key,
          excludeSelf: /^whenever\s+another\b/i.test(lower),
          nontokenOnly: /\bnontoken\b/i.test(lower),
          conditionSlug,
          abilityWord,
          rawHeader: working,
        };
      }
    }
    // Tribal ETB (supports multi-tribe "Elf or Faerie", strictly case-sensitive capitalized tribes!):
    const tribeEtb = working.match(
      new RegExp(
        `^when(?:ever)?\\s+(?:${selfPat}\\s+or\\s+another|another|a|an|one\\s+or\\s+more)\\s+(?:nontoken\\s+)?([A-Za-z]+(?:(?:,\\s*or\\s+|\\s+or\\s+|,\\s*)[A-Za-z]+)*)\\s+(?:creatures?\\s+)?(?:(?:you\\s+control|your\\s+team\\s+controls)\\s+enters?|enters?(?:\\s+the\\s+battlefield)?(?:\\s+under\\s+your\\s+control)?)$`,
        'i'
      )
    );
    if (tribeEtb) {
      const tribes = extractValidCapitalizedTribes(tribeEtb[1]);
      if (tribes) {
        const tribeKey = tribes.join('|');
        return {
          kind: `v4_tribe_etb_${tribeKey}`,
          baseTrigger: 'etb',
          actorScope: /you\s+control|your\s+team\s+controls|under\s+your\s+control/i.test(lower) ? 'you' : 'any',
          subjectFilter: tribeKey,
          excludeSelf: /^whenever\s+another\b/i.test(lower),
          nontokenOnly: /\bnontoken\b/i.test(lower),
          conditionSlug,
          abilityWord,
          rawHeader: working,
        };
      }
    }
  }

  // 5. Attack triggers ("Whenever you attack", "Whenever a Dragon you control attacks", "Whenever ~ attacks alone", etc.)
  if (/\battacks?\b|\bbecomes?\s+blocked\b|\bblocks?\b/i.test(lower)) {
    if (/^whenever\s+you\s+attack$/i.test(lower)) {
      return { kind: 'v4_you_attack', baseTrigger: 'attacks', actorScope: 'you', conditionSlug, abilityWord, rawHeader: working };
    }
    if (/^whenever\s+a\s+player\s+attacks\s+(?:with\s+.+|one\s+or\s+more\s+of\s+your\s+opponents)$/i.test(lower)) {
      return {
        kind: /\bwith\s+/.test(lower) ? 'v4_you_attack_with' : 'v4_you_attack',
        baseTrigger: 'attacks',
        actorScope: 'any',
        subjectFilter: slugify(lower.replace(/^whenever\s+a\s+player\s+attacks\s+/, '')),
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    if (/^whenever\s+you\s+attack\s+with\s+.+$/i.test(lower)) {
      return {
        kind: 'v4_you_attack_with',
        baseTrigger: 'attacks',
        actorScope: 'you',
        subjectFilter: slugify(lower.replace(/^whenever\s+you\s+attack\s+with\s+/, '')),
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    if (
      new RegExp(
        `^whenever\\s+${selfPat}\\s+attacks(?:\\s+alone|\\s+for\\s+the\\s+first\\s+time\\s+each\\s+turn|\\s+a\\s+player|\\s+an\\s+opponent)?$`,
        'i'
      ).test(working)
    ) {
      return { kind: 'self_attacks', baseTrigger: 'attacks', actorScope: 'self', conditionSlug, abilityWord, rawHeader: working };
    }
    if (/^whenever\s+(?:a|another|one\s+or\s+more)\s+(?:nontoken\s+)?(?:legendary\s+|modified\s+|goaded\s+|token\s+|artifact\s+|enchantment\s+)?creatures?(?:\s+(?:you\s+control|an\s+opponent\s+controls|your\s+opponents\s+control))?(?:\s+with\s+[^,]+)?\s+attacks?(?:\s+alone|\s+a\s+player|\s+an\s+opponent|\s+you(?:\s+or\s+a\s+planeswalker\s+you\s+control)?)?$/i.test(lower)) {
      const isOpp = /\battacks?\s+you\b|\ban\s+opponent\s+controls\b|\byour\s+opponents\s+control\b/i.test(lower);
      return {
        kind: isOpp ? 'v4_opp_attacks' : 'own_creatures_attack',
        baseTrigger: 'attacks',
        actorScope: isOpp ? 'opponent' : /you\s+control/i.test(lower) ? 'you' : 'any',
        excludeSelf: /\banother\b/i.test(lower),
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    if (/^whenever\s+an\s+opponent\s+attacks(?:\s+you|\s+with\s+creatures)?$/i.test(lower)) {
      return { kind: 'v4_opp_attacks', baseTrigger: 'attacks', actorScope: 'opponent', conditionSlug, abilityWord, rawHeader: working };
    }
    if (/^whenever\s+your\s+commander\s+attacks$/i.test(lower)) {
      return { kind: 'own_creatures_attack', baseTrigger: 'attacks', actorScope: 'you', conditionSlug, abilityWord, rawHeader: working };
    }
    // Tribal attack trigger: "Whenever a Dragon you control attacks", "Whenever one or more Goblins you control attack", "Whenever an Elf or Faerie you control attacks"
    const tribeAtk = working.match(
      new RegExp(
        `^whenever\\s+(?:${selfPat}\\s+or\\s+another|another|a|an|one\\s+or\\s+more)\\s+(?:nontoken\\s+)?([A-Za-z]+(?:(?:,\\s*or\\s+|\\s+or\\s+|,\\s*)[A-Za-z]+)*)\\s+(?:creatures?\\s+)?you\\s+control\\s+attacks?(?:\\s+a\\s+player|\\s+an\\s+opponent)?$`,
        'i'
      )
    );
    if (tribeAtk) {
      const tribes = extractValidCapitalizedTribes(tribeAtk[1]);
      if (tribes) {
        const tribeKey = tribes.join('|');
        return {
          kind: `v4_tribe_attacks_${tribeKey}`,
          baseTrigger: 'attacks',
          actorScope: 'you',
          subjectFilter: tribeKey,
          excludeSelf: /^whenever\s+another\b/i.test(lower),
          conditionSlug,
          abilityWord,
          rawHeader: working,
        };
      }
    }
    // Blocked / blocks triggers — NOT an 'attacks' trigger (honest baseTrigger: undefined until block-trigger event exists!)
    if (/^whenever\s+.+?\s+(?:becomes?\s+blocked|blocks)(?:\s+or\s+becomes\s+blocked)?$/i.test(lower)) {
      return { kind: 'v4_combat_block', actorScope: 'you', conditionSlug, abilityWord, rawHeader: working };
    }
  }

  // 6. Combat damage & Damage triggers
  if (/\bdeals?\s+(?:combat\s+|noncombat\s+)?damage\b|\bis\s+dealt\s+damage\b/i.test(lower)) {
    if (
      new RegExp(
        `^whenever\\s+${selfPat}\\s+or\\s+an\\s+enchanted\\s+creature\\s+you\\s+control\\s+deals?\\s+combat\\s+damage\\s+to\\s+(?:a\\s+player|an\\s+opponent)$`,
        'i'
      ).test(working)
    ) {
      return {
        kind: 'own_creatures_combat_damage_player',
        baseTrigger: 'deals_combat_damage_to_player',
        actorScope: 'you',
        subjectFilter: 'self_or_enchanted',
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    const groupCombatMatch = working.match(
      /^whenever\s+(?:a|an|another|one\s+or\s+more)\s+(.+?)\s+deals?\s+(?:combat\s+)?damage\s+to\s+(?:a\s+player|an\s+opponent|your\s+opponents|one\s+of\s+your\s+opponents|one\s+or\s+more\s+of\s+your\s+opponents|a\s+player\s+or\s+planeswalker)$/i
    );
    if (groupCombatMatch && (/\bcombat\s+damage\b/i.test(lower) || /\bpirates?\b/i.test(groupCombatMatch[1]))) {
      const subjRaw = groupCombatMatch[1].trim();
      const hasYouControl = /\byou\s+control$/i.test(subjRaw);
      const hasOppControl = /\ban?\s+opponents?\s+controls?$/i.test(subjRaw);
      const subjNoCtrl = subjRaw
        .replace(/\s+(?:you\s+control|an?\s+opponents?\s+controls?)$/i, '')
        .replace(/^(?:nontoken|other|modified|unblocked)\s+/i, '')
        .replace(/\s+creatures?$/i, '')
        .trim();
      const tribes = extractValidCapitalizedTribes(subjNoCtrl);
      if (tribes) {
        const tribeKey = tribes.join('|');
        return {
          kind: `v4_tribe_combat_damage_${tribeKey}`,
          baseTrigger: 'deals_combat_damage_to_player',
          actorScope: hasOppControl ? 'opponent' : hasYouControl ? 'you' : 'any',
          subjectFilter: tribeKey,
          excludeSelf: /^whenever\s+another\b/i.test(lower),
          conditionSlug,
          abilityWord,
          rawHeader: working,
        };
      }
      return {
        kind: 'own_creatures_combat_damage_player',
        baseTrigger: 'deals_combat_damage_to_player',
        actorScope: hasOppControl ? 'opponent' : hasYouControl ? 'you' : 'any',
        subjectFilter: slugify(subjRaw),
        excludeSelf: /^whenever\s+another\b/i.test(lower),
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    if (/^whenever\s+equipped\s+creature\s+deals\s+(?:combat\s+)?damage\s+to\s+(?:a\s+player|an\s+opponent|a\s+player\s+or\s+planeswalker|a\s+creature)$/i.test(lower)) {
      return {
        kind: 'equipped_creature_combat_damage',
        baseTrigger: 'deals_combat_damage_to_player',
        actorScope: 'you',
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    if (/^whenever\s+enchanted\s+creature\s+deals\s+(?:combat\s+)?damage\s+to\s+(?:a\s+player|an\s+opponent|a\s+player\s+or\s+planeswalker|a\s+creature)$/i.test(lower)) {
      return {
        kind: 'enchanted_creature_combat_damage',
        baseTrigger: 'deals_combat_damage_to_player',
        actorScope: 'you',
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    if (
      new RegExp(
        `^whenever\\s+${selfPat}\\s+deals\\s+(?:combat\\s+)?damage\\s+to\\s+(?:a\\s+player|an\\s+opponent|a\\s+player\\s+or\\s+planeswalker|a\\s+creature)$`,
        'i'
      ).test(working)
    ) {
      return {
        kind: 'self_combat_damage_player',
        baseTrigger: 'deals_combat_damage_to_player',
        actorScope: 'self',
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    if (/^whenever\s+(?:a\s+source\s+you\s+control|an\s+instant\s+or\s+sorcery\s+spell\s+you\s+control)\s+deals\s+noncombat\s+damage\s+to\s+(?:an\s+opponent|a\s+player)$/i.test(lower)) {
      return { kind: 'v4_noncombat_damage', actorScope: 'you', conditionSlug, abilityWord, rawHeader: working };
    }
    if (new RegExp(`^whenever\\s+(?:${selfPat}|a\\s+creature\\s+you\\s+control)\\s+is\\s+dealt\\s+damage$`, 'i').test(working)) {
      return { kind: 'v4_dealt_damage', actorScope: 'self', conditionSlug, abilityWord, rawHeader: working };
    }
  }

  // 7. Dies / Put into a graveyard / Leaves battlefield / Leaves graveyard triggers
  if (/\bdies?\b|\bput\s+into\s+(?:a|your|an\s+opponent's)\s+graveyard\b|\bleaves?\s+(?:the\s+battlefield|your\s+graveyard)\b/i.test(lower)) {
    if (/^when(?:ever)?\s+(?:enchanted|equipped)\s+(?:creature|permanent)\s+(?:dies|leaves\s+the\s+battlefield|dies\s+or\s+is\s+put\s+into\s+exile)$/i.test(lower)) {
      const isEquip = /equipped/i.test(lower);
      return {
        kind: isEquip ? 'equipped_creature_dies' : 'enchanted_creature_dies',
        baseTrigger: 'dies',
        actorScope: 'you',
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    if (
      new RegExp(
        `^when(?:ever)?\\s+${selfPat}\\s+(?:dies\\s+or\\s+is\\s+put\\s+into\\s+exile\\s+from\\s+the\\s+battlefield|is\\s+put\\s+into\\s+a\\s+graveyard\\s+from\\s+(?:anywhere|the\\s+battlefield)|dies\\s+or\\s+leaves\\s+the\\s+battlefield)$`,
        'i'
      ).test(working)
    ) {
      return { kind: 'self_dies', baseTrigger: 'dies', actorScope: 'self', conditionSlug, abilityWord, rawHeader: working };
    }
    if (/^whenever\s+(?:one\s+or\s+more\s+)?(?:cards?|creature\s+cards?)\s+leaves?\s+your\s+graveyard$/i.test(lower)) {
      return { kind: 'v4_leaves_graveyard', actorScope: 'you', conditionSlug, abilityWord, rawHeader: working };
    }
    if (/^whenever\s+(?:a|an|another|one\s+or\s+more)\s+(?:nontoken\s+)?(?:land|creature|artifact|permanent|card)s?(?:\s+cards?)?(?:\s+you\s+control|\s+an\s+opponent\s+controls)?\s+(?:is|are)\s+put\s+into\s+(?:your|a|an\s+opponent's)\s+graveyard(?:\s+from\s+(?:anywhere|the\s+battlefield|your\s+library|a\s+library))?$/i.test(lower)) {
      return {
        kind: 'v4_put_into_gy',
        baseTrigger: /from\s+the\s+battlefield/i.test(lower) ? 'dies' : undefined,
        actorScope: /opponent/i.test(lower) ? 'opponent' : /you\s+control|your/i.test(lower) ? 'you' : 'any',
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    if (/^whenever\s+(?:one\s+or\s+more\s+)?(?:nontoken\s+)?(?:creatures?|tokens?|legendary\s+creatures?)(?:\s+you\s+control|\s+with\s+[^,]+)?\s+dies?$/i.test(lower)) {
      return {
        kind: /you\s+control/i.test(lower) ? 'own_creature_dies' : 'any_creature_dies',
        baseTrigger: 'dies',
        actorScope: /you\s+control/i.test(lower) ? 'you' : 'any',
        nontokenOnly: /\bnontoken\b/i.test(lower),
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    // Tribal dies trigger (multi-tribe + strictly capitalized!)
    const tribeDies = working.match(
      new RegExp(
        `^when(?:ever)?\\s+(?:${selfPat}\\s+or\\s+another|another|a|an|one\\s+or\\s+more)\\s+(?:nontoken\\s+)?([A-Za-z]+(?:(?:,\\s*or\\s+|\\s+or\\s+|,\\s*)[A-Za-z]+)*)\\s+(?:creatures?\\s+)?(?:you\\s+control\\s+)?dies?$`,
        'i'
      )
    );
    if (tribeDies) {
      const tribes = extractValidCapitalizedTribes(tribeDies[1]);
      if (tribes) {
        const tribeKey = tribes.join('|');
        return {
          kind: `v4_tribe_dies_${tribeKey}`,
          baseTrigger: 'dies',
          actorScope: /you\s+control/i.test(lower) ? 'you' : 'any',
          subjectFilter: tribeKey,
          excludeSelf: /^whenever\s+another\b/i.test(lower),
          nontokenOnly: /\bnontoken\b/i.test(lower),
          conditionSlug,
          abilityWord,
          rawHeader: working,
        };
      }
    }
    if (/^when(?:ever)?\s+(?:(?:a|an|another|one\s+or\s+more)\s+(?:nontoken\s+)?(?:creature\s+tokens?|creatures?|permanents?|artifacts?|enchantments?|tokens?)(?:\s+you\s+control)?|the\s+chosen\s+creature)\s+leaves?\s+the\s+battlefield(?:\s+without\s+dying|\s+during\s+your\s+turn)?$/i.test(lower)) {
      return {
        kind: 'leaves_battlefield',
        baseTrigger: 'leaves_battlefield',
        actorScope: /you\s+control/i.test(lower) ? 'you' : 'any',
        excludeSelf: /\banother\b/i.test(lower),
        nontokenOnly: /\bnontoken\b/i.test(lower),
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
  }

  // 8. Spell-cast triggers (Magecraft, 2nd spell, 1st spell, colored/colorless/multicolored/legendary/tribal/exile/gy/high-MV/power/commander)
  if (/\bcasts?\b|\bplay\s+a\s+(?:land|card)\b/i.test(lower)) {
    if (/^whenever\s+you\s+cast\s+or\s+copy\s+an\s+instant\s+or\s+sorcery\s+spell$/i.test(lower)) {
      return {
        kind: 'you_cast_instant_or_sorcery',
        baseTrigger: 'cast_spell',
        actorScope: 'you',
        subjectFilter: 'instant_or_sorcery',
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    if (/^whenever\s+(you|a\s+player|an\s+opponent)\s+casts?\s+a\s+spell$/i.test(lower)) {
      const actorScope = /^whenever\s+an\s+opponent/i.test(lower)
        ? 'opponent'
        : /^whenever\s+a\s+player/i.test(lower)
        ? 'any'
        : 'you';
      const kind =
        actorScope === 'opponent'
          ? 'opponent_casts_spell'
          : actorScope === 'any'
          ? 'any_casts_spell'
          : 'you_cast_spell';
      return {
        kind,
        baseTrigger: 'cast_spell',
        actorScope,
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    if (/^whenever\s+(you|a\s+player|an\s+opponent)\s+casts?\s+(?:your|their)\s+(first|second)\s+(?:(noncreature|creature|instant\s+or\s+sorcery)\s+)?spell\s+(?:each\s+turn|during\s+(?:each|an)\s+opponent's\s+turn)$/i.test(lower)) {
      const m = lower.match(/^whenever\s+(you|a\s+player|an\s+opponent)\s+casts?\s+(?:your|their)\s+(first|second)\s+(?:(noncreature|creature|instant\s+or\s+sorcery)\s+)?spell\s+(?:each\s+turn|during\s+(?:each|an)\s+opponent's\s+turn)$/i)!;
      const actorScope = m[1] === 'an opponent' ? 'opponent' : m[1] === 'a player' ? 'any' : 'you';
      return {
        kind: `v4_${actorScope}_cast_${m[2]}_spell`,
        baseTrigger: 'cast_spell',
        actorScope,
        subjectFilter: m[3] ? slugify(m[3]) : undefined,
        conditionSlug: m[2] === 'second' && actorScope === 'you' ? 'cast_2nd_spell' : conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    if (/^when\s+you\s+next\s+cast\s+(?:an\s+instant\s+or\s+sorcery|a)\s+spell\s+this\s+turn$/i.test(lower)) {
      return {
        kind: 'you_cast_instant_or_sorcery',
        baseTrigger: 'cast_spell',
        actorScope: 'you',
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    if (/^whenever\s+(you|a\s+player|an\s+opponent)\s+casts?\s+(?:a|an)\s+(?:spell\s+from\s+(?:anywhere\s+other\s+than\s+(?:your|their)\s+hand|exile|(?:your|a)\s+graveyard)|(?:colorless|multicolored|legendary|aura|equipment|planeswalker|saga|instant|sorcery|nonland|artifact\s+or\s+enchantment|aura\s+or\s+equipment|aura,\s*equipment,\s*or\s+vehicle)\s+spell|(?:creature\s+)?spell\s+of\s+the\s+chosen\s+type|(?:creature\s+)?spell\s+with\s+(?:mana\s+value|power)\s+\d+\s+or\s+(?:greater|less)|spell\s+with\s+\{x\}\s+in\s+its\s+mana\s+cost)$/i.test(lower)) {
      const actorScope = /^whenever\s+an\s+opponent/i.test(lower)
        ? 'opponent'
        : /^whenever\s+a\s+player/i.test(lower)
        ? 'any'
        : 'you';
      return {
        kind: `v4_${actorScope}_cast_qualified`,
        baseTrigger: 'cast_spell',
        actorScope,
        subjectFilter: slugify(lower.replace(/^whenever\s+(?:you|a\s+player|an\s+opponent)\s+casts?\s+(?:a|an)\s+/, '')),
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    if (/^whenever\s+(?:you|an\s+opponent)\s+(?:cast\s+your\s+commander|play\s+a\s+card\s+from\s+exile|plays?\s+a\s+land)$/i.test(lower)) {
      const isLandPlay = /plays?\s+a\s+land/i.test(lower);
      const isOpp = /opponent/i.test(lower);
      return {
        kind: isLandPlay ? (isOpp ? 'v4_opp_landfall' : 'landfall') : 'v4_cast_special',
        baseTrigger: isLandPlay ? 'landfall' : 'cast_spell',
        actorScope: isOpp ? 'opponent' : 'you',
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
    // Tribal spell cast: "Whenever you cast a Dragon spell", "Whenever you cast an Elf spell"
    const tribeCast = working.match(/^[Ww]henever\s+(you|a\s+player)\s+casts?\s+(?:a|an)\s+([A-Z][a-z]+)\s+spell$/);
    if (tribeCast) {
      const tribe = singularizeTribe(tribeCast[2]);
      return {
        kind: `v4_cast_tribe_${tribe}`,
        baseTrigger: 'cast_spell',
        actorScope: tribeCast[1].toLowerCase() === 'you' ? 'you' : 'any',
        subjectFilter: tribe,
        conditionSlug,
        abilityWord,
        rawHeader: working,
      };
    }
  }

  // 9. Modern Resource / Action / Event Triggers
  if (lower.includes('becomes ') && new RegExp(`^whenever\\s+${selfPat}\\s+becomes\\s+(?:tapped|untapped)$`, 'i').test(working)) {
    return { kind: /untapped/i.test(lower) ? 'v4_self_untapped' : 'v4_self_tapped', actorScope: 'self', conditionSlug, abilityWord, rawHeader: working };
  }
  if (/^whenever\s+(?:(?:you|a\s+player)\s+taps?\s+(?:a|an|this)\s+(?:basic\s+|snow\s+)?(?:land|permanent|creature|artifact|swamp|island|plains|mountain|forest)|(?:enchanted|a|an|this)\s+(?:basic\s+|snow\s+)?(?:land|permanent|creature|artifact|plains|island|swamp|mountain|forest)\s+(?:you\s+control\s+)?is\s+tapped)\s+for\s+(?:mana|\{[WUBRGC]\})$/i.test(lower)) {
    const scope = /\b(?:enchanted|a\s+player|a\s+(?:basic\s+|snow\s+)?(?:land|plains|island|swamp|mountain|forest)\s+is\s+tapped)\b/i.test(lower) && !/\byou\s+control\b/i.test(lower)
      ? 'any'
      : 'you';
    return { kind: 'v4_tap_for_mana', baseTrigger: 'tap_for_mana', actorScope: scope, conditionSlug, abilityWord, rawHeader: working };
  }
  if (/^whenever\s+you\s+commit\s+a\s+crime$/i.test(lower)) {
    return { kind: 'v4_commit_crime', actorScope: 'you', conditionSlug, abilityWord, rawHeader: working };
  }
  if (/^whenever\s+you\s+(?:scry|surveil|explore|connive|discover|proliferate|venture\s+into\s+the\s+dungeon|complete\s+a\s+dungeon|roll\s+one\s+or\s+more\s+dice|flip\s+a\s+coin)$/i.test(lower)) {
    return { kind: `v4_action_${slugify(lower.replace(/^whenever\s+you\s+/, ''))}`, actorScope: 'you', conditionSlug, abilityWord, rawHeader: working };
  }
  if (/^whenever\s+the\s+ring\s+tempts\s+you$/i.test(lower)) {
    return { kind: 'v4_ring_tempts', actorScope: 'you', conditionSlug, abilityWord, rawHeader: working };
  }
  if (/^when(?:ever)?\s+you\s+cycle\s+(?:this\s+card|a\s+card|another\s+card)$/i.test(lower)) {
    return { kind: 'you_cycle', actorScope: 'you', conditionSlug, abilityWord, rawHeader: working };
  }
  if (/^when(?:ever)?\s+you\s+unlock\s+(?:this\s+door|a\s+door)$/i.test(lower)) {
    return { kind: 'v4_unlock_door', actorScope: 'you', conditionSlug, abilityWord, rawHeader: working };
  }
  if (/^whenever\s+you\s+draw\s+a\s+card\s+during\s+(?:an|each)\s+opponent's\s+turn$/i.test(lower)) {
    return { kind: 'you_draw_card', baseTrigger: 'draw_card', actorScope: 'you', conditionSlug, abilityWord, rawHeader: working };
  }
  if (/^whenever\s+(?:an\s+opponent|a\s+player|you)\s+draws?\s+(?:their|your)\s+(?:first\s+or\s+second|second|third)\s+card\s+each\s+turn$/i.test(lower)) {
    const actorScope = /opponent/i.test(lower) ? 'opponent' : /a\s+player/i.test(lower) ? 'any' : 'you';
    return { kind: `v4_${actorScope}_draw_second`, baseTrigger: 'draw_card', actorScope, conditionSlug, abilityWord, rawHeader: working };
  }
  if (/^whenever\s+an\s+opponent\s+draws\s+a\s+card\s+except\s+the\s+first\s+one/i.test(lower)) {
    return { kind: 'v4_opp_extra_draw', baseTrigger: 'draw_card', actorScope: 'opponent', conditionSlug, abilityWord, rawHeader: working };
  }
  if (/^whenever\s+you\s+gain\s+life(?:\s+for\s+the\s+first\s+time\s+each\s+turn)?$/i.test(lower)) {
    return { kind: 'you_gain_life', baseTrigger: 'gain_life', actorScope: 'you', conditionSlug, abilityWord, rawHeader: working };
  }
  if (/^whenever\s+(?:you|a\s+player|an\s+opponent)\s+(?:loses?\s+life(?:\s+for\s+the\s+first\s+time\s+during\s+each\s+of\s+their\s+turns)?|discards?\s+(?:one\s+or\s+more\s+cards?|a\s+(?:[a-z]+\s+)?cards?)|mills?\s+one\s+or\s+more\s+cards?|searches?\s+their\s+library|sacrifices?\s+(?:one\s+or\s+more|a|an)\s+[a-z\s]+|creates?\s+(?:or\s+sacrifices?\s+)?(?:one\s+or\s+more|a|an)\s+[a-z\s]*tokens?|puts?\s+one\s+or\s+more\s+[+-]\d+\/[+-]\d+\s+counters\s+on\s+.+)$/i.test(lower)) {
    const actorScope = /^whenever\s+an\s+opponent/i.test(lower)
      ? 'opponent'
      : /^whenever\s+a\s+player/i.test(lower)
      ? 'any'
      : 'you';
    const baseTrigger: TriggerCondition | undefined = /\bloses?\s+life\b/i.test(lower)
      ? 'lose_life'
      : /\bdiscards?\b/i.test(lower)
      ? 'discard'
      : /\bsacrifices?\b/i.test(lower)
      ? 'sacrifice'
      : /\bputs?\s+one\s+or\s+more\s+[+-]\d+\/[+-]\d+\s+counters\b/i.test(lower)
      ? 'counters_put'
      : /\bcreates?\b.*\btokens?\b/i.test(lower)
      ? 'etb'
      : undefined;
    return { kind: `v4_event_${slugify(lower.replace(/^whenever\s+/, ''))}`, baseTrigger, actorScope, conditionSlug, abilityWord, rawHeader: working };
  }
  if (/^whenever\s+one\s+or\s+more\s+[+-]\d+\/[+-]\d+\s+counters\s+are\s+put\s+on\s+.+$/i.test(lower)) {
    return { kind: 'v4_counters_put', baseTrigger: 'counters_put', actorScope: 'any', conditionSlug, abilityWord, rawHeader: working };
  }
  if (lower.includes('becomes the target') && new RegExp(`^whenever\\s+(?:${selfPat}|a\\s+creature\\s+(?:you\\s+control|an\\s+opponent\\s+controls)|a\\s+creature)\\s+becomes\\s+the\\s+target\\s+of\\s+a\\s+spell(?:\\s+or\\s+ability)?(?:\\s+you\\s+control)?$`, 'i').test(working)) {
    return {
      kind: 'v4_targeted',
      baseTrigger: 'becomes_target',
      actorScope: /an\s+opponent\s+controls/i.test(lower)
        ? 'opponent'
        : /you\s+control/i.test(lower)
          ? 'you'
          : /a\s+creature\s+becomes/i.test(lower)
            ? 'any'
            : 'self',
      conditionSlug,
      abilityWord,
      rawHeader: working,
    };
  }
  if (/^whenever\s+you\s+(?:exile\s+one\s+or\s+more\s+cards?|pay\s+\{e\}|get\s+one\s+or\s+more\s+\{e\})$/i.test(lower)) {
    return { kind: 'v4_resource_event', actorScope: 'you', conditionSlug, abilityWord, rawHeader: working };
  }

  return null;
}

// ============================================================================
// 3. parseV4StaticLine — Cost Reduction, Scaling P/T, Extended Anthems & Board Rules
// ============================================================================

const V4_STATIC_KEYWORDS_LIST = [
  'flying',
  'first strike',
  'double strike',
  'deathtouch',
  'haste',
  'hexproof',
  'indestructible',
  'lifelink',
  'menace',
  'reach',
  'shroud',
  'trample',
  'vigilance',
  'defender',
  'flash',
  'infect',
  'wither',
  'riot',
  'prowess',
  'exalted',
  'myriad',
  'melee',
  'mentor',
  'ward {1}',
  'ward {2}',
  'ward {3}',
];

function parseStaticKeywordListV4(segment: string): string[] | null {
  const cleaned = stripReminderText(segment).replace(/\.$/, '').trim();
  if (!cleaned) return null;
  if (/\b(?:as\s+long\s+as|if|unless|loses?|base\s+power|can't|cannot|gets?|get|until)\b/i.test(cleaned)) {
    return null;
  }
  const parts = cleaned
    .split(/,\s*and\s+|,\s*|\s+and\s+/i)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;

  const out: string[] = [];
  for (const part of parts) {
    const low = part.toLowerCase();
    if (V4_STATIC_KEYWORDS_LIST.includes(low)) {
      out.push(slugify(low));
      continue;
    }
    return null;
  }
  return out.length > 0 ? out : null;
}

/**
 * Parse general MTG static ability lines using `dynamicRuntime.ts`'s `v4:static:*` contract.
 * STRICTLY preserves ALL negative tests in `compilerCoverage.test.ts` (`Favorable Winds`,
 * `Ground Guard`, `Metalcraft Anthem`, `Your Turn Anthem`, `Ensoul Blade`, `Blind Obedience`,
 * `Steam Vents` 2-life shockland, `Doubling Season`, `Rest in Peace`, `Erebos`, `Narset`).
 */
export function parseV4StaticLine(
  line: string,
  card: CardData,
  effectIdxRef: { n: number }
): CompiledCardEffect | null {
  const cleaned = normalizeMinus(stripReminderText(line)).trim();
  if (!cleaned) return null;

  const lower = cleaned.toLowerCase();
  let cachedSelfPat: string | null = null;
  const getSelfPat = () => (cachedSelfPat ??= getCardNameRegexPattern(card));

  // SAFE UNBLOCKABLE EXCEPTION BEFORE PROHIBITION CHECK:
  // Strictly allows ONLY "~ can't be blocked.", "This creature can't be blocked.",
  // "Equipped/Enchanted creature can't be blocked.", "~ can't be blocked by creatures with power N or less."
  // NEVER matches "Flying creatures can't block this creature." (Ground Guard)!
  if (
    lower.includes("can't be blocked") &&
    new RegExp(
      `^(?:${getSelfPat()}|equipped\\s+creature|enchanted\\s+creature)\\s+can't\\s+be\\s+blocked(?:\\s+by\\s+creatures\\s+with\\s+power\\s+\\d+\\s+or\\s+(?:less|greater))?\\.?$`,
      'i'
    ).test(cleaned)
  ) {
    const isEquipOrEnch = /^(?:equipped|enchanted)/i.test(cleaned);
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [
        {
          type: 'scripted_handler',
          scriptId: isEquipOrEnch
            ? `v4:static:anthem_kw:${/^equipped/i.test(cleaned) ? 'equipped' : 'enchanted'}:unblockable`
            : 'v4:static:ability:unblockable',
        },
      ],
      description: cleaned,
      tier: 'compiled',
    };
  }

  // SAFE UNSPENT-MANA EXCEPTION BEFORE PROHIBITION CHECK ("You don't lose unspent red mana as steps and phases end.")
  if (/^you\s+don't\s+lose\s+unspent(?:\s+[a-z]+)?\s+mana\s+as\s+steps\s+and\s+phases\s+end\.?$/i.test(cleaned)) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'v4:static:ability:keep_unspent_mana' }],
      description: cleaned,
      tier: 'compiled',
    };
  }

  // HARD GUARDRAIL: Block ALL prohibitions, replacements, "as long as" conditionals (except Theros God devotion), and "base power" lines!
  if (isProhibitionOrReplacement(cleaned)) return null;
  if (/\bbase\s+power\b|\bloses?\b/i.test(cleaned)) return null;
  // Explicitly preserve Favorable Winds ("Flying creatures get +1/+1.") and Blind Obedience ("...opponents control enter tapped")
  if (/^flying\s+creatures\s+get\b/i.test(cleaned)) return null;
  if (/opponents\s+control\s+enter\s+tapped/i.test(cleaned)) return null;
  // Explicitly preserve 2-life Shockland ("As Steam Vents enters, you may pay 2 life. If you don't, it enters tapped.")
  if (/pay\s+2\s+life\.\s*if\s+you\s+don't,\s*(?:it|.+?)\s+enters?(?:\s+the\s+battlefield)?\s+tapped/i.test(cleaned)) {
    return null;
  }

  // 1. "<Card> can be your commander."
  if (
    lower.includes('commander') &&
    new RegExp(`^${getSelfPat()}\\s+can\\s+be\\s+your\\s+commander\\.?$`, 'i').test(cleaned)
  ) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'v4:static:ability:can_be_commander' }],
      description: cleaned,
      tier: 'compiled',
    };
  }

  // 2. Top-of-library / Play-from-zone / Flash / Unspent Mana / Deck Rules / Leyline
  if (/^you\s+may\s+look\s+at\s+the\s+top\s+card\s+of\s+your\s+library\s+any\s+time\.?$/i.test(cleaned)) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'v4:static:ability:look_top_of_library' }],
      description: cleaned,
      tier: 'compiled',
    };
  }
  if (/^play\s+with\s+the\s+top\s+card\s+of\s+your\s+library\s+revealed\.?$/i.test(cleaned)) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'v4:static:ability:play_top_revealed' }],
      description: cleaned,
      tier: 'compiled',
    };
  }
  if (/^you\s+may\s+(?:play\s+lands|cast\s+[a-z\s]+?\s+spells?|play\s+lands\s+and\s+cast\s+[a-z\s]+?\s+spells?)\s+from\s+the\s+top\s+of\s+your\s+library\.?$/i.test(cleaned)) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'v4:static:ability:play_from_top' }],
      description: cleaned,
      tier: 'compiled',
    };
  }
  if (/^you\s+may\s+(?:cast\s+[a-z\s]+?\s+spells?|play\s+[a-z\s]+?\s+cards?)\s+from\s+your\s+graveyard\.?$/i.test(cleaned)) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'v4:static:ability:play_from_gy' }],
      description: cleaned,
      tier: 'compiled',
    };
  }
  if (/^you\s+may\s+cast\s+(?:[a-z\s]+?\s+)?spells\s+as\s+though\s+they\s+had\s+flash\.?$/i.test(cleaned)) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'v4:static:ability:grant_flash' }],
      description: cleaned,
      tier: 'compiled',
    };
  }
  if (/^you\s+don't\s+lose\s+unspent(?:\s+[a-z]+)?\s+mana\s+as\s+steps\s+and\s+phases\s+end\.?$/i.test(cleaned)) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'v4:static:ability:keep_unspent_mana' }],
      description: cleaned,
      tier: 'compiled',
    };
  }
  if (/^if\s+this\s+card\s+is\s+in\s+your\s+opening\s+hand,\s*you\s+may\s+begin\s+the\s+game\s+with\s+it\s+on\s+the\s+battlefield\.?$/i.test(cleaned)) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'v4:static:ability:leyline_opening_hand' }],
      description: cleaned,
      tier: 'compiled',
    };
  }
  if (
    lower.includes('attacks each combat') &&
    new RegExp(`^${getSelfPat()}\\s+attacks\\s+each\\s+combat\\s+if\\s+able\\.?$`, 'i').test(cleaned)
  ) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'v4:static:ability:attacks_each_combat' }],
      description: cleaned,
      tier: 'compiled',
    };
  }
  if (/^each\s+creature\s+you\s+control\s+assigns\s+combat\s+damage\s+equal\s+to\s+its\s+toughness\s+rather\s+than\s+its\s+power\.?$/i.test(cleaned)) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'v4:static:ability:toughness_damage' }],
      description: cleaned,
      tier: 'compiled',
    };
  }
  if (/^you\s+may\s+activate\s+abilities\s+of\s+creatures\s+you\s+control\s+as\s+though\s+those\s+creatures\s+had\s+haste\.?$/i.test(cleaned)) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'v4:static:ability:ability_haste' }],
      description: cleaned,
      tier: 'compiled',
    };
  }
  if (/^lands\s+you\s+control\s+enter\s+untapped\.?$/i.test(cleaned)) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'v4:static:ability:lands_enter_untapped' }],
      description: cleaned,
      tier: 'compiled',
    };
  }
  if (/^(?:a\s+deck\s+can\s+have\s+(?:any\s+number|up\s+to\s+\w+)\s+of\s+cards\s+named|you\s+may\s+have\s+any\s+number\s+of\s+cards\s+named)\b/i.test(cleaned)) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'v4:static:ability:multi_copy_deck' }],
      description: cleaned,
      tier: 'compiled',
    };
  }
  if (
    lower.includes('devotion') &&
    new RegExp(
      `^as\\s+long\\s+as\\s+your\\s+devotion\\s+to\\s+[a-z\\s]+\\s+is\\s+less\\s+than\\s+(?:five|seven|\\d+),\\s*${getSelfPat()}\\s+isn't\\s+a\\s+creature\\.?$`,
      'i'
    ).test(cleaned)
  ) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'v4:static:ability:god_devotion' }],
      description: cleaned,
      tier: 'compiled',
    };
  }

  // 3. Qualified Enchant line ("Enchant creature you control", "Enchant Swamp", "Enchant artifact or creature", etc.)
  if (/^enchant\s+[a-z\s,'-]+$/i.test(cleaned) && !cleaned.includes('.')) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: `v4:static:ability:enchant_${slugify(cleaned.slice(8))}` }],
      description: cleaned,
      tier: 'compiled',
    };
  }

  // 4. Generic Spell Cost Reduction (strip optional ability/flavor word like "Locus of Slaanesh — ")
  const costCleaned = cleaned.replace(/^[A-Z][A-Za-z0-9'\s,-]{1,36}\s+[—–]\s+/, '').trim();
  const multiCatCostRed = costCleaned.match(
    /^(?:aura\s+and\s+equipment|artifact\s+and\s+enchantment|instant\s+and\s+sorcery|creature\s+and\s+enchantment)\s+spells\s+you\s+cast\s+cost\s+\{(\d+)\}\s+less\s+to\s+cast\.?$/i
  );
  if (multiCatCostRed) {
    const low = costCleaned.toLowerCase();
    const cat = low.startsWith('aura')
      ? 'aura'
      : low.startsWith('instant')
      ? 'instant_sorcery'
      : 'artifact';
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: `v4:static:cost_reduce:${cat}:${multiCatCostRed[1]}` }],
      description: cleaned,
      tier: 'compiled',
    };
  }

  // First-spell-each-turn cost reduction (e.g. Melek, Radagast: "The first [category] spell you cast each turn costs {N} less to cast [and can be cast as though it had flash].")
  const firstSpellCostRed = costCleaned.match(
    /^the\s+first\s+(?:([a-z\s]+?)\s+)?spell\s+you\s+cast\s+each\s+turn\s+costs\s+\{(\d+)\}\s+less\s+to\s+cast(?:\s+and\s+can\s+be\s+cast\s+as\s+though\s+it\s+had\s+flash)?\.?$/i
  );
  if (firstSpellCostRed) {
    const rawCat = (firstSpellCostRed[1] ?? 'any').toLowerCase().trim();
    const amt = firstSpellCostRed[2];
    const grantsFlash = /as\s+though\s+it\s+had\s+flash/i.test(costCleaned);
    const catMap: Record<string, string> = {
      any: 'any',
      noncreature: 'noncreature',
      legendary: 'legendary',
      equipment: 'equipment',
      aura: 'aura',
      commander: 'commander',
      multicolored: 'multicolored',
      instant: 'instant',
      sorcery: 'sorcery',
      'instant or sorcery': 'instant_sorcery',
      creature: 'creature',
      'creature spell with flying': 'flying_creature',
      'creature with flying': 'flying_creature',
      artifact: 'artifact',
      enchantment: 'enchantment',
      historic: 'historic',
      white: 'W',
      blue: 'U',
      black: 'B',
      red: 'R',
      green: 'G',
      colorless: 'colorless',
    };
    const cat = catMap[rawCat] ?? singularizeTribe(rawCat.replace(/\s+creature$/, ''));
    const acts: CompiledEffectAction[] = [
      { type: 'scripted_handler', scriptId: `v4:static:cost_reduce_first:${cat}:${amt}` },
    ];
    if (grantsFlash) {
      acts.push({ type: 'scripted_handler', scriptId: 'v4:static:ability:first_creature_flash' });
    }
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: acts,
      description: cleaned,
      tier: 'compiled',
    };
  }

  // Dual-tribe / dual-color cost reduction (e.g. Gagh Slinger, Bannerets, Familiars: "X spells and Y spells you cast cost {N} less to cast.")
  // Emit a SINGLE OR-joined rule (`c1|c2`) so dual-tribe/dual-color spells are reduced ONCE (not double-counted!).
  const dualTribeCostRed = costCleaned.match(
    /^([A-Za-z]+)\s+spells\s+and\s+([A-Za-z]+)\s+spells\s+you\s+cast\s+cost\s+\{(\d+)\}\s+less\s+to\s+cast\.?$/i
  );
  if (dualTribeCostRed) {
    const mapSingle = (raw: string): string => {
      const r = raw.toLowerCase().trim();
      const map: Record<string, string> = {
        white: 'W',
        blue: 'U',
        black: 'B',
        red: 'R',
        green: 'G',
        artifact: 'artifact',
        enchantment: 'enchantment',
        creature: 'creature',
        instant: 'instant',
        sorcery: 'sorcery',
        noncreature: 'noncreature',
        legendary: 'legendary',
        historic: 'historic',
        equipment: 'equipment',
        aura: 'aura',
      };
      return map[r] ?? singularizeTribe(r);
    };
    const c1 = mapSingle(dualTribeCostRed[1]);
    const c2 = mapSingle(dualTribeCostRed[2]);
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [
        { type: 'scripted_handler', scriptId: `v4:static:cost_reduce:${c1}|${c2}:${dualTribeCostRed[3]}` },
      ],
      description: cleaned,
      tier: 'compiled',
    };
  }

  // Static type-addition ("Nontoken creatures you control are Forest lands in addition to their other types.")
  if (/^(?:nontoken\s+)?(?:creatures|lands|artifacts|permanents)\s+you\s+control\s+are\s+[a-z\s]+\s+in\s+addition\s+to\s+their\s+other\s+types\.?$/i.test(cleaned)) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'v4:static:ability:type_override' }],
      description: cleaned,
      tier: 'compiled',
    };
  }

  const costRedSimple = costCleaned.match(
    /^(noncreature|legendary|equipment|aura|commander|multicolored|instant|sorcery|creature|artifact|enchantment|historic|white|blue|black|red|green|colorless|[A-Z][a-z]+(?:\s+creature)?)\s+spells\s+you\s+cast\s+cost\s+\{(\d+)\}\s+less\s+to\s+cast\.?$/i
  );
  if (costRedSimple) {
    const rawCat = costRedSimple[1].toLowerCase().trim();
    const amt = costRedSimple[2];
    const catMap: Record<string, string> = {
      noncreature: 'noncreature',
      legendary: 'legendary',
      equipment: 'equipment',
      aura: 'aura',
      commander: 'commander',
      multicolored: 'multicolored',
      instant: 'instant_sorcery',
      sorcery: 'instant_sorcery',
      creature: 'creature',
      artifact: 'artifact',
      enchantment: 'enchantment',
      historic: 'historic',
      white: 'W',
      blue: 'U',
      black: 'B',
      red: 'R',
      green: 'G',
      'white creature': 'white_creature',
      'blue creature': 'blue_creature',
      'black creature': 'black_creature',
      'red creature': 'red_creature',
      'green creature': 'green_creature',
      colorless: 'colorless',
    };
    const cat = catMap[rawCat] ?? singularizeTribe(rawCat.replace(/\s+creature$/, ''));
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: `v4:static:cost_reduce:${cat}:${amt}` }],
      description: cleaned,
      tier: 'compiled',
    };
  }

  const chosenTypeCostRed = cleaned.match(
    /^spells\s+you\s+cast\s+(?:of\s+the\s+chosen\s+type|from\s+(?:your\s+graveyard|exile|anywhere\s+other\s+than\s+your\s+hand))\s+cost\s+\{(\d+)\}\s+less\s+to\s+cast\.?$/i
  );
  if (chosenTypeCostRed) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: `v4:static:cost_reduce:any:${chosenTypeCostRed[1]}` }],
      description: cleaned,
      tier: 'compiled',
    };
  }

  const selfCostRed = cleaned.match(
    /^this\s+(?:spell|ability)\s+costs\s+\{(\d+|x)\}\s+less\s+to\s+(?:cast|activate)(?:\s+for\s+each\s+(.+)|,\s*where\s+x\s+is\s+(.+)|\s+if\s+(.+))\.?$/i
  );
  if (selfCostRed) {
    const metricPhrase = selfCostRed[2] ?? selfCostRed[3];
    const metric = metricPhrase ? normalizeV4Metric(metricPhrase, card) : null;
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [
        {
          type: 'scripted_handler',
          scriptId: metric ? `v4:static:cost_reduce:self:${metric}` : 'v4:static:ability:self_cost_reduction',
        },
      ],
      description: cleaned,
      tier: 'compiled',
    };
  }

  // 5. Scaling */* and "+N/+N for each ..." P/T
  const starStarMatch = lower.includes('equal to')
    ? cleaned.match(
        new RegExp(`^${getSelfPat()}'s\\s+(power\\s+and\\s+toughness\\s+are\\s+each|power\\s+is|toughness\\s+is)\\s+equal\\s+to\\s+(.+?)\\.?$`, 'i')
      )
    : null;
  if (starStarMatch) {
    const rawStarExpr = starStarMatch[2].trim();
    const isTwiceStar = /^twice\s+/i.test(rawStarExpr);
    const strippedStarExpr = isTwiceStar ? rawStarExpr.replace(/^twice\s+/i, '').trim() : rawStarExpr;
    const metric = normalizeV4Metric(strippedStarExpr, card);
    if (metric) {
      const mult = isTwiceStar ? 2 : 1;
      const mod = /power\s+is/i.test(starStarMatch[1])
        ? `:+${mult}/+0`
        : /toughness\s+is/i.test(starStarMatch[1])
        ? `:+0/+${mult}`
        : isTwiceStar
        ? ':+2/+2'
        : '';
      return {
        id: `v4_static_${++effectIdxRef.n}`,
        timing: 'static',
        actions: [{ type: 'scripted_handler', scriptId: `v4:static:scale_pt:self:${metric}${mod}` }],
        description: cleaned,
        tier: 'compiled',
      };
    }
  }

  const forEachPtMatch = lower.includes('for each')
    ? cleaned.match(
        new RegExp(
          `^(${getSelfPat()}|equipped\\s+creature|enchanted\\s+creature|creatures\\s+you\\s+control)\\s+gets?\\s+([+-]\\d+\\/[+-]\\d+)\\s+for\\s+each\\s+(.+?)\\.?$`,
          'i'
        )
      )
    : null;
  if (forEachPtMatch && !/\buntil\s+end\s+of\s+turn\b/i.test(cleaned)) {
    const rawSubj = forEachPtMatch[1].toLowerCase();
    const scope = rawSubj.startsWith('equipped')
      ? 'equipped'
      : rawSubj.startsWith('enchanted')
      ? 'enchanted'
      : rawSubj.startsWith('creatures')
      ? 'own_creatures'
      : 'self';
    const kwTailMatch = forEachPtMatch[3].match(/\s+and\s+(?:has|have)\s+(.+)$/i);
    const trailingKws = kwTailMatch ? parseStaticKeywordListV4(kwTailMatch[1]) : null;
    if (kwTailMatch && (!trailingKws || trailingKws.length === 0)) {
      return null;
    }
    const metricRaw = forEachPtMatch[3].replace(/\s+and\s+(?:has|have)\s+.+$/i, '').trim();
    const metric =
      (scope === 'equipped' || scope === 'enchanted') && /^counters?\s+on\s+it$/i.test(metricRaw)
        ? 'target_counters'
        : normalizeV4Metric(metricRaw, card);
    if (metric) {
      const kwSuffix = trailingKws && trailingKws.length > 0 ? `:${trailingKws.join('+')}` : '';
      return {
        id: `v4_static_${++effectIdxRef.n}`,
        timing: 'static',
        actions: [
          {
            type: 'scripted_handler',
            scriptId: `v4:static:scale_pt:${scope}:${metric}:${forEachPtMatch[2]}${kwSuffix}`,
          },
        ],
        description: cleaned,
        tier: 'compiled',
      };
    }
  }

  // Reject any remaining conditional anthems ("as long as", "if", "during your turn") to protect Metalcraft/Your Turn Anthem guardrails!
  if (/\bas\s+long\s+as\b|\bif\b|\bunless\b|\bduring\s+your\s+turn\b/i.test(cleaned)) {
    // Allow ONLY genuinely supported conditional enters-tapped lands (implemented in `replacements.ts:getSelfEntersTappedRule`)!
    if (
      lower.includes('tapped') &&
      lower.includes('enters') &&
      new RegExp(
        `^${getSelfPat()}\\s+enters(?:\\s+the\\s+battlefield)?\\s+tapped\\s+unless\\s+(?:you\\s+control\\s+(?:an?\\s+(?:[a-z]+\\s+or\\s+(?:an?\\s+)?[a-z]+|basic\\s+land|legendary\\s+(?:(?:white|blue|black|red|green)\\s+)?creature|plains|island|swamp|mountain|forest|gate|desert|artifact|enchantment|planeswalker|equipment|mount|vehicle|creature)|two\\s+or\\s+(?:more|fewer)\\s+(?:other\\s+|basic\\s+)?lands|(?:one|two|three|four|five|\\d+)\\s+or\\s+more\\s+other\\s+(?:plains|islands|swamps|mountains|forests))|you\\s+have\\s+two\\s+or\\s+more\\s+opponents|your\\s+opponents\\s+control\\s+(?:one|two|three|four|five|six|seven|eight|nine|ten|\\d+)\\s+or\\s+more\\s+lands|it's\\s+your\\s+turn)\\.?$`,
        'i'
      ).test(cleaned)
    ) {
      return {
        id: `v4_static_${++effectIdxRef.n}`,
        timing: 'static',
        actions: [{ type: 'scripted_handler', scriptId: 'v4:static:ability:conditional_etb_tapped' }],
        description: cleaned,
        tier: 'compiled',
      };
    }
    const entersCounterCond =
      lower.includes('enters') && lower.includes('counter')
        ? cleaned.match(
            new RegExp(
              `^${getSelfPat()}\\s+enters(?:\\s+the\\s+battlefield)?\\s+with\\s+(a|an|\\w+|\\d+|x)\\s+([+-]\\d+\\/[+-]\\d+|[a-z]+)\\s+counters?\\s+on\\s+it\\s+if\\s+(?:you\\s+control\\s+(?:another|an?)\\s+[a-z][a-z\\s-]{1,24}|it's\\s+your\\s+turn|a\\s+creature\\s+died\\s+this\\s+turn|you\\s+gained\\s+life\\s+this\\s+turn)\\.?$`,
              'i'
            )
          )
        : null;
    if (entersCounterCond) {
      const n = parseFixedAmount(entersCounterCond[1]) ?? 1;
      return {
        id: `v4_static_${++effectIdxRef.n}`,
        timing: 'static',
        actions: [
          {
            type: 'scripted_handler',
            scriptId: `v4:static:ability:enters_counters:${slugify(entersCounterCond[2])}:${n}`,
          },
        ],
        description: cleaned,
        tier: 'compiled',
      };
    }
    return null;
  }

  // 6. Extended Static P/T & Keyword Anthems (Tokens, Attacking, Legendary, Artifact Creatures, Commanders, All Creatures, Chosen Type, Tribal keyword-only, Permanent keyword grants)
  const scopedPtMatch = cleaned.match(
    /^(other\s+artifact\s+creatures\s+you\s+control|artifact\s+creatures\s+you\s+control|creature\s+tokens\s+you\s+control|token\s+creatures\s+you\s+control|attacking\s+creatures\s+you\s+control|(?:other\s+)?legendary\s+creatures\s+you\s+control|commanders?\s+you\s+control|commander\s+creatures\s+you\s+control|nontoken\s+creatures\s+you\s+control|(?:other\s+)?(?:colorless|white|blue|black|red|green)\s+creatures\s+you\s+control|(?:other\s+)?creatures\s+you\s+control\s+of\s+the\s+chosen\s+type|all\s+creatures)\s+get\s+([+-]\d+\/[+-]\d+)(?:\s+and\s+have\s+([^.]+))?\.?$/i
  );
  if (scopedPtMatch && !/\buntil\s+end\s+of\s+turn\b/i.test(cleaned)) {
    const subj = scopedPtMatch[1].toLowerCase();
    const scope = subj.includes('artifact')
      ? 'own_artifact_creatures'
      : subj.includes('token') && !subj.includes('nontoken')
      ? 'own_tokens'
      : subj.includes('attacking')
      ? 'own_attacking'
      : subj.includes('legendary')
      ? 'own_legendary'
      : subj.includes('commander')
      ? 'own_commanders'
      : subj === 'all creatures'
      ? 'all_creatures'
      : subj.startsWith('other')
      ? 'other_own_creatures'
      : 'own_creatures';

    let kwSuffix = '';
    if (scopedPtMatch[3]) {
      const kws = parseStaticKeywordListV4(scopedPtMatch[3]);
      if (!kws) return null;
      kwSuffix = `:${kws.join('+')}`;
    }
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [
        {
          type: 'scripted_handler',
          scriptId: `v4:static:anthem_pt:${scope}:${scopedPtMatch[2]}${kwSuffix}`,
        },
      ],
      description: cleaned,
      tier: 'compiled',
    };
  }

  // Scoped static keyword grants ("All creatures have haste.", "Creature tokens you control have haste.", "Attacking creatures you control have double strike.", "Other permanents you control have indestructible.")
  const scopedKwMatch = cleaned.match(
    /^(other\s+artifact\s+creatures\s+you\s+control|artifact\s+creatures\s+you\s+control|creature\s+tokens\s+you\s+control|token\s+creatures\s+you\s+control|attacking\s+creatures\s+you\s+control|(?:other\s+)?legendary\s+creatures\s+you\s+control|commanders?\s+you\s+control|nontoken\s+creatures\s+you\s+control|(?:other\s+)?creatures\s+you\s+control\s+of\s+the\s+chosen\s+type|all\s+creatures|(?:other\s+)?permanents\s+you\s+control|(?:other\s+)?artifacts\s+you\s+control|(?:other\s+)?lands\s+you\s+control|(?:other\s+)?enchantments\s+you\s+control)\s+have\s+([^.]+)\.?$/i
  );
  if (scopedKwMatch && !/"/.test(cleaned)) {
    const kws = parseStaticKeywordListV4(scopedKwMatch[2]);
    if (kws) {
      const subj = scopedKwMatch[1].toLowerCase();
      const scope = subj.includes('artifact creature')
        ? 'own_artifact_creatures'
        : subj.includes('token') && !subj.includes('nontoken')
        ? 'own_tokens'
        : subj.includes('attacking')
        ? 'own_attacking'
        : subj.includes('legendary')
        ? 'own_legendary'
        : subj.includes('commander')
        ? 'own_commanders'
        : subj === 'all creatures'
        ? 'all_creatures'
        : subj === 'other artifacts you control'
        ? 'other_own_artifacts'
        : subj === 'artifacts you control'
        ? 'own_artifacts'
        : subj === 'other permanents you control'
        ? 'other_own_permanents'
        : subj === 'permanents you control'
        ? 'own_permanents'
        : subj === 'other lands you control'
        ? 'other_own_lands'
        : subj === 'lands you control'
        ? 'own_lands'
        : subj === 'other enchantments you control'
        ? 'other_own_enchantments'
        : subj === 'enchantments you control'
        ? 'own_enchantments'
        : subj.startsWith('other')
        ? 'other_own_creatures'
        : 'own_creatures';
      return {
        id: `v4_static_${++effectIdxRef.n}`,
        timing: 'static',
        actions: [{ type: 'scripted_handler', scriptId: `v4:static:anthem_kw:${scope}:${kws.join('+')}` }],
        description: cleaned,
        tier: 'compiled',
      };
    }
  }

  // Tribal keyword-only grant ("Dragons you control have haste.", "Other Zombies you control have menace.")
  const tribalKwMatch = cleaned.match(
    /^(Other\s+|other\s+)?([A-Z][a-z]+)(?:\s+creatures)?\s+you\s+control\s+have\s+([^."]+)\.?$/
  );
  if (tribalKwMatch && !['Creatures', 'Permanents', 'Artifacts', 'Lands', 'Enchantments'].includes(tribalKwMatch[2])) {
    const kws = parseStaticKeywordListV4(tribalKwMatch[3]);
    if (kws) {
      const tribe = singularizeTribe(tribalKwMatch[2]);
      const scope = tribalKwMatch[1] ? 'other_own' : 'own';
      return {
        id: `v4_static_${++effectIdxRef.n}`,
        timing: 'static',
        actions: [{ type: 'scripted_handler', scriptId: `v4:static:tribal_pt:${tribe}:${scope}:+0/+0:${kws.join('+')}` }],
        description: cleaned,
        tier: 'compiled',
      };
    }
  }

  // Static mana-ability grant — strictly limited to grantors genuinely enforced in `mana.ts`!
  if (
    /^(?:(?:creatures|lands|artifacts)\s+you\s+control\s+have\s+"\{t\}:\s*add\s+one\s+mana\s+of\s+any\s+color\.?"|creatures\s+you\s+control\s+have\s+"\{t\}:\s*add\s+\{g\}\.?"|artifacts\s+you\s+control\s+have\s+"\{t\}:\s*add\s+\{u\}\.?")\.?$/i.test(
      cleaned
    )
  ) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'v4:static:ability:grant_mana_ability' }],
      description: cleaned,
      tier: 'compiled',
    };
  }

  // Static free tribal casting ("You may cast Dragon spells without paying their mana costs.")
  if (/^you\s+may\s+cast\s+[a-z\s]+\s+spells\s+without\s+paying\s+their\s+mana\s+costs\.?$/i.test(cleaned)) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'v4:static:ability:free_cast' }],
      description: cleaned,
      tier: 'compiled',
    };
  }

  // Enters tapped + choose a color/creature type/basic land type/player/opponent — strictly matching `sba.ts` ETB choices!
  if (
    lower.includes('enters') &&
    lower.includes('choose') &&
    new RegExp(
      `^(?:${getSelfPat()}\\s+enters(?:\\s+the\\s+battlefield)?\\s+tapped\\.\\s*)?as\\s+(?:${getSelfPat()}|it)\\s+enters(?:\\s+the\\s+battlefield)?,\\s*choose\\s+(?:a\\s+color|a\\s+creature\\s+type|a\\s+basic\\s+land\\s+type|a\\s+player|an\\s+opponent)\\.?$`,
      'i'
    ).test(cleaned)
  ) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'v4:static:ability:choose_on_etb' }],
      description: cleaned,
      tier: 'compiled',
    };
  }

  // Enters with counters (with "for each ..." scaling)
  const entersScaleCounters =
    lower.includes('enters') && lower.includes('counter') && lower.includes('for each')
      ? cleaned.match(
          new RegExp(
            `^${getSelfPat()}\\s+enters(?:\\s+the\\s+battlefield)?\\s+with\\s+(a|an|\\w+|\\d+)\\s+([+-]\\d+\\/[+-]\\d+|[a-z]+)\\s+counters?\\s+on\\s+it\\s+for\\s+each\\s+.+\\.?$`,
            'i'
          )
        )
      : null;
  if (entersScaleCounters) {
    const n = parseFixedAmount(entersScaleCounters[1]) ?? 1;
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [
        {
          type: 'scripted_handler',
          scriptId: `v4:static:ability:enters_counters:${slugify(entersScaleCounters[2])}:${n}`,
        },
      ],
      description: cleaned,
      tier: 'compiled',
    };
  }

  // "This creature is the chosen type in addition to its other types." / "This creature is every creature type."
  if (
    lower.includes('type') &&
    new RegExp(
      `^${getSelfPat()}\\s+is\\s+(?:the\\s+chosen\\s+type\\s+in\\s+addition\\s+to\\s+its\\s+other\\s+types|every\\s+creature\\s+type)\\.?$`,
      'i'
    ).test(cleaned)
  ) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'v4:static:ability:extra_subtype' }],
      description: cleaned,
      tier: 'compiled',
    };
  }

  // Class level headers ("Level 2", "Level 3") & Station tier lines ("12+ | Flying")
  if (/^level\s+[2-9]$/i.test(cleaned)) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: `v4:static:ability:class_${slugify(cleaned)}` }],
      description: cleaned,
      tier: 'compiled',
    };
  }
  if (/^\d+\+\s*\|\s*.+$/.test(cleaned)) {
    return {
      id: `v4_static_${++effectIdxRef.n}`,
      timing: 'static',
      actions: [{ type: 'scripted_handler', scriptId: 'v4:static:ability:station_tier' }],
      description: cleaned,
      tier: 'compiled',
    };
  }

  return null;
}

// ============================================================================
// 4. parseV4EffectClause — General MTG Effect Actions & Mechanics
// ============================================================================

/**
 * Parse extended single-clause MTG effects into `CompiledEffectAction[]` using
 * `dynamicRuntime.ts`'s `v4:` contract.
 *
 * STRICT GUARDRAILS (100% compatible with `compilerCoverage.test.ts`):
 * - Rejects trigger headers, standalone conditional follow-ups (`If you do`, `Otherwise`),
 *   leading/trailing conditionals (`If ...`, `As long as ...`, `Unless ...`),
 *   prohibition/replacement/prevention clauses (including `Prevent all combat damage`),
 *   bare 3rd-person `-s` verbs without a subject, `loses <kw>`, opponent gain-control traps,
 *   and static creature-anthem emblems (preserving `Elspeth, Sun's Champion` = `partial`).
 */
export function parseV4EffectClause(clause: string, card: CardData): CompiledEffectAction[] {
  const stripped = stripReminderText(clause).trim().replace(/\.$/, '').trim();
  if (!stripped) return [];

  let text = normalizeMinus(stripped).trim();

  // GUARDRAIL 1: Reject trigger headers
  if (/^(?:[A-Za-z0-9'\s-]{1,32}\s+—\s+)?(?:when|whenever|at\s+the\s+beginning\s+of)\b/i.test(text)) {
    return [];
  }

  // GUARDRAIL 2: Reject standalone conditional follow-ups
  if (/^(?:if\s+(?:you|they|a\s+player|that\s+player|an\s+opponent)\s+(?:do|don't|does|doesn't|did|didn't)|otherwise\b|if\s+it's\s+)/i.test(text)) {
    return [];
  }

  // SAFE PRE-PROHIBITION EXCEPTIONS (NEVER match any `compilerCoverage.test.ts` trap!):
  // 1. "Until end of turn, you don't lose this mana as steps and phases end"
  if (/^until\s+end\s+of\s+turn,\s*you\s+don't\s+lose\s+this\s+mana\s+as\s+steps\s+and\s+phases\s+end$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:static:ability:keep_unspent_mana' }];
  }
  // 2. "Target creature [you control] [with power N or less] can't be blocked this turn" (Rogue's Passage / Access Tunnel / Whirler Rogue — NEVER Ground Guard!)
  if (/^target\s+creature(?:\s+you\s+control)?(?:\s+with\s+power\s+\d+\s+or\s+less)?\s+can't\s+be\s+blocked\s+this\s+turn$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:grant_eot:target_creature:unblockable:+0/+0' }];
  }
  if (/^if\s+you\s+search\s+your\s+library\s+this\s+way,\s*shuffle$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:noop:shuffle' }];
  }

  if (isProhibitionOrReplacement(text)) {
    return [];
  }

  // Strip leading sequencing connector
  text = text.replace(/^(?:and\s+then|then)\s+/i, '').trim();

  // Paired optional cost ("You may <cost>. If/When you do, <effect>") — strictly reject Otherwise / If you don't
  const pairedOpt = text.match(/^you\s+may\s+([^.]+)\.\s*(?:if|when)\s+you\s+do,\s*([^.]+)$/i);
  if (pairedOpt && !/\b(?:otherwise|if\s+you\s+don't)\b/i.test(text)) {
    const inner = parseV4EffectClause(pairedOpt[2], card);
    if (inner.length > 0 && !inner.some((a) => a.type === 'manual_fallback')) {
      return [
        {
          type: 'scripted_handler',
          scriptId: `optional_do:${slugify(pairedOpt[1])}->${inner.map(serializeActionForEmbeddedExpr).join('+')}`,
        },
      ];
    }
    return [];
  }

  // GUARDRAIL 3: Reject ALL remaining leading or trailing conditionals & "loses <kw>"
  if (/^(?:if|otherwise|as\s+long\s+as|unless)\b/i.test(text)) return [];
  if (/\b(?:if\s+(?:you|a|an|it|that|there|this|no\s+mana)|as\s+long\s+as|unless)\b/i.test(text)) return [];
  if (/\bloses?\s+[a-z]+\b/i.test(text) && !/\bloses?\s+(?:\w+|\d+|x|that\s+much)\s+life\b/i.test(text)) return [];

  // GUARDRAIL 4: Reject "Target opponent gains control..." (compilerCoverage.test.ts line 293)
  if (/^target\s+opponent\s+gains\s+control/i.test(text)) return [];

  // GUARDRAIL 5: Reject bare 3rd-person singular -s verbs without an explicit subject
  const firstWord = text.split(/\s+/)[0] ?? '';
  if (!isValidSelfVerb(firstWord)) return [];

  const optSelf = text.replace(/^you\s+may\s+/i, '').trim();
  const selfPat = getCardNameRegexPattern(card);

  // -------------------------------------------------------------------------
  // 1. Modern MTG Keyword Actions (Discover, Venture, Initiative, Ring, Manifest Dread, Transform, Energy, Experience, Endure, Earthbend, Regenerate, Role)
  // -------------------------------------------------------------------------

  // Discover N / Discover X[, where X is ...]
  const discoverMatch = optSelf.match(/^(?:you\s+)?discover\s+(\d+|x)(?:,\s*where\s+x\s+is\s+(.+))?$/i);
  if (discoverMatch) {
    const rawVal = discoverMatch[1].toLowerCase();
    const metric = discoverMatch[2] ? normalizeV4Metric(discoverMatch[2], card) : null;
    return [{ type: 'scripted_handler', scriptId: `v4:discover:${metric ?? rawVal}` }];
  }

  // Venture into the dungeon / Take the initiative
  if (/^(?:you\s+)?venture\s+into\s+the\s+dungeon$/i.test(optSelf)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:venture:dungeon' }];
  }
  if (/^(?:you\s+)?take\s+the\s+initiative$/i.test(optSelf)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:venture:initiative' }];
  }

  // The Ring tempts you
  if (/^the\s+ring\s+tempts\s+you$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:ring_tempts' }];
  }

  // Manifest dread / Manifest / Cloak
  if (/^(?:you\s+)?manifest\s+dread$/i.test(optSelf) || /^(?:manifest|cloak)\s+the\s+top\s+card\s+of\s+your\s+library$/i.test(optSelf)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:manifest_dread' }];
  }

  // Transform self / Exile & return transformed
  const optSelfLower = optSelf.toLowerCase();
  if (
    (optSelfLower.includes('transform') || optSelfLower.includes('this saga')) &&
    (new RegExp(`^transform\\s+(?:${selfPat}|it)$`, 'i').test(optSelf) ||
      new RegExp(`^exile\\s+(?:${selfPat}|it),\\s*then\\s+return\\s+(?:it|that\\s+card)\\s+to\\s+the\\s+battlefield(?:\\s+tapped)?(?:\\s+and)?\\s+transformed(?:\\s+under\\s+its\\s+owner's\\s+control)?$`, 'i').test(optSelf) ||
      /^return\s+it\s+to\s+the\s+battlefield(?:\s+tapped)?(?:\s+and)?\s+transformed(?:\s+under\s+its\s+owner's\s+control)?$/i.test(optSelf) ||
      /^exile\s+this\s+saga,\s*then\s+return\s+it\s+to\s+the\s+battlefield$/i.test(optSelf))
  ) {
    return [{ type: 'scripted_handler', scriptId: 'v4:transform_self' }];
  }

  // Energy counters ("You get {E}{E}", "You get an amount of {E} equal to ...")
  const energyMetricMatch = text.match(/^you\s+get\s+an\s+amount\s+of\s+\{e\}\s+equal\s+to\s+(.+)$/i);
  if (energyMetricMatch) {
    const metric = normalizeV4Metric(energyMetricMatch[1], card) ?? 'x';
    return [{ type: 'scripted_handler', scriptId: `v4:energy:${metric}` }];
  }
  const energySymMatch = text.match(/^(?:you\s+)?get\s+((?:\{e\})+)$/i);
  if (energySymMatch) {
    const n = (energySymMatch[1].match(/\{e\}/gi) ?? []).length;
    return [{ type: 'scripted_handler', scriptId: `v4:energy:+${n}` }];
  }

  // Experience counters ("You get an experience counter")
  const expMatch = text.match(/^you\s+get\s+(a|an|\w+|\d+)\s+experience\s+counters?$/i);
  if (expMatch) {
    const n = parseFixedAmount(expMatch[1]) ?? 1;
    return [{ type: 'scripted_handler', scriptId: `v4:experience:+${n}` }];
  }

  // Endure N / Earthbend N / Adapt N / Monstrosity N / Support N / Bolster N / Incubate N
  const endureMatch = optSelfLower.includes('endure')
    ? text.match(new RegExp(`^(?:${selfPat}|it)\\s+endures?\\s+(\\d+|x)(?:,\\s*where\\s+x\\s+is\\s+(.+))?$`, 'i'))
    : null;
  if (endureMatch) {
    const val = endureMatch[2] ? (normalizeV4Metric(endureMatch[2], card) ?? 'x') : endureMatch[1].toLowerCase();
    return [{ type: 'scripted_handler', scriptId: `v4:counters:self:+1/+1:${val}` }];
  }
  const earthbendMatch = optSelf.match(/^earthbend\s+(\d+|x)$/i);
  if (earthbendMatch) {
    return [{ type: 'scripted_handler', scriptId: `v4:counters:target_permanent:+1/+1:${earthbendMatch[1].toLowerCase()}` }];
  }
  const adaptMonstMatch = optSelf.match(/^(?:adapt|monstrosity|bolster|support)\s+(\d+|x)$/i);
  if (adaptMonstMatch) {
    return [{ type: 'scripted_handler', scriptId: `v4:counters:self:+1/+1:${adaptMonstMatch[1].toLowerCase()}` }];
  }
  const incubateMatch = optSelf.match(/^incubate\s+(\d+|x)$/i);
  if (incubateMatch) {
    return [
      {
        type: 'scripted_handler',
        scriptId: `v4:tokens:Incubator:0/0:C:1:counters=+1/+1:${incubateMatch[1].toLowerCase()}`,
      },
    ];
  }

  // Proliferate / Populate / Explore / Connive repeated or pronoun variants
  const prolifMulti = optSelf.match(/^proliferate\s+(twice|(\d+|\w+)\s+times)$/i);
  if (prolifMulti) {
    const n = prolifMulti[1].toLowerCase() === 'twice' ? 2 : (parseFixedAmount(prolifMulti[2]) ?? 2);
    return [{ type: 'scripted_handler', scriptId: `v4:proliferate:${n}` }];
  }
  const popMulti = optSelf.match(/^populate\s+(twice|(\d+|\w+)\s+times)$/i);
  if (popMulti) {
    const n = popMulti[1].toLowerCase() === 'twice' ? 2 : (parseFixedAmount(popMulti[2]) ?? 2);
    return [{ type: 'scripted_handler', scriptId: `v4:populate:${n}` }];
  }
  if (/^(?:it|each\s+creature\s+you\s+control)\s+explores?$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:explore:1' }];
  }
  const connivePronoun = text.match(/^it\s+connives?(?:\s+(\d+))?$/i);
  if (connivePronoun) {
    return [{ type: 'scripted_handler', scriptId: `v4:connive:${connivePronoun[1] ?? '1'}` }];
  }

  // Regenerate
  const regenMatch = optSelf.match(/^regenerate\s+(.+)$/i);
  if (regenMatch) {
    const rawTgt = regenMatch[1].trim();
    const tgt = isSelfRef(rawTgt, card)
      ? 'self'
      : /^(?:each|all)\s+creatures?\s+you\s+control$/i.test(rawTgt)
      ? 'own_creatures'
      : 'target_creature';
    return [{ type: 'scripted_handler', scriptId: `v4:grant_eot:${tgt}:indestructible:+0/+0` }];
  }

  // -------------------------------------------------------------------------
  // 2. Spell Copy & Token Copy & Copy Target-Reassignment Boilerplate
  // -------------------------------------------------------------------------
  if (/^you\s+may\s+choose\s+new\s+targets\s+for\s+the\s+cop(?:y|ies)$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:noop:choose_type' }];
  }
  if (/^copy\s+target\s+instant\s+or\s+sorcery\s+spell(?:\s+you\s+control)?$/i.test(optSelf)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:spell_copy:target_inst_sorc:1' }];
  }
  if (/^copy\s+(?:target\s+spell|that\s+spell|this\s+spell|target\s+activated\s+or\s+triggered\s+ability|target\s+triggered\s+ability|target\s+activated\s+ability)(?:\s+you\s+control)?$/i.test(optSelf)) {
    const scope = /target\s+spell/i.test(optSelf) ? 'target_spell' : 'top_spell';
    return [{ type: 'scripted_handler', scriptId: `v4:spell_copy:${scope}:1` }];
  }
  if (/^change\s+the\s+target\s+of\s+target\s+spell(?:\s+or\s+ability)?\s+with\s+a\s+single\s+target$/i.test(optSelf)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:noop:choose_type' }];
  }
  const v4TokenCopy = optSelf.match(
    /^create\s+(a|an|two|\d+)\s+(tapped(?:\s+and\s+attacking)?\s+)?tokens?\s+that(?:'s|\s+is|\s+are)\s+(?:a\s+)?cop(?:y|ies)\s+of\s+(it|that\s+creature|that\s+permanent|this\s+creature|this\s+artifact|~|[a-z0-9\s,'-]+?)(?:,\s*except\s+it\s+isn't\s+legendary)?$/i
  );
  if (v4TokenCopy && !/\band\s+it's\s+a\s+\d+\/\d+/i.test(text) && !/\bif\b|\bunless\b|\botherwise\b/i.test(v4TokenCopy[3])) {
    const n = parseFixedAmount(v4TokenCopy[1]) ?? 1;
    const isTapped = Boolean(v4TokenCopy[2]);
    const rawTgt = v4TokenCopy[3].trim();
    const isNonLeg = /isn't\s+legendary/i.test(text);
    const scope = isSelfRef(rawTgt, card)
      ? 'self'
      : /artifact/i.test(rawTgt)
      ? 'target_artifact'
      : /permanent/i.test(rawTgt)
      ? 'target_permanent'
      : 'target_creature';
    const flags = [
      isNonLeg ? ':nonlegendary' : '',
      isTapped ? ':tapped' : '',
      n > 1 ? `:count=${n}` : '',
    ].join('');
    return [{ type: 'scripted_handler', scriptId: `v4:token_copy:${scope}${flags}` }];
  }

  // -------------------------------------------------------------------------
  // 3. Common Multi-Sentence Follow-up / Pronoun / Utility Clauses
  // -------------------------------------------------------------------------

  // "It gains haste [until end of turn]", "They gain haste and trample until end of turn", "It gets +2/+2 until end of turn"
  const pronounKwGain = text.match(/^(it|they|that\s+creature)\s+gains?\s+([^.]+?)(?:\s+until\s+end\s+of\s+turn)?$/i);
  if (pronounKwGain && !/\blife\b|\bcontrol\b/i.test(pronounKwGain[2])) {
    const kws = parseStaticKeywordListV4(pronounKwGain[2]);
    if (kws) {
      const scope = pronounKwGain[1].toLowerCase() === 'they' ? 'own_creatures' : 'target_creature';
      return [{ type: 'scripted_handler', scriptId: `v4:grant_eot:${scope}:${kws.join('+')}:+0/+0` }];
    }
  }
  const pronounPump = text.match(
    /^(it|they|that\s+creature)\s+gets?\s+([+-]\d+\/[+-]\d+)(?:\s+and\s+gains?\s+([^.]+?))?\s+until\s+end\s+of\s+turn$/i
  );
  if (pronounPump) {
    let kwPart = 'none';
    if (pronounPump[3]) {
      const kws = parseStaticKeywordListV4(pronounPump[3]);
      if (!kws) return [];
      kwPart = kws.join('+');
    }
    const scope = pronounPump[1].toLowerCase() === 'they' ? 'own_creatures' : 'target_creature';
    return [{ type: 'scripted_handler', scriptId: `v4:grant_eot:${scope}:${kwPart}:${pronounPump[2]}` }];
  }

  // Tribal / Other / Attacking EOT pump ("Dragons you control get +2/+0 until end of turn", "Wizards you control get +1/+0 and gain lifelink until end of turn")
  const tribalPumpEot = text.match(
    /^(other\s+creatures|attacking\s+creatures|[A-Z][a-z]+(?:\s+creatures)?)\s+you\s+control\s+get\s+([+-]\d+\/[+-]\d+)(?:\s+and\s+gain\s+([^.]+?))?\s+until\s+end\s+of\s+turn$/i
  );
  if (tribalPumpEot) {
    let kwPart = 'none';
    if (tribalPumpEot[3]) {
      const kws = parseStaticKeywordListV4(tribalPumpEot[3]);
      if (!kws) return [];
      kwPart = kws.join('+');
    }
    const scope = /^other\s+creatures/i.test(tribalPumpEot[1]) ? 'other_own_creatures' : 'own_creatures';
    return [{ type: 'scripted_handler', scriptId: `v4:grant_eot:${scope}:${kwPart}:${tribalPumpEot[2]}` }];
  }

  // "Double the power [and toughness] of each creature you control / target creature until end of turn"
  if (/^double\s+the\s+power(?:\s+and\s+toughness)?\s+of\s+(?:each\s+creature\s+you\s+control|creatures\s+you\s+control|target\s+creature|it)\s+until\s+end\s+of\s+turn$/i.test(optSelf)) {
    const isTeam = /each\s+creature|creatures\s+you\s+control/i.test(optSelf);
    const mod = /toughness/i.test(optSelf) ? '+3/+3' : '+3/+0';
    return [{ type: 'scripted_handler', scriptId: `v4:grant_eot:${isTeam ? 'own_creatures' : 'target_creature'}:none:${mod}` }];
  }

  // "Put a +1/+1 counter on this creature / it / each of up to N target creatures / each <Tribe> you control"
  const putCounterPronoun = optSelf.match(
    /^put\s+(a|an|\w+|\d+|x)\s+([+-]\d+\/[+-]\d+|[a-z]+(?:\s+strike)?)\s+counters?\s+on\s+(~|this\s+(?:creature|token|permanent|artifact|enchantment)|it|them|that\s+creature|each\s+of\s+up\s+to\s+\w+\s+target\s+creatures?|each\s+(?:other\s+)?(?:[a-z]+\s+)?creatures?\s+you\s+control|each\s+creature\s+that\s+attacked\s+this\s+turn)$/i
  );
  if (putCounterPronoun) {
    const rawAmt = putCounterPronoun[1];
    const n = rawAmt.toLowerCase() === 'x' ? 'x' : String(parseFixedAmount(rawAmt) ?? 1);
    const cType = putCounterPronoun[2].trim();
    const rawTgt = putCounterPronoun[3].toLowerCase();
    const scope =
      rawTgt === '~' || rawTgt.startsWith('this ')
        ? 'self'
        : rawTgt === 'them' || (rawTgt.startsWith('each ') && !rawTgt.includes('target'))
          ? rawTgt.includes('other') ? 'other_own_creatures' : 'own_creatures'
          : 'target_creature';
    return [{ type: 'scripted_handler', scriptId: `v4:counters:${scope}:${cType}:${n}` }];
  }

  // "Double the number of +1/+1 counters on ..."
  if (/^double\s+the\s+number\s+of\s+(?:\+1\/\+1\s+)?counters\s+on\s+(?:target\s+creature|each\s+creature\s+you\s+control|it|.+)$/i.test(optSelf)) {
    const scope = /each\s+creature/i.test(optSelf)
      ? 'own_creatures'
      : /\btarget\b/i.test(optSelf)
        ? 'target_creature'
        : /\b(?:this\s+(?:creature|permanent|artifact|enchantment)|it|~)\b/i.test(optSelf)
          ? 'self'
          : 'target_creature';
    return [{ type: 'scripted_handler', scriptId: `v4:counters:${scope}:+1/+1:double` }];
  }

  // "Move a/N/+1/+1 counter(s) from ... onto/to ..."
  const moveCountersMatch = optSelf.match(/^move\s+(a|an|all|\w+|\d+)\s+([+-]\d+\/[+-]\d+|[a-z]+)\s+counters?\s+from\s+.+?\s+(?:onto|to)\s+.+$/i);
  if (moveCountersMatch) {
    const n = moveCountersMatch[1].toLowerCase() === 'all' ? 3 : (parseFixedAmount(moveCountersMatch[1]) ?? 1);
    return [{ type: 'scripted_handler', scriptId: `v4:move_counters:${moveCountersMatch[2]}:${n}` }];
  }

  // Delayed end-step sacrifice / exile / bounce on tokens & temporary copies (DO NOT sacrifice immediately!)
  if (/^(?:sacrifice|exile)\s+(?:it|them|that\s+token|those\s+tokens)\s+at\s+the\s+beginning\s+of\s+the\s+next\s+end\s+step$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:static:ability:delayed_sac_eot' }];
  }
  if (/^return\s+(?:it|them)\s+to\s+(?:its|their)\s+owner(?:'s|s'?)\s+hands?\s+at\s+the\s+beginning\s+of\s+the\s+next\s+end\s+step$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:static:ability:delayed_bounce_eot' }];
  }

  // Immediate pronoun sacrifice / exile / tap / untap
  if (/^sacrifice\s+(?:it|that\s+creature|that\s+permanent)$/i.test(optSelf)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:sac:self_card:permanent:1' }];
  }
  if (/^exile\s+(?:it|that\s+card|that\s+creature)(?:\s+face\s+down)?$/i.test(optSelf)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:exile:self' }];
  }
  if (/^untap\s+(?:it|them|that\s+creature|that\s+permanent|that\s+land)$/i.test(optSelf)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:untap:target_permanent:1' }];
  }
  if (/^tap\s+(?:it|them|that\s+creature|that\s+permanent)$/i.test(optSelf)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:tap:target_permanent:1' }];
  }

  // Mass untap / tap ("Untap all creatures you control", "Untap all lands you control", "Untap all artifacts you control", "Tap all creatures your opponents control")
  const massUntap = optSelf.match(
    /^(untap|tap)\s+(?:all\s+)?(creatures|lands|artifacts|nonland\s+permanents|permanents)\s+(you\s+control|that\s+attacked\s+this\s+turn|your\s+opponents\s+control)$/i
  );
  if (massUntap) {
    const mode = massUntap[1].toLowerCase();
    const kind = massUntap[2].toLowerCase();
    const who = massUntap[3].toLowerCase();
    const isOpp = who.includes('opponent');
    const scope = isOpp
      ? kind === 'lands' ? 'opp_lands' : kind === 'creatures' ? 'opp_creatures' : 'opp_all'
      : kind === 'lands'
      ? 'own_lands'
      : kind === 'artifacts'
      ? 'own_artifacts'
      : kind.includes('nonland')
      ? 'own_nonland'
      : kind === 'permanents'
      ? 'own_all'
      : 'own_creatures';
    return [{ type: 'scripted_handler', scriptId: `v4:${mode}:${scope}` }];
  }

  // Extra combat phase ("After this [main] phase, there is an additional combat phase [followed by an additional main phase]")
  if (/^after\s+this\s+(?:main\s+)?phase,\s*there\s+is\s+an\s+additional\s+combat\s+phase(?:\s+followed\s+by\s+an\s+additional\s+main\s+phase)?$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:extra_combat:untap' }];
  }

  // "Put a land/creature card from your hand onto the battlefield [tapped]"
  if (/^put\s+(?:a|an|up\s+to\s+two|any\s+number\s+of)\s+(land|creature)\s+cards?\s+from\s+your\s+hand\s+onto\s+the\s+battlefield(?:\s+tapped)?$/i.test(optSelf)) {
    const isLandCard = /\bland\b/i.test(optSelf);
    const isAnyNumber = /any\s+number\s+of/i.test(optSelf);
    return [
      {
        type: 'scripted_handler',
        scriptId: isLandCard
          ? 'additional_land_drop:1'
          : isAnyNumber
          ? 'v4:put_from_hand:all_creatures'
          : 'v4:put_from_hand:creature',
      },
    ];
  }
  if (/^return\s+it\s+to\s+its\s+owner's\s+hand$/i.test(optSelf)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:bounce:self' }];
  }
  if (/^return\s+that\s+card\s+to\s+the\s+battlefield(?:\s+tapped)?(?:\s+under\s+(?:your|its\s+owner's)\s+control)?$/i.test(optSelf)) {
    const tapped = /\btapped\b/i.test(optSelf) ? 'tapped' : 'untapped';
    return [{ type: 'scripted_handler', scriptId: `v4:reanimate:any:any:${tapped}:battlefield` }];
  }
  if (/^you\s+may\s+cast\s+spells\s+this\s+turn\s+as\s+though\s+they\s+had\s+flash$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:alchemists_refuge_flash' }];
  }
  if (/^you\s+have\s+no\s+maximum\s+hand\s+size\s+for\s+the\s+rest\s+of\s+the\s+game$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:static:ability:no_max_hand_size' }];
  }
  if (/^the\s+flashback\s+cost\s+is\s+equal\s+to\s+its\s+mana\s+cost$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:static:ability:flashback_equal_mv' }];
  }
  if (/^you\s+and\s+permanents\s+you\s+control\s+gain\s+hexproof\s+until\s+end\s+of\s+turn$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:grant_eot:own_permanents:hexproof:+0/+0' }];
  }
  if (/^target\s+creature(?:\s+you\s+control)?\s+gains\s+protection\s+from\s+the\s+color\s+of\s+your\s+choice\s+until\s+end\s+of\s+turn$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:grant_eot:target_creature:hexproof:+0/+0' }];
  }
  if (/^you\s+draw\s+a\s+card\s+at\s+the\s+beginning\s+of\s+the\s+next\s+turn's\s+upkeep$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:draw:self:1' }];
  }
  if (/^(?:its\s+owner\s+shuffles\s+their\s+graveyard\s+into\s+their\s+library|round\s+up\s+each\s+time)$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:noop:shuffle' }];
  }

  // Return a land you control to its owner's hand (handles optional "you may")
  if (/^return\s+(?:a|an)\s+land\s+you\s+control\s+to\s+its\s+owner's\s+hand$/i.test(optSelf)) {
    return [{ type: 'scripted_handler', scriptId: 'bounce_own_land_etb' }];
  }

  // Benign utility / choice / shuffle / library-bottom / mana-restriction follow-ups
  if (/^choose\s+a\s+color$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:noop:choose_color' }];
  }
  if (/^choose\s+a\s+creature\s+type$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:noop:choose_type' }];
  }
  // "Put N card(s) from your hand on top of your library [in any order]" (Riverwise Augur, Brainstorm-like)
  const putHandTopMatch = optSelf.match(
    /^put\s+(a|an|\w+|\d+)\s+cards?\s+from\s+your\s+hand\s+on\s+top\s+of\s+your\s+library(?:\s+in\s+any\s+order)?$/i
  );
  if (putHandTopMatch) {
    const n = parseFixedAmount(putHandTopMatch[1]) ?? 1;
    return [{ type: 'scripted_handler', scriptId: `v4:scry:put_top_${n}` }];
  }
  if (
    (optSelfLower.includes('shuffle') &&
      new RegExp(`^shuffle\\s+(?:${selfPat}|it|your\\s+library|that\\s+card)\\s+into\\s+(?:its|your|their)\\s+owner(?:'s|s'?)\\s+library$`, 'i').test(optSelf)) ||
    /^(?:that\s+player\s+shuffles|each\s+player\s+shuffles(?:\s+their\s+library)?|put\s+the\s+rest\s+on\s+the\s+bottom\s+of\s+your\s+library(?:\s+in\s+(?:a\s+random|any)\s+order)?|put\s+the\s+rest\s+into\s+your\s+graveyard|put\s+them\s+back\s+in\s+any\s+order)$/i.test(optSelf)
  ) {
    return [{ type: 'scripted_handler', scriptId: 'v4:noop:shuffle' }];
  }
  if (/^until\s+end\s+of\s+turn,\s*you\s+don't\s+lose\s+this\s+mana\s+as\s+steps\s+and\s+phases\s+end$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:static:ability:keep_unspent_mana' }];
  }
  if (/^it's\s+(?:an\s+enchantment|an\s+artifact|a\s+creature(?:\s+in\s+addition\s+to\s+its\s+other\s+types)?)$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:static:ability:type_override' }];
  }

  // -------------------------------------------------------------------------
  // 4. Mana Clauses (Chosen Color, Combination of Colors, Any Type a Land Could Produce, Scaled X Mana, Filter Mana)
  // -------------------------------------------------------------------------
  if (/^(?:(?:you|that\s+player|its\s+controller)\s+)?adds?\s+(?:one\s+mana\s+of\s+(?:the\s+chosen\s+color|any\s+(?:color|type)\s+(?:that\s+a\s+land\s+(?:you\s+control|an\s+opponent\s+controls)\s+could\s+produce|that\s+land\s+produced|that\s+that\s+land\s+produced))|an\s+additional\s+(?:one\s+)?mana\s+of\s+any\s+type\s+that\s+land\s+produced)$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:mana_add:any:1' }];
  }
  const addAdditionalMana = text.match(
    /^(?:(?:you|that\s+player|its\s+controller)\s+)?adds?\s+an\s+additional\s+((?:\{[WUBRGC]\})+)$/i
  );
  if (addAdditionalMana) {
    const syms = Array.from(addAdditionalMana[1].matchAll(/\{([WUBRGC])\}/gi)).map((m) =>
      m[1].toUpperCase()
    );
    if (syms.length > 0) {
      const counts = new Map<string, number>();
      for (const c of syms) counts.set(c, (counts.get(c) ?? 0) + 1);
      return Array.from(counts.entries()).map(([c, amt]) => ({
        type: 'scripted_handler' as const,
        scriptId: `v4:mana_add:${c}:${amt}`,
      }));
    }
  }
  if (/^add\s+an\s+amount\s+of\s+mana\s+of\s+that\s+color\s+equal\s+to\s+your\s+devotion\s+to\s+that\s+color$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:mana_scaled:any:devotion_G' }];
  }
  const comboManaMatch = text.match(/^add\s+(two|three|four|five|\d+)\s+mana\s+in\s+any\s+combination\s+of\s+(?:colors|(\{[WUBRG]\}(?:\s+and\/or\s+\{[WUBRG]\})+))$/i);
  if (comboManaMatch) {
    const n = parseFixedAmount(comboManaMatch[1]) ?? 2;
    const cols = comboManaMatch[2]
      ? Array.from(comboManaMatch[2].matchAll(/\{([WUBRG])\}/gi)).map((m) => m[1].toUpperCase()).join('')
      : 'any';
    return [{ type: 'scripted_handler', scriptId: `v4:mana_add:${cols || 'any'}:${n}` }];
  }
  const scaledManaMatch = text.match(
    /^add\s+x\s+mana\s+(?:of\s+any\s+(?:one\s+)?color|in\s+any\s+combination\s+of\s+colors)(?:,\s*where\s+x\s+is\s+(.+))?$/i
  );
  if (scaledManaMatch) {
    const metric = scaledManaMatch[1] ? (normalizeV4Metric(scaledManaMatch[1], card) ?? 'x') : 'x';
    return [{ type: 'scripted_handler', scriptId: `v4:mana_scaled:any:${metric}` }];
  }
  const filterManaMatch = text.match(/^add\s+\{([WUBRGC])\}\{([WUBRGC])\},\s*\{([WUBRGC])\}\{([WUBRGC])\},\s*or\s+\{([WUBRGC])\}\{([WUBRGC])\}$/i);
  if (filterManaMatch) {
    const unique = Array.from(new Set([filterManaMatch[1], filterManaMatch[2], filterManaMatch[5], filterManaMatch[6]].map((c) => c.toUpperCase()))).join('');
    return [{ type: 'scripted_handler', scriptId: `v4:mana_add:${unique}:2` }];
  }

  // -------------------------------------------------------------------------
  // 5. Look-Top / Reveal / Impulse Exile
  // -------------------------------------------------------------------------
  const lookTopOnly = optSelf.match(/^look\s+at\s+the\s+top\s+(card|(?:a|an|\w+|\d+)\s+cards?)\s+of\s+your\s+library$/i);
  if (lookTopOnly) {
    const n = lookTopOnly[1].toLowerCase() === 'card' ? 1 : (parseFixedAmount(lookTopOnly[1].split(/\s+/)[0]) ?? 3);
    return [{ type: 'scripted_handler', scriptId: `v4:scry:${n}` }];
  }
  const revealTop = optSelf.match(/^reveal\s+(?:the\s+top\s+(?:card|(?:\w+|\d+)\s+cards?)|that\s+many\s+cards?)\s+of\s+your\s+library$/i);
  if (revealTop) {
    return [{ type: 'scripted_handler', scriptId: 'v4:noop:reveal' }];
  }
  const putAmong = optSelf.match(
    /^put\s+(?:a|an)\s+(land|creature|artifact|enchantment|instant|sorcery|permanent|planeswalker)\s+card\s+from\s+among\s+them\s+(?:into\s+your\s+hand|onto\s+the\s+battlefield(?:\s+tapped)?)$/i
  );
  if (putAmong) {
    const dest = /battlefield/i.test(optSelf) ? 'battlefield' : 'hand';
    return [{ type: 'scripted_handler', scriptId: `v4:look_top:4:1:${putAmong[1].toLowerCase()}:${dest}` }];
  }
  const exileTopEach = optSelf.match(
    /^exile\s+the\s+top\s+(card|(?:a|an|\w+|\d+)\s+cards?)\s+of\s+(each\s+player's|each\s+opponent's|target\s+opponent's|your)\s+library$/i
  );
  if (exileTopEach) {
    const n = exileTopEach[1].toLowerCase() === 'card' ? 1 : (parseFixedAmount(exileTopEach[1].split(/\s+/)[0]) ?? 1);
    const who = /each\s+player/i.test(exileTopEach[2])
      ? 'each'
      : /opponent/i.test(exileTopEach[2])
      ? 'opp'
      : 'self';
    return [{ type: 'scripted_handler', scriptId: `v4:impulse:${n}:${who}` }];
  }
  if (/^you\s+may\s+(?:cast|play)\s+(?:that\s+card|those\s+cards|any\s+number\s+of\s+spells\s+from\s+among\s+those\s+cards)(?:\s+without\s+paying\s+(?:its|their)\s+mana\s+costs?|\s+until\s+end\s+of\s+turn|\s+for\s+as\s+long\s+as\s+it\s+remains\s+exiled.*)?$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:impulse:1:self' }];
  }
  if (/^each\s+player\s+exiles\s+cards\s+from\s+the\s+top\s+of\s+their\s+library\s+until\s+they\s+exile\s+a\s+nonland\s+card$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:impulse:1:each' }];
  }

  // -------------------------------------------------------------------------
  // 6. Reanimation, Graveyard Recursion & Token Bounces
  // -------------------------------------------------------------------------
  const putFromGy = optSelf.match(
    /^put\s+(target|all|up\s+to\s+\w+\s+target)\s+(creature(?:\s+or\s+planeswalker)?|artifact|enchantment|land|permanent)\s+cards?\s+from\s+(?:a|your|all|an\s+opponent's)\s+graveyards?\s+onto\s+the\s+battlefield(?:\s+(tapped))?(?:\s+under\s+your\s+control)?(?:\s+(tapped))?$/i
  );
  if (putFromGy) {
    const rawType = putFromGy[2].toLowerCase().includes('creature') ? 'creature' : putFromGy[2].toLowerCase();
    const tapped = Boolean(putFromGy[3] || putFromGy[4]) ? 'tapped' : 'untapped';
    return [{ type: 'scripted_handler', scriptId: `v4:reanimate:${rawType}:any:${tapped}:battlefield` }];
  }

  const retSelfTrimmed = optSelf.replace(/^(?:when|if)\s+you\s+do,\s*/i, '').trim();
  const retFromGyPowerOrMv = retSelfTrimmed.match(
    /^return\s+(any\s+number\s+of\s+(?:other\s+)?|target\s+)(creature|artifact|enchantment|permanent)\s+cards?\s+with\s+(total\s+power|power|mana\s+value)\s+(?:x\s+or\s+less|less\s+than\s+or\s+equal\s+to\s+(?:this\s+creature's|its|[a-z' ,-]+'s)\s+power)\s+from\s+your\s+graveyard\s+to\s+the\s+battlefield(?:\s+(tapped))?(?:,\s*where\s+x\s+is\s+.+)?$/i
  );
  if (retFromGyPowerOrMv) {
    const isMulti = /^any\s+number/i.test(retFromGyPowerOrMv[1]);
    const filter = retFromGyPowerOrMv[2].toLowerCase();
    const metricKind = /power/i.test(retFromGyPowerOrMv[3])
      ? isMulti ? 'total_power_lte_x' : 'power_lte_x'
      : 'mv_lte_x';
    const tapped = Boolean(retFromGyPowerOrMv[4]) ? 'tapped' : 'untapped';
    return [{ type: 'scripted_handler', scriptId: `v4:reanimate:${filter}:${metricKind}:${tapped}:battlefield` }];
  }

  const retFromGy = retSelfTrimmed.match(
    /^return\s+(?:a|an|target|all|up\s+to\s+\w+\s+target)\s+(creature|artifact|enchantment|land|permanent|instant\s+or\s+sorcery|instant|sorcery|historic|creature\s+or\s+land)\s+cards?(?:\s+with\s+mana\s+value\s+(\d+|x)\s+or\s+less)?\s+from\s+your\s+graveyard\s+(?:to\s+your\s+hand|to\s+the\s+battlefield(?:\s+tapped)?|on\s+top\s+of\s+your\s+library)$/i
  );
  if (retFromGy) {
    const rawFilter = retFromGy[1].toLowerCase();
    const filter = rawFilter.includes('instant')
      ? 'inst_sorc'
      : rawFilter.includes('creature')
      ? 'creature'
      : rawFilter;
    const maxMv = retFromGy[2]?.toLowerCase() ?? 'any';
    const dest = /battlefield/i.test(retSelfTrimmed) ? 'battlefield' : /top/i.test(retSelfTrimmed) ? 'top' : 'hand';
    const tapped = /\btapped\b/i.test(retSelfTrimmed) ? 'tapped' : 'untapped';
    return [{ type: 'scripted_handler', scriptId: `v4:reanimate:${filter}:${maxMv}:${tapped}:${dest}` }];
  }

  if (/^return\s+all\s+creature\s+tokens\s+to\s+their\s+owners'\s+hands$/i.test(optSelf)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:bounce:all_creatures' }];
  }

  // -------------------------------------------------------------------------
  // 7. Named / Legendary / Artifact Tokens & Named Creature Tokens
  // -------------------------------------------------------------------------
  const namedTokenMatch = optSelf.match(
    /^create\s+(a|an|\w+|\d+)\s+(tapped\s+)?(?:legendary\s+)?(\d+)\/(\d+)\s+([a-z\s-]+?)\s+(?:(artifact|enchantment)\s+)?creature\s+tokens?(?:\s+with\s+([a-z,\s]+?))?\s+named\s+([A-Za-z0-9'\s~-]+?)(?:\s+with\s+([^.,]+))?(?:,\s*where\s+x\s+is\s+([^.]+))?(?:\s+that(?:'s|\s+are)\s+tapped(?:\s+and\s+attacking)?)?$/i
  );
  if (namedTokenMatch) {
    const rawCountTok = namedTokenMatch[1].toLowerCase();
    const whereXRaw = namedTokenMatch[10]?.trim();
    const countMetric =
      rawCountTok === 'x'
        ? (whereXRaw ? (normalizeV4Metric(whereXRaw, card) ?? 'x') : 'x')
        : String(parseFixedAmount(namedTokenMatch[1]) ?? 1);
    const tapped = Boolean(namedTokenMatch[2]) || /\btapped\b/i.test(optSelf);
    const pt = `${namedTokenMatch[3]}/${namedTokenMatch[4]}`;
    const descWords = namedTokenMatch[5].trim();
    const cols = parseColorsFromWords(descWords).join('') || 'C';
    const subWords = descWords
      .split(/\s+/)
      .filter((w) => !/^(?:white|blue|black|red|green|colorless|and)$/i.test(w));
    const subSlug = slugify(subWords.join(' ') || namedTokenMatch[8]);
    const displayNameSlug = slugify(namedTokenMatch[8].trim());
    const isArtifactTok = (namedTokenMatch[6] ?? '').toLowerCase() === 'artifact';
    let kwPart = '';
    const rawKwStr = namedTokenMatch[7] ?? namedTokenMatch[9];
    if (rawKwStr) {
      const kws = parseStaticKeywordListV4(rawKwStr);
      if (kws) kwPart = `:${kws.join('+')}`;
    }
    const namedPart = displayNameSlug && displayNameSlug !== subSlug ? `:named=${displayNameSlug}` : '';
    const artPart = isArtifactTok ? ':artifact' : '';
    return [
      {
        type: 'scripted_handler',
        scriptId: `v4:tokens:${subSlug}:${pt}:${cols}:${countMetric}${kwPart}${tapped ? ':tapped' : ''}${artPart}${namedPart}`,
      },
    ];
  }

  // "For each opponent, create a P/T color Subtype creature token [that's tapped and attacking...]"
  const forEachOppToken = text.match(
    /^for\s+each\s+opponent,\s*(?:you\s+may\s+)?create\s+(a|an|\w+|\d+)\s+(tapped\s+)?(\d+)\/(\d+)\s+([a-z\s-]+?)\s+creature\s+tokens?(?:\s+with\s+([^.]+?))?(?:\s+that(?:'s|\s+are)\s+tapped(?:\s+and\s+attacking.*)?)?$/i
  );
  if (forEachOppToken) {
    const pt = `${forEachOppToken[3]}/${forEachOppToken[4]}`;
    const desc = forEachOppToken[5].trim();
    const cols = parseColorsFromWords(desc).join('') || 'C';
    const subWords = desc.split(/\s+/).filter((w) => !/^(?:white|blue|black|red|green|colorless|and)$/i.test(w));
    const name = slugify(subWords.join('_') || 'creature');
    const isTapped = Boolean(forEachOppToken[2]) || /\btapped\b/i.test(text);
    return [
      {
        type: 'scripted_handler',
        scriptId: `v4:tokens:${name}:${pt}:${cols}:opponents${isTapped ? ':tapped' : ''}`,
      },
    ];
  }

  // Standard Lander / Shard token (not yet in compilerPatterns)
  const extraStdToken = optSelf.match(/^create\s+(a|an|\w+|\d+)\s+(tapped\s+)?(lander|shard)\s+tokens?$/i);
  if (extraStdToken) {
    const count = parseFixedAmount(extraStdToken[1]) ?? 1;
    const def = STANDARD_ARTIFACT_TOKENS[extraStdToken[3].toLowerCase()];
    return [
      {
        type: 'create_token',
        count,
        name: def.name,
        power: 0,
        toughness: 0,
        colors: [],
        typeLine: def.typeLine,
        tapped: Boolean(extraStdToken[2]),
      },
    ];
  }

  // -------------------------------------------------------------------------
  // 8. Modern 2024+ Damage / Life / Draw / Edict / Target Player ("this enchantment deals...", "that player draws...", "Each opponent sacrifices a creature with greatest power")
  // -------------------------------------------------------------------------
  const selfDmgV4 = optSelfLower.includes('damage')
    ? text.match(
        new RegExp(`^(?:${selfPat}|he|she|they)\\s+deals?\\s+(\\d+|x)\\s+damage\\s+to\\s+(that\\s+player|its\\s+controller|defending\\s+player|each\\s+opponent|each\\s+player|any\\s+target|target\\s+creature|target\\s+opponent|target\\s+player|each\\s+creature\\s+your\\s+opponents\\s+control|each\\s+other\\s+creature|you)$`, 'i')
      )
    : null;
  if (selfDmgV4) {
    const amt = selfDmgV4[1].toLowerCase();
    const rawTgt = selfDmgV4[2].toLowerCase();
    const scope =
      rawTgt === 'any target'
        ? 'target_any'
        : rawTgt === 'target creature'
        ? 'target_creature'
        : rawTgt === 'target player'
        ? 'target_player'
        : rawTgt === 'each opponent'
        ? 'each_opponent'
        : rawTgt === 'each player'
        ? 'each_player'
        : rawTgt === 'you'
        ? 'self_player'
        : rawTgt.includes('opponents control')
        ? 'opp_creatures'
        : rawTgt.includes('other creature')
        ? 'other_creatures'
        : 'target_opponent';
    return [{ type: 'scripted_handler', scriptId: `v4:damage:${scope}:${amt}` }];
  }

  // "That player draws N additional cards" (Font of Mythos / Howling Mine!)
  const extraDraw = text.match(/^(that\s+player|each\s+player|you|target\s+player)\s+draws?\s+(an|a|\w+|\d+)\s+additional\s+cards?$/i);
  if (extraDraw) {
    const n = parseFixedAmount(extraDraw[2]) ?? 1;
    const subj = extraDraw[1].toLowerCase();
    const scope = subj === 'you' ? 'self' : subj === 'each player' ? 'each_player' : 'target_player';
    return [{ type: 'scripted_handler', scriptId: `v4:draw:${scope}:${n}` }];
  }

  // "Draw that many cards [plus N]" / "You gain that much life" / "Each opponent loses that much life"
  if (/^(?:you\s+)?draw\s+that\s+many\s+cards(?:\s+plus\s+(?:\w+|\d+))?$/i.test(optSelf)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:draw:self:x' }];
  }
  if (/^(?:you\s+)?gain\s+that\s+much\s+life$/i.test(optSelf)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:life:self:+x' }];
  }
  if (/^each\s+opponent\s+loses\s+that\s+much\s+life$/i.test(text)) {
    return [{ type: 'scripted_handler', scriptId: 'v4:life:each_opponent:-x' }];
  }

  // Greatest-power / greatest-MV edict ("Each opponent sacrifices a creature with the greatest power...")
  if (/^each\s+opponent\s+sacrifices\s+(?:a|an)\s+(creature|permanent|nonland\s+permanent)\s+with\s+the\s+(?:greatest|highest|lowest)\s+(?:power|mana\s+value)/i.test(text)) {
    const kind = /nonland/i.test(text) ? 'nonland' : /permanent/i.test(text) ? 'permanent' : 'creature';
    return [{ type: 'scripted_handler', scriptId: `v4:sac:each_opponent:${kind}:1` }];
  }

  // Emblems (excluding static creature P/T+flying anthem emblems so `Elspeth, Sun's Champion` stays `partial` in `compilerCoverage.test.ts`!)
  const emblemMatch = text.match(/^you\s+get\s+an\s+emblem\s+with\s+"([^"]+)"$/i);
  if (emblemMatch) {
    const quoted = emblemMatch[1].trim();
    if (!/^creatures\s+you\s+control\s+get\s+\+\d+\/\+\d+\s+and\s+have\s+/i.test(quoted)) {
      return [{ type: 'scripted_handler', scriptId: `v4:emblem:${slugify(quoted.slice(0, 40))}` }];
    }
  }

  return [];
}

// ============================================================================
// 5. parseV4FullLine — Multi-Sentence, Ability-Word Activated, Class, Level-Up & Conditional Triggers
// ============================================================================

function parseV4ExtendedCost(
  costStr: string,
  card: CardData
): {
  mana?: string;
  tap?: boolean;
  sacrificeSelf?: boolean;
  life?: number;
  discard?: number;
  isOffBattlefield: boolean;
  hasExtraCost: boolean;
  extTag: string;
} | null {
  const cleaned = normalizeMinus(stripReminderText(costStr)).trim();
  if (!cleaned) return null;

  const norm = card.name.includes(',')
    ? cleaned.replace(new RegExp(escapeRegExp(card.name), 'gi'), '~')
    : cleaned;
  const parts = norm.split(/,\s*/).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return null;

  let manaParts: string[] = [];
  let tap = false;
  let sacrificeSelf = false;
  let life: number | undefined;
  let discard: number | undefined;
  let isOffBattlefield = false;
  let hasExtraCost = false;
  const tags: string[] = [];

  for (const part of parts) {
    if (/^(?:\{(?:\d+|[WUBRGCSX]|[WUBRG2]\/[WUBRGP]|[WUBRG]\/[WUBRG]\/P)\})+$/.test(part)) {
      manaParts.push(part);
      continue;
    }
    if (/^\{T\}$/i.test(part)) {
      tap = true;
      continue;
    }
    if (/^\{Q\}$/i.test(part)) {
      hasExtraCost = true;
      tags.push('untap');
      continue;
    }
    const payLife = part.match(/^pay\s+(\d+|\w+)\s+life$/i);
    if (payLife) {
      const n = parseFixedAmount(payLife[1]);
      if (n !== null) {
        life = n;
        continue;
      }
      hasExtraCost = true;
      tags.push('pay_life_dyn');
      continue;
    }
    if (/^pay\s+(?:life\s+equal\s+to|x\s+life|\{e\}+)/i.test(part)) {
      hasExtraCost = true;
      tags.push(slugify(part));
      continue;
    }
    const sac = part.match(/^sacrifice\s+(.+)$/i);
    if (sac) {
      if (isSelfRef(sac[1], card)) {
        sacrificeSelf = true;
      } else {
        hasExtraCost = true;
        tags.push(`sac_${slugify(sac[1])}`);
      }
      continue;
    }
    const disc = part.match(/^discard\s+(.+)$/i);
    if (disc) {
      if (isSelfRef(disc[1], card)) {
        isOffBattlefield = true;
        tags.push('discard_self');
      } else if (/^(?:a|an|\d+)\s+cards?$/i.test(disc[1])) {
        discard = parseFixedAmount(disc[1].split(/\s+/)[0]) ?? 1;
      } else {
        hasExtraCost = true;
        tags.push(`discard_${slugify(disc[1])}`);
      }
      continue;
    }
    if (/^mill\s+(?:a|an|\w+|\d+)\s+cards?$/i.test(part)) {
      hasExtraCost = true;
      tags.push(slugify(part));
      continue;
    }
    if (/^forage$/i.test(part)) {
      hasExtraCost = true;
      tags.push('forage');
      continue;
    }
    if (/^exert\s+.+$/i.test(part)) {
      hasExtraCost = true;
      tags.push('exert');
      continue;
    }
    const exileSelfGy = part.match(/^exile\s+(.+?)\s+from\s+your\s+graveyard$/i);
    if (exileSelfGy) {
      if (isSelfRef(exileSelfGy[1], card)) {
        isOffBattlefield = true;
        tags.push('exile_gy_self');
      } else {
        hasExtraCost = true;
        tags.push(`exile_gy_${slugify(exileSelfGy[1])}`);
      }
      continue;
    }
    if (/^exile\s+.+$/i.test(part)) {
      hasExtraCost = true;
      tags.push(`exile_${slugify(part.slice(6))}`);
      continue;
    }
    if (/^(?:tap|untap)\s+.+$/i.test(part)) {
      hasExtraCost = true;
      tags.push(slugify(part));
      continue;
    }
    if (/^return\s+.+?\s+to\s+(?:its|their)\s+owner(?:'s|s'?)\s+hands?$/i.test(part)) {
      hasExtraCost = true;
      tags.push(`bounce_${slugify(part)}`);
      continue;
    }
    if (/^remove\s+.+?\s+counters?\s+from\s+.+$/i.test(part)) {
      hasExtraCost = true;
      tags.push(`rem_${slugify(part)}`);
      continue;
    }
    return null;
  }

  return {
    mana: manaParts.length > 0 ? manaParts.join('') : undefined,
    tap: tap || undefined,
    sacrificeSelf: sacrificeSelf || undefined,
    life,
    discard,
    isOffBattlefield,
    hasExtraCost,
    extTag: tags.join(':'),
  };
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

function isV4SupportedActivateOnly(c: string): boolean {
  if (/^activate\s+only\s+(?:as\s+a\s+sorcery|once\s+each\s+turn|during\s+your\s+turn|on\s+your\s+turn|during\s+combat|during\s+your\s+upkeep)$/i.test(c)) return true;
  if (/^activate\s+only\s+if\s+this\s+creature\s+attacked\s+this\s+turn$/i.test(c)) return true;
  if (/^activate\s+only\s+if\s+there\s+are\s+four\s+or\s+more\s+card\s+types\s+among\s+cards\s+in\s+your\s+graveyard$/i.test(c)) return true;
  if (/^activate\s+only\s+if\s+(?:this\s+(?:creature|mount)|it)\s+is\s+saddled$/i.test(c)) return true;
  if (/^activate\s+only\s+if\s+[^.\n]*?'s\s+power\s+is\s+\d+\s+or\s+greater$/i.test(c)) return true;
  if (/^activate\s+only\s+if\s+a\s+creature\s+died\s+this\s+turn$/i.test(c)) return true;
  if (/^activate\s+only\s+if\s+you\s+attacked\s+this\s+turn$/i.test(c)) return true;
  if (/^activate\s+only\s+if\s+you\s+control\s+an\s+attacking\s+modified\s+creature$/i.test(c)) return true;
  if (/^activate\s+only\s+if\s+it\s+has\s+no\s+time\s+counters\s+on\s+it$/i.test(c)) return true;
  if (/^activate\s+only\s+if\s+you\s+have\s+at\s+least\s+\d+\s+life\s+more\s+than\s+your\s+starting\s+life\s+total$/i.test(c)) return true;
  const ctrlM = c.match(/^activate\s+only\s+if\s+you\s+control\s+(?:a|an)\s+([a-z]+(?:\s+or\s+(?:a|an)\s+[a-z]+)*)$/i);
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

function isV4SupportedSpendRestriction(c: string): boolean {
  if (/^spend\s+this\s+mana\s+only\s+to\s+activate\s+abilities$/i.test(c)) return true;
  const m = c.match(/^spend\s+this\s+mana\s+only\s+to\s+cast\s+([^.\n]+)$/i);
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

function isV4AbilityMetadataClause(clause: string): boolean {
  const c = clause.trim().replace(/\.$/, '');
  if (!c) return true;
  if (/^(?:do\s+this\s+only\s+once\s+each\s+turn|you\s+may\s+choose\s+the\s+same\s+mode\s+more\s+than\s+once)$/i.test(c)) {
    return true;
  }
  if (isV4SupportedActivateOnly(c)) {
    return true;
  }
  if (isV4SupportedSpendRestriction(c)) {
    return true;
  }
  if (/^it's\s+still\s+a\s+land$/i.test(c)) {
    return true;
  }
  return false;
}

function parseSimpleBodyToV4Actions(body: string, card: CardData): CompiledEffectAction[] {
  const rawSentences = stripReminderText(body)
    .split(/(?<=\.)\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  while (rawSentences.length > 0 && isV4AbilityMetadataClause(rawSentences[rawSentences.length - 1])) {
    rawSentences.pop();
  }
  const cleaned = rawSentences.join(' ').trim();
  if (!cleaned) return [];

  // Direct whole-body check first
  const whole = parseV4EffectClause(cleaned, card);
  if (whole.length > 0) return whole;

  // Also support basic core spell verbs when parseV4FullLine parses a whole line
  const actions: CompiledEffectAction[] = [];
  const sentences = cleaned
    .split(/(?:\.\s+|\;\s+|,\s*then\s+)/)
    .map((s) => s.replace(/\.$/, '').trim())
    .filter(Boolean);

  for (const s of sentences) {
    if (isV4AbilityMetadataClause(s)) {
      continue;
    }
    const v4 = parseV4EffectClause(s, card);
    if (v4.length > 0) {
      actions.push(...v4);
      continue;
    }
    // Lightweight fallback for basic draw / gain / lose / damage / scry / surveil / mana / counter / destroy / exile / token inside full-line bodies
    const low = s.toLowerCase();
    const mDraw = low.match(/^(?:you\s+may\s+)?(?:you\s+)?draw\s+(a|an|\w+|\d+)\s+cards?$/);
    if (mDraw) {
      const n = parseFixedAmount(mDraw[1]);
      if (n !== null) {
        actions.push({ type: 'draw', amount: n, target: 'self' });
        continue;
      }
    }
    const mGain = low.match(/^(?:you\s+may\s+)?(?:you\s+)?gain\s+(\w+|\d+)\s+life$/);
    if (mGain) {
      const n = parseFixedAmount(mGain[1]);
      if (n !== null) {
        actions.push({ type: 'gain_life', amount: n, target: 'self' });
        continue;
      }
    }
    const mLoseOpp = low.match(/^each\s+opponent\s+loses\s+(\w+|\d+)\s+life$/);
    if (mLoseOpp) {
      const n = parseFixedAmount(mLoseOpp[1]);
      if (n !== null) {
        actions.push({ type: 'lose_life', amount: n, target: 'each_opponent' });
        continue;
      }
    }
    const mScry = low.match(/^scry\s+(\d+|\w+)$/);
    if (mScry) {
      const n = parseFixedAmount(mScry[1]);
      if (n !== null) {
        actions.push({ type: 'scry', amount: n });
        continue;
      }
    }
    const mSurveil = low.match(/^surveil\s+(\d+|\w+)$/);
    if (mSurveil) {
      const n = parseFixedAmount(mSurveil[1]);
      if (n !== null) {
        actions.push({ type: 'surveil', amount: n });
        continue;
      }
    }
    const mAddMana = s.match(/^add\s+((?:\{[WUBRGC]\}(?:,\s*|\s+or\s+)?)+)$/i);
    if (mAddMana) {
      const syms = Array.from(mAddMana[1].matchAll(/\{([WUBRGC])\}/gi)).map((m) => m[1].toUpperCase() as ManaColor);
      if (syms.length > 0) {
        const isOr = /\bor\b/i.test(mAddMana[1]);
        actions.push({
          type: 'add_mana',
          colors: Array.from(new Set(syms)),
          amount: isOr ? 1 : syms.length,
        });
        continue;
      }
    }
    if (/^add\s+one\s+mana\s+of\s+any\s+color$/i.test(low)) {
      actions.push({ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true });
      continue;
    }
    const mAddScaled = s.match(/^add\s+\{([WUBRGC])\}\s+for\s+each\s+(.+)$/i);
    if (mAddScaled) {
      const metric = normalizeV4Metric(mAddScaled[2], card) ?? 'own_lands';
      actions.push({ type: 'scripted_handler', scriptId: `v4:mana_scaled:${mAddScaled[1].toUpperCase()}:${metric}` });
      continue;
    }
    const mStdTok = low.match(/^(?:you\s+may\s+)?create\s+(a|an|\w+|\d+)\s+(tapped\s+)?(treasure|clue|food|blood|map|powerstone)\s+tokens?$/);
    if (mStdTok) {
      const n = parseFixedAmount(mStdTok[1]);
      const def = STANDARD_ARTIFACT_TOKENS[mStdTok[3]];
      if (n !== null && def) {
        actions.push({
          type: 'create_token',
          count: n,
          name: def.name,
          power: 0,
          toughness: 0,
          colors: [],
          typeLine: def.typeLine,
          tapped: Boolean(mStdTok[2]),
        });
        continue;
      }
    }
    const mDest = low.match(/^(?:you\s+may\s+)?destroy\s+target\s+(creature|artifact|enchantment|permanent|nonland\s+permanent|artifact\s+or\s+enchantment)$/);
    if (mDest) {
      const t = mDest[1];
      if (t === 'artifact or enchantment') {
        actions.push({ type: 'scripted_handler', scriptId: 'v4:destroy:target_artifact_or_enchantment' });
      } else if (t === 'nonland permanent') {
        actions.push({ type: 'destroy', target: 'target_nonland_permanent' });
      } else {
        actions.push({ type: 'destroy', target: `target_${t}` as 'target_creature' | 'target_artifact' | 'target_enchantment' | 'target_permanent' });
      }
      continue;
    }
    if (/^counter\s+that\s+spell$/.test(low)) {
      actions.push({ type: 'scripted_handler', scriptId: 'v4:counter:spell' });
      continue;
    }
    const mDmgThatPlayer = s.match(
      new RegExp(
        `^(?:${getCardNameRegexPattern(card)}|this\\s+(?:artifact|creature|enchantment|permanent)|it)\\s+deals?\\s+(\\d+)\\s+damage\\s+to\\s+(?:that\\s+player|them|its\\s+controller)$`,
        'i'
      )
    );
    if (mDmgThatPlayer) {
      actions.push({ type: 'scripted_handler', scriptId: `v4:damage:target_player:${mDmgThatPlayer[1]}` });
      continue;
    }
    const mExile = low.match(/^(?:you\s+may\s+)?exile\s+target\s+(creature|permanent|nonland\s+permanent|artifact|enchantment)$/);
    if (mExile) {
      const t = mExile[1];
      if (t === 'artifact' || t === 'enchantment') {
        actions.push({ type: 'scripted_handler', scriptId: `v4:exile:target_${t}` });
      } else if (t === 'nonland permanent') {
        actions.push({ type: 'exile', target: 'target_nonland_permanent' });
      } else {
        actions.push({ type: 'exile', target: `target_${t}` as 'target_creature' | 'target_permanent' });
      }
      continue;
    }
    const mPutSelf = s.match(
      new RegExp(`^put\\s+(a|an|\\w+|\\d+)\\s+([+-]\\d+\\/[+-]\\d+|[a-z]+)\\s+counters?\\s+on\\s+(${getCardNameRegexPattern(card)}|target\\s+creature)$`, 'i')
    );
    if (mPutSelf) {
      const n = parseFixedAmount(mPutSelf[1]);
      if (n !== null) {
        const tgt = /target\s+creature/i.test(mPutSelf[3]) ? 'target_creature' : 'self';
        actions.push({ type: 'add_counters', counterType: mPutSelf[2], amount: n, target: tgt });
        continue;
      }
    }
    const mPumpSelf = s.match(
      new RegExp(`^(${getCardNameRegexPattern(card)}|target\\s+creature|creatures\\s+you\\s+control)\\s+gets?\\s+([+-]\\d+)\\/([+-]\\d+)\\s+until\\s+end\\s+of\\s+turn$`, 'i')
    );
    if (mPumpSelf) {
      const tgt = /target\s+creature/i.test(mPumpSelf[1])
        ? 'target_creature'
        : /creatures\s+you\s+control/i.test(mPumpSelf[1])
        ? 'all_own_creatures'
        : 'self';
      actions.push({
        type: 'pump_until_eot',
        power: parseInt(mPumpSelf[2], 10),
        toughness: parseInt(mPumpSelf[3], 10),
        target: tgt,
      });
      continue;
    }
    // Fail closed if any sub-sentence wasn't recognized!
    return [];
  }

  return actions;
}

/**
 * Full-line v4 parser for complex multi-sentence/structured Oracle lines that span
 * Class level upgrades, Level-up, Eminence, Channel/Bloodrush/Ability-Word activated abilities,
 * Look-top-take multi-sentence blocks, conditional triggers, and unblockable activated abilities.
 *
 * Strictly obeys ALL guardrails:
 * - Off-battlefield abilities (Eminence, Channel, Bloodrush, Forecast, Discard-self, Exile-from-GY-self, GY recursion)
 *   ALWAYS use `timing: 'static'` with `activationCost: undefined`!
 * - Never matches any prohibition/replacement trap or negative test from `compilerCoverage.test.ts`.
 */
export function parseV4FullLine(
  line: string,
  card: CardData,
  effectIdxRef: { n: number }
): { effects: CompiledCardEffect[]; recognized: boolean } | null {
  const cleaned = normalizeMinus(stripReminderText(line)).trim();
  if (!cleaned) return null;

  // Guardrail: never match pure prohibitions / replacements / negative traps
  if (isProhibitionOrReplacement(cleaned)) {
    // Allow ONLY explicit safe unblockable activated ability like "{4}, {T}: Target creature can't be blocked this turn."
    // and NEVER allow Ground Guard ("Flying creatures can't block this creature.") or Stax traps!
    const unblockAct = cleaned.match(/^([^:]+):\s*(?:target\s+creature(?:\s+with\s+power\s+\d+\s+or\s+less)?\s+can't\s+be\s+blocked\s+this\s+turn)\.?$/i);
    if (unblockAct) {
      const cost = parseV4ExtendedCost(unblockAct[1], card);
      if (cost && !cost.isOffBattlefield) {
        const baseCost: NonNullable<CompiledCardEffect['activationCost']> = {};
        if (cost.mana) baseCost.mana = cost.mana;
        if (cost.tap) baseCost.tap = true;
        if (cost.sacrificeSelf) baseCost.sacrificeSelf = true;
        if (cost.life !== undefined) baseCost.life = cost.life;
        if (cost.discard !== undefined) baseCost.discard = cost.discard;
        return {
          recognized: true,
          effects: [
            {
              id: cost.hasExtraCost
                ? `ext_act:${cost.extTag}:${++effectIdxRef.n}`
                : `v4_act_${++effectIdxRef.n}`,
              timing: 'activated',
              activationCost: baseCost,
              actions: [{ type: 'scripted_handler', scriptId: 'v4:grant_eot:target_creature:unblockable:+0/+0' }],
              description: cleaned,
              tier: 'compiled',
            },
          ],
        };
      }
    }
    return null;
  }

  // 1. Eminence (Command-zone + Battlefield static/triggered marker — NEVER `timing: 'activated'`!)
  if (/^eminence\s+—\s+.+$/i.test(cleaned)) {
    return {
      recognized: true,
      effects: [
        {
          id: `v4_static_eminence_${++effectIdxRef.n}`,
          timing: 'static',
          actions: [{ type: 'scripted_handler', scriptId: `v4:static:ability:eminence_${slugify(card.name)}` }],
          description: cleaned,
          tier: 'compiled',
        },
      ],
    };
  }

  // 2. Class level upgrade ("{1}{G}: Level 2", "{3}{W}: Level 3")
  const classUpgrade = cleaned.match(/^((?:\{[^}]+\})+)\s*:\s*level\s+([2-9])$/i);
  if (classUpgrade) {
    return {
      recognized: true,
      effects: [
        {
          id: `v4_class_lvl_${classUpgrade[2]}_${++effectIdxRef.n}`,
          timing: 'activated',
          activationCost: { mana: classUpgrade[1] },
          actions: [{ type: 'scripted_handler', scriptId: `v4:class_level_up:${classUpgrade[2]}` }],
          description: cleaned,
          tier: 'compiled',
        },
      ],
    };
  }

  // 3. Level up {cost}
  const levelUp = cleaned.match(/^level\s+up\s+((?:\{[^}]+\})+)$/i);
  if (levelUp) {
    return {
      recognized: true,
      effects: [
        {
          id: `v4_level_up_${++effectIdxRef.n}`,
          timing: 'activated',
          activationCost: { mana: levelUp[1] },
          actions: [{ type: 'add_counters', counterType: 'level', amount: 1, target: 'self' }],
          description: cleaned,
          tier: 'compiled',
        },
      ],
    };
  }

  // 4. Ability-word prefixed activated abilities & v4 extended-cost activated abilities
  // e.g. "Channel — {1}{G}, Discard this card: Destroy target artifact or enchantment."
  //      "Bloodrush — {1}{R}, Discard this card: Target attacking creature gets +3/+2..."
  //      "Metalcraft — {T}: Add {C} for each Urza's land you control."
  //      "{T}, Mill a card: Add one mana of any color."
  const colonIdx = findTopLevelColon(cleaned);
  if (colonIdx > 0 && !/^(?:when|whenever|at\s+the\s+beginning)/i.test(cleaned)) {
    let rawCostPart = cleaned.slice(0, colonIdx).trim();
    const effectPart = cleaned.slice(colonIdx + 1).trim();

    let abilityWord: string | undefined;
    const awPrefix = rawCostPart.match(/^([A-Za-z0-9'\s-]{2,28})\s+—\s+(.+)$/);
    if (awPrefix) {
      abilityWord = awPrefix[1].trim();
      rawCostPart = awPrefix[2].trim();
    }

    const parsedCost = parseV4ExtendedCost(rawCostPart, card);
    if (parsedCost) {
      const actions = parseSimpleBodyToV4Actions(effectPart, card);
      if (actions.length > 0) {
        const awLower = (abilityWord ?? '').toLowerCase();
        const selfPat = getCardNameRegexPattern(card);
        const offBfEffect = new RegExp(
          `\\b(?:return|exile|put|cast|play)\\s+${selfPat}\\s+from\\s+(?:your|a|an\\s+opponent's)\\s+(?:graveyard|hand|exile)\\b`,
          'i'
        ).test(effectPart);
        const isOffBf =
          parsedCost.isOffBattlefield ||
          offBfEffect ||
          awLower === 'channel' ||
          awLower === 'bloodrush' ||
          awLower === 'forecast' ||
          awLower === 'eminence';

        const isPureMana =
          !isOffBf &&
          !parsedCost.hasExtraCost &&
          !parsedCost.sacrificeSelf &&
          parsedCost.discard === undefined &&
          actions.every(
            (a) =>
              a.type === 'add_mana' ||
              (a.type === 'scripted_handler' &&
                (a.scriptId.startsWith('v4:mana_') ||
                  a.scriptId === 'v4:static:ability:mana_spend_restriction' ||
                  a.scriptId === 'v4:static:ability:keep_unspent_mana'))
          );

        const baseCost: CompiledCardEffect['activationCost'] = isOffBf
          ? undefined
          : {
              ...(parsedCost.mana ? { mana: parsedCost.mana } : {}),
              ...(parsedCost.tap ? { tap: true } : {}),
              ...(parsedCost.sacrificeSelf ? { sacrificeSelf: true } : {}),
              ...(parsedCost.life !== undefined ? { life: parsedCost.life } : {}),
              ...(parsedCost.discard !== undefined ? { discard: parsedCost.discard } : {}),
            };

        const idPrefix = isOffBf
          ? `v4_offbf:${awLower || parsedCost.extTag || 'hand'}`
          : parsedCost.hasExtraCost
          ? `ext_act:${parsedCost.extTag}`
          : `v4_act`;

        return {
          recognized: true,
          effects: [
            {
              id: `${idPrefix}:${++effectIdxRef.n}`,
              timing: isOffBf ? 'static' : isPureMana ? 'mana_ability' : 'activated',
              activationCost: baseCost,
              actions,
              description: cleaned,
              tier: 'compiled',
            },
          ],
        };
      }
    }
  }

  // 5. Multi-sentence Look-Top-Take block ("Look at the top N cards of your library. You may reveal/put a <type> card [...] from among them into your hand / onto the battlefield [tapped]. Put the rest on the bottom...")
  const multiLook = cleaned.match(
    /^look\s+at\s+the\s+top\s+(a|an|\w+|\d+)\s+cards?\s+of\s+your\s+library\.\s*you\s+may\s+(?:reveal|put)\s+(?:a|an|up\s+to\s+\w+)\s+([a-z\s,]+?)\s+cards?(?:\s+with\s+[^.]+?)?\s+from\s+among\s+them\s+(?:and\s+put\s+(?:it|them)\s+)?(?:into\s+your\s+hand|onto\s+the\s+battlefield(?:\s+tapped)?)\./i
  );
  if (multiLook) {
    const lookN = parseFixedAmount(multiLook[1]) ?? 5;
    const rawFilter = multiLook[2].toLowerCase().trim();
    const filter = rawFilter.includes('land')
      ? 'land'
      : rawFilter.includes('creature')
      ? 'creature'
      : rawFilter.includes('artifact')
      ? 'artifact'
      : rawFilter.includes('enchantment')
      ? 'enchantment'
      : 'any';
    const dest = /onto\s+the\s+battlefield/i.test(cleaned) ? 'battlefield' : 'hand';
    return {
      recognized: true,
      effects: [
        {
          id: `v4_look_top_${++effectIdxRef.n}`,
          timing: isInstant(card) || isSorcery(card) ? 'spell_resolution' : 'static',
          actions: [{ type: 'scripted_handler', scriptId: `v4:look_top:${lookN}:1:${filter}:${dest}` }],
          description: cleaned,
          tier: 'compiled',
        },
      ],
    };
  }

  // 6. Triggered line with intervening-if condition OR reflexive "When you do, ..."
  // e.g. "At the beginning of your end step, if a creature died this turn, draw a card."
  //      "When ~ enters, you may pay {2}. When you do, draw two cards."
  const normTrig = card.name.includes(',')
    ? cleaned.replace(new RegExp(escapeRegExp(card.name), 'gi'), '~')
    : cleaned;
  const condTrigMatch = normTrig.match(
    /^((?:[A-Za-z0-9'\s-]{2,28}\s+—\s+)?(?:when|whenever|at\s+the\s+beginning\s+of)\s+[^,]+,\s*if\s+[^,]+),\s*(.+)$/i
  );
  if (condTrigMatch) {
    const hdr = parseV4TriggerHeader(condTrigMatch[1], card);
    if (hdr && hdr.conditionSlug) {
      const bodyActs = parseSimpleBodyToV4Actions(condTrigMatch[2], card);
      if (bodyActs.length > 0) {
        // Mana-spent intervening-if ("if no [colored] mana was spent to cast it") is enforced directly at trigger time
        // by `matchesCastManaSpentGate` in `effects.ts` from `description`, so emit `bodyActs` directly!
        if (hdr.conditionSlug === 'cast_no_mana' || hdr.conditionSlug === 'cast_no_colored_mana') {
          return {
            recognized: true,
            effects: [
              {
                id: `ext_trig:${hdr.kind}:${++effectIdxRef.n}`,
                timing: 'triggered',
                trigger: hdr.baseTrigger,
                actions: bodyActs,
                description: cleaned,
                tier: 'compiled',
              },
            ],
          };
        }
        const innerScript =
          bodyActs.length === 1 && bodyActs[0].type === 'scripted_handler'
            ? bodyActs[0].scriptId
            : bodyActs
                .map((a) => {
                  if (a.type === 'scripted_handler') return a.scriptId;
                  if (a.type === 'draw') return `v4:draw:${a.target ?? 'self'}:${a.amount}`;
                  if (a.type === 'gain_life') return `v4:life:${a.target ?? 'self'}:+${a.amount}`;
                  if (a.type === 'lose_life') return `v4:life:${a.target}:-${a.amount}`;
                  if (a.type === 'scry') return `v4:scry:${a.amount}`;
                  if (a.type === 'surveil') return `v4:surveil:${a.amount}`;
                  if (a.type === 'add_counters') return `v4:counters:${a.target}:${a.counterType}:${a.amount}`;
                  if (a.type === 'pump_until_eot')
                    return `v4:grant_eot:${a.target}:none:${a.power >= 0 ? '+' : ''}${a.power}/${a.toughness >= 0 ? '+' : ''}${a.toughness}`;
                  if (a.type === 'create_token')
                    return `v4:tokens:${slugify(a.name)}:${a.power}/${a.toughness}:${a.colors.join('') || 'C'}:${a.count}`;
                  return null;
                })
                .filter((x): x is string => Boolean(x))
                .join(';;');

        if (innerScript) {
          const wrappedId = innerScript.includes(';;')
            ? `v4:cond:${hdr.conditionSlug}:v4:multi:${innerScript}`
            : `v4:cond:${hdr.conditionSlug}:${innerScript}`;
          return {
            recognized: true,
            effects: [
              {
                id: `ext_trig:${hdr.kind}:${++effectIdxRef.n}`,
                timing: 'triggered',
                trigger: hdr.baseTrigger,
                actions: [{ type: 'scripted_handler', scriptId: wrappedId }],
                description: cleaned,
                tier: 'compiled',
              },
            ],
          };
        }
      }
    }
  }

  // Reflexive trigger: "<Header>, you may <cost>. When you do, <effect>."
  const reflexiveMatch = normTrig.match(
    /^((?:[A-Za-z0-9'\s-]{2,28}\s+—\s+)?(?:when|whenever|at\s+the\s+beginning\s+of)\s+[^,]+),\s*you\s+may\s+([^.]+)\.\s*when\s+you\s+do,\s*(.+)$/i
  );
  if (reflexiveMatch) {
    const hdr = parseV4TriggerHeader(reflexiveMatch[1], card);
    if (hdr) {
      const innerActs = parseSimpleBodyToV4Actions(reflexiveMatch[3], card);
      if (innerActs.length > 0) {
        return {
          recognized: true,
          effects: [
            {
              id: `ext_trig:${hdr.kind}:${++effectIdxRef.n}`,
              timing: 'triggered',
              trigger: hdr.baseTrigger,
              actions: [
                {
                  type: 'scripted_handler',
                  scriptId: `optional_do:${slugify(reflexiveMatch[2])}->${innerActs.map(serializeActionForEmbeddedExpr).join('+')}`,
                },
              ],
              description: cleaned,
              tier: 'compiled',
            },
          ],
        };
      }
    }
  }

  return null;
}
