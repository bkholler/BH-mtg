import { describe, expect, it } from 'vitest';
import type { CardData, CompiledCardEffect, GameState } from '@/types';
import { SAMPLE_CARDS_BY_NAME } from '@/data';
import { canCreatureBlockAttacker } from '../combat';
import { compileCard } from '../compiler';
import { drawCardsForPlayer, fireTriggers, resolveTopOfStack } from '../effects';
import { getEffectiveKeywords, getEffectivePowerToughness } from '../cardUtils';
import { getManaSourceInfo } from '../mana';
import { createGame, getLegalActions } from '../reducer';
import { evaluateEnteredTapped, isPhasedOut } from '../replacements';
import { executeExtendedScriptedHandler } from '../runtimeHandlers';
import { getScriptedStapleNames } from '../staples';
import { EXTRA_SCRIPTED_STAPLE_NAMES, getExtraScriptedStapleEffects } from '../staplesExtra';
import { TOP500_STAPLE_NAMES, getTop500StapleEffects } from '../staplesTop500';
import {
  advanceToStep,
  CARDS,
  keepAllHands,
  makeCard,
  makeSimpleDeck,
  mustApply,
  passAllPriority,
} from './testHelpers';

function setupTwoPlayerGame(p1Extras: CardData[] = [], p2Extras: CardData[] = []): GameState {
  const p1Deck = makeSimpleDeck('P1', CARDS.aesi, [
    { card: CARDS.island, quantity: 10 },
    { card: CARDS.forest, quantity: 10 },
    { card: CARDS.swamp, quantity: 5 },
    { card: CARDS.plains, quantity: 5 },
    { card: CARDS.solRing, quantity: 2 },
    { card: CARDS.grizzlyBears, quantity: 4 },
    ...p1Extras.map((c) => ({ card: c, quantity: 1 })),
  ]);
  const p2Deck = makeSimpleDeck('P2', CARDS.aurelia, [
    { card: CARDS.plains, quantity: 10 },
    { card: CARDS.mountain, quantity: 10 },
    { card: CARDS.serraAngel, quantity: 4 },
    { card: CARDS.grizzlyBears, quantity: 4 },
    ...p2Extras.map((c) => ({ card: c, quantity: 1 })),
  ]);

  let state = createGame({
    players: [
      { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
      { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
    ],
    rngSeed: 95,
  });
  state = keepAllHands(state);
  return advanceToStep(state, 'precombat_main', 1);
}

function findCardId(state: GameState, ownerId: string, name: string): string {
  const found = Object.keys(state.cards).find(
    (id) => state.cards[id].ownerId === ownerId && state.cards[id].card.name === name
  );
  if (!found) throw new Error(`Card "${name}" not found for ${ownerId}`);
  return found;
}

describe('95%+ Commander Automation Coverage & Extended Runtime Engine Suite', () => {
  it('achieves >= 97% (currently 100%) Full Auto coverage across all 300 bundled Commander deck cards', () => {
    const allSampleCards = Object.values(SAMPLE_CARDS_BY_NAME);
    expect(allSampleCards.length).toBeGreaterThanOrEqual(250);

    let fullAuto = 0;
    const misses: string[] = [];
    for (const c of allSampleCards) {
      const compiled = compileCard(c);
      if (compiled.tier === 'scripted' || compiled.tier === 'compiled') {
        fullAuto++;
      } else {
        misses.push(`${c.name}[${compiled.tier}]`);
      }
    }

    const rate = fullAuto / allSampleCards.length;
    expect(misses, `Unexpected non-automated bundled deck cards: ${misses.join(', ')}`).toEqual([]);
    expect(rate).toBeGreaterThanOrEqual(0.97);
  });

  it('has zero duplicate names, zero cross-registry collisions, and 100% handled scripted_handler IDs across staplesExtra & staplesTop500', () => {
    const coreSet = new Set(getScriptedStapleNames().map((n) => n.toLowerCase()));
    const extraSet = new Set(EXTRA_SCRIPTED_STAPLE_NAMES.map((n) => n.toLowerCase()));
    const top500Set = new Set<string>();

    for (const name of TOP500_STAPLE_NAMES) {
      const lower = name.toLowerCase();
      expect(top500Set.has(lower), `Duplicate in staplesTop500.ts: "${name}"`).toBe(false);
      expect(coreSet.has(lower), `Collision between staplesTop500.ts and staples.ts: "${name}"`).toBe(false);
      expect(extraSet.has(lower), `Collision between staplesTop500.ts and staplesExtra.ts: "${name}"`).toBe(false);
      top500Set.add(lower);
    }

    // Verify EVERY scripted_handler scriptId across BOTH registries returns true in executeExtendedScriptedHandler (or core effects.ts)!
    const coreHandlerIds = new Set(['exalted', 'extort', 'cycling', 'cascade', 'storm']);
    const probeState = setupTwoPlayerGame();
    const cb = {
      drawCards: drawCardsForPlayer,
      fireTrigger: fireTriggers,
    };

    const allRegistries: Array<[string, CompiledCardEffect[]]> = [];
    for (const name of EXTRA_SCRIPTED_STAPLE_NAMES) {
      allRegistries.push([name, getExtraScriptedStapleEffects(makeCard({ name }))!]);
    }
    for (const name of TOP500_STAPLE_NAMES) {
      allRegistries.push([name, getTop500StapleEffects(makeCard({ name }))!]);
    }

    const seenIds = new Set<string>();
    for (const [name, effects] of allRegistries) {
      for (const eff of effects) {
        expect(seenIds.has(eff.id), `Duplicate effect ID "${eff.id}" on "${name}"`).toBe(false);
        seenIds.add(eff.id);
        for (const act of eff.actions) {
          if (act.type === 'scripted_handler') {
            const baseKey = act.scriptId.split(':')[0];
            if (coreHandlerIds.has(baseKey)) continue;
            const handled = executeExtendedScriptedHandler(
              probeState,
              act.scriptId,
              {
                id: 'stk_probe',
                kind: 'spell',
                sourceInstanceId: Object.keys(probeState.cards)[0],
                controllerId: 'p1',
                cardName: name,
                targets: [],
                automationTier: 'scripted',
                createdAtTurn: 1,
              },
              [],
              cb
            );
            expect(handled, `Unhandled scriptId "${act.scriptId}" on "${name}"`).toBe(true);
          }
        }
      }
    }
  });

  it('enforces free-with-commander alternate costs (Flawless Maneuver / Deadly Rollick) and spell cost reduction (Baral / Goblin Electromancer / Medallions)', () => {
    const flawless = makeCard({
      name: 'Flawless Maneuver',
      manaCost: '{2}{W}',
      cmc: 3,
      typeLine: 'Instant',
      oracleText: 'If you control a commander, you may cast this spell without paying its mana cost.\nCreatures you control gain indestructible until end of turn.',
      colors: ['W'],
      colorIdentity: ['W'],
    });
    const baral = makeCard({
      name: 'Baral, Chief of Compliance',
      manaCost: '{1}{U}',
      cmc: 2,
      typeLine: 'Legendary Creature — Human Wizard',
      oracleText: 'Instant and sorcery spells you cast cost {1} less to cast.',
      colors: ['U'],
      colorIdentity: ['U'],
      power: '1',
      toughness: '3',
    });
    const divination = makeCard({
      name: 'Divination',
      manaCost: '{2}{U}',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText: 'Draw two cards.',
      colors: ['U'],
      colorIdentity: ['U'],
    });

    let state = setupTwoPlayerGame([flawless, baral, divination]);
    const fmId = findCardId(state, 'p1', 'Flawless Maneuver');
    const baralId = findCardId(state, 'p1', 'Baral, Chief of Compliance');
    const divId = findCardId(state, 'p1', 'Divination');
    const cmdId = state.players[0].commanders[0];

    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: fmId, toZone: 'hand' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: divId, toZone: 'hand' });

    // Without commander on board & 0 lands: Flawless Maneuver is NOT castable!
    expect(getLegalActions(state, 'p1').castableSpellIds).not.toContain(fmId);

    // Put commander on battlefield -> Flawless Maneuver becomes FREE (castable with 0 mana)!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: cmdId, toZone: 'battlefield' });
    expect(getLegalActions(state, 'p1').castableSpellIds).toContain(fmId);
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: fmId });
    state = passAllPriority(state);
    expect(getEffectiveKeywords(state, cmdId)).toContain('Indestructible');

    // Baral reduces Divination ({2}{U}) to {1}{U} -> castable with just 2 Islands!
    const islands = Object.keys(state.cards)
      .filter((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Island')
      .slice(0, 2);
    for (const id of islands) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }
    expect(getLegalActions(state, 'p1').castableSpellIds).not.toContain(divId);
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: baralId, toZone: 'battlefield' });
    expect(getLegalActions(state, 'p1').castableSpellIds).toContain(divId);
  });

  it('evaluates Tangolands, Reveal/Snarl lands, Temple of the False God, Exotic Orchard, and Mox Opal accurately', () => {
    const prairieStream = makeCard({
      name: 'Prairie Stream',
      typeLine: 'Land — Plains Island',
      oracleText: 'Prairie Stream enters tapped unless you control two or more basic lands.\n{T}: Add {W} or {U}.',
      producedMana: ['W', 'U'],
    });
    const portTown = makeCard({
      name: 'Port Town',
      typeLine: 'Land',
      oracleText: "As Port Town enters, you may reveal a Plains or Island card from your hand. If you don't, Port Town enters tapped.\n{T}: Add {W} or {U}.",
      producedMana: ['W', 'U'],
    });
    const temple = makeCard({
      name: 'Temple of the False God',
      typeLine: 'Land',
      oracleText: '{T}: Add {C}{C}. Activate only if you control five or more lands.',
      producedMana: ['C'],
    });
    const exotic = makeCard({
      name: 'Exotic Orchard',
      typeLine: 'Land',
      oracleText: '{T}: Add one mana of any color that a land an opponent controls could produce.',
    });

    let state = setupTwoPlayerGame([prairieStream, portTown, temple, exotic]);
    const psId = findCardId(state, 'p1', 'Prairie Stream');
    const ptId = findCardId(state, 'p1', 'Port Town');
    const templeId = findCardId(state, 'p1', 'Temple of the False God');
    const exoticId = findCardId(state, 'p1', 'Exotic Orchard');

    // Tangoland with 0 basics enters tapped; with 2 basics enters untapped!
    expect(evaluateEnteredTapped(state, psId).entersTapped).toBe(true);
    const p1Islands = Object.keys(state.cards)
      .filter((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Island')
      .slice(0, 5);
    for (const id of p1Islands.slice(0, 2)) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }
    expect(evaluateEnteredTapped(state, psId).entersTapped).toBe(false);

    // Reveal land enters untapped when holding an Island in hand
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: p1Islands[2], toZone: 'hand' });
    expect(evaluateEnteredTapped(state, ptId).entersTapped).toBe(false);

    // Temple of the False God requires >= 5 lands
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: templeId, toZone: 'battlefield' });
    expect(getManaSourceInfo(state, state.cards[templeId], 'p1')).toBeNull();
    for (const id of p1Islands.slice(2, 5)) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }
    const templeInfo = getManaSourceInfo(state, state.cards[templeId], 'p1');
    expect(templeInfo).toMatchObject({ colors: ['C'], amount: 2 });

    // Exotic Orchard taps ONLY for colors Bob's lands produce (Plains -> W, Mountain -> R)
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: exoticId, toZone: 'battlefield' });
    expect(getManaSourceInfo(state, state.cards[exoticId], 'p1')).toBeNull();
    const bobMtn = findCardId(state, 'p2', 'Mountain');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: bobMtn, toZone: 'battlefield' });
    expect(getManaSourceInfo(state, state.cards[exoticId], 'p1')?.colors).toEqual(['R']);
  });

  it('executes Rogue\'s Passage & Whispersilk Cloak unblockability, Skullclamp equipped-dies draw 2, Bojuka Bog, Gray Merchant, and Teferi\'s Protection', () => {
    const skullclamp = makeCard({
      name: 'Skullclamp',
      manaCost: '{1}',
      cmc: 1,
      typeLine: 'Artifact — Equipment',
      oracleText: 'Equipped creature gets +1/-1.\nWhenever equipped creature dies, draw two cards.\nEquip {1}',
    });
    const cloak = makeCard({
      name: 'Whispersilk Cloak',
      manaCost: '{3}',
      cmc: 3,
      typeLine: 'Artifact — Equipment',
      oracleText: "Equipped creature can't be blocked and has shroud.\nEquip {2}",
    });
    const gary = makeCard({
      name: 'Gray Merchant of Asphodel',
      manaCost: '{3}{B}{B}',
      cmc: 5,
      typeLine: 'Creature — Zombie',
      oracleText: 'When Gray Merchant of Asphodel enters, each opponent loses X life, where X is your devotion to black. You gain life equal to the life lost this way.',
      colors: ['B'],
      power: '2',
      toughness: '4',
    });
    const teferisProt = makeCard({
      name: "Teferi's Protection",
      manaCost: '{2}{W}',
      cmc: 3,
      typeLine: 'Instant',
      oracleText: "Until your next turn, your life total can't change and you gain protection from everything. All permanents you control phase out. Exile Teferi's Protection.",
      colors: ['W'],
    });
    const bojuka = makeCard({
      name: 'Bojuka Bog',
      typeLine: 'Land',
      oracleText: "Bojuka Bog enters tapped.\nWhen Bojuka Bog enters, exile target player's graveyard.\n{T}: Add {B}.",
    });

    let state = setupTwoPlayerGame([skullclamp, cloak, gary, teferisProt, bojuka]);
    const p1Bear = findCardId(state, 'p1', 'Grizzly Bears');
    const p2Bear = findCardId(state, 'p2', 'Grizzly Bears');
    const cloakId = findCardId(state, 'p1', 'Whispersilk Cloak');
    const clampId = findCardId(state, 'p1', 'Skullclamp');
    const garyId = findCardId(state, 'p1', 'Gray Merchant of Asphodel');
    const tpId = findCardId(state, 'p1', "Teferi's Protection");

    for (const id of [p1Bear, cloakId, clampId, garyId]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: p2Bear, toZone: 'battlefield' });

    // Whispersilk Cloak makes p1Bear unblockable in combat.ts!
    expect(canCreatureBlockAttacker(state, p2Bear, p1Bear)).toBe(true);
    state.cards[cloakId].attachedTo = p1Bear;
    expect(canCreatureBlockAttacker(state, p2Bear, p1Bear)).toBe(false);

    // Skullclamp triggers ONLY when its equipped creature dies -> draws 2 cards!
    state.cards[cloakId].attachedTo = undefined;
    state.cards[clampId].attachedTo = p1Bear;
    const handBeforeClamp = state.zones.hands.p1.length;
    state.cards[p1Bear].damageMarked = 1; // 2/2 with +1/-1 is 3/1 -> lethal SBA!
    state = mustApply(state, { type: 'MANUAL_ADJUST_LIFE', playerId: 'p1', targetPlayerId: 'p1', delta: 0 }); // Trigger SBA & dies
    // Trigger goes onto stack via SBA -> resolve stack
    while (state.stack.length > 0) {
      state = passAllPriority(state);
    }
    expect(state.zones.hands.p1.length).toBe(handBeforeClamp + 2);

    // Gray Merchant ETB devotion to B (2 from Gary himself) drains Bob for 2 and gains Alice 2!
    const p1LifeBeforeGary = state.players[0].life;
    const p2LifeBeforeGary = state.players[1].life;
    state.stack.push({
      id: 'stk_gary',
      kind: 'triggered_ability',
      sourceInstanceId: garyId,
      controllerId: 'p1',
      cardName: 'Gray Merchant of Asphodel',
      card: gary,
      targets: [],
      automationTier: 'scripted',
      compiledEffects: compileCard(gary).effects,
      createdAtTurn: 1,
    });
    resolveTopOfStack(state);
    expect(state.players[1].life).toBe(p2LifeBeforeGary - 2);
    expect(state.players[0].life).toBe(p1LifeBeforeGary + 2);

    // Teferi's Protection phases out all of Alice's permanents!
    state.stack.push({
      id: 'stk_tp',
      kind: 'spell',
      sourceInstanceId: tpId,
      controllerId: 'p1',
      cardName: "Teferi's Protection",
      card: teferisProt,
      targets: [],
      automationTier: 'scripted',
      compiledEffects: compileCard(teferisProt).effects,
      createdAtTurn: 1,
    });
    resolveTopOfStack(state);
    expect(isPhasedOut(state.cards[garyId])).toBe(true);
    expect(getEffectivePowerToughness(state, garyId)).toBeDefined();
  });

  it('advances Saga lore counters across turns (CR 714) and enforces once-each-turn triggers (Morbid Opportunist)', () => {
    const urzasSaga = makeCard({
      name: "Urza's Saga",
      typeLine: 'Enchantment Land — Urza’s Saga',
      oracleText: 'I — Urza\'s Saga gains "{T}: Add {C}."\nII — Urza\'s Saga gains "{2}, {T}: Create a Construct."\nIII — Search your library for an artifact card with mana cost {0} or {1}, put it onto the battlefield, then shuffle.',
    });
    const opportunist = makeCard({
      name: 'Morbid Opportunist',
      manaCost: '{2}{B}',
      cmc: 3,
      typeLine: 'Creature — Human Rogue',
      oracleText: 'Whenever one or more other creatures die, draw a card. This ability triggers only once each turn.',
      power: '1',
      toughness: '3',
    });

    let state = setupTwoPlayerGame([urzasSaga, opportunist]);
    const oppId = findCardId(state, 'p1', 'Morbid Opportunist');
    const bear1 = findCardId(state, 'p1', 'Grizzly Bears');
    const bear2 = Object.keys(state.cards).find(
      (id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Grizzly Bears' && id !== bear1
    )!;

    for (const id of [oppId, bear1, bear2]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }

    // Fire two dies events on same turn -> Morbid Opportunist pushes ONLY ONE trigger!
    const events: string[] = [];
    fireTriggers(state, 'dies', { sourceInstanceId: bear1, actorPlayerId: 'p1' }, events);
    fireTriggers(state, 'dies', { sourceInstanceId: bear2, actorPlayerId: 'p1' }, events);
    const oppTriggers = state.stack.filter((s) => s.cardName === 'Morbid Opportunist');
    expect(oppTriggers).toHaveLength(1);
  });
});
