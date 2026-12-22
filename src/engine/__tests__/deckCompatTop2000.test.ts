import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CardData } from '@/types';
import {
  canCardBeCommander,
  deriveCardColorIdentity,
  getPartnerVariant,
  isValidCommanderPair,
  validateDeck,
} from '../deckValidator';
import { CARDS, makeCard, makeSimpleDeck } from './testHelpers';
import { archidektService } from '@/services/archidektService';
import {
  clearScryfallCaches,
  mapScryfallCard,
  normalizeCardLookupName,
} from '@/services/scryfallService';

function makeTestCard(overrides: Partial<CardData> & { name: string }): CardData {
  return {
    ...makeCard(overrides),
    cardFaces: overrides.cardFaces,
  };
}

const WASTES = makeTestCard({
  name: 'Wastes',
  typeLine: 'Basic Land',
  oracleText: '{T}: Add {C}.',
  colorIdentity: [],
  producedMana: ['C'],
});

const SNOW_WASTES = makeCard({
  name: 'Snow-Covered Wastes',
  typeLine: 'Basic Snow Land',
  oracleText: '{T}: Add {C}.',
  colorIdentity: [],
  producedMana: ['C'],
});

describe('Top-2,000 Commander Legality & Pairing Rules (CR 903 / 702.124)', () => {
  it('supports generic Partner including Planeswalker Partners (Tevesh Szat + Tymna)', () => {
    const teveshSzat = makeCard({
      name: 'Tevesh Szat, Doom of Fools',
      manaCost: '{4}{B}',
      cmc: 5,
      typeLine: 'Legendary Planeswalker — Szat',
      oracleText:
        '+2: Create two 0/1 black Thrull creature tokens.\nTevesh Szat, Doom of Fools can be your commander.\nPartner',
      colors: ['B'],
      colorIdentity: ['B'],
      keywords: ['Partner'],
      loyalty: '4',
    });
    const tymna = makeCard({
      name: 'Tymna the Weaver',
      manaCost: '{1}{W}{B}',
      cmc: 3,
      typeLine: 'Legendary Creature — Human Cleric',
      oracleText: 'Lifelink\nPartner',
      colors: ['W', 'B'],
      colorIdentity: ['W', 'B'],
      keywords: ['Lifelink', 'Partner'],
      power: '2',
      toughness: '2',
    });

    expect(canCardBeCommander(teveshSzat)).toBe(true);
    expect(isValidCommanderPair(teveshSzat, tymna)).toBe(true);

    const deck = makeSimpleDeck('TeveshTymna', teveshSzat, [{ card: CARDS.swamp, quantity: 98 }], tymna);
    const res = validateDeck(deck);
    expect(res.isLegal).toBe(true);
    expect(res.colorIdentity).toEqual(['W', 'B']);
  });

  it('supports mutual Partner With pairs and rejects mismatched Partner With / generic Partner pairings', () => {
    const frodo = makeCard({
      name: 'Frodo, Adventurous Hobbit',
      manaCost: '{1}{W}',
      typeLine: 'Legendary Creature — Halfling Scout',
      oracleText: 'Vigilance\nPartner with Sam, Loyal Attendant',
      colors: ['W'],
      colorIdentity: ['W', 'B'],
      keywords: ['Partner with', 'Vigilance', 'Partner'],
      power: '1',
      toughness: '3',
    });
    const sam = makeCard({
      name: 'Sam, Loyal Attendant',
      manaCost: '{1}{W}{G}',
      typeLine: 'Legendary Creature — Halfling Peasant',
      oracleText: 'Partner with Frodo, Adventurous Hobbit',
      colors: ['W', 'G'],
      colorIdentity: ['W', 'G'],
      keywords: ['Partner with', 'Food', 'Partner'],
      power: '2',
      toughness: '4',
    });
    const kraum = makeCard({
      name: "Kraum, Ludevic's Opus",
      manaCost: '{3}{U}{R}',
      typeLine: 'Legendary Creature — Zombie Horror',
      oracleText: 'Flying, haste\nPartner',
      colors: ['U', 'R'],
      colorIdentity: ['U', 'R'],
      keywords: ['Flying', 'Haste', 'Partner'],
      power: '4',
      toughness: '4',
    });

    expect(isValidCommanderPair(frodo, sam)).toBe(true);
    expect(isValidCommanderPair(frodo, kraum)).toBe(false);

    const legal = validateDeck(
      makeSimpleDeck('FrodoSam', frodo, [{ card: CARDS.plains, quantity: 98 }], sam),
    );
    expect(legal.isLegal).toBe(true);
    expect(legal.colorIdentity).toEqual(['W', 'B', 'G']);

    const mismatched = validateDeck(
      makeSimpleDeck('FrodoKraum', frodo, [{ card: CARDS.plains, quantity: 98 }], kraum),
    );
    expect(mismatched.isLegal).toBe(false);
    expect(mismatched.warnings.some((w) => w.code === 'INVALID_PARTNER')).toBe(true);
  });

  it('supports Choose a Background + Legendary Background and rejects invalid Background combos', () => {
    const karlach = makeCard({
      name: 'Karlach, Fury of Avernus',
      manaCost: '{4}{R}',
      typeLine: 'Legendary Creature — Tiefling Barbarian',
      oracleText: 'Choose a Background',
      colors: ['R'],
      colorIdentity: ['R'],
      power: '5',
      toughness: '4',
    });
    const passionateArchaeologist = makeCard({
      name: 'Passionate Archaeologist',
      manaCost: '{1}{R}',
      typeLine: 'Legendary Enchantment — Background',
      oracleText: 'Commander creatures you own have "Whenever you cast a spell from exile, this creature deals damage equal to that spell\'s mana value to target opponent."',
      colors: ['R'],
      colorIdentity: ['R'],
    });
    const folkHero = makeCard({
      name: 'Folk Hero',
      manaCost: '{1}{W}',
      typeLine: 'Legendary Enchantment — Background',
      oracleText: 'Commander creatures you own have "Whenever you cast a spell that shares a creature type with this creature, draw a card."',
      colors: ['W'],
      colorIdentity: ['W'],
    });

    // Legal pair (Boros via Red commander + White background)
    const pairRes = validateDeck(
      makeSimpleDeck('KarlachFolk', karlach, [{ card: CARDS.plains, quantity: 98 }], folkHero),
    );
    expect(pairRes.isLegal).toBe(true);
    expect(pairRes.colorIdentity).toEqual(['W', 'R']);

    // Solo Choose a Background commander is legal
    const soloCmd = validateDeck(
      makeSimpleDeck('KarlachSolo', karlach, [{ card: CARDS.mountain, quantity: 99 }]),
    );
    expect(soloCmd.isLegal).toBe(true);

    // Solo Background is illegal
    const soloBg = validateDeck(
      makeSimpleDeck('SoloBG', folkHero, [{ card: CARDS.plains, quantity: 99 }]),
    );
    expect(soloBg.isLegal).toBe(false);

    // Two Backgrounds together is illegal
    const doubleBg = validateDeck(
      makeSimpleDeck('DoubleBG', passionateArchaeologist, [{ card: CARDS.plains, quantity: 98 }], folkHero),
    );
    expect(doubleBg.isLegal).toBe(false);
    expect(doubleBg.warnings.some((w) => w.code === 'INVALID_PARTNER')).toBe(true);
  });

  it('supports CR 702.124j Partner—<variant> (Character select, Father & son, Survivors, Friends forever) and blocks cross-pairing', () => {
    const donatello = makeCard({
      name: 'Donatello, the Brains',
      manaCost: '{2}{U}',
      typeLine: 'Legendary Creature — Mutant Ninja Turtle',
      oracleText:
        'If one or more tokens would be created under your control, those tokens plus a Mutagen token are created instead.\nPartner—Character select (You can have two commanders if both have this ability.)',
      colors: ['U'],
      colorIdentity: ['U'],
      keywords: ['Partner'], // Real Scryfall JSON includes generic "Partner" keyword here!
      power: '2',
      toughness: '4',
    });
    const raphael = makeCard({
      name: 'Raphael, the Muscle',
      manaCost: '{4}{R}',
      typeLine: 'Legendary Creature — Mutant Ninja Turtle',
      oracleText: 'When Raphael enters, create a Mutagen token.\nPartner—Character select',
      colors: ['R'],
      colorIdentity: ['R'],
      keywords: ['Partner'],
      power: '5',
      toughness: '4',
    });
    const atreus = makeCard({
      name: 'Atreus, Impulsive Son',
      manaCost: '{U}{R}',
      typeLine: 'Legendary Creature — God Archer',
      oracleText: 'Reach\nPartner—Father & son (You can have two commanders if both have this ability.)',
      colors: ['U', 'R'],
      colorIdentity: ['U', 'R'],
      keywords: ['Reach', 'Partner'],
      power: '2',
      toughness: '2',
    });
    const kratos = makeCard({
      name: 'Kratos, Stoic Father',
      manaCost: '{2}{R}{W}',
      typeLine: 'Legendary Creature — God Warrior',
      oracleText: 'Partner—Father & son',
      colors: ['R', 'W'],
      colorIdentity: ['R', 'W'],
      keywords: ['Partner'],
      power: '4',
      toughness: '4',
    });
    const survivorA = makeCard({
      name: 'Joel, Resolute Survivor',
      typeLine: 'Legendary Creature — Human',
      oracleText: 'Partner—Survivors',
      colors: ['G'],
      colorIdentity: ['G'],
      keywords: ['Partner'],
    });
    const survivorB = makeCard({
      name: 'Ellie, Fearless Survivor',
      typeLine: 'Legendary Creature — Human',
      oracleText: 'Partner—Survivors',
      colors: ['W'],
      colorIdentity: ['W'],
      keywords: ['Partner'],
    });
    const legacyFriendsForever = makeCard({
      name: 'Cecily, Haunted Mage',
      typeLine: 'Legendary Creature — Human Wizard',
      oracleText: 'Friends forever',
      colors: ['U', 'B', 'R'],
      colorIdentity: ['U', 'B', 'R'],
      keywords: ['Friends forever'],
    });
    const updatedFriendsForever = makeCard({
      name: 'Sophina, Spearsage Deserter',
      typeLine: 'Legendary Creature — Human Soldier',
      oracleText: 'Partner—Friends forever',
      colors: ['R', 'W'],
      colorIdentity: ['R', 'W'],
      keywords: ['Partner'],
    });
    const genericPartner = makeCard({
      name: 'Thrasios, Triton Hero',
      typeLine: 'Legendary Creature — Merfolk Wizard',
      oracleText: 'Partner',
      colors: ['G', 'U'],
      colorIdentity: ['G', 'U'],
      keywords: ['Partner'],
    });

    expect(getPartnerVariant(donatello)).toBe('character select');
    expect(getPartnerVariant(atreus)).toBe('father & son');
    expect(getPartnerVariant(survivorA)).toBe('survivors');
    expect(getPartnerVariant(legacyFriendsForever)).toBe('friends forever');
    expect(getPartnerVariant(updatedFriendsForever)).toBe('friends forever');

    // Valid same-variant pairings
    expect(isValidCommanderPair(donatello, raphael)).toBe(true);
    expect(isValidCommanderPair(atreus, kratos)).toBe(true);
    expect(isValidCommanderPair(survivorA, survivorB)).toBe(true);
    expect(isValidCommanderPair(legacyFriendsForever, updatedFriendsForever)).toBe(true);

    // Cross-variant and variant+generic Partner pairings MUST fail!
    expect(isValidCommanderPair(donatello, atreus)).toBe(false);
    expect(isValidCommanderPair(donatello, genericPartner)).toBe(false);
    expect(isValidCommanderPair(atreus, genericPartner)).toBe(false);
    expect(isValidCommanderPair(legacyFriendsForever, genericPartner)).toBe(false);
    expect(isValidCommanderPair(donatello, donatello)).toBe(false);

    const tmntDeck = validateDeck(
      makeSimpleDeck('TMNT', donatello, [{ card: CARDS.island, quantity: 98 }], raphael),
    );
    expect(tmntDeck.isLegal).toBe(true);
    expect(tmntDeck.colorIdentity).toEqual(['U', 'R']);

    const illegalCross = validateDeck(
      makeSimpleDeck('BadCross', donatello, [{ card: CARDS.island, quantity: 98 }], genericPartner),
    );
    expect(illegalCross.isLegal).toBe(false);
    expect(illegalCross.warnings.some((w) => w.code === 'INVALID_PARTNER')).toBe(true);
  });

  it("supports Doctor's Companion + Time Lord Doctor and rejects non-Doctor Time Lords & Changelings", () => {
    const tenthDoctor = makeCard({
      name: 'The Tenth Doctor',
      manaCost: '{3}{U}{R}',
      typeLine: 'Legendary Creature — Time Lord Doctor',
      colors: ['U', 'R'],
      colorIdentity: ['U', 'R'],
      power: '3',
      toughness: '5',
    });
    const k9 = makeCard({
      name: 'K-9, Mark I',
      manaCost: '{U}',
      typeLine: 'Legendary Artifact Creature — Robot Dog',
      oracleText: "Doctor's companion (You can have two commanders if the other is the Doctor.)",
      colors: ['U'],
      colorIdentity: ['U'],
      keywords: ["Doctor's companion"],
      power: '1',
      toughness: '1',
    });
    const sarahJane = makeCard({
      name: 'Sarah Jane Smith',
      manaCost: '{1}{W}',
      typeLine: 'Legendary Creature — Human Detective',
      oracleText: "Doctor's companion",
      colors: ['W'],
      colorIdentity: ['W'],
      keywords: ["Doctor's companion"],
    });
    const docSamson = makeCard({
      name: 'Doc Samson, Super Psychiatrist',
      typeLine: 'Legendary Creature — Gamma Doctor Hero',
      colors: ['G', 'U'],
      colorIdentity: ['G', 'U'],
    });
    const theMaster = makeCard({
      name: 'The Master, Multiplied',
      typeLine: 'Legendary Creature — Time Lord Rogue',
      colors: ['B', 'R'],
      colorIdentity: ['B', 'R'],
    });
    const morophon = makeCard({
      name: 'Morophon, the Boundless',
      typeLine: 'Legendary Creature — Shapeshifter',
      oracleText: 'Changeling',
      keywords: ['Changeling'],
      colorIdentity: ['W', 'U', 'B', 'R', 'G'],
    });

    expect(isValidCommanderPair(tenthDoctor, k9)).toBe(true);
    expect(isValidCommanderPair(sarahJane, tenthDoctor)).toBe(true);
    expect(isValidCommanderPair(docSamson, k9)).toBe(false);
    expect(isValidCommanderPair(theMaster, k9)).toBe(false);
    expect(isValidCommanderPair(morophon, k9)).toBe(false);
    expect(isValidCommanderPair(k9, sarahJane)).toBe(false);

    const whoDeck = validateDeck(
      makeSimpleDeck('JeskaiWho', tenthDoctor, [{ card: CARDS.plains, quantity: 98 }], sarahJane),
    );
    expect(whoDeck.isLegal).toBe(true);
    expect(whoDeck.colorIdentity).toEqual(['W', 'U', 'R']);
  });

  it('supports 2025 Commander Rule: Legendary Vehicles & Spacecraft with printed P/T, and rejects Spacecraft without P/T', () => {
    const shorikai = makeCard({
      name: 'Shorikai, Genesis Engine',
      manaCost: '{2}{W}{U}',
      typeLine: 'Legendary Artifact — Vehicle',
      oracleText: '{1}, {T}: Draw two cards, then discard a card. Create a 1/1 colorless Pilot creature token.\nCrew 8',
      colors: ['W', 'U'],
      colorIdentity: ['W', 'U'],
      power: '8',
      toughness: '8',
      canBeCommander: false, // Even if stale cached data has false, validator enforces 2025 CR 903.3!
    });
    const dawnsire = makeCard({
      name: 'Dawnsire, Sunstar Dreadnought',
      manaCost: '{5}',
      typeLine: 'Legendary Artifact — Spacecraft',
      oracleText: 'Station\n10+ | Whenever you attack, Dawnsire deals 100 damage.\n20+ | Flying',
      colors: [],
      colorIdentity: [],
      power: '20',
      toughness: '20',
    });
    const hearthhull = makeCard({
      name: 'Hearthhull, the Worldseed',
      manaCost: '{1}{B}{R}{G}',
      typeLine: 'Legendary Artifact — Spacecraft',
      oracleText: 'Station',
      colors: ['B', 'R', 'G'],
      colorIdentity: ['B', 'R', 'G'],
      power: '6',
      toughness: '7',
    });
    const eternityElevator = makeCard({
      name: 'The Eternity Elevator',
      manaCost: '{5}',
      typeLine: 'Legendary Artifact — Spacecraft',
      oracleText: 'Station',
      colors: [],
      colorIdentity: [],
      // No printed P/T -> NOT legal as commander!
    });
    const smugglersCopter = makeCard({
      name: "Smuggler's Copter",
      manaCost: '{2}',
      typeLine: 'Artifact — Vehicle',
      power: '3',
      toughness: '3',
    });

    expect(canCardBeCommander(shorikai)).toBe(true);
    expect(canCardBeCommander(dawnsire)).toBe(true);
    expect(canCardBeCommander(hearthhull)).toBe(true);
    expect(canCardBeCommander(eternityElevator)).toBe(false);
    expect(canCardBeCommander(smugglersCopter)).toBe(false);

    expect(
      validateDeck(makeSimpleDeck('ShorikaiDeck', shorikai, [{ card: CARDS.plains, quantity: 99 }])).isLegal,
    ).toBe(true);
    expect(
      validateDeck(makeSimpleDeck('DawnsireDeck', dawnsire, [{ card: WASTES, quantity: 99 }])).isLegal,
    ).toBe(true);
    expect(
      validateDeck(makeSimpleDeck('ElevatorDeck', eternityElevator, [{ card: WASTES, quantity: 99 }])).isLegal,
    ).toBe(false);
  });

  it('supports Planeswalker commanders ("can be your commander" and Grist CDA) and rejects regular Planeswalkers', () => {
    const grist = makeCard({
      name: 'Grist, the Hunger Tide',
      manaCost: '{1}{B}{G}',
      typeLine: 'Legendary Planeswalker — Grist',
      oracleText:
        "As long as Grist isn't on the battlefield, it's a 1/1 Insect creature in addition to its other types.\n+1: Create a 1/1 black and green Insect creature token, then mill a card.",
      colors: ['B', 'G'],
      colorIdentity: ['B', 'G'],
      loyalty: '3',
    });
    const daretti = makeCard({
      name: 'Daretti, Scrap Savant',
      manaCost: '{3}{R}',
      typeLine: 'Legendary Planeswalker — Daretti',
      oracleText: '+2: Discard up to two cards, then draw that many cards.\nDaretti, Scrap Savant can be your commander.',
      colors: ['R'],
      colorIdentity: ['R'],
      loyalty: '3',
    });
    const jace = makeCard({
      name: 'Jace, the Mind Sculptor',
      manaCost: '{2}{U}{U}',
      typeLine: 'Legendary Planeswalker — Jace',
      oracleText: '+2: Look at the top card of target player\'s library.',
      colors: ['U'],
      colorIdentity: ['U'],
      loyalty: '3',
    });

    expect(canCardBeCommander(grist)).toBe(true);
    expect(canCardBeCommander(daretti)).toBe(true);
    expect(canCardBeCommander(jace)).toBe(false);

    expect(
      validateDeck(makeSimpleDeck('GristDeck', grist, [{ card: CARDS.forest, quantity: 99 }])).isLegal,
    ).toBe(true);
    expect(
      validateDeck(makeSimpleDeck('JaceDeck', jace, [{ card: CARDS.island, quantity: 99 }])).isLegal,
    ).toBe(false);
  });

  it('supports Transforming DFC, Modal DFC, Meld, Adventure, and Colorless Eldrazi commanders', () => {
    const esika: CardData = makeTestCard({
      name: 'Esika, God of the Tree // The Prismatic Bridge',
      manaCost: '{1}{G}{G}',
      typeLine: 'Legendary Creature — God // Legendary Enchantment',
      colors: ['G'],
      colorIdentity: [], // Force derivation across both faces!
      layout: 'modal_dfc',
      cardFaces: [
        {
          name: 'Esika, God of the Tree',
          manaCost: '{1}{G}{G}',
          typeLine: 'Legendary Creature — God',
          oracleText: 'Vigilance',
          colors: ['G'],
          power: '1',
          toughness: '4',
        },
        {
          name: 'The Prismatic Bridge',
          manaCost: '{W}{U}{B}{R}{G}',
          typeLine: 'Legendary Enchantment',
          oracleText: 'At the beginning of your upkeep, reveal cards from the top of your library.',
          colors: ['W', 'U', 'B', 'R', 'G'],
        },
      ],
    });
    const valki: CardData = makeTestCard({
      name: 'Valki, God of Lies // Tibalt, Cosmic Impostor',
      manaCost: '{1}{B}',
      typeLine: 'Legendary Creature — God // Legendary Planeswalker — Tibalt',
      colors: ['B'],
      colorIdentity: [],
      layout: 'modal_dfc',
      cardFaces: [
        { name: 'Valki, God of Lies', manaCost: '{1}{B}', typeLine: 'Legendary Creature — God', colors: ['B'] },
        { name: 'Tibalt, Cosmic Impostor', manaCost: '{5}{B}{R}', typeLine: 'Legendary Planeswalker — Tibalt', colors: ['B', 'R'] },
      ],
    });
    const ulalek = makeCard({
      name: 'Ulalek, Fused Atrocity',
      manaCost: '{C/W}{C/U}{C/B}{C/R}{C/G}',
      typeLine: 'Legendary Creature — Eldrazi',
      oracleText: 'Devoid',
      colors: [],
      colorIdentity: [], // Must derive WUBRG from {C/W}..{C/G}!
      power: '2',
      toughness: '5',
    });
    const zhulodok = makeCard({
      name: 'Zhulodok, Void Gorger',
      manaCost: '{5}{C}',
      typeLine: 'Legendary Creature — Eldrazi',
      colors: [],
      colorIdentity: [],
      power: '7',
      toughness: '4',
    });
    const urzaMeld = makeCard({
      name: 'Urza, Lord Protector',
      manaCost: '{1}{W}{U}',
      typeLine: 'Legendary Creature — Human Artificer',
      colors: ['W', 'U'],
      colorIdentity: ['W', 'U'],
      layout: 'meld',
      power: '2',
      toughness: '4',
    });
    const brunaMeld = makeCard({
      name: 'Bruna, the Fading Light',
      manaCost: '{5}{W}{W}',
      typeLine: 'Legendary Creature — Angel Horror',
      colors: ['W'],
      colorIdentity: ['W'],
      layout: 'meld',
    });
    const giselaMeld = makeCard({
      name: 'Gisela, the Broken Blade',
      manaCost: '{2}{W}{W}',
      typeLine: 'Legendary Creature — Angel Horror',
      colors: ['W'],
      colorIdentity: ['W'],
      layout: 'meld',
    });
    const spdr = makeCard({
      name: 'SP//dr, Piloted by Peni',
      manaCost: '{W}{U}',
      typeLine: 'Legendary Artifact Creature — Spider Pilot',
      colors: ['W', 'U'],
      colorIdentity: ['W', 'U'],
      power: '3',
      toughness: '3',
    });

    expect(canCardBeCommander(esika)).toBe(true);
    expect(deriveCardColorIdentity(esika)).toEqual(['W', 'U', 'B', 'R', 'G']);
    expect(canCardBeCommander(valki)).toBe(true);
    expect(deriveCardColorIdentity(valki)).toEqual(['B', 'R']);
    expect(deriveCardColorIdentity(ulalek)).toEqual(['W', 'U', 'B', 'R', 'G']);
    expect(canCardBeCommander(urzaMeld)).toBe(true);
    expect(canCardBeCommander(spdr)).toBe(true);

    // Meld pairs are legal SOLO, NOT as a 2-commander pair
    expect(
      validateDeck(makeSimpleDeck('BrunaSolo', brunaMeld, [{ card: giselaMeld, quantity: 1 }, { card: CARDS.plains, quantity: 98 }])).isLegal,
    ).toBe(true);
    expect(
      validateDeck(makeSimpleDeck('BriselaPair', brunaMeld, [{ card: CARDS.plains, quantity: 98 }], giselaMeld)).isLegal,
    ).toBe(false);

    // Colorless commander allows Wastes + Snow-Covered Wastes but rejects colored cards
    const colorlessLegal = validateDeck(
      makeSimpleDeck('ColorlessEldrazi', zhulodok, [
        { card: CARDS.solRing, quantity: 1 },
        { card: WASTES, quantity: 50 },
        { card: SNOW_WASTES, quantity: 48 },
      ]),
    );
    expect(colorlessLegal.isLegal).toBe(true);
    expect(colorlessLegal.colorIdentity).toEqual([]);

    const colorlessIllegal = validateDeck(
      makeSimpleDeck('ColorlessWithPlains', zhulodok, [
        { card: CARDS.plains, quantity: 1 },
        { card: WASTES, quantity: 98 },
      ]),
    );
    expect(colorlessIllegal.isLegal).toBe(false);
    expect(colorlessIllegal.warnings.some((w) => w.code === 'COLOR_IDENTITY')).toBe(true);
  });

  it('derives accurate color identity for DFC back-face color indicators, basic land types, Phyrexian hybrid, Extort, and Fallaji Wayfarer', () => {
    const archangelAvacyn = makeTestCard({
      name: 'Archangel Avacyn // Avacyn, the Purifier',
      manaCost: '{3}{W}{W}',
      typeLine: 'Legendary Creature — Angel // Legendary Creature — Angel',
      colors: ['W'],
      colorIdentity: ['W'], // Simulate incomplete front-only identity
      layout: 'transform',
      cardFaces: [
        { name: 'Archangel Avacyn', manaCost: '{3}{W}{W}', typeLine: 'Legendary Creature — Angel', colors: ['W'] },
        { name: 'Avacyn, the Purifier', manaCost: '', typeLine: 'Legendary Creature — Angel', colors: ['R'] },
      ],
    });
    const westvaleAbbey = makeTestCard({
      name: 'Westvale Abbey // Ormendahl, Profane Prince',
      typeLine: 'Land // Legendary Creature — Demon',
      colors: [],
      colorIdentity: [],
      layout: 'transform',
      cardFaces: [
        { name: 'Westvale Abbey', manaCost: '', typeLine: 'Land', oracleText: '{T}: Add {C}.', colors: [] },
        { name: 'Ormendahl, Profane Prince', manaCost: '', typeLine: 'Legendary Creature — Demon', colors: ['B'] },
      ],
    });
    const garrukRelentless = makeTestCard({
      name: 'Garruk Relentless // Garruk, the Veil-Cursed',
      manaCost: '{3}{G}',
      typeLine: 'Legendary Planeswalker — Garruk // Legendary Planeswalker — Garruk',
      colors: ['G'],
      colorIdentity: [],
      layout: 'transform',
      cardFaces: [
        { name: 'Garruk Relentless', manaCost: '{3}{G}', typeLine: 'Legendary Planeswalker — Garruk', colors: ['G'] },
        { name: 'Garruk, the Veil-Cursed', manaCost: '', typeLine: 'Legendary Planeswalker — Garruk', colors: ['B', 'G'] },
      ],
    });
    const tamiyoCompleated = makeCard({
      name: 'Tamiyo, Compleated Sage',
      manaCost: '{2}{G}{G/U/P}{U}',
      typeLine: 'Legendary Planeswalker — Tamiyo',
      colors: [],
      colorIdentity: [],
    });
    const wateryGrave = makeCard({
      name: 'Watery Grave',
      typeLine: 'Land — Island Swamp',
      oracleText: '({T}: Add {U} or {B}.)\nAs Watery Grave enters, you may pay 2 life.',
      colors: [],
      colorIdentity: [],
    });
    const urborg = makeCard({
      name: 'Urborg, Tomb of Yawgmoth',
      typeLine: 'Legendary Land',
      oracleText: 'Each land is a Swamp in addition to its other land types.',
      colors: [],
      colorIdentity: [],
    });
    const fallajiWayfarer = makeCard({
      name: 'Fallaji Wayfarer',
      manaCost: '{2}{G}',
      typeLine: 'Creature — Human Scout',
      oracleText: "Fallaji Wayfarer is all colors. This ability doesn't affect its color identity.",
      colors: ['W', 'U', 'B', 'R', 'G'],
      colorIdentity: ['G'],
    });

    expect(deriveCardColorIdentity(archangelAvacyn)).toEqual(['W', 'R']);
    expect(deriveCardColorIdentity(westvaleAbbey)).toEqual(['B']);
    expect(deriveCardColorIdentity(garrukRelentless)).toEqual(['B', 'G']);
    expect(deriveCardColorIdentity(tamiyoCompleated)).toEqual(['U', 'G']);
    expect(deriveCardColorIdentity(wateryGrave)).toEqual(['U', 'B']);
    expect(deriveCardColorIdentity(urborg)).toEqual([]);
    expect(deriveCardColorIdentity(fallajiWayfarer)).toEqual(['G']);

    // Westvale Abbey (back-face black indicator) MUST be rejected in a Mono-White deck!
    const monoWCmd = makeCard({
      name: 'Giada, Font of Hope',
      typeLine: 'Legendary Creature — Angel',
      colorIdentity: ['W'],
    });
    const badAbbey = validateDeck(
      makeSimpleDeck('WhiteAbbey', monoWCmd, [
        { card: westvaleAbbey, quantity: 1 },
        { card: CARDS.plains, quantity: 98 },
      ]),
    );
    expect(badAbbey.isLegal).toBe(false);
    expect(badAbbey.warnings.some((w) => w.code === 'COLOR_IDENTITY' && w.cardName === westvaleAbbey.name)).toBe(true);

    // Non-creature front face transform cards CANNOT be commanders
    expect(canCardBeCommander(westvaleAbbey)).toBe(false);
  });

  it('validates unlimited-copy & limited-multi-copy cards (Cid, Hare Apparent, Slime, Tempest Hawk, Nazgûl, Seven Dwarves) and updated banlist', () => {
    const cid = makeCard({
      name: 'Cid, Timeless Artificer',
      manaCost: '{2}{W}{U}',
      typeLine: 'Legendary Creature — Human Artificer',
      oracleText: 'A deck can have any number of cards named Cid, Timeless Artificer.',
      colors: ['W', 'U'],
      colorIdentity: ['W', 'U'],
    });
    // 1x Cid as commander + 30x Cid in the 99 + 69 Plains = 100 LEGAL!
    const cidDeck = validateDeck(
      makeSimpleDeck('CidTribal', cid, [
        { card: cid, quantity: 30 },
        { card: CARDS.plains, quantity: 69 },
      ]),
    );
    expect(cidDeck.isLegal).toBe(true);

    const hareApparent = makeCard({
      name: 'Hare Apparent',
      manaCost: '{1}{W}',
      typeLine: 'Creature — Rabbit Noble',
      oracleText: 'A deck can have any number of cards named Hare Apparent.',
      colorIdentity: ['W'],
    });
    const hareDeck = validateDeck(
      makeSimpleDeck('Hares', CARDS.aurelia, [
        { card: hareApparent, quantity: 40 },
        { card: CARDS.plains, quantity: 59 },
      ]),
    );
    expect(hareDeck.isLegal).toBe(true);

    const nazgulAccented = makeCard({
      name: 'Nazgûl',
      manaCost: '{2}{B}',
      typeLine: 'Creature — Wraith Knight',
      oracleText: 'A deck can have up to nine cards named Nazgûl.',
      colorIdentity: ['B'],
    });
    const nazgulAscii = makeCard({
      name: 'Nazgul',
      manaCost: '{2}{B}',
      typeLine: 'Creature — Wraith Knight',
      oracleText: 'A deck can have up to nine cards named Nazgûl.',
      colorIdentity: ['B'],
    });
    expect(
      validateDeck(
        makeSimpleDeck('NineNazgul', CARDS.meren, [
          { card: nazgulAccented, quantity: 9 },
          { card: CARDS.swamp, quantity: 90 },
        ]),
      ).isLegal,
    ).toBe(true);
    // 5 Nazgûl + 5 Nazgul = 10 > 9 -> ILLEGAL (diacritic normalization prevents bypass!)
    const tenNazgul = validateDeck(
      makeSimpleDeck('TenNazgul', CARDS.meren, [
        { card: nazgulAccented, quantity: 5 },
        { card: nazgulAscii, quantity: 5 },
        { card: CARDS.swamp, quantity: 89 },
      ]),
    );
    expect(tenNazgul.isLegal).toBe(false);
    expect(tenNazgul.warnings.some((w) => w.code === 'DUPLICATE_CARD')).toBe(true);

    // Seven Dwarves: 7 ok, 8 illegal
    const sevenDwarves = makeCard({
      name: 'Seven Dwarves',
      manaCost: '{1}{R}',
      typeLine: 'Creature — Dwarf',
      colorIdentity: ['R'],
    });
    expect(
      validateDeck(
        makeSimpleDeck('SevenOk', CARDS.aurelia, [
          { card: sevenDwarves, quantity: 7 },
          { card: CARDS.mountain, quantity: 92 },
        ]),
      ).isLegal,
    ).toBe(true);
    expect(
      validateDeck(
        makeSimpleDeck('EightBad', CARDS.aurelia, [
          { card: sevenDwarves, quantity: 8 },
          { card: CARDS.mountain, quantity: 91 },
        ]),
      ).isLegal,
    ).toBe(false);

    // 2025/2026 unbanned cards (Braids, Cabal Minion; Gifts Ungiven; Griselbrand) are legal; Erayo flip card stays banned
    const braids = makeCard({
      name: 'Braids, Cabal Minion',
      typeLine: 'Legendary Creature — Human Minion',
      colorIdentity: ['B'],
    });
    const griselbrand = makeCard({
      name: 'Griselbrand',
      typeLine: 'Legendary Creature — Demon',
      colorIdentity: ['B'],
    });
    const gifts = makeCard({
      name: 'Gifts Ungiven',
      typeLine: 'Instant',
      colorIdentity: ['U'],
    });
    const erayoFlip = makeCard({
      name: "Erayo, Soratami Ascendant // Erayo's Essence",
      typeLine: 'Legendary Creature — Moonfolk Monk // Legendary Enchantment',
      colorIdentity: ['U'],
    });
    expect(
      validateDeck(makeSimpleDeck('BraidsLegal', braids, [{ card: griselbrand, quantity: 1 }, { card: CARDS.swamp, quantity: 98 }])).isLegal,
    ).toBe(true);
    expect(
      validateDeck(makeSimpleDeck('GiftsLegal', CARDS.aesi, [{ card: gifts, quantity: 1 }, { card: CARDS.island, quantity: 98 }])).isLegal,
    ).toBe(true);
    const erayoRes = validateDeck(
      makeSimpleDeck('ErayoBanned', erayoFlip, [{ card: CARDS.island, quantity: 99 }]),
    );
    expect(erayoRes.isLegal).toBe(false);
    expect(erayoRes.warnings.some((w) => w.code === 'BANNED_CARD')).toBe(true);

    // Verify all remaining unlimited-copy staples (Slime Against Humanity, Tempest Hawk, Dragon's Approach, Shadowborn Apostle, Persistent Petitioners, Rat Colony)
    const unlimitedStaples = [
      { name: 'Slime Against Humanity', color: 'G' as const, cmd: CARDS.aesi, land: CARDS.forest },
      { name: 'Tempest Hawk', color: 'W' as const, cmd: CARDS.aurelia, land: CARDS.plains },
      { name: "Dragon's Approach", color: 'R' as const, cmd: CARDS.aurelia, land: CARDS.mountain },
      { name: 'Shadowborn Apostle', color: 'B' as const, cmd: CARDS.meren, land: CARDS.swamp },
      { name: 'Persistent Petitioners', color: 'U' as const, cmd: CARDS.aesi, land: CARDS.island },
      { name: 'Rat Colony', color: 'B' as const, cmd: CARDS.meren, land: CARDS.swamp },
    ];
    for (const staple of unlimitedStaples) {
      const card = makeCard({
        name: staple.name,
        typeLine: 'Creature',
        colorIdentity: [staple.color],
      });
      const res = validateDeck(
        makeSimpleDeck(staple.name, staple.cmd, [
          { card, quantity: 35 },
          { card: staple.land, quantity: 64 },
        ]),
      );
      expect(res.isLegal, `${staple.name} should allow unlimited copies`).toBe(true);
    }
  });

  it('validates all major MDFC/DFC Strixhaven/Kaldheim/Innistrad commanders and rejects non-creature front faces', () => {
    const legalDfcCommanders = [
      makeTestCard({
        name: 'Nicol Bolas, the Ravager // Nicol Bolas, the Arisen',
        typeLine: 'Legendary Creature — Elder Dragon // Legendary Planeswalker — Bolas',
        layout: 'transform',
        colors: ['U', 'B', 'R'],
        colorIdentity: [],
        cardFaces: [
          { name: 'Nicol Bolas, the Ravager', manaCost: '{1}{U}{B}{R}', typeLine: 'Legendary Creature — Elder Dragon', colors: ['U', 'B', 'R'] },
          { name: 'Nicol Bolas, the Arisen', typeLine: 'Legendary Planeswalker — Bolas', colors: ['U', 'B', 'R'] },
        ],
      }),
      makeTestCard({
        name: 'Tovolar, Dire Overlord // Tovolar, the Midnight Scourge',
        typeLine: 'Legendary Creature — Human Werewolf // Legendary Creature — Werewolf',
        layout: 'transform',
        colors: ['R', 'G'],
        colorIdentity: [],
        cardFaces: [
          { name: 'Tovolar, Dire Overlord', manaCost: '{1}{R}{G}', typeLine: 'Legendary Creature — Human Werewolf', colors: ['R', 'G'] },
          { name: 'Tovolar, the Midnight Scourge', typeLine: 'Legendary Creature — Werewolf', colors: ['R', 'G'] },
        ],
      }),
      makeTestCard({
        name: "Tergrid, God of Fright // Tergrid's Lantern",
        typeLine: 'Legendary Creature — God // Legendary Artifact',
        layout: 'modal_dfc',
        colors: ['B'],
        colorIdentity: [],
        cardFaces: [
          { name: 'Tergrid, God of Fright', manaCost: '{3}{B}{B}', typeLine: 'Legendary Creature — God', colors: ['B'] },
          { name: "Tergrid's Lantern", manaCost: '{3}{B}', typeLine: 'Legendary Artifact', colors: ['B'] },
        ],
      }),
      makeTestCard({
        name: 'Jorn, God of Winter // Kaldring, the Rimestaff',
        typeLine: 'Legendary Snow Creature — God // Legendary Snow Artifact',
        layout: 'modal_dfc',
        colors: ['G'],
        colorIdentity: [],
        cardFaces: [
          { name: 'Jorn, God of Winter', manaCost: '{2}{G}', typeLine: 'Legendary Snow Creature — God', colors: ['G'] },
          { name: 'Kaldring, the Rimestaff', manaCost: '{1}{U}{B}', typeLine: 'Legendary Snow Artifact', colors: ['U', 'B'] },
        ],
      }),
      makeTestCard({
        name: 'Extus, Oriq Overlord // Awaken the Blood Avatar',
        typeLine: 'Legendary Creature — Human Warlock // Sorcery',
        layout: 'modal_dfc',
        colors: ['W', 'B'],
        colorIdentity: [],
        cardFaces: [
          { name: 'Extus, Oriq Overlord', manaCost: '{1}{W}{B}{B}', typeLine: 'Legendary Creature — Human Warlock', colors: ['W', 'B'] },
          { name: 'Awaken the Blood Avatar', manaCost: '{6}{B}{R}', typeLine: 'Sorcery', colors: ['B', 'R'] },
        ],
      }),
      makeTestCard({
        name: 'Mila, Crafty Companion // Lukka, Wayward Bonder',
        typeLine: 'Legendary Creature — Fox // Legendary Planeswalker — Lukka',
        layout: 'modal_dfc',
        colors: ['W'],
        colorIdentity: [],
        cardFaces: [
          { name: 'Mila, Crafty Companion', manaCost: '{1}{W}{W}', typeLine: 'Legendary Creature — Fox', colors: ['W'] },
          { name: 'Lukka, Wayward Bonder', manaCost: '{4}{R}{R}', typeLine: 'Legendary Planeswalker — Lukka', colors: ['R'] },
        ],
      }),
      makeTestCard({
        name: 'Plargg, Dean of Chaos // Augusta, Dean of Order',
        typeLine: 'Legendary Creature — Orc Shaman // Legendary Creature — Human Cleric',
        layout: 'modal_dfc',
        colors: ['R'],
        colorIdentity: [],
        cardFaces: [
          { name: 'Plargg, Dean of Chaos', manaCost: '{1}{R}', typeLine: 'Legendary Creature — Orc Shaman', colors: ['R'] },
          { name: 'Augusta, Dean of Order', manaCost: '{2}{W}', typeLine: 'Legendary Creature — Human Cleric', colors: ['W'] },
        ],
      }),
      makeTestCard({
        name: 'Blex, Vexing Pest // Search for Blex',
        typeLine: 'Legendary Creature — Pest // Sorcery',
        layout: 'modal_dfc',
        colors: ['G'],
        colorIdentity: [],
        cardFaces: [
          { name: 'Blex, Vexing Pest', manaCost: '{2}{G}', typeLine: 'Legendary Creature — Pest', colors: ['G'] },
          { name: 'Search for Blex', manaCost: '{2}{B}{B}', typeLine: 'Sorcery', colors: ['B'] },
        ],
      }),
      makeTestCard({
        name: 'Kianne, Dean of Substance // Imbraham, Dean of Theory',
        typeLine: 'Legendary Creature — Elf Druid // Legendary Creature — Bird Wizard',
        layout: 'modal_dfc',
        colors: ['G'],
        colorIdentity: [],
        cardFaces: [
          { name: 'Kianne, Dean of Substance', manaCost: '{2}{G}', typeLine: 'Legendary Creature — Elf Druid', colors: ['G'] },
          { name: 'Imbraham, Dean of Theory', manaCost: '{2}{U}{U}', typeLine: 'Legendary Creature — Bird Wizard', colors: ['U'] },
        ],
      }),
      makeTestCard({
        name: 'Shaile, Dean of Radiance // Embrose, Dean of Shadow',
        typeLine: 'Legendary Creature — Bird Cleric // Legendary Creature — Human Warlock',
        layout: 'modal_dfc',
        colors: ['W'],
        colorIdentity: [],
        cardFaces: [
          { name: 'Shaile, Dean of Radiance', manaCost: '{1}{W}', typeLine: 'Legendary Creature — Bird Cleric', colors: ['W'] },
          { name: 'Embrose, Dean of Shadow', manaCost: '{2}{B}{B}', typeLine: 'Legendary Creature — Human Warlock', colors: ['B'] },
        ],
      }),
      makeTestCard({
        name: 'Uvilda, Dean of Perfection // Nassari, Dean of Expression',
        typeLine: 'Legendary Creature — Djinn Wizard // Legendary Creature — Efreet Shaman',
        layout: 'modal_dfc',
        colors: ['U'],
        colorIdentity: [],
        cardFaces: [
          { name: 'Uvilda, Dean of Perfection', manaCost: '{2}{U}', typeLine: 'Legendary Creature — Djinn Wizard', colors: ['U'] },
          { name: 'Nassari, Dean of Expression', manaCost: '{3}{R}{R}', typeLine: 'Legendary Creature — Efreet Shaman', colors: ['R'] },
        ],
      }),
      makeTestCard({
        name: 'Valentin, Dean of the Vein // Lisette, Dean of the Root',
        typeLine: 'Legendary Creature — Vampire Warlock // Legendary Creature — Human Druid',
        layout: 'modal_dfc',
        colors: ['B'],
        colorIdentity: [],
        cardFaces: [
          { name: 'Valentin, Dean of the Vein', manaCost: '{B}', typeLine: 'Legendary Creature — Vampire Warlock', colors: ['B'] },
          { name: 'Lisette, Dean of the Root', manaCost: '{2}{G}{G}', typeLine: 'Legendary Creature — Human Druid', colors: ['G'] },
        ],
      }),
    ];

    for (const cmd of legalDfcCommanders) {
      expect(canCardBeCommander(cmd), `${cmd.name} should be a legal commander`).toBe(true);
    }

    expect(deriveCardColorIdentity(legalDfcCommanders[3])).toEqual(['U', 'B', 'G']); // Jorn // Kaldring
    expect(deriveCardColorIdentity(legalDfcCommanders[4])).toEqual(['W', 'B', 'R']); // Extus // Awaken
    expect(deriveCardColorIdentity(legalDfcCommanders[5])).toEqual(['W', 'R']); // Mila // Lukka
    expect(deriveCardColorIdentity(legalDfcCommanders[6])).toEqual(['W', 'R']); // Plargg // Augusta
    expect(deriveCardColorIdentity(legalDfcCommanders[7])).toEqual(['B', 'G']); // Blex // Search
    expect(deriveCardColorIdentity(legalDfcCommanders[8])).toEqual(['U', 'G']); // Kianne // Imbraham
    expect(deriveCardColorIdentity(legalDfcCommanders[9])).toEqual(['W', 'B']); // Shaile // Embrose
    expect(deriveCardColorIdentity(legalDfcCommanders[10])).toEqual(['U', 'R']); // Uvilda // Nassari
    expect(deriveCardColorIdentity(legalDfcCommanders[11])).toEqual(['B', 'G']); // Valentin // Lisette

    // Elbrus (Artifact front, Demon back with black color indicator) is ILLEGAL as commander, and B color identity!
    const elbrus = makeTestCard({
      name: 'Elbrus, the Binding Blade // Withengar Unbound',
      manaCost: '{7}',
      typeLine: 'Legendary Artifact — Equipment // Legendary Creature — Demon',
      colors: [],
      colorIdentity: [],
      layout: 'transform',
      cardFaces: [
        { name: 'Elbrus, the Binding Blade', manaCost: '{7}', typeLine: 'Legendary Artifact — Equipment', colors: [] },
        { name: 'Withengar Unbound', typeLine: 'Legendary Creature — Demon', colors: ['B'] },
      ],
    });
    expect(canCardBeCommander(elbrus)).toBe(false);
    expect(deriveCardColorIdentity(elbrus)).toEqual(['B']);
  });
});

describe('Archidekt / Moxfield / Scryfall Import Hardening (MDFCs, Rooms, Adventures, Companions, Suffixes, UB)', () => {
  beforeEach(() => {
    clearScryfallCaches();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('normalizes split/Room/Adventure/MDFC slashes while preserving SP//dr, Piloted by Peni', () => {
    expect(normalizeCardLookupName('Wear / Tear')).toBe('Wear // Tear');
    expect(normalizeCardLookupName('Wear/Tear')).toBe('Wear // Tear');
    expect(normalizeCardLookupName('Walk-In Closet / Forgotten Cellar')).toBe('Walk-In Closet // Forgotten Cellar');
    expect(normalizeCardLookupName('Murderous Rider / Swift End')).toBe('Murderous Rider // Swift End');
    expect(normalizeCardLookupName('Esika, God of the Tree / The Prismatic Bridge')).toBe(
      'Esika, God of the Tree // The Prismatic Bridge',
    );
    expect(normalizeCardLookupName('SP//dr, Piloted by Peni')).toBe('SP//dr, Piloted by Peni');
    expect(normalizeCardLookupName('Lim-Dul’s Vault')).toBe("Lim-Dul's Vault");
  });

  it('maps Scryfall cards with back-face color indicators, Partner—Character select, Grist CDA, and 2025 Vehicle/Spacecraft rules accurately', () => {
    const donatello = mapScryfallCard({
      id: 'donatello-id',
      name: 'Donatello, the Brains',
      type_line: 'Legendary Creature — Mutant Ninja Turtle',
      oracle_text: 'Partner—Character select (You can have two commanders if both have this ability.)',
      keywords: ['Partner'],
      colors: ['U'],
      color_identity: ['U'],
      power: '2',
      toughness: '4',
    });
    expect(donatello.canBeCommander).toBe(true);
    expect(donatello.hasPartner).toBeUndefined(); // MUST NOT be treated as generic Partner!

    const dawnsire = mapScryfallCard({
      id: 'dawnsire-id',
      name: 'Dawnsire, Sunstar Dreadnought',
      type_line: 'Legendary Artifact — Spacecraft',
      oracle_text: 'Station',
      power: '20',
      toughness: '20',
    });
    expect(dawnsire.canBeCommander).toBe(true);

    const elevator = mapScryfallCard({
      id: 'elevator-id',
      name: 'The Eternity Elevator',
      type_line: 'Legendary Artifact — Spacecraft',
      oracle_text: 'Station',
    });
    expect(elevator.canBeCommander).toBe(false);

    const avacyn = mapScryfallCard({
      id: 'avacyn-id',
      name: 'Archangel Avacyn // Avacyn, the Purifier',
      type_line: 'Legendary Creature — Angel // Legendary Creature — Angel',
      layout: 'transform',
      color_identity: ['R', 'W'],
      card_faces: [
        { name: 'Archangel Avacyn', mana_cost: '{3}{W}{W}', type_line: 'Legendary Creature — Angel', colors: ['W'] },
        { name: 'Avacyn, the Purifier', type_line: 'Legendary Creature — Angel', color_indicator: ['R'] },
      ],
    });
    expect(avacyn.canBeCommander).toBe(true);
    expect(avacyn.cardFaces?.[1].colors).toEqual(['R']);
  });

  it('imports Archidekt/Moxfield/Arena decks with MDFCs, Rooms, Adventures, Companions, {noDeck}, and collector suffixes (123a / ★ / † / PLST)', async () => {
    const collectionBodies: Array<{ identifiers: Array<Record<string, string>> }> = [];
    const mockCatalog: Record<string, Record<string, unknown>> = {
      'esika, god of the tree // the prismatic bridge': {
        id: 'scry-esika',
        oracle_id: 'o-esika',
        name: 'Esika, God of the Tree // The Prismatic Bridge',
        type_line: 'Legendary Creature — God // Legendary Enchantment',
        color_identity: ['W', 'U', 'B', 'R', 'G'],
        layout: 'modal_dfc',
        set: 'khm',
        collector_number: '168',
        card_faces: [
          { name: 'Esika, God of the Tree', mana_cost: '{1}{G}{G}', type_line: 'Legendary Creature — God', colors: ['G'], power: '1', toughness: '4' },
          { name: 'The Prismatic Bridge', mana_cost: '{W}{U}{B}{R}{G}', type_line: 'Legendary Enchantment', colors: ['W', 'U', 'B', 'R', 'G'] },
        ],
      },
      'walk-in closet // forgotten cellar': {
        id: 'scry-room',
        oracle_id: 'o-room',
        name: 'Walk-In Closet // Forgotten Cellar',
        type_line: 'Enchantment — Room // Enchantment — Room',
        color_identity: ['G'],
        layout: 'split',
        set: 'dsk',
        collector_number: '205',
      },
      'murderous rider // swift end': {
        id: 'scry-rider',
        oracle_id: 'o-rider',
        name: 'Murderous Rider // Swift End',
        type_line: 'Creature — Zombie Knight // Instant — Adventure',
        color_identity: ['B'],
        layout: 'adventure',
        set: 'eld',
        collector_number: '97',
      },
      'sp//dr, piloted by peni': {
        id: 'scry-spdr',
        oracle_id: 'o-spdr',
        name: 'SP//dr, Piloted by Peni',
        type_line: 'Legendary Artifact Creature — Spider Pilot',
        color_identity: ['W', 'U'],
        layout: 'normal',
        set: 'spm',
        collector_number: '147',
      },
      'kenrith, the returned king': {
        id: 'scry-kenrith',
        oracle_id: 'o-kenrith',
        name: 'Kenrith, the Returned King',
        type_line: 'Legendary Creature — Human Noble',
        color_identity: ['W', 'U', 'B', 'R', 'G'],
        set: 'plst',
        collector_number: 'ELD-303',
      },
      'edgar, charmed groom // edgar markov\'s coffin': {
        id: 'scry-dracula',
        oracle_id: 'o-edgar',
        name: "Edgar, Charmed Groom // Edgar Markov's Coffin",
        type_line: 'Legendary Creature — Vampire Noble // Legendary Artifact',
        color_identity: ['W', 'B'],
        layout: 'transform',
        card_faces: [
          {
            name: 'Edgar, Charmed Groom',
            flavor_name: 'Count Dracula',
            type_line: 'Legendary Creature — Vampire Noble',
            colors: ['W', 'B'],
          },
          {
            name: "Edgar Markov's Coffin",
            flavor_name: "Dracula's Tomb",
            type_line: 'Legendary Artifact',
            colors: ['W', 'B'],
          },
        ],
      },
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/cards/collection')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { identifiers: Array<Record<string, string>> };
        collectionBodies.push(body);
        const found: Array<Record<string, unknown>> = [];
        for (const id of body.identifiers) {
          if (id.set && id.collector_number) {
            // Simulate exact printing match for PLST ELD-303 and miss on promo suffix ★/†/a so batch name retry fires!
            if (id.set === 'plst' && id.collector_number === 'ELD-303') {
              found.push(mockCatalog['kenrith, the returned king']);
            }
          } else if (id.name) {
            const match = mockCatalog[id.name.toLowerCase()];
            if (match) found.push(match);
          }
        }
        return new Response(JSON.stringify({ data: found }), { status: 200 });
      }
      if (url.includes('/cards/search') && url.includes('Count%20Dracula')) {
        return new Response(
          JSON.stringify({ data: [mockCatalog["edgar, charmed groom // edgar markov's coffin"]] }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ status: 404 }), { status: 404 });
    });

    const deckText = `
About
Name Five-Color Multiface Brew

Commander (1)
1x Esika, God of the Tree / The Prismatic Bridge (khm) 168★ *F-E* [Commander{top}] ^Have,#37d67a^

Companion (1)
1 Jegantha, the Wellspring (IKO) 222

Deck
1x Walk-In Closet / Forgotten Cellar (DSK) 205a *F* [Card Advantage]
1x Murderous Rider / Swift End (ELD) 97† [Removal]
1x SP//dr, Piloted by Peni (SPM) 147 [Creatures]
1x Kenrith, the Returned King (PLST) ELD-303 [Utility]
1x Count Dracula [Vampires]
1x Sol Ring (CMM) 410* (F) [Ramp]
1x Mana Crypt (2XM) 270 [Wishlist{noDeck}]

Sideboard (1)
1 Path to Exile (CMM) 53
`;

    const imported = await archidektService.importFromArchidektText(deckText);
    expect(imported.name).toBe('Five-Color Multiface Brew');
    expect(imported.unresolvedCards).toEqual([]);
    expect(imported.commanders).toHaveLength(1);
    expect(imported.commanders[0].cardName).toBe('Esika, God of the Tree // The Prismatic Bridge');

    const mainNames = imported.cards.map((c) => c.cardName);
    expect(mainNames).toContain('Walk-In Closet // Forgotten Cellar');
    expect(mainNames).toContain('Murderous Rider // Swift End');
    expect(mainNames).toContain('SP//dr, Piloted by Peni');
    expect(mainNames).toContain('Kenrith, the Returned King');
    expect(mainNames).toContain("Edgar, Charmed Groom // Edgar Markov's Coffin");
    expect(mainNames).toContain('Sol Ring');

    // Companion, Sideboard, and {noDeck} Wishlist cards MUST be excluded!
    expect(mainNames).not.toContain('Jegantha, the Wellspring');
    expect(mainNames).not.toContain('Path to Exile');
    expect(mainNames).not.toContain('Mana Crypt');
    expect(imported.warnings.some((w) => /Companion|Sideboard|Maybeboard/i.test(w))).toBe(true);

    // Verify batch print pass parsed suffixes properly (`168★`, `205a`, `97†`, `ELD-303`) AND retried missed prints by name!
    expect(collectionBodies.length).toBeGreaterThanOrEqual(2);
    const firstPassIds = collectionBodies[0].identifiers;
    expect(firstPassIds).toContainEqual({ set: 'khm', collector_number: '168★' });
    expect(firstPassIds).toContainEqual({ set: 'dsk', collector_number: '205a' });
    expect(firstPassIds).toContainEqual({ set: 'eld', collector_number: '97†' });
    expect(firstPassIds).toContainEqual({ set: 'plst', collector_number: 'ELD-303' });
  });

  it('handles Archidekt URL imports with Legendary Spacecraft fallback when Scryfall is offline', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/archidekt/decks/999001/')) {
        return new Response(
          JSON.stringify({
            id: 999001,
            name: 'Station Control',
            categories: [
              { name: 'Commander', includedInDeck: true },
              { name: 'Companion', includedInDeck: false },
            ],
            cards: [
              {
                quantity: 1,
                categories: ['Commander'],
                card: {
                  uid: 'arch-dawnsire',
                  edition: { editioncode: 'eoe' },
                  collectorNumber: '238',
                  oracleCard: {
                    name: 'Dawnsire, Sunstar Dreadnought',
                    manaCost: '{5}',
                    cmc: 5,
                    superTypes: ['Legendary'],
                    types: ['Artifact'],
                    subTypes: ['Spacecraft'],
                    text: 'Station',
                    power: '20',
                    toughness: '20',
                    colors: [],
                    colorIdentity: [],
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new TypeError('Offline');
    });

    const imported = await archidektService.importFromArchidektUrl('https://archidekt.com/decks/999001');
    expect(imported.commanders).toHaveLength(1);
    expect(imported.commanders[0].card?.canBeCommander).toBe(true);
    expect(canCardBeCommander(imported.commanders[0].card!)).toBe(true);
  });
});
