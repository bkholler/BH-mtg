import type {
  CardData,
  CardInstance,
  GameState,
  ManaColor,
  PlayerState,
  StackItem,
  TargetRef,
  TriggerCondition,
} from '@/types';
import {
  createTokenCardInstance,
  getActiveFaceOracleText,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  getSelectedModeClauses,
  hasActiveLayerEffects,
  hasKeyword,
  isActiveCreature,
  isActivePlaneswalker,
  isArtifact,
  isBasicLand,
  isCreature,
  isEnchantment,
  isInstant,
  isLand,
  isLegendary,
  isPermanentCard,
  isPlaneswalker,
  isSorcery,
} from './cardUtils';
import { evaluateCardCharacteristics, evaluateContinuousEffects } from './layers';
import {
  fireF2CreatureDamagedHooks,
  getTurnNoncombatDamageToOpponents,
  recordNoncombatDamageToOpponent,
} from './fdtomlinSpellsCreaturesA';
import { parseManaCost } from './mana';
import {
  applyCounterReplacements,
  applyDamageReplacements,
  applyLifeChangeReplacements,
  applyPlayerCounterReplacements,
  applyTokenReplacements,
  hasBattlefieldCreatureSubtype,
  isPhasedOut,
} from './replacements';
import { shuffleArray } from './rng';
import {
  appendLog,
  canTargetPermanent,
  getInternalTagValue,
  getSpellCopiesCreatedThisTurn,
  getStablePlayerTagAnchor,
  hasNonlandLeftThisTurn,
  playerCantWinGame,
  moveCardToZone,
  recordCreatureDamagedBySource,
  recordSpellCopyCreatedThisTurn,
  recordTokensCreatedThisTurn,
  recordTurnLifeChange,
  removeInternalTag,
  removePermanentFromCombat,
  setInternalTag,
  shufflePlayerLibrary,
  tryApplyUmbraArmor,
} from './sba';

/** Emit `counters_put` trigger safely from extended handlers (e.g. Vigor preventing damage into +1/+1 counters). */
function emitExtCountersPut(
  cb: ExtendedRuntimeCallbacks,
  state: GameState,
  targetInstanceId: string,
  actorPlayerId: string,
  counterType: string,
  counterAmount: number,
  events: string[]
): void {
  if (counterAmount <= 0) return;
  (
    cb.fireTrigger as (
      st: GameState,
      cond: TriggerCondition,
      ctx: {
        sourceInstanceId?: string;
        actorPlayerId?: string;
        counterType?: string;
        counterAmount?: number;
        xValue?: number;
      },
      evs: string[]
    ) => void
  )(
    state,
    'counters_put',
    {
      sourceInstanceId: targetInstanceId,
      actorPlayerId,
      counterType,
      counterAmount,
      xValue: counterAmount,
    },
    events
  );
}

/** Fire Stuffy Doll / Apex Altisaur / Metropolis Reformer noncombat creature damage hooks (Layer 6 & face-down safe). */
function handleExtNoncombatCreatureDamageHooks(
  state: GameState,
  damagedInst: CardInstance,
  amount: number,
  events?: string[],
  cb?: ExtendedRuntimeCallbacks
): void {
  if (amount <= 0 || damagedInst.zone !== 'battlefield' || damagedInst.faceDown) return;
  fireF2CreatureDamagedHooks(state, damagedInst, amount, events ?? []);
  const needsLayerCheck =
    (damagedInst.counters?.['__sakashima_clone_active'] ?? 0) > 0 ||
    hasActiveLayerEffects(state, damagedInst.instanceId);
  const lm = needsLayerCheck ? evaluateContinuousEffects(state, { battlefieldOnly: true }) : null;
  if (lm?.[damagedInst.instanceId]?.abilitiesRemoved) return;
  const low = (lm?.[damagedInst.instanceId]?.activeName ?? damagedInst.card.name).trim().toLowerCase();
  if (low !== 'stuffy doll' && low !== 'apex altisaur' && low !== 'metropolis reformer') return;
  if (low === 'metropolis reformer') {
    if (state.stack.length <= 40) {
      state.stack.push({
        id: `stk_metro_${state.actionSequence}_${state.stack.length + 1}_${damagedInst.instanceId}`,
        kind: 'triggered_ability',
        sourceInstanceId: damagedInst.instanceId,
        controllerId: damagedInst.controllerId,
        cardName: damagedInst.card.name,
        card: damagedInst.card,
        abilityText: `Metropolis Reformer was dealt ${amount} damage: you gain ${amount} life.`,
        targets: [],
        automationTier: 'scripted',
        compiledEffects: [
          {
            id: `f3_metropolis_dmg_${state.actionSequence}_${state.stack.length}`,
            timing: 'triggered',
            actions: [{ type: 'gain_life', amount, target: 'self' }],
            description: `You gain ${amount} life.`,
            tier: 'scripted',
          },
        ],
        createdAtTurn: state.turnNumber,
      });
      events?.push(`Metropolis Reformer triggers (gain ${amount} life).`);
    }
    return;
  }
  if (low === 'stuffy doll') {
    const chosenPid =
      getInternalTagValue(damagedInst, 'chosen_player') ??
      state.players.find((p) => p.id !== damagedInst.controllerId && !p.eliminated)?.id;
    const chosenPlayer = chosenPid ? state.players.find((p) => p.id === chosenPid && !p.eliminated) : null;
    if (chosenPlayer) {
      applyExtPlayerDamage(state, damagedInst.instanceId, chosenPlayer, amount, false, events, cb);
      events?.push(`Stuffy Doll deals ${amount} damage to ${chosenPlayer.name}.`);
    }
  } else if (low === 'apex altisaur') {
    const enrageKey = `enrage_t${state.turnNumber}`;
    const used = parseInt(getInternalTagValue(damagedInst, enrageKey) ?? '0', 10) || 0;
    if (used < 3 && state.stack.length <= 40) {
      setInternalTag(damagedInst, enrageKey, String(used + 1));
      state.stack.push({
        id: `stk_enrage_${state.actionSequence}_${state.stack.length + 1}_${damagedInst.instanceId}`,
        kind: 'triggered_ability',
        sourceInstanceId: damagedInst.instanceId,
        controllerId: damagedInst.controllerId,
        cardName: damagedInst.card.name,
        card: damagedInst.card,
        abilityText:
          "Enrage — Whenever Apex Altisaur is dealt damage, it fights up to one target creature you don't control.",
        targets: [],
        automationTier: 'scripted',
        compiledEffects: [
          {
            id: 'enrage_apex_fight',
            timing: 'triggered',
            actions: [{ type: 'scripted_handler', scriptId: 'v4:fight' }],
            description: 'Enrage — Apex Altisaur fights up to one target opposing creature.',
            tier: 'scripted',
          },
        ],
        createdAtTurn: state.turnNumber,
      });
    }
  }
}

/** Apply damage replacement outcome (Vigor counters, Ancient Adamantoise redirect, deathtouch, Stuffy/Apex hooks) for creature damage. */
function applyExtCreatureDamage(
  state: GameState,
  sourceId: string | null,
  target: CardInstance,
  amount: number,
  hasDeathtouch: boolean,
  events: string[],
  cb: ExtendedRuntimeCallbacks,
  sourceCard?: CardData | null
): number {
  const rep = applyDamageReplacements(
    state,
    sourceId,
    { kind: 'creature', id: target.instanceId },
    amount,
    false,
    false,
    sourceCard
  );
  if (rep.vigorTargetId && rep.vigorCounterCount && rep.vigorCounterCount > 0) {
    const vt = state.cards[rep.vigorTargetId];
    if (vt && vt.zone === 'battlefield') {
      const cRep = applyCounterReplacements(state, vt.instanceId, '+1/+1', rep.vigorCounterCount, 'effect');
      if (cRep.finalAmount > 0) {
        vt.counters['+1/+1'] = (vt.counters['+1/+1'] ?? 0) + cRep.finalAmount;
        emitExtCountersPut(cb, state, vt.instanceId, vt.controllerId, '+1/+1', cRep.finalAmount, events);
      }
    }
    return 0;
  }
  if (rep.prevented || rep.finalAmount <= 0) return 0;
  const actual =
    rep.redirectToCreatureId && state.cards[rep.redirectToCreatureId]?.zone === 'battlefield'
      ? state.cards[rep.redirectToCreatureId]
      : target;
  actual.damageMarked += rep.finalAmount;
  if (sourceId) {
    recordCreatureDamagedBySource(state, actual, sourceId);
  }
  if (hasDeathtouch) {
    setInternalTag(actual, 'deathtouch_damaged', '1');
  }
  handleExtNoncombatCreatureDamageHooks(state, actual, rep.finalAmount, events, cb);
  return rep.finalAmount;
}

/** Apply damage replacement outcome (Vigor counters, Ancient Adamantoise redirect, life loss, Stuffy/Apex hooks) for player damage. */
function applyExtPlayerDamage(
  state: GameState,
  sourceId: string | null,
  targetPlayer: GameState['players'][number],
  amount: number,
  hasDeathtouch: boolean,
  events?: string[],
  cb?: ExtendedRuntimeCallbacks
): number {
  const rep = applyDamageReplacements(state, sourceId, { kind: 'player', id: targetPlayer.id }, amount, false);
  if (rep.reflectedDamage) {
    const refl = rep.reflectedDamage;
    const reflTarget = state.players.find((p) => p.id === refl.targetPlayerId && !p.eliminated);
    if (reflTarget && refl.amount > 0) {
      const rLifeRep = applyLifeChangeReplacements(state, reflTarget.id, -refl.amount);
      if (!rLifeRep.blocked && rLifeRep.finalDelta !== 0) {
        reflTarget.life += rLifeRep.finalDelta;
        recordTurnLifeChange(state, reflTarget.id, rLifeRep.finalDelta);
        if (cb && events) emitLoseLifeIfNegative(cb, state, reflTarget.id, rLifeRep.finalDelta, events);
      }
    }
  }
  if (rep.vigorTargetId && rep.vigorCounterCount && rep.vigorCounterCount > 0) {
    const vt = state.cards[rep.vigorTargetId];
    if (vt && vt.zone === 'battlefield') {
      const cRep = applyCounterReplacements(state, vt.instanceId, '+1/+1', rep.vigorCounterCount, 'effect');
      if (cRep.finalAmount > 0) {
        vt.counters['+1/+1'] = (vt.counters['+1/+1'] ?? 0) + cRep.finalAmount;
        if (cb && events) {
          emitExtCountersPut(cb, state, vt.instanceId, vt.controllerId, '+1/+1', cRep.finalAmount, events);
        }
      }
    }
    return 0;
  }
  if (rep.prevented || rep.finalAmount <= 0) {
    if (rep.prevented && amount > 0 && state.settings.rulesMode !== 'full_manual') {
      const lmPrev = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
      for (const bfId of state.zones.battlefield) {
        const sq = state.cards[bfId];
        if (!sq || isPhasedOut(sq) || sq.faceDown || sq.controllerId !== targetPlayer.id) continue;
        if (lmPrev?.[bfId]?.abilitiesRemoved) continue;
        if ((lmPrev?.[bfId]?.activeName ?? sq.card.name).trim().toLowerCase() !== 'selfless squire') continue;
        if (state.stack.length > 40) break;
        state.stack.push({
          id: `stk_squire_${state.actionSequence}_${state.stack.length + 1}_${bfId}`,
          kind: 'triggered_ability',
          sourceInstanceId: bfId,
          controllerId: sq.controllerId,
          cardName: sq.card.name,
          card: sq.card,
          abilityText: `Put ${amount} +1/+1 counter(s) on Selfless Squire.`,
          targets: [],
          automationTier: 'scripted',
          compiledEffects: [
            {
              id: `f3_squire_prevent_${state.actionSequence}_${state.stack.length}`,
              timing: 'triggered',
              actions: [{ type: 'add_counters', counterType: '+1/+1', amount, target: 'self' }],
              description: `Put ${amount} +1/+1 counter(s) on Selfless Squire.`,
              tier: 'scripted',
            },
          ],
          createdAtTurn: state.turnNumber,
        });
        events?.push(`Selfless Squire triggers (+${amount} +1/+1 counter(s)).`);
      }
    }
    return 0;
  }
  if (rep.redirectToCreatureId && state.cards[rep.redirectToCreatureId]?.zone === 'battlefield') {
    const redir = state.cards[rep.redirectToCreatureId];
    redir.damageMarked += rep.finalAmount;
    if (sourceId) {
      recordCreatureDamagedBySource(state, redir, sourceId);
    }
    if (hasDeathtouch) {
      setInternalTag(redir, 'deathtouch_damaged', '1');
    }
    handleExtNoncombatCreatureDamageHooks(state, redir, rep.finalAmount, events, cb);
    return rep.finalAmount;
  }
  const lifeRep = applyLifeChangeReplacements(state, targetPlayer.id, -rep.finalAmount);
  if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
    targetPlayer.life += lifeRep.finalDelta;
    recordTurnLifeChange(state, targetPlayer.id, lifeRep.finalDelta);
    if (cb && events) emitLoseLifeIfNegative(cb, state, targetPlayer.id, lifeRep.finalDelta, events);
  }
  const srcCtrlId = sourceId ? state.cards[sourceId]?.controllerId : undefined;
  if (srcCtrlId && events) {
    recordNoncombatDamageToOpponent(state, srcCtrlId, targetPlayer.id, rep.finalAmount, events);
  }
  if (cb && events) {
    cb.onSunDropletDamage?.(state, targetPlayer.id, rep.finalAmount, events);
  }
  return rep.finalAmount;
}

export interface ExtendedRuntimeCallbacks {
  drawCards: (state: GameState, playerId: string, count: number, events: string[]) => void;
  fireTrigger: (
    state: GameState,
    condition: 'etb' | 'dies' | 'landfall' | 'gain_life',
    context: {
      sourceInstanceId?: string;
      actorPlayerId?: string;
      xValue?: number;
      counterType?: string;
      counterAmount?: number;
      previousActiveFaceIndex?: number;
      destroyedByPlayerId?: string;
    },
    events: string[]
  ) => void;
  onTapOpponentCreature?: (
    state: GameState,
    actorPlayerId: string,
    tappedInstanceId: string,
    events: string[]
  ) => void;
  onNineLivesPrevent?: (state: GameState, nineLivesId: string, events: string[]) => void;
  onSpiritLinkDamage?: (state: GameState, sourceInstanceId: string, dealtAmount: number, events: string[]) => void;
  onSunDropletDamage?: (state: GameState, damagedPlayerId: string, dealtAmount: number, events: string[]) => void;
}

/**
 * Safely emit any `TriggerCondition` (including `'sacrifice'`, `'discard'`, `'lose_life'`, `'tap_for_mana'`, `'counters_put'`)
 * while keeping `ExtendedRuntimeCallbacks['fireTrigger']` structurally compatible with `effects.ts`.
 */
function emitTrigger(
  cb: ExtendedRuntimeCallbacks,
  state: GameState,
  condition: TriggerCondition,
  context: {
    sourceInstanceId?: string;
    actorPlayerId?: string;
    xValue?: number;
    producedColor?: ManaColor;
    counterType?: string;
    counterAmount?: number;
    previousActiveFaceIndex?: number;
    extraObservers?: Array<{ instanceId: string; controllerId: string; activeFaceIndex?: number }>;
    simultaneousDiedIds?: Set<string>;
    selfAbilitiesRemoved?: boolean;
    destroyedByPlayerId?: string;
  },
  events: string[]
): void {
  (
    cb.fireTrigger as (
      st: GameState,
      cond: TriggerCondition,
      ctx: {
        sourceInstanceId?: string;
        actorPlayerId?: string;
        xValue?: number;
        producedColor?: ManaColor;
        counterType?: string;
        counterAmount?: number;
        previousActiveFaceIndex?: number;
        extraObservers?: Array<{ instanceId: string; controllerId: string; activeFaceIndex?: number }>;
        simultaneousDiedIds?: Set<string>;
        selfAbilitiesRemoved?: boolean;
        destroyedByPlayerId?: string;
      },
      evs: string[]
    ) => void
  )(state, condition, context, events);
}

/** Emit gross `lose_life` whenever `finalDelta < 0` so life loss triggers (e.g. Mindcrank) fire accurately even alongside life gain. */
function emitLoseLifeIfNegative(
  cb: ExtendedRuntimeCallbacks,
  state: GameState,
  playerId: string,
  finalDelta: number,
  events: string[]
): void {
  if (finalDelta < 0) {
    emitTrigger(cb, state, 'lose_life', { actorPlayerId: playerId, xValue: Math.abs(finalDelta) }, events);
  }
}

const WUBRG: readonly ManaColor[] = ['W', 'U', 'B', 'R', 'G'];

/**
 * Strict allowlist of `static_engine:*` scriptIds backed by genuine live enforcement
 * in `layers.ts`, `replacements.ts`, `effects.ts`, `dynamicRuntime.ts`, `runtimeHandlers.ts`,
 * `mana.ts`, or `reducer.ts`. Unimplemented static IDs MUST fail closed (`false`).
 */
export const IMPLEMENTED_STATIC_ENGINE_IDS: ReadonlySet<string> = new Set<string>([
  'static_engine:artifact_power_bonus',
  'static_engine:blackblade_lands',
  'static_engine:conditional_etb_land',
  'static_engine:creature_count_power',
  'static_engine:equipped_unblockable',
  'static_engine:faeburrow_pt',
  'static_engine:hand_size_pt',
  'static_engine:life_30_buff',
  'static_engine:modular',
  'static_engine:teysa_tokens',
  'static_engine:urborg_swamps',
  'static_engine:yavimaya_forests',
  'static_engine:dryad_land_types',
  'static_engine:shockland_etb',
  'static_engine:opp_creatures_tapped',
  'static_engine:blind_obedience',
  'static_engine:dauthi_exile',
  'static_engine:cost_reduction',
  'static_engine:panharmonicon',
  'static_engine:doubling_season_tokens',
  'static_engine:doubling_season_counters',
  'static_engine:parallel_lives',
  'static_engine:anointed_procession',
  'static_engine:hardened_scales',
  'static_engine:branching_evolution',
  'static_engine:isshin_doubler',
  'static_engine:teysa_doubler',
  'static_engine:roaming_throne',
  'static_engine:spell_trigger_doubler',
  'static_engine:wizard_shaman_doubler',
  'static_engine:all_creature_types',
  'static_engine:anger_haste',
  'static_engine:play_lands_top',
  'static_engine:grant_flash',
  'static_engine:conditional_etb_land',
  'static_engine:academy_manufactor',
  'static_engine:adrix_nev_tokens',
  'static_engine:exalted_sunborn_tokens',
  'static_engine:peregrin_took_food',
  'static_engine:alhammarrets_archive',
  'static_engine:angel_of_vitality',
  'static_engine:gisela_damage',
  'static_engine:twinflame_tyrant',
  'static_engine:dolmen_gate',
  'static_engine:statecraft',
  'static_engine:ghostly_prison',
  'static_engine:propaganda',
  'static_engine:windborn_muse',
  'static_engine:sphere_of_safety',
  'static_engine:crawlspace',
  'static_engine:silent_arbiter',
  'static_engine:mirri_combat',
  'static_engine:tetsuko_unblockable',
  'static_engine:no_mercy',
  'static_engine:dissipation_field',
  'static_engine:darksteel_mutation',
  'static_engine:imprisoned_in_the_moon',
  'static_engine:laboratory_maniac',
  'static_engine:mirror_gallery',
  'static_engine:sakashima_legend_rule',
  'static_engine:jaheira_tokens_mana',
  'static_engine:enduring_vitality_mana',
  'static_engine:night_sweets_foods_mana',
  'static_engine:wild_growth_mana',
  'static_engine:utopia_sprawl_mana',
  'static_engine:liesa_exile_opp_dies',
  'static_engine:gisa_exile_opp_dies',
  'static_engine:solitary_confinement',
  'static_engine:reidane_static',
  'static_engine:valkmira_shield',
  'static_engine:bad_moon',
  'static_engine:favorable_winds',
  'static_engine:sokkas_charge',
  'static_engine:grand_abolisher',
  'static_engine:drana_and_linvala',
  'static_engine:heartstone',
  'static_engine:crackdown',
  'static_engine:meekstone',
  'static_engine:smoke',
  'static_engine:warring_triad_body',
  'static_engine:vadmir_new_blood',
  'static_engine:hylda_tap_trigger',
  'static_engine:sharae_tap_draw',
  'static_engine:rhoda_tap_counter',
  'static_engine:glaring_spotlight',
  'static_engine:kira_glass_spinner',
  'static_engine:lantern_of_insight',
  'static_engine:professor_hojo',
  'static_engine:clan_crafter',
  'static_engine:play_lands_from_graveyard',
  'static_engine:renown',
  'static_engine:esix_fractal_bloom',
  'static_engine:edgar_gy_artifact',
  'static_engine:banon_gy_creature',
  'static_engine:satoru_ninjutsu',
  'static_engine:aggressive_mining',
  'static_engine:dredge',
  'static_engine:cyan_cost_reduce',
  'static_engine:clone_on_etb',
  'static_engine:kutzil_stax',
  'static_engine:voice_victory_stax',
  'static_engine:aven_interrupter_tax',
  'static_engine:springleaf_parade_mana',
  'static_engine:benders_waterskin_untap',
  'static_engine:unbound_flourishing',
  'static_engine:honest_work',
  'static_engine:devotion_not_creature',
  'static_engine:abomination_cda',
  'static_engine:curse_of_exhaustion',
  'static_engine:aether_tunnel',
  'static_engine:alpha_authority',
  'static_engine:ancestral_mask',
  'static_engine:animal_boneyard',
  'static_engine:auramancers_guise',
  'static_engine:combat_research',
  'static_engine:cant_attack_or_block_enchanted',
  'static_engine:umbra_armor',
  'static_engine:invisibility_walls_only',
  'static_engine:on_serras_wings',
  'static_engine:shardmages_rescue',
  'static_engine:shielding_plax',
  'static_engine:spirit_link_damage',
  'static_engine:travelers_cloak',
  'static_engine:unable_to_scream',
  'static_engine:underworld_connections',
  'static_engine:illusionists_bracers',
  'static_engine:elderfang_venom',
  'static_engine:legions_initiative',
  'static_engine:nine_lives',
  'static_engine:nowhere_to_run',
  'static_engine:paladin_class',
  'static_engine:solitary_sanctuary_tap',
  'static_engine:torture_pit',
  'static_engine:trouble_in_pairs_skip_extra',
  'static_engine:verity_circle_tap',
  'static_engine:banner_of_kinship',
  'static_engine:cursed_mirror',
  'static_engine:cant_be_sacrificed',
  'static_engine:key_to_the_city_untap',
  'static_engine:mirror_box',
  'static_engine:enter_under_opponent_control',
  'static_engine:profane_memento',
  'static_engine:sun_droplet_damage',
  'static_engine:double_life_gain',
  'static_engine:ashiok_life_exile',
  'static_engine:planeswalker_loyalty_scripted',
  // Wave F3 (70 Creatures M-Z)
  'static_engine:metropolis_reformer_hexproof',
  'static_engine:metropolis_reformer_damage_lifegain',
  'static_engine:clone_own_creature',
  'static_engine:miserys_shadow_exile',
  'static_engine:naiad_cost_reduction',
  'static_engine:ninjutsu:{3}{B}',
  'static_engine:nils_counter_attack_tax',
  'static_engine:oviya_attacking_opp_trample',
  'static_engine:enters_with_x_plus1_counters',
  'static_engine:primordial_hydra_trample',
  'static_engine:prosper_pact_boon',
  'static_engine:quilled_sliver_grant',
  'static_engine:rakdos_cast_restriction',
  'static_engine:rakdos_cost_reduction',
  'static_engine:cascade',
  'static_engine:clone_entered_this_turn',
  'static_engine:convoke',
  'static_engine:selfless_squire_prevent_trigger',
  'static_engine:senu_unblocked_return',
  'static_engine:setzer_coin_win',
  'static_engine:unblockable_self',
  'static_engine:skyhunter_lieutenant_melee',
  'static_engine:sower_of_discord',
  'static_engine:protection_multicolored',
  'static_engine:spellwild_ouphe',
  'static_engine:steel_golem',
  'static_engine:stridehangar_thopter_replacement',
  'static_engine:clone_any_creature',
  'static_engine:teething_wurmlet_deathtouch',
  'static_engine:temur_battlecrier_cost',
  'static_engine:tidal_barracuda_flash',
  'static_engine:tidal_barracuda_silence',
  'static_engine:timber_paladin',
  'static_engine:umbra_mystic',
  'static_engine:valley_questcaller_lord',
  'static_engine:voice_of_the_blessed',
  'static_engine:weeping_angel_combat_shuffle',
  'static_engine:commander_ninjutsu:{U}{B}',
]);

function nextDetId(state: GameState, prefix: string, salt = 0): string {
  const bfLen = state.zones.battlefield.length;
  let n = salt;
  let id = `${prefix}_${state.actionSequence}_${state.turnNumber}_${bfLen}_${n}`;
  while (state.cards[id]) {
    n += 1;
    id = `${prefix}_${state.actionSequence}_${state.turnNumber}_${bfLen}_${n}`;
  }
  return id;
}

function spawnTokens(
  state: GameState,
  controllerId: string,
  spec: {
    count: number;
    name: string;
    power: number;
    toughness: number;
    colors: ManaColor[];
    typeLine: string;
    keywords?: string[];
    oracleText?: string;
    tapped?: boolean;
  },
  events: string[],
  cb: ExtendedRuntimeCallbacks
): number {
  const isCreatureTok = spec.typeLine.toLowerCase().includes('creature');
  const isArtifactTok = spec.typeLine.toLowerCase().includes('artifact');
  const rep = applyTokenReplacements(state, controllerId, spec.count, {
    isCreatureToken: isCreatureTok,
    isArtifactToken: isArtifactTok,
    tokenName: spec.name,
    tokenTypeLine: spec.typeLine,
  });
  const esixCopy = rep.replaceWithCopyOf;
  for (let i = 0; i < rep.finalCount; i++) {
    const id = nextDetId(state, 'rtok', i);
    const inst = createTokenCardInstance({
      instanceId: id,
      controllerId,
      name: esixCopy ? esixCopy.name : spec.name,
      power: esixCopy ? esixCopy.power : spec.power,
      toughness: esixCopy ? esixCopy.toughness : spec.toughness,
      colors: esixCopy ? esixCopy.colors : spec.colors,
      typeLine: esixCopy ? esixCopy.typeLine : spec.typeLine,
      keywords: esixCopy ? esixCopy.keywords : spec.keywords,
      oracleText: esixCopy ? esixCopy.oracleText : spec.oracleText,
      turnNumber: state.turnNumber,
    });
    if (spec.tapped) inst.tapped = true;
    state.cards[id] = inst;
    state.zones.battlefield.push(id);
    cb.fireTrigger(state, 'etb', { sourceInstanceId: id, actorPlayerId: controllerId }, events);
  }
  if (rep.finalCount > 0) {
    recordTokensCreatedThisTurn(state, controllerId, rep.finalCount);
  }
  if (rep.extraTokens) {
    for (const extra of rep.extraTokens) {
      for (let ei = 0; ei < extra.count; ei++) {
        const extraId = nextDetId(state, 'rtokx', rep.finalCount + ei + 1);
        state.cards[extraId] = createTokenCardInstance({
          instanceId: extraId,
          controllerId: extra.controllerId,
          name: extra.name,
          power: extra.power,
          toughness: extra.toughness,
          colors: extra.colors,
          typeLine: extra.typeLine,
          keywords: extra.keywords,
          turnNumber: state.turnNumber,
        });
        state.zones.battlefield.push(extraId);
        cb.fireTrigger(state, 'etb', { sourceInstanceId: extraId, actorPlayerId: extra.controllerId }, events);
      }
      if (extra.count > 0) {
        recordTokensCreatedThisTurn(state, extra.controllerId, extra.count);
      }
    }
  }
  return rep.finalCount;
}

function findTargetPermanent(
  state: GameState,
  targets: TargetRef[],
  controllerId: string,
  predicate?: (c: CardInstance) => boolean
): CardInstance | null {
  const layerMap = hasActiveLayerEffects(state)
    ? evaluateContinuousEffects(state, { battlefieldOnly: true })
    : null;
  for (const ref of targets) {
    if (ref.type !== 'card') continue;
    const c = state.cards[ref.instanceId];
    if (!c || c.zone !== 'battlefield') continue;
    if (predicate && !predicate(c)) continue;
    if (!canTargetPermanent(state, c.instanceId, controllerId, layerMap)) continue;
    return c;
  }
  for (const id of state.zones.battlefield) {
    const c = state.cards[id];
    if (!c) continue;
    if (predicate && !predicate(c)) continue;
    if (!canTargetPermanent(state, id, controllerId, layerMap)) continue;
    return c;
  }
  return null;
}

function findTargetPlayer(
  state: GameState,
  targets: TargetRef[],
  controllerId: string,
  preferOpponent = true
): PlayerState | null {
  for (const ref of targets) {
    if (ref.type === 'player') {
      const p = state.players.find((pl) => pl.id === ref.playerId && !pl.eliminated);
      if (p) return p;
    }
  }
  if (preferOpponent) {
    return (
      state.players.find((p) => p.id !== controllerId && !p.eliminated) ??
      state.players.find((p) => p.id === controllerId) ??
      null
    );
  }
  return state.players.find((p) => p.id === controllerId) ?? null;
}

function computeDevotion(state: GameState, playerId: string, color: ManaColor): number {
  let total = 0;
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst || isPhasedOut(inst) || inst.controllerId !== playerId) continue;
    const parsed = parseManaCost(inst.card.manaCost ?? '');
    total += parsed[color];
    if (parsed.hybrid) {
      for (const h of parsed.hybrid) {
        if (h.split('/').includes(color)) total += 1;
      }
    }
    if (parsed.phyrexian) {
      for (const ph of parsed.phyrexian) {
        if (ph === color) total += 1;
      }
    }
  }
  return total;
}

function countMetric(
  state: GameState,
  controllerId: string,
  metric: string,
  xValue?: number
): number {
  const m = metric.toLowerCase();
  if (m === 'x') return Math.max(0, xValue ?? 0);
  if (m === 'creatures_you_control' || m === 'own_creatures') {
    return state.zones.battlefield.filter((id) => {
      const c = state.cards[id];
      return Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card));
    }).length;
  }
  if (m === 'all_creatures' || m === 'creatures') {
    return state.zones.battlefield.filter((id) => {
      const c = state.cards[id];
      return Boolean(c && !isPhasedOut(c) && isCreature(c.card));
    }).length;
  }
  if (m === 'lands_you_control' || m === 'own_lands') {
    return state.zones.battlefield.filter((id) => {
      const c = state.cards[id];
      return Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && isLand(c.card));
    }).length;
  }
  if (m === 'swamps_you_control') {
    const evalMap = hasActiveLayerEffects(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;
    return state.zones.battlefield.filter((id) => {
      const c = state.cards[id];
      if (!c || isPhasedOut(c) || c.controllerId !== controllerId) return false;
      const chars = evalMap ? evalMap[id] : null;
      return (
        c.card.typeLine.toLowerCase().includes('swamp') ||
        Boolean(chars?.subtypes.some((s) => s.toLowerCase() === 'swamp'))
      );
    }).length;
  }
  if (m === 'islands_you_control') {
    const lm = hasActiveLayerEffects(state) ? evaluateContinuousEffects(state, { battlefieldOnly: true }) : null;
    return state.zones.battlefield.filter((id) => {
      const c = state.cards[id];
      if (!c || isPhasedOut(c) || c.controllerId !== controllerId) return false;
      const tl = (lm?.[id]?.typeLine ?? c.card.typeLine).toLowerCase();
      return tl.includes('island');
    }).length;
  }
  if (m === 'artifacts_you_control') {
    return state.zones.battlefield.filter((id) => {
      const c = state.cards[id];
      return Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && isArtifact(c.card));
    }).length;
  }
  if (m === 'greatest_power') {
    let best = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || isPhasedOut(c) || c.controllerId !== controllerId || !isCreature(c.card)) continue;
      const pt = getEffectivePowerToughness(state, id);
      if (pt && pt.power > best) best = pt.power;
    }
    return best;
  }
  if (m.startsWith('devotion_')) {
    const col = m.slice('devotion_'.length).toUpperCase() as ManaColor;
    if (WUBRG.includes(col)) return computeDevotion(state, controllerId, col);
  }
  if (m === 'max_opponent_hand') {
    let best = 0;
    for (const p of state.players) {
      if (p.id === controllerId || p.eliminated) continue;
      const sz = state.zones.hands[p.id]?.length ?? 0;
      if (sz > best) best = sz;
    }
    return best;
  }
  if (m === 'opponents_artifacts_enchantments') {
    return state.zones.battlefield.filter((id) => {
      const c = state.cards[id];
      return Boolean(
        c &&
          !isPhasedOut(c) &&
          c.controllerId !== controllerId &&
          (isArtifact(c.card) || isEnchantment(c.card))
      );
    }).length;
  }
  return Math.max(0, xValue ?? 1);
}

export interface ExtHandledFlatCostClause {
  filter:
    | 'instant_sorcery'
    | 'artifact'
    | 'enchantment'
    | 'noncreature'
    | 'creature'
    | 'historic'
    | 'W'
    | 'U'
    | 'B'
    | 'R'
    | 'G';
  amount: number;
}

/**
 * Single source of truth for flat static cost-reduction clauses handled natively by
 * `getExtendedSpellCostReduction` in `runtimeHandlers.ts` (shared with `dynamicRuntime.ts`
 * so `skipIfExtOnBf` NEVER double-counts AND NEVER collapses unhandled clauses to 0!).
 */
export function parseExtHandledFlatCostClauses(activeOracleText: string): ExtHandledFlatCostClause[] {
  const flatLines = (activeOracleText ?? '')
    .replace(/\([^)]*\)/g, '')
    .toLowerCase()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.includes('less') &&
        !line.includes(':') &&
        !/^(?:[+−–-]?(?:\d+|x)\s*:|when\b|whenever\b|at\s+the\s+beginning\b|until\b)/i.test(line) &&
        !/\bfor\s+each\b|\bthe\s+first\b|\bother\s+(?:[a-z]+\s+)?spells?\s+you\s+cast\b|\bthis\s+spell\s+costs\b|\baffinity\s+for\b/i.test(
          line
        )
    );

  const clauses: ExtHandledFlatCostClause[] = [];
  for (const line of flatLines) {
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^instant\s+and\s+sorcery\s+spells\s+you\s+cast\s+cost\s+\{(\d+)\}\s+less\b/i))) {
      clauses.push({ filter: 'instant_sorcery', amount: parseInt(m[1], 10) || 1 });
    } else if ((m = line.match(/^artifact\s+spells\s+you\s+cast\s+cost\s+\{(\d+)\}\s+less\b/i))) {
      clauses.push({ filter: 'artifact', amount: parseInt(m[1], 10) || 1 });
    } else if ((m = line.match(/^enchantment\s+spells\s+you\s+cast\s+cost\s+\{(\d+)\}\s+less\b/i))) {
      clauses.push({ filter: 'enchantment', amount: parseInt(m[1], 10) || 1 });
    } else if ((m = line.match(/^noncreature\s+spells\s+you\s+cast\s+cost\s+\{(\d+)\}\s+less\b/i))) {
      clauses.push({ filter: 'noncreature', amount: parseInt(m[1], 10) || 1 });
    } else if ((m = line.match(/^creature\s+spells\s+you\s+cast\s+cost\s+\{(\d+)\}\s+less\b/i))) {
      clauses.push({ filter: 'creature', amount: parseInt(m[1], 10) || 1 });
    } else if ((m = line.match(/^historic\s+spells\s+you\s+cast\s+cost\s+\{(\d+)\}\s+less\b/i))) {
      clauses.push({ filter: 'historic', amount: parseInt(m[1], 10) || 1 });
    } else {
      if ((m = line.match(/^white\s+spells\s+you\s+cast\s+cost\s+\{(\d+)\}\s+less\b/i))) {
        clauses.push({ filter: 'W', amount: parseInt(m[1], 10) || 1 });
      }
      if ((m = line.match(/^blue\s+spells\s+you\s+cast\s+cost\s+\{(\d+)\}\s+less\b/i))) {
        clauses.push({ filter: 'U', amount: parseInt(m[1], 10) || 1 });
      }
      if ((m = line.match(/^black\s+spells\s+you\s+cast\s+cost\s+\{(\d+)\}\s+less\b/i))) {
        clauses.push({ filter: 'B', amount: parseInt(m[1], 10) || 1 });
      }
      if ((m = line.match(/^red\s+spells\s+you\s+cast\s+cost\s+\{(\d+)\}\s+less\b/i))) {
        clauses.push({ filter: 'R', amount: parseInt(m[1], 10) || 1 });
      }
      if ((m = line.match(/^green\s+spells\s+you\s+cast\s+cost\s+\{(\d+)\}\s+less\b/i))) {
        clauses.push({ filter: 'G', amount: parseInt(m[1], 10) || 1 });
      }
    }
  }
  return clauses;
}

/**
 * Evaluate static cost reductions & self cost reductions for casting `cardInst`
 * (Blasphemous Act, Goblin Electromancer, Baral, Medallions, Foundry Inspector,
 * Herald's Horn, Helm of Awakening, Sephara, Urza's Incubator, Affinity, etc.).
 */
export function getExtendedSpellCostReduction(
  state: GameState,
  player: PlayerState,
  cardInst: CardInstance,
  precomputedLayerMap?: ReturnType<typeof evaluateContinuousEffects> | null,
  targets?: readonly TargetRef[]
): number {
  let reduction = 0;
  const nameLower = cardInst.card.name.toLowerCase();
  const oracleLower = (cardInst.card.oracleText ?? '').toLowerCase().replace(/\([^)]*\)/g, '');
  const typeLower = cardInst.card.typeLine.toLowerCase();
  const colors = cardInst.card.colors;

  // Compute Layer-4/6 board characteristics ONCE so Affinity & battlefield cost reducers honor Mycosynth Lattice, Urborg, Humility, etc.!
  const evalMap =
    precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
  const selfOracleNoParens = oracleLower.replace(/\([^)]*\)/g, '');

  // Self cost reductions
  if (
    nameLower === 'blasphemous act' ||
    /this spell costs \{1\} less to cast for each creature on the battlefield/i.test(selfOracleNoParens)
  ) {
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      const isCrea = c ? (evalMap?.[id] ? evalMap[id].isCreature : isCreature(c.card) || c.faceDown) : false;
      if (c && !isPhasedOut(c) && isCrea) reduction += 1;
    }
  } else if (
    nameLower === 'emry, lurker of the loch' ||
    /(?:^|\n|,\s*)affinity\s+for\s+artifacts(?:\s|$|\n|\.)/i.test(selfOracleNoParens)
  ) {
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      const isArt = c ? (evalMap?.[id] ? evalMap[id].isArtifact : isArtifact(c.card)) : false;
      if (c && !isPhasedOut(c) && c.controllerId === player.id && isArt) reduction += 1;
    }
  } else if (
    nameLower === 'urza, chief artificer' ||
    /(?:^|\n|,\s*)affinity\s+for\s+artifact\s+creatures(?:\s|$|\n|\.)/i.test(selfOracleNoParens)
  ) {
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      const isArt = c ? (evalMap?.[id] ? evalMap[id].isArtifact : isArtifact(c.card)) : false;
      const isCrea = c ? (evalMap?.[id] ? evalMap[id].isCreature : isCreature(c.card)) : false;
      if (c && !isPhasedOut(c) && c.controllerId === player.id && isArt && isCrea) {
        reduction += 1;
      }
    }
  } else if (
    nameLower === 'junk winder' ||
    /(?:^|\n|,\s*)affinity\s+for\s+tokens(?:\s|$|\n|\.)/i.test(selfOracleNoParens)
  ) {
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (c && !isPhasedOut(c) && c.controllerId === player.id && c.isToken) reduction += 1;
    }
  } else if (nameLower === 'the skullspore nexus') {
    reduction += countMetric(state, player.id, 'greatest_power');
  } else if (nameLower === 'cavern-hoard dragon') {
    let maxOppArts = 0;
    for (const opp of state.players) {
      if (opp.id === player.id || opp.eliminated) continue;
      const cnt = state.zones.battlefield.filter((id) => {
        const c = state.cards[id];
        const isArt = c ? (evalMap?.[id] ? evalMap[id].isArtifact : isArtifact(c.card)) : false;
        return Boolean(c && !isPhasedOut(c) && c.controllerId === opp.id && isArt);
      }).length;
      if (cnt > maxOppArts) maxOppArts = cnt;
    }
    reduction += maxOppArts;
  } else if (nameLower === 'metalwork colossus') {
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      const isArt = c ? (evalMap?.[id] ? evalMap[id].isArtifact : isArtifact(c.card)) : false;
      const isCrea = c ? (evalMap?.[id] ? evalMap[id].isCreature : isCreature(c.card)) : false;
      if (c && !isPhasedOut(c) && c.controllerId === player.id && isArt && !isCrea) {
        reduction += Math.max(0, c.card.cmc ?? 0);
      }
    }
  } else if (nameLower === 'cyan, vengeful samurai') {
    const gy = state.zones.graveyards[player.id] ?? [];
    for (const id of gy) {
      const c = state.cards[id];
      if (c && isCreature(c.card)) reduction += 1;
    }
  } else if (nameLower === 'ancient stone idol') {
    if (state.combat.active) {
      reduction += state.combat.attackers.length;
    }
  } else if (nameLower === 'hagra mauling // hagra broodpit' || nameLower === 'hagra mauling') {
    const anyOppHasNoBasics = state.players.some((opp) => {
      if (opp.id === player.id || opp.eliminated) return false;
      return !state.zones.battlefield.some((id) => {
        const c = state.cards[id];
        return Boolean(c && !isPhasedOut(c) && c.controllerId === opp.id && isBasicLand(c.card));
      });
    });
    if (anyOppHasNoBasics) reduction += 1;
  } else if (/this spell costs \{1\} less to cast for each instant and sorcery card in your graveyard/i.test(selfOracleNoParens)) {
    const gy = state.zones.graveyards[player.id] ?? [];
    for (const id of gy) {
      const c = state.cards[id];
      if (c && (isInstant(c.card) || isSorcery(c.card))) reduction += 1;
    }
  } else if (nameLower === 'the great henge') {
    reduction += countMetric(state, player.id, 'greatest_power');
  } else if (nameLower === 'ghalta, primal hunger') {
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      const isCrea = c ? (evalMap?.[id] ? evalMap[id].isCreature : isCreature(c.card)) : false;
      if (!c || isPhasedOut(c) || c.controllerId !== player.id || !isCrea) continue;
      const pt = getEffectivePowerToughness(state, id, evalMap);
      if (pt) reduction += Math.max(0, pt.power);
    }
  } else if (nameLower === "chandra's incinerator") {
    reduction += getTurnNoncombatDamageToOpponents(state, player.id);
  }

  // Battlefield static cost reducers controlled by player (or global like Helm of Awakening)
  for (const id of state.zones.battlefield) {
    const perm = state.cards[id];
    if (!perm || isPhasedOut(perm) || perm.faceDown) continue;
    if (evalMap?.[id]?.abilitiesRemoved) continue;
    const pName = (evalMap?.[id]?.activeName ?? perm.card.name).trim().toLowerCase();
    const isOwn = perm.controllerId === player.id;

    if (pName === 'helm of awakening') {
      reduction += 1;
      continue;
    }
    // Spellwild Ouphe: Spells that target Spellwild Ouphe cost {2} less to cast (for ANY player!).
    if (pName === 'spellwild ouphe') {
      if (targets && targets.some((t) => t.type === 'card' && t.instanceId === id)) {
        reduction += 2;
      }
      continue;
    }
    if (!isOwn) continue;

    // Naiad of Hidden Coves: During turns other than yours, spells you cast cost {1} less to cast.
    if (pName === 'naiad of hidden coves') {
      const activePlayer = state.players[state.activePlayerIndex];
      if (activePlayer && activePlayer.id !== player.id) {
        reduction += 1;
      }
      continue;
    }
    // Temur Battlecrier: During your turn, spells you cast cost {1} less for each creature you control with power 4 or greater.
    if (pName === 'temur battlecrier') {
      const activePlayer = state.players[state.activePlayerIndex];
      if (activePlayer && activePlayer.id === player.id) {
        for (const cid of state.zones.battlefield) {
          const c = state.cards[cid];
          if (!c || isPhasedOut(c) || c.controllerId !== player.id) continue;
          const isCrea = evalMap?.[cid] ? evalMap[cid].isCreature : isActiveCreature(c, state.turnNumber);
          if (!isCrea) continue;
          const pt = getEffectivePowerToughness(state, cid, evalMap);
          if (pt && pt.power >= 4) reduction += 1;
        }
      }
      continue;
    }
    // Rakdos, Lord of Riots: Creature spells you cast cost {1} less to cast for each 1 life your opponents have lost this turn.
    if (pName === 'rakdos, lord of riots') {
      if (isCreature(cardInst.card)) {
        let oppLifeLost = 0;
        const lostMap = state.turnStats?.lifeLostByPlayer ?? {};
        for (const p of state.players) {
          if (p.id === player.id) continue;
          oppLifeLost += Math.max(lostMap[p.id] ?? 0, p.lifeLostThisTurn ?? 0);
        }
        reduction += oppLifeLost;
      }
      continue;
    }

    if (pName === "artist's talent") {
      // Level 2 — Noncreature spells you cast cost {1} less to cast (ZERO L1 leak, ZERO double-count!)
      const curLvl = parseInt(getInternalTagValue(perm, 'class_level') ?? '1', 10) || 1;
      if (curLvl >= 2 && !isCreature(cardInst.card)) {
        reduction += 1;
      }
      continue;
    }
    if (pName === "fortune teller's talent") {
      // Level 3 — Spells you cast from anywhere other than your hand cost {2} less to cast!
      const curLvl = parseInt(getInternalTagValue(perm, 'class_level') ?? '1', 10) || 1;
      if (curLvl >= 3 && cardInst.zone !== 'hand') {
        reduction += 2;
      }
      continue;
    }
    if (pName === 'nightscape familiar') {
      // Blue spells and red spells you cast cost {1} less to cast.
      if (colors.includes('U') || colors.includes('R')) {
        reduction += 1;
      }
      continue;
    }
    if (pName === 'highspire bell-ringer') {
      // The second spell you cast each turn costs {1} less to cast.
      if ((player.cardsCastThisTurn ?? 0) === 1) {
        reduction += 1;
      }
      continue;
    }
    if (pName === 'pearl-ear, imperial advisor') {
      // Enchantment spells you cast have affinity for Auras (CR 708.2: face-down permanents have no subtypes!).
      if (isEnchantment(cardInst.card)) {
        for (const aid of state.zones.battlefield) {
          const a = state.cards[aid];
          if (!a || isPhasedOut(a) || a.faceDown || a.controllerId !== player.id) continue;
          const aTl = (evalMap?.[aid]?.typeLine ?? a.card.typeLine).toLowerCase();
          if (aTl.includes('aura')) {
            reduction += 1;
          }
        }
      }
      continue;
    }

    // Generic granted-affinity permanents ("<spell-filter> spells you cast have affinity for <perm-type>" —
    // Tezzeret, Master of the Bridge; Mycosynth Golem; Sami, Wildcat Captain; etc.)
    const rawAffOracle = getActiveFaceOracleText(perm).toLowerCase().replace(/\([^)]*\)/g, '');
    if (rawAffOracle.includes('have affinity for')) {
      for (const affLine of rawAffOracle.split(/\r?\n/)) {
        const grantMatch = affLine.match(/^([^.\n]*?)\bspells?\s+you\s+cast\s+have\s+affinity\s+for\s+([a-z\s]+?)(?:\.|$)/i);
        if (!grantMatch) continue;
        const spellFilter = grantMatch[1].trim();
        const affTarget = grantMatch[2].trim();
        let spellOk = false;
        if (!spellFilter || spellFilter === 'all') {
          spellOk = true;
        } else if (spellFilter.includes('creature') && spellFilter.includes('planeswalker')) {
          spellOk = isCreature(cardInst.card) || isPlaneswalker(cardInst.card);
        } else if (spellFilter.includes('artifact creature')) {
          spellOk = isArtifact(cardInst.card) && isCreature(cardInst.card);
        } else if (spellFilter.includes('creature')) {
          spellOk = isCreature(cardInst.card);
        } else if (spellFilter.includes('artifact')) {
          spellOk = isArtifact(cardInst.card);
        } else if (spellFilter.includes('enchantment')) {
          spellOk = isEnchantment(cardInst.card);
        } else if (spellFilter.includes('instant') && spellFilter.includes('sorcery')) {
          spellOk = isInstant(cardInst.card) || isSorcery(cardInst.card);
        }
        if (!spellOk) continue;
        for (const bid of state.zones.battlefield) {
          const b = state.cards[bid];
          if (!b || isPhasedOut(b) || b.controllerId !== player.id) continue;
          const bChars = evalMap?.[bid];
          const bIsArt = bChars ? bChars.isArtifact : (!b.faceDown && isArtifact(b.card));
          const bIsEnch = bChars ? bChars.isEnchantment : (!b.faceDown && isEnchantment(b.card));
          const bIsCrea = bChars ? bChars.isCreature : isActiveCreature(b, state.turnNumber);
          const bTl = (bChars?.typeLine ?? (b.faceDown ? '' : b.card.typeLine)).toLowerCase();
          if (affTarget === 'artifacts' && bIsArt) reduction += 1;
          else if (affTarget === 'enchantments' && bIsEnch) reduction += 1;
          else if (affTarget === 'creatures' && bIsCrea) reduction += 1;
          else if (affTarget === 'auras' && bTl.includes('aura')) reduction += 1;
          else if (affTarget === 'equipment' && bTl.includes('equipment')) reduction += 1;
          else if (affTarget === 'tokens' && b.isToken) reduction += 1;
        }
      }
      if (!rawAffOracle.includes('less')) continue;
    }
    if (pName === 'momo, friendly flier') {
      // "The first non-Lemur creature spell with flying you cast during each of your turns costs {1} less to cast."
      const activePlayer = state.players[state.activePlayerIndex];
      const isOwnTurn = activePlayer?.id === player.id;
      const isLemur = cardInst.card.typeLine.toLowerCase().includes('lemur');
      const cardKws = [...cardInst.card.keywords, ...(cardInst.grantedKeywords ?? [])];
      const hasFly = hasKeyword(cardKws, 'flying') || /\bflying\b/i.test(oracleLower);
      if (isOwnTurn && isCreature(cardInst.card) && !isLemur && hasFly) {
        const alreadyCastNonLemurFlying = state.log.some(
          (entry) =>
            entry.turn === state.turnNumber &&
            entry.category === 'cast' &&
            entry.actorPlayerId === player.id &&
            entry.instanceId &&
            state.cards[entry.instanceId] &&
            isCreature(state.cards[entry.instanceId].card) &&
            !state.cards[entry.instanceId].card.typeLine.toLowerCase().includes('lemur') &&
            (hasKeyword(state.cards[entry.instanceId].card.keywords, 'flying') ||
              /\bflying\b/i.test(state.cards[entry.instanceId].card.oracleText ?? ''))
        );
        if (!alreadyCastNonLemurFlying) {
          reduction += 1;
        }
      }
      continue;
    }

    const rawOracle = getActiveFaceOracleText(perm);
    const pOracle = rawOracle.toLowerCase().replace(/\([^)]*\)/g, '');
    const isNamedExtReducer =
      pName === 'goblin electromancer' ||
      pName === 'baral, chief of compliance' ||
      pName === 'primal amulet' ||
      pName === 'wadler' ||
      pName === 'foundry inspector' ||
      pName === 'etherium sculptor' ||
      pName === "jhoira's familiar" ||
      pName === 'enthusiastic mechanaut' ||
      pName === 'emerald medallion' ||
      pName === 'jet medallion' ||
      pName === 'pearl medallion' ||
      pName === 'ruby medallion' ||
      pName === 'sapphire medallion' ||
      pName === "herald's horn" ||
      pName === "urza's incubator" ||
      pName === 'goreclaw, terror of qal sisma' ||
      pName === 'historic';

    // Fast skip for ~97% of permanents: neither a named reducer nor containing "less" in active-face oracle text
    if (!pOracle.includes('less') && !isNamedExtReducer) {
      continue;
    }

    // Evaluate exact line-anchored static flat clauses via shared helper (prevents Ral back-face "+1: Until..."
    // and Oketra's/Rhonas's Monument "White/Green creature spells..." false matches!)
    // For Class enchantments, filter oracle lines strictly to unlocked levels (<= current `class_level`)!
    let oracleForFlatClauses = pOracle;
    if (perm.card.typeLine.toLowerCase().includes('class')) {
      const curClassLvl = parseInt(getInternalTagValue(perm, 'class_level') ?? '1', 10) || 1;
      const unlockedLines: string[] = [];
      let sectionLvl = 1;
      for (const rawLine of pOracle.split(/\r?\n/)) {
        const lvlHdr = rawLine.trim().match(/^(?:(?:\{[^}]+\})+\s*:\s*)?level\s+(\d+)\b/i);
        if (lvlHdr) {
          sectionLvl = parseInt(lvlHdr[1], 10) || sectionLvl;
          continue;
        }
        if (sectionLvl <= curClassLvl) {
          unlockedLines.push(rawLine);
        }
      }
      oracleForFlatClauses = unlockedLines.join('\n');
    }
    const flatClauses = parseExtHandledFlatCostClauses(oracleForFlatClauses);
    if (flatClauses.length > 0) {
      for (const cl of flatClauses) {
        if (cl.filter === 'instant_sorcery' && (isInstant(cardInst.card) || isSorcery(cardInst.card))) {
          reduction += cl.amount;
        } else if (cl.filter === 'artifact' && isArtifact(cardInst.card)) {
          reduction += cl.amount;
        } else if (cl.filter === 'enchantment' && isEnchantment(cardInst.card)) {
          reduction += cl.amount;
        } else if (cl.filter === 'noncreature' && !isCreature(cardInst.card)) {
          reduction += cl.amount;
        } else if (cl.filter === 'creature' && isCreature(cardInst.card)) {
          reduction += cl.amount;
        } else if (
          cl.filter === 'historic' &&
          (isArtifact(cardInst.card) || isLegendary(cardInst.card) || typeLower.includes('saga'))
        ) {
          reduction += cl.amount;
        } else if (
          (cl.filter === 'W' || cl.filter === 'U' || cl.filter === 'B' || cl.filter === 'R' || cl.filter === 'G') &&
          colors.includes(cl.filter)
        ) {
          reduction += cl.amount;
        }
      }
    } else if (isNamedExtReducer) {
      // Fallback for named staple reducers even when instantiated with minimal/empty oracleText in tests
      if (
        (pName === 'goblin electromancer' ||
          pName === 'baral, chief of compliance' ||
          pName === 'primal amulet' ||
          pName === 'wadler') &&
        (isInstant(cardInst.card) || isSorcery(cardInst.card))
      ) {
        reduction += 1;
      } else if (
        (pName === 'foundry inspector' ||
          pName === 'etherium sculptor' ||
          pName === "jhoira's familiar" ||
          pName === 'enthusiastic mechanaut') &&
        isArtifact(cardInst.card)
      ) {
        reduction += 1;
      } else if (
        (pName === "herald's horn" || pName === "urza's incubator" || pName === 'goreclaw, terror of qal sisma') &&
        isCreature(cardInst.card)
      ) {
        if (pName === "urza's incubator") reduction += 2;
        else if (pName === 'goreclaw, terror of qal sisma') {
          const basePow = parseInt(cardInst.card.power ?? '0', 10) || 0;
          if (basePow >= 4) reduction += 2;
        } else {
          reduction += 1;
        }
      } else if (
        pName === 'historic' &&
        (isArtifact(cardInst.card) || isLegendary(cardInst.card) || typeLower.includes('saga'))
      ) {
        reduction += 1;
      } else {
        if (pName === 'emerald medallion' && colors.includes('G')) reduction += 1;
        if (pName === 'jet medallion' && colors.includes('B')) reduction += 1;
        if (pName === 'pearl medallion' && colors.includes('W')) reduction += 1;
        if (pName === 'ruby medallion' && colors.includes('R')) reduction += 1;
        if (pName === 'sapphire medallion' && colors.includes('U')) reduction += 1;
      }
    }
  }

  return reduction;
}

/**
 * Returns true if `cardInst` can be cast without paying its mana cost via:
 * - Omniscience on controller's battlefield (for spells cast from hand), OR
 * - Commander free-cast clause ("If you control a commander, you may cast this spell without paying its mana cost").
 */
export function isFreeWithCommander(
  state: GameState,
  player: PlayerState,
  cardInst: CardInstance,
  precomputedLayerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): boolean {
  if (cardInst.zone === 'hand') {
    const hasOmniscience = state.zones.battlefield.some((id) => {
      const perm = state.cards[id];
      if (!perm || isPhasedOut(perm) || perm.faceDown || perm.controllerId !== player.id) return false;
      if (perm.card.name.trim().toLowerCase() !== 'omniscience') return false;
      const chars =
        precomputedLayerMap !== undefined
          ? precomputedLayerMap?.[id] ?? null
          : hasActiveLayerEffects(state)
            ? evaluateCardCharacteristics(state, id)
            : null;
      if (chars?.abilitiesRemoved) return false;
      return true;
    });
    if (hasOmniscience) return true;
  }

  const oracle = (cardInst.card.oracleText ?? '').toLowerCase();
  if (
    !/if you control a commander,\s*you may cast this spell without paying its mana cost/i.test(oracle)
  ) {
    return false;
  }
  return state.zones.battlefield.some((id) => {
    const perm = state.cards[id];
    return Boolean(perm && !isPhasedOut(perm) && perm.controllerId === player.id && perm.isCommander);
  });
}

/**
 * Resolve target requirement for extended parameterized `scriptId`s emitted by Compiler v3 & Top-500 staples.
 */
export function getRequiredTargetForExtendedScriptId(
  scriptId: string
):
  | 'creature'
  | 'artifact'
  | 'enchantment'
  | 'artifact_or_enchantment'
  | 'permanent'
  | 'nonland_permanent'
  | 'spell'
  | 'spell_or_ability'
  | 'noncreature_spell'
  | 'graveyard_card'
  | 'own_graveyard_creature'
  | 'any_graveyard_creature'
  | 'any'
  | 'own_creature'
  | 'player'
  | null {
  if (
    scriptId === 'snakeskin_veil' ||
    scriptId === 'mother_of_runes' ||
    scriptId === 'chandras_ignition'
  ) {
    return 'own_creature';
  }
  if (
    scriptId === 'cant_be_blocked_eot' ||
    scriptId === 'flicker_target_creature' ||
    scriptId === 'kessig_wolf_run_pump' ||
    scriptId === 'dispatch_tap_exile' ||
    scriptId === 'malakir_rebirth'
  ) {
    return 'creature';
  }
  if (scriptId === 'kenrith_reanimate_owner') {
    return 'any_graveyard_creature';
  }
  if (scriptId.startsWith('counter_bonus:')) {
    const filter = scriptId.split(':')[1] ?? 'spell';
    if (filter === 'noncreature' || filter === 'instant' || filter === 'enchantment_instant_sorcery') {
      return 'noncreature_spell';
    }
    return 'spell';
  }
  if (scriptId.startsWith('destroy_bonus:') || scriptId.startsWith('exile_bonus:') || scriptId.startsWith('bounce_filtered:')) {
    const filter = scriptId.split(':')[1] ?? 'creature';
    if (filter === 'creature' || filter === 'nonartifact_creature' || filter === 'nonblack_creature' || filter === 'creature_or_pw') {
      return 'creature';
    }
    if (filter === 'artifact') return 'artifact';
    if (filter === 'enchantment') return 'enchantment';
    if (filter === 'artifact_or_enchantment' || filter === 'opp_artifact_or_enchantment') return 'artifact_or_enchantment';
    if (filter === 'nonland_permanent' || filter === 'nonland_mv3' || filter === 'spell_or_nonland') return 'nonland_permanent';
    if (
      filter === 'permanent' ||
      filter === 'opp_permanent' ||
      filter === 'noncreature_permanent' ||
      filter === 'art_ench_land' ||
      filter === 'land'
    ) {
      return 'permanent';
    }
  }
  if (scriptId === 'reanimate_lose_life' || scriptId === 'animate_dead_etb' || scriptId === 'dance_of_the_dead_etb') {
    return 'any_graveyard_creature';
  }
  if (scriptId === 'bounce_untap_lands') {
    return 'creature';
  }
  if (scriptId === 'deflecting_swat') {
    return 'spell_or_ability';
  }
  if (scriptId === 'copy_target_spell') {
    return 'spell';
  }
  if (scriptId === 'exile_graveyard:target_player' || scriptId === 'exile_graveyard:target_players_graveyard') {
    return 'player';
  }
  return null;
}

/**
 * Execute extended parameterized `scripted_handler` IDs with real MTG Comprehensive Rules state mutations.
 * Returns `true` if handled, `false` if unknown.
 */
export function executeExtendedScriptedHandler(
  state: GameState,
  scriptId: string,
  stackItem: StackItem,
  events: string[],
  cb: ExtendedRuntimeCallbacks
): boolean {
  const controllerId = stackItem.controllerId;
  const controller = state.players.find((p) => p.id === controllerId);
  if (!controller) return false;

  // 0. Static engine-enforced rules — strict allowlist of genuinely implemented static hooks!
  if (scriptId.startsWith('static_engine:')) {
    return IMPLEMENTED_STATIC_ENGINE_IDS.has(scriptId);
  }
  if (
    scriptId.startsWith('static_tribal_anthem:') ||
    scriptId.startsWith('static_anthem_param:') ||
    scriptId.startsWith('static_debuff:')
  ) {
    return true;
  }

  // 1. Typed library search: `typed_search:<filter>:<toZone>:<tapped|untapped>:<count>[:<extra>]`
  if (scriptId.startsWith('typed_search:')) {
    const [, filter = 'any', toZoneRaw = 'hand', tapFlag = 'tapped', countStr = '1', extra = ''] =
      scriptId.split(':');
    const count = Math.max(1, parseInt(countStr, 10) || 1);
    const toZone = toZoneRaw === 'battlefield' ? 'battlefield' : toZoneRaw === 'top' ? 'library' : 'hand';
    const lib = state.zones.libraries[controllerId] ?? [];

    const matchesFilter = (c: CardInstance): boolean => {
      const tl = c.card.typeLine.toLowerCase();
      if (filter === 'any') return true;
      if (filter === 'basic_land') return isBasicLand(c.card);
      if (filter === 'land') return isLand(c.card);
      if (filter === 'creature') return isCreature(c.card);
      if (filter === 'artifact') return isArtifact(c.card);
      if (filter === 'enchantment') return isEnchantment(c.card);
      if (filter === 'instant_or_sorcery') return isInstant(c.card) || isSorcery(c.card);
      if (filter === 'artifact_or_enchantment') return isArtifact(c.card) || isEnchantment(c.card);
      if (filter === 'opp_artifact_or_enchantment') {
        return (isArtifact(c.card) || isEnchantment(c.card)) && c.controllerId !== controllerId;
      }
      if (filter === 'equipment') return tl.includes('equipment');
      if (filter === 'saga_artifact_mv1') return isArtifact(c.card) && (c.card.cmc === 0 || c.card.cmc === 1);
      if (filter === 'creature_mv_x') return isCreature(c.card) && c.card.cmc <= (stackItem.xValue ?? 10);
      // Subtype pair or single subtype like `forest`, `plains_island`, `swamp_mountain`
      const wantedSubs = filter.split('_').filter((s) => Boolean(s) && s !== 'or');
      return wantedSubs.some((sub) => tl.includes(sub));
    };

    const foundIds: string[] = [];
    for (const id of [...lib]) {
      if (foundIds.length >= count) break;
      const inst = state.cards[id];
      if (inst && matchesFilter(inst)) {
        foundIds.push(id);
      }
    }

    let entersTapped = tapFlag === 'tapped';
    // Fabled Passage: untaps if you control 4 or more lands after entering
    const ownLandsBefore = countMetric(state, controllerId, 'own_lands');
    if (extra === 'untap_if_4_lands' && ownLandsBefore + foundIds.length >= 4) {
      entersTapped = false;
    }

    const sourceCard = state.cards[stackItem.sourceInstanceId]?.card ?? stackItem.card;
    const oracleSaysReveal = Boolean(
      sourceCard?.oracleText && /\breveal\b/i.test(sourceCard.oracleText)
    );
    const shouldReveal = oracleSaysReveal || filter !== 'any';

    if (toZone === 'library') {
      // CR 701.20: Shuffle library first, then put tutored card(s) on top!
      shufflePlayerLibrary(state, controllerId);
    }

    for (const id of foundIds) {
      if (toZone === 'battlefield') {
        moveCardToZone(state, id, 'battlefield', {
          toOwnerId: controllerId,
          tapped: entersTapped,
          events,
          onEnteredBattlefield: (enteredId) => {
            cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId }, events);
            if (state.cards[enteredId] && isLand(state.cards[enteredId].card)) {
              cb.fireTrigger(state, 'landfall', { sourceInstanceId: enteredId }, events);
            }
          },
        });
      } else if (toZone === 'library') {
        moveCardToZone(state, id, 'library', {
          position: 'top',
          revealTo: shouldReveal ? ['all'] : undefined,
          events,
        });
      } else {
        moveCardToZone(state, id, 'hand', {
          revealTo: shouldReveal ? ['all'] : undefined,
          events,
        });
      }
    }
    if (toZone !== 'library') {
      shufflePlayerLibrary(state, controllerId);
    }
    const msg = `${controller.name} searches library (${stackItem.cardName}) and finds ${foundIds.length} card(s).`;
    events.push(msg);
    appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
    return true;
  }

  // 2. Exile graveyard: `exile_graveyard:<target_player|each_opponent|each_opponents_graveyard|all|all_graveyards>`
  if (scriptId.startsWith('exile_graveyard:')) {
    const scope = (scriptId.split(':')[1] ?? 'target_player').toLowerCase();
    const targetPlayers =
      scope === 'each_opponent' || scope === 'each_opponents_graveyard' || scope === 'each_opponents'
        ? state.players.filter((p) => p.id !== controllerId && !p.eliminated)
        : scope === 'all' || scope === 'all_graveyards'
        ? state.players.filter((p) => !p.eliminated)
        : [findTargetPlayer(state, stackItem.targets, controllerId, true)].filter(
            (p): p is PlayerState => Boolean(p)
          );
    let exiled = 0;
    const gyLeaveBatchKeys = new Set<string>();
    for (const p of targetPlayers) {
      for (const id of [...(state.zones.graveyards[p.id] ?? [])]) {
        moveCardToZone(state, id, 'exile', { events, batchedGyLeaveKeys: gyLeaveBatchKeys });
        exiled++;
      }
    }
    const msg = `${stackItem.cardName} exiles ${exiled} card(s) from graveyard(s).`;
    events.push(msg);
    appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
    return true;
  }

  // 3. Grant keywords / P-T until EOT: `grant_eot:<own_permanents|own_creatures|target_creature>:<kw1+kw2>:<+P/+T>`
  if (scriptId.startsWith('grant_eot:')) {
    const [, scope = 'own_creatures', kwStr = '', ptStr = '+0/+0'] = scriptId.split(':');
    const kws = kwStr
      .split('+')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' '));
    const ptMatch = ptStr.match(/([+-]?\d+)\/([+-]?\d+)/);
    const dp = ptMatch ? parseInt(ptMatch[1], 10) : 0;
    const dt = ptMatch ? parseInt(ptMatch[2], 10) : 0;

    const affected: CardInstance[] = [];
    if (scope === 'target_creature') {
      const t = findTargetPermanent(state, stackItem.targets, controllerId, (c) => isCreature(c.card));
      if (t) affected.push(t);
    } else {
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (!c || isPhasedOut(c) || c.controllerId !== controllerId) continue;
        if (scope === 'own_creatures' && !isCreature(c.card)) continue;
        affected.push(c);
      }
    }
    for (const c of affected) {
      c.tempPowerMod += dp;
      c.tempToughnessMod += dt;
      if (kws.length > 0) {
        c.tempGrantedKeywords = Array.from(new Set([...(c.tempGrantedKeywords ?? []), ...kws]));
        c.counters['__temp_kw_turn'] = state.turnNumber;
        c.counters['__temp_kw_seq'] = state.actionSequence;
      }
    }
    const msg = `${stackItem.cardName} grants ${kws.join(', ') || `${ptStr}`} to ${affected.length} permanent(s) until end of turn.`;
    events.push(msg);
    appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
    return true;
  }

  // 4. Teferi's Protection (CR 702.26 phase out all own permanents + life can't change + protection from everything)
  if (scriptId === 'teferis_protection') {
    let phased = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || isPhasedOut(c) || c.controllerId !== controllerId) continue;
      setInternalTag(c, 'phased_out', 'direct');
      removePermanentFromCombat(state, id);
      phased++;
    }
    const src = state.cards[stackItem.sourceInstanceId];
    if (src) {
      // setInternalTag prepends `__`, so `'teferis_protection'` writes `__teferis_protection:1` (matching replacements.ts!)
      setInternalTag(src, 'teferis_protection', '1');
      moveCardToZone(state, src.instanceId, 'exile', { events });
    }
    const msg = `${controller.name} casts Teferi's Protection: ${phased} permanent(s) phase out and life total can't change until next turn.`;
    events.push(msg);
    appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: "Teferi's Protection" });
    return true;
  }

  // 5. Unblockable until EOT (Rogue's Passage, Access Tunnel)
  if (scriptId === 'cant_be_blocked_eot') {
    const target = findTargetPermanent(state, stackItem.targets, controllerId, (c) => isCreature(c.card));
    if (target) {
      setInternalTag(target, 'unblockable_eot', '1');
      target.tempGrantedKeywords = Array.from(
        new Set([...(target.tempGrantedKeywords ?? []), 'Unblockable'])
      );
      const msg = `${target.card.name} can't be blocked this turn.`;
      events.push(msg);
      appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: target.card.name });
    }
    return true;
  }

  // 6. Counter with bonus: `counter_bonus:<filter>:<bonus>`
  if (scriptId.startsWith('counter_bonus:')) {
    const [, filter = 'spell', bonus = 'none'] = scriptId.split(':');
    const stackTargetRef = stackItem.targets.find((t) => t.type === 'stack');
    const idx =
      stackTargetRef && stackTargetRef.type === 'stack'
        ? state.stack.findIndex((s) => s.id === stackTargetRef.stackItemId)
        : state.stack.length - 1;
    if (idx < 0) return true;
    const countered = state.stack[idx];
    if (countered.kind === 'spell' && countered.card) {
      const cOracle = (countered.card.oracleText ?? '').toLowerCase();
      const uncounterableSelf = /this\s+spell\s+can't\s+be\s+countered/i.test(cOracle);
      const uncounterableByBoard =
        isCreature(countered.card) &&
        state.zones.battlefield.some((bfId) => {
          const perm = state.cards[bfId];
          if (!perm || isPhasedOut(perm) || perm.faceDown || perm.controllerId !== countered.controllerId) return false;
          const pn = perm.card.name.trim().toLowerCase();
          return pn === 'frenzied baloth' || pn === 'rhythm of the wild' || pn === 'destiny spinner' || pn === 'prowling serpopard';
        });
      if (uncounterableSelf || uncounterableByBoard) {
        events.push(`${countered.cardName} cannot be countered.`);
        return true;
      }
    }
    if (filter === 'noncreature' && countered.card && isCreature(countered.card)) return true;
    if (filter === 'instant' && countered.card && !isInstant(countered.card)) return true;
    if (
      filter === 'enchantment_instant_sorcery' &&
      countered.card &&
      !isEnchantment(countered.card) &&
      !isInstant(countered.card) &&
      !isSorcery(countered.card)
    ) {
      return true;
    }

    const counteredCard = state.cards[countered.sourceInstanceId];
    state.stack.splice(idx, 1);
    if (countered.kind === 'spell' && !countered.isCopy && counteredCard) {
      moveCardToZone(state, countered.sourceInstanceId, bonus === 'exile' ? 'exile' : 'graveyard', { events });
    } else if (countered.kind === 'spell' && countered.isCopy && counteredCard?.isToken) {
      delete state.cards[countered.sourceInstanceId];
    }
    const counteredCtrl = countered.controllerId;
    if (bonus === 'two_treasures') {
      spawnTokens(
        state,
        counteredCtrl,
        { count: 2, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' },
        events,
        cb
      );
    } else if (bonus === 'bird' || bonus === 'bird_2_2') {
      spawnTokens(
        state,
        counteredCtrl,
        {
          count: 1,
          name: 'Bird',
          power: 2,
          toughness: 2,
          colors: ['U'],
          typeLine: 'Token Creature — Bird',
          keywords: ['Flying'],
        },
        events,
        cb
      );
    } else if (bonus === 'arcane_denial') {
      cb.drawCards(state, counteredCtrl, 2, events);
      cb.drawCards(state, controllerId, 1, events);
    } else if (bonus === 'mana_drain') {
      const mv = countered.card?.cmc ?? 0;
      controller.manaPool.C += mv;
    }
    const msg = `${stackItem.cardName} counters ${countered.cardName}.`;
    events.push(msg);
    appendLog(state, 'cast', msg, { actorPlayerId: controllerId, cardName: countered.cardName });
    if (countered.kind === 'spell') {
      (
        cb.fireTrigger as (
          st: GameState,
          cond: TriggerCondition,
          ctx: { actorPlayerId?: string; counteredSpell?: boolean; spellCard?: CardInstance },
          evs: string[]
        ) => void
      )(
        state,
        'cast_spell',
        { actorPlayerId: controllerId, counteredSpell: true, spellCard: counteredCard },
        events
      );
    }
    return true;
  }

  // 7. Destroy / Exile with compensation bonus: `destroy_bonus:<filter>:<bonus>` / `exile_bonus:<filter>:<bonus>`
  if (scriptId.startsWith('destroy_bonus:') || scriptId.startsWith('exile_bonus:')) {
    const isExile = scriptId.startsWith('exile_bonus:');
    const [, filter = 'creature', bonus = 'none'] = scriptId.split(':');
    const bonusLm = hasActiveLayerEffects(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;
    const isCrea = (c: CardInstance) =>
      bonusLm?.[c.instanceId] ? bonusLm[c.instanceId].isCreature : isActiveCreature(c, state.turnNumber);
    const isArt = (c: CardInstance) =>
      bonusLm?.[c.instanceId] ? bonusLm[c.instanceId].isArtifact : isArtifact(c.card);
    const isEnch = (c: CardInstance) =>
      bonusLm?.[c.instanceId] ? bonusLm[c.instanceId].isEnchantment : isEnchantment(c.card);
    const isLnd = (c: CardInstance) =>
      bonusLm?.[c.instanceId] ? bonusLm[c.instanceId].isLand : isLand(c.card);
    const isPw = (c: CardInstance) =>
      bonusLm?.[c.instanceId] ? bonusLm[c.instanceId].isPlaneswalker : isActivePlaneswalker(c);
    const oppOnlyText = /\ban?\s+opponent\s+controls\b|\byou\s+don't\s+control\b/i.test(
      `${stackItem.abilityText ?? ''} ${stackItem.card?.oracleText ?? ''}`
    );
    const pred = (c: CardInstance) => {
      if (oppOnlyText && c.controllerId === controllerId) return false;
      if (filter === 'creature') return isCrea(c);
      if (filter === 'nonartifact_creature') return isCrea(c) && !isArt(c);
      if (filter === 'nonblack_creature') return isCrea(c) && !(bonusLm?.[c.instanceId]?.colors ?? c.card.colors).includes('B');
      if (filter === 'creature_or_pw') return isCrea(c) || isPw(c);
      if (filter === 'artifact') return isArt(c);
      if (filter === 'enchantment') return isEnch(c);
      if (filter === 'artifact_or_enchantment') return isArt(c) || isEnch(c);
      if (filter === 'opp_artifact_or_enchantment') {
        return (isArt(c) || isEnch(c)) && c.controllerId !== controllerId;
      }
      if (filter === 'art_ench_land') return isArt(c) || isEnch(c) || isLnd(c);
      if (filter === 'land') return isLnd(c);
      if (filter === 'nonland_permanent') return !isLnd(c);
      if (filter === 'nonland_mv3') return !isLnd(c) && c.card.cmc <= 3;
      if (filter === 'permanent_mv4') return c.card.cmc >= 4;
      if (filter === 'noncreature_permanent') return !isCrea(c);
      if (filter === 'opp_permanent') return c.controllerId !== controllerId;
      return true;
    };

    const target = findTargetPermanent(state, stackItem.targets, controllerId, pred);
    if (!target) return true;
    const prevCtrl = target.controllerId;
    const kws = getEffectiveKeywords(state, target.instanceId);
    if (!isExile && hasKeyword(kws, 'indestructible')) {
      events.push(`${target.card.name} is indestructible.`);
      return true;
    }

    const savedByUmbra =
      !isExile &&
      tryApplyUmbraArmor(
        state,
        target.instanceId,
        events,
        (deadId, deadCtrl, prevFace) =>
          cb.fireTrigger(
            state,
            'dies',
            {
              sourceInstanceId: deadId,
              actorPlayerId: deadCtrl,
              previousActiveFaceIndex: prevFace,
              destroyedByPlayerId: controllerId,
            },
            events
          )
      );

    if (!savedByUmbra) {
      moveCardToZone(state, target.instanceId, isExile ? 'exile' : 'graveyard', {
        events,
        onDied: isExile
          ? undefined
          : (deadId, deadCtrl, prevFace) =>
              cb.fireTrigger(
                state,
                'dies',
                {
                  sourceInstanceId: deadId,
                  actorPlayerId: deadCtrl,
                  previousActiveFaceIndex: prevFace,
                  destroyedByPlayerId: controllerId,
                },
                events
              ),
      });
    }

    if (bonus === 'ape' || bonus === 'ape_3_3') {
      spawnTokens(
        state,
        prevCtrl,
        { count: 1, name: 'Ape', power: 3, toughness: 3, colors: ['G'], typeLine: 'Token Creature — Ape' },
        events,
        cb
      );
    } else if (bonus === 'frog_lizard' || bonus === 'frog_lizard_3_3') {
      spawnTokens(
        state,
        prevCtrl,
        { count: 1, name: 'Frog Lizard', power: 3, toughness: 3, colors: ['G'], typeLine: 'Token Creature — Frog Lizard' },
        events,
        cb
      );
    } else if (bonus === 'elephant' || bonus === 'elephant_3_3') {
      spawnTokens(
        state,
        prevCtrl,
        { count: 1, name: 'Elephant', power: 3, toughness: 3, colors: ['W'], typeLine: 'Token Creature — Elephant' },
        events,
        cb
      );
    } else if (bonus === 'gain4') {
      const victim = state.players.find((p) => p.id === prevCtrl && !p.eliminated);
      if (victim) {
        const lifeRep = applyLifeChangeReplacements(state, victim.id, 4);
        if (!lifeRep.blocked) {
          victim.life += lifeRep.finalDelta;
          recordTurnLifeChange(state, victim.id, lifeRep.finalDelta);
        }
      }
    } else if (bonus === 'manifest' || bonus === 'manifest_top') {
      const lib = state.zones.libraries[prevCtrl] ?? [];
      if (lib.length > 0) {
        const topId = lib[0];
        const topInst = state.cards[topId];
        if (topInst) {
          topInst.faceDown = true;
          moveCardToZone(state, topId, 'battlefield', { toOwnerId: prevCtrl, events });
        }
      }
    } else if (bonus === 'basic_untapped' || bonus === 'basic_land_tapped') {
      const lib = state.zones.libraries[prevCtrl] ?? [];
      const basicId = lib.find((id) => state.cards[id] && isBasicLand(state.cards[id].card));
      if (basicId) {
        moveCardToZone(state, basicId, 'battlefield', {
          toOwnerId: prevCtrl,
          tapped: bonus === 'basic_land_tapped',
          events,
          onEnteredBattlefield: (enteredId) => {
            cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: prevCtrl }, events);
            cb.fireTrigger(state, 'landfall', { sourceInstanceId: enteredId, actorPlayerId: prevCtrl }, events);
          },
        });
        shufflePlayerLibrary(state, prevCtrl);
      }
    }
    return true;
  }

  // 8. Untap up to N lands: `untap_lands:<count>`
  if (scriptId.startsWith('untap_lands:')) {
    const n = Math.max(1, parseInt(scriptId.split(':')[1] ?? '1', 10) || 1);
    let untapped = 0;
    for (const id of state.zones.battlefield) {
      if (untapped >= n) break;
      const c = state.cards[id];
      if (c && !isPhasedOut(c) && c.controllerId === controllerId && isLand(c.card) && c.tapped) {
        c.tapped = false;
        untapped++;
      }
    }
    events.push(`${controller.name} untaps ${untapped} land(s).`);
    return true;
  }

  // 9. Bounce creature + untap 2 lands (Snap)
  if (scriptId === 'bounce_untap_lands') {
    const target = findTargetPermanent(state, stackItem.targets, controllerId, (c) => isCreature(c.card));
    if (target) {
      moveCardToZone(state, target.instanceId, 'hand', { events });
    }
    return executeExtendedScriptedHandler(state, 'untap_lands:2', stackItem, events, cb);
  }

  // 10. Additional land drop this turn: `additional_land_drop:<count>` (e.g. Explore)
  if (scriptId.startsWith('additional_land_drop:')) {
    const n = Math.max(1, parseInt(scriptId.split(':')[1] ?? '1', 10) || 1);
    const anchor = getStablePlayerTagAnchor(state, controller.id);
    if (anchor) {
      const key = `extra_land_drops_t${state.turnNumber}`;
      const prev = parseInt(getInternalTagValue(anchor, key) ?? '0', 10) || 0;
      setInternalTag(anchor, key, String(prev + n));
    }
    controller.landPlaysRemaining += n;
    events.push(`${controller.name} may play ${n} additional land(s) this turn.`);
    return true;
  }

  // 11. Look at top N, put K into hand, rest to bottom/graveyard: `look_top:<look>:<keep>:<restZone>:<filter>`
  if (scriptId.startsWith('look_top:')) {
    const [, lookStr = '3', keepStr = '1', rawArg3 = 'bottom', rawArg4 = 'any'] = scriptId.split(':');
    const ZONES_SET = new Set(['bottom', 'graveyard', 'exile']);
    const restZone =
      ZONES_SET.has(rawArg3.toLowerCase())
        ? rawArg3.toLowerCase()
        : ZONES_SET.has(rawArg4.toLowerCase())
          ? rawArg4.toLowerCase()
          : 'bottom';
    const filter = (
      ZONES_SET.has(rawArg3.toLowerCase())
        ? rawArg4
        : ZONES_SET.has(rawArg4.toLowerCase())
          ? rawArg3
          : rawArg4
    ).toLowerCase();
    const lookN = Math.max(1, parseInt(lookStr, 10) || 3);
    const keepN = Math.max(1, parseInt(keepStr, 10) || 1);
    const lib = state.zones.libraries[controllerId] ?? [];
    const seen = lib.slice(0, Math.min(lookN, lib.length));
    let kept = 0;
    for (const id of seen) {
      const c = state.cards[id];
      const ok =
        filter === 'any' ||
        (filter === 'land' && c && isLand(c.card)) ||
        (filter === 'creature' && c && isCreature(c.card)) ||
        (filter === 'permanent' && c && isPermanentCard(c.card)) ||
        (filter === 'noncreature' && c && !isCreature(c.card) && !isLand(c.card)) ||
        (filter === 'legendary' && c && isLegendary(c.card)) ||
        (filter === 'historic' &&
          c &&
          (isArtifact(c.card) || isLegendary(c.card) || c.card.typeLine.toLowerCase().includes('saga')));
      if (kept < keepN && ok) {
        moveCardToZone(state, id, 'hand', { events });
        kept++;
      } else if (restZone === 'graveyard') {
        moveCardToZone(state, id, 'graveyard', { events });
      } else if (restZone === 'exile') {
        moveCardToZone(state, id, 'exile', { events });
      } else {
        moveCardToZone(state, id, 'library', { position: 'bottom', events });
      }
    }
    events.push(`${controller.name} looks at top ${seen.length} card(s) and keeps ${kept}.`);
    return true;
  }

  // 12. Impulse draw: `impulse_draw:<count>` (exile top N cards, tag as playable this turn)
  if (scriptId.startsWith('impulse_draw:')) {
    const n = Math.max(1, parseInt(scriptId.split(':')[1] ?? '2', 10) || 2);
    const lib = state.zones.libraries[controllerId] ?? [];
    const count = Math.min(n, lib.length);
    for (let i = 0; i < count; i++) {
      const topId = state.zones.libraries[controllerId][0];
      if (!topId) break;
      const inst = state.cards[topId];
      moveCardToZone(state, topId, 'exile', { events });
      if (inst) {
        setInternalTag(inst, 'impulse_playable_by', controllerId);
        setInternalTag(inst, 'impulse_expires_turn', String(state.turnNumber + 1));
      }
    }
    events.push(`${controller.name} impulse-exiles ${count} card(s) (playable until next turn).`);
    return true;
  }

  // 13. Wheel / Windfall / Secret Rendezvous: `wheel:<windfall|wheel7|rendezvous>`
  if (scriptId.startsWith('wheel:')) {
    const mode = scriptId.split(':')[1] ?? 'wheel7';
    if (mode === 'rendezvous') {
      const opp = findTargetPlayer(state, stackItem.targets, controllerId, true);
      cb.drawCards(state, controllerId, 3, events);
      if (opp && opp.id !== controllerId) cb.drawCards(state, opp.id, 3, events);
      return true;
    }
    let maxDiscarded = 0;
    const alive = state.players.filter((p) => !p.eliminated);
    for (const p of alive) {
      const hand = [...(state.zones.hands[p.id] ?? [])];
      if (hand.length > maxDiscarded) maxDiscarded = hand.length;
      for (const id of hand) {
        moveCardToZone(state, id, 'graveyard', { events });
        emitTrigger(cb, state, 'discard', { sourceInstanceId: id, actorPlayerId: p.id }, events);
      }
    }
    const drawCount = mode === 'windfall' ? maxDiscarded : 7;
    for (const p of alive) {
      cb.drawCards(state, p.id, drawCount, events);
    }
    events.push(`Each player discards their hand and draws ${drawCount} card(s).`);
    return true;
  }

  // 14. Extra combat phase: `extra_combat:<untap|no_untap>`
  if (scriptId.startsWith('extra_combat:')) {
    const shouldUntap = scriptId.split(':')[1] !== 'no_untap';
    if (shouldUntap) {
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)) {
          c.tapped = false;
        }
      }
    }
    const src = state.cards[stackItem.sourceInstanceId];
    if (src) {
      setInternalTag(src, 'aurelia_extra_combat', String(state.turnNumber));
    }
    events.push(`${controller.name} gains an additional combat phase this turn.`);
    return true;
  }

  // 15. Dynamic scaling effects: `scaling:<kind>:<metric>`
  if (scriptId.startsWith('scaling:')) {
    const [, kind = 'draw', metric = 'own_creatures'] = scriptId.split(':');
    const n = countMetric(state, controllerId, metric, stackItem.xValue);
    if (kind === 'draw') {
      cb.drawCards(state, controllerId, n, events);
    } else if (kind === 'craterhoof') {
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)) {
          c.tempPowerMod += n;
          c.tempToughnessMod += n;
          c.tempGrantedKeywords = Array.from(new Set([...(c.tempGrantedKeywords ?? []), 'Trample']));
        }
      }
      events.push(`Creatures ${controller.name} controls get +${n}/+${n} and Trample until end of turn.`);
    } else if (kind === 'plant_tokens' || kind === 'avenger_plants') {
      spawnTokens(
        state,
        controllerId,
        { count: n, name: 'Plant', power: 0, toughness: 1, colors: ['G'], typeLine: 'Token Creature — Plant' },
        events,
        cb
      );
    } else if (kind === 'toxic_deluge') {
      const x = Math.max(1, stackItem.xValue ?? 3);
      const lifeRep = applyLifeChangeReplacements(state, controllerId, -x);
      if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
        controller.life += lifeRep.finalDelta;
        recordTurnLifeChange(state, controllerId, lifeRep.finalDelta);
        emitLoseLifeIfNegative(cb, state, controllerId, lifeRep.finalDelta, events);
      }
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (c && !isPhasedOut(c) && isCreature(c.card)) {
          c.tempPowerMod -= x;
          c.tempToughnessMod -= x;
        }
      }
      events.push(`Toxic Deluge gives all creatures -${x}/-${x} until end of turn.`);
    } else if (kind === 'chain_reaction') {
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (c && !isPhasedOut(c) && isCreature(c.card)) {
          applyExtCreatureDamage(state, stackItem.sourceInstanceId, c, n, false, events, cb, stackItem.card);
        }
      }
      events.push(`Chain Reaction deals ${n} damage to each creature.`);
    } else if (kind === 'gray_merchant') {
      let totalDrained = 0;
      for (const opp of state.players) {
        if (opp.id === controllerId || opp.eliminated) continue;
        const rep = applyLifeChangeReplacements(state, opp.id, -n);
        if (!rep.blocked && rep.finalDelta !== 0) {
          opp.life += rep.finalDelta;
          recordTurnLifeChange(state, opp.id, rep.finalDelta);
          emitLoseLifeIfNegative(cb, state, opp.id, rep.finalDelta, events);
          totalDrained += Math.abs(rep.finalDelta);
        }
      }
      const gainRep = applyLifeChangeReplacements(state, controllerId, totalDrained);
      if (!gainRep.blocked && gainRep.finalDelta > 0) {
        controller.life += gainRep.finalDelta;
        recordTurnLifeChange(state, controllerId, gainRep.finalDelta);
        cb.fireTrigger(state, 'gain_life', { actorPlayerId: controllerId, xValue: gainRep.finalDelta }, events);
      }
      events.push(`Gray Merchant of Asphodel drains ${n} life from each opponent (gained ${totalDrained}).`);
    } else if (kind === 'massacre_wurm') {
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (c && !isPhasedOut(c) && c.controllerId !== controllerId && isCreature(c.card)) {
          c.tempPowerMod -= 2;
          c.tempToughnessMod -= 2;
        }
      }
      events.push(`Opponents' creatures get -2/-2 until end of turn.`);
    } else if (kind === 'whelming_wave') {
      const seaTypes = ['kraken', 'leviathan', 'octopus', 'serpent'];
      for (const id of [...state.zones.battlefield]) {
        const c = state.cards[id];
        if (!c || isPhasedOut(c) || !isCreature(c.card)) continue;
        const tl = c.card.typeLine.toLowerCase();
        if (seaTypes.some((s) => tl.includes(s))) continue;
        moveCardToZone(state, id, 'hand', { events });
      }
      events.push(`Whelming Wave bounces all non-Kraken/Leviathan/Octopus/Serpent creatures.`);
    } else if (kind === 'scourge_of_fleets') {
      for (const id of [...state.zones.battlefield]) {
        const c = state.cards[id];
        if (!c || isPhasedOut(c) || c.controllerId === controllerId || !isCreature(c.card)) continue;
        const pt = getEffectivePowerToughness(state, id);
        if (pt && pt.toughness <= n) moveCardToZone(state, id, 'hand', { events });
      }
    } else if (kind === 'vandalblast' || kind === 'vandalblast_overload') {
      const explicitTargetRef = stackItem.targets.find((t) => t.type === 'card');
      if (explicitTargetRef && explicitTargetRef.type === 'card') {
        const tgt = state.cards[explicitTargetRef.instanceId];
        if (
          tgt &&
          tgt.zone === 'battlefield' &&
          !isPhasedOut(tgt) &&
          !tgt.faceDown &&
          tgt.controllerId !== controllerId &&
          isArtifact(tgt.card) &&
          canTargetPermanent(state, tgt.instanceId, controllerId)
        ) {
          if (!hasKeyword(getEffectiveKeywords(state, tgt.instanceId), 'indestructible')) {
            const vbSaved = tryApplyUmbraArmor(state, tgt.instanceId, events, (deadId, deadCtrl, prevFace) =>
              cb.fireTrigger(
                state,
                'dies',
                {
                  sourceInstanceId: deadId,
                  actorPlayerId: deadCtrl,
                  previousActiveFaceIndex: prevFace,
                  destroyedByPlayerId: controllerId,
                },
                events
              )
            );
            if (!vbSaved) {
              moveCardToZone(state, tgt.instanceId, 'graveyard', {
                events,
                onDied: (deadId, deadCtrl, prevFace) =>
                  cb.fireTrigger(
                    state,
                    'dies',
                    {
                      sourceInstanceId: deadId,
                      actorPlayerId: deadCtrl,
                      previousActiveFaceIndex: prevFace,
                      destroyedByPlayerId: controllerId,
                    },
                    events
                  ),
              });
              const msg = `${stackItem.cardName} destroys ${tgt.card.name}.`;
              events.push(msg);
              appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: tgt.card.name });
            }
          } else {
            const msg = `${tgt.card.name} is indestructible and survives ${stackItem.cardName}.`;
            events.push(msg);
            appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: tgt.card.name });
          }
        } else {
          const msg = `${stackItem.cardName} finds no legal opposing artifact target.`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        }
      } else {
        // CR 113.6m / 603.10a: Overload destroys all opposing artifacts simultaneously!
        // Snapshot pre-wipe battlefield observers and simultaneousDiedIds BEFORE moving any card so
        // dying artifact creatures (e.g. Nether Traitor turned artifact, or simultaneous deaths) do NOT trigger from GY.
        const wipeLayerMap = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const preWipeObservers = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter(
            (c): c is CardInstance =>
              Boolean(
                c &&
                  c.zone === 'battlefield' &&
                  !isPhasedOut(c) &&
                  !c.faceDown &&
                  !wipeLayerMap?.[c.instanceId]?.abilitiesRemoved
              )
          )
          .map((c) => ({
            instanceId: c.instanceId,
            controllerId: c.controllerId,
            activeFaceIndex: c.activeFaceIndex,
          }));
        const toDestroy: CardInstance[] = [];
        const vbSavedHostIds = new Set<string>();
        for (const id of [...state.zones.battlefield]) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.faceDown || c.controllerId === controllerId || !isArtifact(c.card)) continue;
          if (!hasKeyword(getEffectiveKeywords(state, id, wipeLayerMap), 'indestructible')) {
            toDestroy.push(c);
          }
        }
        // CR 702.89a: Apply Umbra Armor replacements BEFORE moving any simultaneously destroyed artifacts off the battlefield!
        for (const c of toDestroy) {
          if (
            tryApplyUmbraArmor(
              state,
              c.instanceId,
              events,
              (deadId, deadCtrl, prevFace) =>
                cb.fireTrigger(
                  state,
                  'dies',
                  {
                    sourceInstanceId: deadId,
                    actorPlayerId: deadCtrl,
                    previousActiveFaceIndex: prevFace,
                    destroyedByPlayerId: controllerId,
                  },
                  events
                ),
              wipeLayerMap
            )
          ) {
            vbSavedHostIds.add(c.instanceId);
          }
        }
        const finalToDestroy = toDestroy.filter((c) => !vbSavedHostIds.has(c.instanceId) && c.zone === 'battlefield');
        const simultaneousDiedIds = new Set(finalToDestroy.map((c) => c.instanceId));
        const actuallyDied: Array<{
          instanceId: string;
          controllerId: string;
          abilitiesRemoved?: boolean;
          previousActiveFaceIndex?: number;
        }> = [];
        for (const c of finalToDestroy) {
          const isTok = Boolean(c.isToken);
          const abilitiesRemoved = Boolean(c.faceDown || wipeLayerMap?.[c.instanceId]?.abilitiesRemoved);
          moveCardToZone(state, c.instanceId, 'graveyard', {
            events,
            onDied: (deadId, deadCtrl, prevFace) => {
              if (isTok) {
                emitTrigger(
                  cb,
                  state,
                  'dies',
                  {
                    sourceInstanceId: deadId,
                    actorPlayerId: deadCtrl,
                    extraObservers: preWipeObservers,
                    simultaneousDiedIds,
                    selfAbilitiesRemoved: abilitiesRemoved || undefined,
                    previousActiveFaceIndex: prevFace,
                    destroyedByPlayerId: controllerId,
                  },
                  events
                );
              } else {
                actuallyDied.push({
                  instanceId: deadId,
                  controllerId: deadCtrl,
                  abilitiesRemoved: abilitiesRemoved || undefined,
                  previousActiveFaceIndex: prevFace,
                });
              }
            },
          });
        }
        for (const dead of actuallyDied) {
          emitTrigger(
            cb,
            state,
            'dies',
            {
              sourceInstanceId: dead.instanceId,
              actorPlayerId: dead.controllerId,
              extraObservers: preWipeObservers,
              simultaneousDiedIds,
              selfAbilitiesRemoved: dead.abilitiesRemoved,
              previousActiveFaceIndex: dead.previousActiveFaceIndex,
              destroyedByPlayerId: controllerId,
            },
            events
          );
        }
        const msg = `${stackItem.cardName} (Overload) destroys ${toDestroy.length} opposing artifact(s).`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
      }
    } else if (kind === 'mizzium_overload' || kind === 'mizzium_mortars') {
      const explicitTargetRef = stackItem.targets.find((t) => t.type === 'card');
      if (explicitTargetRef && explicitTargetRef.type === 'card') {
        const tgt = state.cards[explicitTargetRef.instanceId];
        if (
          tgt &&
          tgt.zone === 'battlefield' &&
          !isPhasedOut(tgt) &&
          tgt.controllerId !== controllerId &&
          isCreature(tgt.card) &&
          canTargetPermanent(state, tgt.instanceId, controllerId)
        ) {
          applyExtCreatureDamage(state, stackItem.sourceInstanceId, tgt, 4, false, events, cb, stackItem.card);
        }
      } else {
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && c.controllerId !== controllerId && isCreature(c.card)) {
            applyExtCreatureDamage(state, stackItem.sourceInstanceId, c, 4, false, events, cb, stackItem.card);
          }
        }
      }
    } else if (kind === 'blue_sun_zenith' || kind === 'blue_suns_zenith') {
      const x = Math.max(0, stackItem.xValue !== undefined ? stackItem.xValue : 3);
      const tp = findTargetPlayer(state, stackItem.targets, controllerId, false) ?? controller;
      if (x > 0) {
        cb.drawCards(state, tp.id, x, events);
      }
      if (state.cards[stackItem.sourceInstanceId]) {
        moveCardToZone(state, stackItem.sourceInstanceId, 'library', { position: 'top', events });
        shufflePlayerLibrary(state, controllerId);
      }
    } else if (kind === 'jeskas_will') {
      controller.manaPool.R += n;
      executeExtendedScriptedHandler(state, 'impulse_draw:3', stackItem, events, cb);
    } else if (kind === 'dockside') {
      spawnTokens(
        state,
        controllerId,
        { count: n, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' },
        events,
        cb
      );
    }
    return true;
  }

  // 16. Reanimate + lose life equal to MV / Animate Dead / Dance of the Dead / Victimize / Living Death
  if (scriptId === 'reanimate_lose_life' || scriptId === 'animate_dead_etb' || scriptId === 'dance_of_the_dead_etb') {
    if (scriptId === 'dance_of_the_dead_etb' || scriptId === 'animate_dead_etb') {
      // CR 603.4: "if it's on the battlefield, it loses 'enchant creature card in a graveyard'..."
      const src = state.cards[stackItem.sourceInstanceId];
      if (!src || src.zone !== 'battlefield') {
        return true;
      }
    }
    const pools = state.players.map((p) => p.id);
    let chosenId: string | undefined;
    const explicit = stackItem.targets.find((t) => t.type === 'card');
    if (explicit && explicit.type === 'card') {
      const expCard = state.cards[explicit.instanceId];
      if (expCard && expCard.zone === 'graveyard' && isCreature(expCard.card)) {
        chosenId = explicit.instanceId;
      } else {
        // Explicit target left graveyard or is illegal -> fizzle (CR 608.2b), NEVER silently reanimate a different creature!
        return true;
      }
    }
    if (!chosenId) {
      for (const pid of pools) {
        const found = [...(state.zones.graveyards[pid] ?? [])]
          .reverse()
          .find((id) => state.cards[id] && isCreature(state.cards[id].card));
        if (found) {
          chosenId = found;
          break;
        }
      }
    }
    if (chosenId) {
      const target = state.cards[chosenId];
      moveCardToZone(state, chosenId, 'battlefield', {
        toOwnerId: controllerId,
        tapped: scriptId === 'dance_of_the_dead_etb',
        events,
        onEnteredBattlefield: (enteredId) =>
          cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId }, events),
      });
      if (scriptId === 'reanimate_lose_life' && target) {
        const lifeRep = applyLifeChangeReplacements(state, controllerId, -target.card.cmc);
        if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
          controller.life += lifeRep.finalDelta;
          recordTurnLifeChange(state, controllerId, lifeRep.finalDelta);
          emitLoseLifeIfNegative(cb, state, controllerId, lifeRep.finalDelta, events);
        }
      } else if ((scriptId === 'animate_dead_etb' || scriptId === 'dance_of_the_dead_etb') && target) {
        const src = state.cards[stackItem.sourceInstanceId];
        if (src) src.attachedTo = target.instanceId;
      }
    }
    return true;
  }

  if (scriptId === 'living_death') {
    const exiledFromGy: Record<string, string[]> = {};
    for (const p of state.players) {
      exiledFromGy[p.id] = [];
      for (const id of [...(state.zones.graveyards[p.id] ?? [])]) {
        if (state.cards[id] && isCreature(state.cards[id].card)) {
          moveCardToZone(state, id, 'exile', { events });
          exiledFromGy[p.id].push(id);
        }
      }
    }
    for (const id of [...state.zones.battlefield]) {
      const c = state.cards[id];
      if (c && !isPhasedOut(c) && isCreature(c.card)) {
        const sacCtrl = c.controllerId;
        moveCardToZone(state, id, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl, prevFace) =>
            cb.fireTrigger(
              state,
              'dies',
              { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
              events
            ),
        });
        emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: id, actorPlayerId: sacCtrl }, events);
      }
    }
    for (const p of state.players) {
      for (const id of exiledFromGy[p.id]) {
        moveCardToZone(state, id, 'battlefield', { toOwnerId: p.id, events });
      }
    }
    events.push(`Living Death swaps all creatures between graveyards and the battlefield.`);
    return true;
  }

  if (scriptId === 'victimize') {
    const sacId = state.zones.battlefield.find((id) => {
      const c = state.cards[id];
      return c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card);
    });
    if (!sacId) return true;
    moveCardToZone(state, sacId, 'graveyard', {
      events,
      onDied: (deadId, deadCtrl, prevFace) =>
        cb.fireTrigger(
          state,
          'dies',
          { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
          events
        ),
    });
    emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: sacId, actorPlayerId: controllerId }, events);
    const gy = [...(state.zones.graveyards[controllerId] ?? [])]
      .reverse()
      .filter((id) => id !== sacId && state.cards[id] && isCreature(state.cards[id].card))
      .slice(0, 2);
    for (const id of gy) {
      moveCardToZone(state, id, 'battlefield', { toOwnerId: controllerId, tapped: true, events });
    }
    return true;
  }

  // 17. Dynamic mana abilities: `dynamic_mana:<kind>`
  if (scriptId.startsWith('dynamic_mana:')) {
    const kind = scriptId.split(':')[1] ?? 'any';
    if (kind === 'ancient_tomb') {
      controller.manaPool.C += 2;
      applyExtPlayerDamage(state, stackItem.sourceInstanceId, controller, 2, false, events, cb);
    } else if (kind === 'temple_false_god') {
      if (countMetric(state, controllerId, 'own_lands') >= 5) controller.manaPool.C += 2;
    } else if (kind === 'cabal_coffers') {
      controller.manaPool.B += countMetric(state, controllerId, 'swamps_you_control');
    } else if (kind === 'selvala') {
      const maxPow = countMetric(state, controllerId, 'greatest_power');
      const cmdColors = controller.commanders.flatMap((cid) => state.cards[cid]?.card.colorIdentity ?? []);
      const pick = (cmdColors.find((c) => c !== 'C') as ManaColor | undefined) ?? 'G';
      controller.manaPool[pick] += Math.max(0, maxPow);
    } else if (kind === 'gaeas_cradle') {
      controller.manaPool.G += countMetric(state, controllerId, 'own_creatures');
    } else if (kind === 'nykthos') {
      let bestColor: ManaColor = 'G';
      let bestVal = 0;
      for (const c of WUBRG) {
        const d = computeDevotion(state, controllerId, c);
        if (d > bestVal) {
          bestVal = d;
          bestColor = c;
        }
      }
      controller.manaPool[bestColor] += Math.max(1, bestVal);
    } else if (kind === 'three_tree_city') {
      // Count largest creature subtype (or chosen_type) among creatures you control
      const src = state.cards[stackItem.sourceInstanceId];
      const chosen = src ? getInternalTagValue(src, 'chosen_type') : null;
      let count = 0;
      if (chosen) {
        count = state.zones.battlefield.filter((id) => {
          const c = state.cards[id];
          return Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card) && c.card.typeLine.toLowerCase().includes(chosen.toLowerCase()));
        }).length;
      } else {
        const subCounts = new Map<string, number>();
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.controllerId !== controllerId || !isCreature(c.card)) continue;
          const dash = c.card.typeLine.indexOf('—');
          if (dash === -1) continue;
          for (const sub of c.card.typeLine.slice(dash + 1).split(/\s+/)) {
            const s = sub.trim().toLowerCase();
            if (s) subCounts.set(s, (subCounts.get(s) ?? 0) + 1);
          }
        }
        for (const v of subCounts.values()) if (v > count) count = v;
      }
      const cmdColors = controller.commanders.flatMap((cid) => state.cards[cid]?.card.colorIdentity ?? []);
      const pick = (cmdColors.find((c) => c !== 'C') as ManaColor | undefined) ?? 'G';
      if (count > 0) {
        controller.manaPool[pick] += count;
      }
    } else if (kind === 'selvala') {
      let maxPow = 0;
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (!c || isPhasedOut(c) || c.controllerId !== controllerId || !isCreature(c.card)) continue;
        const pt = getEffectivePowerToughness(state, id);
        if (pt && pt.power > maxPow) maxPow = pt.power;
      }
      const cmdColors = controller.commanders.flatMap((cid) => state.cards[cid]?.card.colorIdentity ?? []);
      const pick = (cmdColors.find((c) => c !== 'C') as ManaColor | undefined) ?? 'G';
      controller.manaPool[pick] += Math.max(0, maxPow);
    } else if (kind === 'exotic_orchard' || kind === 'reflecting_pool' || kind === 'any_color') {
      const cmdColors = controller.commanders.flatMap((cid) => state.cards[cid]?.card.colorIdentity ?? []);
      const pick = (cmdColors.find((c) => c !== 'C') as ManaColor | undefined) ?? 'C';
      controller.manaPool[pick] += 1;
    } else if (kind === 'ashnods_altar') {
      controller.manaPool.C += 2;
    } else if (kind === 'dark_ritual') {
      controller.manaPool.B += 3;
    } else if (kind === 'cabal_ritual') {
      const gyLen = (state.zones.graveyards[controllerId] ?? []).length;
      controller.manaPool.B += gyLen >= 7 ? 5 : 3;
    } else if (kind === 'seething_song') {
      controller.manaPool.R += 5;
    } else if (kind === 'culling_the_weak') {
      controller.manaPool.B += 4;
    } else if (kind === 'mana_geyser') {
      let tappedOppLands = 0;
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (c && !isPhasedOut(c) && c.controllerId !== controllerId && isLand(c.card) && c.tapped) {
          tappedOppLands++;
        }
      }
      controller.manaPool.R += tappedOppLands;
    } else if (kind === 'add_c_2') {
      controller.manaPool.C += 2;
    }
    return true;
  }

  // 18. Proliferate helper
  if (scriptId === 'proliferate_all') {
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || isPhasedOut(c) || c.controllerId !== controllerId) continue;
      for (const [k, v] of Object.entries(c.counters)) {
        if (!k.startsWith('__') && v > 0) {
          const rep = applyCounterReplacements(state, id, k, 1, 'effect');
          c.counters[k] = v + rep.finalAmount;
        }
      }
    }
    for (const opp of state.players) {
      if (opp.id !== controllerId && !opp.eliminated && opp.poison > 0) {
        const pRep = applyPlayerCounterReplacements(state, opp.id, 'poison', 1, {
          actingPlayerId: controllerId,
        });
        if (pRep.finalAmount > 0) {
          opp.poison += pRep.finalAmount;
        }
      }
    }
    events.push(`${controller.name} proliferates.`);
    return true;
  }

  // 19. Flicker / Blink target creature
  if (scriptId === 'flicker_target_creature') {
    const target = findTargetPermanent(state, stackItem.targets, controllerId, (c) => isCreature(c.card));
    if (target) {
      moveCardToZone(state, target.instanceId, 'exile', { events });
      moveCardToZone(state, target.instanceId, 'battlefield', {
        toOwnerId: target.ownerId,
        events,
        onEnteredBattlefield: (enteredId) =>
          cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId }, events),
      });
    }
    return true;
  }

  // 20. Crew Vehicle (CR 702.122): tap untapped creatures with total power >= N to animate Vehicle until EOT
  if (scriptId.startsWith('crew_vehicle:')) {
    const powerReq = Math.max(1, parseInt(scriptId.split(':')[1] ?? '1', 10) || 1);
    const vehicle = state.cards[stackItem.sourceInstanceId];
    if (vehicle && vehicle.zone === 'battlefield') {
      const candidates = state.zones.battlefield
        .map((id) => state.cards[id])
        .filter(
          (c): c is CardInstance =>
            Boolean(
              c &&
                c.instanceId !== vehicle.instanceId &&
                !isPhasedOut(c) &&
                !c.tapped &&
                c.controllerId === controllerId &&
                isCreature(c.card)
            )
        )
        .map((c) => ({
          inst: c,
          power: Math.max(0, getEffectivePowerToughness(state, c.instanceId)?.power ?? 0),
        }))
        .filter((x) => x.power > 0)
        .sort((a, b) => a.power - b.power);

      const chosen: CardInstance[] = [];
      let totalPower = 0;
      for (const cand of candidates) {
        if (totalPower >= powerReq) break;
        chosen.push(cand.inst);
        totalPower += cand.power;
      }

      if (totalPower >= powerReq) {
        for (const pilot of chosen) {
          pilot.tapped = true;
        }
        setInternalTag(vehicle, 'crewed_until_eot', String(state.turnNumber));
        setInternalTag(vehicle, 'crewed_turn', String(state.turnNumber));
        events.push(
          `${vehicle.card.name} is crewed (tapped ${chosen.map((c) => c.card.name).join(', ')}, power ${totalPower}) and becomes an artifact creature until end of turn.`
        );
      } else {
        events.push(`${vehicle.card.name} could not be crewed (insufficient untapped creature power ${totalPower}/${powerReq}).`);
      }
    }
    return true;
  }

  // 21. Copy target spell / Deflecting Swat / Deflecting Palm / Mother of Runes
  if (scriptId === 'copy_target_spell') {
    const stackRef = stackItem.targets.find((t) => t.type === 'stack');
    let targetSpell: StackItem | undefined;
    if (stackRef && stackRef.type === 'stack') {
      const explicitItem = state.stack.find((s) => s.id === stackRef.stackItemId);
      if (
        explicitItem &&
        explicitItem.kind === 'spell' &&
        (!explicitItem.card || isInstant(explicitItem.card) || isSorcery(explicitItem.card))
      ) {
        targetSpell = explicitItem;
      }
      // Explicit stack target left stack or became illegal -> fizzle cleanly, NEVER retarget an unrelated spell!
    } else {
      for (let i = state.stack.length - 1; i >= 0; i--) {
        const s = state.stack[i];
        if (s.kind === 'spell' && s.id !== stackItem.id && (!s.card || isInstant(s.card) || isSorcery(s.card))) {
          targetSpell = s;
          break;
        }
      }
    }
    if (targetSpell && state.stack.length <= 40) {
      // Deterministic loop breaker: cap repeated spell copies per turn (prevents Dualcaster Mage + Twinflame / Ghostly Flicker infinite loops!)
      const MAX_SPELL_COPIES_PER_TURN = 10;
      if (getSpellCopiesCreatedThisTurn(state, controllerId) >= MAX_SPELL_COPIES_PER_TURN) {
        const capMsg = `${stackItem.cardName} reaches the per-turn spell-copy safety cap (${MAX_SPELL_COPIES_PER_TURN}) and stops copying ${targetSpell.cardName}.`;
        events.push(capMsg);
        appendLog(state, 'ability', capMsg, { actorPlayerId: controllerId, cardName: targetSpell.cardName });
        return true;
      }
      recordSpellCopyCreatedThisTurn(state, controllerId, 1);

      // When copying an opponent's spell ("You may choose new targets for the copy"), rewrite targets cleanly!
      let copiedTargets: TargetRef[] = targetSpell.targets.map((t) => ({ ...t }));
      if (targetSpell.controllerId !== controllerId && copiedTargets.length > 0) {
        const spellText = `${targetSpell.card?.oracleText ?? ''} ${targetSpell.abilityText ?? ''}`.toLowerCase();
        const isBen =
          /\b(?:draw|gain\s+\d+\s+life|gets?\s+\+|gains?\s+(?:hexproof|indestructible|flying|trample|double\s+strike|lifelink|haste)|put\s+.*\+1\/\+1\s+counter|create\s+a\s+token\s+that's\s+a\s+copy)\b/.test(
            spellText
          ) && !/\b(?:destroy|exile|damage|lose\s+\d+\s+life|-\d+\/-\d+|counter\s+target)\b/.test(spellText);
        copiedTargets = copiedTargets.map((orig) => {
          if (orig.type === 'stack') {
            const tgtS = state.stack.find((s) => s.id === orig.stackItemId);
            const canTargetOriginalCounter = Boolean(
              targetSpell!.card &&
                !(/\btarget\s+creature\s+spell\b/.test(spellText) && !isCreature(targetSpell!.card)) &&
                !(/\btarget\s+sorcery\s+spell\b/.test(spellText) && !isSorcery(targetSpell!.card)) &&
                !(/\btarget\s+instant\s+spell\b/.test(spellText) && !isInstant(targetSpell!.card)) &&
                !(/\btarget\s+noncreature\s+spell\b/.test(spellText) && isCreature(targetSpell!.card))
            );
            if (tgtS && tgtS.controllerId === controllerId && canTargetOriginalCounter) {
              return { type: 'stack', stackItemId: targetSpell!.id };
            }
            return orig;
          }
          if (orig.type === 'player') {
            if (!isBen && orig.playerId === controllerId) {
              const altOpp =
                state.players.find((p) => p.id === targetSpell!.controllerId && p.id !== controllerId && !p.eliminated) ??
                state.players.find((p) => p.id !== controllerId && !p.eliminated);
              return altOpp ? { type: 'player', playerId: altOpp.id } : orig;
            }
            if (isBen && orig.playerId !== controllerId) {
              return { type: 'player', playerId: controllerId };
            }
            return orig;
          }
          if (orig.type === 'card') {
            const origC = state.cards[orig.instanceId];
            if (!origC || origC.zone !== 'battlefield') return orig;
            const wantOwn = isBen && origC.controllerId !== controllerId;
            const wantOpp = !isBen && origC.controllerId === controllerId;
            if (!wantOwn && !wantOpp) return orig;
            const copyLayerMap = hasActiveLayerEffects(state)
              ? evaluateContinuousEffects(state, { battlefieldOnly: true })
              : null;
            const alt = state.zones.battlefield
              .map((id) => state.cards[id])
              .find((c) => {
                if (!c || c.instanceId === origC.instanceId || isPhasedOut(c)) return false;
                if (wantOwn && c.controllerId !== controllerId) return false;
                if (wantOpp && c.controllerId === controllerId) return false;
                if (isCreature(origC.card) && !isCreature(c.card)) return false;
                if (isArtifact(origC.card) && !isCreature(origC.card) && !isArtifact(c.card)) return false;
                if (isEnchantment(origC.card) && !isCreature(origC.card) && !isEnchantment(c.card)) return false;
                if (isLand(origC.card) && !isLand(c.card)) return false;
                if (!canTargetPermanent(state, c.instanceId, controllerId, copyLayerMap)) return false;
                return true;
              });
            return alt ? { type: 'card', instanceId: alt.instanceId } : orig;
          }
          return orig;
        });
      }

      const copyItem: StackItem = {
        id: `${targetSpell.id}_copy_${state.actionSequence}_${state.stack.length + 1}`,
        kind: 'spell',
        sourceInstanceId: '',
        isCopy: true,
        controllerId,
        cardName: targetSpell.cardName,
        card: targetSpell.card,
        abilityText: `Copy of ${targetSpell.cardName}`,
        targets: copiedTargets,
        chosenModes: targetSpell.chosenModes ? [...targetSpell.chosenModes] : undefined,
        xValue: targetSpell.xValue,
        automationTier: targetSpell.automationTier,
        compiledEffects: targetSpell.compiledEffects
          ? targetSpell.compiledEffects.filter((e) => e.timing === 'spell_resolution')
          : undefined,
        createdAtTurn: state.turnNumber,
      };
      state.stack.push(copyItem);
      state.passedPriorityPlayerIds = [];
      const msg = `${stackItem.cardName} copies ${targetSpell.cardName}.`;
      events.push(msg);
      appendLog(state, 'cast', msg, { actorPlayerId: controllerId, cardName: targetSpell.cardName });
    } else {
      const msg = `${stackItem.cardName} finds no legal spell on the stack to copy.`;
      events.push(msg);
      appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
    }
    return true;
  }

  if (scriptId === 'deflecting_swat') {
    const stackRef = stackItem.targets.find((t) => t.type === 'stack');
    let targetItem: StackItem | undefined;
    if (stackRef && stackRef.type === 'stack') {
      targetItem = state.stack.find((s) => s.id === stackRef.stackItemId);
    } else {
      for (let i = state.stack.length - 1; i >= 0; i--) {
        const s = state.stack[i];
        if (s.id !== stackItem.id && s.targets.length > 0) {
          targetItem = s;
          break;
        }
      }
    }
    if (targetItem) {
      // Derive `textLower` STRICTLY from the active ability or active chosen modes (so Abrade Mode 1 NEVER reads Mode 0!)
      let activeItemText: string;
      if (targetItem.kind !== 'spell') {
        activeItemText =
          targetItem.abilityText ||
          targetItem.compiledEffects?.map((e) => e.description).join(' ') ||
          targetItem.card?.oracleText ||
          '';
      } else if (targetItem.chosenModes && targetItem.chosenModes.length > 0 && targetItem.card?.oracleText) {
        const modeClauses = getSelectedModeClauses(targetItem.card.oracleText, targetItem.chosenModes);
        activeItemText =
          modeClauses.length > 0
            ? modeClauses.join(' ')
            : `${targetItem.card?.oracleText ?? ''} ${targetItem.abilityText ?? ''}`;
      } else {
        activeItemText = `${targetItem.card?.oracleText ?? ''} ${targetItem.abilityText ?? ''}`;
      }
      const textLower = activeItemText.toLowerCase();
      const isBeneficial =
        /\b(?:draw|gain\s+\d+\s+life|gets?\s+\+|gains?\s+(?:hexproof|indestructible|flying|trample|double\s+strike|lifelink|haste)|put\s+.*\+1\/\+1\s+counter)\b/.test(
          textLower
        ) && !/\b(?:destroy|exile|damage|lose\s+\d+\s+life|-\d+\/-\d+|counter\s+target)\b/.test(textLower);

      // Parse targetItem's real target constraints relative to `targetItem.controllerId`!
      const reqOppControl =
        /\btarget\s+[^.,;]*\b(?:you\s+don't\s+control|an\s+opponent\s+controls)\b/.test(textLower);
      const reqSelfControl =
        !reqOppControl && /\btarget\s+[^.,;]*\byou\s+control\b/.test(textLower);
      const reqTargetOpponentOnly =
        /\btarget\s+opponent\b/.test(textLower) &&
        !/\b(?:target\s+player|any\s+target)\b/.test(textLower);
      const stackTargetNoncreature = /\btarget\s+noncreature\s+spell\b/.test(textLower);
      const stackTargetCreatureOnly = /\btarget\s+creature\s+spell\b/.test(textLower);
      const stackTargetSorceryOnly = /\btarget\s+sorcery\s+spell\b/.test(textLower);
      const stackTargetInstantOnly = /\btarget\s+instant\s+spell\b/.test(textLower);
      const stackAllowsAbility = /\btarget\s+(?:spell\s+or\s+ability|activated\s+or\s+triggered\s+ability|ability)\b/.test(
        textLower
      );

      const isLegalStackCandidate = (s: StackItem): boolean => {
        if (s.id === targetItem!.id) return false;
        if (!stackAllowsAbility && s.kind !== 'spell') return false;
        if (stackTargetNoncreature && s.card && isCreature(s.card)) return false;
        if (stackTargetCreatureOnly && (!s.card || !isCreature(s.card))) return false;
        if (stackTargetSorceryOnly && (!s.card || !isSorcery(s.card))) return false;
        if (stackTargetInstantOnly && (!s.card || !isInstant(s.card))) return false;
        return true;
      };

      const swatLayerMap = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
      const isLegalPermanentCandidate = (cand: CardInstance, origCard: CardInstance): boolean => {
        if (cand.zone !== 'battlefield' || isPhasedOut(cand)) return false;
        if (reqOppControl && cand.controllerId === targetItem!.controllerId) return false;
        if (reqSelfControl && cand.controllerId !== targetItem!.controllerId) return false;
        if (!canTargetPermanent(state, cand.instanceId, targetItem!.controllerId, swatLayerMap)) return false;

        // Check targetItem's stated permanent type constraints (NEVER fall back to `!isLand && !isLand`!)
        const targetClauseMatch = textLower.match(/\b(?:any\s+target|target\s+([^.,;]+))/);
        const clause = targetClauseMatch ? targetClauseMatch[0] : '';
        if (clause.includes('any target')) {
          return isCreature(cand.card) || isPlaneswalker(cand.card);
        }
        const wantsNonland = /\bnonland\b/.test(clause);
        if (wantsNonland && isLand(cand.card)) return false;
        const typePreds: boolean[] = [];
        if (/\bcreature\b/.test(clause) && !/\bnoncreature\b/.test(clause)) typePreds.push(isCreature(cand.card));
        if (/\bartifact\b/.test(clause) && !/\bnonartifact\b/.test(clause)) typePreds.push(isArtifact(cand.card));
        if (/\benchantment\b/.test(clause) && !/\bnonenchantment\b/.test(clause)) typePreds.push(isEnchantment(cand.card));
        if (/\bplaneswalker\b/.test(clause)) typePreds.push(isPlaneswalker(cand.card));
        if (/\bland\b/.test(clause) && !wantsNonland) typePreds.push(isLand(cand.card));
        if (typePreds.length > 0) {
          return typePreds.some(Boolean);
        }
        if (/\bpermanent\b/.test(clause)) {
          return !wantsNonland || !isLand(cand.card);
        }
        // Strict same-type match when no explicit clause parsed
        if (isCreature(origCard.card)) return isCreature(cand.card);
        if (isArtifact(origCard.card)) return isArtifact(cand.card);
        if (isEnchantment(origCard.card)) return isEnchantment(cand.card);
        if (isPlaneswalker(origCard.card)) return isPlaneswalker(cand.card);
        if (isLand(origCard.card)) return isLand(cand.card);
        return false;
      };

      const newTargets: TargetRef[] = [];
      let changedCount = 0;
      const redirectedLabels: string[] = [];

      for (const orig of targetItem.targets) {
        if (orig.type === 'stack') {
          // Classic Deflecting Swat play: redirect opponent's counterspell targeting your spell onto Deflecting Swat itself ONLY if Deflecting Swat is a legal target!
          const targetedSpell = state.stack.find((s) => s.id === orig.stackItemId);
          if (targetedSpell && targetedSpell.controllerId === controllerId && isLegalStackCandidate(stackItem)) {
            newTargets.push({ type: 'stack', stackItemId: stackItem.id });
            changedCount++;
            redirectedLabels.push(stackItem.cardName);
            continue;
          }
          const altSpell = state.stack.find(
            (s) =>
              s.id !== orig.stackItemId &&
              s.controllerId !== controllerId &&
              isLegalStackCandidate(s)
          );
          if (altSpell) {
            newTargets.push({ type: 'stack', stackItemId: altSpell.id });
            changedCount++;
            redirectedLabels.push(altSpell.cardName);
            continue;
          }
          newTargets.push({ ...orig });
        } else if (orig.type === 'player') {
          const isLegalPlayer = (pid: string) =>
            !reqTargetOpponentOnly || pid !== targetItem!.controllerId;
          if (!isBeneficial && orig.playerId === controllerId) {
            const altOpp =
              state.players.find(
                (p) => p.id === targetItem!.controllerId && p.id !== controllerId && !p.eliminated && isLegalPlayer(p.id)
              ) ??
              state.players.find((p) => p.id !== controllerId && !p.eliminated && isLegalPlayer(p.id));
            if (altOpp) {
              newTargets.push({ type: 'player', playerId: altOpp.id });
              changedCount++;
              redirectedLabels.push(altOpp.name);
              continue;
            }
          } else if (isBeneficial && orig.playerId !== controllerId && isLegalPlayer(controllerId)) {
            newTargets.push({ type: 'player', playerId: controllerId });
            changedCount++;
            redirectedLabels.push(controller.name);
            continue;
          } else {
            const otherOpp = state.players.find(
              (p) => p.id !== controllerId && p.id !== orig.playerId && !p.eliminated && isLegalPlayer(p.id)
            );
            if (otherOpp) {
              newTargets.push({ type: 'player', playerId: otherOpp.id });
              changedCount++;
              redirectedLabels.push(otherOpp.name);
              continue;
            }
          }
          newTargets.push({ ...orig });
        } else if (orig.type === 'card') {
          const origCard = state.cards[orig.instanceId];
          if (origCard && origCard.zone === 'battlefield') {
            const wantOwn = isBeneficial && origCard.controllerId !== controllerId;
            const wantOpp = !isBeneficial && origCard.controllerId === controllerId;
            const alt = state.zones.battlefield
              .map((id) => state.cards[id])
              .find((c) => {
                if (!c || c.instanceId === origCard.instanceId) return false;
                if (!isLegalPermanentCandidate(c, origCard)) return false;
                if (wantOwn) return c.controllerId === controllerId;
                if (wantOpp) return c.controllerId !== controllerId;
                return c.controllerId !== controllerId;
              });
            if (alt) {
              newTargets.push({ type: 'card', instanceId: alt.instanceId });
              changedCount++;
              redirectedLabels.push(alt.card.name);
              continue;
            }
          }
          newTargets.push({ ...orig });
        }
      }
      targetItem.targets = newTargets;
      const msg =
        changedCount > 0
          ? `${stackItem.cardName} redirects ${targetItem.cardName}'s target to ${redirectedLabels.join(', ')}.`
          : `${stackItem.cardName} resolves targeting ${targetItem.cardName} (no alternative legal target).`;
      events.push(msg);
      appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
    } else {
      const msg = `${stackItem.cardName} resolves with no targeted spell or ability on the stack.`;
      events.push(msg);
      appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
    }
    return true;
  }

  if (scriptId === 'deflecting_palm') {
    let chosenSourceId = 'any';
    let chosenName = 'next damage source';
    const explicitCard = stackItem.targets.find((t) => t.type === 'card');
    if (explicitCard && explicitCard.type === 'card' && state.cards[explicitCard.instanceId]) {
      chosenSourceId = explicitCard.instanceId;
      chosenName = state.cards[explicitCard.instanceId].card.name;
    } else if (state.combat.active && state.combat.attackers.length > 0) {
      // Prioritize unblocked / trampling attackers by expected player damage over chump-blocked attackers!
      let bestExpected = -1;
      let bestTotalPow = -1;
      for (const atk of state.combat.attackers) {
        if (atk.defendingPlayerId !== controllerId || atk.defendingPlaneswalkerId) continue;
        const c = state.cards[atk.attackerId];
        if (!c || c.zone !== 'battlefield' || isPhasedOut(c)) continue;
        const pt = getEffectivePowerToughness(state, c.instanceId);
        const kws = getEffectiveKeywords(state, c.instanceId);
        const totalPow = Math.max(0, pt?.power ?? 0) * (hasKeyword(kws, 'double strike') ? 2 : 1);
        let expectedDmg = totalPow;
        if (atk.blocked) {
          if (hasKeyword(kws, 'trample')) {
            const blockerTough = atk.blockerIds.reduce((sum, bid) => {
              const bPt = getEffectivePowerToughness(state, bid);
              return sum + Math.max(0, bPt?.remainingToughness ?? 0);
            }, 0);
            expectedDmg = Math.max(0, totalPow - blockerTough);
          } else {
            expectedDmg = 0;
          }
        }
        if (expectedDmg > bestExpected || (expectedDmg === bestExpected && totalPow > bestTotalPow)) {
          bestExpected = expectedDmg;
          bestTotalPow = totalPow;
          chosenSourceId = c.instanceId;
          chosenName = c.card.name;
        }
      }
    }
    if (chosenSourceId === 'any') {
      // Check top opposing spell/ability on stack
      for (let i = state.stack.length - 1; i >= 0; i--) {
        const s = state.stack[i];
        if (s.id !== stackItem.id && s.controllerId !== controllerId && s.sourceInstanceId) {
          chosenSourceId = s.sourceInstanceId;
          chosenName = s.cardName;
          break;
        }
      }
    }
    if (chosenSourceId === 'any') {
      // Pick highest-power opponent creature on battlefield
      let bestPow = -1;
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (!c || isPhasedOut(c) || c.controllerId === controllerId || !isCreature(c.card)) continue;
        const pow = Math.max(0, getEffectivePowerToughness(state, id)?.power ?? 0);
        if (pow > bestPow) {
          bestPow = pow;
          chosenSourceId = id;
          chosenName = c.card.name;
        }
      }
    }
    const anchor =
      state.cards[stackItem.sourceInstanceId] ??
      (controller.commanders[0] ? state.cards[controller.commanders[0]] : undefined) ??
      Object.values(state.cards).find((c) => c.ownerId === controllerId && !c.isToken);
    if (anchor) {
      setInternalTag(anchor, 'deflecting_palm', `${state.turnNumber}@${controllerId}@${chosenSourceId}`);
    }
    const msg = `${stackItem.cardName} chooses ${chosenName}: its next damage to ${controller.name} this turn will be prevented and reflected to its controller.`;
    events.push(msg);
    appendLog(state, 'combat', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
    return true;
  }

  if (scriptId === 'mother_of_runes') {
    const t = findTargetPermanent(
      state,
      stackItem.targets,
      controllerId,
      (c) => isCreature(c.card) && c.controllerId === controllerId
    );
    if (t) {
      t.tempGrantedKeywords = Array.from(
        new Set([...(t.tempGrantedKeywords ?? []), 'Protection', 'Hexproof'])
      );
      const msg = `${stackItem.cardName} grants ${t.card.name} protection until end of turn.`;
      events.push(msg);
      appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: t.card.name });
    } else {
      events.push(`${stackItem.cardName} resolves.`);
    }
    return true;
  }

  // 22. Scry then draw (deferred cleanly via pendingChoice `choice_scry_drawN` — zero card duplication!)
  if (scriptId.startsWith('scry_then_draw:')) {
    const [, scryRaw, drawRaw] = scriptId.split(':');
    const scryN = Math.max(1, parseInt(scryRaw, 10) || 1);
    const drawN = Math.max(0, parseInt(drawRaw, 10) || 0);
    const lib = state.zones.libraries[controllerId] ?? [];
    const topCards = lib.slice(0, Math.min(scryN, lib.length));
    if (topCards.length > 0 && !state.pendingChoice) {
      const suffix = drawN > 0 ? `_draw${drawN}` : '';
      state.pendingChoice = {
        id: `choice_scry${suffix}_${state.actionSequence}_${state.log.length}`,
        kind: 'scry',
        playerId: controllerId,
        prompt: `Scry ${topCards.length}${drawN > 0 ? `, then draw ${drawN}` : ''}: Choose cards to put on the bottom of your library.`,
        sourceInstanceId: stackItem.sourceInstanceId,
        cardName: stackItem.cardName,
        minSelections: 0,
        maxSelections: topCards.length,
        options: topCards.map((id) => ({
          id,
          label: state.cards[id]?.card.name ?? 'Card',
          description: state.cards[id]?.card.typeLine,
          instanceId: id,
        })),
        candidateInstanceIds: topCards,
      };
    } else if (drawN > 0) {
      cb.drawCards(state, controllerId, drawN, events);
    }
    return true;
  }

  // 23. Field of the Dead landfall (checks >= 7 lands with different names)
  if (scriptId === 'field_of_the_dead_trigger') {
    const names = new Set<string>();
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (c && !isPhasedOut(c) && c.controllerId === controllerId && isLand(c.card)) {
        names.add(c.card.name.toLowerCase());
      }
    }
    if (names.size >= 7) {
      spawnTokens(state, controllerId, { count: 1, name: 'Zombie', power: 2, toughness: 2, colors: ['B'], typeLine: 'Token Creature — Zombie' }, events, cb);
    }
    return true;
  }

  // 24. Krenko, Mob Boss (create X 1/1 red Goblins where X = Goblins you control)
  if (scriptId === 'krenko_goblins') {
    let goblins = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (c && !isPhasedOut(c) && c.controllerId === controllerId && c.card.typeLine.toLowerCase().includes('goblin')) {
        goblins++;
      }
    }
    if (goblins > 0) {
      spawnTokens(state, controllerId, { count: goblins, name: 'Goblin', power: 1, toughness: 1, colors: ['R'], typeLine: 'Token Creature — Goblin' }, events, cb);
    }
    return true;
  }

  // 25. Kenrith {R} (ALL creatures gain trample and haste EOT) & {4}{B} (reanimate under OWNER's control)
  if (scriptId === 'kenrith_all_haste_trample') {
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (c && !isPhasedOut(c) && isCreature(c.card)) {
        c.tempGrantedKeywords = Array.from(new Set([...(c.tempGrantedKeywords ?? []), 'Trample', 'Haste']));
      }
    }
    events.push('All creatures gain trample and haste until end of turn.');
    return true;
  }
  if (scriptId === 'kenrith_reanimate_owner') {
    let targetCard: CardInstance | undefined;
    for (const ref of stackItem.targets) {
      if (ref.type === 'card') {
        const c = state.cards[ref.instanceId];
        if (c && c.zone === 'graveyard' && isCreature(c.card)) {
          targetCard = c;
          break;
        }
      }
    }
    if (!targetCard) {
      for (const p of state.players) {
        const gy = state.zones.graveyards[p.id] ?? [];
        const found = [...gy].reverse().find((id) => state.cards[id] && isCreature(state.cards[id].card));
        if (found) {
          targetCard = state.cards[found];
          break;
        }
      }
    }
    if (targetCard) {
      moveCardToZone(state, targetCard.instanceId, 'battlefield', {
        toOwnerId: targetCard.ownerId,
        events,
        onEnteredBattlefield: (enteredId) =>
          cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId }, events),
      });
    }
    return true;
  }

  // 26. Sacrifice-creature activated outlets (Ashnod's Altar, Phyrexian Altar, Viscera Seer, Carrion Feeder, etc.)
  if (scriptId.startsWith('altar_sac_mana:')) {
    const mode = scriptId.slice('altar_sac_mana:'.length);
    const sacTarget = state.zones.battlefield
      .map((id) => state.cards[id])
      .find((c) => c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card));
    if (!sacTarget) {
      events.push(`${stackItem.cardName}: no creature to sacrifice.`);
      return true;
    }
    moveCardToZone(state, sacTarget.instanceId, 'graveyard', {
      events,
      onDied: (deadId, deadCtrl, prevFace) =>
        cb.fireTrigger(
          state,
          'dies',
          { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
          events
        ),
    });
    emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: sacTarget.instanceId, actorPlayerId: controllerId }, events);
    if (mode === 'cc') {
      controller.manaPool.C += 2;
    } else if (mode === 'any') {
      const cmdId = controller.commanders[0];
      const cmdColors = cmdId ? state.cards[cmdId]?.card.colorIdentity.filter((c) => c !== 'C') : [];
      const col: ManaColor = (cmdColors && cmdColors[0]) || 'G';
      controller.manaPool[col] += 1;
    }
    return true;
  }

  if (
    scriptId.startsWith('sac_creature_scry:') ||
    scriptId.startsWith('sac_creature_draw:') ||
    scriptId.startsWith('sac_creature_counter:') ||
    scriptId.startsWith('sac_artifact_or_creature_draw:') ||
    scriptId.startsWith('sac_artifact_or_creature_draw_treasure:') ||
    scriptId.startsWith('sac_zombie_draw:')
  ) {
    const [kind, amtRaw] = scriptId.split(':');
    const n = Math.max(1, parseInt(amtRaw, 10) || 1);
    const allowArtifact =
      kind === 'sac_artifact_or_creature_draw' || kind === 'sac_artifact_or_creature_draw_treasure';
    const requireZombie = kind === 'sac_zombie_draw';
    const eligible = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter(
        (c): c is CardInstance =>
          Boolean(
            c &&
              !isPhasedOut(c) &&
              c.controllerId === controllerId &&
              c.instanceId !== stackItem.sourceInstanceId &&
              (requireZombie
                ? isCreature(c.card) && /\bzombie\b/i.test(c.card.typeLine)
                : allowArtifact
                  ? isCreature(c.card) || isArtifact(c.card)
                  : isCreature(c.card))
          )
      );
    // Prefer sacrificing a token (Treasure/token creature) over nontoken permanents when untargeted
    const sacTarget = eligible.find((c) => c.isToken) ?? eligible[0];
    if (!sacTarget) {
      events.push(`${stackItem.cardName}: no eligible permanent to sacrifice.`);
      return true;
    }
    moveCardToZone(state, sacTarget.instanceId, 'graveyard', {
      events,
      onDied: (deadId, deadCtrl, prevFace) =>
        cb.fireTrigger(
          state,
          'dies',
          { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
          events
        ),
    });
    emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: sacTarget.instanceId, actorPlayerId: controllerId }, events);
    if (kind === 'sac_creature_scry') {
      const lib = state.zones.libraries[controllerId] ?? [];
      const topCards = lib.slice(0, Math.min(n, lib.length));
      if (topCards.length > 0 && !state.pendingChoice) {
        state.pendingChoice = {
          id: `choice_scry_${state.actionSequence}_${state.log.length}`,
          kind: 'scry',
          playerId: controllerId,
          prompt: `Scry ${topCards.length}: Choose cards to put on the bottom of your library.`,
          sourceInstanceId: stackItem.sourceInstanceId,
          cardName: stackItem.cardName,
          minSelections: 0,
          maxSelections: topCards.length,
          options: topCards.map((id) => ({
            id,
            label: state.cards[id]?.card.name ?? 'Card',
            description: state.cards[id]?.card.typeLine,
            instanceId: id,
          })),
          candidateInstanceIds: topCards,
        };
      }
    } else if (
      kind === 'sac_creature_draw' ||
      kind === 'sac_artifact_or_creature_draw' ||
      kind === 'sac_artifact_or_creature_draw_treasure' ||
      kind === 'sac_zombie_draw'
    ) {
      cb.drawCards(state, controllerId, n, events);
      if (kind === 'sac_artifact_or_creature_draw_treasure') {
        spawnTokens(
          state,
          controllerId,
          { count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' },
          events,
          cb
        );
      }
    } else if (kind === 'sac_creature_counter') {
      const self = state.cards[stackItem.sourceInstanceId];
      if (self && self.zone === 'battlefield') {
        const rep = applyCounterReplacements(state, self.instanceId, '+1/+1', n, 'effect');
        self.counters['+1/+1'] = (self.counters['+1/+1'] ?? 0) + rep.finalAmount;
      }
    }
    return true;
  }

  // 27. Bounceland ETB ("When ~ enters, return a land you control to its owner's hand.")
  if (scriptId === 'bounce_own_land_etb' || scriptId === 'arid_archway_etb') {
    const ownLands = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter(
        (c): c is CardInstance =>
          Boolean(
            c &&
              !isPhasedOut(c) &&
              c.controllerId === controllerId &&
              isLand(c.card) &&
              c.instanceId !== stackItem.sourceInstanceId
          )
      );
    const otherDesert =
      scriptId === 'arid_archway_etb'
        ? ownLands.find((c) => c.card.typeLine.toLowerCase().includes('desert'))
        : undefined;
    const chosen = otherDesert ?? ownLands[0] ?? state.cards[stackItem.sourceInstanceId];
    if (chosen && chosen.zone === 'battlefield') {
      const returnedAnotherDesert =
        scriptId === 'arid_archway_etb' &&
        chosen.instanceId !== stackItem.sourceInstanceId &&
        chosen.card.typeLine.toLowerCase().includes('desert');
      moveCardToZone(state, chosen.instanceId, 'hand', { events });
      if (returnedAnotherDesert) {
        const lib = state.zones.libraries[controllerId];
        if (lib && lib.length > 0) {
          const topId = lib[0];
          const topCard = state.cards[topId];
          if (!state.pendingChoice) {
            state.pendingChoice = {
              id: `choice_surveil_${state.actionSequence}_${state.log.length}`,
              kind: 'scry',
              playerId: controllerId,
              sourceInstanceId: stackItem.sourceInstanceId,
              cardName: stackItem.cardName,
              prompt: `Surveil 1 (${stackItem.cardName}): Choose cards to put into your graveyard (unselected stay on top).`,
              minSelections: 0,
              maxSelections: 1,
              options: [
                {
                  id: topId,
                  label: topCard?.card.name ?? topId,
                  description: topCard ? `${topCard.card.typeLine} (${topCard.card.manaCost || '0'})` : undefined,
                  instanceId: topId,
                },
              ],
              candidateInstanceIds: [topId],
            };
          }
          const msg = `${controller.name} surveils 1 via Arid Archway.`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        }
      }
    }
    return true;
  }

  // 28. Draw based on highest power / creature count / ferocious (Return of the Wildspeaker, Rishkar's Expertise, Shamanic Revelation, Garruk's Uprising)
  if (scriptId.startsWith('draw_power_or_count:')) {
    const mode = scriptId.slice('draw_power_or_count:'.length);
    const drawLayerMap =
      (mode === 'highest_power' || mode === 'shamanic_revelation' || mode === 'garruks_uprising_etb') &&
      hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
    if (mode === 'highest_power') {
      let maxP = 0;
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)) {
          maxP = Math.max(maxP, getEffectivePowerToughness(state, id, drawLayerMap)?.power ?? 0);
        }
      }
      if (maxP > 0) cb.drawCards(state, controllerId, maxP, events);
    } else if (mode === 'shamanic_revelation') {
      let count = 0;
      let ferocious = 0;
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)) {
          count++;
          if ((getEffectivePowerToughness(state, id, drawLayerMap)?.power ?? 0) >= 4) ferocious++;
        }
      }
      if (count > 0) cb.drawCards(state, controllerId, count, events);
      if (ferocious > 0) {
        const lifeRep = applyLifeChangeReplacements(state, controllerId, ferocious * 4);
        if (!lifeRep.blocked) {
          controller.life += lifeRep.finalDelta;
          recordTurnLifeChange(state, controllerId, lifeRep.finalDelta);
        }
      }
    } else if (mode === 'garruks_uprising_etb') {
      const hasFour = state.zones.battlefield.some((id) => {
        const c = state.cards[id];
        return c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card) && (getEffectivePowerToughness(state, id, drawLayerMap)?.power ?? 0) >= 4;
      });
      if (hasFour) cb.drawCards(state, controllerId, 1, events);
    } else if (mode === 'inspiring_call') {
      let count = 0;
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card) && (c.counters['+1/+1'] ?? 0) > 0) {
          count++;
          c.tempGrantedKeywords = Array.from(new Set([...(c.tempGrantedKeywords ?? []), 'Indestructible']));
          c.counters['__temp_kw_turn'] = state.turnNumber;
          c.counters['__temp_kw_seq'] = state.actionSequence;
        }
      }
      if (count > 0) cb.drawCards(state, controllerId, count, events);
    }
    return true;
  }

  // 29. Iconic Commander Triggers & Activated Abilities (Cathars' Crusade, The One Ring, Black Market Connections, Scute Swarm, Orcish Bowmasters, Ponder, Brainstorm, Bolas's Citadel, etc.)
  if (scriptId === 'cathars_crusade_trigger') {
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)) {
        const rep = applyCounterReplacements(state, id, '+1/+1', 1, 'effect');
        c.counters['+1/+1'] = (c.counters['+1/+1'] ?? 0) + rep.finalAmount;
      }
    }
    return true;
  }

  if (scriptId === 'the_one_ring_etb') {
    const src = state.cards[stackItem.sourceInstanceId];
    if (src) {
      setInternalTag(src, 'protection_from_everything_until_next_turn', controllerId);
      setInternalTag(src, 'protection_from_everything_turn', String(state.turnNumber));
    }
    const msg = `${controller.name} gains protection from everything until their next turn (The One Ring).`;
    events.push(msg);
    appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
    return true;
  }

  if (scriptId === 'the_one_ring_draw') {
    const src = state.cards[stackItem.sourceInstanceId];
    if (src) {
      const rep = applyCounterReplacements(state, src.instanceId, 'burden', 1, 'effect');
      src.counters['burden'] = (src.counters['burden'] ?? 0) + rep.finalAmount;
      const burdens = src.counters['burden'];
      cb.drawCards(state, controllerId, burdens, events);
      const msg = `${controller.name} puts a burden counter on The One Ring (${burdens} total) and draws ${burdens} card(s).`;
      events.push(msg);
      appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
    }
    return true;
  }

  if (scriptId === 'the_one_ring_upkeep') {
    const src = state.cards[stackItem.sourceInstanceId];
    const burdens = src?.counters['burden'] ?? 0;
    if (burdens > 0) {
      const rep = applyLifeChangeReplacements(state, controllerId, -burdens);
      if (!rep.blocked && rep.finalDelta !== 0) {
        controller.life += rep.finalDelta;
        recordTurnLifeChange(state, controllerId, rep.finalDelta);
        emitLoseLifeIfNegative(cb, state, controllerId, rep.finalDelta, events);
        const msg = `${controller.name} loses ${Math.abs(rep.finalDelta)} life to The One Ring (${burdens} burden counter(s); life: ${controller.life}).`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
      }
    } else {
      const msg = `The One Ring has 0 burden counters (${controller.name} loses 0 life).`;
      events.push(msg);
      appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
    }
    return true;
  }

  if (scriptId === 'black_market_connections') {
    // Default Commander value line: Sell Contraband (Treasure, -1 life) + Buy Information (Draw, -2 life)
    spawnTokens(state, controllerId, { count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' }, events, cb);
    cb.drawCards(state, controllerId, 1, events);
    const rep = applyLifeChangeReplacements(state, controllerId, -3);
    if (!rep.blocked) {
      controller.life += rep.finalDelta;
      recordTurnLifeChange(state, controllerId, rep.finalDelta);
      emitLoseLifeIfNegative(cb, state, controllerId, rep.finalDelta, events);
    }
    return true;
  }

  if (scriptId === 'charismatic_conqueror_etb') {
    const tagKey = `etb_enter_${stackItem.id}`;
    let enteredId: string | null = null;
    for (const c of Object.values(state.cards)) {
      const val = getInternalTagValue(c, tagKey);
      if (val) {
        enteredId = val;
        removeInternalTag(c, tagKey);
        break;
      }
    }
    if (!enteredId) {
      const cardRef = stackItem.targets.find((t) => t.type === 'card');
      if (cardRef && cardRef.type === 'card') enteredId = cardRef.instanceId;
    }
    const enteredPerm = enteredId ? state.cards[enteredId] : undefined;
    // CR 608.2d: Opponent may tap the entering permanent ONLY if it is still on the battlefield & untapped.
    // Tap tokens & summoning-sick non-haste creatures (also breaks Conqueror mirror ping-pong loops cleanly!).
    if (
      enteredPerm &&
      enteredPerm.zone === 'battlefield' &&
      !isPhasedOut(enteredPerm) &&
      !enteredPerm.tapped &&
      enteredPerm.controllerId !== controllerId
    ) {
      const enteredLayerMap = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
      const enteredIsCrea = enteredLayerMap?.[enteredPerm.instanceId]
        ? enteredLayerMap[enteredPerm.instanceId].isCreature
        : isActiveCreature(enteredPerm, state.turnNumber);
      const isSummoningSickNoHaste =
        enteredIsCrea &&
        enteredPerm.summoningSick &&
        !hasKeyword(getEffectiveKeywords(state, enteredPerm.instanceId, enteredLayerMap), 'haste');
      if (isSummoningSickNoHaste || enteredPerm.isToken) {
        enteredPerm.tapped = true;
        const oppPlayer = state.players.find((p) => p.id === enteredPerm.controllerId);
        const msg = `${oppPlayer?.name ?? enteredPerm.controllerId} taps ${enteredPerm.card.name} for Charismatic Conqueror.`;
        events.push(msg);
        appendLog(state, 'ability', msg, {
          actorPlayerId: enteredPerm.controllerId,
          cardName: stackItem.cardName,
          instanceId: enteredPerm.instanceId,
        });
        return true;
      }
    }
    spawnTokens(
      state,
      controllerId,
      {
        count: 1,
        name: 'Vampire',
        power: 1,
        toughness: 1,
        colors: ['W'],
        typeLine: 'Token Creature — Vampire',
        keywords: ['Lifelink'],
      },
      events,
      cb
    );
    return true;
  }

  if (scriptId === 'scute_swarm_trigger') {
    let lands = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (c && !isPhasedOut(c) && c.controllerId === controllerId && isLand(c.card)) lands++;
    }
    if (lands >= 6) {
      spawnTokens(state, controllerId, { count: 1, name: 'Scute Swarm', power: 1, toughness: 1, colors: ['G'], typeLine: 'Token Creature — Insect' }, events, cb);
    } else {
      spawnTokens(state, controllerId, { count: 1, name: 'Insect', power: 1, toughness: 1, colors: ['G'], typeLine: 'Token Creature — Insect' }, events, cb);
    }
    return true;
  }

  if (scriptId === 'orcish_bowmasters_trigger') {
    const opp = state.players.find((p) => p.id !== controllerId && !p.eliminated);
    if (opp) {
      applyExtPlayerDamage(state, stackItem.sourceInstanceId, opp, 1, false, events, cb);
    }
    const existingArmy = state.zones.battlefield
      .map((id) => state.cards[id])
      .find((c) => c && !isPhasedOut(c) && c.controllerId === controllerId && c.card.typeLine.toLowerCase().includes('army'));
    if (existingArmy) {
      const rep = applyCounterReplacements(state, existingArmy.instanceId, '+1/+1', 1, 'effect');
      existingArmy.counters['+1/+1'] = (existingArmy.counters['+1/+1'] ?? 0) + rep.finalAmount;
    } else {
      spawnTokens(state, controllerId, { count: 1, name: 'Orc Army', power: 1, toughness: 1, colors: ['B'], typeLine: 'Token Creature — Orc Army' }, events, cb);
    }
    return true;
  }

  if (scriptId === 'ponder_effect') {
    const lib = state.zones.libraries[controllerId] ?? [];
    const topCards = lib.slice(0, Math.min(3, lib.length));
    if (topCards.length > 0 && !state.pendingChoice) {
      state.pendingChoice = {
        id: `choice_scry_draw1_${state.actionSequence}_${state.log.length}`,
        kind: 'scry',
        playerId: controllerId,
        prompt: 'Ponder: Rearrange top 3 cards (put unwanted on bottom), then draw a card.',
        sourceInstanceId: stackItem.sourceInstanceId,
        cardName: stackItem.cardName,
        minSelections: 0,
        maxSelections: topCards.length,
        options: topCards.map((id) => ({
          id,
          label: state.cards[id]?.card.name ?? 'Card',
          description: state.cards[id]?.card.typeLine,
          instanceId: id,
        })),
        candidateInstanceIds: topCards,
      };
    } else {
      cb.drawCards(state, controllerId, 1, events);
    }
    return true;
  }

  if (scriptId === 'brainstorm_effect') {
    cb.drawCards(state, controllerId, 3, events);
    const hand = state.zones.hands[controllerId] ?? [];
    const putBack = Math.min(2, hand.length);
    if (putBack > 0 && !state.pendingChoice) {
      state.pendingChoice = {
        id: `choice_brainstorm_top_${state.actionSequence}_${state.log.length}`,
        kind: 'mulligan_bottom',
        playerId: controllerId,
        prompt: `${stackItem.cardName}: Put ${putBack} card(s) from your hand on top of your library.`,
        sourceInstanceId: stackItem.sourceInstanceId,
        cardName: stackItem.cardName,
        minSelections: putBack,
        maxSelections: putBack,
        options: hand.map((id) => ({
          id,
          label: state.cards[id]?.card.name ?? 'Card',
          description: state.cards[id]?.card.typeLine,
          instanceId: id,
        })),
        candidateInstanceIds: [...hand],
      };
    }
    return true;
  }

  if (scriptId === 'scroll_rack_effect') {
    const hand = state.zones.hands[controllerId] ?? [];
    const lib = state.zones.libraries[controllerId] ?? [];
    const swapCount = Math.min(hand.length, lib.length);
    if (swapCount > 0) {
      // Draw swapCount top cards into hand, then open top-of-library put-back choice (NEVER sends to graveyard!)
      const topIds = lib.slice(0, swapCount);
      for (const id of topIds) {
        moveCardToZone(state, id, 'hand', { events });
      }
      const nextHand = state.zones.hands[controllerId] ?? [];
      if (!state.pendingChoice) {
        state.pendingChoice = {
          id: `choice_brainstorm_top_${state.actionSequence}_${state.log.length}`,
          kind: 'mulligan_bottom',
          playerId: controllerId,
          prompt: `Scroll Rack: Put ${swapCount} card(s) from your hand on top of your library.`,
          sourceInstanceId: stackItem.sourceInstanceId,
          cardName: stackItem.cardName,
          minSelections: swapCount,
          maxSelections: swapCount,
          options: nextHand.map((id) => ({
            id,
            label: state.cards[id]?.card.name ?? 'Card',
            description: state.cards[id]?.card.typeLine,
            instanceId: id,
          })),
          candidateInstanceIds: [...nextHand],
        };
      }
    }
    return true;
  }

  if (scriptId === 'sylvan_library_draw') {
    const libBefore = (state.zones.libraries[controllerId] ?? []).length;
    const drawN = Math.min(2, libBefore);
    if (drawN > 0) {
      cb.drawCards(state, controllerId, drawN, events);
      const hand = state.zones.hands[controllerId] ?? [];
      const putBack = Math.min(drawN, hand.length);
      if (putBack > 0 && !state.pendingChoice) {
        state.pendingChoice = {
          id: `choice_brainstorm_top_${state.actionSequence}_${state.log.length}`,
          kind: 'mulligan_bottom',
          playerId: controllerId,
          prompt: `Sylvan Library: Put ${putBack} card(s) drawn this turn back on top of your library (or adjust life -4 per card kept via Tabletop Assist).`,
          sourceInstanceId: stackItem.sourceInstanceId,
          cardName: 'Sylvan Library',
          minSelections: putBack,
          maxSelections: putBack,
          options: hand.map((id) => ({
            id,
            label: state.cards[id]?.card.name ?? 'Card',
            description: state.cards[id]?.card.typeLine,
            instanceId: id,
          })),
          candidateInstanceIds: [...hand],
        };
      }
    }
    return true;
  }

  if (scriptId === 'sign_in_blood') {
    // Cohesive single target player resolution: SAME player draws 2 AND loses 2 life (zero split-brain!).
    const targetPlayer = findTargetPlayer(state, stackItem.targets, controllerId, false) ?? controller;
    cb.drawCards(state, targetPlayer.id, 2, events);
    const lifeRep = applyLifeChangeReplacements(state, targetPlayer.id, -2);
    if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
      targetPlayer.life += lifeRep.finalDelta;
      recordTurnLifeChange(state, targetPlayer.id, lifeRep.finalDelta);
      emitLoseLifeIfNegative(cb, state, targetPlayer.id, lifeRep.finalDelta, events);
    }
    events.push(`${targetPlayer.name} draws 2 cards and loses 2 life (Sign in Blood).`);
    return true;
  }

  if (scriptId === 'urzas_saga_construct') {
    // CR-accurate 0/0 Construct artifact creature token (honoring Esix & extra token replacements via spawnTokens!)
    spawnTokens(
      state,
      controllerId,
      {
        count: 1,
        name: 'Construct',
        power: 0,
        toughness: 0,
        colors: [],
        typeLine: 'Token Artifact Creature — Construct',
        oracleText: 'This creature gets +1/+1 for each artifact you control.',
      },
      events,
      cb
    );
    return true;
  }

  if (scriptId === 'war_room_draw') {
    const colors = new Set<ManaColor>();
    for (const cmdId of controller.commanders) {
      const cmd = state.cards[cmdId];
      if (cmd) {
        for (const c of cmd.card.colorIdentity) {
          if (c !== 'C') colors.add(c);
        }
      }
    }
    const lifeLoss = colors.size;
    if (lifeLoss > 0) {
      const rep = applyLifeChangeReplacements(state, controllerId, -lifeLoss);
      if (!rep.blocked) {
        controller.life += rep.finalDelta;
        recordTurnLifeChange(state, controllerId, rep.finalDelta);
        emitLoseLifeIfNegative(cb, state, controllerId, rep.finalDelta, events);
      }
    }
    cb.drawCards(state, controllerId, 1, events);
    return true;
  }

  if (scriptId === 'command_beacon_etb_hand') {
    const cmdId = (state.zones.command[controllerId] ?? [])[0];
    if (cmdId) {
      moveCardToZone(state, cmdId, 'hand', { skipCommanderReplacement: true, events });
    }
    return true;
  }

  if (scriptId === 'channel_boseiju') {
    const target = findTargetPermanent(
      state,
      stackItem.targets,
      controllerId,
      (c) =>
        c.controllerId !== controllerId &&
        (isArtifact(c.card) || isEnchantment(c.card) || (isLand(c.card) && !isBasicLand(c.card)))
    );
    if (target) {
      const victimId = target.controllerId;
      const kws = getEffectiveKeywords(state, target.instanceId);
      if (
        !hasKeyword(kws, 'indestructible') &&
        !tryApplyUmbraArmor(state, target.instanceId, events, (deadId, deadCtrl, prevFace) =>
          cb.fireTrigger(
            state,
            'dies',
            {
              sourceInstanceId: deadId,
              actorPlayerId: deadCtrl,
              previousActiveFaceIndex: prevFace,
              destroyedByPlayerId: controllerId,
            },
            events
          )
        )
      ) {
        moveCardToZone(state, target.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl, prevFace) =>
            cb.fireTrigger(
              state,
              'dies',
              {
                sourceInstanceId: deadId,
                actorPlayerId: deadCtrl,
                previousActiveFaceIndex: prevFace,
                destroyedByPlayerId: controllerId,
              },
              events
            ),
        });
      }
      const basicTypes = ['plains', 'island', 'swamp', 'mountain', 'forest'];
      const lib = state.zones.libraries[victimId] ?? [];
      const landId = lib.find((id) => {
        const c = state.cards[id];
        if (!c || !isLand(c.card)) return false;
        const tl = c.card.typeLine.toLowerCase();
        return basicTypes.some((bt) => tl.includes(bt));
      });
      if (landId) {
        moveCardToZone(state, landId, 'battlefield', {
          toOwnerId: victimId,
          events,
          onEnteredBattlefield: (enteredId) => {
            cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: victimId }, events);
            cb.fireTrigger(state, 'landfall', { sourceInstanceId: enteredId, actorPlayerId: victimId }, events);
          },
        });
        shufflePlayerLibrary(state, victimId);
      }
    }
    return true;
  }

  if (scriptId === 'channel_otawara') {
    const target = findTargetPermanent(
      state,
      stackItem.targets,
      controllerId,
      (c) =>
        c.controllerId !== controllerId &&
        (isArtifact(c.card) || isCreature(c.card) || isEnchantment(c.card) || isPlaneswalker(c.card))
    );
    if (target) {
      moveCardToZone(state, target.instanceId, 'hand', { events });
    }
    return true;
  }

  if (scriptId === 'channel_eiganjo') {
    const target = findTargetPermanent(
      state,
      stackItem.targets,
      controllerId,
      (c) => isCreature(c.card) && c.controllerId !== controllerId
    );
    if (target) {
      const dmgRep = applyDamageReplacements(
        state,
        stackItem.sourceInstanceId,
        { kind: 'creature', id: target.instanceId },
        4,
        false
      );
      if (!dmgRep.prevented && dmgRep.finalAmount > 0) {
        target.damageMarked += dmgRep.finalAmount;
        events.push(`Eiganjo, Seat of the Empire deals ${dmgRep.finalAmount} damage to ${target.card.name}.`);
      }
    }
    return true;
  }

  if (scriptId === 'generic_utility_resolve') {
    events.push(`${stackItem.cardName} resolves.`);
    return true;
  }

  // 30. Generic parameterized Top-500 handlers (all genuinely mutate GameState!)
  if (scriptId === 'kessig_wolf_run_pump') {
    const x = Math.max(1, stackItem.xValue ?? 2);
    const target = findTargetPermanent(state, stackItem.targets, controllerId, (c) => isCreature(c.card));
    if (target) {
      target.tempPowerMod += x;
      target.tempGrantedKeywords = Array.from(new Set([...(target.tempGrantedKeywords ?? []), 'Trample']));
    }
    return true;
  }

  if (scriptId === 'avenger_plant_landfall') {
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (c && !isPhasedOut(c) && c.controllerId === controllerId && c.card.typeLine.toLowerCase().includes('plant')) {
        const rep = applyCounterReplacements(state, id, '+1/+1', 1, 'effect');
        c.counters['+1/+1'] = (c.counters['+1/+1'] ?? 0) + rep.finalAmount;
      }
    }
    return true;
  }

  if (scriptId.startsWith('reanimate_filtered:')) {
    const [, scope, maxMvRaw, tappedRaw, destZone] = scriptId.split(':');
    const maxMv = maxMvRaw === 'any' ? 99 : parseInt(maxMvRaw, 10) || 99;
    const tapped = tappedRaw === 'tapped';
    const dest = (destZone || 'battlefield') as 'battlefield' | 'hand' | 'top_of_library';

    if (scope === 'all_creatures_all_gy') {
      for (const p of state.players) {
        for (const id of [...(state.zones.graveyards[p.id] ?? [])]) {
          const c = state.cards[id];
          if (c && isCreature(c.card)) {
            moveCardToZone(state, id, 'battlefield', {
              toOwnerId: controllerId,
              events,
              onEnteredBattlefield: (enteredId) =>
                cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId }, events),
            });
          }
        }
      }
      return true;
    }

    if (scope === 'exhume_each') {
      for (const p of state.players) {
        if (p.eliminated) continue;
        const gy = state.zones.graveyards[p.id] ?? [];
        const pick = [...gy].reverse().find((id) => state.cards[id] && isCreature(state.cards[id].card));
        if (pick) {
          moveCardToZone(state, pick, 'battlefield', {
            toOwnerId: p.id,
            events,
            onEnteredBattlefield: (enteredId) =>
              cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId }, events),
          });
        }
      }
      return true;
    }

    const gy = state.zones.graveyards[controllerId] ?? [];
    const pick = [...gy].reverse().find((id) => {
      const c = state.cards[id];
      if (!c || (c.card.cmc ?? 0) > maxMv) return false;
      if (scope === 'permanent') return !isInstant(c.card) && !isSorcery(c.card);
      if (scope === 'creature') return isCreature(c.card);
      if (scope === 'artifact') return isArtifact(c.card);
      if (scope === 'enchantment') return isEnchantment(c.card);
      if (scope === 'instant_or_sorcery') return isInstant(c.card) || isSorcery(c.card);
      return true;
    });
    if (pick) {
      if (dest === 'top_of_library') {
        moveCardToZone(state, pick, 'library', { position: 'top', skipCommanderReplacement: true, events });
      } else if (dest === 'hand') {
        moveCardToZone(state, pick, 'hand', { events });
      } else {
        moveCardToZone(state, pick, 'battlefield', {
          toOwnerId: controllerId,
          tapped,
          events,
          onEnteredBattlefield: (enteredId) =>
            cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId }, events),
        });
      }
    }
    return true;
  }

  if (scriptId.startsWith('bounce_filtered:')) {
    const [, filter] = scriptId.split(':');
    if (filter === 'non_sea_monsters') {
      const seaTypes = ['kraken', 'leviathan', 'octopus', 'serpent', 'merfolk'];
      for (const id of [...state.zones.battlefield]) {
        const c = state.cards[id];
        if (!c || isPhasedOut(c) || !isCreature(c.card)) continue;
        const tl = c.card.typeLine.toLowerCase();
        if (!seaTypes.some((t) => tl.includes(t))) {
          moveCardToZone(state, id, 'hand', { events });
        }
      }
      return true;
    }
    const target = findTargetPermanent(state, stackItem.targets, controllerId, (c) =>
      filter === 'spell_or_nonland' ? !isLand(c.card) && c.controllerId !== controllerId : !isLand(c.card)
    );
    if (target) {
      moveCardToZone(state, target.instanceId, 'hand', { events });
    }
    return true;
  }

  if (scriptId === 'snakeskin_veil') {
    const t = findTargetPermanent(state, stackItem.targets, controllerId, (c) => isCreature(c.card) && c.controllerId === controllerId);
    if (t) {
      const rep = applyCounterReplacements(state, t.instanceId, '+1/+1', 1, 'effect');
      t.counters['+1/+1'] = (t.counters['+1/+1'] ?? 0) + rep.finalAmount;
      t.tempGrantedKeywords = Array.from(new Set([...(t.tempGrantedKeywords ?? []), 'Hexproof']));
    }
    return true;
  }

  if (scriptId === 'dispatch_tap_exile') {
    const t = findTargetPermanent(state, stackItem.targets, controllerId, (c) => isCreature(c.card));
    if (t) {
      t.tapped = true;
      const artCount = state.zones.battlefield.filter((id) => {
        const c = state.cards[id];
        return c && !isPhasedOut(c) && c.controllerId === controllerId && isArtifact(c.card);
      }).length;
      if (artCount >= 3) {
        moveCardToZone(state, t.instanceId, 'exile', { events });
      }
    }
    return true;
  }

  if (scriptId === 'overwhelming_stampede' || scriptId === 'unnatural_growth_combat') {
    let maxP = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)) {
        maxP = Math.max(maxP, getEffectivePowerToughness(state, id)?.power ?? 0);
      }
    }
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || isPhasedOut(c) || c.controllerId !== controllerId || !isCreature(c.card)) continue;
      if (scriptId === 'overwhelming_stampede') {
        c.tempPowerMod += maxP;
        c.tempToughnessMod += maxP;
        c.tempGrantedKeywords = Array.from(new Set([...(c.tempGrantedKeywords ?? []), 'Trample']));
      } else {
        const pt = getEffectivePowerToughness(state, id);
        if (pt) {
          c.tempPowerMod += Math.max(0, pt.power);
          c.tempToughnessMod += Math.max(0, pt.toughness);
        }
      }
    }
    return true;
  }

  if (scriptId === 'chandras_ignition') {
    const t = findTargetPermanent(state, stackItem.targets, controllerId, (c) => isCreature(c.card) && c.controllerId === controllerId);
    if (t) {
      const dmg = Math.max(0, getEffectivePowerToughness(state, t.instanceId)?.power ?? 0);
      const srcKws = getEffectiveKeywords(state, t.instanceId);
      const hasDeathtouch = hasKeyword(srcKws, 'deathtouch');
      const hasLifelink = hasKeyword(srcKws, 'lifelink');
      let totalDealt = 0;

      if (dmg > 0) {
        for (const id of [...state.zones.battlefield]) {
          if (id === t.instanceId) continue;
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && isCreature(c.card)) {
            totalDealt += applyExtCreatureDamage(state, t.instanceId, c, dmg, hasDeathtouch, events, cb);
          }
        }
        for (const opp of state.players) {
          if (opp.id !== controllerId && !opp.eliminated) {
            totalDealt += applyExtPlayerDamage(state, t.instanceId, opp, dmg, hasDeathtouch, events, cb);
          }
        }
        if (hasLifelink && totalDealt > 0) {
          const gainRep = applyLifeChangeReplacements(state, controllerId, totalDealt);
          if (!gainRep.blocked && gainRep.finalDelta > 0) {
            controller.life += gainRep.finalDelta;
            recordTurnLifeChange(state, controllerId, gainRep.finalDelta);
            cb.fireTrigger(state, 'gain_life', { actorPlayerId: controllerId, xValue: gainRep.finalDelta }, events);
          }
        }
      }
    }
    return true;
  }

  if (scriptId === 'put_land_from_hand') {
    const hand = state.zones.hands[controllerId] ?? [];
    const landId = hand.find((id) => state.cards[id] && isLand(state.cards[id].card));
    if (landId) {
      moveCardToZone(state, landId, 'battlefield', {
        toOwnerId: controllerId,
        events,
        onEnteredBattlefield: (enteredId) => {
          cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId }, events);
          cb.fireTrigger(state, 'landfall', { sourceInstanceId: enteredId }, events);
        },
      });
    }
    return true;
  }

  if (scriptId.startsWith('conditional_ramp:')) {
    const [, cond, countRaw, tapRaw, destRaw] = scriptId.split(':');
    const count = Math.max(1, parseInt(countRaw, 10) || 1);
    const tapped = tapRaw === 'tapped';
    const dest = (destRaw || 'battlefield') as 'battlefield' | 'hand';
    const ownLands = state.zones.battlefield.filter((id) => {
      const c = state.cards[id];
      return c && !isPhasedOut(c) && c.controllerId === controllerId && isLand(c.card);
    }).length;
    const oppHasMore = state.players.some((p) => {
      if (p.id === controllerId || p.eliminated) return false;
      const oppLands = state.zones.battlefield.filter((id) => {
        const c = state.cards[id];
        return c && !isPhasedOut(c) && c.controllerId === p.id && isLand(c.card);
      }).length;
      return oppLands > ownLands;
    });
    if (cond === 'always' || oppHasMore) {
      let moved = 0;
      const lib = state.zones.libraries[controllerId] ?? [];
      for (const id of [...lib]) {
        if (moved >= count) break;
        const c = state.cards[id];
        if (!c) continue;
        const ok = cond === 'plains' ? c.card.typeLine.toLowerCase().includes('plains') : isBasicLand(c.card);
        if (ok) {
          moveCardToZone(state, id, dest, {
            toOwnerId: controllerId,
            tapped: dest === 'battlefield' ? tapped : undefined,
            events,
            onEnteredBattlefield:
              dest === 'battlefield'
                ? (enteredId) => {
                    cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId }, events);
                    cb.fireTrigger(state, 'landfall', { sourceInstanceId: enteredId }, events);
                  }
                : undefined,
          });
          moved++;
        }
      }
      shufflePlayerLibrary(state, controllerId);
    }
    return true;
  }

  if (scriptId === 'secret_rendezvous' || scriptId === 'loran_draw') {
    const amt = scriptId === 'secret_rendezvous' ? 3 : 1;
    cb.drawCards(state, controllerId, amt, events);
    const opp = findTargetPlayer(state, stackItem.targets, controllerId, true);
    if (opp && opp.id !== controllerId) cb.drawCards(state, opp.id, amt, events);
    return true;
  }

  if (scriptId === 'coiling_oracle_etb' || scriptId === 'satyr_wayfinder_etb' || scriptId === 'heralds_horn_upkeep') {
    const lib = state.zones.libraries[controllerId] ?? [];
    if (scriptId === 'coiling_oracle_etb') {
      const topId = lib[0];
      if (topId) {
        const top = state.cards[topId];
        if (top && isLand(top.card)) {
          moveCardToZone(state, topId, 'battlefield', {
            toOwnerId: controllerId,
            events,
            onEnteredBattlefield: (enteredId) => {
              cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId }, events);
              cb.fireTrigger(state, 'landfall', { sourceInstanceId: enteredId }, events);
            },
          });
        } else {
          moveCardToZone(state, topId, 'hand', { events });
        }
      }
    } else if (scriptId === 'satyr_wayfinder_etb') {
      const top4 = lib.slice(0, 4);
      let tookLand = false;
      for (const id of top4) {
        const c = state.cards[id];
        if (!tookLand && c && isLand(c.card)) {
          moveCardToZone(state, id, 'hand', { events });
          tookLand = true;
        } else {
          moveCardToZone(state, id, 'graveyard', { events });
        }
      }
    } else {
      const topId = lib[0];
      if (topId && state.cards[topId] && isCreature(state.cards[topId].card)) {
        moveCardToZone(state, topId, 'hand', { events });
      }
    }
    return true;
  }

  if (scriptId.startsWith('modal_default:')) {
    const mode = scriptId.slice('modal_default:'.length);
    if (mode === 'farewell') {
      for (const id of [...state.zones.battlefield]) {
        const c = state.cards[id];
        if (c && !isPhasedOut(c) && isCreature(c.card)) moveCardToZone(state, id, 'exile', { events });
      }
    } else if (mode === 'austere_command') {
      for (const id of [...state.zones.battlefield]) {
        const c = state.cards[id];
        if (c && !isPhasedOut(c) && (isArtifact(c.card) || isEnchantment(c.card))) {
          moveCardToZone(state, id, 'graveyard', { events });
        }
      }
    } else if (mode === 'merciless_eviction') {
      for (const id of [...state.zones.battlefield]) {
        const c = state.cards[id];
        if (c && !isPhasedOut(c) && isCreature(c.card)) moveCardToZone(state, id, 'exile', { events });
      }
    } else if (mode === 'boros_charm') {
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (c && !isPhasedOut(c) && c.controllerId === controllerId) {
          c.tempGrantedKeywords = Array.from(new Set([...(c.tempGrantedKeywords ?? []), 'Indestructible']));
          c.counters['__temp_kw_turn'] = state.turnNumber;
          c.counters['__temp_kw_seq'] = state.actionSequence;
        }
      }
    } else if (mode === 'abrade') {
      const t = findTargetPermanent(state, stackItem.targets, controllerId, (c) => isCreature(c.card) || isArtifact(c.card));
      if (t) {
        if (isArtifact(t.card)) moveCardToZone(state, t.instanceId, 'graveyard', { events });
        else t.damageMarked += 3;
      }
    } else if (mode === 'akromas_will') {
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)) {
          c.tempGrantedKeywords = Array.from(
            new Set([...(c.tempGrantedKeywords ?? []), 'Flying', 'Vigilance', 'Double strike', 'Lifelink', 'Indestructible'])
          );
          c.counters['__temp_kw_turn'] = state.turnNumber;
          c.counters['__temp_kw_seq'] = state.actionSequence;
        }
      }
    } else if (mode === 'rakdos_charm') {
      for (const p of state.players) {
        if (p.id !== controllerId && !p.eliminated) {
          for (const id of [...(state.zones.graveyards[p.id] ?? [])]) {
            moveCardToZone(state, id, 'exile', { events });
          }
        }
      }
    } else if (mode === 'prismari_command' || mode === 'izzet_charm') {
      cb.drawCards(state, controllerId, 2, events);
      const hand = state.zones.hands[controllerId] ?? [];
      for (let i = 0; i < Math.min(2, hand.length); i++) {
        const cid = state.zones.hands[controllerId]?.[state.zones.hands[controllerId].length - 1];
        if (cid) {
          moveCardToZone(state, cid, 'graveyard', { events });
          emitTrigger(cb, state, 'discard', { sourceInstanceId: cid, actorPlayerId: controllerId }, events);
        }
      }
      if (mode === 'prismari_command') {
        spawnTokens(state, controllerId, { count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' }, events, cb);
      }
    } else if (mode === 'untimely_malfunction' || mode === 'pyroblast') {
      const t = findTargetPermanent(state, stackItem.targets, controllerId, (c) => isArtifact(c.card) || c.card.colors.includes('U'));
      if (t) moveCardToZone(state, t.instanceId, 'graveyard', { events });
    } else if (mode === 'retreat_to_coralhelm') {
      const lib = state.zones.libraries[controllerId] ?? [];
      if (lib.length > 0 && !state.pendingChoice) {
        state.pendingChoice = {
          id: `choice_scry_${state.actionSequence}_${state.log.length}`,
          kind: 'scry',
          playerId: controllerId,
          prompt: 'Scry 1: Choose whether to put the top card on the bottom.',
          sourceInstanceId: stackItem.sourceInstanceId,
          cardName: stackItem.cardName,
          minSelections: 0,
          maxSelections: 1,
          options: [{ id: lib[0], label: state.cards[lib[0]]?.card.name ?? 'Card', instanceId: lib[0] }],
          candidateInstanceIds: [lib[0]],
        };
      }
    } else if (mode === 'vindictive_lich') {
      const opp = findTargetPlayer(state, stackItem.targets, controllerId, true);
      if (opp && opp.id !== controllerId) {
        const rep = applyLifeChangeReplacements(state, opp.id, -5);
        if (!rep.blocked) {
          opp.life += rep.finalDelta;
          recordTurnLifeChange(state, opp.id, rep.finalDelta);
          emitLoseLifeIfNegative(cb, state, opp.id, rep.finalDelta, events);
        }
      }
    }
    return true;
  }

  if (scriptId.startsWith('commander_effect:')) {
    const slug = scriptId.slice('commander_effect:'.length);
    if (slug === 'lathril_elves') {
      const dmg =
        stackItem.xValue !== undefined && stackItem.xValue > 0
          ? stackItem.xValue
          : Math.max(1, getEffectivePowerToughness(state, stackItem.sourceInstanceId)?.power ?? 2);
      spawnTokens(state, controllerId, { count: dmg, name: 'Elf Warrior', power: 1, toughness: 1, colors: ['G'], typeLine: 'Token Creature — Elf Warrior' }, events, cb);
    } else if (slug === 'lathril_drain_10') {
      // Must tap TEN OTHER untapped Elves you control (in addition to {T} on Lathril)!
      const lathrilLayerMap = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
      const untappedElves = state.zones.battlefield
        .map((id) => state.cards[id])
        .filter((c): c is CardInstance => {
          if (!c || isPhasedOut(c) || c.controllerId !== controllerId || c.tapped) return false;
          if (c.instanceId === stackItem.sourceInstanceId) return false;
          return hasBattlefieldCreatureSubtype(state, c, 'elf', lathrilLayerMap);
        });
      if (untappedElves.length < 10) {
        events.push(`Lathril, Blade of the Elves requires 10 other untapped Elves (only ${untappedElves.length} available).`);
        return true;
      }
      for (const elf of untappedElves.slice(0, 10)) {
        elf.tapped = true;
      }
      for (const opp of state.players) {
        if (opp.id !== controllerId && !opp.eliminated) {
          const rep = applyLifeChangeReplacements(state, opp.id, -10);
          if (!rep.blocked) {
            opp.life += rep.finalDelta;
            recordTurnLifeChange(state, opp.id, rep.finalDelta);
            emitLoseLifeIfNegative(cb, state, opp.id, rep.finalDelta, events);
          }
        }
      }
      const gain = applyLifeChangeReplacements(state, controllerId, 10);
      if (!gain.blocked && gain.finalDelta > 0) {
        controller.life += gain.finalDelta;
        recordTurnLifeChange(state, controllerId, gain.finalDelta);
        cb.fireTrigger(state, 'gain_life', { actorPlayerId: controllerId, xValue: gain.finalDelta }, events);
      }
    } else if (slug === 'bolas_citadel_drain') {
      // {T}, Sacrifice ten nonland permanents: Each opponent loses 10 life.
      // CR 602.2b: If ACTIVATE_ABILITY already paid the 10-nonland sacrifice cost upfront, skip double-sacrificing!
      const safeId = stackItem.id.replace(/[^a-zA-Z0-9_]/g, '_');
      const paidAnchor =
        state.cards[stackItem.sourceInstanceId] ??
        state.zones.battlefield.map((id) => state.cards[id]).find((c) => c && c.controllerId === controllerId) ??
        Object.values(state.cards).find((c) => c.ownerId === controllerId);
      const alreadyPaidUpfront = Boolean(
        paidAnchor && getInternalTagValue(paidAnchor, `bolas_citadel_paid_${safeId}`) === '1'
      ) || Boolean(
        Object.values(state.cards).some(
          (c) => c.ownerId === controllerId && getInternalTagValue(c, `bolas_citadel_paid_${safeId}`) === '1'
        )
      );
      if (!alreadyPaidUpfront) {
        const nonlands = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && !isLand(c.card)));
        if (nonlands.length < 10) {
          events.push(`Bolas's Citadel requires sacrificing 10 nonland permanents (only ${nonlands.length} available).`);
          return true;
        }
        const ordered = [
          ...nonlands.filter((c) => c.instanceId !== stackItem.sourceInstanceId && c.isToken),
          ...nonlands.filter((c) => c.instanceId !== stackItem.sourceInstanceId && !c.isToken),
          ...nonlands.filter((c) => c.instanceId === stackItem.sourceInstanceId),
        ].slice(0, 10);
        for (const perm of ordered) {
          moveCardToZone(state, perm.instanceId, 'graveyard', {
            events,
            onDied: (deadId, deadCtrl, prevFace) =>
              cb.fireTrigger(
                state,
                'dies',
                { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
                events
              ),
          });
          emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: perm.instanceId, actorPlayerId: controllerId }, events);
        }
      }
      for (const opp of state.players) {
        if (opp.id !== controllerId && !opp.eliminated) {
          const rep = applyLifeChangeReplacements(state, opp.id, -10);
          if (!rep.blocked) {
            opp.life += rep.finalDelta;
            recordTurnLifeChange(state, opp.id, rep.finalDelta);
            emitLoseLifeIfNegative(cb, state, opp.id, rep.finalDelta, events);
          }
        }
      }
    } else if (slug === 'yuriko_flip') {
      const lib = state.zones.libraries[controllerId] ?? [];
      const topId = lib[0];
      if (topId) {
        const mv = state.cards[topId]?.card.cmc ?? 0;
        moveCardToZone(state, topId, 'hand', { revealTo: ['all'], events });
        for (const opp of state.players) {
          if (opp.id !== controllerId && !opp.eliminated && mv > 0) {
            const rep = applyLifeChangeReplacements(state, opp.id, -mv);
            if (!rep.blocked) {
              opp.life += rep.finalDelta;
              recordTurnLifeChange(state, opp.id, rep.finalDelta);
              emitLoseLifeIfNegative(cb, state, opp.id, rep.finalDelta, events);
            }
          }
        }
      }
    } else if (slug === 'edgar_counters') {
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (c && !isPhasedOut(c) && c.controllerId === controllerId && c.card.typeLine.toLowerCase().includes('vampire')) {
          const rep = applyCounterReplacements(state, id, '+1/+1', 1, 'effect');
          c.counters['+1/+1'] = (c.counters['+1/+1'] ?? 0) + rep.finalAmount;
        }
      }
    } else if (slug === 'adeline_tokens') {
      const opps = state.players.filter((p) => p.id !== controllerId && !p.eliminated).length;
      if (opps > 0) {
        spawnTokens(state, controllerId, { count: opps, name: 'Human', power: 1, toughness: 1, colors: ['W'], typeLine: 'Token Creature — Human', tapped: true }, events, cb);
      }
    } else if (slug === 'korvold_sac') {
      const other = state.zones.battlefield
        .map((id) => state.cards[id])
        .find((c) => c && !isPhasedOut(c) && c.controllerId === controllerId && c.instanceId !== stackItem.sourceInstanceId);
      if (other) {
        moveCardToZone(state, other.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl, prevFace) =>
            cb.fireTrigger(
              state,
              'dies',
              { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
              events
            ),
        });
        // korvold_sac_payoff listens to 'sacrifice' and cleanly adds the single +1/+1 counter and draws 1 card!
        emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: other.instanceId, actorPlayerId: controllerId }, events);
      }
    } else if (slug === 'ur_dragon_attack') {
      // Count attacking Dragons you control (min 1 if invoked directly outside combat)
      const urLayerMap = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
      const attackingDragons = state.combat.attackers.filter((atk) => {
        const c = state.cards[atk.attackerId];
        if (!c || c.controllerId !== controllerId) return false;
        return hasBattlefieldCreatureSubtype(state, c, 'dragon', urLayerMap);
      }).length;
      const drawCount = attackingDragons > 0 ? attackingDragons : 1;
      cb.drawCards(state, controllerId, drawCount, events);
      // You may put a permanent card from your hand onto the battlefield (pick highest-MV permanent)
      const hand = state.zones.hands[controllerId] ?? [];
      const bestPermId = [...hand]
        .filter((id) => state.cards[id] && isPermanentCard(state.cards[id].card))
        .sort((a, b) => (state.cards[b]?.card.cmc ?? 0) - (state.cards[a]?.card.cmc ?? 0))[0];
      if (bestPermId) {
        moveCardToZone(state, bestPermId, 'battlefield', {
          toOwnerId: controllerId,
          events,
          onEnteredBattlefield: (enteredId) => {
            cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
            if (state.cards[enteredId] && isLand(state.cards[enteredId].card)) {
              cb.fireTrigger(state, 'landfall', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
            }
          },
        });
      }
    } else if (slug === 'kinnan_flip') {
      const lib = state.zones.libraries[controllerId] ?? [];
      const top5 = lib.slice(0, 5);
      const creatureId = top5.find((id) => {
        const c = state.cards[id];
        return c && isCreature(c.card) && !c.card.typeLine.toLowerCase().includes('human');
      });
      if (creatureId) {
        moveCardToZone(state, creatureId, 'battlefield', {
          toOwnerId: controllerId,
          events,
          onEnteredBattlefield: (enteredId) => cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId }, events),
        });
      }
    } else if (slug === 'winota_attack') {
      const lib = state.zones.libraries[controllerId] ?? [];
      const top6 = lib.slice(0, 6);
      const humanId = top6.find((id) => {
        const c = state.cards[id];
        return c && isCreature(c.card) && c.card.typeLine.toLowerCase().includes('human');
      });
      if (humanId) {
        moveCardToZone(state, humanId, 'battlefield', {
          toOwnerId: controllerId,
          tapped: true,
          events,
          onEnteredBattlefield: (enteredId) => cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId }, events),
        });
      }
    } else if (slug === 'etali_attack' || slug === 'ragavan_combat') {
      if (slug === 'ragavan_combat') {
        spawnTokens(state, controllerId, { count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' }, events, cb);
      }
      for (const p of state.players) {
        if (p.eliminated) continue;
        if (slug === 'ragavan_combat' && p.id === controllerId) continue;
        const topId = state.zones.libraries[p.id]?.[0];
        if (topId) {
          moveCardToZone(state, topId, 'exile', { events });
          if (slug === 'ragavan_combat') break;
        }
      }
    } else if (slug === 'odric_share' || slug === 'akroma_buff' || slug === 'angelic_skirmisher') {
      // CR / Odric, Lunarch Marshal exact 13 shareable combat keywords (NEVER shares Defender, Decayed, Ward, Prowess, etc.!)
      const ODRIC_SHAREABLE_KEYWORDS = new Set<string>([
        'first strike',
        'flying',
        'deathtouch',
        'double strike',
        'haste',
        'hexproof',
        'indestructible',
        'lifelink',
        'menace',
        'reach',
        'skulk',
        'trample',
        'vigilance',
      ]);
      const shared = new Set<string>();
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)) {
          for (const kw of getEffectiveKeywords(state, id)) {
            if (slug !== 'odric_share' || ODRIC_SHAREABLE_KEYWORDS.has(kw.trim().toLowerCase())) {
              shared.add(kw);
            }
          }
        }
      }
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (!c || isPhasedOut(c) || c.controllerId !== controllerId || !isCreature(c.card)) continue;
        if (slug === 'odric_share') {
          c.tempGrantedKeywords = Array.from(new Set([...(c.tempGrantedKeywords ?? []), ...shared]));
        } else if (slug === 'akroma_buff') {
          const cnt = getEffectiveKeywords(state, id).length;
          c.tempPowerMod += cnt;
          c.tempToughnessMod += cnt;
        } else {
          c.tempGrantedKeywords = Array.from(new Set([...(c.tempGrantedKeywords ?? []), 'Lifelink']));
        }
      }
    } else if (slug === 'terastodon_etb') {
      const target = findTargetPermanent(state, stackItem.targets, controllerId, (c) => !isCreature(c.card));
      if (target) {
        const victimCtrl = target.controllerId;
        moveCardToZone(state, target.instanceId, 'graveyard', { events });
        spawnTokens(state, victimCtrl, { count: 1, name: 'Elephant', power: 3, toughness: 3, colors: ['G'], typeLine: 'Token Creature — Elephant' }, events, cb);
      }
    } else if (slug === 'accursed_marauder') {
      for (const p of state.players) {
        if (p.eliminated) continue;
        const victim = state.zones.battlefield
          .map((id) => state.cards[id])
          .find((c) => c && !isPhasedOut(c) && c.controllerId === p.id && isCreature(c.card) && !c.isToken);
        if (victim) {
          moveCardToZone(state, victim.instanceId, 'graveyard', {
            events,
            onDied: (deadId, deadCtrl, prevFace) =>
              cb.fireTrigger(
                state,
                'dies',
                { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
                events
              ),
          });
          emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: victim.instanceId, actorPlayerId: p.id }, events);
        }
      }
    } else if (slug === 'thassas_oracle') {
      const dev = computeDevotion(state, controllerId, 'U');
      const lib = state.zones.libraries[controllerId] ?? [];
      const lookCount = Math.min(dev, lib.length);
      if (lookCount >= 2) {
        const looked = lib.splice(0, lookCount);
        const ownLands = state.zones.battlefield.filter((id) => {
          const c = state.cards[id];
          return Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && isLand(c.card));
        }).length;
        // Choose best card to keep on top (land if < 4 lands, else lowest-CMC impactful nonland)
        let bestIdx = 0;
        let bestScore = -1;
        for (let i = 0; i < looked.length; i++) {
          const c = state.cards[looked[i]];
          if (!c) continue;
          const isLnd = isLand(c.card);
          const score = ownLands < 4 && isLnd ? 100 : isLnd ? 10 : 50 + Math.min(20, c.card.cmc * 3);
          if (score > bestScore) {
            bestScore = score;
            bestIdx = i;
          }
        }
        const [keepId] = looked.splice(bestIdx, 1);
        const { value: shuffledRest, nextSeed } = shuffleArray(looked, state.rngSeed);
        state.rngSeed = nextSeed;
        lib.unshift(keepId);
        lib.push(...shuffledRest);
        const keepName = state.cards[keepId]?.card.name ?? 'a card';
        const msg = `Thassa's Oracle looks at top ${lookCount} cards (devotion to blue: ${dev}), puts ${keepName} on top and ${shuffledRest.length} on bottom.`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: "Thassa's Oracle" });
      } else if (lookCount === 1) {
        const msg = `Thassa's Oracle looks at top 1 card (devotion to blue: ${dev}) and keeps it on top.`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: "Thassa's Oracle" });
      }
      if (dev >= lib.length && !playerCantWinGame(state, controllerId)) {
        state.winnerIds = [controllerId];
        state.status = 'finished';
        const winMsg = `${controller.name} wins the game via Thassa's Oracle (devotion ${dev} >= library ${lib.length})!`;
        events.push(winMsg);
        appendLog(state, 'system', winMsg, { actorPlayerId: controllerId, cardName: "Thassa's Oracle" });
      }
    } else if (slug === 'valakut_awakening') {
      const hand = [...(state.zones.hands[controllerId] ?? [])];
      for (const id of hand) {
        moveCardToZone(state, id, 'library', { position: 'bottom', skipCommanderReplacement: true, events });
      }
      cb.drawCards(state, controllerId, hand.length + 1, events);
    } else if (slug === 'shadowspear_strip') {
      // Non-destructive EOT strip: NEVER mutate `c.card` or `c.grantedKeywords`!
      // Tag `shadowspear_stripped_turn` so dynamic & effective keyword evaluators suppress Hexproof + Indestructible
      // for the remainder of this turn only (restoring them intact on turnNumber + 1).
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (c && !isPhasedOut(c) && c.controllerId !== controllerId) {
          if (c.tempGrantedKeywords) {
            c.tempGrantedKeywords = c.tempGrantedKeywords.filter(
              (k) => k.toLowerCase() !== 'hexproof' && k.toLowerCase() !== 'indestructible'
            );
          }
          setInternalTag(c, 'shadowspear_stripped_turn', String(state.turnNumber));
        }
      }
    } else if (slug === 'arcane_lighthouse_strip') {
      // Arcane Lighthouse: Until end of turn, creatures your opponents control lose hexproof and shroud
      // (NEVER strips Indestructible, NEVER touches noncreature permanents, NEVER mutates `c.card` or `c.grantedKeywords`!).
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (c && !isPhasedOut(c) && c.controllerId !== controllerId && isCreature(c.card)) {
          if (c.tempGrantedKeywords) {
            c.tempGrantedKeywords = c.tempGrantedKeywords.filter(
              (k) => k.toLowerCase() !== 'hexproof' && k.toLowerCase() !== 'shroud'
            );
          }
          setInternalTag(c, 'arcane_lighthouse_stripped_turn', String(state.turnNumber));
        }
      }
    } else if (slug === 'cabal_ritual') {
      const gySize = (state.zones.graveyards[controllerId] ?? []).length;
      controller.manaPool.B += gySize >= 7 ? 5 : 3;
    } else if (slug === 'fanatic_of_rhonas') {
      const has4 = state.zones.battlefield.some((id) => {
        const c = state.cards[id];
        return c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card) && (getEffectivePowerToughness(state, id)?.power ?? 0) >= 4;
      });
      controller.manaPool.G += has4 ? 4 : 1;
    } else if (slug === 'senseis_top_draw') {
      cb.drawCards(state, controllerId, 1, events);
      const self = state.cards[stackItem.sourceInstanceId];
      if (self && self.zone === 'battlefield') {
        moveCardToZone(state, self.instanceId, 'library', { position: 'top', skipCommanderReplacement: true, events });
      }
    } else if (slug === 'entish_restoration') {
      const land = state.zones.battlefield.map((id) => state.cards[id]).find((c) => c && !isPhasedOut(c) && c.controllerId === controllerId && isLand(c.card));
      if (land) {
        moveCardToZone(state, land.instanceId, 'graveyard', { events });
        emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: land.instanceId, actorPlayerId: controllerId }, events);
      }
      const has4 = state.zones.battlefield.some((id) => {
        const c = state.cards[id];
        return c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card) && (getEffectivePowerToughness(state, id)?.power ?? 0) >= 4;
      });
      const n = has4 ? 3 : 2;
      let moved = 0;
      for (const id of [...(state.zones.libraries[controllerId] ?? [])]) {
        if (moved >= n) break;
        if (state.cards[id] && isBasicLand(state.cards[id].card)) {
          moveCardToZone(state, id, 'battlefield', { toOwnerId: controllerId, tapped: true, events });
          moved++;
        }
      }
      shufflePlayerLibrary(state, controllerId);
    } else if (slug === 'necropotence_exile') {
      const topId = state.zones.libraries[controllerId]?.[0];
      if (topId) moveCardToZone(state, topId, 'exile', { events });
    } else if (slug === 'great_henge_trigger') {
      // Put a +1/+1 counter on the entering nontoken creature, AND draw a card!
      let enteredCreature: CardInstance | undefined;
      for (const ref of stackItem.targets) {
        if (ref.type === 'card') {
          const c = state.cards[ref.instanceId];
          if (c && c.zone === 'battlefield' && !isPhasedOut(c) && isCreature(c.card) && !c.isToken && c.controllerId === controllerId) {
            enteredCreature = c;
            break;
          }
        }
      }
      if (!enteredCreature) {
        // Fallback: most recently entered nontoken creature controlled by controllerId this turn
        const ownNontoken = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter(
            (c): c is CardInstance =>
              Boolean(
                c &&
                  !isPhasedOut(c) &&
                  c.controllerId === controllerId &&
                  isCreature(c.card) &&
                  !c.isToken &&
                  c.instanceId !== stackItem.sourceInstanceId
              )
          );
        const thisTurn = ownNontoken.filter((c) => c.enteredBattlefieldTurn === state.turnNumber);
        enteredCreature = (thisTurn.length > 0 ? thisTurn[thisTurn.length - 1] : ownNontoken[ownNontoken.length - 1]);
      }
      if (enteredCreature) {
        const rep = applyCounterReplacements(state, enteredCreature.instanceId, '+1/+1', 1, 'effect', {
          actingPlayerId: controllerId,
        });
        if (rep.finalAmount > 0) {
          enteredCreature.counters['+1/+1'] = (enteredCreature.counters['+1/+1'] ?? 0) + rep.finalAmount;
        }
      }
      cb.drawCards(state, controllerId, 1, events);
    } else if (slug === 'guardian_project_etb') {
      // Only draw if entering nontoken creature shares no name with any other own creature on BF or creature card in own GY
      let entered: CardInstance | undefined;
      for (const ref of stackItem.targets) {
        if (ref.type === 'card') {
          const c = state.cards[ref.instanceId];
          if (c && c.controllerId === controllerId && isCreature(c.card) && !c.isToken) {
            entered = c;
            break;
          }
        }
      }
      if (!entered) {
        const ownNontoken = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter(
            (c): c is CardInstance =>
              Boolean(
                c &&
                  !isPhasedOut(c) &&
                  c.controllerId === controllerId &&
                  isCreature(c.card) &&
                  !c.isToken &&
                  c.instanceId !== stackItem.sourceInstanceId
              )
          );
        entered = ownNontoken[ownNontoken.length - 1];
      }
      if (entered) {
        const targetName = entered.card.name.trim().toLowerCase();
        const dupOnBf = state.zones.battlefield.some((id) => {
          if (id === entered!.instanceId) return false;
          const c = state.cards[id];
          return Boolean(
            c &&
              !isPhasedOut(c) &&
              c.controllerId === controllerId &&
              isCreature(c.card) &&
              c.card.name.trim().toLowerCase() === targetName
          );
        });
        const dupInGy = (state.zones.graveyards[controllerId] ?? []).some((id) => {
          const c = state.cards[id];
          return Boolean(c && isCreature(c.card) && c.card.name.trim().toLowerCase() === targetName);
        });
        if (!dupOnBf && !dupInGy) {
          cb.drawCards(state, controllerId, 1, events);
        }
      }
    } else if (slug === 'smugglers_share') {
      // Draw a card for each opponent who drew >= 2 cards this turn; Treasure for each opponent who had >= 2 lands enter this turn
      let drawCount = 0;
      let treasureCount = 0;
      for (const opp of state.players) {
        if (opp.id === controllerId || opp.eliminated) continue;
        let logDraws = 0;
        for (const entry of state.log) {
          if (entry.turn !== state.turnNumber || entry.actorPlayerId !== opp.id) continue;
          const m = entry.message.match(/draws?\s+(\d+)\s+card/i);
          if (m) logDraws += parseInt(m[1], 10);
          else if (/draws?\s+a\s+card|drew\s+a\s+card/i.test(entry.message)) logDraws += 1;
        }
        // Check per-turn draw tag `draws_t${turnNumber}` on opponent's anchor card (commander or first owned card)
        let tagDraws = 0;
        const anchorId =
          opp.commanders[0] ?? Object.keys(state.cards).find((cid) => state.cards[cid]?.ownerId === opp.id);
        const anchorCard = anchorId ? state.cards[anchorId] : undefined;
        if (anchorCard) {
          const rawTag = getInternalTagValue(anchorCard, `draws_t${state.turnNumber}`);
          if (rawTag !== null) tagDraws = parseInt(rawTag, 10) || 0;
        }
        const oppDraws = Math.max(logDraws, tagDraws);
        const oppLandsThisTurn = state.zones.battlefield.filter((id) => {
          const c = state.cards[id];
          return Boolean(
            c &&
              !isPhasedOut(c) &&
              c.controllerId === opp.id &&
              isLand(c.card) &&
              c.enteredBattlefieldTurn === state.turnNumber
          );
        }).length;
        if (oppDraws >= 2) drawCount += 1;
        if (oppLandsThisTurn >= 2) treasureCount += 1;
      }
      if (drawCount > 0) cb.drawCards(state, controllerId, drawCount, events);
      if (treasureCount > 0) {
        spawnTokens(
          state,
          controllerId,
          { count: treasureCount, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' },
          events,
          cb
        );
      }
    } else if (slug === 'bident_force_attack') {
      let forced = 0;
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (c && !isPhasedOut(c) && c.controllerId !== controllerId && isCreature(c.card)) {
          setInternalTag(c, 'must_attack_eot', String(state.turnNumber));
          forced++;
        }
      }
      events.push(`Bident of Thassa forces ${forced} opposing creature(s) to attack this turn if able.`);
    } else if (slug === 'baral_loot') {
      cb.drawCards(state, controllerId, 1, events);
      const hand = state.zones.hands[controllerId] ?? [];
      if (hand.length > 0) {
        const discId = hand[hand.length - 1];
        moveCardToZone(state, discId, 'graveyard', { events });
        emitTrigger(cb, state, 'discard', { sourceInstanceId: discId, actorPlayerId: controllerId }, events);
      }
    } else if (slug === 'veil_of_summer') {
      cb.drawCards(state, controllerId, 1, events);
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (c && !isPhasedOut(c) && c.controllerId === controllerId) {
          c.tempGrantedKeywords = Array.from(new Set([...(c.tempGrantedKeywords ?? []), 'Hexproof']));
        }
      }
    } else {
      events.push(`${stackItem.cardName} resolves.`);
    }
    return true;
  }

  // Enduring Glimmer cycle: return to battlefield under owner's control as an enchantment (not a creature)
  // CR 400.7: Must still be in the graveyard when the dies trigger resolves (if exiled in response, does NOT return!).
  if (scriptId === 'enduring_return_enchantment') {
    const selfCard = state.cards[stackItem.sourceInstanceId];
    if (selfCard && selfCard.zone === 'graveyard') {
      moveCardToZone(state, selfCard.instanceId, 'battlefield', {
        toOwnerId: selfCard.ownerId,
        events,
        onEnteredBattlefield: (enteredId) => {
          const ent = state.cards[enteredId];
          if (ent) setInternalTag(ent, 'not_a_creature', '1');
          cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: selfCard.ownerId }, events);
        },
      });
      if (state.cards[selfCard.instanceId]?.zone === 'battlefield') {
        setInternalTag(state.cards[selfCard.instanceId], 'not_a_creature', '1');
      }
      const msg = `${selfCard.card.name} returns to the battlefield as an enchantment (not a creature).`;
      events.push(msg);
      appendLog(state, 'zone', msg, {
        actorPlayerId: selfCard.ownerId,
        cardName: selfCard.card.name,
        instanceId: selfCard.instanceId,
      });
    }
    return true;
  }

  // Decode Transmissions: Void replacement (nonland left battlefield this turn -> opponents lose 2, else you lose 2)
  if (scriptId === 'decode_transmissions_void') {
    cb.drawCards(state, controllerId, 2, events);
    if (hasNonlandLeftThisTurn(state)) {
      for (const opp of state.players) {
        if (opp.id === controllerId || opp.eliminated) continue;
        const lifeRep = applyLifeChangeReplacements(state, opp.id, -2);
        if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
          opp.life += lifeRep.finalDelta;
          recordTurnLifeChange(state, opp.id, lifeRep.finalDelta);
          emitLoseLifeIfNegative(cb, state, opp.id, lifeRep.finalDelta, events);
        }
      }
      const msg = `${controller.name} resolves Decode Transmissions (Void active): draws 2 and each opponent loses 2 life.`;
      events.push(msg);
      appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
    } else {
      const lifeRep = applyLifeChangeReplacements(state, controllerId, -2);
      if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
        controller.life += lifeRep.finalDelta;
        recordTurnLifeChange(state, controllerId, lifeRep.finalDelta);
        emitLoseLifeIfNegative(cb, state, controllerId, lifeRep.finalDelta, events);
      }
      const msg = `${controller.name} resolves Decode Transmissions: draws 2 and loses 2 life.`;
      events.push(msg);
      appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
    }
    return true;
  }

  // Thunder of Unity (Chapters II, III): Whenever a creature you control enters this turn, each opponent loses 1 life and you gain 1 life
  if (scriptId === 'thunder_of_unity_ch23') {
    const anchor = getStablePlayerTagAnchor(state, controllerId) ?? state.cards[stackItem.sourceInstanceId];
    if (anchor) {
      const key = `thunder_unity_t${state.turnNumber}`;
      const prev = parseInt(getInternalTagValue(anchor, key) ?? '0', 10) || 0;
      setInternalTag(anchor, key, String(prev + 1));
    }
    const msg = `${stackItem.cardName}: whenever a creature ${controller.name} controls enters this turn, each opponent loses 1 life and ${controller.name} gains 1 life.`;
    events.push(msg);
    appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
    return true;
  }

  return false;
}
