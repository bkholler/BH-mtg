import { describe, expect, it } from 'vitest';
import type { CardData, CompiledCardEffect, StackItem } from '@/types';
import { getEffectiveKeywords, getEffectivePowerToughness } from '../cardUtils';
import { getRequiredTargetKind, resolveTopOfStack } from '../effects';
import { createGame } from '../reducer';
import { getScriptedStapleNames } from '../staples';
import {
  EXTRA_SCRIPTED_STAPLE_NAMES,
  getExtraScriptedStapleEffects,
  getExtraScriptedStapleTier,
} from '../staplesExtra';
import {
  advanceToStep,
  assertCardConservationInvariants,
  CARDS,
  keepAllHands,
  makeCard,
  makeSimpleDeck,
  mustApply,
} from './testHelpers';

const VALID_TIMINGS = new Set([
  'spell_resolution',
  'activated',
  'triggered',
  'static',
  'mana_ability',
]);

const VALID_TIERS = new Set(['scripted', 'compiled', 'partial', 'manual']);

const VALID_TRIGGERS = new Set([
  'etb',
  'dies',
  'leaves_battlefield',
  'attacks',
  'deals_combat_damage_to_player',
  'upkeep',
  'end_step',
  'cast_spell',
  'landfall',
  'draw_card',
  'gain_life',
]);

const VALID_ACTION_TYPES = new Set([
  'draw',
  'gain_life',
  'lose_life',
  'deal_damage',
  'destroy',
  'exile',
  'bounce',
  'counter_spell',
  'add_mana',
  'ramp_basic_land',
  'search_library',
  'create_token',
  'add_counters',
  'pump_until_eot',
  'scry',
  'surveil',
  'mill',
  'discard',
  'reanimate',
  'tap_or_untap',
  'sacrifice',
  'equip',
  'static_anthem',
  'extra_land_drop',
  'scripted_handler',
  'manual_fallback',
]);

function lookupByName(name: string): CompiledCardEffect[] {
  const card = makeCard({ name });
  const effects = getExtraScriptedStapleEffects(card);
  if (!effects) {
    throw new Error(`Expected extra staple effects for "${name}", got null.`);
  }
  return effects;
}

function makeTestGame(extraP1Cards: CardData[] = [], extraP2Cards: CardData[] = []) {
  const p1Deck = makeSimpleDeck('P1StaplesExp', CARDS.aesi, [
    { card: CARDS.plains, quantity: 6 },
    { card: CARDS.island, quantity: 6 },
    { card: CARDS.swamp, quantity: 6 },
    { card: CARDS.mountain, quantity: 6 },
    { card: CARDS.forest, quantity: 6 },
    ...extraP1Cards.map((card) => ({ card, quantity: 1 })),
  ]);
  const p2Deck = makeSimpleDeck('P2StaplesExp', CARDS.aurelia, [
    { card: CARDS.plains, quantity: 8 },
    { card: CARDS.forest, quantity: 8 },
    { card: CARDS.serraAngel, quantity: 2 },
    { card: CARDS.grizzlyBears, quantity: 2 },
    { card: CARDS.solRing, quantity: 1 },
    ...extraP2Cards.map((card) => ({ card, quantity: 1 })),
  ]);

  let state = createGame({
    players: [
      { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
      { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
    ],
    rngSeed: 9001,
  });
  state = keepAllHands(state);
  state = advanceToStep(state, 'precombat_main', 1);
  return state;
}

function pushAndResolveEffect(
  state: ReturnType<typeof makeTestGame>,
  opts: {
    kind: StackItem['kind'];
    controllerId: string;
    cardName: string;
    sourceInstanceId?: string;
    card?: CardData;
    targets?: StackItem['targets'];
    effects: CompiledCardEffect[];
  }
) {
  const stackItem: StackItem = {
    id: `stk_test_${state.actionSequence}_${state.stack.length + 1}`,
    kind: opts.kind,
    sourceInstanceId: opts.sourceInstanceId ?? 'synthetic_source',
    controllerId: opts.controllerId,
    cardName: opts.cardName,
    card: opts.card,
    targets: opts.targets ?? [],
    automationTier: getExtraScriptedStapleTier(opts.effects),
    compiledEffects: opts.effects,
    createdAtTurn: state.turnNumber,
  };
  state.stack.push(stackItem);
  return resolveTopOfStack(state);
}

describe('Expanded Commander Staples Registry (staplesExtra.ts)', () => {
  it('registers 120+ unique cards with zero duplicates and zero collisions against staples.ts', () => {
    expect(EXTRA_SCRIPTED_STAPLE_NAMES.length).toBeGreaterThanOrEqual(120);
    expect(EXTRA_SCRIPTED_STAPLE_NAMES.length).toBe(176);

    const extraLowerSet = new Set<string>();
    for (const name of EXTRA_SCRIPTED_STAPLE_NAMES) {
      const lower = name.trim().toLowerCase();
      expect(extraLowerSet.has(lower), `Duplicate extra staple entry: "${name}"`).toBe(false);
      extraLowerSet.add(lower);
    }

    const coreLowerSet = new Set(getScriptedStapleNames().map((n) => n.trim().toLowerCase()));
    const collisions = EXTRA_SCRIPTED_STAPLE_NAMES.filter((name) =>
      coreLowerSet.has(name.trim().toLowerCase())
    );
    expect(collisions).toEqual([]);
  });

  it('validates every registered card produces well-formed, schema-compliant CompiledCardEffect[] with unique IDs and honest tiers', () => {
    const seenEffectIds = new Set<string>();

    for (const name of EXTRA_SCRIPTED_STAPLE_NAMES) {
      const effects = getExtraScriptedStapleEffects(makeCard({ name }));
      expect(effects, `Missing lookup for "${name}"`).not.toBeNull();
      expect(effects!.length, `Empty effects for "${name}"`).toBeGreaterThan(0);

      // Lookup must be case-insensitive, trim whitespace, normalize curly apostrophes, and return fresh objects
      const upper = getExtraScriptedStapleEffects(makeCard({ name: `  ${name.toUpperCase()}  ` }));
      expect(upper).toEqual(effects);
      expect(upper).not.toBe(effects);

      if (name.includes("'")) {
        const curly = getExtraScriptedStapleEffects(makeCard({ name: name.replace(/'/g, '’') }));
        expect(curly).toEqual(effects);
      }

      for (const eff of effects!) {
        expect(eff.id.trim().length).toBeGreaterThan(0);
        expect(seenEffectIds.has(eff.id), `Duplicate effect id "${eff.id}" on "${name}"`).toBe(false);
        seenEffectIds.add(eff.id);

        expect(VALID_TIMINGS.has(eff.timing), `Invalid timing "${eff.timing}" on "${name}"`).toBe(true);
        expect(VALID_TIERS.has(eff.tier), `Invalid tier "${eff.tier}" on "${name}"`).toBe(true);
        expect(eff.description.trim().length).toBeGreaterThan(0);
        expect(eff.actions.length, `No actions on "${name}" (${eff.id})`).toBeGreaterThan(0);

        if (eff.trigger !== undefined) {
          expect(eff.timing, `Trigger set on non-triggered effect "${eff.id}"`).toBe('triggered');
          expect(VALID_TRIGGERS.has(eff.trigger), `Invalid trigger "${eff.trigger}" on "${name}"`).toBe(true);
        }

        const hasManualFallback = eff.actions.some((a) => a.type === 'manual_fallback');
        if (eff.tier === 'scripted') {
          expect(
            hasManualFallback,
            `Effect "${eff.id}" on "${name}" claims tier 'scripted' while containing manual_fallback`
          ).toBe(false);
        }
        if (eff.tier === 'manual') {
          expect(
            hasManualFallback,
            `Effect "${eff.id}" on "${name}" claims tier 'manual' without a manual_fallback`
          ).toBe(true);
        }

        for (const act of eff.actions) {
          expect(VALID_ACTION_TYPES.has(act.type), `Invalid action type "${act.type}" on "${name}"`).toBe(true);
          // Never emit unhandled scripted_handler IDs in staplesExtra.ts
          expect(
            act.type === 'scripted_handler',
            `Unexpected scripted_handler on "${name}" (${eff.id})`
          ).toBe(false);
        }

        // Prevent scry+draw synchronous card-duplication hazard (scry opens pendingChoice before draw)
        const hasScry = eff.actions.some((a) => a.type === 'scry');
        const hasDraw = eff.actions.some((a) => a.type === 'draw');
        expect(
          hasScry && hasDraw,
          `Effect "${eff.id}" on "${name}" combines scry and draw in the same action list`
        ).toBe(false);
      }
    }

    // Unregistered card cleanly returns null
    expect(getExtraScriptedStapleEffects(makeCard({ name: 'Nonexistent Custom Card XYZ' }))).toBeNull();
  });

  describe('Category 1 — Lands & Mana Fixing', () => {
    it('encodes all 10 Fetchlands with {T}, Pay 1 life, Sacrifice cost and untapped nonbasic-compatible land search', () => {
      const expectedFetches: Array<[string, string, string]> = [
        ['Flooded Strand', 'Plains', 'Island'],
        ['Polluted Delta', 'Island', 'Swamp'],
        ['Bloodstained Mire', 'Swamp', 'Mountain'],
        ['Wooded Foothills', 'Mountain', 'Forest'],
        ['Windswept Heath', 'Forest', 'Plains'],
        ['Marsh Flats', 'Plains', 'Swamp'],
        ['Scalding Tarn', 'Island', 'Mountain'],
        ['Verdant Catacombs', 'Swamp', 'Forest'],
        ['Arid Mesa', 'Mountain', 'Plains'],
        ['Misty Rainforest', 'Forest', 'Island'],
      ];

      for (const [name, typeA, typeB] of expectedFetches) {
        const effects = lookupByName(name);
        expect(effects).toHaveLength(1);
        const eff = effects[0];
        expect(eff.timing).toBe('activated');
        expect(eff.activationCost).toEqual({ tap: true, life: 1, sacrificeSelf: true });
        expect(eff.tier).toBe('partial');
        expect(eff.description).toContain(`${typeA} or ${typeB}`);
        expect(eff.actions[0]).toEqual({
          type: 'search_library',
          filter: 'land',
          toZone: 'battlefield',
          tapped: false,
          reveal: false,
        });
      }

      // Runtime check: resolving Flooded Strand opens a tutor choice that includes nonbasic Shocklands!
      const hallowedFountain = makeCard({
        name: 'Hallowed Fountain',
        typeLine: 'Land — Plains Island',
        oracleText: "({T}: Add {W} or {U}.)\nAs Hallowed Fountain enters, you may pay 2 life. If you don't, it enters tapped.",
        colorIdentity: ['W', 'U'],
        producedMana: ['W', 'U'],
      });
      const state = makeTestGame([hallowedFountain]);
      const hfId = Object.keys(state.cards).find(
        (id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Hallowed Fountain'
      )!;
      const moved = mustApply(state, {
        type: 'MANUAL_MOVE_CARD',
        playerId: 'p1',
        instanceId: hfId,
        toZone: 'library',
      });

      const res = pushAndResolveEffect(moved, {
        kind: 'activated_ability',
        controllerId: 'p1',
        cardName: 'Flooded Strand',
        effects: lookupByName('Flooded Strand'),
      });
      expect(moved.pendingChoice?.kind).toBe('tutor');
      expect(moved.pendingChoice?.candidateInstanceIds).toContain(hfId);
      expect(res.manualAssistNeeded?.oracleText).toContain('Plains or Island');
    });

    it('encodes all 10 Shocklands with exact color pairs and explicit 2-life / enters-tapped clause', () => {
      const expectedShocks: Array<[string, [string, string]]> = [
        ['Hallowed Fountain', ['W', 'U']],
        ['Watery Grave', ['U', 'B']],
        ['Blood Crypt', ['B', 'R']],
        ['Stomping Ground', ['R', 'G']],
        ['Temple Garden', ['G', 'W']],
        ['Godless Shrine', ['W', 'B']],
        ['Steam Vents', ['U', 'R']],
        ['Overgrown Tomb', ['B', 'G']],
        ['Sacred Foundry', ['R', 'W']],
        ['Breeding Pool', ['G', 'U']],
      ];

      for (const [name, colors] of expectedShocks) {
        const effects = lookupByName(name);
        expect(effects).toHaveLength(2);
        expect(effects[0].timing).toBe('mana_ability');
        expect(effects[0].activationCost).toEqual({ tap: true });
        expect(effects[0].actions[0]).toEqual({ type: 'add_mana', colors, amount: 1 });
        expect(effects[0].tier).toBe('scripted');

        expect(effects[1].timing).toBe('static');
        expect(effects[1].tier).toBe('partial');
        expect(effects[1].description).toContain('pay 2 life');
        expect(effects[1].description).toContain('enters tapped');
      }
    });

    it('accurately captures Ancient Tomb 2 damage + {C}{C}, Mana Confluence life cost, City of Brass tapped trigger, and Vault of the Archangel', () => {
      const tomb = lookupByName('Ancient Tomb');
      expect(tomb).toHaveLength(1);
      expect(tomb[0].timing).toBe('mana_ability');
      expect(tomb[0].activationCost).toEqual({ tap: true }); // Damage on resolution, NOT life cost!
      expect(tomb[0].actions[0]).toEqual({ type: 'add_mana', colors: ['C'], amount: 2 });
      expect(tomb[0].actions[1]).toEqual({ type: 'lose_life', amount: 2, target: 'self' });
      expect(tomb[0].tier).toBe('partial');

      // Executing Ancient Tomb adds {C}{C} and drops controller life by 2
      const state = makeTestGame();
      pushAndResolveEffect(state, {
        kind: 'activated_ability',
        controllerId: 'p1',
        cardName: 'Ancient Tomb',
        effects: tomb,
      });
      expect(state.players[0].manaPool.C).toBe(2);
      expect(state.players[0].life).toBe(38);

      const confluence = lookupByName('Mana Confluence');
      expect(confluence[0].activationCost).toEqual({ tap: true, life: 1 });
      expect(confluence[0].actions[0]).toMatchObject({ type: 'add_mana', amount: 1, anyColor: true });

      const city = lookupByName('City of Brass');
      expect(city).toHaveLength(2);
      expect(city[0].timing).toBe('mana_ability');
      expect(city[1].timing).toBe('triggered');
      expect(city[1].actions[0]).toEqual({ type: 'lose_life', amount: 1, target: 'self' });

      // Vault of the Archangel grants Deathtouch + Lifelink to own creatures until EOT
      const bear = makeCard({
        name: 'Test Bear',
        typeLine: 'Creature — Bear',
        power: '2',
        toughness: '2',
      });
      const vState = makeTestGame([bear]);
      const bearId = Object.keys(vState.cards).find((id) => vState.cards[id].card.name === 'Test Bear')!;
      const vState2 = mustApply(vState, {
        type: 'MANUAL_MOVE_CARD',
        playerId: 'p1',
        instanceId: bearId,
        toZone: 'battlefield',
      });
      const vault = lookupByName('Vault of the Archangel');
      expect(vault[1].activationCost).toEqual({ mana: '{2}{W}{B}', tap: true });
      expect(vault[1].tier).toBe('scripted');
      pushAndResolveEffect(vState2, {
        kind: 'activated_ability',
        controllerId: 'p1',
        cardName: 'Vault of the Archangel',
        effects: [vault[1]],
      });
      const kws = getEffectiveKeywords(vState2, bearId);
      expect(kws).toContain('Deathtouch');
      expect(kws).toContain('Lifelink');
    });
  });

  describe('Category 2 — Ramp & Mana Rocks/Dorks', () => {
    it('executes Burnished Hart, Explosive Vegetation, Harrow (untapped + land sac), and validates mana dork/rock rules', () => {
      // Commander's Sphere: sacrifice ability does NOT require tapping!
      const sphere = lookupByName("Commander's Sphere");
      expect(sphere[1].activationCost).toEqual({ sacrificeSelf: true });
      expect(sphere[1].tier).toBe('scripted');

      // Burnished Hart: {3}, Sacrifice (NO tap!) ramps 2 basic lands tapped
      const hart = lookupByName('Burnished Hart');
      expect(hart[0].activationCost).toEqual({ mana: '{3}', sacrificeSelf: true });
      expect(hart[0].tier).toBe('scripted');

      const state = makeTestGame();
      const bfBefore = state.zones.battlefield.length;
      pushAndResolveEffect(state, {
        kind: 'activated_ability',
        controllerId: 'p1',
        cardName: 'Burnished Hart',
        effects: hart,
      });
      expect(state.zones.battlefield.length).toBe(bfBefore + 2);
      const newlyRamped = state.zones.battlefield.slice(bfBefore).map((id) => state.cards[id]);
      expect(newlyRamped.every((c) => c.tapped)).toBe(true);

      // Harrow: sacrifices 1 land and ramps 2 basic lands UNTAPPED
      const harrow = lookupByName('Harrow');
      expect(harrow[0].tier).toBe('partial');
      const bfBeforeHarrow = state.zones.battlefield.length;
      pushAndResolveEffect(state, {
        kind: 'spell',
        controllerId: 'p1',
        cardName: 'Harrow',
        card: makeCard({ name: 'Harrow', typeLine: 'Instant', manaCost: '{2}{G}', cmc: 3 }),
        effects: harrow,
      });
      // -1 sacrificed + 2 ramped = net +1 land, and the 2 newly entered lands are UNTAPPED
      expect(state.zones.battlefield.length).toBe(bfBeforeHarrow + 1);
      const harrowEntered = state.zones.battlefield.slice(-2).map((id) => state.cards[id]);
      expect(harrowEntered.every((c) => !c.tapped)).toBe(true);

      // Elves of Deep Shadow includes 1 self-damage, Noble/Ignoble Hierarch have exact Bant/Jund colors
      const eods = lookupByName('Elves of Deep Shadow');
      expect(eods[0].actions[0]).toEqual({ type: 'add_mana', colors: ['B'], amount: 1 });
      expect(eods[0].actions[1]).toEqual({ type: 'lose_life', amount: 1, target: 'self' });
      expect(eods[0].tier).toBe('partial');

      expect(lookupByName('Noble Hierarch')[0].actions[0]).toEqual({
        type: 'add_mana',
        colors: ['G', 'W', 'U'],
        amount: 1,
      });
      expect(lookupByName('Ignoble Hierarch')[0].actions[0]).toEqual({
        type: 'add_mana',
        colors: ['B', 'R', 'G'],
        amount: 1,
      });

      // Azusa gives +2 land drops, Exploration gives +1, Mirari's Wake gives +1/+1 own_creatures anthem
      expect(lookupByName('Azusa, Lost but Seeking')[0].actions[0]).toEqual({
        type: 'extra_land_drop',
        amount: 2,
      });
      expect(lookupByName('Exploration')[0].actions[0]).toEqual({
        type: 'extra_land_drop',
        amount: 1,
      });
      expect(lookupByName("Mirari's Wake")[0].actions[0]).toEqual({
        type: 'static_anthem',
        powerMod: 1,
        toughnessMod: 1,
        scope: 'own_creatures',
      });
    });
  });

  describe('Category 3 — Interaction, Countermagic, Protection & Wipes', () => {
    it('executes Anguished Unmaking (exile nonland + lose 3 life), Infernal Grasp (destroy + lose 2 life), Lightning Bolt, and Damnation', () => {
      const state = makeTestGame();
      const p2SolId = Object.keys(state.cards).find(
        (id) => state.cards[id].ownerId === 'p2' && state.cards[id].card.name === 'Sol Ring'
      )!;
      const p2AngelId = Object.keys(state.cards).find(
        (id) => state.cards[id].ownerId === 'p2' && state.cards[id].card.name === 'Serra Angel'
      )!;
      const p2BearId = Object.keys(state.cards).find(
        (id) => state.cards[id].ownerId === 'p2' && state.cards[id].card.name === 'Grizzly Bears'
      )!;

      let s = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: p2SolId, toZone: 'battlefield' });
      s = mustApply(s, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: p2AngelId, toZone: 'battlefield' });
      s = mustApply(s, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: p2BearId, toZone: 'battlefield' });

      // Anguished Unmaking exiles Sol Ring and costs p1 3 life
      const anguished = lookupByName('Anguished Unmaking');
      expect(getRequiredTargetKind(anguished)).toBe('nonland_permanent');
      expect(anguished[0].tier).toBe('scripted');
      pushAndResolveEffect(s, {
        kind: 'spell',
        controllerId: 'p1',
        cardName: 'Anguished Unmaking',
        card: makeCard({ name: 'Anguished Unmaking', typeLine: 'Instant', manaCost: '{1}{W}{B}', cmc: 3 }),
        targets: [{ type: 'card', instanceId: p2SolId }],
        effects: anguished,
      });
      expect(s.zones.exile).toContain(p2SolId);
      expect(s.players[0].life).toBe(37);

      // Infernal Grasp destroys Serra Angel and costs p1 2 life (37 -> 35)
      const grasp = lookupByName('Infernal Grasp');
      expect(getRequiredTargetKind(grasp)).toBe('creature');
      expect(grasp[0].tier).toBe('scripted');
      pushAndResolveEffect(s, {
        kind: 'spell',
        controllerId: 'p1',
        cardName: 'Infernal Grasp',
        card: makeCard({ name: 'Infernal Grasp', typeLine: 'Instant', manaCost: '{1}{B}', cmc: 2 }),
        targets: [{ type: 'card', instanceId: p2AngelId }],
        effects: grasp,
      });
      expect(s.zones.graveyards.p2).toContain(p2AngelId);
      expect(s.players[0].life).toBe(35);

      // Lightning Bolt deals 3 damage to Bob (40 -> 37)
      const bolt = lookupByName('Lightning Bolt');
      expect(getRequiredTargetKind(bolt)).toBe('any');
      pushAndResolveEffect(s, {
        kind: 'spell',
        controllerId: 'p1',
        cardName: 'Lightning Bolt',
        card: makeCard({ name: 'Lightning Bolt', typeLine: 'Instant', manaCost: '{R}', cmc: 1 }),
        targets: [{ type: 'player', playerId: 'p2' }],
        effects: bolt,
      });
      expect(s.players[1].life).toBe(37);

      // Damnation destroys remaining creatures symmetrically
      const damnation = lookupByName('Damnation');
      expect(damnation[0].tier).toBe('scripted');
      pushAndResolveEffect(s, {
        kind: 'spell',
        controllerId: 'p1',
        cardName: 'Damnation',
        card: makeCard({ name: 'Damnation', typeLine: 'Sorcery', manaCost: '{2}{B}{B}', cmc: 4 }),
        effects: damnation,
      });
      expect(s.zones.graveyards.p2).toContain(p2BearId);
    });

    it('handles Swan Song, Toxic Deluge, Vandalblast, Pongify, Rapid Hybridization, and Force of Negation without misrepresenting MTG rules', () => {
      // Swan Song: counters noncreature spell, warns on enchantment/instant/sorcery restriction + 2/2 blue Bird for controller (NOT caster!)
      const state = makeTestGame();
      const oppSpell = makeCard({
        name: 'Rhystic Study',
        typeLine: 'Enchantment',
        manaCost: '{2}{U}',
        cmc: 3,
      });
      state.stack.push({
        id: 'stk_opp_rhystic',
        kind: 'spell',
        sourceInstanceId: 'opp_rhystic_inst',
        controllerId: 'p2',
        cardName: 'Rhystic Study',
        card: oppSpell,
        targets: [],
        automationTier: 'scripted',
        createdAtTurn: 1,
      });

      const swan = lookupByName('Swan Song');
      expect(swan[0].tier).toBe('partial');
      expect(swan[0].actions.some((a) => a.type === 'create_token')).toBe(false); // Never gives Bird to caster!
      const swanRes = pushAndResolveEffect(state, {
        kind: 'spell',
        controllerId: 'p1',
        cardName: 'Swan Song',
        card: makeCard({ name: 'Swan Song', typeLine: 'Instant', manaCost: '{U}', cmc: 1 }),
        targets: [{ type: 'stack', stackItemId: 'stk_opp_rhystic' }],
        effects: swan,
      });
      expect(state.stack).toHaveLength(0);
      expect(swanRes.manualAssistNeeded?.oracleText).toContain('2/2 blue Bird creature token with flying');
      expect(swanRes.manualAssistNeeded?.oracleText).toContain('enchantment, instant, or sorcery');
      // Verify Alice (caster) did NOT erroneously receive a Bird token
      expect(
        state.zones.battlefield.some((id) => state.cards[id].card.name === 'Bird' && state.cards[id].controllerId === 'p1')
      ).toBe(false);

      // Toxic Deluge: NEVER destroys; explicitly models pay X life + symmetric -X/-X bypassing indestructible
      const deluge = lookupByName('Toxic Deluge');
      expect(deluge[0].tier).toBe('manual');
      expect(deluge[0].actions.some((a) => a.type === 'destroy')).toBe(false);
      expect(deluge[0].description).toContain('pay X life');
      expect(deluge[0].description).toContain('-X/-X');

      // Vandalblast: asymmetric (never uses symmetric all_artifacts)
      const vandal = lookupByName('Vandalblast');
      expect(vandal[0].actions.some((a) => a.type === 'destroy' && a.target === 'all_artifacts')).toBe(false);
      expect(vandal[0].description).toContain("don't control");

      // Pongify (3/3 green Ape) & Rapid Hybridization (3/3 green Frog Lizard) never grant token to caster
      const pongify = lookupByName('Pongify');
      expect(pongify[0].tier).toBe('partial');
      expect(pongify[0].actions.some((a) => a.type === 'create_token')).toBe(false);
      expect(pongify[0].description).toContain('3/3 green Ape');

      const rapid = lookupByName('Rapid Hybridization');
      expect(rapid[0].tier).toBe('partial');
      expect(rapid[0].actions.some((a) => a.type === 'create_token')).toBe(false);
      expect(rapid[0].description).toContain('3/3 green Frog Lizard');

      // Force of Negation notes non-turn free cast and exile replacement
      const fon = lookupByName('Force of Negation');
      expect(fon[0].tier).toBe('partial');
      expect(fon[0].description).toContain("not your turn");
      expect(fon[0].description).toContain('exile it instead');
    });
  });

  describe('Category 4 — Draw, Tutors, Graveyard & Wincons', () => {
    it('executes Phyrexian Arena, Sign in Blood (targeting opponent), Vampiric Tutor (top + 2 life loss), Reanimate (any GY + MV life loss Assist), and Grave Titan', () => {
      const state = makeTestGame();

      // Phyrexian Arena upkeep trigger: draw 1 + lose 1 life
      const arena = lookupByName('Phyrexian Arena');
      expect(arena[0].trigger).toBe('upkeep');
      expect(arena[0].tier).toBe('scripted');
      const handBeforeArena = state.zones.hands.p1.length;
      pushAndResolveEffect(state, {
        kind: 'triggered_ability',
        controllerId: 'p1',
        cardName: 'Phyrexian Arena',
        effects: arena,
      });
      expect(state.zones.hands.p1.length).toBe(handBeforeArena + 1);
      expect(state.players[0].life).toBe(39);

      // Sign in Blood targeting opponent Bob: Bob draws 2 and Bob loses 2 life!
      const signInBlood = lookupByName('Sign in Blood');
      const p2HandBefore = state.zones.hands.p2.length;
      pushAndResolveEffect(state, {
        kind: 'spell',
        controllerId: 'p1',
        cardName: 'Sign in Blood',
        card: makeCard({ name: 'Sign in Blood', typeLine: 'Sorcery', manaCost: '{B}{B}', cmc: 2 }),
        targets: [{ type: 'player', playerId: 'p2' }],
        effects: signInBlood,
      });
      expect(state.zones.hands.p2.length).toBe(p2HandBefore + 2);
      expect(state.players[1].life).toBe(38);

      // Vampiric Tutor: top_of_library tutor choice + lose 2 life (39 -> 37)
      const vampTutor = lookupByName('Vampiric Tutor');
      expect(vampTutor[0].tier).toBe('scripted');
      expect(vampTutor[0].actions[0]).toEqual({
        type: 'search_library',
        filter: 'any',
        toZone: 'top_of_library',
        reveal: false,
      });
      pushAndResolveEffect(state, {
        kind: 'spell',
        controllerId: 'p1',
        cardName: 'Vampiric Tutor',
        card: makeCard({ name: 'Vampiric Tutor', typeLine: 'Instant', manaCost: '{B}', cmc: 1 }),
        effects: vampTutor,
      });
      expect(state.pendingChoice?.kind).toBe('tutor');
      expect(state.players[0].life).toBe(37);
      state.pendingChoice = null;

      // Reanimate: returns creature from OPPONENT's graveyard under p1's control + surfaces MV life-loss Assist
      const p2AngelId = Object.keys(state.cards).find(
        (id) => state.cards[id].ownerId === 'p2' && state.cards[id].card.name === 'Serra Angel'
      )!;
      const s2 = mustApply(state, {
        type: 'MANUAL_MOVE_CARD',
        playerId: 'p2',
        instanceId: p2AngelId,
        toZone: 'graveyard',
      });
      const reanimate = lookupByName('Reanimate');
      expect(reanimate[0].tier).toBe('partial');
      const reanRes = pushAndResolveEffect(s2, {
        kind: 'spell',
        controllerId: 'p1',
        cardName: 'Reanimate',
        card: makeCard({ name: 'Reanimate', typeLine: 'Sorcery', manaCost: '{B}', cmc: 1 }),
        targets: [{ type: 'card', instanceId: p2AngelId }],
        effects: reanimate,
      });
      expect(s2.zones.battlefield).toContain(p2AngelId);
      expect(s2.cards[p2AngelId].controllerId).toBe('p1');
      expect(reanRes.manualAssistNeeded?.oracleText).toContain('mana value');

      // Grave Titan ETB creates two 2/2 black Zombie tokens
      const graveTitan = lookupByName('Grave Titan');
      expect(graveTitan).toHaveLength(2);
      expect(graveTitan[0].trigger).toBe('etb');
      expect(graveTitan[1].trigger).toBe('attacks');
      pushAndResolveEffect(s2, {
        kind: 'triggered_ability',
        controllerId: 'p1',
        cardName: 'Grave Titan',
        effects: [graveTitan[0]],
      });
      const zombies = s2.zones.battlefield
        .map((id) => s2.cards[id])
        .filter((c) => c.isToken && c.card.name === 'Zombie' && c.controllerId === 'p1');
      expect(zombies).toHaveLength(2);
      expect(zombies[0].card.colors).toEqual(['B']);
      expect(getEffectivePowerToughness(s2, zombies[0].instanceId)).toMatchObject({ power: 2, toughness: 2 });
    });

    it('differentiates Blood Artist vs Zulaport Cutthroat, prevents Impact Tremors/Consecrated Sphinx false self-triggers, and models altars/doublers accurately', () => {
      // Blood Artist targets a single player; Zulaport Cutthroat drains each opponent
      const bloodArtist = lookupByName('Blood Artist');
      expect(bloodArtist[0].trigger).toBe('dies');
      expect(bloodArtist[0].actions[0]).toEqual({ type: 'lose_life', amount: 1, target: 'target_player' });
      expect(bloodArtist[0].actions[1]).toEqual({ type: 'gain_life', amount: 1, target: 'self' });
      expect(bloodArtist[0].tier).toBe('partial');

      const zulaport = lookupByName('Zulaport Cutthroat');
      expect(zulaport[0].trigger).toBe('dies');
      expect(zulaport[0].actions[0]).toEqual({ type: 'lose_life', amount: 1, target: 'each_opponent' });
      expect(zulaport[0].actions[1]).toEqual({ type: 'gain_life', amount: 1, target: 'self' });

      // Impact Tremors & Purphoros & Consecrated Sphinx must NOT attach self-only trigger hooks that misfire
      const impact = lookupByName('Impact Tremors');
      expect(impact[0].timing).toBe('triggered');
      expect(impact[0].trigger).toBeUndefined();
      expect(impact[0].description).toContain('1 damage to each opponent');

      const purphoros = lookupByName('Purphoros, God of the Forge');
      expect(purphoros[1].timing).toBe('triggered');
      expect(purphoros[1].trigger).toBeUndefined();
      expect(purphoros[2].timing).toBe('activated');
      expect(purphoros[2].activationCost).toEqual({ mana: '{2}{R}' });
      expect(purphoros[2].actions[0]).toEqual({
        type: 'pump_until_eot',
        power: 1,
        toughness: 0,
        target: 'all_own_creatures',
      });

      const sphinx = lookupByName('Consecrated Sphinx');
      expect(sphinx[0].timing).toBe('triggered');
      expect(sphinx[0].trigger).toBeUndefined(); // Prevents infinite self-draw loop in current fireTriggers!

      // Altars & Viscera Seer must NOT grant free mana/scry when controlling 0 creatures
      expect(lookupByName("Ashnod's Altar")[0].actions.some((a) => a.type === 'add_mana')).toBe(false);
      expect(lookupByName('Phyrexian Altar')[0].actions.some((a) => a.type === 'add_mana')).toBe(false);
      expect(lookupByName('Viscera Seer')[0].actions.some((a) => a.type === 'scry')).toBe(false);

      // Ponder is NOT misrepresented as Scry 3
      expect(lookupByName('Ponder')[0].actions.some((a) => a.type === 'scry')).toBe(false);

      // Doubling Season explicitly distinguishes effects from loyalty activation costs
      const ds = lookupByName('Doubling Season');
      expect(ds).toHaveLength(2);
      expect(ds[1].actions[0]).toMatchObject({ type: 'manual_fallback' });
      if (ds[1].actions[0].type === 'manual_fallback') {
        expect(ds[1].actions[0].oracleText).toContain('NOT loyalty counters paid as activation costs');
      }
    });
  });

  describe('Category 5 — Iconic Commanders', () => {
    it('accurately models Atraxa, Krenko, Nekusar, Syr Konrad (each-player mill), Teysa Karlov, and all 5 Kenrith abilities', () => {
      // Atraxa end-step Proliferate
      const atraxa = lookupByName("Atraxa, Praetors' Voice");
      expect(atraxa[0].timing).toBe('triggered');
      expect(atraxa[0].trigger).toBe('end_step');
      expect(atraxa[0].description).toContain('proliferate');
      expect(atraxa[0].tier).toBe('partial');

      // Krenko: {T} dynamic Goblin count (never hardcoded to 1)
      const krenko = lookupByName('Krenko, Mob Boss');
      expect(krenko[0].timing).toBe('activated');
      expect(krenko[0].activationCost).toEqual({ tap: true });
      expect(krenko[0].actions.some((a) => a.type === 'create_token')).toBe(false);
      expect(krenko[0].description).toContain('X 1/1 red Goblin creature tokens');

      // Nekusar: both draw-step and opponent-draw triggers present without falsely firing on controller's own draws
      const nekusar = lookupByName('Nekusar, the Mindrazer');
      expect(nekusar).toHaveLength(2);
      expect(nekusar[0].timing).toBe('triggered');
      expect(nekusar[1].timing).toBe('triggered');
      expect(nekusar[1].trigger).toBeUndefined();
      expect(nekusar[1].description).toContain('1 damage to that player');

      // Teysa Karlov: does NOT grant vigilance/lifelink to nontoken creatures via own_creatures static_anthem
      const teysa = lookupByName('Teysa Karlov');
      expect(teysa.some((e) => e.actions.some((a) => a.type === 'static_anthem'))).toBe(false);
      expect(teysa[1].description).toContain('Creature tokens you control have vigilance and lifelink');

      // Syr Konrad {1}{B}: each player mills 1 card!
      const state = makeTestGame();
      const p1LibBefore = state.zones.libraries.p1.length;
      const p2LibBefore = state.zones.libraries.p2.length;
      const konrad = lookupByName('Syr Konrad, the Grim');
      expect(konrad[1].activationCost).toEqual({ mana: '{1}{B}' });
      expect(konrad[1].tier).toBe('scripted');
      pushAndResolveEffect(state, {
        kind: 'activated_ability',
        controllerId: 'p1',
        cardName: 'Syr Konrad, the Grim',
        effects: [konrad[1]],
      });
      expect(state.zones.libraries.p1.length).toBe(p1LibBefore - 1);
      expect(state.zones.libraries.p2.length).toBe(p2LibBefore - 1);

      // Kenrith, the Returned King: all 5 colored abilities verified!
      const kenrith = lookupByName('Kenrith, the Returned King');
      expect(kenrith).toHaveLength(5);
      expect(kenrith[0].activationCost).toEqual({ mana: '{R}' });
      expect(kenrith[0].tier).toBe('partial'); // Affects ALL creatures including opponents'
      expect(kenrith[1].activationCost).toEqual({ mana: '{1}{G}' });
      expect(kenrith[1].tier).toBe('scripted');
      expect(kenrith[2].activationCost).toEqual({ mana: '{2}{W}' });
      expect(kenrith[2].tier).toBe('scripted');
      expect(kenrith[3].activationCost).toEqual({ mana: '{3}{U}' });
      expect(kenrith[3].tier).toBe('scripted');
      expect(kenrith[4].activationCost).toEqual({ mana: '{4}{B}' });
      expect(kenrith[4].tier).toBe('partial'); // Returns under OWNER's control, not caster's!
      expect(kenrith[4].description).toContain("owner's control");

      // Execute Kenrith's {1}{G} (+1/+1 counter), {2}{W} (+5 life), and {3}{U} (draw 1)
      const p2AngelId = Object.keys(state.cards).find(
        (id) => state.cards[id].ownerId === 'p2' && state.cards[id].card.name === 'Serra Angel'
      )!;
      const kState = mustApply(state, {
        type: 'MANUAL_MOVE_CARD',
        playerId: 'p2',
        instanceId: p2AngelId,
        toZone: 'battlefield',
      });
      pushAndResolveEffect(kState, {
        kind: 'activated_ability',
        controllerId: 'p1',
        cardName: 'Kenrith, the Returned King',
        targets: [{ type: 'card', instanceId: p2AngelId }],
        effects: [kenrith[1]],
      });
      expect(kState.cards[p2AngelId].counters['+1/+1']).toBe(1);
      expect(getEffectivePowerToughness(kState, p2AngelId)).toMatchObject({ power: 5, toughness: 5 });

      const p2LifeBefore = kState.players[1].life;
      const p2HandBefore = kState.zones.hands.p2.length;
      pushAndResolveEffect(kState, {
        kind: 'activated_ability',
        controllerId: 'p1',
        cardName: 'Kenrith, the Returned King',
        targets: [{ type: 'player', playerId: 'p2' }],
        effects: [kenrith[2]],
      });
      pushAndResolveEffect(kState, {
        kind: 'activated_ability',
        controllerId: 'p1',
        cardName: 'Kenrith, the Returned King',
        targets: [{ type: 'player', playerId: 'p2' }],
        effects: [kenrith[3]],
      });
      expect(kState.players[1].life).toBe(p2LifeBefore + 5);
      expect(kState.zones.hands.p2.length).toBe(p2HandBefore + 1);
    });
  });

  it('verifies additional key staples (Skullclamp, Whispersilk Cloak, Heroic Intervention, Flawless Maneuver, Craterhoof Behemoth, Tutors, Animate Dead)', () => {
    const skullclamp = lookupByName('Skullclamp');
    expect(skullclamp[0].actions[0]).toEqual({
      type: 'static_anthem',
      powerMod: 1,
      toughnessMod: -1,
      scope: 'equipped_or_enchanted',
    });
    expect(skullclamp[1].activationCost).toEqual({ mana: '{1}' });
    expect(skullclamp[2].timing).toBe('triggered');
    expect(skullclamp[2].trigger).toBeUndefined(); // Equipped creature dies, NOT Skullclamp dying!

    const cloak = lookupByName('Whispersilk Cloak');
    expect(cloak[0].actions[0]).toEqual({
      type: 'static_anthem',
      powerMod: 0,
      toughnessMod: 0,
      keywords: ['Shroud'],
      scope: 'equipped_or_enchanted',
    });
    expect(cloak[0].tier).toBe('partial'); // Unblockable tracked via Assist
    expect(cloak[1].activationCost).toEqual({ mana: '{2}' });

    const animateDead = lookupByName('Animate Dead');
    expect(animateDead[0].trigger).toBe('etb');
    expect(animateDead[0].actions[0]).toEqual({
      type: 'reanimate',
      target: 'any_graveyard_creature',
      tapped: false,
    });
    expect(animateDead[1].actions[0]).toEqual({
      type: 'static_anthem',
      powerMod: -1,
      toughnessMod: 0,
      scope: 'equipped_or_enchanted',
    });

    // Tutors have exact filter, destination, and reveal flags
    expect(lookupByName('Enlightened Tutor')[0].actions[0]).toEqual({
      type: 'search_library',
      filter: 'any',
      toZone: 'top_of_library',
      reveal: true,
    });
    expect(lookupByName('Enlightened Tutor')[0].tier).toBe('partial');
    expect(lookupByName('Worldly Tutor')[0].actions[0]).toEqual({
      type: 'search_library',
      filter: 'creature',
      toZone: 'top_of_library',
      reveal: true,
    });
    expect(lookupByName('Mystical Tutor')[0].actions[0]).toEqual({
      type: 'search_library',
      filter: 'instant_or_sorcery',
      toZone: 'top_of_library',
      reveal: true,
    });
    expect(lookupByName('Diabolic Tutor')[0].actions[0]).toEqual({
      type: 'search_library',
      filter: 'any',
      toZone: 'hand',
      reveal: false,
    });

    // Heroic Intervention grants Hexproof+Indestructible to own creatures and flags noncreature permanents
    const p1Bear = makeCard({ name: 'Own Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' });
    const hState = makeTestGame([p1Bear]);
    const ownBearId = Object.keys(hState.cards).find((id) => hState.cards[id].card.name === 'Own Bear')!;
    const hState2 = mustApply(hState, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: ownBearId,
      toZone: 'battlefield',
    });
    const hiRes = pushAndResolveEffect(hState2, {
      kind: 'spell',
      controllerId: 'p1',
      cardName: 'Heroic Intervention',
      card: makeCard({ name: 'Heroic Intervention', typeLine: 'Instant', manaCost: '{1}{G}', cmc: 2 }),
      effects: lookupByName('Heroic Intervention'),
    });
    expect(getEffectiveKeywords(hState2, ownBearId)).toEqual(
      expect.arrayContaining(['Hexproof', 'Indestructible'])
    );
    expect(hiRes.manualAssistNeeded?.oracleText).toContain('Noncreature permanents');

    // Craterhoof Behemoth ETB grants Trample and flags +X/+X
    const chRes = pushAndResolveEffect(hState2, {
      kind: 'triggered_ability',
      controllerId: 'p1',
      cardName: 'Craterhoof Behemoth',
      effects: lookupByName('Craterhoof Behemoth'),
    });
    expect(getEffectiveKeywords(hState2, ownBearId)).toContain('Trample');
    expect(chRes.manualAssistNeeded?.oracleText).toContain('+X/+X');

    // Read the Bones & Preordain preserve strict card conservation across Scry resolution (zero card duplication!)
    const scryState = makeTestGame();
    const allOriginalIds = Object.keys(scryState.cards);
    const rtbRes = pushAndResolveEffect(scryState, {
      kind: 'spell',
      controllerId: 'p1',
      cardName: 'Read the Bones',
      card: makeCard({ name: 'Read the Bones', typeLine: 'Sorcery', manaCost: '{2}{B}', cmc: 3 }),
      effects: lookupByName('Read the Bones'),
    });
    expect(scryState.players[0].life).toBe(38); // Lost 2 life immediately
    expect(scryState.pendingChoice?.kind).toBe('scry');
    expect(rtbRes.manualAssistNeeded?.oracleText).toContain('draw two cards');
    const scryCandidates = scryState.pendingChoice!.candidateInstanceIds!;
    const afterScry = mustApply(scryState, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: scryState.pendingChoice!.id,
      scryBottomIds: [scryCandidates[0]],
      scryTopOrderIds: [scryCandidates[1]],
    });
    assertCardConservationInvariants(afterScry, allOriginalIds);
  });

  it('never exposes off-battlefield zone-restricted abilities (Channel, Cycling, Commander Ninjutsu) as battlefield activated abilities', () => {
    const offBattlefieldCards = [
      'Boseiju, Who Endures',
      'Otawara, Soaring City',
      'Migration Path',
      "Yuriko, the Tiger's Shadow",
    ];

    for (const name of offBattlefieldCards) {
      const effects = lookupByName(name);
      expect(
        effects.some((e) => e.timing === 'activated'),
        `Off-battlefield ability on "${name}" must not use timing: 'activated'`
      ).toBe(false);
      const offZoneEff = effects.find((e) => e.timing === 'static');
      expect(offZoneEff, `Expected static Assist reference on "${name}"`).toBeDefined();
      expect(offZoneEff!.activationCost).toBeUndefined();
      expect(offZoneEff!.tier).toBe('partial');
    }

    // No activated ability in the entire registry may carry an unenforced discard cost
    for (const name of EXTRA_SCRIPTED_STAPLE_NAMES) {
      for (const eff of lookupByName(name)) {
        if (eff.timing === 'activated') {
          expect(
            eff.activationCost?.discard,
            `Activated ability "${eff.id}" on "${name}" carries an unenforced discard cost`
          ).toBeUndefined();
        }
      }
    }
  });

  it('computes aggregate automation tier cleanly via getExtraScriptedStapleTier', () => {
    expect(getExtraScriptedStapleTier(lookupByName('Anguished Unmaking'))).toBe('scripted');
    expect(getExtraScriptedStapleTier(lookupByName('Grave Titan'))).toBe('scripted');
    expect(getExtraScriptedStapleTier(lookupByName('Hallowed Fountain'))).toBe('partial');
    expect(getExtraScriptedStapleTier(lookupByName('Toxic Deluge'))).toBe('manual');
    expect(getExtraScriptedStapleTier([])).toBe('manual');
  });
});
