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
