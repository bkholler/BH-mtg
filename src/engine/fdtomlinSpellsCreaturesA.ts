import type {
  CardData,
  CardInstance,
  CompiledCardEffect,
  CompiledEffectAction,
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
  getActiveFaceTypeLine,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  hasActiveLayerEffects,
  hasKeyword,
  isActiveCreature,
  isActiveLand,
  isActivePlaneswalker,
  isArtifact,
  isAura,
  isCreature,
  isEnchantment,
  isEquipment,
  isInstant,
  isLand,
  isLegendary,
  isPermanentCard,
  isPlaneswalker,
  isSorcery,
  parseStatNumber,
} from './cardUtils';
import { compileCard } from './compiler';
import { evaluateContinuousEffects } from './layers';
import {
  addPlayerRestrictedMana,
  computeAutoTapPlan,
  parseManaCost,
  payManaFromPoolForContext,
} from './mana';
import { damagePlaneswalker, initPlaneswalkerCounters } from './planeswalkers';
import {
  applyCounterReplacements,
  applyDamageReplacements,
  applyLifeChangeReplacements,
  applyTokenReplacements,
  evaluateEnteredTapped,
  hasBattlefieldCreatureSubtype,
  isPhasedOut,
} from './replacements';
import { nextInt, shuffleArray } from './rng';
import type { ExtendedRuntimeCallbacks } from './runtimeHandlers';
import {
  appendLog,
  canTargetPermanent,
  canTargetPlayer,
  getInstantSorceriesCastThisTurn,
  getInternalTagValue,
  getStablePlayerTagAnchor,
  hasInternalTag,
  isLegalAuraHost,
  moveCardToZone,
  recordCreatureDamagedBySource,
  recordTokensCreatedThisTurn,
  recordTurnLifeChange,
  removeInternalTag,
  removePermanentFromCombat,
  setInternalTag,
  shufflePlayerLibrary,
} from './sba';

/** Canonical set of every `f2:*` scripted handler implemented by Wave F2 (validated by `isRecognizedInnerScriptId`). */
export const HANDLED_F2_SCRIPT_IDS: ReadonlySet<string> = new Set<string>([
  'f2:aphotic_wisps',
  'f2:niveous_wisps',
  'f2:blessed_breath',
  'f2:consuming_tide',
  'f2:dusk_dawn',
  'f2:emerias_call',
  'f2:end_blaze_epiphany',
  'f2:faebloom_trick',
  'f2:final_showdown',
  'f2:fury_storm_cast',
  'f2:fury_storm_resolve',
  'f2:judge_unworthy',
  'f2:karametras_blessing',
  'f2:lofty_denial',
  'f2:muddle_counter',
  'f2:peppersmoke',
  'f2:phyrexian_purge',
  'f2:rejoin_the_fight',
  'f2:render_silent',
  'f2:return_upon_the_tide',
  'f2:riot_control',
  'f2:snort',
  'f2:surge_to_victory',
  'f2:take_the_bait',
  'f2:tifas_limit_break',
  'f2:yip_yip',
  'f2:aquatic_alchemist_trig',
  'f2:bubble_up',
  'f2:petty_theft',
  'f2:groves_bounty',
  'f2:illithid_harvester_etb',
  'f2:plant_tadpoles',
  'f2:karvanista_attacks',
  'f2:lupari_shield',
  'f2:hare_raising',
  'f2:questing_druid_trig',
  'f2:seek_the_beast',
  'f2:cast_off',
  'f2:seasonal_ritual',
  'f2:scalding_viper_trig',
  'f2:steam_clean',
  'f2:akoum_battlesinger_etb',
  'f2:angel_of_serenity_etb',
  'f2:angel_of_serenity_ltb',
  'f2:appa_airbend_etb',
  'f2:archmage_of_echoes_cast',
  'f2:ashling_extinguisher',
  'f2:azure_beastbinder_attacks',
  'f2:bazaar_trader',
  'f2:body_of_knowledge_dmg',
  'f2:bogardan_hellkite_etb',
  'f2:brigid_shoot',
  'f2:brutal_hordechief_attacks',
  'f2:brutal_hordechief_force_block',
  'f2:cactuar_end_step',
  'f2:chandras_incinerator_resolve',
  'f2:codsworth_mana',
  'f2:codsworth_attach',
  'f2:curious_colossus_etb',
  'f2:deep_gnome_terramancer',
  'f2:deputy_of_detention_etb',
  'f2:don_andres_cast',
  'f2:dreamshackle_geist_combat',
  'f2:dwynens_elite_etb',
  'f2:elvish_mariner_scry',
  'f2:emberwilde_captain_dmg',
  'f2:faerie_impostor_etb',
  'f2:fallen_shinobi_dmg',
  'f2:fomo_etb',
  'f2:fomo_delirium_attack',
  'f2:feasting_troll_king_etb',
  'f2:flumph_dmg',
  'f2:freestrider_lookout_crime',
  'f2:fury_etb',
  'f2:genesis_hydra_cast',
  'f2:gilded_drake_etb',
  'f2:hammers_of_moradin_tap',
  'f2:hardbristle_bandit_crime',
  'f2:harvestrite_host_etb',
  'f2:havoc_eater_etb',
  'f2:hazardroot_herbalist_attacks',
  'f2:heliod_gain_life',
  'f2:heliod_lifelink',
  'f2:hero_of_iroas_heroic',
  'f2:hero_of_leina_tower_heroic',
  'f2:hungering_hydra_dmg',
  'f2:interceptor_gy_return',
  'f2:jackdaw_savior_dies',
  'f2:jacked_rabbit_ravenous_draw',
  'f2:jacked_rabbit_attacks',
  'f2:kalemnes_captain_monstrosity',
  'f2:kalemnes_captain_exile_all',
  'f2:kefka_end_step',
  'f2:kinscaer_sentry_attacks',
  'f2:laelia_attacks',
  'f2:liesa_return_end_step',
  'f2:locke_mug',
]);

interface F2RuntimeHooks {
  getTriggerCopies?: (
    state: GameState,
    perm: CardInstance,
    condition: TriggerCondition,
    sourceInstanceId?: string,
    actorPlayerId?: string,
    lm?: Record<string, import('./layers').ComputedCardCharacteristics> | null
  ) => number;
  isSpellUncounterable?: (state: GameState, item: StackItem) => boolean;
  checkFreeCastLegality?: (
    state: GameState,
    controllerId: string,
    cardInst: CardInstance
  ) => { allowed: boolean; targets: TargetRef[] };
  recordSpellCast?: (state: GameState, controllerId: string, card: CardData) => void;
  fireSpellCastTriggers?: (state: GameState, controllerId: string, spellCard: CardInstance, events: string[]) => void;
}

const f2RuntimeHooks: F2RuntimeHooks = {};

/** Register canonical runtime hooks from `effects.ts` and `reducer.ts` without introducing circular imports. */
export function registerF2RuntimeHooks(hooks: Partial<F2RuntimeHooks>): void {
  Object.assign(f2RuntimeHooks, hooks);
}

/** True if a stack spell is currently being cast as its Adventure Instant/Sorcery face (CR 715.3a). */
export function isStackSpellAdventure(state: GameState, item: StackItem): boolean {
  if (item.kind !== 'spell') return false;
  const srcCard = item.sourceInstanceId ? state.cards[item.sourceInstanceId] : undefined;
  if (
    srcCard &&
    (getInternalTagValue(srcCard, 'casting_adventure') === '1' ||
      (srcCard.activeFaceIndex === 1 && isAdventureCard(srcCard.card)))
  ) {
    return true;
  }
  if (item.card && isAdventureCard(item.card)) {
    const advFace = getAdventureFace(item.card);
    if (advFace && item.cardName.trim().toLowerCase() === advFace.name.trim().toLowerCase()) {
      return true;
    }
  }
  return false;
}

/** True if a stack spell is a Creature spell (CR 715.3a: Adventure spells on stack are Instant/Sorcery, NOT creatures). */
export function isStackSpellCreature(state: GameState, item: StackItem): boolean {
  if (item.kind !== 'spell' || !item.card) return false;
  if (isStackSpellAdventure(state, item)) return false;
  return isCreature(item.card);
}

/** True if a stack spell is an Instant spell (including Instant Adventures). */
export function isStackSpellInstant(state: GameState, item: StackItem): boolean {
  if (item.kind !== 'spell' || !item.card) return false;
  if (isStackSpellAdventure(state, item)) {
    return Boolean(getAdventureFace(item.card)?.isInstant);
  }
  return isInstant(item.card);
}

/** True if a stack spell is a Sorcery spell (including Sorcery Adventures). */
export function isStackSpellSorcery(state: GameState, item: StackItem): boolean {
  if (item.kind !== 'spell' || !item.card) return false;
  if (isStackSpellAdventure(state, item)) {
    const adv = getAdventureFace(item.card);
    return Boolean(adv && !adv.isInstant);
  }
  return isSorcery(item.card);
}

/** True if a stack spell is an Instant or Sorcery spell (including Adventures). */
export function isStackSpellInstantOrSorcery(state: GameState, item: StackItem): boolean {
  return isStackSpellInstant(state, item) || isStackSpellSorcery(state, item);
}

/**
 * Wave F2 `fdtomlin` 100% Automation Registry + Dedicated Pure TS Handlers (108 Cards):
 * - 38 Instants, Sorceries, Adventures (11), MDFCs (Emeria's Call), and Split/Aftermath (Dusk // Dawn)
 * - 70 Creatures A–L (including MDFC Glasspool Mimic // Glasspool Shore)
 *
 * Pure deterministic TypeScript: zero React, JSX, DOM, CSS, `fetch`, Firebase, `Math.random`, or `Date.now`.
 */

type EffectFactory = () => CompiledCardEffect[];

const sh = (scriptId: string): CompiledEffectAction => ({ type: 'scripted_handler', scriptId });

function spellEff(id: string, actions: CompiledEffectAction[], description: string): CompiledCardEffect {
  return { id, timing: 'spell_resolution', actions, description, tier: 'scripted' };
}

function trigEff(
  id: string,
  trigger: TriggerCondition | undefined,
  actions: CompiledEffectAction[],
  description: string
): CompiledCardEffect {
  return { id, timing: 'triggered', trigger, actions, description, tier: 'scripted' };
}

function actEff(
  id: string,
  activationCost: CompiledCardEffect['activationCost'],
  actions: CompiledEffectAction[],
  description: string
): CompiledCardEffect {
  return { id, timing: 'activated', activationCost, actions, description, tier: 'scripted' };
}

function manaEff(
  id: string,
  actions: CompiledEffectAction[],
  description: string,
  activationCost: CompiledCardEffect['activationCost'] = { tap: true }
): CompiledCardEffect {
  return { id, timing: 'mana_ability', activationCost, actions, description, tier: 'scripted' };
}

function staticEff(id: string, actions: CompiledEffectAction[], description: string): CompiledCardEffect {
  return { id, timing: 'static', actions, description, tier: 'scripted' };
}

// ============================================================================
// 108 Scripted Card Definitions (Canonical Lowercase Names)
// ============================================================================

export const FDTOMLIN_SPELLS_CREATURES_A: Record<string, EffectFactory> = {
  // ---- 38 Spells / Adventures / MDFCs / Split ----

  'aphotic wisps': () => [
    spellEff(
      'f2_aphotic_wisps',
      [sh('f2:aphotic_wisps')],
      'Target creature becomes black and gains fear until end of turn. Draw a card.'
    ),
  ],

  'aquatic alchemist // bubble up': () => [
    trigEff(
      'f2_aquatic_alchemist_cast',
      'cast_spell',
      [sh('f2:aquatic_alchemist_trig')],
      'Whenever you cast your first instant or sorcery spell each turn, this creature gets +2/+0 until end of turn.'
    ),
    spellEff(
      'f2_bubble_up_adv',
      [sh('f2:bubble_up')],
      'Adventure (Bubble Up) — Put target instant or sorcery card from your graveyard on top of your library.'
    ),
  ],

  'blessed breath': () => [
    spellEff(
      'f2_blessed_breath',
      [sh('f2:blessed_breath')],
      'Target creature you control gains protection from the color of your choice until end of turn.'
    ),
    staticEff(
      'f2_blessed_breath_splice',
      [sh('v4:static:ability:splice_onto_arcane')],
      'Splice onto Arcane {W}'
    ),
  ],

  'brazen borrower // petty theft': () => [
    staticEff(
      'f2_brazen_borrower_block',
      [sh('v4:static:ability:brazen_borrower_blocks_fliers')],
      'Flash. Flying. This creature can block only creatures with flying.'
    ),
    spellEff(
      'f2_petty_theft_adv',
      [sh('f2:petty_theft')],
      "Adventure (Petty Theft) — Return target nonland permanent an opponent controls to its owner's hand."
    ),
  ],

  'consuming tide': () => [
    spellEff(
      'f2_consuming_tide',
      [sh('f2:consuming_tide')],
      "Each player chooses a nonland permanent they control. Return all nonland permanents not chosen this way to their owners' hands. Then you draw a card for each opponent who has more cards in their hand than you."
    ),
  ],

  'dusk // dawn': () => [
    spellEff(
      'f2_dusk_dawn',
      [sh('f2:dusk_dawn')],
      'Dusk: Destroy all creatures with power 3 or greater. // Dawn (Aftermath): Return all creature cards with power 2 or less from your graveyard to your hand.'
    ),
    staticEff(
      'f2_dawn_aftermath',
      [sh('v4:static:ability:aftermath')],
      'Aftermath (Cast Dawn only from your graveyard. Then exile it.)'
    ),
  ],

  "elusive otter // grove's bounty": () => [
    trigEff(
      'f2_elusive_otter_prowess',
      'cast_spell',
      [{ type: 'pump_until_eot', power: 1, toughness: 1, target: 'self' }],
      'Prowess (Whenever you cast a noncreature spell, this creature gets +1/+1 until end of turn.)'
    ),
    staticEff(
      'f2_elusive_otter_evasion',
      [sh('v4:static:ability:elusive_otter_evasion')],
      "Creatures with power less than this creature's power can't block it."
    ),
    spellEff(
      'f2_groves_bounty_adv',
      [sh('f2:groves_bounty')],
      "Adventure (Grove's Bounty) — Distribute X +1/+1 counters among any number of target creatures you control."
    ),
  ],

  "emeria's call // emeria, shattered skyclave": () => [
    spellEff(
      'f2_emerias_call',
      [sh('f2:emerias_call')],
      'Create two 4/4 white Angel Warrior creature tokens with flying. Non-Angel creatures you control gain indestructible until your next turn.'
    ),
    staticEff(
      'f2_emeria_shattered_skyclave_etb',
      [sh('static_engine:shockland_etb')],
      "As Emeria, Shattered Skyclave enters, you may pay 3 life. If you don't, it enters tapped."
    ),
    manaEff(
      'f2_emeria_shattered_skyclave_mana',
      [{ type: 'add_mana', colors: ['W'], amount: 1 }],
      '{T}: Add {W}.'
    ),
  ],

  'end-blaze epiphany': () => [
    spellEff(
      'f2_end_blaze_epiphany',
      [sh('f2:end_blaze_epiphany')],
      'End-Blaze Epiphany deals X damage to target creature. When that creature dies this turn, exile a number of cards from the top of your library equal to its power, then choose a card exiled this way. Until the end of your next turn, you may play that card.'
    ),
  ],

  'faebloom trick': () => [
    spellEff(
      'f2_faebloom_trick',
      [sh('f2:faebloom_trick')],
      'Create two 1/1 blue Faerie creature tokens with flying. When you do, tap target creature an opponent controls.'
    ),
  ],

  'final showdown': () => [
    spellEff(
      'f2_final_showdown',
      [sh('f2:final_showdown')],
      'Spree — + {1}: All creatures lose all abilities until end of turn. + {1}: Choose a creature you control; it gains indestructible until end of turn. + {3}{W}{W}: Destroy all creatures.'
    ),
    staticEff(
      'f2_final_showdown_spree',
      [sh('v4:static:ability:spree')],
      'Spree (Choose one or more additional costs.)'
    ),
  ],

  foil: () => [
    staticEff(
      'f2_foil_alt_cost',
      [sh('v4:static:ability:foil_alt_cost')],
      "You may discard an Island card and another card rather than pay this spell's mana cost."
    ),
    spellEff(
      'f2_foil_counter',
      [{ type: 'counter_spell', target: 'target_spell' }],
      'Counter target spell.'
    ),
  ],

  'fury storm': () => [
    trigEff(
      'f2_fury_storm_cast',
      'cast_spell',
      [sh('f2:fury_storm_cast')],
      "When you cast this spell, copy it for each time you've cast your commander from the command zone this game. You may choose new targets for the copies."
    ),
    spellEff(
      'f2_fury_storm_resolve',
      [sh('f2:fury_storm_resolve')],
      'Copy target instant or sorcery spell. You may choose new targets for the copy.'
    ),
  ],

  'high tide': () => [
    spellEff(
      'f2_high_tide',
      [sh('v4:high_tide')],
      'Until end of turn, whenever a player taps an Island for mana, that player adds an additional {U}.'
    ),
  ],

  'illithid harvester // plant tadpoles': () => [
    trigEff(
      'f2_illithid_harvester_etb',
      'etb',
      [sh('f2:illithid_harvester_etb')],
      "Ceremorphosis — When this creature enters, turn any number of target tapped nontoken creatures face down. They're 2/2 Horror creatures."
    ),
    spellEff(
      'f2_plant_tadpoles_adv',
      [sh('f2:plant_tadpoles')],
      "Adventure (Plant Tadpoles) — Tap X target creatures. They don't untap during their controllers' next untap steps."
    ),
  ],

  'judge unworthy': () => [
    spellEff(
      'f2_judge_unworthy',
      [sh('f2:judge_unworthy')],
      "Choose target attacking or blocking creature. Scry 3, then reveal the top card of your library. Judge Unworthy deals damage equal to that card's mana value to that creature."
    ),
  ],

  "karametra's blessing": () => [
    spellEff(
      'f2_karametras_blessing',
      [sh('f2:karametras_blessing')],
      "Target creature gets +2/+2 until end of turn. If it's an enchanted creature or enchantment creature, it also gains hexproof and indestructible until end of turn."
    ),
  ],

  'karvanista, loyal lupari // lupari shield': () => [
    trigEff(
      'f2_karvanista_attacks',
      'attacks',
      [sh('f2:karvanista_attacks')],
      'Whenever Karvanista attacks, put a +1/+1 counter on each Human you control.'
    ),
    spellEff(
      'f2_lupari_shield_adv',
      [sh('f2:lupari_shield')],
      'Adventure (Lupari Shield) — Humans you control gain indestructible until your next turn.'
    ),
  ],

  'lofty denial': () => [
    spellEff(
      'f2_lofty_denial',
      [sh('f2:lofty_denial')],
      'Counter target spell unless its controller pays {1}. If you control a creature with flying, counter that spell unless its controller pays {4} instead.'
    ),
  ],

  "lovestruck beast // heart's desire": () => [
    staticEff(
      'f2_lovestruck_beast_attack',
      [sh('v4:static:ability:lovestruck_beast_attack_cond')],
      "This creature can't attack unless you control a 1/1 creature."
    ),
    spellEff(
      'f2_hearts_desire_adv',
      [
        {
          type: 'create_token',
          count: 1,
          name: 'Human',
          power: 1,
          toughness: 1,
          colors: ['W'],
          typeLine: 'Token Creature — Human',
        },
      ],
      "Adventure (Heart's Desire) — Create a 1/1 white Human creature token."
    ),
  ],

  'muddle the mixture': () => [
    spellEff(
      'f2_muddle_counter',
      [sh('f2:muddle_counter')],
      'Counter target instant or sorcery spell.'
    ),
    staticEff(
      'f2_muddle_transmute',
      [sh('v4:static:ability:transmute_1_u_u')],
      'Transmute {1}{U}{U}'
    ),
  ],

  'niveous wisps': () => [
    spellEff(
      'f2_niveous_wisps',
      [sh('f2:niveous_wisps')],
      'Target creature becomes white until end of turn. Tap that creature. Draw a card.'
    ),
  ],

  peppersmoke: () => [
    spellEff(
      'f2_peppersmoke',
      [sh('f2:peppersmoke')],
      'Target creature gets -1/-1 until end of turn. If you control a Faerie, draw a card.'
    ),
  ],

  'phyrexian purge': () => [
    staticEff(
      'f2_phyrexian_purge_cost',
      [sh('v4:static:ability:phyrexian_purge_life_cost')],
      'This spell costs 3 life more to cast for each target.'
    ),
    spellEff(
      'f2_phyrexian_purge',
      [sh('f2:phyrexian_purge')],
      'Destroy any number of target creatures.'
    ),
  ],

  'pollen-shield hare // hare raising': () => [
    staticEff(
      'f2_pollen_shield_hare_anthem',
      [sh('v4:static:anthem_pt:own_tokens:+1/+1')],
      'Creature tokens you control get +1/+1.'
    ),
    spellEff(
      'f2_hare_raising_adv',
      [sh('f2:hare_raising')],
      'Adventure (Hare Raising) — Target creature you control gains vigilance and gets +X/+X until end of turn, where X is the number of creatures you control.'
    ),
  ],

  'questing druid // seek the beast': () => [
    trigEff(
      'f2_questing_druid_cast',
      'cast_spell',
      [sh('f2:questing_druid_trig')],
      "Whenever you cast a spell that's white, blue, black, or red, put a +1/+1 counter on this creature."
    ),
    spellEff(
      'f2_seek_the_beast_adv',
      [sh('f2:seek_the_beast')],
      'Adventure (Seek the Beast) — Exile the top two cards of your library. Until your next end step, you may play those cards.'
    ),
  ],

  'realm-cloaked giant // cast off': () => [
    staticEff(
      'f2_realm_cloaked_giant_vig',
      [sh('v4:static:ability:adventure_creature')],
      'Vigilance'
    ),
    spellEff(
      'f2_cast_off_adv',
      [sh('f2:cast_off')],
      'Adventure (Cast Off) — Destroy all non-Giant creatures.'
    ),
  ],

  'rejoin the fight': () => [
    spellEff(
      'f2_rejoin_the_fight',
      [sh('f2:rejoin_the_fight')],
      "Mill three cards. Then starting with the next opponent in turn order, each opponent chooses a creature card in your graveyard that hasn't been chosen. Return each card chosen this way to the battlefield under your control."
    ),
  ],

  'render silent': () => [
    spellEff(
      'f2_render_silent',
      [sh('f2:render_silent')],
      "Counter target spell. Its controller can't cast spells this turn."
    ),
  ],

  'return upon the tide': () => [
    spellEff(
      'f2_return_upon_the_tide',
      [sh('f2:return_upon_the_tide')],
      "Return target creature card from your graveyard to the battlefield. If it's an Elf, create two 1/1 green Elf Warrior creature tokens."
    ),
    staticEff(
      'f2_return_upon_the_tide_foretell',
      [sh('v4:static:ability:foretell_3_b')],
      'Foretell {3}{B}'
    ),
  ],

  'riot control': () => [
    spellEff(
      'f2_riot_control',
      [sh('f2:riot_control')],
      'You gain 1 life for each creature your opponents control. Prevent all damage that would be dealt to you this turn.'
    ),
  ],

  'rosethorn acolyte // seasonal ritual': () => [
    manaEff(
      'f2_rosethorn_acolyte_mana',
      [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }],
      '{T}: Add one mana of any color.'
    ),
    spellEff(
      'f2_seasonal_ritual_adv',
      [sh('f2:seasonal_ritual')],
      'Adventure (Seasonal Ritual) — Add one mana of any color.'
    ),
  ],

  'scalding viper // steam clean': () => [
    trigEff(
      'f2_scalding_viper_cast',
      'cast_spell',
      [sh('f2:scalding_viper_trig')],
      'Whenever an opponent casts a spell with mana value 3 or less, this creature deals 1 damage to that player.'
    ),
    spellEff(
      'f2_steam_clean_adv',
      [sh('f2:steam_clean')],
      "Adventure (Steam Clean) — Return target nonland permanent to its owner's hand."
    ),
  ],

  snort: () => [
    spellEff(
      'f2_snort',
      [sh('f2:snort')],
      'Each player may discard their hand and draw five cards. Then Snort deals 5 damage to each opponent who discarded their hand this way.'
    ),
    staticEff('f2_snort_flashback', [sh('flashback:{5}{R}')], 'Flashback {5}{R}'),
  ],

  'surge to victory': () => [
    spellEff(
      'f2_surge_to_victory',
      [sh('f2:surge_to_victory')],
      "Exile target instant or sorcery card from your graveyard. Creatures you control get +X/+0 until end of turn, where X is that card's mana value. Whenever a creature you control deals combat damage to a player this turn, copy the exiled card. You may cast the copy without paying its mana cost."
    ),
  ],

  'take the bait': () => [
    staticEff(
      'f2_take_the_bait_timing',
      [sh('v4:static:ability:cast_only_opp_combat')],
      "Cast this spell only during combat on an opponent's turn."
    ),
    spellEff(
      'f2_take_the_bait',
      [sh('f2:take_the_bait')],
      'Prevent all combat damage that would be dealt to you and planeswalkers you control this turn. Untap all attacking creatures and goad them. After this phase, there is an additional combat phase.'
    ),
  ],

  "tifa's limit break": () => [
    staticEff(
      'f2_tifas_limit_break_tiered',
      [sh('v4:static:ability:tiered')],
      'Tiered (Choose one additional cost: {0}, {2}, or {6}{G}.)'
    ),
    spellEff(
      'f2_tifas_limit_break',
      [sh('f2:tifas_limit_break')],
      "Somersault ({0}): +2/+2 until EOT; Meteor Strikes ({2}): Double target creature's P/T until EOT; Final Heaven ({6}{G}): Triple target creature's P/T until EOT."
    ),
  ],

  'yip yip!': () => [
    spellEff(
      'f2_yip_yip',
      [sh('f2:yip_yip')],
      'Target creature you control gets +2/+2 until end of turn. If that creature is an Ally, it also gains flying until end of turn.'
    ),
  ],

  // ---- 70 Creatures A–L ----

  'agate instigator': () => [
    staticEff(
      'f2_agate_instigator_offspring',
      [sh('v4:static:ability:offspring_1_r')],
      'Offspring {1}{R}'
    ),
    trigEff(
      'f2_agate_instigator_etb',
      'etb',
      [{ type: 'deal_damage', amount: 1, target: 'each_opponent' }],
      'Whenever another creature you control enters, this creature deals 1 damage to each opponent.'
    ),
  ],

  'akoum battlesinger': () => [
    trigEff(
      'f2_akoum_battlesinger_etb',
      'etb',
      [sh('f2:akoum_battlesinger_etb')],
      'Whenever this creature or another Ally you control enters, you may have Ally creatures you control get +1/+0 until end of turn.'
    ),
  ],

  'angel of serenity': () => [
    trigEff(
      'f2_angel_of_serenity_etb',
      'etb',
      [sh('f2:angel_of_serenity_etb')],
      'When this creature enters, you may exile up to three other target creatures from the battlefield and/or creature cards from graveyards.'
    ),
    trigEff(
      'f2_angel_of_serenity_ltb',
      'leaves_battlefield',
      [sh('f2:angel_of_serenity_ltb')],
      "When this creature leaves the battlefield, return the exiled cards to their owners' hands."
    ),
  ],

  'appa, steadfast guardian': () => [
    trigEff(
      'f2_appa_airbend_etb',
      'etb',
      [sh('f2:appa_airbend_etb')],
      'When Appa enters, airbend any number of other target nonland permanents you control.'
    ),
    trigEff(
      'f2_appa_exile_cast',
      'cast_spell',
      [sh('v4:tokens:Ally:1/1:W:1')],
      'Whenever you cast a spell from exile, create a 1/1 white Ally creature token.'
    ),
  ],

  'archetype of courage': () => [
    staticEff(
      'f2_archetype_of_courage',
      [sh('v4:static:ability:archetype_of_courage')],
      "Creatures you control have first strike. Creatures your opponents control lose first strike and can't have or gain first strike."
    ),
  ],

  'archmage of echoes': () => [
    staticEff('f2_archmage_of_echoes_ward', [sh('v4:static:ability:ward_2')], 'Flying, ward {2}'),
    trigEff(
      'f2_archmage_of_echoes_cast',
      'cast_spell',
      [sh('f2:archmage_of_echoes_cast')],
      'Whenever you cast a Faerie or Wizard permanent spell, copy it.'
    ),
  ],

  'ashling, the extinguisher': () => [
    trigEff(
      'f2_ashling_extinguisher_dmg',
      'deals_combat_damage_to_player',
      [sh('f2:ashling_extinguisher')],
      'Whenever Ashling deals combat damage to a player, choose target creature that player controls. The player sacrifices that creature.'
    ),
  ],

  'azure beastbinder': () => [
    staticEff(
      'f2_azure_beastbinder_evasion',
      [sh('v4:static:ability:azure_beastbinder_evasion')],
      "Vigilance. This creature can't be blocked by creatures with power 2 or greater."
    ),
    trigEff(
      'f2_azure_beastbinder_attacks',
      'attacks',
      [sh('f2:azure_beastbinder_attacks')],
      "Whenever this creature attacks, up to one target artifact, creature, or planeswalker an opponent controls loses all abilities until your next turn. If it's a creature, it also has base power and toughness 2/2 until your next turn."
    ),
  ],

  'bazaar trader': () => [
    actEff(
      'f2_bazaar_trader_act',
      { tap: true },
      [sh('f2:bazaar_trader')],
      '{T}: Target player gains control of target artifact, creature, or land you control.'
    ),
  ],

  'body of knowledge': () => [
    staticEff(
      'f2_body_of_knowledge_pt',
      [sh('static_engine:hand_size_pt')],
      "Body of Knowledge's power and toughness are each equal to the number of cards in your hand."
    ),
    staticEff(
      'f2_body_of_knowledge_hand',
      [sh('v4:static:ability:no_max_hand_size')],
      'You have no maximum hand size.'
    ),
    staticEff(
      'f2_body_of_knowledge_dmg_hook',
      [sh('v4:static:ability:body_of_knowledge_dmg_draw')],
      'Whenever this creature is dealt damage, draw that many cards.'
    ),
  ],

  'bogardan hellkite': () => [
    trigEff(
      'f2_bogardan_hellkite_etb',
      'etb',
      [sh('f2:bogardan_hellkite_etb')],
      'When this creature enters, it deals 5 damage divided as you choose among any number of targets.'
    ),
  ],

  'brigid, hero of kinsbaile': () => [
    actEff(
      'f2_brigid_shoot',
      { tap: true },
      [sh('f2:brigid_shoot')],
      '{T}: Brigid deals 2 damage to each attacking or blocking creature target player controls.'
    ),
  ],

  'brutal hordechief': () => [
    trigEff(
      'f2_brutal_hordechief_attacks',
      'attacks',
      [sh('f2:brutal_hordechief_attacks')],
      'Whenever a creature you control attacks, defending player loses 1 life and you gain 1 life.'
    ),
    actEff(
      'f2_brutal_hordechief_force_block',
      { mana: '{3}{R/W}{R/W}' },
      [sh('f2:brutal_hordechief_force_block')],
      '{3}{R/W}{R/W}: Creatures your opponents control block this turn if able, and you choose how those creatures block.'
    ),
  ],

  cactuar: () => [
    trigEff(
      'f2_cactuar_end_step',
      'end_step',
      [sh('f2:cactuar_end_step')],
      "At the beginning of your end step, if this creature didn't enter the battlefield this turn, return it to its owner's hand."
    ),
  ],

  "chandra's incinerator": () => [
    staticEff(
      'f2_chandras_incinerator_cost',
      [sh('v4:static:ability:self_cost_reduction')],
      'This spell costs {X} less to cast, where X is the total amount of noncombat damage dealt to your opponents this turn.'
    ),
    staticEff(
      'f2_chandras_incinerator_trig',
      [sh('v4:static:ability:chandras_incinerator_noncombat')],
      'Whenever a source you control deals noncombat damage to an opponent, this creature deals that much damage to target creature or planeswalker that player controls.'
    ),
  ],

  'cloud, midgar mercenary': () => [
    trigEff(
      'f2_cloud_midgar_etb',
      'etb',
      [sh('v4:tutor:equipment:hand:untapped:1')],
      'When Cloud enters, search your library for an Equipment card, reveal it, put it into your hand, then shuffle.'
    ),
    staticEff(
      'f2_cloud_midgar_doubler',
      [sh('v4:static:ability:cloud_midgar_doubler')],
      'As long as Cloud is equipped, if a triggered ability of Cloud or an Equipment attached to it triggers, that ability triggers an additional time.'
    ),
  ],

  'codsworth, handy helper': () => [
    staticEff(
      'f2_codsworth_ward',
      [sh('v4:static:ability:codsworth_commander_ward')],
      'Commanders you control have ward {2}.'
    ),
    manaEff(
      'f2_codsworth_mana',
      [sh('f2:codsworth_mana')],
      '{T}: Add {W}{W}. Spend this mana only to cast Aura and/or Equipment spells.'
    ),
    actEff(
      'f2_codsworth_attach',
      { tap: true },
      [sh('f2:codsworth_attach')],
      '{T}: Attach target Aura or Equipment you control to target creature you control. Activate only as a sorcery.'
    ),
  ],

  'crypt ghast': () => [
    trigEff(
      'f2_crypt_ghast_extort',
      'cast_spell',
      [sh('extort')],
      'Extort (Whenever you cast a spell, you may pay {W/B}. If you do, each opponent loses 1 life and you gain that much life.)'
    ),
    staticEff(
      'f2_crypt_ghast_swamp_mana',
      [sh('v4:static:ability:crypt_ghast_swamp_mana')],
      'Whenever you tap a Swamp for mana, add an additional {B}.'
    ),
  ],

  'curious colossus': () => [
    trigEff(
      'f2_curious_colossus_etb',
      'etb',
      [sh('f2:curious_colossus_etb')],
      'When this creature enters, each creature target opponent controls loses all abilities, becomes a Coward in addition to its other types, and has base power and toughness 1/1.'
    ),
  ],

  'daxos, blessed by the sun': () => [
    staticEff(
      'f2_daxos_devotion_tgh',
      [sh('v4:static:ability:daxos_devotion_toughness')],
      "Daxos's toughness is equal to your devotion to white."
    ),
    trigEff(
      'f2_daxos_etb',
      'etb',
      [{ type: 'gain_life', amount: 1, target: 'self' }],
      'Whenever another creature you control enters, you gain 1 life.'
    ),
    trigEff(
      'f2_daxos_dies',
      'dies',
      [{ type: 'gain_life', amount: 1, target: 'self' }],
      'Whenever another creature you control dies, you gain 1 life.'
    ),
  ],

  'deep gnome terramancer': () => [
    trigEff(
      'f2_deep_gnome_terramancer',
      'landfall',
      [sh('f2:deep_gnome_terramancer')],
      "Mold Earth — Whenever one or more lands enter under an opponent's control without being played, you may search your library for a Plains card, put it onto the battlefield tapped, then shuffle. Do this only once each turn."
    ),
  ],

  'delney, streetwise lookout': () => [
    staticEff(
      'f2_delney_evasion',
      [sh('v4:static:ability:delney_evasion')],
      "Creatures you control with power 2 or less can't be blocked by creatures with power 3 or greater."
    ),
    staticEff(
      'f2_delney_doubler',
      [sh('v4:static:ability:double_triggers')],
      'If a triggered ability of a creature you control with power 2 or less triggers, that ability triggers an additional time.'
    ),
  ],

  'deputy of detention': () => [
    trigEff(
      'f2_deputy_of_detention_etb',
      'etb',
      [sh('f2:deputy_of_detention_etb')],
      'When this creature enters, exile target nonland permanent an opponent controls and all other nonland permanents that player controls with the same name as that permanent until this creature leaves the battlefield.'
    ),
  ],

  'don andres, the renegade': () => [
    staticEff(
      'f2_don_andres_anthem',
      [sh('v4:static:ability:don_andres_anthem')],
      "Each creature you control but don't own gets +2/+2, has menace and deathtouch, and is a Pirate in addition to its other types."
    ),
    trigEff(
      'f2_don_andres_cast',
      'cast_spell',
      [sh('f2:don_andres_cast')],
      "Whenever you cast a noncreature spell you don't own, create two tapped Treasure tokens."
    ),
  ],

  'dreamshackle geist': () => [
    trigEff(
      'f2_dreamshackle_geist_combat',
      'beginning_of_combat',
      [sh('f2:dreamshackle_geist_combat')],
      "At the beginning of combat on your turn, choose up to one — Tap target creature; or Target creature doesn't untap during its controller's next untap step."
    ),
  ],

  'dreamtide whale': () => [
    staticEff('f2_dreamtide_whale_vanishing', [sh('v4:static:ability:vanishing_2')], 'Vanishing 2'),
    trigEff(
      'f2_dreamtide_whale_proliferate',
      'cast_spell',
      [sh('v4:proliferate:1')],
      'Whenever a player casts their second spell each turn, proliferate.'
    ),
  ],

  "dwynen's elite": () => [
    trigEff(
      'f2_dwynens_elite_etb',
      'etb',
      [sh('f2:dwynens_elite_etb')],
      'When this creature enters, if you control another Elf, create a 1/1 green Elf Warrior creature token.'
    ),
  ],

  'elvish champion': () => [
    staticEff(
      'f2_elvish_champion_lord',
      [sh('v4:static:ability:elvish_champion_lord')],
      'Other Elf creatures get +1/+1 and have forestwalk.'
    ),
  ],

  'elvish mariner': () => [
    trigEff('f2_elvish_mariner_attacks', 'attacks', [{ type: 'scry', amount: 1 }], 'Whenever this creature attacks, scry 1.'),
    staticEff(
      'f2_elvish_mariner_scry',
      [sh('v4:static:ability:elvish_mariner_scry')],
      'Whenever you scry, tap up to X target nonland permanents, where X is the number of cards looked at while scrying this way.'
    ),
  ],

  'emberwilde captain': () => [
    trigEff(
      'f2_emberwilde_captain_etb',
      'etb',
      [sh('v4:monarch:self')],
      'When this creature enters, you become the monarch.'
    ),
    staticEff(
      'f2_emberwilde_captain_monarch',
      [sh('v4:static:ability:emberwilde_captain_monarch')],
      "Whenever an opponent attacks you while you're the monarch, this creature deals damage to that player equal to the number of cards in their hand."
    ),
  ],

  'faerie impostor': () => [
    trigEff(
      'f2_faerie_impostor_etb',
      'etb',
      [sh('f2:faerie_impostor_etb')],
      "When this creature enters, sacrifice it unless you return another creature you control to its owner's hand."
    ),
  ],

  'fallen shinobi': () => [
    staticEff('f2_fallen_shinobi_ninjutsu', [sh('ninjutsu:{2}{U}{B}')], 'Ninjutsu {2}{U}{B}'),
    trigEff(
      'f2_fallen_shinobi_dmg',
      'deals_combat_damage_to_player',
      [sh('f2:fallen_shinobi_dmg')],
      'Whenever this creature deals combat damage to a player, that player exiles the top two cards of their library. Until end of turn, you may play those cards without paying their mana costs.'
    ),
  ],

  'fear of missing out': () => [
    trigEff(
      'f2_fomo_etb',
      'etb',
      [sh('f2:fomo_etb')],
      'When this creature enters, discard a card, then draw a card.'
    ),
    trigEff(
      'f2_fomo_delirium',
      'attacks',
      [sh('f2:fomo_delirium_attack')],
      'Delirium — Whenever this creature attacks for the first time each turn, if there are four or more card types among cards in your graveyard, untap target creature. After this phase, there is an additional combat phase.'
    ),
  ],

  'feasting troll king': () => [
    trigEff(
      'f2_feasting_troll_king_etb',
      'etb',
      [sh('f2:feasting_troll_king_etb')],
      'When this creature enters, if you cast it from your hand, create three Food tokens.'
    ),
    staticEff(
      'f2_feasting_troll_king_gy',
      [sh('v4:static:ability:feasting_troll_king_gy')],
      'Sacrifice three Foods: Return this card from your graveyard to the battlefield. Activate only during your turn.'
    ),
  ],

  flumph: () => [
    staticEff(
      'f2_flumph_dmg_hook',
      [sh('v4:static:ability:flumph_dmg_draw')],
      'Defender, flying. Whenever this creature is dealt damage, you and target opponent each draw a card.'
    ),
  ],

  'fog bank': () => [
    staticEff(
      'f2_fog_bank_prevent',
      [sh('v4:static:ability:fog_bank_prevent')],
      'Defender. Flying. Prevent all combat damage that would be dealt to and dealt by this creature.'
    ),
  ],

  'freestrider lookout': () => [
    staticEff(
      'f2_freestrider_lookout_crime',
      [sh('v4:static:ability:freestrider_lookout_crime')],
      'Reach. Whenever you commit a crime, look at the top five cards of your library. You may put a land card from among them onto the battlefield tapped. Put the rest on the bottom of your library in a random order. This ability triggers only once each turn.'
    ),
  ],

  fury: () => [
    trigEff(
      'f2_fury_etb',
      'etb',
      [sh('f2:fury_etb')],
      'When this creature enters, it deals 4 damage divided as you choose among any number of target creatures and/or planeswalkers.'
    ),
    staticEff(
      'f2_fury_evoke',
      [sh('evoke:Exile a red card from your hand')],
      'Double strike. Evoke—Exile a red card from your hand.'
    ),
  ],

  'genesis hydra': () => [
    trigEff(
      'f2_genesis_hydra_cast',
      'cast_spell',
      [sh('f2:genesis_hydra_cast')],
      'When you cast this spell, reveal the top X cards of your library. You may put a nonland permanent card with mana value X or less from among them onto the battlefield. Then shuffle the rest into your library.'
    ),
    staticEff(
      'f2_genesis_hydra_counters',
      [sh('v4:static:ability:enters_counters')],
      'This creature enters with X +1/+1 counters on it.'
    ),
  ],

  "gideon's avenger": () => [
    staticEff(
      'f2_gideons_avenger_tap',
      [sh('v4:static:ability:gideons_avenger_tap')],
      'Whenever a creature an opponent controls becomes tapped, put a +1/+1 counter on this creature.'
    ),
  ],

  'gilded drake': () => [
    trigEff(
      'f2_gilded_drake_etb',
      'etb',
      [sh('f2:gilded_drake_etb')],
      "When this creature enters, exchange control of this creature and up to one target creature an opponent controls. If you don't or can't make an exchange, sacrifice this creature."
    ),
  ],

  'glasspool mimic // glasspool shore': () => [
    staticEff(
      'f2_glasspool_mimic_clone',
      [sh('static_engine:clone_on_etb')],
      "You may have this creature enter as a copy of a creature you control, except it's a Shapeshifter Rogue in addition to its other types."
    ),
    manaEff(
      'f2_glasspool_shore_mana',
      [{ type: 'add_mana', colors: ['U'], amount: 1 }],
      'Glasspool Shore enters tapped. {T}: Add {U}.'
    ),
  ],

  'goldvein hydra': () => [
    staticEff(
      'f2_goldvein_hydra_counters',
      [sh('v4:static:ability:enters_counters')],
      'Vigilance, trample, haste. This creature enters with X +1/+1 counters on it.'
    ),
    trigEff(
      'f2_goldvein_hydra_dies',
      'dies',
      [sh('v4:tokens:Treasure:0/0:C:self_power:tapped')],
      'When this creature dies, create a number of tapped Treasure tokens equal to its power.'
    ),
  ],

  'grand arbiter augustin iv': () => [
    staticEff(
      'f2_gaaiv_reduce_w',
      [sh('v4:static:cost_reduce:W:1')],
      'White spells you cast cost {1} less to cast.'
    ),
    staticEff(
      'f2_gaaiv_reduce_u',
      [sh('v4:static:cost_reduce:U:1')],
      'Blue spells you cast cost {1} less to cast.'
    ),
    staticEff(
      'f2_gaaiv_opp_tax',
      [sh('v4:static:ability:grand_arbiter_tax')],
      'Spells your opponents cast cost {1} more to cast.'
    ),
  ],

  'hammers of moradin': () => [
    trigEff('f2_hammers_myriad', 'attacks', [sh('v4:myriad')], 'Myriad'),
    trigEff(
      'f2_hammers_tap',
      'attacks',
      [sh('f2:hammers_of_moradin_tap')],
      'Whenever this creature attacks, for each opponent, tap up to one target creature that player controls.'
    ),
  ],

  'hardbristle bandit': () => [
    manaEff(
      'f2_hardbristle_bandit_mana',
      [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }],
      '{T}: Add one mana of any color.'
    ),
    staticEff(
      'f2_hardbristle_bandit_crime',
      [sh('v4:static:ability:hardbristle_bandit_crime')],
      'Whenever you commit a crime, untap this creature. This ability triggers only once each turn.'
    ),
  ],

  'harvestrite host': () => [
    trigEff(
      'f2_harvestrite_host_etb',
      'etb',
      [sh('f2:harvestrite_host_etb')],
      'Whenever this creature or another Rabbit you control enters, target creature you control gets +1/+0 until end of turn. Then draw a card if this is the second time this ability has resolved this turn.'
    ),
  ],

  'havoc eater': () => [
    trigEff(
      'f2_havoc_eater_etb',
      'etb',
      [sh('f2:havoc_eater_etb')],
      'When this creature enters, for each opponent, goad up to one target creature that opponent controls. Put X +1/+1 counters on this creature, where X is the total power of creatures goaded this way.'
    ),
  ],

  'hazardroot herbalist': () => [
    trigEff(
      'f2_hazardroot_herbalist_attacks',
      'attacks',
      [sh('f2:hazardroot_herbalist_attacks')],
      'Whenever you attack, target creature you control gets +1/+0 until end of turn. If that creature is a token, it also gains deathtouch until end of turn.'
    ),
  ],

  'heliod, sun-crowned': () => [
    staticEff(
      'f2_heliod_devotion',
      [sh('static_engine:devotion_not_creature')],
      "Indestructible. As long as your devotion to white is less than five, Heliod isn't a creature."
    ),
    trigEff(
      'f2_heliod_gain_life',
      'gain_life',
      [sh('f2:heliod_gain_life')],
      'Whenever you gain life, put a +1/+1 counter on target creature or enchantment you control.'
    ),
    actEff(
      'c1k_heliod_sun_crowned_2',
      { mana: '{1}{W}' },
      [sh('f2:heliod_lifelink')],
      '{1}{W}: Another target creature gains lifelink until end of turn.'
    ),
  ],

  'herald of eternal dawn': () => [
    staticEff(
      'f2_herald_of_eternal_dawn',
      [sh('v4:static:ability:cant_lose_opps_cant_win')],
      "Flash. Flying. You can't lose the game and your opponents can't win the game."
    ),
  ],

  'hero of iroas': () => [
    staticEff(
      'f2_hero_of_iroas_cost',
      [sh('v4:static:cost_reduce:aura:1')],
      'Aura spells you cast cost {1} less to cast.'
    ),
    trigEff(
      'f2_hero_of_iroas_heroic',
      'cast_spell',
      [sh('f2:hero_of_iroas_heroic')],
      'Heroic — Whenever you cast a spell that targets this creature, put a +1/+1 counter on this creature.'
    ),
  ],

  'hero of leina tower': () => [
    trigEff(
      'f2_hero_of_leina_tower_heroic',
      'cast_spell',
      [sh('f2:hero_of_leina_tower_heroic')],
      'Heroic — Whenever you cast a spell that targets this creature, you may pay {X}. If you do, put X +1/+1 counters on this creature.'
    ),
  ],

  'highspire bell-ringer': () => [
    staticEff(
      'f2_highspire_bell_ringer',
      [sh('v4:static:ability:second_spell_cost_reduce_1')],
      'Flying. The second spell you cast each turn costs {1} less to cast.'
    ),
  ],

  'hungering hydra': () => [
    staticEff(
      'f2_hungering_hydra_counters',
      [sh('v4:static:ability:enters_counters')],
      'This creature enters with X +1/+1 counters on it.'
    ),
    staticEff(
      'f2_hungering_hydra_block',
      [sh('v4:static:ability:cant_be_blocked_by_more_than_one')],
      "This creature can't be blocked by more than one creature."
    ),
    staticEff(
      'f2_hungering_hydra_dmg',
      [sh('v4:static:ability:hungering_hydra_dmg_counters')],
      'Whenever this creature is dealt damage, put that many +1/+1 counters on it.'
    ),
  ],

  "interceptor, shadow's hound": () => [
    staticEff(
      'f2_interceptor_menace',
      [sh('v4:static:tribal_pt:assassin:own:+0/+0:Menace')],
      'Menace. Assassins you control have menace.'
    ),
    staticEff(
      'f2_interceptor_gy_attack',
      [sh('v4:static:ability:interceptor_gy_attack')],
      'Whenever you attack with one or more legendary creatures, you may pay {2}{B}. If you do, return this card from your graveyard to the battlefield tapped and attacking.'
    ),
  ],

  'jackdaw savior': () => [
    trigEff(
      'f2_jackdaw_savior_dies',
      'dies',
      [sh('f2:jackdaw_savior_dies')],
      'Whenever this creature or another creature you control with flying dies, return another target creature card with lesser mana value from your graveyard to the battlefield.'
    ),
  ],

  'jacked rabbit': () => [
    staticEff(
      'f2_jacked_rabbit_ravenous',
      [sh('v4:static:ability:ravenous')],
      'Ravenous (This creature enters with X +1/+1 counters on it.)'
    ),
    trigEff(
      'f2_jacked_rabbit_etb',
      'etb',
      [sh('f2:jacked_rabbit_ravenous_draw')],
      'When this creature enters, if X is 5 or more, draw a card.'
    ),
    trigEff(
      'f2_jacked_rabbit_attacks',
      'attacks',
      [sh('f2:jacked_rabbit_attacks')],
      "Whenever this creature attacks, create a number of 1/1 white Rabbit creature tokens equal to this creature's power."
    ),
  ],

  "kalemne's captain": () => [
    actEff(
      'f2_kalemnes_captain_monstrosity',
      { mana: '{5}{W}{W}' },
      [sh('f2:kalemnes_captain_monstrosity')],
      '{5}{W}{W}: Monstrosity 3. When this creature becomes monstrous, exile all artifacts and enchantments.'
    ),
  ],

  'kefka, dancing mad': () => [
    staticEff(
      'f2_kefka_indestructible',
      [sh('v4:static:ability:kefka_own_turn_indestructible')],
      'During your turn, Kefka has indestructible.'
    ),
    trigEff(
      'f2_kefka_end_step',
      'end_step',
      [sh('f2:kefka_end_step')],
      "At the beginning of your end step, exile a card at random from each opponent's graveyard. You may cast any number of spells from among cards exiled this way without paying their mana costs. Then each player who owns a spell you cast this way loses life equal to its mana value."
    ),
  ],

  "kinjalli's sunwing": () => [
    staticEff(
      'f2_kinjallis_sunwing',
      [sh('static_engine:opp_creatures_tapped')],
      'Flying. Creatures your opponents control enter tapped.'
    ),
  ],

  'kinscaer sentry': () => [
    trigEff(
      'f2_kinscaer_sentry_attacks',
      'attacks',
      [sh('f2:kinscaer_sentry_attacks')],
      'Whenever this creature attacks, you may put a creature card with mana value X or less from your hand onto the battlefield tapped and attacking, where X is the number of attacking creatures you control.'
    ),
  ],

  'laelia, the blade reforged': () => [
    trigEff(
      'f2_laelia_attacks',
      'attacks',
      [sh('f2:laelia_attacks')],
      'Whenever Laelia attacks, exile the top card of your library. You may play that card this turn.'
    ),
    staticEff(
      'f2_laelia_exile_counter',
      [sh('v4:static:ability:laelia_exile_counter')],
      'Whenever one or more cards are put into exile from your library and/or your graveyard, put a +1/+1 counter on Laelia.'
    ),
  ],

  'liesa, forgotten archangel': () => [
    trigEff(
      'f2_liesa_dies',
      'dies',
      [sh('f2:liesa_return_end_step')],
      "Whenever another nontoken creature you control dies, return that card to its owner's hand at the beginning of the next end step."
    ),
    staticEff(
      'f2_liesa_exile_opp',
      [sh('static_engine:liesa_exile_opp_dies')],
      'If a creature an opponent controls would die, exile it instead.'
    ),
  ],

  'locke, treasure hunter': () => [
    staticEff(
      'f2_locke_skulk',
      [sh('v4:static:ability:locke_skulk')],
      "Locke can't be blocked by creatures with greater power."
    ),
    trigEff(
      'f2_locke_mug',
      'attacks',
      [sh('f2:locke_mug')],
      'Mug — Whenever Locke attacks, each player mills a card. If a land card was milled this way, create a Treasure token. Until end of turn, you may cast a spell from among those cards.'
    ),
  ],

  'magus of the moat': () => [
    staticEff(
      'f2_magus_of_the_moat',
      [sh('v4:static:ability:magus_of_the_moat')],
      "Creatures without flying can't attack."
    ),
  ],

  malignus: () => [
    staticEff(
      'f2_malignus',
      [sh('v4:static:ability:malignus_cda_unpreventable')],
      "Malignus's power and toughness are each equal to half the highest life total among your opponents, rounded up. Damage that would be dealt by this creature can't be prevented."
    ),
  ],

  'malleable impostor': () => [
    staticEff(
      'f2_malleable_impostor_clone',
      [sh('static_engine:clone_on_etb')],
      "Flash. Flying. You may have this creature enter as a copy of a creature an opponent controls, except it's a Faerie Shapeshifter in addition to its other types and it has flying."
    ),
  ],

  'market gnome': () => [
    trigEff(
      'f2_market_gnome_dies',
      'dies',
      [
        { type: 'gain_life', amount: 1, target: 'self' },
        { type: 'draw', amount: 1, target: 'self' },
      ],
      'When this creature dies, you gain 1 life and draw a card.'
    ),
    staticEff(
      'f2_market_gnome_craft',
      [sh('v4:static:ability:market_gnome_craft_exile')],
      "When this creature is exiled from the battlefield while you're activating a craft ability, you gain 1 life and draw a card."
    ),
  ],

  'masako the humorless': () => [
    staticEff(
      'f2_masako_tapped_block',
      [sh('v4:static:ability:masako_tapped_block')],
      'Flash. Tapped creatures you control can block as though they were untapped.'
    ),
  ],
};

// Front-face lookup aliases for Adventures, MDFCs, and Split cards
const F2_FRONT_FACE_ALIASES: Record<string, string> = {
  'aquatic alchemist': 'aquatic alchemist // bubble up',
  'brazen borrower': 'brazen borrower // petty theft',
  dusk: 'dusk // dawn',
  'elusive otter': "elusive otter // grove's bounty",
  "emeria's call": "emeria's call // emeria, shattered skyclave",
  'illithid harvester': 'illithid harvester // plant tadpoles',
  'karvanista, loyal lupari': 'karvanista, loyal lupari // lupari shield',
  'lovestruck beast': "lovestruck beast // heart's desire",
  'pollen-shield hare': 'pollen-shield hare // hare raising',
  'questing druid': 'questing druid // seek the beast',
  'realm-cloaked giant': 'realm-cloaked giant // cast off',
  'rosethorn acolyte': 'rosethorn acolyte // seasonal ritual',
  'scalding viper': 'scalding viper // steam clean',
  'glasspool mimic': 'glasspool mimic // glasspool shore',
};

/** Look up Wave F2 scripted effects for `card`, or `null` if not in Wave F2. */
export function getFdtomlinSpellsCreaturesAEffects(card: CardData): CompiledCardEffect[] | null {
  const lower = card.name.trim().toLowerCase();
  const factory = FDTOMLIN_SPELLS_CREATURES_A[lower] ?? FDTOMLIN_SPELLS_CREATURES_A[F2_FRONT_FACE_ALIASES[lower] ?? ''];
  return factory ? factory() : null;
}

// ============================================================================
// Shared Wave F2 Helpers (Adventure / Aftermath / Foretell / Spree / Tiered / Alt Costs)
// ============================================================================

export function isAdventureCard(card: CardData): boolean {
  if (card.layout === 'adventure') return true;
  if (card.typeLine.toLowerCase().includes('adventure')) return true;
  if (card.cardFaces && card.cardFaces.length >= 2 && card.cardFaces[1].typeLine.toLowerCase().includes('adventure')) {
    return true;
  }
  return false;
}

export function getAdventureFace(card: CardData): {
  name: string;
  manaCost: string;
  typeLine: string;
  oracleText: string;
  colors?: ManaColor[];
  isInstant: boolean;
} | null {
  if (!isAdventureCard(card)) return null;
  if (card.cardFaces && card.cardFaces.length >= 2) {
    const f = card.cardFaces[1];
    const tl = f.typeLine ?? '';
    return {
      name: f.name,
      manaCost: f.manaCost ?? '',
      typeLine: tl,
      oracleText: f.oracleText ?? '',
      colors: f.colors,
      isInstant: tl.toLowerCase().includes('instant'),
    };
  }
  const nameParts = card.name.split(/\s*\/\/\s*/);
  const costParts = (card.manaCost ?? '').split(/\s*\/\/\s*/);
  const typeParts = card.typeLine.split(/\s*\/\/\s*/);
  const oracleParts = (card.oracleText ?? '').split(/\r?\n\/\/\r?\n|\s+\/\/\s+/);
  if (typeParts.length < 2) return null;
  return {
    name: (nameParts[1] ?? card.name).trim(),
    manaCost: (costParts[1] ?? '').trim(),
    typeLine: typeParts[1].trim(),
    oracleText: (oracleParts[1] ?? '').trim(),
    isInstant: typeParts[1].toLowerCase().includes('instant'),
  };
}

export function getAftermathBackFace(card: CardData): {
  name: string;
  manaCost: string;
  typeLine: string;
  oracleText: string;
  isInstant: boolean;
} | null {
  const hasAftermath =
    hasKeyword(card.keywords ?? [], 'aftermath') ||
    /\baftermath\b/i.test(card.cardFaces?.[1]?.oracleText ?? card.oracleText ?? '');
  if (!hasAftermath) return null;
  if (card.cardFaces && card.cardFaces.length >= 2) {
    const f = card.cardFaces[1];
    const tl = f.typeLine ?? '';
    return {
      name: f.name,
      manaCost: f.manaCost ?? '',
      typeLine: tl,
      oracleText: f.oracleText ?? '',
      isInstant: tl.toLowerCase().includes('instant'),
    };
  }
  const nameParts = card.name.split(/\s*\/\/\s*/);
  const costParts = (card.manaCost ?? '').split(/\s*\/\/\s*/);
  const typeParts = card.typeLine.split(/\s*\/\/\s*/);
  const oracleParts = (card.oracleText ?? '').split(/\r?\n\/\/\r?\n|\s+\/\/\s+/);
  if (nameParts.length < 2 || costParts.length < 2) return null;
  return {
    name: nameParts[1].trim(),
    manaCost: costParts[1].trim(),
    typeLine: (typeParts[1] ?? 'Sorcery').trim(),
    oracleText: (oracleParts[1] ?? '').trim(),
    isInstant: (typeParts[1] ?? '').toLowerCase().includes('instant'),
  };
}

export function getForetellCost(card: CardData): string | null {
  const cleaned = (card.oracleText ?? '').replace(/\([^)]*\)/g, '');
  const m = cleaned.match(/(?:^|\n)\s*foretell(?:\s*—\s*|\s+)((?:\{[^}\s]+\})+)/i);
  return m ? m[1].trim() : null;
}

/** Spree (`Final Showdown`) and Tiered (`Tifa's Limit Break`) mode cost specifications. */
export interface F2ModeAdditionalCostSpec {
  kind: 'spree' | 'tiered';
  minModes: number;
  maxModes: number;
  modeCosts: string[];
}

export function getF2SpreeOrTieredSpec(card: CardData): F2ModeAdditionalCostSpec | null {
  const low = card.name.trim().toLowerCase();
  if (low === 'final showdown') {
    return {
      kind: 'spree',
      minModes: 1,
      maxModes: 3,
      modeCosts: ['{1}', '{1}', '{3}{W}{W}'],
    };
  }
  if (low === "tifa's limit break") {
    return {
      kind: 'tiered',
      minModes: 1,
      maxModes: 1,
      modeCosts: ['{0}', '{2}', '{6}{G}'],
    };
  }
  return null;
}

export function combineF2ModeCosts(spec: F2ModeAdditionalCostSpec, modes: number[]): string {
  let out = '';
  for (const idx of modes) {
    const c = spec.modeCosts[idx];
    if (c && c !== '{0}') out += c;
  }
  return out;
}

/** Check Wave F2 special cast timing restrictions (`Take the Bait`, `Judge Unworthy`, etc.). */
export function getF2CastTimingError(state: GameState, playerId: string, card: CardData): string | null {
  const low = card.name.trim().toLowerCase();
  if (low === 'take the bait') {
    const activePlayer = state.players[state.activePlayerIndex];
    if (state.phase !== 'combat' || !activePlayer || activePlayer.id === playerId) {
      return "Take the Bait can only be cast during combat on an opponent's turn.";
    }
  }
  return null;
}

/** Check if player has an Island card + another card (other than Foil) in hand for Foil's alternate cost. */
export function findFoilDiscardPair(
  state: GameState,
  playerId: string,
  foilInstanceId: string
): [string, string] | null {
  const hand = (state.zones.hands[playerId] ?? []).filter((id) => id !== foilInstanceId);
  if (hand.length < 2) return null;
  const islandId = hand.find((id) => {
    const c = state.cards[id];
    return Boolean(c && /\bisland\b/i.test(c.card.typeLine));
  });
  if (!islandId) return null;
  const otherId = hand.find((id) => id !== islandId);
  if (!otherId) return null;
  return [islandId, otherId];
}

/** Check if player has a matching colored card in hand (other than `evokeInstanceId`) for pitch-Evoke (`Fury`). */
export function findPitchEvokeExileCard(
  state: GameState,
  playerId: string,
  evokeInstanceId: string,
  requiredColor: ManaColor
): string | null {
  const hand = (state.zones.hands[playerId] ?? []).filter((id) => id !== evokeInstanceId);
  return (
    hand.find((id) => {
      const c = state.cards[id];
      return Boolean(c && c.card.colors.includes(requiredColor));
    }) ?? null
  );
}

/** Required target kind for Wave F2 `f2:*` handlers (used by `getRequiredTargetKind` / `CAST_SPELL` / `getLegalActions`). */
export function getRequiredTargetForF2ScriptId(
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
  | 'instant_spell'
  | 'sorcery_spell'
  | 'graveyard_card'
  | 'own_graveyard_creature'
  | 'any_graveyard_creature'
  | 'any'
  | 'own_creature'
  | 'own_planeswalker'
  | null {
  switch (scriptId) {
    case 'f2:aphotic_wisps':
    case 'f2:niveous_wisps':
    case 'f2:end_blaze_epiphany':
    case 'f2:karametras_blessing':
    case 'f2:peppersmoke':
    case 'f2:tifas_limit_break':
    case 'f2:judge_unworthy':
    case 'f2:heliod_lifelink':
      return 'creature';
    case 'f2:blessed_breath':
    case 'f2:yip_yip':
    case 'f2:hare_raising':
      return 'own_creature';
    case 'f2:lofty_denial':
    case 'f2:render_silent':
      return 'spell';
    case 'f2:muddle_counter':
    case 'f2:fury_storm_resolve':
      return 'noncreature_spell'; // Narrowed to instant/sorcery inside CAST_SPELL & handler!
    case 'f2:petty_theft':
    case 'f2:steam_clean':
      return 'nonland_permanent';
    case 'f2:return_upon_the_tide':
    case 'f2:jackdaw_savior_dies':
      return 'own_graveyard_creature';
    case 'f2:bubble_up':
    case 'f2:surge_to_victory':
      return 'graveyard_card';
    default:
      return null;
  }
}

// ============================================================================
// Internal Execution Helpers
// ============================================================================

const WUBRG: readonly ManaColor[] = ['W', 'U', 'B', 'R', 'G'];

function nextF2Id(state: GameState, prefix: string, salt = 0): string {
  let n = salt;
  let id = `${prefix}_${state.actionSequence}_${state.turnNumber}_${Object.keys(state.cards).length}_${n}`;
  while (state.cards[id]) {
    n += 1;
    id = `${prefix}_${state.actionSequence}_${state.turnNumber}_${Object.keys(state.cards).length}_${n}`;
  }
  return id;
}

function emitF2Trigger(
  cb: ExtendedRuntimeCallbacks,
  state: GameState,
  condition: TriggerCondition,
  context: Record<string, unknown>,
  events: string[]
): void {
  (cb.fireTrigger as (st: GameState, c: TriggerCondition, ctx: Record<string, unknown>, evs: string[]) => void)(
    state,
    condition,
    context,
    events
  );
}

function addCountersF2(
  state: GameState,
  target: CardInstance,
  counterType: string,
  amount: number,
  actingPlayerId: string,
  cb: ExtendedRuntimeCallbacks,
  events: string[]
): number {
  if (amount <= 0 || target.zone !== 'battlefield') return 0;
  const rep = applyCounterReplacements(state, target.instanceId, counterType, amount, 'effect', {
    actingPlayerId,
  });
  if (rep.finalAmount <= 0) return 0;
  target.counters[counterType] = (target.counters[counterType] ?? 0) + rep.finalAmount;
  emitF2Trigger(
    cb,
    state,
    'counters_put',
    {
      sourceInstanceId: target.instanceId,
      actorPlayerId: actingPlayerId,
      counterType,
      counterAmount: rep.finalAmount,
      xValue: rep.finalAmount,
    },
    events
  );
  return rep.finalAmount;
}

function spawnF2Tokens(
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
): CardInstance[] {
  const isCreatureTok = spec.typeLine.toLowerCase().includes('creature');
  const rep = applyTokenReplacements(state, controllerId, spec.count, {
    isCreatureToken: isCreatureTok,
    tokenName: spec.name,
  });
  const created: CardInstance[] = [];
  const esixCopy = rep.replaceWithCopyOf;
  for (let i = 0; i < rep.finalCount; i++) {
    const id = nextF2Id(state, 'f2tok', i);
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
      tapped: spec.tapped,
      turnNumber: state.turnNumber,
    });
    if (spec.tapped) inst.tapped = true;
    state.cards[id] = inst;
    state.zones.battlefield.push(id);
    created.push(inst);
    cb.fireTrigger(state, 'etb', { sourceInstanceId: id, actorPlayerId: controllerId }, events);
  }
  if (rep.finalCount > 0) {
    recordTokensCreatedThisTurn(state, controllerId, rep.finalCount);
  }
  if (rep.extraTokens) {
    for (const extra of rep.extraTokens) {
      for (let ei = 0; ei < extra.count; ei++) {
        const extraId = nextF2Id(state, 'f2tokx', rep.finalCount + ei + 1);
        const eInst = createTokenCardInstance({
          instanceId: extraId,
          controllerId: extra.controllerId,
          name: extra.name,
          power: extra.power,
          toughness: extra.toughness,
          colors: extra.colors,
          typeLine: extra.typeLine,
          turnNumber: state.turnNumber,
        });
        state.cards[extraId] = eInst;
        state.zones.battlefield.push(extraId);
        cb.fireTrigger(state, 'etb', { sourceInstanceId: extraId, actorPlayerId: extra.controllerId }, events);
      }
      if (extra.count > 0) {
        recordTokensCreatedThisTurn(state, extra.controllerId, extra.count);
      }
    }
  }
  return created;
}

function gainLifeF2(
  state: GameState,
  player: PlayerState,
  amount: number,
  cb: ExtendedRuntimeCallbacks,
  events: string[]
): number {
  if (amount <= 0) return 0;
  const rep = applyLifeChangeReplacements(state, player.id, amount);
  if (rep.blocked || rep.finalDelta <= 0) return 0;
  player.life += rep.finalDelta;
  recordTurnLifeChange(state, player.id, rep.finalDelta);
  cb.fireTrigger(state, 'gain_life', { actorPlayerId: player.id, xValue: rep.finalDelta }, events);
  return rep.finalDelta;
}

function loseLifeF2(
  state: GameState,
  player: PlayerState,
  amount: number,
  cb: ExtendedRuntimeCallbacks,
  events: string[]
): number {
  if (amount <= 0) return 0;
  const rep = applyLifeChangeReplacements(state, player.id, -amount);
  if (rep.blocked || rep.finalDelta === 0) return 0;
  player.life += rep.finalDelta;
  recordTurnLifeChange(state, player.id, rep.finalDelta);
  if (rep.finalDelta < 0) {
    emitF2Trigger(cb, state, 'lose_life', { actorPlayerId: player.id, xValue: Math.abs(rep.finalDelta) }, events);
    return Math.abs(rep.finalDelta);
  }
  return 0;
}

function dealNoncombatDamageToPlayerF2(
  state: GameState,
  sourceId: string | null,
  sourceControllerId: string,
  targetPlayer: PlayerState,
  amount: number,
  cb: ExtendedRuntimeCallbacks,
  events: string[]
): number {
  if (amount <= 0 || targetPlayer.eliminated) return 0;
  const rep = applyDamageReplacements(state, sourceId, { kind: 'player', id: targetPlayer.id }, amount, false);
  if (rep.prevented || rep.finalAmount <= 0) return 0;
  if (rep.redirectToCreatureId && state.cards[rep.redirectToCreatureId]?.zone === 'battlefield') {
    const redir = state.cards[rep.redirectToCreatureId];
    redir.damageMarked += rep.finalAmount;
    if (sourceId) recordCreatureDamagedBySource(state, redir, sourceId);
    fireF2CreatureDamagedHooks(state, redir, rep.finalAmount, events);
    return rep.finalAmount;
  }
  const lifeRep = applyLifeChangeReplacements(state, targetPlayer.id, -rep.finalAmount);
  if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
    targetPlayer.life += lifeRep.finalDelta;
    recordTurnLifeChange(state, targetPlayer.id, lifeRep.finalDelta);
    if (lifeRep.finalDelta < 0) {
      emitF2Trigger(cb, state, 'lose_life', { actorPlayerId: targetPlayer.id, xValue: Math.abs(lifeRep.finalDelta) }, events);
    }
  }
  recordNoncombatDamageToOpponent(state, sourceControllerId, targetPlayer.id, rep.finalAmount, events);
  return rep.finalAmount;
}

function dealNoncombatDamageToPermF2(
  state: GameState,
  sourceId: string | null,
  target: CardInstance,
  amount: number,
  cb: ExtendedRuntimeCallbacks,
  events: string[]
): number {
  if (amount <= 0 || target.zone !== 'battlefield' || isPhasedOut(target)) return 0;
  const rep = applyDamageReplacements(state, sourceId, { kind: 'creature', id: target.instanceId }, amount, false);
  if (rep.vigorTargetId && rep.vigorCounterCount && rep.vigorCounterCount > 0) {
    const vt = state.cards[rep.vigorTargetId];
    if (vt && vt.zone === 'battlefield') {
      addCountersF2(state, vt, '+1/+1', rep.vigorCounterCount, vt.controllerId, cb, events);
    }
    return 0;
  }
  if (rep.prevented || rep.finalAmount <= 0) return 0;
  const actual =
    rep.redirectToCreatureId && state.cards[rep.redirectToCreatureId]?.zone === 'battlefield'
      ? state.cards[rep.redirectToCreatureId]
      : target;
  if (isActivePlaneswalker(actual)) {
    damagePlaneswalker(state, actual.instanceId, rep.finalAmount, events);
  } else {
    actual.damageMarked += rep.finalAmount;
    if (sourceId) recordCreatureDamagedBySource(state, actual, sourceId);
    const srcInst = sourceId ? state.cards[sourceId] : undefined;
    if (srcInst && hasKeyword(getEffectiveKeywords(state, srcInst.instanceId), 'deathtouch')) {
      setInternalTag(actual, 'deathtouch_damaged', '1');
    }
    fireF2CreatureDamagedHooks(state, actual, rep.finalAmount, events);
  }
  return rep.finalAmount;
}

function pickTargetPermanentF2(
  state: GameState,
  targets: TargetRef[],
  controllerId: string,
  predicate: (c: CardInstance) => boolean,
  preferOpponent = false
): CardInstance | null {
  const lm = hasActiveLayerEffects(state) ? evaluateContinuousEffects(state, { battlefieldOnly: true }) : null;
  for (const ref of targets) {
    if (ref.type !== 'card') continue;
    const c = state.cards[ref.instanceId];
    if (!c || c.zone !== 'battlefield' || isPhasedOut(c)) continue;
    if (!predicate(c)) continue;
    if (!canTargetPermanent(state, c.instanceId, controllerId, lm)) continue;
    return c;
  }
  let fallback: CardInstance | null = null;
  for (const id of state.zones.battlefield) {
    const c = state.cards[id];
    if (!c || isPhasedOut(c)) continue;
    if (!predicate(c)) continue;
    if (!canTargetPermanent(state, id, controllerId, lm)) continue;
    if (preferOpponent && c.controllerId !== controllerId) return c;
    if (!preferOpponent && c.controllerId === controllerId) return c;
    if (!fallback) fallback = c;
  }
  return fallback;
}

function addTempKeywordF2(
  state: GameState,
  card: CardInstance,
  keyword: string,
  explicitSeq?: number
): void {
  card.tempGrantedKeywords = card.tempGrantedKeywords ?? [];
  if (!card.tempGrantedKeywords.some((k) => k.toLowerCase() === keyword.toLowerCase())) {
    card.tempGrantedKeywords.push(keyword);
  }
  card.counters['__temp_kw_turn'] = state.turnNumber;
  card.counters['__temp_kw_seq'] = explicitSeq ?? state.actionSequence;
}

/** Compute the turn number of `playerId`'s next end step (for Questing Druid // Seek the Beast). */
function computeNextEndStepTurnForPlayer(state: GameState, playerId: string): number {
  const alive = state.players.filter((p) => !p.eliminated);
  const n = Math.max(1, alive.length);
  const activeId = state.players[state.activePlayerIndex]?.id;
  const activeIdx = alive.findIndex((p) => p.id === activeId);
  const targetIdx = alive.findIndex((p) => p.id === playerId);
  if (activeIdx < 0 || targetIdx < 0) return state.turnNumber + n;
  if (activeIdx === targetIdx) {
    return state.step === 'end_step' || state.step === 'cleanup'
      ? state.turnNumber + n
      : state.turnNumber;
  }
  const stepsAhead = (targetIdx - activeIdx + n) % n;
  return state.turnNumber + stepsAhead;
}

/** Compute the turn number of the end of `playerId`'s next turn (for End-Blaze Epiphany). */
function computeEndOfNextTurnForPlayer(state: GameState, playerId: string): number {
  const alive = state.players.filter((p) => !p.eliminated);
  const n = Math.max(1, alive.length);
  const activeId = state.players[state.activePlayerIndex]?.id;
  const activeIdx = alive.findIndex((p) => p.id === activeId);
  const targetIdx = alive.findIndex((p) => p.id === playerId);
  if (activeIdx < 0 || targetIdx < 0) return state.turnNumber + n;
  if (activeIdx === targetIdx) return state.turnNumber + n;
  const stepsAhead = (targetIdx - activeIdx + n) % n;
  return state.turnNumber + stepsAhead;
}

/** Atomically execute an auto-tap mana plan (with bonus/consumed/pain support) and pay `cost`; rolls back cleanly if unpaid. */
function executeAutoTapAndPayF2(
  state: GameState,
  player: PlayerState,
  cost: ReturnType<typeof parseManaCost>,
  lm: Record<string, import('./layers').ComputedCardCharacteristics> | null
): boolean {
  const tapPlan = computeAutoTapPlan(state, player.id, cost, 0, 0, lm);
  if (!tapPlan) return false;
  const prevPool = { ...player.manaPool };
  const prevLife = player.life;
  const prevTapped: Array<{ card: CardInstance; tapped: boolean }> = [];
  for (const tap of tapPlan.taps) {
    const src = state.cards[tap.instanceId];
    if (!src) continue;
    prevTapped.push({ card: src, tapped: src.tapped });
    src.tapped = true;
    if (tap.consumedColors) {
      for (const col of tap.consumedColors) {
        if (player.manaPool[col] > 0) player.manaPool[col] -= 1;
      }
    }
    if (tap.bundle) {
      for (const col of tap.bundle) player.manaPool[col] += 1;
    } else {
      player.manaPool[tap.color] += tap.amount;
    }
    if (tap.bonusBlue) {
      player.manaPool.U += tap.bonusBlue;
    }
    if (tap.bonusMana) {
      for (const bc of tap.bonusMana) {
        player.manaPool[bc] += 1;
      }
    }
    if (tap.painDamage && tap.painDamage > 0) {
      const lRep = applyLifeChangeReplacements(state, player.id, -tap.painDamage);
      if (!lRep.blocked && lRep.finalDelta !== 0) {
        player.life += lRep.finalDelta;
      }
    }
  }
  const rem = payManaFromPoolForContext(state, player, cost, 0, 0, null, null, null);
  if (!rem) {
    // Atomic rollback if payment could not be completed!
    for (const entry of prevTapped) entry.card.tapped = entry.tapped;
    player.manaPool = prevPool;
    player.life = prevLife;
    return false;
  }
  player.manaPool = rem;
  return true;
}

/** Canonical counter-spell resolution honoring uncounterability, Aftermath/Flashback exile, activeFaceIndex reset, and token cleanup. */
function counterStackSpellF2(
  state: GameState,
  targetIdx: number,
  counterSourceName: string,
  controllerId: string,
  cb: ExtendedRuntimeCallbacks,
  events: string[]
): boolean {
  const targetSpell = state.stack[targetIdx];
  if (!targetSpell) return false;
  if (targetSpell.kind === 'spell' && f2RuntimeHooks.isSpellUncounterable?.(state, targetSpell)) {
    const msg = `${targetSpell.cardName} cannot be countered.`;
    events.push(msg);
    appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: targetSpell.cardName });
    return false;
  }
  state.stack.splice(targetIdx, 1);
  const counteredCard = targetSpell.sourceInstanceId ? state.cards[targetSpell.sourceInstanceId] : undefined;
  if (targetSpell.kind === 'spell' && !targetSpell.isCopy && counteredCard) {
    const isAftermath = getInternalTagValue(counteredCard, 'aftermath_cast') === '1';
    const isFlashback = getInternalTagValue(counteredCard, 'flashback_cast') === '1';
    removeInternalTag(counteredCard, 'casting_adventure');
    removeInternalTag(counteredCard, 'aftermath_cast');
    removeInternalTag(counteredCard, 'flashback_cast');
    counteredCard.activeFaceIndex = undefined;
    if (counteredCard.zone === 'stack') {
      moveCardToZone(state, targetSpell.sourceInstanceId, isAftermath || isFlashback ? 'exile' : 'graveyard', { events });
    }
  } else if (targetSpell.kind === 'spell' && targetSpell.isCopy && counteredCard?.isToken) {
    delete state.cards[targetSpell.sourceInstanceId];
  }
  const msg = `${targetSpell.cardName} is countered by ${counterSourceName}.`;
  events.push(msg);
  appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: targetSpell.cardName });
  if (targetSpell.kind === 'spell') {
    emitF2Trigger(
      cb,
      state,
      'cast_spell',
      { actorPlayerId: controllerId, counteredSpell: true, spellCard: counteredCard },
      events
    );
  }
  return true;
}

function countDeliriumTypesF2(state: GameState, playerId: string): number {
  const types = new Set<string>();
  const KNOWN = ['artifact', 'battle', 'creature', 'enchantment', 'instant', 'kindred', 'land', 'planeswalker', 'sorcery', 'tribal'];
  for (const gid of state.zones.graveyards[playerId] ?? []) {
    const gc = state.cards[gid];
    if (!gc) continue;
    const tl = (gc.card.cardFaces?.[0]?.typeLine ?? gc.card.typeLine).toLowerCase();
    for (const kt of KNOWN) {
      if (tl.includes(kt)) types.add(kt === 'tribal' ? 'kindred' : kt);
    }
  }
  return types.size;
}

function goadPermanentF2(state: GameState, instanceId: string, goaderId: string, events: string[]): boolean {
  const card = state.cards[instanceId];
  if (!card || card.zone !== 'battlefield' || isPhasedOut(card)) return false;
  const etbTurn = card.enteredBattlefieldTurn ?? 0;
  const raw = getInternalTagValue(card, 'goaded_by') ?? '';
  const entries = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const token = `${goaderId}@${etbTurn}`;
  if (!entries.includes(token)) {
    entries.push(token);
    setInternalTag(card, 'goaded_by', entries.join(','));
    const goaderName = state.players.find((p) => p.id === goaderId)?.name ?? goaderId;
    events.push(`${goaderName} goads ${card.card.name}.`);
  }
  return true;
}

function scheduleExtraCombatF2(state: GameState, activePlayerId: string, events: string[], sourceName: string): void {
  const anchor = getStablePlayerTagAnchor(state, activePlayerId);
  if (!anchor) return;
  const cur = parseInt(getInternalTagValue(anchor, 'player_extra_combats') ?? '0', 10) || 0;
  setInternalTag(anchor, 'player_extra_combats', String(cur + 1));
  events.push(`${sourceName} schedules an additional combat phase after this phase.`);
}

// ============================================================================
// Exported Engine Event Hooks (Crime, Scry, Noncombat Opp Damage, Creature Damaged,
// Exile from Lib/GY, Surge to Victory, Emberwilde Captain, Interceptor GY Attack)
// ============================================================================

/** Track noncombat damage dealt to an opponent this turn (Chandra's Incinerator cost reduction & trigger). */
export function recordNoncombatDamageToOpponent(
  state: GameState,
  sourceControllerId: string,
  damagedPlayerId: string,
  amount: number,
  events: string[]
): void {
  if (amount <= 0 || !sourceControllerId || sourceControllerId === damagedPlayerId) return;
  const anchor = getStablePlayerTagAnchor(state, damagedPlayerId);
  if (anchor) {
    const key = `noncombat_dmg_t${state.turnNumber}`;
    const prev = parseInt(getInternalTagValue(anchor, key) ?? '0', 10) || 0;
    setInternalTag(anchor, key, String(prev + amount));
  }
  // Chandra's Incinerator: Whenever a source you control deals noncombat damage to an opponent,
  // this creature deals that much damage to target creature or planeswalker that player controls.
  if (state.status !== 'playing' || state.settings.rulesMode === 'full_manual') return;
  const lm = hasActiveLayerEffects(state) ? evaluateContinuousEffects(state, { battlefieldOnly: true }) : null;
  for (const bfId of state.zones.battlefield) {
    const perm = state.cards[bfId];
    if (!perm || isPhasedOut(perm) || perm.faceDown || perm.controllerId !== sourceControllerId) continue;
    if (lm?.[bfId]?.abilitiesRemoved) continue;
    if ((lm?.[bfId]?.activeName ?? perm.card.name).trim().toLowerCase() !== "chandra's incinerator") continue;
    if (state.stack.length > 40) continue;
    // Check if opponent controls any targetable creature or planeswalker
    const tgt = state.zones.battlefield
      .map((id) => state.cards[id])
      .find(
        (c) =>
          c &&
          !isPhasedOut(c) &&
          c.controllerId === damagedPlayerId &&
          ((lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)) ||
            (lm?.[c.instanceId]?.isPlaneswalker ?? isActivePlaneswalker(c))) &&
          canTargetPermanent(state, c.instanceId, sourceControllerId, lm)
      );
    if (!tgt) continue;
    const eff: CompiledCardEffect = {
      id: `f2_incinerator_trig_${state.actionSequence}_${state.stack.length}`,
      timing: 'triggered',
      actions: [sh('f2:chandras_incinerator_resolve')],
      description: `Chandra's Incinerator deals ${amount} damage to target creature or planeswalker ${damagedPlayerId} controls.`,
      tier: 'scripted',
    };
    state.stack.push({
      id: `stk_f2_incin_${state.actionSequence}_${state.stack.length + 1}_${bfId}`,
      kind: 'triggered_ability',
      sourceInstanceId: bfId,
      controllerId: perm.controllerId,
      cardName: perm.card.name,
      card: perm.card,
      abilityText: eff.description,
      targets: [{ type: 'card', instanceId: tgt.instanceId }],
      xValue: amount,
      automationTier: 'scripted',
      compiledEffects: [eff],
      createdAtTurn: state.turnNumber,
    });
    events.push(`Chandra's Incinerator triggers (${amount} damage to ${tgt.card.name}).`);
  }
}

/** Return total noncombat damage dealt to opponents of `playerId` during the current turn (Chandra's Incinerator). */
export function getTurnNoncombatDamageToOpponents(state: GameState, playerId: string): number {
  let total = 0;
  const key = `noncombat_dmg_t${state.turnNumber}`;
  for (const p of state.players) {
    if (p.id === playerId || p.eliminated) continue;
    const anchor = getStablePlayerTagAnchor(state, p.id);
    if (anchor) {
      total += parseInt(getInternalTagValue(anchor, key) ?? '0', 10) || 0;
    }
  }
  return total;
}

/** Fire Wave F2 creature-is-dealt-damage triggers (`Body of Knowledge`, `Flumph`, `Hungering Hydra`). */
export function fireF2CreatureDamagedHooks(
  state: GameState,
  damagedInst: CardInstance,
  amount: number,
  events: string[]
): void {
  if (amount <= 0 || damagedInst.zone !== 'battlefield' || damagedInst.faceDown || isPhasedOut(damagedInst)) return;
  if (state.status !== 'playing' || state.settings.rulesMode === 'full_manual') return;
  const lm = hasActiveLayerEffects(state)
    ? evaluateContinuousEffects(state, { battlefieldOnly: true })
    : null;
  if (lm?.[damagedInst.instanceId]?.abilitiesRemoved) return;
  const low = (lm?.[damagedInst.instanceId]?.activeName ?? damagedInst.card.name).trim().toLowerCase();
  if (low !== 'body of knowledge' && low !== 'flumph' && low !== 'hungering hydra') return;
  if (state.stack.length > 40) return;

  const copies =
    f2RuntimeHooks.getTriggerCopies?.(state, damagedInst, 'upkeep', damagedInst.instanceId, damagedInst.controllerId, lm) ?? 1;
  if (copies <= 0) return;

  if (low === 'body of knowledge') {
    for (let ci = 0; ci < copies && state.stack.length <= 40; ci++) {
      const eff: CompiledCardEffect = {
        id: `f2_bok_dmg_${state.actionSequence}_${state.stack.length}`,
        timing: 'triggered',
        actions: [sh('f2:body_of_knowledge_dmg')],
        description: `Whenever Body of Knowledge is dealt damage, draw ${amount} card(s).`,
        tier: 'scripted',
      };
      state.stack.push({
        id: `stk_f2_bok_${state.actionSequence}_${state.stack.length + 1}_${damagedInst.instanceId}${ci > 0 ? `_d${ci}` : ''}`,
        kind: 'triggered_ability',
        sourceInstanceId: damagedInst.instanceId,
        controllerId: damagedInst.controllerId,
        cardName: damagedInst.card.name,
        card: damagedInst.card,
        abilityText: eff.description,
        targets: [],
        xValue: amount,
        automationTier: 'scripted',
        compiledEffects: [eff],
        createdAtTurn: state.turnNumber,
      });
    }
    events.push(`Body of Knowledge triggers (draw ${amount} card(s)).`);
  } else if (low === 'flumph') {
    const opp = state.players.find(
      (p) => p.id !== damagedInst.controllerId && !p.eliminated && canTargetPlayer(state, p.id, damagedInst.controllerId)
    );
    if (!opp) return;
    for (let ci = 0; ci < copies && state.stack.length <= 40; ci++) {
      const eff: CompiledCardEffect = {
        id: `f2_flumph_dmg_${state.actionSequence}_${state.stack.length}`,
        timing: 'triggered',
        actions: [sh('f2:flumph_dmg')],
        description: 'Whenever Flumph is dealt damage, you and target opponent each draw a card.',
        tier: 'scripted',
      };
      state.stack.push({
        id: `stk_f2_flumph_${state.actionSequence}_${state.stack.length + 1}_${damagedInst.instanceId}${ci > 0 ? `_d${ci}` : ''}`,
        kind: 'triggered_ability',
        sourceInstanceId: damagedInst.instanceId,
        controllerId: damagedInst.controllerId,
        cardName: damagedInst.card.name,
        card: damagedInst.card,
        abilityText: eff.description,
        targets: [{ type: 'player', playerId: opp.id }],
        automationTier: 'scripted',
        compiledEffects: [eff],
        createdAtTurn: state.turnNumber,
      });
    }
    events.push('Flumph triggers (you and target opponent each draw a card).');
  } else if (low === 'hungering hydra') {
    for (let ci = 0; ci < copies && state.stack.length <= 40; ci++) {
      const eff: CompiledCardEffect = {
        id: `f2_hhydra_dmg_${state.actionSequence}_${state.stack.length}`,
        timing: 'triggered',
        actions: [sh('f2:hungering_hydra_dmg')],
        description: `Whenever Hungering Hydra is dealt damage, put ${amount} +1/+1 counter(s) on it.`,
        tier: 'scripted',
      };
      state.stack.push({
        id: `stk_f2_hhydra_${state.actionSequence}_${state.stack.length + 1}_${damagedInst.instanceId}${ci > 0 ? `_d${ci}` : ''}`,
        kind: 'triggered_ability',
        sourceInstanceId: damagedInst.instanceId,
        controllerId: damagedInst.controllerId,
        cardName: damagedInst.card.name,
        card: damagedInst.card,
        abilityText: eff.description,
        targets: [],
        xValue: amount,
        automationTier: 'scripted',
        compiledEffects: [eff],
        createdAtTurn: state.turnNumber,
      });
    }
    events.push(`Hungering Hydra triggers (+${amount} +1/+1 counter(s) if it survives).`);
  }
}

/** Fire Wave F2 commit-a-crime triggers (`Freestrider Lookout`, `Hardbristle Bandit`) — each once per turn. */
export function fireF2CrimeTriggers(
  state: GameState,
  actorPlayerId: string,
  events: string[]
): void {
  if (state.status !== 'playing' || state.settings.rulesMode === 'full_manual') return;
  const lm = hasActiveLayerEffects(state) ? evaluateContinuousEffects(state, { battlefieldOnly: true }) : null;
  for (const bfId of state.zones.battlefield) {
    const perm = state.cards[bfId];
    if (!perm || isPhasedOut(perm) || perm.faceDown || perm.controllerId !== actorPlayerId) continue;
    if (lm?.[bfId]?.abilitiesRemoved) continue;
    const low = (lm?.[bfId]?.activeName ?? perm.card.name).trim().toLowerCase();
    if (low === 'freestrider lookout') {
      const key = `crime_used_t${state.turnNumber}`;
      if (getInternalTagValue(perm, key) === '1' || state.stack.length > 40) continue;
      setInternalTag(perm, key, '1');
      const eff: CompiledCardEffect = {
        id: `f2_freestrider_${state.actionSequence}_${bfId}`,
        timing: 'triggered',
        actions: [sh('f2:freestrider_lookout_crime')],
        description: 'Whenever you commit a crime, look at the top five cards of your library and put a land onto the battlefield tapped.',
        tier: 'scripted',
      };
      state.stack.push({
        id: `stk_f2_freestrider_${state.actionSequence}_${state.stack.length + 1}_${bfId}`,
        kind: 'triggered_ability',
        sourceInstanceId: bfId,
        controllerId: actorPlayerId,
        cardName: perm.card.name,
        card: perm.card,
        abilityText: eff.description,
        targets: [],
        automationTier: 'scripted',
        compiledEffects: [eff],
        createdAtTurn: state.turnNumber,
      });
      events.push('Freestrider Lookout triggers (crime committed).');
    } else if (low === 'hardbristle bandit') {
      const key = `crime_used_t${state.turnNumber}`;
      if (getInternalTagValue(perm, key) === '1' || state.stack.length > 40) continue;
      setInternalTag(perm, key, '1');
      const eff: CompiledCardEffect = {
        id: `f2_hardbristle_${state.actionSequence}_${bfId}`,
        timing: 'triggered',
        actions: [sh('f2:hardbristle_bandit_crime')],
        description: 'Whenever you commit a crime, untap Hardbristle Bandit.',
        tier: 'scripted',
      };
      state.stack.push({
        id: `stk_f2_hardbristle_${state.actionSequence}_${state.stack.length + 1}_${bfId}`,
        kind: 'triggered_ability',
        sourceInstanceId: bfId,
        controllerId: actorPlayerId,
        cardName: perm.card.name,
        card: perm.card,
        abilityText: eff.description,
        targets: [],
        automationTier: 'scripted',
        compiledEffects: [eff],
        createdAtTurn: state.turnNumber,
      });
      events.push('Hardbristle Bandit triggers (untap on crime).');
    }
  }
}

/** Fire Wave F2 Scry triggers (`Elvish Mariner`: tap up to X nonland permanents where X = cards looked at). */
export function fireF2ScryTriggers(
  state: GameState,
  scryingPlayerId: string,
  cardsLookedAt: number,
  events: string[]
): void {
  if (cardsLookedAt <= 0 || state.status !== 'playing' || state.settings.rulesMode === 'full_manual') return;
  const lm = hasActiveLayerEffects(state) ? evaluateContinuousEffects(state, { battlefieldOnly: true }) : null;
  for (const bfId of state.zones.battlefield) {
    const perm = state.cards[bfId];
    if (!perm || isPhasedOut(perm) || perm.faceDown || perm.controllerId !== scryingPlayerId) continue;
    if (lm?.[bfId]?.abilitiesRemoved) continue;
    if ((lm?.[bfId]?.activeName ?? perm.card.name).trim().toLowerCase() !== 'elvish mariner') continue;
    const copies = f2RuntimeHooks.getTriggerCopies?.(state, perm, 'upkeep', bfId, scryingPlayerId, lm) ?? 1;
    for (let ci = 0; ci < copies && state.stack.length <= 40; ci++) {
      const eff: CompiledCardEffect = {
        id: `f2_elvish_mariner_scry_${state.actionSequence}_${state.stack.length}`,
        timing: 'triggered',
        actions: [sh('f2:elvish_mariner_scry')],
        description: `Whenever you scry, tap up to ${cardsLookedAt} target nonland permanent(s).`,
        tier: 'scripted',
      };
      state.stack.push({
        id: `stk_f2_mariner_${state.actionSequence}_${state.stack.length + 1}_${bfId}${ci > 0 ? `_d${ci}` : ''}`,
        kind: 'triggered_ability',
        sourceInstanceId: bfId,
        controllerId: scryingPlayerId,
        cardName: perm.card.name,
        card: perm.card,
        abilityText: eff.description,
        targets: [],
        xValue: cardsLookedAt,
        automationTier: 'scripted',
        compiledEffects: [eff],
        createdAtTurn: state.turnNumber,
      });
    }
    events.push(`Elvish Mariner triggers (scried ${cardsLookedAt}: tap up to ${cardsLookedAt} nonland permanent(s)).`);
  }
}

/** Fire `Laelia, the Blade Reforged` when cards are put into exile from owner's library and/or graveyard. */
export function fireF2ExileFromLibOrGyTriggers(
  state: GameState,
  cardOwnerId: string,
  fromZone: string,
  events: string[],
  batchKeys?: Set<string>
): void {
  if (fromZone !== 'library' && fromZone !== 'graveyard') return;
  if (state.status !== 'playing' || state.settings.rulesMode === 'full_manual') return;
  const lm = hasActiveLayerEffects(state) ? evaluateContinuousEffects(state, { battlefieldOnly: true }) : null;
  for (const bfId of state.zones.battlefield) {
    const perm = state.cards[bfId];
    if (!perm || isPhasedOut(perm) || perm.faceDown || perm.controllerId !== cardOwnerId) continue;
    if (lm?.[bfId]?.abilitiesRemoved) continue;
    if ((lm?.[bfId]?.activeName ?? perm.card.name).trim().toLowerCase() !== 'laelia, the blade reforged') continue;
    const bKey = `laelia::${bfId}`;
    if (batchKeys) {
      if (batchKeys.has(bKey)) continue;
      batchKeys.add(bKey);
    }
    const copies = f2RuntimeHooks.getTriggerCopies?.(state, perm, 'upkeep', bfId, cardOwnerId, lm) ?? 1;
    for (let ci = 0; ci < copies; ci++) {
      const rep = applyCounterReplacements(state, bfId, '+1/+1', 1, 'effect', { actingPlayerId: cardOwnerId });
      if (rep.finalAmount > 0) {
        perm.counters['+1/+1'] = (perm.counters['+1/+1'] ?? 0) + rep.finalAmount;
        events.push(`Laelia, the Blade Reforged gets +1/+1 counter (card exiled from ${fromZone}).`);
      }
    }
  }
}

/** Fire `End-Blaze Epiphany` delayed death trigger when a watched creature dies this turn. */
export function checkF2EndBlazeDeathTrigger(
  state: GameState,
  deadCard: CardInstance,
  events: string[]
): void {
  const watchVal = getInternalTagValue(deadCard, 'end_blaze_watch');
  if (!watchVal) return;
  removeInternalTag(deadCard, 'end_blaze_watch');
  const [casterId, turnStr] = watchVal.split('@');
  if (!casterId || turnStr !== String(state.turnNumber)) return;
  const power = Math.max(0, deadCard.lastKnownInfo?.power ?? parseStatNumber(deadCard.card.power));
  if (power <= 0) return;
  const lib = state.zones.libraries[casterId] ?? [];
  const exiled: CardInstance[] = [];
  const batchKeys = new Set<string>();
  for (let i = 0; i < power && lib.length > 0; i++) {
    const topId = lib[0];
    const c = state.cards[topId];
    if (!c) break;
    moveCardToZone(state, topId, 'exile', { events, batchedGyLeaveKeys: batchKeys });
    fireF2ExileFromLibOrGyTriggers(state, casterId, 'library', events, batchKeys);
    exiled.push(c);
  }
  if (exiled.length > 0) {
    // Choose highest-value playable card from among exiled cards (until end of caster's next turn)
    const chosen = [...exiled].sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
    const expTurn = computeEndOfNextTurnForPlayer(state, casterId);
    setInternalTag(chosen, 'impulse_playable', `${casterId}@${expTurn}`);
    events.push(
      `End-Blaze Epiphany exiles ${exiled.length} card(s); ${chosen.card.name} may be played until the end of your next turn.`
    );
  }
}

/** Fire `Surge to Victory` combat damage trigger (copy exiled instant/sorcery and cast copy without paying mana cost). */
export function fireF2SurgeToVictoryTrigger(
  state: GameState,
  attackerControllerId: string,
  events: string[]
): void {
  const anchor = getStablePlayerTagAnchor(state, attackerControllerId);
  if (!anchor) return;
  const surgeRaw = getInternalTagValue(anchor, 'surge_to_victory');
  if (!surgeRaw) return;
  const [exiledId, turnStr] = surgeRaw.split('@');
  if (!exiledId || turnStr !== String(state.turnNumber)) return;
  const exiledCard = state.cards[exiledId];
  if (!exiledCard || exiledCard.zone !== 'exile') return;
  if (state.stack.length > 40) return;
  const legality = f2RuntimeHooks.checkFreeCastLegality?.(state, attackerControllerId, exiledCard);
  if (legality && !legality.allowed) {
    events.push(`Surge to Victory cannot cast copy of ${exiledCard.card.name} (cast restricted or no legal targets).`);
    return;
  }
  const compiled = compileCard(exiledCard.card);
  const resEffs = compiled.effects.filter((e) => e.timing === 'spell_resolution');
  const copyStackItem: StackItem = {
    id: `stk_surge_copy_${state.actionSequence}_${state.stack.length + 1}_${exiledId}`,
    kind: 'spell',
    sourceInstanceId: '',
    isCopy: true,
    controllerId: attackerControllerId,
    cardName: exiledCard.card.name,
    card: exiledCard.card,
    abilityText: `Surge to Victory copy of ${exiledCard.card.name}`,
    targets: legality?.targets ? legality.targets.map((t) => ({ ...t })) : [],
    automationTier: compiled.tier,
    compiledEffects: resEffs.length > 0 ? resEffs : compiled.effects,
    createdAtTurn: state.turnNumber,
  };
  state.stack.push(copyStackItem);
  f2RuntimeHooks.recordSpellCast?.(state, attackerControllerId, exiledCard.card);
  f2RuntimeHooks.fireSpellCastTriggers?.(state, attackerControllerId, exiledCard, events);
  events.push(`Surge to Victory copies ${exiledCard.card.name} and casts it without paying its mana cost.`);
}

/** Fire `Emberwilde Captain` trigger when an opponent attacks the monarch (once per combat declaration). */
export function fireF2EmberwildeCaptainTrigger(
  state: GameState,
  attackingPlayerId: string,
  defendingPlayerIds: Set<string>,
  events: string[]
): void {
  const monarchId =
    (state as GameState & { monarchPlayerId?: string | null }).monarchPlayerId ?? null;
  if (!monarchId || monarchId === attackingPlayerId || !defendingPlayerIds.has(monarchId)) return;
  const lm = hasActiveLayerEffects(state) ? evaluateContinuousEffects(state, { battlefieldOnly: true }) : null;
  for (const bfId of state.zones.battlefield) {
    const perm = state.cards[bfId];
    if (!perm || isPhasedOut(perm) || perm.faceDown || perm.controllerId !== monarchId) continue;
    if (lm?.[bfId]?.abilitiesRemoved) continue;
    if ((lm?.[bfId]?.activeName ?? perm.card.name).trim().toLowerCase() !== 'emberwilde captain') continue;
    const copies = f2RuntimeHooks.getTriggerCopies?.(state, perm, 'attacks', bfId, monarchId, lm) ?? 1;
    for (let ci = 0; ci < copies && state.stack.length <= 40; ci++) {
      const eff: CompiledCardEffect = {
        id: `f2_emberwilde_dmg_${state.actionSequence}_${bfId}`,
        timing: 'triggered',
        actions: [sh('f2:emberwilde_captain_dmg')],
        description: 'Whenever an opponent attacks you while you are the monarch, Emberwilde Captain deals damage to that player equal to the number of cards in their hand.',
        tier: 'scripted',
      };
      state.stack.push({
        id: `stk_f2_emberwilde_${state.actionSequence}_${state.stack.length + 1}_${bfId}${ci > 0 ? `_d${ci}` : ''}`,
        kind: 'triggered_ability',
        sourceInstanceId: bfId,
        controllerId: monarchId,
        cardName: perm.card.name,
        card: perm.card,
        abilityText: eff.description,
        targets: [{ type: 'player', playerId: attackingPlayerId }],
        automationTier: 'scripted',
        compiledEffects: [eff],
        createdAtTurn: state.turnNumber,
      });
    }
    events.push(`Emberwilde Captain triggers against ${attackingPlayerId}.`);
  }
}

/** Fire `Interceptor, Shadow's Hound` graveyard trigger when attacking with one or more legendary creatures. */
export function fireF2InterceptorGyAttackTrigger(
  state: GameState,
  attackingPlayerId: string,
  attackingLegendaryCount: number,
  primaryDefendingPlayerId: string | undefined,
  events: string[]
): void {
  if (attackingLegendaryCount <= 0 || !primaryDefendingPlayerId) return;
  const gy = state.zones.graveyards[attackingPlayerId] ?? [];
  for (const gid of gy) {
    const gc = state.cards[gid];
    if (!gc || gc.card.name.trim().toLowerCase() !== "interceptor, shadow's hound") continue;
    if (state.stack.length > 40) continue;
    const eff: CompiledCardEffect = {
      id: `f2_interceptor_gy_${state.actionSequence}_${gid}`,
      timing: 'triggered',
      actions: [sh('f2:interceptor_gy_return')],
      description: 'Whenever you attack with one or more legendary creatures, you may pay {2}{B}. If you do, return Interceptor from your graveyard to the battlefield tapped and attacking.',
      tier: 'scripted',
    };
    state.stack.push({
      id: `stk_f2_interceptor_${state.actionSequence}_${state.stack.length + 1}_${gid}`,
      kind: 'triggered_ability',
      sourceInstanceId: gid,
      controllerId: attackingPlayerId,
      cardName: gc.card.name,
      card: gc.card,
      abilityText: eff.description,
      targets: [{ type: 'player', playerId: primaryDefendingPlayerId }],
      automationTier: 'scripted',
      compiledEffects: [eff],
      createdAtTurn: state.turnNumber,
    });
    events.push("Interceptor, Shadow's Hound graveyard trigger goes on the stack.");
  }
}

// ============================================================================
// Main Wave F2 `f2:*` Scripted Handler Dispatcher
// ============================================================================

export function executeFdtomlinWaveF2Handler(
  state: GameState,
  scriptId: string,
  stackItem: StackItem,
  events: string[],
  cb: ExtendedRuntimeCallbacks
): boolean {
  if (!scriptId.startsWith('f2:')) return false;

  const controllerId = stackItem.controllerId;
  const controller = state.players.find((p) => p.id === controllerId);
  if (!controller) return true;
  const selfInst = state.cards[stackItem.sourceInstanceId];
  const lm = hasActiveLayerEffects(state) ? evaluateContinuousEffects(state, { battlefieldOnly: true }) : null;

  switch (scriptId) {
    // ---- SPELLS & ADVENTURES ----

    case 'f2:aphotic_wisps': {
      const target = pickTargetPermanentF2(
        state,
        stackItem.targets,
        controllerId,
        (c) => lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber),
        false
      );
      if (target) {
        setInternalTag(target, 'color_override_eot', `B@${state.turnNumber}`);
        addTempKeywordF2(state, target, 'Fear');
        events.push(`${target.card.name} becomes black and gains fear until end of turn.`);
      }
      cb.drawCards(state, controllerId, 1, events);
      return true;
    }

    case 'f2:niveous_wisps': {
      const target = pickTargetPermanentF2(
        state,
        stackItem.targets,
        controllerId,
        (c) => lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber),
        true
      );
      if (target) {
        setInternalTag(target, 'color_override_eot', `W@${state.turnNumber}`);
        const wasUntapped = !target.tapped;
        target.tapped = true;
        if (wasUntapped && target.controllerId !== controllerId) {
          cb.onTapOpponentCreature?.(state, controllerId, target.instanceId, events);
        }
        events.push(`${target.card.name} becomes white until end of turn and is tapped.`);
      }
      cb.drawCards(state, controllerId, 1, events);
      return true;
    }

    case 'f2:blessed_breath': {
      const target = pickTargetPermanentF2(
        state,
        stackItem.targets,
        controllerId,
        (c) =>
          c.controllerId === controllerId &&
          (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)),
        false
      );
      if (target) {
        // Choose most relevant color from opposing spells on stack or opposing creatures on board
        const colorNameMap: Record<ManaColor, string> = {
          W: 'white',
          U: 'blue',
          B: 'black',
          R: 'red',
          G: 'green',
          C: 'colorless',
        };
        let chosenColor: ManaColor = 'B';
        const oppStackSpell = [...state.stack].reverse().find((s) => s.controllerId !== controllerId && s.card?.colors?.length);
        if (oppStackSpell?.card?.colors?.length) {
          chosenColor = oppStackSpell.card.colors.find((c) => WUBRG.includes(c)) ?? 'B';
        } else {
          const oppCrea = state.zones.battlefield
            .map((id) => state.cards[id])
            .find((c) => c && !isPhasedOut(c) && c.controllerId !== controllerId && isActiveCreature(c, state.turnNumber) && c.card.colors.length > 0);
          if (oppCrea) {
            chosenColor = oppCrea.card.colors.find((c) => WUBRG.includes(c)) ?? 'B';
          }
        }
        const protKw = `Protection from ${colorNameMap[chosenColor]}`;
        addTempKeywordF2(state, target, protKw);
        events.push(`${target.card.name} gains ${protKw} until end of turn.`);
      }
      return true;
    }

    case 'f2:consuming_tide': {
      const keptIds = new Set<string>();
      for (const p of state.players) {
        if (p.eliminated) continue;
        const ownNonlands = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter(
            (c): c is CardInstance =>
              Boolean(
                c &&
                  !isPhasedOut(c) &&
                  c.controllerId === p.id &&
                  !(lm?.[c.instanceId]?.isLand ?? isActiveLand(c))
              )
          );
        if (ownNonlands.length === 0) continue;
        // Prefer explicit chosen target for controller, otherwise highest-value permanent (commander / highest MV+P)
        let chosen: CardInstance | undefined;
        if (p.id === controllerId) {
          const explicit = stackItem.targets.find(
            (t): t is { type: 'card'; instanceId: string } =>
              t.type === 'card' && ownNonlands.some((o) => o.instanceId === t.instanceId)
          );
          if (explicit) chosen = state.cards[explicit.instanceId];
        }
        if (!chosen) {
          chosen = [...ownNonlands].sort((a, b) => {
            const sa = (a.isCommander ? 100 : 0) + (a.card.cmc ?? 0) * 3 + (getEffectivePowerToughness(state, a.instanceId, lm)?.power ?? 0);
            const sb = (b.isCommander ? 100 : 0) + (b.card.cmc ?? 0) * 3 + (getEffectivePowerToughness(state, b.instanceId, lm)?.power ?? 0);
            return sb - sa;
          })[0];
        }
        if (chosen) keptIds.add(chosen.instanceId);
      }
      let bounced = 0;
      for (const id of [...state.zones.battlefield]) {
        if (keptIds.has(id)) continue;
        const c = state.cards[id];
        if (!c || isPhasedOut(c)) continue;
        if (lm?.[id]?.isLand ?? isActiveLand(c)) continue;
        moveCardToZone(state, id, 'hand', { events });
        bounced += 1;
      }
      const myHandSize = (state.zones.hands[controllerId] ?? []).length;
      let drawCount = 0;
      for (const p of state.players) {
        if (p.id === controllerId || p.eliminated) continue;
        if ((state.zones.hands[p.id] ?? []).length > myHandSize) drawCount += 1;
      }
      events.push(`Consuming Tide bounces ${bounced} nonland permanent(s).`);
      if (drawCount > 0) {
        cb.drawCards(state, controllerId, drawCount, events);
      }
      return true;
    }

    case 'f2:dusk_dawn': {
      const isDawn =
        stackItem.cardName.trim().toLowerCase() === 'dawn' ||
        Boolean(
          selfInst &&
            (getInternalTagValue(selfInst, 'aftermath_cast') === '1' ||
              selfInst.activeFaceIndex === 1)
        );
      if (isDawn) {
        const gy = [...(state.zones.graveyards[controllerId] ?? [])];
        let returned = 0;
        for (const gid of gy) {
          const gc = state.cards[gid];
          if (!gc || !isCreature(gc.card)) continue;
          const pow = parseStatNumber(gc.card.power);
          if (pow <= 2) {
            moveCardToZone(state, gid, 'hand', { events });
            returned += 1;
          }
        }
        events.push(`Dawn returns ${returned} creature card(s) with power 2 or less from graveyard to hand.`);
      } else {
        const toDestroy: CardInstance[] = [];
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c)) continue;
          if (!(lm?.[id]?.isCreature ?? isActiveCreature(c, state.turnNumber))) continue;
          const pt = getEffectivePowerToughness(state, id, lm);
          if (pt && pt.power >= 3) {
            const kws = getEffectiveKeywords(state, id, lm);
            if (!hasKeyword(kws, 'indestructible')) {
              toDestroy.push(c);
            }
          }
        }
        for (const c of toDestroy) {
          const prevFace = c.activeFaceIndex ?? 0;
          moveCardToZone(state, c.instanceId, 'graveyard', {
            events,
            onDied: (deadId, deadCtrl, pf) =>
              cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: pf ?? prevFace }, events),
          });
        }
        events.push(`Dusk destroys ${toDestroy.length} creature(s) with power 3 or greater.`);
      }
      return true;
    }

    case 'f2:emerias_call': {
      const created = spawnF2Tokens(
        state,
        controllerId,
        {
          count: 2,
          name: 'Angel Warrior',
          power: 4,
          toughness: 4,
          colors: ['W'],
          typeLine: 'Token Creature — Angel Warrior',
          keywords: ['Flying'],
        },
        events,
        cb
      );
      const createdIds = new Set(created.map((t) => t.instanceId));
      const postLm = hasActiveLayerEffects(state) ? evaluateContinuousEffects(state, { battlefieldOnly: true }) : null;
      let buffed = 0;
      for (const id of state.zones.battlefield) {
        if (createdIds.has(id)) continue;
        const c = state.cards[id];
        if (!c || isPhasedOut(c) || c.controllerId !== controllerId) continue;
        if (!(postLm?.[id]?.isCreature ?? isActiveCreature(c, state.turnNumber))) continue;
        if (hasBattlefieldCreatureSubtype(state, c, 'angel', postLm)) continue;
        setInternalTag(
          c,
          'indestructible_until_next_turn',
          `${controllerId}@${state.turnNumber}@${state.turnNumber}:${state.actionSequence}`
        );
        buffed += 1;
      }
      events.push(`Emeria's Call creates ${created.length} 4/4 Angel Warrior token(s) and grants indestructible to ${buffed} non-Angel creature(s) until your next turn.`);
      return true;
    }

    case 'f2:end_blaze_epiphany': {
      const x = Math.max(0, stackItem.xValue ?? 0);
      const target = pickTargetPermanentF2(
        state,
        stackItem.targets,
        controllerId,
        (c) => lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber),
        true
      );
      if (target) {
        setInternalTag(target, 'end_blaze_watch', `${controllerId}@${state.turnNumber}`);
        if (x > 0) {
          dealNoncombatDamageToPermF2(state, stackItem.sourceInstanceId || null, target, x, cb, events);
        }
        events.push(`End-Blaze Epiphany deals ${x} damage to ${target.card.name}.`);
      }
      return true;
    }

    case 'f2:faebloom_trick': {
      const created = spawnF2Tokens(
        state,
        controllerId,
        {
          count: 2,
          name: 'Faerie',
          power: 1,
          toughness: 1,
          colors: ['U'],
          typeLine: 'Token Creature — Faerie',
          keywords: ['Flying'],
        },
        events,
        cb
      );
      if (created.length > 0) {
        const oppCrea = pickTargetPermanentF2(
          state,
          stackItem.targets,
          controllerId,
          (c) =>
            c.controllerId !== controllerId &&
            (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)),
          true
        );
        if (oppCrea) {
          const wasUntapped = !oppCrea.tapped;
          oppCrea.tapped = true;
          if (wasUntapped) {
            cb.onTapOpponentCreature?.(state, controllerId, oppCrea.instanceId, events);
          }
          events.push(`Faebloom Trick creates ${created.length} Faerie token(s) and taps ${oppCrea.card.name}.`);
        }
      }
      return true;
    }

    case 'f2:final_showdown': {
      const modes = stackItem.chosenModes && stackItem.chosenModes.length > 0 ? stackItem.chosenModes : [0];
      const mode0Seq = state.actionSequence;
      // Execute chosen Spree modes in printed order (0 -> 1 -> 2) with exact CR 613.7 creation timestamps!
      if (modes.includes(0)) {
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c)) continue;
          if (!(lm?.[id]?.isCreature ?? isActiveCreature(c, state.turnNumber))) continue;
          if ((c.tempGrantedKeywords?.length ?? 0) > 0 && c.counters['__temp_kw_turn'] === undefined) {
            c.counters['__temp_kw_turn'] = state.turnNumber;
            c.counters['__temp_kw_seq'] = Math.max(0, state.actionSequence - 1);
          }
          setInternalTag(c, 'abilities_removed_eot', `${state.turnNumber}:${mode0Seq}`);
        }
        events.push('Final Showdown: All creatures lose all abilities until end of turn.');
      }
      if (modes.includes(1)) {
        const ownCrea =
          stackItem.targets
            .filter((t): t is { type: 'card'; instanceId: string } => t.type === 'card')
            .map((t) => state.cards[t.instanceId])
            .find((c) => c && c.zone === 'battlefield' && !isPhasedOut(c) && c.controllerId === controllerId && isActiveCreature(c, state.turnNumber)) ??
          state.zones.battlefield
            .map((id) => state.cards[id])
            .filter((c): c is CardInstance => Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && isActiveCreature(c, state.turnNumber)))
            .sort((a, b) => (b.isCommander ? 100 : 0) + (b.card.cmc ?? 0) - ((a.isCommander ? 100 : 0) + (a.card.cmc ?? 0)))[0];
        if (ownCrea) {
          setInternalTag(ownCrea, 'indestructible_eot', `${state.turnNumber}:${mode0Seq + 0.5}`);
          events.push(`Final Showdown: ${ownCrea.card.name} gains indestructible until end of turn.`);
        }
      }
      if (modes.includes(2)) {
        const postLm = evaluateContinuousEffects(state, { battlefieldOnly: true });
        const toDestroy: CardInstance[] = [];
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c)) continue;
          if (!(postLm[id]?.isCreature ?? isActiveCreature(c, state.turnNumber))) continue;
          const kws = getEffectiveKeywords(state, id, postLm);
          if (!hasKeyword(kws, 'indestructible')) {
            toDestroy.push(c);
          }
        }
        for (const c of toDestroy) {
          const prevFace = c.activeFaceIndex ?? 0;
          moveCardToZone(state, c.instanceId, 'graveyard', {
            events,
            onDied: (deadId, deadCtrl, pf) =>
              cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: pf ?? prevFace }, events),
          });
        }
        events.push(`Final Showdown destroys ${toDestroy.length} creature(s).`);
      }
      return true;
    }

    case 'f2:fury_storm_cast': {
      let cmdCasts = 0;
      for (const cmdId of controller.commanders) {
        cmdCasts += Math.floor((controller.commanderTax[cmdId] ?? 0) / 2);
      }
      if (cmdCasts > 0 && selfInst) {
        const resEff = compileCard(selfInst.card).effects.filter((e) => e.timing === 'spell_resolution');
        for (let i = 0; i < cmdCasts && state.stack.length <= 40; i++) {
          state.stack.push({
            id: `stk_furystorm_copy_${state.actionSequence}_${state.stack.length + 1}_${i}`,
            kind: 'spell',
            sourceInstanceId: '',
            isCopy: true,
            controllerId,
            cardName: selfInst.card.name,
            card: selfInst.card,
            abilityText: `Fury Storm copy #${i + 1}`,
            targets: stackItem.targets.map((t) => ({ ...t })),
            automationTier: 'scripted',
            compiledEffects: resEff,
            createdAtTurn: state.turnNumber,
          });
        }
        events.push(`Fury Storm creates ${cmdCasts} cop${cmdCasts === 1 ? 'y' : 'ies'} of itself.`);
      }
      return true;
    }

    case 'f2:fury_storm_resolve': {
      const targetStackRef = stackItem.targets.find((t): t is { type: 'stack'; stackItemId: string } => t.type === 'stack');
      const targetSpell =
        (targetStackRef ? state.stack.find((s) => s.id === targetStackRef.stackItemId) : undefined) ??
        [...state.stack]
          .reverse()
          .find((s) => s.id !== stackItem.id && isStackSpellInstantOrSorcery(state, s));
      if (targetSpell && targetSpell.card && isStackSpellInstantOrSorcery(state, targetSpell)) {
        const compiled = compileCard(targetSpell.card);
        const resEff = targetSpell.compiledEffects ?? compiled.effects.filter((e) => e.timing === 'spell_resolution');
        state.stack.push({
          id: `stk_f2_spellcopy_${state.actionSequence}_${state.stack.length + 1}`,
          kind: 'spell',
          sourceInstanceId: '',
          isCopy: true,
          controllerId,
          cardName: targetSpell.cardName,
          card: targetSpell.card,
          abilityText: `Copy of ${targetSpell.cardName} (Fury Storm)`,
          targets: targetSpell.targets.map((t) => ({ ...t })),
          chosenModes: targetSpell.chosenModes ? [...targetSpell.chosenModes] : undefined,
          xValue: targetSpell.xValue,
          automationTier: targetSpell.automationTier,
          compiledEffects: resEff,
          createdAtTurn: state.turnNumber,
        });
        events.push(`Fury Storm copies ${targetSpell.cardName}.`);
      }
      return true;
    }

    case 'f2:judge_unworthy': {
      const target = pickTargetPermanentF2(
        state,
        stackItem.targets,
        controllerId,
        (c) => {
          const isAtk = state.combat.attackers.some((a) => a.attackerId === c.instanceId);
          const isBlk = state.combat.blockers.some((b) => b.blockerId === c.instanceId);
          return (isAtk || isBlk) && (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber));
        },
        true
      );
      const lib = state.zones.libraries[controllerId] ?? [];
      const scryCount = Math.min(3, lib.length);
      if (scryCount > 0) {
        // Smart scry 3: keep highest-MV card on top to maximize damage to target!
        const lookedIds = lib.splice(0, scryCount);
        lookedIds.sort((a, b) => (state.cards[b]?.card.cmc ?? 0) - (state.cards[a]?.card.cmc ?? 0));
        const bestTop = lookedIds.shift()!;
        lib.unshift(bestTop);
        for (const restId of lookedIds) lib.push(restId);
        fireF2ScryTriggers(state, controllerId, scryCount, events);
      }
      const topCard = lib.length > 0 ? state.cards[lib[0]] : undefined;
      if (topCard) {
        const dmg = Math.max(0, topCard.card.cmc ?? 0);
        if (target && dmg > 0) {
          dealNoncombatDamageToPermF2(state, stackItem.sourceInstanceId || null, target, dmg, cb, events);
        }
        const revealMsg = `Judge Unworthy reveals ${topCard.card.name} (MV ${dmg}) and deals ${dmg} damage to ${target?.card.name ?? 'target'}.`;
        events.push(revealMsg);
        appendLog(state, 'ability', revealMsg, { actorPlayerId: controllerId, cardName: topCard.card.name });
      }
      return true;
    }

    case 'f2:karametras_blessing': {
      const target = pickTargetPermanentF2(
        state,
        stackItem.targets,
        controllerId,
        (c) => lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber),
        false
      );
      if (target) {
        target.tempPowerMod += 2;
        target.tempToughnessMod += 2;
        const isEnchCrea = lm?.[target.instanceId]?.isEnchantment ?? isEnchantment(target.card);
        const isEnchanted = state.zones.battlefield.some((bid) => {
          const att = state.cards[bid];
          return Boolean(att && !isPhasedOut(att) && att.attachedTo === target.instanceId && isAura(att.card));
        });
        if (isEnchCrea || isEnchanted) {
          addTempKeywordF2(state, target, 'Hexproof');
          addTempKeywordF2(state, target, 'Indestructible');
          events.push(`Karametra's Blessing gives ${target.card.name} +2/+2, hexproof, and indestructible until end of turn.`);
        } else {
          events.push(`Karametra's Blessing gives ${target.card.name} +2/+2 until end of turn.`);
        }
      }
      return true;
    }

    case 'f2:lofty_denial': {
      const targetStackRef = stackItem.targets.find((t): t is { type: 'stack'; stackItemId: string } => t.type === 'stack');
      const targetIdx = targetStackRef
        ? state.stack.findIndex((s) => s.id === targetStackRef.stackItemId)
        : (() => {
            for (let i = state.stack.length - 1; i >= 0; i--) {
              if (state.stack[i].id !== stackItem.id && state.stack[i].kind === 'spell') return i;
            }
            return -1;
          })();
      if (targetIdx < 0) return true;
      const targetSpell = state.stack[targetIdx];
      const controlsFlier = state.zones.battlefield.some((id) => {
        const c = state.cards[id];
        if (!c || isPhasedOut(c) || c.controllerId !== controllerId) return false;
        if (!(lm?.[id]?.isCreature ?? isActiveCreature(c, state.turnNumber))) return false;
        return hasKeyword(getEffectiveKeywords(state, id, lm), 'flying');
      });
      const taxAmount = controlsFlier ? 4 : 1;
      const taxCost = parseManaCost(`{${taxAmount}}`);
      const targetPlayer = state.players.find((p) => p.id === targetSpell.controllerId);
      let paid = false;
      if (targetPlayer && !f2RuntimeHooks.isSpellUncounterable?.(state, targetSpell)) {
        if (executeAutoTapAndPayF2(state, targetPlayer, taxCost, lm)) {
          paid = true;
          events.push(`${targetPlayer.name} pays {${taxAmount}} for Lofty Denial.`);
        }
      }
      if (!paid) {
        counterStackSpellF2(state, targetIdx, 'Lofty Denial', controllerId, cb, events);
      }
      return true;
    }

    case 'f2:muddle_counter': {
      const targetStackRef = stackItem.targets.find((t): t is { type: 'stack'; stackItemId: string } => t.type === 'stack');
      const targetIdx = targetStackRef
        ? state.stack.findIndex(
            (s) => s.id === targetStackRef.stackItemId && isStackSpellInstantOrSorcery(state, s)
          )
        : (() => {
            for (let i = state.stack.length - 1; i >= 0; i--) {
              const s = state.stack[i];
              if (s.id !== stackItem.id && isStackSpellInstantOrSorcery(state, s)) {
                return i;
              }
            }
            return -1;
          })();
      if (targetIdx >= 0) {
        counterStackSpellF2(state, targetIdx, 'Muddle the Mixture', controllerId, cb, events);
      }
      return true;
    }

    case 'f2:peppersmoke': {
      const target = pickTargetPermanentF2(
        state,
        stackItem.targets,
        controllerId,
        (c) => lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber),
        true
      );
      if (target) {
        target.tempPowerMod -= 1;
        target.tempToughnessMod -= 1;
        events.push(`Peppersmoke gives ${target.card.name} -1/-1 until end of turn.`);
      }
      const controlsFaerie = state.zones.battlefield.some((id) => {
        const c = state.cards[id];
        return Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && hasBattlefieldCreatureSubtype(state, c, 'faerie', lm));
      });
      if (controlsFaerie) {
        cb.drawCards(state, controllerId, 1, events);
      }
      return true;
    }

    case 'f2:phyrexian_purge': {
      const explicitTargets = stackItem.targets
        .filter((t): t is { type: 'card'; instanceId: string } => t.type === 'card')
        .map((t) => state.cards[t.instanceId])
        .filter(
          (c): c is CardInstance =>
            Boolean(
              c &&
                c.zone === 'battlefield' &&
                !isPhasedOut(c) &&
                (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)) &&
                canTargetPermanent(state, c.instanceId, controllerId, lm)
            )
        );
      let destroyed = 0;
      for (const tgt of explicitTargets) {
        const kws = getEffectiveKeywords(state, tgt.instanceId, lm);
        if (hasKeyword(kws, 'indestructible')) continue;
        const prevFace = tgt.activeFaceIndex ?? 0;
        moveCardToZone(state, tgt.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl, pf) =>
            cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: pf ?? prevFace }, events),
        });
        destroyed += 1;
      }
      events.push(`Phyrexian Purge destroys ${destroyed} creature(s).`);
      return true;
    }

    case 'f2:rejoin_the_fight': {
      const lib = state.zones.libraries[controllerId] ?? [];
      const milled = Math.min(3, lib.length);
      for (let i = 0; i < milled; i++) {
        const cid = lib[0];
        if (cid) moveCardToZone(state, cid, 'graveyard', { events });
      }
      const chosenIds = new Set<string>();
      const myIdx = state.players.findIndex((p) => p.id === controllerId);
      const nPlayers = state.players.length;
      for (let offset = 1; offset < nPlayers; offset++) {
        const opp = state.players[(myIdx + offset) % nPlayers];
        if (!opp || opp.eliminated) continue;
        const gyCreatures = (state.zones.graveyards[controllerId] ?? [])
          .filter((gid) => !chosenIds.has(gid))
          .map((gid) => state.cards[gid])
          .filter((c): c is CardInstance => Boolean(c && isCreature(c.card)));
        if (gyCreatures.length === 0) break;
        // Opponent chooses the weakest (lowest MV) unchosen creature card in your graveyard
        gyCreatures.sort((a, b) => (a.card.cmc ?? 0) - (b.card.cmc ?? 0));
        chosenIds.add(gyCreatures[0].instanceId);
      }
      let returned = 0;
      for (const gid of chosenIds) {
        const gc = state.cards[gid];
        if (!gc || gc.zone !== 'graveyard') continue;
        gc.controllerId = controllerId;
        const enterTapped = evaluateEnteredTapped(state, gid).entersTapped;
        moveCardToZone(state, gid, 'battlefield', {
          toOwnerId: controllerId,
          tapped: enterTapped,
          events,
          onEnteredBattlefield: (enteredId) => {
            cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
          },
        });
        returned += 1;
      }
      events.push(`Rejoin the Fight mills ${milled} and returns ${returned} creature(s) to the battlefield.`);
      return true;
    }

    case 'f2:render_silent': {
      const targetStackRef = stackItem.targets.find((t): t is { type: 'stack'; stackItemId: string } => t.type === 'stack');
      const targetIdx = targetStackRef
        ? state.stack.findIndex((s) => s.id === targetStackRef.stackItemId)
        : (() => {
            for (let i = state.stack.length - 1; i >= 0; i--) {
              if (state.stack[i].id !== stackItem.id && state.stack[i].kind === 'spell') return i;
            }
            return -1;
          })();
      if (targetIdx >= 0) {
        const targetSpell = state.stack[targetIdx];
        const silencedPlayerId = targetSpell.controllerId;
        counterStackSpellF2(state, targetIdx, 'Render Silent', controllerId, cb, events);
        // CR 609.3: Even if target spell can't be countered, its controller STILL can't cast spells this turn!
        const anchor = getStablePlayerTagAnchor(state, silencedPlayerId);
        if (anchor) {
          setInternalTag(anchor, 'player_cant_cast_turn', `${silencedPlayerId}@${state.turnNumber}`);
        }
        events.push(`Render Silent: ${silencedPlayerId} can't cast spells this turn.`);
      }
      return true;
    }

    case 'f2:return_upon_the_tide': {
      const gy = state.zones.graveyards[controllerId] ?? [];
      const explicitRef = stackItem.targets.find(
        (t): t is { type: 'card'; instanceId: string } =>
          t.type === 'card' && gy.includes(t.instanceId) && Boolean(state.cards[t.instanceId] && isCreature(state.cards[t.instanceId].card))
      );
      const targetCard =
        (explicitRef ? state.cards[explicitRef.instanceId] : undefined) ??
        gy
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && isCreature(c.card)))
          .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
      if (targetCard) {
        targetCard.controllerId = controllerId;
        const enterTapped = evaluateEnteredTapped(state, targetCard.instanceId).entersTapped;
        moveCardToZone(state, targetCard.instanceId, 'battlefield', {
          toOwnerId: controllerId,
          tapped: enterTapped,
          events,
          onEnteredBattlefield: (enteredId) => {
            cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
          },
        });
        const isElf = hasBattlefieldCreatureSubtype(state, targetCard, 'elf');
        if (isElf) {
          spawnF2Tokens(
            state,
            controllerId,
            {
              count: 2,
              name: 'Elf Warrior',
              power: 1,
              toughness: 1,
              colors: ['G'],
              typeLine: 'Token Creature — Elf Warrior',
            },
            events,
            cb
          );
          events.push(`Return Upon the Tide returns ${targetCard.card.name} (Elf) and creates two 1/1 Elf Warrior tokens.`);
        } else {
          events.push(`Return Upon the Tide returns ${targetCard.card.name} to the battlefield.`);
        }
      }
      return true;
    }

    case 'f2:riot_control': {
      let oppCreatures = 0;
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (!c || isPhasedOut(c) || c.controllerId === controllerId) continue;
        if (lm?.[id]?.isCreature ?? isActiveCreature(c, state.turnNumber)) oppCreatures += 1;
      }
      if (oppCreatures > 0) {
        gainLifeF2(state, controller, oppCreatures, cb, events);
      }
      const anchor = getStablePlayerTagAnchor(state, controllerId);
      if (anchor) {
        setInternalTag(anchor, 'prevent_all_dmg_player_turn', `${controllerId}@${state.turnNumber}`);
      }
      events.push(`Riot Control: ${controller.name} gains ${oppCreatures} life and prevents all damage to them this turn.`);
      return true;
    }

    case 'f2:snort': {
      const oppWhoWheeled: PlayerState[] = [];
      for (const p of state.players) {
        if (p.eliminated) continue;
        const hand = [...(state.zones.hands[p.id] ?? [])];
        const wantsWheel = p.id === controllerId || (hand.length <= 3 && p.life > 5);
        if (!wantsWheel) continue;
        for (const hid of hand) {
          moveCardToZone(state, hid, 'graveyard', { events });
          emitF2Trigger(cb, state, 'discard', { actorPlayerId: p.id, sourceInstanceId: hid }, events);
        }
        cb.drawCards(state, p.id, 5, events);
        if (p.id !== controllerId) oppWhoWheeled.push(p);
      }
      for (const opp of oppWhoWheeled) {
        dealNoncombatDamageToPlayerF2(state, stackItem.sourceInstanceId || null, controllerId, opp, 5, cb, events);
      }
      events.push(`Snort wheels and deals 5 damage to ${oppWhoWheeled.length} opponent(s).`);
      return true;
    }

    case 'f2:surge_to_victory': {
      const gy = state.zones.graveyards[controllerId] ?? [];
      const explicitRef = stackItem.targets.find(
        (t): t is { type: 'card'; instanceId: string } =>
          t.type === 'card' &&
          gy.includes(t.instanceId) &&
          Boolean(state.cards[t.instanceId] && (isInstant(state.cards[t.instanceId].card) || isSorcery(state.cards[t.instanceId].card)))
      );
      const chosenCard =
        (explicitRef ? state.cards[explicitRef.instanceId] : undefined) ??
        gy
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && (isInstant(c.card) || isSorcery(c.card))))
          .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
      if (chosenCard) {
        const mv = Math.max(0, chosenCard.card.cmc ?? 0);
        const batchKeys = new Set<string>();
        moveCardToZone(state, chosenCard.instanceId, 'exile', { events, batchedGyLeaveKeys: batchKeys });
        fireF2ExileFromLibOrGyTriggers(state, controllerId, 'graveyard', events, batchKeys);
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.controllerId !== controllerId) continue;
          if (lm?.[id]?.isCreature ?? isActiveCreature(c, state.turnNumber)) {
            c.tempPowerMod += mv;
          }
        }
        const anchor = getStablePlayerTagAnchor(state, controllerId);
        if (anchor) {
          setInternalTag(anchor, 'surge_to_victory', `${chosenCard.instanceId}@${state.turnNumber}`);
        }
        events.push(`Surge to Victory exiles ${chosenCard.card.name} (MV ${mv}); your creatures get +${mv}/+0 until end of turn.`);
      }
      return true;
    }

    case 'f2:take_the_bait': {
      const anchor = getStablePlayerTagAnchor(state, controllerId);
      if (anchor) {
        setInternalTag(anchor, 'prevent_combat_dmg_player_pws_turn', `${controllerId}@${state.turnNumber}`);
      }
      for (const atk of state.combat.attackers) {
        const c = state.cards[atk.attackerId];
        if (!c || c.zone !== 'battlefield') continue;
        c.tapped = false;
        goadPermanentF2(state, c.instanceId, controllerId, events);
      }
      const activePlayer = state.players[state.activePlayerIndex];
      if (activePlayer) {
        scheduleExtraCombatF2(state, activePlayer.id, events, 'Take the Bait');
      }
      events.push(`Take the Bait prevents combat damage to ${controller.name} & their planeswalkers, untaps & goads all attackers, and adds an additional combat phase.`);
      return true;
    }

    case 'f2:tifas_limit_break': {
      const mode = stackItem.chosenModes?.[0] ?? 0;
      const target = pickTargetPermanentF2(
        state,
        stackItem.targets,
        controllerId,
        (c) => lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber),
        false
      );
      if (target) {
        const pt = getEffectivePowerToughness(state, target.instanceId, lm);
        const curP = pt?.power ?? 0;
        const curT = pt?.toughness ?? 0;
        if (mode === 2) {
          // Triple P/T => +2*P / +2*T
          target.tempPowerMod += curP * 2;
          target.tempToughnessMod += curT * 2;
          events.push(`Tifa's Limit Break (Final Heaven) triples ${target.card.name}'s P/T (+${curP * 2}/+${curT * 2}).`);
        } else if (mode === 1) {
          // Double P/T => +P / +T
          target.tempPowerMod += curP;
          target.tempToughnessMod += curT;
          events.push(`Tifa's Limit Break (Meteor Strikes) doubles ${target.card.name}'s P/T (+${curP}/+${curT}).`);
        } else {
          target.tempPowerMod += 2;
          target.tempToughnessMod += 2;
          events.push(`Tifa's Limit Break (Somersault) gives ${target.card.name} +2/+2 until end of turn.`);
        }
      }
      return true;
    }

    case 'f2:yip_yip': {
      const target = pickTargetPermanentF2(
        state,
        stackItem.targets,
        controllerId,
        (c) =>
          c.controllerId === controllerId &&
          (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)),
        false
      );
      if (target) {
        target.tempPowerMod += 2;
        target.tempToughnessMod += 2;
        if (hasBattlefieldCreatureSubtype(state, target, 'ally', lm)) {
          addTempKeywordF2(state, target, 'Flying');
          events.push(`Yip Yip! gives ${target.card.name} (Ally) +2/+2 and flying until end of turn.`);
        } else {
          events.push(`Yip Yip! gives ${target.card.name} +2/+2 until end of turn.`);
        }
      }
      return true;
    }

    // ---- 11 ADVENTURE SPELLS & CREATURE TRIGGERS ----

    case 'f2:aquatic_alchemist_trig': {
      if (selfInst && selfInst.zone === 'battlefield') {
        selfInst.tempPowerMod += 2;
        events.push(`${selfInst.card.name} gets +2/+0 until end of turn.`);
      }
      return true;
    }

    case 'f2:bubble_up': {
      const gy = state.zones.graveyards[controllerId] ?? [];
      const explicitRef = stackItem.targets.find(
        (t): t is { type: 'card'; instanceId: string } =>
          t.type === 'card' &&
          gy.includes(t.instanceId) &&
          Boolean(state.cards[t.instanceId] && (isInstant(state.cards[t.instanceId].card) || isSorcery(state.cards[t.instanceId].card)))
      );
      const chosen =
        (explicitRef ? state.cards[explicitRef.instanceId] : undefined) ??
        gy
          .map((id) => state.cards[id])
          .find((c) => c && (isInstant(c.card) || isSorcery(c.card)));
      if (chosen) {
        moveCardToZone(state, chosen.instanceId, 'library', { position: 'top', events });
        events.push(`Bubble Up puts ${chosen.card.name} on top of ${controller.name}'s library.`);
      }
      return true;
    }

    case 'f2:petty_theft': {
      const target = pickTargetPermanentF2(
        state,
        stackItem.targets,
        controllerId,
        (c) =>
          c.controllerId !== controllerId &&
          !(lm?.[c.instanceId]?.isLand ?? isActiveLand(c)),
        true
      );
      if (target) {
        moveCardToZone(state, target.instanceId, 'hand', { events });
        events.push(`Petty Theft returns ${target.card.name} to its owner's hand.`);
      }
      return true;
    }

    case 'f2:groves_bounty': {
      const x = Math.max(0, stackItem.xValue ?? 0);
      if (x <= 0) return true;
      const explicitTargets = stackItem.targets
        .filter((t): t is { type: 'card'; instanceId: string } => t.type === 'card')
        .map((t) => state.cards[t.instanceId])
        .filter(
          (c): c is CardInstance =>
            Boolean(
              c &&
                c.zone === 'battlefield' &&
                !isPhasedOut(c) &&
                c.controllerId === controllerId &&
                (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)) &&
                canTargetPermanent(state, c.instanceId, controllerId, lm)
            )
        );
      const recipients =
        explicitTargets.length > 0
          ? explicitTargets
          : stackItem.targets.length > 0
            ? []
            : state.zones.battlefield
                .map((id) => state.cards[id])
                .filter(
                  (c): c is CardInstance =>
                    Boolean(
                      c &&
                        !isPhasedOut(c) &&
                        c.controllerId === controllerId &&
                        (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)) &&
                        canTargetPermanent(state, c.instanceId, controllerId, lm)
                    )
                )
                .slice(0, 1);
      if (recipients.length > 0) {
        const base = Math.floor(x / recipients.length);
        let rem = x % recipients.length;
        for (const r of recipients) {
          const share = base + (rem > 0 ? 1 : 0);
          if (rem > 0) rem -= 1;
          if (share > 0) addCountersF2(state, r, '+1/+1', share, controllerId, cb, events);
        }
        events.push(`Grove's Bounty distributes ${x} +1/+1 counter(s) among ${recipients.length} creature(s).`);
      }
      return true;
    }

    case 'f2:illithid_harvester_etb': {
      const explicit = stackItem.targets
        .filter((t): t is { type: 'card'; instanceId: string } => t.type === 'card')
        .map((t) => state.cards[t.instanceId])
        .filter(
          (c): c is CardInstance =>
            Boolean(
              c &&
                c.zone === 'battlefield' &&
                !isPhasedOut(c) &&
                c.tapped &&
                !c.isToken &&
                !c.faceDown &&
                (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)) &&
                canTargetPermanent(state, c.instanceId, controllerId, lm)
            )
        );
      const targets =
        explicit.length > 0
          ? explicit
          : state.zones.battlefield
              .map((id) => state.cards[id])
              .filter(
                (c): c is CardInstance =>
                  Boolean(
                    c &&
                      !isPhasedOut(c) &&
                      c.controllerId !== controllerId &&
                      c.tapped &&
                      !c.isToken &&
                      !c.faceDown &&
                      (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)) &&
                      canTargetPermanent(state, c.instanceId, controllerId, lm)
                  )
              );
      for (const c of targets) {
        c.faceDown = true;
        c.revealedTo = undefined;
        removeInternalTag(c, 'revealed_to_all');
        setInternalTag(c, 'granted_subtypes', 'Horror');
        c.visibleToPlayerIds = [c.controllerId];
      }
      if (targets.length > 0) {
        events.push(`Illithid Harvester turns ${targets.length} tapped creature(s) face down as 2/2 Horrors.`);
      }
      return true;
    }

    case 'f2:plant_tadpoles': {
      const x = Math.max(0, stackItem.xValue ?? 0);
      if (x <= 0) return true;
      const explicit = stackItem.targets
        .filter((t): t is { type: 'card'; instanceId: string } => t.type === 'card')
        .map((t) => state.cards[t.instanceId])
        .filter(
          (c): c is CardInstance =>
            Boolean(
              c &&
                c.zone === 'battlefield' &&
                !isPhasedOut(c) &&
                (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)) &&
                canTargetPermanent(state, c.instanceId, controllerId, lm)
            )
        )
        .slice(0, x);
      const chosen =
        explicit.length > 0
          ? explicit
          : state.zones.battlefield
              .map((id) => state.cards[id])
              .filter(
                (c): c is CardInstance =>
                  Boolean(
                    c &&
                      !isPhasedOut(c) &&
                      c.controllerId !== controllerId &&
                      (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)) &&
                      canTargetPermanent(state, c.instanceId, controllerId, lm)
                  )
              )
              .sort((a, b) => (a.tapped ? 1 : 0) - (b.tapped ? 1 : 0))
              .slice(0, x);
      for (const c of chosen) {
        const wasUntapped = !c.tapped;
        c.tapped = true;
        c.cantUntapNextUntap = true;
        if (wasUntapped && c.controllerId !== controllerId) {
          cb.onTapOpponentCreature?.(state, controllerId, c.instanceId, events);
        }
      }
      events.push(`Plant Tadpoles taps and stun-locks ${chosen.length} creature(s).`);
      return true;
    }

    case 'f2:karvanista_attacks': {
      let buffed = 0;
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (!c || isPhasedOut(c) || c.controllerId !== controllerId) continue;
        if (!hasBattlefieldCreatureSubtype(state, c, 'human', lm)) continue;
        addCountersF2(state, c, '+1/+1', 1, controllerId, cb, events);
        buffed += 1;
      }
      events.push(`Karvanista puts a +1/+1 counter on ${buffed} Human(s).`);
      return true;
    }

    case 'f2:lupari_shield': {
      let buffed = 0;
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (!c || isPhasedOut(c) || c.controllerId !== controllerId) continue;
        if (!hasBattlefieldCreatureSubtype(state, c, 'human', lm)) continue;
        setInternalTag(
          c,
          'indestructible_until_next_turn',
          `${controllerId}@${state.turnNumber}@${state.turnNumber}:${state.actionSequence}`
        );
        buffed += 1;
      }
      events.push(`Lupari Shield grants indestructible to ${buffed} Human(s) until your next turn.`);
      return true;
    }

    case 'f2:hare_raising': {
      const target = pickTargetPermanentF2(
        state,
        stackItem.targets,
        controllerId,
        (c) =>
          c.controllerId === controllerId &&
          (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)),
        false
      );
      if (target) {
        const ownCreaCount = state.zones.battlefield.filter((id) => {
          const c = state.cards[id];
          return Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && (lm?.[id]?.isCreature ?? isActiveCreature(c, state.turnNumber)));
        }).length;
        addTempKeywordF2(state, target, 'Vigilance');
        target.tempPowerMod += ownCreaCount;
        target.tempToughnessMod += ownCreaCount;
        events.push(`Hare Raising gives ${target.card.name} vigilance and +${ownCreaCount}/+${ownCreaCount} until end of turn.`);
      }
      return true;
    }

    case 'f2:questing_druid_trig': {
      if (selfInst && selfInst.zone === 'battlefield') {
        addCountersF2(state, selfInst, '+1/+1', 1, controllerId, cb, events);
      }
      return true;
    }

    case 'f2:seek_the_beast': {
      const lib = state.zones.libraries[controllerId] ?? [];
      const count = Math.min(2, lib.length);
      const expTurn = computeNextEndStepTurnForPlayer(state, controllerId);
      const batchKeys = new Set<string>();
      for (let i = 0; i < count; i++) {
        const cid = lib[0];
        const c = cid ? state.cards[cid] : undefined;
        if (!c) break;
        moveCardToZone(state, cid, 'exile', { events, batchedGyLeaveKeys: batchKeys });
        fireF2ExileFromLibOrGyTriggers(state, controllerId, 'library', events, batchKeys);
        setInternalTag(c, 'impulse_playable', `${controllerId}@${expTurn}`);
      }
      events.push(`Seek the Beast exiles ${count} card(s); playable until your next end step.`);
      return true;
    }

    case 'f2:cast_off': {
      const toDestroy: CardInstance[] = [];
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (!c || isPhasedOut(c)) continue;
        if (!(lm?.[id]?.isCreature ?? isActiveCreature(c, state.turnNumber))) continue;
        if (hasBattlefieldCreatureSubtype(state, c, 'giant', lm)) continue;
        if (hasKeyword(getEffectiveKeywords(state, id, lm), 'indestructible')) continue;
        toDestroy.push(c);
      }
      for (const c of toDestroy) {
        const prevFace = c.activeFaceIndex ?? 0;
        moveCardToZone(state, c.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl, pf) =>
            cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: pf ?? prevFace }, events),
        });
      }
      events.push(`Cast Off destroys ${toDestroy.length} non-Giant creature(s).`);
      return true;
    }

    case 'f2:seasonal_ritual': {
      const cmdCols = controller.commanders.flatMap((cid) => state.cards[cid]?.card.colorIdentity ?? []);
      const chosenCol = cmdCols.find((c) => WUBRG.includes(c)) ?? 'G';
      controller.manaPool[chosenCol] += 1;
      events.push(`Seasonal Ritual adds {${chosenCol}}.`);
      return true;
    }

    case 'f2:scalding_viper_trig': {
      const oppRef = stackItem.targets.find((t): t is { type: 'player'; playerId: string } => t.type === 'player');
      const opp = oppRef
        ? state.players.find((p) => p.id === oppRef.playerId && !p.eliminated)
        : state.players.find((p) => p.id !== controllerId && !p.eliminated);
      if (opp) {
        dealNoncombatDamageToPlayerF2(state, stackItem.sourceInstanceId || null, controllerId, opp, 1, cb, events);
      }
      return true;
    }

    case 'f2:steam_clean': {
      const target = pickTargetPermanentF2(
        state,
        stackItem.targets,
        controllerId,
        (c) => !(lm?.[c.instanceId]?.isLand ?? isActiveLand(c)),
        true
      );
      if (target) {
        moveCardToZone(state, target.instanceId, 'hand', { events });
        events.push(`Steam Clean returns ${target.card.name} to its owner's hand.`);
      }
      return true;
    }

    // ---- CREATURES A–L HANDLERS ----

    case 'f2:akoum_battlesinger_etb': {
      let buffed = 0;
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (!c || isPhasedOut(c) || c.controllerId !== controllerId) continue;
        if (!(lm?.[id]?.isCreature ?? isActiveCreature(c, state.turnNumber))) continue;
        if (!hasBattlefieldCreatureSubtype(state, c, 'ally', lm)) continue;
        c.tempPowerMod += 1;
        buffed += 1;
      }
      events.push(`Akoum Battlesinger gives ${buffed} Ally creature(s) +1/+0 until end of turn.`);
      return true;
    }

    case 'f2:angel_of_serenity_etb': {
      if (!selfInst) return true;
      const anchor = getStablePlayerTagAnchor(state, controllerId);
      const etbSnapKey = `f2_etb_seq_${stackItem.id}`;
      const snapSeq = anchor ? getInternalTagValue(anchor, etbSnapKey) : null;
      if (anchor && snapSeq !== null) removeInternalTag(anchor, etbSnapKey);
      const curEtbSeq = getInternalTagValue(selfInst, 'etb_seq');
      const isSameIncarnation =
        selfInst.zone === 'battlefield' && (snapSeq === null || curEtbSeq === snapSeq);
      const chosen: CardInstance[] = [];
      for (const ref of stackItem.targets) {
        if (chosen.length >= 3 || ref.type !== 'card') continue;
        const c = state.cards[ref.instanceId];
        if (!c || c.instanceId === selfInst.instanceId) continue;
        if (
          (c.zone === 'battlefield' &&
            !isPhasedOut(c) &&
            (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)) &&
            canTargetPermanent(state, c.instanceId, controllerId, lm)) ||
          (c.zone === 'graveyard' && isCreature(c.card))
        ) {
          chosen.push(c);
        }
      }
      if (chosen.length === 0 && stackItem.targets.length === 0) {
        for (const id of state.zones.battlefield) {
          if (chosen.length >= 3) break;
          if (id === selfInst.instanceId) continue;
          const c = state.cards[id];
          if (
            c &&
            !isPhasedOut(c) &&
            c.controllerId !== controllerId &&
            (lm?.[id]?.isCreature ?? isActiveCreature(c, state.turnNumber)) &&
            canTargetPermanent(state, id, controllerId, lm)
          ) {
            chosen.push(c);
          }
        }
      }
      const batchKeys = new Set<string>();
      const linkVal = curEtbSeq ? `${selfInst.instanceId}@${curEtbSeq}` : selfInst.instanceId;
      for (const c of chosen) {
        const fromZone = c.zone;
        const origOwner = c.ownerId;
        moveCardToZone(state, c.instanceId, 'exile', { events, batchedGyLeaveKeys: batchKeys });
        if (fromZone === 'graveyard') {
          fireF2ExileFromLibOrGyTriggers(state, origOwner, 'graveyard', events, batchKeys);
        }
        // CR 607.2a / 400.7: Only link exiled cards if Angel of Serenity is STILL the same battlefield incarnation;
        // if Angel already left/blinked, cards remain exiled permanently!
        if (isSameIncarnation && state.cards[c.instanceId]?.zone === 'exile') {
          setInternalTag(state.cards[c.instanceId], 'angel_serenity_exiled_by', linkVal);
        }
      }
      if (chosen.length > 0) {
        events.push(`Angel of Serenity exiles ${chosen.length} creature(s).`);
      }
      return true;
    }

    case 'f2:angel_of_serenity_ltb': {
      const sourceId = stackItem.sourceInstanceId;
      let returned = 0;
      if (stackItem.targets.length > 0) {
        for (const ref of stackItem.targets) {
          if (ref.type !== 'card') continue;
          const exCard = state.cards[ref.instanceId];
          if (!exCard || exCard.zone !== 'exile') continue;
          removeInternalTag(exCard, 'angel_serenity_exiled_by');
          moveCardToZone(state, ref.instanceId, 'hand', { events });
          returned += 1;
        }
      } else {
        // Fallback only for unlinked/legacy tags matching exact sourceId without @seq
        const lkiSeq = selfInst?.lastKnownInfo?.etbSeq;
        for (const exId of [...state.zones.exile]) {
          const exCard = state.cards[exId];
          const link = exCard ? getInternalTagValue(exCard, 'angel_serenity_exiled_by') : null;
          if (!exCard || !link) continue;
          if (link === sourceId || (lkiSeq && link === `${sourceId}@${lkiSeq}`)) {
            removeInternalTag(exCard, 'angel_serenity_exiled_by');
            moveCardToZone(state, exId, 'hand', { events });
            returned += 1;
          }
        }
      }
      if (returned > 0) {
        events.push(`Angel of Serenity returns ${returned} exiled card(s) to their owners' hands.`);
      }
      return true;
    }

    case 'f2:appa_airbend_etb': {
      const explicit = stackItem.targets
        .filter((t): t is { type: 'card'; instanceId: string } => t.type === 'card')
        .map((t) => state.cards[t.instanceId])
        .filter(
          (c): c is CardInstance =>
            Boolean(
              c &&
                c.zone === 'battlefield' &&
                c.instanceId !== stackItem.sourceInstanceId &&
                !isPhasedOut(c) &&
                c.controllerId === controllerId &&
                !(lm?.[c.instanceId]?.isLand ?? isActiveLand(c))
            )
        );
      for (const c of explicit) {
        const owner = c.ownerId;
        moveCardToZone(state, c.instanceId, 'exile', { events });
        if (state.cards[c.instanceId]?.zone === 'exile') {
          setInternalTag(state.cards[c.instanceId], 'airbend_cast_cost', `${owner}@2`);
        }
      }
      if (explicit.length > 0) {
        events.push(`Appa airbends ${explicit.length} permanent(s) (castable from exile for {2}).`);
      }
      return true;
    }

    case 'f2:archmage_of_echoes_cast': {
      const spellRef = stackItem.targets.find((t): t is { type: 'stack'; stackItemId: string } => t.type === 'stack');
      const liveSpell = spellRef ? state.stack.find((s) => s.id === spellRef.stackItemId) : undefined;
      const anchor = getStablePlayerTagAnchor(state, controllerId);
      const lkiKey = `archmage_lki_${stackItem.id}`;
      const rawLki = anchor ? getInternalTagValue(anchor, lkiKey) : null;
      if (anchor && rawLki !== null) removeInternalTag(anchor, lkiKey);
      let lkiData: {
        cardId: string;
        cardName: string;
        targets: TargetRef[];
        chosenModes?: number[];
        xValue?: number;
      } | null = null;
      if (rawLki) {
        try {
          lkiData = JSON.parse(decodeURIComponent(rawLki));
        } catch {
          lkiData = null;
        }
      }
      const copyCard = liveSpell?.card ?? (lkiData?.cardId ? state.cards[lkiData.cardId]?.card : undefined);
      const copyName = liveSpell?.cardName ?? lkiData?.cardName ?? copyCard?.name;
      if (copyCard && copyName && isPermanentCard(copyCard) && state.stack.length <= 40) {
        const tokId = nextF2Id(state, 'echo_copy');
        const baseP = parseStatNumber(copyCard.power);
        const baseT = parseStatNumber(copyCard.toughness);
        const tokInst = createTokenCardInstance({
          instanceId: tokId,
          controllerId,
          name: copyName,
          power: baseP,
          toughness: baseT,
          colors: [...copyCard.colors],
          typeLine: copyCard.typeLine,
          keywords: [...copyCard.keywords],
          oracleText: copyCard.oracleText,
          turnNumber: state.turnNumber,
        });
        tokInst.zone = 'stack';
        state.cards[tokId] = tokInst;
        const compiled = compileCard(copyCard);
        state.stack.push({
          id: `stk_echo_copy_${state.actionSequence}_${state.stack.length + 1}_${tokId}`,
          kind: 'spell',
          sourceInstanceId: tokId,
          isCopy: true,
          controllerId,
          cardName: copyName,
          card: copyCard,
          abilityText: `Archmage of Echoes token copy of ${copyName}`,
          targets: (liveSpell?.targets ?? lkiData?.targets ?? []).map((t) => ({ ...t })),
          chosenModes: liveSpell?.chosenModes
            ? [...liveSpell.chosenModes]
            : lkiData?.chosenModes
              ? [...lkiData.chosenModes]
              : undefined,
          xValue: liveSpell?.xValue ?? lkiData?.xValue,
          automationTier: liveSpell?.automationTier ?? compiled.tier,
          compiledEffects: liveSpell?.compiledEffects ?? compiled.effects,
          createdAtTurn: state.turnNumber,
        });
        events.push(`Archmage of Echoes copies ${copyName} (resolves as a token).`);
      }
      return true;
    }

    case 'f2:ashling_extinguisher': {
      const oppRef = stackItem.targets.find((t): t is { type: 'player'; playerId: string } => t.type === 'player');
      const damagedOppId = oppRef?.playerId ?? state.players.find((p) => p.id !== controllerId && !p.eliminated)?.id;
      if (!damagedOppId) return true;
      const target = pickTargetPermanentF2(
        state,
        stackItem.targets,
        controllerId,
        (c) =>
          c.controllerId === damagedOppId &&
          (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)),
        true
      );
      if (target) {
        const prevFace = target.activeFaceIndex ?? 0;
        moveCardToZone(state, target.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl, pf) =>
            cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: pf ?? prevFace }, events),
        });
        emitF2Trigger(cb, state, 'sacrifice', { sourceInstanceId: target.instanceId, actorPlayerId: damagedOppId }, events);
        events.push(`Ashling forces ${damagedOppId} to sacrifice ${target.card.name}.`);
      }
      return true;
    }

    case 'f2:azure_beastbinder_attacks': {
      const target = pickTargetPermanentF2(
        state,
        stackItem.targets,
        controllerId,
        (c) => {
          if (c.controllerId === controllerId) return false;
          const isArt = lm?.[c.instanceId]?.isArtifact ?? isArtifact(c.card);
          const isCrea = lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber);
          const isPw = lm?.[c.instanceId]?.isPlaneswalker ?? isActivePlaneswalker(c);
          return isArt || isCrea || isPw;
        },
        true
      );
      if (target) {
        if ((target.tempGrantedKeywords?.length ?? 0) > 0 && target.counters['__temp_kw_turn'] === undefined) {
          target.counters['__temp_kw_turn'] = state.turnNumber;
          target.counters['__temp_kw_seq'] = Math.max(0, state.actionSequence - 1);
        }
        const tsStr = `${state.turnNumber}:${state.actionSequence}`;
        setInternalTag(target, 'abilities_removed_until_next_turn', `${controllerId}@${state.turnNumber}@${tsStr}`);
        const isCrea = lm?.[target.instanceId]?.isCreature ?? isActiveCreature(target, state.turnNumber);
        if (isCrea) {
          setInternalTag(target, 'base_pt_until_next_turn', `2/2@${controllerId}@${state.turnNumber}@${tsStr}`);
        }
        events.push(`Azure Beastbinder strips abilities from ${target.card.name}${isCrea ? ' and sets base P/T to 2/2' : ''} until your next turn.`);
      }
      return true;
    }

    case 'f2:bazaar_trader': {
      const targetPlayerRef = stackItem.targets.find((t): t is { type: 'player'; playerId: string } => t.type === 'player');
      const targetPlayer =
        (targetPlayerRef && canTargetPlayer(state, targetPlayerRef.playerId, controllerId)
          ? state.players.find((p) => p.id === targetPlayerRef.playerId && !p.eliminated)
          : undefined) ??
        (!targetPlayerRef && canTargetPlayer(state, controllerId, controllerId)
          ? state.players.find((p) => p.id === controllerId)
          : null);
      const targetPerm = pickTargetPermanentF2(
        state,
        stackItem.targets,
        controllerId,
        (c) => {
          if (c.controllerId !== controllerId) return false;
          const isArt = lm?.[c.instanceId]?.isArtifact ?? isArtifact(c.card);
          const isCrea = lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber);
          const isLnd = lm?.[c.instanceId]?.isLand ?? isActiveLand(c);
          return isArt || isCrea || isLnd;
        },
        false
      );
      if (targetPlayer && targetPerm) {
        const prevCtrl = targetPerm.controllerId;
        targetPerm.controllerId = targetPlayer.id;
        removeInternalTag(targetPerm, 'return_control_eot');
        if (prevCtrl !== targetPlayer.id) {
          if (lm?.[targetPerm.instanceId]?.isCreature ?? isActiveCreature(targetPerm, state.turnNumber)) {
            targetPerm.summoningSick = true;
          }
          removePermanentFromCombat(state, targetPerm.instanceId);
        }
        events.push(`Bazaar Trader gives ${targetPlayer.name} control of ${targetPerm.card.name}.`);
      }
      return true;
    }

    case 'f2:body_of_knowledge_dmg': {
      const amt = Math.max(0, stackItem.xValue ?? 0);
      if (amt > 0) cb.drawCards(state, controllerId, amt, events);
      return true;
    }

    case 'f2:bogardan_hellkite_etb': {
      const total = 5;
      const explicit = stackItem.targets.filter((ref) => {
        if (ref.type === 'player') return canTargetPlayer(state, ref.playerId, controllerId);
        if (ref.type === 'card') {
          const c = state.cards[ref.instanceId];
          return Boolean(
            c &&
              c.zone === 'battlefield' &&
              !isPhasedOut(c) &&
              ((lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)) ||
                (lm?.[c.instanceId]?.isPlaneswalker ?? isActivePlaneswalker(c))) &&
              canTargetPermanent(state, c.instanceId, controllerId, lm)
          );
        }
        return false;
      });
      if (explicit.length > 0) {
        const base = Math.floor(total / explicit.length);
        let rem = total % explicit.length;
        for (const ref of explicit) {
          const share = base + (rem > 0 ? 1 : 0);
          if (rem > 0) rem -= 1;
          if (share <= 0) continue;
          if (ref.type === 'player') {
            const tp = state.players.find((p) => p.id === ref.playerId);
            if (tp) dealNoncombatDamageToPlayerF2(state, stackItem.sourceInstanceId || null, controllerId, tp, share, cb, events);
          } else if (ref.type === 'card') {
            const tc = state.cards[ref.instanceId];
            if (tc) dealNoncombatDamageToPermF2(state, stackItem.sourceInstanceId || null, tc, share, cb, events);
          }
        }
      } else {
        const opp = state.players.find((p) => p.id !== controllerId && !p.eliminated && canTargetPlayer(state, p.id, controllerId));
        if (opp) {
          dealNoncombatDamageToPlayerF2(state, stackItem.sourceInstanceId || null, controllerId, opp, total, cb, events);
        }
      }
      events.push('Bogardan Hellkite deals 5 divided damage.');
      return true;
    }

    case 'f2:brigid_shoot': {
      const targetPlayerRef = stackItem.targets.find((t): t is { type: 'player'; playerId: string } => t.type === 'player');
      const targetPlayerId =
        (targetPlayerRef && canTargetPlayer(state, targetPlayerRef.playerId, controllerId)
          ? targetPlayerRef.playerId
          : undefined) ??
        (!targetPlayerRef
          ? (state.players.find((p) => {
              if (p.id === controllerId || p.eliminated || !canTargetPlayer(state, p.id, controllerId)) return false;
              return (
                state.combat.attackers.some((a) => state.cards[a.attackerId]?.controllerId === p.id) ||
                state.combat.blockers.some((b) => state.cards[b.blockerId]?.controllerId === p.id)
              );
            })?.id ??
            state.players.find((p) => p.id !== controllerId && !p.eliminated && canTargetPlayer(state, p.id, controllerId))?.id)
          : undefined);
      if (!targetPlayerId) return true;
      const combatIds = new Set<string>([
        ...state.combat.attackers.map((a) => a.attackerId),
        ...state.combat.blockers.map((b) => b.blockerId),
      ]);
      let hit = 0;
      for (const cid of combatIds) {
        const c = state.cards[cid];
        if (!c || c.zone !== 'battlefield' || isPhasedOut(c) || c.controllerId !== targetPlayerId) continue;
        dealNoncombatDamageToPermF2(state, stackItem.sourceInstanceId || null, c, 2, cb, events);
        hit += 1;
      }
      events.push(`Brigid deals 2 damage to ${hit} attacking/blocking creature(s).`);
      return true;
    }

    case 'f2:brutal_hordechief_attacks': {
      const defRef = stackItem.targets.find((t): t is { type: 'player'; playerId: string } => t.type === 'player');
      const defPlayer =
        (defRef ? state.players.find((p) => p.id === defRef.playerId && !p.eliminated) : undefined) ??
        state.players.find((p) => p.id !== controllerId && !p.eliminated);
      if (defPlayer) {
        loseLifeF2(state, defPlayer, 1, cb, events);
      }
      gainLifeF2(state, controller, 1, cb, events);
      return true;
    }

    case 'f2:brutal_hordechief_force_block': {
      const anchor = getStablePlayerTagAnchor(state, controllerId);
      if (anchor) {
        setInternalTag(anchor, 'opps_must_block_turn', `${controllerId}@${state.turnNumber}`);
      }
      events.push('Brutal Hordechief: Creatures your opponents control block this turn if able.');
      return true;
    }

    case 'f2:cactuar_end_step': {
      if (selfInst && selfInst.zone === 'battlefield' && selfInst.enteredBattlefieldTurn !== state.turnNumber) {
        moveCardToZone(state, selfInst.instanceId, 'hand', { events });
        events.push("Cactuar returns to its owner's hand at end step.");
      }
      return true;
    }

    case 'f2:chandras_incinerator_resolve': {
      const amt = Math.max(0, stackItem.xValue ?? 0);
      const target = pickTargetPermanentF2(
        state,
        stackItem.targets,
        controllerId,
        (c) =>
          c.controllerId !== controllerId &&
          ((lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)) ||
            (lm?.[c.instanceId]?.isPlaneswalker ?? isActivePlaneswalker(c))),
        true
      );
      if (target && amt > 0) {
        dealNoncombatDamageToPermF2(state, stackItem.sourceInstanceId || null, target, amt, cb, events);
        events.push(`Chandra's Incinerator deals ${amt} damage to ${target.card.name}.`);
      }
      return true;
    }

    case 'f2:codsworth_mana': {
      controller.manaPool.W += 2;
      addPlayerRestrictedMana(state, controllerId, 'aura_or_equipment', { W: 2 });
      events.push('Codsworth, Handy Helper adds {W}{W} (Aura/Equipment spells only).');
      return true;
    }

    case 'f2:codsworth_attach': {
      const cardRefs = stackItem.targets
        .filter((t): t is { type: 'card'; instanceId: string } => t.type === 'card')
        .map((t) => state.cards[t.instanceId])
        .filter(
          (c): c is CardInstance =>
            Boolean(
              c &&
                c.zone === 'battlefield' &&
                !isPhasedOut(c) &&
                c.controllerId === controllerId &&
                canTargetPermanent(state, c.instanceId, controllerId, lm)
            )
        );
      const attachment =
        cardRefs.find((c) => isAura(c.card) || isEquipment(c.card)) ??
        state.zones.battlefield
          .map((id) => state.cards[id])
          .find(
            (c) =>
              c &&
              !isPhasedOut(c) &&
              c.controllerId === controllerId &&
              (isAura(c.card) || isEquipment(c.card)) &&
              canTargetPermanent(state, c.instanceId, controllerId, lm)
          );
      const targetCrea =
        cardRefs.find((c) => c.instanceId !== attachment?.instanceId && (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber))) ??
        state.zones.battlefield
          .map((id) => state.cards[id])
          .find(
            (c) =>
              c &&
              c.instanceId !== attachment?.instanceId &&
              !isPhasedOut(c) &&
              c.controllerId === controllerId &&
              (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)) &&
              canTargetPermanent(state, c.instanceId, controllerId, lm) &&
              (!attachment || !isAura(attachment.card) || isLegalAuraHost(attachment, c, lm, state.turnNumber, getEffectiveKeywords(state, c.instanceId, lm), state))
          );
      if (attachment && targetCrea) {
        if (isAura(attachment.card) && !isLegalAuraHost(attachment, targetCrea, lm, state.turnNumber, getEffectiveKeywords(state, targetCrea.instanceId, lm), state)) {
          return true;
        }
        attachment.attachedTo = targetCrea.instanceId;
        setInternalTag(attachment, 'attached_turn', String(state.turnNumber));
        setInternalTag(attachment, 'attached_seq', String(state.actionSequence));
        events.push(`Codsworth attaches ${attachment.card.name} to ${targetCrea.card.name}.`);
      }
      return true;
    }

    case 'f2:curious_colossus_etb': {
      const oppRef = stackItem.targets.find((t): t is { type: 'player'; playerId: string } => t.type === 'player');
      const oppId =
        (oppRef && canTargetPlayer(state, oppRef.playerId, controllerId) ? oppRef.playerId : undefined) ??
        (!oppRef
          ? state.players.find((p) => p.id !== controllerId && !p.eliminated && canTargetPlayer(state, p.id, controllerId))?.id
          : undefined);
      if (!oppId) return true;
      const ccTs = `${state.turnNumber}:${state.actionSequence}`;
      let count = 0;
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (!c || isPhasedOut(c) || c.controllerId !== oppId) continue;
        if (!(lm?.[id]?.isCreature ?? isActiveCreature(c, state.turnNumber))) continue;
        if ((c.tempGrantedKeywords?.length ?? 0) > 0 && c.counters['__temp_kw_turn'] === undefined) {
          c.counters['__temp_kw_turn'] = state.turnNumber;
          c.counters['__temp_kw_seq'] = Math.max(0, state.actionSequence - 1);
        }
        setInternalTag(c, 'curious_colossus', ccTs);
        count += 1;
      }
      events.push(`Curious Colossus turns ${count} creature(s) into 1/1 Cowards with no abilities.`);
      return true;
    }

    case 'f2:deep_gnome_terramancer': {
      if (!selfInst || selfInst.zone !== 'battlefield') return true;
      const key = `deep_gnome_t${state.turnNumber}`;
      if (getInternalTagValue(selfInst, key) === '1') return true;
      setInternalTag(selfInst, key, '1');
      const lib = state.zones.libraries[controllerId] ?? [];
      const plainsId = lib.find((id) => {
        const c = state.cards[id];
        return Boolean(c && /\bplains\b/i.test(c.card.typeLine));
      });
      if (plainsId && state.cards[plainsId]) {
        state.cards[plainsId].controllerId = controllerId;
        moveCardToZone(state, plainsId, 'battlefield', {
          toOwnerId: controllerId,
          tapped: true,
          events,
          onEnteredBattlefield: (enteredId) => {
            cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
            cb.fireTrigger(state, 'landfall', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
          },
        });
        events.push(`Deep Gnome Terramancer puts ${state.cards[plainsId].card.name} onto the battlefield tapped.`);
      }
      shufflePlayerLibrary(state, controllerId);
      return true;
    }

    case 'f2:deputy_of_detention_etb': {
      const anchor = getStablePlayerTagAnchor(state, controllerId);
      const etbSnapKey = `f2_etb_seq_${stackItem.id}`;
      const snapSeq = anchor ? getInternalTagValue(anchor, etbSnapKey) : null;
      if (anchor && snapSeq !== null) removeInternalTag(anchor, etbSnapKey);
      const curEtbSeq = selfInst ? getInternalTagValue(selfInst, 'etb_seq') : null;
      // CR 610.3 / 400.7: If Deputy of Detention left or blinked before ETB resolved, the duration already ended — exile nothing!
      if (!selfInst || selfInst.zone !== 'battlefield' || (snapSeq !== null && curEtbSeq !== snapSeq)) {
        return true;
      }
      const target = pickTargetPermanentF2(
        state,
        stackItem.targets,
        controllerId,
        (c) => c.controllerId !== controllerId && !(lm?.[c.instanceId]?.isLand ?? isActiveLand(c)),
        true
      );
      if (target) {
        const targetCtrl = target.controllerId;
        // CR 708.2a: Face-down permanents have NO name (never leak hidden front-face name or match other face-down cards!)
        const toExile: CardInstance[] = target.faceDown
          ? [target]
          : (() => {
              const targetNameLow = (lm?.[target.instanceId]?.activeName ?? target.card.name).trim().toLowerCase();
              return state.zones.battlefield
                .map((id) => state.cards[id])
                .filter(
                  (c): c is CardInstance =>
                    Boolean(
                      c &&
                        !isPhasedOut(c) &&
                        !c.faceDown &&
                        c.controllerId === targetCtrl &&
                        !(lm?.[c.instanceId]?.isLand ?? isActiveLand(c)) &&
                        (lm?.[c.instanceId]?.activeName ?? c.card.name).trim().toLowerCase() === targetNameLow
                    )
                );
            })();
        const linkVal = curEtbSeq ? `${selfInst.instanceId}@${curEtbSeq}` : selfInst.instanceId;
        for (const c of toExile) {
          moveCardToZone(state, c.instanceId, 'exile', { events });
          if (state.cards[c.instanceId]?.zone === 'exile') {
            setInternalTag(state.cards[c.instanceId], 'exiled_until_leaves', linkVal);
          }
        }
        const label = target.faceDown ? 'face-down permanent' : `permanent(s) named ${lm?.[target.instanceId]?.activeName ?? target.card.name}`;
        events.push(`Deputy of Detention exiles ${toExile.length} ${label} until it leaves.`);
      }
      return true;
    }

    case 'f2:don_andres_cast': {
      spawnF2Tokens(
        state,
        controllerId,
        {
          count: 2,
          name: 'Treasure',
          power: 0,
          toughness: 0,
          colors: [],
          typeLine: 'Token Artifact — Treasure',
          oracleText: '{T}, Sacrifice this artifact: Add one mana of any color.',
          tapped: true,
        },
        events,
        cb
      );
      events.push('Don Andres, the Renegade creates two tapped Treasure tokens.');
      return true;
    }

    case 'f2:dreamshackle_geist_combat': {
      const oppCreatures = state.zones.battlefield
        .map((id) => state.cards[id])
        .filter(
          (c): c is CardInstance =>
            Boolean(
              c &&
                !isPhasedOut(c) &&
                c.controllerId !== controllerId &&
                (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)) &&
                canTargetPermanent(state, c.instanceId, controllerId, lm)
            )
        );
      const explicit = pickTargetPermanentF2(
        state,
        stackItem.targets,
        controllerId,
        (c) => lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber),
        true
      );
      const untappedOpp = oppCreatures.find((c) => !c.tapped);
      const chosen = explicit ?? untappedOpp ?? oppCreatures[0] ?? null;
      if (chosen) {
        if (!chosen.tapped) {
          chosen.tapped = true;
          if (chosen.controllerId !== controllerId) {
            cb.onTapOpponentCreature?.(state, controllerId, chosen.instanceId, events);
          }
          events.push(`Dreamshackle Geist taps ${chosen.card.name}.`);
        } else {
          chosen.cantUntapNextUntap = true;
          events.push(`Dreamshackle Geist keeps ${chosen.card.name} from untapping during its controller's next untap step.`);
        }
      }
      return true;
    }

    case 'f2:dwynens_elite_etb': {
      const hasOtherElf = state.zones.battlefield.some((id) => {
        if (id === stackItem.sourceInstanceId) return false;
        const c = state.cards[id];
        return Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && hasBattlefieldCreatureSubtype(state, c, 'elf', lm));
      });
      if (hasOtherElf) {
        spawnF2Tokens(
          state,
          controllerId,
          {
            count: 1,
            name: 'Elf Warrior',
            power: 1,
            toughness: 1,
            colors: ['G'],
            typeLine: 'Token Creature — Elf Warrior',
          },
          events,
          cb
        );
        events.push("Dwynen's Elite creates a 1/1 green Elf Warrior creature token.");
      }
      return true;
    }

    case 'f2:elvish_mariner_scry': {
      const x = Math.max(0, stackItem.xValue ?? 1);
      if (x <= 0) return true;
      const oppNonlands = state.zones.battlefield
        .map((id) => state.cards[id])
        .filter(
          (c): c is CardInstance =>
            Boolean(
              c &&
                !isPhasedOut(c) &&
                !c.tapped &&
                c.controllerId !== controllerId &&
                !(lm?.[c.instanceId]?.isLand ?? isActiveLand(c)) &&
                canTargetPermanent(state, c.instanceId, controllerId, lm)
            )
        )
        .slice(0, x);
      for (const c of oppNonlands) {
        c.tapped = true;
        if (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)) {
          cb.onTapOpponentCreature?.(state, controllerId, c.instanceId, events);
        }
      }
      if (oppNonlands.length > 0) {
        events.push(`Elvish Mariner taps ${oppNonlands.length} nonland permanent(s).`);
      }
      return true;
    }

    case 'f2:emberwilde_captain_dmg': {
      const oppRef = stackItem.targets.find((t): t is { type: 'player'; playerId: string } => t.type === 'player');
      const opp = oppRef ? state.players.find((p) => p.id === oppRef.playerId && !p.eliminated) : null;
      if (opp) {
        const handSize = (state.zones.hands[opp.id] ?? []).length;
        if (handSize > 0) {
          dealNoncombatDamageToPlayerF2(state, stackItem.sourceInstanceId || null, controllerId, opp, handSize, cb, events);
          events.push(`Emberwilde Captain deals ${handSize} damage to ${opp.name}.`);
        }
      }
      return true;
    }

    case 'f2:faerie_impostor_etb': {
      if (!selfInst || selfInst.zone !== 'battlefield') return true;
      const otherOwn = state.zones.battlefield
        .map((id) => state.cards[id])
        .filter(
          (c): c is CardInstance =>
            Boolean(
              c &&
                c.instanceId !== selfInst.instanceId &&
                !isPhasedOut(c) &&
                c.controllerId === controllerId &&
                (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber))
            )
        )
        .sort((a, b) => (a.card.cmc ?? 0) - (b.card.cmc ?? 0));
      const chosen =
        stackItem.targets
          .filter((t): t is { type: 'card'; instanceId: string } => t.type === 'card')
          .map((t) => state.cards[t.instanceId])
          .find((c) => c && otherOwn.some((o) => o.instanceId === c.instanceId)) ?? otherOwn[0];
      if (chosen) {
        moveCardToZone(state, chosen.instanceId, 'hand', { events });
        events.push(`Faerie Impostor returns ${chosen.card.name} to its owner's hand.`);
      } else {
        const prevFace = selfInst.activeFaceIndex ?? 0;
        moveCardToZone(state, selfInst.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl, pf) =>
            cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: pf ?? prevFace }, events),
        });
        emitF2Trigger(cb, state, 'sacrifice', { sourceInstanceId: selfInst.instanceId, actorPlayerId: controllerId }, events);
        events.push('Faerie Impostor is sacrificed (no other creature to bounce).');
      }
      return true;
    }

    case 'f2:fallen_shinobi_dmg': {
      const oppRef = stackItem.targets.find((t): t is { type: 'player'; playerId: string } => t.type === 'player');
      const oppId = oppRef?.playerId ?? state.players.find((p) => p.id !== controllerId && !p.eliminated)?.id;
      if (!oppId) return true;
      const lib = state.zones.libraries[oppId] ?? [];
      const count = Math.min(2, lib.length);
      const batchKeys = new Set<string>();
      for (let i = 0; i < count; i++) {
        const cid = lib[0];
        const c = cid ? state.cards[cid] : undefined;
        if (!c) break;
        moveCardToZone(state, cid, 'exile', { events, batchedGyLeaveKeys: batchKeys });
        fireF2ExileFromLibOrGyTriggers(state, oppId, 'library', events, batchKeys);
        setInternalTag(c, 'free_cast_exile', `${controllerId}@${state.turnNumber}`);
        setInternalTag(c, 'impulse_playable', `${controllerId}@${state.turnNumber}`);
      }
      events.push(`Fallen Shinobi exiles ${count} card(s) from ${oppId}'s library (playable free until end of turn).`);
      return true;
    }

    case 'f2:fomo_etb': {
      const hand = state.zones.hands[controllerId] ?? [];
      if (hand.length > 0) {
        const discId = hand[0];
        moveCardToZone(state, discId, 'graveyard', { events });
        emitF2Trigger(cb, state, 'discard', { actorPlayerId: controllerId, sourceInstanceId: discId }, events);
      }
      cb.drawCards(state, controllerId, 1, events);
      return true;
    }

    case 'f2:fomo_delirium_attack': {
      if (!selfInst || selfInst.zone !== 'battlefield') return true;
      if (countDeliriumTypesF2(state, controllerId) < 4) return true;
      const target = pickTargetPermanentF2(
        state,
        stackItem.targets,
        controllerId,
        (c) => lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber),
        false
      );
      if (target) {
        target.tapped = false;
      }
      scheduleExtraCombatF2(state, controllerId, events, 'Fear of Missing Out');
      return true;
    }

    case 'f2:feasting_troll_king_etb': {
      spawnF2Tokens(
        state,
        controllerId,
        {
          count: 3,
          name: 'Food',
          power: 0,
          toughness: 0,
          colors: [],
          typeLine: 'Token Artifact — Food',
          oracleText: '{2}, {T}, Sacrifice this artifact: You gain 3 life.',
        },
        events,
        cb
      );
      events.push('Feasting Troll King creates three Food tokens.');
      return true;
    }

    case 'f2:flumph_dmg': {
      const oppRef = stackItem.targets.find((t): t is { type: 'player'; playerId: string } => t.type === 'player');
      const opp =
        (oppRef && canTargetPlayer(state, oppRef.playerId, controllerId)
          ? state.players.find((p) => p.id === oppRef.playerId && !p.eliminated)
          : undefined) ??
        (!oppRef
          ? state.players.find((p) => p.id !== controllerId && !p.eliminated && canTargetPlayer(state, p.id, controllerId))
          : undefined);
      if (!opp) return true;
      cb.drawCards(state, controllerId, 1, events);
      cb.drawCards(state, opp.id, 1, events);
      return true;
    }

    case 'f2:freestrider_lookout_crime': {
      const lib = state.zones.libraries[controllerId] ?? [];
      const count = Math.min(5, lib.length);
      if (count <= 0) return true;
      const topIds = lib.splice(0, count);
      const landIdx = topIds.findIndex((id) => Boolean(state.cards[id] && isLand(state.cards[id].card)));
      if (landIdx >= 0) {
        const landId = topIds.splice(landIdx, 1)[0];
        const landCard = state.cards[landId];
        if (landCard) {
          landCard.controllerId = controllerId;
          moveCardToZone(state, landId, 'battlefield', {
            toOwnerId: controllerId,
            tapped: true,
            events,
            onEnteredBattlefield: (enteredId) => {
              cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
              cb.fireTrigger(state, 'landfall', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
            },
          });
          events.push(`Freestrider Lookout puts ${landCard.card.name} onto the battlefield tapped.`);
        }
      }
      const { value: shuffledRest, nextSeed } = shuffleArray(topIds, state.rngSeed);
      state.rngSeed = nextSeed;
      for (const rid of shuffledRest) {
        const rc = state.cards[rid];
        if (rc) {
          rc.revealedTo = undefined;
          rc.visibleToPlayerIds = undefined;
          removeInternalTag(rc, 'static_top_reveal');
        }
        lib.push(rid);
      }
      return true;
    }

    case 'f2:fury_etb': {
      const total = 4;
      const explicit = stackItem.targets
        .filter((t): t is { type: 'card'; instanceId: string } => t.type === 'card')
        .map((t) => state.cards[t.instanceId])
        .filter(
          (c): c is CardInstance =>
            Boolean(
              c &&
                c.zone === 'battlefield' &&
                !isPhasedOut(c) &&
                ((lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)) ||
                  (lm?.[c.instanceId]?.isPlaneswalker ?? isActivePlaneswalker(c))) &&
                canTargetPermanent(state, c.instanceId, controllerId, lm)
            )
        );
      const targets =
        explicit.length > 0
          ? explicit
          : state.zones.battlefield
              .map((id) => state.cards[id])
              .filter(
                (c): c is CardInstance =>
                  Boolean(
                    c &&
                      !isPhasedOut(c) &&
                      c.controllerId !== controllerId &&
                      ((lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)) ||
                        (lm?.[c.instanceId]?.isPlaneswalker ?? isActivePlaneswalker(c))) &&
                      canTargetPermanent(state, c.instanceId, controllerId, lm)
                  )
              )
              .slice(0, 1);
      if (targets.length > 0) {
        const base = Math.floor(total / targets.length);
        let rem = total % targets.length;
        for (const t of targets) {
          const share = base + (rem > 0 ? 1 : 0);
          if (rem > 0) rem -= 1;
          if (share > 0) dealNoncombatDamageToPermF2(state, stackItem.sourceInstanceId || null, t, share, cb, events);
        }
        events.push(`Fury deals ${total} divided damage among ${targets.length} target(s).`);
      }
      return true;
    }

    case 'f2:genesis_hydra_cast': {
      const x = Math.max(0, stackItem.xValue ?? 0);
      if (x <= 0) return true;
      const lib = state.zones.libraries[controllerId] ?? [];
      const count = Math.min(x, lib.length);
      const revealed = lib.slice(0, count);
      const bestId = revealed
        .filter((id) => {
          const c = state.cards[id];
          return Boolean(c && isPermanentCard(c.card) && !isLand(c.card) && (c.card.cmc ?? 0) <= x);
        })
        .sort((a, b) => (state.cards[b]?.card.cmc ?? 0) - (state.cards[a]?.card.cmc ?? 0))[0];
      if (bestId && state.cards[bestId]) {
        const chosen = state.cards[bestId];
        chosen.controllerId = controllerId;
        const enterTapped = evaluateEnteredTapped(state, bestId).entersTapped;
        moveCardToZone(state, bestId, 'battlefield', {
          toOwnerId: controllerId,
          tapped: enterTapped,
          events,
          onEnteredBattlefield: (enteredId) => {
            if (isPlaneswalker(chosen.card)) {
              state.cards[enteredId] = initPlaneswalkerCounters(state.cards[enteredId]);
            }
            cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
          },
        });
        events.push(`Genesis Hydra puts ${chosen.card.name} onto the battlefield.`);
      }
      shufflePlayerLibrary(state, controllerId);
      return true;
    }

    case 'f2:gilded_drake_etb': {
      if (!selfInst || selfInst.zone !== 'battlefield') return true;
      const oppCrea = pickTargetPermanentF2(
        state,
        stackItem.targets,
        controllerId,
        (c) =>
          c.controllerId !== controllerId &&
          (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)),
        true
      );
      if (oppCrea) {
        const oppCtrl = oppCrea.controllerId;
        selfInst.controllerId = oppCtrl;
        oppCrea.controllerId = controllerId;
        selfInst.summoningSick = true;
        oppCrea.summoningSick = true;
        removePermanentFromCombat(state, selfInst.instanceId);
        removePermanentFromCombat(state, oppCrea.instanceId);
        events.push(`Gilded Drake exchanges control with ${oppCrea.card.name}.`);
      } else {
        const prevFace = selfInst.activeFaceIndex ?? 0;
        moveCardToZone(state, selfInst.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl, pf) =>
            cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: pf ?? prevFace }, events),
        });
        emitF2Trigger(cb, state, 'sacrifice', { sourceInstanceId: selfInst.instanceId, actorPlayerId: controllerId }, events);
        events.push('Gilded Drake is sacrificed (no exchange made).');
      }
      return true;
    }

    case 'f2:hammers_of_moradin_tap': {
      for (const opp of state.players) {
        if (opp.id === controllerId || opp.eliminated) continue;
        const oppCrea = state.zones.battlefield
          .map((id) => state.cards[id])
          .find(
            (c) =>
              c &&
              !isPhasedOut(c) &&
              !c.tapped &&
              c.controllerId === opp.id &&
              (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)) &&
              canTargetPermanent(state, c.instanceId, controllerId, lm)
          );
        if (oppCrea) {
          oppCrea.tapped = true;
          cb.onTapOpponentCreature?.(state, controllerId, oppCrea.instanceId, events);
          events.push(`Hammers of Moradin taps ${oppCrea.card.name}.`);
        }
      }
      return true;
    }

    case 'f2:hardbristle_bandit_crime': {
      if (selfInst && selfInst.zone === 'battlefield') {
        selfInst.tapped = false;
        events.push('Hardbristle Bandit untaps.');
      }
      return true;
    }

    case 'f2:harvestrite_host_etb': {
      if (!selfInst) return true;
      const target = pickTargetPermanentF2(
        state,
        stackItem.targets,
        controllerId,
        (c) =>
          c.controllerId === controllerId &&
          (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)),
        false
      );
      if (target) {
        target.tempPowerMod += 1;
        events.push(`Harvestrite Host gives ${target.card.name} +1/+0 until end of turn.`);
      }
      const key = `harvestrite_res_t${state.turnNumber}`;
      const resCount = (parseInt(getInternalTagValue(selfInst, key) ?? '0', 10) || 0) + 1;
      setInternalTag(selfInst, key, String(resCount));
      if (resCount === 2) {
        cb.drawCards(state, controllerId, 1, events);
        events.push('Harvestrite Host draws a card (second resolution this turn).');
      }
      return true;
    }

    case 'f2:havoc_eater_etb': {
      if (!selfInst || selfInst.zone !== 'battlefield') return true;
      let totalPower = 0;
      let goadedCount = 0;
      for (const opp of state.players) {
        if (opp.id === controllerId || opp.eliminated) continue;
        const bestOppCrea = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter(
            (c): c is CardInstance =>
              Boolean(
                c &&
                  !isPhasedOut(c) &&
                  c.controllerId === opp.id &&
                  (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)) &&
                  canTargetPermanent(state, c.instanceId, controllerId, lm)
              )
          )
          .sort(
            (a, b) =>
              (getEffectivePowerToughness(state, b.instanceId, lm)?.power ?? 0) -
              (getEffectivePowerToughness(state, a.instanceId, lm)?.power ?? 0)
          )[0];
        if (bestOppCrea) {
          goadPermanentF2(state, bestOppCrea.instanceId, controllerId, events);
          totalPower += Math.max(0, getEffectivePowerToughness(state, bestOppCrea.instanceId, lm)?.power ?? 0);
          goadedCount += 1;
        }
      }
      if (totalPower > 0) {
        addCountersF2(state, selfInst, '+1/+1', totalPower, controllerId, cb, events);
      }
      events.push(`Havoc Eater goads ${goadedCount} creature(s) and gets ${totalPower} +1/+1 counter(s).`);
      return true;
    }

    case 'f2:hazardroot_herbalist_attacks': {
      const explicitTarget =
        stackItem.targets.length > 0
          ? pickTargetPermanentF2(
              state,
              stackItem.targets,
              controllerId,
              (c) =>
                c.controllerId === controllerId &&
                (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)),
              false
            )
          : null;
      const target =
        explicitTarget ??
        (stackItem.targets.length === 0
          ? (pickTargetPermanentF2(
              state,
              [],
              controllerId,
              (c) =>
                c.controllerId === controllerId &&
                c.isToken &&
                (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)),
              false
            ) ??
            pickTargetPermanentF2(
              state,
              [],
              controllerId,
              (c) =>
                c.controllerId === controllerId &&
                (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)),
              false
            ))
          : null);
      if (target) {
        target.tempPowerMod += 1;
        if (target.isToken) {
          addTempKeywordF2(state, target, 'Deathtouch');
          events.push(`Hazardroot Herbalist gives token ${target.card.name} +1/+0 and deathtouch until end of turn.`);
        } else {
          events.push(`Hazardroot Herbalist gives ${target.card.name} +1/+0 until end of turn.`);
        }
      }
      return true;
    }

    case 'f2:heliod_gain_life': {
      const target = pickTargetPermanentF2(
        state,
        stackItem.targets,
        controllerId,
        (c) =>
          c.controllerId === controllerId &&
          ((lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)) ||
            (lm?.[c.instanceId]?.isEnchantment ?? isEnchantment(c.card))),
        false
      );
      if (target) {
        addCountersF2(state, target, '+1/+1', 1, controllerId, cb, events);
        events.push(`Heliod puts a +1/+1 counter on ${target.card.name}.`);
      }
      return true;
    }

    case 'f2:heliod_lifelink': {
      const target = pickTargetPermanentF2(
        state,
        stackItem.targets,
        controllerId,
        (c) =>
          c.instanceId !== stackItem.sourceInstanceId &&
          (lm?.[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber)),
        false
      );
      if (target) {
        addTempKeywordF2(state, target, 'Lifelink');
        events.push(`Heliod gives ${target.card.name} lifelink until end of turn.`);
      }
      return true;
    }

    case 'f2:hero_of_iroas_heroic': {
      if (selfInst && selfInst.zone === 'battlefield') {
        addCountersF2(state, selfInst, '+1/+1', 1, controllerId, cb, events);
        events.push('Hero of Iroas Heroic puts a +1/+1 counter on it.');
      }
      return true;
    }

    case 'f2:hero_of_leina_tower_heroic': {
      if (!selfInst || selfInst.zone !== 'battlefield') return true;
      // Pay available floating mana (or up to X if requested via xValue) for Heroic X
      const poolTotal =
        controller.manaPool.W +
        controller.manaPool.U +
        controller.manaPool.B +
        controller.manaPool.R +
        controller.manaPool.G +
        controller.manaPool.C;
      const desiredX = stackItem.xValue !== undefined && stackItem.xValue > 0 ? stackItem.xValue : poolTotal;
      if (desiredX > 0) {
        const payCost = parseManaCost(`{${desiredX}}`);
        if (executeAutoTapAndPayF2(state, controller, payCost, lm)) {
          addCountersF2(state, selfInst, '+1/+1', desiredX, controllerId, cb, events);
          events.push(`Hero of Leina Tower pays {${desiredX}} and gets ${desiredX} +1/+1 counter(s).`);
        }
      }
      return true;
    }

    case 'f2:hungering_hydra_dmg': {
      const amt = Math.max(0, stackItem.xValue ?? 0);
      if (selfInst && selfInst.zone === 'battlefield' && amt > 0) {
        addCountersF2(state, selfInst, '+1/+1', amt, controllerId, cb, events);
        events.push(`Hungering Hydra gets ${amt} +1/+1 counter(s).`);
      }
      return true;
    }

    case 'f2:interceptor_gy_return': {
      if (!selfInst || selfInst.zone !== 'graveyard') return true;
      const cost = parseManaCost('{2}{B}');
      if (!executeAutoTapAndPayF2(state, controller, cost, lm)) return true;
      selfInst.controllerId = controllerId;
      moveCardToZone(state, selfInst.instanceId, 'battlefield', {
        toOwnerId: controllerId,
        tapped: true,
        events,
        onEnteredBattlefield: (enteredId) => {
          cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
        },
      });
      const defRef = stackItem.targets.find((t): t is { type: 'player'; playerId: string } => t.type === 'player');
      const defPlayerId = defRef?.playerId ?? state.players.find((p) => p.id !== controllerId && !p.eliminated)?.id;
      if (state.combat.active && defPlayerId && state.cards[selfInst.instanceId]?.zone === 'battlefield') {
        state.combat.attackers.push({
          attackerId: selfInst.instanceId,
          defendingPlayerId: defPlayerId,
          blockerIds: [],
          blocked: false,
        });
      }
      events.push("Interceptor, Shadow's Hound returns from graveyard tapped and attacking.");
      return true;
    }

    case 'f2:jackdaw_savior_dies': {
      const deadMv = Math.max(0, stackItem.xValue ?? 0);
      const gy = state.zones.graveyards[controllerId] ?? [];
      const explicitRef = stackItem.targets.find((t): t is { type: 'card'; instanceId: string } => t.type === 'card');
      const explicitCard =
        explicitRef && gy.includes(explicitRef.instanceId) ? state.cards[explicitRef.instanceId] : undefined;
      const candidate =
        explicitCard &&
        explicitCard.ownerId === controllerId &&
        isCreature(explicitCard.card) &&
        (explicitCard.card.cmc ?? 0) < deadMv
          ? explicitCard
          : !explicitRef
            ? gy
                .filter((id) => id !== stackItem.sourceInstanceId)
                .map((id) => state.cards[id])
                .filter((c): c is CardInstance => Boolean(c && isCreature(c.card) && (c.card.cmc ?? 0) < deadMv))
                .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0]
            : undefined;
      if (candidate) {
        candidate.controllerId = controllerId;
        const enterTapped = evaluateEnteredTapped(state, candidate.instanceId).entersTapped;
        moveCardToZone(state, candidate.instanceId, 'battlefield', {
          toOwnerId: controllerId,
          tapped: enterTapped,
          events,
          onEnteredBattlefield: (enteredId) => {
            cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
          },
        });
        events.push(`Jackdaw Savior returns ${candidate.card.name} (MV ${candidate.card.cmc}) from graveyard to battlefield.`);
      }
      return true;
    }

    case 'f2:jacked_rabbit_ravenous_draw': {
      if ((stackItem.xValue ?? 0) >= 5) {
        cb.drawCards(state, controllerId, 1, events);
        events.push('Jacked Rabbit (Ravenous X >= 5) draws a card.');
      }
      return true;
    }

    case 'f2:jacked_rabbit_attacks': {
      if (!selfInst || selfInst.zone !== 'battlefield') return true;
      const pow = Math.max(0, getEffectivePowerToughness(state, selfInst.instanceId, lm)?.power ?? 0);
      if (pow > 0) {
        spawnF2Tokens(
          state,
          controllerId,
          {
            count: pow,
            name: 'Rabbit',
            power: 1,
            toughness: 1,
            colors: ['W'],
            typeLine: 'Token Creature — Rabbit',
          },
          events,
          cb
        );
        events.push(`Jacked Rabbit creates ${pow} 1/1 white Rabbit token(s).`);
      }
      return true;
    }

    case 'f2:kalemnes_captain_monstrosity': {
      if (!selfInst || selfInst.zone !== 'battlefield') return true;
      if (hasInternalTag(selfInst, 'monstrous')) return true;
      setInternalTag(selfInst, 'monstrous', '1');
      addCountersF2(state, selfInst, '+1/+1', 3, controllerId, cb, events);
      // Push "When this creature becomes monstrous, exile all artifacts and enchantments" trigger
      const trigEffect: CompiledCardEffect = {
        id: `f2_kalemne_monstrous_trig_${state.actionSequence}`,
        timing: 'triggered',
        actions: [sh('f2:kalemnes_captain_exile_all')],
        description: "When Kalemne's Captain becomes monstrous, exile all artifacts and enchantments.",
        tier: 'scripted',
      };
      state.stack.push({
        id: `stk_f2_kalemne_${state.actionSequence}_${state.stack.length + 1}_${selfInst.instanceId}`,
        kind: 'triggered_ability',
        sourceInstanceId: selfInst.instanceId,
        controllerId,
        cardName: selfInst.card.name,
        card: selfInst.card,
        abilityText: trigEffect.description,
        targets: [],
        automationTier: 'scripted',
        compiledEffects: [trigEffect],
        createdAtTurn: state.turnNumber,
      });
      events.push("Kalemne's Captain becomes monstrous (+3/+3 counters) and triggers artifact/enchantment exile.");
      return true;
    }

    case 'f2:kalemnes_captain_exile_all': {
      const toExile: CardInstance[] = [];
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (!c || isPhasedOut(c)) continue;
        const isArt = lm?.[id]?.isArtifact ?? isArtifact(c.card);
        const isEnch = lm?.[id]?.isEnchantment ?? isEnchantment(c.card);
        if (isArt || isEnch) toExile.push(c);
      }
      for (const c of toExile) {
        moveCardToZone(state, c.instanceId, 'exile', { events });
      }
      events.push(`Kalemne's Captain exiles ${toExile.length} artifact(s) and enchantment(s).`);
      return true;
    }

    case 'f2:kefka_end_step': {
      for (const opp of state.players) {
        if (opp.id === controllerId || opp.eliminated) continue;
        const gy = state.zones.graveyards[opp.id] ?? [];
        if (gy.length === 0) continue;
        const { value: randIdx, nextSeed } = nextInt(state.rngSeed, gy.length);
        state.rngSeed = nextSeed;
        const pickedId = gy[randIdx];
        const picked = state.cards[pickedId];
        if (!picked) continue;
        const batchKeys = new Set<string>();
        moveCardToZone(state, pickedId, 'exile', { events, batchedGyLeaveKeys: batchKeys });
        fireF2ExileFromLibOrGyTriggers(state, opp.id, 'graveyard', events, batchKeys);
        if (!isLand(picked.card) && state.stack.length <= 40) {
          // Verify cast legality (Rule of Law / Drannith Magistrate / Render Silent / legal targets for Auras & targeted spells)
          const legality = f2RuntimeHooks.checkFreeCastLegality?.(state, controllerId, picked);
          if (legality && !legality.allowed) {
            events.push(`Kefka exiles ${picked.card.name} from ${opp.name}'s graveyard (cannot be cast).`);
            continue;
          }
          // Cast exiled spell without paying its mana cost!
          moveCardToZone(state, pickedId, 'stack', { events });
          picked.controllerId = controllerId;
          const compiled = compileCard(picked.card);
          state.stack.push({
            id: `stk_kefka_cast_${state.actionSequence}_${state.stack.length + 1}_${pickedId}`,
            kind: 'spell',
            sourceInstanceId: pickedId,
            controllerId,
            cardName: picked.card.name,
            card: picked.card,
            targets: legality?.targets ? legality.targets.map((t) => ({ ...t })) : [],
            automationTier: compiled.tier,
            compiledEffects: compiled.effects,
            createdAtTurn: state.turnNumber,
          });
          f2RuntimeHooks.recordSpellCast?.(state, controllerId, picked.card);
          emitF2Trigger(
            cb,
            state,
            'cast_spell',
            { actorPlayerId: controllerId, spellCard: picked, castFromZone: 'exile', manaSpent: 0 },
            events
          );
          const mv = Math.max(0, picked.card.cmc ?? 0);
          if (mv > 0) {
            loseLifeF2(state, opp, mv, cb, events);
          }
          events.push(`Kefka exiles and casts ${picked.card.name} for free; ${opp.name} loses ${mv} life.`);
        } else {
          events.push(`Kefka exiles ${picked.card.name} from ${opp.name}'s graveyard.`);
        }
      }
      return true;
    }

    case 'f2:kinscaer_sentry_attacks': {
      const atkCount = state.combat.attackers.filter(
        (a) => state.cards[a.attackerId]?.controllerId === controllerId
      ).length;
      if (atkCount <= 0) return true;
      const hand = state.zones.hands[controllerId] ?? [];
      const candidate = hand
        .map((id) => state.cards[id])
        .filter((c): c is CardInstance => Boolean(c && isCreature(c.card) && (c.card.cmc ?? 0) <= atkCount))
        .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
      if (candidate) {
        candidate.controllerId = controllerId;
        moveCardToZone(state, candidate.instanceId, 'battlefield', {
          toOwnerId: controllerId,
          tapped: true,
          events,
          onEnteredBattlefield: (enteredId) => {
            cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
          },
        });
        const selfAtk = state.combat.attackers.find((a) => a.attackerId === stackItem.sourceInstanceId);
        const defPlayerId = selfAtk?.defendingPlayerId ?? state.players.find((p) => p.id !== controllerId && !p.eliminated)?.id;
        if (state.combat.active && defPlayerId && state.cards[candidate.instanceId]?.zone === 'battlefield') {
          state.combat.attackers.push({
            attackerId: candidate.instanceId,
            defendingPlayerId: defPlayerId,
            defendingPlaneswalkerId: selfAtk?.defendingPlaneswalkerId,
            blockerIds: [],
            blocked: false,
          });
        }
        events.push(`Kinscaer Sentry puts ${candidate.card.name} onto the battlefield tapped and attacking.`);
      }
      return true;
    }

    case 'f2:laelia_attacks': {
      const lib = state.zones.libraries[controllerId] ?? [];
      const topId = lib[0];
      const topCard = topId ? state.cards[topId] : undefined;
      if (topId && topCard) {
        const batchKeys = new Set<string>();
        moveCardToZone(state, topId, 'exile', { events, batchedGyLeaveKeys: batchKeys });
        if (topCard.zone === 'exile') {
          // "You may play that card this turn." -> expires at end of current turnNumber!
          setInternalTag(topCard, 'impulse_playable', `${controllerId}@${state.turnNumber}`);
        }
        events.push(`Laelia exiles ${topCard.card.name} (playable this turn).`);
      }
      return true;
    }

    case 'f2:liesa_return_end_step': {
      const deadRef = stackItem.targets.find((t): t is { type: 'card'; instanceId: string } => t.type === 'card');
      const deadCard = deadRef ? state.cards[deadRef.instanceId] : undefined;
      if (deadCard && !deadCard.isToken && deadCard.zone === 'graveyard') {
        setInternalTag(deadCard, 'liesa_return_end_step', '1');
        events.push(`Liesa will return ${deadCard.card.name} to its owner's hand at the beginning of the next end step.`);
      }
      return true;
    }

    case 'f2:locke_mug': {
      let milledLand = false;
      const lockeId = stackItem.sourceInstanceId;
      const mugBatchId = `${lockeId}_${state.actionSequence}_${state.stack.length}`;
      for (const p of state.players) {
        if (p.eliminated) continue;
        const lib = state.zones.libraries[p.id] ?? [];
        if (lib.length === 0) continue;
        const cid = lib[0];
        const card = state.cards[cid];
        if (!card) continue;
        moveCardToZone(state, cid, 'graveyard', { events });
        if (isLand(card.card)) {
          milledLand = true;
        } else if (card.zone === 'graveyard') {
          setInternalTag(card, 'locke_castable', `${controllerId}@${state.turnNumber}@${mugBatchId}`);
        }
      }
      if (milledLand) {
        spawnF2Tokens(
          state,
          controllerId,
          {
            count: 1,
            name: 'Treasure',
            power: 0,
            toughness: 0,
            colors: [],
            typeLine: 'Token Artifact — Treasure',
            oracleText: '{T}, Sacrifice this artifact: Add one mana of any color.',
          },
          events,
          cb
        );
      }
      events.push(`Locke mugs each player (milled land: ${milledLand ? 'Treasure created' : 'no'}).`);
      return true;
    }

    default:
      return false;
  }
}

export interface F2TriggerContext {
  sourceInstanceId?: string;
  actorPlayerId?: string;
  targetPlayerId?: string;
  batchedTriggerKeys?: Set<string>;
  spellCard?: CardInstance;
  spellStackItemId?: string;
  spellTargets?: TargetRef[];
  castFromZone?: string;
  xValue?: number;
  leftGraveyard?: boolean;
  fromLandPlay?: boolean;
  counteredSpell?: boolean;
}

/** Exact deterministic trigger predicate for all Wave F2 `f2_*` triggered abilities. */
export function matchesF2Trigger(
  state: GameState,
  perm: CardInstance,
  eff: CompiledCardEffect,
  condition: TriggerCondition,
  context: F2TriggerContext,
  getLayerMap?: () => Record<string, import('./layers').ComputedCardCharacteristics> | null
): boolean {
  // Countering a spell emits a Baral-only cast_spell notification with `counteredSpell: true`; never fire normal Wave F2 triggers!
  if (context.counteredSpell) return false;
  const isSelf = context.sourceInstanceId === perm.instanceId;
  const src = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
  const getLm = () => (getLayerMap ? getLayerMap() : null);

  switch (eff.id) {
    // Self on-cast triggers are handled directly by reducer's spell-cast trigger loop (never from battlefield)
    case 'f2_fury_storm_cast':
    case 'f2_genesis_hydra_cast':
      return false;

    // Cast-spell triggers
    case 'f2_aquatic_alchemist_cast': {
      if (condition !== 'cast_spell' || context.actorPlayerId !== perm.controllerId || !context.spellCard) return false;
      const isInstOrSorc =
        isInstant(context.spellCard.card) ||
        isSorcery(context.spellCard.card) ||
        getInternalTagValue(context.spellCard, 'casting_adventure') === '1';
      return isInstOrSorc && getInstantSorceriesCastThisTurn(state, perm.controllerId) <= 1;
    }
    case 'f2_elusive_otter_prowess': {
      if (condition !== 'cast_spell' || context.actorPlayerId !== perm.controllerId || !context.spellCard) return false;
      return !isCreature(context.spellCard.card) || getInternalTagValue(context.spellCard, 'casting_adventure') === '1';
    }
    case 'f2_questing_druid_cast': {
      if (condition !== 'cast_spell' || context.actorPlayerId !== perm.controllerId || !context.spellCard) return false;
      const isAdv = getInternalTagValue(context.spellCard, 'casting_adventure') === '1';
      const advFace = isAdv ? getAdventureFace(context.spellCard.card) : null;
      const cols: string[] = advFace ? (advFace.colors ?? []) : (context.spellCard.card.colors ?? []);
      const costStr = advFace ? advFace.manaCost : (context.spellCard.card.manaCost ?? '');
      return (
        cols.some((c) => c === 'W' || c === 'U' || c === 'B' || c === 'R') ||
        /\{[^}]*[WUBR][^}]*\}/i.test(costStr)
      );
    }
    case 'f2_scalding_viper_cast': {
      if (condition !== 'cast_spell' || !context.actorPlayerId || context.actorPlayerId === perm.controllerId || !context.spellCard) {
        return false;
      }
      const isAdv = getInternalTagValue(context.spellCard, 'casting_adventure') === '1';
      const advFace = isAdv ? getAdventureFace(context.spellCard.card) : null;
      const costStr = advFace ? advFace.manaCost : (context.spellCard.card.manaCost ?? '');
      const parsed = parseManaCost(costStr);
      // CR 202.3e: On the stack, a spell's mana value includes X multiplied by the number of {X} symbols!
      const baseMv = advFace ? parsed.cmc : (context.spellCard.card.cmc ?? parsed.cmc);
      const mv = baseMv + parsed.xCount * Math.max(0, context.xValue ?? 0);
      return mv <= 3;
    }
    case 'f2_appa_exile_cast':
      return condition === 'cast_spell' && context.actorPlayerId === perm.controllerId && context.castFromZone === 'exile';
    case 'f2_archmage_of_echoes_cast': {
      if (condition !== 'cast_spell' || context.actorPlayerId !== perm.controllerId || !context.spellCard) return false;
      if (getInternalTagValue(context.spellCard, 'casting_adventure') === '1') return false;
      if (!isPermanentCard(context.spellCard.card)) return false;
      const tl = context.spellCard.card.typeLine.toLowerCase();
      return tl.includes('faerie') || tl.includes('wizard') || hasKeyword(context.spellCard.card.keywords, 'changeling');
    }
    case 'f2_crypt_ghast_extort':
      return condition === 'cast_spell' && context.actorPlayerId === perm.controllerId;
    case 'f2_don_andres_cast': {
      if (condition !== 'cast_spell' || context.actorPlayerId !== perm.controllerId || !context.spellCard) return false;
      if (context.spellCard.ownerId === perm.controllerId) return false;
      return !isCreature(context.spellCard.card) || getInternalTagValue(context.spellCard, 'casting_adventure') === '1';
    }
    case 'f2_dreamtide_whale_proliferate': {
      if (condition !== 'cast_spell' || !context.actorPlayerId) return false;
      const caster = state.players.find((p) => p.id === context.actorPlayerId);
      return Boolean(caster && caster.cardsCastThisTurn === 2);
    }
    case 'f2_hero_of_iroas_heroic':
    case 'f2_hero_of_leina_tower_heroic': {
      if (condition !== 'cast_spell' || context.actorPlayerId !== perm.controllerId) return false;
      return Boolean(context.spellTargets?.some((t) => t.type === 'card' && t.instanceId === perm.instanceId));
    }

    // ETB triggers
    case 'f2_illithid_harvester_etb':
    case 'f2_angel_of_serenity_etb':
    case 'f2_appa_airbend_etb':
    case 'f2_bogardan_hellkite_etb':
    case 'f2_cloud_midgar_etb':
    case 'f2_curious_colossus_etb':
    case 'f2_deputy_of_detention_etb':
    case 'f2_emberwilde_captain_etb':
    case 'f2_faerie_impostor_etb':
    case 'f2_fomo_etb':
    case 'f2_fury_etb':
    case 'f2_gilded_drake_etb':
    case 'f2_havoc_eater_etb':
      return condition === 'etb' && isSelf;

    case 'f2_dwynens_elite_etb': {
      if (condition !== 'etb' || !isSelf) return false;
      const lm = getLm();
      return state.zones.battlefield.some((bid) => {
        if (bid === perm.instanceId) return false;
        const c = state.cards[bid];
        return Boolean(c && !isPhasedOut(c) && c.controllerId === perm.controllerId && hasBattlefieldCreatureSubtype(state, c, 'elf', lm));
      });
    }
    case 'f2_feasting_troll_king_etb':
      return (
        condition === 'etb' &&
        isSelf &&
        (context.castFromZone === 'hand' || getInternalTagValue(perm, 'cast_from_hand') === '1')
      );
    case 'f2_jacked_rabbit_etb':
      return condition === 'etb' && isSelf && (context.xValue ?? 0) >= 5;
    case 'f2_agate_instigator_etb':
    case 'f2_daxos_etb': {
      if (condition !== 'etb' || isSelf || !src || src.controllerId !== perm.controllerId) return false;
      const lm = getLm();
      return lm?.[src.instanceId] ? lm[src.instanceId].isCreature : isActiveCreature(src, state.turnNumber);
    }
    case 'f2_akoum_battlesinger_etb': {
      if (condition !== 'etb' || !src) return false;
      if (isSelf) return true;
      if (src.controllerId !== perm.controllerId) return false;
      return hasBattlefieldCreatureSubtype(state, src, 'ally', getLm());
    }
    case 'f2_harvestrite_host_etb': {
      if (condition !== 'etb' || !src) return false;
      if (isSelf) return true;
      if (src.controllerId !== perm.controllerId) return false;
      return hasBattlefieldCreatureSubtype(state, src, 'rabbit', getLm());
    }

    // Landfall triggers
    case 'f2_deep_gnome_terramancer':
      return condition === 'landfall' && !context.fromLandPlay && Boolean(src && src.controllerId !== perm.controllerId);

    // Attack triggers
    case 'f2_karvanista_attacks':
    case 'f2_azure_beastbinder_attacks':
    case 'f2_elvish_mariner_attacks':
    case 'f2_hammers_myriad':
    case 'f2_hammers_tap':
    case 'f2_jacked_rabbit_attacks':
    case 'f2_kinscaer_sentry_attacks':
    case 'f2_laelia_attacks':
    case 'f2_locke_mug':
      return condition === 'attacks' && isSelf;

    case 'f2_fomo_delirium':
      return condition === 'attacks' && isSelf && countDeliriumTypesF2(state, perm.controllerId) >= 4;

    case 'f2_brutal_hordechief_attacks': {
      if (condition !== 'attacks' || !src || src.controllerId !== perm.controllerId) return false;
      const lm = getLm();
      return lm?.[src.instanceId] ? lm[src.instanceId].isCreature : isActiveCreature(src, state.turnNumber);
    }
    case 'f2_hazardroot_herbalist_attacks': {
      if (condition !== 'attacks' || !src || src.controllerId !== perm.controllerId) return false;
      if (context.batchedTriggerKeys) {
        const bKey = `f2_hazardroot::${perm.instanceId}`;
        if (context.batchedTriggerKeys.has(bKey)) return false;
        context.batchedTriggerKeys.add(bKey);
      }
      return true;
    }

    // Combat damage to player
    case 'f2_ashling_extinguisher_dmg':
    case 'f2_fallen_shinobi_dmg':
      return condition === 'deals_combat_damage_to_player' && isSelf && Boolean(context.targetPlayerId);

    // Dies triggers
    case 'f2_daxos_dies': {
      if (condition !== 'dies' || isSelf || !src || context.actorPlayerId !== perm.controllerId) return false;
      return src.lastKnownInfo !== undefined ? src.lastKnownInfo.isCreature : isCreature(src.card);
    }
    case 'f2_liesa_dies': {
      if (condition !== 'dies' || isSelf || !src || src.isToken || context.actorPlayerId !== perm.controllerId) return false;
      return src.lastKnownInfo !== undefined ? src.lastKnownInfo.isCreature : isCreature(src.card);
    }
    case 'f2_jackdaw_savior_dies': {
      if (condition !== 'dies' || !src || context.actorPlayerId !== perm.controllerId) return false;
      const deadWasCrea = src.lastKnownInfo !== undefined ? src.lastKnownInfo.isCreature : isCreature(src.card);
      if (!deadWasCrea) return false;
      if (isSelf) return true;
      // CR 608.2h: Inspect pre-departure LKI keywords (captures temp-granted Flying like Yip Yip! AND respects Layer-6 ability strips!)
      const kws =
        src.lastKnownInfo?.keywords ?? [
          ...(src.card.keywords ?? []),
          ...(src.grantedKeywords ?? []),
          ...(src.tempGrantedKeywords ?? []),
        ];
      return hasKeyword(kws, 'flying');
    }
    case 'f2_goldvein_hydra_dies':
    case 'f2_market_gnome_dies':
      return condition === 'dies' && isSelf;

    // Leaves battlefield
    case 'f2_angel_of_serenity_ltb':
      return condition === 'leaves_battlefield' && !context.leftGraveyard && isSelf;

    // Phase/step triggers
    case 'f2_cactuar_end_step':
      return condition === 'end_step' && context.actorPlayerId === perm.controllerId && perm.enteredBattlefieldTurn !== state.turnNumber;
    case 'f2_kefka_end_step':
      return condition === 'end_step' && context.actorPlayerId === perm.controllerId;
    case 'f2_dreamshackle_geist_combat':
      return condition === 'beginning_of_combat' && context.actorPlayerId === perm.controllerId;

    // Life gain
    case 'f2_heliod_gain_life':
      return condition === 'gain_life' && context.actorPlayerId === perm.controllerId;

    default:
      return false;
  }
}

/** Context-propagated target builder for Wave F2 `f2_*` triggers (returns null to fall through to default). */
export function buildF2TriggeredTargets(
  state: GameState,
  perm: CardInstance,
  eff: CompiledCardEffect,
  context: F2TriggerContext
): TargetRef[] | null {
  switch (eff.id) {
    case 'f2_scalding_viper_cast':
      return context.actorPlayerId ? [{ type: 'player', playerId: context.actorPlayerId }] : [];
    case 'f2_archmage_of_echoes_cast':
      return context.spellStackItemId ? [{ type: 'stack', stackItemId: context.spellStackItemId }] : [];
    case 'f2_ashling_extinguisher_dmg':
    case 'f2_fallen_shinobi_dmg':
    case 'f2_brutal_hordechief_attacks':
      return context.targetPlayerId ? [{ type: 'player', playerId: context.targetPlayerId }] : [];
    case 'f2_liesa_dies':
      return context.sourceInstanceId ? [{ type: 'card', instanceId: context.sourceInstanceId }] : [];
    case 'f2_jackdaw_savior_dies': {
      const deadInst = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      const deadMv = deadInst?.lastKnownInfo ? deadInst.lastKnownInfo.manaValue : (deadInst?.card.cmc ?? 0);
      const gy = state.zones.graveyards[perm.controllerId] ?? [];
      const cand = gy
        .filter((id) => id !== context.sourceInstanceId)
        .map((id) => state.cards[id])
        .filter((c): c is CardInstance => Boolean(c && isCreature(c.card) && (c.card.cmc ?? 0) < deadMv))
        .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
      return cand ? [{ type: 'card', instanceId: cand.instanceId }] : [];
    }
    default:
      return null;
  }
}
