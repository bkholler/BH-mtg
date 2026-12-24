import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CardData, Deck, DeckCardEntry } from '@/types';
import {
  computeOpeningHandOdds,
  createSampleHandSession,
  drawNextSampleCard,
  expandDeckLibrary,
  hypergeometricAtLeast,
  hypergeometricPMF,
  keepSampleHand,
  mulberry32,
  mulliganSampleHand,
  seededShuffle,
} from '@/engine';

function exactBigIntChoose(n: number, k: number): bigint {
  if (k < 0 || k > n) return 0n;
  const m = Math.min(k, n - k);
  let num = 1n;
  let den = 1n;
  for (let i = 1; i <= m; i += 1) {
    num *= BigInt(n - m + i);
    den *= BigInt(i);
  }
  return num / den;
}

function exactHypergeometricAtLeast(N: number, K: number, n: number, minK: number): number {
  const denom = exactBigIntChoose(N, n);
  let numer = 0n;
  for (let k = minK; k <= Math.min(n, K); k += 1) {
    numer += exactBigIntChoose(K, k) * exactBigIntChoose(N - K, n - k);
  }
  // Scale by 1e12 for exact floating-point comparison
  const scaled = (numer * 1_000_000_000_000n) / denom;
  return Number(scaled) / 1e12;
}

function makeCard(overrides: Partial<CardData> & { name: string }): CardData {
  return {
    id: `card-${overrides.name.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
    oracleId: `oracle-${overrides.name.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
    manaCost: '',
    cmc: 0,
    typeLine: 'Artifact',
    oracleText: '',
    colors: [],
    colorIdentity: [],
    keywords: [],
    legalities: { commander: 'legal' },
    set: 'cmm',
    collectorNumber: '1',
    layout: 'normal',
    ...overrides,
  };
}

function buildCommander99Deck(landCount = 36): Deck {
  const commanderCard = makeCard({
    name: 'Aurelia, the Warleader',
    manaCost: '{2}{R}{R}{W}{W}',
    cmc: 6,
    typeLine: 'Legendary Creature — Angel',
    colors: ['R', 'W'],
    colorIdentity: ['R', 'W'],
    canBeCommander: true,
  });

  const plains = makeCard({
    name: 'Plains',
    typeLine: 'Basic Land — Plains',
    oracleText: '({T}: Add {W}.)',
    colorIdentity: ['W'],
    producedMana: ['W'],
  });
  const mountain = makeCard({
    name: 'Mountain',
    typeLine: 'Basic Land — Mountain',
    oracleText: '({T}: Add {R}.)',
    colorIdentity: ['R'],
    producedMana: ['R'],
  });
  const commandTower = makeCard({
    name: 'Command Tower',
    typeLine: 'Land',
    oracleText: "{T}: Add one mana of any color in your commander's color identity.",
    producedMana: ['W', 'R'],
  });

  const whiteSpell = makeCard({
    name: 'Swords to Plowshares',
    manaCost: '{W}',
    cmc: 1,
    typeLine: 'Instant',
    colors: ['W'],
    colorIdentity: ['W'],
  });
  const redSpell = makeCard({
    name: 'Lightning Bolt',
    manaCost: '{R}',
    cmc: 1,
    typeLine: 'Instant',
    colors: ['R'],
    colorIdentity: ['R'],
  });
  const borosCreature = makeCard({
    name: 'Boros Reckoner',
    manaCost: '{R/W}{R/W}{R/W}',
    cmc: 3,
    typeLine: 'Creature — Minotaur Wizard',
    colors: ['R', 'W'],
    colorIdentity: ['R', 'W'],
  });
  const bigAngel = makeCard({
    name: 'Gisela, Blade of Goldnight',
    manaCost: '{4}{R}{W}{W}',
    cmc: 7,
    typeLine: 'Legendary Creature — Angel',
    colors: ['R', 'W'],
    colorIdentity: ['R', 'W'],
  });

  const cards: DeckCardEntry[] = [];
  const commandTowerQty = landCount >= 1 ? 1 : 0;
  const remainingLands = Math.max(0, landCount - commandTowerQty);
  const plainsQty = Math.ceil(remainingLands / 2);
  const mountainQty = remainingLands - plainsQty;

  if (commandTowerQty > 0) {
    cards.push({ cardName: 'Command Tower', quantity: commandTowerQty, categories: ['Lands'], card: commandTower });
  }
  if (plainsQty > 0) {
    cards.push({ cardName: 'Plains', quantity: plainsQty, categories: ['Lands'], card: plains });
  }
  if (mountainQty > 0) {
    cards.push({ cardName: 'Mountain', quantity: mountainQty, categories: ['Lands'], card: mountain });
  }

  const nonLandCount = 99 - landCount;
  // Distribute non-lands cleanly with exact known CMCs:
  // 20x CMC 1 white, 20x CMC 1 red, 13x CMC 3 boros, remaining CMC 7 angels
  const wQty = Math.min(20, nonLandCount);
  const rQty = Math.min(20, Math.max(0, nonLandCount - wQty));
  const bQty = Math.min(13, Math.max(0, nonLandCount - wQty - rQty));
  const aQty = Math.max(0, nonLandCount - wQty - rQty - bQty);

  if (wQty > 0) cards.push({ cardName: 'Swords to Plowshares', quantity: wQty, categories: ['Removal'], card: whiteSpell });
  if (rQty > 0) cards.push({ cardName: 'Lightning Bolt', quantity: rQty, categories: ['Removal'], card: redSpell });
  if (bQty > 0) cards.push({ cardName: 'Boros Reckoner', quantity: bQty, categories: ['Creatures'], card: borosCreature });
  if (aQty > 0) cards.push({ cardName: 'Gisela, Blade of Goldnight', quantity: aQty, categories: ['Creatures'], card: bigAngel });

  return {
    id: 'deck-boros-99',
    name: 'Boros Test 99',
    ownerUid: 'u1',
    ownerName: 'Ben',
    format: 'commander',
    commanders: [
      {
        cardName: commanderCard.name,
        quantity: 1,
        categories: ['Commander'],
        isCommander: true,
        card: commanderCard,
      },
    ],
    cards,
    customCategories: ['Lands', 'Removal', 'Creatures'],
    colorIdentity: ['R', 'W'],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('sampleHand pure deterministic engine', () => {
  it('stays 100% pure with zero Math.random, React, DOM, or Firebase imports', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/engine/sampleHand.ts'), 'utf8');
    expect(src).not.toMatch(/Math\.random/);
    expect(src).not.toMatch(/from ['"]react['"]/);
    expect(src).not.toMatch(/from ['"]firebase/);
    expect(src).not.toMatch(/\b(window|document|localStorage|fetch)\b/);
  });

  it('produces identical deterministic sequences for identical seeds and distinct orders for different seeds', () => {
    const rngA = mulberry32(424242);
    const rngB = mulberry32(424242);
    const seqA = Array.from({ length: 12 }, () => rngA());
    const seqB = Array.from({ length: 12 }, () => rngB());
    expect(seqA).toEqual(seqB);

    const input = Array.from({ length: 99 }, (_, i) => `card-${i}`);
    const shuffle1 = seededShuffle(input, 1337);
    const shuffle2 = seededShuffle(input, 1337);
    const shuffle3 = seededShuffle(input, 9999);

    expect(shuffle1).toEqual(shuffle2);
    expect(shuffle1).not.toEqual(input);
    expect(shuffle1).not.toEqual(shuffle3);
    // Does not mutate source array
    expect(input[0]).toBe('card-0');
    expect(input[98]).toBe('card-98');
  });

  it('expands a 99-card mainboard excluding commanders cleanly', () => {
    const deck = buildCommander99Deck(36);
    const library = expandDeckLibrary(deck);
    expect(library).toHaveLength(99);
    expect(library.some((c) => c.cardName === 'Aurelia, the Warleader')).toBe(false);
    expect(library.filter((c) => c.isLand)).toHaveLength(36);
  });

  it('supports London Mulligan with Commander free first mulligan, exact bottoming, and +1 Turn Draws', () => {
    const deck = buildCommander99Deck(36);
    const opening = createSampleHandSession(deck, 20260101, { freeFirstMulligan: true });
    expect(opening.hand).toHaveLength(7);
    expect(opening.library).toHaveLength(92);
    expect(opening.mulliganCount).toBe(0);
    expect(opening.cardsToBottom).toBe(0);
    expect(opening.hasKept).toBe(false);

    // 1st Mulligan is FREE in Commander -> still 7 cards, 0 to bottom
    const mull1 = mulliganSampleHand(deck, opening, 20260102);
    expect(mull1.mulliganCount).toBe(1);
    expect(mull1.hand).toHaveLength(7);
    expect(mull1.library).toHaveLength(92);
    expect(mull1.cardsToBottom).toBe(0);

    // 2nd Mulligan -> draw 7, must put 1 on bottom
    const mull2 = mulliganSampleHand(deck, mull1, 20260103);
    expect(mull2.mulliganCount).toBe(2);
    expect(mull2.hand).toHaveLength(7);
    expect(mull2.cardsToBottom).toBe(1);

    // 3rd Mulligan -> draw 7, must put 2 on bottom
    const mull3 = mulliganSampleHand(deck, mull2, 20260104);
    expect(mull3.mulliganCount).toBe(3);
    expect(mull3.hand).toHaveLength(7);
    expect(mull3.cardsToBottom).toBe(2);

    // Trying to keep without selecting exact 2 cards is rejected (state unchanged)
    expect(keepSampleHand(mull3, [mull3.hand[0].uid]).hasKept).toBe(false);
    // Trying to draw before bottoming required cards is blocked
    expect(drawNextSampleCard(mull3).hand).toHaveLength(7);

    // Selecting exact 2 cards puts them on the bottom of library in order
    const bottomPickA = mull3.hand[1];
    const bottomPickB = mull3.hand[5];
    const kept = keepSampleHand(mull3, [bottomPickA.uid, bottomPickB.uid]);
    expect(kept.hasKept).toBe(true);
    expect(kept.cardsToBottom).toBe(0);
    expect(kept.hand).toHaveLength(5);
    expect(kept.bottomed.map((c) => c.uid)).toEqual([bottomPickA.uid, bottomPickB.uid]);
    expect(kept.library).toHaveLength(94);
    expect(kept.library[kept.library.length - 2].uid).toBe(bottomPickA.uid);
    expect(kept.library[kept.library.length - 1].uid).toBe(bottomPickB.uid);

    // Draw Next Card (+1 Draw for Turn 1, Turn 2, Turn 3)
    const top1 = kept.library[0];
    const top2 = kept.library[1];
    const afterT1 = drawNextSampleCard(kept);
    expect(afterT1.hand).toHaveLength(6);
    expect(afterT1.hand[afterT1.hand.length - 1].uid).toBe(top1.uid);
    expect(afterT1.turnDraws).toBe(1);

    const afterT2 = drawNextSampleCard(afterT1);
    expect(afterT2.hand).toHaveLength(7);
    expect(afterT2.hand[afterT2.hand.length - 1].uid).toBe(top2.uid);
    expect(afterT2.turnDraws).toBe(2);
  });

  it('enforces standard London Mulligan (bottom 1 on first mulligan) when freeFirstMulligan is false', () => {
    const deck = buildCommander99Deck(36);
    const opening = createSampleHandSession(deck, 777, { freeFirstMulligan: false });
    const mull1 = mulliganSampleHand(deck, opening, 778);
    expect(mull1.mulliganCount).toBe(1);
    expect(mull1.cardsToBottom).toBe(1);
    const kept = keepSampleHand(mull1, [mull1.hand[0].uid]);
    expect(kept.hasKept).toBe(true);
    expect(kept.hand).toHaveLength(6);
  });

  it('matches exact hand-calculated hypergeometric probabilities for 36/99 lands across Turns 1–4', () => {
    const deck = buildCommander99Deck(36);
    const odds = computeOpeningHandOdds(deck);

    expect(odds.librarySize).toBe(99);
    expect(odds.landCount).toBe(36);
    expect(odds.nonLandCount).toBe(63);

    // Exact BigInt hypergeometric ground truth for 36 lands in 99 cards:
    // >= 2 lands in 7 cards: ~0.7985287108
    // >= 3 lands in 9 cards: ~0.7046548319
    // >= 4 lands in 10 cards: ~0.5284089358
    const expected2In7 = exactHypergeometricAtLeast(99, 36, 7, 2);
    const expected3In9 = exactHypergeometricAtLeast(99, 36, 9, 3);
    const expected4In10 = exactHypergeometricAtLeast(99, 36, 10, 4);

    expect(odds.pAtLeast2LandsOpening7).toBeCloseTo(expected2In7, 10);
    expect(odds.pAtLeast3LandsByTurn3).toBeCloseTo(expected3In9, 10);
    expect(odds.pAtLeast4LandsByTurn4).toBeCloseTo(expected4In10, 10);

    // Verify full opening-7 distribution sums to exactly 1.0
    const distSum = odds.openingLandDistribution.reduce((sum, d) => sum + d.probability, 0);
    expect(distSum).toBeCloseTo(1, 10);

    // Verify exact individual PMF P(X = 0 | N=99, K=36, n=7)
    expect(hypergeometricPMF(99, 36, 7, 0)).toBeCloseTo(
      Number((exactBigIntChoose(63, 7) * 1_000_000_000_000n) / exactBigIntChoose(99, 7)) / 1e12,
      10,
    );

    // Verify exact average non-land CMC:
    // 20*1 + 20*1 + 13*3 + 10*7 = 20 + 20 + 39 + 70 = 149 / 63
    expect(odds.averageNonLandCmc).toBeCloseTo(149 / 63, 10);

    // Verify per-color W and R pip availability on curve:
    // White sources: 1 Command Tower + 18 Plains = 19 sources in 99
    // Red sources: 1 Command Tower + 17 Mountain = 18 sources in 99
    const whiteOdds = odds.colorOdds.find((c) => c.color === 'W');
    const redOdds = odds.colorOdds.find((c) => c.color === 'R');
    expect(whiteOdds).toBeDefined();
    expect(redOdds).toBeDefined();
    expect(whiteOdds!.sources).toBe(19);
    expect(whiteOdds!.pTurn1).toBeCloseTo(exactHypergeometricAtLeast(99, 19, 7, 1), 10);
    expect(whiteOdds!.pTurn4).toBeCloseTo(exactHypergeometricAtLeast(99, 19, 10, 1), 10);
    expect(redOdds!.sources).toBe(18);
    expect(redOdds!.pTurn3).toBeCloseTo(exactHypergeometricAtLeast(99, 18, 9, 1), 10);

    // Verify boundary edge cases on hypergeometric helpers
    expect(hypergeometricAtLeast(99, 0, 7, 1)).toBe(0);
    expect(hypergeometricAtLeast(99, 36, 7, 0)).toBe(1);
    expect(hypergeometricAtLeast(0, 0, 7, 1)).toBe(0);
    expect(hypergeometricPMF(Number.NaN, 36, 7, 2)).toBe(0);
    expect(hypergeometricPMF(99, Number.POSITIVE_INFINITY, 7, 2)).toBe(0);
    expect(hypergeometricAtLeast(99, 36, Number.NaN, 2)).toBe(0);
    expect(hypergeometricAtLeast(99, 36, 7, Number.NEGATIVE_INFINITY)).toBe(0);
  });

  it('rejects duplicate or unknown bottom UIDs in keepSampleHand', () => {
    const deck = buildCommander99Deck(36);
    const opening = createSampleHandSession(deck, 4040, { freeFirstMulligan: false });
    const mull1 = mulliganSampleHand(deck, opening, 4041);
    const mull2 = mulliganSampleHand(deck, mull1, 4042);
    expect(mull2.cardsToBottom).toBe(2);

    // Duplicate UID with matching length (2) must be rejected
    const dupAttempt = keepSampleHand(mull2, [mull2.hand[0].uid, mull2.hand[0].uid]);
    expect(dupAttempt.hasKept).toBe(false);
    expect(dupAttempt.hand).toHaveLength(7);

    // Unknown UID with matching length (2) must be rejected
    const unknownAttempt = keepSampleHand(mull2, [mull2.hand[0].uid, 'nonexistent-uid']);
    expect(unknownAttempt.hasKept).toBe(false);
    expect(unknownAttempt.hand).toHaveLength(7);
  });

  it('clamps commander-identity mana rocks/lands, counts fetchlands, distinguishes transform vs modal DFCs, and skips sideboard/maybeboard', () => {
    const commanderCard = makeCard({
      name: 'Aurelia, the Warleader',
      manaCost: '{2}{R}{R}{W}{W}',
      cmc: 6,
      typeLine: 'Legendary Creature — Angel',
      colors: ['R', 'W'],
      colorIdentity: ['R', 'W'],
      canBeCommander: true,
    });

    const commandTowerWubrg = makeCard({
      name: 'Command Tower',
      typeLine: 'Land',
      oracleText: "{T}: Add one mana of any color in your commander's color identity.",
      producedMana: ['W', 'U', 'B', 'R', 'G'],
    });
    const arcaneSignetWubrg = makeCard({
      name: 'Arcane Signet',
      manaCost: '{2}',
      cmc: 2,
      typeLine: 'Artifact',
      oracleText: "{T}: Add one mana of any color in your commander's color identity.",
      producedMana: ['W', 'U', 'B', 'R', 'G'],
    });
    const aridMesa = makeCard({
      name: 'Arid Mesa',
      typeLine: 'Land',
      oracleText: '{T}, Pay 1 life, Sacrifice Arid Mesa: Search your library for a Mountain or Plains card, put it onto the battlefield, then shuffle.',
      producedMana: [],
    });
    const evolvingWilds = makeCard({
      name: 'Evolving Wilds',
      typeLine: 'Land',
      oracleText: '{T}, Sacrifice Evolving Wilds: Search your library for a basic land card, put it onto the battlefield tapped, then shuffle.',
      producedMana: [],
    });
    const growingRitesTransform = makeCard({
      name: 'Growing Rites of Itlimoc // Itlimoc, Cradle of the Sun',
      manaCost: '',
      cmc: 3,
      typeLine: 'Legendary Enchantment // Legendary Land',
      layout: 'transform',
      cardFaces: [
        {
          name: 'Growing Rites of Itlimoc',
          manaCost: '{2}{W}',
          typeLine: 'Legendary Enchantment',
          oracleText: 'When Growing Rites of Itlimoc enters, look at the top four cards.',
        },
        {
          name: 'Itlimoc, Cradle of the Sun',
          manaCost: '',
          typeLine: 'Legendary Land',
          oracleText: '{T}: Add {W}.',
        },
      ],
    });
    const mdfcLand = makeCard({
      name: 'Emeria\'s Call // Emeria, Shattered Skyclave',
      manaCost: '',
      cmc: 7,
      typeLine: 'Sorcery // Land',
      layout: 'modal_dfc',
      cardFaces: [
        {
          name: "Emeria's Call",
          manaCost: '{4}{W}{W}{W}',
          typeLine: 'Sorcery',
          oracleText: 'Create two 4/4 white Angel Warrior creature tokens.',
        },
        {
          name: 'Emeria, Shattered Skyclave',
          manaCost: '',
          typeLine: 'Land',
          oracleText: '{T}: Add {W}.',
        },
      ],
    });
    const plains = makeCard({
      name: 'Plains',
      typeLine: 'Basic Land — Plains',
      oracleText: '({T}: Add {W}.)',
      producedMana: ['W'],
    });
    const mountain = makeCard({
      name: 'Mountain',
      typeLine: 'Basic Land — Mountain',
      oracleText: '({T}: Add {R}.)',
      producedMana: ['R'],
    });
    const bolt = makeCard({
      name: 'Lightning Bolt',
      manaCost: '{R}',
      cmc: 1,
      typeLine: 'Instant',
      colors: ['R'],
      colorIdentity: ['R'],
    });

    const deck: Deck = {
      id: 'deck-edge-cases',
      name: 'Boros Edge Cases',
      ownerUid: 'u1',
      ownerName: 'Ben',
      format: 'commander',
      commanders: [
        { cardName: commanderCard.name, quantity: 1, categories: ['Commander'], isCommander: true, card: commanderCard },
      ],
      cards: [
        { cardName: 'Command Tower', quantity: 1, categories: ['Lands'], card: commandTowerWubrg },
        { cardName: 'Arcane Signet', quantity: 1, categories: ['Ramp'], card: arcaneSignetWubrg },
        { cardName: 'Arid Mesa', quantity: 1, categories: ['Lands'], card: aridMesa },
        { cardName: 'Evolving Wilds', quantity: 1, categories: ['Lands'], card: evolvingWilds },
        { cardName: 'Plains', quantity: 5, categories: ['Lands'], card: plains },
        { cardName: 'Mountain', quantity: 5, categories: ['Lands'], card: mountain },
        { cardName: growingRitesTransform.name, quantity: 1, categories: ['Enchantments'], card: growingRitesTransform },
        { cardName: mdfcLand.name, quantity: 1, categories: ['Lands'], card: mdfcLand },
        { cardName: 'Lightning Bolt', quantity: 4, categories: ['Removal'], card: bolt },
        // Excluded non-library categories
        { cardName: 'Sideboard Plains', quantity: 3, categories: ['Sideboard'], card: plains },
        { cardName: 'Maybeboard Bolt', quantity: 2, categories: ['Maybeboard'], card: bolt },
        { cardName: 'Considering Card', quantity: 1, categories: ['Considering'], card: bolt },
        { cardName: 'Companion Card', quantity: 1, categories: ['Companion'], card: bolt },
        { cardName: 'Wishboard Card', quantity: 1, categories: ['Outside the Game'], card: bolt },
      ],
      customCategories: ['Lands', 'Ramp', 'Enchantments', 'Removal'],
      colorIdentity: ['R', 'W'],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const expanded = expandDeckLibrary(deck);
    // 1 CT + 1 Signet + 1 Arid Mesa + 1 Evolving Wilds + 5 Plains + 5 Mountain + 1 Transform + 1 MDFC + 4 Bolt = 20
    expect(expanded).toHaveLength(20);
    expect(expanded.some((c) => c.cardName.includes('Sideboard'))).toBe(false);
    expect(expanded.some((c) => c.cardName.includes('Maybeboard'))).toBe(false);
    expect(expanded.some((c) => c.cardName.includes('Considering'))).toBe(false);
    expect(expanded.some((c) => c.cardName.includes('Companion'))).toBe(false);
    expect(expanded.some((c) => c.cardName.includes('Wishboard'))).toBe(false);

    // Perilous Landscape fetches Mardu colors (W/B/R, NOT G)
    const perilousDeck: Deck = {
      ...deck,
      colorIdentity: ['W', 'B', 'R'],
      cards: [
        {
          cardName: 'Perilous Landscape',
          quantity: 1,
          categories: ['Lands'],
          card: makeCard({ name: 'Perilous Landscape', typeLine: 'Land', producedMana: ['C'] }),
        },
      ],
    };
    const perilousOdds = computeOpeningHandOdds(perilousDeck);
    expect(perilousOdds.colorOdds.map((r) => r.color)).toEqual(['W', 'B', 'R']);
    expect(perilousOdds.colorOdds.every((r) => r.sources === 1)).toBe(true);

    // Transform DFC is NOT an opening-hand land; MDFC with Land back face IS an opening-hand land
    const transformCard = expanded.find((c) => c.cardName === growingRitesTransform.name);
    const mdfcCard = expanded.find((c) => c.cardName === mdfcLand.name);
    expect(transformCard?.isLand).toBe(false);
    expect(transformCard?.manaCost).toBe('{2}{W}');
    expect(mdfcCard?.isLand).toBe(true);

    const odds = computeOpeningHandOdds(deck);
    // Lands: 1 CT + 1 Arid Mesa + 1 Evolving Wilds + 5 Plains + 5 Mountain + 1 MDFC = 14
    expect(odds.landCount).toBe(14);
    // Clamped to Boros identity: NO U, B, or G rows emitted despite Command Tower & Arcane Signet having WUBRG producedMana!
    expect(odds.colorOdds.map((r) => r.color)).toEqual(['W', 'R']);

    // W sources: Command Tower (1) + Arcane Signet (1) + Arid Mesa (1) + Evolving Wilds (1) + 5 Plains + 1 MDFC = 10
    const wRow = odds.colorOdds.find((r) => r.color === 'W')!;
    expect(wRow.sources).toBe(10);
    // R sources: Command Tower (1) + Arcane Signet (1) + Arid Mesa (1) + Evolving Wilds (1) + 5 Mountain = 9
    const rRow = odds.colorOdds.find((r) => r.color === 'R')!;
    expect(rRow.sources).toBe(9);
  });
});
