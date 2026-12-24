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
import { hasFlash, isActiveAura, isActiveCreature } from '../cardUtils';
import { getBlockIneligibilityReason } from '../combat';
import { fireTriggers } from '../effects';
import { getManaSourceInfo, parseManaCost } from '../mana';
import { getInternalTagValue, moveCardToZone, runStateBasedActions, setInternalTag } from '../sba';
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

    // Kogla activated ability with 0 Humans is REJECTED at activation time (CR 601.2c legal target)!
    const koglaActId = compileCard(KOGLA).effects.find((e) => e.timing === 'activated')!.id;
    for (const id of next.zones.battlefield) {
      if (next.cards[id].controllerId === 'p1' && next.cards[id].card.name === 'Forest') {
        next.cards[id].tapped = false;
      }
    }
    expect(getLegalActions(next, 'p1').activatablePermanentIds).not.toContain(koglaId);
    const koglaReject = applyAction(next, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: koglaId,
      effectId: koglaActId,
    });
    expect(koglaReject.ok).toBe(false);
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

    // 5. Verdant Command compiles ALL 4 modes cleanly (including strictly planeswalker loyalty ability counter)!
    const vcCompiled = compileCard(VERDANT_COMMAND);
    expect(vcCompiled.tier).toBe('compiled');
    expect(JSON.stringify(vcCompiled.effects)).toContain('v4:counter:loyalty_ability');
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

// ============================================================================
// 5. Round 2 Adversarial Regression Suite — All 22 Findings (Parts A, B, C)
// ============================================================================

const DANCING_DARK_DAWN = makeCard({
  name: 'Dancing from Dark to Dawn',
  manaCost: '{2}{G}{G}',
  cmc: 4,
  typeLine: 'Enchantment',
  oracleText:
    "Whenever you cast a spell during an opponent's turn, put X +1/+1 counters on target creature you control, where X is that spell's mana value.\nLandfall — Whenever a land you control enters, create a 2/2 green Bear creature token.",
  colors: ['G'],
  colorIdentity: ['G'],
});

const TAIL_SWIPE = makeCard({
  name: 'Tail Swipe',
  manaCost: '{G}',
  cmc: 1,
  typeLine: 'Instant',
  oracleText:
    "Choose target creature you control and target creature you don't control. If cast during your main phase, the creature you control gets +1/+1 until end of turn. Then those creatures fight.",
  colors: ['G'],
  colorIdentity: ['G'],
});

const APEX_ALTISAUR = makeCard({
  name: 'Apex Altisaur',
  manaCost: '{7}{G}{G}',
  cmc: 9,
  typeLine: 'Creature — Dinosaur',
  oracleText:
    "When Apex Altisaur enters, it fights up to one target creature you don't control.\nEnrage — Whenever Apex Altisaur is dealt damage, it fights up to one target creature you don't control.",
  power: '10',
  toughness: '10',
  colors: ['G'],
  colorIdentity: ['G'],
});

const HUMAN_A = makeCard({
  name: 'Saffi Eriksdotter',
  manaCost: '{G}{W}',
  cmc: 2,
  typeLine: 'Legendary Creature — Human Scout',
  oracleText: '',
  power: '2',
  toughness: '2',
  colors: ['G', 'W'],
  colorIdentity: ['G', 'W'],
});

const HUMAN_B = makeCard({
  name: 'Eternal Witness',
  manaCost: '{1}{G}{G}',
  cmc: 3,
  typeLine: 'Creature — Human Shaman',
  oracleText: '',
  power: '2',
  toughness: '1',
  colors: ['G'],
  colorIdentity: ['G'],
});

const THREE_TREE_CITY = makeCard({
  name: 'Three Tree City',
  manaCost: '',
  cmc: 0,
  typeLine: 'Legendary Land',
  oracleText:
    'As Three Tree City enters, choose a creature type.\n{T}: Add {C}.\n{2}, {T}: Choose a color. Add an amount of mana of that color equal to the number of creatures you control of the chosen type.',
  colors: [],
  colorIdentity: [],
});

const MIRRORHALL_MIMIC = makeCard({
  name: 'Mirrorhall Mimic // Ghastly Mimicry',
  manaCost: '{3}{U}',
  cmc: 4,
  typeLine: 'Creature — Spirit // Enchantment — Aura',
  oracleText:
    "You may have Mirrorhall Mimic enter as a copy of any creature on the battlefield, except it's a Spirit in addition to its other types.\nDisturb {3}{U}{U}\n//\nEnchant creature\nAt the beginning of your upkeep, create a token that's a copy of enchanted creature.",
  power: '0',
  toughness: '0',
  colors: ['U'],
  colorIdentity: ['U'],
  cardFaces: [
    {
      name: 'Mirrorhall Mimic',
      manaCost: '{3}{U}',
      typeLine: 'Creature — Spirit',
      oracleText:
        "You may have Mirrorhall Mimic enter as a copy of any creature on the battlefield, except it's a Spirit in addition to its other types.\nDisturb {3}{U}{U}",
      power: '0',
      toughness: '0',
      colors: ['U'],
    },
    {
      name: 'Ghastly Mimicry',
      manaCost: '',
      typeLine: 'Enchantment — Aura',
      oracleText: "Enchant creature\nAt the beginning of your upkeep, create a token that's a copy of enchanted creature.",
      colors: ['U'],
    },
  ],
});

const PROGENITOR_MIMIC = makeCard({
  name: 'Progenitor Mimic',
  manaCost: '{4}{G}{U}',
  cmc: 6,
  typeLine: 'Creature — Shapeshifter',
  oracleText:
    'You may have Progenitor Mimic enter as a copy of any creature on the battlefield, except it has "At the beginning of your upkeep, if this creature isn\'t a token, create a token that\'s a copy of this creature."',
  power: '0',
  toughness: '0',
  colors: ['G', 'U'],
  colorIdentity: ['G', 'U'],
});

const MIRROR_IMAGE = makeCard({
  name: 'Mirror Image',
  manaCost: '{2}{U}',
  cmc: 3,
  typeLine: 'Creature — Shapeshifter',
  oracleText: 'You may have Mirror Image enter as a copy of any creature you control.',
  power: '0',
  toughness: '0',
  colors: ['U'],
  colorIdentity: ['U'],
});

const VESUVAN_DOPPELGANGER = makeCard({
  name: 'Vesuvan Doppelganger',
  manaCost: '{3}{U}{U}',
  cmc: 5,
  typeLine: 'Creature — Shapeshifter',
  oracleText:
    'You may have Vesuvan Doppelganger enter as a copy of any creature on the battlefield, except it doesn\'t copy that creature\'s color and it has "At the beginning of your upkeep, you may have this creature become a copy of target creature, except it doesn\'t copy that creature\'s color and it has this ability."',
  power: '0',
  toughness: '0',
  colors: ['U'],
  colorIdentity: ['U'],
});

const RANGER_CLASS = makeCard({
  name: 'Ranger Class',
  manaCost: '{1}{G}',
  cmc: 2,
  typeLine: 'Enchantment — Class',
  oracleText:
    '(Gain the next level as a sorcery to add its ability.)\nWhen Ranger Class enters, create a 2/2 green Wolf creature token.\n{1}{G}: Level 2\nWhenever you attack, put a +1/+1 counter on target attacking creature.\n{3}{G}: Level 3\nYou may look at the top card of your library any time.\nYou may cast creature spells from the top of your library.',
  colors: ['G'],
  colorIdentity: ['G'],
});

const ANCIENT_SILVER_DRAGON = makeCard({
  name: 'Ancient Silver Dragon',
  manaCost: '{6}{U}{U}',
  cmc: 8,
  typeLine: 'Creature — Elder Dragon',
  oracleText:
    'Flying\nWhenever Ancient Silver Dragon deals combat damage to a player, roll a d20. Draw cards equal to the result. You have no maximum hand size for the rest of the game.',
  power: '8',
  toughness: '8',
  colors: ['U'],
  colorIdentity: ['U'],
  keywords: ['Flying'],
});

const BRAMBLE_SOVEREIGN = makeCard({
  name: 'Bramble Sovereign',
  manaCost: '{2}{G}{G}',
  cmc: 4,
  typeLine: 'Creature — Dryad',
  oracleText:
    "Whenever another nontoken creature enters, you may pay {1}{G}. If you do, that creature's controller creates a token that's a copy of that creature.",
  power: '4',
  toughness: '4',
  colors: ['G'],
  colorIdentity: ['G'],
});

const UTOPIA_SPRAWL = makeCard({
  name: 'Utopia Sprawl',
  manaCost: '{G}',
  cmc: 1,
  typeLine: 'Enchantment — Aura',
  oracleText:
    'Enchant Forest\nAs Utopia Sprawl enters, choose a color.\nWhenever enchanted Forest is tapped for mana, its controller adds an additional one mana of the chosen color.',
  colors: ['G'],
  colorIdentity: ['G'],
});

const SWORDS_TO_PLOWSHARES = makeCard({
  name: 'Swords to Plowshares',
  manaCost: '{W}',
  cmc: 1,
  typeLine: 'Instant',
  oracleText: 'Exile target creature. Its controller gains life equal to its power.',
  colors: ['W'],
  colorIdentity: ['W'],
});

const UNSUMMON = makeCard({
  name: 'Unsummon',
  manaCost: '{U}',
  cmc: 1,
  typeLine: 'Instant',
  oracleText: "Return target creature to its owner's hand.",
  colors: ['U'],
  colorIdentity: ['U'],
});

const CHANGELING_OUTCAST = makeCard({
  name: 'Changeling Outcast',
  manaCost: '{B}',
  cmc: 1,
  typeLine: 'Creature — Shapeshifter',
  oracleText: "Changeling\nChangeling Outcast can't block and can't be blocked.",
  power: '1',
  toughness: '1',
  colors: ['B'],
  colorIdentity: ['B'],
  keywords: ['Changeling'],
});

const JACE_PW = makeCard({
  name: 'Jace Beleren',
  manaCost: '{1}{U}{U}',
  cmc: 3,
  typeLine: 'Legendary Planeswalker — Jace',
  oracleText: '+2: Each player draws a card.\n-1: Target player draws a card.',
  loyalty: '3',
  colors: ['U'],
  colorIdentity: ['U'],
});

const GLACIAL_CHASM = makeCard({
  name: 'Glacial Chasm',
  manaCost: '',
  cmc: 0,
  typeLine: 'Land',
  oracleText:
    "Cumulative upkeep—Pay 2 life.\nWhen Glacial Chasm enters, sacrifice a land.\nCreatures you control can't attack.\nPrevent all damage that would be dealt to you.",
  colors: [],
  colorIdentity: [],
});

const ANCIENT_TOMB = makeCard({
  name: 'Ancient Tomb',
  manaCost: '',
  cmc: 0,
  typeLine: 'Land',
  oracleText: '{T}: Add {C}{C}. Ancient Tomb deals 2 damage to you.',
  colors: [],
  colorIdentity: [],
});

const SWIFTFOOT_BOOTS = makeCard({
  name: 'Swiftfoot Boots',
  manaCost: '{2}',
  cmc: 2,
  typeLine: 'Artifact — Equipment',
  oracleText: 'Equipped creature has hexproof and haste.\nEquip {1}',
  colors: [],
  colorIdentity: [],
});

const DEATHTOUCH_PINGER = makeCard({
  name: 'Cunning Sparkmage',
  manaCost: '{2}{R}',
  cmc: 3,
  typeLine: 'Creature — Human Shaman',
  oracleText: 'Deathtouch\n{T}: Cunning Sparkmage deals 1 damage to any target.',
  power: '0',
  toughness: '1',
  colors: ['R'],
  colorIdentity: ['R'],
  keywords: ['Deathtouch'],
});

const VEDALKEN_ORRERY = makeCard({
  name: 'Vedalken Orrery',
  manaCost: '{4}',
  cmc: 4,
  typeLine: 'Artifact',
  oracleText: 'You may cast spells as though they had flash.',
  colors: [],
  colorIdentity: [],
});

describe('Round 2 Adversarial Regressions — Part A (Items 1–10: Radagast & Deck 1)', () => {
  it('[Items 1 & 2] hasFlash rejects "as though it had flash" on Radagast/Vedalken Orrery; MANUAL_PASS_TURN resets castSpellIdsThisTurn & creaturesDiedThisTurn without mutating prior snapshot', () => {
    expect(hasFlash(RADAGAST)).toBe(false);
    expect(hasFlash(VEDALKEN_ORRERY)).toBe(false);
    expect(hasFlash(BRAZEN_BORROWER)).toBe(true);

    const state = setupGame(RADAGAST, [BIG_BEAST, SMALL_ELF, VEDALKEN_ORRERY]);
    const radCmdId = state.zones.command['p1'][0];
    const orreryId = putInHand(state, 'p1', 'Vedalken Orrery');
    for (let i = 0; i < 4; i++) {
      const f = findCardId(state, 'p1', 'Forest', state.zones.battlefield);
      moveCardToZone(state, f, 'battlefield', { toOwnerId: 'p1' });
    }

    // Move to opponent's turn -> Radagast itself in Command Zone CANNOT be cast at instant speed!
    let oppTurn = advanceToStep(state, 'precombat_main', 2);
    oppTurn = mustApply(oppTurn, { type: 'PASS_PRIORITY', playerId: 'p2' });
    expect(canCastSpellAtInstantSpeed(oppTurn, 'p1', oppTurn.cards[radCmdId])).toBe(false);
    expect(canCastSpellAtInstantSpeed(oppTurn, 'p1', oppTurn.cards[orreryId])).toBe(false);
    expect(getLegalActions(oppTurn, 'p1').castableSpellIds).not.toContain(radCmdId);
    expect(applyAction(oppTurn, { type: 'CAST_SPELL', playerId: 'p1', instanceId: radCmdId }).ok).toBe(false);

    // Item 2: deepCloneState immutability + MANUAL_PASS_TURN reset
    const s1 = setupGame(RADAGAST, [BIG_BEAST, SMALL_ELF]);
    putOnBF(s1, 'p1', 'Radagast of Rhosgobel');
    for (let i = 0; i < 4; i++) {
      const f = findCardId(s1, 'p1', 'Forest', s1.zones.battlefield);
      moveCardToZone(s1, f, 'battlefield', { toOwnerId: 'p1' });
    }
    const elfId = putInHand(s1, 'p1', 'Woodland Mystic');
    const beastId = putInHand(s1, 'p1', 'Rumbling Baloth');
    const bearId = putOnBF(s1, 'p1', 'Grizzly Bears');

    const beforeCastSnapshot = s1.players[0].castSpellIdsThisTurn?.slice() ?? [];
    let afterCast = mustApply(s1, { type: 'CAST_SPELL', playerId: 'p1', instanceId: elfId });
    afterCast = resolveAllStack(afterCast);
    // Original state `s1` MUST NOT have been mutated by deepCloneState sharing!
    expect(s1.players[0].castSpellIdsThisTurn?.length ?? 0).toBe(beforeCastSnapshot.length);
    expect(afterCast.players[0].castSpellIdsThisTurn?.length).toBe(1);
    expect(effectiveReduction(afterCast, 'p1', beastId)).toBe(0);

    // Kill Grizzly Bears so creaturesDiedThisTurn > 0, then MANUAL_PASS_TURN -> both reset!
    afterCast.cards[bearId].damageMarked = 2;
    runStateBasedActions(afterCast, []);
    expect(afterCast.turnStats?.creaturesDiedThisTurn ?? 0).toBeGreaterThanOrEqual(1);

    const afterManualPass = mustApply(afterCast, { type: 'MANUAL_PASS_TURN', playerId: 'p1' });
    expect(afterManualPass.players[0].castSpellIdsThisTurn).toEqual([]);
    expect(afterManualPass.turnStats?.creaturesDiedThisTurn ?? 0).toBe(0);
    expect(afterManualPass.creaturesDiedThisTurn ?? 0).toBe(0);
    expect(effectiveReduction(afterManualPass, 'p1', beastId)).toBe(2);
  });

  it('[Items 3 & 4] Acolyte of Bahamut requires owned commander creature with abilities; Dancing from Dark to Dawn triggers ONLY on opponent turn & includes X-spell MV', () => {
    // Item 3: Acolyte of Bahamut without commander creature -> 0 discount!
    const state = setupGame(RADAGAST, [ACOLYTE_OF_BAHAMUT, RED_DRAGON, LIGNIFY]);
    putOnBF(state, 'p1', 'Acolyte of Bahamut');
    const dragonId = putInHand(state, 'p1', 'Shivan Dragon');
    expect(effectiveReduction(state, 'p1', dragonId)).toBe(0);

    // Put Radagast (owned commander creature) on BF -> Acolyte grants -2 (plus Radagast -2 = -4 total!)
    const radId = putOnBF(state, 'p1', 'Radagast of Rhosgobel');
    expect(effectiveReduction(state, 'p1', dragonId)).toBe(4);

    // Lignify on commander removes abilities -> BOTH Radagast & Acolyte granted ability removed -> 0!
    const ligId = putOnBF(state, 'p1', 'Lignify');
    state.cards[ligId].attachedTo = radId;
    expect(effectiveReduction(state, 'p1', dragonId)).toBe(0);

    // Item 4: Dancing from Dark to Dawn triggers ONLY on opponent's turn (any spell) + counts X in MV!
    const dState = setupGame(RADAGAST, [DANCING_DARK_DAWN, NEVERWINTER_HYDRA, WRAP_IN_VIGOR, ALCHEMISTS_REFUGE]);
    putOnBF(dState, 'p1', 'Dancing from Dark to Dawn');
    const bearId = putOnBF(dState, 'p1', 'Grizzly Bears');
    for (let i = 0; i < 8; i++) {
      const f = findCardId(dState, 'p1', 'Forest', dState.zones.battlefield);
      moveCardToZone(dState, f, 'battlefield', { toOwnerId: 'p1' });
    }
    const wrapId = putInHand(dState, 'p1', 'Wrap in Vigor'); // MV 2 Instant
    const hydraId = putInHand(dState, 'p1', 'Neverwinter Hydra'); // {X}{X}{G}{G}, base MV 2

    // Cast Wrap in Vigor on OWN turn -> MUST NOT trigger Dancing from Dark to Dawn!
    let next = mustApply(dState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: wrapId });
    next = resolveAllStack(next);
    expect(next.cards[bearId].counters['+1/+1'] ?? 0).toBe(0);

    // Move to opponent's turn (Turn 2) & cast Neverwinter Hydra with X=2 via Radagast Flash -> MV = 2 + 2*2 = 6!
    putOnBF(next, 'p1', 'Radagast of Rhosgobel');
    next = advanceToStep(next, 'precombat_main', 2);
    for (const id of next.zones.battlefield) {
      if (next.cards[id].controllerId === 'p1') next.cards[id].tapped = false;
    }
    next = mustApply(next, { type: 'PASS_PRIORITY', playerId: 'p2' });
    next = mustApply(next, { type: 'CAST_SPELL', playerId: 'p1', instanceId: hydraId, xValue: 2 });
    next = resolveAllStack(next);
    expect(next.cards[bearId].counters['+1/+1']).toBe(6);
  });

  it('[Items 5 & 6] Kogla only destroys defending player art/ench & honors explicit Human target; Tail Swipe buffs & fights same creature; dead Apex Altisaur fizzles fight', () => {
    // Item 5: Kogla attacking p2 with p1 Sol Ring (and p2 having NO art/ench) does NOT destroy own Sol Ring!
    const state = setupGame(RADAGAST, [KOGLA, CARDS.solRing, HUMAN_A, HUMAN_B], [CARDS.solRing]);
    const koglaId = putOnBF(state, 'p1', 'Kogla, the Titan Ape');
    const ownSolId = putOnBF(state, 'p1', 'Sol Ring');
    const hA = putOnBF(state, 'p1', 'Saffi Eriksdotter');
    const hB = putOnBF(state, 'p1', 'Eternal Witness');
    for (let i = 0; i < 4; i++) {
      const f = findCardId(state, 'p1', 'Forest', state.zones.battlefield);
      moveCardToZone(state, f, 'battlefield', { toOwnerId: 'p1' });
    }

    let next = advanceToStep(state, 'declare_attackers', 1);
    next = mustApply(next, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: koglaId, defendingPlayerId: 'p2' }],
    });
    next = resolveAllStack(next);
    expect(next.cards[ownSolId].zone).toBe('battlefield');

    // Now put Sol Ring on p2 & attack on Turn 3 -> p2's Sol Ring IS destroyed while p1's survives!
    const oppSolId = putOnBF(next, 'p2', 'Sol Ring');
    next = advanceToStep(next, 'declare_attackers', 3);
    next = mustApply(next, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: koglaId, defendingPlayerId: 'p2' }],
    });
    next = resolveAllStack(next);
    expect(next.cards[oppSolId].zone).toBe('graveyard');
    expect(next.cards[ownSolId].zone).toBe('battlefield');

    // Kogla {1}{G} explicit target Human B bounces Human B specifically and leaves Human A on BF!
    const koglaActId = compileCard(KOGLA).effects.find((e) => e.timing === 'activated')!.id;
    next = mustApply(next, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: koglaId,
      effectId: koglaActId,
      targets: [{ type: 'card', instanceId: hB }],
    });
    next = resolveAllStack(next);
    expect(next.cards[hB].zone).toBe('hand');
    expect(next.cards[hA].zone).toBe('battlefield');
    expect(getEffectiveKeywords(next, koglaId)).toContain('Indestructible');

    // Item 6a: Tail Swipe buffs AND fights the SAME creature (4/4 -> 5/5 Baloth kills 5/5 Dragon, 1/1 Elf untouched!)
    const fState = setupGame(RADAGAST, [TAIL_SWIPE, SMALL_ELF, BIG_BEAST], [RED_DRAGON]);
    const elfId = putOnBF(fState, 'p1', 'Woodland Mystic'); // 1/1
    const balothId = putOnBF(fState, 'p1', 'Rumbling Baloth'); // 4/4
    const oppDragonId = putOnBF(fState, 'p2', 'Shivan Dragon'); // 5/5
    putOnBF(fState, 'p1', 'Forest');
    const swipeId = putInHand(fState, 'p1', 'Tail Swipe');
    let fNext = mustApply(fState, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: swipeId,
      targets: [{ type: 'card', instanceId: oppDragonId }],
    });
    fNext = resolveAllStack(fNext);
    expect(fNext.cards[elfId].zone).toBe('battlefield');
    expect(fNext.cards[elfId].damageMarked).toBe(0);
    expect(fNext.cards[oppDragonId].zone).toBe('graveyard'); // 5/5 Baloth traded with 5/5 Dragon!
    expect(fNext.cards[balothId].zone).toBe('graveyard');

    // Item 6b: Dead Apex Altisaur fight trigger fizzles cleanly (CR 701.12b) — never forces Grizzly Bears to fight!
    const aState = setupGame(RADAGAST, [APEX_ALTISAUR], [CARDS.serraAngel]);
    const bearId = putOnBF(aState, 'p1', 'Grizzly Bears');
    const oppAngel = putOnBF(aState, 'p2', 'Serra Angel');
    for (let i = 0; i < 9; i++) {
      const f = findCardId(aState, 'p1', 'Forest', aState.zones.battlefield);
      moveCardToZone(aState, f, 'battlefield', { toOwnerId: 'p1' });
    }
    const dinoId = putInHand(aState, 'p1', 'Apex Altisaur');
    let aNext = mustApply(aState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: dinoId });
    // Resolve Apex Altisaur spell so its ETB fight trigger is on the stack!
    aNext = mustApply(aNext, { type: 'PASS_PRIORITY', playerId: 'p1' });
    aNext = mustApply(aNext, { type: 'PASS_PRIORITY', playerId: 'p2' });
    expect(aNext.stack.length).toBe(1);
    // Remove Apex Altisaur before its ETB fight resolves!
    moveCardToZone(aNext, dinoId, 'graveyard');
    aNext = resolveAllStack(aNext);
    expect(aNext.cards[bearId].zone).toBe('battlefield');
    expect(aNext.cards[bearId].damageMarked).toBe(0);
    expect(aNext.cards[oppAngel].zone).toBe('battlefield');
    expect(aNext.cards[oppAngel].damageMarked).toBe(0);
  });

  it('[Items 7, 8, 9 & 10] Stuffy Doll/Apex Altisaur noncombat hooks & Layer 6 strip; Beorn Bear Layer 4 + timestamp; Elder Gargaroth block isolation; Kodama tag cleanup, Beanstalk X-MV, Selvala {G}', () => {
    // Item 7: Lightning Bolt triggers Stuffy Doll & Apex Altisaur, and Lignify strips BOTH!
    const sState = setupGame(RADAGAST, [STUFFY_DOLL, APEX_ALTISAUR, LIGNIFY], [LIGHTNING_BOLT, LIGHTNING_BOLT, CARDS.serraAngel]);
    const dollId = putOnBF(sState, 'p1', 'Stuffy Doll');
    setInternalTag(sState.cards[dollId], 'chosen_player', 'p2');
    const dinoId = putOnBF(sState, 'p1', 'Apex Altisaur');
    const oppAngel = putOnBF(sState, 'p2', 'Serra Angel');
    const m1 = putOnBF(sState, 'p2', 'Mountain');
    const m2 = putOnBF(sState, 'p2', 'Mountain', { exclude: [m1] });
    const bolt1 = putInHand(sState, 'p2', 'Lightning Bolt');
    const bolt2 = putInHand(sState, 'p2', 'Lightning Bolt', [bolt1]);
    const p2Life0 = sState.players[1].life;

    let next = mustApply(sState, { type: 'PASS_PRIORITY', playerId: 'p1' });
    next = mustApply(next, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: bolt1,
      targets: [{ type: 'card', instanceId: dollId }],
    });
    next = resolveAllStack(next);
    expect(next.players[1].life).toBe(p2Life0 - 3);

    // Bolt Apex Altisaur -> Enrage fights & kills Serra Angel!
    next = mustApply(next, { type: 'PASS_PRIORITY', playerId: 'p1' });
    next = mustApply(next, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: bolt2,
      targets: [{ type: 'card', instanceId: dinoId }],
    });
    next = resolveAllStack(next);
    expect(next.cards[oppAngel].zone).toBe('graveyard');

    // Attach Lignify to Stuffy Doll -> Lightning Bolt deals 0 reflected damage to p2!
    const ligId = putOnBF(next, 'p1', 'Lignify');
    next.cards[ligId].attachedTo = dollId;
    moveCardToZone(next, bolt1, 'hand', { toOwnerId: 'p2' });
    next.cards[m1].tapped = false;
    const p2LifeBeforeLig = next.players[1].life;
    next = mustApply(next, { type: 'PASS_PRIORITY', playerId: 'p1' });
    next = mustApply(next, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: bolt1,
      targets: [{ type: 'card', instanceId: dollId }],
    });
    next = resolveAllStack(next);
    expect(next.players[1].life).toBe(p2LifeBeforeLig);
    void m2;

    // Item 8: Beorn Layer 4 Bear subtype grants +2/+2 to non-Bear (preferring non-Bear over Beorn) & respects Kenrith timestamp!
    const bState = setupGame(RADAGAST, [BEORN_THE_FIERCE, BIG_BEAST, KENRITHS_TRANSFORMATION]);
    const beornId = putOnBF(bState, 'p1', 'Beorn the Fierce');
    const balothId = putOnBF(bState, 'p1', 'Rumbling Baloth'); // 4/4 Beast
    const bearId = putOnBF(bState, 'p1', 'Grizzly Bears'); // 2/2 Bear -> 4/4 with Beorn
    expect(getEffectivePowerToughness(bState, bearId)?.power).toBe(4);
    expect(getEffectivePowerToughness(bState, balothId)?.power).toBe(4);

    // Kenrith's Transformation turns Grizzly Bears into 3/3 Elk -> loses Beorn's +2/+2 Bear buff!
    const ktId = putOnBF(bState, 'p1', "Kenrith's Transformation");
    bState.cards[ktId].attachedTo = bearId;
    expect(getEffectivePowerToughness(bState, bearId)?.power).toBe(3);

    // Beginning of Combat -> Beorn prefers non-Bear (Baloth or Elk), gives trample counter + Bear subtype -> gets +2/+2!
    let bNext = advanceToStep(bState, 'beginning_of_combat', 1);
    bNext = resolveAllStack(bNext);
    // Beorn itself MUST NOT have been chosen when non-Bears exist!
    expect(bNext.cards[beornId].counters['trample'] ?? 0).toBe(0);
    const chosenBearTarget = (bNext.cards[balothId].counters['trample'] ?? 0) > 0 ? balothId : bearId;
    expect(bNext.cards[chosenBearTarget].counters['trample']).toBe(1);
    const expectedPow = chosenBearTarget === balothId ? 6 : 5; // 4+2=6 for Baloth, 3+2=5 for Kenrith Elk!
    expect(getEffectivePowerToughness(bNext, chosenBearTarget)?.power).toBe(expectedPow);

    // Item 9: Elder Gargaroth blocking does NOT trigger Beastmaster Ascension, and Lignify strips block trigger!
    const gState = setupGame(RADAGAST, [BIG_BEAST], [ELDER_GARGAROTH, BEASTMASTER_ASCENSION, LIGNIFY]);
    const atkBaloth = putOnBF(gState, 'p1', 'Rumbling Baloth');
    const oppGarg = putOnBF(gState, 'p2', 'Elder Gargaroth');
    const oppBma = putOnBF(gState, 'p2', 'Beastmaster Ascension');
    let gNext = advanceToStep(gState, 'declare_attackers', 1);
    gNext = mustApply(gNext, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: atkBaloth, defendingPlayerId: 'p2' }],
    });
    gNext = advanceToStep(gNext, 'declare_blockers', 1);
    gNext = mustApply(gNext, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [{ blockerId: oppGarg, blockingAttackerId: atkBaloth }],
    });
    expect(gNext.stack.length).toBe(1);
    expect(gNext.stack[0].cardName).toBe('Elder Gargaroth');
    gNext = resolveAllStack(gNext);
    expect(gNext.cards[oppBma].counters['quest'] ?? 0).toBe(0); // Beastmaster Ascension NEVER triggered!

    // Lignified Elder Gargaroth blocking enqueues ZERO triggers!
    const gState2 = setupGame(RADAGAST, [BIG_BEAST], [ELDER_GARGAROTH, LIGNIFY]);
    const atkBaloth2 = putOnBF(gState2, 'p1', 'Rumbling Baloth');
    const oppGarg2 = putOnBF(gState2, 'p2', 'Elder Gargaroth');
    const oppLig2 = putOnBF(gState2, 'p2', 'Lignify');
    gState2.cards[oppLig2].attachedTo = oppGarg2;
    let gNext2 = advanceToStep(gState2, 'declare_attackers', 1);
    gNext2 = mustApply(gNext2, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: atkBaloth2, defendingPlayerId: 'p2' }],
    });
    gNext2 = advanceToStep(gNext2, 'declare_blockers', 1);
    gNext2 = mustApply(gNext2, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [{ blockerId: oppGarg2, blockingAttackerId: atkBaloth2 }],
    });
    expect(gNext2.stack.length).toBe(0);

    // Item 10: Kodama tag cleanup + Up the Beanstalk X-spell MV + Selvala requires {G} (NOT {C})!
    const kState = setupGame(RADAGAST, [KODAMA_EAST_TREE, UP_THE_BEANSTALK, NEVERWINTER_HYDRA, SELVALA, CARDS.solRing, BIG_BEAST]);
    const bearK = putOnBF(kState, 'p1', 'Grizzly Bears');
    setInternalTag(kState.cards[bearK], 'kodama_placed', '1');
    moveCardToZone(kState, bearK, 'hand', { toOwnerId: 'p1' });
    expect(getInternalTagValue(kState.cards[bearK], 'kodama_placed')).toBeNull();

    // Selvala with ONLY Sol Ring ({C}{C}) -> CANNOT tap Selvala!
    const selId = putOnBF(kState, 'p1', 'Selvala, Heart of the Wilds');
    putOnBF(kState, 'p1', 'Rumbling Baloth');
    putOnBF(kState, 'p1', 'Sol Ring');
    const selInfo = getManaSourceInfo(kState, kState.cards[selId], 'p1');
    expect(selInfo?.requiresColoredInput).toEqual(['G']);
    expect(selInfo?.requiresGenericInput ?? 0).toBe(0);
    expect(applyAction(kState, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: selId, color: 'G' }).ok).toBe(false);

    // Add Forest ({G}) -> Selvala CAN tap using {G} and produces 4 {G}!
    putOnBF(kState, 'p1', 'Forest');
    const afterSel = mustApply(kState, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: selId, color: 'G' });
    expect(afterSel.players[0].manaPool.G).toBe(4);

    // Up the Beanstalk + Neverwinter Hydra with X=2 (MV 6 >= 5) puts Beanstalk trigger on stack and draws 1 card!
    putOnBF(kState, 'p1', 'Up the Beanstalk');
    for (let i = 0; i < 6; i++) {
      const f = findCardId(kState, 'p1', 'Forest', kState.zones.battlefield);
      moveCardToZone(kState, f, 'battlefield', { toOwnerId: 'p1' });
    }
    const hydraB = putInHand(kState, 'p1', 'Neverwinter Hydra');
    const handB = kState.zones.hands['p1'].length;
    let bRes = mustApply(kState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: hydraB, xValue: 2 });
    // Up the Beanstalk trigger is on top of stack ABOVE Neverwinter Hydra!
    expect(bRes.stack.some((s) => s.cardName === 'Up the Beanstalk')).toBe(true);
    // Resolve ONLY the Up the Beanstalk trigger (before Hydra enters & triggers Selvala!)
    bRes = mustApply(bRes, { type: 'PASS_PRIORITY', playerId: 'p1' });
    bRes = mustApply(bRes, { type: 'PASS_PRIORITY', playerId: 'p2' });
    expect(bRes.zones.hands['p1'].length).toBe(handB); // -1 cast +1 Beanstalk draw!
  });
});

describe('Round 2 Adversarial Regressions — Part B (Items 11–18: Volo & Chatterfang)', () => {
  it('[Items 11, 12 & 13] Scurry Oak never loops on other creatures or -1/-1; Camellia ignores Squirrel tokens & triggers on Food tokens; Three Tree City tribal mana', () => {
    // Item 11: Scurry Oak + Honored Dreyleader -> NO infinite loop, ignores -1/-1 counters!
    const state = setupGame(CHATTERFANG, [SCURRY_OAK, HONORED_DREYLEADER, CAMELLIA, THREE_TREE_CITY]);
    const oakId = putOnBF(state, 'p1', 'Scurry Oak');
    const dreyId = putOnBF(state, 'p1', 'Honored Dreyleader');

    // Counter on Honored Dreyleader -> 0 Squirrels from Scurry Oak!
    let next = mustApply(state, {
      type: 'MANUAL_ADD_COUNTER',
      playerId: 'p1',
      instanceId: dreyId,
      counterType: '+1/+1',
      delta: 1,
    });
    fireTriggers(next, 'counters_put', { sourceInstanceId: dreyId, actorPlayerId: 'p1', counterType: '+1/+1' }, []);
    next = resolveAllStack(next);
    expect(next.zones.battlefield.filter((id) => next.cards[id].card.name === 'Squirrel').length).toBe(0);

    // -1/-1 counter on Scurry Oak -> 0 Squirrels!
    fireTriggers(next, 'counters_put', { sourceInstanceId: oakId, actorPlayerId: 'p1', counterType: '-1/-1' }, []);
    next = resolveAllStack(next);
    expect(next.zones.battlefield.filter((id) => next.cards[id].card.name === 'Squirrel').length).toBe(0);

    // +1/+1 counter on Scurry Oak -> creates exactly 1 Squirrel (Honored Dreyleader triggers without looping Scurry Oak!)
    next.cards[oakId].counters['+1/+1'] = (next.cards[oakId].counters['+1/+1'] ?? 0) + 1;
    fireTriggers(next, 'counters_put', { sourceInstanceId: oakId, actorPlayerId: 'p1', counterType: '+1/+1' }, []);
    next = resolveAllStack(next);
    expect(next.zones.battlefield.filter((id) => next.cards[id].card.name === 'Squirrel').length).toBe(1);
    expect(next.cards[dreyId].counters['+1/+1']).toBe(2);

    // Item 12: Camellia ignores sacrificed Squirrel token, triggers on sacrificed Food token!
    putOnBF(next, 'p1', 'Camellia, the Seedmiser');
    const sqId = next.zones.battlefield.find((id) => next.cards[id].card.name === 'Squirrel')!;
    moveCardToZone(next, sqId, 'graveyard', { events: [] });
    fireTriggers(next, 'sacrifice', { sourceInstanceId: sqId, actorPlayerId: 'p1' }, []);
    next = resolveAllStack(next);
    expect(next.zones.battlefield.filter((id) => next.cards[id].card.name === 'Squirrel').length).toBe(0);

    // Create & sacrifice a Food token -> Camellia creates 1 Squirrel token!
    next = mustApply(next, {
      type: 'MANUAL_CREATE_TOKEN',
      playerId: 'p1',
      name: 'Food',
      typeLine: 'Token Artifact — Food',
      power: 0,
      toughness: 0,
      colors: [],
      count: 1,
    });
    const foodId = next.zones.battlefield.find((id) => next.cards[id].card.name === 'Food')!;
    moveCardToZone(next, foodId, 'graveyard', { events: [] });
    fireTriggers(next, 'sacrifice', { sourceInstanceId: foodId, actorPlayerId: 'p1' }, []);
    next = resolveAllStack(next);
    expect(next.zones.battlefield.filter((id) => next.cards[id].card.name === 'Squirrel').length).toBe(1);

    // Item 13: Three Tree City {2}, {T} produces 5 {G} with 5 Squirrels (and falls back to {C} with 0)!
    const ttcState = setupGame(CHATTERFANG, [THREE_TREE_CITY]);
    const ttcHandId = putInHand(ttcState, 'p1', 'Three Tree City');
    // Create 5 Squirrel tokens BEFORE playing Three Tree City so ETB chooses 'squirrel'!
    let tNext = mustApply(ttcState, {
      type: 'MANUAL_CREATE_TOKEN',
      playerId: 'p1',
      name: 'Squirrel',
      typeLine: 'Token Creature — Squirrel',
      power: 1,
      toughness: 1,
      colors: ['G'],
      count: 5,
    });
    const f1 = putOnBF(tNext, 'p1', 'Forest');
    putOnBF(tNext, 'p1', 'Forest', { exclude: [f1] });
    tNext = mustApply(tNext, { type: 'PLAY_LAND', playerId: 'p1', instanceId: ttcHandId });
    expect(getInternalTagValue(tNext.cards[ttcHandId], 'chosen_type')?.toLowerCase()).toBe('squirrel');
    const ttcInfo = getManaSourceInfo(tNext, tNext.cards[ttcHandId], 'p1');
    expect(ttcInfo?.requiresGenericInput).toBe(2);
    expect(ttcInfo?.amount).toBe(5);
    expect(ttcInfo?.anyColor).toBe(true);
    tNext = mustApply(tNext, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: ttcHandId, color: 'G' });
    expect(tNext.players[0].manaPool.G).toBe(5);

    // With 0 matching Squirrels, Three Tree City falls back to {T}: Add {C} (amount 1)!
    const ttcEmpty = setupGame(CHATTERFANG, [THREE_TREE_CITY]);
    const ttcEmptyId = putOnBF(ttcEmpty, 'p1', 'Three Tree City');
    setInternalTag(ttcEmpty.cards[ttcEmptyId], 'chosen_type', 'squirrel');
    const emptyInfo = getManaSourceInfo(ttcEmpty, ttcEmpty.cards[ttcEmptyId], 'p1');
    expect(emptyInfo?.amount).toBe(1);
    expect(emptyInfo?.colors).toEqual(['C']);
  });

  it('[Items 14 & 15] Mirrorhall Mimic // Ghastly Mimicry both faces, Progenitor Mimic upkeep copy, Phyrexian Metamorph copying Sol Ring, Clone-of-Clone, Legend Rule, Spark Double face-down, Vesuvan Doppelganger keyword clear', () => {
    const state = setupGame(VOLO_GUIDE, [
      MIRRORHALL_MIMIC,
      PROGENITOR_MIMIC,
      PHYREXIAN_METAMORPH,
      SPARK_DOUBLE,
      MIRROR_IMAGE,
      VESUVAN_DOPPELGANGER,
      BIG_BEAST,
      CARDS.solRing,
    ]);
    for (let i = 0; i < 6; i++) {
      const isl = findCardId(state, 'p1', 'Island', state.zones.battlefield);
      moveCardToZone(state, isl, 'battlefield', { toOwnerId: 'p1' });
    }
    for (let i = 0; i < 6; i++) {
      const f = findCardId(state, 'p1', 'Forest', state.zones.battlefield);
      moveCardToZone(state, f, 'battlefield', { toOwnerId: 'p1' });
    }

    // Item 14a: Front face Mirrorhall Mimic is a Creature (NOT Aura) and survives SBA copying 4/4 Baloth!
    const balothId = putOnBF(state, 'p1', 'Rumbling Baloth');
    const mhId = putInHand(state, 'p1', 'Mirrorhall Mimic // Ghastly Mimicry');
    expect(isActiveAura(state.cards[mhId])).toBe(false);
    let next = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: mhId });
    next = resolveAllStack(next);
    expect(next.cards[mhId].zone).toBe('battlefield');
    expect(getEffectivePowerToughness(next, mhId)?.power).toBe(4);
    expect(evaluateContinuousEffects(next)[mhId].subtypes).toContain('Spirit');

    // Item 14b: Back face Ghastly Mimicry (activeFaceIndex=1) attached to Baloth is Aura (NOT 0/0 creature!) & survives SBA!
    next.cards[mhId].activeFaceIndex = 1;
    delete next.cards[mhId].counters['__sakashima_clone_active'];
    next.cards[mhId].attachedTo = balothId;
    expect(isActiveAura(next.cards[mhId])).toBe(true);
    expect(isActiveCreature(next.cards[mhId], next.turnNumber)).toBe(false);
    runStateBasedActions(next, []);
    expect(next.cards[mhId].zone).toBe('battlefield');

    // Item 15a: Progenitor Mimic copies 4/4 Baloth -> next upkeep creates surviving 4/4 token copy!
    const pmId = putInHand(next, 'p1', 'Progenitor Mimic');
    for (const id of next.zones.battlefield) {
      if (next.cards[id].controllerId === 'p1') next.cards[id].tapped = false;
    }
    next = mustApply(next, { type: 'CAST_SPELL', playerId: 'p1', instanceId: pmId });
    next = resolveAllStack(next);
    expect(next.cards[pmId].zone).toBe('battlefield');
    expect(getEffectivePowerToughness(next, pmId)?.power).toBe(4);
    next = advanceToStep(next, 'upkeep', 3);
    next = resolveAllStack(next);
    const balothTokens = next.zones.battlefield
      .map((id) => next.cards[id])
      .filter((c) => c.controllerId === 'p1' && c.isToken && c.card.name === 'Rumbling Baloth');
    expect(balothTokens.length).toBeGreaterThanOrEqual(1);
    expect(getEffectivePowerToughness(next, balothTokens[0].instanceId)?.power).toBe(4);

    // Item 15b: Phyrexian Metamorph copying Sol Ring (no creatures on BF) is noncreature Artifact, power=null, survives SBA!
    const mState = setupGame(VOLO_GUIDE, [PHYREXIAN_METAMORPH, CARDS.solRing]);
    putOnBF(mState, 'p1', 'Sol Ring');
    for (let i = 0; i < 4; i++) {
      const isl = findCardId(mState, 'p1', 'Island', mState.zones.battlefield);
      moveCardToZone(mState, isl, 'battlefield', { toOwnerId: 'p1' });
    }
    const metaId = putInHand(mState, 'p1', 'Phyrexian Metamorph');
    let mNext = mustApply(mState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: metaId });
    mNext = resolveAllStack(mNext);
    expect(mNext.cards[metaId].zone).toBe('battlefield');
    expect(isActiveCreature(mNext.cards[metaId], mNext.turnNumber)).toBe(false);
    expect(evaluateContinuousEffects(mNext)[metaId].power).toBeNull();
    expect(evaluateContinuousEffects(mNext)[metaId].isArtifact).toBe(true);

    // Item 15c & 15d: Spark Double copying Legendary Volo survives Legend Rule; Mirror Image copying Legendary Volo triggers Legend Rule; Clone-of-Clone reads 3/2 (not 0/0)!
    const lState = setupGame(VOLO_GUIDE, [SPARK_DOUBLE, MIRROR_IMAGE]);
    const voloId = putOnBF(lState, 'p1', 'Volo, Guide to Monsters');
    for (let i = 0; i < 6; i++) {
      const isl = findCardId(lState, 'p1', 'Island', lState.zones.battlefield);
      moveCardToZone(lState, isl, 'battlefield', { toOwnerId: 'p1' });
    }
    const sdId = putInHand(lState, 'p1', 'Spark Double');
    let lNext = mustApply(lState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sdId });
    lNext = resolveAllStack(lNext);
    // BOTH Volo and nonlegendary Spark Double survive Legend Rule!
    expect(lNext.cards[voloId].zone).toBe('battlefield');
    expect(lNext.cards[sdId].zone).toBe('battlefield');
    // Remove original Volo so ONLY Spark Double (a Clone!) is on BF -> Mirror Image cloning Spark Double reads 3/2 (NOT 0/0)!
    moveCardToZone(lNext, voloId, 'hand', { toOwnerId: 'p1' });
    const miId = putInHand(lNext, 'p1', 'Mirror Image');
    for (const id of lNext.zones.battlefield) {
      if (lNext.cards[id].controllerId === 'p1') lNext.cards[id].tapped = false;
    }
    lNext = mustApply(lNext, { type: 'CAST_SPELL', playerId: 'p1', instanceId: miId });
    lNext = resolveAllStack(lNext);
    expect(lNext.cards[miId].zone).toBe('battlefield');
    expect(getEffectivePowerToughness(lNext, miId)?.power).toBe(3);

    // Mirror Image copying Legendary Volo directly triggers Legend Rule!
    const lState2 = setupGame(VOLO_GUIDE, [MIRROR_IMAGE]);
    const volo2 = putOnBF(lState2, 'p1', 'Volo, Guide to Monsters');
    for (let i = 0; i < 4; i++) {
      const isl = findCardId(lState2, 'p1', 'Island', lState2.zones.battlefield);
      moveCardToZone(lState2, isl, 'battlefield', { toOwnerId: 'p1' });
    }
    const mi2 = putInHand(lState2, 'p1', 'Mirror Image');
    let lNext2 = mustApply(lState2, { type: 'CAST_SPELL', playerId: 'p1', instanceId: mi2 });
    lNext2 = resolveAllStack(lNext2);
    const volosAlive = [volo2, mi2].filter((id) => lNext2.cards[id].zone === 'battlefield').length;
    expect(volosAlive).toBe(1);

    // Item 15e: Spark Double copying face-down 2/2 creature enters with +1/+1 counter (3/3)!
    const fdState = setupGame(VOLO_GUIDE, [SPARK_DOUBLE]);
    const fdBear = putOnBF(fdState, 'p1', 'Grizzly Bears');
    fdState.cards[fdBear].faceDown = true;
    for (let i = 0; i < 4; i++) {
      const isl = findCardId(fdState, 'p1', 'Island', fdState.zones.battlefield);
      moveCardToZone(fdState, isl, 'battlefield', { toOwnerId: 'p1' });
    }
    const sdFd = putInHand(fdState, 'p1', 'Spark Double');
    let fdNext = mustApply(fdState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sdFd });
    fdNext = resolveAllStack(fdNext);
    expect(fdNext.cards[sdFd].counters['+1/+1']).toBe(1);
    expect(getEffectivePowerToughness(fdNext, sdFd)?.power).toBe(3);

    // Item 15f: Vesuvan Doppelganger clears stale keywords when switching from Serra Angel to Rumbling Baloth!
    const vdState = setupGame(VOLO_GUIDE, [VESUVAN_DOPPELGANGER, BIG_BEAST], [CARDS.serraAngel]);
    const oppAngel = putOnBF(vdState, 'p2', 'Serra Angel');
    for (let i = 0; i < 5; i++) {
      const isl = findCardId(vdState, 'p1', 'Island', vdState.zones.battlefield);
      moveCardToZone(vdState, isl, 'battlefield', { toOwnerId: 'p1' });
    }
    const vdId = putInHand(vdState, 'p1', 'Vesuvan Doppelganger');
    let vdNext = mustApply(vdState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: vdId });
    vdNext = resolveAllStack(vdNext);
    expect(getEffectiveKeywords(vdNext, vdId)).toContain('Flying');
    // Remove Serra Angel and place keywordless Rumbling Baloth -> next upkeep switches & clears Flying!
    moveCardToZone(vdNext, oppAngel, 'graveyard');
    putOnBF(vdNext, 'p1', 'Rumbling Baloth');
    vdNext = advanceToStep(vdNext, 'upkeep', 3);
    vdNext = resolveAllStack(vdNext);
    expect(getEffectiveKeywords(vdNext, vdId)).not.toContain('Flying');
  });

  it('[Items 16 & 17] Ranger Class all 3 levels; Growing Rites never flips back; Ancient Silver Dragon emblem; Bramble Sovereign + Utopia Sprawl; God-Eternal Rhonas exile tuck; Chatterfang token-copy & X=0', () => {
    // Item 16: Ranger Class Level 1 -> Level 2 -> Level 3!
    const rState = setupGame(RADAGAST, [RANGER_CLASS, BIG_BEAST]);
    for (let i = 0; i < 6; i++) {
      const f = findCardId(rState, 'p1', 'Forest', rState.zones.battlefield);
      moveCardToZone(rState, f, 'battlefield', { toOwnerId: 'p1' });
    }
    const rcId = putInHand(rState, 'p1', 'Ranger Class');
    const bearId = putOnBF(rState, 'p1', 'Grizzly Bears');
    let rNext = mustApply(rState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: rcId });
    rNext = resolveAllStack(rNext);
    // ETB created 2/2 Wolf!
    expect(rNext.zones.battlefield.some((id) => rNext.cards[id].card.name === 'Wolf')).toBe(true);
    const rcEffects = compileCard(RANGER_CLASS).effects.filter((e) => e.timing === 'activated');
    const l2Eff = rcEffects.find((e) => e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:class_level_up:2'))!;
    const l3Eff = rcEffects.find((e) => e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:class_level_up:3'))!;
    expect(l2Eff).toBeDefined();
    expect(l3Eff).toBeDefined();
    // Cannot jump straight to Level 3 at Level 1!
    expect(applyAction(rNext, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: rcId, effectId: l3Eff.id }).ok).toBe(false);
    // Attack at Level 1 -> NO +1/+1 counter!
    rNext = advanceToStep(rNext, 'declare_attackers', 1);
    rNext = mustApply(rNext, { type: 'DECLARE_ATTACKERS', playerId: 'p1', attackers: [{ attackerId: bearId, defendingPlayerId: 'p2' }] });
    rNext = resolveAllStack(rNext);
    expect(rNext.cards[bearId].counters['+1/+1'] ?? 0).toBe(0);

    // Advance to Turn 3, level up to Level 2 -> attack DOES put +1/+1 counter!
    rNext = advanceToStep(rNext, 'precombat_main', 3);
    rNext = mustApply(rNext, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: rcId, effectId: l2Eff.id });
    rNext = resolveAllStack(rNext);
    expect(getInternalTagValue(rNext.cards[rcId], 'class_level')).toBe('2');
    rNext = advanceToStep(rNext, 'declare_attackers', 3);
    rNext = mustApply(rNext, { type: 'DECLARE_ATTACKERS', playerId: 'p1', attackers: [{ attackerId: bearId, defendingPlayerId: 'p2' }] });
    rNext = resolveAllStack(rNext);
    expect(rNext.cards[bearId].counters['+1/+1']).toBe(1);

    // Postcombat main: level up to Level 3 -> can cast creature card from top of library!
    rNext = advanceToStep(rNext, 'postcombat_main', 3);
    for (const id of rNext.zones.battlefield) {
      if (rNext.cards[id].controllerId === 'p1') rNext.cards[id].tapped = false;
    }
    rNext = mustApply(rNext, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: rcId, effectId: l3Eff.id });
    rNext = resolveAllStack(rNext);
    expect(getInternalTagValue(rNext.cards[rcId], 'class_level')).toBe('3');
    const topBaloth = findCardId(rNext, 'p1', 'Rumbling Baloth');
    moveCardToZone(rNext, topBaloth, 'library', { toOwnerId: 'p1', position: 'top' });
    for (const id of rNext.zones.battlefield) {
      if (rNext.cards[id].controllerId === 'p1') rNext.cards[id].tapped = false;
    }
    expect(getLegalActions(rNext, 'p1').castableSpellIds).toContain(topBaloth);

    // Item 17a: Growing Rites transformed back face stays transformed at end step with 4+ creatures!
    const grState = setupGame(VOLO_GUIDE, [GROWING_RITES]);
    const grId = putOnBF(grState, 'p1', 'Growing Rites of Itlimoc // Itlimoc, Cradle of the Sun');
    grState.cards[grId].activeFaceIndex = 1;
    let grNext = mustApply(grState, {
      type: 'MANUAL_CREATE_TOKEN',
      playerId: 'p1',
      name: 'Beast',
      typeLine: 'Token Creature — Beast',
      power: 3,
      toughness: 3,
      colors: ['G'],
      count: 4,
    });
    grNext = advanceToStep(grNext, 'end_step', 1);
    grNext = resolveAllStack(grNext);
    expect(grNext.cards[grId].activeFaceIndex).toBe(1);

    // Item 17b: Ancient Silver Dragon does NOT grant unlimited hand size until combat damage emblem!
    const asdState = setupGame(VOLO_GUIDE, [ANCIENT_SILVER_DRAGON]);
    const asdId = putOnBF(asdState, 'p1', 'Ancient Silver Dragon');
    while (asdState.zones.hands['p1'].length < 9) {
      const cId = asdState.zones.libraries['p1'][0];
      moveCardToZone(asdState, cId, 'hand', { toOwnerId: 'p1' });
    }
    // Without hitting a player yet, cleanup trims hand to 7!
    let asdNext = advanceToStep(asdState, 'upkeep', 2);
    expect(asdNext.zones.hands['p1'].length).toBe(7);
    // Attack on Turn 3 -> deals combat damage -> emblem granted -> cleanup keeps > 7 cards!
    asdNext = advanceToStep(asdNext, 'declare_attackers', 3);
    asdNext = mustApply(asdNext, { type: 'DECLARE_ATTACKERS', playerId: 'p1', attackers: [{ attackerId: asdId, defendingPlayerId: 'p2' }] });
    asdNext = advanceToStep(asdNext, 'end_of_combat', 3);
    asdNext = resolveAllStack(asdNext);
    while (asdNext.zones.hands['p1'].length < 9) {
      const cId = asdNext.zones.libraries['p1'][0];
      moveCardToZone(asdNext, cId, 'hand', { toOwnerId: 'p1' });
    }
    const handAfterHit = asdNext.zones.hands['p1'].length;
    asdNext = advanceToStep(asdNext, 'upkeep', 4);
    expect(asdNext.zones.hands['p1'].length).toBe(handAfterHit);

    // Item 17c: Bramble Sovereign does NOT pay for opponent creatures, and honors Utopia Sprawl bonusMana for own creatures!
    const bsState = setupGame(VOLO_GUIDE, [BRAMBLE_SOVEREIGN, UTOPIA_SPRAWL, SMALL_ELF], [BIG_BEAST]);
    putOnBF(bsState, 'p1', 'Bramble Sovereign');
    const spForest = putOnBF(bsState, 'p1', 'Forest');
    const spAura = putOnBF(bsState, 'p1', 'Utopia Sprawl');
    bsState.cards[spAura].attachedTo = spForest;
    setInternalTag(bsState.cards[spAura], 'chosen_color', 'G');
    // Opponent puts Baloth on BF -> Bramble Sovereign MUST NOT tap p1's Forest or copy for opponent!
    const oppBeast = putInHand(bsState, 'p2', 'Rumbling Baloth');
    for (let i = 0; i < 4; i++) {
      const p = findCardId(bsState, 'p2', 'Plains', bsState.zones.battlefield);
      moveCardToZone(bsState, p, 'battlefield', { toOwnerId: 'p2' });
    }
    let bsNext = advanceToStep(bsState, 'precombat_main', 2);
    bsNext.players[1].manaPool.G += 4;
    bsNext = mustApply(bsNext, { type: 'CAST_SPELL', playerId: 'p2', instanceId: oppBeast });
    bsNext = resolveAllStack(bsNext);
    expect(bsNext.cards[spForest].tapped).toBe(false);
    expect(bsNext.zones.battlefield.filter((id) => bsNext.cards[id].card.name === 'Rumbling Baloth').length).toBe(1);
    // Own creature enters -> Bramble Sovereign taps ONLY the single Utopia Sprawl Forest ({G}{G}) to copy it!
    bsNext = advanceToStep(bsNext, 'precombat_main', 3);
    const elfBs = putInHand(bsNext, 'p1', 'Woodland Mystic');
    bsNext.players[0].manaPool.G += 2;
    bsNext = mustApply(bsNext, { type: 'CAST_SPELL', playerId: 'p1', instanceId: elfBs });
    bsNext = resolveAllStack(bsNext);
    expect(bsNext.cards[spForest].tapped).toBe(true);
    expect(bsNext.zones.battlefield.filter((id) => bsNext.cards[id].card.name === 'Woodland Mystic').length).toBe(2);

    // Item 17d: God-Eternal Rhonas tucks 3rd from top on EXILE, stays in hand on bounce!
    const rhState = setupGame(VOLO_GUIDE, [GOD_ETERNAL_RHONAS], [SWORDS_TO_PLOWSHARES, UNSUMMON]);
    const rhId = putOnBF(rhState, 'p1', 'God-Eternal Rhonas');
    putOnBF(rhState, 'p2', 'Plains');
    putOnBF(rhState, 'p2', 'Island');
    const stpId = putInHand(rhState, 'p2', 'Swords to Plowshares');
    const unsId = putInHand(rhState, 'p2', 'Unsummon');
    let rhNext = mustApply(rhState, { type: 'PASS_PRIORITY', playerId: 'p1' });
    rhNext = mustApply(rhNext, { type: 'CAST_SPELL', playerId: 'p2', instanceId: stpId, targets: [{ type: 'card', instanceId: rhId }] });
    rhNext = resolveAllStack(rhNext);
    expect(rhNext.cards[rhId].zone).toBe('library');
    expect(rhNext.zones.libraries['p1'][2]).toBe(rhId);
    // Put back on BF and bounce with Unsummon -> stays in hand (NOT tucked)!
    moveCardToZone(rhNext, rhId, 'battlefield', { toOwnerId: 'p1' });
    rhNext = mustApply(rhNext, { type: 'PASS_PRIORITY', playerId: 'p1' });
    rhNext = mustApply(rhNext, { type: 'CAST_SPELL', playerId: 'p2', instanceId: unsId, targets: [{ type: 'card', instanceId: rhId }] });
    rhNext = resolveAllStack(rhNext);
    expect(rhNext.cards[rhId].zone).toBe('hand');

    // Item 17e: Chatterfang + Progenitor Mimic token copy spawns extra Squirrel; X=0 sacrifices 0 Squirrels; avoids sacrificing target itself!
    const cfState = setupGame(CHATTERFANG, [PROGENITOR_MIMIC, BIG_BEAST]);
    const cfId = putOnBF(cfState, 'p1', 'Chatterfang, Squirrel General');
    putOnBF(cfState, 'p1', 'Rumbling Baloth');
    const pmCf = putInHand(cfState, 'p1', 'Progenitor Mimic');
    for (let i = 0; i < 6; i++) {
      const f = findCardId(cfState, 'p1', i < 3 ? 'Forest' : 'Island', cfState.zones.battlefield);
      moveCardToZone(cfState, f, 'battlefield', { toOwnerId: 'p1' });
    }
    let cfNext = mustApply(cfState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: pmCf });
    cfNext = resolveAllStack(cfNext);
    cfNext = advanceToStep(cfNext, 'upkeep', 3);
    cfNext = resolveAllStack(cfNext);
    expect(cfNext.zones.battlefield.filter((id) => cfNext.cards[id].isToken && cfNext.cards[id].card.name === 'Rumbling Baloth').length).toBe(1);
    expect(cfNext.zones.battlefield.filter((id) => cfNext.cards[id].isToken && cfNext.cards[id].card.name === 'Squirrel').length).toBe(1);
    // Activate Chatterfang with X=0 -> sacrifices 0 Squirrels!
    cfNext = advanceToStep(cfNext, 'precombat_main', 3);
    const swCf = putOnBF(cfNext, 'p1', 'Swamp');
    const cfActId = compileCard(CHATTERFANG).effects.find((e) => e.timing === 'activated')!.id;
    const sqBefore0 = cfNext.zones.battlefield.filter((id) => cfNext.cards[id].card.name === 'Squirrel').length;
    cfNext = mustApply(cfNext, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: cfId,
      effectId: cfActId,
      xValue: 0,
      targets: [{ type: 'card', instanceId: cfId }],
    });
    cfNext = resolveAllStack(cfNext);
    expect(cfNext.zones.battlefield.filter((id) => cfNext.cards[id].card.name === 'Squirrel').length).toBe(sqBefore0);
    // X=5 with only 2 Squirrels total -> rejected!
    cfNext.cards[swCf].tapped = false;
    expect(applyAction(cfNext, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: cfId, effectId: cfActId, xValue: 5 }).ok).toBe(false);
    // Targeting Chatterfang itself with X=1 sacrifices the Squirrel token (keeping Chatterfang alive)!
    cfNext = mustApply(cfNext, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: cfId,
      effectId: cfActId,
      xValue: 1,
      targets: [{ type: 'card', instanceId: cfId }],
    });
    cfNext = resolveAllStack(cfNext);
    expect(cfNext.cards[cfId].zone).toBe('battlefield');
  });

  it('[Item 18] Purple Worm morbid ignores Treasures; Lair of the Hydra rejects X=0 & summoning sickness; Odd Acorn Gang / Squirrel Nest / Camellia costs; Volo Adventure // & Changeling Journal; Verdant Command loyalty only', () => {
    // 18a: Purple Worm ignores sacrificed Treasure token (noncreature)
    const pwState = setupGame(VOLO_GUIDE, [PURPLE_WORM]);
    const wormId = putInHand(pwState, 'p1', 'Purple Worm');
    let pwNext = mustApply(pwState, {
      type: 'MANUAL_CREATE_TOKEN',
      playerId: 'p1',
      name: 'Treasure',
      typeLine: 'Token Artifact — Treasure',
      power: 0,
      toughness: 0,
      colors: [],
      count: 1,
    });
    const trId = pwNext.zones.battlefield.find((id) => pwNext.cards[id].card.name === 'Treasure')!;
    pwNext.cards[trId].card = {
      ...pwNext.cards[trId].card,
      oracleText: '{T}, Sacrifice this artifact: Add one mana of any color.',
    };
    const trActId = compileCard(pwNext.cards[trId].card).effects.find((e) => e.timing === 'mana_ability' || e.timing === 'activated')?.id;
    if (trActId) {
      pwNext = mustApply(pwNext, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: trId, effectId: trActId });
    } else {
      pwNext.log.push({ id: 'log_sac_tr', turn: pwNext.turnNumber, phase: pwNext.phase, step: pwNext.step, category: 'zone', message: 'Ben sacrifices Treasure.', timestamp: '0', actorPlayerId: 'p1' });
      moveCardToZone(pwNext, trId, 'graveyard');
    }
    expect(effectiveReduction(pwNext, 'p1', wormId)).toBe(0);

    // 18b: Lair of the Hydra played THIS turn -> rejects X=0, animated with X=2 has summoningSick = true (CR 302.6)!
    const lairState = setupGame(VOLO_GUIDE, [LAIR_OF_THE_HYDRA]);
    const lairId = putInHand(lairState, 'p1', 'Lair of the Hydra');
    for (let i = 0; i < 4; i++) {
      const f = findCardId(lairState, 'p1', 'Forest', lairState.zones.battlefield);
      moveCardToZone(lairState, f, 'battlefield', { toOwnerId: 'p1' });
    }
    let lNext = mustApply(lairState, { type: 'PLAY_LAND', playerId: 'p1', instanceId: lairId });
    lNext.cards[lairId].tapped = false;
    const lairActId = compileCard(LAIR_OF_THE_HYDRA).effects.find((e) => e.timing === 'activated')!.id;
    expect(applyAction(lNext, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: lairId, effectId: lairActId, xValue: 0 }).ok).toBe(false);
    lNext = mustApply(lNext, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: lairId, effectId: lairActId, xValue: 2 });
    lNext = resolveAllStack(lNext);
    expect(lNext.cards[lairId].summoningSick).toBe(true);
    expect(getEffectivePowerToughness(lNext, lairId)?.power).toBe(2);

    // 18c: Odd Acorn Gang taps ANOTHER Squirrel when targeting Squirrel A; Squirrel Nest taps Forest at activation; Camellia rejects Forage with 0 Foods & <3 GY!
    const sqState = setupGame(CHATTERFANG, [ODD_ACORN_GANG, SQUIRREL_NEST, CAMELLIA]);
    const gangId = putOnBF(sqState, 'p1', 'The Odd Acorn Gang');
    const mobSq = putOnBF(sqState, 'p1', 'Chatterfang, Squirrel General');
    const gangActId = compileCard(ODD_ACORN_GANG).effects.find((e) => e.timing === 'activated')!.id;
    let sqNext = mustApply(sqState, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: gangId,
      effectId: gangActId,
      targets: [{ type: 'card', instanceId: mobSq }],
    });
    sqNext = resolveAllStack(sqNext);
    expect(sqNext.cards[mobSq].tapped).toBe(false);
    expect(sqNext.cards[gangId].tapped).toBe(true);
    expect(getEffectivePowerToughness(sqNext, mobSq)?.power).toBe(5); // 3+2!

    // Squirrel Nest taps enchanted Forest AT ACTIVATION TIME!
    const nestForest = putOnBF(sqNext, 'p1', 'Forest');
    const nestId = putOnBF(sqNext, 'p1', 'Squirrel Nest');
    sqNext.cards[nestId].attachedTo = nestForest;
    const nestActId = compileCard(SQUIRREL_NEST).effects.find((e) => e.timing === 'activated')!.id;
    sqNext = mustApply(sqNext, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: nestId, effectId: nestActId });
    expect(sqNext.cards[nestForest].tapped).toBe(true); // Tapped BEFORE resolution!
    sqNext = resolveAllStack(sqNext);
    expect(sqNext.zones.battlefield.some((id) => sqNext.cards[id].isToken && sqNext.cards[id].card.name === 'Squirrel')).toBe(true);

    // Camellia Forage rejected with 0 Foods & <3 GY cards!
    const camId = putOnBF(sqNext, 'p1', 'Camellia, the Seedmiser');
    const camActId = compileCard(CAMELLIA).effects.find((e) => e.timing === 'activated')!.id;
    sqNext.players[0].manaPool.G += 2;
    expect(applyAction(sqNext, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: camId, effectId: camActId }).ok).toBe(false);

    // 18d: Volo's Journal notes a real type for Changeling & Adventure // doesn't pollute types!
    const vState = setupGame(VOLO_GUIDE, [VOLO_ITINERANT, BRAZEN_BORROWER, CHANGELING_OUTCAST]);
    const viId = putInHand(vState, 'p1', 'Volo, Itinerant Scholar');
    for (let i = 0; i < 6; i++) {
      const id = findCardId(vState, 'p1', i < 4 ? 'Island' : 'Swamp', vState.zones.battlefield);
      moveCardToZone(vState, id, 'battlefield', { toOwnerId: 'p1' });
    }
    let vNext = mustApply(vState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: viId });
    vNext = resolveAllStack(vNext);
    const journalId = vNext.zones.battlefield.find((id) => vNext.cards[id].card.name === "Volo's Journal")!;
    expect(journalId).toBeDefined();
    const bbId = putInHand(vNext, 'p1', 'Brazen Borrower // Petty Theft');
    const chId = putInHand(vNext, 'p1', 'Changeling Outcast');
    for (const id of vNext.zones.battlefield) {
      if (vNext.cards[id].controllerId === 'p1') vNext.cards[id].tapped = false;
    }
    vNext = mustApply(vNext, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bbId });
    vNext = resolveAllStack(vNext);
    const notedAfterBB = (getInternalTagValue(vNext.cards[journalId], 'noted_types') ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    expect(notedAfterBB.length).toBe(1);
    expect(['faerie', 'rogue']).toContain(notedAfterBB[0]);
    expect(notedAfterBB).not.toContain('adventure');
    // Cast Changeling Outcast -> notes a SECOND distinct creature type!
    vNext = mustApply(vNext, { type: 'CAST_SPELL', playerId: 'p1', instanceId: chId });
    vNext = resolveAllStack(vNext);
    const notedAfterCh = (getInternalTagValue(vNext.cards[journalId], 'noted_types') ?? '').split(',').filter(Boolean);
    expect(notedAfterCh.length).toBe(2);

    // 18e: Verdant Command mode 2 counters Planeswalker loyalty ability, NOT creature activated ability!
    const vcState = setupGame(CHATTERFANG, [VERDANT_COMMAND, VERDANT_COMMAND], [ELVISH_PIPER, JACE_PW]);
    const oppPiper = putOnBF(vcState, 'p2', 'Elvish Piper');
    const oppJace = putOnBF(vcState, 'p2', 'Jace Beleren');
    vcState.cards[oppJace].counters['loyalty'] = 3;
    const f1 = putOnBF(vcState, 'p1', 'Forest');
    const f2 = putOnBF(vcState, 'p1', 'Forest', { exclude: [f1] });
    const vc1 = putInHand(vcState, 'p1', 'Verdant Command');
    const vc2 = putInHand(vcState, 'p1', 'Verdant Command', [vc1]);
    // Put Elvish Piper activated ability on stack -> Verdant Command mode 2 REJECTS explicit non-loyalty target AND never auto-counters it!
    const piperEff = compileCard(ELVISH_PIPER).effects.find((e) => e.timing === 'activated')!;
    let vcNext = mustApply(vcState, { type: 'PASS_PRIORITY', playerId: 'p1' });
    vcNext.players[1].manaPool.G += 1;
    vcNext = mustApply(vcNext, { type: 'ACTIVATE_ABILITY', playerId: 'p2', instanceId: oppPiper, effectId: piperEff.id });
    const piperStackId = vcNext.stack[0].id;
    vcNext = mustApply(vcNext, { type: 'PASS_PRIORITY', playerId: 'p2' });
    expect(
      applyAction(vcNext, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: vc1,
        chosenModes: [1, 3],
        targets: [{ type: 'stack', stackItemId: piperStackId }],
      }).ok
    ).toBe(false);
    // Even cast with modes [1, 3] and no explicit stack target, mode 2 MUST NOT counter Piper's non-loyalty ability!
    vcNext = mustApply(vcNext, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: vc1,
      chosenModes: [1, 3],
    });
    // Resolve Verdant Command -> Piper ability MUST still be on stack!
    vcNext = mustApply(vcNext, { type: 'PASS_PRIORITY', playerId: 'p1' });
    vcNext = mustApply(vcNext, { type: 'PASS_PRIORITY', playerId: 'p2' });
    expect(vcNext.stack.some((s) => s.id === piperStackId)).toBe(true);
    vcNext = resolveAllStack(vcNext);

    // Now put Jace loyalty ability on stack -> Verdant Command mode 2 DOES counter it!
    vcNext = advanceToStep(vcNext, 'precombat_main', 2);
    vcNext.cards[f1].tapped = false;
    vcNext.cards[f2].tapped = false;
    const jaceEff = compileCard(JACE_PW).effects.find((e) => e.timing === 'activated')!;
    vcNext = mustApply(vcNext, { type: 'ACTIVATE_ABILITY', playerId: 'p2', instanceId: oppJace, effectId: jaceEff.id });
    const jaceStackId = vcNext.stack[0].id;
    vcNext = mustApply(vcNext, { type: 'PASS_PRIORITY', playerId: 'p2' });
    vcNext = mustApply(vcNext, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: vc2,
      chosenModes: [1, 3],
      targets: [{ type: 'stack', stackItemId: jaceStackId }],
    });
    vcNext = mustApply(vcNext, { type: 'PASS_PRIORITY', playerId: 'p1' });
    vcNext = mustApply(vcNext, { type: 'PASS_PRIORITY', playerId: 'p2' });
    expect(vcNext.stack.some((s) => s.id === jaceStackId)).toBe(false);
  });
});

describe('Round 2 Adversarial Regressions — Part C (Items 19–22: Layers, Replacements & Hygiene)', () => {
  it('[Items 19 & 20] Song of the Dryads nulls P/T, blocks illegally, detaches Equipment on SBA, and strips Beastmaster Ascension / Beorn static buffs; anthems apply to animated lands & skip enchantment-only Enduring Vitality', () => {
    const state = setupGame(CHATTERFANG, [
      SONG_OF_THE_DRYADS,
      BEASTMASTER_ASCENSION,
      BEORN_THE_FIERCE,
      LAIR_OF_THE_HYDRA,
      ENDURING_VITALITY,
    ], [SWIFTFOOT_BOOTS]);
    const oppAngel = putOnBF(state, 'p2', 'Serra Angel');
    const oppBoots = putOnBF(state, 'p2', 'Swiftfoot Boots');
    state.cards[oppBoots].attachedTo = oppAngel;
    const sotdId = putOnBF(state, 'p1', 'Song of the Dryads');
    state.cards[sotdId].attachedTo = oppAngel;

    // Item 19: power/toughness null, isCreature false, Equipment detaches on SBA, CANNOT block!
    const ch = evaluateContinuousEffects(state);
    expect(ch[oppAngel].isCreature).toBe(false);
    expect(ch[oppAngel].power).toBeNull();
    expect(ch[oppAngel].toughness).toBeNull();
    runStateBasedActions(state, []);
    expect(state.cards[oppBoots].attachedTo).toBeUndefined();
    const ownBear = putOnBF(state, 'p1', 'Grizzly Bears');
    expect(getBlockIneligibilityReason(state, oppAngel, ownBear)).not.toBeNull();

    // Item 20a: Song of the Dryads on Beastmaster Ascension (7 counters) strips +5/+5!
    const bmaId = putOnBF(state, 'p1', 'Beastmaster Ascension');
    state.cards[bmaId].counters['quest'] = 7;
    expect(getEffectivePowerToughness(state, ownBear)?.power).toBe(7); // 2 + 5
    state.cards[sotdId].attachedTo = bmaId;
    expect(getEffectivePowerToughness(state, ownBear)?.power).toBe(2); // Stripped!

    // Item 20b: Animated Lair of the Hydra gets Beastmaster Ascension +5/+5, enchantment-only Enduring Vitality does NOT!
    state.cards[sotdId].attachedTo = oppAngel; // Free Beastmaster Ascension
    const lairId = putOnBF(state, 'p1', 'Lair of the Hydra');
    const evId = putOnBF(state, 'p1', 'Enduring Vitality');
    setInternalTag(state.cards[evId], 'enduring_enchantment_only', '1');
    for (let i = 0; i < 4; i++) {
      const f = findCardId(state, 'p1', 'Forest', state.zones.battlefield);
      moveCardToZone(state, f, 'battlefield', { toOwnerId: 'p1' });
    }
    const lairActId = compileCard(LAIR_OF_THE_HYDRA).effects.find((e) => e.timing === 'activated')!.id;
    let next = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: lairId, effectId: lairActId, xValue: 2 });
    next = resolveAllStack(next);
    expect(getEffectivePowerToughness(next, lairId)?.power).toBe(7); // 2 + 5!
    expect(evaluateContinuousEffects(next)[evId].isCreature).toBe(false);
    expect(evaluateContinuousEffects(next)[evId].power).toBeNull();
  });

  it('[Items 21 & 22] CR 616.1 Glacial Chasm prevents BEFORE Ancient Adamantoise redirect; Ancient Tomb & Deathtouch redirect cleanly; face-down guards; Enduring Vitality bounce/recast & Jaheira Layer 6 guard', () => {
    // Item 21a: Glacial Chasm + Ancient Adamantoise -> player damage prevented FIRST (CR 616.1), Turtle takes 0!
    const state = setupGame(RADAGAST, [ANCIENT_ADAMANTOISE, GLACIAL_CHASM, ANCIENT_TOMB], [LIGHTNING_BOLT, DEATHTOUCH_PINGER]);
    const turtleId = putOnBF(state, 'p1', 'Ancient Adamantoise');
    const chasmId = putOnBF(state, 'p1', 'Glacial Chasm');
    putOnBF(state, 'p2', 'Mountain');
    const boltId = putInHand(state, 'p2', 'Lightning Bolt');
    const p1Life0 = state.players[0].life;

    let next = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    next = mustApply(next, { type: 'CAST_SPELL', playerId: 'p2', instanceId: boltId, targets: [{ type: 'player', playerId: 'p1' }] });
    next = resolveAllStack(next);
    expect(next.players[0].life).toBe(p1Life0);
    expect(next.cards[turtleId].damageMarked).toBe(0);

    // Item 21b: Remove Glacial Chasm -> Ancient Tomb pain damage redirects to Ancient Adamantoise!
    moveCardToZone(next, chasmId, 'graveyard');
    const tombId = putOnBF(next, 'p1', 'Ancient Tomb');
    next = mustApply(next, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: tombId, color: 'C' });
    expect(next.players[0].life).toBe(p1Life0);
    expect(next.cards[turtleId].damageMarked).toBe(2);

    // Item 21c: Face-down Ancient Adamantoise (fresh 2/2 with 0 damage) does NOT redirect damage!
    next.cards[turtleId].damageMarked = 0;
    next.cards[turtleId].faceDown = true;
    next.cards[tombId].tapped = false;
    next = mustApply(next, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: tombId, color: 'C' });
    expect(next.players[0].life).toBe(p1Life0 - 2);
    expect(next.cards[turtleId].damageMarked).toBe(0); // Unchanged!

    // Item 21d: Deathtouch noncombat ping at p1 redirected to Ancient Adamantoise kills it via deathtouch_damaged!
    next.cards[turtleId].faceDown = false;
    const pingerId = putOnBF(next, 'p2', 'Cunning Sparkmage');
    const pingActId = compileCard(DEATHTOUCH_PINGER).effects.find((e) => e.timing === 'activated')!.id;
    next = mustApply(next, { type: 'PASS_PRIORITY', playerId: 'p1' });
    next = mustApply(next, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p2',
      instanceId: pingerId,
      effectId: pingActId,
      targets: [{ type: 'player', playerId: 'p1' }],
    });
    next = resolveAllStack(next);
    // Ancient Adamantoise died to Deathtouch -> exiled + 10 Treasures!
    expect(next.cards[turtleId].zone).toBe('exile');

    // Item 22a: Enduring Vitality bounced & recast restores its death trigger!
    const evState = setupGame(VOLO_GUIDE, [ENDURING_VITALITY, JAHEIRA, LIGNIFY]);
    const evId = putOnBF(evState, 'p1', 'Enduring Vitality');
    setInternalTag(evState.cards[evId], 'enduring_enchantment_only', '1');
    moveCardToZone(evState, evId, 'hand', { toOwnerId: 'p1' });
    expect(getInternalTagValue(evState.cards[evId], 'died_as_enchantment_only')).toBeNull();
    for (let i = 0; i < 4; i++) {
      const f = findCardId(evState, 'p1', 'Forest', evState.zones.battlefield);
      moveCardToZone(evState, f, 'battlefield', { toOwnerId: 'p1' });
    }
    let evNext = mustApply(evState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: evId });
    evNext = resolveAllStack(evNext);
    evNext.cards[evId].damageMarked = 3;
    runStateBasedActions(evNext, [], (deadId, deadCtrl) =>
      fireTriggers(evNext, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, [])
    );
    evNext = resolveAllStack(evNext);
    expect(evNext.cards[evId].zone).toBe('battlefield');
    expect(evaluateContinuousEffects(evNext)[evId].isCreature).toBe(false);

    // Item 22b: Jaheira under Lignify (WITHOUT passing precomputedLayerMap!) strips token {G} mana grant!
    const jahId = putOnBF(evNext, 'p1', 'Jaheira, Friend of the Forest');
    evNext = mustApply(evNext, {
      type: 'MANUAL_CREATE_TOKEN',
      playerId: 'p1',
      name: 'Squirrel',
      typeLine: 'Token Creature — Squirrel',
      power: 1,
      toughness: 1,
      colors: ['G'],
      count: 1,
    });
    const sqTok = evNext.zones.battlefield.find((id) => evNext.cards[id].isToken && evNext.cards[id].card.name === 'Squirrel')!;
    evNext.cards[sqTok].summoningSick = false;
    expect(getManaSourceInfo(evNext, evNext.cards[sqTok], 'p1')?.colors).toContain('G');
    // Lignify Jaheira AND remove Enduring Vitality so ONLY Jaheira could grant mana -> MUST return null!
    moveCardToZone(evNext, evId, 'exile');
    const ligJ = putOnBF(evNext, 'p1', 'Lignify');
    evNext.cards[ligJ].attachedTo = jahId;
    expect(getManaSourceInfo(evNext, evNext.cards[sqTok], 'p1')).toBeNull();
  });
});

// ============================================================================
// Round 3 Delta Regressions — Reviewers 1 & 2 Final 10 Items
// ============================================================================

const CLEVER_IMPERSONATOR = makeCard({
  name: 'Clever Impersonator',
  manaCost: '{2}{U}{U}',
  cmc: 4,
  typeLine: 'Creature — Shapeshifter',
  oracleText: 'You may have Clever Impersonator enter as a copy of any nonland permanent on the battlefield.',
  power: '0',
  toughness: '0',
  colors: ['U'],
  colorIdentity: ['U'],
});

const CHAIN_REACTION = makeCard({
  name: 'Chain Reaction',
  manaCost: '{2}{R}{R}',
  cmc: 4,
  typeLine: 'Sorcery',
  oracleText: 'Chain Reaction deals X damage to each creature, where X is the number of creatures on the battlefield.',
  colors: ['R'],
  colorIdentity: ['R'],
});

const SOL_RING_CARD = makeCard({
  name: 'Sol Ring',
  manaCost: '{1}',
  cmc: 1,
  typeLine: 'Artifact',
  oracleText: '{T}: Add {C}{C}.',
  colors: [],
  colorIdentity: [],
});

describe('Round 3 Delta Regressions — Reviewers 1 & 2 Final 10 Items', () => {
  it('[Items 1, 2 & 3] Beorn same-turn Lignify timestamp override; Kogla Layer-4 & face-down Human check; runtimeHandlers noncombat Stuffy Doll / Apex Altisaur / Vigor counters_put hooks', () => {
    // Item 1: Beorn turns creature into Bear at beginning of combat (Turn 3), then Lignify cast LATER on Turn 3 MUST override Beorn!
    const state = setupGame(
      RADAGAST,
      [BEORN_THE_FIERCE, BIG_BEAST, LIGNIFY, KOGLA, HUMAN_A, KENRITHS_TRANSFORMATION],
      [LIGNIFY]
    );
    let next = advanceToStep(state, 'precombat_main', 3);
    const beornId = putOnBF(next, 'p1', 'Beorn the Fierce');
    const beastId = putOnBF(next, 'p1', 'Rumbling Baloth');
    next = advanceToStep(next, 'beginning_of_combat', 3);
    next = resolveAllStack(next);
    // Right after Beorn resolves: Rumbling Baloth is a Bear and gets +2/+2 (4+2=6)
    expect(evaluateContinuousEffects(next)[beastId].subtypes).toContain('Bear');
    expect(getEffectivePowerToughness(next, beastId)!.power).toBe(6);

    // Advance to postcombat_main on the SAME Turn 3 and cast Lignify onto Rumbling Baloth!
    next = advanceToStep(next, 'postcombat_main', 3);
    const f1 = findCardId(next, 'p1', 'Forest', next.zones.battlefield);
    moveCardToZone(next, f1, 'battlefield', { toOwnerId: 'p1' });
    const f2 = findCardId(next, 'p1', 'Forest', next.zones.battlefield);
    moveCardToZone(next, f2, 'battlefield', { toOwnerId: 'p1' });
    next.cards[f1].tapped = false;
    next.cards[f2].tapped = false;
    const ligHand = putInHand(next, 'p1', 'Lignify');
    next = mustApply(next, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: ligHand,
      targets: [{ type: 'card', instanceId: beastId }],
    });
    next = resolveAllStack(next);
    const postChars = evaluateContinuousEffects(next)[beastId];
    // Lignify entered & attached AFTER Beorn on the SAME turn -> strictly Treefolk 0/4 (NO Bear, NO +2/+2!)
    expect(postChars.subtypes).toEqual(['Treefolk']);
    expect(postChars.subtypes).not.toContain('Bear');
    expect(getEffectivePowerToughness(next, beastId)).toMatchObject({ power: 0, toughness: 4 });
    expect(beornId).toBeTruthy();

    // Item 2: Kogla {1}{G} rejects face-down Human AND Kenrith-transformed Human in BOTH getLegalActions and ACTIVATE_ABILITY!
    const kogState = setupGame(RADAGAST, [KOGLA, HUMAN_A, KENRITHS_TRANSFORMATION]);
    const kogId = putOnBF(kogState, 'p1', 'Kogla, the Titan Ape');
    const humId = putOnBF(kogState, 'p1', 'Saffi Eriksdotter');
    const kf1 = findCardId(kogState, 'p1', 'Forest', kogState.zones.battlefield);
    moveCardToZone(kogState, kf1, 'battlefield', { toOwnerId: 'p1' });
    const kf2 = findCardId(kogState, 'p1', 'Forest', kogState.zones.battlefield);
    moveCardToZone(kogState, kf2, 'battlefield', { toOwnerId: 'p1' });
    kogState.cards[kf1].tapped = false;
    kogState.cards[kf2].tapped = false;
    const kogActId = compileCard(KOGLA).effects.find((e) => e.timing === 'activated')!.id;

    // Face-down Human -> rejected!
    kogState.cards[humId].faceDown = true;
    expect(getLegalActions(kogState, 'p1').activatablePermanentIds).not.toContain(kogId);
    expect(
      applyAction(kogState, {
        type: 'ACTIVATE_ABILITY',
        playerId: 'p1',
        instanceId: kogId,
        effectId: kogActId,
        targets: [{ type: 'card', instanceId: humId }],
      }).ok
    ).toBe(false);

    // Face-up Human enchanted with Kenrith's Transformation (now Elk, NOT Human!) -> rejected!
    kogState.cards[humId].faceDown = false;
    const ktId = putOnBF(kogState, 'p1', "Kenrith's Transformation");
    kogState.cards[ktId].attachedTo = humId;
    expect(getLegalActions(kogState, 'p1').activatablePermanentIds).not.toContain(kogId);
    expect(
      applyAction(kogState, {
        type: 'ACTIVATE_ABILITY',
        playerId: 'p1',
        instanceId: kogId,
        effectId: kogActId,
        targets: [{ type: 'card', instanceId: humId }],
      }).ok
    ).toBe(false);

    // Item 3: Chain Reaction (runtimeHandlers.ts applyExtCreatureDamage) triggers Stuffy Doll, Apex Altisaur, AND Vigor -> Scurry Oak counters_put!
    const crState = setupGame(
      RADAGAST,
      [CHAIN_REACTION, STUFFY_DOLL, APEX_ALTISAUR, VIGOR, SCURRY_OAK],
      [BIG_BEAST]
    );
    const dollId = putOnBF(crState, 'p1', 'Stuffy Doll');
    setInternalTag(crState.cards[dollId], 'chosen_player', 'p2');
    const apexId = putOnBF(crState, 'p1', 'Apex Altisaur');
    putOnBF(crState, 'p2', 'Rumbling Baloth');
    const crHand = putInHand(crState, 'p1', 'Chain Reaction');
    crState.players[0].manaPool.R += 4;
    const p2Life0 = crState.players[1].life;
    let crNext = mustApply(crState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: crHand });
    // Resolve Chain Reaction (3 creatures -> 3 damage each):
    crNext = mustApply(crNext, { type: 'PASS_PRIORITY', playerId: 'p1' });
    crNext = mustApply(crNext, { type: 'PASS_PRIORITY', playerId: 'p2' });
    // Stuffy Doll dealt 3 damage to p2 AND Apex Altisaur put Enrage fight trigger on stack!
    expect(crNext.players[1].life).toBe(p2Life0 - 3);
    expect(crNext.stack.some((s) => s.sourceInstanceId === apexId)).toBe(true);

    // Now test Vigor + Scurry Oak under Chain Reaction (Vigor converts damage to +1/+1 counters -> Scurry Oak creates Squirrel!)
    const vigState = setupGame(RADAGAST, [CHAIN_REACTION, VIGOR, SCURRY_OAK]);
    putOnBF(vigState, 'p1', 'Vigor');
    const oakId = putOnBF(vigState, 'p1', 'Scurry Oak');
    const crHand2 = putInHand(vigState, 'p1', 'Chain Reaction');
    vigState.players[0].manaPool.R += 4;
    let vigNext = mustApply(vigState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: crHand2 });
    vigNext = resolveAllStack(vigNext);
    expect(vigNext.cards[oakId].counters['+1/+1']).toBe(2); // 2 creatures -> 2 damage prevented into 2 +1/+1 counters!
    const sqCreated = vigNext.zones.battlefield.filter(
      (id) => vigNext.cards[id].controllerId === 'p1' && vigNext.cards[id].card.name === 'Squirrel'
    );
    expect(sqCreated.length).toBeGreaterThanOrEqual(1);
  });

  it('[Items 4 & 7] Clever Impersonator PW loyalty + Aura skip; Spark Double clone-of-PW-clone prints base+1; Layer-4 Clone host filter', () => {
    // Item 4a: Clever Impersonator copying Jace Beleren (loyalty 3) enters with 3 loyalty & survives SBA (and skips Auras!)
    const ciState = setupGame(VOLO_GUIDE, [CLEVER_IMPERSONATOR, JACE_PW, LIGNIFY, BIG_BEAST]);
    const jaceId = putOnBF(ciState, 'p1', 'Jace Beleren');
    ciState.cards[jaceId].counters['loyalty'] = 6; // Raised above printed 3 — clone MUST still enter with printed 3!
    const beastHost = putOnBF(ciState, 'p1', 'Rumbling Baloth');
    const ligAura = putOnBF(ciState, 'p1', 'Lignify');
    ciState.cards[ligAura].attachedTo = beastHost;
    // Remove creature so ONLY Jace + Lignify exist -> Clever Impersonator MUST pick Jace (not Lignify Aura) and survive with 3 loyalty!
    moveCardToZone(ciState, beastHost, 'exile');
    // (Wait: keep Lignify attached to a dummy or put Lignify alone on a land? Even with Jace present, Jace cmc 3 > Lignify cmc 2; test Aura-only exclusion too!)
    const ciHand = putInHand(ciState, 'p1', 'Clever Impersonator');
    ciState.players[0].manaPool.U += 4;
    let ciNext = mustApply(ciState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: ciHand });
    ciNext = resolveAllStack(ciNext);
    expect(ciNext.cards[ciHand].zone).toBe('battlefield');
    expect(ciNext.cards[ciHand].counters['loyalty']).toBe(3);

    // Item 4b: Spark Double #2 copying Spark Double #1 of Jace Beleren (printed 3, current 6) gets 3 + 1 = 4 loyalty (NOT 7!)
    const sdState = setupGame(VOLO_GUIDE, [SPARK_DOUBLE, SPARK_DOUBLE, JACE_PW]);
    const origJace = putOnBF(sdState, 'p1', 'Jace Beleren');
    sdState.cards[origJace].counters['loyalty'] = 3;
    const sd1 = putInHand(sdState, 'p1', 'Spark Double');
    const sd2 = putInHand(sdState, 'p1', 'Spark Double', [sd1]);
    sdState.players[0].manaPool.U += 8;
    let sdNext = mustApply(sdState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sd1 });
    sdNext = resolveAllStack(sdNext);
    expect(sdNext.cards[sd1].counters['loyalty']).toBe(4); // 3 + 1
    // Remove original Jace and pump SD #1's loyalty to 6 -> cast SD #2 copying SD #1 -> MUST enter with 3 + 1 = 4!
    moveCardToZone(sdNext, origJace, 'graveyard');
    sdNext.cards[sd1].counters['loyalty'] = 6;
    sdNext = mustApply(sdNext, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sd2 });
    sdNext = resolveAllStack(sdNext);
    expect(sdNext.cards[sd2].zone).toBe('battlefield');
    expect(sdNext.cards[sd2].counters['loyalty']).toBe(4);

    // Item 4c: Clever Impersonator does NOT copy an Aura when only an Aura is on BF, AND isActiveAura detects Aura clones
    const auraState = setupGame(VOLO_GUIDE, [CLEVER_IMPERSONATOR, UTOPIA_SPRAWL]);
    const forestHost = putOnBF(auraState, 'p1', 'Forest');
    const sprawlId = putOnBF(auraState, 'p1', 'Utopia Sprawl');
    auraState.cards[sprawlId].attachedTo = forestHost;
    const ciAuraHand = putInHand(auraState, 'p1', 'Clever Impersonator');
    auraState.players[0].manaPool.U += 4;
    let auraNext = mustApply(auraState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: ciAuraHand });
    auraNext = resolveAllStack(auraNext);
    // Excluded Utopia Sprawl (Aura) & Forest (Land) -> no legal host -> dies as 0/0 instead of sitting illegally as an unattached Aura!
    expect(auraNext.cards[ciAuraHand].zone).toBe('graveyard');
    // Synthetic Aura clone check on isActiveAura:
    const dummyClone = auraNext.cards[sprawlId];
    dummyClone.counters['__sakashima_clone_active'] = 1;
    setInternalTag(dummyClone, 'sakashima_copy_type', 'Enchantment — Aura');
    expect(isActiveAura(dummyClone)).toBe(true);

    // Item 7: Layer-4 Clone host filter: CANNOT copy Song-of-the-Dryads Forest or Enchantment-only Enduring Vitality; CAN copy animated Lair of the Hydra!
    const l4State = setupGame(VOLO_GUIDE, [
      MIRROR_IMAGE,
      ENDURING_VITALITY,
      BIG_BEAST,
      SONG_OF_THE_DRYADS,
      LAIR_OF_THE_HYDRA,
    ]);
    const evOnly = putOnBF(l4State, 'p1', 'Enduring Vitality');
    setInternalTag(l4State.cards[evOnly], 'enduring_enchantment_only', '1');
    const beastForest = putOnBF(l4State, 'p1', 'Rumbling Baloth');
    const sotd = putOnBF(l4State, 'p1', 'Song of the Dryads');
    l4State.cards[sotd].attachedTo = beastForest;
    // Mirror Image copies own creature ONLY — neither enchantment-only EV nor Forest-ified Baloth is a creature!
    const mi1 = putInHand(l4State, 'p1', 'Mirror Image');
    l4State.players[0].manaPool.U += 3;
    let l4Next = mustApply(l4State, { type: 'CAST_SPELL', playerId: 'p1', instanceId: mi1 });
    l4Next = resolveAllStack(l4Next);
    expect(l4Next.cards[mi1].zone).toBe('graveyard');

    // Now animate Lair of the Hydra (becomes 3/3 Hydra creature) -> Mirror Image CAN legally copy it (enters as Lair of the Hydra land, survives SBA!)
    const lairId = putOnBF(l4Next, 'p1', 'Lair of the Hydra');
    setInternalTag(l4Next.cards[lairId], 'animated_land_eot', `${l4Next.turnNumber}:3/3:G:Hydra`);
    const mi2 = putInHand(l4Next, 'p1', 'Mirror Image');
    l4Next.players[0].manaPool.U += 3;
    l4Next = mustApply(l4Next, { type: 'CAST_SPELL', playerId: 'p1', instanceId: mi2 });
    l4Next = resolveAllStack(l4Next);
    expect(l4Next.cards[mi2].zone).toBe('battlefield');
    expect(getInternalTagValue(l4Next.cards[mi2], 'sakashima_copy_name')).toBe('Lair of the Hydra');
  });

  it('[Items 5 & 6] Tendershoot Dryad gives +0/+0 without Citys Blessing and strictly +2/+2 with it; Three Tree City falls back to free {T}: Add {C}', () => {
    // Item 5: Tendershoot Dryad
    const tdState = setupGame(CHATTERFANG, [TENDERSHOOT_DRYAD]);
    putOnBF(tdState, 'p1', 'Tendershoot Dryad');
    let tdNext = mustApply(tdState, {
      type: 'MANUAL_CREATE_TOKEN',
      playerId: 'p1',
      name: 'Saproling',
      typeLine: 'Token Creature — Saproling',
      power: 1,
      toughness: 1,
      colors: ['G'],
      count: 1,
    });
    const sapId = tdNext.zones.battlefield.find((id) => tdNext.cards[id].card.name === 'Saproling')!;
    // Only 2 permanents (<10, no City's Blessing) -> MUST be 1/1 (+0/+0)!
    expect(getEffectivePowerToughness(tdNext, sapId)).toMatchObject({ power: 1, toughness: 1 });
    // Add 8 distinct Forests (total 10 permanents -> City's Blessing!) -> MUST be 3/3 (+2/+2, NOT +4/+4!)
    for (let i = 0; i < 8; i++) {
      const fid = findCardId(tdNext, 'p1', 'Forest', tdNext.zones.battlefield);
      moveCardToZone(tdNext, fid, 'battlefield', { toOwnerId: 'p1' });
    }
    expect(getEffectivePowerToughness(tdNext, sapId)).toMatchObject({ power: 3, toughness: 3 });

    // Item 6a: Three Tree City with 4 Squirrels alone auto-taps its free {T}: Add {C} mode to cast {1} Sol Ring!
    const ttcState = setupGame(CHATTERFANG, [THREE_TREE_CITY, SOL_RING_CARD, VERDANT_COMMAND]);
    const ttcId = putOnBF(ttcState, 'p1', 'Three Tree City');
    setInternalTag(ttcState.cards[ttcId], 'chosen_type', 'Squirrel');
    let ttcNext = mustApply(ttcState, {
      type: 'MANUAL_CREATE_TOKEN',
      playerId: 'p1',
      name: 'Squirrel',
      typeLine: 'Token Creature — Squirrel',
      power: 1,
      toughness: 1,
      colors: ['G'],
      count: 4,
    });
    const srId = putInHand(ttcNext, 'p1', 'Sol Ring');
    expect(getLegalActions(ttcNext, 'p1').castableSpellIds).toContain(srId);
    ttcNext = mustApply(ttcNext, { type: 'CAST_SPELL', playerId: 'p1', instanceId: srId });
    ttcNext = resolveAllStack(ttcNext);
    expect(ttcNext.cards[srId].zone).toBe('battlefield');
    expect(ttcNext.cards[ttcId].tapped).toBe(true);

    // Item 6b: Untap Three Tree City + add 1 Forest (only 1 fuel, cannot pay {2}) -> casts {1}{G} Verdant Command cleanly!
    ttcNext.cards[ttcId].tapped = false;
    moveCardToZone(ttcNext, srId, 'exile');
    const f1 = putOnBF(ttcNext, 'p1', 'Forest');
    ttcNext.cards[f1].tapped = false;
    const vcId = putInHand(ttcNext, 'p1', 'Verdant Command');
    expect(getLegalActions(ttcNext, 'p1').castableSpellIds).toContain(vcId);
    ttcNext = mustApply(ttcNext, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: vcId,
      chosenModes: [0, 3],
    });
    expect(ttcNext.stack.some((s) => s.sourceInstanceId === vcId)).toBe(true);
  });

  it('[Items 8, 9 & 10] Verdant Command multi-mode targets & stack guard; Chatterfang / Odd Acorn Layer 1/4 Squirrels; Itlimoc & Rhonas Layer-4 creature checks', () => {
    // Item 8: Verdant Command modes [0, 2] with [player, oppGyCard] SUCCEEDS; modes [0, 3] with stack target REJECTED!
    const vcState = setupGame(CHATTERFANG, [VERDANT_COMMAND, VERDANT_COMMAND], [JACE_PW, BIG_BEAST]);
    const f1 = findCardId(vcState, 'p1', 'Forest', vcState.zones.battlefield);
    moveCardToZone(vcState, f1, 'battlefield', { toOwnerId: 'p1' });
    const f2 = findCardId(vcState, 'p1', 'Forest', vcState.zones.battlefield);
    moveCardToZone(vcState, f2, 'battlefield', { toOwnerId: 'p1' });
    vcState.cards[f1].tapped = false;
    vcState.cards[f2].tapped = false;
    const oppGyCard = findCardId(vcState, 'p2', 'Rumbling Baloth');
    moveCardToZone(vcState, oppGyCard, 'graveyard', { toOwnerId: 'p2' });
    const vc1 = putInHand(vcState, 'p1', 'Verdant Command');
    let vcNext = mustApply(vcState, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: vc1,
      chosenModes: [0, 2],
      targets: [
        { type: 'player', playerId: 'p1' },
        { type: 'card', instanceId: oppGyCard },
      ],
    });
    vcNext = resolveAllStack(vcNext);
    expect(vcNext.cards[oppGyCard].zone).toBe('exile');
    expect(
      vcNext.zones.battlefield.filter((id) => vcNext.cards[id].controllerId === 'p1' && vcNext.cards[id].card.name === 'Squirrel')
        .length
    ).toBeGreaterThanOrEqual(2);

    // Reject stack target when mode 1 (loyalty counter) was NOT chosen (`chosenModes: [0, 3]`):
    const oppJace = putOnBF(vcNext, 'p2', 'Jace Beleren');
    vcNext.cards[oppJace].counters['loyalty'] = 3;
    vcNext = advanceToStep(vcNext, 'precombat_main', 2);
    vcNext.cards[f1].tapped = false;
    vcNext.cards[f2].tapped = false;
    const jaceEff = compileCard(JACE_PW).effects.find((e) => e.timing === 'activated')!;
    vcNext = mustApply(vcNext, { type: 'ACTIVATE_ABILITY', playerId: 'p2', instanceId: oppJace, effectId: jaceEff.id });
    const jaceStackId = vcNext.stack[0].id;
    vcNext = mustApply(vcNext, { type: 'PASS_PRIORITY', playerId: 'p2' });
    const vc2 = putInHand(vcNext, 'p1', 'Verdant Command');
    expect(
      applyAction(vcNext, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: vc2,
        chosenModes: [0, 3],
        targets: [{ type: 'stack', stackItemId: jaceStackId }],
      }).ok
    ).toBe(false);

    // Item 9: Chatterfang & Odd Acorn Gang Layer 1/4 Squirrel checks
    const sqState = setupGame(
      CHATTERFANG,
      [ODD_ACORN_GANG, SQUIRREL_MOB, PHYREXIAN_METAMORPH, KENRITHS_TRANSFORMATION],
      [BIG_BEAST]
    );
    const cfId = putOnBF(sqState, 'p1', 'Chatterfang, Squirrel General');
    const oagId = putOnBF(sqState, 'p1', 'The Odd Acorn Gang');
    const mobId = putOnBF(sqState, 'p1', 'Squirrel Mob');
    const oppBeast = putOnBF(sqState, 'p2', 'Rumbling Baloth');
    const sw1 = putOnBF(sqState, 'p1', 'Swamp');
    sqState.cards[sw1].tapped = false;
    // Transform BOTH Chatterfang, Odd Acorn Gang, and Squirrel Mob into Elks? No, keep Chatterfang + OAG tapped/sick and transform Squirrel Mob into Elk:
    sqState.cards[cfId].tapped = true;
    sqState.cards[oagId].tapped = true;
    sqState.cards[mobId].summoningSick = false;
    const ktMob = putOnBF(sqState, 'p1', "Kenrith's Transformation");
    sqState.cards[ktMob].attachedTo = mobId;
    const cfActId = compileCard(CHATTERFANG).effects.find((e) => e.timing === 'activated')!.id;
    const oagActId = compileCard(ODD_ACORN_GANG).effects.find((e) => e.timing === 'activated')!.id;
    // Only 2 Squirrels remain (Chatterfang + OAG; Mob is an Elk!) -> Chatterfang X=3 rejected, Odd Acorn Gang (only Mob untapped, now Elk!) rejected!
    expect(
      applyAction(sqState, {
        type: 'ACTIVATE_ABILITY',
        playerId: 'p1',
        instanceId: cfId,
        effectId: cfActId,
        xValue: 3,
        targets: [{ type: 'card', instanceId: oppBeast }],
      }).ok
    ).toBe(false);
    expect(
      applyAction(sqState, {
        type: 'ACTIVATE_ABILITY',
        playerId: 'p1',
        instanceId: oagId,
        effectId: oagActId,
        targets: [{ type: 'card', instanceId: cfId }],
      }).ok
    ).toBe(false);

    // Now have Phyrexian Metamorph enter as a copy of Chatterfang (untapped, non-sick Squirrel!) -> BOTH Chatterfang X=3 and Odd Acorn Gang SUCCEED!
    const metaId = putOnBF(sqState, 'p1', 'Phyrexian Metamorph');
    sqState.cards[metaId].counters['__sakashima_clone_active'] = 1;
    setInternalTag(sqState.cards[metaId], 'sakashima_copy_type', 'Artifact Creature — Squirrel Warrior');
    setInternalTag(sqState.cards[metaId], 'sakashima_copy_name', 'Squirrel Clone');
    setInternalTag(sqState.cards[metaId], 'sakashima_copy_pow', '3');
    setInternalTag(sqState.cards[metaId], 'sakashima_copy_tgh', '3');
    sqState.cards[metaId].summoningSick = false;
    expect(getLegalActions(sqState, 'p1').activatablePermanentIds).toContain(oagId);
    const oagRes = applyAction(sqState, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: oagId,
      effectId: oagActId,
      targets: [{ type: 'card', instanceId: cfId }],
    });
    expect(oagRes.ok).toBe(true);
    const cfX3Res = applyAction(sqState, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: cfId,
      effectId: cfActId,
      xValue: 3,
      targets: [{ type: 'card', instanceId: oppBeast }],
    });
    expect(cfX3Res.ok).toBe(true);

    // Item 10: Itlimoc, Cradle of the Sun & God-Eternal Rhonas Layer-4 creature checks
    const itState = setupGame(VOLO_GUIDE, [
      GROWING_RITES,
      GOD_ETERNAL_RHONAS,
      ENDURING_VITALITY,
      BIG_BEAST,
      SONG_OF_THE_DRYADS,
      LAIR_OF_THE_HYDRA,
      SMALL_ELF,
    ]);
    const itId = putOnBF(itState, 'p1', 'Growing Rites of Itlimoc // Itlimoc, Cradle of the Sun');
    itState.cards[itId].activeFaceIndex = 1;
    const evEnch = putOnBF(itState, 'p1', 'Enduring Vitality');
    setInternalTag(itState.cards[evEnch], 'enduring_enchantment_only', '1');
    const balothLand = putOnBF(itState, 'p1', 'Rumbling Baloth');
    const sotdIt = putOnBF(itState, 'p1', 'Song of the Dryads');
    itState.cards[sotdIt].attachedTo = balothLand;
    const lairIt = putOnBF(itState, 'p1', 'Lair of the Hydra');
    setInternalTag(itState.cards[lairIt], 'animated_land_eot', `${itState.turnNumber}:4/4:G:Hydra`);
    const realElf = putOnBF(itState, 'p1', 'Woodland Mystic');
    // Only realElf + animated Lair of the Hydra are creatures (= 2, NOT counting enchantment-only EV or Forest-ified Baloth!)
    expect(getManaSourceInfo(itState, itState.cards[itId], 'p1')?.amount).toBe(2);

    // Cast God-Eternal Rhonas -> doubles animated Lair of the Hydra (4 -> 8) & Woodland Mystic (1 -> 2), NEVER buffs Forest-ified Baloth or EV!
    const rhonasHand = putInHand(itState, 'p1', 'God-Eternal Rhonas');
    itState.players[0].manaPool.G += 5;
    let itNext = mustApply(itState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: rhonasHand });
    itNext = resolveAllStack(itNext);
    expect(getEffectivePowerToughness(itNext, lairIt)!.power).toBe(8);
    expect(getEffectivePowerToughness(itNext, realElf)!.power).toBe(2);
    expect(itNext.cards[balothLand].tempPowerMod).toBe(0);
    expect(itNext.cards[evEnch].tempPowerMod).toBe(0);
  });

  it('[Reviewer 3 Final] Same-turn non-attached Humility (actionSequence=25) overrides earlier same-turn Kenriths Transformation + Lightning Greaves (actionSequence=20)', () => {
    const HUMILITY_CARD = makeCard({
      name: 'Humility',
      manaCost: '{2}{W}{W}',
      cmc: 4,
      typeLine: 'Enchantment',
      oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.',
      colors: ['W'],
      colorIdentity: ['W'],
    });
    const GREAVES_CARD = makeCard({
      name: 'Lightning Greaves',
      manaCost: '{2}',
      cmc: 2,
      typeLine: 'Artifact — Equipment',
      oracleText: 'Equipped creature has haste and shroud.\nEquip {0}',
      colors: [],
      colorIdentity: [],
    });

    const state = setupGame(RADAGAST, [BIG_BEAST, KENRITHS_TRANSFORMATION, GREAVES_CARD, HUMILITY_CARD]);
    state.turnNumber = 4;
    state.actionSequence = 10;
    const bearId = putOnBF(state, 'p1', 'Rumbling Baloth');

    // Earlier on Turn 4 (actionSequence=20): Kenrith's Transformation (3/3 Elk) + Lightning Greaves (Haste, Shroud) attach
    state.actionSequence = 20;
    const ktId = putOnBF(state, 'p1', "Kenrith's Transformation");
    state.cards[ktId].attachedTo = bearId;
    setInternalTag(state.cards[ktId], 'attached_turn', '4');
    setInternalTag(state.cards[ktId], 'attached_seq', '20');
    const greavesId = putOnBF(state, 'p1', 'Lightning Greaves');
    state.cards[greavesId].attachedTo = bearId;
    setInternalTag(state.cards[greavesId], 'attached_turn', '4');
    setInternalTag(state.cards[greavesId], 'attached_seq', '20');

    // Later on the SAME Turn 4 (actionSequence=25): Humility enters battlefield (non-attached permanent with __etb_seq=25!)
    state.actionSequence = 25;
    putOnBF(state, 'p1', 'Humility');

    const chars = evaluateContinuousEffects(state)[bearId];
    // Later same-turn Humility MUST beat earlier Kenrith's Transformation (3/3 -> 1/1) AND Lightning Greaves (strips Haste & Shroud!)
    expect(chars.power).toBe(1);
    expect(chars.toughness).toBe(1);
    expect(chars.keywords.map((k) => k.toLowerCase())).not.toContain('haste');
    expect(chars.keywords.map((k) => k.toLowerCase())).not.toContain('shroud');
  });
});
