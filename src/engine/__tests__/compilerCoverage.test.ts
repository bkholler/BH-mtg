import { describe, expect, it } from 'vitest';
import type { CardData } from '@/types';
import {
  classifyCardCoverage,
  isReplacementOrProhibitionClause,
  parseDynamicAmount,
  parseExtendedCardEffects,
  parseExtendedEffectClause,
  parseFullActivationCost,
  parseModalBlock,
  parsePlaneswalkerLoyaltyLine,
  parseTargetSpecification,
  parseTriggerHeader,
  stripReminderText,
} from '../compilerPatterns';
import { makeCard } from './testHelpers';

function card(overrides: Partial<CardData> & { name: string }): CardData {
  return makeCard(overrides);
}

const DUMMY_CARD = card({
  name: 'Test Card',
  typeLine: 'Sorcery',
  oracleText: '',
});

// ============================================================================
// 1. ADVERSARIAL MTG JUDGE TRAP SUITE (ZERO FALSE POSITIVES)
// ============================================================================

describe('Oracle Compiler v2 — Adversarial MTG Judge Guardrails (Zero False Positives)', () => {
  it('blocks prohibition, prevention, and replacement clauses from emitting ANY direct positive effects', () => {
    const prohibitionAndReplacementTraps: Array<{ label: string; text: string; forbiddenTypes: string[] }> = [
      {
        label: 'Opponents cant gain life (Erebos)',
        text: "Opponents can't gain life.",
        forbiddenTypes: ['gain_life'],
      },
      {
        label: 'Players cant gain life (Sulfuric Vortex)',
        text: "Players can't gain life.",
        forbiddenTypes: ['gain_life'],
      },
      {
        label: 'Narset draw restriction',
        text: "Each opponent can't draw more than one card each turn.",
        forbiddenTypes: ['draw'],
      },
      {
        label: 'Doesnt untap next untap step',
        text: "Target creature doesn't untap during its controller's next untap step.",
        forbiddenTypes: ['tap_or_untap'],
      },
      {
        label: 'Cant be countered',
        text: "This spell can't be countered.",
        forbiddenTypes: ['counter_spell'],
      },
      {
        label: 'Spells cant be countered',
        text: "Creature spells you control can't be countered.",
        forbiddenTypes: ['counter_spell'],
      },
      {
        label: 'Life total cant change (Platinum Emperion)',
        text: "Your life total can't change.",
        forbiddenTypes: ['gain_life', 'lose_life'],
      },
      {
        label: 'Skip your draw step (Necropotence)',
        text: 'Skip your draw step.',
        forbiddenTypes: ['draw'],
      },
      {
        label: 'Cant search libraries',
        text: "Opponents can't search libraries.",
        forbiddenTypes: ['search_library', 'ramp_basic_land'],
      },
      {
        label: 'Cant enter from graveyards (Grafdiggers Cage)',
        text: "Creature cards in graveyards and libraries can't enter the battlefield.",
        forbiddenTypes: ['reanimate'],
      },
      {
        label: 'Cant sacrifice permanents (Yasharn)',
        text: "Players can't pay life or sacrifice nonland permanents to cast spells or activate abilities.",
        forbiddenTypes: ['sacrifice', 'lose_life'],
      },
      {
        label: 'Draw -> mill replacement',
        text: 'If you would draw a card, mill two cards instead.',
        forbiddenTypes: ['draw', 'mill'],
      },
      {
        label: 'Gain life -> draw replacement',
        text: 'If you would gain life, draw that many cards instead.',
        forbiddenTypes: ['gain_life', 'draw'],
      },
      {
        label: 'Dies -> exile replacement',
        text: 'If a creature would die, exile it instead.',
        forbiddenTypes: ['exile', 'destroy'],
      },
      {
        label: 'Rest in Peace graveyard replacement',
        text: 'If a card or token would be put into a graveyard from anywhere, exile it instead.',
        forbiddenTypes: ['exile'],
      },
      {
        label: 'Doubling Season token replacement',
        text: 'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.',
        forbiddenTypes: ['create_token'],
      },
      {
        label: 'Hardened Scales counter replacement',
        text: 'If one or more +1/+1 counters would be put on a creature you control, that many plus one +1/+1 counters are put on it instead.',
        forbiddenTypes: ['add_counters'],
      },
      {
        label: 'Fog combat damage prevention',
        text: 'Prevent all combat damage that would be dealt this turn.',
        forbiddenTypes: ['deal_damage'],
      },
      {
        label: 'Damage prevention shield',
        text: 'If a source would deal damage to you, prevent that damage.',
        forbiddenTypes: ['deal_damage'],
      },
      {
        label: 'Standalone conditional follow-up ("If you do")',
        text: 'If you do, draw two cards.',
        forbiddenTypes: ['draw'],
      },
      {
        label: 'Trigger header fragment ("Whenever an opponents creature dies")',
        text: "Whenever an opponent's creature dies",
        forbiddenTypes: ['destroy', 'exile'],
      },
    ];

    for (const trap of prohibitionAndReplacementTraps) {
      const actions = parseExtendedEffectClause(trap.text, DUMMY_CARD);
      expect(actions, `Trap "${trap.label}" should emit zero direct actions`).toEqual([]);
      for (const badType of trap.forbiddenTypes) {
        expect(
          actions.some((a) => a.type === badType),
          `Trap "${trap.label}" emitted forbidden action "${badType}"`
        ).toBe(false);
      }
    }

    // Verify replacement/prohibition detector directly
    expect(isReplacementOrProhibitionClause("Opponents can't gain life.")).toBe(true);
    expect(isReplacementOrProhibitionClause('If you would draw a card, mill two cards instead.')).toBe(true);
    expect(isReplacementOrProhibitionClause("Target creature doesn't untap during its controller's next untap step.")).toBe(true);
    // Must NOT falsely flag "you don't control" target phrases!
    expect(isReplacementOrProhibitionClause("Return target nonland permanent you don't control to its owner's hand.")).toBe(false);
  });

  it('strips reminder text completely (including nested/multi-line) so reminder text NEVER triggers false effects', () => {
    // Lifelink reminder text on a non-lifelink vanilla card
    const fakeLifelinkCard = card({
      name: 'Reminder Trap Bear',
      typeLine: 'Creature — Bear',
      oracleText: '(Damage dealt by this creature also causes you to gain that much life.)',
      power: '2',
      toughness: '2',
    });
    expect(parseExtendedEffectClause(fakeLifelinkCard.oracleText, fakeLifelinkCard)).toEqual([]);
    expect(parseExtendedCardEffects(fakeLifelinkCard)).toEqual([]);

    // Deathtouch reminder text must NOT emit destroy or deal_damage
    const deathtouchCard = card({
      name: 'Typhoid Rats',
      typeLine: 'Creature — Rat',
      oracleText: 'Deathtouch (Any amount of damage this deals to a creature is enough to destroy it.)',
      keywords: ['Deathtouch'],
      power: '1',
      toughness: '1',
    });
    const dtEffects = parseExtendedCardEffects(deathtouchCard);
    expect(dtEffects.flatMap((e) => e.actions).some((a) => a.type === 'destroy' || a.type === 'deal_damage')).toBe(false);

    // Investigate with full reminder text must emit ONLY create Clue token, NOT draw/sacrifice from reminder text
    const clueSpell = card({
      name: 'Press for Answers',
      typeLine: 'Sorcery',
      oracleText:
        'Investigate. (Create a Clue token. It\'s an artifact with "{2}, Sacrifice this artifact: Draw a card.")',
    });
    const clueActions = parseExtendedEffectClause(clueSpell.oracleText, clueSpell);
    expect(clueActions).toEqual([
      {
        type: 'create_token',
        count: 1,
        name: 'Clue',
        power: 0,
        toughness: 0,
        colors: [],
        typeLine: 'Token Artifact — Clue',
      },
    ]);

    // Extort reminder text must NOT emit raw lose_life/gain_life directly from reminder text
    const extortCard = card({
      name: 'Syndic of Tithes',
      typeLine: 'Creature — Human Cleric',
      oracleText:
        'Extort (Whenever you cast a spell, you may pay {W/B}. If you do, each opponent loses 1 life and you gain that much life.)',
      power: '2',
      toughness: '2',
    });
    const extortEffects = parseExtendedCardEffects(extortCard);
    expect(extortEffects).toHaveLength(1);
    expect(extortEffects[0].actions).toEqual([{ type: 'scripted_handler', scriptId: 'extort' }]);

    // Nested reminder parens stripped cleanly
    expect(stripReminderText('Draw a card. (Outer (nested draw two cards) reminder)')).toBe('Draw a card.');
  });

  it('NEVER misattributes opponent, controller, or global effects as self effects', () => {
    // Target opponent draws two cards -> NEVER self, NEVER target_player
    const oppDraw = parseExtendedEffectClause('Target opponent draws two cards.', DUMMY_CARD);
    expect(oppDraw).toEqual([{ type: 'scripted_handler', scriptId: 'draw:target_opponent:2' }]);
    expect(oppDraw.some((a) => a.type === 'draw')).toBe(false);

    // Its controller draws a card -> NEVER self
    const ctrlDraw = parseExtendedEffectClause('Its controller draws a card.', DUMMY_CARD);
    expect(ctrlDraw).toEqual([{ type: 'scripted_handler', scriptId: 'draw:its_controller:1' }]);

    // Target opponent creates a 3/3 green Beast creature token -> NEVER self create_token
    const oppToken = parseExtendedEffectClause('Target opponent creates a 3/3 green Beast creature token.', DUMMY_CARD);
    expect(oppToken.some((a) => a.type === 'create_token')).toBe(false);
    expect(oppToken[0]).toEqual({
      type: 'scripted_handler',
      scriptId: 'scoped_create_token:target_opponent:1:3/3_G_beast',
    });

    // Beast Within: Its controller creates a 3/3 green Beast creature token -> NEVER self create_token
    const beastWithinActions = parseExtendedEffectClause(
      'Destroy target permanent. Its controller creates a 3/3 green Beast creature token.',
      DUMMY_CARD
    );
    expect(beastWithinActions).toEqual([
      { type: 'destroy', target: 'target_permanent' },
      { type: 'scripted_handler', scriptId: 'scoped_create_token:its_controller:1:3/3_G_beast' },
    ]);

    // Path to Exile: Its controller searches library -> NEVER self ramp_basic_land
    const pathActions = parseExtendedEffectClause(
      'Exile target creature. Its controller may search their library for a basic land card, put that card onto the battlefield tapped, then shuffle.',
      DUMMY_CARD
    );
    expect(pathActions).toEqual([
      { type: 'exile', target: 'target_creature' },
      { type: 'scripted_handler', scriptId: 'scoped_ramp_basic_land:its_controller:1:battlefield:tapped' },
    ]);
    expect(pathActions.some((a) => a.type === 'ramp_basic_land')).toBe(false);

    // Target opponent mills three cards -> NEVER self mill
    const oppMill = parseExtendedEffectClause('Target opponent mills three cards.', DUMMY_CARD);
    expect(oppMill).toEqual([{ type: 'scripted_handler', scriptId: 'mill:target_opponent:3' }]);

    // All creatures get -2/-2 until end of turn -> NEVER self or all_own_creatures
    const allDebuff = parseExtendedEffectClause('All creatures get -2/-2 until end of turn.', DUMMY_CARD);
    expect(allDebuff).toEqual([{ type: 'scripted_handler', scriptId: 'pump_eot:all_creatures:-2/-2' }]);
    const oppDebuff = parseExtendedEffectClause('Creatures your opponents control get -2/-2 until end of turn.', DUMMY_CARD);
    expect(oppDebuff).toEqual([
      { type: 'scripted_handler', scriptId: 'pump_eot:all_creature_opponent_controls:-2/-2' },
    ]);

    // Quoted granted ability text NEVER leaks as outer draw
    const grantAbility = parseExtendedEffectClause(
      'Target creature gains "When this creature dies, draw a card." until end of turn.',
      DUMMY_CARD
    );
    expect(grantAbility.some((a) => a.type === 'draw')).toBe(false);

    // Counter unless pay NEVER emits unconditional counter_spell
    const manaLeak = parseExtendedEffectClause('Counter target spell unless its controller pays {3}.', DUMMY_CARD);
    expect(manaLeak).toEqual([{ type: 'scripted_handler', scriptId: 'counter_spell:target_spell:unless_pay:{3}' }]);
    expect(manaLeak.some((a) => a.type === 'counter_spell')).toBe(false);

    // Extra adversarial attribution / conditional / donate traps
    expect(parseExtendedEffectClause('An opponent draws a card.', DUMMY_CARD)).toEqual([
      { type: 'scripted_handler', scriptId: 'draw:an_opponent:1' },
    ]);
    expect(parseExtendedEffectClause('Each other player draws a card.', DUMMY_CARD)).toEqual([
      { type: 'scripted_handler', scriptId: 'draw:each_other_player:1' },
    ]);
    expect(
      parseExtendedEffectClause('Target opponent gains control of target permanent you control.', DUMMY_CARD)
    ).toEqual([]);
    expect(
      parseExtendedEffectClause('If you control five or more lands, draw three cards.', DUMMY_CARD)
    ).toEqual([]);
  });

  it('strictly enforces exact target legality and never confuses nonland with land', () => {
    // Doom Blade: target nonblack creature != unrestricted target_creature
    const doomBlade = parseExtendedEffectClause('Destroy target nonblack creature.', DUMMY_CARD);
    expect(doomBlade).toEqual([{ type: 'scripted_handler', scriptId: 'destroy:target_nonblack_creature' }]);
    expect(doomBlade.some((a) => a.type === 'destroy')).toBe(false);

    // Assassinate: target tapped creature != unrestricted target_creature
    const assassinate = parseExtendedEffectClause('Destroy target tapped creature.', DUMMY_CARD);
    expect(assassinate).toEqual([{ type: 'scripted_handler', scriptId: 'destroy:target_tapped_creature' }]);

    // Plummet: target creature with flying != unrestricted target_creature
    const plummet = parseExtendedEffectClause('Destroy target creature with flying.', DUMMY_CARD);
    expect(plummet).toEqual([{ type: 'scripted_handler', scriptId: 'destroy:target_creature_with_flying' }]);

    // Naturalize: target artifact or enchantment != target_artifact
    const naturalize = parseExtendedEffectClause('Destroy target artifact or enchantment.', DUMMY_CARD);
    expect(naturalize).toEqual([{ type: 'scripted_handler', scriptId: 'destroy:target_artifact_or_enchantment' }]);
    expect(naturalize.some((a) => a.type === 'destroy' && a.target === 'target_artifact')).toBe(false);

    // Nonland permanent vs land vs nonbasic land
    const nonlandSpec = parseTargetSpecification('target nonland permanent')!;
    expect(nonlandSpec.nonLand).toBe(true);
    expect(nonlandSpec.cardTypes).toEqual(['permanent']);
    expect(nonlandSpec.cardTypes).not.toContain('land');
    expect(nonlandSpec.baseKind).toBe('target_nonland_permanent');

    const landSpec = parseTargetSpecification('target land')!;
    expect(landSpec.nonLand).toBe(false);
    expect(landSpec.cardTypes).toEqual(['land']);
    expect(landSpec.isUnqualifiedBase).toBe(false);

    const nonbasicSpec = parseTargetSpecification('target nonbasic land')!;
    expect(nonbasicSpec.nonBasic).toBe(true);
    expect(nonbasicSpec.cardTypes).toEqual(['land']);

    expect(parseExtendedEffectClause('Destroy target nonland permanent.', DUMMY_CARD)).toEqual([
      { type: 'destroy', target: 'target_nonland_permanent' },
    ]);
    expect(parseExtendedEffectClause('Destroy target land.', DUMMY_CARD)).toEqual([
      { type: 'scripted_handler', scriptId: 'destroy:target_land' },
    ]);
    expect(parseExtendedEffectClause('Destroy target nonbasic land.', DUMMY_CARD)).toEqual([
      { type: 'scripted_handler', scriptId: 'destroy:target_nonbasic_land' },
    ]);
  });

  it('NEVER collapses dynamic X or scaling amounts to constant 1', () => {
    const drawX = parseExtendedEffectClause('Draw X cards.', DUMMY_CARD);
    expect(drawX).toEqual([{ type: 'scripted_handler', scriptId: 'dynamic:draw:self:x' }]);
    expect(drawX.some((a) => a.type === 'draw')).toBe(false);

    const drawCount = parseExtendedEffectClause('Draw cards equal to the number of creatures you control.', DUMMY_CARD);
    expect(drawCount).toEqual([
      { type: 'scripted_handler', scriptId: 'dynamic:draw:self:eq_count_creatures_you_control' },
    ]);

    const drawPerCreature = parseExtendedEffectClause('Draw a card for each creature you control.', DUMMY_CARD);
    expect(drawPerCreature).toEqual([
      { type: 'scripted_handler', scriptId: 'dynamic:draw:self:per_1_creature_you_control' },
    ]);

    const swordsGain = parseExtendedEffectClause('Its controller gains life equal to its power.', DUMMY_CARD);
    expect(swordsGain).toEqual([{ type: 'scripted_handler', scriptId: 'dynamic:gain_life:its_controller:eq_its_power' }]);

    const lifePerOpp = parseExtendedEffectClause('You gain 2 life for each opponent.', DUMMY_CARD);
    expect(lifePerOpp).toEqual([{ type: 'scripted_handler', scriptId: 'dynamic:gain_life:self:per_2_opponent' }]);

    const twiceX = parseExtendedEffectClause('Test Card deals twice X damage to any target.', DUMMY_CARD);
    expect(twiceX).toEqual([{ type: 'scripted_handler', scriptId: 'dynamic:deal_damage:any:twice_x' }]);

    const xTokens = parseExtendedEffectClause('Create X 1/1 white Soldier creature tokens.', DUMMY_CARD);
    expect(xTokens.some((a) => a.type === 'create_token')).toBe(false);
    expect(xTokens[0]).toEqual({
      type: 'scripted_handler',
      scriptId: 'dynamic:create_token:self:x:1/1_W_soldier',
    });

    const xCounters = parseExtendedEffectClause('Put X +1/+1 counters on target creature.', DUMMY_CARD);
    expect(xCounters).toEqual([{ type: 'scripted_handler', scriptId: 'dynamic:add_counters:target_creature:+1/+1:x' }]);

    const xPump = parseExtendedEffectClause('Target creature gets +X/+X until end of turn.', DUMMY_CARD);
    expect(xPump).toEqual([{ type: 'scripted_handler', scriptId: 'dynamic:pump_eot:target_creature:+X/+X' }]);

    expect(parseDynamicAmount('Draw cards equal to the number of creatures you control.')?.kind).toBe('equal_to');
    expect(parseDynamicAmount('Test Card deals twice X damage to any target.')?.kind).toBe('twice_x');
    expect(parseDynamicAmount('You gain 2 life for each opponent.')?.kind).toBe('for_each');

    // Multi-token scaling preserves exact multiplier (2 per opponent, NOT collapsed to 1)
    const twoPerOpp = parseExtendedEffectClause(
      'Create two 1/1 green Saproling creature tokens for each opponent.',
      DUMMY_CARD
    );
    expect(twoPerOpp).toEqual([
      { type: 'scripted_handler', scriptId: 'dynamic:create_token:self:per_2_opponent:1/1_G_saproling' },
    ]);

    // Card name containing the letter "X" does NOT falsely trigger dynamic X detection
    const xerex = card({
      name: 'Xerex Strobe-Knight',
      typeLine: 'Creature — Human Knight',
      oracleText: 'When Xerex Strobe-Knight enters, draw two cards.',
      power: '2',
      toughness: '2',
    });
    expect(parseExtendedCardEffects(xerex)[0].actions).toEqual([{ type: 'draw', amount: 2, target: 'self' }]);
  });

  it('distinguishes opponent creature dies triggers from self/own dies triggers and sacrifice-creature costs from sacrifice-self costs', () => {
    const harvester = card({
      name: 'Sangromancer',
      typeLine: 'Creature — Vampire Shaman',
      oracleText: "Whenever a creature an opponent controls dies, you may gain 3 life.",
      power: '3',
      toughness: '3',
    });
    const trig = parseTriggerHeader('Whenever a creature an opponent controls dies', harvester);
    expect(trig?.kind).toBe('opponent_creature_dies');
    expect(trig?.actorScope).toBe('opponent');
    const effs = parseExtendedCardEffects(harvester);
    expect(effs).toHaveLength(1);
    expect(effs[0].id).toContain('opponent_creature_dies');

    // Also test possessive phrasing "Whenever an opponent's creature dies"
    const trig2 = parseTriggerHeader("Whenever an opponent's creature dies", harvester);
    expect(trig2?.kind).toBe('opponent_creature_dies');
    expect(trig2?.actorScope).toBe('opponent');

    // Sacrifice a creature vs Sacrifice ~
    const yawgmoth = card({
      name: 'Viscera Seer',
      typeLine: 'Creature — Vampire Wizard',
      oracleText: 'Sacrifice a creature: Scry 1.',
      power: '1',
      toughness: '1',
    });
    const costOther = parseFullActivationCost('Sacrifice a creature', yawgmoth)!;
    expect(costOther.sacrificeSelf).toBeFalsy();
    expect(costOther.sacrificeOther).toEqual({ cardType: 'creature', count: 1, another: false });
    const seerEffs = parseExtendedCardEffects(yawgmoth);
    expect(seerEffs[0].activationCost?.sacrificeSelf).toBeFalsy();

    const mindStone = card({
      name: 'Mind Stone',
      typeLine: 'Artifact',
      oracleText: '{1}, {T}, Sacrifice Mind Stone: Draw a card.',
    });
    const costSelf = parseFullActivationCost('{1}, {T}, Sacrifice Mind Stone', mindStone)!;
    expect(costSelf.sacrificeSelf).toBe(true);
    expect(costSelf.sacrificeOther).toBeUndefined();

    // Verify Zulaport Cutthroat (own_creature_dies) vs Blood Artist (any_creature_dies)
    const zulaport = card({
      name: 'Zulaport Cutthroat',
      typeLine: 'Creature — Human Rogue Ally',
      oracleText: 'Whenever Zulaport Cutthroat or another creature you control dies, each opponent loses 1 life and you gain 1 life.',
    });
    expect(parseTriggerHeader('Whenever Zulaport Cutthroat or another creature you control dies', zulaport)?.kind).toBe(
      'own_creature_dies'
    );
    const bloodArtist = card({
      name: 'Blood Artist',
      typeLine: 'Creature — Vampire',
      oracleText: 'Whenever Blood Artist or another creature dies, target player loses 1 life and you gain 1 life.',
    });
    expect(parseTriggerHeader('Whenever Blood Artist or another creature dies', bloodArtist)?.kind).toBe(
      'any_creature_dies'
    );

    // Mixed valid + replacement/prohibition multi-sentence cards (Skullcrack, Anger of the Gods, Terror, Broken Wings)
    const skullcrack = card({
      name: 'Skullcrack',
      typeLine: 'Instant',
      oracleText:
        "Players can't gain life this turn. Damage can't be prevented this turn. Skullcrack deals 3 damage to target player or planeswalker.",
    });
    const scEffects = parseExtendedCardEffects(skullcrack);
    expect(scEffects.flatMap((e) => e.actions)).toEqual([
      { type: 'scripted_handler', scriptId: 'deal_damage:target_player_or_planeswalker:3' },
    ]);
    expect(classifyCardCoverage(skullcrack, scEffects).tier).toBe('partial');

    const angerOfTheGods = card({
      name: 'Anger of the Gods',
      typeLine: 'Sorcery',
      oracleText:
        'Anger of the Gods deals 3 damage to each creature. If a creature dealt damage this way would die this turn, exile it instead.',
    });
    const angerEffects = parseExtendedCardEffects(angerOfTheGods);
    expect(angerEffects.flatMap((e) => e.actions)).toEqual([
      { type: 'deal_damage', amount: 3, target: 'each_creature' },
    ]);
    expect(angerEffects.flatMap((e) => e.actions).some((a) => a.type === 'exile')).toBe(false);
    expect(classifyCardCoverage(angerOfTheGods, angerEffects).tier).toBe('partial');

    expect(parseExtendedEffectClause("Destroy target nonartifact, nonblack creature. It can't be regenerated.", DUMMY_CARD)).toEqual([
      { type: 'scripted_handler', scriptId: 'destroy:target_nonblack_nonartifact_creature' },
    ]);
    expect(parseExtendedEffectClause('Destroy target artifact, enchantment, or creature with flying.', DUMMY_CARD)).toEqual([
      { type: 'scripted_handler', scriptId: 'destroy:target_artifact_or_enchantment_or_creature_with_flying' },
    ]);
  });
});

// ============================================================================
// 2. UNIT TESTS FOR EVERY NEW ORACLE COMPILER V2 FEATURE FAMILY
// ============================================================================

describe('Oracle Compiler v2 — Feature Families', () => {
  it('parses multi-sentence and compound effects accurately', () => {
    expect(parseExtendedEffectClause('Draw two cards, then discard a card.', DUMMY_CARD)).toEqual([
      { type: 'draw', amount: 2, target: 'self' },
      { type: 'discard', amount: 1, target: 'self' },
    ]);

    expect(parseExtendedEffectClause('Scry 2, then draw a card.', DUMMY_CARD)).toEqual([
      { type: 'scry', amount: 2 },
      { type: 'draw', amount: 1, target: 'self' },
    ]);

    expect(parseExtendedEffectClause('Destroy target creature. You lose 2 life.', DUMMY_CARD)).toEqual([
      { type: 'destroy', target: 'target_creature' },
      { type: 'lose_life', amount: 2, target: 'self' },
    ]);

    expect(
      parseExtendedEffectClause(
        "Exile target creature, then return it to the battlefield under its owner's control.",
        DUMMY_CARD
      )
    ).toEqual([{ type: 'scripted_handler', scriptId: 'blink:target_creature:immediate:owner' }]);

    expect(
      parseExtendedEffectClause('Each opponent loses 2 life and you gain 2 life.', DUMMY_CARD)
    ).toEqual([
      { type: 'lose_life', amount: 2, target: 'each_opponent' },
      { type: 'gain_life', amount: 2, target: 'self' },
    ]);

    expect(
      parseExtendedEffectClause('Scry 2, then draw two cards. You lose 2 life.', DUMMY_CARD)
    ).toEqual([
      { type: 'scry', amount: 2 },
      { type: 'draw', amount: 2, target: 'self' },
      { type: 'lose_life', amount: 2, target: 'self' },
    ]);
  });

  it('recognizes all extended trigger families including legendary comma card names', () => {
    const sample = card({
      name: 'Korvold, Fae-Cursed King',
      typeLine: 'Legendary Creature — Dragon Noble',
      oracleText: 'Whenever you sacrifice a permanent, put a +1/+1 counter on Korvold, Fae-Cursed King and draw a card.',
      power: '4',
      toughness: '4',
    });

    const cases: Array<[string, string]> = [
      ['Whenever another creature enters the battlefield', 'other_creature_etb'],
      ['Whenever another creature enters', 'other_creature_etb'],
      ['Whenever a creature you control dies', 'own_creature_dies'],
      ['Whenever another creature you control dies', 'other_own_creature_dies'],
      ['Whenever an opponent casts a spell', 'opponent_casts_spell'],
      ['Whenever you cast an instant or sorcery spell', 'you_cast_instant_or_sorcery'],
      ['Whenever you cast a creature spell', 'you_cast_creature'],
      ['Whenever you cast an artifact spell', 'you_cast_artifact'],
      ['Whenever you cast an enchantment spell', 'you_cast_enchantment'],
      ['Whenever you cast a historic spell', 'you_cast_historic'],
      ['Whenever you sacrifice a permanent', 'you_sacrifice_permanent'],
      ['Whenever you sacrifice a creature', 'you_sacrifice_creature'],
      ['At the beginning of combat on your turn', 'beginning_of_combat_your_turn'],
      ['At the beginning of each upkeep', 'each_upkeep'],
      ["At the beginning of each opponent's upkeep", 'each_opponent_upkeep'],
      ['Whenever one or more creatures you control deal combat damage to a player', 'own_creatures_combat_damage_player'],
      ['When Korvold, Fae-Cursed King enters or attacks', 'self_etb_or_attacks'],
    ];

    for (const [header, expectedKind] of cases) {
      const parsed = parseTriggerHeader(header, sample);
      expect(parsed?.kind, `Header "${header}"`).toBe(expectedKind);
    }

    // Legendary comma name trigger parses cleanly end-to-end
    const korvoldEffects = parseExtendedCardEffects(sample);
    expect(korvoldEffects).toHaveLength(1);
    expect(korvoldEffects[0].timing).toBe('triggered');
    expect(korvoldEffects[0].id).toContain('you_sacrifice_permanent');
    expect(korvoldEffects[0].actions).toEqual([
      { type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'self' },
      { type: 'draw', amount: 1, target: 'self' },
    ]);
  });

  it('parses complex activated ability costs accurately', () => {
    const dummyPerm = card({ name: 'Yawgmoth, Thran Physician', typeLine: 'Legendary Creature', oracleText: '' });

    const complex = parseFullActivationCost('{2}{B}, {T}, Pay 2 life, Sacrifice a creature', dummyPerm)!;
    expect(complex.mana).toBe('{2}{B}');
    expect(complex.tap).toBe(true);
    expect(complex.life).toBe(2);
    expect(complex.sacrificeSelf).toBeFalsy();
    expect(complex.sacrificeOther).toEqual({ cardType: 'creature', count: 1, another: false });
    expect(complex.unrecognizedParts).toEqual([]);

    const discardCost = parseFullActivationCost('Discard a card', dummyPerm)!;
    expect(discardCost.discard).toBe(1);
    expect(discardCost.unrecognizedParts).toEqual([]);

    const removeCounterCost = parseFullActivationCost('Remove a +1/+1 counter from Yawgmoth, Thran Physician', dummyPerm)!;
    expect(removeCounterCost.removeCounter).toEqual({
      counterType: '+1/+1',
      amount: 1,
      isX: false,
      fromSelf: true,
    });
    expect(removeCounterCost.unrecognizedParts).toEqual([]);

    const manaTapCost = parseFullActivationCost('{2}, {T}', dummyPerm)!;
    expect(manaTapCost.mana).toBe('{2}');
    expect(manaTapCost.tap).toBe(true);
    expect(manaTapCost.unrecognizedParts).toEqual([]);
  });

  it('parses all token variants and flags complex copy tokens cleanly', () => {
    expect(parseExtendedEffectClause('Investigate.', DUMMY_CARD)).toEqual([
      { type: 'create_token', count: 1, name: 'Clue', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Clue' },
    ]);
    expect(parseExtendedEffectClause('Create a Food token.', DUMMY_CARD)).toEqual([
      { type: 'create_token', count: 1, name: 'Food', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Food', tapped: false },
    ]);
    expect(parseExtendedEffectClause('Create two Blood tokens.', DUMMY_CARD)).toEqual([
      { type: 'create_token', count: 2, name: 'Blood', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Blood', tapped: false },
    ]);
    expect(parseExtendedEffectClause('Create a tapped Treasure token.', DUMMY_CARD)).toEqual([
      { type: 'create_token', count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure', tapped: true },
    ]);
    expect(parseExtendedEffectClause('Create a Map token.', DUMMY_CARD)).toEqual([
      { type: 'create_token', count: 1, name: 'Map', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Map', tapped: false },
    ]);

    // Multi-keyword creature token with Oxford comma
    expect(
      parseExtendedEffectClause(
        'Create a 2/2 white Knight creature token with first strike, vigilance, and lifelink.',
        DUMMY_CARD
      )
    ).toEqual([
      {
        type: 'create_token',
        count: 1,
        name: 'Knight',
        power: 2,
        toughness: 2,
        colors: ['W'],
        typeLine: 'Token Creature — Knight',
        keywords: ['First strike', 'Vigilance', 'Lifelink'],
        tapped: false,
      },
    ]);

    // Simple copy token vs complex copy token with exception
    const simpleCopy = parseExtendedEffectClause("Create a token that's a copy of target creature you control.", DUMMY_CARD);
    expect(simpleCopy).toEqual([{ type: 'scripted_handler', scriptId: 'create_token_copy:1:target_creature_you_control' }]);

    const complexCopy = parseExtendedEffectClause(
      "Create a token that's a copy of target creature, except it isn't legendary and it's a 1/1 Spirit.",
      DUMMY_CARD
    );
    expect(complexCopy[0].type).toBe('manual_fallback');
  });

  it('parses all new keyword actions and keyword abilities', () => {
    expect(parseExtendedEffectClause('Proliferate.', DUMMY_CARD)).toEqual([{ type: 'scripted_handler', scriptId: 'proliferate' }]);
    expect(parseExtendedEffectClause('Goad target creature.', DUMMY_CARD)).toEqual([{ type: 'scripted_handler', scriptId: 'goad:target_creature' }]);
    expect(
      parseExtendedEffectClause("Target creature you control fights target creature you don't control.", DUMMY_CARD)
    ).toEqual([
      { type: 'scripted_handler', scriptId: 'fight:target_creature_you_control_vs_target_creature_you_dont_control' },
    ]);
    expect(parseExtendedEffectClause('Target creature explores.', DUMMY_CARD)).toEqual([{ type: 'scripted_handler', scriptId: 'explore:target_creature' }]);
    expect(parseExtendedEffectClause('Target creature connives 2.', DUMMY_CARD)).toEqual([{ type: 'scripted_handler', scriptId: 'connive:target_creature:2' }]);
    expect(parseExtendedEffectClause('Populate.', DUMMY_CARD)).toEqual([{ type: 'scripted_handler', scriptId: 'populate' }]);
    expect(parseExtendedEffectClause('Amass Orcs 2.', DUMMY_CARD)).toEqual([{ type: 'scripted_handler', scriptId: 'amass:orcs:2' }]);
    expect(parseExtendedEffectClause('Target creature phases out.', DUMMY_CARD)).toEqual([{ type: 'scripted_handler', scriptId: 'phase_out:target_creature' }]);
    expect(parseExtendedEffectClause('You become the monarch.', DUMMY_CARD)).toEqual([{ type: 'scripted_handler', scriptId: 'become_monarch' }]);

    // Keyword abilities on cards (Cycling MUST NOT expose battlefield timing: 'activated' per CR 702.29!)
    const cyclingCard = card({ name: 'Neutralize', typeLine: 'Instant', oracleText: 'Counter target spell.\nCycling {2}' });
    const cyclingEffs = parseExtendedCardEffects(cyclingCard);
    expect(cyclingEffs.some((e) => e.actions.some((a) => a.type === 'counter_spell'))).toBe(true);
    const cyclingEff = cyclingEffs.find((e) => e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'cycling:any:{2}'))!;
    expect(cyclingEff).toBeDefined();
    expect(cyclingEff.timing).toBe('static');
    expect(cyclingEff.activationCost).toBeUndefined();

    // Off-battlefield discard-self (Channel) & exile-from-GY-self MUST NOT emit battlefield timing: 'activated'
    const channelCard = card({
      name: 'Boseiju, Who Endures',
      typeLine: 'Legendary Land',
      oracleText: '{T}: Add {G}.\n{1}{G}, Discard Boseiju, Who Endures: Destroy target artifact or enchantment.',
    });
    const channelEffs = parseExtendedCardEffects(channelCard);
    expect(channelEffs.some((e) => e.timing === 'activated')).toBe(false);
    expect(channelEffs.find((e) => e.id.includes('discard_self'))?.timing).toBe('static');

    // Blind Obedience & Shockland MUST NOT be swallowed as plain self-enters-tapped boilerplate
    const blindObedience = card({
      name: 'Blind Obedience',
      typeLine: 'Enchantment',
      oracleText: 'Extort\nArtifacts and creatures your opponents control enter tapped.',
    });
    const boReport = classifyCardCoverage(blindObedience, parseExtendedCardEffects(blindObedience));
    expect(boReport.tier).toBe('partial');
    expect(boReport.unrecognizedClauses).toContain('Artifacts and creatures your opponents control enter tapped.');

    const steamVents = card({
      name: 'Steam Vents',
      typeLine: 'Land — Island Mountain',
      oracleText: "As Steam Vents enters, you may pay 2 life. If you don't, it enters tapped.\n{T}: Add {U} or {R}.",
    });
    const svReport = classifyCardCoverage(steamVents, parseExtendedCardEffects(steamVents));
    expect(svReport.tier).toBe('partial');

    // Qualified Equip ("Equip Knight {1}") MUST NOT emit unrestricted equip
    const knightEquip = card({
      name: 'Knight Lance',
      typeLine: 'Artifact — Equipment',
      oracleText: 'Equipped creature gets +2/+0.\nEquip Knight {1}',
    });
    const keEffs = parseExtendedCardEffects(knightEquip);
    expect(keEffs.flatMap((e) => e.actions).some((a) => a.type === 'equip')).toBe(false);
    expect(keEffs.flatMap((e) => e.actions)).toContainEqual({
      type: 'scripted_handler',
      scriptId: 'equip:knight:{1}',
    });

    const cascadeCard = card({ name: 'Shardless Agent', typeLine: 'Artifact Creature — Human Rogue', oracleText: 'Cascade', power: '2', toughness: '2' });
    expect(parseExtendedCardEffects(cascadeCard)[0].actions).toEqual([{ type: 'scripted_handler', scriptId: 'cascade' }]);

    const stormCard = card({ name: 'Grapeshot', typeLine: 'Sorcery', oracleText: 'Grapeshot deals 1 damage to any target.\nStorm' });
    const stormEffs = parseExtendedCardEffects(stormCard);
    expect(stormEffs.some((e) => e.actions.some((a) => a.type === 'deal_damage' && a.amount === 1))).toBe(true);
    expect(stormEffs.some((e) => e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'storm'))).toBe(true);

    const kickerCard = card({
      name: 'Into the Roil',
      typeLine: 'Instant',
      oracleText: "Kicker {1}{U}\nReturn target nonland permanent to its owner's hand. If this spell was kicked, draw a card.",
    });
    const kickerEffs = parseExtendedCardEffects(kickerCard);
    expect(kickerEffs.some((e) => e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'kicker:{1}{U}'))).toBe(true);
    expect(kickerEffs.some((e) => e.actions.some((a) => a.type === 'bounce'))).toBe(true);
    expect(kickerEffs.some((e) => e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'if_kicked:draw'))).toBe(true);

    const overloadCard = card({
      name: 'Vandalblast',
      typeLine: 'Sorcery',
      oracleText: "Destroy target artifact you don't control.\nOverload {4}{R}",
    });
    expect(parseExtendedCardEffects(overloadCard).some((e) => e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'overload:{4}{R}'))).toBe(true);

    const evokeCard = card({
      name: 'Mulldrifter',
      typeLine: 'Creature — Elemental',
      oracleText: 'Flying\nWhen Mulldrifter enters, draw two cards.\nEvoke {2}{U}',
      power: '2',
      toughness: '2',
    });
    expect(parseExtendedCardEffects(evokeCard).some((e) => e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'evoke:{2}{U}'))).toBe(true);

    const flashbackCard = card({
      name: 'Faithless Looting',
      typeLine: 'Sorcery',
      oracleText: 'Draw two cards, then discard two cards.\nFlashback {2}{R}',
    });
    expect(parseExtendedCardEffects(flashbackCard).some((e) => e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'flashback:{2}{R}'))).toBe(true);

    const prowessCard = card({ name: 'Monastery Swiftspear', typeLine: 'Creature — Human Monk', oracleText: 'Haste\nProwess', power: '1', toughness: '2' });
    expect(parseExtendedCardEffects(prowessCard)[0].actions).toEqual([{ type: 'pump_until_eot', power: 1, toughness: 1, target: 'self' }]);

    const exaltedCard = card({ name: 'Noble Hierarch', typeLine: 'Creature — Human Druid', oracleText: 'Exalted\n{T}: Add {G}, {W}, or {U}.', power: '0', toughness: '1' });
    expect(parseExtendedCardEffects(exaltedCard).some((e) => e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'exalted'))).toBe(true);
  });

  it('parses modal spells and Planeswalker loyalty lines (Unicode minus and ASCII hyphen)', () => {
    const borosCharm = card({
      name: 'Boros Charm',
      typeLine: 'Instant',
      oracleText:
        'Choose one —\n• Boros Charm deals 4 damage to target player or planeswalker.\n• Permanents you control gain indestructible until end of turn.\n• Target creature gains double strike until end of turn.',
    });
    const modalParsed = parseModalBlock(borosCharm.oracleText.split('\n'), 0, borosCharm)!;
    expect(modalParsed.spec.minChoices).toBe(1);
    expect(modalParsed.spec.maxChoices).toBe(1);
    expect(modalParsed.spec.modes).toHaveLength(3);
    expect(modalParsed.spec.modes.every((m) => m.recognized)).toBe(true);
    const bcEffects = parseExtendedCardEffects(borosCharm);
    expect(classifyCardCoverage(borosCharm, bcEffects).tier).toBe('compiled');

    // Planeswalker with Unicode minus U+2212 and ASCII hyphen
    expect(parsePlaneswalkerLoyaltyLine('+1: Draw a card.')).toEqual({
      rawDelta: '+1',
      delta: 1,
      isX: false,
      body: 'Draw a card.',
    });
    expect(parsePlaneswalkerLoyaltyLine('0: Create a 1/1 white Soldier creature token.')).toEqual({
      rawDelta: '0',
      delta: 0,
      isX: false,
      body: 'Create a 1/1 white Soldier creature token.',
    });
    expect(parsePlaneswalkerLoyaltyLine('−2: Target player sacrifices a creature.')).toEqual({
      rawDelta: '-2',
      delta: -2,
      isX: false,
      body: 'Target player sacrifices a creature.',
    });
    expect(parsePlaneswalkerLoyaltyLine('-X: Exile target permanent with mana value X or less.')).toEqual({
      rawDelta: '-X',
      delta: 0,
      isX: true,
      body: 'Exile target permanent with mana value X or less.',
    });

    const garruk = card({
      name: 'Garruk Wildspeaker',
      typeLine: 'Legendary Planeswalker — Garruk',
      loyalty: '3',
      oracleText:
        '+1: Untap two target lands.\n−1: Create a 3/3 green Beast creature token.\n−4: Creatures you control get +3/+3 and gain trample until end of turn.',
    });
    const garrukEffs = parseExtendedCardEffects(garruk);
    expect(garrukEffs).toHaveLength(3);
    expect(classifyCardCoverage(garruk, garrukEffs).tier).toBe('compiled');
  });
});

// ============================================================================
// 3. 85+ REAL DIVERSE MTG CARD BENCHMARK CORPUS
// ============================================================================

interface CorpusEntry {
  card: CardData;
  expectedTier: 'compiled' | 'partial' | 'manual';
  minEffects?: number;
}

const REAL_MTG_CORPUS: CorpusEntry[] = [
  // ---- WHITE (12) ----
  {
    card: card({
      name: 'Swords to Plowshares',
      manaCost: '{W}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Exile target creature. Its controller gains life equal to its power.',
      colors: ['W'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Path to Exile',
      manaCost: '{W}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText:
        'Exile target creature. Its controller may search their library for a basic land card, put that card onto the battlefield tapped, then shuffle.',
      colors: ['W'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Wrath of God',
      manaCost: '{2}{W}{W}',
      cmc: 4,
      typeLine: 'Sorcery',
      oracleText: "Destroy all creatures. They can't be regenerated.",
      colors: ['W'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Disenchant',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Destroy target artifact or enchantment.',
      colors: ['W'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Ephemerate',
      manaCost: '{W}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: "Exile target creature you control, then return it to the battlefield under its owner's control.",
      colors: ['W'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Soul Warden',
      manaCost: '{W}',
      cmc: 1,
      typeLine: 'Creature — Human Cleric',
      oracleText: 'Whenever another creature enters, you gain 1 life.',
      colors: ['W'],
      power: '1',
      toughness: '1',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Generous Gift',
      manaCost: '{2}{W}',
      cmc: 3,
      typeLine: 'Instant',
      oracleText: 'Destroy target permanent. Its controller creates a 3/3 green Elephant creature token.',
      colors: ['W'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Austere Command',
      manaCost: '{4}{W}{W}',
      cmc: 6,
      typeLine: 'Sorcery',
      oracleText:
        'Choose two —\n• Destroy all artifacts.\n• Destroy all enchantments.\n• Destroy all creatures with mana value 3 or less.\n• Destroy all creatures with mana value 4 or greater.',
      colors: ['W'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Farewell',
      manaCost: '{4}{W}{W}',
      cmc: 6,
      typeLine: 'Sorcery',
      oracleText:
        'Choose one or more —\n• Exile all artifacts.\n• Exile all creatures.\n• Exile all enchantments.\n• Exile all graveyards.',
      colors: ['W'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: "Elspeth, Sun's Champion",
      manaCost: '{4}{W}{W}',
      cmc: 6,
      typeLine: 'Legendary Planeswalker — Elspeth',
      loyalty: '4',
      oracleText:
        '+1: Create three 1/1 white Soldier creature tokens.\n−3: Destroy all creatures with power 4 or greater.\n−7: You get an emblem with "Creatures you control get +2/+2 and have flying."',
      colors: ['W'],
    }),
    expectedTier: 'partial',
    minEffects: 2,
  },
  {
    card: card({
      name: 'Thraben Inspector',
      manaCost: '{W}',
      cmc: 1,
      typeLine: 'Creature — Human Soldier',
      oracleText: 'When Thraben Inspector enters, investigate. (Create a Clue token. It\'s an artifact with "{2}, Sacrifice this artifact: Draw a card.")',
      colors: ['W'],
      power: '1',
      toughness: '2',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Benalish Marshal',
      manaCost: '{W}{W}{W}',
      cmc: 3,
      typeLine: 'Creature — Human Knight',
      oracleText: 'Other creatures you control get +1/+1.',
      colors: ['W'],
      power: '3',
      toughness: '3',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Raise the Alarm',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Create two 1/1 white Soldier creature tokens.',
      colors: ['W'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Palace Jailer',
      manaCost: '{2}{W}{W}',
      cmc: 4,
      typeLine: 'Creature — Human Soldier',
      oracleText: 'When Palace Jailer enters, you become the monarch.',
      colors: ['W'],
      power: '2',
      toughness: '2',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },

  // ---- BLUE (13) ----
  {
    card: card({
      name: 'Counterspell',
      manaCost: '{U}{U}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Counter target spell.',
      colors: ['U'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Negate',
      manaCost: '{1}{U}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Counter target noncreature spell.',
      colors: ['U'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Mana Leak',
      manaCost: '{1}{U}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Counter target spell unless its controller pays {3}.',
      colors: ['U'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Preordain',
      manaCost: '{U}',
      cmc: 1,
      typeLine: 'Sorcery',
      oracleText: 'Scry 2, then draw a card.',
      colors: ['U'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Consider',
      manaCost: '{U}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Surveil 1.\nDraw a card.',
      colors: ['U'],
    }),
    expectedTier: 'compiled',
    minEffects: 2,
  },
  {
    card: card({
      name: 'Divination',
      manaCost: '{2}{U}',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText: 'Draw two cards.',
      colors: ['U'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Cyclonic Rift',
      manaCost: '{1}{U}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: "Return target nonland permanent you don't control to its owner's hand.\nOverload {6}{U}",
      colors: ['U'],
    }),
    expectedTier: 'compiled',
    minEffects: 2,
  },
  {
    card: card({
      name: 'Mulldrifter',
      manaCost: '{4}{U}',
      cmc: 5,
      typeLine: 'Creature — Elemental',
      oracleText: 'Flying\nWhen Mulldrifter enters, draw two cards.\nEvoke {2}{U}',
      colors: ['U'],
      keywords: ['Flying'],
      power: '2',
      toughness: '2',
    }),
    expectedTier: 'compiled',
    minEffects: 2,
  },
  {
    card: card({
      name: 'Talrand, Sky Summoner',
      manaCost: '{2}{U}{U}',
      cmc: 4,
      typeLine: 'Legendary Creature — Merfolk Wizard',
      oracleText: 'Whenever you cast an instant or sorcery spell, create a 2/2 blue Drake creature token with flying.',
      colors: ['U'],
      power: '2',
      toughness: '2',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Pull from Tomorrow',
      manaCost: '{X}{U}{U}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Draw X cards, then discard a card.',
      colors: ['U'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Time Warp',
      manaCost: '{3}{U}{U}',
      cmc: 5,
      typeLine: 'Sorcery',
      oracleText: 'Take an extra turn after this one.',
      colors: ['U'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Contentious Plan',
      manaCost: '{1}{U}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText: 'Proliferate.\nDraw a card.',
      colors: ['U'],
    }),
    expectedTier: 'compiled',
    minEffects: 2,
  },
  {
    card: card({
      name: 'March of Swirling Mist',
      manaCost: '{X}{U}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Up to X target creatures phase out.',
      colors: ['U'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },

  // ---- BLACK (13) ----
  {
    card: card({
      name: 'Doom Blade',
      manaCost: '{1}{B}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Destroy target nonblack creature.',
      colors: ['B'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Infernal Grasp',
      manaCost: '{1}{B}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Destroy target creature. You lose 2 life.',
      colors: ['B'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Murder',
      manaCost: '{1}{B}{B}',
      cmc: 3,
      typeLine: 'Instant',
      oracleText: 'Destroy target creature.',
      colors: ['B'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: "Night's Whisper",
      manaCost: '{1}{B}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText: 'You draw two cards and you lose 2 life.',
      colors: ['B'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Read the Bones',
      manaCost: '{2}{B}',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText: 'Scry 2, then draw two cards. You lose 2 life.',
      colors: ['B'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Village Rites',
      manaCost: '{B}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'As an additional cost to cast this spell, sacrifice a creature.\nDraw two cards.',
      colors: ['B'],
    }),
    expectedTier: 'compiled',
    minEffects: 2,
  },
  {
    card: card({
      name: 'Zulaport Cutthroat',
      manaCost: '{1}{B}',
      cmc: 2,
      typeLine: 'Creature — Human Rogue Ally',
      oracleText: 'Whenever Zulaport Cutthroat or another creature you control dies, each opponent loses 1 life and you gain 1 life.',
      colors: ['B'],
      power: '1',
      toughness: '1',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Exsanguinate',
      manaCost: '{X}{B}{B}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText: 'Each opponent loses X life. You gain life equal to the life lost this way.',
      colors: ['B'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Liliana of the Veil',
      manaCost: '{1}{B}{B}',
      cmc: 3,
      typeLine: 'Legendary Planeswalker — Liliana',
      loyalty: '3',
      oracleText:
        '+1: Each player discards a card.\n−2: Target player sacrifices a creature.\n−6: Separate all permanents target player controls into two piles. That player sacrifices all permanents in the pile of their choice.',
      colors: ['B'],
    }),
    expectedTier: 'partial',
    minEffects: 2,
  },
  {
    card: card({
      name: 'Dark Ritual',
      manaCost: '{B}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Add {B}{B}{B}.',
      colors: ['B'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Demonic Tutor',
      manaCost: '{1}{B}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText: 'Search your library for a card, put that card into your hand, then shuffle.',
      colors: ['B'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Entomb',
      manaCost: '{B}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Search your library for a card and put that card into your graveyard, then shuffle.',
      colors: ['B'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Fleshbag Marauder',
      manaCost: '{2}{B}',
      cmc: 3,
      typeLine: 'Creature — Zombie Warrior',
      oracleText: 'When Fleshbag Marauder enters, each player sacrifices a creature.',
      colors: ['B'],
      power: '3',
      toughness: '1',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },

  // ---- RED (13) ----
  {
    card: card({
      name: 'Lightning Bolt',
      manaCost: '{R}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Lightning Bolt deals 3 damage to any target.',
      colors: ['R'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Abrade',
      manaCost: '{1}{R}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Choose one —\n• Abrade deals 3 damage to target creature.\n• Destroy target artifact.',
      colors: ['R'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Faithless Looting',
      manaCost: '{R}',
      cmc: 1,
      typeLine: 'Sorcery',
      oracleText: 'Draw two cards, then discard two cards.\nFlashback {2}{R}',
      colors: ['R'],
    }),
    expectedTier: 'compiled',
    minEffects: 2,
  },
  {
    card: card({
      name: 'Vandalblast',
      manaCost: '{R}',
      cmc: 1,
      typeLine: 'Sorcery',
      oracleText: "Destroy target artifact you don't control.\nOverload {4}{R}",
      colors: ['R'],
    }),
    expectedTier: 'compiled',
    minEffects: 2,
  },
  {
    card: card({
      name: 'Act of Treason',
      manaCost: '{2}{R}',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText: 'Gain control of target creature until end of turn. Untap that creature. It gains haste until end of turn.',
      colors: ['R'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Young Pyromancer',
      manaCost: '{1}{R}',
      cmc: 2,
      typeLine: 'Creature — Human Shaman',
      oracleText: 'Whenever you cast an instant or sorcery spell, create a 1/1 red Elemental creature token.',
      colors: ['R'],
      power: '2',
      toughness: '1',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Impact Tremors',
      manaCost: '{1}{R}',
      cmc: 2,
      typeLine: 'Enchantment',
      oracleText: 'Whenever a creature you control enters, Impact Tremors deals 1 damage to each opponent.',
      colors: ['R'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Wheel of Fortune',
      manaCost: '{2}{R}',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText: 'Each player discards their hand, then draws seven cards.',
      colors: ['R'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Grapeshot',
      manaCost: '{1}{R}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText: 'Grapeshot deals 1 damage to any target.\nStorm',
      colors: ['R'],
    }),
    expectedTier: 'compiled',
    minEffects: 2,
  },
  {
    card: card({
      name: 'Fireball',
      manaCost: '{X}{R}',
      cmc: 1,
      typeLine: 'Sorcery',
      oracleText: 'Fireball deals X damage to any target.',
      colors: ['R'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Reckless Impulse',
      manaCost: '{1}{R}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText: 'Exile the top two cards of your library. Until the end of your next turn, you may play those cards.',
      colors: ['R'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Monastery Swiftspear',
      manaCost: '{R}',
      cmc: 1,
      typeLine: 'Creature — Human Monk',
      oracleText: 'Haste\nProwess',
      colors: ['R'],
      keywords: ['Haste', 'Prowess'],
      power: '1',
      toughness: '2',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Disrupt Decorum',
      manaCost: '{2}{R}{R}',
      cmc: 4,
      typeLine: 'Sorcery',
      oracleText: "Goad all creatures you don't control.",
      colors: ['R'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },

  // ---- GREEN (13) ----
  {
    card: card({
      name: 'Rampant Growth',
      manaCost: '{1}{G}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText: 'Search your library for a basic land card, put that card onto the battlefield tapped, then shuffle.',
      colors: ['G'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Cultivate',
      manaCost: '{2}{G}',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText:
        'Search your library for up to two basic land cards, reveal those cards, put one onto the battlefield tapped and the other into your hand, then shuffle.',
      colors: ['G'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: "Nature's Lore",
      manaCost: '{1}{G}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText: 'Search your library for a Forest card, put that card onto the battlefield, then shuffle.',
      colors: ['G'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Beast Within',
      manaCost: '{2}{G}',
      cmc: 3,
      typeLine: 'Instant',
      oracleText: 'Destroy target permanent. Its controller creates a 3/3 green Beast creature token.',
      colors: ['G'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Naturalize',
      manaCost: '{1}{G}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Destroy target artifact or enchantment.',
      colors: ['G'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Plummet',
      manaCost: '{1}{G}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Destroy target creature with flying.',
      colors: ['G'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Return to Nature',
      manaCost: '{1}{G}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Choose one —\n• Destroy target artifact.\n• Destroy target enchantment.\n• Exile target card from a graveyard.',
      colors: ['G'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Eternal Witness',
      manaCost: '{1}{G}{G}',
      cmc: 3,
      typeLine: 'Creature — Human Shaman',
      oracleText: 'When Eternal Witness enters, you may return target card from your graveyard to your hand.',
      colors: ['G'],
      power: '2',
      toughness: '1',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Reclamation Sage',
      manaCost: '{2}{G}',
      cmc: 3,
      typeLine: 'Creature — Elf Shaman',
      oracleText: 'When Reclamation Sage enters, you may destroy target artifact or enchantment.',
      colors: ['G'],
      power: '2',
      toughness: '1',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Garruk Wildspeaker',
      manaCost: '{2}{G}{G}',
      cmc: 4,
      typeLine: 'Legendary Planeswalker — Garruk',
      loyalty: '3',
      oracleText:
        '+1: Untap two target lands.\n−1: Create a 3/3 green Beast creature token.\n−4: Creatures you control get +3/+3 and gain trample until end of turn.',
      colors: ['G'],
    }),
    expectedTier: 'compiled',
    minEffects: 3,
  },
  {
    card: card({
      name: 'Prey Upon',
      manaCost: '{G}',
      cmc: 1,
      typeLine: 'Sorcery',
      oracleText: "Target creature you control fights target creature you don't control.",
      colors: ['G'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Azusa, Lost but Seeking',
      manaCost: '{2}{G}',
      cmc: 3,
      typeLine: 'Legendary Creature — Human Monk',
      oracleText: 'You may play two additional lands on each of your turns.',
      colors: ['G'],
      power: '1',
      toughness: '2',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Beast Whisperer',
      manaCost: '{2}{G}{G}',
      cmc: 4,
      typeLine: 'Creature — Elf Druid',
      oracleText: 'Whenever you cast a creature spell, draw a card.',
      colors: ['G'],
      power: '2',
      toughness: '3',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },

  // ---- MULTICOLOR (13) ----
  {
    card: card({
      name: 'Boros Charm',
      manaCost: '{R}{W}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText:
        'Choose one —\n• Boros Charm deals 4 damage to target player or planeswalker.\n• Permanents you control gain indestructible until end of turn.\n• Target creature gains double strike until end of turn.',
      colors: ['R', 'W'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: "Assassin's Trophy",
      manaCost: '{B}{G}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText:
        'Destroy target permanent an opponent controls. Its controller may search their library for a basic land card, put it onto the battlefield, then shuffle.',
      colors: ['B', 'G'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Anguished Unmaking',
      manaCost: '{1}{W}{B}',
      cmc: 3,
      typeLine: 'Instant',
      oracleText: 'Exile target nonland permanent. You lose 3 life.',
      colors: ['W', 'B'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Lightning Helix',
      manaCost: '{R}{W}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Lightning Helix deals 3 damage to any target and you gain 3 life.',
      colors: ['R', 'W'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Terminate',
      manaCost: '{B}{R}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: "Destroy target creature. It can't be regenerated.",
      colors: ['B', 'R'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Vindicate',
      manaCost: '{1}{W}{B}',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText: 'Destroy target permanent.',
      colors: ['W', 'B'],
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Shardless Agent',
      manaCost: '{1}{G}{U}',
      cmc: 3,
      typeLine: 'Artifact Creature — Human Rogue',
      oracleText: 'Cascade',
      colors: ['G', 'U'],
      power: '2',
      toughness: '2',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Bloodbraid Elf',
      manaCost: '{2}{R}{G}',
      cmc: 4,
      typeLine: 'Creature — Elf Berserker',
      oracleText: 'Haste\nCascade',
      colors: ['R', 'G'],
      keywords: ['Haste', 'Cascade'],
      power: '3',
      toughness: '2',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Mayhem Devil',
      manaCost: '{1}{B}{R}',
      cmc: 3,
      typeLine: 'Creature — Devil',
      oracleText: 'Whenever a player sacrifices a permanent, Mayhem Devil deals 1 damage to any target.',
      colors: ['B', 'R'],
      power: '3',
      toughness: '3',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Korvold, Fae-Cursed King',
      manaCost: '{2}{B}{R}{G}',
      cmc: 5,
      typeLine: 'Legendary Creature — Dragon Noble',
      oracleText: 'Flying\nWhenever you sacrifice a permanent, put a +1/+1 counter on Korvold, Fae-Cursed King and draw a card.',
      colors: ['B', 'R', 'G'],
      keywords: ['Flying'],
      power: '4',
      toughness: '4',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Edric, Spymaster of Trest',
      manaCost: '{1}{G}{U}',
      cmc: 3,
      typeLine: 'Legendary Creature — Elf Rogue',
      oracleText: 'Whenever one or more creatures you control deal combat damage to a player, draw a card.',
      colors: ['G', 'U'],
      power: '2',
      toughness: '2',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Jhoira, Weatherlight Captain',
      manaCost: '{2}{U}{R}',
      cmc: 4,
      typeLine: 'Legendary Creature — Human Artificer',
      oracleText: 'Whenever you cast a historic spell, draw a card.',
      colors: ['U', 'R'],
      power: '3',
      toughness: '3',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Trostani, Selesnya Voice',
      manaCost: '{G}{G}{W}{W}',
      cmc: 4,
      typeLine: 'Legendary Creature — Dryad',
      oracleText: '{1}{G}{W}, {T}: Populate.',
      colors: ['G', 'W'],
      power: '2',
      toughness: '5',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },

  // ---- COLORLESS / ARTIFACTS / LANDS (12) ----
  {
    card: card({
      name: 'Sol Ring',
      manaCost: '{1}',
      cmc: 1,
      typeLine: 'Artifact',
      oracleText: '{T}: Add {C}{C}.',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Mind Stone',
      manaCost: '{2}',
      cmc: 2,
      typeLine: 'Artifact',
      oracleText: '{T}: Add {C}.\n{1}, {T}, Sacrifice Mind Stone: Draw a card.',
    }),
    expectedTier: 'compiled',
    minEffects: 2,
  },
  {
    card: card({
      name: 'Arcane Signet',
      manaCost: '{2}',
      cmc: 2,
      typeLine: 'Artifact',
      oracleText: "{T}: Add one mana of any color in your commander's color identity.",
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Command Tower',
      typeLine: 'Land',
      oracleText: "{T}: Add one mana of any color in your commander's color identity.",
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Reliquary Tower',
      typeLine: 'Land',
      oracleText: 'You have no maximum hand size.\n{T}: Add {C}.',
    }),
    expectedTier: 'compiled',
    minEffects: 2,
  },
  {
    card: card({
      name: 'Evolving Wilds',
      typeLine: 'Land',
      oracleText: '{T}, Sacrifice Evolving Wilds: Search your library for a basic land card, put it onto the battlefield tapped, then shuffle.',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Thought Vessel',
      manaCost: '{2}',
      cmc: 2,
      typeLine: 'Artifact',
      oracleText: 'You have no maximum hand size.\n{T}: Add {C}.',
    }),
    expectedTier: 'compiled',
    minEffects: 2,
  },
  {
    card: card({
      name: 'Swiftfoot Boots',
      manaCost: '{2}',
      cmc: 2,
      typeLine: 'Artifact — Equipment',
      oracleText: 'Equipped creature has hexproof and haste.\nEquip {1}',
    }),
    expectedTier: 'compiled',
    minEffects: 2,
  },
  {
    card: card({
      name: 'Bojuka Bog',
      typeLine: 'Land',
      oracleText: "Bojuka Bog enters tapped.\nWhen Bojuka Bog enters, exile target player's graveyard.\n{T}: Add {B}.",
    }),
    expectedTier: 'compiled',
    minEffects: 2,
  },
  {
    card: card({
      name: 'Walking Ballista',
      manaCost: '{X}{X}',
      cmc: 0,
      typeLine: 'Artifact Creature — Construct',
      oracleText:
        'Walking Ballista enters with X +1/+1 counters on it.\n{4}: Put a +1/+1 counter on Walking Ballista.\nRemove a +1/+1 counter from Walking Ballista: It deals 1 damage to any target.',
      power: '0',
      toughness: '0',
    }),
    expectedTier: 'compiled',
    minEffects: 3,
  },
  {
    card: card({
      name: 'Viscera Seer',
      manaCost: '{B}',
      cmc: 1,
      typeLine: 'Creature — Vampire Wizard',
      oracleText: 'Sacrifice a creature: Scry 1.',
      colors: ['B'],
      power: '1',
      toughness: '1',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },
  {
    card: card({
      name: "Ashnod's Altar",
      manaCost: '{3}',
      cmc: 3,
      typeLine: 'Artifact',
      oracleText: 'Sacrifice a creature: Add {C}{C}.',
    }),
    expectedTier: 'compiled',
    minEffects: 1,
  },

  // ---- HONEST MANUAL / PARTIAL COMPLEX CARDS (6) ----
  {
    card: card({
      name: 'Warp World',
      manaCost: '{5}{R}{R}{R}',
      cmc: 8,
      typeLine: 'Sorcery',
      oracleText:
        'Each player shuffles all permanents they own into their library, then reveals that many cards from the top of their library.',
      colors: ['R'],
    }),
    expectedTier: 'manual',
  },
  {
    card: card({
      name: 'Scrambleverse',
      manaCost: '{6}{R}{R}',
      cmc: 8,
      typeLine: 'Sorcery',
      oracleText:
        'For each nonland permanent, choose a player at random. Then each player gains control of each permanent for which they were chosen.',
      colors: ['R'],
    }),
    expectedTier: 'manual',
  },
  {
    card: card({
      name: 'Doubling Season',
      manaCost: '{4}{G}',
      cmc: 5,
      typeLine: 'Enchantment',
      oracleText:
        'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.\nIf an effect would put one or more counters on a permanent you control, it puts twice that many of those counters on that permanent instead.',
      colors: ['G'],
    }),
    expectedTier: 'manual',
  },
  {
    card: card({
      name: 'Erebos, God of the Dead',
      manaCost: '{3}{B}',
      cmc: 4,
      typeLine: 'Legendary Enchantment Creature — God',
      oracleText: "Indestructible\nYour opponents can't gain life.\n{1}{B}, Pay 2 life: Draw a card.",
      colors: ['B'],
      keywords: ['Indestructible'],
      power: '5',
      toughness: '7',
    }),
    expectedTier: 'partial',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Rest in Peace',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Enchantment',
      oracleText:
        'When Rest in Peace enters, exile all graveyards.\nIf a card or token would be put into a graveyard from anywhere, exile it instead.',
      colors: ['W'],
    }),
    expectedTier: 'partial',
    minEffects: 1,
  },
  {
    card: card({
      name: 'Narset, Parter of Veils',
      manaCost: '{1}{U}{U}',
      cmc: 3,
      typeLine: 'Legendary Planeswalker — Narset',
      loyalty: '5',
      oracleText:
        "Each opponent can't draw more than one card each turn.\n−2: Look at the top four cards of your library. You may reveal a noncreature, nonland card from among them and put it into your hand. Put the rest on the bottom of your library in a random order.",
      colors: ['U'],
    }),
    expectedTier: 'partial',
  },
];

describe('Oracle Compiler v2 — 85+ Real MTG Card Benchmark Corpus', () => {
  it('contains at least 80 diverse real MTG cards across all colors, types, and eras', () => {
    expect(REAL_MTG_CORPUS.length).toBeGreaterThanOrEqual(80);
  });

  it('accurately compiles and classifies every card in the 85+ real card corpus with zero regressions', () => {
    let compiledCount = 0;
    let partialCount = 0;
    let manualCount = 0;
    let totalSentences = 0;
    let totalRecognized = 0;

    for (const entry of REAL_MTG_CORPUS) {
      const effects = parseExtendedCardEffects(entry.card);
      const report = classifyCardCoverage(entry.card, effects);

      expect(
        report.tier,
        `Card "${entry.card.name}" expected tier "${entry.expectedTier}" but got "${report.tier}" (unrecognized: ${JSON.stringify(report.unrecognizedClauses)})`
      ).toBe(entry.expectedTier);

      if (entry.minEffects !== undefined) {
        expect(
          effects.length,
          `Card "${entry.card.name}" expected >= ${entry.minEffects} effects, got ${effects.length}`
        ).toBeGreaterThanOrEqual(entry.minEffects);
      }

      if (report.tier === 'compiled') compiledCount++;
      else if (report.tier === 'partial') partialCount++;
      else manualCount++;

      totalSentences += report.totalSentences;
      totalRecognized += report.recognizedSentences;
    }

    // Verify high accurate coverage across the playable corpus (excluding the 6 intentionally manual/partial exotic cards)
    const automationRate = (compiledCount + partialCount) / REAL_MTG_CORPUS.length;
    expect(compiledCount).toBeGreaterThanOrEqual(75);
    expect(automationRate).toBeGreaterThanOrEqual(0.9);
    expect(totalRecognized / Math.max(1, totalSentences)).toBeGreaterThanOrEqual(0.85);
    expect(manualCount).toBe(3); // Warp World, Scrambleverse, Doubling Season
  });

  it('verifies Erebos and Rest in Peace emit zero false positives while still compiling their real abilities', () => {
    const erebos = REAL_MTG_CORPUS.find((e) => e.card.name === 'Erebos, God of the Dead')!.card;
    const erebosEffects = parseExtendedCardEffects(erebos);
    // Must NEVER emit gain_life from "Your opponents can't gain life."
    expect(erebosEffects.flatMap((e) => e.actions).some((a) => a.type === 'gain_life')).toBe(false);
    // Must still compile "{1}{B}, Pay 2 life: Draw a card."
    expect(erebosEffects).toHaveLength(1);
    expect(erebosEffects[0].timing).toBe('activated');
    expect(erebosEffects[0].activationCost).toEqual({ mana: '{1}{B}', life: 2 });
    expect(erebosEffects[0].actions).toEqual([{ type: 'draw', amount: 1, target: 'self' }]);

    const rip = REAL_MTG_CORPUS.find((e) => e.card.name === 'Rest in Peace')!.card;
    const ripEffects = parseExtendedCardEffects(rip);
    // Only the ETB exile-all-graveyards trigger is compiled; the replacement line is NOT miscompiled as a direct exile action
    expect(ripEffects).toHaveLength(1);
    expect(ripEffects[0].timing).toBe('triggered');
    expect(ripEffects[0].trigger).toBe('etb');
    expect(ripEffects[0].actions).toEqual([{ type: 'scripted_handler', scriptId: 'exile_graveyard:all_graveyards' }]);
  });
});

// ============================================================================
// 4. ADVERSARIAL AUDIT REGRESSION SUITE (ALL 7 DEFECT FAMILIES)
// ============================================================================

describe('Oracle Compiler v2 — Adversarial Audit Regression Suite (#59)', () => {
  it('Defect #1: preserves non-self subject across ", then " and " and " splits and rejects bare 3rd-person -s verbs as self', () => {
    const oppLoot = parseExtendedEffectClause('Target opponent draws two cards, then discards a card.', DUMMY_CARD);
    expect(oppLoot).toEqual([
      { type: 'scripted_handler', scriptId: 'draw:target_opponent:2' },
      { type: 'scripted_handler', scriptId: 'discard:target_opponent:1' },
    ]);
    expect(oppLoot.some((a) => 'target' in a && a.target === 'self')).toBe(false);

    const geierReach = card({
      name: 'Geier Reach Sanitarium',
      typeLine: 'Legendary Land',
      oracleText: '{T}: Add {C}.\n{2}, {T}: Each player draws a card, then discards a card.',
    });
    const grEffs = parseExtendedCardEffects(geierReach);
    const lootEff = grEffs.find((e) => e.timing === 'activated')!;
    expect(lootEff.actions).toEqual([
      { type: 'draw', amount: 1, target: 'each_player' },
      { type: 'scripted_handler', scriptId: 'discard:each_player:1' },
    ]);

    const ctrlSacDraw = parseExtendedEffectClause('Its controller sacrifices a creature, then draws a card.', DUMMY_CARD);
    expect(ctrlSacDraw).toEqual([
      { type: 'scripted_handler', scriptId: 'sacrifice:its_controller:creature:1' },
      { type: 'scripted_handler', scriptId: 'draw:its_controller:1' },
    ]);

    const allPlayersDrawDiscard = parseExtendedEffectClause('All players draw two cards and discard a card.', DUMMY_CARD);
    expect(allPlayersDrawDiscard).toEqual([
      { type: 'draw', amount: 2, target: 'each_player' },
      { type: 'scripted_handler', scriptId: 'discard:each_player:1' },
    ]);

    // Bare 3rd-person singular -s verbs without a subject MUST NEVER compile as self
    expect(parseExtendedEffectClause('Discards a card.', DUMMY_CARD)).toEqual([]);
    expect(parseExtendedEffectClause('Draws two cards.', DUMMY_CARD)).toEqual([]);
    expect(parseExtendedEffectClause('Gains 3 life.', DUMMY_CARD)).toEqual([]);
    expect(parseExtendedEffectClause('Creates a Treasure token.', DUMMY_CARD)).toEqual([]);
    expect(parseExtendedEffectClause('Scries 2.', DUMMY_CARD)).toEqual([]);
    expect(parseExtendedEffectClause('Mills three cards.', DUMMY_CARD)).toEqual([]);
    expect(parseExtendedEffectClause('Sacrifices a creature.', DUMMY_CARD)).toEqual([]);
  });

  it('Defect #2: blocks conditional splits, multi-sentence optional-cost leaks, raw slugify fallbacks, and conditional modal prefixes', () => {
    expect(parseExtendedEffectClause('If you do, discard a card, then draw two cards.', DUMMY_CARD)).toEqual([]);
    expect(parseExtendedEffectClause('If you control an artifact, destroy target creature and draw a card.', DUMMY_CARD)).toEqual([]);
    expect(parseExtendedEffectClause('Otherwise, draw two cards, then discard a card.', DUMMY_CARD)).toEqual([]);
    expect(parseExtendedEffectClause('As long as you control an artifact, draw a card.', DUMMY_CARD)).toEqual([]);
    expect(parseExtendedEffectClause('Unless you pay {2}, discard a card.', DUMMY_CARD)).toEqual([]);

    // Multi-sentence optional cost: NEVER leaks unconditional discard or lose_life, and preserves draw count!
    const multiOpt = parseExtendedEffectClause('Draw a card. You may discard a card. If you do, draw two cards.', DUMMY_CARD);
    expect(multiOpt).toEqual([
      { type: 'draw', amount: 1, target: 'self' },
      { type: 'scripted_handler', scriptId: 'optional_do:discard_a_card->v4:draw:self:2' },
    ]);
    expect(multiOpt.some((a) => a.type === 'discard')).toBe(false);

    const optWithOtherwise = parseExtendedEffectClause(
      'You may discard a card. If you do, draw two cards. Otherwise, lose 2 life.',
      DUMMY_CARD
    );
    expect(optWithOtherwise).toEqual([]);

    // Unanchored / greedy slugify fallbacks blocked
    expect(parseExtendedEffectClause('If a creature is goaded, draw a card.', DUMMY_CARD)).toEqual([]);
    expect(parseExtendedEffectClause('If you control a Beast, target creature fights another creature.', DUMMY_CARD)).toEqual([]);
    expect(parseExtendedEffectClause('If a creature died this turn, target creature explores.', DUMMY_CARD)).toEqual([]);
    expect(parseExtendedEffectClause('If you control a Swamp, target creature gets +X/+X until end of turn.', DUMMY_CARD)).toEqual([]);
    expect(parseExtendedEffectClause('Put X +1/+1 counters on it if you control an artifact.', DUMMY_CARD)).toEqual([]);

    // Conditional modal header MUST NOT compile as unconditional modal spell
    const condModal = card({
      name: 'Commander Modal Trap',
      typeLine: 'Sorcery',
      oracleText: 'If you control a Commander, choose one —\n• Draw a card.\n• Gain 3 life.',
    });
    const condModalEffs = parseExtendedCardEffects(condModal);
    expect(condModalEffs).toEqual([]);
    expect(classifyCardCoverage(condModal, condModalEffs).tier).toBe('manual');
  });

  it('Defect #3: preserves search_library qualifiers, multi-types, dynamic X counts, and exile destinations', () => {
    const gsz = parseExtendedEffectClause(
      'Search your library for a green creature card with mana value X or less, put it onto the battlefield, then shuffle.',
      DUMMY_CARD
    );
    expect(gsz.some((a) => a.type === 'search_library')).toBe(false);
    expect(gsz).toEqual([
      {
        type: 'scripted_handler',
        scriptId: 'dynamic:search_library:self:1:green_creature_card_with_mana_value_x_or_less:battlefield',
      },
    ]);

    const enlightened = parseExtendedEffectClause(
      'Search your library for an artifact or enchantment card, reveal it, then shuffle and put that card on top.',
      DUMMY_CARD
    );
    expect(enlightened.some((a) => a.type === 'search_library')).toBe(false);
    expect(enlightened).toEqual([
      { type: 'scripted_handler', scriptId: 'search_library:self:1:artifact_or_enchantment_card:top_of_library' },
    ]);

    const diabolicRev = parseExtendedEffectClause(
      'Search your library for up to X cards, put those cards into your hand, then shuffle.',
      DUMMY_CARD
    );
    expect(diabolicRev.some((a) => a.type === 'search_library')).toBe(false);
    expect(diabolicRev).toEqual([{ type: 'scripted_handler', scriptId: 'dynamic:search_library:self:up_to_x:cards:hand' }]);

    const imperialRecruiter = parseExtendedEffectClause(
      'Search your library for a creature card with power 2 or less, reveal it, put it into your hand, then shuffle.',
      DUMMY_CARD
    );
    expect(imperialRecruiter.some((a) => a.type === 'search_library')).toBe(false);
    expect(imperialRecruiter).toEqual([
      { type: 'scripted_handler', scriptId: 'search_library:self:1:creature_card_with_power_2_or_less:hand' },
    ]);

    const giftOfEstates = parseExtendedEffectClause(
      'Search your library for up to three Plains cards, reveal them, put them into your hand, then shuffle.',
      DUMMY_CARD
    );
    expect(giftOfEstates).toEqual([{ type: 'scripted_handler', scriptId: 'search_library:self:up_to_3:plains:hand:untapped' }]);

    const nonlandSearch = parseExtendedEffectClause(
      'Search your library for a nonland card, put it into your hand, then shuffle.',
      DUMMY_CARD
    );
    expect(nonlandSearch.some((a) => a.type === 'search_library')).toBe(false);
    expect(nonlandSearch).toEqual([{ type: 'scripted_handler', scriptId: 'search_library:self:1:nonland_card:hand' }]);

    const extract = parseExtendedEffectClause('Search your library for a card, exile it, then shuffle.', DUMMY_CARD);
    expect(extract.some((a) => a.type === 'search_library')).toBe(false);
    expect(extract).toEqual([{ type: 'scripted_handler', scriptId: 'search_library:self:1:card:exile' }]);
  });

  it('Defect #4: strictly classifies opponent/any spell triggers and rejects unanchored trigger qualifiers', () => {
    const dummy = card({ name: 'Raiyuu', typeLine: 'Legendary Creature', oracleText: '' });

    const oppInstSorc = parseTriggerHeader('Whenever an opponent casts an instant or sorcery spell', dummy);
    expect(oppInstSorc?.kind).toBe('opponent_casts_instant_or_sorcery');
    expect(oppInstSorc?.actorScope).toBe('opponent');

    const anyNoncreature = parseTriggerHeader('Whenever a player casts a noncreature spell', dummy);
    expect(anyNoncreature?.kind).toBe('any_casts_noncreature');
    expect(anyNoncreature?.actorScope).toBe('any');

    const oppCreatureSpell = parseTriggerHeader('Whenever an opponent casts a creature spell', dummy);
    expect(oppCreatureSpell?.kind).toBe('opponent_casts_creature');
    expect(oppCreatureSpell?.actorScope).toBe('opponent');

    const oppArtifactEtb = parseTriggerHeader("Whenever an artifact enters under an opponent's control", dummy);
    expect(oppArtifactEtb?.kind).toBe('artifact_etb');
    expect(oppArtifactEtb?.actorScope).toBe('opponent');

    // Unrecognized filters/qualifiers MUST return null instead of dropping restrictions
    expect(parseTriggerHeader('Whenever you cast a green spell', dummy)).toBeNull();
    expect(parseTriggerHeader('Whenever you cast your second spell each turn', dummy)).toBeNull();
    expect(parseTriggerHeader('Whenever Raiyuu attacks alone', dummy)).toBeNull();
    expect(parseTriggerHeader('When Raiyuu enters or leaves the battlefield', dummy)).toBeNull();
    expect(parseTriggerHeader('Whenever a creature enters the battlefield from a graveyard', dummy)).toBeNull();
    expect(
      parseTriggerHeader('Whenever an opponent draws a card except the first one they draw in each of their draw steps', dummy)
    ).toBeNull();
    expect(parseTriggerHeader('Whenever you gain life for the first time each turn', dummy)).toBeNull();
  });

  it('Defect #5: rejects non-keyword sentences, conditional anthems, loses-keyword traps, and preserves parameterized protection', () => {
    const flyingAnthem = card({
      name: 'Favorable Winds',
      typeLine: 'Enchantment',
      oracleText: 'Flying creatures get +1/+1.',
    });
    const fwReport = classifyCardCoverage(flyingAnthem, parseExtendedCardEffects(flyingAnthem));
    expect(fwReport.tier).toBe('manual');
    expect(fwReport.unrecognizedClauses).toContain('Flying creatures get +1/+1.');

    const cantBlockFlying = card({
      name: 'Ground Guard',
      typeLine: 'Creature — Elf',
      oracleText: "Flying creatures can't block this creature.",
      power: '2',
      toughness: '2',
    });
    const cbfReport = classifyCardCoverage(cantBlockFlying, parseExtendedCardEffects(cantBlockFlying));
    expect(cbfReport.tier).toBe('partial');
    expect(cbfReport.unrecognizedClauses).toContain("Flying creatures can't block this creature.");

    const condStaticKw = card({
      name: 'Metalcraft Anthem',
      typeLine: 'Enchantment',
      oracleText: 'Creatures you control have flying as long as you control an artifact.',
    });
    expect(parseExtendedCardEffects(condStaticKw)).toEqual([]);
    expect(classifyCardCoverage(condStaticKw, []).tier).toBe('manual');

    const condAnthem = card({
      name: 'Your Turn Anthem',
      typeLine: 'Enchantment',
      oracleText: "Creatures you control get +1/+1 and have vigilance as long as it's your turn.",
    });
    expect(parseExtendedCardEffects(condAnthem)).toEqual([]);

    const basePtEquip = card({
      name: 'Ensoul Blade',
      typeLine: 'Artifact — Equipment',
      oracleText: 'Equipped creature has base power and toughness 4/4 and has flying.\nEquip {2}',
    });
    const bpeEffs = parseExtendedCardEffects(basePtEquip);
    expect(bpeEffs.some((e) => e.timing === 'static')).toBe(false);
    expect(classifyCardCoverage(basePtEquip, bpeEffs).tier).toBe('partial');

    // Capitalized "Other Elves you control get +1/+1." compiles accurately!
    const elvishArchdruid = card({
      name: 'Elvish Archdruid',
      typeLine: 'Creature — Elf Druid',
      oracleText: 'Other Elves you control get +1/+1.',
      power: '2',
      toughness: '2',
    });
    expect(parseExtendedCardEffects(elvishArchdruid)[0].actions).toEqual([
      { type: 'scripted_handler', scriptId: 'static_tribal_anthem:elves:other_own:+1/+1' },
    ]);

    // "gains flying and loses defender" MUST NOT grant Defender!
    expect(parseExtendedEffectClause('Target creature gains flying and loses defender until end of turn.', DUMMY_CARD)).toEqual([]);

    // Parameterized protection preserves "from red" (never bare "Protection")
    expect(parseExtendedEffectClause('Target creature gains protection from red until end of turn.', DUMMY_CARD)).toEqual([
      { type: 'scripted_handler', scriptId: 'grant_keywords_eot:target_creature:protection_from_red' },
    ]);
  });

  it('Defect #6 & #7: keeps GY self-recursion off-battlefield, preserves typed/X/all costs, tightens isManaAbility, and splits multi-color Add {U}{B}', () => {
    const reassembling = card({
      name: 'Reassembling Skeleton',
      typeLine: 'Creature — Skeleton Warrior',
      oracleText: '{1}{B}: Return Reassembling Skeleton from your graveyard to the battlefield tapped.',
      power: '1',
      toughness: '1',
    });
    const rsEffs = parseExtendedCardEffects(reassembling);
    expect(rsEffs).toHaveLength(1);
    expect(rsEffs[0].timing).toBe('static');
    expect(rsEffs[0].activationCost).toBeUndefined();

    const sanitariumSkel = card({
      name: 'Sanitarium Skeleton',
      typeLine: 'Creature — Skeleton',
      oracleText: '{2}{B}: Return Sanitarium Skeleton from your graveyard to your hand.',
      power: '1',
      toughness: '2',
    });
    const ssEffs = parseExtendedCardEffects(sanitariumSkel);
    expect(ssEffs).toHaveLength(1);
    expect(ssEffs[0].timing).toBe('static');
    expect(ssEffs[0].activationCost).toBeUndefined();

    // Typed discard preserves filter and does NOT collapse to generic discard: 1
    const seismicAssault = card({
      name: 'Seismic Assault',
      typeLine: 'Enchantment',
      oracleText: 'Discard a land card: Seismic Assault deals 2 damage to any target.',
    });
    const saCost = parseFullActivationCost('Discard a land card', seismicAssault)!;
    expect(saCost.discard).toBe(1);
    expect(saCost.discardFilter).toBe('land');
    const saEffs = parseExtendedCardEffects(seismicAssault);
    expect(saEffs[0].activationCost?.discard).toBeUndefined();
    expect(saEffs[0].id).toContain('discard_land_1');

    // X and "all" in activation costs NEVER collapse to 1
    const exileX = parseFullActivationCost('Exile X cards from your graveyard', DUMMY_CARD)!;
    expect(exileX.exileFromGraveyard).toEqual({ count: 0, isX: true, filter: 'any' });

    const tapX = parseFullActivationCost('Tap X untapped creatures you control', DUMMY_CARD)!;
    expect(tapX.tapUntapped).toEqual({ count: 0, isX: true, filter: 'creatures' });

    const removeAll = parseFullActivationCost('Remove all charge counters from Test Card', DUMMY_CARD);
    expect(removeAll === null || removeAll.unrecognizedParts.length > 0).toBe(true);

    // Extra-cost mana abilities MUST NOT be marked timing: 'mana_ability'
    const heritageDruid = card({
      name: 'Heritage Druid',
      typeLine: 'Creature — Elf Druid',
      oracleText: 'Tap three untapped Elves you control: Add {G}{G}{G}.',
      power: '1',
      toughness: '1',
    });
    expect(parseExtendedCardEffects(heritageDruid)[0].timing).toBe('activated');

    const discardMana = card({
      name: 'Skirk Prospector Stone',
      typeLine: 'Artifact',
      oracleText: '{T}, Discard a card: Add {R}{R}.',
    });
    expect(parseExtendedCardEffects(discardMana)[0].timing).toBe('activated');

    // Defect #7: Multi-color "Add {U}{B}" emits separate {U} and {B} add_mana actions (never 2 {U}!)
    const dimirSignet = card({
      name: 'Dimir Signet',
      typeLine: 'Artifact',
      oracleText: '{1}, {T}: Add {U}{B}.',
    });
    const dsEffs = parseExtendedCardEffects(dimirSignet);
    expect(dsEffs).toHaveLength(1);
    expect(dsEffs[0].timing).toBe('mana_ability');
    expect(dsEffs[0].actions).toEqual([
      { type: 'add_mana', colors: ['U'], amount: 1 },
      { type: 'add_mana', colors: ['B'], amount: 1 },
    ]);
  });
});
