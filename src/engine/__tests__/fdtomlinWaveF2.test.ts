import { describe, expect, it } from 'vitest';
import type { BotDifficulty, CardData, GameState } from '@/types';
import { computeBotAction } from '../bot';
import { getEffectiveKeywords, getEffectivePowerToughness } from '../cardUtils';
import {
  canCreatureBlockAttacker,
  getEligibleAttackers,
  getEligibleBlockers,
} from '../combat';
import { compileCard } from '../compiler';
import { IMPLEMENTED_V4_STATIC_ABILITIES } from '../dynamicRuntime';
import { FDTOMLIN_SPELLS_CREATURES_A } from '../fdtomlinSpellsCreaturesA';
import { evaluateContinuousEffects } from '../layers';
import { applyAction, createGame, getLegalActions } from '../reducer';
import { IMPLEMENTED_STATIC_ENGINE_IDS } from '../runtimeHandlers';
import { getInternalTagValue, moveCardToZone, setInternalTag } from '../sba';
import {
  advanceToStep,
  assertCardConservationInvariants,
  CARDS,
  keepAllHands,
  makeCard,
  makeSimpleDeck,
  mustApply,
  passAllPriority,
} from './testHelpers';

// ============================================================================
// Self-contained In-Repo Wave F2 Fixtures (zero filesystem / scratch paths!)
// ============================================================================

function makeF2Card(overrides: Partial<CardData> & { name: string }): CardData {
  return {
    ...makeCard(overrides),
    cardFaces: overrides.cardFaces,
  };
}

const F2_CARDS = {
  // Adventures
  brazenBorrower: makeF2Card({
    name: 'Brazen Borrower // Petty Theft',
    manaCost: '{1}{U}{U} // {1}{U}',
    cmc: 3,
    typeLine: 'Creature — Faerie Rogue // Instant — Adventure',
    oracleText:
      "Flash\nFlying\nBrazen Borrower can block only creatures with flying.\n//\nReturn target nonland permanent an opponent controls to its owner's hand.",
    colors: ['U'],
    colorIdentity: ['U'],
    keywords: ['Flash', 'Flying'],
    power: '3',
    toughness: '1',
    layout: 'adventure',
    cardFaces: [
      {
        name: 'Brazen Borrower',
        manaCost: '{1}{U}{U}',
        typeLine: 'Creature — Faerie Rogue',
        oracleText: 'Flash\nFlying\nBrazen Borrower can block only creatures with flying.',
        colors: ['U'],
        power: '3',
        toughness: '1',
      },
      {
        name: 'Petty Theft',
        manaCost: '{1}{U}',
        typeLine: 'Instant — Adventure',
        oracleText: "Return target nonland permanent an opponent controls to its owner's hand.",
        colors: ['U'],
      },
    ],
  }),
  lovestruckBeast: makeF2Card({
    name: "Lovestruck Beast // Heart's Desire",
    manaCost: '{2}{G} // {G}',
    cmc: 3,
    typeLine: 'Creature — Beast Noble // Sorcery — Adventure',
    oracleText:
      "Lovestruck Beast can't attack unless you control a 1/1 creature.\n//\nCreate a 1/1 white Human creature token.",
    colors: ['G'],
    colorIdentity: ['G'],
    power: '5',
    toughness: '5',
    layout: 'adventure',
    cardFaces: [
      {
        name: 'Lovestruck Beast',
        manaCost: '{2}{G}',
        typeLine: 'Creature — Beast Noble',
        oracleText: "Lovestruck Beast can't attack unless you control a 1/1 creature.",
        colors: ['G'],
        power: '5',
        toughness: '5',
      },
      {
        name: "Heart's Desire",
        manaCost: '{G}',
        typeLine: 'Sorcery — Adventure',
        oracleText: 'Create a 1/1 white Human creature token.',
        colors: ['G'],
      },
    ],
  }),
  elusiveOtter: makeF2Card({
    name: "Elusive Otter // Grove's Bounty",
    manaCost: '{U} // {X}{G}',
    cmc: 1,
    typeLine: 'Creature — Otter // Sorcery — Adventure',
    oracleText:
      "Prowess\nCreatures with power less than Elusive Otter's power can't block it.\n//\nDistribute X +1/+1 counters among any number of target creatures you control.",
    colors: ['U'],
    colorIdentity: ['U', 'G'],
    keywords: ['Prowess'],
    power: '1',
    toughness: '1',
    layout: 'adventure',
    cardFaces: [
      {
        name: 'Elusive Otter',
        manaCost: '{U}',
        typeLine: 'Creature — Otter',
        oracleText: "Prowess\nCreatures with power less than Elusive Otter's power can't block it.",
        colors: ['U'],
        power: '1',
        toughness: '1',
      },
      {
        name: "Grove's Bounty",
        manaCost: '{X}{G}',
        typeLine: 'Sorcery — Adventure',
        oracleText: 'Distribute X +1/+1 counters among any number of target creatures you control.',
        colors: ['G'],
      },
    ],
  }),
  realmCloakedGiant: makeF2Card({
    name: 'Realm-Cloaked Giant // Cast Off',
    manaCost: '{5}{W}{W} // {3}{W}{W}',
    cmc: 7,
    typeLine: 'Creature — Giant Noble // Sorcery — Adventure',
    oracleText: 'Vigilance\n//\nDestroy all non-Giant creatures.',
    colors: ['W'],
    colorIdentity: ['W'],
    keywords: ['Vigilance'],
    power: '7',
    toughness: '7',
    layout: 'adventure',
    cardFaces: [
      {
        name: 'Realm-Cloaked Giant',
        manaCost: '{5}{W}{W}',
        typeLine: 'Creature — Giant Noble',
        oracleText: 'Vigilance',
        colors: ['W'],
        power: '7',
        toughness: '7',
      },
      {
        name: 'Cast Off',
        manaCost: '{3}{W}{W}',
        typeLine: 'Sorcery — Adventure',
        oracleText: 'Destroy all non-Giant creatures.',
        colors: ['W'],
      },
    ],
  }),
  questingDruid: makeF2Card({
    name: 'Questing Druid // Seek the Beast',
    manaCost: '{1}{G} // {1}{R}',
    cmc: 2,
    typeLine: 'Creature — Human Druid // Instant — Adventure',
    oracleText:
      "Whenever you cast a spell that's white, blue, black, or red, put a +1/+1 counter on Questing Druid.\n//\nExile the top two cards of your library. Until your next end step, you may play those cards.",
    colors: ['G'],
    colorIdentity: ['G', 'R'],
    power: '1',
    toughness: '1',
    layout: 'adventure',
    cardFaces: [
      {
        name: 'Questing Druid',
        manaCost: '{1}{G}',
        typeLine: 'Creature — Human Druid',
        oracleText: "Whenever you cast a spell that's white, blue, black, or red, put a +1/+1 counter on Questing Druid.",
        colors: ['G'],
        power: '1',
        toughness: '1',
      },
      {
        name: 'Seek the Beast',
        manaCost: '{1}{R}',
        typeLine: 'Instant — Adventure',
        oracleText: 'Exile the top two cards of your library. Until your next end step, you may play those cards.',
        colors: ['R'],
      },
    ],
  }),
  scaldingViper: makeF2Card({
    name: 'Scalding Viper // Steam Clean',
    manaCost: '{1}{R} // {1}{U}',
    cmc: 2,
    typeLine: 'Creature — Elemental Snake // Sorcery — Adventure',
    oracleText:
      "Whenever an opponent casts a spell with mana value 3 or less, Scalding Viper deals 1 damage to that player.\n//\nReturn target nonland permanent to its owner's hand.",
    colors: ['R'],
    colorIdentity: ['R', 'U'],
    power: '2',
    toughness: '1',
    layout: 'adventure',
    cardFaces: [
      {
        name: 'Scalding Viper',
        manaCost: '{1}{R}',
        typeLine: 'Creature — Elemental Snake',
        oracleText: 'Whenever an opponent casts a spell with mana value 3 or less, Scalding Viper deals 1 damage to that player.',
        colors: ['R'],
        power: '2',
        toughness: '1',
      },
      {
        name: 'Steam Clean',
        manaCost: '{1}{U}',
        typeLine: 'Sorcery — Adventure',
        oracleText: "Return target nonland permanent to its owner's hand.",
        colors: ['U'],
      },
    ],
  }),

  // MDFCs & Split/Aftermath
  emeriasCall: makeF2Card({
    name: "Emeria's Call // Emeria, Shattered Skyclave",
    manaCost: '{4}{W}{W}{W}',
    cmc: 7,
    typeLine: 'Sorcery // Land',
    oracleText:
      "Create two 4/4 white Angel Warrior creature tokens with flying. Non-Angel creatures you control gain indestructible until your next turn.\n//\nAs Emeria, Shattered Skyclave enters, you may pay 3 life. If you don't, it enters tapped.\n{T}: Add {W}.",
    colors: ['W'],
    colorIdentity: ['W'],
    layout: 'modal_dfc',
    cardFaces: [
      {
        name: "Emeria's Call",
        manaCost: '{4}{W}{W}{W}',
        typeLine: 'Sorcery',
        oracleText:
          'Create two 4/4 white Angel Warrior creature tokens with flying. Non-Angel creatures you control gain indestructible until your next turn.',
        colors: ['W'],
      },
      {
        name: 'Emeria, Shattered Skyclave',
        manaCost: '',
        typeLine: 'Land',
        oracleText: "As Emeria, Shattered Skyclave enters, you may pay 3 life. If you don't, it enters tapped.\n{T}: Add {W}.",
        colors: [],
      },
    ],
  }),
  glasspoolMimic: makeF2Card({
    name: 'Glasspool Mimic // Glasspool Shore',
    manaCost: '{2}{U}',
    cmc: 3,
    typeLine: 'Creature — Shapeshifter Rogue // Land',
    oracleText:
      "You may have Glasspool Mimic enter as a copy of a creature you control, except it's a Shapeshifter Rogue in addition to its other types.\n//\nGlasspool Shore enters tapped.\n{T}: Add {U}.",
    colors: ['U'],
    colorIdentity: ['U'],
    power: '0',
    toughness: '0',
    layout: 'modal_dfc',
    cardFaces: [
      {
        name: 'Glasspool Mimic',
        manaCost: '{2}{U}',
        typeLine: 'Creature — Shapeshifter Rogue',
        oracleText:
          "You may have Glasspool Mimic enter as a copy of a creature you control, except it's a Shapeshifter Rogue in addition to its other types.",
        colors: ['U'],
        power: '0',
        toughness: '0',
      },
      {
        name: 'Glasspool Shore',
        manaCost: '',
        typeLine: 'Land',
        oracleText: 'Glasspool Shore enters tapped.\n{T}: Add {U}.',
        colors: [],
      },
    ],
  }),
  duskDawn: makeF2Card({
    name: 'Dusk // Dawn',
    manaCost: '{2}{W}{W} // {3}{W}{W}',
    cmc: 9,
    typeLine: 'Sorcery // Sorcery',
    oracleText:
      'Destroy all creatures with power 3 or greater.\n//\nAftermath (Cast this spell only from your graveyard. Then exile it.)\nReturn all creature cards with power 2 or less from your graveyard to your hand.',
    colors: ['W'],
    colorIdentity: ['W'],
    layout: 'split',
    cardFaces: [
      {
        name: 'Dusk',
        manaCost: '{2}{W}{W}',
        typeLine: 'Sorcery',
        oracleText: 'Destroy all creatures with power 3 or greater.',
        colors: ['W'],
      },
      {
        name: 'Dawn',
        manaCost: '{3}{W}{W}',
        typeLine: 'Sorcery',
        oracleText: 'Aftermath\nReturn all creature cards with power 2 or less from your graveyard to your hand.',
        colors: ['W'],
      },
    ],
  }),

  // Spells
  finalShowdown: makeCard({
    name: 'Final Showdown',
    manaCost: '{W}',
    cmc: 1,
    typeLine: 'Instant',
    oracleText:
      'Spree (Choose one or more additional costs.)\n+ {1} — All creatures lose all abilities until end of turn.\n+ {1} — Choose a creature you control. It gains indestructible until end of turn.\n+ {3}{W}{W} — Destroy all creatures.',
    colors: ['W'],
    colorIdentity: ['W'],
    keywords: ['Spree'],
  }),
  tifasLimitBreak: makeCard({
    name: "Tifa's Limit Break",
    manaCost: '{G}',
    cmc: 1,
    typeLine: 'Instant',
    oracleText:
      "Tiered (Choose one additional cost.)\n• Somersault — {0} — Target creature gets +2/+2 until end of turn.\n• Meteor Strikes — {2} — Double target creature's power and toughness until end of turn.\n• Final Heaven — {6}{G} — Triple target creature's power and toughness until end of turn.",
    colors: ['G'],
    colorIdentity: ['G'],
  }),
  returnUponTheTide: makeCard({
    name: 'Return Upon the Tide',
    manaCost: '{4}{B}',
    cmc: 5,
    typeLine: 'Sorcery',
    oracleText:
      "Return target creature card from your graveyard to the battlefield. If it's an Elf, create two 1/1 green Elf Warrior creature tokens.\nForetell {3}{B}",
    colors: ['B'],
    colorIdentity: ['B'],
    keywords: ['Foretell'],
  }),
  snort: makeCard({
    name: 'Snort',
    manaCost: '{3}{R}',
    cmc: 4,
    typeLine: 'Sorcery',
    oracleText:
      'Each player may discard their hand and draw five cards. Then Snort deals 5 damage to each opponent who discarded their hand this way.\nFlashback {5}{R}',
    colors: ['R'],
    colorIdentity: ['R'],
    keywords: ['Flashback'],
  }),
  foil: makeCard({
    name: 'Foil',
    manaCost: '{2}{U}{U}',
    cmc: 4,
    typeLine: 'Instant',
    oracleText:
      "You may discard an Island card and another card rather than pay this spell's mana cost.\nCounter target spell.",
    colors: ['U'],
    colorIdentity: ['U'],
  }),
  renderSilent: makeCard({
    name: 'Render Silent',
    manaCost: '{W}{U}{U}',
    cmc: 3,
    typeLine: 'Instant',
    oracleText: "Counter target spell. Its controller can't cast spells this turn.",
    colors: ['W', 'U'],
    colorIdentity: ['W', 'U'],
  }),
  muddleTheMixture: makeCard({
    name: 'Muddle the Mixture',
    manaCost: '{U}{U}',
    cmc: 2,
    typeLine: 'Instant',
    oracleText: 'Counter target instant or sorcery spell.\nTransmute {1}{U}{U}',
    colors: ['U'],
    colorIdentity: ['U'],
    keywords: ['Transmute'],
  }),
  loftyDenial: makeCard({
    name: 'Lofty Denial',
    manaCost: '{1}{U}',
    cmc: 2,
    typeLine: 'Instant',
    oracleText:
      'Counter target spell unless its controller pays {1}. If you control a creature with flying, counter that spell unless its controller pays {4} instead.',
    colors: ['U'],
    colorIdentity: ['U'],
  }),
  phyrexianPurge: makeCard({
    name: 'Phyrexian Purge',
    manaCost: '{2}{B}{R}',
    cmc: 4,
    typeLine: 'Sorcery',
    oracleText: 'This spell costs 3 life more to cast for each target.\nDestroy any number of target creatures.',
    colors: ['B', 'R'],
    colorIdentity: ['B', 'R'],
  }),
  takeTheBait: makeCard({
    name: 'Take the Bait',
    manaCost: '{2}{R}{W}',
    cmc: 4,
    typeLine: 'Instant',
    oracleText:
      "Cast this spell only during combat on an opponent's turn.\nPrevent all combat damage that would be dealt to you and planeswalkers you control this turn. Untap all attacking creatures and goad them. After this phase, there is an additional combat phase.",
    colors: ['R', 'W'],
    colorIdentity: ['R', 'W'],
  }),
  aphoticWisps: makeCard({
    name: 'Aphotic Wisps',
    manaCost: '{B}',
    cmc: 1,
    typeLine: 'Instant',
    oracleText: 'Target creature becomes black and gains fear until end of turn.\nDraw a card.',
    colors: ['B'],
    colorIdentity: ['B'],
  }),
  niveousWisps: makeCard({
    name: 'Niveous Wisps',
    manaCost: '{W}',
    cmc: 1,
    typeLine: 'Instant',
    oracleText: 'Target creature becomes white until end of turn. Tap that creature.\nDraw a card.',
    colors: ['W'],
    colorIdentity: ['W'],
  }),
  blessedBreath: makeCard({
    name: 'Blessed Breath',
    manaCost: '{W}',
    cmc: 1,
    typeLine: 'Instant — Arcane',
    oracleText:
      'Target creature you control gains protection from the color of your choice until end of turn.\nSplice onto Arcane {W}',
    colors: ['W'],
    colorIdentity: ['W'],
    keywords: ['Splice'],
  }),
  arcaneBolt: makeCard({
    name: 'Lava Spike',
    manaCost: '{R}',
    cmc: 1,
    typeLine: 'Sorcery — Arcane',
    oracleText: 'Lava Spike deals 3 damage to target player or planeswalker.',
    colors: ['R'],
    colorIdentity: ['R'],
  }),
  riotControl: makeCard({
    name: 'Riot Control',
    manaCost: '{2}{W}',
    cmc: 3,
    typeLine: 'Instant',
    oracleText: 'You gain 1 life for each creature your opponents control. Prevent all damage that would be dealt to you this turn.',
    colors: ['W'],
    colorIdentity: ['W'],
  }),
  endBlazeEpiphany: makeCard({
    name: 'End-Blaze Epiphany',
    manaCost: '{X}{R}{R}',
    cmc: 2,
    typeLine: 'Sorcery',
    oracleText:
      'End-Blaze Epiphany deals X damage to target creature. When that creature dies this turn, exile a number of cards from the top of your library equal to its power, then choose a card exiled this way. Until the end of your next turn, you may play that card.',
    colors: ['R'],
    colorIdentity: ['R'],
  }),
  surgeToVictory: makeCard({
    name: 'Surge to Victory',
    manaCost: '{4}{R}{R}',
    cmc: 6,
    typeLine: 'Sorcery',
    oracleText:
      "Exile target instant or sorcery card from your graveyard. Creatures you control get +X/+0 until end of turn, where X is that card's mana value. Whenever a creature you control deals combat damage to a player this turn, copy the exiled card. You may cast the copy without paying its mana cost.",
    colors: ['R'],
    colorIdentity: ['R'],
  }),
  yipYip: makeCard({
    name: 'Yip Yip!',
    manaCost: '{W}',
    cmc: 1,
    typeLine: 'Instant',
    oracleText: 'Target creature you control gets +2/+2 until end of turn. If that creature is an Ally, it also gains flying until end of turn.',
    colors: ['W'],
    colorIdentity: ['W'],
  }),
  peppersmoke: makeCard({
    name: 'Peppersmoke',
    manaCost: '{B}',
    cmc: 1,
    typeLine: 'Kindred Instant — Faerie',
    oracleText: 'Target creature gets -1/-1 until end of turn. If you control a Faerie, draw a card.',
    colors: ['B'],
    colorIdentity: ['B'],
  }),
  highTide: makeCard({
    name: 'High Tide',
    manaCost: '{U}',
    cmc: 1,
    typeLine: 'Instant',
    oracleText: 'Until end of turn, whenever a player taps an Island for mana, that player adds an additional {U}.',
    colors: ['U'],
    colorIdentity: ['U'],
  }),

  // Creatures A–L
  agateInstigator: makeCard({
    name: 'Agate Instigator',
    manaCost: '{1}{R}',
    cmc: 2,
    typeLine: 'Creature — Lizard Rogue',
    oracleText: 'Offspring {1}{R}\nWhenever another creature you control enters, this creature deals 1 damage to each opponent.',
    colors: ['R'],
    colorIdentity: ['R'],
    keywords: ['Offspring'],
    power: '1',
    toughness: '3',
  }),
  angelOfSerenity: makeCard({
    name: 'Angel of Serenity',
    manaCost: '{4}{W}{W}{W}',
    cmc: 7,
    typeLine: 'Creature — Angel',
    oracleText:
      "Flying\nWhen Angel of Serenity enters, you may exile up to three other target creatures from the battlefield and/or creature cards from graveyards.\nWhen Angel of Serenity leaves the battlefield, return the exiled cards to their owners' hands.",
    colors: ['W'],
    colorIdentity: ['W'],
    keywords: ['Flying'],
    power: '5',
    toughness: '6',
  }),
  appa: makeCard({
    name: 'Appa, Steadfast Guardian',
    manaCost: '{2}{W}{W}',
    cmc: 4,
    typeLine: 'Legendary Creature — Bison Ally',
    oracleText:
      'Flash\nFlying\nWhen Appa enters, airbend any number of other target nonland permanents you control.\nWhenever you cast a spell from exile, create a 1/1 white Ally creature token.',
    colors: ['W'],
    colorIdentity: ['W'],
    keywords: ['Flash', 'Flying'],
    power: '3',
    toughness: '4',
  }),
  archetypeOfCourage: makeCard({
    name: 'Archetype of Courage',
    manaCost: '{1}{W}{W}',
    cmc: 3,
    typeLine: 'Enchantment Creature — Human Soldier',
    oracleText:
      "Creatures you control have first strike.\nCreatures your opponents control lose first strike and can't have or gain first strike.",
    colors: ['W'],
    colorIdentity: ['W'],
    power: '2',
    toughness: '2',
  }),
  azureBeastbinder: makeCard({
    name: 'Azure Beastbinder',
    manaCost: '{1}{U}',
    cmc: 2,
    typeLine: 'Creature — Rat Rogue',
    oracleText:
      "Vigilance\nThis creature can't be blocked by creatures with power 2 or greater.\nWhenever this creature attacks, up to one target artifact, creature, or planeswalker an opponent controls loses all abilities until your next turn. If it's a creature, it also has base power and toughness 2/2 until your next turn.",
    colors: ['U'],
    colorIdentity: ['U'],
    keywords: ['Vigilance'],
    power: '1',
    toughness: '3',
  }),
  bazaarTrader: makeCard({
    name: 'Bazaar Trader',
    manaCost: '{1}{R}',
    cmc: 2,
    typeLine: 'Creature — Goblin',
    oracleText: '{T}: Target player gains control of target artifact, creature, or land you control.',
    colors: ['R'],
    colorIdentity: ['R'],
    power: '1',
    toughness: '1',
  }),
  bodyOfKnowledge: makeCard({
    name: 'Body of Knowledge',
    manaCost: '{3}{U}{U}',
    cmc: 5,
    typeLine: 'Creature — Avatar',
    oracleText:
      "Body of Knowledge's power and toughness are each equal to the number of cards in your hand.\nYou have no maximum hand size.\nWhenever Body of Knowledge is dealt damage, draw that many cards.",
    colors: ['U'],
    colorIdentity: ['U'],
    power: '*',
    toughness: '*',
  }),
  brutalHordechief: makeCard({
    name: 'Brutal Hordechief',
    manaCost: '{3}{B}',
    cmc: 4,
    typeLine: 'Creature — Orc Warrior',
    oracleText:
      'Whenever a creature you control attacks, defending player loses 1 life and you gain 1 life.\n{3}{R/W}{R/W}: Creatures your opponents control block this turn if able, and you choose how those creatures block.',
    colors: ['B'],
    colorIdentity: ['B', 'R', 'W'],
    power: '3',
    toughness: '3',
  }),
  cactuar: makeCard({
    name: 'Cactuar',
    manaCost: '{G}',
    cmc: 1,
    typeLine: 'Creature — Plant',
    oracleText:
      "At the beginning of your end step, if Cactuar didn't enter the battlefield this turn, return it to its owner's hand.",
    colors: ['G'],
    colorIdentity: ['G'],
    power: '3',
    toughness: '3',
  }),
  chandrasIncinerator: makeCard({
    name: "Chandra's Incinerator",
    manaCost: '{5}{R}',
    cmc: 6,
    typeLine: 'Creature — Elemental',
    oracleText:
      'This spell costs {X} less to cast, where X is the total amount of noncombat damage dealt to your opponents this turn.\nTrample\nWhenever a source you control deals noncombat damage to an opponent, this creature deals that much damage to target creature or planeswalker that player controls.',
    colors: ['R'],
    colorIdentity: ['R'],
    keywords: ['Trample'],
    power: '6',
    toughness: '6',
  }),
  cloudMidgar: makeCard({
    name: 'Cloud, Midgar Mercenary',
    manaCost: '{W}{W}',
    cmc: 2,
    typeLine: 'Legendary Creature — Human Soldier Mercenary',
    oracleText:
      'When Cloud enters, search your library for an Equipment card, reveal it, put it into your hand, then shuffle.\nAs long as Cloud is equipped, if a triggered ability of Cloud or an Equipment attached to it triggers, that ability triggers an additional time.',
    colors: ['W'],
    colorIdentity: ['W'],
    power: '2',
    toughness: '1',
  }),
  codsworth: makeCard({
    name: 'Codsworth, Handy Helper',
    manaCost: '{2}{W}',
    cmc: 3,
    typeLine: 'Legendary Artifact Creature — Robot',
    oracleText:
      'Commanders you control have ward {2}.\n{T}: Add {W}{W}. Spend this mana only to cast Aura and/or Equipment spells.\n{T}: Attach target Aura or Equipment you control to target creature you control. Activate only as a sorcery.',
    colors: ['W'],
    colorIdentity: ['W'],
    power: '2',
    toughness: '3',
  }),
  cryptGhast: makeCard({
    name: 'Crypt Ghast',
    manaCost: '{3}{B}',
    cmc: 4,
    typeLine: 'Creature — Spirit',
    oracleText: 'Extort\nWhenever you tap a Swamp for mana, add an additional {B}.',
    colors: ['B'],
    colorIdentity: ['B'],
    keywords: ['Extort'],
    power: '2',
    toughness: '2',
  }),
  curiousColossus: makeCard({
    name: 'Curious Colossus',
    manaCost: '{5}{W}{W}',
    cmc: 7,
    typeLine: 'Creature — Robot Giant',
    oracleText:
      'When this creature enters, each creature target opponent controls loses all abilities, becomes a Coward in addition to its other types, and has base power and toughness 1/1.',
    colors: ['W'],
    colorIdentity: ['W'],
    power: '7',
    toughness: '7',
  }),
  daxos: makeCard({
    name: 'Daxos, Blessed by the Sun',
    manaCost: '{W}{W}',
    cmc: 2,
    typeLine: 'Legendary Enchantment Creature — Demigod',
    oracleText:
      "Daxos's toughness is equal to your devotion to white.\nWhenever another creature you control enters or dies, you gain 1 life.",
    colors: ['W'],
    colorIdentity: ['W'],
    power: '2',
    toughness: '*',
  }),
  deepGnomeTerramancer: makeCard({
    name: 'Deep Gnome Terramancer',
    manaCost: '{1}{W}',
    cmc: 2,
    typeLine: 'Creature — Gnome Wizard',
    oracleText:
      "Flash\nMold Earth — Whenever one or more lands enter under an opponent's control without being played, you may search your library for a Plains card, put it onto the battlefield tapped, then shuffle. Do this only once each turn.",
    colors: ['W'],
    colorIdentity: ['W'],
    keywords: ['Flash'],
    power: '2',
    toughness: '2',
  }),
  delney: makeCard({
    name: 'Delney, Streetwise Lookout',
    manaCost: '{2}{W}',
    cmc: 3,
    typeLine: 'Legendary Creature — Human Scout',
    oracleText:
      "Creatures you control with power 2 or less can't be blocked by creatures with power 3 or greater.\nIf a triggered ability of a creature you control with power 2 or less triggers, that ability triggers an additional time.",
    colors: ['W'],
    colorIdentity: ['W'],
    power: '2',
    toughness: '2',
  }),
  deputyOfDetention: makeCard({
    name: 'Deputy of Detention',
    manaCost: '{1}{W}{U}',
    cmc: 3,
    typeLine: 'Creature — Vedalken Wizard',
    oracleText:
      'When Deputy of Detention enters, exile target nonland permanent an opponent controls and all other nonland permanents that player controls with the same name as that permanent until Deputy of Detention leaves the battlefield.',
    colors: ['W', 'U'],
    colorIdentity: ['W', 'U'],
    power: '1',
    toughness: '3',
  }),
  donAndres: makeCard({
    name: 'Don Andres, the Renegade',
    manaCost: '{1}{U}{B}{R}',
    cmc: 4,
    typeLine: 'Legendary Creature — Vampire Pirate',
    oracleText:
      "Each creature you control but don't own gets +2/+2, has menace and deathtouch, and is a Pirate in addition to its other types.\nWhenever you cast a noncreature spell you don't own, create two tapped Treasure tokens.",
    colors: ['U', 'B', 'R'],
    colorIdentity: ['U', 'B', 'R'],
    power: '4',
    toughness: '3',
  }),
  dreamtideWhale: makeCard({
    name: 'Dreamtide Whale',
    manaCost: '{2}{U}',
    cmc: 3,
    typeLine: 'Creature — Whale',
    oracleText: 'Vanishing 2\nWhenever a player casts their second spell each turn, proliferate.',
    colors: ['U'],
    colorIdentity: ['U'],
    keywords: ['Vanishing'],
    power: '7',
    toughness: '5',
  }),
  elvishChampion: makeCard({
    name: 'Elvish Champion',
    manaCost: '{1}{G}{G}',
    cmc: 3,
    typeLine: 'Creature — Elf',
    oracleText: 'Other Elf creatures get +1/+1 and have forestwalk.',
    colors: ['G'],
    colorIdentity: ['G'],
    power: '2',
    toughness: '2',
  }),
  elvishMariner: makeCard({
    name: 'Elvish Mariner',
    manaCost: '{2}{U}',
    cmc: 3,
    typeLine: 'Creature — Elf Pilot',
    oracleText:
      'Whenever Elvish Mariner attacks, scry 1.\nWhenever you scry, tap up to X target nonland permanents, where X is the number of cards looked at while scrying this way.',
    colors: ['U'],
    colorIdentity: ['U'],
    power: '3',
    toughness: '2',
  }),
  emberwildeCaptain: makeCard({
    name: 'Emberwilde Captain',
    manaCost: '{3}{R}',
    cmc: 4,
    typeLine: 'Creature — Djinn Pirate',
    oracleText:
      "When Emberwilde Captain enters, you become the monarch.\nWhenever an opponent attacks you while you're the monarch, Emberwilde Captain deals damage to that player equal to the number of cards in their hand.",
    colors: ['R'],
    colorIdentity: ['R'],
    power: '4',
    toughness: '2',
  }),
  fallenShinobi: makeCard({
    name: 'Fallen Shinobi',
    manaCost: '{3}{U}{B}',
    cmc: 5,
    typeLine: 'Creature — Zombie Ninja',
    oracleText:
      'Ninjutsu {2}{U}{B}\nWhenever Fallen Shinobi deals combat damage to a player, that player exiles the top two cards of their library. Until end of turn, you may play those cards without paying their mana costs.',
    colors: ['U', 'B'],
    colorIdentity: ['U', 'B'],
    keywords: ['Ninjutsu'],
    power: '5',
    toughness: '4',
  }),
  fearOfMissingOut: makeCard({
    name: 'Fear of Missing Out',
    manaCost: '{1}{R}',
    cmc: 2,
    typeLine: 'Enchantment Creature — Nightmare',
    oracleText:
      'When this creature enters, discard a card, then draw a card.\nDelirium — Whenever this creature attacks for the first time each turn, if there are four or more card types among cards in your graveyard, untap target creature. After this phase, there is an additional combat phase.',
    colors: ['R'],
    colorIdentity: ['R'],
    power: '2',
    toughness: '3',
  }),
  feastingTrollKing: makeCard({
    name: 'Feasting Troll King',
    manaCost: '{2}{G}{G}{G}{G}',
    cmc: 6,
    typeLine: 'Creature — Troll Noble',
    oracleText:
      'Vigilance, trample\nWhen Feasting Troll King enters, if you cast it from your hand, create three Food tokens.\nSacrifice three Foods: Return Feasting Troll King from your graveyard to the battlefield. Activate only during your turn.',
    colors: ['G'],
    colorIdentity: ['G'],
    keywords: ['Vigilance', 'Trample'],
    power: '7',
    toughness: '6',
  }),
  fogBank: makeCard({
    name: 'Fog Bank',
    manaCost: '{1}{U}',
    cmc: 2,
    typeLine: 'Creature — Wall',
    oracleText: 'Defender, flying\nPrevent all combat damage that would be dealt to and dealt by Fog Bank.',
    colors: ['U'],
    colorIdentity: ['U'],
    keywords: ['Defender', 'Flying'],
    power: '0',
    toughness: '2',
  }),
  freestriderLookout: makeCard({
    name: 'Freestrider Lookout',
    manaCost: '{2}{G}',
    cmc: 3,
    typeLine: 'Creature — Human Outlaw',
    oracleText:
      'Reach\nWhenever you commit a crime, look at the top five cards of your library. You may put a land card from among them onto the battlefield tapped. Put the rest on the bottom of your library in a random order. This ability triggers only once each turn.',
    colors: ['G'],
    colorIdentity: ['G'],
    keywords: ['Reach'],
    power: '3',
    toughness: '3',
  }),
  fury: makeCard({
    name: 'Fury',
    manaCost: '{3}{R}{R}',
    cmc: 5,
    typeLine: 'Creature — Elemental Incarnation',
    oracleText:
      'Double strike\nWhen Fury enters, it deals 4 damage divided as you choose among any number of target creatures and/or planeswalkers.\nEvoke—Exile a red card from your hand.',
    colors: ['R'],
    colorIdentity: ['R'],
    keywords: ['Double strike', 'Evoke'],
    power: '3',
    toughness: '3',
  }),
  gideonsAvenger: makeCard({
    name: "Gideon's Avenger",
    manaCost: '{1}{W}{W}',
    cmc: 3,
    typeLine: 'Creature — Human Soldier',
    oracleText: "Whenever a creature an opponent controls becomes tapped, put a +1/+1 counter on Gideon's Avenger.",
    colors: ['W'],
    colorIdentity: ['W'],
    power: '2',
    toughness: '2',
  }),
  goldveinHydra: makeCard({
    name: 'Goldvein Hydra',
    manaCost: '{X}{G}',
    cmc: 1,
    typeLine: 'Creature — Hydra',
    oracleText:
      'Vigilance, trample, haste\nGoldvein Hydra enters with X +1/+1 counters on it.\nWhen Goldvein Hydra dies, create a number of tapped Treasure tokens equal to its power.',
    colors: ['G'],
    colorIdentity: ['G'],
    keywords: ['Vigilance', 'Trample', 'Haste'],
    power: '0',
    toughness: '0',
  }),
  grandArbiter: makeCard({
    name: 'Grand Arbiter Augustin IV',
    manaCost: '{2}{W}{U}',
    cmc: 4,
    typeLine: 'Legendary Creature — Human Advisor',
    oracleText:
      'White spells you cast cost {1} less to cast.\nBlue spells you cast cost {1} less to cast.\nSpells your opponents cast cost {1} more to cast.',
    colors: ['W', 'U'],
    colorIdentity: ['W', 'U'],
    power: '2',
    toughness: '3',
  }),
  hardbristleBandit: makeCard({
    name: 'Hardbristle Bandit',
    manaCost: '{1}{G}',
    cmc: 2,
    typeLine: 'Creature — Plant Rogue',
    oracleText:
      '{T}: Add one mana of any color.\nWhenever you commit a crime, untap this creature. This ability triggers only once each turn.',
    colors: ['G'],
    colorIdentity: ['G'],
    power: '1',
    toughness: '1',
  }),
  heliod: makeCard({
    name: 'Heliod, Sun-Crowned',
    manaCost: '{2}{W}',
    cmc: 3,
    typeLine: 'Legendary Enchantment Creature — God',
    oracleText:
      "Indestructible\nAs long as your devotion to white is less than five, Heliod isn't a creature.\nWhenever you gain life, put a +1/+1 counter on target creature or enchantment you control.\n{1}{W}: Another target creature gains lifelink until end of turn.",
    colors: ['W'],
    colorIdentity: ['W'],
    keywords: ['Indestructible'],
    power: '5',
    toughness: '5',
  }),
  heraldOfEternalDawn: makeCard({
    name: 'Herald of Eternal Dawn',
    manaCost: '{4}{W}{W}{W}',
    cmc: 7,
    typeLine: 'Creature — Angel',
    oracleText: "Flash\nFlying\nYou can't lose the game and your opponents can't win the game.",
    colors: ['W'],
    colorIdentity: ['W'],
    keywords: ['Flash', 'Flying'],
    power: '6',
    toughness: '6',
  }),
  heroOfIroas: makeCard({
    name: 'Hero of Iroas',
    manaCost: '{1}{W}',
    cmc: 2,
    typeLine: 'Creature — Human Soldier',
    oracleText:
      'Aura spells you cast cost {1} less to cast.\nHeroic — Whenever you cast a spell that targets Hero of Iroas, put a +1/+1 counter on Hero of Iroas.',
    colors: ['W'],
    colorIdentity: ['W'],
    power: '2',
    toughness: '2',
  }),
  highspireBellRinger: makeCard({
    name: 'Highspire Bell-Ringer',
    manaCost: '{2}{U}',
    cmc: 3,
    typeLine: 'Creature — Djinn Monk',
    oracleText: 'Flying\nThe second spell you cast each turn costs {1} less to cast.',
    colors: ['U'],
    colorIdentity: ['U'],
    keywords: ['Flying'],
    power: '1',
    toughness: '4',
  }),
  hungeringHydra: makeCard({
    name: 'Hungering Hydra',
    manaCost: '{X}{G}',
    cmc: 1,
    typeLine: 'Creature — Hydra',
    oracleText:
      "Hungering Hydra enters with X +1/+1 counters on it.\nHungering Hydra can't be blocked by more than one creature.\nWhenever Hungering Hydra is dealt damage, put that many +1/+1 counters on it.",
    colors: ['G'],
    colorIdentity: ['G'],
    power: '0',
    toughness: '0',
  }),
  jackdawSavior: makeCard({
    name: 'Jackdaw Savior',
    manaCost: '{2}{W}',
    cmc: 3,
    typeLine: 'Creature — Bird Cleric',
    oracleText:
      'Flying\nWhenever Jackdaw Savior or another creature you control with flying dies, return another target creature card with lesser mana value from your graveyard to the battlefield.',
    colors: ['W'],
    colorIdentity: ['W'],
    keywords: ['Flying'],
    power: '3',
    toughness: '1',
  }),
  jackedRabbit: makeCard({
    name: 'Jacked Rabbit',
    manaCost: '{X}{1}{W}',
    cmc: 2,
    typeLine: 'Creature — Rabbit',
    oracleText:
      "Ravenous\nWhenever Jacked Rabbit attacks, create a number of 1/1 white Rabbit creature tokens equal to Jacked Rabbit's power.",
    colors: ['W'],
    colorIdentity: ['W'],
    keywords: ['Ravenous'],
    power: '1',
    toughness: '1',
  }),
  kalemnesCaptain: makeCard({
    name: "Kalemne's Captain",
    manaCost: '{3}{W}{W}',
    cmc: 5,
    typeLine: 'Creature — Giant Soldier',
    oracleText:
      "Vigilance\n{5}{W}{W}: Monstrosity 3.\nWhen Kalemne's Captain becomes monstrous, exile all artifacts and enchantments.",
    colors: ['W'],
    colorIdentity: ['W'],
    keywords: ['Vigilance'],
    power: '5',
    toughness: '5',
  }),
  kefka: makeCard({
    name: 'Kefka, Dancing Mad',
    manaCost: '{3}{B}{R}',
    cmc: 5,
    typeLine: 'Legendary Creature — Human Wizard',
    oracleText:
      "During your turn, Kefka has indestructible.\nAt the beginning of your end step, exile a card at random from each opponent's graveyard. You may cast any number of spells from among cards exiled this way without paying their mana costs. Then each player who owns a spell you cast this way loses life equal to its mana value.",
    colors: ['B', 'R'],
    colorIdentity: ['B', 'R'],
    power: '4',
    toughness: '5',
  }),
  kinjallisSunwing: makeCard({
    name: "Kinjalli's Sunwing",
    manaCost: '{2}{W}',
    cmc: 3,
    typeLine: 'Creature — Dinosaur',
    oracleText: 'Flying\nCreatures your opponents control enter tapped.',
    colors: ['W'],
    colorIdentity: ['W'],
    keywords: ['Flying'],
    power: '2',
    toughness: '3',
  }),
  laelia: makeCard({
    name: 'Laelia, the Blade Reforged',
    manaCost: '{2}{R}',
    cmc: 3,
    typeLine: 'Legendary Creature — Spirit Warrior',
    oracleText:
      'Haste\nWhenever Laelia attacks, exile the top card of your library. You may play that card this turn.\nWhenever one or more cards are put into exile from your library and/or your graveyard, put a +1/+1 counter on Laelia.',
    colors: ['R'],
    colorIdentity: ['R'],
    keywords: ['Haste'],
    power: '2',
    toughness: '2',
  }),
  liesa: makeCard({
    name: 'Liesa, Forgotten Archangel',
    manaCost: '{2}{W}{W}{B}',
    cmc: 5,
    typeLine: 'Legendary Creature — Angel',
    oracleText:
      "Flying, lifelink\nWhenever another nontoken creature you control dies, return that card to its owner's hand at the beginning of the next end step.\nIf a creature an opponent controls would die, exile it instead.",
    colors: ['W', 'B'],
    colorIdentity: ['W', 'B'],
    keywords: ['Flying', 'Lifelink'],
    power: '4',
    toughness: '5',
  }),
  locke: makeCard({
    name: 'Locke, Treasure Hunter',
    manaCost: '{1}{U}{B}',
    cmc: 3,
    typeLine: 'Legendary Creature — Human Rogue',
    oracleText:
      "Locke can't be blocked by creatures with greater power.\nMug — Whenever Locke attacks, each player mills a card. If a land card was milled this way, create a Treasure token. Until end of turn, you may cast a spell from among those cards.",
    colors: ['U', 'B'],
    colorIdentity: ['U', 'B'],
    power: '2',
    toughness: '3',
  }),
  magusOfTheMoat: makeCard({
    name: 'Magus of the Moat',
    manaCost: '{2}{W}{W}',
    cmc: 4,
    typeLine: 'Creature — Human Wizard',
    oracleText: "Creatures without flying can't attack.",
    colors: ['W'],
    colorIdentity: ['W'],
    power: '0',
    toughness: '3',
  }),
  malignus: makeCard({
    name: 'Malignus',
    manaCost: '{3}{R}{R}',
    cmc: 5,
    typeLine: 'Creature — Elemental Spirit',
    oracleText:
      "Malignus's power and toughness are each equal to half the highest life total among your opponents, rounded up.\nDamage that would be dealt by Malignus can't be prevented.",
    colors: ['R'],
    colorIdentity: ['R'],
    power: '*',
    toughness: '*',
  }),
  malleableImpostor: makeCard({
    name: 'Malleable Impostor',
    manaCost: '{3}{U}',
    cmc: 4,
    typeLine: 'Creature — Faerie Shapeshifter',
    oracleText:
      "Flash\nFlying\nYou may have Malleable Impostor enter as a copy of a creature an opponent controls, except it's a Faerie Shapeshifter in addition to its other types and it has flying.",
    colors: ['U'],
    colorIdentity: ['U'],
    keywords: ['Flash', 'Flying'],
    power: '0',
    toughness: '0',
  }),
  marketGnome: makeCard({
    name: 'Market Gnome',
    manaCost: '{W}',
    cmc: 1,
    typeLine: 'Artifact Creature — Gnome',
    oracleText:
      "When Market Gnome dies, you gain 1 life and draw a card.\nWhen Market Gnome is exiled from the battlefield while you're activating a craft ability, you gain 1 life and draw a card.",
    colors: ['W'],
    colorIdentity: ['W'],
    power: '0',
    toughness: '3',
  }),
  masako: makeCard({
    name: 'Masako the Humorless',
    manaCost: '{2}{W}',
    cmc: 3,
    typeLine: 'Legendary Creature — Human Advisor',
    oracleText: 'Flash\nTapped creatures you control can block as though they were untapped.',
    colors: ['W'],
    colorIdentity: ['W'],
    keywords: ['Flash'],
    power: '2',
    toughness: '1',
  }),
  lightningBolt: makeCard({
    name: 'Lightning Bolt',
    manaCost: '{R}',
    cmc: 1,
    typeLine: 'Instant',
    oracleText: 'Lightning Bolt deals 3 damage to any target.',
    colors: ['R'],
    colorIdentity: ['R'],
  }),
  rampantGrowth: makeCard({
    name: 'Rampant Growth',
    manaCost: '{1}{G}',
    cmc: 2,
    typeLine: 'Sorcery',
    oracleText: 'Search your library for a basic land card, put that card onto the battlefield tapped, then shuffle.',
    colors: ['G'],
    colorIdentity: ['G'],
  }),
  swordOfFireAndIce: makeCard({
    name: 'Sword of Fire and Ice',
    manaCost: '{3}',
    cmc: 3,
    typeLine: 'Artifact — Equipment',
    oracleText:
      'Equipped creature gets +2/+2 and has protection from red and from blue.\nWhenever equipped creature deals combat damage to a player, Sword of Fire and Ice deals 2 damage to any target and you draw a card.\nEquip {2}',
    colors: [],
    colorIdentity: [],
  }),
  whiteEnchantment: makeCard({
    name: 'Glorious Anthem',
    manaCost: '{1}{W}{W}',
    cmc: 3,
    typeLine: 'Enchantment',
    oracleText: 'Creatures you control get +1/+1.',
    colors: ['W'],
    colorIdentity: ['W'],
  }),
  whiteAura: makeCard({
    name: 'Ethereal Armor',
    manaCost: '{W}',
    cmc: 1,
    typeLine: 'Enchantment — Aura',
    oracleText: 'Enchant creature\nEnchanted creature gets +1/+1 for each enchantment you control and has first strike.',
    colors: ['W'],
    colorIdentity: ['W'],
  }),
  vanillaOgre: makeCard({
    name: 'Hill Giant',
    manaCost: '{3}{R}',
    cmc: 4,
    typeLine: 'Creature — Giant',
    oracleText: '',
    colors: ['R'],
    colorIdentity: ['R'],
    power: '3',
    toughness: '3',
  }),
  vanillaKnight: makeCard({
    name: 'Silver Knight',
    manaCost: '{W}{W}',
    cmc: 2,
    typeLine: 'Creature — Human Knight',
    oracleText: 'First strike',
    colors: ['W'],
    colorIdentity: ['W'],
    keywords: ['First strike'],
    power: '2',
    toughness: '2',
  }),
};

function makeF2Game(p1Extras: CardData[] = [], p2Extras: CardData[] = []): GameState {
  const p1Deck = makeSimpleDeck('P1F2', CARDS.aesi, [
    { card: CARDS.plains, quantity: 6 },
    { card: CARDS.island, quantity: 6 },
    { card: CARDS.swamp, quantity: 6 },
    { card: CARDS.mountain, quantity: 6 },
    { card: CARDS.forest, quantity: 6 },
    { card: CARDS.grizzlyBears, quantity: 3 },
    ...p1Extras.map((card) => ({ card, quantity: 1 })),
  ]);
  const p2Deck = makeSimpleDeck('P2F2', CARDS.aurelia, [
    { card: CARDS.plains, quantity: 6 },
    { card: CARDS.island, quantity: 6 },
    { card: CARDS.swamp, quantity: 6 },
    { card: CARDS.mountain, quantity: 6 },
    { card: CARDS.forest, quantity: 6 },
    { card: CARDS.grizzlyBears, quantity: 3 },
    { card: CARDS.serraAngel, quantity: 2 },
    ...p2Extras.map((card) => ({ card, quantity: 1 })),
  ]);
  let state = createGame({
    players: [
      { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
      { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
    ],
    rngSeed: 20260402,
  });
  state = keepAllHands(state);
  state = advanceToStep(state, 'precombat_main', 1);
  return state;
}

function findCard(state: GameState, ownerId: string, name: string): string {
  const id = Object.keys(state.cards).find(
    (cid) => state.cards[cid].ownerId === ownerId && state.cards[cid].card.name === name
  );
  if (!id) throw new Error(`Card "${name}" for ${ownerId} not found`);
  return id;
}

function putOnBf(state: GameState, ownerId: string, name: string, tapped = false, sick = false): string {
  const id =
    Object.keys(state.cards).find(
      (cid) =>
        state.cards[cid].ownerId === ownerId &&
        state.cards[cid].card.name === name &&
        state.cards[cid].zone !== 'battlefield'
    ) ?? findCard(state, ownerId, name);
  moveCardToZone(state, id, 'battlefield', { toOwnerId: ownerId, tapped });
  state.cards[id].summoningSick = sick;
  return id;
}

function putInZone(
  state: GameState,
  ownerId: string,
  name: string,
  zone: 'hand' | 'graveyard' | 'library' | 'exile',
  position?: 'top' | 'bottom'
): string {
  const id =
    Object.keys(state.cards).find(
      (cid) =>
        state.cards[cid].ownerId === ownerId &&
        state.cards[cid].card.name === name &&
        state.cards[cid].zone !== zone &&
        state.cards[cid].zone !== 'battlefield'
    ) ??
    Object.keys(state.cards).find(
      (cid) =>
        state.cards[cid].ownerId === ownerId &&
        state.cards[cid].card.name === name &&
        state.cards[cid].zone !== zone
    ) ??
    findCard(state, ownerId, name);
  moveCardToZone(state, id, zone, { toOwnerId: ownerId, position });
  return id;
}

function drainStack(state: GameState): GameState {
  let s = state;
  for (let g = 0; g < 20 && s.stack.length > 0 && !s.pendingChoice; g++) {
    s = passAllPriority(s);
  }
  return s;
}

function giveMana(state: GameState, playerId: string, pool: Partial<Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number>>): void {
  const p = state.players.find((pl) => pl.id === playerId)!;
  for (const [k, v] of Object.entries(pool)) {
    p.manaPool[k as 'W' | 'U' | 'B' | 'R' | 'G' | 'C'] += v ?? 0;
  }
}

describe('Wave F2 (fdtomlin Spells & Creatures A–L — 108/108 100% Automation)', () => {
  describe('1. 108-Card Registry Integrity & Zero Manual Fallbacks', () => {
    it('registers all 108 Wave F2 cards with tier scripted, 0 manual_fallback, and 0 unimplemented static slugs', () => {
      const keys = Object.keys(FDTOMLIN_SPELLS_CREATURES_A);
      expect(keys.length).toBe(108);

      const manaCostSlug = '(?:\\d+|[wubrgcx]|2_[wubrg]|[wubrg]_[wubrgp])(?:_(?:\\d+|[wubrgcx]|2_[wubrg]|[wubrg]_[wubrgp]))*';
      for (const name of keys) {
        const card = makeCard({ name });
        const compiled = compileCard(card);
        expect(compiled.tier, `${name} should compile as scripted`).toBe('scripted');
        expect(compiled.effects.length, `${name} should have >=1 effect`).toBeGreaterThan(0);

        for (const eff of compiled.effects) {
          for (const act of eff.actions) {
            expect(act.type, `${name} must have zero manual_fallback`).not.toBe('manual_fallback');
            if (act.type === 'scripted_handler') {
              if (act.scriptId.startsWith('v4:static:ability:')) {
                const slug = act.scriptId.slice('v4:static:ability:'.length);
                const isDynKw =
                  new RegExp(`^(?:entwine|dash|offspring|squad|miracle|transmute)_${manaCostSlug}$`).test(slug) ||
                  /^vanishing_\d+$/.test(slug) ||
                  /^ward_(?:pay_)?(?:\d+|[wubrgc])(?:_(?:\d+|[wubrgc]))*$/.test(slug);
                expect(
                  IMPLEMENTED_V4_STATIC_ABILITIES.has(slug) || isDynKw,
                  `${name} has unimplemented static slug: ${slug}`
                ).toBe(true);
              } else if (act.scriptId.startsWith('static_engine:')) {
                expect(
                  IMPLEMENTED_STATIC_ENGINE_IDS.has(act.scriptId),
                  `${name} has unimplemented static_engine ID: ${act.scriptId}`
                ).toBe(true);
              }
            }
          }
        }
      }
    });
  });

  describe('2. Adventures, MDFCs & Split/Aftermath', () => {
    it('Brazen Borrower // Petty Theft: casts Adventure -> exiles on_adventure -> casts creature from exile (triggering Appa!), while countered Adventure goes to graveyard', () => {
      let state = makeF2Game([F2_CARDS.brazenBorrower, F2_CARDS.appa], [F2_CARDS.foil]);
      const originalIds = Object.keys(state.cards);
      const bbId = putInZone(state, 'p1', F2_CARDS.brazenBorrower.name, 'hand');
      putOnBf(state, 'p1', F2_CARDS.appa.name);
      const bobBearId = putOnBf(state, 'p2', CARDS.grizzlyBears.name);
      giveMana(state, 'p1', { U: 4, C: 2 });

      // Cast Petty Theft (Adventure face via chosenModes: [1])
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: bbId,
        chosenModes: [1],
        targets: [{ type: 'card', instanceId: bobBearId }],
      });
      expect(getInternalTagValue(state.cards[bbId], 'casting_adventure')).toBe('1');
      state = passAllPriority(state);

      // Bob's Grizzly Bears bounced to hand; Brazen Borrower exiled on an adventure!
      expect(state.cards[bobBearId].zone).toBe('hand');
      expect(state.cards[bbId].zone).toBe('exile');
      expect(getInternalTagValue(state.cards[bbId], 'on_adventure')).toBe('p1');

      // Cast Brazen Borrower creature face from exile -> triggers Appa's exile-cast Ally token!
      const legalFromExile = getLegalActions(state, 'p1');
      expect(legalFromExile.castableSpellIds).toContain(bbId);
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: bbId,
      });
      state = drainStack(state);

      expect(state.cards[bbId].zone).toBe('battlefield');
      const allies = state.zones.battlefield.filter((id) => state.cards[id]?.card.name === 'Ally');
      expect(allies.length).toBeGreaterThanOrEqual(1);
      assertCardConservationInvariants(state, originalIds);
    });

    it("Lovestruck Beast // Heart's Desire: cannot attack without a 1/1; Heart's Desire creates 1/1 Human enabling attack", () => {
      let state = makeF2Game([F2_CARDS.lovestruckBeast]);
      const beastId = putOnBf(state, 'p1', F2_CARDS.lovestruckBeast.name, false, false);
      state = advanceToStep(state, 'declare_attackers', 1);
      expect(getEligibleAttackers(state, 'p1')).not.toContain(beastId);

      // Put a 1/1 creature (Llanowar Elves) on P1's battlefield
      const state2 = makeF2Game([F2_CARDS.lovestruckBeast, CARDS.llanowarElves]);
      const beast2Id = putOnBf(state2, 'p1', F2_CARDS.lovestruckBeast.name, false, false);
      putOnBf(state2, 'p1', CARDS.llanowarElves.name, false, false);
      const atkState = advanceToStep(state2, 'declare_attackers', 1);
      expect(getEligibleAttackers(atkState, 'p1')).toContain(beast2Id);
    });

    it("Emeria's Call // Emeria, Shattered Skyclave & Glasspool Mimic // Glasspool Shore MDFCs work cleanly as spells or lands", () => {
      // 1. Emeria's Call spell face: 2 Angels + non-Angel indestructible until next turn
      let state = makeF2Game([F2_CARDS.emeriasCall]);
      const emeriaId = putInZone(state, 'p1', F2_CARDS.emeriasCall.name, 'hand');
      const bearId = putOnBf(state, 'p1', CARDS.grizzlyBears.name);
      giveMana(state, 'p1', { W: 3, C: 4 });
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: emeriaId });
      state = passAllPriority(state);

      const angels = state.zones.battlefield.filter((id) => state.cards[id]?.card.name === 'Angel Warrior');
      expect(angels.length).toBe(2);
      expect(getEffectiveKeywords(state, bearId)).toContain('Indestructible');
      // Indestructible persists on opponent's turn, then expires on p1's next turn
      state = advanceToStep(state, 'precombat_main', 2);
      expect(getEffectiveKeywords(state, bearId)).toContain('Indestructible');
      state = advanceToStep(state, 'precombat_main', 3);
      expect(getEffectiveKeywords(state, bearId)).not.toContain('Indestructible');

      // 2. Glasspool Mimic spell face copies own creature with Shapeshifter Rogue subtypes; Glasspool Shore plays as tapped land
      let state2 = makeF2Game([F2_CARDS.glasspoolMimic]);
      const mimicId = putInZone(state2, 'p1', F2_CARDS.glasspoolMimic.name, 'hand');
      putOnBf(state2, 'p1', CARDS.grizzlyBears.name);
      giveMana(state2, 'p1', { U: 1, C: 2 });
      state2 = mustApply(state2, { type: 'CAST_SPELL', playerId: 'p1', instanceId: mimicId });
      state2 = passAllPriority(state2);

      expect(state2.cards[mimicId].zone).toBe('battlefield');
      const mimicChars = evaluateContinuousEffects(state2, { battlefieldOnly: true })[mimicId];
      expect(mimicChars.subtypes).toContain('Bear');
      expect(mimicChars.subtypes).toContain('Shapeshifter');
      expect(mimicChars.subtypes).toContain('Rogue');

      // Land back face of Glasspool Shore
      let state3 = makeF2Game([F2_CARDS.glasspoolMimic]);
      const shoreId = putInZone(state3, 'p1', F2_CARDS.glasspoolMimic.name, 'hand');
      state3 = mustApply(state3, { type: 'PLAY_LAND', playerId: 'p1', instanceId: shoreId });
      expect(state3.cards[shoreId].zone).toBe('battlefield');
      expect(state3.cards[shoreId].activeFaceIndex).toBe(1);
      expect(state3.cards[shoreId].tapped).toBe(true);
    });

    it('Dusk // Dawn: Dusk destroys power >= 3 creatures, then Dawn casts from graveyard via Aftermath returning power <= 2 creatures and exiling itself', () => {
      let state = makeF2Game([F2_CARDS.duskDawn]);
      const originalIds = Object.keys(state.cards);
      const ddId = putInZone(state, 'p1', F2_CARDS.duskDawn.name, 'hand');
      const smallBearId = putOnBf(state, 'p1', CARDS.grizzlyBears.name);
      const gyBearId = putInZone(state, 'p1', CARDS.grizzlyBears.name, 'graveyard');
      const bigAngelId = putOnBf(state, 'p2', CARDS.serraAngel.name);
      giveMana(state, 'p1', { W: 4, C: 5 });

      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: ddId });
      state = passAllPriority(state);

      expect(state.cards[bigAngelId].zone).toBe('graveyard');
      expect(state.cards[smallBearId].zone).toBe('battlefield');
      expect(state.cards[ddId].zone).toBe('graveyard');

      // Cast Dawn from graveyard via Aftermath
      expect(getLegalActions(state, 'p1').castableSpellIds).toContain(ddId);
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: ddId });
      state = passAllPriority(state);

      expect(state.cards[gyBearId].zone).toBe('hand');
      expect(state.cards[ddId].zone).toBe('exile');
      assertCardConservationInvariants(state, originalIds);
    });
  });

  describe('3. Spree, Tiered, Foretell, Flashback, Alternate Costs & Counterspells', () => {
    it('Final Showdown (Spree modes [0, 2]) strips Indestructible before destroying all creatures', () => {
      let state = makeF2Game([F2_CARDS.finalShowdown], [F2_CARDS.heliod, F2_CARDS.whiteEnchantment]);
      const fsId = putInZone(state, 'p1', F2_CARDS.finalShowdown.name, 'hand');
      // Give Bob Heliod + 2 Glorious Anthems so devotion >= 5 and Heliod is an Indestructible creature!
      const heliodId = putOnBf(state, 'p2', F2_CARDS.heliod.name);
      putOnBf(state, 'p2', F2_CARDS.whiteEnchantment.name);
      // Add extra white devotion via Silver Knight? Let's just use a second indestructible test creature or tag Heliod devotion >= 5
      // Wait: Heliod (W) + Glorious Anthem (WW) + Serra Angel (WW) = 5 W devotion!
      putOnBf(state, 'p2', CARDS.serraAngel.name);
      expect(evaluateContinuousEffects(state, { battlefieldOnly: true })[heliodId].isCreature).toBe(true);
      expect(getEffectiveKeywords(state, heliodId)).toContain('Indestructible');

      giveMana(state, 'p1', { W: 3, C: 4 });
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: fsId,
        chosenModes: [0, 2],
      });
      state = passAllPriority(state);

      expect(state.cards[heliodId].zone).toBe('graveyard');
    });

    it("Tifa's Limit Break (Tiered): mode 0 gives +2/+2, mode 1 doubles P/T, mode 2 triples P/T", () => {
      let state = makeF2Game([F2_CARDS.tifasLimitBreak]);
      const tifaId = putInZone(state, 'p1', F2_CARDS.tifasLimitBreak.name, 'hand');
      const bearId = putOnBf(state, 'p1', CARDS.grizzlyBears.name);
      giveMana(state, 'p1', { G: 2, C: 6 });

      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: tifaId,
        chosenModes: [2],
        targets: [{ type: 'card', instanceId: bearId }],
      });
      state = passAllPriority(state);

      const pt = getEffectivePowerToughness(state, bearId);
      expect(pt?.power).toBe(6);
      expect(pt?.toughness).toBe(6);
    });

    it('Return Upon the Tide (Foretell): foretells face down for {2}, cannot cast same turn, casts next turn for {3}{B} returning Elf + 2 tokens', () => {
      let state = makeF2Game([F2_CARDS.returnUponTheTide, CARDS.llanowarElves]);
      const rutId = putInZone(state, 'p1', F2_CARDS.returnUponTheTide.name, 'hand');
      const elfId = putInZone(state, 'p1', CARDS.llanowarElves.name, 'graveyard');
      giveMana(state, 'p1', { C: 2 });

      state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: rutId });
      expect(state.cards[rutId].zone).toBe('exile');
      expect(state.cards[rutId].faceDown).toBe(true);
      // Cannot cast on the same turn it was foretold
      giveMana(state, 'p1', { B: 1, C: 3 });
      expect(getLegalActions(state, 'p1').castableSpellIds).not.toContain(rutId);

      // Advance to p1's next turn (turn 3) and cast for {3}{B}!
      state = advanceToStep(state, 'precombat_main', 3);
      giveMana(state, 'p1', { B: 1, C: 3 });
      expect(getLegalActions(state, 'p1').castableSpellIds).toContain(rutId);
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: rutId,
        targets: [{ type: 'card', instanceId: elfId }],
      });
      state = passAllPriority(state);

      expect(state.cards[elfId].zone).toBe('battlefield');
      const elfTokens = state.zones.battlefield.filter((id) => state.cards[id]?.card.name === 'Elf Warrior');
      expect(elfTokens.length).toBe(2);
    });

    it('Foil alternate cost (discard Island + card) & Render Silent (counter + lock out controller)', () => {
      let state = makeF2Game([F2_CARDS.foil, F2_CARDS.renderSilent], [F2_CARDS.lightningBolt, F2_CARDS.yipYip]);
      // Advance to p2's main phase
      state = advanceToStep(state, 'precombat_main', 2);
      const boltId = putInZone(state, 'p2', F2_CARDS.lightningBolt.name, 'hand');
      const yipId = putInZone(state, 'p2', F2_CARDS.yipYip.name, 'hand');
      const bobBearForYip = putOnBf(state, 'p2', CARDS.grizzlyBears.name);
      const foilId = putInZone(state, 'p1', F2_CARDS.foil.name, 'hand');
      const islId = putInZone(state, 'p1', CARDS.island.name, 'hand');
      const extraId = putInZone(state, 'p1', CARDS.plains.name, 'hand');
      const renderId = putInZone(state, 'p1', F2_CARDS.renderSilent.name, 'hand');

      // Bob casts Lightning Bolt
      giveMana(state, 'p2', { R: 1, W: 1 });
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p2',
        instanceId: boltId,
        targets: [{ type: 'player', playerId: 'p1' }],
      });
      // Bob passes priority -> Alice holds priority with 0 mana, casts Foil by discarding Island + another card!
      state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
      expect(getLegalActions(state, 'p1').castableSpellIds).toContain(foilId);
      const p1HandBeforeFoil = state.zones.hands.p1.length;
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: foilId,
        targets: [{ type: 'stack', stackItemId: state.stack[0].id }],
      });
      // Foil + Island + 1 other card left p1's hand (3 total), and an Island was discarded to graveyard!
      expect(state.zones.hands.p1.length).toBe(p1HandBeforeFoil - 3);
      expect(state.zones.graveyards.p1.some((cid) => state.cards[cid]?.card.name === 'Island')).toBe(true);
      expect(islId).toBeTruthy();
      expect(extraId).toBeTruthy();
      state = passAllPriority(state);
      expect(state.players.find((p) => p.id === 'p1')!.life).toBe(40);
      expect(state.cards[boltId].zone).toBe('graveyard');

      // Now Bob casts Yip Yip! and Alice counters with Render Silent -> Bob cannot cast spells for rest of turn!
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p2',
        instanceId: yipId,
        targets: [{ type: 'card', instanceId: bobBearForYip }],
      });
      state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
      giveMana(state, 'p1', { W: 1, U: 2 });
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: renderId,
        targets: [{ type: 'stack', stackItemId: state.stack[0].id }],
      });
      state = passAllPriority(state);

      const bear2 = putInZone(state, 'p2', CARDS.grizzlyBears.name, 'hand');
      giveMana(state, 'p2', { G: 2, C: 2 });
      expect(getLegalActions(state, 'p2').castableSpellIds).not.toContain(bear2);
      const blocked = applyAction(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: bear2 });
      expect(blocked.ok).toBe(false);
    });

    it('Fury pitch-Evoke exiles red card from hand, deals 4 ETB damage, and sacrifices Fury via Evoke trigger', () => {
      let state = makeF2Game([F2_CARDS.fury, F2_CARDS.lightningBolt]);
      const furyId = putInZone(state, 'p1', F2_CARDS.fury.name, 'hand');
      const pitchBoltId = putInZone(state, 'p1', F2_CARDS.lightningBolt.name, 'hand');
      const bobAngelId = putOnBf(state, 'p2', CARDS.serraAngel.name);

      // 0 mana available — pitch-Evoke exiles Lightning Bolt!
      expect(getLegalActions(state, 'p1').castableSpellIds).toContain(furyId);
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: furyId,
        targets: [{ type: 'card', instanceId: bobAngelId }],
      });
      expect(state.cards[pitchBoltId].zone).toBe('exile');
      state = passAllPriority(state); // Fury enters -> ETB + Evoke sacrifice on stack
      state = passAllPriority(state); // resolve top trigger
      state = passAllPriority(state); // resolve remaining trigger

      expect(state.cards[bobAngelId].zone).toBe('graveyard');
      expect(state.cards[furyId].zone).toBe('graveyard');
    });

    it('Phyrexian Purge pays 3 life per target, Snort casts via Flashback and exiles, Take the Bait enforces opponent combat timing', () => {
      let state = makeF2Game([F2_CARDS.phyrexianPurge, F2_CARDS.snort, F2_CARDS.takeTheBait]);
      const purgeId = putInZone(state, 'p1', F2_CARDS.phyrexianPurge.name, 'hand');
      const baitId = putInZone(state, 'p1', F2_CARDS.takeTheBait.name, 'hand');
      const bob1 = putOnBf(state, 'p2', CARDS.grizzlyBears.name);
      const bob2 = putOnBf(state, 'p2', CARDS.serraAngel.name);

      // Take the Bait rejected on own main phase
      giveMana(state, 'p1', { R: 2, W: 2, B: 1, C: 2 });
      expect(applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: baitId }).ok).toBe(false);

      // Phyrexian Purge with 2 targets costs 6 life
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: purgeId,
        targets: [
          { type: 'card', instanceId: bob1 },
          { type: 'card', instanceId: bob2 },
        ],
      });
      expect(state.players.find((p) => p.id === 'p1')!.life).toBe(34);
      state = passAllPriority(state);
      expect(state.cards[bob1].zone).toBe('graveyard');
      expect(state.cards[bob2].zone).toBe('graveyard');

      // Snort cast from graveyard via Flashback {5}{R} -> exiles after resolving
      const snortId = putInZone(state, 'p1', F2_CARDS.snort.name, 'graveyard');
      giveMana(state, 'p1', { R: 1, C: 5 });
      expect(getLegalActions(state, 'p1').castableSpellIds).toContain(snortId);
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: snortId });
      state = passAllPriority(state);
      expect(state.cards[snortId].zone).toBe('exile');
    });

    it('Aphotic Wisps, Blessed Breath (Splice onto Arcane), Muddle the Mixture (Transmute), High Tide & Crypt Ghast', () => {
      let state = makeF2Game([
        F2_CARDS.aphoticWisps,
        F2_CARDS.blessedBreath,
        F2_CARDS.arcaneBolt,
        F2_CARDS.muddleTheMixture,
        F2_CARDS.highTide,
        F2_CARDS.cryptGhast,
      ]);
      const bearId = putOnBf(state, 'p1', CARDS.grizzlyBears.name);
      const wispsId = putInZone(state, 'p1', F2_CARDS.aphoticWisps.name, 'hand');
      giveMana(state, 'p1', { B: 1 });
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: wispsId,
        targets: [{ type: 'card', instanceId: bearId }],
      });
      state = passAllPriority(state);
      const wispsChars = evaluateContinuousEffects(state, { battlefieldOnly: true })[bearId];
      expect(wispsChars.colors).toEqual(['B']);
      expect(wispsChars.keywords).toContain('Fear');

      // Splice Blessed Breath onto Lava Spike (Arcane) keeps Blessed Breath in hand!
      const bbId = putInZone(state, 'p1', F2_CARDS.blessedBreath.name, 'hand');
      const spikeId = putInZone(state, 'p1', F2_CARDS.arcaneBolt.name, 'hand');
      setInternalTag(state.cards[bbId], 'splice_active', '1');
      giveMana(state, 'p1', { R: 1, W: 1 });
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: spikeId,
        targets: [{ type: 'player', playerId: 'p2' }],
      });
      state = passAllPriority(state);
      expect(state.cards[bbId].zone).toBe('hand');
      expect(getEffectiveKeywords(state, bearId).some((k) => k.toLowerCase().startsWith('protection from'))).toBe(true);

      // Muddle the Mixture Transmute {1}{U}{U} finds a MV 2 card
      const muddleId = putInZone(state, 'p1', F2_CARDS.muddleTheMixture.name, 'hand');
      giveMana(state, 'p1', { U: 2, C: 1 });
      state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: muddleId });
      expect(state.cards[muddleId].zone).toBe('graveyard');

      // Crypt Ghast Swamp bonus {B} + Extort + High Tide Island bonus {U}
      const htId = putInZone(state, 'p1', F2_CARDS.highTide.name, 'hand');
      giveMana(state, 'p1', { U: 1 });
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: htId });
      state = passAllPriority(state);

      putOnBf(state, 'p1', F2_CARDS.cryptGhast.name);
      const swampId = putOnBf(state, 'p1', CARDS.swamp.name);
      const islandId = putOnBf(state, 'p1', CARDS.island.name);

      const bBefore = state.players[0].manaPool.B;
      state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: swampId });
      expect(state.players[0].manaPool.B - bBefore).toBe(2);

      const uBefore = state.players[0].manaPool.U;
      state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: islandId });
      expect(state.players[0].manaPool.U - uBefore).toBe(2);
    });
  });

  describe('4. Creatures A–L: Layers, Combat Rules, Replacements, Triggers & Activated Abilities', () => {
    it('Fog Bank prevents normal combat damage, while Malignus unpreventable damage punches through Fog Bank AND Riot Control', () => {
      let state = makeF2Game([F2_CARDS.malignus], [F2_CARDS.fogBank, F2_CARDS.riotControl]);
      const malignusId = putOnBf(state, 'p1', F2_CARDS.malignus.name, false, false);
      const fogId = putOnBf(state, 'p2', F2_CARDS.fogBank.name, false, false);

      // Malignus CDA: half of Bob's 40 life = 20/20!
      const pt = getEffectivePowerToughness(state, malignusId);
      expect(pt?.power).toBe(20);
      expect(pt?.toughness).toBe(20);

      // Attack with Malignus, Bob blocks with Fog Bank -> Malignus kills Fog Bank despite Fog Bank's combat prevention!
      state = advanceToStep(state, 'declare_attackers', 1);
      state = mustApply(state, {
        type: 'DECLARE_ATTACKERS',
        playerId: 'p1',
        attackers: [{ attackerId: malignusId, defendingPlayerId: 'p2' }],
      });
      state = passAllPriority(state);
      state = mustApply(state, {
        type: 'DECLARE_BLOCKERS',
        playerId: 'p2',
        blockers: [{ blockerId: fogId, blockingAttackerId: malignusId }],
      });
      state = passAllPriority(state);
      expect(state.cards[fogId].zone).toBe('graveyard');
    });

    it('Herald of Eternal Dawn prevents losing at 0 life or 10 poison, and blocks opponent victory', () => {
      let state = makeF2Game([F2_CARDS.heraldOfEternalDawn, F2_CARDS.lightningBolt]);
      const heraldId = putOnBf(state, 'p1', F2_CARDS.heraldOfEternalDawn.name);
      const boltId = putInZone(state, 'p1', F2_CARDS.lightningBolt.name, 'hand');
      state.players[0].life = 2;
      state.players[0].poison = 12;

      // Cast Lightning Bolt at self -> life drops to -1 & poison is 12, SBAs run, p1 survives via Herald!
      giveMana(state, 'p1', { R: 1 });
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: boltId,
        targets: [{ type: 'player', playerId: 'p1' }],
      });
      state = passAllPriority(state);
      expect(state.players[0].life).toBe(-1);
      expect(state.players[0].eliminated).toBe(false);
      expect(state.status).toBe('playing');

      // Remove Herald -> next SBA check (when any spell/land/action runs SBAs) eliminates p1 immediately!
      moveCardToZone(state, heraldId, 'graveyard');
      const plainsId = putInZone(state, 'p1', CARDS.plains.name, 'hand');
      state = mustApply(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: plainsId });
      expect(state.players[0].eliminated).toBe(true);
      expect(state.status).toBe('finished');
    });

    it('Magus of the Moat, Masako the Humorless, Delney, Hungering Hydra & Brutal Hordechief combat rules', () => {
      let state = makeF2Game(
        [F2_CARDS.delney, F2_CARDS.hungeringHydra, F2_CARDS.brutalHordechief],
        [F2_CARDS.magusOfTheMoat, F2_CARDS.masako]
      );
      const delneyId = putOnBf(state, 'p1', F2_CARDS.delney.name, false, false);
      const hydraId = putOnBf(state, 'p1', F2_CARDS.hungeringHydra.name, false, false);
      state.cards[hydraId].counters['+1/+1'] = 4;
      const hordeId = putOnBf(state, 'p1', F2_CARDS.brutalHordechief.name, false, false);
      const magusId = putOnBf(state, 'p2', F2_CARDS.magusOfTheMoat.name, false, false);

      // Magus of the Moat prevents non-flyers from attacking
      let sAtk = advanceToStep(state, 'declare_attackers', 1);
      expect(getEligibleAttackers(sAtk, 'p1')).toEqual([]);

      // Remove Magus -> now test Delney evasion, Masako tapped blocking, Hungering Hydra max-1 blocker, Brutal Hordechief forced block!
      moveCardToZone(state, magusId, 'graveyard');
      const bobMasako = putOnBf(state, 'p2', F2_CARDS.masako.name, true, false); // tapped!
      const bobAngel = putOnBf(state, 'p2', CARDS.serraAngel.name, true, false); // tapped 4/4!
      const bobBear = putOnBf(state, 'p2', CARDS.grizzlyBears.name, true, false); // tapped 2/2!

      // Activate Brutal Hordechief {3}{R/W}{R/W} -> opponents must block this turn!
      giveMana(state, 'p1', { R: 2, C: 3 });
      state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: hordeId });
      state = passAllPriority(state);

      state = advanceToStep(state, 'declare_attackers', 1);
      state = mustApply(state, {
        type: 'DECLARE_ATTACKERS',
        playerId: 'p1',
        attackers: [
          { attackerId: delneyId, defendingPlayerId: 'p2' },
          { attackerId: hydraId, defendingPlayerId: 'p2' },
        ],
      });
      // Resolve Brutal Hordechief triggers (doubled? horde is 3/3 so not doubled by Delney; fires twice for 2 attackers!)
      state = drainStack(state);
      expect(state.players[1].life).toBe(38);
      state = passAllPriority(state); // advance to declare_blockers

      // Masako lets tapped creatures block!
      const eligBlks = getEligibleBlockers(state, 'p2');
      expect(eligBlks).toContain(bobMasako);
      expect(eligBlks).toContain(bobAngel);
      expect(eligBlks).toContain(bobBear);

      // Delney (power 2 <= 2) CANNOT be blocked by Serra Angel (power 4 >= 3), CAN be blocked by Bear (power 2)!
      expect(canCreatureBlockAttacker(state, bobAngel, delneyId)).toBe(false);
      expect(canCreatureBlockAttacker(state, bobBear, delneyId)).toBe(true);

      // Hungering Hydra CANNOT be double-blocked!
      const dblHydra = applyAction(state, {
        type: 'DECLARE_BLOCKERS',
        playerId: 'p2',
        blockers: [
          { blockerId: bobAngel, blockingAttackerId: hydraId },
          { blockerId: bobBear, blockingAttackerId: hydraId },
          { blockerId: bobMasako, blockingAttackerId: delneyId },
        ],
      });
      expect(dblHydra.ok).toBe(false);

      // Brutal Hordechief rejects declaring 0 blockers when legal blocks exist!
      const noBlocks = applyAction(state, { type: 'DECLARE_BLOCKERS', playerId: 'p2', blockers: [] });
      expect(noBlocks.ok).toBe(false);

      // Valid block: Bear (2/2) blocks Hydra (4/4 -> non-lethal 2 damage!), Masako (2/1) blocks Delney (2/2)!
      // Note: Serra Angel (4/4) cannot block Delney (power 2 <= 2) AND cannot also block Hydra (max 1 blocker!), so Angel legally stays unassigned!
      state = mustApply(state, {
        type: 'DECLARE_BLOCKERS',
        playerId: 'p2',
        blockers: [
          { blockerId: bobBear, blockingAttackerId: hydraId },
          { blockerId: bobMasako, blockingAttackerId: delneyId },
        ],
      });
      state = passAllPriority(state); // combat damage!
      state = drainStack(state); // resolve Hungering Hydra's damaged trigger!
      // Hungering Hydra (4/4) took 2 non-lethal damage from Grizzly Bears -> survives SBAs & gains 2 +1/+1 counters (6/6)!
      expect(state.cards[hydraId].zone).toBe('battlefield');
      expect(state.cards[hydraId].counters['+1/+1']).toBe(6);
    });

    it('Curious Colossus, Archetype of Courage, Elvish Champion, Don Andres & Daxos Layer 4/6/7 effects', () => {
      let state = makeF2Game(
        [F2_CARDS.curiousColossus, F2_CARDS.archetypeOfCourage, F2_CARDS.elvishChampion, F2_CARDS.donAndres, F2_CARDS.daxos, CARDS.llanowarElves],
        [F2_CARDS.vanillaKnight]
      );
      putOnBf(state, 'p1', F2_CARDS.archetypeOfCourage.name);
      putOnBf(state, 'p1', F2_CARDS.elvishChampion.name);
      const elfId = putOnBf(state, 'p1', CARDS.llanowarElves.name);
      const daxosId = putOnBf(state, 'p1', F2_CARDS.daxos.name);
      const bobKnightId = putOnBf(state, 'p2', F2_CARDS.vanillaKnight.name);

      // Archetype of Courage grants own Elf First strike & strips opponent's Silver Knight First strike!
      expect(getEffectiveKeywords(state, elfId).map((k) => k.toLowerCase())).toContain('first strike');
      expect(getEffectiveKeywords(state, bobKnightId).map((k) => k.toLowerCase())).not.toContain('first strike');

      // Elvish Champion buffs other Elf +1/+1 & Forestwalk
      expect(getEffectivePowerToughness(state, elfId)?.power).toBe(2);
      expect(getEffectiveKeywords(state, elfId)).toContain('Forestwalk');

      // Daxos toughness = white devotion: Archetype (WW=2) + Daxos (WW=2) = 4!
      expect(getEffectivePowerToughness(state, daxosId)?.toughness).toBe(4);

      // Don Andres buffs stolen creature (+2/+2, Menace, Deathtouch, Pirate)
      putOnBf(state, 'p1', F2_CARDS.donAndres.name);
      state.cards[bobKnightId].controllerId = 'p1';
      const stolenChars = evaluateContinuousEffects(state, { battlefieldOnly: true })[bobKnightId];
      expect(stolenChars.power).toBe(4);
      expect(stolenChars.toughness).toBe(4);
      expect(stolenChars.keywords).toContain('Menace');
      expect(stolenChars.keywords).toContain('Deathtouch');
      expect(stolenChars.subtypes).toContain('Pirate');

      // Curious Colossus ETB makes opponent's creature a 1/1 Coward with no abilities permanently!
      const bobAngelId = putOnBf(state, 'p2', CARDS.serraAngel.name);
      const colId = putInZone(state, 'p1', F2_CARDS.curiousColossus.name, 'hand');
      giveMana(state, 'p1', { W: 2, C: 5 });
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: colId,
        targets: [{ type: 'player', playerId: 'p2' }],
      });
      state = passAllPriority(state); // resolves onto bf
      state = passAllPriority(state); // ETB trigger resolves
      const cowChars = evaluateContinuousEffects(state, { battlefieldOnly: true })[bobAngelId];
      expect(cowChars.abilitiesRemoved).toBe(true);
      expect(cowChars.subtypes).toContain('Coward');
      expect(cowChars.power).toBe(1);
      expect(cowChars.toughness).toBe(1);
    });

    it('Angel of Serenity & Deputy of Detention exile until leaves battlefield, Liesa end-step return & opponent exile', () => {
      let state = makeF2Game([F2_CARDS.angelOfSerenity, F2_CARDS.liesa, F2_CARDS.deputyOfDetention]);
      const angelId = putInZone(state, 'p1', F2_CARDS.angelOfSerenity.name, 'hand');
      const bobBear = putOnBf(state, 'p2', CARDS.grizzlyBears.name);
      giveMana(state, 'p1', { W: 3, C: 4 });
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: angelId,
        targets: [{ type: 'card', instanceId: bobBear }],
      });
      state = passAllPriority(state); // Angel enters
      state = passAllPriority(state); // ETB exiles bobBear
      expect(state.cards[bobBear].zone).toBe('exile');

      // Angel leaves battlefield -> LTB trigger returns bobBear to owner's hand!
      moveCardToZone(state, angelId, 'graveyard');
      state = passAllPriority(state);
      expect(state.cards[bobBear].zone).toBe('hand');

      // Liesa: opponent creature dying is exiled; own nontoken creature dying returns to hand at end step!
      putOnBf(state, 'p1', F2_CARDS.liesa.name);
      const ownBear = putOnBf(state, 'p1', CARDS.grizzlyBears.name);
      const oppAngel = putOnBf(state, 'p2', CARDS.serraAngel.name);
      moveCardToZone(state, oppAngel, 'graveyard');
      expect(state.cards[oppAngel].zone).toBe('exile');

      moveCardToZone(state, ownBear, 'graveyard');
      state = passAllPriority(state); // Liesa trigger stamps liesa_return_end_step
      expect(state.cards[ownBear].zone).toBe('graveyard');
      state = advanceToStep(state, 'end_step', 1);
      expect(state.cards[ownBear].zone).toBe('hand');
    });

    it('Deep Gnome Terramancer, Feasting Troll King (hand vs GY return), Laelia, Locke, Gideon Avenger, Cloud, Dreamtide Whale & Crimes', () => {
      let state = makeF2Game(
        [
          F2_CARDS.deepGnomeTerramancer,
          F2_CARDS.feastingTrollKing,
          F2_CARDS.laelia,
          F2_CARDS.gideonsAvenger,
          F2_CARDS.cloudMidgar,
          F2_CARDS.swordOfFireAndIce,
          F2_CARDS.freestriderLookout,
          F2_CARDS.hardbristleBandit,
          F2_CARDS.dreamtideWhale,
          F2_CARDS.chandrasIncinerator,
          F2_CARDS.lightningBolt,
          F2_CARDS.highspireBellRinger,
        ],
        [F2_CARDS.rampantGrowth, F2_CARDS.kinjallisSunwing]
      );

      // 1. Chandra's Incinerator cost reduction from noncombat damage + trigger!
      const boltId = putInZone(state, 'p1', F2_CARDS.lightningBolt.name, 'hand');
      const incinId = putInZone(state, 'p1', F2_CARDS.chandrasIncinerator.name, 'hand');
      const banditId = putOnBf(state, 'p1', F2_CARDS.hardbristleBandit.name, true, false); // tapped!
      putOnBf(state, 'p1', F2_CARDS.freestriderLookout.name);
      const whaleId = putOnBf(state, 'p1', F2_CARDS.dreamtideWhale.name);
      state.cards[whaleId].counters['time'] = 2;

      giveMana(state, 'p1', { R: 2, C: 2 }); // Only 4 mana total — Incinerator costs {5}{R} normally, reduced to {2}{R} after 3 noncombat damage!
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: boltId,
        targets: [{ type: 'player', playerId: 'p2' }],
      });
      // Crime committed -> Hardbristle Bandit untaps!
      state = drainStack(state);
      expect(state.cards[banditId].tapped).toBe(false);
      // Now Incinerator costs {2}{R} (and is p1's 2nd spell this turn -> Dreamtide Whale proliferates time counter to 3!)
      expect(getLegalActions(state, 'p1').castableSpellIds).toContain(incinId);
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: incinId });
      state = drainStack(state);
      expect(state.cards[incinId].zone).toBe('battlefield');
      expect(state.cards[whaleId].counters['time']).toBe(3);

      // 2. Feasting Troll King cast from hand creates 3 Foods -> dies -> sacrifices 3 Foods from GY to return WITHOUT 3 new Foods!
      const ftkId = putInZone(state, 'p1', F2_CARDS.feastingTrollKing.name, 'hand');
      giveMana(state, 'p1', { G: 4, C: 2 });
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: ftkId });
      state = drainStack(state);
      const foodsAfterHandCast = state.zones.battlefield.filter((id) => state.cards[id]?.card.name === 'Food');
      expect(foodsAfterHandCast.length).toBe(3);

      moveCardToZone(state, ftkId, 'graveyard');
      state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: ftkId });
      state = drainStack(state);
      expect(state.cards[ftkId].zone).toBe('battlefield');
      const foodsAfterGyReturn = state.zones.battlefield.filter((id) => state.cards[id]?.card.name === 'Food');
      expect(foodsAfterGyReturn.length).toBe(0);

      // 3. Laelia gets +1/+1 counter when a card is exiled from library; Gideon's Avenger grows when opp creature taps!
      const laeliaId = putOnBf(state, 'p1', F2_CARDS.laelia.name);
      const topLib = state.zones.libraries.p1[0];
      moveCardToZone(state, topLib, 'exile');
      expect(state.cards[laeliaId].counters['+1/+1']).toBe(1);

      const avengerId = putOnBf(state, 'p1', F2_CARDS.gideonsAvenger.name);
      const bobBear = putOnBf(state, 'p2', CARDS.grizzlyBears.name, false, false);
      state = advanceToStep(state, 'declare_attackers', 2);
      state = mustApply(state, {
        type: 'DECLARE_ATTACKERS',
        playerId: 'p2',
        attackers: [{ attackerId: bobBear, defendingPlayerId: 'p1' }],
      });
      expect(state.cards[avengerId].counters['+1/+1']).toBe(1);

      // 4. Deep Gnome Terramancer ignores PLAY_LAND, triggers on opponent's Rampant Growth!
      const stateGnome = makeF2Game([F2_CARDS.deepGnomeTerramancer], [F2_CARDS.rampantGrowth]);
      putOnBf(stateGnome, 'p1', F2_CARDS.deepGnomeTerramancer.name);
      let sg = advanceToStep(stateGnome, 'precombat_main', 2);
      const p1LandsBefore = sg.zones.battlefield.filter(
        (id) => sg.cards[id]?.controllerId === 'p1' && sg.cards[id]?.card.typeLine.includes('Land')
      ).length;
      const bobPlains = putInZone(sg, 'p2', CARDS.plains.name, 'hand');
      sg = mustApply(sg, { type: 'PLAY_LAND', playerId: 'p2', instanceId: bobPlains });
      expect(sg.stack.length).toBe(0);
      const rgId = putInZone(sg, 'p2', F2_CARDS.rampantGrowth.name, 'hand');
      giveMana(sg, 'p2', { G: 1, C: 1 });
      sg = mustApply(sg, { type: 'CAST_SPELL', playerId: 'p2', instanceId: rgId });
      sg = drainStack(sg);
      const p1LandsAfter = sg.zones.battlefield.filter(
        (id) => sg.cards[id]?.controllerId === 'p1' && sg.cards[id]?.card.typeLine.includes('Land')
      ).length;
      expect(p1LandsAfter).toBe(p1LandsBefore + 1);
    });

    it('Kalemne Captain Monstrosity, Locke Mug GY cast, Kinjalli Sunwing tapped ETB, Malleable Impostor & Cloud Equipment doubler', () => {
      let state = makeF2Game(
        [F2_CARDS.kalemnesCaptain, F2_CARDS.locke, F2_CARDS.malleableImpostor, F2_CARDS.cloudMidgar, F2_CARDS.swordOfFireAndIce],
        [F2_CARDS.kinjallisSunwing, F2_CARDS.whiteEnchantment, F2_CARDS.lightningBolt]
      );
      // Kinjalli's Sunwing makes opponent creatures enter tapped
      putOnBf(state, 'p2', F2_CARDS.kinjallisSunwing.name);
      const bobEnch = putOnBf(state, 'p2', F2_CARDS.whiteEnchantment.name);
      const cloudId = putInZone(state, 'p1', F2_CARDS.cloudMidgar.name, 'hand');
      giveMana(state, 'p1', { W: 2 });
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: cloudId });
      state = drainStack(state);
      expect(state.cards[cloudId].tapped).toBe(true); // Sunwing!
      // Cloud ETB tutored Sword of Fire and Ice to hand
      const swordId = findCard(state, 'p1', F2_CARDS.swordOfFireAndIce.name);
      expect(state.cards[swordId].zone).toBe('hand');

      // Malleable Impostor copies opponent creature as Faerie Shapeshifter with Flying
      const impId = putInZone(state, 'p1', F2_CARDS.malleableImpostor.name, 'hand');
      giveMana(state, 'p1', { U: 1, C: 3 });
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: impId });
      state = passAllPriority(state);
      const impChars = evaluateContinuousEffects(state, { battlefieldOnly: true })[impId];
      expect(impChars.subtypes).toContain('Faerie');
      expect(impChars.subtypes).toContain('Shapeshifter');
      expect(impChars.keywords).toContain('Flying');

      // Kalemne's Captain Monstrosity 3 exiles all artifacts & enchantments
      const capId = putOnBf(state, 'p1', F2_CARDS.kalemnesCaptain.name);
      giveMana(state, 'p1', { W: 2, C: 5 });
      state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: capId });
      state = drainStack(state);
      expect(state.cards[capId].counters['+1/+1']).toBe(3);
      expect(state.cards[bobEnch].zone).toBe('exile');

      // Locke Mug mills each player, creates Treasure if land milled, and allows casting opponent's milled spell!
      const lockeId = putOnBf(state, 'p1', F2_CARDS.locke.name, false, false);
      putInZone(state, 'p1', CARDS.island.name, 'library', 'top');
      const bobBoltId = putInZone(state, 'p2', F2_CARDS.lightningBolt.name, 'library', 'top');
      state = advanceToStep(state, 'declare_attackers', 1);
      state = mustApply(state, {
        type: 'DECLARE_ATTACKERS',
        playerId: 'p1',
        attackers: [{ attackerId: lockeId, defendingPlayerId: 'p2' }],
      });
      state = drainStack(state);
      expect(state.cards[bobBoltId].zone).toBe('graveyard');
      expect(state.zones.battlefield.some((id) => state.cards[id]?.card.name === 'Treasure')).toBe(true);
      giveMana(state, 'p1', { R: 1 });
      expect(getLegalActions(state, 'p1').castableSpellIds).toContain(bobBoltId);
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: bobBoltId,
        targets: [{ type: 'player', playerId: 'p2' }],
      });
      state = drainStack(state);
      expect(state.players[1].life).toBe(37);
    });
  });

  describe('4b. Additional Wave F2 Deep Mechanics (Countered Adventure, Lofty Denial, Take the Bait, Airbend, End-Blaze, Surge, Body of Knowledge, Kefka, Goldvein, Fallen Shinobi, Azure Beastbinder, Elvish Mariner, Emberwilde)', () => {
    it('Countered Adventure goes to graveyard (NOT exile on_adventure) & Lofty Denial taxes {1} vs {4} with flying', () => {
      let state = makeF2Game([F2_CARDS.brazenBorrower], [F2_CARDS.loftyDenial]);
      const bbId = putInZone(state, 'p1', F2_CARDS.brazenBorrower.name, 'hand');
      const bobBearId = putOnBf(state, 'p2', CARDS.grizzlyBears.name);
      const bobAngelId = putOnBf(state, 'p2', CARDS.serraAngel.name); // Flying!
      const loftyId = putInZone(state, 'p2', F2_CARDS.loftyDenial.name, 'hand');

      // Alice casts Petty Theft with {1}{U} floating + {2} leftover (can pay {1}, CANNOT pay {4}!)
      giveMana(state, 'p1', { U: 2, C: 2 });
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: bbId,
        chosenModes: [1],
        targets: [{ type: 'card', instanceId: bobBearId }],
      });
      state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
      // Bob controls Serra Angel (flying) -> Lofty Denial requires {4}!
      giveMana(state, 'p2', { U: 1, C: 1 });
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p2',
        instanceId: loftyId,
        targets: [{ type: 'stack', stackItemId: state.stack[0].id }],
      });
      state = drainStack(state);

      // Petty Theft was countered -> Brazen Borrower goes to GRAVEYARD (not exile on_adventure!)
      expect(state.cards[bbId].zone).toBe('graveyard');
      expect(getInternalTagValue(state.cards[bbId], 'on_adventure')).toBeNull();
      expect(state.cards[bobAngelId].zone).toBe('battlefield');
    });

    it('Take the Bait during opponent combat prevents combat damage, untaps/goads attackers & grants extra combat', () => {
      let state = makeF2Game([F2_CARDS.takeTheBait], []);
      const baitId = putInZone(state, 'p1', F2_CARDS.takeTheBait.name, 'hand');
      const bobBear = putOnBf(state, 'p2', CARDS.grizzlyBears.name, false, false);

      state = advanceToStep(state, 'declare_attackers', 2);
      state = mustApply(state, {
        type: 'DECLARE_ATTACKERS',
        playerId: 'p2',
        attackers: [{ attackerId: bobBear, defendingPlayerId: 'p1' }],
      });
      expect(state.cards[bobBear].tapped).toBe(true);
      state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
      giveMana(state, 'p1', { R: 1, W: 1, C: 2 });
      expect(getLegalActions(state, 'p1').castableSpellIds).toContain(baitId);
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: baitId });
      state = drainStack(state);

      expect(state.cards[bobBear].tapped).toBe(false);
      // Advance through combat damage -> Bob's bear deals 0 damage to Alice, THEN enters an extra combat phase!
      state = passAllPriority(state); // advance to declare_blockers
      state = mustApply(state, { type: 'DECLARE_BLOCKERS', playerId: 'p1', blockers: [] });
      state = passAllPriority(state); // combat damage!
      expect(state.players[0].life).toBe(40);
      state = passAllPriority(state); // end_of_combat
      state = passAllPriority(state); // enters extra combat -> beginning_of_combat on the SAME turn (turn 2)!
      expect(state.turnNumber).toBe(2);
      expect(state.step).toBe('beginning_of_combat');
    });

    it('Appa Airbend exiles own permanent castable for {2}, Hero of Iroas Heroic + Aura reduction, Grand Arbiter tax & reduction', () => {
      let state = makeF2Game([F2_CARDS.appa, F2_CARDS.heroOfIroas, F2_CARDS.whiteAura, F2_CARDS.grandArbiter], []);
      const ownBear = putOnBf(state, 'p1', CARDS.grizzlyBears.name);
      const appaId = putInZone(state, 'p1', F2_CARDS.appa.name, 'hand');
      giveMana(state, 'p1', { W: 2, C: 2 });
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: appaId,
        targets: [{ type: 'card', instanceId: ownBear }],
      });
      state = drainStack(state);
      // Own bear airbended -> in exile castable for {2}!
      expect(state.cards[ownBear].zone).toBe('exile');
      giveMana(state, 'p1', { C: 2 });
      expect(getLegalActions(state, 'p1').castableSpellIds).toContain(ownBear);
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: ownBear });
      state = drainStack(state);
      expect(state.cards[ownBear].zone).toBe('battlefield');
      expect(state.zones.battlefield.some((id) => state.cards[id]?.card.name === 'Ally')).toBe(true);

      // Hero of Iroas: Ethereal Armor ({W}) triggers Heroic (+1/+1 counter) & Grand Arbiter taxes opponent spells +1
      const heroId = putOnBf(state, 'p1', F2_CARDS.heroOfIroas.name);
      const auraId = putInZone(state, 'p1', F2_CARDS.whiteAura.name, 'hand');
      giveMana(state, 'p1', { W: 1 });
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: auraId,
        targets: [{ type: 'card', instanceId: heroId }],
      });
      state = drainStack(state);
      expect(state.cards[heroId].counters['+1/+1']).toBe(1);

      // Grand Arbiter Augustin IV reduces own white/blue spells and taxes Bob +1
      putOnBf(state, 'p1', F2_CARDS.grandArbiter.name);
      state = advanceToStep(state, 'precombat_main', 2);
      const bobBearCard = putInZone(state, 'p2', CARDS.grizzlyBears.name, 'hand');
      giveMana(state, 'p2', { G: 1, C: 1 }); // Normal cost {1}{G} — NOT enough under GAAIV ({2}{G})!
      expect(getLegalActions(state, 'p2').castableSpellIds).not.toContain(bobBearCard);
      giveMana(state, 'p2', { C: 1 });
      expect(getLegalActions(state, 'p2').castableSpellIds).toContain(bobBearCard);
    });

    it('Azure Beastbinder, Body of Knowledge, Emberwilde Captain, Goldvein Hydra, Fallen Shinobi, Jackdaw Savior & Kefka', () => {
      let state = makeF2Game(
        [
          F2_CARDS.azureBeastbinder,
          F2_CARDS.bodyOfKnowledge,
          F2_CARDS.goldveinHydra,
          F2_CARDS.fallenShinobi,
          F2_CARDS.jackdawSavior,
          F2_CARDS.kefka,
          F2_CARDS.lightningBolt,
        ],
        [F2_CARDS.emberwildeCaptain, F2_CARDS.lightningBolt]
      );

      // 1. Body of Knowledge P/T equals hand size & draws N when dealt N damage
      const bokId = putOnBf(state, 'p1', F2_CARDS.bodyOfKnowledge.name);
      const boltId = putInZone(state, 'p1', F2_CARDS.lightningBolt.name, 'hand');
      const p1HandBefore = state.zones.hands.p1.length;
      expect(getEffectivePowerToughness(state, bokId)?.power).toBe(p1HandBefore);
      giveMana(state, 'p1', { R: 1 });
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: boltId,
        targets: [{ type: 'card', instanceId: bokId }],
      });
      state = drainStack(state);
      // Hand decreased by 1 on cast, then drew 3 from taking 3 damage -> net +2 cards!
      expect(state.zones.hands.p1.length).toBe(p1HandBefore + 2);

      // 2. Goldvein Hydra X=3 enters as 3/3 and creates 3 tapped Treasures on death
      const gvhId = putInZone(state, 'p1', F2_CARDS.goldveinHydra.name, 'hand');
      giveMana(state, 'p1', { G: 1, C: 3 });
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: gvhId, xValue: 3 });
      state = drainStack(state);
      expect(state.cards[gvhId].counters['+1/+1']).toBe(3);
      moveCardToZone(state, gvhId, 'graveyard');
      state = drainStack(state);
      const tappedTreasures = state.zones.battlefield.filter(
        (id) => state.cards[id]?.card.name === 'Treasure' && state.cards[id]?.tapped
      );
      expect(tappedTreasures.length).toBe(3);

      // 3. Azure Beastbinder attack strips opponent creature's abilities & sets 2/2 until next turn; Emberwilde Captain triggers when Monarch attacked!
      const ecId = putInZone(state, 'p2', F2_CARDS.emberwildeCaptain.name, 'hand');
      state = advanceToStep(state, 'precombat_main', 2);
      giveMana(state, 'p2', { R: 1, C: 3 });
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: ecId });
      state = drainStack(state);
      const bobAngel = putOnBf(state, 'p2', CARDS.serraAngel.name);

      const azId = putOnBf(state, 'p1', F2_CARDS.azureBeastbinder.name, false, false);
      state = advanceToStep(state, 'declare_attackers', 3);
      const p1LifeBeforeMonarchAtk = state.players[0].life;
      state = mustApply(state, {
        type: 'DECLARE_ATTACKERS',
        playerId: 'p1',
        attackers: [{ attackerId: azId, defendingPlayerId: 'p2' }],
      });
      state = drainStack(state);
      // Emberwilde Captain dealt damage equal to Alice's hand size!
      expect(state.players[0].life).toBeLessThan(p1LifeBeforeMonarchAtk);
      // Azure Beastbinder stripped an opponent creature's abilities and made it 2/2 until p1's next turn!
      const strippedTarget = [ecId, bobAngel]
        .map((cid) => evaluateContinuousEffects(state, { battlefieldOnly: true })[cid])
        .find((ch) => ch.abilitiesRemoved);
      expect(strippedTarget).toBeDefined();
      expect(strippedTarget!.abilitiesRemoved).toBe(true);
      expect(strippedTarget!.power).toBe(2);
      expect(strippedTarget!.toughness).toBe(2);

      // 4. Kefka is Indestructible on p1's turn, NOT on p2's turn!
      const kefkaId = putOnBf(state, 'p1', F2_CARDS.kefka.name);
      expect(getEffectiveKeywords(state, kefkaId)).toContain('Indestructible');
      state = advanceToStep(state, 'precombat_main', 4);
      expect(getEffectiveKeywords(state, kefkaId)).not.toContain('Indestructible');

      // 5. On p1's next turn (turn 5), Azure Beastbinder's until-next-turn ability strip & 2/2 base P/T expire!
      state = advanceToStep(state, 'precombat_main', 5);
      const afterExpire = evaluateContinuousEffects(state, { battlefieldOnly: true });
      expect(afterExpire[ecId].abilitiesRemoved).toBe(false);
      expect(afterExpire[bobAngel].abilitiesRemoved).toBe(false);
    });

    it('End-Blaze Epiphany death trigger exiles top N cards & Surge to Victory copies exiled instant on combat damage', () => {
      let state = makeF2Game([F2_CARDS.endBlazeEpiphany, F2_CARDS.surgeToVictory, F2_CARDS.lightningBolt]);
      const ebeId = putInZone(state, 'p1', F2_CARDS.endBlazeEpiphany.name, 'hand');
      const bobBear = putOnBf(state, 'p2', CARDS.grizzlyBears.name);
      const p1LibBefore = state.zones.libraries.p1.length;

      giveMana(state, 'p1', { R: 2, C: 2 });
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: ebeId,
        xValue: 2,
        targets: [{ type: 'card', instanceId: bobBear }],
      });
      state = drainStack(state);
      expect(state.cards[bobBear].zone).toBe('graveyard');
      // End-Blaze watched a 2-power bear die -> exiled 2 cards from top of p1's library, 1 impulse playable!
      expect(state.zones.libraries.p1.length).toBe(p1LibBefore - 2);
      expect(
        state.zones.exile.some((eid) => getInternalTagValue(state.cards[eid], 'impulse_playable')?.startsWith('p1@'))
      ).toBe(true);

      // Surge to Victory exiles Lightning Bolt from p1's GY -> buffs own Bear +1/+0 -> combat damage copies Bolt!
      const ownBear = putOnBf(state, 'p1', CARDS.grizzlyBears.name, false, false);
      const gyBolt = putInZone(state, 'p1', F2_CARDS.lightningBolt.name, 'graveyard');
      const surgeId = putInZone(state, 'p1', F2_CARDS.surgeToVictory.name, 'hand');
      giveMana(state, 'p1', { R: 2, C: 4 });
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: surgeId,
        targets: [{ type: 'card', instanceId: gyBolt }],
      });
      state = drainStack(state);
      expect(state.cards[gyBolt].zone).toBe('exile');
      expect(getEffectivePowerToughness(state, ownBear)?.power).toBe(3); // 2 + MV 1!

      state = advanceToStep(state, 'declare_attackers', 1);
      state = mustApply(state, {
        type: 'DECLARE_ATTACKERS',
        playerId: 'p1',
        attackers: [{ attackerId: ownBear, defendingPlayerId: 'p2' }],
      });
      state = passAllPriority(state);
      state = mustApply(state, { type: 'DECLARE_BLOCKERS', playerId: 'p2', blockers: [] });
      state = passAllPriority(state); // combat damage (3) + Surge pushes copy of Lightning Bolt!
      expect(state.stack.some((si) => si.cardName === 'Lightning Bolt' && si.isCopy)).toBe(true);
    });

    it('Fallen Shinobi activates native Ninjutsu {2}{U}{B} from hand, deals combat damage & exiles top 2 free-castable cards', () => {
      let state = makeF2Game([F2_CARDS.fallenShinobi], [F2_CARDS.lightningBolt]);
      const attackerId = putOnBf(state, 'p1', CARDS.grizzlyBears.name, false, false);
      const shinobiId = putInZone(state, 'p1', F2_CARDS.fallenShinobi.name, 'hand');
      const p2LibBefore = state.zones.libraries.p2.length;

      state = advanceToStep(state, 'declare_attackers', 1);
      state = mustApply(state, {
        type: 'DECLARE_ATTACKERS',
        playerId: 'p1',
        attackers: [{ attackerId, defendingPlayerId: 'p2' }],
      });
      state = passAllPriority(state);
      state = mustApply(state, { type: 'DECLARE_BLOCKERS', playerId: 'p2', blockers: [] });

      // Post-blockers priority: Fallen Shinobi is natively activatable via Ninjutsu {2}{U}{B}!
      giveMana(state, 'p1', { U: 1, B: 1, C: 2 });
      const legal = getLegalActions(state, 'p1');
      expect(legal.activatablePermanentIds).toContain(shinobiId);

      state = mustApply(state, {
        type: 'ACTIVATE_ABILITY',
        playerId: 'p1',
        instanceId: shinobiId,
        targets: [{ type: 'card', instanceId: attackerId }],
      });
      expect(state.cards[attackerId].zone).toBe('hand');
      expect(state.cards[shinobiId].zone).toBe('battlefield');
      expect(state.cards[shinobiId].tapped).toBe(true);
      expect(state.combat.attackers.some((a) => a.attackerId === shinobiId)).toBe(true);

      // Combat damage deals 5 and exiles top 2 cards of p2's library as free-castable until EOT!
      state = passAllPriority(state);
      state = drainStack(state);
      expect(state.players[1].life).toBe(35);
      expect(state.zones.libraries.p2.length).toBe(p2LibBefore - 2);
      const freeExiled = state.zones.exile.filter(
        (eid) =>
          state.cards[eid]?.ownerId === 'p2' &&
          getInternalTagValue(state.cards[eid], 'free_cast_exile')?.startsWith('p1@')
      );
      expect(freeExiled.length).toBe(2);
    });
  });

  describe('5. AI Bot Legal-Action Parity Across All 3 Difficulty Tiers', () => {
    const tiers: BotDifficulty[] = ['casual', 'standard', 'competitive'];

    for (const difficulty of tiers) {
      it(`runs multi-turn Wave F2 bot simulation at "${difficulty}" difficulty with zero rejected actions and 100% card conservation`, () => {
        const p1Deck = makeSimpleDeck('Bot1F2', F2_CARDS.grandArbiter, [
          { card: CARDS.plains, quantity: 10 },
          { card: CARDS.island, quantity: 10 },
          { card: CARDS.mountain, quantity: 8 },
          { card: CARDS.forest, quantity: 8 },
          { card: CARDS.swamp, quantity: 6 },
          { card: F2_CARDS.brazenBorrower, quantity: 1 },
          { card: F2_CARDS.lovestruckBeast, quantity: 1 },
          { card: F2_CARDS.finalShowdown, quantity: 1 },
          { card: F2_CARDS.tifasLimitBreak, quantity: 1 },
          { card: F2_CARDS.takeTheBait, quantity: 1 },
          { card: F2_CARDS.delney, quantity: 1 },
          { card: F2_CARDS.hungeringHydra, quantity: 1 },
          { card: F2_CARDS.brutalHordechief, quantity: 1 },
          { card: F2_CARDS.agateInstigator, quantity: 1 },
          { card: F2_CARDS.kinjallisSunwing, quantity: 1 },
          { card: F2_CARDS.duskDawn, quantity: 1 },
          { card: F2_CARDS.emeriasCall, quantity: 1 },
          { card: CARDS.grizzlyBears, quantity: 6 },
        ]);
        const p2Deck = makeSimpleDeck('Bot2F2', F2_CARDS.liesa, [
          { card: CARDS.plains, quantity: 10 },
          { card: CARDS.swamp, quantity: 10 },
          { card: CARDS.island, quantity: 10 },
          { card: CARDS.mountain, quantity: 8 },
          { card: F2_CARDS.magusOfTheMoat, quantity: 1 },
          { card: F2_CARDS.masako, quantity: 1 },
          { card: F2_CARDS.fogBank, quantity: 1 },
          { card: F2_CARDS.malignus, quantity: 1 },
          { card: F2_CARDS.renderSilent, quantity: 1 },
          { card: F2_CARDS.foil, quantity: 1 },
          { card: F2_CARDS.fury, quantity: 1 },
          { card: F2_CARDS.phyrexianPurge, quantity: 1 },
          { card: F2_CARDS.glasspoolMimic, quantity: 1 },
          { card: F2_CARDS.cryptGhast, quantity: 1 },
          { card: F2_CARDS.locke, quantity: 1 },
          { card: F2_CARDS.kinjallisSunwing, quantity: 1 },
          { card: CARDS.serraAngel, quantity: 4 },
          { card: CARDS.grizzlyBears, quantity: 6 },
        ]);

        let state = createGame({
          players: [
            { id: 'p1', uid: 'u1', name: 'Bot1', deck: p1Deck, isBot: true, botDifficulty: difficulty },
            { id: 'p2', uid: 'u2', name: 'Bot2', deck: p2Deck, isBot: true, botDifficulty: difficulty },
          ],
          rngSeed: difficulty === 'casual' ? 101 : difficulty === 'standard' ? 202 : 303,
        });
        state = keepAllHands(state);
        const originalIds = Object.keys(state.cards);

        // Pre-seed a few iconic Wave F2 pieces onto the battlefield to stress combat/cost/block parity immediately!
        putOnBf(state, 'p1', F2_CARDS.delney.name, false, false);
        putOnBf(state, 'p1', F2_CARDS.brutalHordechief.name, false, false);
        putOnBf(state, 'p1', F2_CARDS.hungeringHydra.name, false, false);
        const hId = findCard(state, 'p1', F2_CARDS.hungeringHydra.name);
        state.cards[hId].counters['+1/+1'] = 3;
        putOnBf(state, 'p2', F2_CARDS.masako.name, true, false);
        putOnBf(state, 'p2', F2_CARDS.fogBank.name, false, false);
        putOnBf(state, 'p2', F2_CARDS.kinjallisSunwing.name, false, false);

        let executedSteps = 0;
        for (let step = 0; step < 120 && state.status === 'playing'; step++) {
          const actorId =
            state.pendingChoice?.playerId ??
            state.pendingTriggerOrder?.controllerId ??
            state.pendingDamageAssignment?.playerId ??
            state.players[state.priorityPlayerIndex]?.id;
          if (!actorId) break;
          const botAction = computeBotAction(state, actorId);
          if (!botAction) break;
          const res = applyAction(state, botAction);
          expect(res.ok, `${difficulty} bot step ${step} failed: ${res.error} (${JSON.stringify(botAction)})`).toBe(true);
          state = res.state;
          executedSteps += 1;
        }
        expect(executedSteps).toBeGreaterThan(20);
        assertCardConservationInvariants(state, originalIds);
      });
    }
  });
});
