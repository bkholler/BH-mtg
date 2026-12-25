import type { CardInstance, ManaColor, Step, ZoneType } from '@/types';

export interface TokenPreset {
  label: string;
  name: string;
  power: number;
  toughness: number;
  colors: ManaColor[];
  typeLine: string;
  keywords: string[];
  oracleText?: string;
}

export const EXPANDED_TOKEN_PRESETS: TokenPreset[] = [
  {
    label: '1/1 Squirrel',
    name: 'Squirrel',
    power: 1,
    toughness: 1,
    colors: ['G'],
    typeLine: 'Token Creature — Squirrel',
    keywords: [],
  },
  {
    label: 'Treasure',
    name: 'Treasure',
    power: 0,
    toughness: 0,
    colors: [],
    typeLine: 'Token Artifact — Treasure',
    keywords: [],
    oracleText: '{T}, Sacrifice this artifact: Add one mana of any color.',
  },
  {
    label: 'Food',
    name: 'Food',
    power: 0,
    toughness: 0,
    colors: [],
    typeLine: 'Token Artifact — Food',
    keywords: [],
    oracleText: '{2}, {T}, Sacrifice this artifact: You gain 3 life.',
  },
  {
    label: 'Clue',
    name: 'Clue',
    power: 0,
    toughness: 0,
    colors: [],
    typeLine: 'Token Artifact — Clue',
    keywords: [],
    oracleText: '{2}, Sacrifice this artifact: Draw a card.',
  },
  {
    label: 'Blood',
    name: 'Blood',
    power: 0,
    toughness: 0,
    colors: [],
    typeLine: 'Token Artifact — Blood',
    keywords: [],
    oracleText: '{1}, {T}, Discard a card, Sacrifice this artifact: Draw a card.',
  },
  {
    label: 'Map',
    name: 'Map',
    power: 0,
    toughness: 0,
    colors: [],
    typeLine: 'Token Artifact — Map',
    keywords: [],
    oracleText: '{1}, {T}, Sacrifice this artifact: Target creature you control explores. Activate only as a sorcery.',
  },
  {
    label: 'Powerstone',
    name: 'Powerstone',
    power: 0,
    toughness: 0,
    colors: [],
    typeLine: 'Token Artifact — Powerstone',
    keywords: [],
    oracleText: "{T}: Add {C}. This mana can't be spent to cast a nonartifact spell.",
  },
  {
    label: 'Junk',
    name: 'Junk',
    power: 0,
    toughness: 0,
    colors: [],
    typeLine: 'Token Artifact — Junk',
    keywords: [],
    oracleText: '{T}, Sacrifice this artifact: Exile the top card of your library. You may play that card this turn.',
  },
  {
    label: 'Incubator',
    name: 'Incubator',
    power: 0,
    toughness: 0,
    colors: [],
    typeLine: 'Token Artifact — Incubator',
    keywords: [],
    oracleText: '{2}: Transform this artifact into a 0/0 Phyrexian artifact creature.',
  },
  {
    label: '1/1 Faerie',
    name: 'Faerie',
    power: 1,
    toughness: 1,
    colors: ['U', 'B'],
    typeLine: 'Token Creature — Faerie',
    keywords: ['Flying'],
  },
  {
    label: '1/1 Elf',
    name: 'Elf Warrior',
    power: 1,
    toughness: 1,
    colors: ['G'],
    typeLine: 'Token Creature — Elf Warrior',
    keywords: [],
  },
  {
    label: '1/1 Rabbit',
    name: 'Rabbit',
    power: 1,
    toughness: 1,
    colors: ['W'],
    typeLine: 'Token Creature — Rabbit',
    keywords: [],
  },
  {
    label: '1/1 Bird',
    name: 'Bird',
    power: 1,
    toughness: 1,
    colors: ['W', 'U'],
    typeLine: 'Token Creature — Bird',
    keywords: ['Flying'],
  },
  {
    label: '2/2 Zombie',
    name: 'Zombie',
    power: 2,
    toughness: 2,
    colors: ['B'],
    typeLine: 'Token Creature — Zombie',
    keywords: [],
  },
  {
    label: '1/1 Soldier',
    name: 'Soldier',
    power: 1,
    toughness: 1,
    colors: ['W'],
    typeLine: 'Token Creature — Soldier',
    keywords: [],
  },
  {
    label: '1/1 Goblin',
    name: 'Goblin',
    power: 1,
    toughness: 1,
    colors: ['R'],
    typeLine: 'Token Creature — Goblin',
    keywords: [],
  },
  {
    label: '4/4 Angel',
    name: 'Angel',
    power: 4,
    toughness: 4,
    colors: ['W'],
    typeLine: 'Token Creature — Angel',
    keywords: ['Flying'],
  },
  {
    label: '1/1 Construct',
    name: 'Construct',
    power: 1,
    toughness: 1,
    colors: [],
    typeLine: 'Token Artifact Creature — Construct',
    keywords: [],
  },
  {
    label: '3/3 Beast',
    name: 'Beast',
    power: 3,
    toughness: 3,
    colors: ['G'],
    typeLine: 'Token Creature — Beast',
    keywords: [],
  },
  {
    label: '1/1 Spirit',
    name: 'Spirit',
    power: 1,
    toughness: 1,
    colors: ['W'],
    typeLine: 'Token Creature — Spirit',
    keywords: ['Flying'],
  },
  {
    label: '5/5 Dragon',
    name: 'Dragon',
    power: 5,
    toughness: 5,
    colors: ['R'],
    typeLine: 'Token Creature — Dragon',
    keywords: ['Flying'],
  },
  {
    label: '1/1 Thopter',
    name: 'Thopter',
    power: 1,
    toughness: 1,
    colors: [],
    typeLine: 'Token Artifact Creature — Thopter',
    keywords: ['Flying'],
  },
  {
    label: '1/1 Human',
    name: 'Human',
    power: 1,
    toughness: 1,
    colors: ['W'],
    typeLine: 'Token Creature — Human',
    keywords: [],
  },
  {
    label: '1/1 Ally',
    name: 'Ally',
    power: 1,
    toughness: 1,
    colors: ['W'],
    typeLine: 'Token Creature — Ally',
    keywords: [],
  },
  {
    label: '1/1 Devil',
    name: 'Devil',
    power: 1,
    toughness: 1,
    colors: ['R'],
    typeLine: 'Token Creature — Devil',
    keywords: [],
    oracleText: 'When this creature dies, it deals 1 damage to any target.',
  },
  {
    label: '1/1 Servo',
    name: 'Servo',
    power: 1,
    toughness: 1,
    colors: [],
    typeLine: 'Token Artifact Creature — Servo',
    keywords: [],
  },
  {
    label: '0/1 Eldrazi Spawn',
    name: 'Eldrazi Spawn',
    power: 0,
    toughness: 1,
    colors: [],
    typeLine: 'Token Creature — Eldrazi Spawn',
    keywords: [],
    oracleText: 'Sacrifice this creature: Add {C}.',
  },
  {
    label: '1/1 Citizen',
    name: 'Citizen',
    power: 1,
    toughness: 1,
    colors: ['G', 'W'],
    typeLine: 'Token Creature — Citizen',
    keywords: [],
  },
  {
    label: '1/1 Fish',
    name: 'Fish',
    power: 1,
    toughness: 1,
    colors: ['U'],
    typeLine: 'Token Creature — Fish',
    keywords: [],
  },
  {
    label: '1/1 Shapeshifter',
    name: 'Shapeshifter',
    power: 1,
    toughness: 1,
    colors: [],
    typeLine: 'Token Creature — Shapeshifter',
    keywords: ['Changeling'],
  },
];

export const QUICK_CARD_COUNTERS = [
  '+1/+1',
  '-1/-1',
  'loyalty',
  'lore',
  'defense',
  'shield',
  'stun',
  'finality',
  'oil',
  'charge',
  'time',
  'collection',
  'fellowship',
  'quest',
  'page',
  'age',
  'level',
  'void',
  'flying',
];

export const QUICK_PLAYER_COUNTERS: Array<{ key: string; label: string; short: string }> = [
  { key: 'energy', label: 'Energy', short: 'E' },
  { key: 'experience', label: 'Experience', short: 'XP' },
  { key: 'rad', label: 'Rad', short: 'Rad' },
  { key: 'storm', label: 'Storm', short: 'Storm' },
  { key: 'ticket', label: 'Tickets', short: 'Tkt' },
  { key: 'speed', label: 'Speed', short: 'Spd' },
];

export const QUICK_KEYWORDS = [
  'Flying',
  'First Strike',
  'Double Strike',
  'Deathtouch',
  'Lifelink',
  'Trample',
  'Vigilance',
  'Haste',
  'Hexproof',
  'Shroud',
  'Indestructible',
  'Menace',
  'Reach',
  'Defender',
  'Unblockable',
  'Ward {2}',
  'Infect',
  'Wither',
];

export const QUICK_CARD_NOTES = [
  'Named: Faeries',
  'Goaded',
  'Ring-bearer',
  'Suspected',
  'Monstrous',
  'Imprinted',
  'Exiled w/ Play',
  'Airbent',
  'Class Lv 2',
  'Class Lv 3',
  'Room Unlocked',
];

export const QUICK_MANUAL_TYPES = [
  'Artifact',
  'Enchantment',
  'Creature',
  'Land',
  'Pirate',
  'Food',
  'Elk',
  'Insect',
  'Frog',
  'Citizen',
  'Toy',
  'Coward',
  'Faerie',
  'Spirit',
  'Bird',
  'Illusion',
];

export interface CharacteristicPreset {
  label: string;
  title: string;
  colors?: ManaColor[];
  typeLineOverride?: string;
  addTypes?: string[];
  removeTypes?: string[];
  abilitiesRemoved?: boolean;
  untilEndOfTurn?: boolean;
  basePower?: number;
  baseToughness?: number;
  grantKeyword?: string;
}

export const QUICK_CHARACTERISTIC_PRESETS: CharacteristicPreset[] = [
  {
    label: '+Artifact (EOT)',
    title: 'Liquimetal Torque / Liquimetal Coating — becomes an Artifact in addition until EOT',
    addTypes: ['Artifact'],
    untilEndOfTurn: true,
  },
  {
    label: 'Not a Creature',
    title: 'Enduring Curiosity/Vitality/Innocence or Devotion God — remove Creature type',
    removeTypes: ['Creature'],
  },
  {
    label: 'No Abilities (EOT)',
    title: 'Final Showdown / Azure Beastbinder — loses all abilities until EOT',
    abilitiesRemoved: true,
    untilEndOfTurn: true,
  },
  {
    label: 'Darksteel Insect',
    title: 'Darksteel Mutation — 0/1 colorless Insect Artifact Creature, loses all abilities, Indestructible',
    colors: [],
    typeLineOverride: 'Artifact Creature — Insect',
    abilitiesRemoved: true,
    basePower: 0,
    baseToughness: 1,
    grantKeyword: 'Indestructible',
  },
  {
    label: 'Moon Land',
    title: 'Imprisoned in the Moon — colorless Land, loses all abilities',
    colors: [],
    typeLineOverride: 'Land',
    abilitiesRemoved: true,
  },
  {
    label: '3/3 Green Elk',
    title: 'Oko, Thief of Crowns — 3/3 green Elk, loses all abilities',
    colors: ['G'],
    typeLineOverride: 'Creature — Elk',
    abilitiesRemoved: true,
    basePower: 3,
    baseToughness: 3,
  },
  {
    label: '1/1 Blue Frog (EOT)',
    title: "Polymorphist's Jest — 1/1 blue Frog, loses all abilities until EOT",
    colors: ['U'],
    typeLineOverride: 'Creature — Frog',
    abilitiesRemoved: true,
    untilEndOfTurn: true,
    basePower: 1,
    baseToughness: 1,
  },
  {
    label: '1/1 Citizen',
    title: 'Honest Work — 1/1 colorless Citizen, loses all abilities',
    colors: [],
    typeLineOverride: 'Creature — Citizen',
    abilitiesRemoved: true,
    basePower: 1,
    baseToughness: 1,
  },
  {
    label: '0/2 Toy Artifact',
    title: 'Unable to Scream — 0/2 Toy Artifact Creature, loses all abilities',
    typeLineOverride: 'Artifact Creature — Toy',
    abilitiesRemoved: true,
    basePower: 0,
    baseToughness: 2,
  },
  {
    label: '+Pirate',
    title: 'Don Andres, the Renegade — becomes a Pirate in addition to its other types',
    addTypes: ['Pirate'],
  },
  {
    label: '+Food',
    title: 'Ragost, Deft Gastronaut — becomes a Food in addition to its other types',
    addTypes: ['Food'],
  },
];

export const UNDERCITY_ROOMS = [
  'Secret Entrance',
  'Forge',
  'Lost Well',
  'Trap!',
  'Arena',
  'Stash',
  'Archives',
  'Catacombs',
  'Throne of the Dead Three',
];

export const ALL_MANUAL_STEPS: Array<{ step: Step; label: string }> = [
  { step: 'untap', label: 'Untap' },
  { step: 'upkeep', label: 'Upkeep' },
  { step: 'draw', label: 'Draw' },
  { step: 'precombat_main', label: 'Main 1' },
  { step: 'beginning_of_combat', label: 'Begin Cbt' },
  { step: 'declare_attackers', label: 'Attackers' },
  { step: 'declare_blockers', label: 'Blockers' },
  { step: 'first_strike_damage', label: '1st Strike' },
  { step: 'combat_damage', label: 'Combat Dmg' },
  { step: 'end_of_combat', label: 'End Cbt' },
  { step: 'postcombat_main', label: 'Main 2' },
  { step: 'end_step', label: 'End Step' },
  { step: 'cleanup', label: 'Cleanup' },
];

export const ALL_MOVE_ZONES: ZoneType[] = [
  'battlefield',
  'hand',
  'stack',
  'graveyard',
  'exile',
  'command',
  'library',
];

/** Display-only helper: returns active face name/type/mana/oracle for DFCs (no rules calculation). */
export function getActiveCardFaceDisplay(instance: CardInstance): {
  name: string;
  manaCost?: string;
  typeLine: string;
  oracleText: string;
  hasMultipleFaces: boolean;
  faceIndex: number;
} {
  const faces = instance.card.cardFaces;
  const hasMultipleFaces = Boolean(faces && faces.length > 1);
  const faceIndex = hasMultipleFaces ? (instance.activeFaceIndex ?? 0) % faces!.length : 0;
  const activeFace = hasMultipleFaces ? faces![faceIndex] : undefined;

  return {
    name: activeFace?.name || instance.card.name,
    manaCost: activeFace?.manaCost ?? instance.card.manaCost,
    typeLine: activeFace?.typeLine || instance.card.typeLine,
    oracleText: activeFace?.oracleText ?? instance.card.oracleText,
    hasMultipleFaces,
    faceIndex,
  };
}

/** Display-only check whether a permanent is phased out (checks both explicit flag and internal tag). */
export function isPermanentPhasedOutDisplay(instance: CardInstance): boolean {
  return Boolean(instance.phasedOut || instance.notes?.includes('__phased_out:'));
}

/** Display-only label that masks hidden face-down permanents cleanly (never shows raw "Hidden Card"). */
export function getCardDisplayLabel(instance: CardInstance): string {
  if (instance.faceDown) {
    if (instance.card.name === 'Hidden Card') {
      return 'Face-Down Creature (2/2)';
    }
    return `Face-Down (${getActiveCardFaceDisplay(instance).name})`;
  }
  return getActiveCardFaceDisplay(instance).name;
}

const DISPLAY_SUPERTYPES = new Set(['Basic', 'Legendary', 'Snow', 'World', 'Ongoing']);
const DISPLAY_CARD_TYPES = new Set([
  'Artifact',
  'Battle',
  'Creature',
  'Enchantment',
  'Instant',
  'Kindred',
  'Land',
  'Planeswalker',
  'Sorcery',
  'Tribal',
]);

const DISPLAY_TAG_SEP = ' | ';
const DISPLAY_WUBRG: readonly ManaColor[] = ['W', 'U', 'B', 'R', 'G'];

function readDisplayNoteTag(notes: string | undefined, key: string): string | null {
  if (!notes || notes.indexOf(key) === -1) return null;
  const prefix = `__${key}:`;
  let searchFrom = 0;
  while (searchFrom < notes.length) {
    const idx = notes.indexOf(prefix, searchFrom);
    if (idx === -1) return null;
    const atBoundary =
      idx === 0 || (idx >= DISPLAY_TAG_SEP.length && notes.slice(idx - DISPLAY_TAG_SEP.length, idx) === DISPLAY_TAG_SEP);
    if (atBoundary) {
      const start = idx + prefix.length;
      const end = notes.indexOf(DISPLAY_TAG_SEP, start);
      return (end === -1 ? notes.slice(start) : notes.slice(start, end)).trim();
    }
    searchFrom = idx + 1;
  }
  return null;
}

function isDisplayTagExpired(notes: string | undefined, expKey: string, turnNumber?: number): boolean {
  if (turnNumber === undefined) return false;
  const raw = readDisplayNoteTag(notes, expKey);
  if (raw === null) return false;
  const exp = Number.parseInt(raw, 10);
  return Number.isFinite(exp) && turnNumber > exp;
}

function getManualColorsDisplay(instance: CardInstance, turnNumber?: number): ManaColor[] | null {
  const raw = readDisplayNoteTag(instance.notes, 'manual_colors');
  if (raw === null) return null;
  if (isDisplayTagExpired(instance.notes, 'manual_colors_exp', turnNumber)) return null;
  if (raw === 'NONE' || raw === '') return [];
  const tokens = raw.split(',').map((t) => t.trim());
  return DISPLAY_WUBRG.filter((c) => tokens.includes(c));
}

function getManualTypeDisplay(
  instance: CardInstance,
  turnNumber?: number,
): { typeLineOverride?: string; addedTypes: string[]; removedTypes: string[] } | null {
  const rawLine = readDisplayNoteTag(instance.notes, 'manual_typeline');
  const rawAdd = readDisplayNoteTag(instance.notes, 'manual_add_types');
  const rawRem = readDisplayNoteTag(instance.notes, 'manual_rem_types');
  const addedTypes = rawAdd ? rawAdd.split(',').map((s) => s.trim()).filter(Boolean) : [];
  const removedTypes = rawRem ? rawRem.split(',').map((s) => s.trim()).filter(Boolean) : [];
  if (rawLine === null && addedTypes.length === 0 && removedTypes.length === 0) return null;
  if (isDisplayTagExpired(instance.notes, 'manual_type_exp', turnNumber)) return null;
  return { typeLineOverride: rawLine ?? undefined, addedTypes, removedTypes };
}

/** Display-only check whether a manual color override on `instance` is active on `turnNumber`. */
export function hasActiveColorOverrideDisplay(instance: CardInstance, turnNumber?: number): boolean {
  return getManualColorsDisplay(instance, turnNumber) !== null;
}

/** Display-only check whether a manual type override on `instance` is active on `turnNumber`. */
export function hasActiveTypeOverrideDisplay(instance: CardInstance, turnNumber?: number): boolean {
  return getManualTypeDisplay(instance, turnNumber) !== null;
}

/** Display-only active full replacement type line override (if set), or empty string. */
export function getManualTypeLineOverrideDisplay(instance: CardInstance, turnNumber?: number): string {
  return getManualTypeDisplay(instance, turnNumber)?.typeLineOverride ?? '';
}

/** Display-only check whether manual "loses all abilities" override on `instance` is active on `turnNumber`. */
export function isManualAbilitiesRemovedDisplay(instance: CardInstance, turnNumber?: number): boolean {
  if (readDisplayNoteTag(instance.notes, 'manual_no_abilities') !== '1') return false;
  if (isDisplayTagExpired(instance.notes, 'manual_no_abilities_exp', turnNumber)) return false;
  return true;
}

/** Display-only effective colors (honoring active manual color override). */
export function getEffectiveCardColorsDisplay(instance: CardInstance, turnNumber?: number): ManaColor[] {
  const manualColors = getManualColorsDisplay(instance, turnNumber);
  if (manualColors !== null) {
    return manualColors;
  }
  const face = getActiveCardFaceDisplay(instance);
  const raw =
    instance.card.cardFaces?.[face.faceIndex]?.colors ??
    (instance.card.colors.length > 0 ? instance.card.colors : instance.card.colorIdentity);
  return raw.filter((c) => c !== 'C');
}

/** Display-only effective type line (honoring active manual type overrides). */
export function getEffectiveCardTypeLineDisplay(instance: CardInstance, turnNumber?: number): string {
  const manualType = getManualTypeDisplay(instance, turnNumber);
  const baseLine =
    manualType?.typeLineOverride !== undefined
      ? manualType.typeLineOverride
      : getActiveCardFaceDisplay(instance).typeLine;

  if (!manualType || (manualType.addedTypes.length === 0 && manualType.removedTypes.length === 0)) {
    return baseLine;
  }

  const primary = (baseLine.includes('//') ? baseLine.split('//')[0] : baseLine).trim();
  const parts = primary.split(/\s+[—–-]\s+/);
  const leftWords = (parts[0] ?? '').trim().split(/\s+/).filter(Boolean);
  const rightWords = (parts[1] ?? '').trim().split(/\s+/).filter(Boolean);
  let isToken = false;
  const supers: string[] = [];
  const types: string[] = [];
  const subs: string[] = [...rightWords];

  for (const w of leftWords) {
    const t = w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    if (t === 'Token') isToken = true;
    else if (DISPLAY_SUPERTYPES.has(t)) supers.push(t);
    else if (DISPLAY_CARD_TYPES.has(t)) types.push(t);
    else types.push(w);
  }
  for (const rawAdd of manualType.addedTypes) {
    const tok = rawAdd.trim();
    if (!tok) continue;
    const t = tok.charAt(0).toUpperCase() + tok.slice(1).toLowerCase();
    if (DISPLAY_SUPERTYPES.has(t)) {
      if (!supers.some((s) => s.toLowerCase() === t.toLowerCase())) supers.push(t);
    } else if (DISPLAY_CARD_TYPES.has(t)) {
      if (!types.some((c) => c.toLowerCase() === t.toLowerCase())) types.push(t);
    } else if (!subs.some((s) => s.toLowerCase() === tok.toLowerCase())) {
      subs.push(tok);
    }
  }
  if (manualType.removedTypes.length > 0) {
    const rem = new Set(manualType.removedTypes.map((r) => r.trim().toLowerCase()));
    for (let i = supers.length - 1; i >= 0; i--) if (rem.has(supers[i].toLowerCase())) supers.splice(i, 1);
    for (let i = types.length - 1; i >= 0; i--) if (rem.has(types[i].toLowerCase())) types.splice(i, 1);
    for (let i = subs.length - 1; i >= 0; i--) if (rem.has(subs[i].toLowerCase())) subs.splice(i, 1);
  }
  const left = [...(isToken ? ['Token'] : []), ...supers, ...types].join(' ');
  return subs.length > 0 ? `${left} — ${subs.join(' ')}` : left;
}

/** Display-only compact summary label for active manual color/type overrides on a card frame. */
export function getManualCharacteristicSummaryDisplay(
  instance: CardInstance,
  turnNumber?: number,
): {
  colorBadge: string | null;
  typeBadge: string | null;
  abilitiesRemoved: boolean;
  abilitiesRemovedUntilEot: boolean;
} {
  const manualColors = getManualColorsDisplay(instance, turnNumber);
  const colorBadge =
    manualColors !== null
      ? manualColors.length > 0
        ? `Color: ${manualColors.join('')}`
        : 'Colorless'
      : null;
  const manualType = getManualTypeDisplay(instance, turnNumber);
  let typeBadge: string | null = null;
  if (manualType) {
    if (manualType.typeLineOverride) {
      typeBadge = manualType.typeLineOverride;
    } else {
      const segs: string[] = [];
      if (manualType.addedTypes.length) segs.push(...manualType.addedTypes.map((t) => `+${t}`));
      if (manualType.removedTypes.length) segs.push(...manualType.removedTypes.map((t) => `-${t}`));
      typeBadge = segs.join(' ');
    }
  }
  const abilitiesRemoved = isManualAbilitiesRemovedDisplay(instance, turnNumber);
  return {
    colorBadge,
    typeBadge,
    abilitiesRemoved,
    abilitiesRemovedUntilEot:
      abilitiesRemoved && readDisplayNoteTag(instance.notes, 'manual_no_abilities_exp') !== null,
  };
}
