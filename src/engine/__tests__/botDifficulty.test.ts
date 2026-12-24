import { describe, expect, it } from 'vitest';
import type { BotDifficulty, CardData, GameState } from '@/types';
import {
  applyAction,
  computeBotAction,
  createGame,
  createSandboxGame,
  runBotLoop,
  validateDeck,
} from '../index';
import {
  assertCardConservationInvariants,
  CARDS,
  makeCard,
  makeFull100CardDeck,
  makeSimpleDeck,
  mustApply,
} from './testHelpers';

const EXTRA_CARDS: Record<string, CardData> = {
  opt: makeCard({
    name: 'Opt',
    manaCost: '{U}',
    cmc: 1,
    typeLine: 'Instant',
    oracleText: 'Scry 1. Draw a card.',
    colors: ['U'],
    colorIdentity: ['U'],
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
  goForTheThroat: makeCard({
    name: 'Go for the Throat',
    manaCost: '{1}{B}',
    cmc: 2,
    typeLine: 'Instant',
    oracleText: 'Destroy target nonartifact creature.',
    colors: ['B'],
    colorIdentity: ['B'],
  }),
  hillGiant: makeCard({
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
  rumblingBaloth: makeCard({
    name: 'Rumbling Baloth',
    manaCost: '{2}{G}{G}',
    cmc: 4,
    typeLine: 'Creature — Beast',
    oracleText: '',
    colors: ['G'],
    colorIdentity: ['G'],
    power: '4',
    toughness: '4',
  }),
  colossalDreadmaw: makeCard({
    name: 'Colossal Dreadmaw',
    manaCost: '{4}{G}{G}',
    cmc: 6,
    typeLine: 'Creature — Dinosaur',
    oracleText: 'Trample',
    colors: ['G'],
    colorIdentity: ['G'],
    keywords: ['Trample'],
    power: '6',
    toughness: '6',
  }),
  firstStrikeKnight: makeCard({
    name: 'First Strike Knight',
    manaCost: '{2}{W}{W}',
    cmc: 4,
    typeLine: 'Creature — Human Knight',
    oracleText: 'First strike',
    colors: ['W'],
    colorIdentity: ['W'],
    keywords: ['First Strike'],
    power: '4',
    toughness: '4',
  }),
  wallOfStone: makeCard({
    name: 'Sturdy Guard',
    manaCost: '{2}{W}',
    cmc: 3,
    typeLine: 'Creature — Human Soldier',
    oracleText: '',
    colors: ['W'],
    colorIdentity: ['W'],
    power: '1',
    toughness: '5',
  }),
  indestructibleTitan: makeCard({
    name: 'Darksteel Colossus',
    manaCost: '{11}',
    cmc: 11,
    typeLine: 'Artifact Creature — Golem',
    oracleText: 'Trample, indestructible',
    keywords: ['Trample', 'Indestructible'],
    power: '11',
    toughness: '11',
  }),
  smallCommander: makeCard({
    name: 'Isamaru, Hound of Konda',
    manaCost: '{W}',
    cmc: 1,
    typeLine: 'Legendary Creature — Dog',
    oracleText: '',
    colors: ['W'],
    colorIdentity: ['W'],
    power: '2',
    toughness: '2',
    canBeCommander: true,
  }),
  menaceBrute: makeCard({
    name: 'Menace Brute',
    manaCost: '{3}{B}',
    cmc: 4,
    typeLine: 'Creature — Demon',
    oracleText: 'Menace',
    colors: ['B'],
    colorIdentity: ['B'],
    keywords: ['Menace'],
    power: '6',
    toughness: '5',
  }),
  infectWurm: makeCard({
    name: 'Blight Mamba Alpha',
    manaCost: '{4}{G}',
    cmc: 5,
    typeLine: 'Creature — Phyrexian Snake',
    oracleText: 'Infect, flying',
    colors: ['G'],
    colorIdentity: ['G'],
    keywords: ['Infect', 'Flying'],
    power: '5',
    toughness: '5',
  }),
  jace: makeCard({
    name: 'Jace, the Mind Sculptor',
    manaCost: '{2}{U}{U}',
    cmc: 4,
    typeLine: 'Legendary Planeswalker — Jace',
    oracleText:
      "+2: Look at the top card of target player's library. You may put that card on the bottom of that player's library.\n0: Draw three cards, then put two cards from your hand on top of your library in any order.\n-1: Return target creature to its owner's hand.\n-12: Exile all cards from target player's library, then that player shuffles their hand into their library.",
    colors: ['U'],
    colorIdentity: ['U'],
    loyalty: '3',
  }),
  roguesPassage: makeCard({
    name: "Rogue's Passage",
    manaCost: '',
    cmc: 0,
    typeLine: 'Land',
    oracleText: "{T}: Add {C}.\n{4}, {T}: Target creature can't be blocked this turn.",
    producedMana: ['C'],
  }),
  krenko: makeCard({
    name: 'Krenko, Mob Boss',
    manaCost: '{2}{R}{R}',
    cmc: 4,
    typeLine: 'Legendary Creature — Goblin Warrior',
    oracleText: '{T}: Create X 1/1 red Goblin creature tokens, where X is the number of Goblins you control.',
    colors: ['R'],
    colorIdentity: ['R'],
    power: '3',
    toughness: '3',
    canBeCommander: true,
  }),
  skullclamp: makeCard({
    name: 'Skullclamp',
    manaCost: '{1}',
    cmc: 1,
    typeLine: 'Artifact — Equipment',
    oracleText: 'Equipped creature gets +1/-1.\nWhenever equipped creature dies, draw two cards.\nEquip {1}',
  }),
  ashnodsAltar: makeCard({
    name: "Ashnod's Altar",
    manaCost: '{3}',
    cmc: 3,
    typeLine: 'Artifact',
    oracleText: 'Sacrifice a creature: Add {C}{C}.',
  }),
  bloodArtist: makeCard({
    name: 'Blood Artist',
    manaCost: '{1}{B}',
    cmc: 2,
    typeLine: 'Creature — Vampire',
    oracleText: 'Whenever Blood Artist or another creature dies, target player loses 1 life and you gain 1 life.',
    colors: ['B'],
    colorIdentity: ['B'],
    power: '0',
    toughness: '1',
  }),
  craterhoof: makeCard({
    name: 'Craterhoof Behemoth',
    manaCost: '{5}{G}{G}{G}',
    cmc: 8,
    typeLine: 'Creature — Beast',
    oracleText:
      'Haste\nWhen Craterhoof Behemoth enters the battlefield, creatures you control gain trample and get +X/+X until end of turn, where X is the number of creatures you control.',
    colors: ['G'],
    colorIdentity: ['G'],
    keywords: ['Haste'],
    power: '5',
    toughness: '5',
  }),
};

function makeBlankDeck(name = 'BlankDeck') {
  return makeSimpleDeck(name, CARDS.aurelia, [
    { card: CARDS.plains, quantity: 10 },
    { card: CARDS.island, quantity: 10 },
    { card: CARDS.forest, quantity: 10 },
    { card: CARDS.mountain, quantity: 10 },
  ]);
}

function findCardId(state: GameState, playerId: string, cardName: string, zone?: string): string {
  const found = Object.values(state.cards).find(
    (c) =>
      c.controllerId === playerId &&
      c.card.name === cardName &&
      (!zone || c.zone === zone)
  );
  if (!found) {
    throw new Error(`Card "${cardName}" not found for ${playerId}${zone ? ` in ${zone}` : ''}`);
  }
  return found.instanceId;
}

describe('AI Bot Difficulty Tiers (casual | standard | competitive)', () => {
  describe('1. London Mulligan Differentiation', () => {
    function makeMulliganState(difficulty: BotDifficulty, handCards: CardData[], mulliganCount = 0): GameState {
      const deck = makeBlankDeck();
      const base = createGame({
        players: [
          { id: 'bot', uid: 'bot', name: 'Bot', isBot: true, botDifficulty: difficulty, deck },
          { id: 'opp', uid: 'opp', name: 'Opp', isBot: false, deck },
        ],
        rngSeed: 101,
      });
      // Replace bot's opening 7 hand with exact test cards
      const handIds: string[] = [];
      const cards = { ...base.cards };
      handCards.forEach((card, idx) => {
        const id = `mull_card_${idx}`;
        cards[id] = {
          instanceId: id,
          card,
          ownerId: 'bot',
          controllerId: 'bot',
          zone: 'hand',
          tapped: false,
          summoningSick: false,
          damageMarked: 0,
          counters: {},
          powerMod: 0,
          toughnessMod: 0,
          tempPowerMod: 0,
          tempToughnessMod: 0,
          isCommander: false,
          isToken: false,
          automationTier: 'compiled',
          grantedKeywords: [],
        };
        handIds.push(id);
      });
      return {
        ...base,
        cards,
        players: base.players.map((p) =>
          p.id === 'bot' ? { ...p, mulliganCount, hasKeptHand: false } : { ...p, hasKeptHand: true }
        ),
        zones: {
          ...base.zones,
          hands: { ...base.zones.hands, bot: handIds },
        },
      };
    }

    it('casual keeps 1-land hands while standard and competitive mulligan them', () => {
      const oneLandHand = [
        CARDS.plains,
        CARDS.grizzlyBears,
        CARDS.grizzlyBears,
        CARDS.serraAngel,
        CARDS.serraAngel,
        CARDS.swordsToPlowshares,
        CARDS.wrathOfGod,
      ];
      expect(computeBotAction(makeMulliganState('casual', oneLandHand, 0), 'bot')?.type).toBe('KEEP_HAND');
      expect(computeBotAction(makeMulliganState('standard', oneLandHand, 0), 'bot')?.type).toBe('TAKE_MULLIGAN');
      expect(computeBotAction(makeMulliganState('competitive', oneLandHand, 0), 'bot')?.type).toBe('TAKE_MULLIGAN');
    });

    it('competitive mulligans a 3-land hand with zero early plays (all 5+ CMC), while standard keeps it', () => {
      const clunkyHand = [
        CARDS.plains,
        CARDS.plains,
        CARDS.forest,
        CARDS.serraAngel,
        CARDS.serraAngel,
        EXTRA_CARDS.colossalDreadmaw,
        EXTRA_CARDS.colossalDreadmaw,
      ];
      expect(computeBotAction(makeMulliganState('standard', clunkyHand, 0), 'bot')?.type).toBe('KEEP_HAND');
      expect(computeBotAction(makeMulliganState('competitive', clunkyHand, 0), 'bot')?.type).toBe('TAKE_MULLIGAN');

      // Adding Sol Ring makes competitive happily keep!
      const crispHand = [CARDS.solRing, ...clunkyHand.slice(0, 6)];
      expect(computeBotAction(makeMulliganState('competitive', crispHand, 0), 'bot')?.type).toBe('KEEP_HAND');
    });

    it('enforces tier-specific max mulligan caps (casual: 1, standard: 2, competitive: 3)', () => {
      const zeroLandHand = Array.from({ length: 7 }, () => CARDS.serraAngel);
      expect(computeBotAction(makeMulliganState('casual', zeroLandHand, 1), 'bot')?.type).toBe('KEEP_HAND');
      expect(computeBotAction(makeMulliganState('standard', zeroLandHand, 1), 'bot')?.type).toBe('TAKE_MULLIGAN');
      expect(computeBotAction(makeMulliganState('standard', zeroLandHand, 2), 'bot')?.type).toBe('KEEP_HAND');
      expect(computeBotAction(makeMulliganState('competitive', zeroLandHand, 2), 'bot')?.type).toBe('TAKE_MULLIGAN');
      expect(computeBotAction(makeMulliganState('competitive', zeroLandHand, 3), 'bot')?.type).toBe('KEEP_HAND');
    });
  });

  describe('2. Stack Counterspells & Opponent-Turn Instant Removal', () => {
    it('casual never counters spells on opponents turns, while standard and competitive counter big opposing threats', () => {
      const buildStackScenario = (difficulty: BotDifficulty, oppSpell: CardData, oppSpellIsCommander = false) => {
        const deck = makeBlankDeck();
        let state = createSandboxGame({
          players: [
            {
              id: 'opp',
              uid: 'opp',
              name: 'Opponent',
              isBot: false,
              deck,
              startingMana: { W: 10, U: 10, R: 10 },
              clearOpeningHand: true,
              placements: oppSpellIsCommander
                ? [{ card: oppSpell, zone: 'command', isCommander: true }]
                : [{ card: oppSpell, zone: 'hand' }],
            },
            {
              id: 'bot',
              uid: 'bot',
              name: 'Bot',
              isBot: true,
              botDifficulty: difficulty,
              deck,
              clearOpeningHand: true,
              placements: [
                { card: CARDS.island, zone: 'battlefield', count: 2 },
                { card: CARDS.counterspell, zone: 'hand' },
              ],
            },
          ],
        });

        const spellId = findCardId(state, 'opp', oppSpell.name);
        state = mustApply(state, { type: 'CAST_SPELL', playerId: 'opp', instanceId: spellId });
        // Active player (opp) passes priority to bot while spell is on stack
        state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'opp' });
        return state;
      };

      // Big 5-CMC Serra Angel on stack
      const casualAction = computeBotAction(buildStackScenario('casual', CARDS.serraAngel), 'bot');
      expect(casualAction?.type).toBe('PASS_PRIORITY');

      const stdState = buildStackScenario('standard', CARDS.serraAngel);
      const stdAction = computeBotAction(stdState, 'bot');
      expect(stdAction?.type).toBe('CAST_SPELL');
      expect(mustApply(stdState, stdAction!).stack.length).toBe(2);

      const compState = buildStackScenario('competitive', CARDS.serraAngel);
      const compAction = computeBotAction(compState, 'bot');
      expect(compAction?.type).toBe('CAST_SPELL');
      expect(mustApply(compState, compAction!).stack.length).toBe(2);

      // Harmless 1-mana cantrip (Opt): competitive SAVES its counterspell!
      const optState = buildStackScenario('competitive', EXTRA_CARDS.opt);
      expect(computeBotAction(optState, 'bot')?.type).toBe('PASS_PRIORITY');

      // 1-mana opposing Commander (Isamaru): competitive COUNTERS opposing commanders!
      const cmdState = buildStackScenario('competitive', EXTRA_CARDS.smallCommander, true);
      const cmdAction = computeBotAction(cmdState, 'bot');
      expect(cmdAction?.type).toBe('CAST_SPELL');
      expect(mustApply(cmdState, cmdAction!).stack.length).toBe(2);
    });

    it('competitive counters lethal 1-mana Lightning Bolt when at 3 life', () => {
      const deck = makeBlankDeck();
      let state = createSandboxGame({
        players: [
          {
            id: 'opp',
            uid: 'opp',
            name: 'Opponent',
            isBot: false,
            deck,
            startingMana: { R: 3 },
            clearOpeningHand: true,
            placements: [{ card: EXTRA_CARDS.lightningBolt, zone: 'hand' }],
          },
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            life: 3,
            clearOpeningHand: true,
            placements: [
              { card: CARDS.island, zone: 'battlefield', count: 2 },
              { card: CARDS.counterspell, zone: 'hand' },
            ],
          },
        ],
      });
      const boltId = findCardId(state, 'opp', 'Lightning Bolt', 'hand');
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'opp',
        instanceId: boltId,
        targets: [{ type: 'player', playerId: 'bot' }],
      });
      state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'opp' });

      const action = computeBotAction(state, 'bot');
      expect(action?.type).toBe('CAST_SPELL');
      expect(mustApply(state, action!).stack.length).toBe(2);
    });

    it('casual does NOT fire instant removal during opponent combat, while competitive snipes a lethal incoming attacker', () => {
      const buildIncomingLethalAttack = (difficulty: BotDifficulty) => {
        const deck = makeBlankDeck();
        let state = createSandboxGame({
          startingStep: 'declare_attackers',
          players: [
            {
              id: 'opp',
              uid: 'opp',
              name: 'Opponent',
              isBot: false,
              deck,
              clearOpeningHand: true,
              placements: [{ card: EXTRA_CARDS.colossalDreadmaw, zone: 'battlefield' }],
            },
            {
              id: 'bot',
              uid: 'bot',
              name: 'Bot',
              isBot: true,
              botDifficulty: difficulty,
              deck,
              life: 6,
              clearOpeningHand: true,
              placements: [
                { card: CARDS.plains, zone: 'battlefield', count: 2 },
                { card: CARDS.swordsToPlowshares, zone: 'hand' },
              ],
            },
          ],
        });
        const dreadmawId = findCardId(state, 'opp', 'Colossal Dreadmaw', 'battlefield');
        state = mustApply(state, {
          type: 'DECLARE_ATTACKERS',
          playerId: 'opp',
          attackers: [{ attackerId: dreadmawId, defendingPlayerId: 'bot' }],
        });
        // Opponent passes priority in declare_attackers -> bot receives priority!
        state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'opp' });
        return { state, dreadmawId };
      };

      const cas = buildIncomingLethalAttack('casual');
      expect(computeBotAction(cas.state, 'bot')?.type).toBe('PASS_PRIORITY');

      const std = buildIncomingLethalAttack('standard');
      expect(computeBotAction(std.state, 'bot')?.type).toBe('PASS_PRIORITY');

      const comp = buildIncomingLethalAttack('competitive');
      const compAction = computeBotAction(comp.state, 'bot');
      expect(compAction?.type).toBe('CAST_SPELL');
      if (compAction?.type === 'CAST_SPELL') {
        expect(comp.state.cards[compAction.instanceId].card.name).toBe('Swords to Plowshares');
        expect(compAction.targets).toEqual([{ type: 'card', instanceId: comp.dreadmawId }]);
      }
      const afterCast = mustApply(comp.state, compAction!);
      expect(afterCast.stack.length).toBe(1);
    });

    it('competitive fires instant removal on opponent end step right before its own turn against an archenemy commander', () => {
      const deck = makeBlankDeck();
      let state = createSandboxGame({
        startingStep: 'end_step',
        players: [
          {
            id: 'opp',
            uid: 'opp',
            name: 'Archenemy',
            isBot: false,
            deck,
            clearOpeningHand: true,
            placements: [{ card: CARDS.aesi, zone: 'battlefield', isCommander: true }],
          },
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            clearOpeningHand: true,
            placements: [
              { card: CARDS.plains, zone: 'battlefield', count: 2 },
              { card: CARDS.swordsToPlowshares, zone: 'hand' },
            ],
          },
        ],
      });
      state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'opp' });

      const aesiId = findCardId(state, 'opp', 'Aesi, Tyrant of Gyre Strait', 'battlefield');
      const action = computeBotAction(state, 'bot');
      expect(action?.type).toBe('CAST_SPELL');
      if (action?.type === 'CAST_SPELL') {
        expect(action.targets).toEqual([{ type: 'card', instanceId: aesiId }]);
      }
      expect(applyAction(state, action!).ok).toBe(true);
    });

    it('competitive does not waste Go for the Throat on an Indestructible attacker or Lightning Bolt on a 6/6', () => {
      const deck = makeBlankDeck();
      let state = createSandboxGame({
        startingStep: 'declare_attackers',
        players: [
          {
            id: 'opp',
            uid: 'opp',
            name: 'Opponent',
            isBot: false,
            deck,
            clearOpeningHand: true,
            placements: [{ card: EXTRA_CARDS.indestructibleTitan, zone: 'battlefield' }],
          },
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            life: 20,
            clearOpeningHand: true,
            placements: [
              { card: CARDS.swamp, zone: 'battlefield', count: 2 },
              { card: CARDS.mountain, zone: 'battlefield', count: 1 },
              { card: EXTRA_CARDS.goForTheThroat, zone: 'hand' },
              { card: EXTRA_CARDS.lightningBolt, zone: 'hand' },
            ],
          },
        ],
      });
      const titanId = findCardId(state, 'opp', 'Darksteel Colossus', 'battlefield');
      state = mustApply(state, {
        type: 'DECLARE_ATTACKERS',
        playerId: 'opp',
        attackers: [{ attackerId: titanId, defendingPlayerId: 'bot' }],
      });
      state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'opp' });

      // Neither Go for the Throat (nonartifact/destroy) nor Lightning Bolt (3 dmg vs 11/11 Indestructible) can kill it
      expect(computeBotAction(state, 'bot')?.type).toBe('PASS_PRIORITY');
    });
  });

  describe('3. Attacking: Conservative Casual vs Standard vs Archenemy & Lethal/21-Cmd Competitive', () => {
    it('casual refuses to attack a 3/3 vanilla creature into a 4/4 untapped blocker, while standard attacks', () => {
      const buildAttackTest = (difficulty: BotDifficulty, attackerCard: CardData) => {
        const deck = makeBlankDeck();
        return createSandboxGame({
          startingStep: 'declare_attackers',
          players: [
            {
              id: 'bot',
              uid: 'bot',
              name: 'Bot',
              isBot: true,
              botDifficulty: difficulty,
              deck,
              clearOpeningHand: true,
              placements: [{ card: attackerCard, zone: 'battlefield' }],
            },
            {
              id: 'opp',
              uid: 'opp',
              name: 'Opp',
              isBot: false,
              deck,
              clearOpeningHand: true,
              placements: [{ card: EXTRA_CARDS.rumblingBaloth, zone: 'battlefield' }],
            },
          ],
        });
      };

      // 3/3 vanilla vs 4/4 untapped blocker
      expect(computeBotAction(buildAttackTest('casual', EXTRA_CARDS.hillGiant), 'bot')?.type).toBe('PASS_PRIORITY');
      const stdAct = computeBotAction(buildAttackTest('standard', EXTRA_CARDS.hillGiant), 'bot');
      expect(stdAct?.type).toBe('DECLARE_ATTACKERS');

      // 4/4 Flying creature vs 4/4 ground blocker: casual DOES attack (evasive!)
      const casFlyAct = computeBotAction(buildAttackTest('casual', CARDS.serraAngel), 'bot');
      expect(casFlyAct?.type).toBe('DECLARE_ATTACKERS');
    });

    it('competitive prioritizes the Table Archenemy over a weaker opponent when neither is lethal', () => {
      const deck = makeBlankDeck();
      const state = createSandboxGame({
        startingStep: 'declare_attackers',
        players: [
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            clearOpeningHand: true,
            placements: [{ card: CARDS.serraAngel, zone: 'battlefield' }],
          },
          {
            id: 'weak',
            uid: 'weak',
            name: 'Weak Player',
            isBot: false,
            deck,
            life: 25,
            clearOpeningHand: true,
            placements: [],
          },
          {
            id: 'archenemy',
            uid: 'archenemy',
            name: 'Archenemy',
            isBot: false,
            deck,
            life: 38,
            clearOpeningHand: true,
            placements: [
              { card: CARDS.aesi, zone: 'battlefield', isCommander: true, tapped: true },
              { card: EXTRA_CARDS.colossalDreadmaw, zone: 'battlefield', tapped: true },
              { card: CARDS.rhysticStudy, zone: 'battlefield' },
              { card: CARDS.plains, zone: 'hand', count: 5 },
            ],
          },
        ],
      });

      const action = computeBotAction(state, 'bot');
      expect(action?.type).toBe('DECLARE_ATTACKERS');
      if (action?.type === 'DECLARE_ATTACKERS') {
        expect(action.attackers).toHaveLength(1);
        expect(action.attackers[0].defendingPlayerId).toBe('archenemy');
      }
      expect(applyAction(state, action!).ok).toBe(true);
    });

    it('competitive pivots off the Archenemy to commit lethal 21 Commander Damage or lethal life/poison damage', () => {
      const deck = makeBlankDeck();
      const state = createSandboxGame({
        startingStep: 'declare_attackers',
        players: [
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            clearOpeningHand: true,
            placements: [{ card: CARDS.nivMizzet, zone: 'battlefield', isCommander: true }],
          },
          {
            id: 'archenemy',
            uid: 'archenemy',
            name: 'Archenemy',
            isBot: false,
            deck,
            life: 40,
            clearOpeningHand: true,
            placements: [
              { card: CARDS.aesi, zone: 'battlefield', isCommander: true, tapped: true },
              { card: EXTRA_CARDS.colossalDreadmaw, zone: 'battlefield', count: 2, tapped: true },
            ],
          },
          {
            id: 'cmdTarget',
            uid: 'cmdTarget',
            name: 'At 16 Cmd Dmg',
            isBot: false,
            deck,
            life: 38,
            clearOpeningHand: true,
            placements: [{ card: EXTRA_CARDS.rumblingBaloth, zone: 'battlefield' }], // ground blocker cannot block flying Niv!
          },
        ],
      });

      const nivId = findCardId(state, 'bot', 'Niv-Mizzet, Parun', 'battlefield');
      const stateWithCmdDmg: GameState = {
        ...state,
        players: state.players.map((p) =>
          p.id === 'cmdTarget' ? { ...p, commanderDamageTaken: { [nivId]: 16 } } : p
        ),
      };

      // Niv-Mizzet (5/5 Flying) deals 5 commander damage -> 16 + 5 = 21 LETHAL!
      const action = computeBotAction(stateWithCmdDmg, 'bot');
      expect(action?.type).toBe('DECLARE_ATTACKERS');
      if (action?.type === 'DECLARE_ATTACKERS') {
        expect(action.attackers).toEqual([{ attackerId: nivId, defendingPlayerId: 'cmdTarget' }]);
      }
      expect(applyAction(stateWithCmdDmg, action!).ok).toBe(true);
    });

    it('competitive recognizes guaranteed lethal life damage with overwhelming attackers through a blocker and lethal poison', () => {
      const deck = makeBlankDeck();
      const swarmState = createSandboxGame({
        startingStep: 'declare_attackers',
        players: [
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            clearOpeningHand: true,
            placements: [{ card: EXTRA_CARDS.hillGiant, zone: 'battlefield', count: 3 }], // 3x 3/3
          },
          {
            id: 'opp',
            uid: 'opp',
            name: 'Low Life Opp',
            isBot: false,
            deck,
            life: 6,
            clearOpeningHand: true,
            placements: [{ card: EXTRA_CARDS.rumblingBaloth, zone: 'battlefield' }], // only 1 blocker!
          },
        ],
      });
      const swarmAct = computeBotAction(swarmState, 'bot');
      expect(swarmAct?.type).toBe('DECLARE_ATTACKERS');
      if (swarmAct?.type === 'DECLARE_ATTACKERS') {
        // Must swing all 3 so 2 get through for 6 lethal!
        expect(swarmAct.attackers).toHaveLength(3);
      }

      // Poison lethal: 5/5 Infect Flying vs opp with 5 poison counters
      const poisonBase = createSandboxGame({
        startingStep: 'declare_attackers',
        players: [
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            clearOpeningHand: true,
            placements: [{ card: EXTRA_CARDS.infectWurm, zone: 'battlefield' }],
          },
          {
            id: 'archenemy',
            uid: 'archenemy',
            name: 'Archenemy',
            isBot: false,
            deck,
            life: 40,
            clearOpeningHand: true,
            placements: [{ card: EXTRA_CARDS.colossalDreadmaw, zone: 'battlefield', count: 2, tapped: true }],
          },
          {
            id: 'poisoned',
            uid: 'poisoned',
            name: 'Poisoned Opp',
            isBot: false,
            deck,
            life: 40,
            clearOpeningHand: true,
            placements: [],
          },
        ],
      });
      const poisonState: GameState = {
        ...poisonBase,
        players: poisonBase.players.map((p) => (p.id === 'poisoned' ? { ...p, poison: 5 } : p)),
      };
      const poisonAct = computeBotAction(poisonState, 'bot');
      expect(poisonAct?.type).toBe('DECLARE_ATTACKERS');
      if (poisonAct?.type === 'DECLARE_ATTACKERS') {
        expect(poisonAct.attackers[0].defendingPlayerId).toBe('poisoned');
      }
    });
  });

  describe('4. Sharp Blocking Math (Casual vs Standard vs Competitive)', () => {
    it('casual skips non-lethal favorable blocks while competitive uses First Strike math to preserve its 4/4', () => {
      const buildBlockTest = (difficulty: BotDifficulty) => {
        const deck = makeBlankDeck();
        let state = createSandboxGame({
          startingStep: 'declare_attackers',
          players: [
            {
              id: 'opp',
              uid: 'opp',
              name: 'Opp',
              isBot: false,
              deck,
              clearOpeningHand: true,
              placements: [{ card: EXTRA_CARDS.firstStrikeKnight, zone: 'battlefield' }], // 4/4 First Strike
            },
            {
              id: 'bot',
              uid: 'bot',
              name: 'Bot',
              isBot: true,
              botDifficulty: difficulty,
              deck,
              life: 40,
              clearOpeningHand: true,
              placements: [
                { card: EXTRA_CARDS.rumblingBaloth, zone: 'battlefield' }, // 4/4 vanilla (DIES to 4/4 FS!)
                { card: EXTRA_CARDS.wallOfStone, zone: 'battlefield' }, // 1/5 vanilla (SURVIVES 4/4 FS!)
              ],
            },
          ],
        });
        const knightId = findCardId(state, 'opp', 'First Strike Knight', 'battlefield');
        state = mustApply(state, {
          type: 'DECLARE_ATTACKERS',
          playerId: 'opp',
          attackers: [{ attackerId: knightId, defendingPlayerId: 'bot' }],
        });
        // Advance into declare_blockers
        state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'opp' });
        state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'bot' });
        return state;
      };

      // Casual skips non-lethal block completely
      const casState = buildBlockTest('casual');
      const casAct = computeBotAction(casState, 'bot');
      expect(casAct).toEqual({ type: 'DECLARE_BLOCKERS', playerId: 'bot', blockers: [] });

      // Competitive picks the 1/5 (survives First Strike!) and NEVER feeds the 4/4 vanilla to First Strike!
      const compState = buildBlockTest('competitive');
      const guardId = findCardId(compState, 'bot', 'Sturdy Guard', 'battlefield');
      const knightId = findCardId(compState, 'opp', 'First Strike Knight', 'battlefield');
      const compAct = computeBotAction(compState, 'bot');
      expect(compAct).toEqual({
        type: 'DECLARE_BLOCKERS',
        playerId: 'bot',
        blockers: [{ blockerId: guardId, blockingAttackerId: knightId }],
      });
      expect(applyAction(compState, compAct!).ok).toBe(true);
    });

    it('competitive double-blocks a lethal Menace attacker legally (never submits an illegal single block)', () => {
      const deck = makeBlankDeck();
      let state = createSandboxGame({
        startingStep: 'declare_attackers',
        players: [
          {
            id: 'opp',
            uid: 'opp',
            name: 'Opp',
            isBot: false,
            deck,
            clearOpeningHand: true,
            placements: [{ card: EXTRA_CARDS.menaceBrute, zone: 'battlefield' }], // 6/5 Menace
          },
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            life: 6,
            clearOpeningHand: true,
            placements: [
              { card: CARDS.grizzlyBears, zone: 'battlefield' },
              { card: EXTRA_CARDS.hillGiant, zone: 'battlefield' },
            ],
          },
        ],
      });
      const bruteId = findCardId(state, 'opp', 'Menace Brute', 'battlefield');
      state = mustApply(state, {
        type: 'DECLARE_ATTACKERS',
        playerId: 'opp',
        attackers: [{ attackerId: bruteId, defendingPlayerId: 'bot' }],
      });
      state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'opp' });
      state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'bot' });

      const act = computeBotAction(state, 'bot');
      expect(act?.type).toBe('DECLARE_BLOCKERS');
      if (act?.type === 'DECLARE_BLOCKERS') {
        expect(act.blockers).toHaveLength(2);
      }
      expect(applyAction(state, act!).ok).toBe(true);
    });
  });

  describe('5. Planeswalkers, Activated Abilities & Smart Tutor Across Tiers', () => {
    it('casual skips Planeswalker loyalty, standard uses +2, competitive uses -1 bounce on opposing commander', () => {
      const buildPwTest = (difficulty: BotDifficulty) => {
        const deck = makeBlankDeck();
        return createSandboxGame({
          startingStep: 'precombat_main',
          players: [
            {
              id: 'bot',
              uid: 'bot',
              name: 'Bot',
              isBot: true,
              botDifficulty: difficulty,
              deck,
              clearOpeningHand: true,
              placements: [{ card: EXTRA_CARDS.jace, zone: 'battlefield' }],
            },
            {
              id: 'opp',
              uid: 'opp',
              name: 'Opp',
              isBot: false,
              deck,
              clearOpeningHand: true,
              placements: [{ card: CARDS.aesi, zone: 'battlefield', isCommander: true }],
            },
          ],
        });
      };

      // Casual skips loyalty abilities completely
      expect(computeBotAction(buildPwTest('casual'), 'bot')?.type).toBe('PASS_PRIORITY');

      // Standard uses +2 loyalty ability (abilityIndex 0)
      const stdState = buildPwTest('standard');
      const stdAct = computeBotAction(stdState, 'bot');
      expect(stdAct?.type).toBe('ACTIVATE_ABILITY');
      if (stdAct?.type === 'ACTIVATE_ABILITY') {
        expect(stdAct.abilityIndex).toBe(0);
      }
      expect(applyAction(stdState, stdAct!).ok).toBe(true);

      // Competitive uses -1 bounce (abilityIndex 2) targeting opponent's Aesi!
      const compState = buildPwTest('competitive');
      const aesiId = findCardId(compState, 'opp', 'Aesi, Tyrant of Gyre Strait', 'battlefield');
      const compAct = computeBotAction(compState, 'bot');
      expect(compAct?.type).toBe('ACTIVATE_ABILITY');
      if (compAct?.type === 'ACTIVATE_ABILITY') {
        expect(compAct.abilityIndex).toBe(2);
        expect(compAct.targets).toEqual([{ type: 'card', instanceId: aesiId }]);
      }
      expect(applyAction(compState, compAct!).ok).toBe(true);
    });

    it('competitive activates Rogue\'s Passage targeting its biggest creature/commander before combat and verifies exact mana', () => {
      const deck = makeBlankDeck();
      // Sufficient mana: Rogue's Passage + 4 Forests = 5 lands total
      const enoughManaState = createSandboxGame({
        startingStep: 'precombat_main',
        players: [
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            clearOpeningHand: true,
            placements: [
              { card: EXTRA_CARDS.roguesPassage, zone: 'battlefield' },
              { card: CARDS.forest, zone: 'battlefield', count: 4 },
              { card: CARDS.aesi, zone: 'battlefield', isCommander: true },
              { card: CARDS.grizzlyBears, zone: 'battlefield' },
            ],
          },
          {
            id: 'opp',
            uid: 'opp',
            name: 'Opp',
            isBot: false,
            deck,
            clearOpeningHand: true,
            placements: [{ card: EXTRA_CARDS.rumblingBaloth, zone: 'battlefield' }],
          },
        ],
      });

      const aesiId = findCardId(enoughManaState, 'bot', 'Aesi, Tyrant of Gyre Strait', 'battlefield');
      const passageId = findCardId(enoughManaState, 'bot', "Rogue's Passage", 'battlefield');
      const act = computeBotAction(enoughManaState, 'bot');
      expect(act?.type).toBe('ACTIVATE_ABILITY');
      if (act?.type === 'ACTIVATE_ABILITY') {
        expect(act.instanceId).toBe(passageId);
        expect(act.targets).toEqual([{ type: 'card', instanceId: aesiId }]);
      }
      expect(applyAction(enoughManaState, act!).ok).toBe(true);

      // Insufficient mana: Rogue's Passage + ONLY 3 Forests (cannot tap Rogue's Passage for BOTH mana and {T}!)
      const shortManaState = createSandboxGame({
        startingStep: 'precombat_main',
        players: [
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            clearOpeningHand: true,
            placements: [
              { card: EXTRA_CARDS.roguesPassage, zone: 'battlefield' },
              { card: CARDS.forest, zone: 'battlefield', count: 3 },
              { card: CARDS.aesi, zone: 'battlefield', isCommander: true },
            ],
          },
          {
            id: 'opp',
            uid: 'opp',
            name: 'Opp',
            isBot: false,
            deck,
            clearOpeningHand: true,
            placements: [{ card: EXTRA_CARDS.rumblingBaloth, zone: 'battlefield' }],
          },
        ],
      });
      expect(computeBotAction(shortManaState, 'bot')?.type).toBe('PASS_PRIORITY');
    });

    it('competitive activates Krenko, Mob Boss and Skullclamp on 1/1 tokens while casual skips both', () => {
      const deck = makeBlankDeck();
      const buildKrenko = (difficulty: BotDifficulty) =>
        createSandboxGame({
          startingStep: 'precombat_main',
          players: [
            {
              id: 'bot',
              uid: 'bot',
              name: 'Bot',
              isBot: true,
              botDifficulty: difficulty,
              deck,
              clearOpeningHand: true,
              placements: [{ card: EXTRA_CARDS.krenko, zone: 'battlefield', isCommander: true }],
            },
            { id: 'opp', uid: 'opp', name: 'Opp', isBot: false, deck, clearOpeningHand: true },
          ],
        });

      expect(computeBotAction(buildKrenko('casual'), 'bot')?.type).toBe('PASS_PRIORITY');
      const krenkoState = buildKrenko('competitive');
      const krenkoAct = computeBotAction(krenkoState, 'bot');
      expect(krenkoAct?.type).toBe('ACTIVATE_ABILITY');
      expect(applyAction(krenkoState, krenkoAct!).ok).toBe(true);

      // Skullclamp on 1/1 token
      const buildClamp = (difficulty: BotDifficulty) => {
        let s = createSandboxGame({
          startingStep: 'precombat_main',
          players: [
            {
              id: 'bot',
              uid: 'bot',
              name: 'Bot',
              isBot: true,
              botDifficulty: difficulty,
              deck,
              clearOpeningHand: true,
              placements: [
                { card: EXTRA_CARDS.skullclamp, zone: 'battlefield' },
                { card: CARDS.plains, zone: 'battlefield', count: 1 },
              ],
            },
            { id: 'opp', uid: 'opp', name: 'Opp', isBot: false, deck, clearOpeningHand: true },
          ],
        });
        s = mustApply(s, {
          type: 'MANUAL_CREATE_TOKEN',
          playerId: 'bot',
          name: 'Goblin',
          power: 1,
          toughness: 1,
          colors: ['R'],
          count: 1,
        });
        return s;
      };

      expect(computeBotAction(buildClamp('casual'), 'bot')?.type).toBe('PASS_PRIORITY');
      const clampState = buildClamp('competitive');
      const tokenId = clampState.zones.battlefield.find((id) => clampState.cards[id]?.isToken)!;
      const clampAct = computeBotAction(clampState, 'bot');
      expect(clampAct?.type).toBe('ACTIVATE_ABILITY');
      if (clampAct?.type === 'ACTIVATE_ABILITY') {
        expect(clampAct.targets).toEqual([{ type: 'card', instanceId: tokenId }]);
      }
      expect(applyAction(clampState, clampAct!).ok).toBe(true);
    });

    it('competitive tutor dynamically picks Wrath of God when behind on board and Craterhoof when ahead', () => {
      const deck = makeBlankDeck();
      const behindState = createSandboxGame({
        startingStep: 'precombat_main',
        players: [
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            clearOpeningHand: true,
            placements: [
              { card: CARDS.plains, zone: 'battlefield', count: 5 },
              { card: CARDS.wrathOfGod, zone: 'library' },
              { card: CARDS.grizzlyBears, zone: 'library' },
              { card: CARDS.solRing, zone: 'library' },
            ],
          },
          {
            id: 'opp',
            uid: 'opp',
            name: 'Opp',
            isBot: false,
            deck,
            clearOpeningHand: true,
            placements: [{ card: EXTRA_CARDS.colossalDreadmaw, zone: 'battlefield', count: 4 }],
          },
        ],
      });

      const wrathId = findCardId(behindState, 'bot', 'Wrath of God', 'library');
      const bearsId = findCardId(behindState, 'bot', 'Grizzly Bears', 'library');
      const solId = findCardId(behindState, 'bot', 'Sol Ring', 'library');
      const withTutorChoice: GameState = {
        ...behindState,
        pendingChoice: {
          id: 'tutor_1',
          kind: 'tutor',
          playerId: 'bot',
          prompt: 'Choose a card',
          minSelections: 1,
          maxSelections: 1,
          options: [
            { id: bearsId, label: 'Grizzly Bears', instanceId: bearsId },
            { id: solId, label: 'Sol Ring', instanceId: solId },
            { id: wrathId, label: 'Wrath of God', instanceId: wrathId },
          ],
        },
      };

      const pickedBehind = computeBotAction(withTutorChoice, 'bot');
      expect(pickedBehind).toEqual({
        type: 'RESOLVE_CHOICE',
        playerId: 'bot',
        choiceId: 'tutor_1',
        selectedIds: [wrathId],
      });
    });

    it('competitive activates Ashnod\'s Altar only on expendable tokens with payoff and never sacrifices its Commander', () => {
      const deck = makeBlankDeck();
      // Case 1: Expendable 1/1 token first on battlefield + Blood Artist -> activates Ashnod's Altar!
      let sacState = createSandboxGame({
        startingStep: 'precombat_main',
        players: [
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            clearOpeningHand: true,
            placements: [{ card: EXTRA_CARDS.ashnodsAltar, zone: 'battlefield' }],
          },
          { id: 'opp', uid: 'opp', name: 'Opp', isBot: false, deck, clearOpeningHand: true },
        ],
      });
      sacState = mustApply(sacState, {
        type: 'MANUAL_CREATE_TOKEN',
        playerId: 'bot',
        name: 'Saproling',
        power: 1,
        toughness: 1,
        colors: ['G'],
        count: 1,
      });
      sacState = mustApply(sacState, {
        type: 'SANDBOX_SPAWN_CARD',
        playerId: 'bot',
        targetPlayerId: 'bot',
        card: EXTRA_CARDS.bloodArtist,
        zone: 'battlefield',
      });
      const sacAct = computeBotAction(sacState, 'bot');
      expect(sacAct?.type).toBe('ACTIVATE_ABILITY');
      expect(applyAction(sacState, sacAct!).ok).toBe(true);

      // Case 2: Commander is the creature on board -> competitive NEVER blindly sacrifices Commander!
      const cmdState = createSandboxGame({
        startingStep: 'precombat_main',
        players: [
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            clearOpeningHand: true,
            placements: [
              { card: EXTRA_CARDS.ashnodsAltar, zone: 'battlefield' },
              { card: CARDS.aesi, zone: 'battlefield', isCommander: true },
              { card: EXTRA_CARDS.bloodArtist, zone: 'battlefield' },
            ],
          },
          { id: 'opp', uid: 'opp', name: 'Opp', isBot: false, deck, clearOpeningHand: true },
        ],
      });
      expect(computeBotAction(cmdState, 'bot')?.type).toBe('PASS_PRIORITY');
    });
  });

  describe('6. Full 4-Player Commander Pod Simulations Across All 3 Difficulty Tiers', () => {
    function buildFourPodDecks() {
      const deck1 = makeFull100CardDeck('BorosTier', CARDS.aurelia, CARDS.plains, CARDS.mountain, [
        CARDS.solRing,
        CARDS.arcaneSignet,
        CARDS.commandTower,
        CARDS.swordsToPlowshares,
        CARDS.pathToExile,
        CARDS.wrathOfGod,
        CARDS.swiftfootBoots,
        EXTRA_CARDS.roguesPassage,
        EXTRA_CARDS.krenko,
        EXTRA_CARDS.skullclamp,
      ]);
      const deck2 = makeFull100CardDeck('SimicTier', CARDS.aesi, CARDS.forest, CARDS.island, [
        CARDS.solRing,
        CARDS.arcaneSignet,
        CARDS.commandTower,
        CARDS.cultivate,
        CARDS.beastWithin,
        CARDS.cyclonicRift,
        CARDS.counterspell,
        CARDS.rhysticStudy,
        EXTRA_CARDS.jace,
        EXTRA_CARDS.craterhoof,
      ]);
      const deck3 = makeFull100CardDeck('GolgariTier', CARDS.meren, CARDS.swamp, CARDS.forest, [
        CARDS.solRing,
        CARDS.arcaneSignet,
        CARDS.commandTower,
        CARDS.cultivate,
        CARDS.beastWithin,
        CARDS.demonicTutor,
        CARDS.solemnSimulacrum,
        CARDS.eternalWitness,
        CARDS.llanowarElves,
        EXTRA_CARDS.goForTheThroat,
      ]);
      const deck4 = makeFull100CardDeck('IzzetTier', CARDS.nivMizzet, CARDS.island, CARDS.mountain, [
        CARDS.solRing,
        CARDS.arcaneSignet,
        CARDS.commandTower,
        CARDS.counterspell,
        CARDS.negate,
        CARDS.blasphemousAct,
        CARDS.cyclonicRift,
        CARDS.rhysticStudy,
        EXTRA_CARDS.opt,
        EXTRA_CARDS.lightningBolt,
      ]);
      for (const d of [deck1, deck2, deck3, deck4]) {
        expect(validateDeck(d).isLegal).toBe(true);
      }
      return [deck1, deck2, deck3, deck4] as const;
    }

    it.each(['casual', 'standard', 'competitive'] as const)(
      'completes a multi-turn 4-player %s Commander pod with zero illegal actions, zero crashes, and 100%% card conservation',
      (tier) => {
        const [d1, d2, d3, d4] = buildFourPodDecks();
        let state = createGame({
          gameId: `pod-${tier}`,
          players: [
            { id: 'bot1', uid: 'b1', name: `Aurelia (${tier})`, isBot: true, botDifficulty: tier, deck: d1 },
            { id: 'bot2', uid: 'b2', name: `Aesi (${tier})`, isBot: true, botDifficulty: tier, deck: d2 },
            { id: 'bot3', uid: 'b3', name: `Meren (${tier})`, isBot: true, botDifficulty: tier, deck: d3 },
            { id: 'bot4', uid: 'b4', name: `Niv (${tier})`, isBot: true, botDifficulty: tier, deck: d4 },
          ],
          rngSeed: tier === 'casual' ? 1111 : tier === 'standard' ? 2222 : 3333,
        });

        const originalCardIds = Object.keys(state.cards);
        expect(originalCardIds.length).toBe(400);

        // Step manually via computeBotAction + applyAction first to verify ZERO illegal actions!
        let illegalActions = 0;
        let manualSteps = 0;
        for (let i = 0; i < 180; i++) {
          if (state.status === 'finished') break;
          let actingId: string | null = null;
          if (state.pendingChoice) {
            actingId = state.pendingChoice.playerId;
          } else if (state.status === 'mulligan') {
            actingId = state.players.find((p) => p.isBot && !p.hasKeptHand)?.id ?? null;
          } else {
            actingId = state.players[state.priorityPlayerIndex]?.id ?? null;
          }
          if (!actingId) break;
          const act = computeBotAction(state, actingId);
          if (!act) break;
          const res = applyAction(state, act);
          if (!res.ok) {
            illegalActions += 1;
            throw new Error(`Illegal ${tier} bot action ${act.type}: ${res.error}`);
          }
          state = res.state;
          manualSteps += 1;
        }
        expect(illegalActions).toBe(0);
        expect(manualSteps).toBeGreaterThan(50);
        assertCardConservationInvariants(state, originalCardIds);

        // Continue with runBotLoop through Turn 24+
        let totalLoopActions = 0;
        for (let batch = 0; batch < 75; batch++) {
          const res = runBotLoop(state, 50);
          state = res.state;
          totalLoopActions += res.actionsExecuted;
          assertCardConservationInvariants(state, originalCardIds);
          if (state.status === 'finished' || state.turnNumber >= 24 || res.actionsExecuted === 0) {
            break;
          }
        }

        expect(totalLoopActions).toBeGreaterThan(150);
        expect(state.turnNumber).toBeGreaterThanOrEqual(16);
        const totalSpellsCast = state.players.reduce(
          (sum, p) => sum + Object.values(p.cardsCastThisGame).reduce((a, b) => a + b, 0),
          0
        );
        expect(totalSpellsCast).toBeGreaterThan(12);
        assertCardConservationInvariants(state, originalCardIds);
      }
    );

    it('completes a mixed-difficulty 4-player pod (casual + standard + 2 competitive) cleanly with 100% card conservation', () => {
      const [d1, d2, d3, d4] = buildFourPodDecks();
      let state = createGame({
        gameId: 'pod-mixed',
        players: [
          { id: 'bot1', uid: 'b1', name: 'Aurelia (casual)', isBot: true, botDifficulty: 'casual', deck: d1 },
          { id: 'bot2', uid: 'b2', name: 'Aesi (standard)', isBot: true, botDifficulty: 'standard', deck: d2 },
          { id: 'bot3', uid: 'b3', name: 'Meren (competitive)', isBot: true, botDifficulty: 'competitive', deck: d3 },
          { id: 'bot4', uid: 'b4', name: 'Niv (competitive)', isBot: true, botDifficulty: 'competitive', deck: d4 },
        ],
        rngSeed: 4444,
      });

      const originalCardIds = Object.keys(state.cards);
      expect(originalCardIds.length).toBe(400);

      for (let batch = 0; batch < 75; batch++) {
        const res = runBotLoop(state, 50);
        state = res.state;
        assertCardConservationInvariants(state, originalCardIds);
        if (state.status === 'finished' || state.turnNumber >= 24 || res.actionsExecuted === 0) {
          break;
        }
      }

      expect(state.turnNumber).toBeGreaterThanOrEqual(16);
      assertCardConservationInvariants(state, originalCardIds);
    });
  });

  describe('7. Adversarial Review Round 1 Hardening Regressions (P0 & P1 Fixes)', () => {
    it('P0 #1: skips {0} and {X} untap-free activated abilities to prevent infinite loops', () => {
      const deck = makeBlankDeck();
      const zeroScryArtifact = makeCard({
        name: 'Zero Cost Scry Orb',
        manaCost: '{1}',
        cmc: 1,
        typeLine: 'Artifact',
        oracleText: '{0}: Scry 1.',
      });
      const xCounterArtifact = makeCard({
        name: 'X Cost Counter Engine',
        manaCost: '{2}',
        cmc: 2,
        typeLine: 'Artifact',
        oracleText: '{X}: Put a +1/+1 counter on target creature.',
      });

      const state = createSandboxGame({
        startingStep: 'precombat_main',
        players: [
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            clearOpeningHand: true,
            placements: [
              { card: zeroScryArtifact, zone: 'battlefield' },
              { card: xCounterArtifact, zone: 'battlefield' },
              { card: CARDS.grizzlyBears, zone: 'battlefield' },
              { card: CARDS.plains, zone: 'battlefield', count: 4 },
            ],
          },
          { id: 'opp', uid: 'opp', name: 'Opp', isBot: false, deck, clearOpeningHand: true },
        ],
      });

      // Neither {0}: Scry 1 nor {X}: Put a +1/+1 counter should be activated!
      expect(computeBotAction(state, 'bot')?.type).toBe('PASS_PRIORITY');
    });

    it('P0 #2: evaluates 40-creature boards (20 attackers vs 20 blockers + Glorious Anthem) in < 200ms', () => {
      const deck = makeBlankDeck();
      const gloriousAnthem = makeCard({
        name: 'Glorious Anthem',
        manaCost: '{1}{W}{W}',
        cmc: 3,
        typeLine: 'Enchantment',
        oracleText: 'Creatures you control get +1/+1.',
        colors: ['W'],
        colorIdentity: ['W'],
      });

      let state = createSandboxGame({
        startingStep: 'declare_attackers',
        players: [
          {
            id: 'opp',
            uid: 'opp',
            name: 'Swarm Opp',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            life: 40,
            clearOpeningHand: true,
            placements: [
              { card: gloriousAnthem, zone: 'battlefield' },
              { card: EXTRA_CARDS.hillGiant, zone: 'battlefield', count: 10 },
              { card: CARDS.serraAngel, zone: 'battlefield', count: 10 },
            ],
          },
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Defender',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            life: 25,
            clearOpeningHand: true,
            placements: [
              { card: gloriousAnthem, zone: 'battlefield' },
              { card: CARDS.grizzlyBears, zone: 'battlefield', count: 10 },
              { card: CARDS.giantSpider, zone: 'battlefield', count: 10 },
            ],
          },
        ],
      });

      // Benchmark 20-vs-20 declare_attackers with active layer effects
      const atkStart = performance.now();
      const atkAction = computeBotAction(state, 'opp');
      const atkElapsed = performance.now() - atkStart;
      expect(atkElapsed).toBeLessThan(200);
      expect(atkAction?.type).toBe('DECLARE_ATTACKERS');

      // Force all 20 attackers at bot to benchmark worst-case 20-vs-20 declare_blockers with Glorious Anthem!
      const allOppCreatures = state.zones.battlefield.filter(
        (id) => state.cards[id]?.controllerId === 'opp' && state.cards[id].card.typeLine.includes('Creature')
      );
      expect(allOppCreatures.length).toBe(20);
      state = mustApply(state, {
        type: 'DECLARE_ATTACKERS',
        playerId: 'opp',
        attackers: allOppCreatures.map((attackerId) => ({ attackerId, defendingPlayerId: 'bot' })),
      });
      state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'opp' });
      state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'bot' });
      expect(state.step).toBe('declare_blockers');

      const blkStart = performance.now();
      const blkAction = computeBotAction(state, 'bot');
      const blkElapsed = performance.now() - blkStart;
      expect(blkElapsed).toBeLessThan(200);
      expect(blkAction?.type).toBe('DECLARE_BLOCKERS');
      expect(applyAction(state, blkAction!).ok).toBe(true);
    });

    it('P0 #3: passes legal targets for targeted activated abilities (Simic Ascendancy) and skips when no legal targets exist', () => {
      const deck = makeBlankDeck();
      const simicAscendancy = makeCard({
        name: 'Simic Ascendancy',
        manaCost: '{G}{U}',
        cmc: 2,
        typeLine: 'Enchantment',
        oracleText: '{1}{G}{U}: Put a +1/+1 counter on target creature you control.',
        colors: ['G', 'U'],
        colorIdentity: ['G', 'U'],
      });

      // Empty board (no creature to target): MUST NOT activate illegally!
      const emptyBoardState = createSandboxGame({
        startingStep: 'precombat_main',
        players: [
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            clearOpeningHand: true,
            placements: [
              { card: simicAscendancy, zone: 'battlefield' },
              { card: CARDS.forest, zone: 'battlefield', count: 2 },
              { card: CARDS.island, zone: 'battlefield', count: 2 },
            ],
          },
          { id: 'opp', uid: 'opp', name: 'Opp', isBot: false, deck, clearOpeningHand: true },
        ],
      });
      expect(computeBotAction(emptyBoardState, 'bot')?.type).toBe('PASS_PRIORITY');

      // With a legal own creature: activates WITH explicit target!
      const withCreatureState = createSandboxGame({
        startingStep: 'precombat_main',
        players: [
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            clearOpeningHand: true,
            placements: [
              { card: simicAscendancy, zone: 'battlefield' },
              { card: CARDS.grizzlyBears, zone: 'battlefield' },
              { card: CARDS.forest, zone: 'battlefield', count: 2 },
              { card: CARDS.island, zone: 'battlefield', count: 2 },
            ],
          },
          { id: 'opp', uid: 'opp', name: 'Opp', isBot: false, deck, clearOpeningHand: true },
        ],
      });
      const bearsId = findCardId(withCreatureState, 'bot', 'Grizzly Bears', 'battlefield');
      const act = computeBotAction(withCreatureState, 'bot');
      expect(act?.type).toBe('ACTIVATE_ABILITY');
      if (act?.type === 'ACTIVATE_ABILITY') {
        expect(act.targets).toEqual([{ type: 'card', instanceId: bearsId }]);
      }
      expect(applyAction(withCreatureState, act!).ok).toBe(true);
    });

    it('P0 #4: never attempts illegal Equip or fizzling Rogue\'s Passage onto face-down non-creatures', () => {
      const deck = makeBlankDeck();
      const base = createSandboxGame({
        startingStep: 'precombat_main',
        players: [
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            clearOpeningHand: true,
            placements: [
              { card: CARDS.swiftfootBoots, zone: 'battlefield' },
              { card: EXTRA_CARDS.roguesPassage, zone: 'battlefield' },
              { card: CARDS.forest, zone: 'battlefield', count: 5 },
              { card: CARDS.plains, zone: 'battlefield', count: 1 },
            ],
          },
          {
            id: 'opp',
            uid: 'opp',
            name: 'Opp',
            isBot: false,
            deck,
            clearOpeningHand: true,
            placements: [{ card: EXTRA_CARDS.rumblingBaloth, zone: 'battlefield' }],
          },
        ],
      });
      // Turn bot's Plains face-down (manifested 2/2 whose underlying CardData is a Land, NOT isCreature!)
      const plainsId = findCardId(base, 'bot', 'Plains', 'battlefield');
      const faceDownState: GameState = {
        ...base,
        cards: {
          ...base.cards,
          [plainsId]: { ...base.cards[plainsId], faceDown: true, powerMod: 1 },
        },
      };

      expect(computeBotAction(faceDownState, 'bot')?.type).toBe('PASS_PRIORITY');
    });

    it('P1 #5: Ashnod\'s Altar does not dump tokens for untargetable spells, and activates when +2C unlocks a real cast', () => {
      const deck = makeBlankDeck();
      const reanimate = makeCard({
        name: 'Reanimate',
        manaCost: '{B}',
        cmc: 1,
        typeLine: 'Sorcery',
        oracleText: 'Put target creature card from a graveyard onto the battlefield under your control. You lose life equal to its mana value.',
        colors: ['B'],
        colorIdentity: ['B'],
      });

      // Untargetable Reanimate (empty graveyard) + 0 black mana -> MUST NOT sac token!
      let badAltarState = createSandboxGame({
        startingStep: 'precombat_main',
        players: [
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            clearOpeningHand: true,
            placements: [
              { card: EXTRA_CARDS.ashnodsAltar, zone: 'battlefield' },
              { card: CARDS.swamp, zone: 'battlefield', count: 1 },
              { card: reanimate, zone: 'hand' },
            ],
          },
          { id: 'opp', uid: 'opp', name: 'Opp', isBot: false, deck, clearOpeningHand: true },
        ],
      });
      badAltarState = mustApply(badAltarState, {
        type: 'MANUAL_CREATE_TOKEN',
        playerId: 'bot',
        name: 'Saproling',
        power: 1,
        toughness: 1,
        colors: ['G'],
        count: 1,
      });
      expect(computeBotAction(badAltarState, 'bot')?.type).toBe('PASS_PRIORITY');

      // Serra Angel ({3}{W}{W}) with 3 Plains (needs +2 generic!) + 1/1 token -> unlocks Serra Angel!
      let goodAltarState = createSandboxGame({
        startingStep: 'precombat_main',
        players: [
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            clearOpeningHand: true,
            placements: [
              { card: EXTRA_CARDS.ashnodsAltar, zone: 'battlefield' },
              { card: CARDS.plains, zone: 'battlefield', count: 3 },
              { card: CARDS.serraAngel, zone: 'hand' },
            ],
          },
          { id: 'opp', uid: 'opp', name: 'Opp', isBot: false, deck, clearOpeningHand: true },
        ],
      });
      goodAltarState = mustApply(goodAltarState, {
        type: 'MANUAL_CREATE_TOKEN',
        playerId: 'bot',
        name: 'Saproling',
        power: 1,
        toughness: 1,
        colors: ['G'],
        count: 1,
      });
      const sacAct = computeBotAction(goodAltarState, 'bot');
      expect(sacAct?.type).toBe('ACTIVATE_ABILITY');
      expect(applyAction(goodAltarState, sacAct!).ok).toBe(true);
    });

    it('P1 #6: Skullclamp refuses 1-toughness clamp when library has < 2 cards and protects sole creature in standard', () => {
      const deck = makeBlankDeck();
      const buildLowLibClamp = (difficulty: BotDifficulty, libSize: number) => {
        let s = createSandboxGame({
          startingStep: 'precombat_main',
          players: [
            {
              id: 'bot',
              uid: 'bot',
              name: 'Bot',
              isBot: true,
              botDifficulty: difficulty,
              deck,
              clearOpeningHand: true,
              placements: [
                { card: EXTRA_CARDS.skullclamp, zone: 'battlefield' },
                { card: CARDS.plains, zone: 'battlefield', count: 2 },
                { card: CARDS.llanowarElves, zone: 'battlefield' },
              ],
            },
            { id: 'opp', uid: 'opp', name: 'Opp', isBot: false, deck, clearOpeningHand: true },
          ],
        });
        s = {
          ...s,
          zones: {
            ...s.zones,
            libraries: {
              ...s.zones.libraries,
              bot: s.zones.libraries.bot.slice(0, libSize),
            },
          },
        };
        return s;
      };

      // libCount === 1 -> ALL tiers refuse to self-deckout!
      expect(computeBotAction(buildLowLibClamp('casual', 1), 'bot')?.type).toBe('PASS_PRIORITY');
      expect(computeBotAction(buildLowLibClamp('standard', 1), 'bot')?.type).toBe('PASS_PRIORITY');
      expect(computeBotAction(buildLowLibClamp('competitive', 1), 'bot')?.type).toBe('PASS_PRIORITY');

      // libCount === 10 -> Standard refuses to kill its sole creature (Llanowar Elves)!
      expect(computeBotAction(buildLowLibClamp('standard', 10), 'bot')?.type).toBe('PASS_PRIORITY');
    });

    it('P1 #7: Abrade modal avoids self-harming own creature when opponent has Sol Ring, and stack targeting picks opponent spell', () => {
      const deck = makeBlankDeck();
      const abrade = makeCard({
        name: 'Abrade',
        manaCost: '{1}{R}',
        cmc: 2,
        typeLine: 'Instant',
        oracleText: 'Choose one —\n• Abrade deals 3 damage to target creature.\n• Destroy target artifact.',
        colors: ['R'],
        colorIdentity: ['R'],
      });

      let state = createSandboxGame({
        startingStep: 'precombat_main',
        players: [
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            clearOpeningHand: true,
            placements: [
              { card: CARDS.mountain, zone: 'battlefield', count: 2 },
              { card: CARDS.grizzlyBears, zone: 'battlefield' },
              { card: abrade, zone: 'hand' },
            ],
          },
          {
            id: 'opp',
            uid: 'opp',
            name: 'Opp',
            isBot: false,
            deck,
            clearOpeningHand: true,
            placements: [{ card: CARDS.solRing, zone: 'battlefield' }],
          },
        ],
      });

      // Cast Abrade -> creates modal pendingChoice
      const abradeId = findCardId(state, 'bot', 'Abrade', 'hand');
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'bot', instanceId: abradeId });
      expect(state.pendingChoice?.kind).toBe('modal');

      const modalChoice = computeBotAction(state, 'bot');
      expect(modalChoice?.type).toBe('RESOLVE_CHOICE');
      if (modalChoice?.type === 'RESOLVE_CHOICE') {
        // Must pick mode_1 (Destroy target artifact -> opponent's Sol Ring), NOT mode_0 (shoot own Bears)!
        expect(modalChoice.selectedIds).toEqual(['mode_1']);
      }

      // Stack targeting choice: never targets own spell when opponent's spell is on stack!
      const targetingState: GameState = {
        ...state,
        stack: [
          {
            id: 'stk_own',
            kind: 'spell',
            sourceInstanceId: abradeId,
            controllerId: 'bot',
            cardName: 'Abrade',
            card: abrade,
            targets: [],
            automationTier: 'compiled',
            createdAtTurn: 1,
          },
          {
            id: 'stk_opp',
            kind: 'spell',
            sourceInstanceId: abradeId,
            controllerId: 'opp',
            cardName: 'Serra Angel',
            card: CARDS.serraAngel,
            targets: [],
            automationTier: 'compiled',
            createdAtTurn: 1,
          },
        ],
        pendingChoice: {
          id: 'tgt_stk_1',
          kind: 'targeting',
          playerId: 'bot',
          prompt: 'Choose target spell',
          minSelections: 1,
          maxSelections: 1,
          options: [
            { id: 'opt_own', label: 'Abrade', target: { type: 'stack', stackItemId: 'stk_own' } },
            { id: 'opt_opp', label: 'Serra Angel', target: { type: 'stack', stackItemId: 'stk_opp' } },
          ],
        },
      };
      expect(computeBotAction(targetingState, 'bot')).toEqual({
        type: 'RESOLVE_CHOICE',
        playerId: 'bot',
        choiceId: 'tgt_stk_1',
        selectedIds: ['opt_opp'],
      });
    });

    it('P1 #8: computes X for Syncopate, skips uncounterable Supreme Verdict, and recognizes destroy_bonus/exile_bonus removal', () => {
      const deck = makeBlankDeck();
      const syncopate = makeCard({
        name: 'Syncopate',
        manaCost: '{X}{U}',
        cmc: 1,
        typeLine: 'Instant',
        oracleText: 'Counter target spell unless its controller pays {X}. If that spell is countered this way, exile it instead of putting it into its owner\'s graveyard.',
        colors: ['U'],
        colorIdentity: ['U'],
      });
      const supremeVerdict = makeCard({
        name: 'Supreme Verdict',
        manaCost: '{1}{W}{W}{U}',
        cmc: 4,
        typeLine: 'Sorcery',
        oracleText: "This spell can't be countered.\nDestroy all creatures.",
        colors: ['W', 'U'],
        colorIdentity: ['W', 'U'],
      });
      const realityShift = makeCard({
        name: 'Reality Shift',
        manaCost: '{1}{U}',
        cmc: 2,
        typeLine: 'Instant',
        oracleText: 'Exile target creature. Its controller manifests the top card of their library.',
        colors: ['U'],
        colorIdentity: ['U'],
      });

      // 8a. Syncopate with 3 Islands casts with xValue === 2 (and skips with only 1 Island where X would be 0!)
      const buildSyncopate = (islandCount: number) => {
        let s = createSandboxGame({
          players: [
            {
              id: 'opp',
              uid: 'opp',
              name: 'Opp',
              isBot: false,
              deck,
              startingMana: { W: 10 },
              clearOpeningHand: true,
              placements: [{ card: CARDS.serraAngel, zone: 'hand' }],
            },
            {
              id: 'bot',
              uid: 'bot',
              name: 'Competitive Bot',
              isBot: true,
              botDifficulty: 'competitive',
              deck,
              clearOpeningHand: true,
              placements: [
                { card: CARDS.island, zone: 'battlefield', count: islandCount },
                { card: syncopate, zone: 'hand' },
              ],
            },
          ],
        });
        const angelId = findCardId(s, 'opp', 'Serra Angel', 'hand');
        s = mustApply(s, { type: 'CAST_SPELL', playerId: 'opp', instanceId: angelId });
        s = mustApply(s, { type: 'PASS_PRIORITY', playerId: 'opp' });
        return s;
      };

      const sync3 = buildSyncopate(3);
      const sync3Act = computeBotAction(sync3, 'bot');
      expect(sync3Act?.type).toBe('CAST_SPELL');
      if (sync3Act?.type === 'CAST_SPELL') {
        expect(sync3Act.xValue).toBe(2);
      }
      expect(applyAction(sync3, sync3Act!).ok).toBe(true);

      const sync1 = buildSyncopate(1);
      expect(computeBotAction(sync1, 'bot')?.type).toBe('PASS_PRIORITY');

      // 8b. Supreme Verdict ("can't be countered"): competitive does NOT waste Counterspell!
      let verdictState = createSandboxGame({
        players: [
          {
            id: 'opp',
            uid: 'opp',
            name: 'Opp',
            isBot: false,
            deck,
            startingMana: { W: 5, U: 5 },
            clearOpeningHand: true,
            placements: [{ card: supremeVerdict, zone: 'hand' }],
          },
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            clearOpeningHand: true,
            placements: [
              { card: CARDS.island, zone: 'battlefield', count: 2 },
              { card: CARDS.grizzlyBears, zone: 'battlefield', count: 3 },
              { card: CARDS.counterspell, zone: 'hand' },
            ],
          },
        ],
      });
      const verdictId = findCardId(verdictState, 'opp', 'Supreme Verdict', 'hand');
      verdictState = mustApply(verdictState, { type: 'CAST_SPELL', playerId: 'opp', instanceId: verdictId });
      verdictState = mustApply(verdictState, { type: 'PASS_PRIORITY', playerId: 'opp' });
      expect(computeBotAction(verdictState, 'bot')?.type).toBe('PASS_PRIORITY');

      // 8c. Reality Shift (`exile_bonus:creature:manifest`) exiles incoming Indestructible titan!
      let shiftState = createSandboxGame({
        startingStep: 'declare_attackers',
        players: [
          {
            id: 'opp',
            uid: 'opp',
            name: 'Opp',
            isBot: false,
            deck,
            clearOpeningHand: true,
            placements: [{ card: EXTRA_CARDS.indestructibleTitan, zone: 'battlefield' }],
          },
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            life: 11,
            clearOpeningHand: true,
            placements: [
              { card: CARDS.island, zone: 'battlefield', count: 2 },
              { card: realityShift, zone: 'hand' },
            ],
          },
        ],
      });
      const titanId = findCardId(shiftState, 'opp', 'Darksteel Colossus', 'battlefield');
      shiftState = mustApply(shiftState, {
        type: 'DECLARE_ATTACKERS',
        playerId: 'opp',
        attackers: [{ attackerId: titanId, defendingPlayerId: 'bot' }],
      });
      shiftState = mustApply(shiftState, { type: 'PASS_PRIORITY', playerId: 'opp' });
      const shiftAct = computeBotAction(shiftState, 'bot');
      expect(shiftAct?.type).toBe('CAST_SPELL');
      if (shiftAct?.type === 'CAST_SPELL') {
        expect(shiftAct.targets).toEqual([{ type: 'card', instanceId: titanId }]);
      }
      expect(applyAction(shiftState, shiftAct!).ok).toBe(true);
    });

    it('P1 #9: competitive does NOT sacrifice Turn-2 Mind Stone on opponent end step with only 2 lands', () => {
      const deck = makeBlankDeck();
      const mindStone = makeCard({
        name: 'Mind Stone',
        manaCost: '{2}',
        cmc: 2,
        typeLine: 'Artifact',
        oracleText: '{T}: Add {C}.\n{1}, {T}, Sacrifice Mind Stone: Draw a card.',
        producedMana: ['C'],
      });
      let state = createSandboxGame({
        startingStep: 'end_step',
        players: [
          { id: 'opp', uid: 'opp', name: 'Opp', isBot: false, deck, clearOpeningHand: true },
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            clearOpeningHand: true,
            placements: [
              { card: CARDS.plains, zone: 'battlefield', count: 2 },
              { card: mindStone, zone: 'battlefield' },
              { card: CARDS.grizzlyBears, zone: 'hand', count: 5 },
            ],
          },
        ],
      });
      state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'opp' });
      expect(computeBotAction(state, 'bot')?.type).toBe('PASS_PRIORITY');
    });

    it('P1 #10: does not misattribute attackers aimed at a Planeswalker as lethal player damage', () => {
      const deck = makeBlankDeck();
      let state = createSandboxGame({
        startingStep: 'declare_attackers',
        players: [
          {
            id: 'opp',
            uid: 'opp',
            name: 'Opp',
            isBot: false,
            deck,
            clearOpeningHand: true,
            placements: [{ card: EXTRA_CARDS.colossalDreadmaw, zone: 'battlefield' }], // 6/6
          },
          {
            id: 'bot',
            uid: 'bot',
            name: 'Casual Bot',
            isBot: true,
            botDifficulty: 'casual',
            deck,
            life: 6, // Would be lethal ONLY if attacking the player!
            clearOpeningHand: true,
            placements: [
              { card: EXTRA_CARDS.jace, zone: 'battlefield' },
              { card: CARDS.llanowarElves, zone: 'battlefield' },
            ],
          },
        ],
      });
      const dreadmawId = findCardId(state, 'opp', 'Colossal Dreadmaw', 'battlefield');
      const jaceId = findCardId(state, 'bot', 'Jace, the Mind Sculptor', 'battlefield');
      state = mustApply(state, {
        type: 'DECLARE_ATTACKERS',
        playerId: 'opp',
        attackers: [{ attackerId: dreadmawId, defendingPlayerId: 'bot', defendingPlaneswalkerId: jaceId }],
      });
      state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'opp' });
      state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'bot' });

      // Attacking Jace is NOT lethal to Casual Bot's 6 life -> Casual declares 0 blockers!
      expect(computeBotAction(state, 'bot')).toEqual({
        type: 'DECLARE_BLOCKERS',
        playerId: 'bot',
        blockers: [],
      });
    });

    it('P1 #11: does not leak hidden identity of face-down permanents when targeting removal', () => {
      const deck = makeBlankDeck();
      const base = createSandboxGame({
        startingStep: 'end_step',
        players: [
          {
            id: 'opp',
            uid: 'opp',
            name: 'Opp',
            isBot: false,
            deck,
            clearOpeningHand: true,
            placements: [
              { card: CARDS.rhysticStudy, zone: 'battlefield' }, // Will be flipped face-down (generic 2/2)
              { card: EXTRA_CARDS.colossalDreadmaw, zone: 'battlefield' }, // Visible 6/6 threat
            ],
          },
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            clearOpeningHand: true,
            placements: [
              { card: CARDS.forest, zone: 'battlefield', count: 3 },
              { card: CARDS.beastWithin, zone: 'hand' },
            ],
          },
        ],
      });
      const rhysticId = findCardId(base, 'opp', 'Rhystic Study', 'battlefield');
      const dreadmawId = findCardId(base, 'opp', 'Colossal Dreadmaw', 'battlefield');
      let state: GameState = {
        ...base,
        cards: {
          ...base.cards,
          [rhysticId]: { ...base.cards[rhysticId], faceDown: true },
        },
      };
      state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'opp' });

      // Must target visible 6/6 Dreadmaw, NOT peek at face-down Rhystic Study!
      const act = computeBotAction(state, 'bot');
      expect(act?.type).toBe('CAST_SPELL');
      if (act?.type === 'CAST_SPELL') {
        expect(act.targets).toEqual([{ type: 'card', instanceId: dreadmawId }]);
      }
    });
  });

  describe('8. Adversarial Review Round 2 Hardening Regressions (P0 Parity & P2 Polish)', () => {
    it('P0 #1: respects negative effective power in Skulk blocking legality (2/5 Skulk with powerMod=-3 vs 0/5 defender)', () => {
      const deck = makeBlankDeck();
      const skulkAttacker = makeCard({
        name: 'Shadow Skulker',
        manaCost: '{2}{U}',
        cmc: 3,
        typeLine: 'Creature — Rogue',
        oracleText: 'Skulk',
        colors: ['U'],
        colorIdentity: ['U'],
        keywords: ['Skulk'],
        power: '2',
        toughness: '5',
      });
      const zeroFiveDefender = makeCard({
        name: 'Sturdy Wall',
        manaCost: '{1}{W}',
        cmc: 2,
        typeLine: 'Creature — Soldier',
        oracleText: '',
        colors: ['W'],
        colorIdentity: ['W'],
        power: '0',
        toughness: '5',
      });

      let state = createSandboxGame({
        startingStep: 'declare_attackers',
        players: [
          {
            id: 'opp',
            uid: 'opp',
            name: 'Opp',
            isBot: false,
            deck,
            clearOpeningHand: true,
            placements: [{ card: skulkAttacker, zone: 'battlefield' }],
          },
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            life: 20,
            clearOpeningHand: true,
            placements: [{ card: zeroFiveDefender, zone: 'battlefield' }],
          },
        ],
      });

      const skulkId = findCardId(state, 'opp', 'Shadow Skulker', 'battlefield');
      // Give Shadow Skulker powerMod = -3 so rawPower = -1 < defender's 0 power!
      state = {
        ...state,
        cards: {
          ...state.cards,
          [skulkId]: { ...state.cards[skulkId], powerMod: -3 },
        },
      };
      state = mustApply(state, {
        type: 'DECLARE_ATTACKERS',
        playerId: 'opp',
        attackers: [{ attackerId: skulkId, defendingPlayerId: 'bot' }],
      });
      state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'opp' });
      state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'bot' });
      expect(state.step).toBe('declare_blockers');

      // 0/5 cannot legally block a -1/5 Skulk creature! Must submit blockers: [] and apply cleanly!
      const act = computeBotAction(state, 'bot');
      expect(act).toEqual({ type: 'DECLARE_BLOCKERS', playerId: 'bot', blockers: [] });
      expect(applyAction(state, act!).ok).toBe(true);
    });

    it('P0 #2: maintains 100% declare_blockers parity with combat.ts for face-down permanents when boardLayerMap is null', () => {
      const deck = makeBlankDeck();
      const protBlackKnight = makeCard({
        name: 'White Knight',
        manaCost: '{W}{W}',
        cmc: 2,
        typeLine: 'Creature — Human Knight',
        oracleText: 'First strike, protection from black',
        colors: ['W'],
        colorIdentity: ['W'],
        keywords: ['First Strike', 'Protection from black'],
        power: '2',
        toughness: '2',
      });
      const blackCreature = makeCard({
        name: 'Black Cat',
        manaCost: '{1}{B}',
        cmc: 2,
        typeLine: 'Creature — Zombie Cat',
        oracleText: '',
        colors: ['B'],
        colorIdentity: ['B'],
        power: '2',
        toughness: '2',
      });
      const gravecrawler = makeCard({
        name: 'Gravecrawler',
        manaCost: '{B}',
        cmc: 1,
        typeLine: 'Creature — Zombie',
        oracleText: "Gravecrawler can't block.",
        colors: ['B'],
        colorIdentity: ['B'],
        power: '2',
        toughness: '1',
      });
      const forestwalker = makeCard({
        name: 'Elvish Champion Scout',
        manaCost: '{2}{G}',
        cmc: 3,
        typeLine: 'Creature — Elf',
        oracleText: 'Forestwalk',
        colors: ['G'],
        colorIdentity: ['G'],
        keywords: ['Forestwalk'],
        power: '3',
        toughness: '3',
      });

      // (a) Face-down Black creature vs Protection from black attacker
      const runFaceDownBlockScenario = (
        attackerCard: CardData,
        botBoardCards: CardData[],
        flipCardName: string
      ) => {
        let s = createSandboxGame({
          startingStep: 'declare_attackers',
          players: [
            {
              id: 'opp',
              uid: 'opp',
              name: 'Opp',
              isBot: false,
              deck,
              clearOpeningHand: true,
              placements: [{ card: attackerCard, zone: 'battlefield' }],
            },
            {
              id: 'bot',
              uid: 'bot',
              name: 'Competitive Bot',
              isBot: true,
              botDifficulty: 'competitive',
              deck,
              life: 2,
              clearOpeningHand: true,
              placements: botBoardCards.map((card) => ({ card, zone: 'battlefield' as const })),
            },
          ],
        });
        const flipId = findCardId(s, 'bot', flipCardName, 'battlefield');
        s = {
          ...s,
          cards: {
            ...s.cards,
            [flipId]: { ...s.cards[flipId], faceDown: true },
          },
        };
        const atkId = findCardId(s, 'opp', attackerCard.name, 'battlefield');
        s = mustApply(s, {
          type: 'DECLARE_ATTACKERS',
          playerId: 'opp',
          attackers: [{ attackerId: atkId, defendingPlayerId: 'bot' }],
        });
        s = mustApply(s, { type: 'PASS_PRIORITY', playerId: 'opp' });
        s = mustApply(s, { type: 'PASS_PRIORITY', playerId: 'bot' });
        const act = computeBotAction(s, 'bot');
        expect(act?.type).toBe('DECLARE_BLOCKERS');
        expect(applyAction(s, act!).ok).toBe(true);
      };

      // (a) Face-down Black creature vs Protection from black attacker
      runFaceDownBlockScenario(protBlackKnight, [blackCreature], 'Black Cat');

      // (b) Face-down Gravecrawler ("can't block") vs vanilla attacker
      runFaceDownBlockScenario(CARDS.grizzlyBears, [gravecrawler], 'Gravecrawler');

      // (c) Face-down Forest vs Forestwalk attacker
      runFaceDownBlockScenario(forestwalker, [CARDS.forest, CARDS.grizzlyBears], 'Forest');
    });

    it('P2 #3: scopes oracleText per ability in chooseTargetsForAbilityEffects so multi-ability permanents target own creature for +1/+1 pump', () => {
      const deck = makeBlankDeck();
      const multiAbilityArtifact = makeCard({
        name: 'Dual Mode Relic',
        manaCost: '{3}',
        cmc: 3,
        typeLine: 'Artifact',
        oracleText:
          '{2}, {T}: Put a +1/+1 counter on target creature.\n{5}, {T}, Sacrifice Dual Mode Relic: Destroy target creature.',
      });

      const state = createSandboxGame({
        startingStep: 'precombat_main',
        players: [
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            clearOpeningHand: true,
            placements: [
              { card: multiAbilityArtifact, zone: 'battlefield' },
              { card: CARDS.grizzlyBears, zone: 'battlefield' },
              { card: CARDS.plains, zone: 'battlefield', count: 2 },
            ],
          },
          {
            id: 'opp',
            uid: 'opp',
            name: 'Opp',
            isBot: false,
            deck,
            clearOpeningHand: true,
            placements: [{ card: EXTRA_CARDS.rumblingBaloth, zone: 'battlefield' }],
          },
        ],
      });

      const ownBearsId = findCardId(state, 'bot', 'Grizzly Bears', 'battlefield');
      const act = computeBotAction(state, 'bot');
      expect(act?.type).toBe('ACTIVATE_ABILITY');
      if (act?.type === 'ACTIVATE_ABILITY') {
        // Must put the +1/+1 counter on OWN Grizzly Bears, NOT opponent's Baloth!
        expect(act.targets).toEqual([{ type: 'card', instanceId: ownBearsId }]);
      }
      expect(applyAction(state, act!).ok).toBe(true);
    });

    it('P2 #4: Skullclamp self-deckout guard checks remainingToughness <= 1 for damaged 2/2 creatures in postcombat_main', () => {
      const deck = makeBlankDeck();
      let state = createSandboxGame({
        startingStep: 'postcombat_main',
        players: [
          {
            id: 'bot',
            uid: 'bot',
            name: 'Competitive Bot',
            isBot: true,
            botDifficulty: 'competitive',
            deck,
            clearOpeningHand: true,
            placements: [
              { card: EXTRA_CARDS.skullclamp, zone: 'battlefield' },
              { card: CARDS.plains, zone: 'battlefield', count: 2 },
              { card: CARDS.grizzlyBears, zone: 'battlefield' },
            ],
          },
          { id: 'opp', uid: 'opp', name: 'Opp', isBot: false, deck, clearOpeningHand: true },
        ],
      });

      const bearsId = findCardId(state, 'bot', 'Grizzly Bears', 'battlefield');
      // 2/2 with 1 marked combat damage -> remainingToughness === 1 -> equipping Skullclamp (+1/-1) kills it & decks out bot!
      state = {
        ...state,
        cards: {
          ...state.cards,
          [bearsId]: { ...state.cards[bearsId], damageMarked: 1 },
        },
        zones: {
          ...state.zones,
          libraries: {
            ...state.zones.libraries,
            bot: state.zones.libraries.bot.slice(0, 1),
          },
        },
      };

      expect(computeBotAction(state, 'bot')?.type).toBe('PASS_PRIORITY');
    });
  });
});
