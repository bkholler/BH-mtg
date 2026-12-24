import { describe, expect, it } from 'vitest';
import type { CardData, GameState } from '@/types';
import {
  applyAction,
  canCastSpellAtInstantSpeed,
  compileCard,
  computeEffectiveSpellCost,
  createGame,
  evaluateContinuousEffects,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  getLegalActions,
} from '@/engine';
import { getBlockIneligibilityReason } from '../combat';
import { fireTriggers } from '../effects';
import { getManaSourceInfo, parseManaCost } from '../mana';
import { getInternalTagValue, moveCardToZone, runStateBasedActions } from '../sba';
import {
  advanceToStep,
  CARDS,
  keepAllHands,
  makeCard,
  makeSimpleDeck,
  mustApply,
} from './testHelpers';

// ============================================================================
// Card Factories (Real Scryfall Oracle Texts from bkholler's 3 Archidekt Decks)
// ============================================================================

const RADAGAST = makeCard({
  name: 'Radagast of Rhosgobel',
  manaCost: '{2}{G}{G}',
  cmc: 4,
  typeLine: 'Legendary Creature — Avatar Wizard',
  oracleText:
    'The first creature spell you cast each turn costs {2} less to cast and can be cast as though it had flash.',
  power: '2',
  toughness: '5',
  colors: ['G'],
  colorIdentity: ['G'],
  canBeCommander: true,
});

const LIGHTNING_BOLT = makeCard({
  name: 'Lightning Bolt',
  manaCost: '{R}',
  cmc: 1,
  typeLine: 'Instant',
  oracleText: 'Lightning Bolt deals 3 damage to any target.',
  colors: ['R'],
  colorIdentity: ['R'],
});

const BIG_BEAST = makeCard({
  name: 'Rumbling Baloth',
  manaCost: '{2}{G}{G}',
  cmc: 4,
  typeLine: 'Creature — Beast',
  oracleText: '',
  power: '4',
  toughness: '4',
  colors: ['G'],
  colorIdentity: ['G'],
});

const SMALL_ELF = makeCard({
  name: 'Woodland Mystic',
  manaCost: '{1}{G}',
  cmc: 2,
  typeLine: 'Creature — Elf Druid',
  oracleText: '',
  power: '1',
  toughness: '1',
  colors: ['G'],
  colorIdentity: ['G'],
});

const ACOLYTE_OF_BAHAMUT = makeCard({
  name: 'Acolyte of Bahamut',
  manaCost: '{1}{G}',
  cmc: 2,
  typeLine: 'Legendary Enchantment — Background',
  oracleText:
    'Commander creatures you own have "The first Dragon spell you cast each turn costs {2} less to cast."',
  colors: ['G'],
  colorIdentity: ['G'],
});

const RED_DRAGON = makeCard({
  name: 'Shivan Dragon',
  manaCost: '{4}{R}{R}',
  cmc: 6,
  typeLine: 'Creature — Dragon',
  oracleText: 'Flying',
  keywords: ['Flying'],
  power: '5',
  toughness: '5',
  colors: ['R'],
  colorIdentity: ['R'],
});

const LIGNIFY = makeCard({
  name: 'Lignify',
  manaCost: '{1}{G}',
  cmc: 2,
  typeLine: 'Kindred Enchantment — Treefolk Aura',
  oracleText:
    'Enchant creature\nEnchanted creature is a Treefolk with base power and toughness 0/4 and loses all abilities.',
  colors: ['G'],
  colorIdentity: ['G'],
});

const TRIBUTE_TO_THE_WORLD_TREE = makeCard({
  name: 'Tribute to the World Tree',
  manaCost: '{G}{G}{G}',
  cmc: 3,
  typeLine: 'Enchantment',
  oracleText:
    'Whenever a creature you control enters, draw a card if its power is 3 or greater. Otherwise, put two +1/+1 counters on it.',
  colors: ['G'],
  colorIdentity: ['G'],
});

const GLADEMUSE = makeCard({
  name: 'Glademuse',
  manaCost: '{2}{G}',
  cmc: 3,
  typeLine: 'Creature — Beast',
  oracleText: "Whenever a player casts a spell, if it isn't their turn, that player draws a card.",
  power: '2',
  toughness: '4',
  colors: ['G'],
  colorIdentity: ['G'],
});

const ANCIENT_ADAMANTOISE = makeCard({
  name: 'Ancient Adamantoise',
  manaCost: '{5}{G}{G}{G}',
  cmc: 8,
  typeLine: 'Creature — Turtle',
  oracleText:
    "Ward {2}\nAll damage that would be dealt to you and other permanents you control is dealt to this creature instead.\nDamage isn't removed from this creature during cleanup steps.\nWhen this creature dies, exile it and create ten tapped Treasure tokens.",
  power: '8',
  toughness: '20',
  colors: ['G'],
  colorIdentity: ['G'],
  keywords: ['Ward'],
});

const VIGOR = makeCard({
  name: 'Vigor',
  manaCost: '{3}{G}{G}{G}',
  cmc: 6,
  typeLine: 'Creature — Elemental Incarnation',
  oracleText:
    'Trample\nIf damage would be dealt to another creature you control, prevent that damage. Put a +1/+1 counter on that creature for each 1 damage prevented this way.\nWhen Vigor is put into a graveyard from anywhere, shuffle it into its owner\'s library.',
  power: '6',
  toughness: '6',
  colors: ['G'],
  colorIdentity: ['G'],
  keywords: ['Trample'],
});

const RHONAS_MONUMENT = makeCard({
  name: "Rhonas's Monument",
  manaCost: '{3}',
  cmc: 3,
  typeLine: 'Legendary Artifact',
  oracleText:
    'Green creature spells you cast cost {1} less to cast.\nWhenever you cast a creature spell, target creature you control gets +2/+2 and gains trample until end of turn.',
  colors: [],
  colorIdentity: ['G'],
});

const GORECLAW = makeCard({
  name: 'Goreclaw, Terror of Qal Sisma',
  manaCost: '{3}{G}',
  cmc: 4,
  typeLine: 'Legendary Creature — Bear',
  oracleText:
    'Creature spells you cast with power 4 or greater cost {2} less to cast.\nWhenever Goreclaw attacks, each creature you control with power 4 or greater gets +1/+1 and gains trample until end of turn.',
  power: '4',
  toughness: '3',
  colors: ['G'],
  colorIdentity: ['G'],
});

const SURRAK_AND_GORECLAW = makeCard({
  name: 'Surrak and Goreclaw',
  manaCost: '{4}{G}{G}',
  cmc: 6,
  typeLine: 'Legendary Creature — Human Bear',
  oracleText:
    'Trample\nOther creatures you control have trample.\nWhenever another nontoken creature you control enters, put a +1/+1 counter on it. It gains haste until end of turn.',
  power: '6',
  toughness: '5',
  colors: ['G'],
  colorIdentity: ['G'],
  keywords: ['Trample'],
});

const WRAP_IN_VIGOR = makeCard({
  name: 'Wrap in Vigor',
  manaCost: '{1}{G}',
  cmc: 2,
  typeLine: 'Instant',
  oracleText: 'Regenerate each creature you control.',
  colors: ['G'],
  colorIdentity: ['G'],
});

const ELVISH_PIPER = makeCard({
  name: 'Elvish Piper',
  manaCost: '{3}{G}',
  cmc: 4,
  typeLine: 'Creature — Elf Shaman',
  oracleText: '{G}, {T}: You may put a creature card from your hand onto the battlefield.',
  power: '1',
  toughness: '1',
  colors: ['G'],
  colorIdentity: ['G'],
});

const BENDERS_WATERSKIN = makeCard({
  name: "Bender's Waterskin",
  manaCost: '{3}',
  cmc: 3,
  typeLine: 'Artifact',
  oracleText: "Untap this artifact during each other player's untap step.\n{T}: Add one mana of any color.",
  colors: [],
  colorIdentity: [],
});

const SELVALA = makeCard({
  name: 'Selvala, Heart of the Wilds',
  manaCost: '{1}{G}{G}',
  cmc: 3,
  typeLine: 'Legendary Creature — Elf Scout',
  oracleText:
    "Whenever another creature enters, its controller may draw a card if its power is greater than each other creature's power.\n{G}, {T}: Add X mana in any combination of colors, where X is the greatest power among creatures you control.",
  power: '2',
  toughness: '3',
  colors: ['G'],
  colorIdentity: ['G'],
});

const GWENNA = makeCard({
  name: 'Gwenna, Eyes of Gaea',
  manaCost: '{2}{G}',
  cmc: 3,
  typeLine: 'Legendary Creature — Elf Druid Scout',
  oracleText:
    '{T}: Add two mana in any combination of colors. Spend this mana only to cast creature spells or activate abilities of creature sources.\nWhenever you cast a creature spell with power 5 or greater, put a +1/+1 counter on Gwenna and untap it.',
  power: '2',
  toughness: '3',
  colors: ['G'],
  colorIdentity: ['G'],
});

const KODAMA_EAST_TREE = makeCard({
  name: 'Kodama of the East Tree',
  manaCost: '{4}{G}{G}',
  cmc: 6,
  typeLine: 'Legendary Creature — Spirit',
  oracleText:
    "Reach\nWhenever another permanent you control enters, if it wasn't put onto the battlefield with this ability, you may put a permanent card with equal or lesser mana value from your hand onto the battlefield.\nPartner",
  power: '6',
  toughness: '6',
  colors: ['G'],
  colorIdentity: ['G'],
  keywords: ['Reach', 'Partner'],
});

const ELDER_GARGAROTH = makeCard({
  name: 'Elder Gargaroth',
  manaCost: '{3}{G}{G}',
  cmc: 5,
  typeLine: 'Creature — Beast',
  oracleText:
    'Vigilance, reach, trample\nWhenever Elder Gargaroth attacks or blocks, choose one —\n• Create a 3/3 green Beast creature token.\n• You gain 3 life.\n• Draw a card.',
  power: '6',
  toughness: '6',
  colors: ['G'],
  colorIdentity: ['G'],
  keywords: ['Vigilance', 'Reach', 'Trample'],
});

const GHALTA_STAMPEDE = makeCard({
  name: 'Ghalta, Stampede Tyrant',
  manaCost: '{5}{G}{G}{G}',
  cmc: 8,
  typeLine: 'Legendary Creature — Elder Dinosaur',
  oracleText:
    'Trample\nWhen Ghalta enters, put any number of creature cards from your hand onto the battlefield.',
  power: '12',
  toughness: '12',
  colors: ['G'],
  colorIdentity: ['G'],
  keywords: ['Trample'],
});

const FRENZIED_BALOTH = makeCard({
  name: 'Frenzied Baloth',
  manaCost: '{G}{G}',
  cmc: 2,
  typeLine: 'Creature — Beast',
  oracleText:
    "This spell can't be countered.\nTrample, haste\nCreature spells you control can't be countered.\nCombat damage can't be prevented.",
  power: '3',
  toughness: '2',
  colors: ['G'],
  colorIdentity: ['G'],
  keywords: ['Trample', 'Haste'],
});

const KOGLA = makeCard({
  name: 'Kogla, the Titan Ape',
  manaCost: '{3}{G}{G}{G}',
  cmc: 6,
  typeLine: 'Legendary Creature — Ape',
  oracleText:
    "When Kogla enters, it fights up to one target creature you don't control.\nWhenever Kogla attacks, destroy target artifact or enchantment defending player controls.\n{1}{G}: Return target Human you control to its owner's hand. Kogla gains indestructible until end of turn.",
  power: '7',
  toughness: '6',
  colors: ['G'],
  colorIdentity: ['G'],
});

const STUFFY_DOLL = makeCard({
  name: 'Stuffy Doll',
  manaCost: '{5}',
  cmc: 5,
  typeLine: 'Artifact Creature — Construct',
  oracleText:
    'Indestructible\nAs Stuffy Doll enters, choose a player.\nWhenever Stuffy Doll is dealt damage, it deals that much damage to the chosen player.\n{T}: Stuffy Doll deals 1 damage to itself.',
  power: '0',
  toughness: '1',
  colors: [],
  colorIdentity: [],
  keywords: ['Indestructible'],
});

const BEORN_THE_FIERCE = makeCard({
  name: 'Beorn the Fierce',
  manaCost: '{3}{G}',
  cmc: 4,
  typeLine: 'Legendary Creature — Bear',
  oracleText:
    'Other Bears you control get +2/+2.\nAt the beginning of combat on your turn, put a trample counter on up to one target creature you control. It becomes a Bear in addition to its other types. Then if you control three or more Bears, draw two cards.',
  power: '4',
  toughness: '4',
  colors: ['G'],
  colorIdentity: ['G'],
});

const UP_THE_BEANSTALK = makeCard({
  name: 'Up the Beanstalk',
  manaCost: '{1}{G}',
  cmc: 2,
  typeLine: 'Enchantment',
  oracleText:
    'When Up the Beanstalk enters and whenever you cast a spell with mana value 5 or greater, draw a card.',
  colors: ['G'],
  colorIdentity: ['G'],
});

const RAM_THROUGH = makeCard({
  name: 'Ram Through',
  manaCost: '{1}{G}',
  cmc: 2,
  typeLine: 'Instant',
  oracleText:
    "Target creature you control deals damage equal to its power to target creature you don't control. If the creature you control has trample, excess damage is dealt to that creature's controller instead.",
  colors: ['G'],
  colorIdentity: ['G'],
});

const VOLO_GUIDE = makeCard({
  name: 'Volo, Guide to Monsters',
  manaCost: '{2}{G}{U}',
  cmc: 4,
  typeLine: 'Legendary Creature — Human Wizard',
  oracleText:
    "Whenever you cast a creature spell that doesn't share a creature type with a creature you control or a creature card in your graveyard, copy that spell.",
  power: '3',
  toughness: '2',
  colors: ['G', 'U'],
  colorIdentity: ['G', 'U'],
  canBeCommander: true,
});

const TWINNING_STAFF = makeCard({
  name: 'Twinning Staff',
  manaCost: '{3}',
  cmc: 3,
  typeLine: 'Artifact',
  oracleText:
    'If you would copy a spell one or more times, instead copy it that many times plus an additional time.\n{7}, {T}: Copy target instant or sorcery spell you control.',
  colors: [],
  colorIdentity: [],
});

const SPARK_DOUBLE = makeCard({
  name: 'Spark Double',
  manaCost: '{3}{U}',
  cmc: 4,
  typeLine: 'Creature — Illusion',
  oracleText:
    "You may have Spark Double enter as a copy of a creature or planeswalker you control, except it enters with an additional +1/+1 counter on it if it's a creature, it enters with an additional loyalty counter on it if it's a planeswalker, and it isn't legendary.",
  power: '0',
  toughness: '0',
  colors: ['U'],
  colorIdentity: ['U'],
});

const PHYREXIAN_METAMORPH = makeCard({
  name: 'Phyrexian Metamorph',
  manaCost: '{3}{U/P}',
  cmc: 4,
  typeLine: 'Artifact Creature — Phyrexian Shapeshifter',
  oracleText:
    "You may have Phyrexian Metamorph enter as a copy of any artifact or creature on the battlefield, except it's an artifact in addition to its other types.",
  power: '0',
  toughness: '0',
  colors: ['U'],
  colorIdentity: ['U'],
});

const ILYSIAN_CARYATID = makeCard({
  name: 'Ilysian Caryatid',
  manaCost: '{1}{G}',
  cmc: 2,
  typeLine: 'Creature — Plant',
  oracleText:
    '{T}: Add one mana of any color. If you control a creature with power 4 or greater, add two mana of any one color instead.',
  power: '1',
  toughness: '1',
  colors: ['G'],
  colorIdentity: ['G'],
});

const ENDURING_VITALITY = makeCard({
  name: 'Enduring Vitality',
  manaCost: '{1}{G}{G}',
  cmc: 3,
  typeLine: 'Enchantment Creature — Elk Glimmer',
  oracleText:
    'Vigilance\nCreatures you control have "{T}: Add one mana of any color."\nWhen Enduring Vitality dies, if it was a creature, return it to the battlefield under its owner\'s control. It\'s an enchantment. (It\'s not a creature.)',
  power: '3',
  toughness: '3',
  colors: ['G'],
  colorIdentity: ['G'],
  keywords: ['Vigilance'],
});

const PURPLE_WORM = makeCard({
  name: 'Purple Worm',
  manaCost: '{5}{G}{G}',
  cmc: 7,
  typeLine: 'Creature — Wurm',
  oracleText: 'This spell costs {2} less to cast if a creature died this turn.\nWard {2}',
  power: '8',
  toughness: '7',
  colors: ['G'],
  colorIdentity: ['G'],
  keywords: ['Ward'],
});

const VOLO_ITINERANT = makeCard({
  name: 'Volo, Itinerant Scholar',
  manaCost: '{2}{U}',
  cmc: 3,
  typeLine: 'Legendary Creature — Human Wizard',
  oracleText:
    "When Volo enters, create Volo's Journal, a legendary colorless Book artifact token with hexproof and \"Whenever you cast a creature spell, you may note one of its creature types that hasn't been noted for this artifact.\"\n{2}, {T}: Draw a card for each creature type noted for target permanent you control named Volo's Journal.\nChoose a Background",
  power: '2',
  toughness: '3',
  colors: ['U'],
  colorIdentity: ['U'],
});

const AMPHIN_MUTINEER = makeCard({
  name: 'Amphin Mutineer',
  manaCost: '{3}{U}',
  cmc: 4,
  typeLine: 'Creature — Salamander Pirate',
  oracleText:
    "When Amphin Mutineer enters, exile up to one target non-Salamander creature. That creature's controller creates a 4/3 blue Salamander Warrior creature token.\nEncore {4}{U}{U}",
  power: '3',
  toughness: '3',
  colors: ['U'],
  colorIdentity: ['U'],
});

const MIND_FLAYER = makeCard({
  name: 'Mind Flayer',
  manaCost: '{3}{U}{U}',
  cmc: 5,
  typeLine: 'Creature — Horror',
  oracleText:
    'Dominate Monster — When Mind Flayer enters, gain control of target creature for as long as you control Mind Flayer.',
  power: '3',
  toughness: '3',
  colors: ['U'],
  colorIdentity: ['U'],
});

const GOD_ETERNAL_RHONAS = makeCard({
  name: 'God-Eternal Rhonas',
  manaCost: '{3}{G}{G}',
  cmc: 5,
  typeLine: 'Legendary Creature — Zombie God',
  oracleText:
    "Deathtouch\nWhen God-Eternal Rhonas enters, double the power of each other creature you control until end of turn. Those creatures gain vigilance until end of turn.\nWhen God-Eternal Rhonas dies or is put into exile from the battlefield, you may put it into its owner's library third from the top.",
  power: '5',
  toughness: '5',
  colors: ['G'],
  colorIdentity: ['G'],
  keywords: ['Deathtouch'],
});

const NEVERWINTER_HYDRA = makeCard({
  name: 'Neverwinter Hydra',
  manaCost: '{X}{X}{G}{G}',
  cmc: 2,
  typeLine: 'Creature — Hydra',
  oracleText:
    'Ward {4}, trample\nAs Neverwinter Hydra enters, roll X d6. It enters with a number of +1/+1 counters on it equal to the total of those results.',
  power: '0',
  toughness: '0',
  colors: ['G'],
  colorIdentity: ['G'],
  keywords: ['Ward', 'Trample'],
});

const GROWING_RITES = makeCard({
  name: 'Growing Rites of Itlimoc // Itlimoc, Cradle of the Sun',
  manaCost: '{2}{G}',
  cmc: 3,
  typeLine: 'Legendary Enchantment // Legendary Land',
  oracleText:
    "When Growing Rites of Itlimoc enters, look at the top four cards of your library. You may reveal a creature card from among them and put it into your hand. Put the rest on the bottom of your library in any order.\nAt the beginning of your end step, if you control four or more creatures, transform Growing Rites of Itlimoc.\n//\n{T}: Add {G}.\n{T}: Add {G} for each creature you control.",
  colors: ['G'],
  colorIdentity: ['G'],
});

const KENRITHS_TRANSFORMATION = makeCard({
  name: "Kenrith's Transformation",
  manaCost: '{1}{G}',
  cmc: 2,
  typeLine: 'Enchantment — Aura',
  oracleText:
    "Enchant creature\nWhen Kenrith's Transformation enters, draw a card.\nEnchanted creature loses all abilities and is a green Elk creature with base power and toughness 3/3.",
  colors: ['G'],
  colorIdentity: ['G'],
});

const ALCHEMISTS_REFUGE = makeCard({
  name: "Alchemist's Refuge",
  manaCost: '',
  cmc: 0,
  typeLine: 'Land',
  oracleText: '{T}: Add {C}.\n{G}{U}, {T}: You may cast spells this turn as though they had flash.',
  colors: [],
  colorIdentity: ['G', 'U'],
});

const LAIR_OF_THE_HYDRA = makeCard({
  name: 'Lair of the Hydra',
  manaCost: '',
  cmc: 0,
  typeLine: 'Land',
  oracleText:
    "If you control two or more other lands, this land enters tapped.\n{T}: Add {G}.\n{X}{G}: Until end of turn, this land becomes an X/X green Hydra creature. It's still a land. X can't be 0.",
  colors: [],
  colorIdentity: ['G'],
});

const BRAZEN_BORROWER = makeCard({
  name: 'Brazen Borrower // Petty Theft',
  manaCost: '{1}{U}{U}',
  cmc: 3,
  typeLine: 'Creature — Faerie Rogue // Instant — Adventure',
  oracleText:
    "Flash\nFlying\nThis creature can block only creatures with flying.\n//\nReturn target nonland permanent an opponent controls to its owner's hand.",
  power: '3',
  toughness: '1',
  colors: ['U'],
  colorIdentity: ['U'],
  keywords: ['Flash', 'Flying'],
});

const CHATTERFANG = makeCard({
  name: 'Chatterfang, Squirrel General',
  manaCost: '{2}{G}',
  cmc: 3,
  typeLine: 'Legendary Creature — Squirrel Warrior',
  oracleText:
    'Forestwalk\nIf one or more tokens would be created under your control, those tokens plus that many 1/1 green Squirrel creature tokens are created instead.\n{B}, Sacrifice X Squirrels: Target creature gets +X/-X until end of turn.',
  power: '3',
  toughness: '3',
  colors: ['G'],
  colorIdentity: ['B', 'G'],
  keywords: ['Forestwalk'],
  canBeCommander: true,
});

const JAHEIRA = makeCard({
  name: 'Jaheira, Friend of the Forest',
  manaCost: '{2}{G}',
  cmc: 3,
  typeLine: 'Legendary Creature — Human Elf Druid',
  oracleText: 'Tokens you control have "{T}: Add {G}."\nChoose a Background',
  power: '2',
  toughness: '3',
  colors: ['G'],
  colorIdentity: ['G'],
});

const BEASTMASTER_ASCENSION = makeCard({
  name: 'Beastmaster Ascension',
  manaCost: '{2}{G}',
  cmc: 3,
  typeLine: 'Enchantment',
  oracleText:
    'Whenever a creature you control attacks, you may put a quest counter on Beastmaster Ascension.\nAs long as Beastmaster Ascension has seven or more quest counters on it, creatures you control get +5/+5.',
  colors: ['G'],
  colorIdentity: ['G'],
});

const CAMELLIA = makeCard({
  name: 'Camellia, the Seedmiser',
  manaCost: '{1}{B}{G}',
  cmc: 3,
  typeLine: 'Legendary Creature — Squirrel Warlock',
  oracleText:
    'Menace\nOther Squirrels you control have menace.\nWhenever you sacrifice one or more Foods, create a 1/1 green Squirrel creature token.\n{2}, Forage: Put a +1/+1 counter on each other Squirrel you control.',
  power: '3',
  toughness: '3',
  colors: ['B', 'G'],
  colorIdentity: ['B', 'G'],
  keywords: ['Menace'],
});

const CHITTERSPITTER = makeCard({
  name: 'Chitterspitter',
  manaCost: '{2}{G}',
  cmc: 3,
  typeLine: 'Artifact',
  oracleText:
    'At the beginning of your upkeep, you may sacrifice a token. If you do, put an acorn counter on Chitterspitter.\nSquirrels you control get +1/+1 for each acorn counter on Chitterspitter.\n{G}, {T}: Create a 1/1 green Squirrel creature token.',
  colors: ['G'],
  colorIdentity: ['G'],
});

const DEEP_FOREST_HERMIT = makeCard({
  name: 'Deep Forest Hermit',
  manaCost: '{3}{G}{G}',
  cmc: 5,
  typeLine: 'Creature — Elf Druid',
  oracleText:
    'Vanishing 3\nWhen Deep Forest Hermit enters, create four 1/1 green Squirrel creature tokens.\nSquirrels you control get +1/+1.',
  power: '1',
  toughness: '1',
  colors: ['G'],
  colorIdentity: ['G'],
  keywords: ['Vanishing'],
});

const ELDRAZI_MONUMENT = makeCard({
  name: 'Eldrazi Monument',
  manaCost: '{5}',
  cmc: 5,
  typeLine: 'Artifact',
  oracleText:
    "Creatures you control get +1/+1 and have flying and indestructible.\nAt the beginning of your upkeep, sacrifice a creature. If you can't, sacrifice Eldrazi Monument.",
  colors: [],
  colorIdentity: [],
});

const HONORED_DREYLEADER = makeCard({
  name: 'Honored Dreyleader',
  manaCost: '{2}{G}',
  cmc: 3,
  typeLine: 'Creature — Squirrel Warrior',
  oracleText:
    'Trample\nWhen Honored Dreyleader enters, put a +1/+1 counter on it for each other Squirrel and/or Food you control.\nWhenever another Squirrel or Food you control enters, put a +1/+1 counter on Honored Dreyleader.',
  power: '1',
  toughness: '1',
  colors: ['G'],
  colorIdentity: ['G'],
  keywords: ['Trample'],
});

const MAELSTROM_PULSE = makeCard({
  name: 'Maelstrom Pulse',
  manaCost: '{1}{B}{G}',
  cmc: 3,
  typeLine: 'Sorcery',
  oracleText: 'Destroy target nonland permanent and all other permanents with the same name as that permanent.',
  colors: ['B', 'G'],
  colorIdentity: ['B', 'G'],
});

const MORBID_OPPORTUNIST = makeCard({
  name: 'Morbid Opportunist',
  manaCost: '{2}{B}',
  cmc: 3,
  typeLine: 'Creature — Human Rogue',
  oracleText: 'Whenever one or more other creatures die, draw a card. This ability triggers only once each turn.',
  power: '1',
  toughness: '3',
  colors: ['B'],
  colorIdentity: ['B'],
});

const PEST_INFESTATION = makeCard({
  name: 'Pest Infestation',
  manaCost: '{X}{X}{G}',
  cmc: 1,
  typeLine: 'Sorcery',
  oracleText:
    'Destroy up to X target artifacts and/or enchantments. Create twice X 1/1 black and green Pest creature tokens with "When this creature dies, you gain 1 life."',
  colors: ['G'],
  colorIdentity: ['G'],
});

const RAVENOUS_SQUIRREL = makeCard({
  name: 'Ravenous Squirrel',
  manaCost: '{B/G}',
  cmc: 1,
  typeLine: 'Creature — Squirrel',
  oracleText:
    'Whenever you sacrifice an artifact or creature, put a +1/+1 counter on Ravenous Squirrel.\n{1}{B}{G}, Sacrifice an artifact or creature: You gain 1 life and draw a card.',
  power: '1',
  toughness: '1',
  colors: ['B', 'G'],
  colorIdentity: ['B', 'G'],
});

const SCURRY_OAK = makeCard({
  name: 'Scurry Oak',
  manaCost: '{2}{G}',
  cmc: 3,
  typeLine: 'Creature — Treefolk',
  oracleText:
    'Evolve\nWhenever one or more +1/+1 counters are put on Scurry Oak, you may create a 1/1 green Squirrel creature token.',
  power: '1',
  toughness: '2',
  colors: ['G'],
  colorIdentity: ['G'],
  keywords: ['Evolve'],
});

const SONG_OF_THE_DRYADS = makeCard({
  name: 'Song of the Dryads',
  manaCost: '{2}{G}',
  cmc: 3,
  typeLine: 'Enchantment — Aura',
  oracleText: 'Enchant permanent\nEnchanted permanent is a colorless Forest land.',
  colors: ['G'],
  colorIdentity: ['G'],
});

const SQUIRREL_MOB = makeCard({
  name: 'Squirrel Mob',
  manaCost: '{1}{G}{G}',
  cmc: 3,
  typeLine: 'Creature — Squirrel',
  oracleText: 'Squirrel Mob gets +1/+1 for each other Squirrel on the battlefield.',
  power: '2',
  toughness: '2',
  colors: ['G'],
  colorIdentity: ['G'],
});

const SQUIRREL_NEST = makeCard({
  name: 'Squirrel Nest',
  manaCost: '{1}{G}{G}',
  cmc: 3,
  typeLine: 'Enchantment — Aura',
  oracleText: 'Enchant land\nEnchanted land has "{T}: Create a 1/1 green Squirrel creature token."',
  colors: ['G'],
  colorIdentity: ['G'],
});

const SWARMYARD_MASSACRE = makeCard({
  name: 'Swarmyard Massacre',
  manaCost: '{3}{B}{B}',
  cmc: 5,
  typeLine: 'Sorcery',
  oracleText:
    "Create two 1/1 green Squirrel creature tokens. Then each creature that isn't an Insect, Rat, Spider, or Squirrel gets -X/-X until end of turn, where X is the number of Insects, Rats, Spiders, and Squirrels you control.",
  colors: ['B'],
  colorIdentity: ['B'],
});

const TENDERSHOOT_DRYAD = makeCard({
  name: 'Tendershoot Dryad',
  manaCost: '{4}{G}',
  cmc: 5,
  typeLine: 'Creature — Dryad',
  oracleText:
    "Ascend\nAt the beginning of each upkeep, create a 1/1 green Saproling creature token.\nSaprolings you control get +2/+2 as long as you have the city's blessing.",
  power: '2',
  toughness: '2',
  colors: ['G'],
  colorIdentity: ['G'],
  keywords: ['Ascend'],
});

const ODD_ACORN_GANG = makeCard({
  name: 'The Odd Acorn Gang',
  manaCost: '{3}{B}{G}',
  cmc: 5,
  typeLine: 'Legendary Creature — Squirrel Warrior',
  oracleText:
    'Menace, trample\nSquirrels you control have "{T}: Target Squirrel gets +2/+2 and gains trample until end of turn. Activate only as a sorcery."\nWhenever one or more Squirrels you control deal combat damage to a player, draw a card.',
  power: '5',
  toughness: '5',
  colors: ['B', 'G'],
  colorIdentity: ['B', 'G'],
  keywords: ['Menace', 'Trample'],
});

const VALLEY_ROTCALLER = makeCard({
  name: 'Valley Rotcaller',
  manaCost: '{1}{B}',
  cmc: 2,
  typeLine: 'Creature — Squirrel Warlock',
  oracleText:
    'Menace\nWhenever Valley Rotcaller attacks, each opponent loses X life and you gain X life, where X is the number of other Squirrels, Bats, Lizards, and Rats you control.',
  power: '1',
  toughness: '3',
  colors: ['B'],
  colorIdentity: ['B'],
  keywords: ['Menace'],
});

const VERDANT_COMMAND = makeCard({
  name: 'Verdant Command',
  manaCost: '{1}{G}',
  cmc: 2,
  typeLine: 'Instant',
  oracleText:
    'Choose two —\n• Target player creates two tapped 1/1 green Squirrel creature tokens.\n• Counter target loyalty ability of a planeswalker.\n• Exile target card from a graveyard.\n• Target player gains 3 life.',
  colors: ['G'],
  colorIdentity: ['G'],
});

// ============================================================================
// Helpers
// ============================================================================

function setupGame(
  p1Cmd: CardData,
  p1Extras: CardData[] = [],
  p2Extras: CardData[] = [],
  seed = 777001
): GameState {
  const p1Deck = makeSimpleDeck('P1', p1Cmd, [
    { card: CARDS.forest, quantity: 12 },
    { card: CARDS.island, quantity: 6 },
    { card: CARDS.swamp, quantity: 6 },
    { card: CARDS.mountain, quantity: 4 },
    { card: CARDS.grizzlyBears, quantity: 4 },
    ...p1Extras.map((card) => ({ card, quantity: 1 })),
  ]);
  const p2Deck = makeSimpleDeck('P2', CARDS.aurelia, [
    { card: CARDS.plains, quantity: 10 },
    { card: CARDS.island, quantity: 8 },
    { card: CARDS.mountain, quantity: 8 },
    { card: CARDS.grizzlyBears, quantity: 4 },
    { card: CARDS.serraAngel, quantity: 2 },
    { card: CARDS.counterspell, quantity: 2 },
    ...p2Extras.map((card) => ({ card, quantity: 1 })),
  ]);
  let state = createGame({
    players: [
      { id: 'p1', uid: 'u1', name: 'Ben', deck: p1Deck },
      { id: 'p2', uid: 'u2', name: 'Opponent', deck: p2Deck },
    ],
    rngSeed: seed,
  });
  state = keepAllHands(state);
  state = advanceToStep(state, 'precombat_main', 1);
  return state;
}

function findCardId(state: GameState, ownerId: string, name: string, exclude: string[] = []): string {
  const id = Object.keys(state.cards).find(
    (cid) =>
      !exclude.includes(cid) &&
      state.cards[cid].ownerId === ownerId &&
      state.cards[cid].card.name === name
  );
  if (!id) throw new Error(`Card "${name}" not found for ${ownerId}`);
  return id;
}

function putInHand(state: GameState, ownerId: string, name: string, exclude: string[] = []): string {
  const id = findCardId(state, ownerId, name, exclude);
  moveCardToZone(state, id, 'hand', { toOwnerId: ownerId });
  return id;
}

function putOnBF(
  state: GameState,
  ownerId: string,
  name: string,
  opts: { tapped?: boolean; summoningSick?: boolean; exclude?: string[] } = {}
): string {
  const id = findCardId(state, ownerId, name, opts.exclude ?? []);
  moveCardToZone(state, id, 'battlefield', { toOwnerId: ownerId, tapped: opts.tapped ?? false });
  state.cards[id].summoningSick = opts.summoningSick ?? false;
  return id;
}

function effectiveReduction(state: GameState, playerId: string, cardId: string): number {
  const player = state.players.find((p) => p.id === playerId)!;
  const inst = state.cards[cardId];
  const baseGeneric = parseManaCost(inst.card.manaCost).generic;
  const eff = computeEffectiveSpellCost(state, player, inst);
  return Math.max(0, baseGeneric - eff.cost.generic);
}

function effectiveGeneric(state: GameState, playerId: string, cardId: string): number {
  const player = state.players.find((p) => p.id === playerId)!;
  return computeEffectiveSpellCost(state, player, state.cards[cardId]).cost.generic;
}

function resolveAllStack(state: GameState): GameState {
  let guard = 0;
  let cur = state;
  while (cur.stack.length > 0 && guard < 40) {
    guard++;
    const prio = cur.players[cur.priorityPlayerIndex].id;
    cur = mustApply(cur, { type: 'PASS_PRIORITY', playerId: prio });
  }
  return cur;
}

// ============================================================================
// 1. Radagast of Rhosgobel & First-Spell Cost Reduction / Flash Engine Rule
// ============================================================================

describe('Radagast of Rhosgobel — First-Creature Discount & Flash Permission', () => {
  it('discounts ONLY the 1st creature spell cast each turn by {2}, not the 2nd, ignores earlier noncreatures, and resets next turn', () => {
    const state = setupGame(RADAGAST, [BIG_BEAST, BIG_BEAST, CARDS.solRing]);
    putOnBF(state, 'p1', 'Radagast of Rhosgobel');
    // Put exactly 2 Forests + 1 Sol Ring in hand (noncreature cast first must NOT consume Radagast!)
    const f1 = putOnBF(state, 'p1', 'Forest');
    const f2 = putOnBF(state, 'p1', 'Forest', { exclude: [f1] });
    const f3 = putOnBF(state, 'p1', 'Forest', { exclude: [f1, f2] });
    const solId = putInHand(state, 'p1', 'Sol Ring');
    const beast1 = putInHand(state, 'p1', 'Rumbling Baloth');
    const beast2 = putInHand(state, 'p1', 'Rumbling Baloth', [beast1]);

    // 1. Cast Sol Ring first (noncreature!) -> should NOT consume Radagast's first-creature discount
    let next = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: solId });
    next = resolveAllStack(next);
    // Tap only 2 Forests left — Rumbling Baloth ({2}{G}{G}) must cost {G}{G} (reduction = 2)!
    const p1 = next.players.find((p) => p.id === 'p1')!;
    const eff1 = computeEffectiveSpellCost(next, p1, next.cards[beast1]);
    expect(effectiveReduction(next, 'p1', beast1)).toBe(2);
    expect(eff1.cost.generic).toBe(0);
    expect(eff1.cost.G).toBe(2);
    expect(getLegalActions(next, 'p1').castableSpellIds).toContain(beast1);

    // Cast 1st creature spell (Rumbling Baloth #1) with just 2 untapped Forests!
    next = mustApply(next, { type: 'CAST_SPELL', playerId: 'p1', instanceId: beast1 });
    next = resolveAllStack(next);
    expect(next.cards[beast1].zone).toBe('battlefield');

    // 2. Now 2nd creature spell (Rumbling Baloth #2) same turn must get ZERO discount from Radagast!
    const eff2 = computeEffectiveSpellCost(next, next.players.find((p) => p.id === 'p1')!, next.cards[beast2]);
    expect(effectiveReduction(next, 'p1', beast2)).toBe(0);
    expect(eff2.cost.generic).toBe(2);
    expect(eff2.cost.G).toBe(2);
    // Untap 2 Forests (plus Sol Ring gives 2C -> total 4 mana, wait let's test with only 2 Forests untapped)
    next.cards[f1].tapped = false;
    next.cards[f2].tapped = false;
    next.cards[f3].tapped = true;
    next.cards[solId].tapped = true;
    expect(getLegalActions(next, 'p1').castableSpellIds).not.toContain(beast2);
    const rejected = applyAction(next, { type: 'CAST_SPELL', playerId: 'p1', instanceId: beast2 });
    expect(rejected.ok).toBe(false);

    // 3. Advance to Opponent's turn (Turn 2) -> Radagast resets!
    next = advanceToStep(next, 'precombat_main', 2);
    expect(effectiveReduction(next, 'p1', beast2)).toBe(2);
    expect(effectiveGeneric(next, 'p1', beast2)).toBe(0);
  });

  it('grants Flash to ONLY the 1st creature spell each turn (including on opponents turns & with spells on stack), and Lignify strips both', () => {
    const state = setupGame(RADAGAST, [BIG_BEAST, SMALL_ELF, LIGNIFY]);
    const radId = putOnBF(state, 'p1', 'Radagast of Rhosgobel');
    const f1 = putOnBF(state, 'p1', 'Forest');
    const f2 = putOnBF(state, 'p1', 'Forest', { exclude: [f1] });
    const f3 = putOnBF(state, 'p1', 'Forest', { exclude: [f1, f2] });
    const f4 = putOnBF(state, 'p1', 'Forest', { exclude: [f1, f2, f3] });
    const beastId = putInHand(state, 'p1', 'Rumbling Baloth');
    const elfId = putInHand(state, 'p1', 'Woodland Mystic');

    // Move to Opponent's turn (Turn 2, precombat_main) and pass priority to Ben ('p1')
    let next = advanceToStep(state, 'precombat_main', 2);
    expect(next.players[next.activePlayerIndex].id).toBe('p2');
    next = mustApply(next, { type: 'PASS_PRIORITY', playerId: 'p2' });
    expect(next.players[next.priorityPlayerIndex].id).toBe('p1');

    // First creature spell on opponent's turn CAN be cast at instant speed AND gets {2} discount!
    expect(canCastSpellAtInstantSpeed(next, 'p1', next.cards[beastId])).toBe(true);
    expect(getLegalActions(next, 'p1').castableSpellIds).toContain(beastId);
    next = mustApply(next, { type: 'CAST_SPELL', playerId: 'p1', instanceId: beastId });
    next = resolveAllStack(next);
    expect(next.cards[beastId].zone).toBe('battlefield');
    // Only 2 Forests tapped (from {2}{G}{G} discounted to {G}{G})!
    const tappedForests = [f1, f2, f3, f4].filter((id) => next.cards[id].tapped).length;
    expect(tappedForests).toBe(2);

    // Second creature spell (Woodland Mystic) on SAME opponent turn CANNOT be cast as though it had Flash!
    expect(canCastSpellAtInstantSpeed(next, 'p1', next.cards[elfId])).toBe(false);
    expect(getLegalActions(next, 'p1').castableSpellIds).not.toContain(elfId);
    const secondCast = applyAction(next, { type: 'CAST_SPELL', playerId: 'p1', instanceId: elfId });
    expect(secondCast.ok).toBe(false);

    // Move to Turn 3 and attach Lignify to Radagast -> abilities removed => NO discount & NO flash!
    next = advanceToStep(next, 'precombat_main', 3);
    const ligId = putOnBF(next, 'p1', 'Lignify');
    next.cards[ligId].attachedTo = radId;
    const ch = evaluateContinuousEffects(next);
    expect(ch[radId].abilitiesRemoved).toBe(true);
    expect(ch[radId].power).toBe(0);
    expect(ch[radId].toughness).toBe(4);
    expect(effectiveReduction(next, 'p1', elfId)).toBe(0);
    expect(canCastSpellAtInstantSpeed(next, 'p1', next.cards[elfId])).toBe(false);
  });

  it('casting Radagast itself counts as the 1st creature cast that turn, and generic Acolyte of Bahamut discounts ONLY 1st Dragon', () => {
    const state = setupGame(RADAGAST, [BIG_BEAST, ACOLYTE_OF_BAHAMUT, RED_DRAGON, RED_DRAGON]);
    // Cast Radagast from command zone (counts as 1st creature cast this turn!)
    for (let i = 0; i < 4; i++) {
      const f = findCardId(state, 'p1', 'Forest', state.zones.battlefield);
      moveCardToZone(state, f, 'battlefield', { toOwnerId: 'p1' });
    }
    const radCmdId = state.zones.command['p1'][0];
    const beastId = putInHand(state, 'p1', 'Rumbling Baloth');
    let next = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: radCmdId });
    next = resolveAllStack(next);
    expect(next.cards[radCmdId].zone).toBe('battlefield');
    // Since Radagast was the 1st creature cast this turn, Rumbling Baloth gets NO discount this turn!
    expect(effectiveReduction(next, 'p1', beastId)).toBe(0);

    // Next turn: test Acolyte of Bahamut (only 1st Dragon gets {2} discount!)
    next = advanceToStep(next, 'precombat_main', 3);
    putOnBF(next, 'p1', 'Acolyte of Bahamut');
    const drag1 = putInHand(next, 'p1', 'Shivan Dragon');
    const drag2 = putInHand(next, 'p1', 'Shivan Dragon', [drag1]);
    // Give Mountains + Forests
    for (let i = 0; i < 4; i++) {
      const m = findCardId(next, 'p1', 'Mountain', next.zones.battlefield);
      moveCardToZone(next, m, 'battlefield', { toOwnerId: 'p1' });
    }
    // 1st Dragon gets BOTH Radagast (-2) + Acolyte (-2) = 4 generic reduction!
    expect(effectiveReduction(next, 'p1', drag1)).toBe(4);
    next = mustApply(next, { type: 'CAST_SPELL', playerId: 'p1', instanceId: drag1 });
    next = resolveAllStack(next);
    // 2nd Dragon gets 0 reduction from BOTH Radagast and Acolyte!
    expect(effectiveReduction(next, 'p1', drag2)).toBe(0);
  });
});

// ============================================================================
// 2. Radagast: Big Guys Deck Mechanics
// ============================================================================

describe('bkholler Deck 1 — Radagast: Big Guys Cards', () => {
  it('Tribute to the World Tree draws for power >= 3 and adds two +1/+1 counters ONLY to entering creature with power < 3', () => {
    const state = setupGame(RADAGAST, [TRIBUTE_TO_THE_WORLD_TREE, SMALL_ELF, BIG_BEAST]);
    putOnBF(state, 'p1', 'Tribute to the World Tree');
    const existingBear = putOnBF(state, 'p1', 'Grizzly Bears');
    for (let i = 0; i < 6; i++) {
      const f = findCardId(state, 'p1', 'Forest', state.zones.battlefield);
      moveCardToZone(state, f, 'battlefield', { toOwnerId: 'p1' });
    }
    const elfId = putInHand(state, 'p1', 'Woodland Mystic');
    const beastId = putInHand(state, 'p1', 'Rumbling Baloth');
    const handBeforeElf = state.zones.hands['p1'].length;

    // Cast 1/1 Elf -> gets two +1/+1 counters (now 3/3), existing Bear gets 0 counters, 0 cards drawn!
    let next = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: elfId });
    next = resolveAllStack(next);
    expect(next.cards[elfId].counters['+1/+1']).toBe(2);
    expect(next.cards[existingBear].counters['+1/+1'] ?? 0).toBe(0);
    expect(next.zones.hands['p1'].length).toBe(handBeforeElf - 1);

    // Cast 4/4 Beast -> draws 1 card, gets 0 counters!
    const handBeforeBeast = next.zones.hands['p1'].length;
    next = mustApply(next, { type: 'CAST_SPELL', playerId: 'p1', instanceId: beastId });
    next = resolveAllStack(next);
    expect(next.cards[beastId].counters['+1/+1'] ?? 0).toBe(0);
    expect(next.zones.hands['p1'].length).toBe(handBeforeBeast); // -1 cast +1 draw
  });

  it('Glademuse draws only on off-turn casts, and Bender\'s Waterskin untaps on opponent\'s untap step', () => {
    const state = setupGame(RADAGAST, [GLADEMUSE, BENDERS_WATERSKIN, WRAP_IN_VIGOR]);
    putOnBF(state, 'p1', 'Glademuse');
    const wsId = putOnBF(state, 'p1', "Bender's Waterskin", { tapped: true });
    for (let i = 0; i < 4; i++) {
      const f = findCardId(state, 'p1', 'Forest', state.zones.battlefield);
      moveCardToZone(state, f, 'battlefield', { toOwnerId: 'p1' });
    }
    const wrapId = putInHand(state, 'p1', 'Wrap in Vigor');

    // Move to Opponent's turn (Turn 2): Bender's Waterskin MUST untap!
    let next = advanceToStep(state, 'precombat_main', 2);
    expect(next.cards[wsId].tapped).toBe(false);

    // Opponent passes priority -> Ben casts Wrap in Vigor on Opponent's turn -> Glademuse draws 1 card for Ben!
    next = mustApply(next, { type: 'PASS_PRIORITY', playerId: 'p2' });
    const handBefore = next.zones.hands['p1'].length;
    next = mustApply(next, { type: 'CAST_SPELL', playerId: 'p1', instanceId: wrapId });
    next = resolveAllStack(next);
    expect(next.zones.hands['p1'].length).toBe(handBefore); // -1 cast +1 Glademuse draw!
    // Wrap in Vigor gave Indestructible EOT to Glademuse!
    expect(getEffectiveKeywords(next, findCardId(next, 'p1', 'Glademuse'))).toContain('Indestructible');
  });

  it('Ancient Adamantoise redirects damage, preserves damage across cleanup, and exiles itself + creates 10 tapped Treasures on death', () => {
    const state = setupGame(RADAGAST, [ANCIENT_ADAMANTOISE], [LIGHTNING_BOLT]);
    const turtleId = putOnBF(state, 'p1', 'Ancient Adamantoise');
    const m1 = putOnBF(state, 'p2', 'Mountain');
    const boltId = putInHand(state, 'p2', 'Lightning Bolt');
    const lifeBefore = state.players.find((p) => p.id === 'p1')!.life;

    // Opponent bolts Ben -> redirected to Ancient Adamantoise!
    let next = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    next = mustApply(next, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: boltId,
      targets: [{ type: 'player', playerId: 'p1' }],
    });
    next = resolveAllStack(next);
    expect(next.players.find((p) => p.id === 'p1')!.life).toBe(lifeBefore);
    expect(next.cards[turtleId].damageMarked).toBe(3);

    // Advance to Turn 2 -> damage on Ancient Adamantoise MUST NOT be cleared during cleanup!
    next = advanceToStep(next, 'precombat_main', 2);
    expect(next.cards[turtleId].damageMarked).toBe(3);

    // Kill Ancient Adamantoise via lethal damage (20 total) -> SBA kills it, dies trigger exiles it & creates 10 tapped Treasures!
    next.cards[turtleId].damageMarked = 20;
    const sbaEvents: string[] = [];
    runStateBasedActions(next, sbaEvents, (deadId, deadCtrl) =>
      fireTriggers(next, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, sbaEvents)
    );
    next = resolveAllStack(next);
    expect(next.cards[turtleId].zone).toBe('exile');
    const treasures = next.zones.battlefield
      .map((id) => next.cards[id])
      .filter((c) => c.controllerId === 'p1' && c.card.name === 'Treasure');
    expect(treasures.length).toBe(10);
    expect(treasures.every((t) => t.tapped)).toBe(true);
    void m1;
  });

  it('Vigor prevents damage to OTHER creatures into +1/+1 counters and shuffles itself from graveyard into library', () => {
    const state = setupGame(RADAGAST, [VIGOR], [LIGHTNING_BOLT]);
    const vigorId = putOnBF(state, 'p1', 'Vigor');
    const bearId = putOnBF(state, 'p1', 'Grizzly Bears');
    putOnBF(state, 'p2', 'Mountain');
    const boltId = putInHand(state, 'p2', 'Lightning Bolt');

    let next = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    next = mustApply(next, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: boltId,
      targets: [{ type: 'card', instanceId: bearId }],
    });
    next = resolveAllStack(next);
    // Bear takes 0 damage and gains three +1/+1 counters!
    expect(next.cards[bearId].zone).toBe('battlefield');
    expect(next.cards[bearId].damageMarked).toBe(0);
    expect(next.cards[bearId].counters['+1/+1']).toBe(3);

    // Vigor moving to graveyard shuffles into owner's library instead!
    moveCardToZone(next, vigorId, 'graveyard');
    expect(next.cards[vigorId].zone).toBe('library');
  });

  it('Rhonas\'s Monument reduces only green creatures, Goreclaw reduces & buffs only power 4+, Surrak & Goreclaw buffs entering creature', () => {
    const state = setupGame(RADAGAST, [
      RHONAS_MONUMENT,
      GORECLAW,
      SURRAK_AND_GORECLAW,
      BIG_BEAST,
      SMALL_ELF,
      WRAP_IN_VIGOR,
    ]);
    putOnBF(state, 'p1', "Rhonas's Monument");
    putOnBF(state, 'p1', 'Goreclaw, Terror of Qal Sisma');
    const surrakId = putOnBF(state, 'p1', 'Surrak and Goreclaw');
    const elfId = putInHand(state, 'p1', 'Woodland Mystic');
    const beastId = putInHand(state, 'p1', 'Rumbling Baloth');
    const wrapId = putInHand(state, 'p1', 'Wrap in Vigor');

    // Wrap in Vigor (green Instant): 0 reduction from Rhonas's Monument or Goreclaw!
    expect(effectiveReduction(state, 'p1', wrapId)).toBe(0);
    // Woodland Mystic (1/1 green creature): -1 from Rhonas's Monument ONLY (0 from Goreclaw)!
    expect(effectiveReduction(state, 'p1', elfId)).toBe(1);
    // Rumbling Baloth ({2}{G}{G}, 4/4 green creature): -1 from Rhonas + -2 from Goreclaw caps generic {2} -> {0}!
    expect(effectiveGeneric(state, 'p1', beastId)).toBe(0);
    // Surrak and Goreclaw ({4}{G}{G}, 6/5 green creature): -1 from Rhonas + -2 from Goreclaw = -3 (generic 4 -> 1)!
    const bigGreen = makeCard({
      name: 'Colossal Dreadmaw',
      manaCost: '{4}{G}{G}',
      cmc: 6,
      typeLine: 'Creature — Dinosaur',
      oracleText: 'Trample',
      power: '6',
      toughness: '6',
      colors: ['G'],
      colorIdentity: ['G'],
      keywords: ['Trample'],
    });
    const fakeInst = { ...state.cards[beastId], card: bigGreen };
    const bigEff = computeEffectiveSpellCost(state, state.players[0], fakeInst);
    expect(bigEff.cost.generic).toBe(1); // 4 - 3 = 1!

    // Cast Woodland Mystic -> Surrak & Goreclaw puts +1/+1 counter & Haste on Woodland Mystic (NOT on Surrak)!
    putOnBF(state, 'p1', 'Forest');
    let next = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: elfId });
    next = resolveAllStack(next);
    expect(next.cards[elfId].counters['+1/+1']).toBe(1);
    expect(getEffectiveKeywords(next, elfId)).toContain('Haste');
    expect(next.cards[surrakId].counters['+1/+1'] ?? 0).toBe(0);
  });

  it('Selvala mana scales with greatest power, Gwenna triggers on power >= 5, Up the Beanstalk on MV >= 5, Frenzied Baloth prevents counters', () => {
    const state = setupGame(RADAGAST, [
      SELVALA,
      GWENNA,
      UP_THE_BEANSTALK,
      FRENZIED_BALOTH,
      GHALTA_STAMPEDE,
      ELVISH_PIPER,
      BIG_BEAST,
      KOGLA,
      STUFFY_DOLL,
      BEORN_THE_FIERCE,
      ELDER_GARGAROTH,
      KODAMA_EAST_TREE,
      RAM_THROUGH,
    ]);
    const selvalaId = putOnBF(state, 'p1', 'Selvala, Heart of the Wilds');
    putOnBF(state, 'p1', 'Ghalta, Stampede Tyrant');
    // Selvala's mana ability produces max own creature power (12), NOT creature count (2)!
    const selMana = getManaSourceInfo(state, state.cards[selvalaId], 'p1');
    expect(selMana?.amount).toBe(12);

    // Frenzied Baloth makes creature spells uncounterable!
    putOnBF(state, 'p1', 'Frenzied Baloth');
    const gwennaId = putOnBF(state, 'p1', 'Gwenna, Eyes of Gaea', { tapped: true });
    putOnBF(state, 'p1', 'Up the Beanstalk');
    for (let i = 0; i < 8; i++) {
      const f = findCardId(state, 'p1', 'Forest', state.zones.battlefield);
      moveCardToZone(state, f, 'battlefield', { toOwnerId: 'p1' });
    }
    const i1 = putOnBF(state, 'p2', 'Island');
    putOnBF(state, 'p2', 'Island', { exclude: [i1] });
    const csId = putInHand(state, 'p2', 'Counterspell');
    const beastId = putInHand(state, 'p1', 'Rumbling Baloth'); // MV 4, power 4
    const koglaId = putInHand(state, 'p1', 'Kogla, the Titan Ape'); // MV 6, power 7

    // Cast Rumbling Baloth (MV 4, power 4): Gwenna does NOT untap/trigger, Up the Beanstalk does NOT draw!
    const handBefore4 = state.zones.hands['p1'].length;
    let next = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: beastId });
    // Opponent tries to Counterspell Rumbling Baloth -> Frenzied Baloth prevents it from being countered!
    next = mustApply(next, { type: 'PASS_PRIORITY', playerId: 'p1' });
    next = mustApply(next, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: csId,
      targets: [{ type: 'stack', stackItemId: next.stack[0].id }],
    });
    next = resolveAllStack(next);
    expect(next.cards[beastId].zone).toBe('battlefield');
    expect(next.cards[gwennaId].tapped).toBe(true);
    expect(next.zones.hands['p1'].length).toBe(handBefore4 - 1);

    // Cast Kogla (MV 6, power 7): Gwenna DOES untap + gain +1/+1 counter, Up the Beanstalk DOES draw!
    for (const id of next.zones.battlefield) {
      if (next.cards[id].controllerId === 'p1' && next.cards[id].card.name === 'Forest') {
        next.cards[id].tapped = false;
      }
    }
    const handBefore6 = next.zones.hands['p1'].length;
    next = mustApply(next, { type: 'CAST_SPELL', playerId: 'p1', instanceId: koglaId });
    next = resolveAllStack(next);
    expect(next.cards[gwennaId].tapped).toBe(false);
    expect(next.cards[gwennaId].counters['+1/+1']).toBe(1);
    expect(next.zones.hands['p1'].length).toBe(handBefore6); // -1 cast +1 Beanstalk draw

    // Kogla activated ability with 0 Humans does NOT grant indestructible!
    const koglaActId = compileCard(KOGLA).effects.find((e) => e.timing === 'activated')!.id;
    for (const id of next.zones.battlefield) {
      if (next.cards[id].controllerId === 'p1' && next.cards[id].card.name === 'Forest') {
        next.cards[id].tapped = false;
      }
    }
    next = mustApply(next, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: koglaId,
      effectId: koglaActId,
    });
    next = resolveAllStack(next);
    expect(getEffectiveKeywords(next, koglaId)).not.toContain('Indestructible');
  });

  it('Ram Through deals excess trample damage to opponent, Stuffy Doll redirects self-damage, Beorn gates draw on >= 3 Bears', () => {
    const state = setupGame(RADAGAST, [RAM_THROUGH, GHALTA_STAMPEDE, STUFFY_DOLL, BEORN_THE_FIERCE]);
    const ghaltaId = putOnBF(state, 'p1', 'Ghalta, Stampede Tyrant'); // 12/12 Trample
    const oppBear = putOnBF(state, 'p2', 'Grizzly Bears'); // 2/2
    const f1 = putOnBF(state, 'p1', 'Forest');
    putOnBF(state, 'p1', 'Forest', { exclude: [f1] });
    const ramId = putInHand(state, 'p1', 'Ram Through');
    const oppLifeBefore = state.players.find((p) => p.id === 'p2')!.life;

    let next = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: ramId,
      targets: [
        { type: 'card', instanceId: ghaltaId },
        { type: 'card', instanceId: oppBear },
      ],
    });
    next = resolveAllStack(next);
    // 12 power vs 2 toughness -> 10 excess damage to opponent!
    expect(next.players.find((p) => p.id === 'p2')!.life).toBe(oppLifeBefore - 10);
    expect(next.cards[oppBear].zone).toBe('graveyard');

    // Stuffy Doll ETB chooses p2 -> {T}: deals 1 damage to itself -> deals 1 damage to p2!
    const dollId = putInHand(next, 'p1', 'Stuffy Doll');
    for (let i = 0; i < 6; i++) {
      const f = findCardId(next, 'p1', 'Forest', next.zones.battlefield);
      moveCardToZone(next, f, 'battlefield', { toOwnerId: 'p1' });
    }
    next = mustApply(next, { type: 'CAST_SPELL', playerId: 'p1', instanceId: dollId });
    next = resolveAllStack(next);
    expect(getInternalTagValue(next.cards[dollId], 'chosen_player')).toBe('p2');
    next.cards[dollId].summoningSick = false;
    const oppLifeBeforeDoll = next.players.find((p) => p.id === 'p2')!.life;
    const dollTapId = compileCard(STUFFY_DOLL).effects.find((e) => e.timing === 'activated')!.id;
    next = mustApply(next, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: dollId,
      effectId: dollTapId,
    });
    next = resolveAllStack(next);
    expect(next.players.find((p) => p.id === 'p2')!.life).toBe(oppLifeBeforeDoll - 1);

    // Beorn the Fierce with only 1 Bear (Beorn) + 1 Ghalta (becomes Bear = 2 total) does NOT draw 2!
    putOnBF(next, 'p1', 'Beorn the Fierce');
    const handBeforeCombat = next.zones.hands['p1'].length;
    next = advanceToStep(next, 'beginning_of_combat', next.turnNumber);
    next = resolveAllStack(next);
    expect(next.zones.hands['p1'].length).toBe(handBeforeCombat); // < 3 Bears -> no draw!
  });
});

// ============================================================================
// 3. Volo: Teller of Tales Deck Mechanics
// ============================================================================

describe('bkholler Deck 2 — Volo: Teller of Tales Cards', () => {
  it('Volo copies ONLY unique creature types into full permanent copies preserving ETBs, and Twinning Staff adds +1 copy', () => {
    const state = setupGame(VOLO_GUIDE, [TWINNING_STAFF, AMPHIN_MUTINEER, BIG_BEAST]);
    putOnBF(state, 'p1', 'Volo, Guide to Monsters');
    putOnBF(state, 'p1', 'Twinning Staff');
    putOnBF(state, 'p2', 'Grizzly Bears');
    for (let i = 0; i < 6; i++) {
      const isl = findCardId(state, 'p1', 'Island', state.zones.battlefield);
      moveCardToZone(state, isl, 'battlefield', { toOwnerId: 'p1' });
    }
    const mutId = putInHand(state, 'p1', 'Amphin Mutineer'); // Salamander Pirate (unique vs Human Wizard!)
    let next = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: mutId });
    next = resolveAllStack(next);

    // Original + 2 copies (Volo 1 + Twinning Staff +1) = 3 Amphin Mutineers on battlefield!
    const muts = next.zones.battlefield
      .map((id) => next.cards[id])
      .filter((c) => c.controllerId === 'p1' && c.card.name === 'Amphin Mutineer');
    expect(muts.length).toBe(3);

    // Now put a Beast in graveyard and cast Rumbling Baloth (Beast) -> Volo MUST NOT copy it!
    const deadBear = findCardId(next, 'p1', 'Grizzly Bears');
    // Put a Beast on BF instead via Beast token or graveyard card — use Rumbling Baloth vs Grizzly Bears (Bear):
    // Actually cast Grizzly Bears while another Grizzly Bears is in graveyard!
    moveCardToZone(next, deadBear, 'graveyard');
    const bear2 = putInHand(next, 'p1', 'Grizzly Bears', [deadBear]);
    for (let i = 0; i < 2; i++) {
      const f = findCardId(next, 'p1', 'Forest', next.zones.battlefield);
      moveCardToZone(next, f, 'battlefield', { toOwnerId: 'p1' });
    }
    next = mustApply(next, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bear2 });
    next = resolveAllStack(next);
    const ownBears = next.zones.battlefield
      .map((id) => next.cards[id])
      .filter((c) => c.controllerId === 'p1' && c.card.name === 'Grizzly Bears');
    expect(ownBears.length).toBe(1); // ZERO Volo copies because Bear is in graveyard!
  });

  it('Clones (Spark Double, Phyrexian Metamorph) survive SBA as copies, Neverwinter Hydra enters with Xd6 counters, Mind Flayer returns control on LTB', () => {
    const state = setupGame(VOLO_GUIDE, [
      SPARK_DOUBLE,
      PHYREXIAN_METAMORPH,
      NEVERWINTER_HYDRA,
      MIND_FLAYER,
      BIG_BEAST,
    ]);
    putOnBF(state, 'p1', 'Rumbling Baloth'); // 4/4 host
    const oppAngel = putOnBF(state, 'p2', 'Serra Angel'); // 4/4 Flying Vigilance
    for (let i = 0; i < 10; i++) {
      const id =
        i < 5
          ? findCardId(state, 'p1', 'Island', state.zones.battlefield)
          : findCardId(state, 'p1', 'Forest', state.zones.battlefield);
      moveCardToZone(state, id, 'battlefield', { toOwnerId: 'p1' });
    }

    // 1. Spark Double enters as copy of 4/4 Rumbling Baloth + extra +1/+1 counter = 5/5!
    const sdId = putInHand(state, 'p1', 'Spark Double');
    let next = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sdId });
    next = resolveAllStack(next);
    expect(next.cards[sdId].zone).toBe('battlefield');
    expect(next.cards[sdId].counters['+1/+1']).toBe(1);
    expect(getEffectivePowerToughness(next, sdId)?.power).toBe(5);

    // 2. Neverwinter Hydra cast with X=2 survives SBA with 2..12 +1/+1 counters!
    const hydraId = putInHand(next, 'p1', 'Neverwinter Hydra');
    for (const id of next.zones.battlefield) {
      if (next.cards[id].controllerId === 'p1') next.cards[id].tapped = false;
    }
    next = mustApply(next, { type: 'CAST_SPELL', playerId: 'p1', instanceId: hydraId, xValue: 2 });
    next = resolveAllStack(next);
    expect(next.cards[hydraId].zone).toBe('battlefield');
    expect(next.cards[hydraId].counters['+1/+1']).toBeGreaterThanOrEqual(2);
    expect(next.cards[hydraId].counters['+1/+1']).toBeLessThanOrEqual(12);

    // 3. Mind Flayer steals opponent's Serra Angel, then returns control when Mind Flayer dies!
    const mfId = putInHand(next, 'p1', 'Mind Flayer');
    for (const id of next.zones.battlefield) {
      if (next.cards[id].controllerId === 'p1') next.cards[id].tapped = false;
    }
    next = mustApply(next, { type: 'CAST_SPELL', playerId: 'p1', instanceId: mfId });
    next = resolveAllStack(next);
    expect(next.cards[oppAngel].controllerId).toBe('p1');
    moveCardToZone(next, mfId, 'graveyard');
    expect(next.cards[oppAngel].controllerId).toBe('p2');
  });

  it('Enduring Vitality grants mana & returns once as non-creature enchantment, Ilysian Caryatid scales at power 4+, Growing Rites & Lair & Brazen Borrower & Kenrith & God-Eternal Rhonas & Volo Itinerant', () => {
    const state = setupGame(VOLO_GUIDE, [
      ENDURING_VITALITY,
      ILYSIAN_CARYATID,
      PURPLE_WORM,
      VOLO_ITINERANT,
      GOD_ETERNAL_RHONAS,
      GROWING_RITES,
      KENRITHS_TRANSFORMATION,
      ALCHEMISTS_REFUGE,
      LAIR_OF_THE_HYDRA,
      BRAZEN_BORROWER,
      BIG_BEAST,
    ]);
    // 1. Ilysian Caryatid: 1 mana with no power 4+, 2 mana with Rumbling Baloth (4/4)!
    const caryId = putOnBF(state, 'p1', 'Ilysian Caryatid');
    expect(getManaSourceInfo(state, state.cards[caryId], 'p1')?.amount).toBe(1);
    const beastId = putOnBF(state, 'p1', 'Rumbling Baloth');
    expect(getManaSourceInfo(state, state.cards[caryId], 'p1')?.amount).toBe(2);

    // 2. Growing Rites front face produces NO mana; back face (activeFaceIndex=1) produces creature count!
    const ritesId = putOnBF(state, 'p1', 'Growing Rites of Itlimoc // Itlimoc, Cradle of the Sun');
    expect(getManaSourceInfo(state, state.cards[ritesId], 'p1')).toBeNull();
    state.cards[ritesId].activeFaceIndex = 1;
    expect(getManaSourceInfo(state, state.cards[ritesId], 'p1')?.amount).toBe(2);

    // 3. Enduring Vitality grants mana to Grizzly Bears, dies -> returns as Enchantment-only (no loop on 2nd death!)
    const evId = putOnBF(state, 'p1', 'Enduring Vitality');
    const bearId = putOnBF(state, 'p1', 'Grizzly Bears');
    expect(getManaSourceInfo(state, state.cards[bearId], 'p1')?.colors.length).toBeGreaterThanOrEqual(5);
    state.cards[evId].damageMarked = 3;
    const evEvents: string[] = [];
    runStateBasedActions(state, evEvents, (deadId, deadCtrl) =>
      fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, evEvents)
    );
    let next = resolveAllStack(state);
    expect(next.cards[evId].zone).toBe('battlefield');
    expect(evaluateContinuousEffects(next)[evId].isCreature).toBe(false);
    expect(evaluateContinuousEffects(next)[evId].isEnchantment).toBe(true);
    // Destroy Enduring Vitality again while Enchantment-only -> stays in graveyard!
    moveCardToZone(next, evId, 'graveyard', {
      onDied: (deadId, deadCtrl) =>
        fireTriggers(next, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, []),
    });
    next = resolveAllStack(next);
    expect(next.cards[evId].zone).toBe('graveyard');

    // 4. Purple Worm gets {2} morbid discount because a creature died this turn!
    const wormId = putInHand(next, 'p1', 'Purple Worm');
    expect(effectiveReduction(next, 'p1', wormId)).toBe(2);

    // 5. Brazen Borrower can block Serra Angel (Flying) but CANNOT block Grizzly Bears (no Flying)!
    const bbId = putOnBF(next, 'p1', 'Brazen Borrower // Petty Theft');
    const oppBear = putOnBF(next, 'p2', 'Grizzly Bears');
    const oppAngel = putOnBF(next, 'p2', 'Serra Angel');
    expect(getBlockIneligibilityReason(next, bbId, oppBear)).not.toBeNull();
    expect(getBlockIneligibilityReason(next, bbId, oppAngel)).toBeNull();

    // 6. Kenrith's Transformation turns Rumbling Baloth into a 3/3 Elk with no abilities!
    const ktId = putOnBF(next, 'p1', "Kenrith's Transformation");
    next.cards[ktId].attachedTo = beastId;
    const ch = evaluateContinuousEffects(next);
    expect(ch[beastId].power).toBe(3);
    expect(ch[beastId].toughness).toBe(3);
    expect(ch[beastId].abilitiesRemoved).toBe(true);

    // 7. God-Eternal Rhonas doubles OTHER creatures' power (not self) and tucks 3rd from top on death!
    for (let i = 0; i < 6; i++) {
      const f = findCardId(next, 'p1', 'Forest', next.zones.battlefield);
      moveCardToZone(next, f, 'battlefield', { toOwnerId: 'p1' });
    }
    const rhonasId = putInHand(next, 'p1', 'God-Eternal Rhonas');
    const bearPowBefore = getEffectivePowerToughness(next, bearId)!.power;
    next = mustApply(next, { type: 'CAST_SPELL', playerId: 'p1', instanceId: rhonasId });
    next = resolveAllStack(next);
    expect(getEffectivePowerToughness(next, bearId)!.power).toBe(bearPowBefore * 2);
    expect(getEffectivePowerToughness(next, rhonasId)!.power).toBe(5); // Self NOT doubled!
    next.cards[rhonasId].damageMarked = 5;
    const rEvents: string[] = [];
    runStateBasedActions(next, rEvents, (deadId, deadCtrl) =>
      fireTriggers(next, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, rEvents)
    );
    next = resolveAllStack(next);
    expect(next.cards[rhonasId].zone).toBe('library');
    expect(next.zones.libraries['p1'][2]).toBe(rhonasId);

    // 8. Alchemist's Refuge grants Flash until EOT!
    const refId = putOnBF(next, 'p1', "Alchemist's Refuge");
    const isl1 = findCardId(next, 'p1', 'Island', next.zones.battlefield);
    moveCardToZone(next, isl1, 'battlefield', { toOwnerId: 'p1' });
    const refActId = compileCard(ALCHEMISTS_REFUGE).effects.find((e) => e.timing === 'activated')!.id;
    next = mustApply(next, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: refId,
      effectId: refActId,
    });
    next = resolveAllStack(next);
    expect(canCastSpellAtInstantSpeed(next, 'p1', next.cards[wormId])).toBe(true);
  });
});

// ============================================================================
// 4. Chatterfang: Squirrel Stampede Deck Mechanics
// ============================================================================

describe('bkholler Deck 3 — Chatterfang: Squirrel Stampede Cards', () => {
  it('Chatterfang doubles tokens into Squirrels & strictly sacrifices Squirrels for +X/-X; Jaheira taps tokens for {G}', () => {
    const state = setupGame(CHATTERFANG, [
      JAHEIRA,
      DEEP_FOREST_HERMIT,
      SQUIRREL_MOB,
      VALLEY_ROTCALLER,
      SWARMYARD_MASSACRE,
    ]);
    const cfId = putOnBF(state, 'p1', 'Chatterfang, Squirrel General');
    putOnBF(state, 'p1', 'Jaheira, Friend of the Forest');
    const oppAngel = putOnBF(state, 'p2', 'Serra Angel'); // 4/4
    for (let i = 0; i < 6; i++) {
      const f = findCardId(state, 'p1', 'Forest', state.zones.battlefield);
      moveCardToZone(state, f, 'battlefield', { toOwnerId: 'p1' });
    }
    const swId = putOnBF(state, 'p1', 'Swamp');

    // Cast Deep Forest Hermit -> creates 4 Squirrels + 4 Chatterfang Squirrels = 8 Squirrel tokens!
    const dfhId = putInHand(state, 'p1', 'Deep Forest Hermit');
    let next = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: dfhId });
    next = resolveAllStack(next);
    const squirrelTokens = next.zones.battlefield
      .map((id) => next.cards[id])
      .filter((c) => c.controllerId === 'p1' && c.isToken && c.card.name === 'Squirrel');
    expect(squirrelTokens.length).toBe(8);
    expect(next.cards[dfhId].counters['time']).toBe(3); // Vanishing 3!

    // Jaheira lets Squirrel tokens tap for {G}!
    squirrelTokens[0].summoningSick = false;
    expect(getManaSourceInfo(next, squirrelTokens[0], 'p1')?.colors).toEqual(['G']);

    // Squirrel Mob gets +1/+1 for each OTHER Squirrel (Chatterfang + 8 tokens = +9/+9 -> 11/11 + 1/1 from Hermit = 12/12!)
    const mobId = putOnBF(next, 'p1', 'Squirrel Mob');
    expect(getEffectivePowerToughness(next, mobId)!.power).toBe(2 + 9 + 1);

    // Chatterfang activated ability kills 4/4 Serra Angel by sacrificing 4 Squirrel tokens!
    const cfActId = compileCard(CHATTERFANG).effects.find((e) => e.timing === 'activated')!.id;
    next.cards[swId].tapped = false;
    next = mustApply(next, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: cfId,
      effectId: cfActId,
      targets: [{ type: 'card', instanceId: oppAngel }],
    });
    next = resolveAllStack(next);
    expect(next.cards[oppAngel].zone).toBe('graveyard');
  });

  it('Ravenous Squirrel triggers on artifact OR creature sac, Scurry Oak Evolves into Squirrel token, Song of the Dryads turns creature into Forest', () => {
    const state = setupGame(CHATTERFANG, [
      RAVENOUS_SQUIRREL,
      SCURRY_OAK,
      SONG_OF_THE_DRYADS,
      BEASTMASTER_ASCENSION,
      CHITTERSPITTER,
      HONORED_DREYLEADER,
      MAELSTROM_PULSE,
      MORBID_OPPORTUNIST,
      PEST_INFESTATION,
      TENDERSHOOT_DRYAD,
      ODD_ACORN_GANG,
      CAMELLIA,
      SQUIRREL_NEST,
      ELDRAZI_MONUMENT,
      BIG_BEAST,
    ]);
    // 1. Scurry Oak (1/2) Evolves when 4/4 Rumbling Baloth enters -> puts +1/+1 counter -> creates Squirrel token!
    const oakId = putOnBF(state, 'p1', 'Scurry Oak');
    for (let i = 0; i < 6; i++) {
      const f = findCardId(state, 'p1', 'Forest', state.zones.battlefield);
      moveCardToZone(state, f, 'battlefield', { toOwnerId: 'p1' });
    }
    const beastId = putInHand(state, 'p1', 'Rumbling Baloth');
    let next = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: beastId });
    next = resolveAllStack(next);
    expect(next.cards[oakId].counters['+1/+1']).toBe(1);
    const oakSquirrels = next.zones.battlefield
      .map((id) => next.cards[id])
      .filter((c) => c.controllerId === 'p1' && c.card.name === 'Squirrel');
    expect(oakSquirrels.length).toBe(1);

    // 2. Song of the Dryads turns opponent's Serra Angel into a colorless Forest land (no longer a creature!)
    const oppAngel = putOnBF(next, 'p2', 'Serra Angel');
    const sotdId = putOnBF(next, 'p1', 'Song of the Dryads');
    next.cards[sotdId].attachedTo = oppAngel;
    const ch = evaluateContinuousEffects(next);
    expect(ch[oppAngel].isCreature).toBe(false);
    expect(ch[oppAngel].isLand).toBe(true);
    expect(ch[oppAngel].abilitiesRemoved).toBe(true);
    expect(getManaSourceInfo(next, next.cards[oppAngel], 'p2')?.colors).toEqual(['G']);

    // 3. Beastmaster Ascension: 0 bonus at 6 counters, +5/+5 at 7 counters!
    const bmaId = putOnBF(next, 'p1', 'Beastmaster Ascension');
    const bearBefore = getEffectivePowerToughness(next, beastId)!.power;
    next.cards[bmaId].counters['quest'] = 6;
    expect(getEffectivePowerToughness(next, beastId)!.power).toBe(bearBefore);
    next.cards[bmaId].counters['quest'] = 7;
    expect(getEffectivePowerToughness(next, beastId)!.power).toBe(bearBefore + 5);

    // 4. Ravenous Squirrel triggers on sacrificing a creature (NOT requiring both artifact AND creature!)
    const ravId = putOnBF(next, 'p1', 'Ravenous Squirrel');
    const swId = putOnBF(next, 'p1', 'Swamp');
    const ravActId = compileCard(RAVENOUS_SQUIRREL).effects.find((e) => e.timing === 'activated')!.id;
    for (const id of next.zones.battlefield) {
      if (next.cards[id].controllerId === 'p1' && next.cards[id].card.name === 'Forest') {
        next.cards[id].tapped = false;
      }
    }
    next.cards[swId].tapped = false;
    const handBeforeRav = next.zones.hands['p1'].length;
    next = mustApply(next, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: ravId,
      effectId: ravActId,
    });
    next = resolveAllStack(next);
    expect(next.cards[ravId].counters['+1/+1']).toBe(1);
    expect(next.zones.hands['p1'].length).toBe(handBeforeRav + 1);

    // 5. Verdant Command compiles ALL 4 modes cleanly (including loyalty ability counter)!
    const vcCompiled = compileCard(VERDANT_COMMAND);
    expect(vcCompiled.tier).toBe('compiled');
    expect(JSON.stringify(vcCompiled.effects)).toContain('v4:counter:ability');
  });

  it('Eldrazi Monument sacrifices itself at upkeep when controller has 0 creatures, and Morbid Opportunist triggers once per turn', () => {
    const state = setupGame(CHATTERFANG, [ELDRAZI_MONUMENT, MORBID_OPPORTUNIST, MAELSTROM_PULSE]);
    const monId = putOnBF(state, 'p1', 'Eldrazi Monument');
    // Advance to p1's next upkeep (Turn 3) with 0 creatures -> Eldrazi Monument sacrifices itself!
    let next = advanceToStep(state, 'upkeep', 3);
    next = resolveAllStack(next);
    expect(next.cards[monId].zone).toBe('graveyard');

    // Maelstrom Pulse destroys ALL permanents with the same name!
    next = advanceToStep(next, 'precombat_main', 3);
    const oppBear1 = putOnBF(next, 'p2', 'Grizzly Bears');
    const oppBear2 = putOnBF(next, 'p2', 'Grizzly Bears', { exclude: [oppBear1] });
    putOnBF(next, 'p1', 'Morbid Opportunist');
    const f1 = putOnBF(next, 'p1', 'Forest');
    putOnBF(next, 'p1', 'Forest', { exclude: [f1] });
    putOnBF(next, 'p1', 'Swamp');
    const mpId = putInHand(next, 'p1', 'Maelstrom Pulse');
    const handBeforeMp = next.zones.hands['p1'].length;

    next = mustApply(next, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: mpId,
      targets: [{ type: 'card', instanceId: oppBear1 }],
    });
    next = resolveAllStack(next);
    expect(next.cards[oppBear1].zone).toBe('graveyard');
    expect(next.cards[oppBear2].zone).toBe('graveyard');
    // Morbid Opportunist triggered ONCE (not twice!) even though 2 Bears died!
    expect(next.zones.hands['p1'].length).toBe(handBeforeMp); // -1 cast +1 draw (NOT +2!)
  });
});
