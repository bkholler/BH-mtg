import { describe, expect, it } from 'vitest';
import type { BotDifficulty, CardData, GameState } from '@/types';
import { computeBotAction } from '../bot';
import {
  createTokenCardInstance,
  getEffectivePowerToughness,
  hasPrintedChangeling,
} from '../cardUtils';
import { compileCard } from '../compiler';
import { canCreatureBlockAttacker, createCombatBlockContext } from '../combat';
import { evaluateContinuousEffects } from '../layers';
import { applyAction, createSandboxGame, getLegalActions } from '../reducer';
import {
  applyTokenReplacements,
  MAX_BATTLEFIELD_TOKENS_PER_PLAYER,
} from '../replacements';
import {
  getInternalTagValue,
  moveCardToZone,
} from '../sba';
import {
  advanceToStep,
  CARDS,
  makeCard,
  makeSimpleDeck,
  mustApply,
  passAllPriority,
} from './testHelpers';

// ============================================================================
// Card Fixtures (exact Scryfall Oracle text)
// ============================================================================

const PRESTON_THE_VANISHER = makeCard({
  name: 'Preston, the Vanisher',
  manaCost: '{3}{W}',
  cmc: 4,
  typeLine: 'Legendary Creature — Rabbit Wizard',
  oracleText:
    "Whenever another nontoken creature you control enters, if it wasn't cast, create a token that's a copy of that creature, except it's a 0/1 white Illusion.\n{1}{W}, Sacrifice five Illusions: Exile target nonland permanent.",
  colors: ['W'],
  colorIdentity: ['W'],
  power: '2',
  toughness: '5',
});

const CLOUDSHIFT = makeCard({
  name: 'Cloudshift',
  manaCost: '{W}',
  cmc: 1,
  typeLine: 'Instant',
  oracleText:
    'Exile target creature you control, then return that card to the battlefield under your control.',
  colors: ['W'],
  colorIdentity: ['W'],
});

const WICK_THE_WHORLED_MIND = makeCard({
  name: 'Wick, the Whorled Mind',
  manaCost: '{3}{B}',
  cmc: 4,
  typeLine: 'Legendary Creature — Rat Warlock',
  oracleText:
    "Whenever Wick or another Rat you control enters, create a 1/1 black Snail creature token if you don't control a Snail. Otherwise, put a +1/+1 counter on a Snail you control.\n{U}{B}{R}, Sacrifice a Snail: Wick deals damage equal to the sacrificed creature's power to each opponent. Then draw cards equal to the sacrificed creature's power.",
  colors: ['B'],
  colorIdentity: ['U', 'B', 'R'],
  power: '2',
  toughness: '4',
});

const MASKWOOD_NEXUS = makeCard({
  name: 'Maskwood Nexus',
  manaCost: '{4}',
  cmc: 4,
  typeLine: 'Artifact',
  oracleText:
    "Creatures you control are every creature type. The same is true for creature spells you control and creature cards you own that aren't on the battlefield.\n{3}, {T}: Create a 2/2 blue Shapeshifter creature token with changeling.",
  colors: [],
  colorIdentity: [],
});

const LORD_SKITTER = makeCard({
  name: 'Lord Skitter, Sewer King',
  manaCost: '{2}{B}',
  cmc: 3,
  typeLine: 'Legendary Creature — Rat Noble',
  oracleText:
    'Whenever another Rat you control enters, exile up to one target card from an opponent\'s graveyard.\nAt the beginning of combat on your turn, create a 1/1 black Rat creature token with "This token can\'t block."',
  colors: ['B'],
  colorIdentity: ['B'],
  power: '3',
  toughness: '3',
});

const BURGLAR_RAT = makeCard({
  name: 'Burglar Rat',
  manaCost: '{1}{B}',
  cmc: 2,
  typeLine: 'Creature — Rat',
  oracleText: 'When this creature enters, each opponent discards a card.',
  colors: ['B'],
  colorIdentity: ['B'],
  power: '1',
  toughness: '1',
});

const OJER_TAQ: CardData = {
  ...makeCard({
    name: 'Ojer Taq, Deepest Foundation // Temple of Civilization',
    manaCost: '{4}{W}{W}',
    cmc: 6,
    typeLine: 'Legendary Creature — God // Land',
    oracleText:
      "Vigilance\nIf one or more creature tokens would be created under your control, three times that many of those tokens are created instead.\nWhen Ojer Taq dies, return it to the battlefield tapped and transformed under its owner's control.\n//\n{T}: Add {W}.",
    colors: ['W'],
    colorIdentity: ['W'],
    keywords: ['Vigilance', 'Transform'],
    power: '6',
    toughness: '6',
    layout: 'transform',
  }),
  cardFaces: [
    {
      name: 'Ojer Taq, Deepest Foundation',
      manaCost: '{4}{W}{W}',
      typeLine: 'Legendary Creature — God',
      oracleText:
        "Vigilance\nIf one or more creature tokens would be created under your control, three times that many of those tokens are created instead.\nWhen Ojer Taq dies, return it to the battlefield tapped and transformed under its owner's control.",
      colors: ['W'],
      power: '6',
      toughness: '6',
    },
    {
      name: 'Temple of Civilization',
      manaCost: '',
      typeLine: 'Land',
      oracleText: '{T}: Add {W}.',
      colors: [],
    },
  ],
};

const EXALTED_SUNBORN = makeCard({
  name: 'Exalted Sunborn',
  manaCost: '{3}{W}{W}',
  cmc: 5,
  typeLine: 'Creature — Angel Wizard',
  oracleText:
    'Flying, lifelink\nIf one or more tokens would be created under your control, twice that many of those tokens are created instead.',
  colors: ['W'],
  colorIdentity: ['W'],
  keywords: ['Flying', 'Lifelink'],
  power: '4',
  toughness: '5',
});

const CHAMPION_OF_LAMBHOLT = makeCard({
  name: 'Champion of Lambholt',
  manaCost: '{1}{G}{G}',
  cmc: 3,
  typeLine: 'Creature — Human Warrior',
  oracleText:
    "Creatures with power less than Champion of Lambholt's power can't block creatures you control.",
  colors: ['G'],
  colorIdentity: ['G'],
  power: '3',
  toughness: '3',
});

const TETSUKO_UMEZAWA = makeCard({
  name: 'Tetsuko Umezawa, Fugitive',
  manaCost: '{1}{U}',
  cmc: 2,
  typeLine: 'Legendary Creature — Human Rogue',
  oracleText: "Creatures you control with power or toughness 1 or less can't be blocked.",
  colors: ['U'],
  colorIdentity: ['U'],
  power: '1',
  toughness: '3',
});

const PROPAGANDA = makeCard({
  name: 'Propaganda',
  manaCost: '{2}{U}',
  cmc: 3,
  typeLine: 'Enchantment',
  oracleText:
    "Creatures can't attack you unless their controller pays {2} for each creature they control that's attacking you.",
  colors: ['U'],
  colorIdentity: ['U'],
});

const PRIEST_OF_TITANIA = makeCard({
  name: 'Priest of Titania',
  manaCost: '{1}{G}',
  cmc: 2,
  typeLine: 'Creature — Elf Druid',
  oracleText: '{T}: Add {G} for each Elf on the battlefield.',
  colors: ['G'],
  colorIdentity: ['G'],
  power: '1',
  toughness: '1',
  producedMana: ['G'],
});

const LATHRIL = makeCard({
  name: 'Lathril, Blade of the Elves',
  manaCost: '{2}{B}{G}',
  cmc: 4,
  typeLine: 'Legendary Creature — Elf Noble',
  oracleText:
    'Menace\nWhenever Lathril deals combat damage to a player, create that many 1/1 green Elf Warrior creature tokens.',
  colors: ['B', 'G'],
  colorIdentity: ['B', 'G'],
  keywords: ['Menace'],
  power: '2',
  toughness: '3',
});

const ELVISH_CHAMPION = makeCard({
  name: 'Elvish Champion',
  manaCost: '{1}{G}{G}',
  cmc: 3,
  typeLine: 'Creature — Elf',
  oracleText: 'Other Elf creatures get +1/+1 and have forestwalk.',
  colors: ['G'],
  colorIdentity: ['G'],
  power: '2',
  toughness: '2',
});

const VIGILANCE_DORK = makeCard({
  name: 'Vigilant Druid',
  manaCost: '{1}{G}',
  cmc: 2,
  typeLine: 'Creature — Elf Druid',
  oracleText: 'Vigilance\n{T}: Add {G}.',
  colors: ['G'],
  colorIdentity: ['G'],
  keywords: ['Vigilance'],
  power: '2',
  toughness: '2',
  producedMana: ['G'],
});

const MIND_RAKE = makeCard({
  name: 'Mind Rake',
  manaCost: '{2}{B}',
  cmc: 3,
  typeLine: 'Sorcery',
  oracleText:
    'Target player discards two cards.\nOverload {1}{B} (You may cast this spell for its overload cost. If you do, change "target" in its text to "each.")',
  colors: ['B'],
  colorIdentity: ['B'],
  keywords: ['Overload'],
});

const MIRRORHALL_MIMIC: CardData = {
  ...makeCard({
    name: 'Mirrorhall Mimic // Ghastly Mimicry',
    manaCost: '{3}{U}',
    cmc: 4,
    typeLine: 'Creature — Spirit // Enchantment — Aura',
    oracleText:
      "You may have this creature enter as a copy of any creature on the battlefield, except it's a Spirit in addition to its other types.\nDisturb {3}{U}{U}\n//\nEnchant creature\nAt the beginning of your upkeep, create a token that's a copy of enchanted creature, except it's a Spirit in addition to its other types.\nIf Ghastly Mimicry would be put into a graveyard from anywhere, exile it instead.",
    colors: ['U'],
    colorIdentity: ['U'],
    keywords: ['Transform', 'Enchant', 'Disturb'],
    power: '0',
    toughness: '0',
    layout: 'transform',
  }),
  cardFaces: [
    {
      name: 'Mirrorhall Mimic',
      manaCost: '{3}{U}',
      typeLine: 'Creature — Spirit',
      oracleText:
        "You may have this creature enter as a copy of any creature on the battlefield, except it's a Spirit in addition to its other types.\nDisturb {3}{U}{U}",
      colors: ['U'],
      power: '0',
      toughness: '0',
    },
    {
      name: 'Ghastly Mimicry',
      manaCost: '',
      typeLine: 'Enchantment — Aura',
      oracleText:
        "Enchant creature\nAt the beginning of your upkeep, create a token that's a copy of enchanted creature, except it's a Spirit in addition to its other types.\nIf Ghastly Mimicry would be put into a graveyard from anywhere, exile it instead.",
      colors: ['U'],
    },
  ],
};

const HUNTERS_TALENT = makeCard({
  name: "Hunter's Talent",
  manaCost: '{1}{G}',
  cmc: 2,
  typeLine: 'Enchantment — Class',
  oracleText:
    "(Gain the next level as a sorcery to add its ability.)\nWhen this Class enters, target creature you control deals damage equal to its power to target creature you don't control.\n{1}{G}: Level 2\nWhenever you attack, target attacking creature gets +1/+0 and gains trample until end of turn.\n{3}{G}: Level 3\nAt the beginning of your end step, if you control a creature with power 4 or greater, draw a card.",
  colors: ['G'],
  colorIdentity: ['G'],
  layout: 'class',
});

const LEADERS_TALENT = makeCard({
  name: "Leader's Talent",
  manaCost: '{1}{W}',
  cmc: 2,
  typeLine: 'Enchantment — Class',
  oracleText:
    '(Gain the next level as a sorcery to add its ability.)\nWhenever you attack, put a +1/+1 counter on target attacking creature.\n{2}{W}: Level 2\nWhenever a creature you control leaves the battlefield, if it had a counter on it, you gain 2 life.\n{3}{W}: Level 3\nWhenever you cast a spell, put a +1/+1 counter on each creature you control.',
  colors: ['W'],
  colorIdentity: ['W'],
  layout: 'class',
});

const VANGUARD_OF_THE_RESTLESS = makeCard({
  name: 'Vanguard of the Restless',
  manaCost: '{2}{W}',
  cmc: 3,
  typeLine: 'Creature — Spirit Knight',
  oracleText:
    "Flying\nSpirits you control get +1/+1 for each time you've cast your commander from the command zone this game.\nWhenever a Spirit you control enters, you may pay {2}{W}. If you do, return this card from your graveyard to the battlefield.",
  colors: ['W'],
  colorIdentity: ['W'],
  keywords: ['Flying'],
  power: '2',
  toughness: '2',
});

const SPIRIT_TOKEN_CREA = makeCard({
  name: 'Rattlechains',
  manaCost: '{1}{U}',
  cmc: 2,
  typeLine: 'Creature — Spirit',
  oracleText: 'Flash\nFlying',
  colors: ['U'],
  colorIdentity: ['U'],
  keywords: ['Flash', 'Flying'],
  power: '2',
  toughness: '1',
});

const HORMAGAUNT_HORDE = makeCard({
  name: 'Hormagaunt Horde',
  manaCost: '{X}{G}',
  cmc: 1,
  typeLine: 'Creature — Tyranid',
  oracleText:
    'Ravenous (This creature enters with X +1/+1 counters on it. If X is 5 or more, draw a card when it enters.)\nEndless Swarm — Whenever a land you control enters, you may pay {2}{G}. If you do, return this card from your graveyard to your hand.',
  colors: ['G'],
  colorIdentity: ['G'],
  power: '0',
  toughness: '0',
});

const BLACK_VISE = makeCard({
  name: 'Black Vise',
  manaCost: '{1}',
  cmc: 1,
  typeLine: 'Artifact',
  oracleText:
    "As this artifact enters, choose an opponent.\nAt the beginning of the chosen player's upkeep, this artifact deals X damage to that player, where X is the number of cards in their hand minus 4.",
  colors: [],
  colorIdentity: [],
});

const RUMBLING_BALOTH = makeCard({
  name: 'Rumbling Baloth',
  manaCost: '{2}{G}{G}',
  cmc: 4,
  typeLine: 'Creature — Beast',
  oracleText: '',
  colors: ['G'],
  colorIdentity: ['G'],
  power: '4',
  toughness: '4',
});

// ============================================================================
// Sandbox Helpers
// ============================================================================

type Placement = {
  card: CardData;
  zone: 'hand' | 'battlefield' | 'graveyard' | 'library' | 'command';
  count?: number;
  tapped?: boolean;
  summoningSick?: boolean;
  counters?: Record<string, number>;
};

function makeSandbox(
  playersSpec: Array<{
    id: string;
    name: string;
    isBot?: boolean;
    botDifficulty?: BotDifficulty;
    placements?: Placement[];
    mana?: Partial<Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number>>;
  }>,
  options?: { startingStep?: GameState['step']; seed?: number }
): GameState {
  const mkDeck = (label: string) =>
    makeSimpleDeck(label, CARDS.aesi, [
      { card: CARDS.plains, quantity: 8 },
      { card: CARDS.island, quantity: 8 },
      { card: CARDS.swamp, quantity: 8 },
      { card: CARDS.mountain, quantity: 8 },
      { card: CARDS.forest, quantity: 8 },
      { card: CARDS.grizzlyBears, quantity: 6 },
    ]);

  return createSandboxGame({
    players: playersSpec.map((p, idx) => ({
      id: p.id,
      uid: `u_${idx + 1}`,
      name: p.name,
      isBot: p.isBot ?? false,
      botDifficulty: p.botDifficulty ?? 'standard',
      deck: mkDeck(p.name),
      clearOpeningHand: true,
      startingMana: p.mana,
      placements: p.placements ?? [],
    })),
    startingStep: options?.startingStep ?? 'precombat_main',
    rngSeed: options?.seed ?? 119387,
  });
}

function resolveAllStack(state: GameState, maxSteps = 40): GameState {
  let cur = state;
  for (let i = 0; i < maxSteps && cur.stack.length > 0 && cur.status === 'playing'; i++) {
    if (cur.pendingChoice) break;
    cur = passAllPriority(cur);
  }
  return cur;
}

// ============================================================================
// 1. Preston, the Vanisher — Non-Cast Gate + 0/1 White Illusion Copy
// ============================================================================

describe('Marathon CP18–CP40 P0/P1 Fixes', () => {
  it('Preston, the Vanisher: ignores cast creatures & tokens, but copies blinked nontoken creatures as 0/1 white Illusions', () => {
    let state = makeSandbox([
      {
        id: 'p1',
        name: 'PrestonPlayer',
        placements: [
          { card: PRESTON_THE_VANISHER, zone: 'battlefield' },
          { card: RUMBLING_BALOTH, zone: 'hand' },
          { card: CLOUDSHIFT, zone: 'hand' },
          { card: CARDS.plains, zone: 'battlefield', count: 4 },
          { card: CARDS.forest, zone: 'battlefield', count: 4 },
        ],
      },
      { id: 'p2', name: 'Opp' },
    ]);

    // 1. Casting Rumbling Baloth from hand MUST NOT trigger Preston ("if it wasn't cast")!
    const balothId = state.zones.hands.p1.find((id) => state.cards[id].card.name === 'Rumbling Baloth')!;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: balothId });
    state = resolveAllStack(state);

    const tokensAfterCast = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c) => c.controllerId === 'p1' && c.isToken);
    expect(tokensAfterCast.length).toBe(0);
    expect(state.cards[balothId].zone).toBe('battlefield');

    // 2. Blinking Rumbling Baloth with Cloudshift (enters WITHOUT being cast!) MUST trigger Preston
    //    and create a 0/1 white Illusion token copy!
    const cloudshiftId = state.zones.hands.p1.find((id) => state.cards[id].card.name === 'Cloudshift')!;
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: cloudshiftId,
      targets: [{ type: 'card', instanceId: balothId }],
    });
    state = resolveAllStack(state);

    const illusions = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c) => c.controllerId === 'p1' && c.isToken && c.card.name === 'Rumbling Baloth');
    expect(illusions.length).toBe(1);
    const copy = illusions[0];
    expect(copy.card.colors).toEqual(['W']);
    expect(copy.card.typeLine).toContain('Illusion');
    expect(copy.card.typeLine).not.toContain('Beast');
    const pt = getEffectivePowerToughness(state, copy.instanceId);
    expect(pt?.power).toBe(0);
    expect(pt?.toughness).toBe(1);
  });

  // ============================================================================
  // 2. Wick, the Whorled Mind + Maskwood Nexus & hasPrintedChangeling
  // ============================================================================

  it('Wick, the Whorled Mind: creates Snail only if no Snail controlled, grows existing Snail otherwise, never loops with Maskwood Nexus, and sacrifices Snail for its power', () => {
    // Part A: Maskwood Nexus itself is NOT a Changeling (its oracle text only creates tokens "with changeling")
    expect(hasPrintedChangeling(MASKWOOD_NEXUS)).toBe(false);

    let state = makeSandbox([
      {
        id: 'p1',
        name: 'WickPlayer',
        placements: [
          { card: WICK_THE_WHORLED_MIND, zone: 'battlefield' },
          { card: LORD_SKITTER, zone: 'battlefield' },
          { card: MASKWOOD_NEXUS, zone: 'hand' },
          { card: BURGLAR_RAT, zone: 'hand', count: 2 },
          { card: CARDS.island, zone: 'battlefield', count: 3 },
          { card: CARDS.swamp, zone: 'battlefield', count: 5 },
          { card: CARDS.mountain, zone: 'battlefield', count: 3 },
        ],
      },
      {
        id: 'p2',
        name: 'Opp1',
        placements: [{ card: CARDS.grizzlyBears, zone: 'graveyard' }],
      },
      { id: 'p3', name: 'Opp2' },
    ]);

    // 1. Cast first Burglar Rat (no Snail yet) -> creates exactly 1 1/1 black Snail token
    const rat1 = state.zones.hands.p1.find((id) => state.cards[id].card.name === 'Burglar Rat')!;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: rat1 });
    state = resolveAllStack(state);

    const snailsAfterRat1 = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c) => c.controllerId === 'p1' && c.isToken && c.card.name === 'Snail');
    expect(snailsAfterRat1.length).toBe(1);
    const snailId = snailsAfterRat1[0].instanceId;
    expect(getEffectivePowerToughness(state, snailId)?.power).toBe(1);

    // 2. Cast second Burglar Rat (already controls a Snail!) -> puts +1/+1 counter on Snail instead of creating a 2nd Snail!
    const rat2 = state.zones.hands.p1.find((id) => state.cards[id].card.name === 'Burglar Rat')!;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: rat2 });
    state = resolveAllStack(state);

    const snailsAfterRat2 = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c) => c.controllerId === 'p1' && c.isToken && c.card.name === 'Snail');
    expect(snailsAfterRat2.length).toBe(1);
    expect(state.cards[snailId].counters['+1/+1']).toBe(1);
    expect(getEffectivePowerToughness(state, snailId)?.power).toBe(2);

    // 3. Cast Maskwood Nexus -> noncreature artifact MUST NOT trigger Wick or Lord Skitter, and NEVER loops!
    const nexusId = state.zones.hands.p1.find((id) => state.cards[id].card.name === 'Maskwood Nexus')!;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: nexusId });
    state = passAllPriority(state); // Maskwood Nexus resolves
    expect(state.cards[nexusId].zone).toBe('battlefield');
    expect(state.stack.length).toBe(0);

    // 4. Even if we remove the Snail token while Maskwood Nexus is active, Wick itself is a Snail via Maskwood Nexus ->
    //    entering a Rat adds a +1/+1 counter and creates ZERO Snail tokens (terminating immediately with zero loop!).
    moveCardToZone(state, snailId, 'graveyard');
    const extraRat = makeCard({ ...BURGLAR_RAT, id: 'rat-extra' });
    const sMaskwood = makeSandbox([
      {
        id: 'p1',
        name: 'WickMaskwood',
        placements: [
          { card: WICK_THE_WHORLED_MIND, zone: 'battlefield' },
          { card: MASKWOOD_NEXUS, zone: 'battlefield' },
          { card: extraRat, zone: 'hand' },
          { card: CARDS.swamp, zone: 'battlefield', count: 3 },
        ],
      },
      { id: 'p2', name: 'Opp' },
    ]);
    const extraRatId = sMaskwood.zones.hands.p1.find((id) => sMaskwood.cards[id].card.name === 'Burglar Rat')!;
    let sAfter = mustApply(sMaskwood, { type: 'CAST_SPELL', playerId: 'p1', instanceId: extraRatId });
    sAfter = resolveAllStack(sAfter, 20);
    expect(sAfter.stack.length).toBe(0);
    const createdSnails = sAfter.zones.battlefield
      .map((id) => sAfter.cards[id])
      .filter((c) => c.isToken && c.card.name === 'Snail');
    expect(createdSnails.length).toBe(0);

    // 5. Activate Wick's "{U}{B}{R}, Sacrifice a Snail": sacrifices a 4/4 Snail, deals 4 damage to each opponent, draws 4 cards!
    let sSac = makeSandbox([
      {
        id: 'p1',
        name: 'WickSac',
        placements: [
          { card: WICK_THE_WHORLED_MIND, zone: 'battlefield' },
          { card: CARDS.island, zone: 'battlefield', count: 2 },
          { card: CARDS.swamp, zone: 'battlefield', count: 2 },
          { card: CARDS.mountain, zone: 'battlefield', count: 2 },
        ],
      },
      { id: 'p2', name: 'Opp1' },
      { id: 'p3', name: 'Opp2' },
    ]);
    const wickId = sSac.zones.battlefield.find((id) => sSac.cards[id].card.name === 'Wick, the Whorled Mind')!;
    // Without a Snail, Wick's ability cannot be activated
    expect(getLegalActions(sSac, 'p1').activatablePermanentIds).not.toContain(wickId);

    // Add a 1/1 Snail token with three +1/+1 counters (power 4)
    const bigSnail = createTokenCardInstance({
      instanceId: 'tok_big_snail',
      controllerId: 'p1',
      name: 'Snail',
      power: 1,
      toughness: 1,
      colors: ['B'],
      typeLine: 'Token Creature — Snail',
      turnNumber: sSac.turnNumber,
    });
    bigSnail.counters['+1/+1'] = 3;
    sSac.cards[bigSnail.instanceId] = bigSnail;
    sSac.zones.battlefield.push(bigSnail.instanceId);

    const wickActEff = compileCard(WICK_THE_WHORLED_MIND).effects.find((e) => e.timing === 'activated')!;
    const p1HandBefore = sSac.zones.hands.p1.length;
    sSac = mustApply(sSac, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: wickId,
      effectId: wickActEff.id,
    });
    sSac = resolveAllStack(sSac);

    expect(sSac.zones.battlefield).not.toContain(bigSnail.instanceId);
    expect(sSac.players.find((p) => p.id === 'p2')!.life).toBe(36);
    expect(sSac.players.find((p) => p.id === 'p3')!.life).toBe(36);
    expect(sSac.zones.hands.p1.length).toBe(p1HandBefore + 4);
  });

  // ============================================================================
  // 3. Ojer Taq Exponential Token Cap & CombatBlockContext O(A*B) Blocker Perf
  // ============================================================================

  it('Ojer Taq + Helm/Exalted Sunborn token multiplier clamps safely at MAX_BATTLEFIELD_TOKENS_PER_PLAYER and 200-blocker DECLARE_BLOCKERS runs fast while honoring Champion/Tetsuko', () => {
    // Part A: 7 Ojer Taqs + 1 Exalted Sunborn = 3^7 * 2 = 4,374x multiplier -> cleanly capped at MAX_BATTLEFIELD_TOKENS_PER_PLAYER!
    const state = makeSandbox([
      {
        id: 'p1',
        name: 'OjerTaq',
        placements: [
          { card: OJER_TAQ, zone: 'battlefield' },
          { card: EXALTED_SUNBORN, zone: 'battlefield' },
        ],
      },
      { id: 'p2', name: 'Opp' },
    ]);
    // Add 6 nonlegendary Ojer Taq token copies (reproducing pod=19848 Helm of the Host!)
    for (let i = 0; i < 6; i++) {
      const tok = createTokenCardInstance({
        instanceId: `tok_ojer_${i}`,
        controllerId: 'p1',
        name: 'Ojer Taq, Deepest Foundation',
        power: 6,
        toughness: 6,
        colors: ['W'],
        typeLine: 'Token Creature — God',
        oracleText: OJER_TAQ.cardFaces![0].oracleText,
        turnNumber: state.turnNumber,
      });
      state.cards[tok.instanceId] = tok;
      state.zones.battlefield.push(tok.instanceId);
    }

    const rep = applyTokenReplacements(state, 'p1', 2, { isCreatureToken: true, tokenName: 'Soldier' });
    expect(Number.isFinite(rep.finalCount)).toBe(true);
    expect(rep.finalCount).toBe(MAX_BATTLEFIELD_TOKENS_PER_PLAYER - 6);

    // Part B: 200 Soldier blockers vs 8 attackers (reproducing pod=12014) runs rapidly (<200ms)
    // and hoisted CombatBlockContext STILL enforces Champion of Lambholt & Tetsuko Umezawa!
    let combatState = makeSandbox(
      [
        {
          id: 'p1',
          name: 'Attacker',
          placements: [
            { card: CHAMPION_OF_LAMBHOLT, zone: 'battlefield', summoningSick: false },
            { card: TETSUKO_UMEZAWA, zone: 'battlefield', summoningSick: false },
            { card: CARDS.grizzlyBears, zone: 'battlefield', count: 6, summoningSick: false },
          ],
        },
        {
          id: 'p2',
          name: 'Defender',
          isBot: true,
          botDifficulty: 'standard',
          placements: [{ card: RUMBLING_BALOTH, zone: 'battlefield', summoningSick: false }],
        },
      ],
      { startingStep: 'declare_blockers' }
    );

    const p1Creatures = combatState.zones.battlefield.filter(
      (id) => combatState.cards[id].controllerId === 'p1'
    );
    combatState.combat = {
      active: true,
      attackers: p1Creatures.map((id) => ({ attackerId: id, defendingPlayerId: 'p2', blockerIds: [], blocked: false })),
      blockers: [],
      damageAssigned: false,
    };
    for (let i = 0; i < 200; i++) {
      const sol = createTokenCardInstance({
        instanceId: `tok_sol_${i}`,
        controllerId: 'p2',
        name: 'Soldier',
        power: 1,
        toughness: 1,
        colors: ['W'],
        typeLine: 'Token Creature — Soldier',
        turnNumber: combatState.turnNumber,
      });
      sol.summoningSick = false;
      combatState.cards[sol.instanceId] = sol;
      combatState.zones.battlefield.push(sol.instanceId);
    }

    const blockCtx = createCombatBlockContext(combatState);
    const champId = p1Creatures.find((id) => combatState.cards[id].card.name === 'Champion of Lambholt')!;
    const tetsukoId = p1Creatures.find((id) => combatState.cards[id].card.name === 'Tetsuko Umezawa, Fugitive')!;
    const bearId = p1Creatures.find((id) => combatState.cards[id].card.name === 'Grizzly Bears')!;
    const balothBlkId = combatState.zones.battlefield.find(
      (id) => combatState.cards[id].controllerId === 'p2' && combatState.cards[id].card.name === 'Rumbling Baloth'
    )!;
    // 1/1 Soldier (power 1 < Champion power 3) CANNOT block Grizzly Bears
    expect(canCreatureBlockAttacker(combatState, 'tok_sol_0', bearId, blockCtx.layerMap, blockCtx)).toBe(false);
    // 4/4 Baloth CAN block 2/2 Grizzly Bears, CANNOT block 1/3 Tetsuko (power <= 1)
    expect(canCreatureBlockAttacker(combatState, balothBlkId, bearId, blockCtx.layerMap, blockCtx)).toBe(true);
    expect(canCreatureBlockAttacker(combatState, balothBlkId, tetsukoId, blockCtx.layerMap, blockCtx)).toBe(false);
    expect(canCreatureBlockAttacker(combatState, balothBlkId, champId, blockCtx.layerMap, blockCtx)).toBe(true);

    combatState.priorityPlayerIndex = 1;
    const t0 = performance.now();
    const blkAction = computeBotAction(combatState, 'p2');
    const elapsed = performance.now() - t0;
    expect(blkAction?.type).toBe('DECLARE_BLOCKERS');
    expect(elapsed).toBeLessThan(200);
    const blkRes = applyAction(combatState, blkAction!);
    expect(blkRes.ok).toBe(true);
  });

  // ============================================================================
  // 4. Multi-Mana-Dork Propaganda / Ghostly Prison Tax (pod=16299) Across ALL 3 Tiers
  // ============================================================================

  it.each<BotDifficulty>(['casual', 'standard', 'competitive'])(
    'Bot (%s) never taps mana dorks into an untaxed opponent when those mana dorks are needed to pay Propaganda/Ghostly Prison tax (pod=16299)',
    (difficulty) => {
      // Exact pod=16299 setup:
      // p1 has tapped lands, 1 untapped Arcane Signet (1 mana), untapped Priest of Titania (3+ mana),
      // Lathril, and Elvish Champion. p2 has Propaganda ({2} tax); p3 has NO tax.
      const state = makeSandbox(
        [
          {
            id: 'p1',
            name: 'LathrilBot',
            isBot: true,
            botDifficulty: difficulty,
            placements: [
              { card: CARDS.forest, zone: 'battlefield', count: 3, tapped: true },
              { card: CARDS.arcaneSignet, zone: 'battlefield', tapped: false },
              { card: PRIEST_OF_TITANIA, zone: 'battlefield', summoningSick: false },
              { card: LATHRIL, zone: 'battlefield', summoningSick: false },
              { card: ELVISH_CHAMPION, zone: 'battlefield', summoningSick: false },
            ],
          },
          {
            id: 'p2',
            name: 'PropagandaOpp',
            placements: [{ card: PROPAGANDA, zone: 'battlefield' }],
          },
          {
            id: 'p3',
            name: 'UntaxedOpp',
          },
        ],
        { startingStep: 'declare_attackers' }
      );
      // Force p2 to have lower life so bot wants to attack p2 (taxed) AND p3 (untaxed)!
      state.players[1].life = 5;
      state.players[2].life = 10;

      const action = computeBotAction(state, 'p1');
      expect(action).not.toBeNull();
      const res = applyAction(state, action!);
      expect(res.ok, `Bot(${difficulty}) attack failed: ${res.error}`).toBe(true);
    }
  );

  it('Bot respects multi-mana-dork tax pool when attacking into Ghostly Prison directly and allows Vigilance mana dorks to attack + pay tax', () => {
    // 1 Forest + 2 Llanowar Elves vs Propaganda ({2} tax): max 1 attacker, and NEVER commits both Elves!
    for (const difficulty of ['casual', 'standard', 'competitive'] as const) {
      const s1 = makeSandbox(
        [
          {
            id: 'p1',
            name: 'ElvesBot',
            isBot: true,
            botDifficulty: difficulty,
            placements: [
              { card: CARDS.forest, zone: 'battlefield', tapped: false },
              { card: CARDS.llanowarElves, zone: 'battlefield', count: 2, summoningSick: false },
            ],
          },
          {
            id: 'p2',
            name: 'TaxOpp',
            placements: [{ card: PROPAGANDA, zone: 'battlefield' }],
          },
        ],
        { startingStep: 'declare_attackers' }
      );
      const act1 = computeBotAction(s1, 'p1');
      expect(act1).not.toBeNull();
      const res1 = applyAction(s1, act1!);
      expect(res1.ok, `Elves(${difficulty}) failed: ${res1.error}`).toBe(true);
    }

    // Vigilance mana creature + 1 Forest vs Propaganda ({2} tax): CAN attack AND pay {2}!
    const sVig = makeSandbox(
      [
        {
          id: 'p1',
          name: 'VigBot',
          isBot: true,
          botDifficulty: 'competitive',
          placements: [
            { card: CARDS.forest, zone: 'battlefield', tapped: false },
            { card: VIGILANCE_DORK, zone: 'battlefield', summoningSick: false },
          ],
        },
        {
          id: 'p2',
          name: 'TaxOpp',
          placements: [{ card: PROPAGANDA, zone: 'battlefield' }],
        },
      ],
      { startingStep: 'declare_attackers' }
    );
    const actVig = computeBotAction(sVig, 'p1');
    expect(actVig?.type).toBe('DECLARE_ATTACKERS');
    const resVig = applyAction(sVig, actVig!);
    expect(resVig.ok).toBe(true);
  });

  // ============================================================================
  // 5. Mind Rake Cheaper Overload ({1}{B} Overload vs {2}{B} Base — pod=21452)
  // ============================================================================

  it('Mind Rake with only {1}{B} available: bot casts Overloaded (targets: []) cleanly without base-cost mana error (pod=21452)', () => {
    const state = makeSandbox([
      {
        id: 'p1',
        name: 'TinybonesBot',
        isBot: true,
        botDifficulty: 'standard',
        placements: [
          { card: MIND_RAKE, zone: 'hand' },
          { card: CARDS.swamp, zone: 'battlefield', tapped: false },
          { card: CARDS.plains, zone: 'battlefield', tapped: false },
        ],
      },
      {
        id: 'p2',
        name: 'Opp1',
        placements: [{ card: CARDS.grizzlyBears, zone: 'hand', count: 3 }],
      },
      {
        id: 'p3',
        name: 'Opp2',
        placements: [{ card: CARDS.grizzlyBears, zone: 'hand', count: 3 }],
      },
    ]);

    const mindRakeId = state.zones.hands.p1.find((id) => state.cards[id].card.name === 'Mind Rake')!;
    const action = computeBotAction(state, 'p1');
    expect(action).not.toBeNull();
    expect(action!.type).toBe('CAST_SPELL');
    if (action!.type === 'CAST_SPELL') {
      expect(action!.instanceId).toBe(mindRakeId);
      expect(action!.targets ?? []).toEqual([]);
    }
    const res = applyAction(state, action!);
    expect(res.ok, `Mind Rake cast failed: ${res.error}`).toBe(true);
  });

  // ============================================================================
  // 6. Mirrorhall Mimic // Ghastly Mimicry (pod=1670)
  // ============================================================================

  it('Mirrorhall Mimic // Ghastly Mimicry: upkeep trigger gated to faceIndex=1, creates Spirit token copy when transformed, and exiles instead of going to graveyard', () => {
    const compiled = compileCard(MIRRORHALL_MIMIC);
    const ghastlyTrig = compiled.effects.find((e) => e.id === 't2k_ghastly_mimicry_upkeep') as
      | (typeof compiled.effects[number] & { faceIndex?: 0 | 1 })
      | undefined;
    expect(ghastlyTrig).toBeDefined();
    expect(ghastlyTrig!.faceIndex).toBe(1);

    let state = makeSandbox([
      {
        id: 'p1',
        name: 'MimicPlayer',
        placements: [
          { card: RUMBLING_BALOTH, zone: 'battlefield' },
          { card: MIRRORHALL_MIMIC, zone: 'hand' },
          { card: CARDS.island, zone: 'battlefield', count: 5 },
        ],
      },
      { id: 'p2', name: 'Opp' },
    ]);
    const balothId = state.zones.battlefield.find((id) => state.cards[id].card.name === 'Rumbling Baloth')!;
    const mimicId = state.zones.hands.p1.find((id) => state.cards[id].card.name.includes('Mirrorhall Mimic'))!;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: mimicId });
    state = resolveAllStack(state);
    expect(state.cards[mimicId].zone).toBe('battlefield');

    // 1. Face 0 (Mirrorhall Mimic copying Baloth): advancing to p1's next upkeep (Turn 3) MUST NOT fire Ghastly Mimicry!
    state = advanceToStep(state, 'upkeep', 3);
    expect(state.players[state.activePlayerIndex].id).toBe('p1');
    expect(state.stack.some((s) => s.sourceInstanceId === mimicId)).toBe(false);

    // 2. Transform to Face 1 (Ghastly Mimicry) attached to Rumbling Baloth -> next p1 upkeep (Turn 5) creates Spirit token copy!
    state.cards[mimicId].activeFaceIndex = 1;
    delete state.cards[mimicId].counters['__sakashima_clone_active'];
    state.cards[mimicId].attachedTo = balothId;
    state = advanceToStep(state, 'upkeep', 5);
    expect(state.players[state.activePlayerIndex].id).toBe('p1');
    expect(state.stack.some((s) => s.sourceInstanceId === mimicId)).toBe(true);

    state = resolveAllStack(state);
    const spiritCopies = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c) => c.controllerId === 'p1' && c.isToken && c.card.name === 'Rumbling Baloth');
    expect(spiritCopies.length).toBe(1);
    expect(spiritCopies[0].card.typeLine).toContain('Spirit');
    expect(evaluateContinuousEffects(state)[spiritCopies[0].instanceId].subtypes).toContain('Spirit');

    // 3. CR 702.146: If Ghastly Mimicry would be put into a graveyard from anywhere, exile it instead!
    moveCardToZone(state, mimicId, 'graveyard');
    expect(state.cards[mimicId].zone).toBe('exile');
    expect(state.zones.exile).toContain(mimicId);
  });

  // ============================================================================
  // 7. Hunter's Talent (pod=2997) & Leader's Talent (pod=6172) Class Level-Up + L3 Triggers
  // ============================================================================

  it("Hunter's Talent: bot levels up sequentially L1 -> L2 -> L3, and Level 3 end-step draws when controlling a 4+ power creature (including via +1/+1 counters)", () => {
    let state = makeSandbox([
      {
        id: 'p1',
        name: 'HunterBot',
        isBot: true,
        botDifficulty: 'standard',
        placements: [
          { card: HUNTERS_TALENT, zone: 'battlefield' },
          { card: CARDS.grizzlyBears, zone: 'battlefield', counters: { '+1/+1': 2 } }, // 2/2 + 2 counters = 4/4!
          { card: CARDS.forest, zone: 'battlefield', count: 6 },
        ],
      },
      { id: 'p2', name: 'Opp' },
    ]);
    const htId = state.zones.battlefield.find((id) => state.cards[id].card.name === "Hunter's Talent")!;

    // Level 1: end step MUST NOT fire Level 3 draw trigger
    let sL1 = advanceToStep(structuredClone(state), 'end_step', 1);
    expect(sL1.stack.some((s) => s.sourceInstanceId === htId)).toBe(false);

    // Bot levels up Hunter's Talent to Level 2 ({1}{G})
    const actL2 = computeBotAction(state, 'p1');
    expect(actL2?.type).toBe('ACTIVATE_ABILITY');
    state = mustApply(state, actL2!);
    state = resolveAllStack(state);
    expect(getInternalTagValue(state.cards[htId], 'class_level')).toBe('2');

    // Bot levels up Hunter's Talent to Level 3 ({3}{G})
    const actL3 = computeBotAction(state, 'p1');
    expect(actL3?.type).toBe('ACTIVATE_ABILITY');
    state = mustApply(state, actL3!);
    state = resolveAllStack(state);
    expect(getInternalTagValue(state.cards[htId], 'class_level')).toBe('3');

    // Advance to p1's end step -> Level 3 trigger fires and draws 1 card (Ferocious met via +1/+1 counters!)
    const handBefore = state.zones.hands.p1.length;
    state = advanceToStep(state, 'end_step', 1);
    expect(state.stack.some((s) => s.sourceInstanceId === htId)).toBe(true);
    state = resolveAllStack(state);
    expect(state.zones.hands.p1.length).toBe(handBefore + 1);
  });

  it("Leader's Talent: bot levels up sequentially L1 -> L2 -> L3, and Level 3 puts +1/+1 counter on each own creature when casting a spell", () => {
    let state = makeSandbox([
      {
        id: 'p1',
        name: 'LeaderBot',
        isBot: true,
        botDifficulty: 'standard',
        placements: [
          { card: LEADERS_TALENT, zone: 'battlefield' },
          { card: CARDS.grizzlyBears, zone: 'battlefield', count: 2 },
          { card: CARDS.plains, zone: 'battlefield', count: 8 },
        ],
      },
      { id: 'p2', name: 'Opp' },
    ]);
    const ltId = state.zones.battlefield.find((id) => state.cards[id].card.name === "Leader's Talent")!;

    // Bot levels up Leader's Talent to Level 2 ({2}{W}) and Level 3 ({3}{W})
    const actL2 = computeBotAction(state, 'p1');
    expect(actL2?.type).toBe('ACTIVATE_ABILITY');
    state = mustApply(state, actL2!);
    state = resolveAllStack(state);
    expect(getInternalTagValue(state.cards[ltId], 'class_level')).toBe('2');

    const actL3 = computeBotAction(state, 'p1');
    expect(actL3?.type).toBe('ACTIVATE_ABILITY');
    state = mustApply(state, actL3!);
    state = resolveAllStack(state);
    expect(getInternalTagValue(state.cards[ltId], 'class_level')).toBe('3');

    // Now cast a spell -> Level 3 trigger fires and puts a +1/+1 counter on EACH own creature!
    const spellId = state.zones.libraries.p1.find((id) => state.cards[id].card.name === 'Grizzly Bears')!;
    moveCardToZone(state, spellId, 'hand');
    state.players[0].manaPool.G = 2;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: spellId });
    expect(state.stack.some((s) => s.sourceInstanceId === ltId)).toBe(true);
    state = resolveAllStack(state);

    const bearsOnBf = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c) => c.controllerId === 'p1' && c.card.name === 'Grizzly Bears' && c.instanceId !== spellId);
    expect(bearsOnBf.length).toBe(2);
    for (const b of bearsOnBf) {
      expect(b.counters['+1/+1']).toBe(1);
    }
  });

  // ============================================================================
  // 8. Vanguard of the Restless (pod=512) & Graveyard Landfall Self-Return (CR 113.6m)
  // ============================================================================

  it('Vanguard of the Restless & Hormagaunt Horde: CR 113.6m graveyard triggers fire ONLY from graveyard (never battlefield) and return when paid', () => {
    // Part A: Vanguard of the Restless in GRAVEYARD triggers when a Spirit enters under owner's control -> pays {2}{W} -> returns to battlefield!
    let state = makeSandbox([
      {
        id: 'p1',
        name: 'SpiritPlayer',
        placements: [
          { card: VANGUARD_OF_THE_RESTLESS, zone: 'graveyard' },
          { card: SPIRIT_TOKEN_CREA, zone: 'hand' },
          { card: CARDS.grizzlyBears, zone: 'hand' },
          { card: CARDS.island, zone: 'battlefield', count: 2 },
          { card: CARDS.plains, zone: 'battlefield', count: 4 },
          { card: CARDS.forest, zone: 'battlefield', count: 2 },
        ],
      },
      { id: 'p2', name: 'Opp' },
    ]);
    const vanguardId = state.zones.graveyards.p1.find(
      (id) => state.cards[id].card.name === 'Vanguard of the Restless'
    )!;

    // Non-Spirit entering MUST NOT trigger Vanguard from graveyard
    const bearId = state.zones.hands.p1.find((id) => state.cards[id].card.name === 'Grizzly Bears')!;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bearId });
    state = passAllPriority(state);
    expect(state.stack.some((s) => s.sourceInstanceId === vanguardId)).toBe(false);
    expect(state.cards[vanguardId].zone).toBe('graveyard');

    // Spirit entering MUST trigger Vanguard from graveyard and return it to battlefield!
    const spiritId = state.zones.hands.p1.find((id) => state.cards[id].card.name === 'Rattlechains')!;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: spiritId });
    state = passAllPriority(state); // Rattlechains resolves & enters battlefield -> Vanguard triggers from GY!
    expect(state.stack.some((s) => s.sourceInstanceId === vanguardId)).toBe(true);
    state = resolveAllStack(state);
    expect(state.cards[vanguardId].zone).toBe('battlefield');

    // Once Vanguard is ON THE BATTLEFIELD, another Spirit entering MUST NOT fire its graveyard-only trigger!
    const secondSpirit = createTokenCardInstance({
      instanceId: 'tok_spirit_2',
      controllerId: 'p1',
      name: 'Spirit',
      power: 1,
      toughness: 1,
      colors: ['W'],
      typeLine: 'Token Creature — Spirit',
      turnNumber: state.turnNumber,
    });
    state.cards[secondSpirit.instanceId] = secondSpirit;
    state.zones.battlefield.push(secondSpirit.instanceId);
    expect(state.stack.some((s) => s.sourceInstanceId === vanguardId)).toBe(false);

    // Part B: Hormagaunt Horde in GRAVEYARD triggers on own landfall -> pays {2}{G} -> returns to hand!
    let sLand = makeSandbox([
      {
        id: 'p1',
        name: 'TyranidPlayer',
        placements: [
          { card: HORMAGAUNT_HORDE, zone: 'graveyard' },
          { card: CARDS.forest, zone: 'hand' },
          { card: CARDS.forest, zone: 'battlefield', count: 3 },
        ],
      },
      { id: 'p2', name: 'Opp' },
    ]);
    const hordeId = sLand.zones.graveyards.p1.find((id) => sLand.cards[id].card.name === 'Hormagaunt Horde')!;
    const forestHandId = sLand.zones.hands.p1.find((id) => sLand.cards[id].card.name === 'Forest')!;
    sLand = mustApply(sLand, { type: 'PLAY_LAND', playerId: 'p1', instanceId: forestHandId });
    expect(sLand.stack.some((s) => s.sourceInstanceId === hordeId)).toBe(true);
    sLand = resolveAllStack(sLand);
    expect(sLand.cards[hordeId].zone).toBe('hand');
  });

  // ============================================================================
  // 9. Black Vise (pod=1051) — Chosen Opponent Selection & Exclusive Upkeep Trigger
  // ============================================================================

  it('Black Vise: chooses opponent with largest hand on ETB and triggers/damages ONLY on that chosen opponent upkeep (never controller or other opponents)', () => {
    let state = makeSandbox([
      {
        id: 'p1',
        name: 'ViseOwner',
        placements: [
          { card: BLACK_VISE, zone: 'hand' },
          { card: CARDS.island, zone: 'battlefield', count: 2 },
        ],
      },
      {
        id: 'p2',
        name: 'SmallHandOpp',
        placements: [{ card: CARDS.plains, zone: 'hand', count: 2 }],
      },
      {
        id: 'p3',
        name: 'BigHandOpp',
        placements: [{ card: CARDS.plains, zone: 'hand', count: 6 }],
      },
    ]);

    const viseId = state.zones.hands.p1.find((id) => state.cards[id].card.name === 'Black Vise')!;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: viseId });
    state = resolveAllStack(state);
    expect(state.cards[viseId].zone).toBe('battlefield');
    expect(getInternalTagValue(state.cards[viseId], 'chosen_player')).toBe('p3');

    // Give p2 6 cards too AFTER choice to verify Black Vise still ignores unchosen p2!
    for (let i = 0; i < 4; i++) {
      const cid = state.zones.libraries.p2[0];
      if (cid) moveCardToZone(state, cid, 'hand');
    }

    // Advance to p2's upkeep (Turn 2, unchosen opponent) -> MUST NOT trigger!
    state = advanceToStep(state, 'upkeep', 2);
    expect(state.players[state.activePlayerIndex].id).toBe('p2');
    expect(state.stack.some((s) => s.sourceInstanceId === viseId)).toBe(false);
    expect(state.players.find((p) => p.id === 'p2')!.life).toBe(40);

    // Advance to p3's upkeep (Turn 3, chosen opponent with 6 cards in hand) -> MUST trigger & deal 6 - 4 = 2 damage!
    state = advanceToStep(state, 'upkeep', 3);
    expect(state.players[state.activePlayerIndex].id).toBe('p3');
    expect(state.stack.some((s) => s.sourceInstanceId === viseId)).toBe(true);
    state = resolveAllStack(state);
    expect(state.players.find((p) => p.id === 'p3')!.life).toBe(38);

    // Advance to p1's upkeep (Turn 4, controller) -> MUST NOT trigger!
    state = advanceToStep(state, 'upkeep', 4);
    expect(state.players[state.activePlayerIndex].id).toBe('p1');
    expect(state.stack.some((s) => s.sourceInstanceId === viseId)).toBe(false);
  });
});
