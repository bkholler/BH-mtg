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
  effectBelongsToActiveFace,
  getActiveFaceOracleText,
  getActiveFaceTypeLine,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  getSelectedModeClauses,
  hasActiveLayerEffects,
  hasKeyword,
  hasPrintedChangeling,
  isActiveCreature,
  isActiveLegendary,
  isActivePlaneswalker,
  isArtifact,
  isAura,
  isBasicLand,
  isCreature,
  isCrewedVehicle,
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
import { compileCard, compileModalModeClauses } from './compiler';
import {
  evaluateCardCharacteristics,
  evaluateContinuousEffects,
  type ComputedCardCharacteristics,
} from './layers';
import {
  addPlayerRestrictedMana,
  computeAutoTapPlan,
  createEmptyManaPool,
  getSpendableManaPoolForContext,
  parseManaCost,
  payManaCost,
  payManaFromPoolForContext,
} from './mana';
import { damagePlaneswalker, getStartingLoyalty, initPlaneswalkerCounters } from './planeswalkers';
import {
  applyCounterReplacements,
  applyDamageReplacements,
  applyLifeChangeReplacements,
  applyPlayerCounterReplacements,
  applyTokenReplacements,
  evaluateEnteredTapped,
  isPhasedOut,
} from './replacements';
import { nextInt, shuffleArray } from './rng';
import {
  executeExtendedScriptedHandler,
  IMPLEMENTED_STATIC_ENGINE_IDS,
  parseExtHandledFlatCostClauses,
  type ExtendedRuntimeCallbacks,
} from './runtimeHandlers';
import {
  executeFdtomlinWaveF2Handler,
  fireF2CreatureDamagedHooks,
  getRequiredTargetForF2ScriptId,
  getTurnNoncombatDamageToOpponents,
  HANDLED_F2_SCRIPT_IDS,
  recordNoncombatDamageToOpponent,
} from './fdtomlinSpellsCreaturesA';
import {
  appendLog,
  canTargetPermanent,
  canTargetPlayer,
  checkWinCondition,
  eliminatePlayer,
  playerCantWinGame,
  getCardsDrawnThisTurn,
  getDescendedThisTurn,
  getInstantSorceriesCastThisTurn,
  getInternalTagValue,
  getLastLifeGained,
  getOpponentCreaturesExiledThisTurn,
  getPlayerSpeed,
  getSpellCopiesCreatedThisTurn,
  getStablePlayerTagAnchor,
  getTokensCreatedThisTurn,
  hasCardBeenExiledThisTurn,
  hasPlayerAttackedThisTurn,
  isLegalAuraHost,
  moveCardToZone,
  payLifeWithAshiokReplacement,
  recordCreatureDamagedBySource,
  recordSpellCopyCreatedThisTurn,
  recordTokensCreatedThisTurn,
  recordTurnLifeChange,
  recordTurnSpellCast,
  removeInternalTag,
  removePermanentFromCombat,
  setInternalTag,
  shufflePlayerLibrary,
  tryApplyUmbraArmor,
} from './sba';

// ============================================================================
// Public Types
// ============================================================================

export type DynamicRuntimeCallbacks = ExtendedRuntimeCallbacks;

/**
 * Safely emit any `TriggerCondition` (including `'sacrifice'` and `'discard'`) while keeping
 * `DynamicRuntimeCallbacks['fireTrigger']` structurally compatible with `effects.ts`.
 */
function emitTrigger(
  cb: DynamicRuntimeCallbacks,
  state: GameState,
  condition: TriggerCondition,
  context: {
    sourceInstanceId?: string;
    actorPlayerId?: string;
    xValue?: number;
    producedColor?: ManaColor;
    counterType?: string;
    counterAmount?: number;
    sacrificedCard?: CardData;
    previousActiveFaceIndex?: number;
    extraObservers?: Array<{ instanceId: string; controllerId: string; activeFaceIndex?: number }>;
    simultaneousDiedIds?: Set<string>;
    selfAbilitiesRemoved?: boolean;
    destroyedByPlayerId?: string;
    spellCard?: CardInstance;
    spellStackItemId?: string;
    castFromZone?: 'hand' | 'graveyard' | 'exile' | 'command' | 'library';
    manaSpent?: number;
    fromLandPlay?: boolean;
    counteredSpell?: boolean;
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
        sacrificedCard?: CardData;
        previousActiveFaceIndex?: number;
        extraObservers?: Array<{ instanceId: string; controllerId: string; activeFaceIndex?: number }>;
        simultaneousDiedIds?: Set<string>;
        selfAbilitiesRemoved?: boolean;
        spellCard?: CardInstance;
        spellStackItemId?: string;
        castFromZone?: 'hand' | 'graveyard' | 'exile' | 'command' | 'library';
        manaSpent?: number;
        fromLandPlay?: boolean;
        counteredSpell?: boolean;
      },
      evs: string[]
    ) => void
  )(state, condition, context, events);
}

export type DynamicRequiredTargetKind =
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
  | 'own_planeswalker';

export interface DynamicStaticPTOptions {
  /** Skip star/star CDAs already computed by `layers.ts` (`evaluateCdaStarValue`) to avoid double-counting. */
  skipLayerHandledCdas?: boolean;
  /** Skip opponent-wide static debuffs already applied by `layers.ts` when layer pipeline ran. */
  skipLayerHandledGlobalDebuffs?: boolean;
  /** Read-only batch token (e.g. `precomputedLayerMap`) scoped to a single mutation-free read pass. */
  batchCacheKey?: object | null;
}

export interface DynamicCostReductionOptions {
  /** Skip patterns already summed by `runtimeHandlers.ts` (`getExtendedSpellCostReduction`). */
  skipExtendedHandled?: boolean;
  /** Optional precomputed CR 613 battlefield layer map (respects Layer 6 ability removal!). */
  precomputedLayerMap?: Record<string, ComputedCardCharacteristics> | null;
}

interface GameStateWithMonarch extends GameState {
  monarchPlayerId?: string | null;
}

// ============================================================================
// Constants & Deterministic Helpers (ZERO non-deterministic RNG, ZERO module mutables!)
// ============================================================================

const WUBRG: readonly ManaColor[] = ['W', 'U', 'B', 'R', 'G'];
const ALL_MANA: readonly ManaColor[] = ['W', 'U', 'B', 'R', 'G', 'C'];

const KEYWORD_COUNTERS = new Set<string>([
  'flying',
  'first strike',
  'double strike',
  'deathtouch',
  'haste',
  'hexproof',
  'indestructible',
  'lifelink',
  'menace',
  'reach',
  'trample',
  'vigilance',
  'defender',
  'shroud',
  'shadow',
  'decayed',
]);

const STANDARD_ARTIFACT_TOKENS: Record<
  string,
  { name: string; typeLine: string; colors: ManaColor[]; power: number; toughness: number }
> = {
  treasure: { name: 'Treasure', typeLine: 'Token Artifact — Treasure', colors: [], power: 0, toughness: 0 },
  clue: { name: 'Clue', typeLine: 'Token Artifact — Clue', colors: [], power: 0, toughness: 0 },
  food: { name: 'Food', typeLine: 'Token Artifact — Food', colors: [], power: 0, toughness: 0 },
  blood: { name: 'Blood', typeLine: 'Token Artifact — Blood', colors: [], power: 0, toughness: 0 },
  map: { name: 'Map', typeLine: 'Token Artifact — Map', colors: [], power: 0, toughness: 0 },
  powerstone: { name: 'Powerstone', typeLine: 'Token Artifact — Powerstone', colors: [], power: 0, toughness: 0 },
  gold: { name: 'Gold', typeLine: 'Token Artifact — Gold', colors: [], power: 0, toughness: 0 },
  junk: { name: 'Junk', typeLine: 'Token Artifact — Junk', colors: [], power: 0, toughness: 0 },
  incubator: { name: 'Incubator', typeLine: 'Token Artifact — Incubator', colors: [], power: 0, toughness: 0 },
  role: { name: 'Role', typeLine: 'Token Enchantment — Aura Role', colors: [], power: 0, toughness: 0 },
  shard: { name: 'Shard', typeLine: 'Token Enchantment — Shard', colors: [], power: 0, toughness: 0 },
};

const BASIC_SUBTYPE_NAMES = ['plains', 'island', 'swamp', 'mountain', 'forest'] as const;

const COLOR_WORD_TO_CODE: Record<string, ManaColor> = {
  white: 'W',
  blue: 'U',
  black: 'B',
  red: 'R',
  green: 'G',
  colorless: 'C',
};

const SINGULAR_TRIBE_MAP: Record<string, string> = {
  elves: 'elf',
  wolves: 'wolf',
  werewolves: 'werewolf',
  dwarves: 'dwarf',
  caves: 'cave',
  graves: 'grave',
  waves: 'wave',
  knives: 'knife',
  thieves: 'thief',
  leaves: 'leaf',
  halves: 'half',
  wives: 'wife',
  calves: 'calf',
  loaves: 'loaf',
  shelves: 'shelf',
  sheaves: 'sheaf',
  allies: 'ally',
  faeries: 'faerie',
  zombies: 'zombie',
  goblins: 'goblin',
  vampires: 'vampire',
  dragons: 'dragon',
  angels: 'angel',
  demons: 'demon',
  humans: 'human',
  soldiers: 'soldier',
  knights: 'knight',
  wizards: 'wizard',
  warriors: 'warrior',
  rogues: 'rogue',
  clerics: 'cleric',
  shamans: 'shaman',
  druids: 'druid',
  pirates: 'pirate',
  dinosaurs: 'dinosaur',
  merfolk: 'merfolk',
  slivers: 'sliver',
  spirits: 'spirit',
  elementals: 'elemental',
  eldrazi: 'eldrazi',
  hydras: 'hydra',
  beasts: 'beast',
  birds: 'bird',
  cats: 'cat',
  dogs: 'dog',
  squirrels: 'squirrel',
  rats: 'rat',
  snakes: 'snake',
  spiders: 'spider',
  saprolings: 'saproling',
  fungi: 'fungus',
  funguses: 'fungus',
  phyrexians: 'phyrexian',
  myr: 'myr',
  constructs: 'construct',
  golems: 'golem',
  thopters: 'thopter',
  servos: 'servo',
  ninjas: 'ninja',
  samurai: 'samurai',
  monks: 'monk',
  assassins: 'assassin',
  berzerkers: 'berserker',
  berserkers: 'berserker',
  giants: 'giant',
  trolls: 'troll',
  ogres: 'ogre',
  orcs: 'orc',
  halflings: 'halfling',
  minotaurs: 'minotaur',
  centaurs: 'centaur',
  treefolk: 'treefolk',
  plants: 'plant',
  insects: 'insect',
  horrors: 'horror',
  nightmares: 'nightmare',
  skeletons: 'skeleton',
  shades: 'shade',
  wraiths: 'wraith',
  sphinxes: 'sphinx',
  phoenixes: 'phoenix',
  drakes: 'drake',
  griffins: 'griffin',
  pegasi: 'pegasus',
  unicorns: 'unicorn',
  horses: 'horse',
  foxes: 'fox',
  mice: 'mouse',
  rabbits: 'rabbit',
  otters: 'otter',
  raccoons: 'raccoon',
  bats: 'bat',
  frogs: 'frog',
  lizards: 'lizard',
  turtles: 'turtle',
  crabs: 'crab',
  krakens: 'kraken',
  leviathans: 'leviathan',
  octopuses: 'octopus',
  serpents: 'serpent',
  sharks: 'shark',
  whales: 'whale',
  wurms: 'wurm',
  devils: 'devil',
  imps: 'imp',
  satyrs: 'satyr',
  nymphs: 'nymph',
  gods: 'god',
  avatars: 'avatar',
  elders: 'elder',
  praetors: 'praetor',
  archons: 'archon',
  scouts: 'scout',
  artificers: 'artificer',
  advisors: 'advisor',
  nobles: 'noble',
  citizens: 'citizen',
  outlaws: 'outlaw',
  mercenaries: 'mercenary',
  warlocks: 'warlock',
  bards: 'bard',
  rangers: 'ranger',
  mounts: 'mount',
  vehicles: 'vehicle',
  armies: 'army',
  all: 'all',
};

const OUTLAW_TYPES = ['assassin', 'mercenary', 'pirate', 'rogue', 'warlock'] as const;

const KEYWORD_SCRIPT_PREFIXES = new Set<string>([
  'cycling',
  'kicker',
  'multikicker',
  'overload',
  'evoke',
  'flashback',
  'escape',
  'unearth',
  'eternalize',
  'embalm',
  'encore',
  'ninjutsu',
  'buyback',
  'suspend',
  'foretell',
  'plot',
  'madness',
  'miracle',
  'spectacle',
  'surge',
  'prowl',
  'dash',
  'blitz',
  'mutate',
  'bestow',
  'disturb',
  'emerge',
  'craft',
  'offspring',
  'squad',
  'bargain',
  'gift',
  'spree',
  'warp',
  'disguise',
  'morph',
  'megamorph',
  'prototype',
  'reconfigure',
  'channel',
  'transmute',
  'bloodrush',
  'reinforce',
  'outlast',
  'scavenge',
  'cleave',
  'impending',
  'saddle',
  'station',
  'freerunning',
  'web_slinging',
  'jump_start',
  'retrace',
  'aftermath',
  'adventure',
  'backup',
  'fabricate',
  'modular',
  'annihilator',
  'myriad',
  'melee',
  'battle_cry',
  'dethrone',
  'evolve',
  'exploit',
  'mentor',
  'renown',
  'riot',
  'soulbond',
  'training',
  'tribute',
  'undaunted',
  'assist',
  'convoke',
  'delve',
  'improvise',
  'affinity',
  'dredge',
  'rebound',
  'hideaway',
  'imprint',
  'living_weapon',
  'for_mirrodin',
  'job_select',
  'exhaust',
  'start_your_engines',
  'daybound',
  'nightbound',
]);

const VALID_V4_STATIC_KINDS = new Set<string>([
  'tribal_pt',
  'anthem_pt',
  'anthem_kw',
  'scale_pt',
  'equip_legendary_pt',
  'cost_reduce',
  'cost_reduce_first',
]);

/**
 * Strict allowlist of `v4:static:ability:<slug>` entries backed by genuine live enforcement
 * in engine evaluators/reducer/replacements/effects/deckValidator.
 * Any unimplemented `v4:static:ability:*` slug MUST return `false` (fail-closed!).
 */
export const IMPLEMENTED_V4_STATIC_ABILITIES: ReadonlySet<string> = new Set<string>([
  'spells_flash',
  'grant_flash',
  'first_creature_flash',
  'play_tribe_from_top',
  'play_from_top',
  'look_top_of_library',
  'maralen_free_cast',
  'partner',
  'partner_father_son',
  'partner_friends_forever',
  'partner_survivors',
  'can_be_commander',
  'choose_a_background',
  'friends_forever',
  'doctors_companion',
  'no_max_hand_size',
  'no_max_hand',
  'double_triggers',
  'suppress_opp_etb',
  'double_tokens',
  'ojer_taq_triple_tokens',
  'chatterfang_squirrel_replacement',
  'double_counters',
  'hardened_scales',
  'counter_plus_one',
  'triple_damage',
  'solphim_double_noncombat',
  'torbran_plus2_red_damage',
  'double_life',
  'pearl_ear_aura_affinity',
  'momo_flying_cost_reduce',
  'ragost_artifacts_are_foods',
  'omniscience_free_hand',
  'self_cost_reduce',
  'self_cost_reduction',
  'enchant_creature_an_opponent_controls',
  'enchant_modified_creature',
  'enchant_creature_with_another_aura_attached_to_it',
  'multi_copy_deck',
  'evelyn_play_exile',
  'class_level_2',
  'class_level_3',
  'class_level_4',
  'enduring_vitality_mana',
  'jaheira_tokens_mana',
  'utopia_sprawl_mana',
  'lignify_aura',
  'kenriths_transformation_aura',
  'song_of_the_dryads_aura',
  'vigor_damage_to_counters',
  'ancient_adamantoise_redirect',
  'champion_lambholt_evasion',
  'frenzied_baloth_static',
  'twinning_staff_extra_copy',
  'beastmaster_ascension_anthem',
  'chitterspitter_anthem',
  'clone_enter_as_copy',
  'neverwinter_hydra_etb',
  'stuffy_doll_redirect',
  'benders_waterskin_untap',
  'purple_worm_morbid_cost',
  'brazen_borrower_blocks_fliers',
  'tendershoot_dryad_lord',
  'doesnt_untap',
  'untap_own_creatures_each_untap',
  'conditional_etb_tapped',
  'unblockable',
  'attacks_each_combat',
  'delayed_sac_eot',
  'enters_counters',
  'enchant_creature_you_control',
  'keep_unspent_mana',
  'choose_on_etb',
  'grant_mana_ability',
  'leyline_opening_hand',
  'toughness_damage',
  'galazeth_artifact_mana',
  'mmmenon_artifact_mana',
  // Wave F2 `fdtomlin` live static mechanics
  'splice_onto_arcane',
  'aftermath',
  'elusive_otter_evasion',
  'spree',
  'foil_alt_cost',
  'lovestruck_beast_attack_cond',
  'phyrexian_purge_life_cost',
  'adventure_creature',
  'foretell_3_b',
  'cast_only_opp_combat',
  'tiered',
  'archetype_of_courage',
  'azure_beastbinder_evasion',
  'body_of_knowledge_dmg_draw',
  'chandras_incinerator_noncombat',
  'cloud_midgar_doubler',
  'codsworth_commander_ward',
  'crypt_ghast_swamp_mana',
  'daxos_devotion_toughness',
  'delney_evasion',
  'don_andres_anthem',
  'elvish_champion_lord',
  'elvish_mariner_scry',
  'emberwilde_captain_monarch',
  'feasting_troll_king_gy',
  'flumph_dmg_draw',
  'fog_bank_prevent',
  'freestrider_lookout_crime',
  'gideons_avenger_tap',
  'grand_arbiter_tax',
  'hardbristle_bandit_crime',
  'cant_lose_opps_cant_win',
  'second_spell_cost_reduce_1',
  'cant_be_blocked_by_more_than_one',
  'hungering_hydra_dmg_counters',
  'interceptor_gy_attack',
  'ravenous',
  'kefka_own_turn_indestructible',
  'laelia_exile_counter',
  'locke_skulk',
  'magus_of_the_moat',
  'malignus_cda_unpreventable',
  'market_gnome_craft_exile',
  'masako_tapped_block',
]);

/** True if a `v4:static:ability:<slug>` is backed by genuine live runtime behavior. */
function isImplementedV4StaticAbility(slug: string): boolean {
  if (IMPLEMENTED_V4_STATIC_ABILITIES.has(slug)) return true;
  // CR 702.5a Enchant <quality> — ONLY battlefield permanent qualities genuinely enforced by `isLegalAuraHost` (`sba.ts`)!
  if (
    /^enchant_(?:creature|land|artifact|enchantment|planeswalker|permanent|nonland_permanent|vehicle|forest|island|plains|swamp|mountain)(?:_or_(?:creature|land|artifact|enchantment|planeswalker|vehicle|forest|island|plains|swamp|mountain))*(?:_(?:you_control|an_opponent_controls|you_don_t_control))?$/.test(
      slug
    )
  ) {
    return true;
  }
  // CR 702.82a Devour N (`sba.ts` applyEtbReplacementEffects)
  if (/^devour_(?:x|\d+)$/.test(slug)) return true;
  // CR 702.42 Entwine, CR 702.63 Vanishing, CR 702.109 Dash, CR 702.152 Blitz, CR 702.175 Offspring,
  // CR 702.157 Squad, CR 702.94 Miracle, CR 702.53 Transmute, CR 702.171 Saddle, CR 702.35 Madness, CR 702.174 Gift
  // Strictly allow ONLY cost formats actually parsed & paid by `parseAlternateCosts` (`mechanics.ts`)!
  const manaCostSlug = '(?:\\d+|[wubrgcx]|2_[wubrg]|[wubrg]_[wubrgp])(?:_(?:\\d+|[wubrgcx]|2_[wubrg]|[wubrg]_[wubrgp]))*';
  if (
    new RegExp(`^(?:entwine|dash|offspring|squad|miracle|transmute)_${manaCostSlug}$`).test(slug) ||
    new RegExp(`^(?:blitz|madness)_${manaCostSlug}(?:_pay_\\d+_life)?$`).test(slug) ||
    /^vanishing_\d+$/.test(slug) ||
    /^saddle_\d+$/.test(slug) ||
    /^gift_(?:a_card|a_treasure|a_food|a_tapped_fish|an_octopus|an_extra_turn)$/.test(slug)
  ) {
    return true;
  }
  // CR 702.21a Ward — ONLY concrete costs genuinely enforced by `enforceWardOnTargets` (`reducer.ts`)!
  if (
    /^ward_(?:pay_)?(?:\d+|[wubrgc])(?:_(?:\d+|[wubrgc]))*$/.test(slug) ||
    /^ward_pay_\d+_life$/.test(slug) ||
    /^ward_discard_(?:a|an|one|two|three|\d+)_cards?$/.test(slug) ||
    /^ward_sacrifice_(?:a|an|one|two|three|\d+)_creatures?$/.test(slug)
  ) {
    return true;
  }
  return false;
}

const VALID_V4_COMMANDS = new Set<string>([
  'token_copy',
  'spell_copy',
  'discover',
  'venture',
  'ring_tempts',
  'manifest_dread',
  'transform_self',
  'energy',
  'experience',
  'emblem',
  'move_counters',
  'reanimate',
  'tutor',
  'impulse',
  'look_top',
  'mana_scaled',
  'mana_add',
  'grant_eot',
  'counters',
  'tokens',
  'damage',
  'life',
  'draw',
  'wheel',
  'discard',
  'mill',
  'scry',
  'surveil',
  'sac',
  'destroy',
  'exile',
  'exile_until_leaves',
  'bounce',
  'tokens_opp',
  'tokens_each_opp',
  'felothar_sac_draw_discard',
  'oswald_pod',
  'counter',
  'untap',
  'untap_context_permanent',
  'tap',
  'tap_or_untap',
  'extra_combat',
  'extra_turn',
  'prevent_damage',
  'goad',
  'blink',
  'phase_out',
  'gain_control',
  'proliferate',
  'populate',
  'explore',
  'connive',
  'amass',
  'fight',
  'bite',
  'monarch',
  'cast_free',
  // Dedicated commander & staple handlers
  'maralen_exile',
  'kaalia_cheat_hand',
  'amalia_explore',
  'ivy_copy_spell',
  'pearl_ear_aura_draw',
  'finneas_attack',
  'sokka_prowess_and_ally',
  'jin_sakai_solo_attack',
  'momo_flying_etb',
  'zinnia_offspring',
  'donate_permanent',
  'delina_attack',
  'sharae_etb',
  'sram_draw',
  'double_tokens',
  'living_weapon',
  'for_mirrodin',
  'job_select',
  'myriad',
  'mobilize',
  'mentor',
  'battle_cry',
  'melee',
  'firebending',
  'backup',
  'hideaway',
  'modular_move_counters',
  'evolve_resolve',
  'it_that_betrays_steal',
  'caretakers_talent_l2',
  'caretakers_talent_l3',
  'class_level_up',
  'wizard_class_l2',
  'terrasymbiosis_draw',
  'simic_ascendancy_growth',
  'simic_ascendancy_upkeep',
  'geralf_zombie_counters',
  'hellkite_tyrant_steal',
  'hellkite_tyrant_upkeep',
  'chrome_mox_imprint',
  'attach_self_to_target',
  'attach_self_to_entering',
  'put_bottom_library',
  'shuffle_into_library',
  'curse_of_opulence_attack',
  'senu_exile_activate',
  'jitte_add_charge',
  'jitte_activate',
  'high_tide',
  'heliods_intervention',
  'waste_not_discard',
  'council_draw_check',
  'council_cast_check',
  'rankle_combat',
  'raise_the_palisade',
  'kindred_dominance',
  'choose_majority_tribe',
  'copy_if_chosen_type',
  'draw_if_chosen_type',
  'gonti_cast_treasure',
  'gonti_exile_steal',
  'talion_choose_number',
  'talion_cast_check',
  'sakashima_clone',
  'genesis_wave',
  'peer_into_the_abyss',
  'dark_deal',
  'puzzle_box',
  'torment_of_hailfire',
  'kediss_damage',
  'disciple_of_bolas',
  'destroy_and_give_tokens',
  'tymma_draw',
  'sivriss_activate',
  'koma_sac_serpent',
  // Wave 2 & Wave 3 fdtomlin commanders + staples
  'hylda_tap_pay_modal',
  'evelyn_etb_exile',
  'bre_end_step',
  'enduring_return_enchantment',
  'gisa_upkeep_return',
  'solitary_upkeep',
  'sac_self',
  'berserk',
  'bucknards_purse',
  'cauldron_of_souls',
  'comeuppance',
  'cone_of_cold',
  'dingus_staff',
  'distorting_lens',
  'dragonclaw_strike',
  'engulf_the_shore',
  'evra_exchange',
  'eyeblight_massacre',
  'felidar_sovereign',
  'filter_out',
  'galadhrim_ambush',
  'giant_opportunity',
  'gisela_meld_check',
  'glaring_spotlight_sac',
  'gogo_copy_ability',
  'grave_betrayal_return',
  'high_perfect_morcant_blight',
  'ilharg_attack',
  'ilharg_dies',
  'ink_eyes_combat_steal',
  'invert_polarity',
  'iron_maiden_upkeep',
  'ivory_tower_upkeep',
  'jazal_goldmane_pump',
  'judgment_of_alexander',
  'karmic_justice_destroy',
  'kira_counter_first',
  'kirol_copy_trigger',
  'lantern_shuffle',
  'legions_to_ashes',
  'lightmine_field_dmg',
  'lightning_stagger',
  'liquimetal_make_artifact',
  'make_an_example',
  'mandate_of_peace',
  'mazemind_tome_scry',
  'mazemind_tome_draw',
  'minds_dilation_exile',
  'mirror_strike',
  'phoenix_down_act',
  'polymorphists_jest',
  'redirect_spell',
  'reins_of_power',
  'role_reversal',
  'satoru_ninjutsu_look',
  'settle_the_wreckage',
  'single_combat',
  'sleep_player',
  'strago_relm_exile',
  'strength_of_will',
  'tangle_fog',
  'thickest_in_the_thicket_etb',
  'thickest_in_the_thicket_end',
  'touch_of_darkness',
  'tragic_arrogance',
  'triskaidekaphile_upkeep',
  'speed_demon_end_step',
  'valkmira_ward_1',
  'wash_out',
  'weapons_manufacturing_etb',
  'high_market_sac',
  'generous_plunderer_upkeep',
  'night_sweets_pump',
  'buster_sword_dmg',
  'byrke_attack_double',
  'elspeth_m3_wipe4',
  'malcolm_combat',
  'stitch_together',
  'volatile_stormdrake_etb',
  'exemplar_of_light_draw',
  'soulherder_end_step',
  'retether_auras',
  'storm_of_souls',
  'dewdrop_cure',
  'pact_of_the_serpent',
  'rally_of_wings',
  'grab_the_reins',
  'pyroblast_resolve',
  'valki_etb_exile',
  'valki_become_copy',
  'you_see_a_guard_approach',
  'your_temple_is_under_attack',
  'coin_of_fate_act',
  'sundering_eruption_full',
  'peregrin_sac_foods',
  'morcant_proliferate',
  'cayth_modal',
  'aggressive_mining_sac',
  'edgar_tools_pump',
  'faerie_trickery',
  'killer_service_etb',
  'killer_service_end',
  'black_vise_upkeep',
  'honest_work_etb',
  'folio_draw',
  'folio_mill',
  'faerie_conclave_anim',
  'restless_reef_anim',
  'notorious_throng',
  'mistveil_plains_act',
  'tectonic_edge_act',
  'wear_down',
  'rootcast_apprenticeship',
  'season_of_the_burrow',
  'lupinflower_act',
  'oakhollow_act',
  'persistent_constrictor_upkeep',
  'nykthos_paragon_gain',
  'goose_mother_etb',
  // bkholler decks & Radagast / Volo / Chatterfang handlers
  'tribute_to_world_tree',
  'surrak_and_goreclaw_etb',
  'glademuse_draw',
  'put_from_hand',
  'kodama_east_tree_etb',
  'ghalta_stampede_etb',
  'dancing_dark_to_dawn_cast',
  'ancient_bronze_dragon_dmg',
  'ancient_silver_dragon_dmg',
  'tail_swipe',
  'ram_through',
  'silverback_elder_cast',
  'elder_gargaroth_choice',
  'kogla_attack_destroy',
  'kogla_bounce_human',
  'beorn_the_fierce_combat',
  'stuffy_doll_tap',
  'selvala_etb',
  'volo_itinerant_etb',
  'volo_itinerant_draw',
  'bramble_sovereign_copy',
  'amphin_mutineer_etb',
  'mind_flayer_etb',
  'god_eternal_rhonas_etb',
  'god_eternal_rhonas_dies',
  'alchemists_refuge_flash',
  'animate_land',
  'scavenger_grounds_exile',
  'chatterfang_pump',
  'camellia_forage',
  'chitterspitter_upkeep',
  'enduring_vitality_dies',
  'honored_dreyleader_etb',
  'maelstrom_pulse',
  'pest_infestation',
  'ravenous_squirrel_sac',
  'scurry_oak_evolve',
  'squirrel_nest_token',
  'swarmyard_massacre',
  'odd_acorn_gang_pump',
  'valley_rotcaller_attack',
  'vanishing_upkeep',
  'echo_upkeep',
  'progenitor_mimic_upkeep',
  'vesuvan_doppelganger_upkeep',
  'eldrazi_monument_upkeep',
  'goreclaw_attack',
  'swarmyard_regen',
  'ancient_adamantoise_dies',
  'mana_vault_upkeep_untap',
  'mana_vault_draw_damage',
  'thousand_year_storm',
  // fdtomlin Wave F1 non-creature & flagged bug handlers
  'f1_curse_pierced_heart',
  'f1_curse_verbosity',
  'f1_trespassers_curse',
  'f1_paradox_haze',
  'f1_tap_enchanted',
  'f1_combat_research_draw',
  'f1_exile_enchanted',
  'f1_attach_aura_own_creature',
  'f1_idolized_pump',
  'f1_songbirds_blessing',
  'f1_explorers_scope',
  'f1_pip_boy_3000',
  'f1_sword_wealth_power',
  'f1_key_to_the_vault',
  'f1_double_equipped_power',
  'f1_black_market_mana',
  'f1_court_of_ardenvale',
  'f1_court_of_garenbrig',
  'f1_jeskai_loot',
  'f1_jeskai_pump_untap',
  'f1_legions_initiative_act',
  'f1_lose_game_self',
  'f1_nine_lives_exile',
  'f1_oring_exile',
  'f1_oring_return',
  'f1_paladin_class_l3',
  'f1_protection_racket',
  'f1_revel_in_riches_win',
  'f1_sphinxs_tutelage',
  'f1_spiked_corridor_unlock',
  'f1_unlock_room_door',
  'f1_trail_of_crumbs_sac',
  'f1_firdoch_core_anim',
  'f1_hithlain_rope_ramp',
  'f1_hithlain_rope_draw',
  'f1_hyldas_crown_draw',
  'f1_isochron_imprint',
  'f1_isochron_copy_cast',
  'f1_key_to_city_untap_draw',
  'f1_shuffle_self_from_gy',
  'f1_misleading_signpost',
  'f1_pendant_of_prosperity',
  'f1_sun_droplet_upkeep',
  'f1_the_falcon_dmg',
  'f1_ashiok_p1',
  'f1_ashiok_m2',
  'f1_ashiok_m7',
  'f1_jace_wielder_p1',
  'f1_jace_wielder_m8',
  'f1_karn_p1',
  'f1_karn_m1',
  'f1_karn_m2',
  'f1_oko_p2',
  'f1_oko_p1',
  'f1_oko_m5',
  'f1_tamiyo_p1',
  'f1_tamiyo_m2',
  'f1_tamiyo_m8',
  'f1_tamiyo_emblem_return',
  'f1_tasha_p1',
  'f1_tasha_m3',
  'f1_minas_morgul_shadow',
  'f1_scrying_sheets',
  'f1_animal_boneyard_act',
  'f1_rhys_regen',
  'f1_mazemind_tome_exile',
  'modular_dies',
  'freeze_tapped_source',
  'elenda_azor_attack',
  'excava_reanimate',
  'venom_attack',
  'wick_etb',
  'wick_sac_snail',
  'cumulative_upkeep',
  'next_spell_uncounterable',
  'shifting_woodland_copy',
  'offspring_etb_token',
  'squad_etb_tokens',
  'svella_icy_manalith',
  'zaxara_hydra_token',
  'omnath_creation_landfall',
  'thrakkus_double_dragons',
  'zurgo_stormrender_ltb',
  'master_of_keys_etb',
  'wan_shi_tong_etb',
  'mirri_attack_restrict',
  'saddle_mount',
  'flubs_trigger',
  'black_panther_mine_vibranium',
  'scouring_swarm_copy_or_insect',
  'tevals_judgment_mode',
  'tuck_graveyard_bottom',
  'quartzwood_crasher_token',
  'druid_class_l3',
  'jeska_triple_combat_damage',
  'jeska_minus_x_damage',
]);

const VALID_LEGACY_SCRIPT_PREFIXES: readonly string[] = [
  'static_tribal_anthem:',
  'static_anthem_param:',
  'static_debuff:',
  'additional_cost:',
  'enters_with_counters:',
  'dynamic:',
  'destroy:',
  'exile:',
  'bounce:',
  'counter_spell:',
  'counter_ability:',
  'draw:',
  'gain_life:',
  'lose_life:',
  'mill:',
  'discard:',
  'discard_hand:',
  'sacrifice:',
  'deal_damage:',
  'bite:',
  'fight:',
  'pump_eot:',
  'grant_keywords_eot:',
  'grant_ability_eot:',
  'add_counters:',
  'tap:',
  'untap:',
  'tap_or_untap:',
  'scoped_create_token:',
  'create_token_with_ability:',
  'create_token_copy:',
  'scoped_ramp_basic_land:',
  'search_library:',
  'reanimate:',
  'return_gy_to_hand:',
  'return_self_from_gy:',
  'blink:',
  'impulse_play:',
  'impulse_draw:',
  'look_top_take:',
  'gain_control:',
  'goad:',
  'explore:',
  'connive:',
  'amass:',
  'phase_out:',
  'extra_turn:',
  'add_energy:',
  'player_counter:',
  'scry:',
  'surveil:',
  'equip:',
  'crew_vehicle:',
  'saddle_mount:',
  'modal:',
  'if_kicked:',
  'optional_do:',
  'typed_search:',
  'exile_graveyard:',
  'grant_eot:',
  'counter_bonus:',
  'destroy_bonus:',
  'exile_bonus:',
  'bounce_filtered:',
  'untap_lands:',
  'additional_land_drop:',
  'look_top:',
  'wheel:',
  'extra_combat:',
  'scaling:',
  'dynamic_mana:',
  'scry_then_draw:',
  'altar_sac_mana:',
  'sac_creature_',
  'draw_power_or_count:',
  'reanimate_filtered:',
  'conditional_ramp:',
  'modal_default:',
  'commander_effect:',
];

const VALID_LEGACY_EXACT_SCRIPTS = new Set<string>([
  'no_max_hand_size',
  'control_magic',
  'generic_utility_resolve',
  'extort',
  'exalted',
  'cascade',
  'storm',
  'proliferate',
  'populate',
  'become_monarch',
  'teferis_protection',
  'cant_be_blocked_eot',
  'bounce_untap_lands',
  'reanimate_lose_life',
  'animate_dead_etb',
  'dance_of_the_dead_etb',
  'enduring_return_enchantment',
  'decode_transmissions_void',
  'thunder_of_unity_ch23',
  'living_death',
  'victimize',
  'proliferate_all',
  'flicker_target_creature',
  'copy_target_spell',
  'deflecting_swat',
  'deflecting_palm',
  'mother_of_runes',
  'field_of_the_dead_trigger',
  'krenko_goblins',
  'kenrith_all_haste_trample',
  'kenrith_reanimate_owner',
  'bounce_own_land_etb',
  'arid_archway_etb',
  'cathars_crusade_trigger',
  'the_one_ring_etb',
  'the_one_ring_draw',
  'the_one_ring_upkeep',
  'black_market_connections',
  'scute_swarm_trigger',
  'orcish_bowmasters_trigger',
  'ponder_effect',
  'brainstorm_effect',
  'urzas_saga_construct',
  'war_room_draw',
  'command_beacon_etb_hand',
  'channel_boseiju',
  'channel_otawara',
  'kessig_wolf_run_pump',
  'avenger_plant_landfall',
  'snakeskin_veil',
  'dispatch_tap_exile',
  'overwhelming_stampede',
  'unnatural_growth_combat',
  'chandras_ignition',
  'put_land_from_hand',
  'secret_rendezvous',
  'loran_draw',
  'coiling_oracle_etb',
  'satyr_wayfinder_etb',
  'scroll_rack_effect',
  'sylvan_library_draw',
  'sign_in_blood',
  'heralds_horn_upkeep',
]);

/** Static fail-closed validator used when a `v4:cond:` guard evaluates to false. */
function isRecognizedInnerScriptId(scriptId: string, depth = 0): boolean {
  const trimmed = scriptId.trim();
  if (!trimmed || depth > 10) return false;
  if (trimmed.startsWith('v4:multi:')) {
    const segs = trimmed
      .slice('v4:multi:'.length)
      .split(';;')
      .map((s) => s.trim())
      .filter(Boolean);
    return segs.length > 0 && segs.every((s) => isRecognizedInnerScriptId(s, depth + 1));
  }
  if (trimmed.startsWith('v4:cond:')) {
    const rest = trimmed.slice('v4:cond:'.length);
    const colonIdx = rest.indexOf(':');
    if (colonIdx <= 0) return false;
    const cond = rest.slice(0, colonIdx).trim();
    const inner = rest.slice(colonIdx + 1).trim();
    return Boolean(cond) && isRecognizedInnerScriptId(inner, depth + 1);
  }
  if (trimmed.startsWith('v4:static:')) {
    const parts = trimmed.split(':');
    const kind = parts[2] ?? '';
    if (kind === 'ability') {
      return isImplementedV4StaticAbility(parts[3] ?? '');
    }
    return VALID_V4_STATIC_KINDS.has(kind);
  }
  if (trimmed.startsWith('v4:noop:')) {
    return trimmed.slice('v4:noop:'.length).trim().length > 0;
  }
  if (trimmed.startsWith('f2:')) {
    return HANDLED_F2_SCRIPT_IDS.has(trimmed);
  }
  if (trimmed.startsWith('v4:')) {
    const cmd = trimmed.split(':')[1] ?? '';
    return VALID_V4_COMMANDS.has(cmd);
  }
  if (trimmed.startsWith('static_engine:')) {
    return IMPLEMENTED_STATIC_ENGINE_IDS.has(trimmed);
  }
  if (VALID_LEGACY_EXACT_SCRIPTS.has(trimmed)) return true;
  if (KEYWORD_SCRIPT_PREFIXES.has(trimmed.split(':')[0])) return true;
  return VALID_LEGACY_SCRIPT_PREFIXES.some((p) => trimmed.startsWith(p));
}

function nextDynId(state: GameState, prefix: string, salt = 0): string {
  let n = salt;
  let id = `${prefix}_${state.actionSequence}_${state.turnNumber}_${Object.keys(state.cards).length}_${n}`;
  while (state.cards[id]) {
    n += 1;
    id = `${prefix}_${state.actionSequence}_${state.turnNumber}_${Object.keys(state.cards).length}_${n}`;
  }
  return id;
}

/** Fast non-recursive phased-out check safe for use inside continuous static evaluators. */
function isPhasedOutFast(inst: CardInstance): boolean {
  const ext = inst as CardInstance & { phasedOut?: boolean };
  if (ext.phasedOut === true) return true;
  if ((inst.counters?.['__phased_out'] ?? 0) > 0) return true;
  if ((inst.counters?.['phased_out'] ?? 0) > 0) return true;
  if (inst.notes) {
    const val = getInternalTagValue(inst, 'phased_out');
    if (val !== null && val !== '0' && val !== 'false' && val !== 'no') return true;
  }
  return false;
}

function getEffectiveFaceData(inst: CardInstance): {
  name: string;
  typeLine: string;
  oracleText: string;
  manaCost: string;
  colors: ManaColor[];
  power?: string;
  toughness?: string;
} {
  const card = inst.card;
  if (card.cardFaces && card.cardFaces.length > 0 && card.layout !== 'split') {
    const idx = inst.activeFaceIndex ?? 0;
    const face = card.cardFaces[idx] ?? card.cardFaces[0];
    return {
      name: face.name,
      typeLine: face.typeLine,
      oracleText: face.oracleText ?? card.oracleText ?? '',
      manaCost: face.manaCost ?? card.manaCost ?? '',
      colors: face.colors ?? card.colors ?? [],
      power: face.power ?? card.power,
      toughness: face.toughness ?? card.toughness,
    };
  }
  return {
    name: card.name,
    typeLine: card.typeLine,
    oracleText: card.oracleText ?? '',
    manaCost: card.manaCost ?? '',
    colors: card.colors ?? [],
    power: card.power,
    toughness: card.toughness,
  };
}

function normalizeTribe(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^tribe_/, '')
    .replace(/_creatures?$/, '')
    .replace(/_spells?$/, '')
    .replace(/_/g, ' ');
  if (SINGULAR_TRIBE_MAP[cleaned]) return SINGULAR_TRIBE_MAP[cleaned];
  if (cleaned.endsWith('ies') && cleaned.length > 4) return cleaned.slice(0, -3) + 'y';
  if (cleaned.endsWith('s') && cleaned.length > 3 && !cleaned.endsWith('ss')) {
    return cleaned.slice(0, -1);
  }
  return cleaned;
}

// CR 702.73a: Changeling and Maskwood Nexus grant ALL CREATURE TYPES only — never Food, Forest, Treasure, Equipment, etc.!
const NON_CREATURE_SUBTYPES_DYN = new Set<string>([
  'food', 'clue', 'treasure', 'blood', 'map', 'shard', 'powerstone', 'junk', 'gold', 'incubator',
  'vehicle', 'equipment', 'fortification', 'aura', 'saga', 'shrine', 'curse', 'class', 'case',
  'room', 'background', 'forest', 'plains', 'island', 'swamp', 'mountain', 'desert', 'gate',
  'cave', 'locus', 'lair', 'sphere', 'town', 'mine', 'tower', 'power-plant', 'urza', 'siege',
  'adventure', 'arcane', 'lesson', 'trap', 'omen', 'attraction', 'contraption', 'role', 'bobblehead',
]);

/** Recursion-free check whether a battlefield permanent's abilities are stripped by Song of the Dryads / Imprisoned in the Moon (or Humility/Dress Down/creature-stripping auras for creatures). */
function isDirectStaticSourceStripped(
  state: GameState,
  perm: CardInstance,
  isCreatureSource: boolean,
  precomputedSongHosts?: Set<string>
): boolean {
  if (precomputedSongHosts?.has(perm.instanceId)) return true;
  const bf = state.zones.battlefield;
  const cards = state.cards;
  for (let i = 0; i < bf.length; i++) {
    const other = cards[bf[i]];
    if (!other || other.faceDown || isPhasedOutFast(other)) continue;
    const oLow = other.card.name.trim().toLowerCase();
    if (other.attachedTo === perm.instanceId) {
      if (oLow === 'song of the dryads' || oLow === 'imprisoned in the moon') return true;
      if (
        isCreatureSource &&
        (oLow === 'lignify' || oLow === "kenrith's transformation" || oLow === 'darksteel mutation')
      ) {
        return true;
      }
    }
    if (isCreatureSource && (oLow === 'humility' || oLow === 'dress down')) {
      if (!precomputedSongHosts?.has(other.instanceId)) return true;
    }
  }
  return false;
}

function hasActiveMaskwoodNexus(
  state: GameState,
  controllerId: string,
  precomputedBfIndex?: DynamicBatchStaticSourceIndex | null
): boolean {
  if (precomputedBfIndex) {
    return precomputedBfIndex.maskwoodControllers.has(controllerId);
  }
  const bf = state.zones.battlefield;
  for (let i = 0; i < bf.length; i++) {
    const c = state.cards[bf[i]];
    if (
      c &&
      !c.isToken &&
      !isPhasedOutFast(c) &&
      !c.faceDown &&
      c.controllerId === controllerId &&
      c.card.name.trim().toLowerCase() === 'maskwood nexus' &&
      !isDirectStaticSourceStripped(state, c, false)
    ) {
      return true;
    }
  }
  return false;
}

function hasActiveRagost(
  state: GameState,
  controllerId: string,
  precomputedBfIndex?: DynamicBatchStaticSourceIndex | null
): boolean {
  if (precomputedBfIndex) {
    return precomputedBfIndex.ragostControllers.has(controllerId);
  }
  const bf = state.zones.battlefield;
  for (let i = 0; i < bf.length; i++) {
    const c = state.cards[bf[i]];
    if (
      c &&
      !c.isToken &&
      !isPhasedOutFast(c) &&
      !c.faceDown &&
      c.controllerId === controllerId &&
      c.card.name.trim().toLowerCase() === 'ragost, deft gastronaut' &&
      !isDirectStaticSourceStripped(state, c, true)
    ) {
      return true;
    }
  }
  return false;
}

function hasSubtype(
  card: CardData,
  rawSubtype: string,
  state?: GameState,
  controllerId?: string,
  precomputedBfIndex?: DynamicBatchStaticSourceIndex | null
): boolean {
  const target = normalizeTribe(rawSubtype);
  if (!target) return false;
  const tl = card.typeLine.toLowerCase();
  const oracle = (card.oracleText ?? '').toLowerCase();
  // Fast path: check printed typeLine BEFORE scanning the battlefield for Maskwood Nexus / Ragost!
  if (target === 'outlaw') {
    if (OUTLAW_TYPES.some((t) => new RegExp(`\\b${t}\\b`, 'i').test(tl))) return true;
  } else if (tl.includes(target) && new RegExp(`\\b${target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(tl)) {
    return true;
  }
  // CR 702.73a: Changeling grants every CREATURE type to ALL card types (including Kindred artifacts/enchantments!)
  if (!NON_CREATURE_SUBTYPES_DYN.has(target) && hasPrintedChangeling(card)) {
    return true;
  }
  // Ragost, Deft Gastronaut: "Artifacts you control are Foods in addition to their other types."
  if (target === 'food' && state && controllerId && isArtifact(card)) {
    if (hasActiveRagost(state, controllerId, precomputedBfIndex)) return true;
  }
  // Maskwood Nexus: "Creatures you control are every creature type." (creature subtypes ONLY!)
  if (state && controllerId && tl.includes('creature') && !NON_CREATURE_SUBTYPES_DYN.has(target)) {
    if (hasActiveMaskwoodNexus(state, controllerId, precomputedBfIndex)) return true;
  }
  return false;
}

/**
 * Recursion-free Layer-4-aware creature check for battlefield permanents:
 * honors animated lands (`__animated_land_eot`), crewed Vehicles, face-down 2/2s, DFC active faces,
 * Enduring Vitality enchantment-only, noncreature Clones (`__sakashima_copy_type`), AND Song of the Dryads!
 */
function isInstanceEffectiveCreature(
  state: GameState,
  inst: CardInstance,
  precomputedSongHosts?: Set<string>
): boolean {
  if (!isActiveCreature(inst, state.turnNumber)) return false;
  if (inst.zone === 'battlefield' && !inst.faceDown) {
    if (precomputedSongHosts !== undefined) {
      return !precomputedSongHosts.has(inst.instanceId);
    }
    const bf = state.zones.battlefield;
    const cards = state.cards;
    for (let i = 0; i < bf.length; i++) {
      const aura = cards[bf[i]];
      if (!aura || aura.attachedTo !== inst.instanceId || isPhasedOutFast(aura) || aura.faceDown) continue;
      const auraLow = aura.card.name.trim().toLowerCase();
      if (auraLow === 'song of the dryads' || auraLow === 'imprisoned in the moon') {
        return false;
      }
    }
  }
  return true;
}

/**
 * Recursion-free Layer-4-aware subtype check for battlefield permanents:
 * respects Lignify (Treefolk only), Kenrith's Transformation (Elk only), Song of the Dryads (Forest only),
 * Beorn the Fierce (`__added_subtype_bear:<turn>:<seq>` timestamped vs Lignify/Kenrith!), active Clones
 * (`__sakashima_copy_type`), active DFC faces, Changeling (unless abilities stripped), Maskwood Nexus, and Ragost.
 */
export function hasInstanceSubtype(
  state: GameState,
  inst: CardInstance,
  rawSubtype: string,
  precomputedBfIndex?: DynamicBatchStaticSourceIndex | null
): boolean {
  const target = normalizeTribe(rawSubtype);
  if (!target) return false;

  if (inst.zone !== 'battlefield') {
    return hasSubtype(inst.card, rawSubtype, state, inst.controllerId, precomputedBfIndex);
  }
  if (inst.faceDown) {
    if (target === 'bear' && inst.notes && inst.notes.includes('__added_subtype_bear:')) return true;
    if (inst.notes && inst.notes.includes('__granted_subtypes:')) {
      const granted = getInternalTagValue(inst, 'granted_subtypes');
      if (granted && granted.split(',').some((s) => normalizeTribe(s) === target)) return true;
    }
    if (NON_CREATURE_SUBTYPES_DYN.has(target)) return false;
    return hasActiveMaskwoodNexus(state, inst.controllerId, precomputedBfIndex);
  }

  // Parse Beorn bear-grant timestamp if present (same `seq + 0.5` scale as layers.ts)
  let beornTurn = -1;
  let beornOrder = -1;
  if (inst.notes && inst.notes.includes('__added_subtype_bear:')) {
    const bm = inst.notes.match(/__added_subtype_bear:([^|\s]+)/);
    if (bm) {
      const parts = bm[1].split(':');
      if (parts.length >= 2) {
        const bTurn = parseInt(parts[0], 10);
        const bSeq = parseInt(parts[1], 10);
        if (!Number.isNaN(bTurn) && !Number.isNaN(bSeq)) {
          beornTurn = bTurn;
          beornOrder = bSeq + 0.5;
        }
      } else {
        beornTurn = state.turnNumber;
        beornOrder = Number.MAX_SAFE_INTEGER;
      }
    }
  }

  // Inspect attached type-overriding Auras (Lignify, Kenrith's Transformation, Song of the Dryads, Darksteel Mutation, Imprisoned in the Moon)
  let latestOverrideKind: 'lignify' | 'kenrith' | 'song' | 'darksteel' | 'imprisoned' | null = null;
  let latestOverrideTurn = -1;
  let latestOverrideOrder = -1;
  const bf = state.zones.battlefield;
  const attachedOverrides = precomputedBfIndex
    ? (precomputedBfIndex.subtypeOverrideAurasByHost.get(inst.instanceId) ?? null)
    : null;
  if (precomputedBfIndex) {
    if (attachedOverrides) {
      for (let oi = 0; oi < attachedOverrides.length; oi++) {
        const { aura, kind, idx } = attachedOverrides[oi];
        if (precomputedBfIndex.songOfTheDryadsHostIds.has(aura.instanceId)) continue;
        const attTurnRaw = getInternalTagValue(aura, 'attached_turn');
        const attSeqRaw = getInternalTagValue(aura, 'attached_seq');
        const etbSeqRaw = getInternalTagValue(aura, 'etb_seq');
        const parsedAttTurn = attTurnRaw !== null ? parseInt(attTurnRaw, 10) : NaN;
        const aTurn = !Number.isNaN(parsedAttTurn) ? parsedAttTurn : (aura.enteredBattlefieldTurn ?? 0);
        const aOrder =
          attSeqRaw !== null && !Number.isNaN(parseInt(attSeqRaw, 10))
            ? parseInt(attSeqRaw, 10)
            : etbSeqRaw !== null && !Number.isNaN(parseInt(etbSeqRaw, 10))
              ? parseInt(etbSeqRaw, 10)
              : idx;
        if (aTurn > latestOverrideTurn || (aTurn === latestOverrideTurn && aOrder > latestOverrideOrder)) {
          latestOverrideKind = kind;
          latestOverrideTurn = aTurn;
          latestOverrideOrder = aOrder;
        }
      }
    }
  } else {
    for (let i = 0; i < bf.length; i++) {
      const aura = state.cards[bf[i]];
      if (!aura || aura.attachedTo !== inst.instanceId || isPhasedOutFast(aura) || aura.faceDown) continue;
      const low = aura.card.name.trim().toLowerCase();
      const kind =
        low === 'lignify'
          ? 'lignify'
          : low === "kenrith's transformation"
            ? 'kenrith'
            : low === 'song of the dryads'
              ? 'song'
              : low === 'darksteel mutation'
                ? 'darksteel'
                : low === 'imprisoned in the moon'
                  ? 'imprisoned'
                  : null;
      if (!kind) continue;
      if (isDirectStaticSourceStripped(state, aura, false)) continue;
      const attTurnRaw = getInternalTagValue(aura, 'attached_turn');
      const attSeqRaw = getInternalTagValue(aura, 'attached_seq');
      const etbSeqRaw = getInternalTagValue(aura, 'etb_seq');
      const parsedAttTurn = attTurnRaw !== null ? parseInt(attTurnRaw, 10) : NaN;
      const aTurn = !Number.isNaN(parsedAttTurn) ? parsedAttTurn : (aura.enteredBattlefieldTurn ?? 0);
      const aOrder =
        attSeqRaw !== null && !Number.isNaN(parseInt(attSeqRaw, 10))
          ? parseInt(attSeqRaw, 10)
          : etbSeqRaw !== null && !Number.isNaN(parseInt(etbSeqRaw, 10))
            ? parseInt(etbSeqRaw, 10)
            : i;
      if (aTurn > latestOverrideTurn || (aTurn === latestOverrideTurn && aOrder > latestOverrideOrder)) {
        latestOverrideKind = kind;
        latestOverrideTurn = aTurn;
        latestOverrideOrder = aOrder;
      }
    }
  }

  if (inst.notes?.includes(`__polymorphists_jest_turn:${state.turnNumber}`)) {
    if (target === 'frog') return true;
    if (NON_CREATURE_SUBTYPES_DYN.has(target)) return false;
    return hasActiveMaskwoodNexus(state, inst.controllerId, precomputedBfIndex);
  }
  if (inst.notes?.includes('__oko_elk:1')) {
    if (target === 'elk') return true;
    if (NON_CREATURE_SUBTYPES_DYN.has(target)) return false;
    return hasActiveMaskwoodNexus(state, inst.controllerId, precomputedBfIndex);
  }

  if (latestOverrideKind === 'song') {
    return target === 'forest';
  }
  if (latestOverrideKind === 'imprisoned') {
    return false;
  }
  if (latestOverrideKind === 'lignify' || latestOverrideKind === 'kenrith' || latestOverrideKind === 'darksteel') {
    const overrideSub =
      latestOverrideKind === 'lignify' ? 'treefolk' : latestOverrideKind === 'kenrith' ? 'elk' : 'insect';
    if (target === overrideSub) return true;
    // Beorn's Bear grant still applies ONLY if it resolved AFTER Lignify/Kenrith/Darksteel (CR 613.7b/d)!
    if (
      target === 'bear' &&
      beornTurn >= 0 &&
      (beornTurn > latestOverrideTurn || (beornTurn === latestOverrideTurn && beornOrder > latestOverrideOrder))
    ) {
      return true;
    }
    if (NON_CREATURE_SUBTYPES_DYN.has(target)) return false;
    return hasActiveMaskwoodNexus(state, inst.controllerId, precomputedBfIndex);
  }

  if (target === 'bear' && beornTurn >= 0) return true;

  // Per-instance granted subtypes (e.g. Coercive Recruiter EOT Pirate, Excava reanimated Spirit)
  if (inst.notes && inst.notes.includes('__granted_subtypes:')) {
    const granted = getInternalTagValue(inst, 'granted_subtypes');
    if (granted) {
      const grantedList = granted.split(',').map((s) => normalizeTribe(s));
      if (target === 'outlaw') {
        if (OUTLAW_TYPES.some((t) => grantedList.includes(t))) return true;
      } else if (grantedList.includes(target)) {
        return true;
      }
    }
  }

  if (inst.notes && inst.notes.includes(`__animated_land_eot:${state.turnNumber}:`)) {
    const am = inst.notes.match(new RegExp(`__animated_land_eot:${state.turnNumber}:\\d+/\\d+:[WUBRGC]:([A-Za-z]+)`));
    if (am && normalizeTribe(am[1]) === target) return true;
  }

  if ((inst.counters?.['__sakashima_clone_active'] ?? 0) > 0 && inst.notes) {
    const copyType = getInternalTagValue(inst, 'sakashima_copy_type');
    if (copyType) {
      const copyTl = copyType.toLowerCase();
      if (target === 'outlaw') {
        if (OUTLAW_TYPES.some((t) => new RegExp(`\\b${t}\\b`, 'i').test(copyTl))) return true;
      } else if (
        copyTl.includes(target) &&
        new RegExp(`\\b${target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(copyTl)
      ) {
        return true;
      }
      const copyKws = (getInternalTagValue(inst, 'sakashima_copy_kws') ?? '').toLowerCase();
      if (copyKws.includes('changeling')) return true;
      return false;
    }
  }

  if (inst.notes?.includes('__enduring_enchantment_only:1')) {
    return false;
  }

  const face = getEffectiveFaceData(inst);
  const effectiveCard =
    face.typeLine !== inst.card.typeLine ? { ...inst.card, typeLine: face.typeLine, oracleText: face.oracleText } : inst.card;
  return hasSubtype(effectiveCard, rawSubtype, state, inst.controllerId, precomputedBfIndex);
}

function formatKeywordDisplay(raw: string): string {
  const cleaned = raw.trim().replace(/_/g, ' ');
  if (!cleaned) return '';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function parseKeywordList(raw: string | undefined): string[] {
  if (!raw || raw === 'none' || raw === '-' || raw === '_') return [];
  return raw
    .split(/[+,]/)
    .map((s) => formatKeywordDisplay(s))
    .filter((s) => s.length > 0 && s.toLowerCase() !== 'none');
}

function parseColorsCode(raw: string | undefined): ManaColor[] {
  if (!raw || raw.toUpperCase() === 'C' || raw.toLowerCase() === 'colorless' || raw === 'none') {
    return [];
  }
  const upper = raw.toUpperCase();
  const out: ManaColor[] = [];
  for (const ch of upper) {
    if ((WUBRG as readonly string[]).includes(ch) && !out.includes(ch as ManaColor)) {
      out.push(ch as ManaColor);
    }
  }
  if (out.length === 0) {
    for (const [word, code] of Object.entries(COLOR_WORD_TO_CODE)) {
      if (code !== 'C' && raw.toLowerCase().includes(word) && !out.includes(code)) {
        out.push(code);
      }
    }
  }
  return out;
}

function parseSignedPT(
  raw: string | undefined,
  state?: GameState,
  controllerId?: string,
  stackItem?: StackItem
): { power: number; toughness: number } {
  if (!raw) return { power: 0, toughness: 0 };
  const parts = raw.split('/');
  if (parts.length !== 2) return { power: 0, toughness: 0 };
  const parsePart = (p: string): number => {
    const trimmed = p.trim();
    if (/^[+-]?x$/i.test(trimmed)) {
      const sign = trimmed.startsWith('-') ? -1 : 1;
      const xVal = Math.max(0, stackItem?.xValue ?? 0);
      return sign * xVal;
    }
    const num = parseInt(trimmed, 10);
    if (!Number.isNaN(num)) return num;
    if (state && controllerId) {
      const sign = trimmed.startsWith('-') ? -1 : 1;
      const cleanMetric = trimmed.replace(/^[+-]/, '');
      return sign * evaluateDynamicMetric(state, controllerId, cleanMetric, stackItem);
    }
    return 0;
  };
  return { power: parsePart(parts[0]), toughness: parsePart(parts[1]) };
}

function isInternalCounter(key: string): boolean {
  return key.startsWith('__') || key === 'loyalty_activated_turn';
}

// ============================================================================
// Player-Scoped Persistent Tag Helpers (Energy, Experience, Ring, Dungeon, Emblems)
// ============================================================================

function getPlayerTagAnchor(
  state: GameState,
  playerId: string,
  preferredInstanceId?: string
): CardInstance | null {
  const stable = getStablePlayerTagAnchor(state, playerId);
  if (stable) return stable;
  return preferredInstanceId ? state.cards[preferredInstanceId] ?? null : null;
}

function readPlayerNumericTag(state: GameState, playerId: string, tagKey: string): number {
  const anchor = getPlayerTagAnchor(state, playerId);
  if (anchor) {
    const raw = getInternalTagValue(anchor, tagKey);
    if (raw !== null) {
      const parsed = parseInt(raw, 10);
      if (!Number.isNaN(parsed)) return parsed;
    }
  }
  // Fallback scan across player's cards (e.g. Meren in the 99)
  let best = 0;
  for (const inst of Object.values(state.cards)) {
    if (inst.ownerId !== playerId) continue;
    const raw = getInternalTagValue(inst, tagKey);
    if (raw !== null) {
      const parsed = parseInt(raw, 10);
      if (!Number.isNaN(parsed) && parsed > best) best = parsed;
    }
  }
  return best;
}

function writePlayerNumericTag(
  state: GameState,
  playerId: string,
  tagKey: string,
  value: number,
  preferredInstanceId?: string
): number {
  const clamped = Math.max(0, Math.floor(value));
  const anchor = getPlayerTagAnchor(state, playerId, preferredInstanceId);
  if (anchor) {
    setInternalTag(anchor, tagKey, String(clamped));
  }
  if (tagKey === 'player_energy' || tagKey === 'player_experience') {
    const p = state.players.find((pl) => pl.id === playerId);
    if (p) {
      const counterName = tagKey === 'player_energy' ? 'energy' : 'experience';
      p.playerCounters = { ...(p.playerCounters ?? {}), [counterName]: clamped };
    }
  }
  if (preferredInstanceId && state.cards[preferredInstanceId] && state.cards[preferredInstanceId] !== anchor) {
    const pref = state.cards[preferredInstanceId];
    if (pref.ownerId === playerId && !pref.isToken && tagKey === 'player_experience') {
      setInternalTag(pref, tagKey, String(clamped));
    }
  }
  return clamped;
}

export function getPlayerEnergy(state: GameState, playerId: string): number {
  const p = state.players.find((pl) => pl.id === playerId);
  if (typeof p?.playerCounters?.energy === 'number') {
    return Math.max(0, Math.floor(p.playerCounters.energy));
  }
  return readPlayerNumericTag(state, playerId, 'player_energy');
}

export function setPlayerEnergy(state: GameState, playerId: string, value: number): number {
  return writePlayerNumericTag(state, playerId, 'player_energy', value);
}

export function getPlayerExperience(state: GameState, playerId: string): number {
  const p = state.players.find((pl) => pl.id === playerId);
  if (typeof p?.playerCounters?.experience === 'number') {
    return Math.max(0, Math.floor(p.playerCounters.experience));
  }
  return readPlayerNumericTag(state, playerId, 'player_experience');
}

export function getPlayerRingLevel(state: GameState, playerId: string): number {
  return readPlayerNumericTag(state, playerId, 'player_ring_level');
}

export function getPlayerDungeonRoom(state: GameState, playerId: string): number {
  return readPlayerNumericTag(state, playerId, 'player_dungeon_room');
}

export function getPlayerDungeonsCompleted(state: GameState, playerId: string): number {
  return readPlayerNumericTag(state, playerId, 'player_dungeons_completed');
}

export function getInitiativePlayerId(state: GameState): string | null {
  for (const p of state.players) {
    if (p.eliminated) continue;
    const anchor = getPlayerTagAnchor(state, p.id);
    if (anchor && getInternalTagValue(anchor, 'player_initiative') === '1') {
      return p.id;
    }
  }
  return null;
}

export function getPlayerEmblems(state: GameState, playerId: string): string[] {
  const anchor = getPlayerTagAnchor(state, playerId);
  if (!anchor) return [];
  const raw = getInternalTagValue(anchor, 'player_emblems');
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

// ============================================================================
// Shared Metric Evaluator (safe, deterministic, supports all v4 & compilerPatterns formulas)
// ============================================================================

function computeDevotionFast(state: GameState, playerId: string, color: ManaColor): number {
  let total = 0;
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst || isPhasedOutFast(inst) || inst.controllerId !== playerId) continue;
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

function countBasicLandTypes(state: GameState, playerId: string): number {
  const found = new Set<string>();
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst || isPhasedOutFast(inst) || inst.controllerId !== playerId || !isLand(inst.card)) continue;
    const tl = inst.card.typeLine.toLowerCase();
    for (const sub of BASIC_SUBTYPE_NAMES) {
      if (tl.includes(sub)) found.add(sub);
    }
  }
  return found.size;
}

function countCardTypesInGraveyards(state: GameState, playerId?: string): number {
  const found = new Set<string>();
  const cardTypes = ['artifact', 'battle', 'creature', 'enchantment', 'instant', 'kindred', 'land', 'planeswalker', 'sorcery', 'tribal'];
  const gys = playerId ? [state.zones.graveyards[playerId] ?? []] : Object.values(state.zones.graveyards);
  for (const gy of gys) {
    for (const id of gy) {
      const c = state.cards[id];
      if (!c) continue;
      const tl = c.card.typeLine.toLowerCase();
      for (const ct of cardTypes) {
        if (tl.includes(ct)) found.add(ct === 'tribal' ? 'kindred' : ct);
      }
    }
  }
  return found.size;
}

function getFastInstancePower(inst: CardInstance): number {
  const base = parseStatNumber(inst.card.power);
  return base + (inst.counters['+1/+1'] ?? 0) - (inst.counters['-1/-1'] ?? 0) + inst.powerMod + inst.tempPowerMod;
}

function getFastInstanceToughness(inst: CardInstance): number {
  const base = parseStatNumber(inst.card.toughness);
  return (
    base +
    (inst.counters['+1/+1'] ?? 0) -
    (inst.counters['-1/-1'] ?? 0) +
    inst.toughnessMod +
    inst.tempToughnessMod
  );
}

/**
 * Evaluate a numeric amount or dynamic metric token (`x`, `own_creatures`, `devotion_B`,
 * `tribe_elf`, `per_2_creature_you_control`, `half_life_rounded_up`, `eq_count_artifacts_you_control`, etc.).
 * Safe to call from static evaluators (uses fast non-recursive helpers when `useFastPT` is true).
 */
export /** Track permanents created/reanimated/stolen by a resolving StackItem so `v4:static:ability:delayed_sac_eot` tags them. */
const recentStackAffectedIds = new WeakMap<StackItem, string[]>();

export function recordStackAffectedId(stackItem: StackItem | undefined, instanceId: string): void {
  if (!stackItem || !instanceId) return;
  let arr = recentStackAffectedIds.get(stackItem);
  if (!arr) {
    arr = [];
    recentStackAffectedIds.set(stackItem, arr);
  }
  if (!arr.includes(instanceId)) arr.push(instanceId);
}

/** CR 700.8: Compute exact Party size (0..4 across Cleric, Rogue, Warrior, Wizard), handling multi-type / Changeling creatures. */
function computePartySize(state: GameState, controllerId: string): number {
  const roles = ['cleric', 'rogue', 'warrior', 'wizard'] as const;
  const creatures: number[] = [];
  for (const id of state.zones.battlefield) {
    const c = state.cards[id];
    if (!c || isPhasedOutFast(c) || c.controllerId !== controllerId || !isActiveCreature(c, state.turnNumber)) {
      continue;
    }
    let mask = 0;
    for (let ri = 0; ri < roles.length; ri++) {
      if (hasSubtype(c.card, roles[ri], state, controllerId)) {
        mask |= 1 << ri;
      }
    }
    if (mask > 0) creatures.push(mask);
  }
  if (creatures.length === 0) return 0;
  // Maximum bipartite matching on 4 roles via exact bitmask DP (16 states -> O(N)!)
  let reachable = new Set<number>([0]);
  for (const mask of creatures) {
    const next = new Set<number>(reachable);
    for (const prev of reachable) {
      for (let ri = 0; ri < 4; ri++) {
        if ((mask & (1 << ri)) !== 0 && (prev & (1 << ri)) === 0) {
          next.add(prev | (1 << ri));
        }
      }
    }
    reachable = next;
    if (reachable.has(0b1111)) return 4;
  }
  let best = 0;
  for (const m of reachable) {
    const bits = ((m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1) + ((m >> 3) & 1));
    if (bits > best) best = bits;
  }
  return best;
}

function isCreatureModified(state: GameState, inst: CardInstance, controllerId: string): boolean {
  if (Object.entries(inst.counters).some(([k, v]) => !isInternalCounter(k) && v > 0)) return true;
  for (const bfId of state.zones.battlefield) {
    const att = state.cards[bfId];
    if (!att || isPhasedOutFast(att) || att.attachedTo !== inst.instanceId) continue;
    if (isEquipment(att.card) || (isAura(att.card) && att.controllerId === controllerId)) {
      return true;
    }
  }
  return false;
}

function resolveWhereXFromAbilityText(
  state: GameState,
  controllerId: string,
  stackItem: StackItem,
  useFastPT: boolean
): number | null {
  const text = (stackItem.abilityText ?? stackItem.card?.oracleText ?? '').replace(/\([^)]*\)/g, '');
  const whereMatch = text.match(/where\s+x\s+is\s+([^.\n]+)/i);
  if (!whereMatch) return null;
  const raw = whereMatch[1].trim().toLowerCase();
  const srcInst = stackItem.sourceInstanceId ? state.cards[stackItem.sourceInstanceId] : undefined;

  // Vivid / Shimmercreep: "the number of colors among permanents you control" (CR 708.2a: face-down permanents are colorless!)
  if (/colors\s+among\s+permanents\s+you\s+control/.test(raw)) {
    const cols = new Set<ManaColor>();
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || c.faceDown || isPhasedOutFast(c) || c.controllerId !== controllerId) continue;
      for (const col of getEffectiveFaceData(c).colors) {
        if (col !== 'C') cols.add(col);
      }
    }
    return cols.size;
  }

  // Fell Beast of Mordor: "the number of +1/+1 counters on it / this creature"
  if (/\+1\/\+1\s+counters?\s+on\s+(?:it|this\s+creature)/.test(raw)) {
    return srcInst ? Math.max(0, srcInst.counters['+1/+1'] ?? 0) : 0;
  }

  // Blight Pile / generic keyword creature count: "the number of creatures with <keyword> you control"
  const kwCreaMatch = raw.match(/creatures?\s+with\s+([a-z]+(?:\s+[a-z]+)?)\s+you\s+control/);
  if (kwCreaMatch) {
    const kwWanted = kwCreaMatch[1].trim().toLowerCase();
    const lm = hasActiveLayerEffects(state) ? evaluateContinuousEffects(state, { battlefieldOnly: true }) : null;
    let count = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || isPhasedOutFast(c) || c.controllerId !== controllerId) continue;
      if (!isActiveCreature(c, state.turnNumber)) continue;
      if (hasKeyword(getEffectiveKeywords(state, id, lm), kwWanted)) count++;
    }
    return count;
  }

  // Defiling Daemogoth / Midnight Snack: "the amount of life you gained this turn"
  if (/amount\s+of\s+life\s+you\s+gained\s+this\s+turn|life\s+you(?:'ve|\s+have)?\s+gained\s+this\s+turn/.test(raw)) {
    const p = state.players.find((pl) => pl.id === controllerId);
    return Math.max(state.turnStats?.lifeGainedByPlayer[controllerId] ?? 0, p?.lifeGainedThisTurn ?? 0);
  }

  // "the amount of life you lost this turn"
  if (/amount\s+of\s+life\s+you\s+lost\s+this\s+turn|life\s+you(?:'ve|\s+have)?\s+lost\s+this\s+turn/.test(raw)) {
    const p = state.players.find((pl) => pl.id === controllerId);
    return Math.max(state.turnStats?.lifeLostByPlayer[controllerId] ?? 0, p?.lifeLostThisTurn ?? 0);
  }

  // "the greatest toughness among creatures you control" (Soul Immolation)
  if (/greatest\s+toughness\s+among\s+creatures?\s+you\s+control/.test(raw)) {
    let maxT = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || isPhasedOutFast(c) || c.controllerId !== controllerId || !isActiveCreature(c, state.turnNumber)) continue;
      const t = useFastPT ? getFastInstanceToughness(c) : (getEffectivePowerToughness(state, id)?.toughness ?? getFastInstanceToughness(c));
      if (t > maxT) maxT = t;
    }
    return maxT;
  }

  // Skemfar Shadowsage: "the greatest number of creatures you control that have a creature type in common"
  if (/greatest\s+number\s+of\s+creatures?\s+you\s+control\s+that\s+(?:have|share)\s+a\s+creature\s+type\s+in\s+common/.test(raw)) {
    const lm = hasActiveLayerEffects(state) ? evaluateContinuousEffects(state, { battlefieldOnly: true }) : null;
    const subCounts = new Map<string, number>();
    let allTypeCount = 0;
    let totalCreas = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || isPhasedOutFast(c) || c.controllerId !== controllerId) continue;
      const chars = lm?.[id];
      const isCrea = chars ? chars.isCreature : isActiveCreature(c, state.turnNumber);
      if (!isCrea) continue;
      totalCreas++;
      // Respect faceDown, Layer-4 subtype overwrites (Oko/Lignify/Kenrith's Transformation), Clones, and Maskwood Nexus
      const isAllTypes = hasInstanceSubtype(state, c, '__all_types_probe__');
      if (isAllTypes) {
        allTypeCount++;
        continue;
      }
      const rawSubs: string[] = [];
      if (chars) {
        for (const s of chars.subtypes) rawSubs.push(s);
      } else if (!c.faceDown) {
        const tl = getActiveFaceTypeLine(c);
        const dash = tl.indexOf('—');
        if (dash >= 0) {
          for (const token of tl.slice(dash + 1).trim().split(/\s+/)) {
            if (token) rawSubs.push(token);
          }
        }
        const granted = getInternalTagValue(c, 'granted_subtypes');
        if (granted) {
          for (const g of granted.split(',')) {
            if (g.trim()) rawSubs.push(g.trim());
          }
        }
        if (c.notes?.includes('__added_subtype_bear:')) rawSubs.push('Bear');
      } else {
        const granted = getInternalTagValue(c, 'granted_subtypes');
        if (granted) {
          for (const g of granted.split(',')) {
            if (g.trim()) rawSubs.push(g.trim());
          }
        }
        if (c.notes?.includes('__added_subtype_bear:')) rawSubs.push('Bear');
      }
      const seen = new Set<string>();
      for (const s of rawSubs) {
        const token = normalizeTribe(s);
        if (!token || NON_CREATURE_SUBTYPES_DYN.has(token) || seen.has(token)) continue;
        seen.add(token);
        subCounts.set(token, (subCounts.get(token) ?? 0) + 1);
      }
    }
    let best = 0;
    for (const cnt of subCounts.values()) {
      if (cnt > best) best = cnt;
    }
    return best > 0 ? best + allTypeCount : allTypeCount > 0 ? allTypeCount : Math.min(totalCreas, 0);
  }

  // Malakir Blood-Priest / Party: "the number of creatures in your party"
  if (/creatures?\s+in\s+your\s+party/.test(raw)) {
    return computePartySize(state, controllerId);
  }

  // Dai Li Agents: "the number of creatures you control with +1/+1 counters on them"
  if (/creatures?\s+you\s+control\s+with\s+(?:a\s+)?\+1\/\+1\s+counters?/.test(raw)) {
    return evaluateDynamicMetric(state, controllerId, 'own_creatures_with_plus_counters', stackItem, useFastPT);
  }

  // Thundering Raiju: "the number of modified creatures you control other than this creature"
  if (/modified\s+creatures?\s+you\s+control/.test(raw)) {
    const excludeSelf = /other\s+than\s+(?:this\s+creature|it)/.test(raw);
    let count = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || isPhasedOutFast(c) || c.controllerId !== controllerId) continue;
      if (excludeSelf && c.instanceId === stackItem.sourceInstanceId) continue;
      if (!isActiveCreature(c, state.turnNumber)) continue;
      if (isCreatureModified(state, c, controllerId)) count++;
    }
    return count;
  }

  // Impending Flux (Paradox): "1 plus the number of spells you've cast from anywhere other than your hand this turn"
  if (/1\s+plus\s+the\s+number\s+of\s+spells\s+you've\s+cast\s+from\s+anywhere\s+other\s+than\s+your\s+hand/.test(raw)) {
    const player = state.players.find((p) => p.id === controllerId);
    const outsideHand = Math.max(0, (player?.cardsCastThisTurn ?? 1) > 1 ? 1 : 0);
    return 1 + outsideHand;
  }

  // Return of the Mole Man: "the number of permanent cards in your graveyard"
  if (/permanent\s+cards?\s+in\s+your\s+graveyard/.test(raw)) {
    return (state.zones.graveyards[controllerId] ?? []).filter((id) => {
      const c = state.cards[id];
      return Boolean(c && isPermanentCard(c.card));
    }).length;
  }

  // Valley Rotcaller: "the number of other Squirrels, Bats, Lizards, and Rats you control"
  const multiTribeMatch = raw.match(
    /^(?:the\s+number\s+of\s+)?(other\s+)?([a-z]+(?:,\s*[a-z]+)*(?:,?\s+and\s+[a-z]+))\s+you\s+control$/
  );
  if (multiTribeMatch) {
    const excludeSelf = Boolean(multiTribeMatch[1]);
    const tribes = multiTribeMatch[2]
      .split(/,\s*and\s+|,\s*|\s+and\s+/i)
      .map((t) => normalizeTribe(t.trim()))
      .filter(Boolean);
    if (tribes.length > 0) {
      let count = 0;
      for (const id of state.zones.battlefield) {
        const c = state.cards[id];
        if (!c || isPhasedOutFast(c) || c.controllerId !== controllerId) continue;
        if (excludeSelf && c.instanceId === stackItem.sourceInstanceId) continue;
        if (tribes.some((tr) => hasSubtype(c.card, tr, state, controllerId))) count++;
      }
      return count;
    }
  }

  // Power / toughness of source
  if (/(?:this\s+creature's|its)\s+power/.test(raw)) {
    return evaluateDynamicMetric(state, controllerId, 'self_power', stackItem, useFastPT);
  }

  const mapped = phraseToMetric(raw);
  if (mapped) {
    return evaluateDynamicMetric(state, controllerId, mapped, stackItem, useFastPT);
  }
  return null;
}

export function evaluateDynamicMetric(
  state: GameState,
  controllerId: string,
  rawMetric: string,
  stackItem?: StackItem,
  useFastPT = false
): number {
  const raw = rawMetric.trim();
  if (!raw) return 0;

  // Literal signed/unsigned integer
  if (/^[+-]?\d+$/.test(raw)) {
    return parseInt(raw, 10);
  }

  const m = raw.toLowerCase().replace(/^eq_/, '');
  const player = state.players.find((p) => p.id === controllerId);
  const srcInst = stackItem?.sourceInstanceId ? state.cards[stackItem.sourceInstanceId] : undefined;
  const xVal = Math.max(
    0,
    stackItem?.xValue ?? (srcInst ? parseInt(getInternalTagValue(srcInst, 'cast_x_value') ?? '0', 10) || 0 : 0)
  );

  if (m === 'x') {
    if (stackItem && typeof stackItem.xValue !== 'number') {
      const resolved = resolveWhereXFromAbilityText(state, controllerId, stackItem, useFastPT);
      if (resolved !== null) return Math.max(0, resolved);
    }
    return xVal;
  }
  if (m === 'half_x_floor') return Math.floor(xVal / 2);
  if (m === 'half_x_ceil') return Math.ceil(xVal / 2);
  if (m === '2x' || m === 'twice_x') return xVal * 2;
  const wordNumMap: Record<string, number> = {
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
  };
  const xPlus = m.match(/^x_plus_(\d+|one|two|three|four|five|six|seven|eight|nine|ten)$/);
  if (xPlus) {
    const delta = /^\d+$/.test(xPlus[1]) ? parseInt(xPlus[1], 10) : (wordNumMap[xPlus[1]] ?? 0);
    return xVal + delta;
  }
  const xMinus = m.match(/^x_minus_(\d+|one|two|three|four|five|six|seven|eight|nine|ten)$/);
  if (xMinus) {
    const delta = /^\d+$/.test(xMinus[1]) ? parseInt(xMinus[1], 10) : (wordNumMap[xMinus[1]] ?? 0);
    return Math.max(0, xVal - delta);
  }
  if (m === 'x_or_self_power') {
    if (typeof stackItem?.xValue === 'number' && stackItem.xValue > 0) return stackItem.xValue;
    return srcInst ? Math.max(0, getFastInstancePower(srcInst)) : 1;
  }

  if (
    m === 'sac_power' ||
    m === 'sac_toughness' ||
    m === 'sac_mv' ||
    m === 'the_sacrificed_creatures_power' ||
    m === 'sacrificed_creatures_power'
  ) {
    const normM =
      m === 'the_sacrificed_creatures_power' || m === 'sacrificed_creatures_power' ? 'sac_power' : m;
    if (stackItem?.id) {
      const safeId = stackItem.id.replace(/[^a-zA-Z0-9_]/g, '_');
      const lkiAnchor = getStablePlayerTagAnchor(state, controllerId) ?? srcInst;
      const rawLki = lkiAnchor ? getInternalTagValue(lkiAnchor, `sac_lki_${safeId}`) : null;
      if (rawLki !== null) {
        const [pStr, tStr, mStr] = rawLki.split(',');
        const picked = normM === 'sac_power' ? pStr : normM === 'sac_toughness' ? tStr : mStr;
        if (picked !== undefined && picked !== '') {
          const num = parseInt(picked, 10);
          if (!Number.isNaN(num)) return Math.max(0, num);
        }
      }
    }
    if (srcInst) {
      const tagged = getInternalTagValue(srcInst, `last_${normM}`);
      if (tagged !== null) {
        const num = parseInt(tagged, 10);
        if (!Number.isNaN(num)) return Math.max(0, num);
      }
    }
    return xVal;
  }

  // `half_<inner>_rounded_<up|down>`
  const halfMatch = m.match(/^half_(.+?)(?:_rounded_(up|down))?$/);
  if (halfMatch && m !== 'half_life') {
    const innerVal = evaluateDynamicMetric(state, controllerId, halfMatch[1], stackItem, useFastPT);
    return halfMatch[2] === 'up' ? Math.ceil(innerVal / 2) : Math.floor(innerVal / 2);
  }

  // `per_<mult>_<unit>` from compilerPatterns `parseDynamicAmount`
  const perMatch = m.match(/^per_(\d+)_(.+)$/);
  if (perMatch) {
    const mult = parseInt(perMatch[1], 10) || 1;
    const unitVal = evaluateDynamicMetric(state, controllerId, perMatch[2], stackItem, useFastPT);
    return mult * unitVal;
  }

  // Battlefield counts
  const bfCount = (pred: (c: CardInstance) => boolean): number => {
    let n = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (c && !isPhasedOutFast(c) && pred(c)) n++;
    }
    return n;
  };

  if (m === 'own_creatures' || m === 'creatures_you_control' || m === 'count_creatures_you_control' || m === 'creature_you_control') {
    return bfCount((c) => c.controllerId === controllerId && (isCreature(c.card) || Boolean(c.faceDown)));
  }
  if (m === 'other_own_creatures' || m === 'other_creatures_you_control') {
    return bfCount(
      (c) =>
        c.controllerId === controllerId &&
        c.instanceId !== stackItem?.sourceInstanceId &&
        (isCreature(c.card) || Boolean(c.faceDown))
    );
  }
  if (m === 'all_creatures' || m === 'creatures' || m === 'creatures_on_the_battlefield' || m === 'count_creatures_on_the_battlefield' || m === 'creature_on_the_battlefield') {
    return bfCount((c) => isCreature(c.card) || Boolean(c.faceDown));
  }
  if (m === 'opp_creatures' || m === 'creatures_your_opponents_control' || m === 'creature_an_opponent_controls') {
    return bfCount((c) => c.controllerId !== controllerId && (isCreature(c.card) || Boolean(c.faceDown)));
  }
  if (m === 'attackers_attacking_you' || m === 'creatures_attacking_you') {
    if (!state.combat.active) return 0;
    let count = 0;
    for (const atk of state.combat.attackers) {
      if (atk.defendingPlayerId !== controllerId) continue;
      const c = state.cards[atk.attackerId];
      if (c && c.zone === 'battlefield' && !isPhasedOutFast(c)) count++;
    }
    return count;
  }
  if (m === 'own_creatures_with_plus_counters' || m === 'creatures_with_plus_counters') {
    return bfCount(
      (c) =>
        c.controllerId === controllerId &&
        isActiveCreature(c, state.turnNumber) &&
        (c.counters['+1/+1'] ?? 0) > 0
    );
  }
  if (m === 'own_creatures_with_counters' || m === 'creatures_with_counters') {
    return bfCount(
      (c) =>
        c.controllerId === controllerId &&
        isActiveCreature(c, state.turnNumber) &&
        Object.entries(c.counters).some(([k, v]) => !isInternalCounter(k) && v > 0)
    );
  }
  if (m === 'own_artifacts' || m === 'artifacts_you_control' || m === 'count_artifacts_you_control' || m === 'artifact_you_control') {
    return bfCount((c) => c.controllerId === controllerId && isArtifact(c.card));
  }
  if (m === 'opp_artifacts' || m === 'artifacts_your_opponents_control' || m === 'artifact_an_opponent_controls') {
    return bfCount((c) => c.controllerId !== controllerId && isArtifact(c.card));
  }
  if (m === 'own_treasures' || m === 'treasures_you_control' || m === 'count_treasures_you_control') {
    return bfCount(
      (c) => c.controllerId === controllerId && c.card.typeLine.toLowerCase().includes('treasure')
    );
  }
  if (m === 'all_artifacts' || m === 'artifacts' || m === 'artifact_on_the_battlefield') {
    return bfCount((c) => isArtifact(c.card));
  }
  if (m === 'own_enchantments' || m === 'enchantments_you_control' || m === 'count_enchantments_you_control' || m === 'enchantment_you_control') {
    return bfCount((c) => c.controllerId === controllerId && isEnchantment(c.card));
  }
  if (m === 'all_enchantments' || m === 'enchantments') {
    return bfCount((c) => isEnchantment(c.card));
  }
  if (
    m === 'own_artifacts_enchantments' ||
    m === 'own_artifacts_and_enchantments' ||
    m === 'artifacts_and_enchantments_you_control' ||
    m === 'artifact_and/or_enchantment_you_control'
  ) {
    return bfCount((c) => c.controllerId === controllerId && (isArtifact(c.card) || isEnchantment(c.card)));
  }
  if (m === 'tapped_own_artifacts') {
    return bfCount((c) => c.controllerId === controllerId && isArtifact(c.card) && c.tapped);
  }
  if (m === 'donated_permanents') {
    return bfCount((c) => c.ownerId === controllerId && c.controllerId !== controllerId);
  }
  if (m === 'speed' || m === 'your_speed') {
    return getPlayerSpeed(state, controllerId);
  }
  if (m === 'other_own_base_power_1') {
    return bfCount(
      (c) =>
        c.controllerId === controllerId &&
        c.instanceId !== stackItem?.sourceInstanceId &&
        isCreature(c.card) &&
        parseStatNumber(getEffectiveFaceData(c).power) === 1
    );
  }
  if (
    m === 'chosen_type_permanents' ||
    m === 'permanent_you_control_of_that_type' ||
    m === 'permanents_you_control_of_that_type'
  ) {
    const tribe =
      (srcInst ? getInternalTagValue(srcInst, 'chosen_type') : null) ??
      chooseMajorityTribe(state, controllerId);
    if (!tribe) return 0;
    return bfCount((c) => c.controllerId === controllerId && hasSubtype(c.card, tribe, state, controllerId));
  }
  if (m === 'own_lands' || m === 'lands_you_control' || m === 'count_lands_you_control' || m === 'land_you_control') {
    return bfCount((c) => c.controllerId === controllerId && isLand(c.card));
  }
  if (m === 'all_lands' || m === 'lands' || m === 'lands_on_the_battlefield') {
    return bfCount((c) => isLand(c.card));
  }
  if (m === 'own_tokens' || m === 'tokens_you_control' || m === 'token_you_control') {
    return bfCount((c) => c.controllerId === controllerId && c.isToken);
  }
  if (m === 'tokens_created_this_turn') {
    return getTokensCreatedThisTurn(state, controllerId);
  }
  if (m === 'descended_this_turn') {
    return getDescendedThisTurn(state, controllerId);
  }
  if (m === 'cards_drawn_this_turn') {
    return getCardsDrawnThisTurn(state, controllerId);
  }
  if (m === 'attached_auras_and_equipment') {
    const hostId = stackItem?.sourceInstanceId;
    if (!hostId) return 0;
    return bfCount(
      (c) =>
        c.attachedTo === hostId &&
        (isAura(c.card) || c.card.typeLine.toLowerCase().includes('equipment'))
    );
  }
  if (m === 'fungi_and_saprolings') {
    return bfCount(
      (c) =>
        c.controllerId === controllerId &&
        (isCreature(c.card) || Boolean(c.faceDown)) &&
        (hasSubtype(c.card, 'fungus', state, controllerId) ||
          hasSubtype(c.card, 'saproling', state, controllerId))
    );
  }
  if (
    m === 'own_creature_tokens' ||
    m === 'creature_tokens_you_control' ||
    m === 'creature_token_you_control'
  ) {
    return bfCount(
      (c) => c.controllerId === controllerId && c.isToken && isActiveCreature(c, state.turnNumber)
    );
  }
  if (
    m === 'own_artifact_creatures' ||
    m === 'artifact_creatures_you_control' ||
    m === 'artifact_creature_you_control'
  ) {
    return bfCount(
      (c) => c.controllerId === controllerId && isArtifact(c.card) && isActiveCreature(c, state.turnNumber)
    );
  }
  if (m === 'own_permanents' || m === 'permanents_you_control' || m === 'permanent_you_control') {
    return bfCount((c) => c.controllerId === controllerId);
  }
  if (m === 'own_nonland' || m === 'nonland_permanents_you_control') {
    return bfCount((c) => c.controllerId === controllerId && !isLand(c.card));
  }
  if (m === 'own_planeswalkers' || m === 'planeswalkers_you_control') {
    return bfCount((c) => c.controllerId === controllerId && isPlaneswalker(c.card));
  }
  if (m === 'own_legendaries' || m === 'legendary_creatures_you_control' || m === 'legendary_permanents_you_control') {
    return bfCount((c) => c.controllerId === controllerId && isLegendary(c.card));
  }
  if (m === 'own_historic' || m === 'historic_permanents_you_control') {
    return bfCount(
      (c) =>
        c.controllerId === controllerId &&
        (isArtifact(c.card) || isLegendary(c.card) || c.card.typeLine.toLowerCase().includes('saga'))
    );
  }
  if (m === 'own_equipment' || m === 'equipment_you_control') {
    return bfCount((c) => c.controllerId === controllerId && c.card.typeLine.toLowerCase().includes('equipment'));
  }
  if (m === 'own_auras' || m === 'auras_you_control') {
    return bfCount((c) => c.controllerId === controllerId && c.card.typeLine.toLowerCase().includes('aura'));
  }
  if (m === 'own_attacking' || m === 'attacking_creatures') {
    return state.combat.attackers.filter((a) => state.cards[a.attackerId]?.controllerId === controllerId).length;
  }

  // Basic land subtypes (including `basic_swamp_you_control` for Cabal Stronghold)
  for (const sub of BASIC_SUBTYPE_NAMES) {
    if (
      m === `basic_${sub}` ||
      m === `basic_${sub}s` ||
      m === `basic_${sub}_you_control` ||
      m === `basic_${sub}s_you_control`
    ) {
      return bfCount(
        (c) =>
          c.controllerId === controllerId &&
          c.card.typeLine.toLowerCase().includes('basic') &&
          c.card.typeLine.toLowerCase().includes(sub)
      );
    }
    if (m === sub || m === `${sub}s` || m === `${sub}_you_control` || m === `${sub}s_you_control`) {
      return bfCount((c) => c.controllerId === controllerId && c.card.typeLine.toLowerCase().includes(sub));
    }
  }

  // Tribal count: `tribe_<subtype>`
  if (m.startsWith('tribe_')) {
    const tribe = m.slice('tribe_'.length);
    if (tribe === 'artifact creature' || tribe === 'artifact creatures' || tribe === 'artifact_creature') {
      return bfCount(
        (c) => c.controllerId === controllerId && isArtifact(c.card) && isActiveCreature(c, state.turnNumber)
      );
    }
    return bfCount((c) => !c.faceDown && c.controllerId === controllerId && hasSubtype(c.card, tribe));
  }
  if (m === 'opp_creatures_exiled_this_turn') {
    return getOpponentCreaturesExiledThisTurn(state, controllerId);
  }

  // Hand / Graveyard counts
  if (m === 'own_hand' || m === 'cards_in_your_hand' || m === 'count_cards_in_your_hand' || m === 'card_in_your_hand') {
    return (state.zones.hands[controllerId] ?? []).length;
  }
  if (m === 'opp_max_hand' || m === 'max_opponent_hand') {
    let best = 0;
    for (const p of state.players) {
      if (p.id === controllerId || p.eliminated) continue;
      best = Math.max(best, (state.zones.hands[p.id] ?? []).length);
    }
    return best;
  }
  if (m === 'own_gy' || m === 'cards_in_your_graveyard' || m === 'count_cards_in_your_graveyard') {
    return (state.zones.graveyards[controllerId] ?? []).length;
  }
  if (m === 'own_gy_creatures' || m === 'creature_cards_in_your_graveyard') {
    return (state.zones.graveyards[controllerId] ?? []).filter((id) => {
      const c = state.cards[id];
      return Boolean(c && isCreature(c.card));
    }).length;
  }
  const colorGyCreaMatch = m.match(/^(white|blue|black|red|green)_creature_cards?_in_your_graveyard$/);
  if (colorGyCreaMatch) {
    const colCode = COLOR_WORD_TO_CODE[colorGyCreaMatch[1]];
    return (state.zones.graveyards[controllerId] ?? []).filter((id) => {
      const c = state.cards[id];
      if (!c || !isCreature(c.card) || !colCode) return false;
      // CR 702.114a: Devoid cards are colorless in all zones (including graveyard — e.g. Crypt of Agadeem!).
      if (hasKeyword(c.card.keywords ?? [], 'devoid') || /\bdevoid\b/i.test(c.card.oracleText ?? '')) {
        return false;
      }
      return c.card.colors.includes(colCode);
    }).length;
  }
  if (m === 'lands_matching_imprinted_name') {
    const impName = srcInst ? getInternalTagValue(srcInst, 'imprinted_name') : null;
    if (!impName) return 0;
    const normImp = impName.trim().toLowerCase();
    return bfCount(
      (c) => !c.faceDown && isLand(c.card) && getEffectiveFaceData(c).name.trim().toLowerCase() === normImp
    );
  }
  if (m === 'own_gy_inst_sorc' || m === 'instant_and_sorcery_cards_in_your_graveyard') {
    return (state.zones.graveyards[controllerId] ?? []).filter((id) => {
      const c = state.cards[id];
      return Boolean(c && (isInstant(c.card) || isSorcery(c.card)));
    }).length;
  }
  if (m === 'own_gy_lands' || m === 'land_cards_in_your_graveyard') {
    return (state.zones.graveyards[controllerId] ?? []).filter((id) => {
      const c = state.cards[id];
      return Boolean(c && isLand(c.card));
    }).length;
  }
  if (m === 'own_gy_historic' || m === 'historic_cards_in_your_graveyard') {
    return (state.zones.graveyards[controllerId] ?? []).filter((id) => {
      const c = state.cards[id];
      return Boolean(
        c && (isArtifact(c.card) || isLegendary(c.card) || c.card.typeLine.toLowerCase().includes('saga'))
      );
    }).length;
  }
  if (m === 'own_gy_artifacts_or_creatures') {
    return (state.zones.graveyards[controllerId] ?? []).filter((id) => {
      const c = state.cards[id];
      return Boolean(c && (isArtifact(c.card) || isCreature(c.card)));
    }).length;
  }
  if (m === 'own_gy_permanents' || m === 'permanent_cards_in_your_graveyard') {
    return (state.zones.graveyards[controllerId] ?? []).filter((id) => {
      const c = state.cards[id];
      return Boolean(c && isPermanentCard(c.card));
    }).length;
  }
  if (m === 'own_snow_lands') {
    return bfCount((c) => !c.faceDown && c.controllerId === controllerId && isLand(c.card) && /\bsnow\b/i.test(c.card.typeLine));
  }
  if (m === 'own_snow_permanents') {
    return bfCount((c) => !c.faceDown && c.controllerId === controllerId && /\bsnow\b/i.test(c.card.typeLine));
  }
  if (m === 'own_party') {
    return computePartySize(state, controllerId);
  }
  if (m === 'self_charge_counters') {
    return srcInst ? Math.max(0, srcInst.counters['charge'] ?? 0) : 0;
  }
  if (m === 'self_plus_counters') {
    if (!srcInst) return 0;
    // CR 608.2h: Strictly read `+1/+1` counters only (preserving pre-death LKI when source left battlefield, NEVER falling back to -1/-1 or stun/shield counters!)
    const ctrMap =
      srcInst.zone === 'battlefield'
        ? srcInst.counters
        : (srcInst.lastKnownInfo?.counters ?? srcInst.counters);
    return Math.max(0, ctrMap['+1/+1'] ?? 0);
  }
  if (m === 'own_base_pt_1') {
    return bfCount((c) => {
      if (c.controllerId !== controllerId || !isActiveCreature(c, state.turnNumber)) return false;
      const face = getEffectiveFaceData(c);
      return parseStatNumber(face.power) === 1 || parseStatNumber(face.toughness) === 1;
    });
  }
  if (m === 'own_dwarf_equipment_vehicle') {
    return bfCount(
      (c) =>
        c.controllerId === controllerId &&
        (hasSubtype(c.card, 'dwarf', state, controllerId) ||
          isEquipment(c.card) ||
          c.card.typeLine.toLowerCase().includes('vehicle'))
    );
  }
  if (m === 'all_gy' || m === 'cards_in_all_graveyards') {
    return Object.values(state.zones.graveyards).reduce((sum, gy) => sum + gy.length, 0);
  }
  if (m === 'all_gy_creatures' || m === 'creature_cards_in_all_graveyards') {
    let n = 0;
    for (const gy of Object.values(state.zones.graveyards)) {
      for (const id of gy) {
        const c = state.cards[id];
        if (c && isCreature(c.card)) n++;
      }
    }
    return n;
  }
  if (m === 'gy_card_types' || m === 'card_types_in_graveyards') {
    return countCardTypesInGraveyards(state);
  }

  // Power / Toughness / Counters / MV metrics (honoring pre-departure CR 608.2h LKI snapshots!)
  const readPow = (c: CardInstance): number => {
    if (c.zone !== 'battlefield' && c.lastKnownInfo) {
      return c.lastKnownInfo.power;
    }
    return useFastPT
      ? getFastInstancePower(c)
      : getEffectivePowerToughness(state, c.instanceId)?.power ?? getFastInstancePower(c);
  };
  const readTgh = (c: CardInstance): number => {
    if (c.zone !== 'battlefield' && c.lastKnownInfo) {
      return c.lastKnownInfo.toughness;
    }
    return useFastPT
      ? getFastInstanceToughness(c)
      : getEffectivePowerToughness(state, c.instanceId)?.toughness ?? getFastInstanceToughness(c);
  };

  if (m === 'greatest_power' || m === 'max_power') {
    let best = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || isPhasedOutFast(c) || c.controllerId !== controllerId || !isCreature(c.card)) continue;
      best = Math.max(best, readPow(c));
    }
    return best;
  }
  if (m === 'total_power') {
    let total = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || isPhasedOutFast(c) || c.controllerId !== controllerId || !isCreature(c.card)) continue;
      total += Math.max(0, readPow(c));
    }
    return total;
  }
  if (m === 'target_power') {
    // CR 608.2h / 702.26b: If the entering creature is STILL on the battlefield and NOT phased out, read its LIVE power;
    // fall back to trigger-time LKI (`stackItem.xValue`) if it left the battlefield or phased out before resolution!
    if (stackItem?.kind === 'triggered_ability') {
      const enteringId = getTriggerEnteringCreatureId(state, stackItem);
      if (enteringId) {
        const entering = state.cards[enteringId];
        if (entering && entering.zone === 'battlefield' && !isPhasedOutFast(entering)) {
          return Math.max(0, readPow(entering));
        }
        if (typeof stackItem.xValue === 'number') {
          return Math.max(0, stackItem.xValue);
        }
      }
    }
    if (typeof stackItem?.xValue === 'number') {
      return Math.max(0, stackItem.xValue);
    }
    for (const ref of stackItem?.targets ?? []) {
      if (ref.type === 'card') {
        const tc = state.cards[ref.instanceId];
        if (tc && isCreature(tc.card)) return Math.max(0, readPow(tc));
      }
    }
    // Fallback: most recently entered other creature controlled by controllerId
    const ownCreas = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter(
        (c): c is CardInstance =>
          Boolean(
            c &&
              !isPhasedOutFast(c) &&
              c.controllerId === controllerId &&
              isCreature(c.card) &&
              c.instanceId !== stackItem?.sourceInstanceId
          )
      );
    const recent = ownCreas[ownCreas.length - 1];
    return recent ? Math.max(0, readPow(recent)) : srcInst ? Math.max(0, readPow(srcInst)) : 0;
  }
  if (
    m === 'of_that_spells_colors' ||
    m === 'that_spells_colors' ||
    m === 'cast_spell_mv' ||
    m === 'that_spells_mana_value' ||
    m === 'that_creatures_toughness' ||
    m === 'that_creatures_power' ||
    m === 'the_sacrificed_creatures_power'
  ) {
    if (typeof stackItem?.xValue === 'number') {
      return Math.max(0, stackItem.xValue);
    }
  }
  if (m === 'its_power') {
    // CR 608.2h / 702.26b: Read LIVE power if the entering creature is still on the battlefield & phased in; fall back to LKI xValue otherwise!
    if (stackItem?.kind === 'triggered_ability') {
      const enteringId = getTriggerEnteringCreatureId(state, stackItem);
      if (enteringId) {
        const entering = state.cards[enteringId];
        if (entering && entering.zone === 'battlefield' && !isPhasedOutFast(entering)) {
          return Math.max(0, readPow(entering));
        }
        if (typeof stackItem.xValue === 'number') {
          return Math.max(0, stackItem.xValue);
        }
      }
      if (typeof stackItem.xValue === 'number') {
        return Math.max(0, stackItem.xValue);
      }
    }
    if (srcInst && isCreature(srcInst.card)) return Math.max(0, readPow(srcInst));
    return evaluateDynamicMetric(state, controllerId, 'target_power', stackItem, useFastPT);
  }
  if (m === 'self_power' || m === 'power') {
    if (stackItem?.kind === 'triggered_ability' && typeof stackItem.xValue === 'number') {
      if (
        !srcInst ||
        srcInst.zone !== 'battlefield' ||
        /(?:that|entering|dying|sacrificed)\s+creature's\s+power|equal\s+to\s+its\s+power|where\s+x\s+is\s+(?:that|its)|\bthat\s+much\b/i.test(
          stackItem.abilityText ?? ''
        )
      ) {
        return Math.max(0, stackItem.xValue);
      }
    }
    return srcInst ? Math.max(0, readPow(srcInst)) : 1;
  }
  if (m === 'self_toughness' || m === 'its_toughness' || m === 'toughness') {
    if (stackItem?.kind === 'triggered_ability' && typeof stackItem.xValue === 'number') {
      if (
        !srcInst ||
        srcInst.zone !== 'battlefield' ||
        /(?:that|entering|dying|sacrificed)\s+creature's\s+toughness|equal\s+to\s+its\s+toughness|where\s+x\s+is\s+(?:that|its)/i.test(
          stackItem.abilityText ?? ''
        )
      ) {
        return Math.max(0, stackItem.xValue);
      }
    }
    return srcInst ? Math.max(0, readTgh(srcInst)) : 1;
  }
  if (m === 'self_counters' || m === 'plus_counters') {
    if (!srcInst) return 0;
    // CR 608.2h: Preserve LKI counters when the source already left the battlefield (Chasm Skulker, Aerith Gainsborough)!
    const ctrMap =
      srcInst.zone === 'battlefield'
        ? srcInst.counters
        : (srcInst.lastKnownInfo?.counters ?? srcInst.counters);
    if (ctrMap['+1/+1']) return ctrMap['+1/+1'];
    return Object.entries(ctrMap)
      .filter(([k]) => !isInternalCounter(k))
      .reduce((s, [, v]) => s + Math.max(0, v), 0);
  }
  if (m === 'self_mv' || m === 'mana_value') {
    if (stackItem?.kind === 'triggered_ability' && typeof stackItem.xValue === 'number') {
      if (/\b(?:that\s+spell's|its|cast\s+spell's|dying\s+creature's)\s+mana\s+value\b/i.test(stackItem.abilityText ?? '')) {
        return Math.max(0, stackItem.xValue);
      }
    }
    return srcInst?.card.cmc ?? stackItem?.card?.cmc ?? 0;
  }

  // Devotion & Domain
  if (m.startsWith('devotion_')) {
    const suffix = m.slice('devotion_'.length);
    const code = (COLOR_WORD_TO_CODE[suffix] ?? suffix.toUpperCase()) as ManaColor;
    if ((WUBRG as readonly string[]).includes(code)) {
      return computeDevotionFast(state, controllerId, code);
    }
    // Dual devotion e.g. `devotion_bg` or `devotion_black_and_green`
    const cols = parseColorsCode(suffix);
    if (cols.length > 0) {
      let total = 0;
      for (const id of state.zones.battlefield) {
        const inst = state.cards[id];
        if (!inst || isPhasedOutFast(inst) || inst.controllerId !== controllerId) continue;
        const parsed = parseManaCost(inst.card.manaCost ?? '');
        for (const col of cols) total += parsed[col];
      }
      return total;
    }
  }
  if (m === 'domain' || m === 'basic_land_types') {
    return countBasicLandTypes(state, controllerId);
  }

  // Players / Spells / Player tags / Life
  if (m === 'opponents' || m === 'opponent' || m === 'each_opponent') {
    return state.players.filter((p) => p.id !== controllerId && !p.eliminated).length;
  }
  if (m === 'players' || m === 'player') {
    return state.players.filter((p) => !p.eliminated).length;
  }
  if (m === 'spells_this_turn' || m === 'storm_count') {
    return state.players.reduce((s, p) => s + Math.max(0, p.cardsCastThisTurn ?? 0), 0);
  }
  if (m === 'own_spells_this_turn') {
    return Math.max(0, player?.cardsCastThisTurn ?? 0);
  }
  if (m === 'energy') return getPlayerEnergy(state, controllerId);
  if (m === 'experience' || m === 'exp') return getPlayerExperience(state, controllerId);
  if (m === 'ring_level') return getPlayerRingLevel(state, controllerId);
  if (m === 'dungeons_completed') return getPlayerDungeonsCompleted(state, controllerId);
  if (m === 'life' || m === 'your_life_total') return Math.max(0, player?.life ?? 0);
  if (m === 'half_life') return Math.ceil(Math.max(0, player?.life ?? 0) / 2);
  if (m === 'commander_casts') {
    if (!player) return 0;
    return Object.values(player.commanderTax).reduce((s, tax) => s + Math.floor(tax / 2), 0);
  }
  if (m === 'that_many' || m === 'dynamic' || m === 'the_life_lost_this_way') {
    if (typeof stackItem?.xValue === 'number') return Math.max(0, stackItem.xValue);
    if (m === 'dynamic' && stackItem) {
      const resolved = resolveWhereXFromAbilityText(state, controllerId, stackItem, useFastPT);
      if (resolved !== null) return Math.max(0, resolved);
    }
    return xVal > 0 ? xVal : 1;
  }
  if (m === 'other_all_squirrels') {
    const selfId = stackItem?.sourceInstanceId;
    return bfCount((c) => c.instanceId !== selfId && hasSubtype(c.card, 'squirrel', state, c.controllerId));
  }

  // Fallback: check if `m` is a tribal noun (e.g. `elf_you_control` or `goblins`)
  const cleanedTribe = normalizeTribe(m.replace(/_you_control$/, '').replace(/_on_the_battlefield$/, ''));
  if (
    cleanedTribe.length >= 3 &&
    cleanedTribe !== 'all' &&
    (Boolean(SINGULAR_TRIBE_MAP[cleanedTribe + 's']) ||
      Object.values(SINGULAR_TRIBE_MAP).includes(cleanedTribe))
  ) {
    return bfCount((c) => c.controllerId === controllerId && hasSubtype(c.card, cleanedTribe));
  }

  if (m === 'colors_among_permanents_you_control' || m === 'count_colors_among_permanents_you_control') {
    const cols = new Set<ManaColor>();
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || c.faceDown || isPhasedOutFast(c) || c.controllerId !== controllerId) continue;
      for (const col of getEffectiveFaceData(c).colors) {
        if (col !== 'C') cols.add(col);
      }
    }
    return cols.size;
  }

  if (stackItem && typeof stackItem.xValue !== 'number') {
    const resolved = resolveWhereXFromAbilityText(state, controllerId, stackItem, useFastPT);
    if (resolved !== null) return Math.max(0, resolved);
  }

  return Math.max(0, xVal || 1);
}

// ============================================================================
// 1. Live Condition Evaluator (`evaluateDynamicCondition`)
// ============================================================================

export function evaluateDynamicCondition(
  state: GameState,
  controllerId: string,
  conditionSlug: string,
  sourceInst?: CardInstance
): boolean {
  const raw = conditionSlug.trim().toLowerCase();
  if (!raw || raw === 'always' || raw === 'true') return true;
  if (raw === 'never' || raw === 'false') return false;
  if (raw.startsWith('not_')) {
    return !evaluateDynamicCondition(state, controllerId, raw.slice(4), sourceInst);
  }

  const player = state.players.find((p) => p.id === controllerId);
  if (!player) return false;

  const ownPerms = state.zones.battlefield
    .map((id) => state.cards[id])
    .filter((c): c is CardInstance => Boolean(c && !isPhasedOutFast(c) && c.controllerId === controllerId));

  switch (raw) {
    case 'metalcraft':
      return ownPerms.filter((c) => isArtifact(c.card)).length >= 3;
    case 'threshold':
      return (state.zones.graveyards[controllerId]?.length ?? 0) >= 7;
    case 'delirium':
      return countCardTypesInGraveyards(state, controllerId) >= 4;
    case 'ferocious': {
      const ferocLayerMap = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
      return ownPerms.some((c) => {
        const isCrea = ferocLayerMap?.[c.instanceId]
          ? ferocLayerMap[c.instanceId].isCreature
          : isActiveCreature(c, state.turnNumber);
        if (!isCrea) return false;
        const pt = getEffectivePowerToughness(state, c.instanceId, ferocLayerMap);
        return (pt?.power ?? getFastInstancePower(c)) >= 4;
      });
    }
    case 'formidable': {
      const total = ownPerms
        .filter((c) => isCreature(c.card))
        .reduce((s, c) => s + Math.max(0, getFastInstancePower(c)), 0);
      return total >= 8;
    }
    case 'morbid': {
      return (state.turnStats?.creaturesDiedThisTurn ?? 0) > 0 || (state.creaturesDiedThisTurn ?? 0) > 0;
    }
    case 'card_exiled_this_turn': {
      return hasCardBeenExiledThisTurn(state);
    }
    case 'is_transformed': {
      return sourceInst?.activeFaceIndex === 1;
    }
    case 'is_saddled':
    case 'saddled': {
      return Boolean(sourceInst && getInternalTagValue(sourceInst, 'saddled_turn') === String(state.turnNumber));
    }
    case 'gift_promised': {
      return Boolean(sourceInst && getInternalTagValue(sourceInst, 'gift_promised') === '1');
    }
    case 'revolt': {
      return state.log.some(
        (e) =>
          e.turn === state.turnNumber &&
          e.actorPlayerId === controllerId &&
          /\b(?:dies|died|sacrifices?|bounced|blinked|exiles?|returned to|leaves the battlefield)\b/i.test(
            e.message
          )
      );
    }
    case 'raid': {
      if (hasPlayerAttackedThisTurn(state, controllerId)) return true;
      if (state.combat.attackers.some((a) => state.cards[a.attackerId]?.controllerId === controllerId)) {
        return true;
      }
      return state.log.some(
        (e) =>
          e.turn === state.turnNumber &&
          e.actorPlayerId === controllerId &&
          /\battack(?:s|ed|ing|ers?)\b/i.test(e.message)
      );
    }
    case 'descend4':
    case 'descend_4': {
      const gyPerms = (state.zones.graveyards[controllerId] ?? []).filter((id) => {
        const c = state.cards[id];
        return Boolean(c && isPermanentCard(c.card));
      }).length;
      return gyPerms >= 4;
    }
    case 'descend8':
    case 'descend_8': {
      const gyPerms = (state.zones.graveyards[controllerId] ?? []).filter((id) => {
        const c = state.cards[id];
        return Boolean(c && isPermanentCard(c.card));
      }).length;
      return gyPerms >= 8;
    }
    case 'coven': {
      const powers = new Set<number>();
      for (const c of ownPerms) {
        if (isCreature(c.card)) powers.add(getFastInstancePower(c));
      }
      return powers.size >= 3;
    }
    case 'domain':
      return countBasicLandTypes(state, controllerId) >= 1;
    case 'citys_blessing':
    case 'ascend': {
      const anchor = getPlayerTagAnchor(state, controllerId);
      if (anchor && getInternalTagValue(anchor, 'citys_blessing') === '1') return true;
      if (ownPerms.length >= 10) {
        if (anchor) setInternalTag(anchor, 'citys_blessing', '1');
        return true;
      }
      return false;
    }
    case 'monarch':
      return (state as GameStateWithMonarch).monarchPlayerId === controllerId;
    case 'initiative':
      return getInitiativePlayerId(state) === controllerId;
    case 'control_commander':
      return ownPerms.some((c) => c.isCommander);
    case 'control_artifact':
      return ownPerms.some((c) => isArtifact(c.card));
    case 'control_enchantment':
      return ownPerms.some((c) => isEnchantment(c.card));
    case 'control_creature':
      return ownPerms.some((c) => isCreature(c.card));
    case 'control_legendary':
      return ownPerms.some((c) => isLegendary(c.card));
    case 'control_planeswalker':
      return ownPerms.some((c) => isPlaneswalker(c.card));
    case 'control_token':
      return ownPerms.some((c) => c.isToken);
    case 'control_equipment':
      return ownPerms.some((c) => c.card.typeLine.toLowerCase().includes('equipment'));
    case 'control_aura':
      return ownPerms.some((c) => c.card.typeLine.toLowerCase().includes('aura'));
    case 'own_turn':
      return state.players[state.activePlayerIndex]?.id === controllerId;
    case 'opp_turn':
      return state.players[state.activePlayerIndex]?.id !== controllerId;
    case 'hand_empty':
    case 'hellbent':
      return (state.zones.hands[controllerId]?.length ?? 0) === 0;
    case 'fateful_hour':
      return player.life <= 5;
    case 'most_life': {
      const maxLife = Math.max(...state.players.filter((p) => !p.eliminated).map((p) => p.life));
      return player.life >= maxLife;
    }
    case 'least_life': {
      const minLife = Math.min(...state.players.filter((p) => !p.eliminated).map((p) => p.life));
      return player.life <= minLife;
    }
    case 'cast_2nd_spell':
    case 'second_spell':
      return (player.cardsCastThisTurn ?? 0) >= 2;
    case 'cast_spell_this_turn':
      return (player.cardsCastThisTurn ?? 0) >= 1;
    case 'kicked':
    case 'bargained':
    case 'gifted':
    case 'offspring':
    case 'squad':
      return Boolean(sourceInst && getInternalTagValue(sourceInst, raw) === '1');
    case 'self_tapped':
      return Boolean(sourceInst?.tapped);
    case 'self_untapped':
      return Boolean(sourceInst && !sourceInst.tapped);
    case 'self_has_counters':
      return Boolean(
        sourceInst && Object.entries(sourceInst.counters).some(([k, v]) => !isInternalCounter(k) && v > 0)
      );
    case 'self_equipped':
      return Boolean(
        sourceInst &&
          state.zones.battlefield.some((id) => {
            const c = state.cards[id];
            return c && c.attachedTo === sourceInst.instanceId && c.card.typeLine.toLowerCase().includes('equipment');
          })
      );
    case 'self_enchanted':
      return Boolean(
        sourceInst &&
          state.zones.battlefield.some((id) => {
            const c = state.cards[id];
            return c && c.attachedTo === sourceInst.instanceId && c.card.typeLine.toLowerCase().includes('aura');
          })
      );
    case 'self_modified':
      return (
        evaluateDynamicCondition(state, controllerId, 'self_has_counters', sourceInst) ||
        evaluateDynamicCondition(state, controllerId, 'self_equipped', sourceInst) ||
        evaluateDynamicCondition(state, controllerId, 'self_enchanted', sourceInst)
      );
    case 'self_attacking':
      return Boolean(sourceInst && state.combat.attackers.some((a) => a.attackerId === sourceInst.instanceId));
    case 'completed_dungeon':
      return getPlayerDungeonsCompleted(state, controllerId) >= 1;
    case 'gained_life_this_turn':
      return getLifeGainedThisTurn(state, controllerId) > 0;
    case 'gained_life_gte_3':
      return getLifeGainedThisTurn(state, controllerId) >= 3;
    case 'attackers_gte_3':
      return state.combat.attackers.length >= 3;
    case 'attackers_gte_5':
      return state.combat.attackers.length >= 5;
    case 'cast_creature_and_noncreature': {
      let castCrea = false;
      let castNoncrea = false;
      for (const entry of state.log) {
        if (entry.turn !== state.turnNumber || entry.category !== 'cast' || entry.actorPlayerId !== controllerId) {
          continue;
        }
        const inst =
          (entry.instanceId ? state.cards[entry.instanceId] : undefined) ??
          (entry.cardName
            ? Object.values(state.cards).find(
                (c) => c.ownerId === controllerId && c.card.name.toLowerCase() === entry.cardName!.toLowerCase()
              )
            : undefined);
        if (!inst) continue;
        if (isCreature(inst.card)) castCrea = true;
        else castNoncrea = true;
      }
      return castCrea && castNoncrea;
    }
  }

  // Parameterized threshold checks
  const lifeGte = raw.match(/^life_gte_(\d+)$/);
  if (lifeGte) return player.life >= parseInt(lifeGte[1], 10);
  const lifeLte = raw.match(/^life_lte_(\d+)$/);
  if (lifeLte) return player.life <= parseInt(lifeLte[1], 10);

  const handGte = raw.match(/^hand_gte_(\d+)$/);
  if (handGte) return (state.zones.hands[controllerId]?.length ?? 0) >= parseInt(handGte[1], 10);
  const handLte = raw.match(/^hand_lte_(\d+)$/);
  if (handLte) return (state.zones.hands[controllerId]?.length ?? 0) <= parseInt(handLte[1], 10);

  const gyGte = raw.match(/^gy_gte_(\d+)$/);
  if (gyGte) return (state.zones.graveyards[controllerId]?.length ?? 0) >= parseInt(gyGte[1], 10);

  const creaGte = raw.match(/^creatures_gte_(\d+)$/);
  if (creaGte) return ownPerms.filter((c) => isCreature(c.card)).length >= parseInt(creaGte[1], 10);

  const artGte = raw.match(/^artifacts_gte_(\d+)$/);
  if (artGte) return ownPerms.filter((c) => isArtifact(c.card)).length >= parseInt(artGte[1], 10);

  const enchGte = raw.match(/^enchantments_gte_(\d+)$/);
  if (enchGte) return ownPerms.filter((c) => isEnchantment(c.card)).length >= parseInt(enchGte[1], 10);

  const landsGte = raw.match(/^lands_gte_(\d+)$/);
  if (landsGte) return ownPerms.filter((c) => isLand(c.card)).length >= parseInt(landsGte[1], 10);

  const creaTokensGte = raw.match(/^creature_tokens_gte_(\d+)$/);
  if (creaTokensGte) {
    return (
      ownPerms.filter((c) => c.isToken && isActiveCreature(c, state.turnNumber)).length >=
      parseInt(creaTokensGte[1], 10)
    );
  }

  const tokensGte = raw.match(/^tokens_gte_(\d+)$/);
  if (tokensGte) return ownPerms.filter((c) => c.isToken).length >= parseInt(tokensGte[1], 10);

  const domainGte = raw.match(/^domain_gte_(\d+)$/);
  if (domainGte) return countBasicLandTypes(state, controllerId) >= parseInt(domainGte[1], 10);

  const energyGte = raw.match(/^energy_gte_(\d+)$/);
  if (energyGte) return getPlayerEnergy(state, controllerId) >= parseInt(energyGte[1], 10);

  const expGte = raw.match(/^(?:exp|experience)_gte_(\d+)$/);
  if (expGte) return getPlayerExperience(state, controllerId) >= parseInt(expGte[1], 10);

  const ringGte = raw.match(/^ring_gte_(\d+)$/);
  if (ringGte) return getPlayerRingLevel(state, controllerId) >= parseInt(ringGte[1], 10);

  const selfPowGte = raw.match(/^self_power_gte_(\d+)$/);
  if (selfPowGte) return Boolean(sourceInst && getFastInstancePower(sourceInst) >= parseInt(selfPowGte[1], 10));

  if (raw.startsWith('tribe_')) {
    const tribe = raw.slice('tribe_'.length);
    return ownPerms.some((c) => hasSubtype(c.card, tribe));
  }

  return false;
}

// ============================================================================
// 2. Continuous Static Evaluators (PT Bonus, Keywords, Cost Reduction)
//    CRITICAL: Zero calls to getEffectivePowerToughness / getEffectiveKeywords!
// ============================================================================

function matchesStaticScope(
  state: GameState,
  source: CardInstance,
  target: CardInstance,
  scope: string
): boolean {
  const s = scope.toLowerCase();
  const sameCtrl = source.controllerId === target.controllerId;
  const isOther = source.instanceId !== target.instanceId;

  if (s === 'self') return source.instanceId === target.instanceId;
  if (s === 'own_creatures' || s === 'own') return sameCtrl;
  if (s === 'other_own_creatures' || s === 'other_own') return sameCtrl && isOther;
  if (s === 'all_creatures' || s === 'all') return true;
  if (s === 'other_creatures') return isOther;
  if (s === 'opp_creatures' || s === 'opponent_creatures' || s === 'opp') return !sameCtrl;
  if (s === 'own_tokens' || s === 'creature_tokens' || s === 'tokens') return sameCtrl && target.isToken;
  if (s === 'own_tokens_if_level3') {
    const lvl = parseInt(getInternalTagValue(source, 'class_level') ?? '1', 10) || 1;
    return sameCtrl && target.isToken && lvl >= 3;
  }
  if (s === 'own_artifacts') return sameCtrl && isArtifact(target.card);
  if (s === 'other_own_artifacts') return sameCtrl && isOther && isArtifact(target.card);
  if (s === 'all_artifacts') return isArtifact(target.card);
  if (s === 'own_enchantments') return sameCtrl && isEnchantment(target.card);
  if (s === 'own_permanents') return sameCtrl;
  if (s === 'other_own_permanents') return sameCtrl && isOther;
  if (s === 'all_permanents') return true;
  if (s === 'own_nontoken') return sameCtrl && !target.isToken;
  if (s === 'own_attacking' || s === 'attacking_creatures' || s === 'attacking') {
    return sameCtrl && state.combat.attackers.some((a) => a.attackerId === target.instanceId);
  }
  if (s === 'own_legendary' || s === 'legendary_creatures' || s === 'legendary') {
    return sameCtrl && isLegendary(target.card);
  }
  if (s === 'own_artifact_creatures' || s === 'artifact_creatures') {
    return sameCtrl && isArtifact(target.card);
  }
  if (s === 'own_enchantment_creatures' || s === 'enchantment_creatures') {
    return sameCtrl && isEnchantment(target.card);
  }
  if (s === 'own_commanders' || s === 'commander_creatures' || s === 'commanders') {
    return sameCtrl && target.isCommander;
  }
  if (s === 'equipped' || s === 'enchanted' || s === 'equipped_or_enchanted') {
    if (isEquipment(source.card) || isAura(source.card)) {
      return source.attachedTo === target.instanceId;
    }
    if (!sameCtrl) return false;
    return state.zones.battlefield.some((id) => {
      const att = state.cards[id];
      if (!att || isPhasedOutFast(att) || att.attachedTo !== target.instanceId) return false;
      if (s === 'equipped') return isEquipment(att.card);
      if (s === 'enchanted') return isAura(att.card);
      return isEquipment(att.card) || isAura(att.card);
    });
  }
  if (s === 'modified' || s === 'own_modified' || s === 'own_with_counters') {
    if (!sameCtrl) return false;
    const hasCounters = Object.entries(target.counters).some(([k, v]) => !isInternalCounter(k) && v > 0);
    if (s === 'own_with_counters') return hasCounters;
    if (hasCounters) return true;
    return state.zones.battlefield.some((id) => {
      const a = state.cards[id];
      return a && !isPhasedOutFast(a) && a.attachedTo === target.instanceId;
    });
  }
  if (s === 'multicolored' || s === 'own_multicolored') {
    return sameCtrl && target.card.colors.length >= 2;
  }
  if (s === 'colorless' || s === 'own_colorless') {
    return sameCtrl && target.card.colors.length === 0;
  }
  // Tribal-scoped static anthems e.g. `other_own_tribe_human` (Kyler), `own_tribe_elf`
  if (s.startsWith('other_own_tribe_')) {
    const tribe = s.slice('other_own_tribe_'.length);
    return sameCtrl && isOther && hasSubtype(target.card, tribe, state, target.controllerId);
  }
  if (s.startsWith('own_tribe_')) {
    const tribe = s.slice('own_tribe_'.length);
    return sameCtrl && hasSubtype(target.card, tribe, state, target.controllerId);
  }
  // Color-scoped static anthem e.g. `white`, `own_green`
  const colorKey = s.replace(/^own_/, '');
  const colCode = COLOR_WORD_TO_CODE[colorKey];
  if (colCode && colCode !== 'C') {
    return sameCtrl && target.card.colors.includes(colCode);
  }

  return false;
}

const LAYER_HANDLED_CDA_PATTERNS: readonly RegExp[] = [
  /card types among cards in all graveyards/i,
  /equal to the number of lands you control/i,
  /equal to your life total/i,
  /equal to the number of (?:plains|islands|swamps|mountains|forests) (?:you control|on the battlefield)/i,
  /equal to the number of creatures you control/i,
  /equal to the number of creatures on the battlefield/i,
  /equal to the number of artifacts you control/i,
  /equal to the number of enchantments you control/i,
  /equal to the number of cards in your hand/i,
  /equal to the number of creature cards in your graveyard/i,
  /equal to the number of creature cards in all graveyards/i,
  /equal to the number of cards in all graveyards/i,
  /equal to the number of cards in your graveyard/i,
  /equal to the number of instant and sorcery cards in your graveyard/i,
  /equal to the number of lands on the battlefield/i,
  /cards in the chosen player's graveyard/i,
  /half the highest life total among your opponents, rounded up/i,
  /number of face-down creatures on the battlefield/i,
  /20 minus the highest life total among players/i,
  /number of snow permanents (?:you control|on the battlefield)/i,
  /number of land cards in all graveyards/i,
  /number of nonbasic land cards in your opponents' graveyards/i,
  /number of zombies on the battlefield plus the number of zombie cards in all graveyards/i,
  /twice the number of instant and sorcery cards in your graveyard/i,
  /twice the number of cards in your hand/i,
  /total number of cards in all players' hands/i,
  /differently named lands you control/i,
  /permanents of the chosen color your opponents control/i,
  /equal to the number of (?:white|blue|black|red|green) permanents (?:you control|on the battlefield)/i,
  /toughness is equal to your devotion to white/i,
];

const LAYER_NON_TRIBE_CDA_NOUNS = new Set([
  'card',
  'creature',
  'land',
  'artifact',
  'enchantment',
  'permanent',
  'planeswalker',
  'counter',
  'token',
  'spell',
  'player',
  'opponent',
]);

function isLayerHandledCdaOracle(oracle: string): boolean {
  if (LAYER_HANDLED_CDA_PATTERNS.some((re) => re.test(oracle))) return true;
  const tribalMatch = oracle.match(/equal to the number of ([a-z]+?)s?\s+(on the battlefield|you control)/i);
  if (tribalMatch) {
    const rawNoun = tribalMatch[1].toLowerCase();
    if (!LAYER_NON_TRIBE_CDA_NOUNS.has(rawNoun) && rawNoun.length >= 3) {
      return true;
    }
  }
  return false;
}

function phraseToMetric(rawPhrase: string): string | null {
  const p = rawPhrase
    .trim()
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/^the\s+number\s+of\s+/, '');

  if (/^artifacts?\s+(?:and\/or|and|or)\s+enchantments?\s+you\s+control$/.test(p)) {
    return 'own_artifacts_enchantments';
  }
  if (/^artifacts?\s+you\s+control$/.test(p)) return 'own_artifacts';
  if (/^artifacts?\s+on\s+the\s+battlefield$/.test(p)) return 'all_artifacts';
  if (/^enchantments?\s+you\s+control$/.test(p)) return 'own_enchantments';
  if (/^enchantments?\s+on\s+the\s+battlefield$/.test(p)) return 'all_enchantments';
  if (/^snow\s+lands?\s+you\s+control$/.test(p)) return 'own_snow_lands';
  if (/^snow\s+permanents?\s+you\s+control$/.test(p)) return 'own_snow_permanents';
  if (/^lands?\s+you\s+control$/.test(p)) return 'own_lands';
  if (/^lands?\s+on\s+the\s+battlefield$/.test(p)) return 'all_lands';
  if (/^(plains|islands?|swamps?|mountains?|forests?)\s+you\s+control$/.test(p)) {
    const m = p.match(/^(plains|island|swamp|mountain|forest)/);
    return m ? `${m[1]}_you_control` : null;
  }
  if (/^other\s+creatures?\s+you\s+control$/.test(p)) return 'other_own_creatures';
  if (/^creatures?\s+you\s+control\s+with\s+a\s+\+1\/\+1\s+counter(?:\s+on\s+it)?$/.test(p)) {
    return 'own_creatures_with_plus_counters';
  }
  if (/^artifact\s+creatures?\s+you\s+control$/.test(p)) return 'own_artifact_creatures';
  if (/^creature\s+tokens?\s+you\s+control$/.test(p)) return 'own_creature_tokens';
  if (/^creatures?\s+you\s+control$/.test(p)) return 'own_creatures';
  if (/^creatures?\s+on\s+the\s+battlefield$/.test(p)) return 'all_creatures';
  if (/^creatures?\s+your\s+opponents\s+control$/.test(p)) return 'opp_creatures';
  if (/^legendary\s+(?:creatures?|permanents?)\s+you\s+control$/.test(p)) return 'own_legendaries';
  if (/^tokens?\s+you\s+control$/.test(p)) return 'own_tokens';
  if (/^permanents?\s+you\s+control$/.test(p)) return 'own_permanents';
  if (/^nonland\s+permanents?\s+you\s+control$/.test(p)) return 'own_nonland';
  if (/^equipment\s+you\s+control$/.test(p)) return 'own_equipment';
  if (/^auras?\s+you\s+control$/.test(p)) return 'own_auras';
  if (/^cards?\s+in\s+your\s+hand$/.test(p)) return 'own_hand';
  if (/^historic\s+cards?\s+in\s+your\s+graveyard$/.test(p)) return 'own_gy_historic';
  if (/^creature\s+cards?\s+in\s+your\s+graveyard$/.test(p)) return 'own_gy_creatures';
  if (/^creature\s+cards?\s+in\s+all\s+graveyards$/.test(p)) return 'all_gy_creatures';
  if (/^instant\s+(?:and|or)\s+sorcery\s+cards?\s+in\s+your\s+graveyard$/.test(p)) return 'own_gy_inst_sorc';
  if (/^land\s+cards?\s+in\s+your\s+graveyard$/.test(p)) return 'own_gy_lands';
  if (/^permanent\s+cards?\s+in\s+your\s+graveyard$/.test(p)) return 'own_gy_permanents';
  if (/^cards?\s+in\s+your\s+graveyard$/.test(p)) return 'own_gy';
  if (/^cards?\s+in\s+all\s+graveyards$/.test(p)) return 'all_gy';
  if (/^card\s+types?\s+among\s+cards?\s+in\s+all\s+graveyards$/.test(p)) return 'gy_card_types';
  if (/^your\s+life\s+total$/.test(p)) return 'life';
  if (/^basic\s+land\s+types?\s+among\s+lands?\s+you\s+control$/.test(p)) return 'domain';
  if (/^creatures?\s+in\s+your\s+party$/.test(p)) return 'own_party';
  if (/^charge\s+counters?\s+on\s+/.test(p)) return 'self_charge_counters';
  if (/^\+1\/\+1\s+counters?\s+on\s+(?:this\s+equipment|this\s+creature|this\s+permanent|it|[a-z' ,-]+)$/.test(p)) {
    return 'self_plus_counters';
  }
  if (/^counters?\s+on\s+it$/.test(p)) return 'target_counters';
  if (/^equipment\s+attached\s+to\s+it$/.test(p)) return 'target_attached_equipment';
  if (/^of\s+its\s+colors$/.test(p)) return 'target_color_count';
  if (/^other\s+creatures?\s+you\s+control\s+that\s+shares?\s+a\s+creature\s+type\s+with\s+it$/.test(p)) {
    return 'target_shared_tribe_creatures';
  }
  if (/^lands?\s+on\s+the\s+battlefield\s+with\s+the\s+same\s+name\s+as\s+the\s+exiled\s+card$/.test(p)) {
    return 'lands_matching_imprinted_name';
  }
  if (/^creatures?\s+you\s+control\s+with\s+base\s+power\s+or\s+toughness\s+1$/.test(p)) {
    return 'own_base_pt_1';
  }
  if (/^dwarf,\s*equipment,\s*and\/or\s+vehicle\s+you\s+control$/.test(p)) {
    return 'own_dwarf_equipment_vehicle';
  }
  if (/^your\s+devotion\s+to\s+(white|blue|black|red|green)$/.test(p)) {
    const m = p.match(/(white|blue|black|red|green)$/);
    return m ? `devotion_${COLOR_WORD_TO_CODE[m[1]]}` : null;
  }
  const tribeMatch = p.match(/^([a-z]+)(?:\s+creatures?)?\s+you\s+control$/);
  if (tribeMatch) {
    const tribe = normalizeTribe(tribeMatch[1]);
    if (tribe && tribe !== 'creature' && tribe !== 'card' && tribe !== 'permanent') {
      return `tribe_${tribe}`;
    }
  }
  return null;
}

const EXT_HANDLED_COST_NAMES = new Set<string>([
  'helm of awakening',
  'goblin electromancer',
  'baral, chief of compliance',
  'primal amulet',
  'nightscape familiar',
  'foundry inspector',
  'etherium sculptor',
  "jhoira's familiar",
  'enthusiastic mechanaut',
  'emerald medallion',
  'jet medallion',
  'pearl medallion',
  'ruby medallion',
  'sapphire medallion',
  "herald's horn",
  "urza's incubator",
  'goreclaw, terror of qal sisma',
  'pearl-ear, imperial advisor',
  'momo, friendly flier',
  "artist's talent",
  "fortune teller's talent",
]);

type PreparsedPtRule =
  | { kind: 'beastmaster_ascension' }
  | { kind: 'chitterspitter' }
  | { kind: 'tendershoot_dryad' }
  | { kind: 'blackblade_lands' }
  | { kind: 'artifact_power_bonus' }
  | { kind: 'faeburrow_pt' }
  | { kind: 'life_30_buff' }
  | { kind: 'creature_count_power' }
  | { kind: 'hand_size_pt' }
  | { kind: 'tribal_pt'; tribe: string; scope: string; power: number; toughness: number }
  | {
      kind: 'anthem_pt';
      scope: string;
      power: number;
      toughness: number;
      skipIfLayerDebuff: boolean;
      scaleByAttachedEquipment?: boolean;
    }
  | { kind: 'anthem_param'; scope: string; power: number; toughness: number }
  | { kind: 'debuff'; scope: string; power: number; toughness: number }
  | { kind: 'scale_pt'; scope: string; metric: string; multP: number; multT: number }
  | { kind: 'equip_legendary_pt'; power: number; toughness: number }
  | {
      kind: 'oracle_scale';
      subjKind: 'attached' | 'self' | 'own_creatures' | 'other_own_creatures' | 'own_legendary';
      metric: string;
      multP: number;
      multT: number;
    }
  | { kind: 'oracle_special_anthem'; scope: string; power: number; toughness: number }
  | { kind: 'tenza_legendary_bonus' }
  | { kind: 'mind_carver_opp_gy8_bonus' };

type PreparsedKwRule =
  | { kind: 'equipped_unblockable' }
  | { kind: 'teysa_tokens' }
  | { kind: 'life_30_buff' }
  | { kind: 'scoped_kw'; scope: string; allowNonCreature: boolean; requireCreatureCheck: boolean; keywords: string[] }
  | { kind: 'tribal_kw'; tribe: string; scope: string; allowNonCreature: boolean; requireCreatureCheck: boolean; keywords: string[] }
  | { kind: 'oracle_noncrea'; scope: string; requiresLand: boolean; keywords: string[] }
  | { kind: 'oracle_counter_kw'; keywords: string[] }
  | { kind: 'oracle_scoped_kw'; scope: string; keywords: string[] }
  | { kind: 'oracle_tribal_kw'; tribe: string; scope: 'own' | 'other_own'; requiresCreature: boolean; keywords: string[] };

type PreparsedCostRule =
  | { kind: 'v4_helm' }
  | {
      kind: 'v4_cost';
      filter: string;
      reqLevel: number;
      amountSpec: string;
      excludeSelf?: boolean;
      firstPerTurn?: boolean;
      requiresOwnCommander?: boolean;
      skipIfExtOnBf?: boolean;
    }
  | { kind: 'oracle_global'; amount: number; isHelm: boolean }
  | {
      kind: 'oracle_scaled';
      filterKey: string;
      step: number;
      scaleKind: 'plus_counter' | 'experience' | 'own_creatures_with_plus_counters' | 'metric';
      metric?: string;
      excludeSelf?: boolean;
    }
  | { kind: 'oracle_power'; filterKey: string }
  | {
      kind: 'oracle_std';
      filterKey: string;
      expectedZone: 'exile' | 'graveyard' | 'library' | null;
      amount: number;
      skipIfExtOnBf: boolean;
      excludeSelf?: boolean;
      firstPerTurn?: boolean;
      requiresOwnCommander?: boolean;
    };

interface DynamicStaticSourceMeta {
  ptRules: readonly PreparsedPtRule[];
  kwRules: readonly PreparsedKwRule[];
  costRules: readonly PreparsedCostRule[];
  isExtHandledCostName: boolean;
  isEminenceCard: boolean;
}

interface CachedDynamicStaticFaces {
  name: string;
  typeLine: string;
  oracleText: string | undefined;
  layout: string | undefined;
  keywords: readonly string[];
  cardFaces: CardData['cardFaces'];
  defaultFace: DynamicStaticSourceMeta | null;
  extraFaces?: Map<number, DynamicStaticSourceMeta>;
}

const EMPTY_PT_RULES: readonly PreparsedPtRule[] = [];
const EMPTY_KW_RULES: readonly PreparsedKwRule[] = [];
const EMPTY_COST_RULES: readonly PreparsedCostRule[] = [];
const dynamicStaticMetaCache = new WeakMap<CardData, CachedDynamicStaticFaces>();

function isNonCreatureAllowedStaticScope(scope: string): boolean {
  const sc = scope.toLowerCase();
  return (
    sc === 'own_artifacts' ||
    sc === 'other_own_artifacts' ||
    sc === 'all_artifacts' ||
    sc === 'own_enchantments' ||
    sc === 'own_permanents' ||
    sc === 'other_own_permanents' ||
    sc === 'all_permanents' ||
    sc === 'equipped' ||
    sc === 'enchanted' ||
    sc === 'equipped_or_enchanted'
  );
}

function buildDynamicStaticSourceMeta(src: CardInstance): DynamicStaticSourceMeta {
  const card = src.card;
  const activeFace =
    src.activeFaceIndex !== undefined ? card.cardFaces?.[src.activeFaceIndex] : undefined;
  const topCompiled = compileCard(card);
  const topStaticEffects = topCompiled.effects.filter(
    (eff) => eff.timing === 'static' && effectBelongsToActiveFace(src, eff, topCompiled.effects)
  );
  const activeStaticEffects =
    activeFace && activeFace.oracleText && topStaticEffects.length === 0
      ? compileCard({
          ...card,
          name: activeFace.name,
          typeLine: activeFace.typeLine,
          oracleText: activeFace.oracleText,
          manaCost: activeFace.manaCost ?? card.manaCost,
          power: activeFace.power,
          toughness: activeFace.toughness,
          colors: activeFace.colors ?? card.colors,
        }).effects.filter((eff) => eff.timing === 'static')
      : topStaticEffects;
  const srcOracle = getEffectiveFaceData(src).oracleText;
  const srcNameLower = (activeFace?.name ?? card.name).trim().toLowerCase();
  const srcNameShort = (activeFace?.name ?? card.name).toLowerCase().split(',')[0];
  const srcNameLowerExact = (activeFace?.name ?? card.name).toLowerCase();
  const extHandledFlatClauses = parseExtHandledFlatCostClauses(srcOracle);
  const isExtHandledFlatClause = (filterKey: string, amt: number): boolean => {
    const normFk = filterKey.length === 1 ? filterKey.toUpperCase() : filterKey.toLowerCase();
    return extHandledFlatClauses.some((cl) => cl.filter === normFk && cl.amount === amt);
  };

  let ptRules: PreparsedPtRule[] | null = null;
  let kwRules: PreparsedKwRule[] | null = null;
  let costRules: PreparsedCostRule[] | null = null;

  let handledByStructuredStatic = false;
  let hasStandardStaticAnthem = false;
  let matchedStructuredCost = false;

  if (srcNameLower === 'beastmaster ascension') {
    (ptRules ??= []).push({ kind: 'beastmaster_ascension' });
    handledByStructuredStatic = true;
  } else if (srcNameLower === 'chitterspitter') {
    (ptRules ??= []).push({ kind: 'chitterspitter' });
    handledByStructuredStatic = true;
  } else if (srcNameLower === 'tendershoot dryad') {
    (ptRules ??= []).push({ kind: 'tendershoot_dryad' });
    handledByStructuredStatic = true;
  }

  for (let ei = 0; ei < activeStaticEffects.length; ei++) {
    const eff = activeStaticEffects[ei];
    for (let ai = 0; ai < eff.actions.length; ai++) {
      const act = eff.actions[ai];
      if (act.type === 'static_anthem') {
        hasStandardStaticAnthem = true;
        continue;
      }
      if (act.type !== 'scripted_handler') continue;
      const sid = act.scriptId;

      // --- P/T rules ---
      if (sid === 'static_engine:blackblade_lands') {
        (ptRules ??= []).push({ kind: 'blackblade_lands' });
        handledByStructuredStatic = true;
      } else if (sid === 'static_engine:artifact_power_bonus') {
        (ptRules ??= []).push({ kind: 'artifact_power_bonus' });
        handledByStructuredStatic = true;
      } else if (sid === 'static_engine:faeburrow_pt') {
        (ptRules ??= []).push({ kind: 'faeburrow_pt' });
        handledByStructuredStatic = true;
      } else if (sid === 'static_engine:life_30_buff') {
        (ptRules ??= []).push({ kind: 'life_30_buff' });
        (kwRules ??= []).push({ kind: 'life_30_buff' });
        handledByStructuredStatic = true;
      } else if (sid === 'static_engine:creature_count_power') {
        (ptRules ??= []).push({ kind: 'creature_count_power' });
        handledByStructuredStatic = true;
      } else if (sid === 'static_engine:hand_size_pt') {
        (ptRules ??= []).push({ kind: 'hand_size_pt' });
        handledByStructuredStatic = true;
      } else if (sid === 'static_engine:equipped_unblockable') {
        (kwRules ??= []).push({ kind: 'equipped_unblockable' });
      } else if (sid === 'static_engine:teysa_tokens') {
        (kwRules ??= []).push({ kind: 'teysa_tokens' });
      } else if (sid.startsWith('v4:static:tribal_pt:')) {
        const parts = sid.split(':');
        const tribe = parts[3] ?? '';
        const scope = parts[4] ?? 'own';
        const pt = parseSignedPT(parts[5] ?? '+0/+0');
        (ptRules ??= []).push({ kind: 'tribal_pt', tribe, scope, power: pt.power, toughness: pt.toughness });
        const kwStr = parts[6];
        if (kwStr) {
          const kws = parseKeywordList(kwStr);
          if (kws.length > 0) {
            (kwRules ??= []).push({
              kind: 'tribal_kw',
              tribe,
              scope,
              allowNonCreature: false,
              requireCreatureCheck: true,
              keywords: kws,
            });
          }
        }
        handledByStructuredStatic = true;
      } else if (sid.startsWith('static_tribal_anthem:')) {
        const parts = sid.split(':');
        const tribe = parts[1] ?? '';
        const scope = parts[2] ?? 'own';
        const pt = parseSignedPT(parts[3] ?? '+0/+0');
        (ptRules ??= []).push({ kind: 'tribal_pt', tribe, scope, power: pt.power, toughness: pt.toughness });
        const kwStr = parts[4];
        if (kwStr) {
          const kws = parseKeywordList(kwStr);
          if (kws.length > 0) {
            (kwRules ??= []).push({
              kind: 'tribal_kw',
              tribe,
              scope,
              allowNonCreature: false,
              requireCreatureCheck: true,
              keywords: kws,
            });
          }
        }
        handledByStructuredStatic = true;
      } else if (sid.startsWith('v4:static:anthem_pt:')) {
        const parts = sid.split(':');
        const scope = parts[3] ?? 'own_creatures';
        const pt = parseSignedPT(parts[4] ?? '+0/+0');
        const skipIfLayerDebuff =
          (scope === 'opp_creatures' || scope === 'opponent_creatures' || scope === 'all_creatures') &&
          !srcNameLowerExact.includes('v4') &&
          /(all creatures|creatures your opponents control)\s+get\s+([+-]\d+)\/([+-]\d+)/i.test(
            card.oracleText ?? ''
          );
        const scaleByAttachedEquipment =
          scope === 'equipped' &&
          !isEquipment(card) &&
          !isAura(card) &&
          /for\s+each\s+equipment\s+attached\s+to\s+it/i.test(eff.description ?? srcOracle);
        (ptRules ??= []).push({
          kind: 'anthem_pt',
          scope,
          power: pt.power,
          toughness: pt.toughness,
          skipIfLayerDebuff,
          scaleByAttachedEquipment,
        });
        const kwStr = parts[5];
        if (kwStr) {
          const kws = parseKeywordList(kwStr);
          if (kws.length > 0) {
            (kwRules ??= []).push({
              kind: 'scoped_kw',
              scope,
              allowNonCreature: isNonCreatureAllowedStaticScope(scope),
              requireCreatureCheck: true,
              keywords: kws,
            });
          }
        }
        handledByStructuredStatic = true;
      } else if (sid.startsWith('v4:static:anthem_kw:')) {
        const [, , , scope = 'own_creatures', kwStr = ''] = sid.split(':');
        const kws = parseKeywordList(kwStr);
        if (kws.length > 0) {
          (kwRules ??= []).push({
            kind: 'scoped_kw',
            scope,
            allowNonCreature: isNonCreatureAllowedStaticScope(scope),
            requireCreatureCheck: true,
            keywords: kws,
          });
        }
      } else if (sid.startsWith('static_anthem_param:')) {
        const parts = sid.split(':');
        const scope = parts[1] ?? 'own_creatures';
        const pt = parseSignedPT(parts[2] ?? '+0/+0');
        (ptRules ??= []).push({ kind: 'anthem_param', scope, power: pt.power, toughness: pt.toughness });
        const kwStr = parts[3];
        if (kwStr) {
          const kws = parseKeywordList(kwStr);
          if (kws.length > 0) {
            (kwRules ??= []).push({
              kind: 'scoped_kw',
              scope,
              allowNonCreature: isNonCreatureAllowedStaticScope(scope),
              requireCreatureCheck: true,
              keywords: kws,
            });
          }
        }
        handledByStructuredStatic = true;
      } else if (sid.startsWith('static_debuff:')) {
        const [, scope = 'opponent_creatures', ptStr = '-1/-1'] = sid.split(':');
        const pt = parseSignedPT(ptStr);
        (ptRules ??= []).push({ kind: 'debuff', scope, power: pt.power, toughness: pt.toughness });
        handledByStructuredStatic = true;
      } else if (sid.startsWith('v4:static:scale_pt:')) {
        const parts = sid.split(':');
        const scope = parts[3] ?? 'self';
        const metric = parts[4] ?? 'own_artifacts';
        const multPt = parts[5] ?? '+1/+1';
        const mult = parseSignedPT(multPt);
        (ptRules ??= []).push({
          kind: 'scale_pt',
          scope,
          metric,
          multP: mult.power,
          multT: mult.toughness,
        });
        const kwStr = parts[6];
        if (kwStr) {
          const kws = parseKeywordList(kwStr);
          if (kws.length > 0) {
            (kwRules ??= []).push({
              kind: 'scoped_kw',
              scope,
              allowNonCreature: isNonCreatureAllowedStaticScope(scope),
              requireCreatureCheck: true,
              keywords: kws,
            });
          }
        }
        handledByStructuredStatic = true;
      } else if (sid.startsWith('v4:static:equip_legendary_pt:')) {
        const [, , , ptStr = '+0/+0'] = sid.split(':');
        const pt = parseSignedPT(ptStr);
        (ptRules ??= []).push({ kind: 'equip_legendary_pt', power: pt.power, toughness: pt.toughness });
        handledByStructuredStatic = true;
      } else if (
        sid.startsWith('v4:static:cost_reduce:') ||
        sid.startsWith('v4:static:cost_reduce_first:')
      ) {
        const isFirstKind = sid.startsWith('v4:static:cost_reduce_first:');
        const [, , , filter = 'any', rawAmountSpec = '1'] = sid.split(':');
        matchedStructuredCost = true;
        if (filter === 'self') continue;
        const effDescLower = (eff.description ?? '').toLowerCase();
        if (
          /\b(?:this spell costs|affinity for)\b/.test(effDescLower) &&
          !/\bspells? you cast\b/.test(effDescLower)
        ) {
          continue;
        }
        if (srcNameLower === 'helm of awakening') {
          (costRules ??= []).push({ kind: 'v4_helm' });
          continue;
        }
        const lvlGate = filter.match(/^(.*)_if_level([23])$/);
        const reqLevel = lvlGate ? parseInt(lvlGate[2], 10) : 0;
        const rawFilter = lvlGate ? lvlGate[1] || 'any' : filter;
        const isFirstPrefix = rawFilter.startsWith('first_');
        const noFirstFilter = isFirstPrefix ? rawFilter.slice('first_'.length) : rawFilter;
        const excludeSelf =
          noFirstFilter.startsWith('other_') ||
          /\bother\s+(?:[a-z]+\s+)?spells?\s+you\s+cast\b/i.test(effDescLower) ||
          /\bother\s+(?:[a-z]+\s+)?spells?\s+you\s+cast\b/i.test(srcOracle);
        const effectiveFilter = noFirstFilter.replace(/^other_/, '') || 'any';
        const firstPerTurn =
          isFirstKind ||
          isFirstPrefix ||
          /\bthe\s+first\b[^.\n]*\bspell\b[^.\n]*\byou\s+cast\s+each\s+turn\b/i.test(effDescLower);
        const requiresOwnCommander =
          Boolean(card.isBackground) ||
          /\bbackground\b/i.test(card.typeLine) ||
          /\bcommander\s+creatures?\s+you\s+own\b/i.test(srcOracle);
        // Upgrade underspecified commander-table specs from their own exact Oracle descriptions
        let amountSpec = rawAmountSpec;
        if (
          amountSpec === 'own_tokens' &&
          /\bcreature\s+tokens?\s+you\s+control\b/i.test(effDescLower || srcOracle)
        ) {
          amountSpec = 'own_creature_tokens';
        } else if (
          amountSpec === '1' &&
          /for\s+each\s+creature\s+you\s+control\s+with\s+a\s+\+1\/\+1\s+counter/i.test(
            effDescLower || srcOracle
          )
        ) {
          amountSpec = 'own_creatures_with_plus_counters';
        }
        const fixedAmt = /^\d+$/.test(amountSpec) ? parseInt(amountSpec, 10) : null;
        const skipIfExtOnBf = Boolean(
          !firstPerTurn &&
            !excludeSelf &&
            !requiresOwnCommander &&
            reqLevel === 0 &&
            fixedAmt !== null &&
            isExtHandledFlatClause(effectiveFilter, fixedAmt)
        );
        (costRules ??= []).push({
          kind: 'v4_cost',
          filter: effectiveFilter,
          reqLevel,
          amountSpec,
          excludeSelf,
          firstPerTurn,
          requiresOwnCommander,
          skipIfExtOnBf,
        });
      }
    }
  }

  // Oracle text fallbacks for P/T (only when !handledByStructuredStatic && !hasStandardStaticAnthem)
  if (!handledByStructuredStatic && !hasStandardStaticAnthem && srcOracle) {
    const cleanPtOracle = srcOracle.replace(/\([^)]*\)/g, '');
    const oracleLower = cleanPtOracle.toLowerCase();
    if (oracleLower.includes('get')) {
      if (oracleLower.includes('for each')) {
        const scaleRegex =
          /(equipped creature|equipped permanent|enchanted creature|enchanted permanent|this creature|creatures you control|other creatures you control|legendary creatures you control|[A-Z][a-z]+(?:,\s+[^,\n]+)?)\s+gets?\s+([+-]\d+)\/([+-]\d+)\s+for\s+each\s+([^.\n]+)/gi;
        let sm: RegExpExecArray | null;
        while ((sm = scaleRegex.exec(cleanPtOracle)) !== null) {
          const subj = sm[1].trim().toLowerCase();
          const rawMetricPhrase = sm[4].replace(/\s+and\s+(?:has|have)\s+.+$/i, '').trim();
          const metric = phraseToMetric(rawMetricPhrase);
          if (!metric) continue;
          let subjKind: 'attached' | 'self' | 'own_creatures' | 'other_own_creatures' | 'own_legendary' | null =
            null;
          if (
            subj === 'equipped creature' ||
            subj === 'equipped permanent' ||
            subj === 'enchanted creature' ||
            subj === 'enchanted permanent'
          ) {
            subjKind = 'attached';
          } else if (subj === 'this creature' || subj === srcNameLowerExact || subj === srcNameShort) {
            subjKind = 'self';
          } else if (subj === 'creatures you control') {
            subjKind = 'own_creatures';
          } else if (subj === 'other creatures you control') {
            subjKind = 'other_own_creatures';
          } else if (subj === 'legendary creatures you control') {
            subjKind = 'own_legendary';
          }
          if (subjKind) {
            (ptRules ??= []).push({
              kind: 'oracle_scale',
              subjKind,
              metric,
              multP: parseInt(sm[2], 10),
              multT: parseInt(sm[3], 10),
            });
          }
        }
      }

      // Flat static Equipment/Aura P/T buffs with compound/quoted/subtype/extra clauses
      // (e.g. Black Mage's Rod, Nim Deathmantle, Assault Suit, Assassin Gauntlet, Tenza, Summoning Materia,
      //  Biorganic Carapace, T-45 Power Armor, Sigiled Sword of Valeron, Vibranium Strike Gauntlets,
      //  Thief's Knife, Citizen's Crowbar, Warrior's Sword, Web-Shooters, Spider-Suit, Ceremonial Knife,
      //  Candlestick, Quintessential Katana, Giant's Amulet, Aegis of the Legion, Pirate Hat, Magebane Armor,
      //  Hunter's Axe, Mortarpod, Silverskin Armor, Voltaic Whip, Mind Carver, The Sword of Kahless)
      const ptLines = cleanPtOracle.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      for (const pLine of ptLines) {
        if (/^(?:when|whenever|at\s+the\s+beginning\b|[a-z][a-z\s'-]{1,24}\s+[—–]\s*(?:when|whenever|at\s+the\s+beginning\b))/i.test(pLine)) {
          continue;
        }
        if (/^[^"]*:\s/.test(pLine)) continue; // Skip activated abilities (like Umezawa's Jitte's modes)
        const unquotedLine = pLine.replace(/"[^"]*"/g, '');
        if (/\buntil\s+end\s+of\s+turn\b/i.test(unquotedLine)) continue;
        const rawFirstSentence = (unquotedLine.split('.')[0] ?? unquotedLine).trim();
        // Strip leading ability word (e.g. "Double Overdrive — Equipped creature gets +2/+0 and has double strike")
        const firstSentence = rawFirstSentence
          .replace(/^[a-z][a-z0-9'\s-]{1,28}\s+[—–]\s+/i, '')
          .trim();
        // Reject conditional flat buffs ("as long as", "if", "unless", "during your turn") in the first clause
        // while still supporting unconditional base lines like Tenza / Mind Carver that add conditional follow-up sentences!
        if (/\b(?:as\s+long\s+as|if|unless|during\s+your\s+turn)\b/i.test(firstSentence)) continue;
        const eqFlatMatch = firstSentence.match(/^(equipped|enchanted)\s+creature\s+gets\s+([+-]\d+)\/([+-]\d+)(?:\b|$)/i);
        if (eqFlatMatch && !/gets\s+[+-]\d+\/[+-]\d+\s+for\s+each\b/i.test(firstSentence)) {
          const scope = eqFlatMatch[1].toLowerCase();
          (ptRules ??= []).push({
            kind: 'anthem_pt',
            scope,
            power: parseInt(eqFlatMatch[2], 10),
            toughness: parseInt(eqFlatMatch[3], 10),
            skipIfLayerDebuff: false,
            scaleByAttachedEquipment: false,
          });
          if (/as\s+long\s+as\s+it's\s+legendary,\s*it\s+gets\s+an\s+additional\s+\+2\/\+2/i.test(pLine)) {
            (ptRules ??= []).push({ kind: 'tenza_legendary_bonus' });
          }
          if (/it\s+gets\s+\+3\/\+1\s+instead\s+as\s+long\s+as\s+an\s+opponent\s+has\s+eight\s+or\s+more\s+cards\s+in\s+their\s+graveyard/i.test(pLine)) {
            (ptRules ??= []).push({ kind: 'mind_carver_opp_gy8_bonus' });
          }
          // Extract pure static keywords granted ONLY in the unconditional first sentence before any quoted text
          const beforeQuote = firstSentence.split('"')[0] ?? '';
          const kwPartMatch = beforeQuote.match(/\bhas\s+([a-z,\s-]+?)(?:\s+and\s+is\b|,\s+can't\b|,\s+and\b|\s+and\s*$|$)/i);
          if (kwPartMatch) {
            const kws = extractKnownKeywords(kwPartMatch[1]);
            if (kws.length > 0) {
              (kwRules ??= []).push({
                kind: 'scoped_kw',
                scope,
                allowNonCreature: false,
                requireCreatureCheck: true,
                keywords: kws,
              });
            }
          }
        }
      }

      const specialAnthemRegex =
        /(creature tokens you control|tokens you control|attacking creatures you control|legendary creatures you control|artifact creatures you control|commander creatures you own)\s+get\s+([+-]\d+)\/([+-]\d+)/gi;
      let sam: RegExpExecArray | null;
      while ((sam = specialAnthemRegex.exec(srcOracle)) !== null) {
        const scopeRaw = sam[1].toLowerCase();
        const scope = scopeRaw.includes('token')
          ? 'own_tokens'
          : scopeRaw.includes('attacking')
            ? 'own_attacking'
            : scopeRaw.includes('legendary')
              ? 'own_legendary'
              : scopeRaw.includes('artifact')
                ? 'own_artifact_creatures'
                : 'own_commanders';
        (ptRules ??= []).push({
          kind: 'oracle_special_anthem',
          scope,
          power: parseInt(sam[2], 10),
          toughness: parseInt(sam[3], 10),
        });
      }
    }
  }

  // Oracle text fallbacks for Keywords (runs regardless of compiled static handlers, matching original!)
  if (srcOracle) {
    const oracleLower = srcOracle.toLowerCase();
    if (oracleLower.includes('have ')) {
      const nonCreaKwMatch = srcOracle.match(
        /(?:^|\n)(other\s+)?(artifacts|enchantments|permanents|lands)\s+you\s+control\s+have\s+([a-z\s,]+?)(?:\.|$)/im
      );
      if (nonCreaKwMatch) {
        const isOther = Boolean(nonCreaKwMatch[1]);
        const kind = nonCreaKwMatch[2].toLowerCase();
        const scope =
          kind === 'artifacts'
            ? isOther
              ? 'other_own_artifacts'
              : 'own_artifacts'
            : kind === 'enchantments'
              ? 'own_enchantments'
              : kind === 'lands'
                ? 'own_permanents'
                : isOther
                  ? 'other_own_permanents'
                  : 'own_permanents';
        const kws = extractKnownKeywords(nonCreaKwMatch[3]);
        if (kws.length > 0) {
          (kwRules ??= []).push({
            kind: 'oracle_noncrea',
            scope,
            requiresLand: kind === 'lands',
            keywords: kws,
          });
        }
      }

      const counterKwMatch = srcOracle.match(
        /creatures\s+you\s+control\s+with\s+(?:a\s+)?\+1\/\+1\s+counters?\s+on\s+them\s+have\s+([a-z\s,]+?)(?:\.|$)/i
      );
      if (counterKwMatch) {
        const kws = extractKnownKeywords(counterKwMatch[1]);
        if (kws.length > 0) {
          (kwRules ??= []).push({ kind: 'oracle_counter_kw', keywords: kws });
        }
      }

      const scopedKwMatch = srcOracle.match(
        /(creature\s+tokens\s+you\s+control|tokens\s+you\s+control|attacking\s+creatures\s+you\s+control|legendary\s+creatures\s+you\s+control|commander\s+creatures\s+you\s+own|artifact\s+creatures\s+you\s+control|modified\s+creatures\s+you\s+control)\s+have\s+([a-z\s,]+?)(?:\.|$)/i
      );
      if (scopedKwMatch) {
        const sRaw = scopedKwMatch[1].toLowerCase();
        const scope = sRaw.includes('token')
          ? 'own_tokens'
          : sRaw.includes('attacking')
            ? 'own_attacking'
            : sRaw.includes('legendary')
              ? 'own_legendary'
              : sRaw.includes('commander')
                ? 'own_commanders'
                : sRaw.includes('artifact')
                  ? 'own_artifact_creatures'
                  : 'own_modified';
        const kws = extractKnownKeywords(scopedKwMatch[2]);
        if (kws.length > 0) {
          (kwRules ??= []).push({ kind: 'oracle_scoped_kw', scope, keywords: kws });
        }
      }

      const tribalKwMatch = srcOracle.match(
        /(?:^|\n)(Other\s+)?([A-Z][a-z]+)(\s+creatures)?\s+you\s+control\s+have\s+([a-z\s,]+?)(?:\.|$)/m
      );
      if (
        tribalKwMatch &&
        tribalKwMatch[2].toLowerCase() !== 'creatures' &&
        tribalKwMatch[2].toLowerCase() !== 'permanents' &&
        tribalKwMatch[2].toLowerCase() !== 'artifacts' &&
        tribalKwMatch[2].toLowerCase() !== 'enchantments'
      ) {
        const kws = extractKnownKeywords(tribalKwMatch[4]);
        if (kws.length > 0) {
          (kwRules ??= []).push({
            kind: 'oracle_tribal_kw',
            tribe: tribalKwMatch[2],
            scope: tribalKwMatch[1] ? 'other_own' : 'own',
            requiresCreature: Boolean(tribalKwMatch[3]),
            keywords: kws,
          });
        }
      }
    }
  }

  // Oracle text fallbacks for Cost Reduction (only when !matchedStructuredCost && srcOracle)
  if (!matchedStructuredCost && srcOracle && srcOracle.toLowerCase().includes('less to cast')) {
    const cleanSrcOracle = srcOracle.replace(/\([^)]*\)/g, '');
    const requiresOwnCommander =
      Boolean(card.isBackground) ||
      /\bbackground\b/i.test(card.typeLine) ||
      /\bcommander\s+creatures?\s+you\s+own\b/i.test(cleanSrcOracle);
    const globalMatch = cleanSrcOracle.match(/^(?:all\s+)?spells\s+cost\s+\{(\d+)\}\s+less\s+to\s+cast/im);
    if (globalMatch) {
      (costRules ??= []).push({
        kind: 'oracle_global',
        amount: parseInt(globalMatch[1], 10) || 1,
        isHelm: srcNameLowerExact === 'helm of awakening',
      });
    } else {
      // First-spell-each-turn reducers ("The first [creature/Dragon/legendary creature] spell [with flying] you cast each turn costs {N} less to cast.")
      const firstSpellRegex =
        /(?:^|\n|")the\s+first\s+([a-z\s]*?)spell(?:\s+with\s+([a-z\s]+?))?\s+you\s+cast\s+each\s+turn\s+costs?\s+\{(\d+)\}\s+less\s+to\s+cast/gim;
      let fm: RegExpExecArray | null;
      let matchedFirst = false;
      while ((fm = firstSpellRegex.exec(cleanSrcOracle)) !== null) {
        const baseRaw = fm[1].trim().toLowerCase();
        const withKw = fm[2]?.trim().toLowerCase();
        const combined = withKw ? `${baseRaw} with ${withKw}`.trim() : baseRaw;
        const filterKey = combined ? mapOracleSpellFilterToKey(combined) : 'any';
        if (!filterKey) continue;
        matchedFirst = true;
        (costRules ??= []).push({
          kind: 'oracle_std',
          filterKey,
          expectedZone: null,
          amount: parseInt(fm[3], 10) || 1,
          skipIfExtOnBf: false,
          firstPerTurn: true,
          requiresOwnCommander,
        });
      }

      const scaledReducer = cleanSrcOracle.match(
        /(?:^|\n)(?:eminence\s*—\s*)?(?:if\s+[^,]+,\s*)?(other\s+)?([a-z\s]+?)\s*spells\s+you\s+cast\s+cost\s+\{(\d+|x)\}\s+less\s+to\s+cast\s+for\s+each\s+([^.\n]+)/i
      );
      if (scaledReducer) {
        const excludeSelf = Boolean(scaledReducer[1]);
        const filterRaw = scaledReducer[2].trim().toLowerCase();
        const step = scaledReducer[3].toLowerCase() === 'x' ? 1 : parseInt(scaledReducer[3], 10) || 1;
        const scaleDesc = scaledReducer[4].trim().toLowerCase();
        const filterKey = mapOracleSpellFilterToKey(filterRaw);
        if (filterKey) {
          if (/\+1\/\+1\s+counter\s+on\s+/i.test(scaleDesc) && !/creature\s+you\s+control\s+with/i.test(scaleDesc)) {
            (costRules ??= []).push({
              kind: 'oracle_scaled',
              filterKey,
              step,
              scaleKind: 'plus_counter',
              excludeSelf,
            });
          } else if (/experience\s+counter/i.test(scaleDesc)) {
            (costRules ??= []).push({
              kind: 'oracle_scaled',
              filterKey,
              step,
              scaleKind: 'experience',
              excludeSelf,
            });
          } else if (/creature\s+you\s+control\s+with\s+a\s+\+1\/\+1\s+counter/i.test(scaleDesc)) {
            (costRules ??= []).push({
              kind: 'oracle_scaled',
              filterKey,
              step,
              scaleKind: 'own_creatures_with_plus_counters',
              excludeSelf,
            });
          } else {
            const metric = phraseToMetric(scaleDesc);
            if (metric) {
              (costRules ??= []).push({
                kind: 'oracle_scaled',
                filterKey,
                step,
                scaleKind: 'metric',
                metric,
                excludeSelf,
              });
            }
          }
        }
      } else if (!matchedFirst) {
        const powerReducer = cleanSrcOracle.match(
          /([a-z\s]+?)\s*spells\s+you\s+cast\s+cost\s+\{x\}\s+less\s+to\s+cast,\s*where\s+x\s+is\s+[^.\n]*power/i
        );
        if (powerReducer) {
          const filterKey = mapOracleSpellFilterToKey(powerReducer[1].trim().toLowerCase());
          if (filterKey) {
            (costRules ??= []).push({ kind: 'oracle_power', filterKey });
          }
        } else {
          const flatLines = cleanSrcOracle
            .split(/\r?\n/)
            .filter(
              (line) =>
                !line.includes(':') &&
                !/^(?:[+−–-]?(?:\d+|x)\s*:|when\b|whenever\b|at\s+the\s+beginning\b|until\b)/i.test(line.trim()) &&
                !/\bfor\s+each\b|\bthe\s+first\b/i.test(line)
            )
            .join('\n');
          const stdRegex =
            /(?:^|\n)(?:(?:[a-z0-9'\s,-]{2,36}\s*[—–]\s*)?(?:as\s+long\s+as\s+[^,]+,\s*)?)?(other\s+)?([a-z\s]*?)spells\s+you\s+cast(?:\s+from\s+(exile|your\s+graveyard|the\s+top\s+of\s+your\s+library))?\s+cost\s+\{(\d+)\}\s+less\s+to\s+cast/gim;
          let rm: RegExpExecArray | null;
          while ((rm = stdRegex.exec(flatLines)) !== null) {
            const excludeSelf = Boolean(rm[1]);
            const filterRaw = rm[2].trim().toLowerCase();
            const fromZone = rm[3]?.trim().toLowerCase();
            const amount = parseInt(rm[4], 10) || 1;
            const expectedZone = fromZone
              ? fromZone === 'exile'
                ? 'exile'
                : fromZone.includes('graveyard')
                  ? 'graveyard'
                  : 'library'
              : null;
            const filterKey = filterRaw ? mapOracleSpellFilterToKey(filterRaw) : 'any';
            if (!filterKey) continue;
            (costRules ??= []).push({
              kind: 'oracle_std',
              filterKey,
              expectedZone,
              amount,
              skipIfExtOnBf: !expectedZone && !excludeSelf && isExtHandledFlatClause(filterKey, amount),
              excludeSelf,
            });
          }
        }
      }
    }
  }

  return {
    ptRules: ptRules ?? EMPTY_PT_RULES,
    kwRules: kwRules ?? EMPTY_KW_RULES,
    costRules: costRules ?? EMPTY_COST_RULES,
    isExtHandledCostName: EXT_HANDLED_COST_NAMES.has(srcNameLower),
    isEminenceCard: Boolean(card.oracleText && /\beminence\b/i.test(card.oracleText)),
  };
}

const dynamicStaticMetaByText = new Map<string, DynamicStaticSourceMeta>();

function getDynamicStaticSourceMeta(src: CardInstance): DynamicStaticSourceMeta {
  const card = src.card;
  const faceIdx = src.activeFaceIndex;
  let cached = dynamicStaticMetaCache.get(card);
  if (
    !cached ||
    cached.name !== card.name ||
    cached.typeLine !== card.typeLine ||
    cached.oracleText !== card.oracleText ||
    cached.layout !== card.layout ||
    cached.keywords !== card.keywords ||
    cached.cardFaces !== card.cardFaces
  ) {
    cached = {
      name: card.name,
      typeLine: card.typeLine,
      oracleText: card.oracleText,
      layout: card.layout,
      keywords: card.keywords,
      cardFaces: card.cardFaces,
      defaultFace: null,
    };
    dynamicStaticMetaCache.set(card, cached);
  }
  const getOrBuildByText = (): DynamicStaticSourceMeta => {
    const activeFace = faceIdx !== undefined ? card.cardFaces?.[faceIdx] : undefined;
    const faceKey = [
      card.name,
      card.typeLine,
      card.oracleText ?? '',
      card.layout ?? '',
      (card.keywords ?? []).join(','),
      faceIdx !== undefined ? String(faceIdx) : '',
      activeFace?.name ?? '',
      activeFace?.typeLine ?? '',
      activeFace?.oracleText ?? '',
      card.cardFaces?.[0]?.oracleText ?? '',
    ].join('\0');
    let shared = dynamicStaticMetaByText.get(faceKey);
    if (!shared) {
      shared = buildDynamicStaticSourceMeta(src);
      if (dynamicStaticMetaByText.size > 4096) dynamicStaticMetaByText.clear();
      dynamicStaticMetaByText.set(faceKey, shared);
    }
    return shared;
  };
  if (faceIdx === undefined) {
    if (!cached.defaultFace) {
      cached.defaultFace = getOrBuildByText();
    }
    return cached.defaultFace;
  }
  let extra = cached.extraFaces;
  if (!extra) {
    extra = new Map<number, DynamicStaticSourceMeta>();
    cached.extraFaces = extra;
  }
  let faceMeta = extra.get(faceIdx);
  if (!faceMeta) {
    faceMeta = getOrBuildByText();
    extra.set(faceIdx, faceMeta);
  }
  return faceMeta;
}

interface DynamicBatchStaticSourceIndex {
  bfLen: number;
  cardsRef: Record<string, CardInstance>;
  ptSources: CardInstance[];
  kwSources: CardInstance[];
  songOfTheDryadsHostIds: Set<string>;
  maskwoodControllers: Set<string>;
  ragostControllers: Set<string>;
  subtypeOverrideAurasByHost: Map<
    string,
    Array<{ aura: CardInstance; kind: 'lignify' | 'kenrith' | 'song' | 'darksteel' | 'imprisoned'; idx: number }>
  >;
}

const dynamicBatchSourceIndexCache = new WeakMap<object, DynamicBatchStaticSourceIndex>();

function getDynamicBatchStaticSourceIndex(
  state: GameState,
  batchCacheKey?: object | null
): DynamicBatchStaticSourceIndex | null {
  if (!batchCacheKey) return null;
  const bf = state.zones.battlefield;
  const cached = dynamicBatchSourceIndexCache.get(batchCacheKey);
  if (cached && cached.bfLen === bf.length && cached.cardsRef === state.cards) {
    return cached;
  }
  const ptSources: CardInstance[] = [];
  const kwSources: CardInstance[] = [];
  const songOfTheDryadsHostIds = new Set<string>();
  const maskwoodCandidates: CardInstance[] = [];
  const ragostCandidates: CardInstance[] = [];
  const subtypeOverrideAurasByHost = new Map<
    string,
    Array<{ aura: CardInstance; kind: 'lignify' | 'kenrith' | 'song' | 'darksteel' | 'imprisoned'; idx: number }>
  >();
  const cards = state.cards;
  for (let i = 0; i < bf.length; i++) {
    const src = cards[bf[i]];
    if (!src) continue;
    if (!src.faceDown && !isPhasedOutFast(src)) {
      const srcLow = src.card.name.trim().toLowerCase();
      if (!src.isToken) {
        if (srcLow === 'maskwood nexus') maskwoodCandidates.push(src);
        else if (srcLow === 'ragost, deft gastronaut') ragostCandidates.push(src);
      }
      if (src.attachedTo) {
        if (srcLow === 'song of the dryads' || srcLow === 'imprisoned in the moon') {
          songOfTheDryadsHostIds.add(src.attachedTo);
        }
        const ovKind =
          srcLow === 'lignify'
            ? 'lignify'
            : srcLow === "kenrith's transformation"
              ? 'kenrith'
              : srcLow === 'song of the dryads'
                ? 'song'
                : srcLow === 'darksteel mutation'
                  ? 'darksteel'
                  : srcLow === 'imprisoned in the moon'
                    ? 'imprisoned'
                    : null;
        if (ovKind) {
          let list = subtypeOverrideAurasByHost.get(src.attachedTo);
          if (!list) {
            list = [];
            subtypeOverrideAurasByHost.set(src.attachedTo, list);
          }
          list.push({ aura: src, kind: ovKind, idx: i });
        }
      }
    }
    const meta = getDynamicStaticSourceMeta(src);
    if (meta.ptRules.length > 0) ptSources.push(src);
    if (meta.kwRules.length > 0) kwSources.push(src);
  }
  const maskwoodControllers = new Set<string>();
  for (let i = 0; i < maskwoodCandidates.length; i++) {
    const m = maskwoodCandidates[i];
    if (!isDirectStaticSourceStripped(state, m, false, songOfTheDryadsHostIds)) {
      maskwoodControllers.add(m.controllerId);
    }
  }
  const ragostControllers = new Set<string>();
  for (let i = 0; i < ragostCandidates.length; i++) {
    const r = ragostCandidates[i];
    if (!isDirectStaticSourceStripped(state, r, true, songOfTheDryadsHostIds)) {
      ragostControllers.add(r.controllerId);
    }
  }
  const next: DynamicBatchStaticSourceIndex = {
    bfLen: bf.length,
    cardsRef: state.cards,
    ptSources,
    kwSources,
    songOfTheDryadsHostIds,
    maskwoodControllers,
    ragostControllers,
    subtypeOverrideAurasByHost,
  };
  dynamicBatchSourceIndexCache.set(batchCacheKey, next);
  return next;
}

/**
 * Evaluate dynamic static P/T bonuses for `instanceId`:
 * - Tribal lords (`static_tribal_anthem:*`, `v4:static:tribal_pt:*`, Oracle text)
 * - Opponent debuffs & specialized anthems (`static_debuff:*`, `static_anthem_param:*`, `v4:static:anthem_pt:*`)
 * - Scaling P/T buffs (`v4:static:scale_pt:*`, `"gets +N/+M for each ..."`, equipped/enchanted scaling)
 * - star/star CDA scaling (artifacts, enchantments, lands, hand-size, creatures, graveyard, tribes, devotion!)
 * - Planeswalker anthem emblems
 */
const ZERO_PT_BONUS: { power: number; toughness: number } = Object.freeze({ power: 0, toughness: 0 });

export function evaluateDynamicStaticPTBonus(
  state: GameState,
  instanceId: string,
  options?: DynamicStaticPTOptions
): { power: number; toughness: number } {
  const target = state.cards[instanceId];
  if (!target || target.zone !== 'battlefield' || isPhasedOutFast(target)) {
    return ZERO_PT_BONUS;
  }
  const bfIndex = getDynamicBatchStaticSourceIndex(state, options?.batchCacheKey);
  const targetIsCreature = isInstanceEffectiveCreature(state, target, bfIndex?.songOfTheDryadsHostIds);
  if (!targetIsCreature) {
    return ZERO_PT_BONUS;
  }
  const targetFace = getEffectiveFaceData(target);

  let power = 0;
  let toughness = 0;

  // 1. Self `*/*` CDA evaluation (when printed power or toughness contains `*`)
  const hasStarPower = Boolean(targetFace.power?.includes('*'));
  const hasStarTough = Boolean(targetFace.toughness?.includes('*'));
  let selfStarCdaHandled = false;
  if (!target.faceDown && (hasStarPower || hasStarTough)) {
    const oracle = targetFace.oracleText;
    const isLayerHandled =
      Boolean(options?.skipLayerHandledCdas) && isLayerHandledCdaOracle(oracle);
    if (isLayerHandled) {
      selfStarCdaHandled = true;
    } else {
      const cdaMatch = oracle.match(
        /power\s+and\s+toughness\s+are\s+each\s+equal\s+to\s+([^.\n]+)/i
      );
      const singlePowerMatch = !cdaMatch
        ? oracle.match(/power\s+is\s+equal\s+to\s+([^.\n]+)/i)
        : null;
      const singleToughMatch = !cdaMatch
        ? oracle.match(/toughness\s+is\s+equal\s+to\s+([^.\n]+)/i)
        : null;

      if (cdaMatch) {
        const metric = phraseToMetric(cdaMatch[1]);
        if (metric) {
          const val = evaluateDynamicMetric(state, target.controllerId, metric, undefined, true);
          if (hasStarPower) power += val;
          if (hasStarTough) toughness += val;
          selfStarCdaHandled = true;
        }
      } else {
        if (singlePowerMatch && hasStarPower) {
          const metric = phraseToMetric(singlePowerMatch[1]);
          if (metric) {
            power += evaluateDynamicMetric(state, target.controllerId, metric, undefined, true);
            selfStarCdaHandled = true;
          }
        }
        if (singleToughMatch && hasStarTough) {
          const metric = phraseToMetric(singleToughMatch[1]);
          if (metric) {
            toughness += evaluateDynamicMetric(state, target.controllerId, metric, undefined, true);
            selfStarCdaHandled = true;
          }
        }
      }
    }
  }

  // 1b. Non-destructive Clone P/T override (applied in CR 613 Layer 1 in `layers.ts` when `skipLayerHandledCdas` is set,
  // so Layer 7b effects like Humility properly overwrite copied base P/T to 1/1!)
  if (!options?.skipLayerHandledCdas && (target.counters?.['__sakashima_clone_active'] ?? 0) > 0) {
    const copyPowRaw = getInternalTagValue(target, 'sakashima_copy_pow');
    const copyTghRaw = getInternalTagValue(target, 'sakashima_copy_tgh');
    if (copyPowRaw !== null && copyTghRaw !== null) {
      const copiedPow = parseInt(copyPowRaw, 10);
      const copiedTgh = parseInt(copyTghRaw, 10);
      if (!Number.isNaN(copiedPow)) power += copiedPow - parseStatNumber(targetFace.power);
      if (!Number.isNaN(copiedTgh)) toughness += copiedTgh - parseStatNumber(targetFace.toughness);
    }
  }

  // 2. Battlefield sources (read-only batch-indexed when a `batchCacheKey` is active)
  const bf = state.zones.battlefield;
  const cards = state.cards;
  const ptSourceList = bfIndex ? bfIndex.ptSources : null;
  const ptLoopLen = ptSourceList ? ptSourceList.length : bf.length;
  for (let bi = 0; bi < ptLoopLen; bi++) {
    const src = ptSourceList ? ptSourceList[bi] : cards[bf[bi]];
    if (!src || isPhasedOutFast(src) || src.faceDown) continue;
    // Luxior, Giada's Gift Layer 7c counter scaling is already applied inside `layers.ts` so SBA sees animated PWs survive!
    if (options?.skipLayerHandledCdas && src.card.name.trim().toLowerCase() === "luxior, giada's gift") continue;
    const ptRules = getDynamicStaticSourceMeta(src).ptRules;
    if (ptRules.length === 0) continue;

    for (let ri = 0; ri < ptRules.length; ri++) {
      const rule = ptRules[ri];
      switch (rule.kind) {
        case 'beastmaster_ascension':
          if ((src.counters['quest'] ?? 0) >= 7 && target.controllerId === src.controllerId) {
            power += 5;
            toughness += 5;
          }
          break;
        case 'chitterspitter': {
          const acorns = src.counters['acorn'] ?? 0;
          if (
            acorns > 0 &&
            target.controllerId === src.controllerId &&
            hasInstanceSubtype(state, target, 'squirrel', bfIndex)
          ) {
            power += acorns;
            toughness += acorns;
          }
          break;
        }
        case 'tendershoot_dryad':
          if (
            target.controllerId === src.controllerId &&
            hasInstanceSubtype(state, target, 'saproling', bfIndex)
          ) {
            let hasBlessing = Boolean(state.markers?.citysBlessingByPlayer?.[src.controllerId]);
            if (!hasBlessing) {
              let permCount = 0;
              for (let pi = 0; pi < bf.length; pi++) {
                const p = cards[bf[pi]];
                if (p && !isPhasedOutFast(p) && p.controllerId === src.controllerId) {
                  permCount++;
                  if (permCount >= 10) {
                    hasBlessing = true;
                    break;
                  }
                }
              }
            }
            if (hasBlessing) {
              power += 2;
              toughness += 2;
            }
          }
          break;
        case 'blackblade_lands':
          if (src.attachedTo === target.instanceId) {
            const lands = evaluateDynamicMetric(state, src.controllerId, 'own_lands', undefined, true);
            power += lands;
            toughness += lands;
          }
          break;
        case 'artifact_power_bonus':
          if (src.instanceId === target.instanceId) {
            power += evaluateDynamicMetric(state, src.controllerId, 'own_artifacts', undefined, true);
          }
          break;
        case 'faeburrow_pt':
          if (src.instanceId === target.instanceId) {
            const colors = new Set<ManaColor>();
            for (let pi = 0; pi < bf.length; pi++) {
              const p = cards[bf[pi]];
              if (!p || isPhasedOutFast(p) || p.controllerId !== src.controllerId) continue;
              for (const col of p.card.colors) {
                if (col !== 'C') colors.add(col);
              }
            }
            power += colors.size;
            toughness += colors.size;
          }
          break;
        case 'life_30_buff':
          if (src.instanceId === target.instanceId) {
            const ctrl = state.players.find((p) => p.id === src.controllerId);
            if (ctrl && ctrl.life >= 30) {
              power += 5;
              toughness += 5;
            }
          }
          break;
        case 'creature_count_power':
          if (src.instanceId === target.instanceId && !selfStarCdaHandled && !options?.skipLayerHandledCdas) {
            power += evaluateDynamicMetric(state, src.controllerId, 'own_creatures', undefined, true);
          }
          break;
        case 'hand_size_pt':
          if (src.instanceId === target.instanceId && !selfStarCdaHandled && !options?.skipLayerHandledCdas) {
            const handSize = (state.zones.hands[src.controllerId] ?? []).length;
            power += handSize;
            toughness += handSize;
          }
          break;
        case 'tribal_pt':
          if (
            matchesStaticScope(state, src, target, rule.scope) &&
            hasInstanceSubtype(state, target, rule.tribe, bfIndex)
          ) {
            power += rule.power;
            toughness += rule.toughness;
          }
          break;
        case 'anthem_pt':
          if (options?.skipLayerHandledGlobalDebuffs && rule.skipIfLayerDebuff) break;
          if (rule.scaleByAttachedEquipment) {
            if (src.controllerId === target.controllerId) {
              let eqCount = 0;
              for (let ei = 0; ei < bf.length; ei++) {
                const att = cards[bf[ei]];
                if (att && !isPhasedOutFast(att) && att.attachedTo === target.instanceId && isEquipment(att.card)) {
                  eqCount++;
                }
              }
              if (eqCount > 0) {
                power += rule.power * eqCount;
                toughness += rule.toughness * eqCount;
              }
            }
          } else if (matchesStaticScope(state, src, target, rule.scope)) {
            power += rule.power;
            toughness += rule.toughness;
          }
          break;
        case 'anthem_param':
          if (matchesStaticScope(state, src, target, rule.scope)) {
            power += rule.power;
            toughness += rule.toughness;
          }
          break;
        case 'debuff':
          if (options?.skipLayerHandledGlobalDebuffs) break;
          if (matchesStaticScope(state, src, target, rule.scope)) {
            power += rule.power;
            toughness += rule.toughness;
          }
          break;
        case 'scale_pt':
          if (
            rule.scope === 'self' &&
            src.instanceId === target.instanceId &&
            (hasStarPower || hasStarTough) &&
            selfStarCdaHandled
          ) {
            break;
          }
          if (matchesStaticScope(state, src, target, rule.scope)) {
            let count: number;
            if (rule.metric === 'target_counters') {
              count = Object.entries(target.counters)
                .filter(([k]) => !isInternalCounter(k))
                .reduce((s, [, v]) => s + Math.max(0, v), 0);
            } else {
              const metricCtx = {
                id: '',
                kind: 'triggered_ability' as const,
                sourceInstanceId: src.instanceId,
                controllerId: src.controllerId,
                cardName: src.card.name,
                targets: [],
                automationTier: 'scripted' as const,
                createdAtTurn: state.turnNumber,
              };
              count = evaluateDynamicMetric(state, src.controllerId, rule.metric, metricCtx, true);
            }
            power += count * rule.multP;
            toughness += count * rule.multT;
          }
          break;
        case 'oracle_scale': {
          let applies = false;
          if (rule.subjKind === 'attached') applies = src.attachedTo === target.instanceId;
          else if (rule.subjKind === 'self') applies = src.instanceId === target.instanceId;
          else if (rule.subjKind === 'own_creatures') applies = src.controllerId === target.controllerId;
          else if (rule.subjKind === 'other_own_creatures') {
            applies = src.controllerId === target.controllerId && src.instanceId !== target.instanceId;
          } else if (rule.subjKind === 'own_legendary') {
            applies = src.controllerId === target.controllerId && isLegendary(target.card);
          }
          if (applies) {
            let count = 0;
            if (rule.metric === 'target_counters') {
              count = Object.entries(target.counters)
                .filter(([k]) => !isInternalCounter(k))
                .reduce((s, [, v]) => s + Math.max(0, v), 0);
            } else if (rule.metric === 'target_attached_equipment') {
              for (let ei = 0; ei < bf.length; ei++) {
                const att = cards[bf[ei]];
                if (att && !isPhasedOutFast(att) && att.attachedTo === target.instanceId && isEquipment(att.card)) {
                  count++;
                }
              }
            } else if (rule.metric === 'target_color_count') {
              count = target.card.colors.filter((c) => c !== 'C').length;
            } else if (rule.metric === 'target_shared_tribe_creatures') {
              // CR 708.2a: Face-down creatures have no creature types and share a creature type with nothing.
              if (!target.faceDown) {
                const targetIsChangeling = hasPrintedChangeling(target.card);
                const dashIdx = targetFace.typeLine.indexOf('—');
                const targetSubs =
                  dashIdx >= 0
                    ? targetFace.typeLine
                        .slice(dashIdx + 1)
                        .trim()
                        .toLowerCase()
                        .split(/\s+/)
                        .filter(Boolean)
                    : [];
                for (let ci = 0; ci < bf.length; ci++) {
                  const other = cards[bf[ci]];
                  if (
                    !other ||
                    other.faceDown ||
                    isPhasedOutFast(other) ||
                    other.controllerId !== src.controllerId ||
                    other.instanceId === target.instanceId ||
                    !isActiveCreature(other, state.turnNumber)
                  ) {
                    continue;
                  }
                  if (targetIsChangeling) {
                    count++;
                    continue;
                  }
                  if (targetSubs.some((sub) => hasSubtype(other.card, sub, state, src.controllerId))) {
                    count++;
                  }
                }
              }
            } else {
              const metricCtx: StackItem = {
                id: '',
                kind: 'triggered_ability',
                sourceInstanceId: src.instanceId,
                controllerId: src.controllerId,
                cardName: src.card.name,
                targets: [],
                automationTier: 'scripted',
                createdAtTurn: state.turnNumber,
              };
              count = evaluateDynamicMetric(state, src.controllerId, rule.metric, metricCtx, true);
            }
            power += count * rule.multP;
            toughness += count * rule.multT;
          }
          break;
        }
        case 'equip_legendary_pt':
          if (src.attachedTo === target.instanceId && !target.faceDown && isActiveLegendary(target)) {
            power += rule.power;
            toughness += rule.toughness;
          }
          break;
        case 'tenza_legendary_bonus':
          if (src.attachedTo === target.instanceId && !target.faceDown && isActiveLegendary(target)) {
            power += 2;
            toughness += 2;
          }
          break;
        case 'mind_carver_opp_gy8_bonus':
          if (src.attachedTo === target.instanceId) {
            const anyOppGy8 = state.players.some(
              (p) => p.id !== src.controllerId && !p.eliminated && (state.zones.graveyards[p.id]?.length ?? 0) >= 8
            );
            if (anyOppGy8) {
              // Base line already added +1/+0; "+3/+1 instead" adds delta +2/+1!
              power += 2;
              toughness += 1;
            }
          }
          break;
        case 'oracle_special_anthem':
          if (matchesStaticScope(state, src, target, rule.scope)) {
            power += rule.power;
            toughness += rule.toughness;
          }
          break;
      }
    }
  }

  // 4. Player Emblems (e.g. `anthem_+2_+2` / `elspeth_anthem`)
  const emblems = getPlayerEmblems(state, target.controllerId);
  for (let ei = 0; ei < emblems.length; ei++) {
    const emblem = emblems[ei];
    const embPt = emblem.match(/anthem_([+-]?\d+)_([+-]?\d+)/i);
    if (embPt) {
      power += parseInt(embPt[1], 10);
      toughness += parseInt(embPt[2], 10);
    } else if (emblem === 'elspeth_knight_errant' || emblem === 'gideon_ally_of_zendikar') {
      power += 1;
      toughness += 1;
    }
  }

  if (power === 0 && toughness === 0) return ZERO_PT_BONUS;
  return { power, toughness };
}

/**
 * Evaluate dynamic static keywords granted to `instanceId` from:
 * - `v4:static:anthem_kw:*`, `v4:static:anthem_pt:*`, `v4:static:tribal_pt:*`
 * - `static_tribal_anthem:*`, `static_anthem_param:*`
 * - Tribal / token / attacking / legendary / commander / counter-bearing Oracle keyword anthems
 * - CR 122.1b Keyword counters on `instanceId`
 * - Player Emblems granting keywords
 */
export function evaluateDynamicStaticKeywords(
  state: GameState,
  instanceId: string,
  batchCacheKey?: object | null
): string[] {
  const target = state.cards[instanceId];
  if (!target || target.zone !== 'battlefield' || isPhasedOutFast(target)) {
    return [];
  }

  let seen: Map<string, string> | null = null;
  const addKw = (kw: string) => {
    const formatted = formatKeywordDisplay(kw);
    if (!formatted) return;
    const key = formatted.toLowerCase();
    if (!seen) seen = new Map<string, string>();
    if (!seen.has(key)) seen.set(key, formatted);
  };

  // 1. CR 122.1b Keyword counters directly on the permanent
  const targetCounters = target.counters;
  if (targetCounters) {
    for (const counterKey in targetCounters) {
      if (targetCounters[counterKey] > 0 && KEYWORD_COUNTERS.has(counterKey.toLowerCase())) {
        addKw(counterKey);
      }
    }
    // 1b. Non-destructive Clone keywords are now applied in CR 613 Layer 1 (`layers.ts`),
    // so Layer 6 effects like Humility properly strip copied keywords!
  }

  // 1c. Conditional self-indestructible during controller's turn (Zurgo Helmsmasher, Kefka, Dancing Mad)
  if (!target.faceDown) {
    const activeTurnId = state.players[state.activePlayerIndex]?.id;
    if (activeTurnId && activeTurnId === target.controllerId) {
      const targetNameLow = target.card.name.trim().toLowerCase();
      if (
        targetNameLow === 'zurgo helmsmasher' ||
        targetNameLow === 'kefka, dancing mad' ||
        /\bduring\s+your\s+turn,\s+[^.,\n]+\s+has\s+indestructible\b/i.test(target.card.oracleText ?? '')
      ) {
        addKw('Indestructible');
      }
    }
  }

  // 2. Battlefield static sources (read-only batch-indexed when a `batchCacheKey` is active)
  const bf = state.zones.battlefield;
  const cards = state.cards;
  const bfIndex = getDynamicBatchStaticSourceIndex(state, batchCacheKey);
  const kwSourceList = bfIndex ? bfIndex.kwSources : null;
  const kwLoopLen = kwSourceList ? kwSourceList.length : bf.length;
  const targetIsCreature = isInstanceEffectiveCreature(state, target, bfIndex?.songOfTheDryadsHostIds);
  for (let bi = 0; bi < kwLoopLen; bi++) {
    const src = kwSourceList ? kwSourceList[bi] : cards[bf[bi]];
    if (!src || isPhasedOutFast(src) || src.faceDown) continue;
    const kwRules = getDynamicStaticSourceMeta(src).kwRules;
    if (kwRules.length === 0) continue;

    for (let ri = 0; ri < kwRules.length; ri++) {
      const rule = kwRules[ri];
      switch (rule.kind) {
        case 'equipped_unblockable':
          if (targetIsCreature && src.attachedTo === target.instanceId) addKw('Unblockable');
          break;
        case 'teysa_tokens':
          if (targetIsCreature && src.controllerId === target.controllerId && target.isToken) {
            addKw('Vigilance');
            addKw('Lifelink');
          }
          break;
        case 'life_30_buff':
          if (targetIsCreature && src.instanceId === target.instanceId) {
            const ctrl = state.players.find((p) => p.id === src.controllerId);
            if (ctrl && ctrl.life >= 30) addKw('Flying');
          }
          break;
        case 'scoped_kw':
          if (
            (!rule.requireCreatureCheck || targetIsCreature || rule.allowNonCreature) &&
            matchesStaticScope(state, src, target, rule.scope)
          ) {
            for (let ki = 0; ki < rule.keywords.length; ki++) addKw(rule.keywords[ki]);
          }
          break;
        case 'tribal_kw':
          if (
            (!rule.requireCreatureCheck || targetIsCreature || rule.allowNonCreature) &&
            matchesStaticScope(state, src, target, rule.scope) &&
            hasInstanceSubtype(state, target, rule.tribe, bfIndex)
          ) {
            for (let ki = 0; ki < rule.keywords.length; ki++) addKw(rule.keywords[ki]);
          }
          break;
        case 'oracle_noncrea':
          if (
            (!rule.requiresLand || isLand(target.card)) &&
            matchesStaticScope(state, src, target, rule.scope)
          ) {
            for (let ki = 0; ki < rule.keywords.length; ki++) addKw(rule.keywords[ki]);
          }
          break;
        case 'oracle_counter_kw':
          if (
            targetIsCreature &&
            src.controllerId === target.controllerId &&
            (target.counters['+1/+1'] ?? 0) > 0
          ) {
            for (let ki = 0; ki < rule.keywords.length; ki++) addKw(rule.keywords[ki]);
          }
          break;
        case 'oracle_scoped_kw':
          if (targetIsCreature && matchesStaticScope(state, src, target, rule.scope)) {
            for (let ki = 0; ki < rule.keywords.length; ki++) addKw(rule.keywords[ki]);
          }
          break;
        case 'oracle_tribal_kw':
          if (
            (!rule.requiresCreature || targetIsCreature) &&
            matchesStaticScope(state, src, target, rule.scope) &&
            hasInstanceSubtype(state, target, rule.tribe, bfIndex)
          ) {
            for (let ki = 0; ki < rule.keywords.length; ki++) addKw(rule.keywords[ki]);
          }
          break;
      }
    }
  }

  if (targetIsCreature) {
    // 3b. Graveyard static keyword grants (e.g. Anger in graveyard + Mountain -> Haste!)
    const ownGy = state.zones.graveyards[target.controllerId] ?? [];
    let hasAngerInGy = false;
    for (let gi = 0; gi < ownGy.length; gi++) {
      const gyCard = cards[ownGy[gi]];
      if (gyCard && gyCard.card.name.toLowerCase() === 'anger') {
        hasAngerInGy = true;
        break;
      }
    }
    if (hasAngerInGy) {
      for (let bi = 0; bi < bf.length; bi++) {
        const p = cards[bf[bi]];
        if (
          p &&
          !isPhasedOutFast(p) &&
          p.controllerId === target.controllerId &&
          p.card.typeLine.toLowerCase().includes('mountain')
        ) {
          addKw('Haste');
          break;
        }
      }
    }

    // 4. Player Emblems granting keywords
    const emblems = getPlayerEmblems(state, target.controllerId);
    for (let ei = 0; ei < emblems.length; ei++) {
      const emblem = emblems[ei];
      if (emblem.includes('indestructible') || emblem === 'elspeth_knight_errant') addKw('Indestructible');
      if (emblem.includes('flying')) addKw('Flying');
      if (emblem.includes('trample')) addKw('Trample');
      if (emblem.includes('lifelink')) addKw('Lifelink');
      if (emblem.includes('vigilance')) addKw('Vigilance');
      if (emblem.includes('haste')) addKw('Haste');
      if (emblem.includes('hexproof')) addKw('Hexproof');
    }
  }

  if (!seen) return [];
  const finalSeen: Map<string, string> = seen;
  if (target.notes) {
    const turnStr = String(state.turnNumber);
    if (
      target.notes.includes('shadowspear_stripped_turn') &&
      getInternalTagValue(target, 'shadowspear_stripped_turn') === turnStr
    ) {
      finalSeen.delete('hexproof');
      finalSeen.delete('indestructible');
    }
    if (
      target.notes.includes('arcane_lighthouse_stripped_turn') &&
      getInternalTagValue(target, 'arcane_lighthouse_stripped_turn') === turnStr
    ) {
      finalSeen.delete('hexproof');
      finalSeen.delete('shroud');
    }
  }

  return Array.from(finalSeen.values());
}

const KNOWN_COMBAT_AND_STATIC_KEYWORDS_COMPILED: ReadonlyArray<{ display: string; re: RegExp }> = [
  'double strike',
  'first strike',
  'flying',
  'deathtouch',
  'haste',
  'hexproof',
  'indestructible',
  'lifelink',
  'menace',
  'reach',
  'shroud',
  'trample',
  'vigilance',
  'defender',
  'unblockable',
  'fear',
  'intimidate',
  'skulk',
  'shadow',
  'horsemanship',
  'forestwalk',
  'islandwalk',
  'swampwalk',
  'mountainwalk',
  'plainswalk',
].map((kw) => ({
  display: formatKeywordDisplay(kw),
  re: new RegExp(`\\b${kw}\\b`, 'i'),
}));

function extractKnownKeywords(text: string): string[] {
  const lower = text.toLowerCase();
  const out: string[] = [];
  for (let i = 0; i < KNOWN_COMBAT_AND_STATIC_KEYWORDS_COMPILED.length; i++) {
    const entry = KNOWN_COMBAT_AND_STATIC_KEYWORDS_COMPILED[i];
    if (entry.re.test(lower)) {
      out.push(entry.display);
    }
  }
  return out;
}

export function matchesSpellCostFilter(cardInst: CardInstance, filter: string): boolean {
  const f = filter.trim().toLowerCase().replace(/^other_/, '');
  if (f.includes('|')) {
    return f.split('|').some((part) => matchesSpellCostFilter(cardInst, part));
  }
  const card = cardInst.card;
  const tl = card.typeLine.toLowerCase();
  if (!f || f === 'any' || f === 'all' || f === 'spell') return true;
  if (f === 'creature') return isCreature(card);
  if (f === 'creature_pow4') return isCreature(card) && parseStatNumber(card.power) >= 4;
  if (f === 'legendary_creature') return isCreature(card) && isLegendary(card);
  if (f === 'flying_creature' || f === 'creature_with_flying') {
    const kws = [...card.keywords, ...(cardInst.grantedKeywords ?? [])];
    return isCreature(card) && (hasKeyword(kws, 'flying') || /\bflying\b/i.test(card.oracleText ?? ''));
  }
  if (f === 'noncreature') return !isCreature(card);
  if (f === 'instant_sorcery' || f === 'instant_and_sorcery' || f === 'instant_or_sorcery') {
    return isInstant(card) || isSorcery(card);
  }
  if (f === 'instant') return isInstant(card);
  if (f === 'sorcery') return isSorcery(card);
  if (f === 'artifact') return isArtifact(card);
  if (f === 'enchantment') return isEnchantment(card);
  if (f === 'planeswalker') return isPlaneswalker(card);
  if (f === 'legendary') return isLegendary(card);
  if (f === 'historic') return isArtifact(card) || isLegendary(card) || tl.includes('saga');
  if (f === 'equipment') return tl.includes('equipment');
  if (f === 'aura') return tl.includes('aura');
  if (f === 'aura_or_equipment' || f === 'aura_and_equipment') return tl.includes('aura') || tl.includes('equipment');
  if (f === 'commander') return cardInst.isCommander;
  if (f === 'multicolored') return card.colors.length >= 2;
  if (f === 'colorless') return card.colors.length === 0;
  if (f === 'from_exile') return cardInst.zone === 'exile';
  if (f === 'from_graveyard') return cardInst.zone === 'graveyard';
  if (f === 'from_library') return cardInst.zone === 'library';
  if (f === 'w' || f === 'white') return card.colors.includes('W');
  if (f === 'u' || f === 'blue') return card.colors.includes('U');
  if (f === 'b' || f === 'black') return card.colors.includes('B');
  if (f === 'r' || f === 'red') return card.colors.includes('R');
  if (f === 'g' || f === 'green') return card.colors.includes('G');
  // `<color>_creature` (e.g. Monument cycle: `white_creature`, `green_creature`)
  const colCrea = f.match(/^(white|blue|black|red|green)_creature$/);
  if (colCrea) {
    const code = COLOR_WORD_TO_CODE[colCrea[1]];
    return isCreature(card) && card.colors.includes(code);
  }
  // Subtype/tribe filter (Dragon, Elf, Goblin, Zombie, Vampire, Wizard, Eldrazi, etc.)
  return hasSubtype(card, f);
}

/**
 * Returns true if `playerOrId` has ALREADY cast at least one spell matching `filter` during `state.turnNumber`.
 * Used by first-spell-each-turn cost reducers and Flash grantors (Radagast, Acolyte of Bahamut, Momo, Serah Farron).
 * Checks `player.castSpellIdsThisTurn`, fallback `state.log` cast entries (strictly matching `' casts '`),
 * and `player.cardsCastThisTurn > 0` for unfiltered `'any'` checks.
 */
export function hasCastMatchingSpellThisTurn(
  state: GameState,
  playerOrId: PlayerState | string,
  filter: string
): boolean {
  const f = filter.trim().toLowerCase().replace(/^other_/, '');
  const effectiveFilter = f || 'any';
  const player =
    typeof playerOrId === 'string'
      ? state.players.find((pl) => pl.id === playerOrId)
      : playerOrId;
  const playerId = typeof playerOrId === 'string' ? playerOrId : playerOrId.id;
  const seenIds = new Set<string>();
  for (const id of player?.castSpellIdsThisTurn ?? []) {
    seenIds.add(id);
    const castInst = state.cards[id];
    if (castInst && matchesSpellCostFilter(castInst, effectiveFilter)) {
      return true;
    }
  }
  const log = state.log;
  for (let i = log.length - 1; i >= 0; i--) {
    const entry = log[i];
    if (entry.turn < state.turnNumber) break;
    if (
      entry.turn === state.turnNumber &&
      entry.category === 'cast' &&
      entry.actorPlayerId === playerId &&
      entry.instanceId &&
      entry.message.includes(' casts ')
    ) {
      if (!seenIds.has(entry.instanceId)) {
        seenIds.add(entry.instanceId);
        const inst = state.cards[entry.instanceId];
        if (inst && matchesSpellCostFilter(inst, effectiveFilter)) {
          return true;
        }
      }
    }
  }
  if (!f || f === 'any' || f === 'all' || f === 'spell') {
    if ((player?.cardsCastThisTurn ?? 0) > 0) return true;
  }
  return false;
}

/**
 * Unified CR 101.2 uncounterability check for spells AND abilities (used by counterspells, Kira, Valkmira, AND Ward):
 * - Intrinsic `"This spell can't be countered"`, `"<CardName> can't be countered"`, or standalone `"Can't be countered."`
 * - Cavern of Souls mana (`cavern_uncounterable` tag stamped when cast using Cavern of Souls matching chosen type)
 * - Global & controller-scoped board grantors (Spider-Punk, Lier, Chimil, Hexing Squelcher, Allosaurus Shepherd,
 *   Destiny Spinner, Frenzied Baloth, Rhythm of the Wild, Prowling Serpopard, Surrak Dragonclaw, Domri, Thryx)
 */
export function isSpellUncounterable(state: GameState, spell: StackItem): boolean {
  const layerMap = hasActiveLayerEffects(state)
    ? evaluateContinuousEffects(state, { battlefieldOnly: true })
    : null;

  // Global uncounterable check for abilities too (Spider-Punk: "Spells and abilities can't be countered.")
  for (const bfId of state.zones.battlefield) {
    const perm = state.cards[bfId];
    if (!perm || isPhasedOutFast(perm) || perm.faceDown) continue;
    if (layerMap?.[bfId]?.abilitiesRemoved) continue;
    const pName = perm.card.name.trim().toLowerCase();
    const pOracle = getActiveFaceOracleText(perm).toLowerCase();
    if (pName === 'spider-punk' || /spells\s+and\s+abilities\s+can't\s+be\s+countered/.test(pOracle)) {
      return true;
    }
  }

  if (spell.kind !== 'spell' || !spell.card) return false;
  const oracle = (spell.card.oracleText ?? '').toLowerCase();
  const fullNameLow = spell.card.name.trim().toLowerCase();
  const shortNameLow = fullNameLow.includes(',') ? fullNameLow.slice(0, fullNameLow.indexOf(',')).trim() : fullNameLow;
  const escFull = fullNameLow.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escShort = shortNameLow.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (
    /(?:^|\n)\s*can't\s+be\s+countered\.?$/m.test(oracle) ||
    new RegExp(`(?:^|\\n)\\s*(?:this\\s+spell|${escFull}${escShort && escShort !== escFull ? `|${escShort}` : ''})\\s+can't\\s+be\\s+countered\\b`, 'i').test(oracle)
  ) {
    return true;
  }

  // Cavern of Souls / Mistrise Village uncounterable cast tag
  const spellInst = spell.sourceInstanceId ? state.cards[spell.sourceInstanceId] : undefined;
  if (
    spellInst &&
    (getInternalTagValue(spellInst, 'cavern_uncounterable') === '1' ||
      getInternalTagValue(spellInst, 'mistrise_uncounterable') === '1')
  ) {
    return true;
  }

  const isCrea = isCreature(spell.card);
  const isEnch = isEnchantment(spell.card);
  const isGreen = spell.card.colors.includes('G');

  for (const bfId of state.zones.battlefield) {
    const perm = state.cards[bfId];
    if (!perm || isPhasedOutFast(perm) || perm.faceDown) continue;
    if (layerMap?.[bfId]?.abilitiesRemoved) continue;
    const pName = perm.card.name.trim().toLowerCase();
    const pOracle = getActiveFaceOracleText(perm).toLowerCase();

    // Global spell uncounterability (Lier, Disciple of the Drowned)
    if (pName === 'lier, disciple of the drowned' || /(?:^|\n)spells\s+can't\s+be\s+countered\b/m.test(pOracle)) {
      return true;
    }

    if (perm.controllerId !== spell.controllerId) continue;

    if (
      pName === 'chimil, the inner sun' ||
      pName === 'hexing squelcher' ||
      /(?:^|\n)spells\s+you\s+control\s+can't\s+be\s+countered\b/m.test(pOracle)
    ) {
      return true;
    }
    if (
      isGreen &&
      (pName === 'allosaurus shepherd' || /green\s+spells\s+you\s+control\s+can't\s+be\s+countered/.test(pOracle))
    ) {
      return true;
    }
    if (
      (isCrea || isEnch) &&
      (pName === 'destiny spinner' ||
        /creature\s+and\s+enchantment\s+spells\s+you\s+control\s+can't\s+be\s+countered/.test(pOracle))
    ) {
      return true;
    }
    if (
      isCrea &&
      (pName === 'frenzied baloth' ||
        pName === 'rhythm of the wild' ||
        pName === 'prowling serpopard' ||
        pName === 'surrak dragonclaw' ||
        pName === 'domri, anarch of bolas' ||
        /creature\s+spells\s+you\s+control\s+can't\s+be\s+countered/.test(pOracle))
    ) {
      return true;
    }
    if (pName === 'thryx, the sudden storm' && (spell.card.cmc ?? 0) >= 5) {
      return true;
    }
  }
  return false;
}

/**
 * Generic battlefield + command-zone (Eminence) + self spell cost reduction evaluator.
 * Handles ALL `v4:static:cost_reduce:<filter>:<amount|metric>` & `v4:static:cost_reduce_first:<filter>:<amount>`
 * handlers plus general MTG Oracle cost-reduction wording (Radagast of Rhosgobel, tribal reducers,
 * Monuments, Equipment/Aura reducers, Noncreature/Legendary/Multicolored/Zone reducers, Undaunted,
 * Affinity for <type>, Morbid self-reduction like Purple Worm, Animar/Mizzix/Vadrik/Hamza/Ur-Dragon).
 */
export function evaluateDynamicCostReduction(
  state: GameState,
  player: PlayerState,
  cardInst: CardInstance,
  options?: DynamicCostReductionOptions
): number {
  let reduction = 0;
  const skipExt = Boolean(options?.skipExtendedHandled);
  // Strip parenthetical reminder text so Affinity ("Affinity for Spirits (This spell costs {1} less...)")
  // is NEVER double-counted by both the Affinity branch and the `this spell costs {1} less for each` branch!
  const selfOracle = (cardInst.card.oracleText ?? '').replace(/\([^)]*\)/g, '').toLowerCase();

  // 1. Self cost reductions (guarded by fast substring checks)
  if (
    (selfOracle.includes('undaunted') && /\bundaunted\b/i.test(selfOracle)) ||
    hasKeyword(cardInst.card.keywords, 'undaunted')
  ) {
    reduction += state.players.filter((p) => p.id !== player.id && !p.eliminated).length;
  }

  // Conditional morbid self cost reduction: "This spell costs {N} less to cast if a creature died this turn." (e.g. Purple Worm)
  if (selfOracle.includes('died this turn')) {
    const morbidSelfMatch = selfOracle.match(
      /this\s+spell\s+costs\s+\{(\d+)\}\s+less\s+to\s+cast\s+if\s+a\s+creature\s+died\s+this\s+turn/i
    );
    if (morbidSelfMatch && evaluateDynamicCondition(state, player.id, 'morbid')) {
      reduction += parseInt(morbidSelfMatch[1], 10) || 1;
    }
  }

  if (selfOracle.includes('affinity')) {
    const affLines = selfOracle.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (const affLine of affLines) {
      if (/\bhave\s+affinity\s+for\b/i.test(affLine)) continue;
      const affMatch = affLine.match(/(?:^|,\s*)affinity\s+for\s+([a-z\s]+?)(?:\s*\(|$|\.)/i);
      if (!affMatch) continue;
      const affTarget = affMatch[1].trim().toLowerCase();
      const skipForExtAffinity =
        skipExt &&
        (affTarget === 'artifacts' ||
          affTarget === 'artifact creatures' ||
          affTarget === 'tokens');
      if (skipForExtAffinity) continue;

      // CR 613 Layer 4: Evaluate continuous type-changing effects (Mycosynth Lattice, Urborg, Yavimaya, etc.)!
      const affLayerMap = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
      const basicMatch = BASIC_SUBTYPE_NAMES.find((b) => affTarget === b || affTarget === `${b}s`);
      const OUTLAW_SUBS = new Set(['assassin', 'mercenary', 'pirate', 'rogue', 'warlock']);
      const targetTribe = normalizeTribe(affTarget);

      let affCount = 0;
      for (const bfId of state.zones.battlefield) {
        const perm = state.cards[bfId];
        if (!perm || isPhasedOutFast(perm) || perm.controllerId !== player.id) continue;
        const lChars = affLayerMap?.[bfId];
        const pIsArt = lChars ? lChars.isArtifact : isArtifact(perm.card);
        const pIsCrea = lChars ? lChars.isCreature : isActiveCreature(perm, state.turnNumber);
        const pIsEnch = lChars ? lChars.isEnchantment : isEnchantment(perm.card);
        const pIsLand = lChars ? lChars.isLand : isLand(perm.card);
        const pTypeLineLow = (lChars ? lChars.typeLine : perm.card.typeLine).toLowerCase();
        const pSubsLow = lChars ? lChars.subtypes.map((s) => s.toLowerCase()) : [];
        const pHasChangeling =
          !perm.faceDown &&
          !(lChars?.abilitiesRemoved) &&
          (lChars ? hasKeyword(lChars.keywords, 'changeling') : hasPrintedChangeling(perm.card));

        if (affTarget === 'artifacts') {
          if (pIsArt) affCount++;
        } else if (affTarget === 'artifact creatures') {
          if (pIsArt && pIsCrea) affCount++;
        } else if (affTarget === 'tokens') {
          if (perm.isToken) affCount++;
        } else if (affTarget === 'enchantments') {
          if (pIsEnch) affCount++;
        } else if (affTarget === 'equipment') {
          if (pSubsLow.includes('equipment') || /\bequipment\b/.test(pTypeLineLow)) affCount++;
        } else if (affTarget === 'auras') {
          if (pSubsLow.includes('aura') || /\baura\b/.test(pTypeLineLow)) affCount++;
        } else if (affTarget === 'snow lands' || affTarget === 'snow land') {
          if (pIsLand && /\bsnow\b/.test(pTypeLineLow)) affCount++;
        } else if (affTarget === 'snow permanents' || affTarget === 'snow permanent') {
          if (!perm.faceDown && /\bsnow\b/.test(pTypeLineLow)) affCount++;
        } else if (affTarget === 'basic lands' || affTarget === 'basic land') {
          if (pIsLand && /\bbasic\b/.test(pTypeLineLow)) affCount++;
        } else if (affTarget === 'lands' || affTarget === 'land') {
          if (pIsLand) affCount++;
        } else if (affTarget === 'creatures') {
          if (pIsCrea) affCount++;
        } else if (affTarget === 'planeswalkers' || affTarget === 'planeswalker') {
          if (!perm.faceDown && isPlaneswalker(perm.card)) affCount++;
        } else if (affTarget === 'historic' || affTarget === 'historic permanents') {
          const pIsLeg = /\blegendary\b/.test(pTypeLineLow) || (!perm.faceDown && isLegendary(perm.card));
          const pIsSaga = pSubsLow.includes('saga') || /\bsaga\b/.test(pTypeLineLow);
          if (pIsArt || pIsLeg || pIsSaga) affCount++;
        } else if (affTarget === 'legendary permanents' || affTarget === 'legendary creatures') {
          const pIsLeg = /\blegendary\b/.test(pTypeLineLow) || (!perm.faceDown && isLegendary(perm.card));
          if (pIsLeg && (affTarget === 'legendary permanents' || pIsCrea)) affCount++;
        } else if (affTarget === 'outlaws') {
          if (
            pHasChangeling ||
            pSubsLow.some((s) => OUTLAW_SUBS.has(s)) ||
            (!perm.faceDown && Array.from(OUTLAW_SUBS).some((s) => hasSubtype(perm.card, s, state, player.id)))
          ) {
            affCount++;
          }
        } else if (basicMatch) {
          const basicRe = new RegExp(`\\b${basicMatch}\\b`, 'i');
          if (pSubsLow.includes(basicMatch) || basicRe.test(pTypeLineLow)) affCount++;
        } else if (NON_CREATURE_SUBTYPES_DYN.has(targetTribe)) {
          // CR 702.73a: Non-creature subtypes (Towns, Gates, Deserts, Caves, Sagas, etc.) NEVER match Changeling!
          const subRe = new RegExp(`\\b${targetTribe.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
          if (!perm.faceDown && (pSubsLow.includes(targetTribe) || subRe.test(pTypeLineLow))) {
            affCount++;
          }
        } else {
          if (
            pHasChangeling ||
            pSubsLow.includes(targetTribe) ||
            (!perm.faceDown && hasSubtype(perm.card, targetTribe, state, player.id))
          ) {
            affCount++;
          }
        }
      }
      reduction += affCount;
    }
  }

  // Genuine `v4:static:ability:self_cost_reduction` evaluator ("This spell costs {N}/{X} less to cast if ... / for each ... / where X is ...")
  const selfNameLower = cardInst.card.name.trim().toLowerCase();
  const extHandledSelfByName =
    skipExt &&
    (selfNameLower === 'cyan, vengeful samurai' ||
      selfNameLower === 'ancient stone idol' ||
      selfNameLower === 'hagra mauling // hagra broodpit' ||
      selfNameLower === 'hagra mauling');
  if (selfOracle.includes('this spell costs') && !extHandledSelfByName) {
    // 1a. "This spell costs {N} less to cast for each <phrase>"
    const selfForEach = selfOracle.match(
      /this\s+spell\s+costs\s+\{(\d+)\}\s+less\s+to\s+cast\s+for\s+each\s+([^.\n]+)/i
    );
    if (selfForEach) {
      const step = parseInt(selfForEach[1], 10) || 1;
      const rawPhrase = selfForEach[2].trim();
      const alreadyInExt =
        skipExt &&
        step === 1 &&
        (/^creature\s+on\s+the\s+battlefield$/i.test(rawPhrase) ||
          /^instant\s+and\s+sorcery\s+card\s+in\s+your\s+graveyard$/i.test(rawPhrase));
      if (!alreadyInExt) {
        const metric = phraseToMetric(rawPhrase);
        if (metric) {
          reduction += step * evaluateDynamicMetric(state, player.id, metric, undefined, true);
        } else if (/^attacking\s+creature$/i.test(rawPhrase)) {
          reduction += step * (state.combat.active ? state.combat.attackers.length : 0);
        } else if (/^creature\s+attacking\s+you$/i.test(rawPhrase)) {
          reduction += step * evaluateDynamicMetric(state, player.id, 'attackers_attacking_you', undefined, true);
        } else if (/^creature\s+that\s+attacked\s+this\s+turn$/i.test(rawPhrase)) {
          reduction += step * (state.combat.active ? state.combat.attackers.length : 0);
        } else if (/^creature\s+that\s+died\s+this\s+turn$/i.test(rawPhrase)) {
          reduction += step * Math.max(0, state.turnStats?.creaturesDiedThisTurn ?? 0);
        } else if (/^1\s+life\s+your\s+opponents\s+have\s+lost\s+this\s+turn$/i.test(rawPhrase)) {
          let oppLost = 0;
          for (const p of state.players) {
            if (p.id !== player.id) oppLost += Math.max(0, state.turnStats?.lifeLostByPlayer?.[p.id] ?? 0);
          }
          reduction += step * oppLost;
        } else if (/^1\s+life\s+you\s+gained\s+this\s+turn$/i.test(rawPhrase)) {
          reduction += step * Math.max(0, state.turnStats?.lifeGainedByPlayer?.[player.id] ?? 0);
        } else if (/^card\s+you've\s+drawn\s+this\s+turn$/i.test(rawPhrase)) {
          reduction += step * getCardsDrawnThisTurn(state, player.id);
        } else if (/^creature\s+card\s+you\s+own\s+in\s+exile\s+and\s+in\s+your\s+graveyard$/i.test(rawPhrase)) {
          const gyCnt = (state.zones.graveyards[player.id] ?? []).filter((id) => state.cards[id] && isCreature(state.cards[id].card)).length;
          const exCnt = state.zones.exile.filter((id) => {
            const c = state.cards[id];
            return Boolean(c && c.ownerId === player.id && isCreature(c.card));
          }).length;
          reduction += step * (gyCnt + exCnt);
        } else if (/^artifact\s+and\/or\s+creature\s+card\s+in\s+your\s+graveyard$/i.test(rawPhrase)) {
          reduction += step * evaluateDynamicMetric(state, player.id, 'own_gy_artifacts_or_creatures', undefined, true);
        } else if (/^card\s+you\s+own\s+in\s+exile\s+and\s+in\s+your\s+graveyard\s+that's\s+an\s+instant/i.test(rawPhrase)) {
          const isInstSorcAdv = (c: CardInstance | undefined) =>
            Boolean(
              c &&
                (isInstant(c.card) ||
                  isSorcery(c.card) ||
                  c.card.layout === 'adventure' ||
                  (c.card.cardFaces?.some((f) => f.typeLine.toLowerCase().includes('adventure')) ?? false))
            );
          const gyCnt = (state.zones.graveyards[player.id] ?? []).filter((id) => isInstSorcAdv(state.cards[id])).length;
          const exCnt = state.zones.exile.filter((id) => state.cards[id]?.ownerId === player.id && isInstSorcAdv(state.cards[id])).length;
          reduction += step * (gyCnt + exCnt);
        } else if (/^counter\s+among\s+players\s+and\s+permanents$/i.test(rawPhrase)) {
          let totalCtrs = 0;
          for (const p of state.players) totalCtrs += Math.max(0, p.poison ?? 0);
          for (const id of state.zones.battlefield) {
            const c = state.cards[id];
            if (!c || isPhasedOutFast(c)) continue;
            for (const [ck, cv] of Object.entries(c.counters)) {
              if (!isInternalCounter(ck) && cv > 0) totalCtrs += cv;
            }
          }
          reduction += step * totalCtrs;
        } else if (/^permanent\s+you\s+control\s+with\s+oil\s+counters?\s+on\s+it$/i.test(rawPhrase)) {
          let oilPerms = 0;
          for (const id of state.zones.battlefield) {
            const c = state.cards[id];
            if (c && !isPhasedOutFast(c) && c.controllerId === player.id && (c.counters['oil'] ?? 0) > 0) oilPerms++;
          }
          reduction += step * oilPerms;
        } else if (/^land\s+your\s+opponents\s+control\s+that\s+could\s+produce\s+\{c\}$/i.test(rawPhrase)) {
          let oppCLands = 0;
          for (const id of state.zones.battlefield) {
            const c = state.cards[id];
            if (
              c &&
              !isPhasedOutFast(c) &&
              c.controllerId !== player.id &&
              isLand(c.card) &&
              ((c.card.producedMana?.includes('C') ?? false) || /add\s+\{c\}/i.test(c.card.oracleText ?? ''))
            ) {
              oppCLands++;
            }
          }
          reduction += step * oppCLands;
        } else if (/^opponent\s+who\s+was\s+dealt\s+damage\s+this\s+turn$/i.test(rawPhrase)) {
          let damagedOpps = 0;
          for (const p of state.players) {
            if (p.id !== player.id && !p.eliminated && (state.turnStats?.lifeLostByPlayer?.[p.id] ?? 0) > 0) {
              damagedOpps++;
            }
          }
          reduction += step * damagedOpps;
        } else if (/^opponent\s+you\s+attacked\s+this\s+turn$/i.test(rawPhrase)) {
          const attackedOpps = new Set(
            state.combat.attackers
              .filter((a) => state.cards[a.attackerId]?.controllerId === player.id)
              .map((a) => a.defendingPlayerId)
          );
          reduction += step * (attackedOpps.size > 0 ? attackedOpps.size : hasPlayerAttackedThisTurn(state, player.id) ? 1 : 0);
        } else if (/opponent/i.test(rawPhrase)) {
          reduction += step * state.players.filter((p) => p.id !== player.id && !p.eliminated).length;
        } else if (/spell\s+(?:you've\s+|you\s+)?cast\s+this\s+turn/i.test(rawPhrase)) {
          reduction += step * (player.cardsCastThisTurn ?? 0);
        }
      }
    }

    // 1b. "This spell costs {X} less to cast, where X is <phrase>"
    const selfWhereX = selfOracle.match(
      /this\s+spell\s+costs\s+\{x\}\s+less\s+to\s+cast,\s*where\s+x\s+is\s+([^.\n]+)/i
    );
    if (selfWhereX) {
      const xPhrase = selfWhereX[1].trim();
      const totalMvMatch = xPhrase.match(/^the\s+total\s+mana\s+value\s+of\s+(noncreature\s+enchantments|[a-z]+)\s+you\s+control$/i);
      const maxMvMatch = xPhrase.match(/^the\s+greatest\s+mana\s+value\s+among\s+([a-z]+)\s+you\s+control$/i);
      if (totalMvMatch) {
        const want = totalMvMatch[1].toLowerCase();
        let sum = 0;
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOutFast(c) || c.controllerId !== player.id) continue;
          const ok =
            want === 'noncreature enchantments'
              ? isEnchantment(c.card) && !isActiveCreature(c, state.turnNumber)
              : hasSubtype(c.card, want, state, player.id);
          if (ok) sum += Math.max(0, c.card.cmc ?? 0);
        }
        reduction += sum;
      } else if (maxMvMatch) {
        const want = maxMvMatch[1].toLowerCase();
        let best = 0;
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOutFast(c) || c.controllerId !== player.id) continue;
          if (hasSubtype(c.card, want, state, player.id)) best = Math.max(best, Math.max(0, c.card.cmc ?? 0));
        }
        reduction += best;
      } else if (/total\s+power\s+of\s+creatures\s+you\s+control\s+with\s+flying/i.test(xPhrase)) {
        let sumPow = 0;
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOutFast(c) || c.controllerId !== player.id || !isActiveCreature(c, state.turnNumber)) continue;
          if (hasKeyword(c.card.keywords ?? [], 'flying') || /\bflying\b/i.test(c.card.oracleText ?? '')) {
            sumPow += Math.max(0, getFastInstancePower(c));
          }
        }
        reduction += sumPow;
      } else if (/amount\s+of\s+life\s+you\s+gained\s+this\s+turn/i.test(xPhrase)) {
        reduction += Math.max(0, state.turnStats?.lifeGainedByPlayer?.[player.id] ?? 0);
      } else if (/noncombat\s+damage\s+dealt\s+to\s+your\s+opponents\s+this\s+turn/i.test(xPhrase)) {
        if (!skipExt) {
          reduction += getTurnNoncombatDamageToOpponents(state, player.id);
        }
      } else if (/cards\s+in\s+your\s+graveyard\s+that\s+are\s+instant/i.test(xPhrase)) {
        reduction += (state.zones.graveyards[player.id] ?? []).filter((id) => {
          const c = state.cards[id];
          return Boolean(c && (isInstant(c.card) || isSorcery(c.card) || c.card.layout === 'adventure'));
        }).length;
      }
    }

    // 1c. "This spell costs {N} less to cast if <condition>"
    const selfIfMatch = selfOracle.match(/this\s+spell\s+costs\s+\{(\d+)\}\s+less\s+to\s+cast\s+if\s+([^.\n]+)/i);
    if (selfIfMatch) {
      const amt = parseInt(selfIfMatch[1], 10) || 0;
      const cond = selfIfMatch[2].trim();
      let met = false;
      const ctrlSubMatch = cond.match(/^you\s+control\s+an?\s+([a-z]+)$/i);
      const ctrlKwMatch = cond.match(/^you\s+control\s+a\s+creature\s+with\s+([a-z]+)$/i);
      if (ctrlKwMatch) {
        const kw = ctrlKwMatch[1].toLowerCase();
        met = state.zones.battlefield.some((id) => {
          const c = state.cards[id];
          return Boolean(
            c &&
              !isPhasedOutFast(c) &&
              c.controllerId === player.id &&
              isActiveCreature(c, state.turnNumber) &&
              (hasKeyword(c.card.keywords ?? [], kw) || new RegExp(`\\b${kw}\\b`, 'i').test(c.card.oracleText ?? ''))
          );
        });
      } else if (ctrlSubMatch) {
        const sub = ctrlSubMatch[1].toLowerCase();
        met = state.zones.battlefield.some((id) => {
          const c = state.cards[id];
          return Boolean(c && !isPhasedOutFast(c) && c.controllerId === player.id && hasSubtype(c.card, sub, state, player.id));
        });
      } else if (/^you\s+control\s+two\s+or\s+more\s+legendary\s+creatures$/i.test(cond)) {
        let n = 0;
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (c && !isPhasedOutFast(c) && c.controllerId === player.id && isLegendary(c.card) && isActiveCreature(c, state.turnNumber)) n++;
        }
        met = n >= 2;
      } else if (/^you\s+control\s+a\s+permanent\s+with\s+mana\s+value\s+(\d+)\s+or\s+greater$/i.test(cond)) {
        const minMv = parseInt(cond.match(/(\d+)/)![1], 10);
        met = state.zones.battlefield.some((id) => {
          const c = state.cards[id];
          return Boolean(c && !isPhasedOutFast(c) && c.controllerId === player.id && (c.card.cmc ?? 0) >= minMv);
        });
      } else if (/^you\s+control\s+a\s+human\s+creature\s+and\s+a\s+non-human\s+creature$/i.test(cond)) {
        let hasHum = false;
        let hasNonHum = false;
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOutFast(c) || c.controllerId !== player.id || !isActiveCreature(c, state.turnNumber)) continue;
          if (hasSubtype(c.card, 'human', state, player.id)) hasHum = true;
          else hasNonHum = true;
        }
        met = hasHum && hasNonHum;
      } else if (/^you\s+control\s+at\s+least\s+two\s+creatures\s+that\s+share\s+a\s+creature\s+type$/i.test(cond)) {
        const subCounts = new Map<string, number>();
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOutFast(c) || c.controllerId !== player.id || !isActiveCreature(c, state.turnNumber)) continue;
          const dash = c.card.typeLine.indexOf('—');
          if (dash >= 0) {
            for (const sub of c.card.typeLine.slice(dash + 1).trim().toLowerCase().split(/\s+/)) {
              if (!sub) continue;
              const nextCnt = (subCounts.get(sub) ?? 0) + 1;
              subCounts.set(sub, nextCnt);
              if (nextCnt >= 2) {
                met = true;
                break;
              }
            }
          }
          if (met) break;
        }
      } else if (/^an\s+opponent\s+controls\s+no\s+basic\s+lands$/i.test(cond)) {
        met = state.players.some(
          (p) =>
            p.id !== player.id &&
            !p.eliminated &&
            !state.zones.battlefield.some((id) => {
              const c = state.cards[id];
              return Boolean(c && !isPhasedOutFast(c) && c.controllerId === p.id && isBasicLand(c.card));
            })
        );
      } else if (/^an\s+opponent\s+controls\s+a\s+multicolored\s+permanent$/i.test(cond)) {
        met = state.zones.battlefield.some((id) => {
          const c = state.cards[id];
          return Boolean(c && !isPhasedOutFast(c) && c.controllerId !== player.id && c.card.colors.length >= 2);
        });
      } else if (/^an\s+opponent\s+controls\s+a\s+(white|blue|black|red|green)\s+permanent$/i.test(cond)) {
        const col = COLOR_WORD_TO_CODE[cond.match(/(white|blue|black|red|green)/i)![1].toLowerCase()];
        met = state.zones.battlefield.some((id) => {
          const c = state.cards[id];
          return Boolean(c && !isPhasedOutFast(c) && c.controllerId !== player.id && c.card.colors.includes(col));
        });
      } else if (/^you\s+gained\s+life\s+this\s+turn$/i.test(cond)) {
        met = (state.turnStats?.lifeGainedByPlayer?.[player.id] ?? 0) > 0;
      } else if (/^you've\s+cast\s+another\s+spell\s+this\s+turn$/i.test(cond)) {
        met = (player.cardsCastThisTurn ?? 0) >= 1;
      } else if (/^a\s+creature\s+left\s+the\s+battlefield\s+under\s+your\s+control\s+this\s+turn$/i.test(cond)) {
        met = (state.turnStats?.creaturesDiedByPlayer?.[player.id] ?? 0) > 0;
      } else if (/^there\s+are\s+ten\s+or\s+more\s+nonland\s+permanents\s+on\s+the\s+battlefield$/i.test(cond)) {
        let n = 0;
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (c && !isPhasedOutFast(c) && !isLand(c.card)) n++;
        }
        met = n >= 10;
      } else if (/^a\s+player's\s+life\s+total\s+is\s+less\s+than\s+or\s+equal\s+to\s+half\s+their\s+starting\s+life\s+total$/i.test(cond)) {
        const half = Math.floor((state.settings?.startingLife ?? 40) / 2);
        met = state.players.some((p) => !p.eliminated && p.life <= half);
      } else if (/^a\s+creature\s+is\s+attacking\s+you$/i.test(cond)) {
        met = evaluateDynamicMetric(state, player.id, 'attackers_attacking_you', undefined, true) > 0;
      }
      if (met) reduction += amt;
    }
  }

  const evalLayerMap =
    options?.precomputedLayerMap !== undefined
      ? options.precomputedLayerMap
      : hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;

  const controlsOwnCommander = (excludeSrcId?: string) =>
    state.zones.battlefield.some((id) => {
      const c = state.cards[id];
      if (
        !c ||
        id === excludeSrcId ||
        isPhasedOutFast(c) ||
        c.faceDown ||
        c.ownerId !== player.id ||
        c.controllerId !== player.id ||
        !c.isCommander
      ) {
        return false;
      }
      if (evalLayerMap?.[id]?.abilitiesRemoved) return false;
      return evalLayerMap?.[id] ? evalLayerMap[id].isCreature : isActiveCreature(c, state.turnNumber);
    });

  // 2. Inspect battlefield permanents + Eminence commanders in Command Zone (WeakMap pre-parsed!)
  const applyCostRulesForSource = (src: CardInstance) => {
    const meta = getDynamicStaticSourceMeta(src);
    if (meta.costRules.length === 0) return;
    if (skipExt && meta.isExtHandledCostName) return;

    const isOwn = src.controllerId === player.id || (src.zone === 'command' && src.ownerId === player.id);
    const rules = meta.costRules;
    for (let ri = 0; ri < rules.length; ri++) {
      const rule = rules[ri];
      switch (rule.kind) {
        case 'v4_helm':
          reduction += 1;
          break;
        case 'v4_cost': {
          if (!isOwn) break;
          if (skipExt && rule.skipIfExtOnBf && src.zone === 'battlefield') break;
          if (rule.excludeSelf && src.instanceId === cardInst.instanceId) break;
          if (rule.requiresOwnCommander && !controlsOwnCommander(src.instanceId)) break;
          if (rule.reqLevel > 0) {
            const curLvl = parseInt(getInternalTagValue(src, 'class_level') ?? '1', 10) || 1;
            if (curLvl < rule.reqLevel) break;
          }
          if (rule.firstPerTurn && hasCastMatchingSpellThisTurn(state, player, rule.filter)) {
            break;
          }
          // Prevent double-counting with `runtimeHandlers.ts` (`getExtendedSpellCostReduction`)
          // when the same permanent's Oracle text ALREADY matches a standard runtimeHandlers pattern!
          if (skipExt && src.zone === 'battlefield' && rule.reqLevel === 0) {
            const srcOrLow = (src.card.oracleText ?? '').toLowerCase();
            const fLow = rule.filter.toLowerCase();
            // Do NOT skip scaled "for each ..." reducers (e.g. Hamza, Guardian of Arashin) — runtimeHandlers only handles flat discounts!
            const isScaledForEach = /\bcost\s+\{\d+\}\s+less\s+to\s+cast\s+for\s+each\b/i.test(srcOrLow);
            const handledByExt =
              !isScaledForEach &&
              (((fLow === 'w' || fLow === 'white') && /\bwhite spells you cast cost \{1\} less/i.test(srcOrLow)) ||
                ((fLow === 'u' || fLow === 'blue') && /\bblue spells you cast cost \{1\} less/i.test(srcOrLow)) ||
                ((fLow === 'b' || fLow === 'black') && /\bblack spells you cast cost \{1\} less/i.test(srcOrLow)) ||
                ((fLow === 'r' || fLow === 'red') && /\bred spells you cast cost \{1\} less/i.test(srcOrLow)) ||
                ((fLow === 'g' || fLow === 'green') && /\bgreen spells you cast cost \{1\} less/i.test(srcOrLow)) ||
                (fLow === 'noncreature' && /\bnoncreature spells you cast cost \{\d+\} less/i.test(srcOrLow)) ||
                (fLow === 'enchantment' && /\benchantment spells you cast cost \{\d+\} less/i.test(srcOrLow)) ||
                (fLow === 'artifact' && /\bartifact spells you cast cost \{\d+\} less/i.test(srcOrLow)) ||
                ((fLow === 'instant_or_sorcery' || fLow === 'inst_sorc') &&
                  /\binstant and sorcery spells you cast cost \{\d+\} less/i.test(srcOrLow)) ||
                (fLow === 'creature' && /\bcreature spells you cast cost \{\d+\} less/i.test(srcOrLow)) ||
                (fLow === 'historic' && /\bhistoric spells you cast cost \{\d+\} less/i.test(srcOrLow)));
            if (handledByExt) break;
          }
          if (matchesSpellCostFilter(cardInst, rule.filter)) {
            const fakeItem: StackItem = {
              id: 'cost_probe',
              kind: 'ability' as unknown as 'activated_ability',
              sourceInstanceId: src.instanceId,
              controllerId: player.id,
              cardName: src.card.name,
              targets: [],
              automationTier: 'scripted',
              createdAtTurn: state.turnNumber,
            };
            reduction += Math.max(0, evaluateDynamicMetric(state, player.id, rule.amountSpec, fakeItem, true));
          }
          break;
        }
        case 'oracle_global':
          if (!(skipExt && rule.isHelm)) {
            reduction += rule.amount;
          }
          break;
        case 'oracle_scaled':
          if (!isOwn) break;
          if (rule.excludeSelf && src.instanceId === cardInst.instanceId) break;
          if (matchesSpellCostFilter(cardInst, rule.filterKey)) {
            if (rule.scaleKind === 'plus_counter') {
              reduction += rule.step * (src.counters['+1/+1'] ?? 0);
            } else if (rule.scaleKind === 'experience') {
              reduction += rule.step * getPlayerExperience(state, player.id);
            } else if (rule.scaleKind === 'own_creatures_with_plus_counters') {
              reduction += rule.step * evaluateDynamicMetric(state, player.id, 'own_creatures_with_plus_counters', undefined, true);
            } else if (rule.metric) {
              reduction += rule.step * evaluateDynamicMetric(state, player.id, rule.metric, undefined, true);
            }
          }
          break;
        case 'oracle_power':
          if (!isOwn) break;
          if (matchesSpellCostFilter(cardInst, rule.filterKey)) {
            reduction += Math.max(0, getFastInstancePower(src));
          }
          break;
        case 'oracle_std':
          if (!isOwn) break;
          if (rule.excludeSelf && src.instanceId === cardInst.instanceId) break;
          if (rule.requiresOwnCommander && !controlsOwnCommander(src.instanceId)) break;
          if (rule.expectedZone && cardInst.zone !== rule.expectedZone) break;
          if (skipExt && rule.skipIfExtOnBf && src.zone === 'battlefield') break;
          if (rule.firstPerTurn && hasCastMatchingSpellThisTurn(state, player, rule.filterKey)) {
            break;
          }
          if (matchesSpellCostFilter(cardInst, rule.filterKey)) {
            reduction += rule.amount;
          }
          break;
      }
    }
  };

  const bf = state.zones.battlefield;
  const cards = state.cards;
  for (let i = 0; i < bf.length; i++) {
    const id = bf[i];
    const perm = cards[id];
    if (perm && !isPhasedOutFast(perm) && !perm.faceDown && !evalLayerMap?.[id]?.abilitiesRemoved) {
      applyCostRulesForSource(perm);
    }
  }
  const cmds = state.zones.command[player.id];
  if (cmds) {
    for (let i = 0; i < cmds.length; i++) {
      const cmd = cards[cmds[i]];
      if (cmd && getDynamicStaticSourceMeta(cmd).isEminenceCard) {
        applyCostRulesForSource(cmd);
      }
    }
  }

  return reduction;
}

function mapOracleSpellFilterToKey(raw: string): string | null {
  const f = raw.replace(/^other\s+/, '').trim().toLowerCase();
  if (!f) return 'any';
  if (f === 'instant and sorcery' || f === 'instant or sorcery') return 'instant_sorcery';
  if (f === 'instant') return 'instant';
  if (f === 'sorcery') return 'sorcery';
  if (f === 'creature with flying') return 'flying_creature';
  if (f === 'creature') return 'creature';
  if (f === 'legendary creature') return 'legendary_creature';
  if (f === 'creature with flying' || f === 'flying creature') return 'flying_creature';
  if (f === 'noncreature') return 'noncreature';
  if (f === 'artifact') return 'artifact';
  if (f === 'enchantment') return 'enchantment';
  if (f === 'planeswalker') return 'planeswalker';
  if (f === 'historic') return 'historic';
  if (f === 'legendary') return 'legendary';
  if (f === 'commander') return 'commander';
  if (f === 'equipment') return 'equipment';
  if (f === 'aura') return 'aura';
  if (f === 'aura and equipment' || f === 'aura or equipment') return 'aura_or_equipment';
  if (f === 'multicolored') return 'multicolored';
  if (f === 'colorless') return 'colorless';
  if (COLOR_WORD_TO_CODE[f]) return COLOR_WORD_TO_CODE[f];
  const colCrea = f.match(/^(white|blue|black|red|green)\s+creature$/);
  if (colCrea) return `${colCrea[1]}_creature`;
  // Single-word creature subtype (e.g., "dragon", "goblin", "elf", "zombie", "vampire", "wizard", "angel", "eldrazi")
  if (/^[a-z]+$/.test(f)) return normalizeTribe(f);
  return null;
}

// ============================================================================
// 3. Target Requirement Resolver (`getRequiredTargetForDynamicScriptId`)
// ============================================================================

export function getRequiredTargetForDynamicScriptId(
  scriptId: string
): DynamicRequiredTargetKind | null {
  if (!scriptId) return null;
  if (scriptId.startsWith('f2:')) {
    return getRequiredTargetForF2ScriptId(scriptId);
  }

  // Combinators
  if (scriptId.startsWith('v4:multi:')) {
    const parts = scriptId.slice('v4:multi:'.length).split(';;');
    for (const part of parts) {
      const req = getRequiredTargetForDynamicScriptId(part.trim());
      if (req) return req;
    }
    return null;
  }
  if (scriptId.startsWith('v4:cond:')) {
    const rest = scriptId.slice('v4:cond:'.length);
    const colonIdx = rest.indexOf(':');
    if (colonIdx > 0) {
      return getRequiredTargetForDynamicScriptId(rest.slice(colonIdx + 1));
    }
    return null;
  }

  // `v4:` targeting rules
  if (scriptId.startsWith('v4:')) {
    const parts = scriptId.split(':');
    const cmd = parts[1] ?? '';
    const arg1 = parts[2] ?? '';

    if (cmd === 'destroy' || cmd === 'exile' || cmd === 'exile_until_leaves' || cmd === 'bounce' || cmd === 'destroy_and_give_tokens') {
      return mapFilterToTargetKind(arg1, true);
    }
    if (cmd === 'sharae_etb') {
      return 'creature';
    }
    if (cmd === 'shifting_woodland_copy') {
      return 'graveyard_card';
    }
    if (cmd === 'donate_permanent' || cmd === 'heliods_intervention') {
      return null;
    }
    if (cmd === 'counter') {
      if (arg1 === 'noncreature_spell' || arg1 === 'noncreature') return 'noncreature_spell';
      if (arg1 === 'ability' || arg1 === 'loyalty_ability') return null;
      return 'spell';
    }
    if (cmd === 'damage') {
      if (arg1 === 'target_any') return 'any';
      if (arg1 === 'target_creature') return 'creature';
      return null;
    }
    if (cmd === 'grant_eot' || cmd === 'counters' || cmd === 'goad' || cmd === 'phase_out' || cmd === 'blink') {
      if (
        arg1 === 'target_creature_you_control' ||
        arg1 === 'another_target_creature_you_control' ||
        arg1 === 'target_own_creature'
      ) {
        return 'own_creature';
      }
      if (arg1 === 'target_creature') return 'creature';
      if (arg1 === 'target_permanent') return 'permanent';
      return null;
    }
    if (cmd === 'tap' || cmd === 'untap' || cmd === 'tap_or_untap') {
      if (arg1 === 'target_creature_you_control' || arg1 === 'target_own_creature') return 'own_creature';
      if (arg1 === 'target_creature' || arg1.startsWith('target_creature_')) return 'creature';
      if (arg1 === 'target_permanent' || arg1 === 'target_land' || arg1 === 'target_artifact') return 'permanent';
      return null;
    }
    if (cmd === 'f1_attach_aura_own_creature') return 'own_creature';
    if (cmd === 'f1_minas_morgul_shadow') return 'creature';
    if (cmd === 'gain_control') {
      if (arg1 === 'target_creature') return 'creature';
      if (arg1 === 'target_nonland' || arg1 === 'target_nonland_permanent') return 'nonland_permanent';
      if (arg1 === 'target_artifact') return 'artifact';
      if (arg1 === 'target_permanent') return 'permanent';
      return null;
    }
    if (cmd === 'token_copy') {
      if (arg1 === 'target_creature') return 'creature';
      if (arg1 === 'target_artifact') return 'artifact';
      if (arg1 === 'target_permanent') return 'permanent';
      return null;
    }
    if (cmd === 'spell_copy') {
      if (arg1 === 'target_spell' || arg1 === 'target_inst_sorc') return 'spell';
      return null;
    }
    if (cmd === 'fight' || cmd === 'bite' || cmd === 'ram_through' || cmd === 'tail_swipe') {
      return 'creature';
    }
    if (cmd === 'maelstrom_pulse') {
      return 'nonland_permanent';
    }
    if (cmd === 'chatterfang_pump' || cmd === 'odd_acorn_gang_pump' || cmd === 'swarmyard_regen') {
      return 'creature';
    }
    if (cmd === 'dancing_dark_to_dawn_cast' || cmd === 'beorn_the_fierce_combat') {
      return 'own_creature';
    }
    if (cmd === 'mind_flayer_etb' || cmd === 'amphin_mutineer_etb') {
      return 'creature';
    }
    if (cmd === 'reanimate') {
      if (arg1 === 'target_own_creature') return 'own_graveyard_creature';
      if (arg1 === 'target_creature') return 'any_graveyard_creature';
      return null;
    }
    return null;
  }

  // Legacy `compilerPatterns.ts` scriptIds
  if (scriptId.startsWith('destroy:') || scriptId.startsWith('exile:') || scriptId.startsWith('bounce:')) {
    const filter = scriptId.slice(scriptId.indexOf(':') + 1);
    return mapFilterToTargetKind(filter, false);
  }
  if (scriptId.startsWith('counter_spell:')) {
    const filter = scriptId.slice('counter_spell:'.length);
    if (filter.includes('sorcery_spell') && !filter.includes('instant_spell')) return 'sorcery_spell';
    if (filter.includes('instant_spell') && !filter.includes('sorcery_spell')) return 'instant_spell';
    return filter.includes('noncreature') ? 'noncreature_spell' : 'spell';
  }
  if (scriptId.startsWith('deal_damage:') || scriptId.startsWith('dynamic:deal_damage:')) {
    const stripped = scriptId.replace(/^dynamic:/, '');
    const tgt = stripped.split(':')[1] ?? '';
    if (tgt === 'any' || tgt === 'any_target') return 'any';
    if (tgt.startsWith('target_creature')) return 'creature';
    return null;
  }
  if (scriptId.startsWith('bite:') || scriptId.startsWith('fight:')) {
    return 'creature';
  }
  if (
    scriptId.startsWith('pump_eot:') ||
    scriptId.startsWith('dynamic:pump_eot:') ||
    scriptId.startsWith('grant_keywords_eot:') ||
    scriptId.startsWith('add_counters:') ||
    scriptId.startsWith('dynamic:add_counters:') ||
    scriptId.startsWith('goad:') ||
    scriptId.startsWith('explore:') ||
    scriptId.startsWith('blink:') ||
    scriptId.startsWith('phase_out:')
  ) {
    const stripped = scriptId.replace(/^dynamic:/, '');
    const tgt = stripped.split(':')[1] ?? '';
    // Check "target creature you control" BEFORE generic `target_creature` (fixes Tyvar's Stand & combat tricks!)
    if (
      tgt.startsWith('target_creature_you_control') ||
      tgt.startsWith('another_target_creature_you_control') ||
      tgt === 'target_own_creature' ||
      (tgt.includes('creature') && (tgt.includes('you_control') || tgt.includes('_own_')))
    ) {
      return 'own_creature';
    }
    if (tgt.startsWith('target_creature') || tgt === 'another_target_creature') return 'creature';
    if (tgt.startsWith('target_permanent')) return 'permanent';
    return null;
  }
  if (scriptId.startsWith('tap:') || scriptId.startsWith('untap:') || scriptId.startsWith('tap_or_untap:')) {
    const tgt = scriptId.slice(scriptId.indexOf(':') + 1);
    if (tgt.includes('creature') && (tgt.includes('you_control') || tgt.includes('_own_'))) return 'own_creature';
    if (tgt.startsWith('target_creature')) return 'creature';
    if (tgt.startsWith('target_')) return 'permanent';
    return null;
  }
  if (scriptId.startsWith('gain_control:')) {
    const filter = scriptId.slice('gain_control:'.length);
    return mapFilterToTargetKind(filter, false);
  }
  if (scriptId.startsWith('equip:')) {
    return scriptId.startsWith('equip:planeswalker:') ? 'own_planeswalker' : 'own_creature';
  }
  if (scriptId.startsWith('create_token_copy:')) {
    const tgt = scriptId.split(':')[2] ?? '';
    if (tgt.startsWith('target_creature')) return 'creature';
    if (tgt.startsWith('target_permanent')) return 'permanent';
    return null;
  }
  if (scriptId.startsWith('reanimate:')) {
    const parts = scriptId.split(':');
    const gyOwner = parts[1] ?? '';
    const cardTgt = parts[2] ?? '';
    if (cardTgt.includes('creature')) {
      return gyOwner === 'your' ? 'own_graveyard_creature' : 'any_graveyard_creature';
    }
    return null;
  }

  return null;
}

function mapFilterToTargetKind(
  filter: string,
  requireTargetPrefix: boolean
): DynamicRequiredTargetKind | null {
  const f = filter.toLowerCase();
  if (
    f === 'self' ||
    f.startsWith('all_') ||
    f.startsWith('each_') ||
    f.startsWith('opp_') ||
    f.startsWith('other_') ||
    f === 'gy_opp' ||
    f === 'gy_all'
  ) {
    return null;
  }
  if (
    f === 'gy_target' ||
    (f.includes('graveyard') && !f.includes('number_of_cards_in_its_controllers_graveyard') && !f.includes('cards_in_graveyard'))
  ) {
    return 'graveyard_card';
  }
  if (requireTargetPrefix && !f.startsWith('target_') && !f.startsWith('up_to_') && !f.startsWith('another_target_')) {
    return null;
  }
  if (!f.startsWith('target_') && !f.startsWith('up_to_') && !f.startsWith('another_target_')) {
    return null;
  }
  if (f.includes('noncreature_spell')) return 'noncreature_spell';
  if (f.includes('spell') && !f.includes('spell_or_')) return 'spell';
  if (f.includes('nonland')) return 'nonland_permanent';
  if (f.includes('artifact_or_enchantment') || f.includes('enchantment_or_artifact') || f.includes('artifact_and_enchantment')) {
    return 'artifact_or_enchantment';
  }
  if (f.includes('creature') && !f.includes('noncreature')) {
    if (f.includes('you_control') || f.includes('_own_')) return 'own_creature';
    return 'creature';
  }
  if (f.includes('artifact') && !f.includes('nonartifact')) return 'artifact';
  if (f.includes('enchantment') && !f.includes('nonenchantment')) return 'enchantment';
  return 'permanent';
}

// ============================================================================
// 4. Targeting, Scope & Permanent Filter Matching
// ============================================================================

function getTriggerEnteringCreatureId(state: GameState, stackItem?: StackItem): string | null {
  if (!stackItem || !stackItem.id) return null;
  const key = `etb_enter_${stackItem.id}`;
  const anchor = getPlayerTagAnchor(state, stackItem.controllerId);
  const fromAnchor = anchor ? getInternalTagValue(anchor, key) : null;
  if (fromAnchor) return fromAnchor;
  const src = stackItem.sourceInstanceId ? state.cards[stackItem.sourceInstanceId] : undefined;
  return src ? getInternalTagValue(src, key) : null;
}

function clearTriggerEnteringCreatureId(state: GameState, stackItem?: StackItem): void {
  if (!stackItem || !stackItem.id) return;
  const key = `etb_enter_${stackItem.id}`;
  const anchor = getPlayerTagAnchor(state, stackItem.controllerId);
  if (anchor) removeInternalTag(anchor, key);
  const src = stackItem.sourceInstanceId ? state.cards[stackItem.sourceInstanceId] : undefined;
  if (src) removeInternalTag(src, key);
}

function findTargetPlayer(
  state: GameState,
  targets: TargetRef[],
  controllerId: string,
  preferOpponent = true
): PlayerState | null {
  const explicitPlayerRefs = targets.filter(
    (ref): ref is { type: 'player'; playerId: string } => ref.type === 'player'
  );
  if (explicitPlayerRefs.length > 0) {
    // Explicit player target supplied: NEVER fall back to another alive opponent or controllerId if that player was eliminated!
    for (const ref of explicitPlayerRefs) {
      const p = state.players.find((pl) => pl.id === ref.playerId && !pl.eliminated);
      if (p) return p;
    }
    return null;
  }
  if (preferOpponent) {
    return (
      state.players.find((p) => p.id !== controllerId && !p.eliminated) ??
      state.players.find((p) => p.id === controllerId && !p.eliminated) ??
      null
    );
  }
  return state.players.find((p) => p.id === controllerId && !p.eliminated) ?? null;
}

function chooseMajorityTribe(state: GameState, controllerId: string): string | null {
  const counts = new Map<string, number>();
  const nonCreatureSubtypes = new Set([
    'aura', 'equipment', 'vehicle', 'treasure', 'clue', 'food', 'blood', 'map', 'gold', 'powerstone',
    'saga', 'shrine', 'class', 'case', 'plains', 'island', 'swamp', 'mountain', 'forest', 'locus',
    'gate', 'desert', 'cave', 'sphere', 'town', 'urza', 'role', 'shard', 'junk', 'incubator',
  ]);
  for (const id of state.zones.battlefield) {
    const c = state.cards[id];
    if (!c || isPhasedOutFast(c) || c.controllerId !== controllerId) continue;
    const tl = c.card.typeLine;
    const dashIdx = tl.indexOf('—');
    if (dashIdx < 0) continue;
    const subs = tl
      .slice(dashIdx + 1)
      .split(/\/\/|\s+/)
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.length >= 3 && !nonCreatureSubtypes.has(s) && s !== 'shapeshifter');
    for (const sub of subs) {
      counts.set(sub, (counts.get(sub) ?? 0) + 1);
    }
  }
  let bestTribe: string | null = null;
  let bestCount = 0;
  for (const [tribe, cnt] of counts) {
    if (cnt > bestCount) {
      bestCount = cnt;
      bestTribe = tribe;
    }
  }
  return bestTribe;
}

function getLifeGainedThisTurn(state: GameState, playerId: string): number {
  const anchor = getPlayerTagAnchor(state, playerId);
  const tagVal = anchor ? getInternalTagValue(anchor, `life_gained_t${state.turnNumber}`) : null;
  let total = tagVal ? parseInt(tagVal, 10) || 0 : 0;
  // Also scan state.log for life gain recorded via core effects/manual/combat lifelink this turn
  let logTotal = 0;
  const playerName = state.players.find((p) => p.id === playerId)?.name?.toLowerCase();
  for (const entry of state.log) {
    if (entry.turn !== state.turnNumber) continue;
    const msg = entry.message;
    const isPlayer =
      entry.actorPlayerId === playerId || (playerName ? msg.toLowerCase().includes(playerName) : false);
    if (!isPlayer) continue;
    const m = msg.match(/(?:gains?|gained)\s+(\d+)\s+life/i);
    if (m) logTotal += parseInt(m[1], 10);
  }
  return Math.max(total, logTotal);
}

function recordLifeGainedThisTurn(state: GameState, playerId: string, amount: number): void {
  if (amount <= 0) return;
  const anchor = getPlayerTagAnchor(state, playerId);
  if (!anchor) return;
  const key = `life_gained_t${state.turnNumber}`;
  const prev = parseInt(getInternalTagValue(anchor, key) ?? '0', 10) || 0;
  setInternalTag(anchor, key, String(prev + amount));
}

function applyVorinclexPoison(state: GameState, controllerId: string, baseAmt: number): number {
  if (baseAmt <= 0) return baseAmt;
  return applyPlayerCounterReplacements(state, '', 'poison', baseAmt, { actingPlayerId: controllerId }).finalAmount;
}

const KNOWN_ACTION_SPLIT_PREFIXES =
  '(?:v4:|dynamic:|optional_do:|scoped_|create_token|add_counters|pump_eot|pump_until_eot|grant_|draw|gain_life|lose_life|deal_damage|destroy|exile|bounce|ramp_basic_land|search_library|reanimate|return_|scry|surveil|mill|discard|tap|untap|sacrifice|blink|goad|explore|connive|amass|proliferate|populate|become_monarch|extra_turn|counter_)';

function splitPlusActions(expr: string): string[] {
  const re = new RegExp(`\\+(?=${KNOWN_ACTION_SPLIT_PREFIXES})`, 'gi');
  return expr.split(re).map((s) => s.trim()).filter(Boolean);
}

function resolvePlayersForScope(
  state: GameState,
  controllerId: string,
  scope: string,
  targets: TargetRef[],
  preferOpponentForTargetPlayer = false
): PlayerState[] {
  const s = scope.toLowerCase();
  const controller = state.players.find((p) => p.id === controllerId && !p.eliminated);
  if (s === 'self' || s === 'self_player' || s === 'you') {
    return controller ? [controller] : [];
  }
  if (s === 'each_opponent' || s === 'an_opponent' || s === 'opponents' || s === 'opp') {
    return state.players.filter((p) => p.id !== controllerId && !p.eliminated);
  }
  if (s === 'each_other_player') {
    return state.players.filter((p) => p.id !== controllerId && !p.eliminated);
  }
  if (s === 'each_player' || s === 'each' || s === 'all' || s === 'all_players') {
    return state.players.filter((p) => !p.eliminated);
  }
  if (s === 'target_opponent' || s === 'another_target_player' || s === 'defending_player') {
    const opp = findTargetPlayer(state, targets, controllerId, true);
    return opp ? [opp] : [];
  }
  if (s === 'that_player' || s === 'its_controller' || s === 'its_owner') {
    // Contextual player references ("that player", "its controller", "its owner") MUST resolve ONLY to an explicit living player target (never redirect to another opponent/self after elimination!)
    for (const ref of targets) {
      if (ref.type === 'player') {
        const p = state.players.find((pl) => pl.id === ref.playerId && !pl.eliminated);
        if (p) return [p];
      }
    }
    return [];
  }
  if (s === 'target_player' || s === 'chosen_player') {
    const tgt = findTargetPlayer(state, targets, controllerId, preferOpponentForTargetPlayer);
    return tgt ? [tgt] : [];
  }
  if (s === 'active_player' || s === 'attacking_player') {
    const active = state.players[state.activePlayerIndex];
    return active && !active.eliminated ? [active] : [];
  }
  return controller ? [controller] : [];
}

function matchesPermanentFilter(
  state: GameState,
  inst: CardInstance,
  controllerId: string,
  sourceInstanceId: string,
  rawFilter: string,
  xValue?: number,
  precomputedLayerMap?: Record<string, ComputedCardCharacteristics> | null,
  batchCacheKey?: object | null
): boolean {
  if (inst.zone !== 'battlefield' || isPhasedOut(inst)) return false;
  const f = rawFilter.toLowerCase();
  const card = inst.card;

  if (f === 'self' || f === 'self_card') return inst.instanceId === sourceInstanceId;
  if (f.includes('other') && inst.instanceId === sourceInstanceId) return false;

  // Controller qualifiers (handles `own_creatures`, `other_own_creatures`, `opp_creatures`, `target_opp_creature`, etc.)
  if (
    f.includes('you_dont_control') ||
    f.includes('opponent_controls') ||
    f.includes('opponents_control') ||
    /(?:^|_)opp(?:_|$)/.test(f)
  ) {
    if (inst.controllerId === controllerId) return false;
  } else if (f.includes('you_control') || /(?:^|_)own(?:_|$)/.test(f)) {
    if (inst.controllerId !== controllerId) return false;
  }

  const charsNow =
    precomputedLayerMap !== undefined
      ? (precomputedLayerMap?.[inst.instanceId] ?? null)
      : hasActiveLayerEffects(state, inst.instanceId)
        ? evaluateCardCharacteristics(state, inst.instanceId)
        : null;
  const isCreaNow = charsNow ? charsNow.isCreature : isActiveCreature(inst, state.turnNumber);
  const isArtNow = charsNow ? charsNow.isArtifact : (!inst.faceDown && isArtifact(card));
  const isEnchNow = charsNow ? charsNow.isEnchantment : (!inst.faceDown && isEnchantment(card));
  const isPwNow = charsNow ? charsNow.isPlaneswalker : isActivePlaneswalker(inst);
  const isLandNow = charsNow ? charsNow.isLand : (!inst.faceDown && isLand(card));

  // Negated qualifiers
  if (f.includes('nonland') && isLandNow) return false;
  if (f.includes('nonbasic') && isBasicLand(card)) return false;
  if (f.includes('nontoken') && inst.isToken) return false;
  if (f.includes('noncreature') && isCreaNow) return false;
  if (f.includes('nonartifact') && isArtNow) return false;
  if (f.includes('nonenchantment') && isEnchNow) return false;
  if (f.includes('nonlegendary') && isLegendary(card)) return false;
  if (f.includes('nonwhite') && card.colors.includes('W')) return false;
  if (f.includes('nonblue') && card.colors.includes('U')) return false;
  if (f.includes('nonblack') && card.colors.includes('B')) return false;
  if (f.includes('nonred') && card.colors.includes('R')) return false;
  if (f.includes('nongreen') && card.colors.includes('G')) return false;

  // State qualifiers
  if (/\btapped\b/.test(f.replace(/_/g, ' ')) && !f.includes('untapped') && !inst.tapped) return false;
  if (f.includes('untapped') && inst.tapped) return false;
  if (f.includes('attacking') && !state.combat.attackers.some((a) => a.attackerId === inst.instanceId)) {
    return false;
  }
  if (f.includes('blocking') && !state.combat.blockers.some((b) => b.blockerId === inst.instanceId)) {
    return false;
  }
  if (f.includes('legendary') && !f.includes('nonlegendary') && !isLegendary(card)) return false;
  if (f.includes('multicolored') && card.colors.length < 2) return false;
  if (f.includes('colorless') && card.colors.length > 0) return false;

  // Stat filters (`power_gte_4`, `power_lte_2`, `toughness_lte_3`, `mv_lte_3`, `mv_gte_4`, `mana_value_x`)
  const statMatch = f.match(/(power|toughness|mv)_(gte|lte)_(\d+)/);
  if (statMatch) {
    const field = statMatch[1];
    const cmp = statMatch[2];
    const bound = parseInt(statMatch[3], 10);
    const pt = getEffectivePowerToughness(state, inst.instanceId, precomputedLayerMap, batchCacheKey);
    const val = field === 'mv' ? card.cmc : field === 'power' ? (pt?.power ?? 0) : (pt?.toughness ?? 0);
    if (cmp === 'gte' && val < bound) return false;
    if (cmp === 'lte' && val > bound) return false;
  }
  if (
    /with_mana_value_x_or_less|mana_value_x_or_less|mv_lte_x|with_mana_value_x(?:\b|_|$)|with_power_x_or_less|power_x_or_less|power_lte_x|with_power_x(?:\b|_|$)|with_toughness_x_or_less|toughness_x_or_less|toughness_lte_x|with_toughness_x(?:\b|_|$)/.test(
      f
    )
  ) {
    const xBound = xValue ?? 0;
    const effMv = inst.faceDown ? 0 : Math.max(0, card.cmc ?? 0);
    if (/with_mana_value_x_or_less|mana_value_x_or_less|mv_lte_x/.test(f)) {
      if (effMv > xBound) return false;
    } else if (/with_mana_value_x(?:\b|_|$)/.test(f)) {
      if (effMv !== xBound) return false;
    }
    if (/with_power_x_or_less|power_x_or_less|power_lte_x/.test(f)) {
      const pt = getEffectivePowerToughness(state, inst.instanceId);
      if ((pt?.power ?? 0) > xBound) return false;
    } else if (/with_power_x(?:\b|_|$)/.test(f)) {
      const pt = getEffectivePowerToughness(state, inst.instanceId);
      if ((pt?.power ?? 0) !== xBound) return false;
    }
    if (/with_toughness_x_or_less|toughness_x_or_less|toughness_lte_x/.test(f)) {
      const pt = getEffectivePowerToughness(state, inst.instanceId);
      if ((pt?.toughness ?? 0) > xBound) return false;
    } else if (/with_toughness_x(?:\b|_|$)/.test(f)) {
      const pt = getEffectivePowerToughness(state, inst.instanceId);
      if ((pt?.toughness ?? 0) !== xBound) return false;
    }
  }
  if (f.includes('number_of_cards_in_its_controllers_graveyard')) {
    const ctrlGySize = (state.zones.graveyards[inst.controllerId] ?? []).length;
    if (card.cmc > ctrlGySize) return false;
  }

  // Keyword filters (`with_flying`, `without_flying`)
  const withoutKw = f.match(/without_([a-z]+)/);
  if (withoutKw) {
    if (hasKeyword(getEffectiveKeywords(state, inst.instanceId, precomputedLayerMap, batchCacheKey), withoutKw[1])) return false;
  }
  const withKw = f.match(/with_(flying|trample|haste|deathtouch|lifelink|vigilance|reach|defender|menace|indestructible|hexproof)/);
  if (withKw) {
    if (!hasKeyword(getEffectiveKeywords(state, inst.instanceId, precomputedLayerMap, batchCacheKey), withKw[1])) return false;
  }

  // Excluded subtype clause (`that_isnt_a_<sub1>_<sub2>_or_<subN>`, e.g. Summon: Leviathan)
  const isntMatch = f.match(/that_isnt_(?:an?_)?(.+)$/);
  if (isntMatch) {
    const excludedSubs = isntMatch[1]
      .split(/_or_|_/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2 && s !== 'a' && s !== 'an' && s !== 'or');
    for (const sub of excludedSubs) {
      if (hasSubtype(card, sub, state, inst.controllerId)) {
        return false;
      }
    }
  }

  // Tribal filter (`tribe_<subtype>`, e.g. `tribe_dragon`, `own_tribe_wolf`, `other_own_tribe_elf`)
  const tribeMatch = f.match(/(?:^|_)tribe_([a-z]+)/);
  if (tribeMatch) {
    if (!hasSubtype(card, tribeMatch[1], state, controllerId)) return false;
  }

  // Positive card types (OR-ed together if compound like `artifact_or_enchantment`)
  const stripped = f
    .replace(/that_isnt_.+$/, '')
    .replace(/(?:^|_)tribe_[a-z]+/g, '')
    .replace(/nonland/g, '')
    .replace(/nonbasic/g, '')
    .replace(/nontoken/g, '')
    .replace(/noncreature/g, '')
    .replace(/nonartifact/g, '')
    .replace(/nonenchantment/g, '');

  const typeChecks: boolean[] = [];
  if (stripped.includes('creature')) typeChecks.push(isCreaNow);
  if (stripped.includes('artifact')) typeChecks.push(isArtNow);
  if (stripped.includes('enchantment')) typeChecks.push(isEnchNow);
  if (stripped.includes('planeswalker')) typeChecks.push(isPwNow);
  if (stripped.includes('land')) typeChecks.push(isLandNow);
  if (stripped.includes('equipment')) typeChecks.push(card.typeLine.toLowerCase().includes('equipment'));
  if (stripped.includes('aura')) typeChecks.push(card.typeLine.toLowerCase().includes('aura'));

  if (typeChecks.length > 0) {
    return typeChecks.some(Boolean);
  }
  return true;
}

function findTargetPermanentForFilter(
  state: GameState,
  targets: TargetRef[],
  controllerId: string,
  sourceInstanceId: string,
  filter: string,
  preferOpponent = true,
  xValue?: number,
  optionalNoSelfHarm = false,
  excludeSelf = false,
  preferTappedState?: 'tapped' | 'untapped'
): CardInstance | null {
  // 1. Honor explicit legal target first (hoist layerMap & batchCacheKey ONCE — prevents O(N^3) on big boards!)
  const layerMap = hasActiveLayerEffects(state)
    ? evaluateContinuousEffects(state, { battlefieldOnly: true })
    : null;
  const filterBatchKey = {};
  for (const ref of targets) {
    if (ref.type !== 'card') continue;
    const c = state.cards[ref.instanceId];
    if (!c || c.zone !== 'battlefield') continue;
    if (!matchesPermanentFilter(state, c, controllerId, sourceInstanceId, filter, xValue, layerMap, filterBatchKey)) continue;
    if (!canTargetPermanent(state, c.instanceId, controllerId, layerMap, filterBatchKey)) continue;
    return c;
  }
  // If an explicit card target WAS provided by caller but failed the filter (e.g. Stolen by the Fae X=2 targeting MV 7),
  // do NOT silently retarget a different permanent!
  if (targets.some((t) => t.type === 'card')) {
    return null;
  }
  // 2. Deterministic fallback (prefer opponent's permanent for removal, own for buffs, tapped for untap, untapped for tap)
  const candidates: CardInstance[] = [];
  for (const id of state.zones.battlefield) {
    const c = state.cards[id];
    if (!c) continue;
    if (excludeSelf && c.instanceId === sourceInstanceId) continue;
    if (!matchesPermanentFilter(state, c, controllerId, sourceInstanceId, filter, xValue, layerMap, filterBatchKey)) continue;
    if (!canTargetPermanent(state, c.instanceId, controllerId, layerMap, filterBatchKey)) continue;
    candidates.push(c);
  }
  if (candidates.length === 0) return null;
  const matchesTapPref = (c: CardInstance): boolean =>
    preferTappedState === 'tapped' ? c.tapped : preferTappedState === 'untapped' ? !c.tapped : true;
  if (preferOpponent) {
    if (preferTappedState) {
      const oppPref = candidates.find((c) => c.controllerId !== controllerId && matchesTapPref(c));
      if (oppPref) return oppPref;
    }
    const oppPick = candidates.find((c) => c.controllerId !== controllerId);
    if (oppPick) return oppPick;
    // Never auto-destroy/bounce/exile YOUR OWN permanent on optional ("you may" / "up to one") triggers!
    if (optionalNoSelfHarm) return null;
    if (preferTappedState) {
      const anyPref = candidates.find(matchesTapPref);
      if (anyPref) return anyPref;
    }
    return candidates[0];
  }
  if (preferTappedState) {
    const ownPref = candidates.find((c) => c.controllerId === controllerId && matchesTapPref(c));
    if (ownPref) return ownPref;
  }
  const ownAny = candidates.find((c) => c.controllerId === controllerId);
  if (ownAny) return ownAny;
  if (optionalNoSelfHarm) return null;
  if (preferTappedState) {
    const anyPref = candidates.find(matchesTapPref);
    if (anyPref) return anyPref;
  }
  return candidates[0];
}

function isMassSelector(filter: string): boolean {
  const f = filter.toLowerCase();
  if (f.startsWith('target_') || f.startsWith('another_target_') || f.startsWith('up_to_')) {
    return false;
  }
  if (f.startsWith('all_') || f.startsWith('each_') || f === 'all') {
    return true;
  }
  // Distinguish plural mass scopes (`own_creatures`, `other_own_creatures`, `own_all`, `own_nonland`, `opp_creatures`)
  // from singular scopes (`own_creature`, `own_permanent`, `opp_creature`, `other_own_creature`)!
  if (
    f.endsWith('s') ||
    f.endsWith('_all') ||
    f.endsWith('_nonland')
  ) {
    return (
      f.startsWith('own_') ||
      f.startsWith('opp_') ||
      f.startsWith('other_') ||
      f.includes('creatures') ||
      f.includes('permanents') ||
      f.includes('artifacts') ||
      f.includes('enchantments') ||
      f.includes('lands')
    );
  }
  return false;
}

// ============================================================================
// 5. Core Runtime Primitives (Tokens, Damage, Life, Counters, Discover, Venture, Ring, Manifest, DFC)
// ============================================================================

function nextDynTokenId(state: GameState, salt = 0): string {
  let n = salt;
  let candidate = `tok_dyn_${state.actionSequence}_${state.turnNumber}_${Object.keys(state.cards).length}_${n}`;
  while (state.cards[candidate]) {
    n += 1;
    candidate = `tok_dyn_${state.actionSequence}_${state.turnNumber}_${Object.keys(state.cards).length}_${n}`;
  }
  return candidate;
}

function spawnDynamicTokens(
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
    tapped?: boolean;
    oracleText?: string;
    attachSourceId?: string;
    exileAtEndStep?: boolean;
    cantBlock?: boolean;
  },
  events: string[],
  cb: DynamicRuntimeCallbacks
): string[] {
  const createdIds: string[] = [];
  if (spec.count <= 0) return createdIds;
  const isCreatureTok = spec.typeLine.toLowerCase().includes('creature');
  const rep = applyTokenReplacements(state, controllerId, spec.count, {
    isCreatureToken: isCreatureTok,
    tokenName: spec.name,
  });
  const esixCopy = rep.replaceWithCopyOf;
  for (let i = 0; i < rep.finalCount; i++) {
    const id = nextDynId(state, 'dtok', i);
    const inst = createTokenCardInstance({
      instanceId: id,
      controllerId,
      name: esixCopy ? esixCopy.name : spec.name,
      power: esixCopy ? esixCopy.power : spec.power,
      toughness: esixCopy ? esixCopy.toughness : spec.toughness,
      colors: esixCopy ? esixCopy.colors : spec.colors,
      typeLine: esixCopy ? esixCopy.typeLine : spec.typeLine,
      keywords: esixCopy ? esixCopy.keywords : spec.keywords,
      tapped: spec.tapped,
      turnNumber: state.turnNumber,
    });
    if (esixCopy) {
      if (esixCopy.oracleText !== undefined) {
        inst.card = { ...inst.card, oracleText: esixCopy.oracleText };
      }
    } else if (spec.oracleText) {
      inst.card = { ...inst.card, oracleText: spec.oracleText };
    } else if (spec.cantBlock) {
      inst.card = { ...inst.card, oracleText: "This token can't block." };
    }
    if (spec.exileAtEndStep) {
      setInternalTag(inst, 'exile_at_end_step', String(state.turnNumber));
    }
    if (spec.cantBlock) {
      setInternalTag(inst, 'cant_block', '1');
    }
    state.cards[id] = inst;
    state.zones.battlefield.push(id);
    if (i === 0 && spec.attachSourceId) {
      const attachSrc = state.cards[spec.attachSourceId];
      if (attachSrc && attachSrc.zone === 'battlefield') {
        attachSrc.attachedTo = id;
      }
    }
    createdIds.push(id);
  }
  if (rep.finalCount > 0) {
    recordTokensCreatedThisTurn(state, controllerId, rep.finalCount);
  }
  const extraEntries: Array<{ id: string; controllerId: string }> = [];
  if (rep.extraTokens) {
    for (const extra of rep.extraTokens) {
      for (let ei = 0; ei < extra.count; ei++) {
        const extraId = nextDynId(state, 'dtokx', rep.finalCount + ei + 1);
        state.cards[extraId] = createTokenCardInstance({
          instanceId: extraId,
          controllerId: extra.controllerId,
          name: extra.name,
          power: extra.power,
          toughness: extra.toughness,
          colors: extra.colors,
          typeLine: extra.typeLine,
          turnNumber: state.turnNumber,
        });
        state.zones.battlefield.push(extraId);
        createdIds.push(extraId);
        extraEntries.push({ id: extraId, controllerId: extra.controllerId });
      }
      if (extra.count > 0) {
        recordTokensCreatedThisTurn(state, extra.controllerId, extra.count);
      }
    }
  }
  // CR 603.6a: Fire ETB triggers AFTER all simultaneous tokens have entered the battlefield
  for (let i = 0; i < rep.finalCount; i++) {
    cb.fireTrigger(state, 'etb', { sourceInstanceId: createdIds[i], actorPlayerId: controllerId }, events);
  }
  for (const extraEntry of extraEntries) {
    cb.fireTrigger(state, 'etb', { sourceInstanceId: extraEntry.id, actorPlayerId: extraEntry.controllerId }, events);
  }
  return createdIds;
}

function applyDynamicReflectedDamage(
  state: GameState,
  initialRefl: NonNullable<ReturnType<typeof applyDamageReplacements>['reflectedDamage']>,
  events: string[],
  cb: DynamicRuntimeCallbacks
): void {
  let curRefl: typeof initialRefl | undefined = initialRefl;
  for (let depth = 0; curRefl && depth < 4; depth++) {
    if (curRefl.amount <= 0) break;
    if (curRefl.targetCreatureId) {
      const reflCrea = state.cards[curRefl.targetCreatureId];
      if (!reflCrea || reflCrea.zone !== 'battlefield' || isPhasedOut(reflCrea)) break;
      const reflDmgRep = applyDamageReplacements(
        state,
        curRefl.sourceInstanceId ?? null,
        { kind: 'creature', id: reflCrea.instanceId },
        curRefl.amount,
        false,
        true
      );
      if (!reflDmgRep.prevented && reflDmgRep.finalAmount > 0) {
        reflCrea.damageMarked += reflDmgRep.finalAmount;
        const rMsg = `${curRefl.sourceName} prevents ${curRefl.amount} damage and deals ${reflDmgRep.finalAmount} damage to ${reflCrea.card.name}.`;
        events.push(rMsg);
        appendLog(state, 'damage', rMsg, { actorPlayerId: curRefl.controllerId, cardName: curRefl.sourceName });
      }
      break;
    }
    if (!curRefl.targetPlayerId) break;
    const reflTarget = state.players.find((p) => p.id === curRefl!.targetPlayerId && !p.eliminated);
    if (!reflTarget) break;
    const reflDmgRep = applyDamageReplacements(
      state,
      curRefl.sourceInstanceId ?? null,
      { kind: 'player', id: reflTarget.id },
      curRefl.amount,
      false,
      depth >= 3
    );
    if (reflDmgRep.reflectedDamage) {
      const nextRefl = reflDmgRep.reflectedDamage;
      const chainMsg = `${nextRefl.sourceName} prevents ${nextRefl.amount} damage from ${curRefl.sourceName} and reflects it.`;
      events.push(chainMsg);
      appendLog(state, 'damage', chainMsg, { actorPlayerId: nextRefl.controllerId, cardName: nextRefl.sourceName });
      curRefl = nextRefl;
      continue;
    }
    if (!reflDmgRep.prevented && reflDmgRep.finalAmount > 0) {
      const reflLife = applyLifeChangeReplacements(state, reflTarget.id, -reflDmgRep.finalAmount);
      if (!reflLife.blocked && reflLife.finalDelta !== 0) {
        reflTarget.life += reflLife.finalDelta;
        recordTurnLifeChange(state, reflTarget.id, reflLife.finalDelta);
        if (reflLife.finalDelta < 0) {
          emitTrigger(cb, state, 'lose_life', { actorPlayerId: reflTarget.id, xValue: Math.abs(reflLife.finalDelta) }, events);
        }
      }
      const rMsg = `${curRefl.sourceName} prevents ${curRefl.amount} damage and deals ${reflDmgRep.finalAmount} damage to ${reflTarget.name} (life: ${reflTarget.life}).`;
      events.push(rMsg);
      appendLog(state, 'damage', rMsg, { actorPlayerId: curRefl.controllerId, cardName: curRefl.sourceName });
    }
    break;
  }
}

function applyDynamicNoMercyAndDissipation(
  state: GameState,
  sourceInstanceId: string | null,
  damagedPlayerId: string,
  events: string[],
  cb: DynamicRuntimeCallbacks
): void {
  if (!sourceInstanceId) return;
  const srcPerm = state.cards[sourceInstanceId];
  if (!srcPerm || srcPerm.zone !== 'battlefield' || isPhasedOut(srcPerm)) return;
  const hasCandidate = state.zones.battlefield.some((id) => {
    const p = state.cards[id];
    if (!p || isPhasedOut(p) || p.faceDown || p.controllerId !== damagedPlayerId) return false;
    const n = p.card.name.trim().toLowerCase();
    return n === 'no mercy' || n === 'dissipation field';
  });
  if (!hasCandidate) return;
  const lm = evaluateContinuousEffects(state, { battlefieldOnly: true });
  let hasNoMercy = false;
  let hasDissipation = false;
  for (const id of state.zones.battlefield) {
    const p = state.cards[id];
    if (!p || isPhasedOut(p) || p.faceDown || p.controllerId !== damagedPlayerId) continue;
    if (lm[id]?.abilitiesRemoved) continue;
    const n = (lm[id]?.activeName ?? p.card.name).trim().toLowerCase();
    if (n === 'no mercy') hasNoMercy = true;
    if (n === 'dissipation field') hasDissipation = true;
  }
  const srcIsCrea = lm[srcPerm.instanceId] ? lm[srcPerm.instanceId].isCreature : isActiveCreature(srcPerm, state.turnNumber);
  if (hasNoMercy && srcIsCrea && srcPerm.zone === 'battlefield') {
    const kws = getEffectiveKeywords(state, srcPerm.instanceId, lm);
    if (
      !hasKeyword(kws, 'indestructible') &&
      !tryApplyUmbraArmor(
        state,
        srcPerm.instanceId,
        events,
        (deadId, deadCtrl, prevFace) =>
          emitTrigger(
            cb,
            state,
            'dies',
            {
              sourceInstanceId: deadId,
              actorPlayerId: deadCtrl,
              previousActiveFaceIndex: prevFace,
              destroyedByPlayerId: damagedPlayerId,
            },
            events
          ),
        lm
      )
    ) {
      moveCardToZone(state, srcPerm.instanceId, 'graveyard', {
        events,
        onDied: (deadId, deadCtrl, prevFace) =>
          emitTrigger(
            cb,
            state,
            'dies',
            {
              sourceInstanceId: deadId,
              actorPlayerId: deadCtrl,
              previousActiveFaceIndex: prevFace,
              destroyedByPlayerId: damagedPlayerId,
            },
            events
          ),
      });
      events.push(`No Mercy destroys ${srcPerm.card.name}.`);
    }
  }
  if (hasDissipation && srcPerm.zone === 'battlefield') {
    moveCardToZone(state, srcPerm.instanceId, 'hand', { events });
    events.push(`Dissipation Field returns ${srcPerm.card.name} to its owner's hand.`);
  }
}

export function handleNoncombatCreatureDamageHooks(
  state: GameState,
  damagedInst: CardInstance,
  amount: number,
  events: string[],
  cb: DynamicRuntimeCallbacks
): void {
  if (amount <= 0 || damagedInst.zone !== 'battlefield' || damagedInst.faceDown) return;
  fireF2CreatureDamagedHooks(state, damagedInst, amount, events);
  const low = damagedInst.card.name.trim().toLowerCase();
  if (low !== 'stuffy doll' && low !== 'apex altisaur') return;
  if (hasActiveLayerEffects(state, damagedInst.instanceId)) {
    const lm = evaluateContinuousEffects(state, { battlefieldOnly: true });
    if (lm[damagedInst.instanceId]?.abilitiesRemoved) return;
  }
  if (low === 'stuffy doll') {
    const chosenPid =
      getInternalTagValue(damagedInst, 'chosen_player') ??
      state.players.find((p) => p.id !== damagedInst.controllerId && !p.eliminated)?.id;
    const chosenPlayer = chosenPid ? state.players.find((p) => p.id === chosenPid && !p.eliminated) : null;
    if (chosenPlayer) {
      dealDamageToPlayer(state, damagedInst.instanceId, damagedInst.controllerId, chosenPlayer, amount, events, cb);
      events.push(`Stuffy Doll deals ${amount} damage to ${chosenPlayer.name}.`);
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
        abilityText: 'Enrage — Whenever Apex Altisaur is dealt damage, it fights up to one target creature you don\'t control.',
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

function dealDamageToCreatureOrPlaneswalker(
  state: GameState,
  sourceInstanceId: string | null,
  controllerId: string,
  target: CardInstance,
  amount: number,
  events: string[],
  cb: DynamicRuntimeCallbacks,
  sourceCard?: CardData | null
): number {
  if (amount <= 0 || target.zone !== 'battlefield' || isPhasedOut(target)) return 0;
  const src = sourceInstanceId ? state.cards[sourceInstanceId] : undefined;
  const srcKws = src ? getEffectiveKeywords(state, src.instanceId) : [];
  const hasDT = hasKeyword(srcKws, 'deathtouch');
  const hasLL = hasKeyword(srcKws, 'lifelink');

  const dmgChars = hasActiveLayerEffects(state, target.instanceId)
    ? evaluateCardCharacteristics(state, target.instanceId)
    : null;
  const targetIsPw = dmgChars ? dmgChars.isPlaneswalker : isActivePlaneswalker(target);
  const targetIsCrea = dmgChars ? dmgChars.isCreature : isActiveCreature(target, state.turnNumber);

  const rep = applyDamageReplacements(
    state,
    sourceInstanceId,
    { kind: 'creature', id: target.instanceId },
    amount,
    false,
    false,
    sourceCard
  );
  if (rep.reflectedDamage) {
    applyDynamicReflectedDamage(state, rep.reflectedDamage, events, cb);
  }
  if (rep.vigorTargetId && rep.vigorCounterCount && rep.vigorCounterCount > 0) {
    const vTarget = state.cards[rep.vigorTargetId];
    if (vTarget && vTarget.zone === 'battlefield') {
      applyCountersToPermanent(state, vTarget, '+1/+1', rep.vigorCounterCount, vTarget.controllerId, cb, events);
      events.push(`Vigor prevents ${rep.vigorCounterCount} damage to ${vTarget.card.name} and adds +1/+1 counters.`);
    }
    return 0;
  }
  if (rep.prevented || rep.finalAmount <= 0) return 0;

  if (rep.redirectToCreatureId && state.cards[rep.redirectToCreatureId]?.zone === 'battlefield') {
    const redir = state.cards[rep.redirectToCreatureId];
    redir.damageMarked += rep.finalAmount;
    recordCreatureDamagedBySource(state, redir, sourceInstanceId ?? undefined);
    if (hasDT) setInternalTag(redir, 'deathtouch_damaged', '1');
    if (hasLL) applyLifeDelta(state, controllerId, rep.finalAmount, events, cb);
    handleNoncombatCreatureDamageHooks(state, redir, rep.finalAmount, events, cb);
    return rep.finalAmount;
  }

  if (targetIsPw) {
    damagePlaneswalker(state, target.instanceId, rep.finalAmount, events);
    if (targetIsCrea) {
      target.damageMarked += rep.finalAmount;
      recordCreatureDamagedBySource(state, target, sourceInstanceId ?? undefined);
      if (hasDT) setInternalTag(target, 'deathtouch_damaged', '1');
    }
    if (hasLL) {
      applyLifeDelta(state, controllerId, rep.finalAmount, events, cb);
    }
    if (sourceInstanceId) cb.onSpiritLinkDamage?.(state, sourceInstanceId, rep.finalAmount, events);
    return rep.finalAmount;
  }

  target.damageMarked += rep.finalAmount;
  recordCreatureDamagedBySource(state, target, sourceInstanceId ?? undefined);
  if (hasDT) setInternalTag(target, 'deathtouch_damaged', '1');
  if (hasLL) applyLifeDelta(state, controllerId, rep.finalAmount, events, cb);
  if (sourceInstanceId) cb.onSpiritLinkDamage?.(state, sourceInstanceId, rep.finalAmount, events);
  handleNoncombatCreatureDamageHooks(state, target, rep.finalAmount, events, cb);
  return rep.finalAmount;
}

function dealDamageToPlayer(
  state: GameState,
  sourceInstanceId: string | null,
  controllerId: string,
  targetPlayer: PlayerState,
  amount: number,
  events: string[],
  cb: DynamicRuntimeCallbacks
): number {
  if (amount <= 0 || targetPlayer.eliminated) return 0;
  const src = sourceInstanceId ? state.cards[sourceInstanceId] : undefined;
  const srcKws = src ? getEffectiveKeywords(state, src.instanceId) : [];
  const hasDT = hasKeyword(srcKws, 'deathtouch');
  const hasLL = hasKeyword(srcKws, 'lifelink');

  const rep = applyDamageReplacements(
    state,
    sourceInstanceId,
    { kind: 'player', id: targetPlayer.id },
    amount,
    false
  );
  if (rep.vigorTargetId && rep.vigorCounterCount && rep.vigorCounterCount > 0) {
    const vTarget = state.cards[rep.vigorTargetId];
    if (vTarget && vTarget.zone === 'battlefield') {
      applyCountersToPermanent(state, vTarget, '+1/+1', rep.vigorCounterCount, vTarget.controllerId, cb, events);
      events.push(`Vigor prevents ${rep.vigorCounterCount} damage to ${vTarget.card.name} and adds +1/+1 counters.`);
    }
    return 0;
  }
  if (rep.reflectedDamage) {
    applyDynamicReflectedDamage(state, rep.reflectedDamage, events, cb);
  }
  if (rep.nineLivesId) {
    cb.onNineLivesPrevent?.(state, rep.nineLivesId, events);
  }
  if (rep.prevented || rep.finalAmount <= 0) return 0;
  if (rep.redirectToCreatureId && state.cards[rep.redirectToCreatureId]?.zone === 'battlefield') {
    const redir = state.cards[rep.redirectToCreatureId];
    redir.damageMarked += rep.finalAmount;
    recordCreatureDamagedBySource(state, redir, sourceInstanceId ?? undefined);
    if (hasDT) setInternalTag(redir, 'deathtouch_damaged', '1');
    if (hasLL) applyLifeDelta(state, controllerId, rep.finalAmount, events, cb);
    if (sourceInstanceId) cb.onSpiritLinkDamage?.(state, sourceInstanceId, rep.finalAmount, events);
    handleNoncombatCreatureDamageHooks(state, redir, rep.finalAmount, events, cb);
    return rep.finalAmount;
  }
  const lifeRep = applyLifeChangeReplacements(state, targetPlayer.id, -rep.finalAmount);
  if (!lifeRep.blocked) {
    targetPlayer.life += lifeRep.finalDelta;
    recordTurnLifeChange(state, targetPlayer.id, lifeRep.finalDelta);
    if (lifeRep.finalDelta < 0) {
      emitTrigger(cb, state, 'lose_life', { actorPlayerId: targetPlayer.id, xValue: Math.abs(lifeRep.finalDelta) }, events);
    }
  }
  if (hasLL) applyLifeDelta(state, controllerId, rep.finalAmount, events, cb);
  if (sourceInstanceId) cb.onSpiritLinkDamage?.(state, sourceInstanceId, rep.finalAmount, events);
  cb.onSunDropletDamage?.(state, targetPlayer.id, rep.finalAmount, events);
  applyDynamicNoMercyAndDissipation(state, sourceInstanceId, targetPlayer.id, events, cb);
  recordNoncombatDamageToOpponent(state, controllerId, targetPlayer.id, rep.finalAmount, events);
  return rep.finalAmount;
}

function applyLifeDelta(
  state: GameState,
  playerId: string,
  delta: number,
  events: string[],
  cb: DynamicRuntimeCallbacks
): number {
  if (delta === 0) return 0;
  const player = state.players.find((p) => p.id === playerId && !p.eliminated);
  if (!player) return 0;
  const rep = applyLifeChangeReplacements(state, playerId, delta);
  if (rep.blocked || rep.finalDelta === 0) return 0;
  player.life += rep.finalDelta;
  recordTurnLifeChange(state, playerId, rep.finalDelta);
  if (rep.finalDelta > 0) {
    recordLifeGainedThisTurn(state, playerId, rep.finalDelta);
    cb.fireTrigger(state, 'gain_life', { actorPlayerId: playerId, xValue: rep.finalDelta }, events);
  } else if (rep.finalDelta < 0) {
    emitTrigger(cb, state, 'lose_life', { actorPlayerId: playerId, xValue: Math.abs(rep.finalDelta) }, events);
  }
  return rep.finalDelta;
}

function applyCountersToPermanent(
  state: GameState,
  target: CardInstance,
  counterType: string,
  amount: number,
  actingPlayerId: string,
  cb?: DynamicRuntimeCallbacks,
  events?: string[]
): number {
  if (amount === 0 || target.zone !== 'battlefield' || isPhasedOut(target)) return 0;
  const normalized = counterType.replace(/_/g, ' ');
  if (amount < 0) {
    const cur = target.counters[normalized] ?? 0;
    const removed = Math.min(cur, Math.abs(amount));
    const next = cur - removed;
    if (next <= 0) delete target.counters[normalized];
    else target.counters[normalized] = next;
    return -removed;
  }
  const rep = applyCounterReplacements(state, target.instanceId, normalized, amount, 'effect', {
    actingPlayerId,
  });
  if (rep.finalAmount > 0) {
    target.counters[normalized] = (target.counters[normalized] ?? 0) + rep.finalAmount;
    if (cb && events) {
      emitTrigger(
        cb,
        state,
        'counters_put',
        {
          sourceInstanceId: target.instanceId,
          actorPlayerId: actingPlayerId,
          counterType: normalized,
          counterAmount: rep.finalAmount,
          xValue: rep.finalAmount,
        },
        events
      );
    }
  }
  return rep.finalAmount;
}

/** CR 707.2: Create a token copy of a permanent on the battlefield. */
function executeTokenCopy(
  state: GameState,
  controllerId: string,
  stackItem: StackItem,
  scope: string,
  flags: string[],
  events: string[],
  cb: DynamicRuntimeCallbacks
): void {
  const nonlegendary = flags.includes('nonlegendary');
  const haste = flags.includes('haste');
  const tapped = flags.includes('tapped');
  const exileEoc = flags.includes('exile_eoc');
  const toOpponent = flags.includes('to_opponent');
  const otherPlayerDrawIfOpp = flags.includes('other_player_draw_if_opp');
  const allowSelf = flags.includes('allow_self');
  const zombie33 = flags.includes('zombie_3_3');
  let count = 1;
  for (const fl of flags) {
    const cm = fl.match(/^count=(\d+|x|[a-z0-9_]+)$/i);
    if (cm) count = Math.max(1, evaluateDynamicMetric(state, controllerId, cm[1], stackItem));
    else if (/^\d+$/.test(fl)) count = Math.max(1, parseInt(fl, 10));
  }

  let recipientId = controllerId;
  if (toOpponent && !otherPlayerDrawIfOpp) {
    const opp = state.players.find((p) => p.id !== controllerId && !p.eliminated);
    if (!opp) return;
    recipientId = opp.id;
  }

  let source: CardInstance | null = null;
  if (scope === 'gy_non_aura_enchantment' || scope === 'gy_permanent') {
    // Exiles a matching card from controller's graveyard and creates a token copy of THAT exiled card
    // (e.g. Anikthea, Hand of Erebos; Sin, Spira's Punishment — never clones self on an empty graveyard!).
    const gyIds = [...(state.zones.graveyards[controllerId] ?? [])];
    const matchId = gyIds.find((id) => {
      const c = state.cards[id];
      if (!c) return false;
      if (scope === 'gy_non_aura_enchantment') {
        return isEnchantment(c.card) && !isAura(c.card);
      }
      return isPermanentCard(c.card);
    });
    if (!matchId) return;
    const matchCard = state.cards[matchId];
    if (!matchCard) return;
    moveCardToZone(state, matchId, 'exile', { events });
    source = matchCard;
  } else if (scope === 'self') {
    source = state.cards[stackItem.sourceInstanceId] ?? null;
  } else if (scope === 'any_token') {
    for (const ref of stackItem.targets) {
      if (ref.type !== 'card') continue;
      const tgt = state.cards[ref.instanceId];
      if (tgt && tgt.zone === 'battlefield' && !isPhasedOut(tgt) && tgt.isToken) {
        source = tgt;
        break;
      }
    }
    if (!source) {
      for (let i = state.zones.battlefield.length - 1; i >= 0; i--) {
        const c = state.cards[state.zones.battlefield[i]];
        if (c && !isPhasedOut(c) && c.isToken) {
          source = c;
          break;
        }
      }
    }
  } else if (scope === 'opp_token') {
    for (let i = state.zones.battlefield.length - 1; i >= 0; i--) {
      const c = state.cards[state.zones.battlefield[i]];
      if (c && !isPhasedOut(c) && c.isToken && c.controllerId !== controllerId) {
        source = c;
        break;
      }
    }
  } else if (scope === 'other_own_artifact' || scope === 'other_own_equipment' || scope === 'other_own_legendary') {
    for (let i = state.zones.battlefield.length - 1; i >= 0; i--) {
      const c = state.cards[state.zones.battlefield[i]];
      if (!c || isPhasedOut(c) || c.controllerId !== controllerId || c.instanceId === stackItem.sourceInstanceId) {
        continue;
      }
      if (c.isToken) continue;
      if (scope === 'other_own_artifact' && !isArtifact(c.card)) continue;
      if (scope === 'other_own_equipment' && !isEquipment(c.card)) continue;
      if (scope === 'other_own_legendary' && !isLegendary(c.card)) continue;
      source = c;
      break;
    }
  } else if (scope === 'equipped_creature' || scope === 'enchanted_creature') {
    const equipInst = state.cards[stackItem.sourceInstanceId];
    if (equipInst?.attachedTo) {
      const host = state.cards[equipInst.attachedTo];
      if (host && host.zone === 'battlefield' && !isPhasedOut(host)) {
        source = host;
      }
    }
  } else if (scope === 'last_created' || scope === 'own_creature') {
    for (const ref of stackItem.targets) {
      if (ref.type !== 'card') continue;
      const tgt = state.cards[ref.instanceId];
      if (
        tgt &&
        tgt.zone === 'battlefield' &&
        !isPhasedOut(tgt) &&
        tgt.controllerId === controllerId &&
        isCreature(tgt.card) &&
        canTargetPermanent(state, tgt.instanceId, controllerId)
      ) {
        source = tgt;
        break;
      }
    }
    if (!source) {
      const ownCreas = state.zones.battlefield
        .map((id) => state.cards[id])
        .filter((c): c is CardInstance =>
          Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card))
        );
      if (scope === 'last_created') {
        source = ownCreas[ownCreas.length - 1] ?? null;
      } else {
        source =
          ownCreas.find((c) => c.instanceId !== stackItem.sourceInstanceId && !c.isToken) ??
          ownCreas.find((c) => c.instanceId !== stackItem.sourceInstanceId) ??
          (stackItem.kind === 'triggered_ability' && !allowSelf ? null : ownCreas[0] ?? null);
      }
    }
  } else if (scope === 'opp_creature') {
    source = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'opp_creature', true);
  } else {
    // Check CR 608.2h dead-creature LKI target FIRST (e.g. Ratadrabik of Urborg copying a legendary creature that just died!)
    if (stackItem.kind === 'triggered_ability') {
      for (const ref of stackItem.targets) {
        if (ref.type !== 'card') continue;
        const lkiCard = state.cards[ref.instanceId];
        if (lkiCard && lkiCard.zone !== 'battlefield' && isCreature(lkiCard.card)) {
          source = lkiCard;
          break;
        }
      }
    }
    if (!source) {
      // Exclude self INSIDE fallback candidate selection for untargeted triggered abilities with non-`self` scopes
      // (so Orvar, Miirym, Ondu Spiritdancer, Preston cleanly select another valid permanent without self-cloning!).
      const excludeSelfFallback =
        stackItem.kind === 'triggered_ability' && stackItem.targets.length === 0;
      source = findTargetPermanentForFilter(
        state,
        stackItem.targets,
        controllerId,
        stackItem.sourceInstanceId,
        scope,
        false,
        undefined,
        false,
        excludeSelfFallback
      );
    }
  }

  if (!source && stackItem.kind === 'triggered_ability') {
    // CR 608.2h LKI: allow copying an explicitly targeted creature that just died/left battlefield (e.g. Ratadrabik of Urborg!)
    for (const ref of stackItem.targets) {
      if (ref.type !== 'card') continue;
      const lkiCard = state.cards[ref.instanceId];
      if (lkiCard && isCreature(lkiCard.card)) {
        source = lkiCard;
        break;
      }
    }
  }

  if (!source) return;

  if (otherPlayerDrawIfOpp) {
    // Lucy MacLean ("target player other than its controller creates a token copy; draw a card if an opponent created a token this way"):
    // Never copy an opponent's token FOR that same opponent!
    if (source.controllerId !== controllerId) {
      recipientId = controllerId;
    } else {
      const opp = state.players.find((p) => p.id !== source.controllerId && !p.eliminated);
      if (!opp) return;
      recipientId = opp.id;
    }
  } else if (toOpponent && scope === 'opp_token' && recipientId === source.controllerId) {
    const otherOpp = state.players.find(
      (p) => p.id !== controllerId && p.id !== source.controllerId && !p.eliminated
    );
    recipientId = otherOpp ? otherOpp.id : controllerId;
  }

  // CR 707.2: If `source` is itself an active Clone (e.g. Progenitor Mimic or Spark Double),
  // copy its copied copiable values (`sakashima_copy_*` tags / original template) rather than raw 0/0 clone stats!
  const isSourceActiveClone = (source.counters?.['__sakashima_clone_active'] ?? 0) > 0;
  const templateInstId = isSourceActiveClone ? getInternalTagValue(source, 'sakashima_copy_source_id') : null;
  const templateInst = templateInstId ? state.cards[templateInstId] : undefined;
  const baseSource = templateInst ?? source;
  const face = getEffectiveFaceData(baseSource);
  const copiedName = (isSourceActiveClone ? getInternalTagValue(source, 'sakashima_copy_name') : null) ?? face.name;
  const copiedRawTypeLine =
    (isSourceActiveClone ? getInternalTagValue(source, 'sakashima_copy_type') : null) ?? face.typeLine;
  const faceTypePart = copiedRawTypeLine.includes('//')
    ? (copiedRawTypeLine.split('//')[baseSource.activeFaceIndex ?? 0] ?? copiedRawTypeLine.split('//')[0]).trim()
    : copiedRawTypeLine;
  const isRatadrabikZombie =
    stackItem.cardName.toLowerCase().includes('ratadrabik') ||
    /2\/2\s+black\s+zombie/i.test(stackItem.abilityText ?? '');
  const isPrestonIllusion =
    stackItem.cardName.toLowerCase().includes('preston, the vanisher') ||
    /0\/1\s+white\s+illusion/i.test(stackItem.abilityText ?? '');
  const isGhastlyMimicrySpirit =
    stackItem.cardName.toLowerCase().includes('mirrorhall mimic') ||
    stackItem.cardName.toLowerCase().includes('ghastly mimicry') ||
    /except\s+it['’]s\s+a\s+spirit\s+in\s+addition/i.test(stackItem.abilityText ?? '');
  let rawTypeLine =
    nonlegendary || isRatadrabikZombie
      ? faceTypePart.replace(/\bLegendary\s+/gi, '')
      : faceTypePart;
  if (isPrestonIllusion) {
    // CR 707.9b/c (Preston, the Vanisher ruling): Token is a 0/1 white Illusion (replaces all creature subtypes
    // with Illusion while preserving supertypes and noncreature card types/subtypes like Legendary/Artifact/Equipment).
    const dashIdx = rawTypeLine.indexOf('—');
    if (dashIdx !== -1) {
      const left = rawTypeLine.slice(0, dashIdx).trim();
      const nonCreatureSubs = rawTypeLine
        .slice(dashIdx + 1)
        .trim()
        .split(/\s+/)
        .filter((s) => NON_CREATURE_SUBTYPES_DYN.has(s.toLowerCase()));
      const rightSubs = [...nonCreatureSubs, 'Illusion'].join(' ');
      rawTypeLine = `${left} — ${rightSubs}`;
    } else {
      rawTypeLine = `${rawTypeLine} — Illusion`;
    }
  } else if (zombie33) {
    if (!/\bcreature\b/i.test(rawTypeLine)) {
      rawTypeLine = rawTypeLine.includes('—')
        ? rawTypeLine.replace('—', 'Creature —') + ' Zombie'
        : `${rawTypeLine} Creature — Zombie`;
    } else if (!/\bzombie\b/i.test(rawTypeLine)) {
      rawTypeLine = rawTypeLine.includes('—') ? `${rawTypeLine} Zombie` : `${rawTypeLine} — Zombie`;
    }
  } else if (isRatadrabikZombie && !/\bzombie\b/i.test(rawTypeLine)) {
    rawTypeLine = rawTypeLine.includes('—') ? `${rawTypeLine} Zombie` : `${rawTypeLine} — Zombie`;
  } else if (isGhastlyMimicrySpirit && !/\bspirit\b/i.test(rawTypeLine)) {
    rawTypeLine = rawTypeLine.includes('—') ? `${rawTypeLine} Spirit` : `${rawTypeLine} — Spirit`;
  }
  const typeLine = rawTypeLine.toLowerCase().startsWith('token ') ? rawTypeLine : `Token ${rawTypeLine}`;
  const isCrea = isPrestonIllusion || zombie33 || typeLine.toLowerCase().includes('creature');
  const clonePowStr = isSourceActiveClone ? getInternalTagValue(source, 'sakashima_copy_pow') : null;
  const cloneTghStr = isSourceActiveClone ? getInternalTagValue(source, 'sakashima_copy_tgh') : null;
  const finalPow =
    clonePowStr !== null && !Number.isNaN(parseInt(clonePowStr, 10))
      ? parseInt(clonePowStr, 10)
      : parseStatNumber(face.power);
  const finalTgh =
    cloneTghStr !== null && !Number.isNaN(parseInt(cloneTghStr, 10))
      ? parseInt(cloneTghStr, 10)
      : parseStatNumber(face.toughness);
  const cloneKwsRaw = isSourceActiveClone ? getInternalTagValue(source, 'sakashima_copy_kws') : null;
  const baseKws = isSourceActiveClone
    ? cloneKwsRaw
      ? cloneKwsRaw.split('|').map((s) => s.trim()).filter(Boolean)
      : []
    : [...baseSource.card.keywords];
  const kws = Array.from(new Set([...baseKws, ...(haste ? ['Haste'] : [])]));
  const copiedColors: ManaColor[] = isPrestonIllusion
    ? ['W']
    : zombie33 || isRatadrabikZombie
      ? ['B']
      : [...face.colors];
  const copiedPower = isCrea
    ? isPrestonIllusion
      ? '0'
      : zombie33
        ? '3'
        : isRatadrabikZombie
          ? '2'
          : String(finalPow)
    : undefined;
  const copiedToughness = isCrea
    ? isPrestonIllusion
      ? '1'
      : zombie33
        ? '3'
        : isRatadrabikZombie
          ? '2'
          : String(finalTgh)
    : undefined;

  const rep = applyTokenReplacements(state, recipientId, count, { isCreatureToken: isCrea });
  const esixCopy = rep.replaceWithCopyOf;
  const createdCopyIds: string[] = [];
  for (let i = 0; i < rep.finalCount; i++) {
    const id = nextDynId(state, 'tcopy', i);
    const copiedCard: CardData = esixCopy
      ? {
          ...baseSource.card,
          id: `token-copy-${id}`,
          name: esixCopy.name,
          typeLine: esixCopy.typeLine,
          oracleText: esixCopy.oracleText ?? '',
          colors: esixCopy.colors,
          keywords: esixCopy.keywords,
          power: String(esixCopy.power),
          toughness: String(esixCopy.toughness),
          layout: 'token',
          cardFaces: undefined,
        }
      : {
          ...baseSource.card,
          id: `token-copy-${id}`,
          name: copiedName,
          typeLine,
          oracleText: face.oracleText,
          colors: copiedColors,
          keywords: kws,
          power: copiedPower,
          toughness: copiedToughness,
          layout: 'token',
          cardFaces: undefined,
        };
    const tokInst: CardInstance = {
      instanceId: id,
      card: copiedCard,
      ownerId: recipientId,
      controllerId: recipientId,
      zone: 'battlefield',
      tapped,
      summoningSick: isCrea && !haste,
      damageMarked: 0,
      counters: {},
      powerMod: 0,
      toughnessMod: 0,
      tempPowerMod: 0,
      tempToughnessMod: 0,
      isCommander: false,
      isToken: true,
      automationTier: baseSource.automationTier,
      grantedKeywords: haste ? ['Haste'] : [],
      tempGrantedKeywords: [],
      enteredBattlefieldTurn: state.turnNumber,
    };
    state.cards[id] = tokInst;
    if (exileEoc) {
      setInternalTag(tokInst, 'exile_at_end_of_combat', String(state.turnNumber));
    }
    state.zones.battlefield.push(id);
    createdCopyIds.push(id);
  }

  if (otherPlayerDrawIfOpp && recipientId !== controllerId && rep.finalCount > 0) {
    cb.drawCards(state, controllerId, 1, events);
  }
  if (rep.finalCount > 0) {
    recordTokensCreatedThisTurn(state, controllerId, rep.finalCount);
  }
  const extraCopyEntries: Array<{ id: string; controllerId: string }> = [];
  if (rep.extraTokens) {
    for (const extra of rep.extraTokens) {
      for (let ei = 0; ei < extra.count; ei++) {
        const extraId = nextDynId(state, 'tcopyx', rep.finalCount + ei + 1);
        state.cards[extraId] = createTokenCardInstance({
          instanceId: extraId,
          controllerId: extra.controllerId,
          name: extra.name,
          power: extra.power,
          toughness: extra.toughness,
          colors: extra.colors,
          typeLine: extra.typeLine,
          turnNumber: state.turnNumber,
        });
        state.zones.battlefield.push(extraId);
        extraCopyEntries.push({ id: extraId, controllerId: extra.controllerId });
      }
      if (extra.count > 0) {
        recordTokensCreatedThisTurn(state, extra.controllerId, extra.count);
      }
    }
  }
  // CR 603.6a: Fire ETB triggers AFTER all simultaneous token copies have entered the battlefield
  for (const copyId of createdCopyIds) {
    cb.fireTrigger(state, 'etb', { sourceInstanceId: copyId, actorPlayerId: recipientId }, events);
  }
  for (const extraEntry of extraCopyEntries) {
    cb.fireTrigger(state, 'etb', { sourceInstanceId: extraEntry.id, actorPlayerId: extraEntry.controllerId }, events);
  }

  const msg = `${stackItem.cardName} creates ${rep.finalCount} token copy/copies of ${copiedName}${nonlegendary ? ' (nonlegendary)' : ''}.`;
  events.push(msg);
  appendLog(state, 'zone', msg, { actorPlayerId: recipientId, cardName: copiedName });
}

/** Count active Twinning Staff replacement permanents controlled by `controllerId`. */
function countTwinningStaffs(state: GameState, controllerId: string): number {
  let count = 0;
  const layerMap = hasActiveLayerEffects(state)
    ? evaluateContinuousEffects(state, { battlefieldOnly: true })
    : null;
  for (const id of state.zones.battlefield) {
    const perm = state.cards[id];
    if (!perm || isPhasedOutFast(perm) || perm.faceDown || perm.controllerId !== controllerId) continue;
    if (layerMap?.[id]?.abilitiesRemoved) continue;
    if (perm.card.name.trim().toLowerCase() === 'twinning staff') {
      count += 1;
    }
  }
  return count;
}

/** CR 707.10 & CR 707.10f: Put copy/copies of a spell on the stack (permanent copies become real Tokens preserving ALL abilities & ETBs, respecting Twinning Staff!). */
function executeSpellCopy(
  state: GameState,
  controllerId: string,
  stackItem: StackItem,
  scope: string,
  count: number,
  events: string[],
  lkiSpellOverride?: StackItem
): void {
  let targetSpell: StackItem | undefined;
  const needInstSorc = scope === 'target_inst_sorc';
  const needArtInstSorc = scope === 'target_art_inst_sorc';
  const needTrigAbility =
    scope === 'target_triggered_ability' ||
    (scope === 'top_spell' && /\bcopy\s+target\s+triggered\s+ability\b/i.test(stackItem.abilityText ?? ''));
  const needAnyAbility =
    scope === 'target_ability' ||
    (scope === 'top_spell' && /\bcopy\s+target\s+(?:activated\s+or\s+triggered|triggered\s+or\s+activated|activated)\s+ability\b/i.test(stackItem.abilityText ?? ''));

  if (needTrigAbility || needAnyAbility) {
    const matchesAbility = (s: StackItem): boolean => {
      if (s.id === stackItem.id) return false;
      if (needTrigAbility) return s.kind === 'triggered_ability';
      return s.kind === 'triggered_ability' || s.kind === 'activated_ability';
    };
    let targetAbility: StackItem | undefined;
    const stackRefAb = stackItem.targets.find((t) => t.type === 'stack');
    if (stackRefAb && stackRefAb.type === 'stack') {
      const live = state.stack.find((s) => s.id === stackRefAb.stackItemId);
      if (live && matchesAbility(live)) targetAbility = live;
    } else {
      for (let i = state.stack.length - 1; i >= 0; i--) {
        const s = state.stack[i];
        if (matchesAbility(s) && s.controllerId === controllerId) {
          targetAbility = s;
          break;
        }
      }
      if (!targetAbility && !/\byou\s+control\b/i.test(stackItem.abilityText ?? '')) {
        for (let i = state.stack.length - 1; i >= 0; i--) {
          const s = state.stack[i];
          if (matchesAbility(s)) {
            targetAbility = s;
            break;
          }
        }
      }
    }
    if (!targetAbility) {
      const msg = `${stackItem.cardName} finds no legal ability on the stack to copy.`;
      events.push(msg);
      appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
      return;
    }
    const MAX_COPIES = 10;
    const already = getSpellCopiesCreatedThisTurn(state, controllerId);
    const remCap = Math.max(0, MAX_COPIES - already);
    if (remCap <= 0) return;
    const numCopies = Math.max(1, Math.min(count, remCap));
    recordSpellCopyCreatedThisTurn(state, controllerId, numCopies);
    for (let ci = 0; ci < numCopies; ci++) {
      state.stack.push({
        ...targetAbility,
        id: nextDynId(state, 'stk_abcopy', ci),
        controllerId,
        isCopy: true,
        targets: targetAbility.targets.map((t) => ({ ...t })),
        createdAtTurn: state.turnNumber,
      });
    }
    const msg = `${stackItem.cardName} copies ${targetAbility.cardName}'s ability ${numCopies} time(s).`;
    events.push(msg);
    appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: targetAbility.cardName });
    return;
  }

  const matchesSpellScope = (s: StackItem): boolean => {
    if (!s.card) return true;
    if (needInstSorc) return isInstant(s.card) || isSorcery(s.card);
    if (needArtInstSorc) return isArtifact(s.card) || isInstant(s.card) || isSorcery(s.card);
    return true;
  };
  const stackRef = stackItem.targets.find((t) => t.type === 'stack');
  if (stackRef && stackRef.type === 'stack') {
    const live = state.stack.find((s) => s.id === stackRef.stackItemId);
    if (live && live.kind === 'spell' && matchesSpellScope(live)) {
      targetSpell = live;
    } else if (lkiSpellOverride && matchesSpellScope(lkiSpellOverride)) {
      // CR 707.10b: Non-targeting delayed/trigger copy (e.g. Thousand-Year Storm) uses LKI if triggering spell left the stack!
      targetSpell = lkiSpellOverride;
    }
    // Explicit stackRef no longer on stack and no LKI override -> fizzle cleanly, NEVER copy an unrelated spell!
  } else if (scope === 'self') {
    targetSpell = stackItem;
  } else if (lkiSpellOverride && matchesSpellScope(lkiSpellOverride)) {
    targetSpell = lkiSpellOverride;
  } else {
    for (let i = state.stack.length - 1; i >= 0; i--) {
      const s = state.stack[i];
      if (s.kind !== 'spell' || s.id === stackItem.id) continue;
      if (!matchesSpellScope(s)) continue;
      targetSpell = s;
      break;
    }
  }
  if (!targetSpell) {
    const msg = `${stackItem.cardName} finds no legal spell on the stack to copy.`;
    events.push(msg);
    appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
    return;
  }

  // Deterministic per-turn spell-copy loop breaker (prevents Dualcaster Mage + Twinflame / Ghostly Flicker infinite loops!)
  const MAX_SPELL_COPIES_PER_TURN = 10;
  const alreadyCreated = getSpellCopiesCreatedThisTurn(state, controllerId);
  const remainingCap = Math.max(0, MAX_SPELL_COPIES_PER_TURN - alreadyCreated);
  if (remainingCap <= 0) {
    const capMsg = `${stackItem.cardName} reaches the per-turn spell-copy safety cap (${MAX_SPELL_COPIES_PER_TURN}) and stops copying ${targetSpell.cardName}.`;
    events.push(capMsg);
    appendLog(state, 'ability', capMsg, { actorPlayerId: controllerId, cardName: targetSpell.cardName });
    return;
  }

  const extraFromStaff = countTwinningStaffs(state, controllerId);
  const copiesToMake = Math.max(1, Math.min(20, count + extraFromStaff, remainingCap));
  recordSpellCopyCreatedThisTurn(state, controllerId, copiesToMake);
  const srcEffects =
    targetSpell.compiledEffects ?? (targetSpell.card ? compileCard(targetSpell.card).effects : []);
  const resolutionEffects = srcEffects.filter((e) => e.timing === 'spell_resolution');
  const isPermSpell = Boolean(targetSpell.card && isPermanentCard(targetSpell.card));

  // Cross-controller retargeting ("You may choose new targets for the copy")
  const buildCopyTargets = (): TargetRef[] => {
    const base = targetSpell!.targets.map((t) => ({ ...t }));
    if (targetSpell!.controllerId === controllerId || base.length === 0) return base;
    const spellText = `${targetSpell!.card?.oracleText ?? ''} ${targetSpell!.abilityText ?? ''}`.toLowerCase();
    const isBen =
      /\b(?:draw|gain\s+\d+\s+life|gets?\s+\+|gains?\s+(?:hexproof|indestructible|flying|trample|double\s+strike|lifelink|haste)|put\s+.*\+1\/\+1\s+counter|create\s+a\s+token\s+that's\s+a\s+copy)\b/.test(
        spellText
      ) && !/\b(?:destroy|exile|damage|lose\s+\d+\s+life|-\d+\/-\d+|counter\s+target)\b/.test(spellText);
    return base.map((orig) => {
      if (orig.type === 'stack') {
        const tgtS = state.stack.find((s) => s.id === orig.stackItemId);
        const canTargetOriginalCounter = Boolean(
          targetSpell!.card &&
            !(/\btarget\s+creature\s+spell\b/.test(spellText) && !isCreature(targetSpell!.card)) &&
            !(/\btarget\s+sorcery\s+spell\b/.test(spellText) && !isSorcery(targetSpell!.card)) &&
            !(/\btarget\s+instant\s+spell\b/.test(spellText) && !isInstant(targetSpell!.card)) &&
            !(/\btarget\s+noncreature\s+spell\b/.test(spellText) && isCreature(targetSpell!.card))
        );
        if (
          tgtS &&
          tgtS.controllerId === controllerId &&
          state.stack.some((s) => s.id === targetSpell!.id) &&
          canTargetOriginalCounter
        ) {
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
  };

  for (let i = 0; i < copiesToMake; i++) {
    if (state.stack.length > 40) break;
    const copyNum = i + 1;
    let copySourceId = '';
    if (isPermSpell && targetSpell.card) {
      // CR 707.10f: Copy of a permanent spell becomes a Token with ALL printed abilities, oracleText, and ETB triggers!
      copySourceId = nextDynId(state, 'spell_tok_copy', state.stack.length + copyNum);
      const clonedCard: CardData = {
        ...targetSpell.card,
        colors: [...targetSpell.card.colors],
        colorIdentity: [...targetSpell.card.colorIdentity],
        keywords: [...targetSpell.card.keywords],
        producedMana: targetSpell.card.producedMana ? [...targetSpell.card.producedMana] : undefined,
        cardFaces: targetSpell.card.cardFaces?.map((f) => ({
          ...f,
          colors: f.colors ? [...f.colors] : undefined,
        })),
      };
      state.cards[copySourceId] = {
        instanceId: copySourceId,
        card: clonedCard,
        ownerId: controllerId,
        controllerId,
        zone: 'stack',
        tapped: false,
        summoningSick: isCreature(clonedCard),
        damageMarked: 0,
        counters: {},
        powerMod: 0,
        toughnessMod: 0,
        tempPowerMod: 0,
        tempToughnessMod: 0,
        isCommander: false,
        isToken: true,
        automationTier: targetSpell.automationTier,
        grantedKeywords: [],
        tempGrantedKeywords: [],
        enteredBattlefieldTurn: state.turnNumber,
      };
    }

    const copyItem: StackItem = {
      id: `${targetSpell.id}_v4copy_${state.actionSequence}_${state.stack.length + 1}_${copyNum}`,
      kind: 'spell',
      sourceInstanceId: copySourceId,
      isCopy: true,
      controllerId,
      cardName: targetSpell.cardName,
      card: targetSpell.card,
      abilityText: `Copy #${copyNum} of ${targetSpell.cardName}`,
      targets: buildCopyTargets(),
      chosenModes: targetSpell.chosenModes ? [...targetSpell.chosenModes] : undefined,
      xValue: targetSpell.xValue,
      automationTier: targetSpell.automationTier,
      compiledEffects: resolutionEffects.length > 0 ? resolutionEffects : undefined,
      createdAtTurn: state.turnNumber,
    };
    state.stack.push(copyItem);
  }
  state.passedPriorityPlayerIds = [];

  const staffNote = extraFromStaff > 0 ? ` (+${extraFromStaff} from Twinning Staff)` : '';
  const msg = `${stackItem.cardName} copies ${targetSpell.cardName} (${copiesToMake}x${staffNote}).`;
  events.push(msg);
  appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: targetSpell.cardName });
}

/** CR 701.55: Discover N — exile from top until nonland with MV <= N, cast free or put in hand, bottom rest randomly. */
function executeDiscover(
  state: GameState,
  controllerId: string,
  maxMv: number,
  stackItem: StackItem,
  events: string[],
  cb?: DynamicRuntimeCallbacks
): void {
  const player = state.players.find((p) => p.id === controllerId);
  if (!player || player.eliminated) return;

  const lib = state.zones.libraries[controllerId] ?? [];
  const exiledIds: string[] = [];
  let hitId: string | null = null;

  while (lib.length > 0) {
    const topId = lib[0];
    const inst = state.cards[topId];
    if (!inst) {
      lib.shift();
      continue;
    }
    moveCardToZone(state, topId, 'exile', { skipCommanderReplacement: true, events });
    exiledIds.push(topId);
    if (!isLand(inst.card) && inst.card.cmc <= maxMv) {
      hitId = topId;
      break;
    }
  }

  let hitOutcome = 'none';
  if (hitId && state.cards[hitId]) {
    const hitCard = state.cards[hitId];
    const compiled = compileCard(hitCard.card);
    // Counterspells cannot legally cast onto an empty stack -> put into hand per CR 701.55a!
    const needsStackSpell = compiled.effects.some(
      (e) =>
        e.timing === 'spell_resolution' &&
        e.actions.some(
          (a) =>
            a.type === 'counter_spell' ||
            (a.type === 'scripted_handler' &&
              (a.scriptId.startsWith('counter_') || a.scriptId.startsWith('v4:counter:')))
        )
    );
    if (needsStackSpell && state.stack.length === 0) {
      moveCardToZone(state, hitId, 'hand', { events });
      hitOutcome = `put ${hitCard.card.name} into hand`;
    } else {
      moveCardToZone(state, hitId, 'stack', { events });
      hitCard.controllerId = controllerId;
      setInternalTag(hitCard, 'cast_mana_spent', '0');
      setInternalTag(hitCard, 'cast_colors_spent', '0');
      const castItem: StackItem = {
        id: `stk_${state.actionSequence}_${state.stack.length + 1}_${hitCard.instanceId}_discover`,
        kind: 'spell',
        sourceInstanceId: hitCard.instanceId,
        controllerId,
        cardName: hitCard.card.name,
        card: hitCard.card,
        targets: [],
        xValue: 0,
        manaPaid: createEmptyManaPool(),
        automationTier: compiled.tier,
        compiledEffects: compiled.effects,
        requiresManualResolution: compiled.tier === 'manual',
        createdAtTurn: state.turnNumber,
      };
      state.stack.push(castItem);
      state.passedPriorityPlayerIds = [];
      recordTurnSpellCast(state, player.id);
      player.castSpellIdsThisTurn = [...(player.castSpellIdsThisTurn ?? []), hitCard.instanceId];
      player.cardsCastThisGame[hitCard.card.name] =
        (player.cardsCastThisGame[hitCard.card.name] ?? 0) + 1;
      if (cb) {
        emitTrigger(
          cb,
          state,
          'cast_spell',
          {
            sourceInstanceId: hitCard.instanceId,
            spellCard: hitCard,
            spellStackItemId: castItem.id,
            actorPlayerId: controllerId,
            castFromZone: 'exile',
            manaSpent: 0,
          },
          events
        );
      }
      hitOutcome = `casts ${hitCard.card.name} (MV ${hitCard.card.cmc}) without paying its mana cost`;
    }
  }

  const restIds = hitId ? exiledIds.filter((id) => id !== hitId) : [...exiledIds];
  if (restIds.length > 0) {
    const shuffled = shuffleArray(restIds, state.rngSeed);
    state.rngSeed = shuffled.nextSeed;
    for (const id of shuffled.value) {
      moveCardToZone(state, id, 'library', { position: 'bottom', events });
    }
  }

  const msg = `${player.name} discovers ${maxMv} (${stackItem.cardName}): ${hitId ? hitOutcome : 'no hit'}, ${restIds.length} card(s) put on bottom.`;
  events.push(msg);
  appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
}

/** CR 701.46 & CR 725: Venture into the Dungeon / Take the Initiative (tracks rooms 1-4 & executes real payoffs!). */
function executeVenture(
  state: GameState,
  controllerId: string,
  kind: string,
  stackItem: StackItem,
  events: string[],
  cb: DynamicRuntimeCallbacks
): void {
  const player = state.players.find((p) => p.id === controllerId);
  if (!player || player.eliminated) return;

  const isInitiative = kind === 'initiative';
  if (isInitiative) {
    // Only one player holds the initiative at a time
    for (const p of state.players) {
      const a = getPlayerTagAnchor(state, p.id);
      if (a) removeInternalTag(a, 'player_initiative');
    }
    const anchor = getPlayerTagAnchor(state, controllerId, stackItem.sourceInstanceId);
    if (anchor) setInternalTag(anchor, 'player_initiative', '1');
  }

  const prevRoom = getPlayerDungeonRoom(state, controllerId);
  const nextRoom = prevRoom >= 4 ? 1 : prevRoom + 1;
  writePlayerNumericTag(state, controllerId, 'player_dungeon_room', nextRoom, stackItem.sourceInstanceId);

  let payoffSummary = '';

  if (isInitiative) {
    // Undercity rooms 1-4
    if (nextRoom === 1) {
      // Secret Entrance: Search library for a basic land, put into hand, shuffle
      const lib = state.zones.libraries[controllerId] ?? [];
      const foundId = lib.find((id) => state.cards[id] && isBasicLand(state.cards[id].card));
      if (foundId) {
        moveCardToZone(state, foundId, 'hand', { revealTo: ['all'], events });
        payoffSummary = `Secret Entrance: searches for ${state.cards[foundId].card.name} to hand`;
      } else {
        payoffSummary = 'Secret Entrance: no basic land found';
      }
      shufflePlayerLibrary(state, controllerId);
    } else if (nextRoom === 2) {
      // Forge: Put two +1/+1 counters on a creature you control
      const ownCrea = state.zones.battlefield
        .map((id) => state.cards[id])
        .find((c) => c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card));
      if (ownCrea) {
        applyCountersToPermanent(state, ownCrea, '+1/+1', 2, controllerId);
        payoffSummary = `Forge: +2/+2 counters on ${ownCrea.card.name}`;
      } else {
        spawnDynamicTokens(
          state,
          controllerId,
          { count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' },
          events,
          cb
        );
        payoffSummary = 'Forge: creates a Treasure token';
      }
    } else if (nextRoom === 3) {
      // Trap!: Target opponent loses 5 life
      const opp = findTargetPlayer(state, stackItem.targets, controllerId, true);
      if (opp && opp.id !== controllerId) {
        applyLifeDelta(state, opp.id, -5, events, cb);
        payoffSummary = `Trap!: ${opp.name} loses 5 life`;
      } else {
        spawnDynamicTokens(
          state,
          controllerId,
          {
            count: 1,
            name: 'Skeleton',
            power: 4,
            toughness: 1,
            colors: ['B'],
            typeLine: 'Token Creature — Skeleton',
            keywords: ['Menace'],
          },
          events,
          cb
        );
        payoffSummary = 'Catacombs: creates a 4/1 Skeleton with menace';
      }
    } else {
      // Throne of the Dead Three: Look top 10, put a creature onto battlefield with three +1/+1 counters, complete dungeon
      const lib = state.zones.libraries[controllerId] ?? [];
      const top10 = lib.slice(0, 10);
      const creatureId = top10.find((id) => state.cards[id] && isCreature(state.cards[id].card));
      if (creatureId && state.cards[creatureId]) {
        moveCardToZone(state, creatureId, 'battlefield', {
          toOwnerId: controllerId,
          events,
          onEnteredBattlefield: (enteredId) => {
            const ent = state.cards[enteredId];
            if (ent) applyCountersToPermanent(state, ent, '+1/+1', 3, controllerId);
            cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
          },
        });
        payoffSummary = `Throne of the Dead Three: cheats ${state.cards[creatureId].card.name} with three +1/+1 counters & completes Undercity`;
      } else {
        cb.drawCards(state, controllerId, 1, events);
        payoffSummary = 'Throne of the Dead Three: draws 1 card & completes Undercity';
      }
      shufflePlayerLibrary(state, controllerId);
      const completed = getPlayerDungeonsCompleted(state, controllerId) + 1;
      writePlayerNumericTag(state, controllerId, 'player_dungeons_completed', completed, stackItem.sourceInstanceId);
    }
  } else {
    // Lost Mine of Phandelver rooms 1-4
    if (nextRoom === 1) {
      // Cave Entrance: Scry 1
      const lib = state.zones.libraries[controllerId] ?? [];
      if (lib.length > 0 && !state.pendingChoice) {
        state.pendingChoice = {
          id: `choice_scry_${state.actionSequence}_${state.log.length}`,
          kind: 'scry',
          playerId: controllerId,
          prompt: 'Dungeon Room 1 (Scry 1): Choose whether to put the top card on the bottom.',
          sourceInstanceId: stackItem.sourceInstanceId,
          cardName: stackItem.cardName,
          minSelections: 0,
          maxSelections: 1,
          options: [{ id: lib[0], label: state.cards[lib[0]]?.card.name ?? 'Card', instanceId: lib[0] }],
          candidateInstanceIds: [lib[0]],
        };
      }
      payoffSummary = 'Cave Entrance: Scry 1';
    } else if (nextRoom === 2) {
      // Mine Tunnels / Goblin Lair: Create a Treasure token & 1/1 red Goblin token
      spawnDynamicTokens(
        state,
        controllerId,
        { count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' },
        events,
        cb
      );
      spawnDynamicTokens(
        state,
        controllerId,
        { count: 1, name: 'Goblin', power: 1, toughness: 1, colors: ['R'], typeLine: 'Token Creature — Goblin' },
        events,
        cb
      );
      payoffSummary = 'Mine Tunnels: creates a Treasure and a 1/1 Goblin token';
    } else if (nextRoom === 3) {
      // Dark Pool: Each opponent loses 1 life, you gain 1 life + put a +1/+1 counter on own creature
      for (const opp of state.players) {
        if (opp.id !== controllerId && !opp.eliminated) {
          applyLifeDelta(state, opp.id, -1, events, cb);
        }
      }
      applyLifeDelta(state, controllerId, 1, events, cb);
      const ownCrea = state.zones.battlefield
        .map((id) => state.cards[id])
        .find((c) => c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card));
      if (ownCrea) {
        applyCountersToPermanent(state, ownCrea, '+1/+1', 1, controllerId);
      }
      payoffSummary = 'Dark Pool: drains opponents for 1 & adds a +1/+1 counter';
    } else {
      // Temple of Dumathoin: Draw a card & complete dungeon
      cb.drawCards(state, controllerId, 1, events);
      const completed = getPlayerDungeonsCompleted(state, controllerId) + 1;
      writePlayerNumericTag(state, controllerId, 'player_dungeons_completed', completed, stackItem.sourceInstanceId);
      payoffSummary = 'Temple of Dumathoin: draws 1 card & completes dungeon';
    }
  }

  const msg = `${player.name} ventures into ${isInitiative ? 'Undercity (Initiative)' : 'the dungeon'} [Room ${nextRoom}/4] — ${payoffSummary}.`;
  events.push(msg);
  appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
}

/** CR 701.52: The Ring tempts you (advances Ring level 1-4, chooses Ring-bearer, loots at >=2, drains 3 at 4). */
function executeRingTempts(
  state: GameState,
  controllerId: string,
  stackItem: StackItem,
  events: string[],
  cb: DynamicRuntimeCallbacks
): void {
  const player = state.players.find((p) => p.id === controllerId);
  if (!player || player.eliminated) return;

  const prevLevel = getPlayerRingLevel(state, controllerId);
  const nextLevel = Math.min(4, prevLevel + 1);
  writePlayerNumericTag(state, controllerId, 'player_ring_level', nextLevel, stackItem.sourceInstanceId);

  // Choose Ring-bearer among creatures controller controls
  const ownCreas = state.zones.battlefield
    .map((id) => state.cards[id])
    .filter((c): c is CardInstance => Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)));

  for (const c of ownCreas) removeInternalTag(c, 'ring_bearer');
  const bearer =
    ownCreas.find((c) => c.instanceId === stackItem.sourceInstanceId) ??
    ownCreas.sort((a, b) => getFastInstancePower(b) - getFastInstancePower(a))[0];
  if (bearer) {
    setInternalTag(bearer, 'ring_bearer', String(nextLevel));
  }

  // Ring Level 2+: Draw a card, then discard a card
  if (nextLevel >= 2) {
    cb.drawCards(state, controllerId, 1, events);
    const hand = state.zones.hands[controllerId] ?? [];
    if (hand.length > 0) {
      const discId = hand[hand.length - 1];
      moveCardToZone(state, discId, 'graveyard', { events });
      emitTrigger(cb, state, 'discard', { sourceInstanceId: discId, actorPlayerId: controllerId }, events);
    }
  }

  // Ring Level 4: Each opponent loses 3 life
  if (nextLevel >= 4) {
    for (const opp of state.players) {
      if (opp.id !== controllerId && !opp.eliminated) {
        applyLifeDelta(state, opp.id, -3, events, cb);
      }
    }
  }

  const msg = `The Ring tempts ${player.name} (Level ${nextLevel}${bearer ? `, Ring-bearer: ${bearer.card.name}` : ''}).`;
  events.push(msg);
  appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
}

/** CR 701.58: Manifest Dread — look at top 2, put 1 onto battlefield face-down (2/2), put other into graveyard. */
function executeManifestDread(
  state: GameState,
  controllerId: string,
  stackItem: StackItem,
  events: string[],
  cb: DynamicRuntimeCallbacks
): void {
  const player = state.players.find((p) => p.id === controllerId);
  if (!player || player.eliminated) return;

  const lib = state.zones.libraries[controllerId] ?? [];
  const topIds = lib.slice(0, Math.min(2, lib.length));
  if (topIds.length === 0) {
    const msg = `${player.name} manifests dread (library empty).`;
    events.push(msg);
    appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
    return;
  }

  // Prefer manifesting a creature card face-down (so it can be turned face up for its mana cost!)
  const manifestId =
    topIds.find((id) => state.cards[id] && isCreature(state.cards[id].card)) ?? topIds[0];
  const graveyardId = topIds.find((id) => id !== manifestId);

  moveCardToZone(state, manifestId, 'battlefield', {
    toOwnerId: controllerId,
    faceDown: true,
    events,
    onEnteredBattlefield: (enteredId) =>
      cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events),
  });

  if (graveyardId) {
    moveCardToZone(state, graveyardId, 'graveyard', { events });
  }

  const msg = `${player.name} manifests dread: puts 1 card onto the battlefield face down (2/2)${graveyardId ? ` and ${state.cards[graveyardId]?.card.name ?? '1 card'} into graveyard` : ''}.`;
  events.push(msg);
  appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
}

/**
 * CR 701.28 / CR 712.14: Transform double-faced card cleanly (`0 <-> 1`).
 * When transforming into a Planeswalker face (e.g. Liliana, Tamiyo, Nicol Bolas, Ral, Sorin, Ajani, Grist, Chandra)
 * or when Oracle specifies "exile ... return transformed", exiles & returns transformed under its owner's control
 * and ALWAYS initializes starting loyalty counters so transformed Planeswalkers NEVER die immediately at 0 loyalty!
 */
function executeTransformSelf(
  state: GameState,
  controllerId: string,
  stackItem: StackItem,
  events: string[],
  cb?: DynamicRuntimeCallbacks
): void {
  const self = state.cards[stackItem.sourceInstanceId];
  if (!self) return;
  const prevFace = self.activeFaceIndex ?? 0;
  const nextFace = prevFace === 0 ? 1 : 0;
  const probeNext: CardInstance = { ...self, activeFaceIndex: nextFace };
  const nextIsPlaneswalker = isActivePlaneswalker(probeNext);
  const prevIsPlaneswalker = isActivePlaneswalker(self);
  const faceText = `${stackItem.abilityText ?? ''} ${self.card.cardFaces?.[prevFace]?.oracleText ?? self.card.oracleText ?? ''}`;
  const isExileReturnTransform =
    /exile\s+[^.\n]*return\s+(?:it|her|him|them)\s+to\s+the\s+battlefield\s+transformed/i.test(faceText) ||
    (!prevIsPlaneswalker && nextIsPlaneswalker);

  // CR 400.7: Dies-trigger transformed return (Ojer Taq, Ojer Axonil, Ojer Kaslem, Ojer Pakpatiq) ONLY finds the
  // card if it is STILL in the graveyard — NEVER pull it back from exile if exiled in response!
  const isReturnFromGyTransform =
    self.zone === 'graveyard' &&
    /return\s+(?:it|her|him|them)\s+to\s+the\s+battlefield\s+(?:tapped\s+and\s+)?transformed/i.test(faceText);

  if (isReturnFromGyTransform) {
    const enterTapped = /\btapped\b/i.test(faceText);
    moveCardToZone(state, self.instanceId, 'battlefield', {
      toOwnerId: self.ownerId,
      tapped: enterTapped,
      activeFaceIndex: 1,
      events,
      onEnteredBattlefield: cb
        ? (enteredId) =>
            cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: self.ownerId }, events)
        : undefined,
    });
    const refreshed = state.cards[self.instanceId];
    if (refreshed) {
      if (/\bthree\s+time\s+counters?\b/i.test(faceText)) {
        applyCountersToPermanent(state, refreshed, 'time', 3, self.ownerId, cb, events);
      }
      if (isActivePlaneswalker(refreshed) && (refreshed.counters['loyalty'] ?? 0) <= 0) {
        const fallback = getStartingLoyalty(refreshed.card, 1);
        if (fallback > 0) refreshed.counters['loyalty'] = fallback;
      }
    }
    const backName =
      self.card.cardFaces?.[1]?.name ??
      (self.card.name.includes(' // ') ? self.card.name.split(' // ')[1] : `${self.card.name} (transformed)`);
    const retMsg = `${self.card.name} returns to the battlefield${enterTapped ? ' tapped and' : ''} transformed as ${backName}.`;
    events.push(retMsg);
    appendLog(state, 'ability', retMsg, { actorPlayerId: controllerId, cardName: self.card.name });
    return;
  }

  if (isExileReturnTransform && self.zone === 'battlefield') {
    const preservedExp = getInternalTagValue(self, 'player_experience');
    const preservedEnergy = getInternalTagValue(self, 'player_energy');
    const preservedRing = getInternalTagValue(self, 'player_ring_level');
    const preservedDungeon = getInternalTagValue(self, 'player_dungeon_room');
    const preservedEmblems = getInternalTagValue(self, 'player_emblems');

    moveCardToZone(state, self.instanceId, 'exile', { skipCommanderReplacement: true, events });
    const refreshed = state.cards[self.instanceId];
    if (refreshed) {
      if (preservedExp !== null) setInternalTag(refreshed, 'player_experience', preservedExp);
      if (preservedEnergy !== null) setInternalTag(refreshed, 'player_energy', preservedEnergy);
      if (preservedRing !== null) setInternalTag(refreshed, 'player_ring_level', preservedRing);
      if (preservedDungeon !== null) setInternalTag(refreshed, 'player_dungeon_room', preservedDungeon);
      if (preservedEmblems !== null) setInternalTag(refreshed, 'player_emblems', preservedEmblems);

      moveCardToZone(state, refreshed.instanceId, 'battlefield', {
        toOwnerId: refreshed.ownerId,
        activeFaceIndex: nextFace,
        events,
        onEnteredBattlefield: cb
          ? (enteredId) =>
              cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: refreshed.ownerId }, events)
          : undefined,
      });
      if (isActivePlaneswalker(refreshed) && (refreshed.counters['loyalty'] ?? 0) <= 0) {
        const initPw = initPlaneswalkerCounters(refreshed, {
          applyCounterReplacement: (amt, inst) =>
            applyCounterReplacements(state, inst.instanceId, 'loyalty', amt, 'etb', {
              actingPlayerId: inst.controllerId,
            }).finalAmount,
        });
        refreshed.counters = { ...initPw.counters };
        refreshed.notes = initPw.notes;
        if ((refreshed.counters['loyalty'] ?? 0) <= 0) {
          const fallback = getStartingLoyalty(refreshed.card, nextFace);
          if (fallback > 0) {
            const rep = applyCounterReplacements(state, refreshed.instanceId, 'loyalty', fallback, 'etb', {
              actingPlayerId: refreshed.controllerId,
            });
            if (rep.finalAmount > 0) refreshed.counters['loyalty'] = rep.finalAmount;
          }
        }
      }
    }
  } else {
    self.activeFaceIndex = nextFace;
    // CR 701.28a & CR 606.3: An in-place Planeswalker // Planeswalker transform (Arlinn Kord, Garruk Relentless)
    // remains the SAME game object — preserve existing loyalty counters, notes, and loyalty_activated_turn lock!
    // Only initialize starting loyalty in-place when transforming from a non-Planeswalker face at 0 loyalty.
    if (nextIsPlaneswalker && !prevIsPlaneswalker && (self.counters['loyalty'] ?? 0) <= 0) {
      const initPw = initPlaneswalkerCounters(self, {
        applyCounterReplacement: (amt, inst) =>
          applyCounterReplacements(state, inst.instanceId, 'loyalty', amt, 'etb', {
            actingPlayerId: inst.controllerId,
          }).finalAmount,
      });
      self.counters = { ...initPw.counters };
      self.notes = initPw.notes;
      if ((self.counters['loyalty'] ?? 0) <= 0) {
        const fallback = getStartingLoyalty(self.card, nextFace);
        if (fallback > 0) {
          const rep = applyCounterReplacements(state, self.instanceId, 'loyalty', fallback, 'etb', {
            actingPlayerId: self.controllerId,
          });
          if (rep.finalAmount > 0) self.counters['loyalty'] = rep.finalAmount;
        }
      }
    }
  }

  const newFaceName =
    self.card.cardFaces?.[nextFace]?.name ??
    (self.card.name.includes(' // ') ? self.card.name.split(' // ')[nextFace] : `${self.card.name} (face ${nextFace})`);

  const msg = `${self.card.name} transforms (active face -> ${newFaceName}).`;
  events.push(msg);
  appendLog(state, 'ability', msg, {
    actorPlayerId: controllerId,
    cardName: newFaceName,
    instanceId: self.instanceId,
  });
}

/**
 * CR 303.4f / 303.4g / 702.16c: Find a legal host (permanent or player) for an uncast Aura entering the battlefield
 * (e.g., tutored by Zur the Enchanter / Light-Paws or reanimated by Ghen / Sun Titan), honoring CR 613 Layer 4/6
 * effects and Protection without targeting (bypassing Shroud/Hexproof!).
 * Returns `null` when NO legal host exists (so CR 303.4g keeps the Aura in its prior zone!).
 */
function findLegalAuraHost(
  state: GameState,
  auraInst: CardInstance,
  controllerId: string,
  options?: {
    preferredHostId?: string;
    strictHostId?: string;
    layerMap?: ReturnType<typeof evaluateContinuousEffects> | null;
  }
): { kind: 'player' | 'card'; id: string } | null {
  if (!isAura(auraInst.card)) return null;
  const oracle = (auraInst.card.oracleText ?? '').toLowerCase();
  const enchPlayer = /\benchant\s+(?:target\s+)?(?:player|opponent)\b/i.test(oracle);
  if (enchPlayer) {
    if (options?.strictHostId) return null;
    const isCurse =
      /\benchant\s+(?:target\s+)?opponent\b/i.test(oracle) || /\bcurse\b/i.test(auraInst.card.typeLine);
    const targetPlayer = isCurse
      ? state.players.find((p) => !p.eliminated && p.id !== controllerId)
      : state.players.find((p) => !p.eliminated && p.id === controllerId) ??
        state.players.find((p) => !p.eliminated);
    return targetPlayer ? { kind: 'player', id: targetPlayer.id } : null;
  }

  const layerMap =
    options?.layerMap !== undefined
      ? options.layerMap
      : hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
  const auraProbe: CardInstance = { ...auraInst, controllerId };

  const checkHost = (host: CardInstance | undefined): boolean => {
    if (!host || host.zone !== 'battlefield' || isPhasedOut(host)) return false;
    if (host.instanceId === auraInst.instanceId) return false;
    const hostKws = getEffectiveKeywords(state, host.instanceId, layerMap);
    return isLegalAuraHost(auraProbe, host, layerMap, state.turnNumber, hostKws, state);
  };

  // Strict single-host requirement (e.g. Light-Paws: "put it onto the battlefield attached to Light-Paws")
  if (options?.strictHostId) {
    const strictHost = state.cards[options.strictHostId];
    return checkHost(strictHost) ? { kind: 'card', id: strictHost!.instanceId } : null;
  }

  const isDebuffAura =
    /\b(?:loses\s+all\s+(?:other\s+)?abilities|loses\s+all\s+other|is\s+a\s+colorless\s+forest\s+land|is\s+goaded|can't\s+attack|can't\s+block|doesn't\s+untap|gets\s+-\d+\/-\d+|you\s+control\s+enchanted)\b/i.test(
      oracle
    );

  // 1. Prefer explicit preferred host for beneficial Auras
  if (!isDebuffAura && options?.preferredHostId) {
    const pref = state.cards[options.preferredHostId];
    if (checkHost(pref)) {
      return { kind: 'card', id: pref!.instanceId };
    }
  }

  const legalHosts: CardInstance[] = [];
  for (const id of state.zones.battlefield) {
    const host = state.cards[id];
    if (checkHost(host)) {
      legalHosts.push(host!);
    }
  }
  if (legalHosts.length === 0) return null;

  const chosenHost = isDebuffAura
    ? legalHosts.find((h) => h.controllerId !== controllerId) ?? legalHosts[0]
    : legalHosts.find((h) => h.controllerId === controllerId && h.isCommander) ??
      legalHosts.find((h) => h.controllerId === controllerId) ??
      legalHosts[0];

  return chosenHost ? { kind: 'card', id: chosenHost.instanceId } : null;
}

function executeReanimate(
  state: GameState,
  controllerId: string,
  stackItem: StackItem,
  filter: string,
  maxMvSpec: string,
  tapped: boolean,
  destZoneRaw: string,
  events: string[],
  cb: DynamicRuntimeCallbacks
): void {
  const f = filter.toLowerCase();
  const maxMvLow = (maxMvSpec ?? '').trim().toLowerCase();
  let resolvedX: number | undefined = typeof stackItem.xValue === 'number' ? stackItem.xValue : undefined;
  if (
    resolvedX === undefined &&
    (maxMvLow === 'total_power_lte_x' || maxMvLow === 'power_lte_x' || maxMvLow === 'mv_lte_x')
  ) {
    const srcForLki = state.cards[stackItem.sourceInstanceId];
    const abLow = (stackItem.abilityText ?? stackItem.card?.oracleText ?? '').toLowerCase();
    if (
      srcForLki &&
      (/\b(?:its|this\s+creature's|'s)\s+power\b|\bwhere\s+x\s+is\b/.test(abLow) ||
        maxMvLow === 'total_power_lte_x' ||
        maxMvLow === 'power_lte_x')
    ) {
      if (srcForLki.lastKnownInfo) {
        resolvedX = Math.max(0, srcForLki.lastKnownInfo.power);
      } else if (srcForLki.zone === 'battlefield') {
        resolvedX = Math.max(0, getEffectivePowerToughness(state, srcForLki.instanceId)?.power ?? 0);
      } else {
        resolvedX = Math.max(0, parseStatNumber(srcForLki.card.power));
      }
    }
  }
  // Fail closed when X-capped reanimate (`mana_value_x_or_less` / `maxMvSpec === 'x'`) has no defined X!
  if (
    (f.includes('mana_value_x_or_less') ||
      maxMvLow === 'x' ||
      maxMvLow === 'total_power_lte_x' ||
      maxMvLow === 'power_lte_x' ||
      maxMvLow === 'mv_lte_x') &&
    typeof resolvedX !== 'number'
  ) {
    return;
  }

  // Moorland Rescuer ("return any number of other creature cards with total power X or less from your graveyard to the battlefield")
  if (destZoneRaw === 'battlefield' && maxMvLow === 'total_power_lte_x') {
    let budget = Math.max(0, resolvedX!);
    const gy = [...(state.zones.graveyards[controllerId] ?? [])].reverse();
    const candidates = gy
      .map((id) => state.cards[id])
      .filter(
        (c): c is CardInstance =>
          Boolean(
            c &&
              c.instanceId !== stackItem.sourceInstanceId &&
              isCreature(c.card) &&
              Math.max(0, parseStatNumber(c.card.power)) <= budget
          )
      )
      .sort((a, b) => parseStatNumber(b.card.power) - parseStatNumber(a.card.power));
    let moved = 0;
    for (const c of candidates) {
      const p = Math.max(0, parseStatNumber(c.card.power));
      if (p <= budget) {
        budget -= p;
        moved++;
        c.controllerId = controllerId;
        const enterTapped = tapped || evaluateEnteredTapped(state, c.instanceId).entersTapped;
        moveCardToZone(state, c.instanceId, 'battlefield', {
          toOwnerId: controllerId,
          tapped: enterTapped,
          events,
          onEnteredBattlefield: (enteredId) =>
            cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events),
        });
        recordStackAffectedId(stackItem, c.instanceId);
      }
    }
    events.push(`${stackItem.cardName} returns ${moved} creature card(s) with total power <= ${resolvedX} to the battlefield.`);
    return;
  }

  // Single-target power <= X or MV <= X reanimate (e.g. Ruthless Technomancer, Sandbender Scavengers)
  if (destZoneRaw === 'battlefield' && (maxMvLow === 'power_lte_x' || maxMvLow === 'mv_lte_x')) {
    const cap = Math.max(0, resolvedX ?? 0);
    const gyIds = state.zones.graveyards[controllerId] ?? [];
    const matchesBound = (c: CardInstance): boolean => {
      if (c.instanceId === stackItem.sourceInstanceId || !isCreature(c.card)) return false;
      const val =
        maxMvLow === 'power_lte_x' ? Math.max(0, parseStatNumber(c.card.power)) : Math.max(0, c.card.cmc ?? 0);
      return val <= cap;
    };
    const explicitRef = stackItem.targets.find((t) => t.type === 'card' && gyIds.includes(t.instanceId));
    const explicitCard = explicitRef && explicitRef.type === 'card' ? state.cards[explicitRef.instanceId] : undefined;
    const match =
      explicitCard && matchesBound(explicitCard)
        ? explicitCard
        : explicitCard
          ? undefined
          : [...gyIds]
              .reverse()
              .map((id) => state.cards[id])
              .filter((c): c is CardInstance => Boolean(c && matchesBound(c)))
              .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
    if (match) {
      match.controllerId = controllerId;
      const enterTapped = tapped || evaluateEnteredTapped(state, match.instanceId).entersTapped;
      moveCardToZone(state, match.instanceId, 'battlefield', {
        toOwnerId: controllerId,
        tapped: enterTapped,
        events,
        onEnteredBattlefield: (enteredId) =>
          cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events),
      });
      recordStackAffectedId(stackItem, match.instanceId);
      events.push(`${stackItem.cardName} returns ${match.card.name} from graveyard to the battlefield.`);
    }
    return;
  }

  const maxMv =
    !maxMvSpec || maxMvLow === 'any'
      ? Number.POSITIVE_INFINITY
      : maxMvLow === 'x'
        ? Math.max(0, stackItem.xValue!)
        : evaluateDynamicMetric(state, controllerId, maxMvSpec, stackItem);

  const searchOppOnly = f.startsWith('opp_') || f.includes('an_opponents_');
  const searchAny = f.startsWith('any_') || f === 'any_creature';
  const searchOwnOnly = !searchAny && !searchOppOnly;
  const gyPools = searchOppOnly
    ? state.players.filter((p) => p.id !== controllerId).map((p) => p.id)
    : searchOwnOnly
      ? [controllerId]
      : state.players.map((p) => p.id);

  // Patch Up ("Return up to three target creature cards with total mana value 3 or less from your graveyard to the battlefield.")
  if (
    destZoneRaw === 'battlefield' &&
    (f.includes('total_mana_value') ||
      f.includes('creature_total_mv') ||
      stackItem.cardName.trim().toLowerCase() === 'patch up')
  ) {
    const totalMvMatch = f.match(/total_mana_value_(\d+)_or_less/);
    const budgetCap = totalMvMatch
      ? parseInt(totalMvMatch[1], 10)
      : Number.isFinite(maxMv)
        ? Math.max(0, maxMv)
        : 3;
    const gy = [...(state.zones.graveyards[controllerId] ?? [])].reverse();
    const candidates = gy
      .map((id) => state.cards[id])
      .filter((c): c is CardInstance => Boolean(c && isCreature(c.card) && (c.card.cmc ?? 0) <= budgetCap))
      .sort((a, b) => (a.card.cmc ?? 0) - (b.card.cmc ?? 0));
    let budget = budgetCap;
    let moved = 0;
    for (const c of candidates) {
      if (moved >= 3) break;
      const mv = Math.max(0, c.card.cmc ?? 0);
      if (mv <= budget) {
        budget -= mv;
        moved++;
        c.controllerId = controllerId;
        const enterTapped = tapped || evaluateEnteredTapped(state, c.instanceId).entersTapped;
        moveCardToZone(state, c.instanceId, 'battlefield', {
          toOwnerId: controllerId,
          tapped: enterTapped,
          events,
          onEnteredBattlefield: (enteredId) =>
            cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events),
        });
      }
    }
    events.push(`${stackItem.cardName} returns ${moved} creature card(s) with total mana value <= ${budgetCap} to the battlefield.`);
    return;
  }

  // Extract structured count & modifier qualifiers before stripping prefixes/suffixes
  let maxCount = 1;
  if (
    /(?:^|_)all_/.test(f) ||
    /\b(?:put|return)\s+all\s+(?:[a-z]+\s+){0,3}cards?\b/i.test(stackItem.abilityText ?? '')
  ) {
    maxCount = Number.POSITIVE_INFINITY;
  } else if (/up_to_two|two_target|two_/.test(f)) maxCount = 2;
  else if (/up_to_three|three_target|three_/.test(f)) maxCount = 3;
  else if (/up_to_four|four_/.test(f)) maxCount = 4;

  const requireNonlegendary = /\bnonlegendary\b/.test(f.replace(/_/g, ' '));
  const requireLegendary = !requireNonlegendary && /(?:^|_)legendary(?:_|$)/.test(f);
  const requireLesserMv = f.includes('lesser_mana_value');
  // Fail closed if `lesser_mana_value` trigger (e.g. Orah) arrived without a known dying MV!
  if (requireLesserMv && typeof stackItem.xValue !== 'number') {
    return;
  }
  const requireAnother = /(?:^|_)another_/.test(f);
  const powCapMatch = f.match(/(?:with_)?power_(\d+)_or_less/) ?? f.match(/creature_pow(\d+)/);
  const maxPowerCap = powCapMatch ? parseInt(powCapMatch[1], 10) : null;
  const maxToughMatch = f.match(/(?:with_)?toughness_(\d+)_or_less/);
  const maxToughCap = maxToughMatch ? parseInt(maxToughMatch[1], 10) : null;
  let effectiveMaxMv = maxMv;
  if (/with_mana_value_x_or_less|mana_value_x_or_less/.test(f)) {
    if (typeof stackItem.xValue === 'number') {
      effectiveMaxMv = Math.min(effectiveMaxMv, Math.max(0, stackItem.xValue));
    } else {
      effectiveMaxMv = -1; // Fail closed when X is missing
    }
  }
  const inlineMvCap = f.match(/with_mana_value_(\d+)_or_less|mana_value_(\d+)_or_less|mv_lte_(\d+)/);
  if (inlineMvCap) {
    const parsedBound = parseInt(inlineMvCap[1] ?? inlineMvCap[2] ?? inlineMvCap[3], 10);
    if (!Number.isNaN(parsedBound)) {
      effectiveMaxMv = Math.min(effectiveMaxMv, parsedBound);
    }
  }
  const strictLessMvCap = requireLesserMv ? stackItem.xValue! : Number.POSITIVE_INFINITY;

  // Iteratively strip ALL leading qualifiers (`own_`, `any_`, `opp_`, `your_`, `up_to_two_`, `another_`, `target_`, `nonlegendary_`)
  // and trailing qualifiers (`_with_lesser_mana_value`, `_from_your_graveyard`, `_cards`, `_card`).
  let cleanFilter = f;
  let prevFilter = '';
  while (cleanFilter !== prevFilter) {
    prevFilter = cleanFilter;
    cleanFilter = cleanFilter
      .replace(
        /^(?:own_|any_|opp_|your_|an_opponents_|all_|up_to_(?:one|two|three|four|\d+)_|(?:one|two|three|four)_|another_|a_|an_|target_|nonlegendary_|legendary_|nonland_)/,
        ''
      )
      .replace(
        /(?:_with_lesser_mana_value|_with_mana_value_[^_]+(?:_or_less)?|(?:_with)?_(?:power|toughness)_\d+_or_less|_from_(?:your|a|an_opponents)_graveyard|_cards?)$/,
        ''
      );
  }
  const requireNonland = f.includes('nonland');

  const matchesSingleBranch = (c: CardInstance, branchRaw: string): boolean => {
    const b = branchRaw.trim();
    if (!b || b === 'any' || b === 'card' || b === 'target') return true;
    const powBranch = b.match(/^creature_pow(\d+)$/);
    if (powBranch) return isCreature(c.card) && parseStatNumber(c.card.power) <= parseInt(powBranch[1], 10);
    if (b === 'creature') return isCreature(c.card);
    if (b === 'artifact') return isArtifact(c.card);
    if (b === 'enchantment') return isEnchantment(c.card);
    if (b === 'non_aura_enchantment') return isEnchantment(c.card) && !isAura(c.card);
    if (b === 'land') return isLand(c.card);
    if (b === 'planeswalker') return isPlaneswalker(c.card);
    if (b === 'permanent') return isPermanentCard(c.card);
    if (b === 'inst_sorc' || b === 'instant_or_sorcery' || b === 'instant_sorcery') {
      return isInstant(c.card) || isSorcery(c.card);
    }
    if (b === 'instant') return isInstant(c.card);
    if (b === 'sorcery') return isSorcery(c.card);
    if (b === 'historic') {
      return isArtifact(c.card) || isLegendary(c.card) || c.card.typeLine.toLowerCase().includes('saga');
    }
    if (b === 'nonland') return !isLand(c.card);
    return hasSubtype(c.card, b);
  };

  // Handle compound `_or_` and comma-like multi-type filters (e.g. `plant_treefolk_or_land`, `artifact_creature_or_non_aura_enchantment`)
  const branches = cleanFilter
    ? cleanFilter.includes('_or_')
      ? cleanFilter
          .split('_or_')
          .flatMap((seg) =>
            seg === 'plant_treefolk'
              ? ['plant', 'treefolk']
              : seg === 'artifact_creature'
                ? ['artifact', 'creature']
                : [seg]
          )
          .filter(Boolean)
      : [cleanFilter]
    : ['any'];

  // CR 602.2b: Cards sacrificed to pay THIS ability's activation cost were NOT in the graveyard when targets were chosen (Goblin Engineer, Ghen)!
  const sacExcludedIds = new Set<string>();
  if (stackItem.id) {
    const safeId = stackItem.id.replace(/[^a-zA-Z0-9_]/g, '_');
    const lkiAnchor = getStablePlayerTagAnchor(state, controllerId) ?? state.cards[stackItem.sourceInstanceId];
    const rawExcluded = lkiAnchor ? getInternalTagValue(lkiAnchor, `sac_paid_ids_${safeId}`) : null;
    if (rawExcluded) {
      for (const exId of rawExcluded.split(',')) {
        if (exId.trim()) sacExcludedIds.add(exId.trim());
      }
    }
  }

  const matchesCard = (c: CardInstance): boolean => {
    if (sacExcludedIds.has(c.instanceId)) return false;
    if (requireAnother && c.instanceId === stackItem.sourceInstanceId) return false;
    if (c.card.cmc > effectiveMaxMv) return false;
    if (requireLesserMv && c.card.cmc >= strictLessMvCap) return false;
    if (requireNonlegendary && isLegendary(c.card)) return false;
    if (requireLegendary && !isLegendary(c.card)) return false;
    if (requireNonland && isLand(c.card)) return false;
    if (maxPowerCap !== null && (!isCreature(c.card) || parseStatNumber(c.card.power) > maxPowerCap)) return false;
    if (maxToughCap !== null && (!isCreature(c.card) || parseStatNumber(c.card.toughness) > maxToughCap)) return false;
    return branches.some((b) => matchesSingleBranch(c, b));
  };

  const chosenIds: string[] = [];
  const hasExplicitCardTarget = stackItem.targets.some((t) => t.type === 'card');
  for (const ref of stackItem.targets) {
    if (chosenIds.length >= maxCount) break;
    if (ref.type !== 'card') continue;
    if (chosenIds.includes(ref.instanceId)) continue;
    const c = state.cards[ref.instanceId];
    if (c && c.zone === 'graveyard' && gyPools.includes(c.ownerId) && matchesCard(c)) {
      chosenIds.push(c.instanceId);
    }
  }
  // If explicit card target(s) were supplied by caller, NEVER silently retarget a different GY card when they leave/become illegal!
  if (!hasExplicitCardTarget && chosenIds.length < maxCount) {
    for (const pid of gyPools) {
      if (chosenIds.length >= maxCount) break;
      const gy = [...(state.zones.graveyards[pid] ?? [])].reverse();
      for (const id of gy) {
        if (chosenIds.length >= maxCount) break;
        if (chosenIds.includes(id)) continue;
        const c = state.cards[id];
        if (c && matchesCard(c)) {
          chosenIds.push(id);
        }
      }
    }
  }

  if (chosenIds.length === 0) {
    const msg = `${stackItem.cardName} finds no eligible card in graveyard to return.`;
    events.push(msg);
    appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
    return;
  }
  const dest = destZoneRaw === 'hand' ? 'hand' : destZoneRaw === 'top' ? 'library' : 'battlefield';
  for (const chosenId of chosenIds) {
    const chosen = state.cards[chosenId];
    if (!chosen) continue;
    if (dest === 'battlefield') {
      // CR 303.4g: An uncast Aura with NO legal host remains in its current zone (never enters battlefield / never triggers ETB)!
      let preselectedAuraHost: { kind: 'player' | 'card'; id: string } | null = null;
      if (isAura(chosen.card)) {
        preselectedAuraHost = findLegalAuraHost(state, chosen, controllerId);
        if (!preselectedAuraHost) {
          events.push(`${chosen.card.name} has no legal object to enchant and remains in graveyard.`);
          continue;
        }
      }
      chosen.controllerId = controllerId;
      const enterTapped = tapped || evaluateEnteredTapped(state, chosenId).entersTapped;
      moveCardToZone(state, chosenId, 'battlefield', {
        toOwnerId: controllerId,
        tapped: enterTapped,
        events,
        onEnteredBattlefield: (enteredId) => {
          const ent = state.cards[enteredId];
          if (ent && isAura(ent.card) && preselectedAuraHost) {
            ent.attachedTo = preselectedAuraHost.id;
          }
          cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
          if (ent && isLand(ent.card)) {
            cb.fireTrigger(state, 'landfall', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
          }
        },
      });
      recordStackAffectedId(stackItem, chosenId);
    } else if (dest === 'library') {
      moveCardToZone(state, chosenId, 'library', { position: 'top', events });
    } else {
      moveCardToZone(state, chosenId, 'hand', { events });
    }

    const msg = `${stackItem.cardName} returns ${chosen.card.name} from graveyard to ${dest}.`;
    events.push(msg);
    appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: chosen.card.name });
  }
}

function executeTutor(
  state: GameState,
  controllerId: string,
  stackItem: StackItem,
  filter: string,
  toZoneRaw: string,
  tapped: boolean,
  count: number,
  maxMvSpec: string | undefined,
  events: string[],
  cb: DynamicRuntimeCallbacks
): void {
  const lib = state.zones.libraries[controllerId] ?? [];
  const f = filter.toLowerCase();
  const maxMv =
    !maxMvSpec || maxMvSpec === 'any'
      ? Number.POSITIVE_INFINITY
      : evaluateDynamicMetric(state, controllerId, maxMvSpec, stackItem);

  const matches = (c: CardInstance): boolean => {
    if (c.card.cmc > maxMv) return false;
    const tl = c.card.typeLine.toLowerCase();
    if (!f || f === 'any' || f === 'card') return true;
    if (f === 'basic_land') return isBasicLand(c.card);
    if (f === 'land') return isLand(c.card);
    if (f === 'nonbasic_land') return isLand(c.card) && !isBasicLand(c.card);
    if (f === 'creature') return isCreature(c.card);
    if (f === 'artifact') return isArtifact(c.card);
    if (f === 'enchantment') return isEnchantment(c.card);
    if (f === 'planeswalker') return isPlaneswalker(c.card);
    if (f === 'instant') return isInstant(c.card);
    if (f === 'sorcery') return isSorcery(c.card);
    if (f === 'inst_sorc' || f === 'instant_or_sorcery') return isInstant(c.card) || isSorcery(c.card);
    if (f === 'artifact_or_enchantment') return isArtifact(c.card) || isEnchantment(c.card);
    if (f === 'equipment') return tl.includes('equipment');
    if (f === 'aura') return tl.includes('aura');
    if (f === 'legendary') return isLegendary(c.card);
    if (f === 'historic') return isArtifact(c.card) || isLegendary(c.card) || tl.includes('saga');
    if (f.startsWith('card_named_')) {
      const targetSlug = f.slice('card_named_'.length);
      const cardSlug = c.card.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '');
      const frontSlug = c.card.name
        .split(/\s*\/\/\s*/)[0]
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '');
      return cardSlug === targetSlug || frontSlug === targetSlug;
    }
    const subs = f.split(/_or_|_/).filter((s) => s.length > 0 && s !== 'card' && s !== 'cards');
    return subs.some((sub) => hasSubtype(c.card, sub) || tl.includes(sub));
  };

  const dest =
    toZoneRaw === 'battlefield'
      ? 'battlefield'
      : toZoneRaw === 'top' || toZoneRaw === 'top_of_library'
        ? 'library'
        : toZoneRaw === 'graveyard'
          ? 'graveyard'
          : toZoneRaw === 'exile'
            ? 'exile'
            : 'hand';

  const strictSelfHost =
    dest === 'battlefield' &&
    (stackItem.cardName.toLowerCase().includes('light-paws') ||
      /attached\s+to\s+(?:light-paws|this\s+creature)/i.test(stackItem.abilityText ?? ''));

  const foundEntries: Array<{ id: string; auraHost?: { kind: 'player' | 'card'; id: string } }> = [];
  for (const id of [...lib]) {
    if (foundEntries.length >= count) break;
    const inst = state.cards[id];
    if (!inst || !matches(inst)) continue;
    if (dest === 'battlefield' && isAura(inst.card)) {
      // CR 303.4g / 702.16c: Check for a legal Aura host BEFORE moving onto battlefield!
      const legalHost = findLegalAuraHost(
        state,
        inst,
        controllerId,
        strictSelfHost ? { strictHostId: stackItem.sourceInstanceId } : undefined
      );
      if (!legalHost) continue;
      foundEntries.push({ id, auraHost: legalHost });
    } else {
      foundEntries.push({ id });
    }
  }

  const sourceCard = state.cards[stackItem.sourceInstanceId]?.card ?? stackItem.card;
  const oracleSaysReveal = Boolean(
    sourceCard?.oracleText && /\breveal\b/i.test(sourceCard.oracleText)
  );
  const shouldRevealTutor = oracleSaysReveal || (f !== '' && f !== 'any' && f !== 'card');

  if (dest === 'library') {
    // CR 701.20: Shuffle library first, then put tutored card(s) on top!
    shufflePlayerLibrary(state, controllerId);
  }

  for (const { id, auraHost } of foundEntries) {
    if (dest === 'battlefield') {
      moveCardToZone(state, id, 'battlefield', {
        toOwnerId: controllerId,
        tapped,
        events,
        onEnteredBattlefield: (enteredId) => {
          const ent = state.cards[enteredId];
          if (ent && isAura(ent.card) && auraHost) {
            ent.attachedTo = auraHost.id;
          }
          cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
          if (ent && isLand(ent.card)) {
            cb.fireTrigger(state, 'landfall', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
          }
        },
      });
    } else if (dest === 'library') {
      moveCardToZone(state, id, 'library', {
        position: 'top',
        revealTo: shouldRevealTutor ? ['all'] : undefined,
        events,
      });
    } else {
      moveCardToZone(state, id, dest, {
        revealTo: shouldRevealTutor && dest === 'hand' ? ['all'] : undefined,
        events,
      });
      // Imprint ETB tutor (e.g. Strata Scythe): record exiled card's name on source permanent!
      if (
        dest === 'exile' &&
        sourceCard?.oracleText &&
        /\bimprint\b/i.test(sourceCard.oracleText)
      ) {
        const srcPerm = state.cards[stackItem.sourceInstanceId];
        const exiledInst = state.cards[id];
        if (srcPerm && exiledInst && exiledInst.zone === 'exile') {
          setInternalTag(srcPerm, 'imprinted_name', exiledInst.card.name);
        }
      }
    }
  }

  if (dest !== 'library') {
    shufflePlayerLibrary(state, controllerId);
  }

  const msg = `${stackItem.cardName} tutors ${foundEntries.length} card(s) to ${dest}.`;
  events.push(msg);
  appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
}

function executeImpulse(
  state: GameState,
  controllerId: string,
  amount: number,
  targetScope: string,
  stackItem: StackItem,
  events: string[]
): void {
  const players =
    targetScope === 'opp'
      ? state.players.filter((p) => p.id !== controllerId && !p.eliminated).slice(0, 1)
      : targetScope === 'each'
        ? state.players.filter((p) => !p.eliminated)
        : targetScope === 'each_opp'
          ? state.players.filter((p) => p.id !== controllerId && !p.eliminated)
          : state.players.filter((p) => p.id === controllerId && !p.eliminated);

  let exiled = 0;
  const batchKeys = new Set<string>();
  for (const p of players) {
    for (let i = 0; i < amount; i++) {
      const topId = state.zones.libraries[p.id]?.[0];
      if (!topId) break;
      const inst = state.cards[topId];
      moveCardToZone(state, topId, 'exile', { events, batchedGyLeaveKeys: batchKeys });
      if (inst && inst.zone === 'exile') {
        setInternalTag(inst, 'impulse_playable', `${controllerId}@${state.turnNumber + 1}`);
      }
      exiled++;
    }
  }
  const msg = `${stackItem.cardName} impulse-exiles ${exiled} card(s) (playable until end of turn).`;
  events.push(msg);
  appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
}

function executeProliferate(
  state: GameState,
  controllerId: string,
  times: number,
  stackItem: StackItem,
  events: string[],
  cb: DynamicRuntimeCallbacks
): void {
  const iterations = Math.max(1, Math.min(10, times));
  let totalPerms = 0;
  let totalPlayers = 0;
  for (let t = 0; t < iterations; t++) {
    for (const id of [...state.zones.battlefield]) {
      const inst = state.cards[id];
      if (!inst || inst.zone !== 'battlefield' || isPhasedOut(inst)) continue;
      const isOwn = inst.controllerId === controllerId;
      let touched = false;
      for (const [k, v] of Object.entries(inst.counters)) {
        if (isInternalCounter(k) || v <= 0) continue;
        // Proliferate beneficial counters on own permanents, negative counters (-1/-1, stun, finality) on opponents
        const isNegative = k === '-1/-1' || k === 'stun' || k === 'finality';
        if ((isOwn && !isNegative) || (!isOwn && isNegative)) {
          const rep = applyCounterReplacements(state, id, k, 1, 'effect', { actingPlayerId: controllerId });
          if (rep.finalAmount > 0) {
            inst.counters[k] = v + rep.finalAmount;
            touched = true;
            emitTrigger(
              cb,
              state,
              'counters_put',
              {
                sourceInstanceId: id,
                actorPlayerId: controllerId,
                counterType: k,
                counterAmount: rep.finalAmount,
                xValue: rep.finalAmount,
              },
              events
            );
          }
        }
      }
      if (touched) totalPerms++;
    }
    for (const opp of state.players) {
      if (opp.id !== controllerId && !opp.eliminated && opp.poison > 0) {
        const delta = applyVorinclexPoison(state, controllerId, 1);
        if (delta > 0) {
          opp.poison += delta;
          totalPlayers++;
        }
      }
    }
  }
  const msg = `${stackItem.cardName} proliferates ${iterations}x (${totalPerms} permanent update(s), ${totalPlayers} player poison update(s)).`;
  events.push(msg);
  appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
}

function executePopulate(
  state: GameState,
  controllerId: string,
  times: number,
  stackItem: StackItem,
  events: string[],
  cb: DynamicRuntimeCallbacks
): void {
  const iterations = Math.max(1, Math.min(10, times));
  for (let t = 0; t < iterations; t++) {
    const token = state.zones.battlefield
      .map((id) => state.cards[id])
      .find((c) => c && !isPhasedOut(c) && c.controllerId === controllerId && c.isToken && isCreature(c.card));
    if (!token) break;
    spawnDynamicTokens(
      state,
      controllerId,
      {
        count: 1,
        name: token.card.name,
        power: parseStatNumber(token.card.power),
        toughness: parseStatNumber(token.card.toughness),
        colors: [...token.card.colors],
        typeLine: token.card.typeLine,
        keywords: [...token.card.keywords],
      },
      events,
      cb
    );
  }
  const msg = `${stackItem.cardName} populates ${iterations}x.`;
  events.push(msg);
  appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
}

function executeExplore(
  state: GameState,
  controllerId: string,
  target: CardInstance | null,
  times: number,
  stackItem: StackItem,
  events: string[],
  cb?: DynamicRuntimeCallbacks
): void {
  const iterations = Math.max(1, Math.min(10, times));
  for (let t = 0; t < iterations; t++) {
    const lib = state.zones.libraries[controllerId] ?? [];
    const topId = lib[0];
    if (!topId || !state.cards[topId]) {
      if (target && target.zone === 'battlefield') {
        applyCountersToPermanent(state, target, '+1/+1', 1, controllerId, cb, events);
      }
      continue;
    }
    const topCard = state.cards[topId];
    if (isLand(topCard.card)) {
      moveCardToZone(state, topId, 'hand', { revealTo: ['all'], events });
    } else {
      if (target && target.zone === 'battlefield') {
        applyCountersToPermanent(state, target, '+1/+1', 1, controllerId, cb, events);
      }
      // Put nonland into graveyard if high MV or keep on top (deterministic heuristic: bin if cmc >= 5)
      if (topCard.card.cmc >= 5) {
        moveCardToZone(state, topId, 'graveyard', { events });
      } else {
        topCard.revealedTo = ['all'];
      }
    }
  }
  const msg = `${target?.card.name ?? stackItem.cardName} explores ${iterations}x.`;
  events.push(msg);
  appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
}

function executeConnive(
  state: GameState,
  controllerId: string,
  target: CardInstance | null,
  amount: number,
  stackItem: StackItem,
  events: string[],
  cb: DynamicRuntimeCallbacks
): void {
  const n = Math.max(1, Math.min(10, amount));
  cb.drawCards(state, controllerId, n, events);
  let nonlandDiscarded = 0;
  for (let i = 0; i < n; i++) {
    const hand = state.zones.hands[controllerId] ?? [];
    if (hand.length === 0) break;
    const discId = hand[hand.length - 1];
    const discCard = state.cards[discId];
    if (discCard && !isLand(discCard.card)) nonlandDiscarded++;
    moveCardToZone(state, discId, 'graveyard', { events });
    emitTrigger(cb, state, 'discard', { sourceInstanceId: discId, actorPlayerId: controllerId }, events);
  }
  if (target && target.zone === 'battlefield' && nonlandDiscarded > 0) {
    applyCountersToPermanent(state, target, '+1/+1', nonlandDiscarded, controllerId, cb, events);
  }
  const msg = `${target?.card.name ?? stackItem.cardName} connives ${n} (+${nonlandDiscarded} +1/+1 counter(s)).`;
  events.push(msg);
  appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
}

function executeAmass(
  state: GameState,
  controllerId: string,
  subtype: string,
  amount: number,
  stackItem: StackItem,
  events: string[],
  cb: DynamicRuntimeCallbacks
): void {
  const n = Math.max(1, amount);
  const displaySub = formatKeywordDisplay(subtype || 'Zombie');
  let army = state.zones.battlefield
    .map((id) => state.cards[id])
    .find(
      (c) =>
        c &&
        !isPhasedOut(c) &&
        c.controllerId === controllerId &&
        isCreature(c.card) &&
        c.card.typeLine.toLowerCase().includes('army')
    );

  if (!army) {
    const ids = spawnDynamicTokens(
      state,
      controllerId,
      {
        count: 1,
        name: `${displaySub} Army`,
        power: 0,
        toughness: 0,
        colors: ['B'],
        typeLine: `Token Creature — ${displaySub} Army`,
      },
      events,
      cb
    );
    army = ids[0] ? state.cards[ids[0]] : undefined;
  }

  if (army) {
    applyCountersToPermanent(state, army, '+1/+1', n, controllerId, cb, events);
  }
  const msg = `${stackItem.cardName} amasses ${displaySub}s ${n}.`;
  events.push(msg);
  appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
}

function executeBlinkPermanent(
  state: GameState,
  target: CardInstance,
  returnControllerId: string,
  tapped: boolean,
  events: string[],
  cb: DynamicRuntimeCallbacks
): void {
  if (target.zone !== 'battlefield' || isPhasedOut(target)) return;
  const wasToken = target.isToken;
  const preservedExp = getInternalTagValue(target, 'player_experience');
  const preservedEnergy = getInternalTagValue(target, 'player_energy');
  const preservedRing = getInternalTagValue(target, 'player_ring_level');
  const preservedDungeon = getInternalTagValue(target, 'player_dungeon_room');
  const preservedEmblems = getInternalTagValue(target, 'player_emblems');

  // CR 400.7: Leaving the battlefield detaches any Equipment/Auras attached to this permanent
  for (const bfId of state.zones.battlefield) {
    const att = state.cards[bfId];
    if (att && att.attachedTo === target.instanceId) {
      att.attachedTo = undefined;
    }
  }

  moveCardToZone(state, target.instanceId, 'exile', { skipCommanderReplacement: true, events });
  if (wasToken || !state.cards[target.instanceId]) return;

  const refreshed = state.cards[target.instanceId];
  refreshed.counters = {};
  refreshed.damageMarked = 0;
  refreshed.powerMod = 0;
  refreshed.toughnessMod = 0;
  refreshed.tempPowerMod = 0;
  refreshed.tempToughnessMod = 0;
  refreshed.grantedKeywords = [];
  refreshed.tempGrantedKeywords = [];
  refreshed.faceDown = false;
  refreshed.attachedTo = undefined;
  refreshed.notes = undefined;
  if (preservedExp !== null) setInternalTag(refreshed, 'player_experience', preservedExp);
  if (preservedEnergy !== null) setInternalTag(refreshed, 'player_energy', preservedEnergy);
  if (preservedRing !== null) setInternalTag(refreshed, 'player_ring_level', preservedRing);
  if (preservedDungeon !== null) setInternalTag(refreshed, 'player_dungeon_room', preservedDungeon);
  if (preservedEmblems !== null) setInternalTag(refreshed, 'player_emblems', preservedEmblems);

  moveCardToZone(state, refreshed.instanceId, 'battlefield', {
    toOwnerId: returnControllerId,
    tapped,
    events,
    onEnteredBattlefield: (enteredId) => {
      cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: returnControllerId }, events);
      if (state.cards[enteredId] && isLand(state.cards[enteredId].card)) {
        cb.fireTrigger(state, 'landfall', { sourceInstanceId: enteredId, actorPlayerId: returnControllerId }, events);
      }
    },
  });
  // CR 400.7 / CR 302.6: The returned card is a brand-new battlefield object with summoning sickness if creature!
  refreshed.summoningSick = isCreature(refreshed.card);
  refreshed.enteredBattlefieldTurn = state.turnNumber;
}

function executeGoadPermanent(
  state: GameState,
  target: CardInstance,
  goaderId: string,
  events: string[]
): void {
  if (target.zone !== 'battlefield' || isPhasedOut(target) || !isCreature(target.card)) return;
  const existing = getInternalTagValue(target, 'goaded_by');
  const etbTurn = target.enteredBattlefieldTurn ?? 0;
  const entry = `${goaderId}@${etbTurn}`;
  const list = existing ? existing.split(',').filter(Boolean) : [];
  if (!list.includes(entry)) {
    list.push(entry);
    setInternalTag(target, 'goaded_by', list.join(','));
  }
  events.push(`${target.card.name} is goaded.`);
}

function executePhaseOutPermanent(
  state: GameState,
  target: CardInstance,
  events: string[]
): void {
  if (target.zone !== 'battlefield' || isPhasedOut(target)) return;
  setInternalTag(target, 'phased_out', 'direct');
  removePermanentFromCombat(state, target.instanceId);
  for (const id of state.zones.battlefield) {
    const other = state.cards[id];
    if (other && other.attachedTo === target.instanceId && !isPhasedOut(other)) {
      setInternalTag(other, 'phased_out', 'indirect');
    }
  }
  events.push(`${target.card.name} phases out.`);
}

function executeFightOrBite(
  state: GameState,
  controllerId: string,
  stackItem: StackItem,
  isBite: boolean,
  events: string[],
  cb: DynamicRuntimeCallbacks,
  fightFilter = '',
  forcedOwnCreature?: CardInstance
): void {
  const fLow = fightFilter.toLowerCase();
  const cardRefs = stackItem.targets
    .filter((t): t is { type: 'card'; instanceId: string } => t.type === 'card')
    .map((t) => state.cards[t.instanceId])
    .filter((c): c is CardInstance => Boolean(c && c.zone === 'battlefield' && !isPhasedOut(c) && isInstanceEffectiveCreature(state, c)));

  // CR 701.12b: If a permanent's own self-fight triggered ability ("~ fights up to one target creature", e.g. Apex Altisaur, Kogla)
  // resolves after that permanent left the battlefield, neither creature deals damage — NEVER substitute another random creature!
  const srcCard = state.cards[stackItem.sourceInstanceId];
  const requiresOtherOwn =
    fLow.includes('other_creature') ||
    fLow.includes('another_creature') ||
    fLow.includes('entering_wolf') ||
    fLow.includes('entering_creature');
  const isSelfFightTrigger =
    stackItem.kind === 'triggered_ability' &&
    !requiresOtherOwn &&
    Boolean(srcCard && isCreature(srcCard.card)) &&
    !forcedOwnCreature &&
    !cardRefs.some((c) => c.controllerId === controllerId);
  if (isSelfFightTrigger) {
    if (!srcCard || srcCard.zone !== 'battlefield' || isPhasedOut(srcCard) || !isInstanceEffectiveCreature(state, srcCard)) {
      events.push(`${stackItem.cardName} left the battlefield — fight trigger has no effect (CR 701.12b).`);
      return;
    }
  }

  let ownCreature: CardInstance | undefined = forcedOwnCreature;
  if (!ownCreature) {
    if (fLow.includes('entering_wolf')) {
      ownCreature =
        cardRefs.find((c) => c.controllerId === controllerId && c.instanceId !== stackItem.sourceInstanceId) ??
        [...state.zones.battlefield]
          .reverse()
          .map((id) => state.cards[id])
          .find(
            (c) =>
              c &&
              !isPhasedOut(c) &&
              c.controllerId === controllerId &&
              c.instanceId !== stackItem.sourceInstanceId &&
              isInstanceEffectiveCreature(state, c) &&
              hasSubtype(c.card, 'wolf', state, controllerId)
          );
    } else if (requiresOtherOwn) {
      ownCreature =
        cardRefs.find((c) => c.controllerId === controllerId && c.instanceId !== stackItem.sourceInstanceId) ??
        state.zones.battlefield
          .map((id) => state.cards[id])
          .find(
            (c) =>
              c &&
              !isPhasedOut(c) &&
              c.controllerId === controllerId &&
              c.instanceId !== stackItem.sourceInstanceId &&
              isInstanceEffectiveCreature(state, c) &&
              canTargetPermanent(state, c.instanceId, controllerId)
          );
    } else {
      ownCreature =
        cardRefs.find((c) => c.controllerId === controllerId) ??
        (srcCard && srcCard.zone === 'battlefield' && !isPhasedOut(srcCard) && isInstanceEffectiveCreature(state, srcCard)
          ? srcCard
          : state.zones.battlefield
              .map((id) => state.cards[id])
              .find((c) => c && !isPhasedOut(c) && c.controllerId === controllerId && isInstanceEffectiveCreature(state, c)));
    }
  }

  const fightLayerMap = hasActiveLayerEffects(state)
    ? evaluateContinuousEffects(state, { battlefieldOnly: true })
    : null;
  const explicitOppTarget =
    cardRefs.find((c) => c.instanceId !== ownCreature?.instanceId && c.controllerId !== controllerId) ??
    cardRefs.find((c) => c.instanceId !== ownCreature?.instanceId);
  let oppCreature = explicitOppTarget;
  if (!oppCreature && ownCreature) {
    const oppCandidates = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter(
        (c): c is CardInstance =>
          Boolean(
            c &&
              !isPhasedOut(c) &&
              c.controllerId !== controllerId &&
              isCreature(c.card) &&
              canTargetPermanent(state, c.instanceId, controllerId, fightLayerMap)
          )
      );
    const isOptionalUpToOne =
      !isBite &&
      /\b(?:up\s+to\s+one|you\s+may)\b/i.test(stackItem.abilityText ?? stackItem.card?.oracleText ?? '');
    if (isOptionalUpToOne && oppCandidates.length > 0) {
      const ownPtNow = getEffectivePowerToughness(state, ownCreature.instanceId, fightLayerMap);
      const ownRemTgh = ownPtNow?.remainingToughness ?? 1;
      const ownPowNow = Math.max(0, ownPtNow?.power ?? 0);
      const ownKwsNow = getEffectiveKeywords(state, ownCreature.instanceId, fightLayerMap);
      const ownIndest = hasKeyword(ownKwsNow, 'indestructible');
      const ownDT = hasKeyword(ownKwsNow, 'deathtouch');
      const safeOpps = oppCandidates.filter((cand) => {
        if (ownIndest) return true;
        const cPt = getEffectivePowerToughness(state, cand.instanceId, fightLayerMap);
        const cPow = Math.max(0, cPt?.power ?? 0);
        if (cPow === 0) return true;
        const cKws = getEffectiveKeywords(state, cand.instanceId, fightLayerMap);
        if (hasKeyword(cKws, 'deathtouch')) return false;
        return cPow < ownRemTgh;
      });
      if (safeOpps.length === 0) {
        events.push(`${ownCreature.card.name} declines optional fight to avoid lethal damage.`);
        return;
      }
      safeOpps.sort((a, b) => {
        const ptA = getEffectivePowerToughness(state, a.instanceId, fightLayerMap);
        const ptB = getEffectivePowerToughness(state, b.instanceId, fightLayerMap);
        const killA = ownDT || ownPowNow >= (ptA?.remainingToughness ?? 1) ? 1 : 0;
        const killB = ownDT || ownPowNow >= (ptB?.remainingToughness ?? 1) ? 1 : 0;
        if (killB !== killA) return killB - killA;
        return (ptB?.power ?? 0) - (ptA?.power ?? 0);
      });
      oppCreature = safeOpps[0];
    } else {
      oppCreature = oppCandidates[0];
    }
  }

  if (!ownCreature || !oppCreature) return;
  const powA = Math.max(0, getEffectivePowerToughness(state, ownCreature.instanceId, fightLayerMap)?.power ?? 0);
  const oppPtBefore = getEffectivePowerToughness(state, oppCreature.instanceId, fightLayerMap);
  const powB = Math.max(0, oppPtBefore?.power ?? 0);
  const ownKws = getEffectiveKeywords(state, ownCreature.instanceId, fightLayerMap);
  const isRamThroughTrample =
    isBite &&
    stackItem.cardName.trim().toLowerCase() === 'ram through' &&
    hasKeyword(ownKws, 'trample');

  if (isRamThroughTrample && oppPtBefore) {
    const lethalNeeded = hasKeyword(ownKws, 'deathtouch')
      ? 1
      : Math.max(0, oppPtBefore.remainingToughness);
    const dmgToCreature = Math.min(powA, lethalNeeded);
    const excess = Math.max(0, powA - dmgToCreature);
    if (dmgToCreature > 0) {
      dealDamageToCreatureOrPlaneswalker(state, ownCreature.instanceId, controllerId, oppCreature, dmgToCreature, events, cb);
    }
    if (excess > 0) {
      const oppCtrl = state.players.find((p) => p.id === oppCreature.controllerId && !p.eliminated);
      if (oppCtrl) {
        dealDamageToPlayer(state, ownCreature.instanceId, controllerId, oppCtrl, excess, events, cb);
        events.push(`Ram Through deals ${excess} excess trample damage to ${oppCtrl.name}.`);
      }
    }
  } else {
    dealDamageToCreatureOrPlaneswalker(state, ownCreature.instanceId, controllerId, oppCreature, powA, events, cb);
  }
  if (!isBite) {
    dealDamageToCreatureOrPlaneswalker(state, oppCreature.instanceId, oppCreature.controllerId, ownCreature, powB, events, cb);
  }
  const msg = isBite
    ? `${ownCreature.card.name} deals ${powA} damage to ${oppCreature.card.name}.`
    : `${ownCreature.card.name} (${powA}) fights ${oppCreature.card.name} (${powB}).`;
  events.push(msg);
  appendLog(state, 'damage', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
}

function executeGainControl(
  state: GameState,
  controllerId: string,
  stackItem: StackItem,
  filter: string,
  untilEot: boolean,
  events: string[]
): void {
  const target = findTargetPermanentForFilter(
    state,
    stackItem.targets,
    controllerId,
    stackItem.sourceInstanceId,
    filter,
    true
  );
  if (!target) return;
  const prevCtrl = target.controllerId;
  target.controllerId = controllerId;
  if (prevCtrl !== controllerId) {
    removePermanentFromCombat(state, target.instanceId);
    if (untilEot) {
      // Tag return_control_eot for ALL permanent types (noncreature artifacts/enchantments/lands too!)
      setInternalTag(target, 'return_control_eot', prevCtrl);
    }
    if (isCreature(target.card)) {
      if (untilEot) {
        target.tapped = false;
        target.summoningSick = false;
        target.tempGrantedKeywords = Array.from(new Set([...(target.tempGrantedKeywords ?? []), 'Haste']));
      } else {
        target.summoningSick = true;
      }
    }
  }
  const msg = `${stackItem.cardName} gains control of ${target.card.name}${untilEot ? ' until end of turn' : ''}.`;
  events.push(msg);
  appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: target.card.name });
}

// ============================================================================
// 5b. Wave F1 Exported Helpers (Key to the City, Pip-Boy 3000, Platinum Angel)
// ============================================================================

export function hasPlatinumAngelEffect(state: GameState, playerId: string): boolean {
  const lm = hasActiveLayerEffects(state)
    ? evaluateContinuousEffects(state, { battlefieldOnly: true })
    : null;
  for (const id of state.zones.battlefield) {
    const p = state.cards[id];
    if (!p || isPhasedOut(p) || p.faceDown || p.controllerId !== playerId) continue;
    if (lm?.[id]?.abilitiesRemoved) continue;
    const n = (lm?.[id]?.activeName ?? p.card.name).trim().toLowerCase();
    if (n === 'platinum angel' || n === 'herald of eternal dawn' || n === 'cloudsteel kirin') {
      return true;
    }
  }
  return false;
}

export function pushKeyToTheCityUntapTrigger(state: GameState, perm: CardInstance): void {
  if (perm.zone !== 'battlefield' || isPhasedOut(perm) || perm.faceDown) return;
  const lm = hasActiveLayerEffects(state, perm.instanceId)
    ? evaluateContinuousEffects(state, { battlefieldOnly: true })
    : null;
  if (lm?.[perm.instanceId]?.abilitiesRemoved) return;
  const activeName = (lm?.[perm.instanceId]?.activeName ?? perm.card.name).trim().toLowerCase();
  if (activeName !== 'key to the city') return;
  state.stack.push({
    id: `stk_keycity_${state.actionSequence}_${state.stack.length + 1}_${perm.instanceId}`,
    kind: 'triggered_ability',
    sourceInstanceId: perm.instanceId,
    controllerId: perm.controllerId,
    cardName: perm.card.name,
    card: perm.card,
    abilityText: 'Whenever Key to the City becomes untapped, you may pay {2}. If you do, draw a card.',
    targets: [],
    automationTier: 'scripted',
    compiledEffects: [
      {
        id: 'f1_key_to_city_untap_trig',
        timing: 'triggered',
        actions: [{ type: 'scripted_handler', scriptId: 'v4:f1_key_to_city_untap_draw' }],
        description: 'Whenever Key to the City becomes untapped, you may pay {2}. If you do, draw a card.',
        tier: 'scripted',
      },
    ],
    createdAtTurn: state.turnNumber,
  });
}

export function executePipBoyMode(
  state: GameState,
  controllerId: string,
  sourceInst: CardInstance | undefined,
  modeIndex: number,
  events: string[],
  cb: DynamicRuntimeCallbacks
): void {
  const controller = state.players.find((p) => p.id === controllerId);
  if (!controller || controller.eliminated) return;
  if (modeIndex === 0) {
    // V.A.T.S.: Draw a card, then discard a card.
    cb.drawCards(state, controllerId, 1, events);
    const hand = state.zones.hands[controllerId] ?? [];
    if (hand.length > 0) {
      const discId = hand[hand.length - 1];
      moveCardToZone(state, discId, 'graveyard', { events });
      emitTrigger(cb, state, 'discard', { sourceInstanceId: discId, actorPlayerId: controllerId }, events);
    }
    const msg = `Pip-Boy 3000 (V.A.T.S.): ${controller.name} draws a card, then discards a card.`;
    events.push(msg);
    appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'Pip-Boy 3000' });
  } else if (modeIndex === 1) {
    // S.P.E.C.I.A.L.: Put a +1/+1 counter on equipped creature.
    const host = sourceInst?.attachedTo ? state.cards[sourceInst.attachedTo] : undefined;
    if (host && host.zone === 'battlefield' && !isPhasedOut(host)) {
      applyCountersToPermanent(state, host, '+1/+1', 1, controllerId, cb, events);
      const msg = `Pip-Boy 3000 (S.P.E.C.I.A.L.): puts a +1/+1 counter on ${host.card.name}.`;
      events.push(msg);
      appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'Pip-Boy 3000' });
    }
  } else {
    // Fast Travel: Untap up to two target lands.
    const lm = hasActiveLayerEffects(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;
    const tappedOwnLands = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c): c is CardInstance => {
        if (!c || isPhasedOut(c) || c.controllerId !== controllerId || !c.tapped) return false;
        return lm?.[c.instanceId] ? lm[c.instanceId].isLand : isLand(c.card);
      })
      .slice(0, 2);
    for (const land of tappedOwnLands) {
      land.tapped = false;
    }
    const msg = `Pip-Boy 3000 (Fast Travel): ${controller.name} untaps ${tappedOwnLands.length} land(s).`;
    events.push(msg);
    appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'Pip-Boy 3000' });
  }
}

// ============================================================================
// 6. Universal Dynamic Scripted Handler Executor
// ============================================================================

export function executeDynamicScriptedHandler(
  state: GameState,
  scriptId: string,
  stackItem: StackItem,
  events: string[],
  cb: DynamicRuntimeCallbacks
): boolean {
  return executeDynamicInternal(state, scriptId, stackItem, events, cb, 0);
}

function executeDynamicInternal(
  state: GameState,
  scriptId: string,
  stackItem: StackItem,
  events: string[],
  cb: DynamicRuntimeCallbacks,
  depth: number
): boolean {
  if (!scriptId || depth > 10) return false;
  if (scriptId.startsWith('f2:')) {
    return executeFdtomlinWaveF2Handler(state, scriptId, stackItem, events, cb);
  }
  const controllerId = stackItem.controllerId;
  const controller = state.players.find((p) => p.id === controllerId);
  if (!controller) return false;
  const sourceInst = state.cards[stackItem.sourceInstanceId];

  // ==========================================================================
  // A. `v4:` Canonical Script IDs
  // ==========================================================================
  if (scriptId.startsWith('v4:')) {
    // 1. Multi-chain combinator: `v4:multi:<script1>;;<script2>[;;...]` (fail-closed!)
    if (scriptId.startsWith('v4:multi:')) {
      const segments = scriptId
        .slice('v4:multi:'.length)
        .split(';;')
        .map((s) => s.trim())
        .filter(Boolean);
      if (segments.length === 0) return false;
      let allHandled = true;
      for (let si = 0; si < segments.length; si++) {
        const seg = segments[si];
        // Prevent card duplication when `v4:scry:<N>` is immediately followed by `v4:draw:self:<K>`!
        // Route cleanly through deferred `scry_then_draw:<N>:<K>` choice instead of synchronously drawing the scry candidate.
        if (seg.startsWith('v4:scry:') && si + 1 < segments.length && segments[si + 1].startsWith('v4:draw:self:')) {
          const scryN = Math.max(1, evaluateDynamicMetric(state, controllerId, seg.split(':')[2] ?? '1', stackItem));
          const drawK = Math.max(1, evaluateDynamicMetric(state, controllerId, segments[si + 1].split(':')[3] ?? '1', stackItem));
          const ok = executeExtendedScriptedHandler(state, `scry_then_draw:${scryN}:${drawK}`, stackItem, events, cb);
          if (!ok) allHandled = false;
          si++; // consumed draw segment
          continue;
        }
        // Prevent ZONE_DUPLICATE_CARD / ZONE_PROPERTY_MISMATCH when `v4:scry:<N>` or `v4:surveil:<N>` is followed by `v4:impulse:<K>:self`
        // (e.g. Cait Sith, Fortune Teller: Scry 1, THEN exile top card of library — defer impulse until scry resolves!).
        if (
          (seg.startsWith('v4:scry:') || seg.startsWith('v4:surveil:')) &&
          si + 1 < segments.length &&
          segments[si + 1].startsWith('v4:impulse:') &&
          (segments[si + 1].split(':')[3] ?? 'self') === 'self'
        ) {
          const scryCmd = seg.startsWith('v4:surveil:') ? 'surveil' : 'scry';
          const scryN = Math.max(1, evaluateDynamicMetric(state, controllerId, seg.split(':')[2] ?? '1', stackItem));
          const impK = Math.max(1, evaluateDynamicMetric(state, controllerId, segments[si + 1].split(':')[2] ?? '1', stackItem));
          const lib = state.zones.libraries[controllerId] ?? [];
          const topCards = lib.slice(0, Math.min(scryN, lib.length));
          if (topCards.length > 0 && !state.pendingChoice) {
            state.pendingChoice = {
              id: `choice_${scryCmd}_impulse${impK}_${state.actionSequence}_${state.log.length}`,
              kind: 'scry',
              playerId: controllerId,
              prompt: `${scryCmd === 'scry' ? 'Scry' : 'Surveil'} ${topCards.length} (then impulse-exile ${impK}): Choose cards to ${scryCmd === 'scry' ? 'put on bottom' : 'put into graveyard'}.`,
              sourceInstanceId: stackItem.sourceInstanceId,
              cardName: stackItem.cardName,
              minSelections: 0,
              maxSelections: topCards.length,
              options: topCards.map((id) => ({
                id,
                label: state.cards[id]?.card.name ?? 'Card',
                instanceId: id,
              })),
              candidateInstanceIds: topCards,
            };
          } else if (impK > 0) {
            executeImpulse(state, controllerId, impK, 'self', stackItem, events);
          }
          si++; // consumed impulse segment
          continue;
        }
        // Resolution-time self-sacrifice gate inside `v4:multi:`: if fewer than `count` legal permanents
        // could be sacrificed (e.g. direct stack resolution without sufficient fodder), abort remaining sub-actions!
        if (seg.startsWith('v4:sac:self:')) {
          const sParts = seg.split(':');
          const sScope = sParts[2] ?? 'self';
          const sType = sParts[3] ?? 'creature';
          const sCount = Math.max(1, evaluateDynamicMetric(state, controllerId, sParts[4] ?? '1', stackItem));
          const sacced = executeScopedSacrifice(state, controllerId, stackItem, sScope, sType, sCount, events, cb);
          if (sacced < sCount) {
            return true;
          }
          continue;
        }
        const ok =
          executeDynamicInternal(state, seg, stackItem, events, cb, depth + 1) ||
          executeExtendedScriptedHandler(state, seg, stackItem, events, cb);
        if (!ok) allHandled = false;
      }
      return allHandled;
    }

    // 2. Conditional combinator: `v4:cond:<conditionSlug>:<innerScriptId>` (fail-closed!)
    if (scriptId.startsWith('v4:cond:')) {
      const rest = scriptId.slice('v4:cond:'.length);
      const colonIdx = rest.indexOf(':');
      if (colonIdx <= 0) return false;
      const condSlug = rest.slice(0, colonIdx).trim();
      const inner = rest.slice(colonIdx + 1).trim();
      if (!condSlug || !inner) return false;
      if (evaluateDynamicCondition(state, controllerId, condSlug, sourceInst)) {
        return (
          executeDynamicInternal(state, inner, stackItem, events, cb, depth + 1) ||
          executeExtendedScriptedHandler(state, inner, stackItem, events, cb)
        );
      }
      return isRecognizedInnerScriptId(inner, depth + 1);
    }

    // 3. Static / delayed ability markers — strict allowlist of genuinely implemented static kinds & abilities (FAIL-CLOSED!)
    if (scriptId.startsWith('v4:static:')) {
      const staticParts = scriptId.split(':');
      const staticKind = staticParts[2] ?? '';
      if (staticKind === 'ability') {
        const slug = staticParts[3] ?? '';
        if (slug === 'delayed_sac_eot') {
          const abilityText = stackItem.abilityText ?? stackItem.card?.oracleText ?? '';
          const isExileEot = /\bexile\s+(?:it|them|that\s+token|those\s+tokens)\s+at\s+the\s+beginning\s+of\s+the\s+next\s+end\s+step/i.test(
            abilityText
          );
          const tagKey = isExileEot ? 'exile_at_end_step' : 'sac_at_end_step';
          // CR 513.2: If created/reanimated during end_step or cleanup, the "next end step" is on turnNumber + 1!
          const dueTurn =
            state.step === 'end_step' || state.step === 'cleanup' ? state.turnNumber + 1 : state.turnNumber;
          const tracked = recentStackAffectedIds.get(stackItem);
          if (tracked && tracked.length > 0) {
            for (const tid of tracked) {
              const perm = state.cards[tid];
              if (perm && perm.zone === 'battlefield') {
                setInternalTag(perm, tagKey, String(dueTurn));
              }
            }
          }
          return true;
        }
        if (slug === 'keep_unspent_mana') {
          const anchor = getStablePlayerTagAnchor(state, controllerId) ?? sourceInst;
          if (anchor) {
            setInternalTag(anchor, 'keep_mana_eot', `${state.turnNumber}:ALL:${controllerId}`);
          }
          return true;
        }
        const classLvlMatch = slug.match(/^class_level_(\d+)$/);
        if (classLvlMatch && sourceInst && sourceInst.zone === 'battlefield') {
          const targetLvl = Math.max(2, parseInt(classLvlMatch[1], 10) || 2);
          const curLvl = parseInt(getInternalTagValue(sourceInst, 'class_level') ?? '1', 10) || 1;
          if (curLvl === targetLvl - 1) {
            setInternalTag(sourceInst, 'class_level', String(targetLvl));
            events.push(`${sourceInst.card.name} advances to Level ${targetLvl}.`);
          }
          return true;
        }
        return isImplementedV4StaticAbility(slug);
      }
      return VALID_V4_STATIC_KINDS.has(staticKind);
    }

    // 4. Genuine info / no-op action (`v4:noop:<slug>`)
    if (scriptId.startsWith('v4:noop:')) {
      const slug = scriptId.slice('v4:noop:'.length).trim();
      if (!slug) return false;
      if (slug.includes('shuffle')) {
        shufflePlayerLibrary(state, controllerId);
      }
      events.push(`${stackItem.cardName}: ${slug.replace(/_/g, ' ')}.`);
      return true;
    }

    const parts = scriptId.split(':');
    const cmd = parts[1] ?? '';

    switch (cmd) {
      case 'token_copy': {
        const scope = parts[2] ?? 'self';
        const flags = parts.slice(3);
        const beforeCount = state.zones.battlefield.length;
        executeTokenCopy(state, controllerId, stackItem, scope, flags, events, cb);
        for (let i = beforeCount; i < state.zones.battlefield.length; i++) {
          recordStackAffectedId(stackItem, state.zones.battlefield[i]);
        }
        return true;
      }

      case 'spell_copy': {
        const scope = parts[2] ?? 'top_spell';
        const count = parts[3] ? Math.max(1, evaluateDynamicMetric(state, controllerId, parts[3], stackItem)) : 1;
        executeSpellCopy(state, controllerId, stackItem, scope, count, events);
        return true;
      }

      case 'discover': {
        const n = Math.max(0, evaluateDynamicMetric(state, controllerId, parts[2] ?? '3', stackItem));
        executeDiscover(state, controllerId, n, stackItem, events, cb);
        return true;
      }

      case 'venture': {
        executeVenture(state, controllerId, parts[2] ?? 'dungeon', stackItem, events, cb);
        return true;
      }

      case 'ring_tempts': {
        executeRingTempts(state, controllerId, stackItem, events, cb);
        return true;
      }

      case 'manifest_dread': {
        executeManifestDread(state, controllerId, stackItem, events, cb);
        return true;
      }

      case 'transform_self': {
        executeTransformSelf(state, controllerId, stackItem, events, cb);
        return true;
      }

      case 'energy': {
        const rawDelta = parts[2] ?? '1';
        const sign = rawDelta.startsWith('-') ? -1 : 1;
        const mag = evaluateDynamicMetric(state, controllerId, rawDelta.replace(/^[+-]/, ''), stackItem);
        const effMag =
          sign > 0 && mag > 0
            ? applyPlayerCounterReplacements(state, controllerId, 'energy', mag, {
                actingPlayerId: controllerId,
              }).finalAmount
            : mag;
        const prev = getPlayerEnergy(state, controllerId);
        const next =
          sign > 0 && effMag === 0
            ? prev
            : writePlayerNumericTag(state, controllerId, 'player_energy', prev + sign * effMag, stackItem.sourceInstanceId);
        const msg = `${controller.name} ${sign >= 0 ? 'gets' : 'pays'} ${effMag} energy counter(s) (total: ${next}).`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        return true;
      }

      case 'experience': {
        const rawDelta = parts[2] ?? '1';
        const sign = rawDelta.startsWith('-') ? -1 : 1;
        const mag = evaluateDynamicMetric(state, controllerId, rawDelta.replace(/^[+-]/, ''), stackItem);
        const effMag =
          sign > 0 && mag > 0
            ? applyPlayerCounterReplacements(state, controllerId, 'experience', mag, {
                actingPlayerId: controllerId,
              }).finalAmount
            : mag;
        const prev = getPlayerExperience(state, controllerId);
        const next =
          sign > 0 && effMag === 0
            ? prev
            : writePlayerNumericTag(state, controllerId, 'player_experience', prev + sign * effMag, stackItem.sourceInstanceId);
        const msg = `${controller.name} gets ${sign * effMag} experience counter(s) (total: ${next}).`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        return true;
      }

      case 'emblem': {
        const slug = parts.slice(2).join(':') || 'generic_emblem';
        const anchor = getPlayerTagAnchor(state, controllerId, stackItem.sourceInstanceId);
        if (anchor) {
          const existing = getPlayerEmblems(state, controllerId);
          existing.push(slug);
          setInternalTag(anchor, 'player_emblems', existing.join(','));
        }
        const msg = `${controller.name} gets an emblem (${slug.replace(/_/g, ' ')}).`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        return true;
      }

      case 'move_counters': {
        const kind = (parts[2] ?? '+1/+1').replace(/_/g, ' ');
        const count = Math.max(1, evaluateDynamicMetric(state, controllerId, parts[3] ?? '1', stackItem));
        const fromInst =
          (sourceInst &&
          sourceInst.zone === 'battlefield' &&
          Object.entries(sourceInst.counters).some(([k, v]) => !isInternalCounter(k) && v > 0)
            ? sourceInst
            : state.zones.battlefield
                .map((id) => state.cards[id])
                .find(
                  (c) =>
                    c &&
                    !isPhasedOut(c) &&
                    c.controllerId === controllerId &&
                    Object.entries(c.counters).some(([k, v]) => !isInternalCounter(k) && v > 0 && (kind === 'any' || k === kind))
                )) ?? null;
        const toInst = findTargetPermanentForFilter(
          state,
          stackItem.targets,
          controllerId,
          fromInst?.instanceId ?? stackItem.sourceInstanceId,
          'other_own_creature',
          false
        );
        if (fromInst && toInst) {
          const actualKind =
            kind === 'any'
              ? Object.keys(fromInst.counters).find((k) => !isInternalCounter(k) && fromInst.counters[k] > 0) ?? '+1/+1'
              : kind;
          const avail = fromInst.counters[actualKind] ?? 0;
          const moved = Math.min(avail, count);
          if (moved > 0) {
            applyCountersToPermanent(state, fromInst, actualKind, -moved, controllerId, cb, events);
            applyCountersToPermanent(state, toInst, actualKind, moved, controllerId, cb, events);
            events.push(`Moves ${moved} ${actualKind} counter(s) from ${fromInst.card.name} to ${toInst.card.name}.`);
          }
        }
        return true;
      }

      case 'reanimate': {
        const filter = parts[2] ?? 'creature';
        const maxMv = parts[3] ?? 'any';
        const tapped = (parts[4] ?? 'untapped') === 'tapped';
        const dest = parts[5] ?? 'battlefield';
        executeReanimate(state, controllerId, stackItem, filter, maxMv, tapped, dest, events, cb);
        return true;
      }

      case 'tutor': {
        const filter = parts[2] ?? 'any';
        const toZone = parts[3] ?? 'hand';
        const tapped = (parts[4] ?? 'untapped') === 'tapped';
        const count = Math.max(1, evaluateDynamicMetric(state, controllerId, parts[5] ?? '1', stackItem));
        const maxMv = parts[6];
        executeTutor(state, controllerId, stackItem, filter, toZone, tapped, count, maxMv, events, cb);
        return true;
      }

      case 'impulse': {
        const amt = Math.max(1, evaluateDynamicMetric(state, controllerId, parts[2] ?? '1', stackItem));
        const scope = parts[3] ?? 'self';
        executeImpulse(state, controllerId, amt, scope, stackItem, events);
        return true;
      }

      case 'look_top': {
        const lookN = Math.max(1, evaluateDynamicMetric(state, controllerId, parts[2] ?? '3', stackItem));
        const takeM = Math.max(1, evaluateDynamicMetric(state, controllerId, parts[3] ?? '1', stackItem));
        const filter = parts[4] ?? 'any';
        const toZone = parts[5] ?? 'hand';
        const lib = state.zones.libraries[controllerId] ?? [];
        const topSlice = lib.slice(0, Math.min(lookN, lib.length));
        const f = filter.toLowerCase();
        const taken: string[] = [];
        for (const id of topSlice) {
          if (taken.length >= takeM) break;
          const c = state.cards[id];
          if (!c) continue;
          const ok =
            f === 'any' ||
            (f === 'creature' && isCreature(c.card)) ||
            (f === 'land' && isLand(c.card)) ||
            (f === 'artifact' && isArtifact(c.card)) ||
            (f === 'enchantment' && isEnchantment(c.card)) ||
            (f === 'artifact_or_enchantment' && (isArtifact(c.card) || isEnchantment(c.card))) ||
            (f === 'inst_sorc' && (isInstant(c.card) || isSorcery(c.card))) ||
            (f === 'permanent' && isPermanentCard(c.card)) ||
            (f === 'legendary' && isLegendary(c.card)) ||
            (f === 'historic' &&
              (isArtifact(c.card) || isLegendary(c.card) || c.card.typeLine.toLowerCase().includes('saga'))) ||
            (f === 'noncreature_nonland' && !isCreature(c.card) && !isLand(c.card)) ||
            (f === 'noncreature' && !isCreature(c.card) && !isLand(c.card)) ||
            hasSubtype(c.card, f, state, controllerId);
          if (ok) taken.push(id);
        }
        const lookSrcCard = state.cards[stackItem.sourceInstanceId]?.card ?? stackItem.card;
        const lookSaysReveal = Boolean(
          lookSrcCard?.oracleText && /\breveal\b/i.test(lookSrcCard.oracleText)
        );
        for (const id of taken) {
          if (toZone === 'battlefield') {
            moveCardToZone(state, id, 'battlefield', {
              toOwnerId: controllerId,
              events,
              onEnteredBattlefield: (enteredId) =>
                cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events),
            });
          } else if (toZone === 'top') {
            moveCardToZone(state, id, 'library', {
              position: 'top',
              revealTo: lookSaysReveal ? ['all'] : undefined,
              events,
            });
          } else {
            moveCardToZone(state, id, 'hand', {
              revealTo: lookSaysReveal ? ['all'] : undefined,
              events,
            });
          }
        }
        for (const id of topSlice) {
          if (!taken.includes(id)) {
            moveCardToZone(state, id, 'library', { position: 'bottom', events });
          }
        }
        events.push(`${stackItem.cardName} looks at top ${topSlice.length} card(s) and takes ${taken.length}.`);
        return true;
      }

      case 'mana_scaled': {
        const colorRaw = (parts[2] ?? 'G').toUpperCase();
        const metric = parts[3] ?? 'own_creatures';
        const amount = Math.max(0, evaluateDynamicMetric(state, controllerId, metric, stackItem));
        const targetColor: ManaColor =
          colorRaw === 'ANY'
            ? (controller.commanders[0] && state.cards[controller.commanders[0]]?.card.colorIdentity[0]) || 'G'
            : ((ALL_MANA as readonly string[]).includes(colorRaw) ? (colorRaw as ManaColor) : 'C');
        controller.manaPool[targetColor] += amount;
        events.push(`${controller.name} adds ${amount} {${targetColor}} (${stackItem.cardName}).`);
        return true;
      }

      case 'mana_add': {
        const colorsRaw = (parts[2] ?? 'C').toUpperCase();
        const amount = Math.max(0, evaluateDynamicMetric(state, controllerId, parts[3] ?? '1', stackItem));
        if (colorsRaw === 'SAME_AS_LAND') {
          let chosenColor: ManaColor = 'G';
          const colorHint = stackItem.abilityText?.match(/\[produced:([WUBRGC])\]/i);
          if (colorHint && (ALL_MANA as readonly string[]).includes(colorHint[1].toUpperCase())) {
            chosenColor = colorHint[1].toUpperCase() as ManaColor;
          } else {
            const landRef = stackItem.targets.find((t) => t.type === 'card');
            const landInst = landRef && landRef.type === 'card' ? state.cards[landRef.instanceId] : undefined;
            const produced = landInst?.card.producedMana?.filter((c) => (ALL_MANA as readonly string[]).includes(c));
            if (produced && produced.length > 0) {
              chosenColor = produced[0];
            } else {
              const cmdCol = controller.commanders[0] && state.cards[controller.commanders[0]]?.card.colorIdentity[0];
              chosenColor = cmdCol || 'G';
            }
          }
          controller.manaPool[chosenColor] += amount;
          const msg = `${controller.name} adds ${amount} {${chosenColor}} (${stackItem.cardName}).`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
          return true;
        }
        if (colorsRaw === 'ANY') {
          const pref: ManaColor =
            (controller.commanders[0] && state.cards[controller.commanders[0]]?.card.colorIdentity[0]) || 'G';
          controller.manaPool[pref] += amount;
        } else if (colorsRaw.length > 1 && parts[3] === undefined) {
          // Fixed multi-mana bundle like `v4:mana_add:GU` -> 1 G and 1 U
          for (const ch of colorsRaw) {
            if ((ALL_MANA as readonly string[]).includes(ch)) {
              controller.manaPool[ch as ManaColor] += 1;
            }
          }
        } else {
          const cols = colorsRaw.split('').filter((ch) => (ALL_MANA as readonly string[]).includes(ch)) as ManaColor[];
          const isChoiceClause = /\bin\s+any\s+combination\b|\bor\s+\{[WUBRGC]\}/i.test(stackItem.abilityText ?? '');
          if (cols.length > 1 && amount === cols.length && !isChoiceClause) {
            // Fixed multi-color bundle with explicit total count (e.g. `v4:mana_add:UR:2` -> {U}{R}, NOT {U}{U}!)
            for (const c of cols) {
              controller.manaPool[c] += 1;
            }
          } else {
            // Explicit amount with color choices (e.g. `v4:mana_add:WUBRG:1` = add 1 mana of any of those colors, NOT 5!)
            const cmdColors = controller.commanders.flatMap((cid) => state.cards[cid]?.card.colorIdentity ?? []);
            const prefCol = cols.find((c) => cmdColors.includes(c)) ?? cols[0] ?? 'C';
            controller.manaPool[prefCol] += amount;
          }
        }
        events.push(`${controller.name} adds mana (${stackItem.cardName}).`);
        return true;
      }

      case 'grant_eot': {
        const scope = parts[2] ?? 'own_creatures';
        const kws = parseKeywordList(parts[3]);
        const pt = parseSignedPT(parts[4] ?? '+0/+0', state, controllerId, stackItem);
        const isDebuff = pt.power < 0 || pt.toughness < 0;
        const affected = collectAffectedPermanentsForScope(state, controllerId, stackItem, scope, isDebuff);
        const grantsUnblockable = kws.some((k) => k.toLowerCase() === 'unblockable');
        for (const c of affected) {
          c.tempPowerMod += pt.power;
          c.tempToughnessMod += pt.toughness;
          if (kws.length > 0) {
            c.tempGrantedKeywords = Array.from(new Set([...(c.tempGrantedKeywords ?? []), ...kws]));
            c.counters['__temp_kw_turn'] = state.turnNumber;
            c.counters['__temp_kw_seq'] = state.actionSequence;
          }
          if (grantsUnblockable) {
            setInternalTag(c, 'unblockable_eot', '1');
          }
        }
        events.push(`${stackItem.cardName} buffs ${affected.length} permanent(s) until end of turn.`);
        return true;
      }

      case 'counters': {
        const scope = parts[2] ?? 'self';
        const counterType = (parts[3] ?? '+1/+1').replace(/_/g, ' ');
        const rawAmt = parts[4] ?? '1';
        const sign = rawAmt.startsWith('-') ? -1 : 1;
        const cleanAmtSpec = rawAmt.replace(/^[+-]/, '');
        const amt = sign * evaluateDynamicMetric(state, controllerId, cleanAmtSpec, stackItem);

        // Player counters (`poison`, `rad`, `energy`, `experience`)
        if (
          scope === 'self_player' ||
          scope === 'each_opponent' ||
          scope === 'target_player' ||
          scope === 'that_player' ||
          scope === 'target_opponent' ||
          scope === 'each_player' ||
          counterType.toLowerCase() === 'poison'
        ) {
          const players = resolvePlayersForScope(
            state,
            controllerId,
            scope,
            stackItem.targets,
            counterType.toLowerCase() === 'poison'
          );
          const ctLower = counterType.toLowerCase();
          for (const p of players) {
            const effAmt =
              amt > 0
                ? applyPlayerCounterReplacements(state, p.id, ctLower, amt, {
                    actingPlayerId: controllerId,
                  }).finalAmount
                : amt;
            if (ctLower === 'poison') {
              p.poison = Math.max(0, p.poison + effAmt);
            } else if (ctLower === 'energy') {
              writePlayerNumericTag(state, p.id, 'player_energy', getPlayerEnergy(state, p.id) + effAmt);
            } else if (ctLower === 'experience') {
              writePlayerNumericTag(state, p.id, 'player_experience', getPlayerExperience(state, p.id) + effAmt);
            } else {
              const prev = readPlayerNumericTag(state, p.id, `player_${ctLower}`);
              writePlayerNumericTag(state, p.id, `player_${ctLower}`, prev + effAmt);
            }
          }
          events.push(`${stackItem.cardName} gives ${amt} ${counterType} counter(s) to ${players.length} player(s).`);
          return true;
        }

        const isDoubleOnTarget =
          cleanAmtSpec.toLowerCase() === 'double' ||
          ((cleanAmtSpec.toLowerCase() === 'target_counters' ||
            (cleanAmtSpec.toLowerCase() === 'self_counters' &&
              /\bdouble\b/i.test(stackItem.abilityText ?? ''))) &&
            scope !== 'self' &&
            scope !== 'self_card');
        const effectiveScope =
          isDoubleOnTarget && sourceInst?.attachedTo && scope === 'target_creature' && stackItem.targets.length === 0
            ? 'enchanted_creature'
            : scope;
        const affected = collectAffectedPermanentsForScope(state, controllerId, stackItem, effectiveScope, amt < 0);
        for (const c of affected) {
          const finalAmt = isDoubleOnTarget
            ? sign * Math.max(0, c.counters[counterType] ?? 0)
            : amt;
          applyCountersToPermanent(state, c, counterType, finalAmt, controllerId, cb, events);
        }
        events.push(`${stackItem.cardName} places ${amt} ${counterType} counter(s) on ${affected.length} permanent(s).`);
        return true;
      }

      case 'tokens':
      case 'tokens_opp':
      case 'tokens_each_opp': {
        // `v4:tokens[_opp|_each_opp]:<name>:<P/T>:<colors>:<count|metric>[:keywords][:tapped][:attach_self][:exile_eot][:cant_block]`
        const rawName = (parts[2] ?? 'Token').replace(/_/g, ' ');
        const ptStr = parts[3] ?? '1/1';
        const colorsRaw = parts[4] ?? 'C';
        const countSpec = parts[5] ?? '1';
        const rest = parts.slice(6);
        const tapped = rest.includes('tapped');
        const attachSelf = rest.includes('attach_self');
        const exileEot = rest.includes('exile_eot');
        const cantBlock = rest.includes('cant_block');
        const isArtifactToken = rest.includes('artifact');
        const namedEntry = rest.find((r) => r.startsWith('named='));
        const namedRaw = namedEntry ? namedEntry.slice('named='.length).replace(/_/g, ' ') : null;
        const kwPart = rest.find(
          (r) =>
            r !== 'tapped' &&
            r !== 'untapped' &&
            r !== 'attach_self' &&
            r !== 'exile_eot' &&
            r !== 'cant_block' &&
            r !== 'artifact' &&
            !r.startsWith('named=')
        );
        const kws = parseKeywordList(kwPart);
        const count = Math.max(0, evaluateDynamicMetric(state, controllerId, countSpec, stackItem));
        const recipients: string[] =
          cmd === 'tokens'
            ? [controllerId]
            : cmd === 'tokens_each_opp'
              ? state.players.filter((p) => p.id !== controllerId && !p.eliminated).map((p) => p.id)
              : (() => {
                  const opp = findTargetPlayer(state, stackItem.targets, controllerId, true);
                  return opp && opp.id !== controllerId ? [opp.id] : [];
                })();
        const std = STANDARD_ARTIFACT_TOKENS[rawName.toLowerCase()];
        if (count === 0) {
          const msg = `${stackItem.cardName} creates 0 ${rawName} token(s).`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
          return true;
        }
        for (const recipientId of recipients) {
          if (std) {
            const createdStd = spawnDynamicTokens(
              state,
              recipientId,
              {
                count,
                name: std.name,
                power: std.power,
                toughness: std.toughness,
                colors: std.colors,
                typeLine: std.typeLine,
                keywords: kws,
                tapped,
                exileAtEndStep: exileEot,
              },
              events,
              cb
            );
            for (const cid of createdStd) recordStackAffectedId(stackItem, cid);
            const msg = `${stackItem.cardName} creates ${count} ${std.name} token(s).`;
            events.push(msg);
            appendLog(state, 'zone', msg, { actorPlayerId: recipientId, cardName: stackItem.cardName });
          } else if (rawName.toLowerCase() === 'construct artifacts') {
            const createdCon = spawnDynamicTokens(
              state,
              recipientId,
              {
                count,
                name: 'Construct',
                power: 0,
                toughness: 0,
                colors: [],
                typeLine: 'Token Artifact Creature — Construct',
                keywords: kws,
                tapped,
                oracleText: 'This creature gets +1/+1 for each artifact you control.',
                exileAtEndStep: exileEot,
              },
              events,
              cb
            );
            for (const cid of createdCon) recordStackAffectedId(stackItem, cid);
            const msg = `${stackItem.cardName} creates ${count} Construct token(s).`;
            events.push(msg);
            appendLog(state, 'zone', msg, { actorPlayerId: recipientId, cardName: stackItem.cardName });
          } else if (rawName.toLowerCase() === 'komas coil' || rawName.toLowerCase() === "koma's coil") {
            const createdCoil = spawnDynamicTokens(
              state,
              recipientId,
              {
                count,
                name: "Koma's Coil",
                power: 3,
                toughness: 3,
                colors: ['U'],
                typeLine: 'Token Creature — Serpent',
                keywords: kws,
                tapped,
              },
              events,
              cb
            );
            for (const cid of createdCoil) recordStackAffectedId(stackItem, cid);
          } else {
            const pt = parseSignedPT(ptStr, state, controllerId, stackItem);
            const colors = parseColorsCode(colorsRaw);
            const titleCase = (s: string) =>
              s
                .split(' ')
                .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : ''))
                .join(' ');
            const subtypesDisplay = titleCase(rawName);
            const displayName = namedRaw ? titleCase(namedRaw) : subtypesDisplay;
            let tokenOracleText: string | undefined;
            if (displayName.toLowerCase() === 'llanowar elves') {
              tokenOracleText = '{T}: Add {G}.';
            } else {
              const srcTxt = `${stackItem.abilityText ?? ''} ${stackItem.card?.oracleText ?? ''}`;
              const quotedMana = srcTxt.match(/(?:it\s+has|they\s+have|with)\s+"(\{T\}:\s*Add\s+[^"]+)"/i);
              if (quotedMana) tokenOracleText = quotedMana[1];
            }
            const created = spawnDynamicTokens(
              state,
              recipientId,
              {
                count,
                name: displayName,
                power: Math.max(0, pt.power),
                toughness: Math.max(0, pt.toughness),
                colors,
                typeLine: `Token ${isArtifactToken ? 'Artifact ' : ''}Creature — ${subtypesDisplay}`,
                keywords: kws,
                tapped,
                oracleText: tokenOracleText,
                attachSourceId:
                  attachSelf && recipientId === controllerId && sourceInst && sourceInst.zone === 'battlefield'
                    ? sourceInst.instanceId
                    : undefined,
                exileAtEndStep: exileEot,
                cantBlock,
              },
              events,
              cb
            );
            for (const cid of created) recordStackAffectedId(stackItem, cid);
            const msg = `${stackItem.cardName} creates ${count} ${Math.max(0, pt.power)}/${Math.max(0, pt.toughness)} ${displayName} token(s).`;
            events.push(msg);
            appendLog(state, 'zone', msg, { actorPlayerId: recipientId, cardName: stackItem.cardName });
          }
        }
        return true;
      }

      case 'damage': {
        const scope = parts[2] ?? 'target_any';
        const metricSpec = parts[3] ?? '1';
        const amount = Math.max(0, evaluateDynamicMetric(state, controllerId, metricSpec, stackItem));
        const enteringId = getTriggerEnteringCreatureId(state, stackItem);
        const useEnteringSource = Boolean(
          enteringId &&
            /\b(?:it|that\s+creature)\s+deals\s+damage\b/i.test(stackItem.abilityText ?? '')
        );
        // When measuring an entering creature's power without LKI xValue,
        // targets[0] is the entering own creature whose power is measured — never deal that damage to it!
        // When `stackItem.xValue` is populated (CR 608.2h LKI from trigger creation), targets[0] IS the chosen damage target.
        let dmgStackItem = stackItem;
        if (
          metricSpec === 'target_power' &&
          stackItem.xValue === undefined &&
          stackItem.targets.length > 0 &&
          stackItem.targets[0].type === 'card'
        ) {
          const firstCard = state.cards[stackItem.targets[0].instanceId];
          if (firstCard && firstCard.controllerId === controllerId) {
            dmgStackItem = { ...stackItem, targets: stackItem.targets.slice(1) };
          }
        }
        executeScopedDamage(
          state,
          controllerId,
          dmgStackItem,
          scope,
          amount,
          events,
          cb,
          useEnteringSource ? enteringId! : stackItem.sourceInstanceId
        );
        if (enteringId) clearTriggerEnteringCreatureId(state, stackItem);
        return true;
      }

      case 'life': {
        const scope = parts[2] ?? 'self';
        const rawDelta = parts[3] ?? '1';
        const sign = rawDelta.startsWith('-') ? -1 : 1;
        const mag = Math.max(0, evaluateDynamicMetric(state, controllerId, rawDelta.replace(/^[+-]/, ''), stackItem));
        if (scope === 'drain_each_opp') {
          let drained = 0;
          for (const opp of state.players) {
            if (opp.id !== controllerId && !opp.eliminated) {
              const actual = applyLifeDelta(state, opp.id, -mag, events, cb);
              drained += Math.abs(actual);
            }
          }
          if (drained > 0) applyLifeDelta(state, controllerId, drained, events, cb);
          return true;
        }
        if (scope === 'ping_drain_each_opp') {
          // Flat-gain drain ("each opponent loses N life and you gain N life", NOT N * opponents!)
          for (const opp of state.players) {
            if (opp.id !== controllerId && !opp.eliminated) {
              applyLifeDelta(state, opp.id, -mag, events, cb);
            }
          }
          if (mag > 0) applyLifeDelta(state, controllerId, mag, events, cb);
          return true;
        }
        if (scope === 'drain_target') {
          const opp = findTargetPlayer(state, stackItem.targets, controllerId, true);
          if (opp) {
            const actual = applyLifeDelta(state, opp.id, -mag, events, cb);
            if (actual < 0) applyLifeDelta(state, controllerId, Math.abs(actual), events, cb);
          }
          return true;
        }
        const players = resolvePlayersForScope(state, controllerId, scope, stackItem.targets, sign < 0);
        for (const p of players) {
          applyLifeDelta(state, p.id, sign * mag, events, cb);
        }
        return true;
      }

      case 'draw': {
        const scope = parts[2] ?? 'self';
        const amtSpec = parts[3] ?? '1';
        let amount = Math.max(0, evaluateDynamicMetric(state, controllerId, amtSpec, stackItem));
        // Combat-damage "draw that many cards" fallback (Cold-Eyed Selkie, Xyris) when xValue was not attached
        if (
          amount === 0 &&
          amtSpec.toLowerCase() === 'x' &&
          stackItem.xValue === undefined &&
          sourceInst &&
          /combat damage/i.test(stackItem.abilityText ?? sourceInst.card.oracleText ?? '')
        ) {
          amount = Math.max(0, getEffectivePowerToughness(state, sourceInst.instanceId)?.power ?? 0);
        }
        if (scope === 'wheel') {
          const drawCount = amount > 0 ? amount : 7;
          for (const p of state.players) {
            if (p.eliminated) continue;
            for (const id of [...(state.zones.hands[p.id] ?? [])]) {
              moveCardToZone(state, id, 'graveyard', { events });
              emitTrigger(cb, state, 'discard', { sourceInstanceId: id, actorPlayerId: p.id }, events);
            }
            cb.drawCards(state, p.id, drawCount, events);
          }
          return true;
        }
        const players = resolvePlayersForScope(state, controllerId, scope, stackItem.targets, false);
        for (const p of players) {
          cb.drawCards(state, p.id, amount, events);
        }
        return true;
      }

      case 'wheel': {
        const drawCount = parts[2] ? Math.max(1, evaluateDynamicMetric(state, controllerId, parts[2], stackItem)) : 7;
        for (const p of state.players) {
          if (p.eliminated) continue;
          for (const id of [...(state.zones.hands[p.id] ?? [])]) {
            moveCardToZone(state, id, 'graveyard', { events });
            emitTrigger(cb, state, 'discard', { sourceInstanceId: id, actorPlayerId: p.id }, events);
          }
          cb.drawCards(state, p.id, drawCount, events);
        }
        return true;
      }

      case 'discard': {
        const scope = parts[2] ?? 'self';
        const amtRaw = parts[3] ?? '1';
        const players = resolvePlayersForScope(state, controllerId, scope, stackItem.targets, true);
        for (const p of players) {
          const hand = state.zones.hands[p.id] ?? [];
          const n =
            amtRaw === 'hand' || amtRaw === 'all'
              ? hand.length
              : Math.min(hand.length, Math.max(0, evaluateDynamicMetric(state, controllerId, amtRaw, stackItem)));
          for (let i = 0; i < n; i++) {
            const discId = hand[hand.length - 1];
            if (discId) {
              moveCardToZone(state, discId, 'graveyard', { events });
              emitTrigger(cb, state, 'discard', { sourceInstanceId: discId, actorPlayerId: p.id }, events);
            }
          }
        }
        return true;
      }

      case 'mill': {
        const scope = parts[2] ?? 'self';
        const amount = Math.max(0, evaluateDynamicMetric(state, controllerId, parts[3] ?? '1', stackItem));
        const players = resolvePlayersForScope(state, controllerId, scope, stackItem.targets, true);
        for (const p of players) {
          for (let i = 0; i < amount; i++) {
            const topId = state.zones.libraries[p.id]?.[0];
            if (!topId) break;
            moveCardToZone(state, topId, 'graveyard', { events });
          }
        }
        return true;
      }

      case 'scry':
      case 'surveil': {
        const amount = Math.max(1, evaluateDynamicMetric(state, controllerId, parts[2] ?? '1', stackItem));
        const lib = state.zones.libraries[controllerId] ?? [];
        const topCards = lib.slice(0, Math.min(amount, lib.length));
        if (topCards.length > 0 && !state.pendingChoice) {
          state.pendingChoice = {
            id: `choice_${cmd}_${state.actionSequence}_${state.log.length}`,
            kind: 'scry',
            playerId: controllerId,
            prompt: `${cmd === 'scry' ? 'Scry' : 'Surveil'} ${topCards.length}: Choose cards to ${cmd === 'scry' ? 'put on bottom' : 'put into graveyard'}.`,
            sourceInstanceId: stackItem.sourceInstanceId,
            cardName: stackItem.cardName,
            minSelections: 0,
            maxSelections: topCards.length,
            options: topCards.map((id) => ({
              id,
              label: state.cards[id]?.card.name ?? 'Card',
              instanceId: id,
            })),
            candidateInstanceIds: topCards,
          };
        }
        return true;
      }

      case 'sac': {
        const scope = parts[2] ?? 'self';
        const cardType = parts[3] ?? 'creature';
        const count = Math.max(1, evaluateDynamicMetric(state, controllerId, parts[4] ?? '1', stackItem));
        executeScopedSacrifice(state, controllerId, stackItem, scope, cardType, count, events, cb);
        return true;
      }

      case 'destroy':
      case 'exile':
      case 'bounce': {
        const filter = parts.slice(2).join(':') || 'target_creature';
        executeRemoval(state, controllerId, stackItem, cmd, filter, events, cb);
        return true;
      }

      case 'exile_until_leaves': {
        const filter = parts.slice(2).join(':') || 'target_opp_nonland';
        const affected = collectAffectedPermanentsForScope(state, controllerId, stackItem, filter, true);
        const srcStillOnBf = Boolean(
          stackItem.sourceInstanceId && state.cards[stackItem.sourceInstanceId]?.zone === 'battlefield'
        );
        for (const c of affected) {
          if (!srcStillOnBf) break;
          moveCardToZone(state, c.instanceId, 'exile', { events });
          if (state.cards[c.instanceId]?.zone === 'exile') {
            setInternalTag(state.cards[c.instanceId], 'exiled_until_leaves', stackItem.sourceInstanceId);
          }
          const msg = `${stackItem.cardName} exiles ${c.card.name} until ${stackItem.cardName} leaves the battlefield.`;
          events.push(msg);
          appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: c.card.name, instanceId: c.instanceId });
        }
        return true;
      }

      case 'felothar_sac_draw_discard': {
        const sacTgh = evaluateDynamicMetric(state, controllerId, 'sac_toughness', stackItem);
        const sacPow = evaluateDynamicMetric(state, controllerId, 'sac_power', stackItem);
        if (sacTgh > 0) {
          cb.drawCards(state, controllerId, sacTgh, events);
        }
        const hand = state.zones.hands[controllerId] ?? [];
        const toDiscard = Math.min(hand.length, Math.max(0, sacPow));
        for (let i = 0; i < toDiscard; i++) {
          const discId = hand[hand.length - 1];
          if (discId) {
            moveCardToZone(state, discId, 'graveyard', { events });
            emitTrigger(cb, state, 'discard', { sourceInstanceId: discId, actorPlayerId: controllerId }, events);
          }
        }
        return true;
      }

      case 'oswald_pod': {
        const sacMv = evaluateDynamicMetric(state, controllerId, 'sac_mv', stackItem);
        const targetMv = sacMv + 1;
        const lib = state.zones.libraries[controllerId] ?? [];
        const foundId = lib.find((id) => {
          const c = state.cards[id];
          return Boolean(c && isArtifact(c.card) && (c.card.cmc ?? 0) === targetMv);
        });
        if (foundId && state.cards[foundId]) {
          moveCardToZone(state, foundId, 'battlefield', {
            toOwnerId: controllerId,
            events,
            onEnteredBattlefield: (enteredId) =>
              cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events),
          });
          events.push(`${stackItem.cardName} puts ${state.cards[foundId].card.name} (MV ${targetMv}) onto the battlefield.`);
        }
        shufflePlayerLibrary(state, controllerId);
        return true;
      }

      case 'counter': {
        const filter = parts.slice(2).join(':') || 'spell';
        executeCounterStackItem(state, controllerId, stackItem, filter, events, cb);
        return true;
      }

      case 'untap_context_permanent': {
        // Non-targeting untap of contextual permanent (e.g. Amulet of Vigor: "Whenever a permanent you control enters tapped, untap it.")
        // Intentionally bypasses `canTargetPermanent` so Shroud/Protection permanents still untap per CR 603.2!
        let untapped = 0;
        for (const ref of stackItem.targets) {
          if (ref.type !== 'card') continue;
          const c = state.cards[ref.instanceId];
          if (c && c.zone === 'battlefield' && !isPhasedOut(c) && c.tapped) {
            c.tapped = false;
            pushKeyToTheCityUntapTrigger(state, c);
            untapped++;
          }
        }
        const msg = `${stackItem.cardName} untaps ${untapped} permanent(s).`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        return true;
      }

      case 'tap_or_untap': {
        const scope = parts[2] ?? 'target_permanent';
        const limit = parts[3]
          ? Math.max(1, evaluateDynamicMetric(state, controllerId, parts[3], stackItem))
          : 1;
        const explicitTargets = stackItem.targets
          .filter((t): t is Extract<TargetRef, { type: 'card' }> => t.type === 'card')
          .map((t) => state.cards[t.instanceId])
          .filter((c): c is CardInstance => Boolean(c && c.zone === 'battlefield' && !isPhasedOut(c)));
        let candidates = explicitTargets;
        if (candidates.length === 0) {
          const allP = collectAffectedPermanentsForScope(state, controllerId, stackItem, scope, true);
          const isOptionalMay = /\byou\s+may\b/i.test(stackItem.abilityText ?? stackItem.card?.oracleText ?? '');
          // Prefer untapping a tapped permanent you control, or tapping an untapped opponent permanent.
          // For optional "you may" triggers (e.g. Derevi) without explicit targets, decline rather than untapping an opponent's tapped permanent!
          const beneficial = [
            ...allP.filter((c) => c.controllerId === controllerId && c.tapped),
            ...allP.filter((c) => c.controllerId !== controllerId && !c.tapped),
          ];
          candidates = isOptionalMay
            ? beneficial
            : [
                ...beneficial,
                ...allP.filter((c) => c.controllerId === controllerId && !c.tapped),
                ...allP.filter((c) => c.controllerId !== controllerId && c.tapped),
              ];
        }
        let changed = 0;
        for (const c of candidates) {
          if (changed >= limit) break;
          const wasTapped = c.tapped;
          c.tapped = !c.tapped;
          if (wasTapped && !c.tapped) {
            pushKeyToTheCityUntapTrigger(state, c);
          }
          changed++;
        }
        const msg = `${stackItem.cardName} taps or untaps ${changed} permanent(s).`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        return true;
      }

      case 'untap':
      case 'tap': {
        const scope = parts[2] ?? 'self';
        const limit = parts[3] ? Math.max(1, evaluateDynamicMetric(state, controllerId, parts[3], stackItem)) : Number.POSITIVE_INFINITY;
        const wantTapped = cmd === 'tap';
        const explicitTargetIds = new Set(
          stackItem.targets
            .filter((t): t is Extract<TargetRef, { type: 'card' }> => t.type === 'card')
            .map((t) => t.instanceId)
        );
        const affected =
          scope === 'other_legendary_creatures'
            ? state.zones.battlefield
                .map((id) => state.cards[id])
                .filter(
                  (c): c is CardInstance =>
                    Boolean(
                      c &&
                        c.instanceId !== stackItem.sourceInstanceId &&
                        !isPhasedOut(c) &&
                        isActiveCreature(c, state.turnNumber) &&
                        isLegendary(c.card)
                    )
                )
                .sort((a, b) => {
                  const aOwn = a.controllerId === controllerId ? 0 : 1;
                  const bOwn = b.controllerId === controllerId ? 0 : 1;
                  return aOwn - bOwn;
                })
            : collectAffectedPermanentsForScope(
                state,
                controllerId,
                stackItem,
                scope,
                wantTapped,
                wantTapped ? 'untapped' : 'tapped'
              );
        // Honor explicit user targets first, then prioritize permanents whose tap state will actually change!
        const prioritized = [
          ...affected.filter((c) => explicitTargetIds.has(c.instanceId)),
          ...affected.filter((c) => !explicitTargetIds.has(c.instanceId) && c.tapped !== wantTapped),
          ...affected.filter((c) => !explicitTargetIds.has(c.instanceId) && c.tapped === wantTapped),
        ];
        let touched = 0;
        let changed = 0;
        for (const c of prioritized) {
          if (touched >= limit) break;
          if (c.tapped !== wantTapped) {
            c.tapped = wantTapped;
            if (!wantTapped) {
              pushKeyToTheCityUntapTrigger(state, c);
            }
            changed++;
          }
          touched++;
        }
        const msg = `${stackItem.cardName} ${cmd}s ${changed} permanent(s).`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        return true;
      }

      case 'extra_combat': {
        const shouldUntap = (parts[2] ?? 'untap') !== 'none';
        if (shouldUntap) {
          for (const id of state.zones.battlefield) {
            const c = state.cards[id];
            if (c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)) {
              c.tapped = false;
            }
          }
        }
        const prev = readPlayerNumericTag(state, controllerId, 'player_extra_combats');
        writePlayerNumericTag(state, controllerId, 'player_extra_combats', prev + 1, stackItem.sourceInstanceId);
        const msg = `${stackItem.cardName} grants an additional combat phase${shouldUntap ? ' and untaps creatures you control' : ''}.`;
        events.push(msg);
        appendLog(state, 'combat', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        return true;
      }

      case 'extra_turn': {
        const n = Math.max(1, evaluateDynamicMetric(state, controllerId, parts[2] ?? '1', stackItem));
        const prev = readPlayerNumericTag(state, controllerId, 'player_extra_turns');
        writePlayerNumericTag(state, controllerId, 'player_extra_turns', prev + n, stackItem.sourceInstanceId);
        const msg = `${controller.name} will take ${n} extra turn(s) after this one (${stackItem.cardName}).`;
        events.push(msg);
        appendLog(state, 'turn', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        return true;
      }

      case 'prevent_damage': {
        const scope = parts[2] ?? 'combat';
        const anchor = sourceInst ?? getPlayerTagAnchor(state, controllerId);
        if (anchor) {
          if (scope === 'combat' || scope === 'all') {
            setInternalTag(anchor, 'fog_turn', String(state.turnNumber));
          } else {
            setInternalTag(anchor, 'prevent_damage_turn', String(state.turnNumber));
          }
        }
        const msg = `${stackItem.cardName} prevents all ${scope} damage this turn.`;
        events.push(msg);
        appendLog(state, 'combat', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        return true;
      }

      case 'goad': {
        const scope = parts[2] ?? 'target_creature';
        if (scope === 'damaged_opp_creature') {
          const damagedRef = stackItem.targets.find((t) => t.type === 'player');
          const damagedId = damagedRef && damagedRef.type === 'player' ? damagedRef.playerId : undefined;
          const explicitCard = stackItem.targets.find((t) => t.type === 'card');
          const goadLayerMap = hasActiveLayerEffects(state)
            ? evaluateContinuousEffects(state, { battlefieldOnly: true })
            : null;
          let chosen: CardInstance | undefined;
          if (explicitCard && explicitCard.type === 'card') {
            const c = state.cards[explicitCard.instanceId];
            if (
              c &&
              c.zone === 'battlefield' &&
              !isPhasedOut(c) &&
              isCreature(c.card) &&
              c.controllerId !== controllerId &&
              (!damagedId || c.controllerId === damagedId) &&
              canTargetPermanent(state, c.instanceId, controllerId, goadLayerMap)
            ) {
              chosen = c;
            }
          }
          if (!chosen) {
            chosen = state.zones.battlefield
              .map((id) => state.cards[id])
              .find(
                (c): c is CardInstance =>
                  Boolean(
                    c &&
                      !isPhasedOut(c) &&
                      isCreature(c.card) &&
                      c.controllerId !== controllerId &&
                      (!damagedId || c.controllerId === damagedId) &&
                      canTargetPermanent(state, c.instanceId, controllerId, goadLayerMap)
                  )
              );
          }
          if (chosen) executeGoadPermanent(state, chosen, controllerId, events);
          return true;
        }
        const affected = collectAffectedPermanentsForScope(state, controllerId, stackItem, scope, true);
        for (const c of affected) executeGoadPermanent(state, c, controllerId, events);
        return true;
      }

      case 'blink': {
        const scope = parts[2] ?? 'own_creature';
        const tapped = parts[3] === 'tapped';
        const scopeLower = scope.toLowerCase();
        const textLower = (stackItem.abilityText ?? stackItem.card?.oracleText ?? '').toLowerCase();
        const isSelfExplicit = scopeLower === 'self' || scopeLower === 'self_card';
        const excludesSelf =
          !isSelfExplicit &&
          (scopeLower.includes('other') ||
            /\banother\b|\bnon-?angel\b|\bother\s+target\b/.test(textLower) ||
            stackItem.kind === 'triggered_ability');
        const effectiveScope =
          excludesSelf && !scopeLower.includes('other') ? `other_${scope}` : scope;
        let affected = collectAffectedPermanentsForScope(state, controllerId, stackItem, effectiveScope, false);
        if (excludesSelf) {
          affected = affected.filter((c) => c.instanceId !== stackItem.sourceInstanceId);
        }
        if (/\bnon-?angel\b/.test(textLower)) {
          affected = affected.filter((c) => !c.card.typeLine.toLowerCase().includes('angel'));
        }
        for (const c of affected) {
          executeBlinkPermanent(state, c, c.ownerId, tapped, events, cb);
        }
        return true;
      }

      case 'phase_out': {
        const scope = parts[2] ?? 'self';
        const affected = collectAffectedPermanentsForScope(state, controllerId, stackItem, scope, scope === 'target_creature');
        for (const c of affected) executePhaseOutPermanent(state, c, events);
        return true;
      }

      case 'gain_control': {
        const filter = parts[2] ?? 'target_creature';
        const eot = parts[3] === 'eot';
        executeGainControl(state, controllerId, stackItem, filter, eot, events);
        return true;
      }

      case 'proliferate': {
        const n = Math.max(1, evaluateDynamicMetric(state, controllerId, parts[2] ?? '1', stackItem));
        executeProliferate(state, controllerId, n, stackItem, events, cb);
        return true;
      }

      case 'populate': {
        const n = Math.max(1, evaluateDynamicMetric(state, controllerId, parts[2] ?? '1', stackItem));
        executePopulate(state, controllerId, n, stackItem, events, cb);
        return true;
      }

      case 'explore': {
        const n = Math.max(1, evaluateDynamicMetric(state, controllerId, parts[2] ?? '1', stackItem));
        const tgt =
          sourceInst && sourceInst.zone === 'battlefield' && isCreature(sourceInst.card)
            ? sourceInst
            : findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'own_creature', false);
        executeExplore(state, controllerId, tgt, n, stackItem, events, cb);
        return true;
      }

      case 'connive': {
        const n = Math.max(1, evaluateDynamicMetric(state, controllerId, parts[2] ?? '1', stackItem));
        const tgt =
          sourceInst && sourceInst.zone === 'battlefield' && isCreature(sourceInst.card)
            ? sourceInst
            : findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'own_creature', false);
        executeConnive(state, controllerId, tgt, n, stackItem, events, cb);
        return true;
      }

      case 'amass': {
        const subtype = parts[2] ?? 'Zombie';
        const n = Math.max(1, evaluateDynamicMetric(state, controllerId, parts[3] ?? '1', stackItem));
        executeAmass(state, controllerId, subtype, n, stackItem, events, cb);
        return true;
      }

      case 'fight': {
        executeFightOrBite(state, controllerId, stackItem, false, events, cb, parts.slice(2).join(':'));
        return true;
      }

      case 'bite': {
        executeFightOrBite(state, controllerId, stackItem, true, events, cb, parts.slice(2).join(':'));
        return true;
      }

      case 'become_monarch':
      case 'monarch': {
        (state as GameStateWithMonarch).monarchPlayerId = controllerId;
        state.markers = { ...(state.markers ?? {}), monarchPlayerId: controllerId };
        const msg = `${controller.name} becomes the Monarch.`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        return true;
      }

      case 'cast_free': {
        const scope = parts[2] ?? 'hand';
        const pool = scope === 'exile' ? state.zones.exile : state.zones.hands[controllerId] ?? [];
        const foundId = pool.find((id) => {
          const c = state.cards[id];
          return Boolean(c && c.ownerId === controllerId && !isLand(c.card));
        });
        if (foundId && state.cards[foundId]) {
          const c = state.cards[foundId];
          moveCardToZone(state, foundId, 'stack', { events });
          c.controllerId = controllerId;
          setInternalTag(c, 'cast_mana_spent', '0');
          setInternalTag(c, 'cast_colors_spent', '0');
          const compiled = compileCard(c.card);
          const freeCastId = `stk_${state.actionSequence}_${state.stack.length + 1}_${c.instanceId}_free`;
          state.stack.push({
            id: freeCastId,
            kind: 'spell',
            sourceInstanceId: c.instanceId,
            controllerId,
            cardName: c.card.name,
            card: c.card,
            targets: [],
            xValue: 0,
            manaPaid: createEmptyManaPool(),
            automationTier: compiled.tier,
            compiledEffects: compiled.effects,
            createdAtTurn: state.turnNumber,
          });
          controller.cardsCastThisGame[c.card.name] =
            (controller.cardsCastThisGame[c.card.name] ?? 0) + 1;
          recordTurnSpellCast(state, controllerId);
          controller.castSpellIdsThisTurn = [...(controller.castSpellIdsThisTurn ?? []), c.instanceId];
          emitTrigger(
            cb,
            state,
            'cast_spell',
            {
              sourceInstanceId: c.instanceId,
              spellCard: c,
              spellStackItemId: freeCastId,
              actorPlayerId: controllerId,
              castFromZone: scope === 'exile' ? 'exile' : 'hand',
              manaSpent: 0,
            },
            events
          );
          events.push(`${controller.name} casts ${c.card.name} without paying its mana cost.`);
        }
        return true;
      }

      // ======================================================================
      // Dedicated Commander & High-Impact Staple Runtime Handlers
      // ======================================================================
      case 'maralen_exile': {
        // Maralen, Fae Ascendant: exile top N cards of target opponent's library;
        // tag ONLY with `maralen_exiled` = `${ctrlId}@${maralenId}@${turnNumber}` (NOT `impulse_playable`!)
        // per #147/#148/#152 so reducer.ts enforces once-per-turn free cast with cmc <= Elves U Faeries!
        const amt = Math.max(1, evaluateDynamicMetric(state, controllerId, parts[2] ?? '2', stackItem));
        let opp: PlayerState | null = null;
        for (const ref of stackItem.targets) {
          if (ref.type === 'player' && ref.playerId !== controllerId) {
            const p = state.players.find((pl) => pl.id === ref.playerId && !pl.eliminated);
            if (p) {
              opp = p;
              break;
            }
          }
        }
        if (!opp) {
          opp = state.players.find((p) => p.id !== controllerId && !p.eliminated) ?? null;
        }
        if (!opp) {
          events.push(`${stackItem.cardName}: no opponent to exile from.`);
          return true;
        }
        let exiled = 0;
        for (let i = 0; i < amt; i++) {
          const topId = state.zones.libraries[opp.id]?.[0];
          if (!topId) break;
          const inst = state.cards[topId];
          moveCardToZone(state, topId, 'exile', { events });
          if (inst && inst.zone === 'exile') {
            setInternalTag(inst, 'maralen_exiled', `${controllerId}@${stackItem.sourceInstanceId}@${state.turnNumber}`);
          }
          exiled++;
        }
        const msg = `${stackItem.cardName} exiles the top ${exiled} card(s) of ${opp.name}'s library (castable free once this turn if MV <= Elves/Faeries).`;
        events.push(msg);
        appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        return true;
      }

      case 'kaalia_cheat_hand': {
        // Kaalia of the Vast: put an Angel, Demon, or Dragon creature card from hand onto battlefield tapped & attacking!
        const kaaliaAtk = state.combat.attackers.find((a) => a.attackerId === stackItem.sourceInstanceId);
        // Only triggers when attacking an opponent (skip if attacking a Planeswalker)
        if (kaaliaAtk?.defendingPlaneswalkerId) {
          return true;
        }
        const hand = state.zones.hands[controllerId] ?? [];
        const eligible = hand
          .map((id) => state.cards[id])
          .filter(
            (c): c is CardInstance =>
              Boolean(
                c &&
                  isCreature(c.card) &&
                  (hasSubtype(c.card, 'angel', state, controllerId) ||
                    hasSubtype(c.card, 'demon', state, controllerId) ||
                    hasSubtype(c.card, 'dragon', state, controllerId))
              )
          )
          .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0));
        const pick = eligible[0];
        if (!pick) return true;
        moveCardToZone(state, pick.instanceId, 'battlefield', {
          toOwnerId: controllerId,
          tapped: true,
          events,
          onEnteredBattlefield: (enteredId) =>
            cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events),
        });
        const targetRef = stackItem.targets.find((t) => t.type === 'player');
        const defendingPlayerId =
          kaaliaAtk?.defendingPlayerId ??
          (targetRef && targetRef.type === 'player' ? targetRef.playerId : undefined) ??
          state.players.find((p) => p.id !== controllerId && !p.eliminated)?.id;
        const defender = defendingPlayerId
          ? state.players.find((p) => p.id === defendingPlayerId && !p.eliminated)
          : undefined;
        if (defender && pick.zone === 'battlefield' && (state.combat.active || state.combat.attackers.length > 0)) {
          state.combat.attackers.push({
            attackerId: pick.instanceId,
            defendingPlayerId: defender.id,
            blockerIds: [],
            blocked: false,
          });
        }
        const msg = `Kaalia of the Vast puts ${pick.card.name} onto the battlefield tapped and attacking.`;
        events.push(msg);
        appendLog(state, 'combat', msg, { actorPlayerId: controllerId, cardName: pick.card.name });
        return true;
      }

      case 'amalia_explore': {
        // Amalia Benavides Aguirre: explore 1, THEN destroy all other creatures ONLY if Amalia's power is EXACTLY 20!
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        executeExplore(state, controllerId, sourceInst, 1, stackItem, events, cb);
        const pt = getEffectivePowerToughness(state, sourceInst.instanceId);
        if (pt && pt.power === 20) {
          const toDestroy = state.zones.battlefield
            .map((id) => state.cards[id])
            .filter(
              (c): c is CardInstance =>
                Boolean(
                  c &&
                    !isPhasedOut(c) &&
                    c.instanceId !== sourceInst.instanceId &&
                    isCreature(c.card) &&
                    !hasKeyword(getEffectiveKeywords(state, c.instanceId), 'indestructible')
                )
            );
          destroyPermanentsSimultaneously(state, toDestroy, events, cb);
          events.push(`Amalia Benavides Aguirre reached power 20 and destroys ${toDestroy.length} other creature(s)!`);
        }
        return true;
      }

      case 'ivy_copy_spell': {
        // Ivy, Gleeful Spellthief: ONLY copies a spell on stack that targets ONLY a single creature OTHER than Ivy;
        // retargets the copy onto Ivy herself!
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        let targetSpell: StackItem | undefined;
        for (let i = state.stack.length - 1; i >= 0; i--) {
          const s = state.stack[i];
          if (s.kind !== 'spell' || s.id === stackItem.id) continue;
          targetSpell = s;
          break;
        }
        if (!targetSpell) return true;
        if (targetSpell.targets.length !== 1) return true;
        const onlyTarget = targetSpell.targets[0];
        if (onlyTarget.type !== 'card') return true;
        if (onlyTarget.instanceId === sourceInst.instanceId) return true;
        const targetedCard = state.cards[onlyTarget.instanceId];
        if (!targetedCard || targetedCard.zone !== 'battlefield' || !isCreature(targetedCard.card)) return true;

        const srcEffects =
          targetSpell.compiledEffects ?? (targetSpell.card ? compileCard(targetSpell.card).effects : []);
        const resolutionEffects = srcEffects.filter((e) => e.timing === 'spell_resolution');

        // Ivy's trigger is "you may" — decline auto-copying hostile removal/debuff spells onto Ivy herself!
        const isHostileForSelf = (() => {
          const cardOracle = (targetSpell.card?.oracleText ?? '').toLowerCase();
          for (const eff of srcEffects) {
            if (eff.timing !== 'spell_resolution' && eff.timing !== 'static') continue;
            for (const act of eff.actions) {
              if (
                act.type === 'destroy' ||
                act.type === 'exile' ||
                act.type === 'bounce' ||
                act.type === 'deal_damage'
              ) {
                return true;
              }
              if (act.type === 'scripted_handler') {
                const sid = act.scriptId.toLowerCase();
                if (
                  sid === 'swords_to_plowshares' ||
                  sid === 'path_to_exile' ||
                  sid === 'beast_within' ||
                  sid === 'generous_gift' ||
                  sid === 'chaos_warp' ||
                  sid === 'pongify' ||
                  sid === 'rapid_hybridization' ||
                  sid === 'reality_shift' ||
                  sid === 'dispatch_tap_exile' ||
                  sid.startsWith('v4:destroy:') ||
                  sid.startsWith('v4:exile:') ||
                  sid.startsWith('v4:bounce:') ||
                  sid.startsWith('v4:damage:') ||
                  sid.startsWith('destroy:') ||
                  sid.startsWith('exile:') ||
                  sid.startsWith('bounce:') ||
                  sid.startsWith('destroy_bonus:') ||
                  sid.startsWith('exile_bonus:') ||
                  sid.startsWith('bounce_filtered:') ||
                  sid.startsWith('deal_damage:') ||
                  sid.startsWith('dynamic:deal_damage:') ||
                  sid.startsWith('fight:') ||
                  sid.startsWith('bite:')
                ) {
                  return true;
                }
              }
            }
          }
          return /\bdestroy\s+target\b|\bexile\s+target\b|\breturn\s+target\b[^.\n]*\bto\s+its\s+owner's\s+hand\b|\bdeals?\s+(?:\d+|x)\s+damage\s+to\b|\bgets?\s+-\d+\/-\d+\b|\bgets?\s+-x\/-x\b|\bloses?\s+all\s+abilities\b|\bcan't\s+attack\s+or\s+block\b|\bdoesn't\s+untap\b|\bput\s+target\s+creature\s+on\s+(?:the\s+)?(?:top|bottom)\b|\bshuffle\s+target\b/i.test(
            cardOracle
          );
        })();
        if (isHostileForSelf) {
          return true;
        }

        // CR 707.10f: If copying a permanent spell (e.g. Aura like Rancor / Ethereal Armor), create a real `isToken: true`
        // CardInstance in `state.cards` (`zone: 'stack'`) so `resolveTopOfStack` puts the token Aura onto the battlefield
        // attached directly to Ivy (and cleans it up via SBA if it fizzles). For non-permanent copies, use `sourceInstanceId: ''`.
        let copySourceId = '';
        if (targetSpell.card && isPermanentCard(targetSpell.card)) {
          copySourceId = nextDynId(state, 'ivy_tok_spell', state.stack.length + 1);
          const clonedCard: CardData = {
            ...targetSpell.card,
            colors: [...targetSpell.card.colors],
            colorIdentity: [...targetSpell.card.colorIdentity],
            keywords: [...targetSpell.card.keywords],
          };
          state.cards[copySourceId] = {
            instanceId: copySourceId,
            card: clonedCard,
            ownerId: controllerId,
            controllerId,
            zone: 'stack',
            tapped: false,
            summoningSick: isCreature(clonedCard),
            damageMarked: 0,
            counters: {},
            powerMod: 0,
            toughnessMod: 0,
            tempPowerMod: 0,
            tempToughnessMod: 0,
            isCommander: false,
            isToken: true,
            automationTier: targetSpell.automationTier,
            grantedKeywords: [],
            tempGrantedKeywords: [],
            enteredBattlefieldTurn: state.turnNumber,
          };
        }
        const copyItem: StackItem = {
          id: `${targetSpell.id}_ivycopy_${state.actionSequence}_${state.stack.length + 1}`,
          kind: 'spell',
          sourceInstanceId: copySourceId,
          isCopy: true,
          controllerId,
          cardName: targetSpell.cardName,
          card: targetSpell.card,
          abilityText: `Ivy copy of ${targetSpell.cardName} targeting ${sourceInst.card.name}`,
          targets: [{ type: 'card', instanceId: sourceInst.instanceId }],
          chosenModes: targetSpell.chosenModes ? [...targetSpell.chosenModes] : undefined,
          xValue: targetSpell.xValue,
          automationTier: targetSpell.automationTier,
          compiledEffects: resolutionEffects.length > 0 ? resolutionEffects : undefined,
          createdAtTurn: state.turnNumber,
        };
        state.stack.push(copyItem);
        state.passedPriorityPlayerIds = [];
        events.push(`Ivy, Gleeful Spellthief copies ${targetSpell.cardName} targeting Ivy.`);
        return true;
      }

      case 'pearl_ear_aura_draw': {
        // Pearl-Ear, Imperial Advisor: draw ONLY when you cast an Aura spell targeting a modified permanent you control!
        let castSpell: StackItem | undefined;
        for (let i = state.stack.length - 1; i >= 0; i--) {
          const s = state.stack[i];
          if (s.kind === 'spell' && s.id !== stackItem.id && s.controllerId === controllerId) {
            castSpell = s;
            break;
          }
        }
        if (!castSpell?.card || !/\baura\b/i.test(castSpell.card.typeLine)) return true;
        const targetsModifiedOwn = castSpell.targets.some((ref) => {
          if (ref.type !== 'card') return false;
          const perm = state.cards[ref.instanceId];
          if (!perm || perm.zone !== 'battlefield' || perm.controllerId !== controllerId) return false;
          const hasCounters = Object.entries(perm.counters).some(([k, v]) => !isInternalCounter(k) && v > 0);
          if (hasCounters) return true;
          return state.zones.battlefield.some((aid) => {
            const att = state.cards[aid];
            if (!att || isPhasedOut(att) || att.attachedTo !== perm.instanceId) return false;
            const tl = att.card.typeLine.toLowerCase();
            return tl.includes('equipment') || (tl.includes('aura') && att.controllerId === perm.controllerId);
          });
        });
        if (targetsModifiedOwn) {
          cb.drawCards(state, controllerId, 1, events);
        }
        return true;
      }

      case 'finneas_attack': {
        // Finneas, Ace Archer: +1/+1 counter ONLY on each OTHER creature you control that is a token OR a Rabbit;
        // THEN if creatures you control have total power >= 10, draw a card!
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.controllerId !== controllerId || !isInstanceEffectiveCreature(state, c)) continue;
          if (c.instanceId === stackItem.sourceInstanceId) continue;
          if (c.isToken || hasSubtype(c.card, 'rabbit', state, controllerId)) {
            applyCountersToPermanent(state, c, '+1/+1', 1, controllerId);
          }
        }
        const totalPower = evaluateDynamicMetric(state, controllerId, 'total_power', stackItem);
        if (totalPower >= 10) {
          cb.drawCards(state, controllerId, 1, events);
        }
        return true;
      }

      case 'sokka_prowess_and_ally': {
        // Legacy fallback handler: Sokka's own prowess + create 1/1 white Ally token.
        // Never manually pump OTHER Allies here — static `Menace+Prowess` triggers `granted_prowess` in effects.ts!
        if (sourceInst && sourceInst.zone === 'battlefield' && !isPhasedOut(sourceInst)) {
          sourceInst.tempPowerMod += 1;
          sourceInst.tempToughnessMod += 1;
        }
        spawnDynamicTokens(
          state,
          controllerId,
          { count: 1, name: 'Ally', power: 1, toughness: 1, colors: ['W'], typeLine: 'Token Creature — Ally' },
          events,
          cb
        );
        return true;
      }

      case 'jin_sakai_solo_attack': {
        // Jin Sakai: Whenever a creature you control attacks a player alone, Standoff (Double strike) or Ghost (Unblockable)
        const byDefender = new Map<string, string[]>();
        for (const atk of state.combat.attackers) {
          if (atk.defendingPlaneswalkerId) continue;
          const c = state.cards[atk.attackerId];
          if (!c || c.controllerId !== controllerId) continue;
          const list = byDefender.get(atk.defendingPlayerId) ?? [];
          list.push(atk.attackerId);
          byDefender.set(atk.defendingPlayerId, list);
        }
        const useGhost = stackItem.chosenModes?.includes(1) ?? false;
        for (const [, attackers] of byDefender) {
          if (attackers.length !== 1) continue;
          const solo = state.cards[attackers[0]];
          if (!solo || solo.zone !== 'battlefield') continue;
          if (useGhost) {
            setInternalTag(solo, 'unblockable_eot', '1');
            solo.tempGrantedKeywords = Array.from(new Set([...(solo.tempGrantedKeywords ?? []), 'Unblockable']));
          } else {
            solo.tempGrantedKeywords = Array.from(new Set([...(solo.tempGrantedKeywords ?? []), 'Double strike']));
          }
        }
        return true;
      }

      case 'momo_flying_etb': {
        // Momo, Friendly Flier: gets +1/+1 until end of turn when another creature you control with flying enters
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const cardRef = stackItem.targets.find((t) => t.type === 'card');
        if (cardRef && cardRef.type === 'card') {
          const ent = state.cards[cardRef.instanceId];
          if (
            !ent ||
            ent.instanceId === sourceInst.instanceId ||
            ent.controllerId !== controllerId ||
            !isCreature(ent.card) ||
            !hasKeyword(getEffectiveKeywords(state, ent.instanceId), 'flying')
          ) {
            return true;
          }
        }
        sourceInst.tempPowerMod += 1;
        sourceInst.tempToughnessMod += 1;
        return true;
      }

      case 'zinnia_offspring': {
        // Zinnia, Valley's Voice: Offspring {2} — create a 1/1 token copy of the creature spell just cast!
        let castCard: CardData | undefined;
        for (let i = state.stack.length - 1; i >= 0; i--) {
          const s = state.stack[i];
          if (s.kind === 'spell' && s.id !== stackItem.id && s.controllerId === controllerId && s.card && isCreature(s.card)) {
            castCard = s.card;
            break;
          }
        }
        if (!castCard) {
          const cardRef = stackItem.targets.find((t) => t.type === 'card');
          if (cardRef && cardRef.type === 'card') {
            const inst = state.cards[cardRef.instanceId];
            if (inst && isCreature(inst.card)) castCard = inst.card;
          }
        }
        if (!castCard) return true;
        spawnDynamicTokens(
          state,
          controllerId,
          {
            count: 1,
            name: castCard.name,
            power: 1,
            toughness: 1,
            colors: [...castCard.colors],
            typeLine: `Token ${castCard.typeLine}`,
            oracleText: castCard.oracleText,
            keywords: [...castCard.keywords],
          },
          events,
          cb
        );
        return true;
      }

      case 'donate_permanent': {
        // Zedruu the Greathearted: Target opponent gains control of target permanent you control.
        const opp = findTargetPlayer(state, stackItem.targets, controllerId, true);
        if (!opp || opp.id === controllerId) return true;
        const perm = findTargetPermanentForFilter(
          state,
          stackItem.targets,
          controllerId,
          stackItem.sourceInstanceId,
          'other_own_permanent',
          false
        );
        if (perm && perm.controllerId === controllerId) {
          perm.controllerId = opp.id;
          removePermanentFromCombat(state, perm.instanceId);
          events.push(`${controller.name} donates ${perm.card.name} to ${opp.name}.`);
        }
        return true;
      }

      case 'delina_attack': {
        // Delina, Wild Mage: Create tapped nonlegendary token copy of target other own creature, exiled at end of combat!
        // NEVER exiles an opponent's creature!
        executeTokenCopy(state, controllerId, stackItem, 'own_creature', ['nonlegendary', 'tapped', 'exile_eoc'], events, cb);
        return true;
      }

      case 'sharae_etb': {
        // Sharae of Numbing Depths: Tap target creature an opponent controls and put a stun counter on IT (never Sharae!).
        const tgt = findTargetPermanentForFilter(
          state,
          stackItem.targets,
          controllerId,
          stackItem.sourceInstanceId,
          'opp_creature',
          true
        );
        if (tgt) {
          tgt.tapped = true;
          applyCountersToPermanent(state, tgt, 'stun', 1, controllerId);
        }
        return true;
      }

      case 'sram_draw': {
        // Sram, Senior Edificer: draw ONLY on Aura, Equipment, or Vehicle spell!
        let castSpell: StackItem | undefined;
        for (let i = state.stack.length - 1; i >= 0; i--) {
          const s = state.stack[i];
          if (s.kind === 'spell' && s.id !== stackItem.id && s.controllerId === controllerId) {
            castSpell = s;
            break;
          }
        }
        if (castSpell?.card && !/\b(?:aura|equipment|vehicle)\b/i.test(castSpell.card.typeLine)) {
          return true;
        }
        cb.drawCards(state, controllerId, 1, events);
        return true;
      }

      case 'double_tokens': {
        // Second Harvest: For EACH token you control (creatures AND noncreature tokens like Treasures!), create a token copy!
        const snapshot = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && c.isToken));
        for (const tok of snapshot) {
          const face = getEffectiveFaceData(tok);
          const isCrea = face.typeLine.toLowerCase().includes('creature');
          spawnDynamicTokens(
            state,
            controllerId,
            {
              count: 1,
              name: face.name,
              power: isCrea ? parseStatNumber(face.power) : 0,
              toughness: isCrea ? parseStatNumber(face.toughness) : 0,
              colors: [...face.colors],
              typeLine: face.typeLine,
              keywords: [...tok.card.keywords],
            },
            events,
            cb
          );
        }
        events.push(`${stackItem.cardName} copies ${snapshot.length} token(s).`);
        return true;
      }

      case 'living_weapon': {
        // CR 702.92: Create a 0/0 black Phyrexian Germ token and attach this Equipment BEFORE ETB triggers fire!
        spawnDynamicTokens(
          state,
          controllerId,
          {
            count: 1,
            name: 'Phyrexian Germ',
            power: 0,
            toughness: 0,
            colors: ['B'],
            typeLine: 'Token Creature — Phyrexian Germ',
            attachSourceId: sourceInst && sourceInst.zone === 'battlefield' ? sourceInst.instanceId : undefined,
          },
          events,
          cb
        );
        return true;
      }

      case 'for_mirrodin': {
        // CR 702.163: Create a 2/2 red Rebel creature token and attach this Equipment BEFORE ETB triggers fire!
        spawnDynamicTokens(
          state,
          controllerId,
          {
            count: 1,
            name: 'Rebel',
            power: 2,
            toughness: 2,
            colors: ['R'],
            typeLine: 'Token Creature — Rebel',
            attachSourceId: sourceInst && sourceInst.zone === 'battlefield' ? sourceInst.instanceId : undefined,
          },
          events,
          cb
        );
        return true;
      }

      case 'job_select': {
        // Job select (FIN): Create a 1/1 colorless Hero creature token and attach this Equipment BEFORE ETB triggers fire!
        spawnDynamicTokens(
          state,
          controllerId,
          {
            count: 1,
            name: 'Hero',
            power: 1,
            toughness: 1,
            colors: [],
            typeLine: 'Token Creature — Hero',
            attachSourceId: sourceInst && sourceInst.zone === 'battlefield' ? sourceInst.instanceId : undefined,
          },
          events,
          cb
        );
        return true;
      }

      case 'myriad': {
        // CR 702.116a: For each opponent other than defending player, create a tapped & attacking token copy, exiled at end of combat!
        const attackerInst =
          sourceInst && isEquipment(sourceInst.card) && sourceInst.attachedTo
            ? state.cards[sourceInst.attachedTo]
            : sourceInst;
        if (!attackerInst || attackerInst.zone !== 'battlefield' || isPhasedOut(attackerInst)) return true;
        const atkEntry = state.combat.attackers.find((a) => a.attackerId === attackerInst.instanceId);
        const origDefId = atkEntry?.defendingPlayerId;
        const otherOpps = state.players.filter(
          (p) => p.id !== controllerId && !p.eliminated && p.id !== origDefId
        );
        const face = getEffectiveFaceData(attackerInst);
        const pow = Math.max(0, parseStatNumber(face.power));
        const tgh = Math.max(0, parseStatNumber(face.toughness));
        for (const opp of otherOpps) {
          const created = spawnDynamicTokens(
            state,
            controllerId,
            {
              count: 1,
              name: face.name,
              power: pow,
              toughness: tgh,
              colors: [...face.colors],
              typeLine: face.typeLine.startsWith('Token') ? face.typeLine : `Token ${face.typeLine}`,
              keywords: [...attackerInst.card.keywords],
              oracleText: face.oracleText,
              tapped: true,
            },
            events,
            cb
          );
          for (const cid of created) {
            const tok = state.cards[cid];
            if (!tok) continue;
            setInternalTag(tok, 'exile_at_end_of_combat', String(state.turnNumber));
            if (state.combat.active) {
              state.combat.attackers.push({
                attackerId: cid,
                defendingPlayerId: opp.id,
                blockerIds: [],
                blocked: false,
              });
            }
          }
        }
        return true;
      }

      case 'mobilize': {
        // Mobilize N (TDM): Create N tapped and attacking 1/1 red Warrior creature tokens; sacrifice them at the next end step!
        const n = Math.max(1, evaluateDynamicMetric(state, controllerId, parts[2] ?? '1', stackItem));
        const atkEntry = sourceInst ? state.combat.attackers.find((a) => a.attackerId === sourceInst.instanceId) : undefined;
        const defId =
          atkEntry?.defendingPlayerId ??
          state.players.find((p) => p.id !== controllerId && !p.eliminated)?.id;
        const created = spawnDynamicTokens(
          state,
          controllerId,
          {
            count: n,
            name: 'Warrior',
            power: 1,
            toughness: 1,
            colors: ['R'],
            typeLine: 'Token Creature — Warrior',
            tapped: true,
          },
          events,
          cb
        );
        for (const cid of created) {
          const tok = state.cards[cid];
          if (!tok) continue;
          setInternalTag(tok, 'sac_at_end_step', String(state.turnNumber));
          if (state.combat.active && defId) {
            state.combat.attackers.push({
              attackerId: cid,
              defendingPlayerId: defId,
              blockerIds: [],
              blocked: false,
            });
          }
        }
        events.push(`${stackItem.cardName} mobilizes ${created.length} tapped and attacking 1/1 red Warrior token(s).`);
        return true;
      }

      case 'mentor': {
        // CR 702.134a: Put a +1/+1 counter on target attacking creature you control with strictly lesser power than source
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const srcPow = getEffectivePowerToughness(state, sourceInst.instanceId)?.power ?? getFastInstancePower(sourceInst);
        let mentee: CardInstance | undefined;
        for (const ref of stackItem.targets) {
          if (ref.type !== 'card') continue;
          const c = state.cards[ref.instanceId];
          if (
            c &&
            c.zone === 'battlefield' &&
            c.controllerId === controllerId &&
            c.instanceId !== sourceInst.instanceId &&
            state.combat.attackers.some((a) => a.attackerId === c.instanceId)
          ) {
            const p = getEffectivePowerToughness(state, c.instanceId)?.power ?? getFastInstancePower(c);
            if (p < srcPow) {
              mentee = c;
              break;
            }
          }
        }
        if (!mentee) {
          for (const atk of state.combat.attackers) {
            const c = state.cards[atk.attackerId];
            if (!c || c.zone !== 'battlefield' || c.controllerId !== controllerId || c.instanceId === sourceInst.instanceId) {
              continue;
            }
            const p = getEffectivePowerToughness(state, c.instanceId)?.power ?? getFastInstancePower(c);
            if (p < srcPow) {
              mentee = c;
              break;
            }
          }
        }
        if (mentee) {
          const rep = applyCounterReplacements(state, mentee.instanceId, '+1/+1', 1, 'effect', {
            actingPlayerId: controllerId,
          });
          if (rep.finalAmount > 0) {
            mentee.counters['+1/+1'] = (mentee.counters['+1/+1'] ?? 0) + rep.finalAmount;
            events.push(`${sourceInst.card.name} mentors ${mentee.card.name} (+${rep.finalAmount} +1/+1 counter).`);
          }
        }
        return true;
      }

      case 'battle_cry': {
        // CR 702.91a: Each other attacking creature gets +1/+0 until end of turn
        let buffed = 0;
        for (const atk of state.combat.attackers) {
          if (atk.attackerId === sourceInst?.instanceId) continue;
          const c = state.cards[atk.attackerId];
          if (!c || c.zone !== 'battlefield' || isPhasedOut(c)) continue;
          c.tempPowerMod += 1;
          buffed++;
        }
        if (buffed > 0) {
          events.push(`${stackItem.cardName}'s battle cry gives ${buffed} other attacking creature(s) +1/+0 until end of turn.`);
        }
        return true;
      }

      case 'melee': {
        // CR 702.121a: Gets +1/+1 until end of turn for each opponent you attacked this combat
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const attackedOpps = new Set<string>();
        for (const atk of state.combat.attackers) {
          const c = state.cards[atk.attackerId];
          if (c && c.controllerId === controllerId) attackedOpps.add(atk.defendingPlayerId);
        }
        const bonus = Math.max(1, attackedOpps.size);
        sourceInst.tempPowerMod += bonus;
        sourceInst.tempToughnessMod += bonus;
        events.push(`${sourceInst.card.name}'s melee gives it +${bonus}/+${bonus} until end of turn.`);
        return true;
      }

      case 'firebending': {
        // Firebending N / X: Add N (or source power) {R}; this mana lasts until end of combat!
        const rawAmt = (parts[2] ?? '1').toLowerCase();
        const amt =
          rawAmt === 'x'
            ? sourceInst
              ? Math.max(0, getEffectivePowerToughness(state, sourceInst.instanceId)?.power ?? getFastInstancePower(sourceInst))
              : 0
            : Math.max(0, parseInt(rawAmt, 10) || 1);
        const ctrlPlayer = state.players.find((p) => p.id === controllerId);
        if (ctrlPlayer && amt > 0) {
          ctrlPlayer.manaPool.R = (ctrlPlayer.manaPool.R ?? 0) + amt;
          const anchor = getStablePlayerTagAnchor(state, controllerId) ?? sourceInst;
          if (anchor) {
            setInternalTag(anchor, 'keep_mana_eoc', `${state.turnNumber}:R:${controllerId}`);
          }
          events.push(`${stackItem.cardName}'s firebending adds ${amt} {R} until end of combat.`);
        }
        return true;
      }

      case 'backup': {
        // CR 702.165a: Put N +1/+1 counters on target creature (target if given, else self); if another creature, grant keywords until EOT
        const n = Math.max(1, evaluateDynamicMetric(state, controllerId, parts[2] ?? '1', stackItem));
        let recipient: CardInstance | undefined;
        for (const ref of stackItem.targets) {
          if (ref.type !== 'card') continue;
          const c = state.cards[ref.instanceId];
          if (c && c.zone === 'battlefield' && !isPhasedOut(c) && isActiveCreature(c, state.turnNumber)) {
            recipient = c;
            break;
          }
        }
        if (!recipient && sourceInst && sourceInst.zone === 'battlefield') {
          recipient = sourceInst;
        }
        if (recipient) {
          const rep = applyCounterReplacements(state, recipient.instanceId, '+1/+1', n, 'effect', {
            actingPlayerId: controllerId,
          });
          if (rep.finalAmount > 0) {
            recipient.counters['+1/+1'] = (recipient.counters['+1/+1'] ?? 0) + rep.finalAmount;
            events.push(`${stackItem.cardName} (Backup ${n}) puts ${rep.finalAmount} +1/+1 counter(s) on ${recipient.card.name}.`);
          }
          if (sourceInst && recipient.instanceId !== sourceInst.instanceId) {
            const grantKws = (sourceInst.card.keywords ?? []).filter((k) => !/^backup\b/i.test(k));
            if (grantKws.length > 0) {
              recipient.tempGrantedKeywords = Array.from(
                new Set([...(recipient.tempGrantedKeywords ?? []), ...grantKws])
              );
            }
          }
        }
        return true;
      }

      case 'hideaway': {
        // CR 702.75a: Look at top N cards of library, exile one face down, put rest on bottom
        const n = Math.max(1, evaluateDynamicMetric(state, controllerId, parts[2] ?? '4', stackItem));
        const lib = state.zones.libraries[controllerId] ?? [];
        const looked = lib.slice(0, Math.min(n, lib.length));
        if (looked.length > 0) {
          // Pick highest-CMC nonland (else top card) to exile face down
          let bestId = looked[0];
          let bestScore = -1;
          for (const id of looked) {
            const c = state.cards[id];
            if (!c) continue;
            const score = isLand(c.card) ? 0 : (c.card.cmc ?? 0) + 1;
            if (score > bestScore) {
              bestScore = score;
              bestId = id;
            }
          }
          const chosen = state.cards[bestId];
          if (chosen) {
            moveCardToZone(state, bestId, 'exile', { events });
            chosen.faceDown = true;
            if (sourceInst) {
              setInternalTag(chosen, 'hideaway_source', sourceInst.instanceId);
            }
          }
          for (const id of looked) {
            if (id === bestId) continue;
            const idx = lib.indexOf(id);
            if (idx !== -1) {
              lib.splice(idx, 1);
              lib.push(id);
            }
          }
          events.push(`${stackItem.cardName} (Hideaway ${n}) exiles a card face down.`);
        }
        return true;
      }

      case 'modular_move_counters': {
        // CR 702.43a: Put dying modular creature's +1/+1 counters on target artifact creature (honoring Layer-4 & Layer-6 Zabaz +1!)
        const baseCount = Math.max(0, stackItem.xValue ?? 0);
        if (baseCount <= 0) return true;
        const modLayerMap = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const isArtCrea = (c: CardInstance): boolean => {
          const ch = modLayerMap?.[c.instanceId];
          return ch ? ch.isArtifact && ch.isCreature : isArtifact(c.card) && isActiveCreature(c, state.turnNumber);
        };
        let recipient: CardInstance | undefined;
        for (const ref of stackItem.targets) {
          if (ref.type !== 'card') continue;
          const c = state.cards[ref.instanceId];
          if (c && c.zone === 'battlefield' && !isPhasedOut(c) && isArtCrea(c)) {
            recipient = c;
            break;
          }
        }
        if (!recipient) {
          recipient = state.zones.battlefield
            .map((id) => state.cards[id])
            .find(
              (c): c is CardInstance =>
                Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && isArtCrea(c))
            );
        }
        if (recipient) {
          let bonus = 0;
          if (recipient.controllerId === controllerId) {
            for (const bfId of state.zones.battlefield) {
              const p = state.cards[bfId];
              if (
                p &&
                !p.faceDown &&
                !isPhasedOut(p) &&
                !modLayerMap?.[bfId]?.abilitiesRemoved &&
                p.controllerId === controllerId &&
                p.card.name.toLowerCase() === 'zabaz, the glimmerwasp'
              ) {
                bonus += 1;
              }
            }
          }
          const rep = applyCounterReplacements(
            state,
            recipient.instanceId,
            '+1/+1',
            baseCount + bonus,
            'effect',
            { actingPlayerId: controllerId }
          );
          if (rep.finalAmount > 0) {
            recipient.counters['+1/+1'] = (recipient.counters['+1/+1'] ?? 0) + rep.finalAmount;
            events.push(`${stackItem.cardName}'s modular moves ${rep.finalAmount} +1/+1 counter(s) onto ${recipient.card.name}.`);
          }
        }
        return true;
      }

      case 'evolve_resolve': {
        // CR 702.100a & CR 603.4: Re-check intervening-if (entering P > self P || entering T > self T) on resolution using Layer-7 / LKI!
        if (!sourceInst || sourceInst.zone !== 'battlefield' || isPhasedOut(sourceInst)) return true;
        const enteringId =
          getTriggerEnteringCreatureId(state, stackItem) ??
          stackItem.targets.find((t) => t.type === 'card')?.instanceId;
        if (!enteringId || enteringId === sourceInst.instanceId) return true;
        const entering = state.cards[enteringId];
        if (!entering) return true;
        const evoLayerMap = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const selfPt = getEffectivePowerToughness(state, sourceInst.instanceId, evoLayerMap);
        if (!selfPt) return true;
        let entPow: number | null = null;
        let entTgh: number | null = null;
        if (entering.zone === 'battlefield' && !isPhasedOut(entering)) {
          const entPt = getEffectivePowerToughness(state, entering.instanceId, evoLayerMap);
          if (entPt) {
            entPow = entPt.power;
            entTgh = entPt.toughness;
          }
        } else if (entering.lastKnownInfo) {
          entPow = entering.lastKnownInfo.power;
          entTgh = entering.lastKnownInfo.toughness;
        }
        if (entPow === null || entTgh === null) return true;
        if (!(entPow > selfPt.power || entTgh > selfPt.toughness)) {
          events.push(`${stackItem.cardName}'s evolve condition is no longer met on resolution.`);
          return true;
        }
        const beforeCounters = sourceInst.counters['+1/+1'] ?? 0;
        applyCountersToPermanent(state, sourceInst, '+1/+1', 1, controllerId, cb, events);
        const placed = (sourceInst.counters['+1/+1'] ?? 0) - beforeCounters;
        if (placed > 0 && parts[2] === 'draw') {
          cb.drawCards(state, controllerId, 1, events);
        }
        return true;
      }

      case 'it_that_betrays_steal': {
        // CR: Return ONLY the exact sacrificed nontoken card if it is still in a graveyard — NEVER touch unrelated cards!
        const tgtRef = stackItem.targets.find((t) => t.type === 'card');
        if (!tgtRef || tgtRef.type !== 'card') return true;
        const sacCard = state.cards[tgtRef.instanceId];
        if (!sacCard || sacCard.isToken || sacCard.zone !== 'graveyard') return true;
        let preselectedAuraHost: { kind: 'player' | 'card'; id: string } | null = null;
        if (isAura(sacCard.card)) {
          preselectedAuraHost = findLegalAuraHost(state, sacCard, controllerId);
          if (!preselectedAuraHost) {
            events.push(`${sacCard.card.name} has no legal object to enchant and remains in graveyard.`);
            return true;
          }
        }
        sacCard.controllerId = controllerId;
        const enterTapped = evaluateEnteredTapped(state, sacCard.instanceId).entersTapped;
        moveCardToZone(state, sacCard.instanceId, 'battlefield', {
          toOwnerId: controllerId,
          tapped: enterTapped,
          events,
          onEnteredBattlefield: (enteredId) => {
            const ent = state.cards[enteredId];
            if (ent && isAura(ent.card) && preselectedAuraHost) {
              ent.attachedTo = preselectedAuraHost.id;
            }
            cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
            if (ent && isLand(ent.card)) {
              cb.fireTrigger(state, 'landfall', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
            }
          },
        });
        recordStackAffectedId(stackItem, sacCard.instanceId);
        const msg = `${stackItem.cardName} puts ${sacCard.card.name} onto the battlefield under ${controller.name}'s control.`;
        events.push(msg);
        appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: sacCard.card.name });
        return true;
      }

      case 'caretakers_talent_l2': {
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const curLvl = parseInt(getInternalTagValue(sourceInst, 'class_level') ?? '1', 10) || 1;
        if (curLvl >= 2) {
          events.push("Caretaker's Talent is already Level 2 or higher.");
          return true;
        }
        setInternalTag(sourceInst, 'class_level', '2');
        const tok = state.zones.battlefield
          .map((id) => state.cards[id])
          .find((c): c is CardInstance => Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && c.isToken));
        if (tok) {
          const face = getEffectiveFaceData(tok);
          const isCrea = face.typeLine.toLowerCase().includes('creature');
          spawnDynamicTokens(
            state,
            controllerId,
            {
              count: 1,
              name: face.name,
              power: isCrea ? parseStatNumber(face.power) : 0,
              toughness: isCrea ? parseStatNumber(face.toughness) : 0,
              colors: [...face.colors],
              typeLine: face.typeLine,
              keywords: [...tok.card.keywords],
            },
            events,
            cb
          );
        }
        return true;
      }

      case 'caretakers_talent_l3': {
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const curLvl = parseInt(getInternalTagValue(sourceInst, 'class_level') ?? '1', 10) || 1;
        if (curLvl < 2) {
          events.push("Caretaker's Talent must be Level 2 before advancing to Level 3.");
          return true;
        }
        if (curLvl >= 3) return true;
        setInternalTag(sourceInst, 'class_level', '3');
        events.push("Caretaker's Talent advances to Level 3 (creature tokens you control get +2/+2).");
        return true;
      }

      case 'class_level_up': {
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const targetLvl = Math.max(2, parseInt(parts[2] ?? '2', 10) || 2);
        const curLvl = parseInt(getInternalTagValue(sourceInst, 'class_level') ?? '1', 10) || 1;
        if (curLvl < targetLvl - 1) {
          events.push(`${sourceInst.card.name} must be Level ${targetLvl - 1} before advancing to Level ${targetLvl}.`);
          return true;
        }
        if (curLvl >= targetLvl) {
          events.push(`${sourceInst.card.name} is already Level ${curLvl}.`);
          return true;
        }
        setInternalTag(sourceInst, 'class_level', String(targetLvl));
        events.push(`${sourceInst.card.name} advances to Level ${targetLvl}.`);
        return true;
      }

      case 'wizard_class_l2': {
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const curLvl = parseInt(getInternalTagValue(sourceInst, 'class_level') ?? '1', 10) || 1;
        if (curLvl >= 2) {
          events.push('Wizard Class is already Level 2 or higher.');
          return true;
        }
        setInternalTag(sourceInst, 'class_level', '2');
        cb.drawCards(state, controllerId, 2, events);
        events.push(`Wizard Class advances to Level 2: ${controller.name} draws 2 cards.`);
        return true;
      }

      case 'terrasymbiosis_draw': {
        const amt = Math.max(1, stackItem.xValue ?? 1);
        cb.drawCards(state, controllerId, amt, events);
        events.push(`Terrasymbiosis: ${controller.name} draws ${amt} card(s).`);
        return true;
      }

      case 'simic_ascendancy_growth': {
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const amt = Math.max(1, stackItem.xValue ?? 1);
        applyCountersToPermanent(state, sourceInst, 'growth', amt, controllerId, cb, events);
        events.push(`Simic Ascendancy gets ${amt} growth counter(s) (total: ${sourceInst.counters['growth'] ?? 0}).`);
        return true;
      }

      case 'simic_ascendancy_upkeep': {
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        if ((sourceInst.counters['growth'] ?? 0) >= 20 && !playerCantWinGame(state, controllerId)) {
          state.status = 'finished';
          state.winnerId = controllerId;
          const msg = `${controller.name} wins the game with Simic Ascendancy (20+ growth counters)!`;
          events.push(msg);
          appendLog(state, 'system', msg, { actorPlayerId: controllerId, cardName: 'Simic Ascendancy' });
        }
        return true;
      }

      case 'geralf_zombie_counters': {
        const anchor = getStablePlayerTagAnchor(state, controllerId) ?? sourceInst;
        const explicitRef = stackItem.targets.find((t) => t.type === 'card');
        const targetZombie =
          (explicitRef && explicitRef.type === 'card' && state.cards[explicitRef.instanceId]?.zone === 'battlefield'
            ? state.cards[explicitRef.instanceId]
            : undefined) ??
          [...state.zones.battlefield]
            .reverse()
            .map((id) => state.cards[id])
            .find(
              (c): c is CardInstance =>
                Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && hasSubtype(c.card, 'zombie', state, controllerId))
            );
        const idsKey = `geralf_zombie_ids_t${state.turnNumber}`;
        const rawIds = anchor ? (getInternalTagValue(anchor, idsKey) ?? '') : '';
        const enteredIds = new Set(rawIds.split(',').filter(Boolean));
        if (targetZombie) {
          enteredIds.add(targetZombie.instanceId);
          if (anchor) setInternalTag(anchor, idsKey, Array.from(enteredIds).join(','));
        }
        const otherCount = targetZombie
          ? Array.from(enteredIds).filter((id) => id !== targetZombie.instanceId).length
          : Math.max(0, enteredIds.size - 1);
        if (otherCount <= 0) return true;
        if (targetZombie) {
          applyCountersToPermanent(state, targetZombie, '+1/+1', otherCount, controllerId, cb, events);
          events.push(`Geralf, the Fleshwright puts ${otherCount} +1/+1 counter(s) on ${targetZombie.card.name}.`);
        }
        return true;
      }

      case 'hellkite_tyrant_steal': {
        const damagedRef = stackItem.targets.find((t) => t.type === 'player');
        const targetPid =
          (damagedRef && damagedRef.type === 'player' ? damagedRef.playerId : null) ??
          state.players.find((p) => p.id !== controllerId && !p.eliminated)?.id;
        if (!targetPid || targetPid === controllerId) return true;
        const lm = hasActiveLayerEffects(state) ? evaluateContinuousEffects(state, { battlefieldOnly: true }) : null;
        let stolen = 0;
        for (const bid of state.zones.battlefield) {
          const c = state.cards[bid];
          if (!c || isPhasedOut(c) || c.controllerId !== targetPid) continue;
          const isArt = lm?.[bid] ? lm[bid].isArtifact : isArtifact(c.card);
          if (!isArt) continue;
          c.controllerId = controllerId;
          stolen++;
        }
        events.push(`Hellkite Tyrant steals ${stolen} artifact(s) for ${controller.name}.`);
        return true;
      }

      case 'hellkite_tyrant_upkeep': {
        const lm = hasActiveLayerEffects(state) ? evaluateContinuousEffects(state, { battlefieldOnly: true }) : null;
        let ownArts = 0;
        for (const bid of state.zones.battlefield) {
          const c = state.cards[bid];
          if (!c || isPhasedOut(c) || c.controllerId !== controllerId) continue;
          if (lm?.[bid] ? lm[bid].isArtifact : isArtifact(c.card)) ownArts++;
        }
        if (ownArts >= 20 && !playerCantWinGame(state, controllerId)) {
          state.status = 'finished';
          state.winnerId = controllerId;
          const msg = `${controller.name} wins the game with Hellkite Tyrant (${ownArts} artifacts)!`;
          events.push(msg);
          appendLog(state, 'system', msg, { actorPlayerId: controllerId, cardName: 'Hellkite Tyrant' });
        }
        return true;
      }

      case 'chrome_mox_imprint': {
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const hand = state.zones.hands[controllerId] ?? [];
        // Optional Imprint ("you may exile..."): ONLY imprint a colored nonartifact nonland card (never exile colorless All Is Dust for 0 colors!)
        const candId = hand.find((hid) => {
          const hc = state.cards[hid];
          return Boolean(
            hc &&
              !isLand(hc.card) &&
              !isArtifact(hc.card) &&
              hc.card.colors.some((c) => c !== 'C')
          );
        });
        if (candId && state.cards[candId]) {
          const imprintCard = state.cards[candId];
          const cols = imprintCard.card.colors.filter((c) => c !== 'C');
          moveCardToZone(state, candId, 'exile', { events });
          setInternalTag(sourceInst, 'imprinted_colors', cols.join(','));
          setInternalTag(sourceInst, 'imprinted_id', candId);
          events.push(`Chrome Mox imprints ${imprintCard.card.name} (${cols.join('/')}).`);
        }
        return true;
      }

      case 'attach_self_to_target': {
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const filter = parts[2] ?? 'own_creature';
        const bonusKw = parts[3];
        const target = findTargetPermanentForFilter(
          state,
          stackItem.targets,
          controllerId,
          sourceInst.instanceId,
          filter,
          false,
          stackItem.xValue
        );
        if (target) {
          sourceInst.attachedTo = target.instanceId;
          if (bonusKw) {
            target.tempGrantedKeywords = Array.from(new Set([...(target.tempGrantedKeywords ?? []), bonusKw]));
          }
          events.push(`${sourceInst.card.name} attaches to ${target.card.name}${bonusKw ? ` (gains ${bonusKw} until EOT)` : ''}.`);
        }
        return true;
      }

      case 'attach_self_to_entering': {
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const explicit = stackItem.targets.find((t) => t.type === 'card');
        const target =
          (explicit && explicit.type === 'card' && state.cards[explicit.instanceId]?.zone === 'battlefield'
            ? state.cards[explicit.instanceId]
            : undefined) ??
          [...state.zones.battlefield]
            .reverse()
            .map((id) => state.cards[id])
            .find(
              (c): c is CardInstance =>
                Boolean(
                  c &&
                    !isPhasedOut(c) &&
                    c.controllerId === controllerId &&
                    isActiveCreature(c, state.turnNumber) &&
                    isLegendary(c.card)
                )
            );
        if (target) {
          sourceInst.attachedTo = target.instanceId;
          events.push(`${sourceInst.card.name} attaches to ${target.card.name}.`);
        }
        return true;
      }

      case 'put_bottom_library': {
        const selfCard = state.cards[stackItem.sourceInstanceId];
        if (selfCard && (selfCard.zone === 'graveyard' || selfCard.zone === 'battlefield')) {
          moveCardToZone(state, selfCard.instanceId, 'library', {
            toOwnerId: selfCard.ownerId,
            position: 'bottom',
            skipCommanderReplacement: true,
            events,
          });
          events.push(`${selfCard.card.name} is put on the bottom of its owner's library.`);
        }
        return true;
      }

      case 'shuffle_into_library': {
        const selfCard = state.cards[stackItem.sourceInstanceId];
        if (selfCard && (selfCard.zone === 'graveyard' || selfCard.zone === 'battlefield')) {
          moveCardToZone(state, selfCard.instanceId, 'library', {
            toOwnerId: selfCard.ownerId,
            position: 'bottom',
            skipCommanderReplacement: true,
            events,
          });
          shufflePlayerLibrary(state, selfCard.ownerId);
          events.push(`${selfCard.card.name} is shuffled into its owner's library.`);
        }
        return true;
      }

      case 'curse_of_opulence_attack': {
        const enchantedPlayerId = sourceInst
          ? (getInternalTagValue(sourceInst, 'enchanted_player') ??
            (sourceInst.attachedTo && state.players.some((p) => p.id === sourceInst.attachedTo)
              ? sourceInst.attachedTo
              : null))
          : null;
        const matchingAtks = state.combat.attackers.filter(
          (a) =>
            !a.defendingPlaneswalkerId &&
            (enchantedPlayerId ? a.defendingPlayerId === enchantedPlayerId : a.defendingPlayerId !== controllerId)
        );
        if (matchingAtks.length === 0 && state.combat.attackers.length > 0) return true;
        spawnDynamicTokens(
          state,
          controllerId,
          { count: 1, name: 'Gold', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Gold' },
          events,
          cb
        );
        const explicitAttacker = stackItem.targets.find(
          (t): t is { type: 'player'; playerId: string } => t.type === 'player' && t.playerId !== controllerId
        )?.playerId;
        const activePlayerId = state.players[state.activePlayerIndex]?.id;
        const attackingPlayerId =
          activePlayerId && activePlayerId !== controllerId ? activePlayerId : explicitAttacker;
        if (attackingPlayerId && attackingPlayerId !== controllerId) {
          spawnDynamicTokens(
            state,
            attackingPlayerId,
            { count: 1, name: 'Gold', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Gold' },
            events,
            cb
          );
        }
        return true;
      }

      case 'senu_exile_activate': {
        // Senu, Keen-Eyed Protector: {T}, Exile Senu: You gain 2 life and scry 2.
        if (sourceInst && sourceInst.zone === 'battlefield') {
          moveCardToZone(state, sourceInst.instanceId, 'exile', { events });
        }
        applyLifeDelta(state, controllerId, 2, events, cb);
        executeDynamicInternal(state, 'v4:scry:2', stackItem, events, cb, depth + 1);
        return true;
      }

      case 'jitte_add_charge': {
        if (sourceInst && sourceInst.zone === 'battlefield') {
          applyCountersToPermanent(state, sourceInst, 'charge', 2, controllerId);
        }
        return true;
      }

      case 'jitte_activate': {
        // Umezawa's Jitte: Strictly requires removing 1 charge counter!
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const charges = sourceInst.counters['charge'] ?? 0;
        if (charges < 1) {
          events.push("Umezawa's Jitte has 0 charge counters.");
          return true;
        }
        sourceInst.counters['charge'] = charges - 1;
        if (sourceInst.counters['charge'] <= 0) delete sourceInst.counters['charge'];
        const mode = stackItem.chosenModes?.[0] ?? (parts[2] ? parseInt(parts[2], 10) : 0);
        if (mode === 1) {
          const tgt = findTargetPermanentForFilter(
            state,
            stackItem.targets,
            controllerId,
            sourceInst.instanceId,
            'target_creature',
            true
          );
          if (tgt) {
            tgt.tempPowerMod -= 1;
            tgt.tempToughnessMod -= 1;
          }
        } else if (mode === 2) {
          applyLifeDelta(state, controllerId, 2, events, cb);
        } else if (sourceInst.attachedTo && state.cards[sourceInst.attachedTo]) {
          const host = state.cards[sourceInst.attachedTo];
          host.tempPowerMod += 2;
          host.tempToughnessMod += 2;
        } else {
          applyLifeDelta(state, controllerId, 2, events, cb);
        }
        return true;
      }

      case 'high_tide': {
        // High Tide: stack multiple resolutions on the same turn (`${turn}:${count}`) so each copy adds +{U} per Island!
        const anchor = getStablePlayerTagAnchor(state, controllerId) ?? sourceInst ?? getPlayerTagAnchor(state, controllerId);
        if (anchor) {
          const turnStr = String(state.turnNumber);
          const prevRaw = getInternalTagValue(anchor, 'high_tide_turn');
          let prevCount = 0;
          if (prevRaw === turnStr) {
            prevCount = 1;
          } else if (prevRaw && prevRaw.startsWith(`${turnStr}:`)) {
            prevCount = parseInt(prevRaw.slice(turnStr.length + 1), 10) || 0;
          }
          setInternalTag(anchor, 'high_tide_turn', `${turnStr}:${prevCount + 1}`);
        }
        events.push('High Tide active until end of turn: Islands add an additional {U} when tapped for mana.');
        return true;
      }

      case 'heliods_intervention': {
        // Mode 0: Destroy up to X target artifacts and/or enchantments; Mode 1: Target player gains 2X life.
        const x = Math.max(0, stackItem.xValue ?? 0);
        const mode = stackItem.chosenModes?.[0] ?? 0;
        if (mode === 1) {
          const tgtP = findTargetPlayer(state, stackItem.targets, controllerId, false) ?? controller;
          if (x > 0) applyLifeDelta(state, tgtP.id, x * 2, events, cb);
          return true;
        }
        if (x === 0) return true;
        const xDestLayerMap = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const chosenTargets: CardInstance[] = [];
        for (const ref of stackItem.targets) {
          if (chosenTargets.length >= x) break;
          if (ref.type !== 'card') continue;
          const c = state.cards[ref.instanceId];
          if (
            c &&
            c.zone === 'battlefield' &&
            !isPhasedOut(c) &&
            (isArtifact(c.card) || isEnchantment(c.card)) &&
            canTargetPermanent(state, c.instanceId, controllerId, xDestLayerMap)
          ) {
            chosenTargets.push(c);
          }
        }
        if (chosenTargets.length === 0) {
          const oppCands = state.zones.battlefield
            .map((id) => state.cards[id])
            .filter(
              (c): c is CardInstance =>
                Boolean(
                  c &&
                    !isPhasedOut(c) &&
                    c.controllerId !== controllerId &&
                    (isArtifact(c.card) || isEnchantment(c.card)) &&
                    canTargetPermanent(state, c.instanceId, controllerId, xDestLayerMap)
                )
            );
          chosenTargets.push(...oppCands.slice(0, x));
        }
        // If no mode was explicitly chosen and there are 0 artifacts/enchantments to destroy, fall back to Mode 1 (gain 2X life)!
        if (chosenTargets.length === 0 && !stackItem.chosenModes?.length) {
          const tgtP = findTargetPlayer(state, stackItem.targets, controllerId, false) ?? controller;
          applyLifeDelta(state, tgtP.id, x * 2, events, cb);
          return true;
        }
        const nonIndest = chosenTargets.filter(
          (c) => !hasKeyword(getEffectiveKeywords(state, c.instanceId, xDestLayerMap), 'indestructible')
        );
        destroyPermanentsSimultaneously(state, nonIndest, events, cb);
        return true;
      }

      case 'waste_not_discard': {
        // Inspect discarded card: creature -> 2/2 Zombie; land -> {B}{B}; noncreature nonland -> draw 1!
        let discCard: CardInstance | undefined;
        for (const ref of stackItem.targets) {
          if (ref.type === 'card') {
            discCard = state.cards[ref.instanceId];
            if (discCard) break;
          }
        }
        if (!discCard) {
          const oppRef = stackItem.targets.find((t) => t.type === 'player');
          const oppId = oppRef && oppRef.type === 'player' ? oppRef.playerId : undefined;
          const gy = oppId ? state.zones.graveyards[oppId] : undefined;
          if (gy && gy.length > 0) discCard = state.cards[gy[gy.length - 1]];
        }
        if (!discCard) return true;
        const wasCrea = isCreature(discCard.card);
        const wasLand = isLand(discCard.card);
        if (wasCrea) {
          spawnDynamicTokens(
            state,
            controllerId,
            { count: 1, name: 'Zombie', power: 2, toughness: 2, colors: ['B'], typeLine: 'Token Creature — Zombie' },
            events,
            cb
          );
        }
        if (wasLand) {
          controller.manaPool.B += 2;
          const msg = `Waste Not adds {B}{B} (${discCard.card.name} discarded).`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'Waste Not' });
        }
        if (!wasCrea && !wasLand) {
          cb.drawCards(state, controllerId, 1, events);
        }
        return true;
      }

      case 'council_draw_check': {
        // The Council of Four: guard so it ONLY draws on a player's 2nd draw during their turn (never loops!)
        if (!sourceInst) return true;
        const activeId = state.players[state.activePlayerIndex]?.id;
        const trigPlayerRef = stackItem.targets.find((t) => t.type === 'player');
        const drawerId = trigPlayerRef && trigPlayerRef.type === 'player' ? trigPlayerRef.playerId : activeId;
        if (!drawerId || drawerId !== activeId) return true;
        const guardKey = `council_draw_t${state.turnNumber}_${drawerId}`;
        if (getInternalTagValue(sourceInst, guardKey) === '1') return true;
        setInternalTag(sourceInst, guardKey, '1');
        cb.drawCards(state, controllerId, 1, events);
        return true;
      }

      case 'council_cast_check': {
        if (!sourceInst) return true;
        const activeId = state.players[state.activePlayerIndex]?.id;
        const trigPlayerRef = stackItem.targets.find((t) => t.type === 'player');
        const casterId = trigPlayerRef && trigPlayerRef.type === 'player' ? trigPlayerRef.playerId : activeId;
        if (!casterId || casterId !== activeId) return true;
        const casterObj = state.players.find((p) => p.id === casterId);
        if (!casterObj || (casterObj.cardsCastThisTurn ?? 0) < 2) return true;
        const guardKey = `council_cast_t${state.turnNumber}_${casterId}`;
        if (getInternalTagValue(sourceInst, guardKey) === '1') return true;
        setInternalTag(sourceInst, guardKey, '1');
        spawnDynamicTokens(
          state,
          controllerId,
          { count: 1, name: 'Knight', power: 2, toughness: 2, colors: ['W'], typeLine: 'Token Creature — Knight' },
          events,
          cb
        );
        return true;
      }

      case 'rankle_combat': {
        // Rankle, Master of Pranks: choose any number — 0: each discards 1; 1: each draws 1 & loses 1; 2: each sacrifices creature (prefer non-Rankle!)
        const modes =
          stackItem.chosenModes && stackItem.chosenModes.length > 0 ? stackItem.chosenModes : [0, 1, 2];
        const alive = state.players.filter((p) => !p.eliminated);
        if (modes.includes(0)) {
          for (const p of alive) {
            const hand = state.zones.hands[p.id] ?? [];
            if (hand.length > 0) {
              const discId = hand[hand.length - 1];
              moveCardToZone(state, discId, 'graveyard', { events });
              emitTrigger(cb, state, 'discard', { sourceInstanceId: discId, actorPlayerId: p.id }, events);
            }
          }
        }
        if (modes.includes(1)) {
          for (const p of alive) {
            applyLifeDelta(state, p.id, -1, events, cb);
            cb.drawCards(state, p.id, 1, events);
          }
        }
        if (modes.includes(2)) {
          for (const p of alive) {
            const ownCreas = state.zones.battlefield
              .map((id) => state.cards[id])
              .filter((c): c is CardInstance => Boolean(c && !isPhasedOut(c) && c.controllerId === p.id && isCreature(c.card)));
            // Prefer sacrificing a creature other than Rankle himself if another creature exists!
            const pick =
              ownCreas.find((c) => c.instanceId !== stackItem.sourceInstanceId) ?? ownCreas[0];
            if (pick) {
              moveCardToZone(state, pick.instanceId, 'graveyard', {
                events,
                onDied: (deadId, deadCtrl, prevFace) =>
                  cb.fireTrigger(
                    state,
                    'dies',
                    { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
                    events
                  ),
              });
              emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: pick.instanceId, actorPlayerId: p.id }, events);
            }
          }
        }
        return true;
      }

      case 'raise_the_palisade': {
        // Choose a creature type (majority type you control); bounce ALL creatures NOT of that type!
        const chosenTribe =
          (sourceInst ? getInternalTagValue(sourceInst, 'chosen_type') : null) ??
          chooseMajorityTribe(state, controllerId);
        for (const id of [...state.zones.battlefield]) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || !isCreature(c.card)) continue;
          if (chosenTribe && hasSubtype(c.card, chosenTribe, state, c.controllerId)) continue;
          moveCardToZone(state, id, 'hand', { events });
        }
        return true;
      }

      case 'kindred_dominance': {
        const chosenTribe =
          (sourceInst ? getInternalTagValue(sourceInst, 'chosen_type') : null) ??
          chooseMajorityTribe(state, controllerId);
        const toDestroy: CardInstance[] = [];
        for (const id of [...state.zones.battlefield]) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || !isCreature(c.card)) continue;
          if (chosenTribe && hasSubtype(c.card, chosenTribe, state, c.controllerId)) continue;
          if (!hasKeyword(getEffectiveKeywords(state, id), 'indestructible')) {
            toDestroy.push(c);
          }
        }
        destroyPermanentsSimultaneously(state, toDestroy, events, cb);
        return true;
      }

      case 'choose_majority_tribe': {
        if (sourceInst && !getInternalTagValue(sourceInst, 'chosen_type')) {
          const tribe = chooseMajorityTribe(state, controllerId);
          if (tribe) setInternalTag(sourceInst, 'chosen_type', tribe);
        }
        return true;
      }

      case 'copy_if_chosen_type': {
        // Reflections of Littjara: copy cast spell ONLY if it has the chosen creature type!
        if (!sourceInst) return true;
        const chosen = getInternalTagValue(sourceInst, 'chosen_type') ?? chooseMajorityTribe(state, controllerId);
        if (!chosen) return true;
        let castSpell: StackItem | undefined;
        for (let i = state.stack.length - 1; i >= 0; i--) {
          const s = state.stack[i];
          if (s.kind === 'spell' && s.id !== stackItem.id && s.controllerId === controllerId) {
            castSpell = s;
            break;
          }
        }
        if (!castSpell?.card || !hasSubtype(castSpell.card, chosen, state, controllerId)) return true;
        executeSpellCopy(state, controllerId, stackItem, 'top_spell', 1, events);
        return true;
      }

      case 'draw_if_chosen_type': {
        // Kindred Discovery: draw 1 ONLY when a creature you control of the chosen type enters or attacks (never self)!
        if (!sourceInst) return true;
        const chosen = getInternalTagValue(sourceInst, 'chosen_type') ?? chooseMajorityTribe(state, controllerId);
        if (!chosen) return true;
        const cardRef = stackItem.targets.find((t) => t.type === 'card');
        if (cardRef && cardRef.type === 'card') {
          const subj = state.cards[cardRef.instanceId];
          if (
            !subj ||
            subj.instanceId === sourceInst.instanceId ||
            subj.controllerId !== controllerId ||
            !isCreature(subj.card) ||
            !hasSubtype(subj.card, chosen, state, controllerId)
          ) {
            return true;
          }
        }
        cb.drawCards(state, controllerId, 1, events);
        return true;
      }

      case 'gonti_cast_treasure': {
        // Gonti, Night Minister: Whenever a player casts a spell they don't own, THAT player creates a Treasure!
        let castSpell: StackItem | undefined;
        for (let i = state.stack.length - 1; i >= 0; i--) {
          const s = state.stack[i];
          if (s.kind === 'spell' && s.id !== stackItem.id) {
            castSpell = s;
            break;
          }
        }
        if (!castSpell) return true;
        const phys = state.cards[castSpell.sourceInstanceId];
        if (!phys || phys.ownerId === castSpell.controllerId) return true;
        spawnDynamicTokens(
          state,
          castSpell.controllerId,
          { count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' },
          events,
          cb
        );
        return true;
      }

      case 'gonti_exile_steal': {
        // Gonti, Night Minister: Exile top card of damaged opponent's library face down; attacker's controller may play it forever w/ any mana!
        const playerRef = stackItem.targets.find((t) => t.type === 'player');
        const damagedOpp =
          playerRef && playerRef.type === 'player'
            ? state.players.find((p) => p.id === playerRef.playerId && !p.eliminated)
            : state.players.find((p) => p.id !== controllerId && !p.eliminated);
        if (!damagedOpp || damagedOpp.id === controllerId) return true;
        const cardRef = stackItem.targets.find((t) => t.type === 'card');
        const attackerCtrlId =
          (cardRef && cardRef.type === 'card' ? state.cards[cardRef.instanceId]?.controllerId : undefined) ??
          state.players[state.activePlayerIndex]?.id ??
          controllerId;
        const topId = state.zones.libraries[damagedOpp.id]?.[0];
        if (!topId) return true;
        const inst = state.cards[topId];
        moveCardToZone(state, topId, 'exile', { events });
        if (inst && inst.zone === 'exile') {
          inst.faceDown = true;
          setInternalTag(inst, 'impulse_playable', `${attackerCtrlId}@forever`);
          setInternalTag(inst, 'any_mana_exile', attackerCtrlId);
        }
        return true;
      }

      case 'talion_choose_number': {
        if (sourceInst && !getInternalTagValue(sourceInst, 'chosen_number')) {
          setInternalTag(sourceInst, 'chosen_number', '2');
        }
        return true;
      }

      case 'talion_cast_check': {
        // Talion, the Kindly Lord: Check spell MV, power, or toughness === chosen_number; drain THAT opponent 2 & draw 1!
        if (!sourceInst) return true;
        const chosenNum = parseInt(getInternalTagValue(sourceInst, 'chosen_number') ?? '2', 10) || 2;
        let castSpell: StackItem | undefined;
        for (let i = state.stack.length - 1; i >= 0; i--) {
          const s = state.stack[i];
          if (s.kind === 'spell' && s.id !== stackItem.id && s.controllerId !== controllerId) {
            castSpell = s;
            break;
          }
        }
        if (!castSpell?.card) return true;
        const c = castSpell.card;
        const matchesMv = c.cmc === chosenNum;
        const matchesPow = c.power !== undefined && parseStatNumber(c.power) === chosenNum;
        const matchesTgh = c.toughness !== undefined && parseStatNumber(c.toughness) === chosenNum;
        if (!matchesMv && !matchesPow && !matchesTgh) return true;
        applyLifeDelta(state, castSpell.controllerId, -2, events, cb);
        cb.drawCards(state, controllerId, 1, events);
        return true;
      }

      case 'sakashima_clone': {
        // Sakashima the Impostor: copies target other creature's stats/keywords non-destructively via zone-resettable tags!
        // NEVER overwrites `sourceInst.card` so CR 400.7 reverts Sakashima cleanly to printed 3/1 when leaving battlefield.
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const other = findTargetPermanentForFilter(
          state,
          stackItem.targets,
          controllerId,
          sourceInst.instanceId,
          'other_creature',
          false
        );
        if (!other || other.instanceId === sourceInst.instanceId) return true;
        const isSakashimaImpostor = sourceInst.card.name.trim().toLowerCase() === 'sakashima the impostor';
        sourceInst.counters['__sakashima_clone_active'] = 1;
        if (other.faceDown) {
          setInternalTag(sourceInst, 'clone_card_types', 'Creature');
          setInternalTag(sourceInst, 'clone_subtypes', '');
          setInternalTag(sourceInst, 'clone_is_legendary', isSakashimaImpostor ? '1' : '0');
          setInternalTag(sourceInst, 'sakashima_copy_type', isSakashimaImpostor ? 'Legendary Creature' : 'Creature');
          setInternalTag(sourceInst, 'sakashima_copy_legendary', isSakashimaImpostor ? '1' : '0');
          setInternalTag(sourceInst, 'sakashima_copy_colors', '');
          setInternalTag(sourceInst, 'sakashima_copy_pow', '2');
          setInternalTag(sourceInst, 'sakashima_copy_tgh', '2');
          removeInternalTag(sourceInst, 'sakashima_copy_kws');
          setInternalTag(sourceInst, 'sakashima_copy_name', isSakashimaImpostor ? sourceInst.card.name : '');
          events.push(`${sourceInst.card.name} enters as a copy of a face-down creature (2/2).`);
          return true;
        }
        const otherIsClone = (other.counters?.['__sakashima_clone_active'] ?? 0) > 0;
        const face = getEffectiveFaceData(other);
        const copiedNameRaw = (otherIsClone ? getInternalTagValue(other, 'sakashima_copy_name') : null) ?? face.name;
        const copiedTypeRaw =
          (otherIsClone ? getInternalTagValue(other, 'sakashima_copy_type') : null) ??
          face.typeLine;
        const otherClonePow = otherIsClone ? getInternalTagValue(other, 'sakashima_copy_pow') : null;
        const otherCloneTgh = otherIsClone ? getInternalTagValue(other, 'sakashima_copy_tgh') : null;
        const copiedPow = otherClonePow !== null ? parseInt(otherClonePow, 10) || 0 : parseStatNumber(face.power);
        const copiedTgh = otherCloneTgh !== null ? parseInt(otherCloneTgh, 10) || 0 : parseStatNumber(face.toughness);
        const otherCloneKws = otherIsClone ? getInternalTagValue(other, 'sakashima_copy_kws') : null;
        const copiedKws =
          otherCloneKws !== null
            ? otherCloneKws.split('|').filter(Boolean)
            : Array.from(new Set([...other.card.keywords]));
        const effectiveCopyName = isSakashimaImpostor ? sourceInst.card.name : copiedNameRaw;
        const effectiveCopyType = isSakashimaImpostor && !copiedTypeRaw.toLowerCase().includes('legendary')
          ? `Legendary ${copiedTypeRaw}`
          : copiedTypeRaw;
        const typeParts = effectiveCopyType.split(/\s*[—-]\s*/);
        const KNOWN_CT = new Set(['Artifact', 'Battle', 'Creature', 'Enchantment', 'Instant', 'Kindred', 'Land', 'Planeswalker', 'Sorcery', 'Tribal']);
        const copiedTypes = (typeParts[0] ?? '').split(/\s+/).filter((w) => KNOWN_CT.has(w));
        const copiedSubs = (typeParts[1] ?? '').split(/\s+/).filter(Boolean);
        const isLegFinal = isSakashimaImpostor || effectiveCopyType.toLowerCase().includes('legendary');
        setInternalTag(sourceInst, 'clone_card_types', (copiedTypes.length > 0 ? copiedTypes : ['Creature']).join(','));
        setInternalTag(sourceInst, 'clone_subtypes', copiedSubs.join(','));
        setInternalTag(sourceInst, 'clone_is_legendary', isLegFinal ? '1' : '0');
        setInternalTag(sourceInst, 'sakashima_copy_colors', (face.colors ?? other.card.colors).filter((c) => c !== 'C').join(','));
        setInternalTag(sourceInst, 'sakashima_copy_pow', String(copiedPow));
        setInternalTag(sourceInst, 'sakashima_copy_tgh', String(copiedTgh));
        setInternalTag(sourceInst, 'sakashima_copy_type', effectiveCopyType);
        setInternalTag(sourceInst, 'sakashima_copy_legendary', isLegFinal ? '1' : '0');
        if (copiedKws.length > 0) {
          setInternalTag(sourceInst, 'sakashima_copy_kws', copiedKws.join('|'));
        } else {
          removeInternalTag(sourceInst, 'sakashima_copy_kws');
        }
        setInternalTag(sourceInst, 'sakashima_copy_name', effectiveCopyName);
        const rootSourceId =
          (otherIsClone ? getInternalTagValue(other, 'sakashima_copy_source_id') : null) ?? other.instanceId;
        setInternalTag(sourceInst, 'sakashima_copy_source_id', rootSourceId);
        events.push(`${sourceInst.card.name} enters as a copy of ${copiedNameRaw}.`);
        return true;
      }

      case 'genesis_wave': {
        // Genesis Wave: Reveal top X cards; put permanent cards with MV <= X onto battlefield, rest into GRAVEYARD!
        const x = Math.max(0, stackItem.xValue ?? 0);
        if (x === 0) return true;
        const lib = state.zones.libraries[controllerId] ?? [];
        const topSlice = lib.slice(0, Math.min(x, lib.length));
        for (const id of topSlice) {
          const c = state.cards[id];
          if (c && isPermanentCard(c.card) && (c.card.cmc ?? 0) <= x) {
            moveCardToZone(state, id, 'battlefield', {
              toOwnerId: controllerId,
              events,
              onEnteredBattlefield: (enteredId) => {
                cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
                if (state.cards[enteredId] && isLand(state.cards[enteredId].card)) {
                  cb.fireTrigger(state, 'landfall', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
                }
              },
            });
          } else {
            moveCardToZone(state, id, 'graveyard', { events });
          }
        }
        return true;
      }

      case 'peer_into_the_abyss': {
        // Target player draws half their library (rounded up) and loses half their life (rounded up)!
        const tgt = findTargetPlayer(state, stackItem.targets, controllerId, false) ?? controller;
        const drawN = Math.ceil((state.zones.libraries[tgt.id]?.length ?? 0) / 2);
        const loseN = Math.ceil(Math.max(0, tgt.life) / 2);
        if (drawN > 0) cb.drawCards(state, tgt.id, drawN, events);
        if (loseN > 0) applyLifeDelta(state, tgt.id, -loseN, events, cb);
        return true;
      }

      case 'dark_deal': {
        // Each player discards their hand, then draws THAT MANY cards minus one (per player, never 7)!
        for (const p of state.players) {
          if (p.eliminated) continue;
          const hand = [...(state.zones.hands[p.id] ?? [])];
          const count = hand.length;
          for (const id of hand) {
            moveCardToZone(state, id, 'graveyard', { events });
            emitTrigger(cb, state, 'discard', { sourceInstanceId: id, actorPlayerId: p.id }, events);
          }
          if (count > 1) {
            cb.drawCards(state, p.id, count - 1, events);
          }
        }
        return true;
      }

      case 'puzzle_box': {
        // Teferi's Puzzle Box: Active player puts hand on BOTTOM of library, then draws that many cards!
        const active = state.players[state.activePlayerIndex];
        if (!active || active.eliminated) return true;
        const hand = [...(state.zones.hands[active.id] ?? [])];
        const count = hand.length;
        for (const id of hand) {
          moveCardToZone(state, id, 'library', { position: 'bottom', events });
        }
        if (count > 0) {
          cb.drawCards(state, active.id, count, events);
        }
        return true;
      }

      case 'torment_of_hailfire': {
        // Repeat X times: each opponent loses 3 life unless they sacrifice a nonland permanent or discard a card.
        const x = Math.max(0, stackItem.xValue ?? 0);
        if (x === 0) return true;
        for (const opp of state.players) {
          if (opp.id === controllerId || opp.eliminated) continue;
          for (let i = 0; i < x; i++) {
            if (opp.life > 3) {
              applyLifeDelta(state, opp.id, -3, events, cb);
            } else {
              const oppHand = state.zones.hands[opp.id] ?? [];
              const oppNonland = state.zones.battlefield
                .map((id) => state.cards[id])
                .find((c) => c && !isPhasedOut(c) && c.controllerId === opp.id && !isLand(c.card));
              if (oppHand.length > 0) {
                const discId = oppHand[oppHand.length - 1];
                moveCardToZone(state, discId, 'graveyard', { events });
                emitTrigger(cb, state, 'discard', { sourceInstanceId: discId, actorPlayerId: opp.id }, events);
              } else if (oppNonland) {
                moveCardToZone(state, oppNonland.instanceId, 'graveyard', {
                  events,
                  onDied: (deadId, deadCtrl, prevFace) =>
                    cb.fireTrigger(
                      state,
                      'dies',
                      { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
                      events
                    ),
                });
                emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: oppNonland.instanceId, actorPlayerId: opp.id }, events);
              } else {
                applyLifeDelta(state, opp.id, -3, events, cb);
              }
            }
          }
        }
        return true;
      }

      case 'kediss_damage': {
        // Kediss, Emberclaw Familiar: Deals combat damage dealt by your commander to each OTHER opponent!
        const dmgRef = stackItem.targets.find((t) => t.type === 'player');
        const damagedOppId = dmgRef && dmgRef.type === 'player' ? dmgRef.playerId : undefined;
        const cmdRef = stackItem.targets.find((t) => t.type === 'card');
        const cmdInst =
          (cmdRef && cmdRef.type === 'card' ? state.cards[cmdRef.instanceId] : undefined) ??
          state.zones.battlefield
            .map((id) => state.cards[id])
            .find((c) => c && !isPhasedOut(c) && c.controllerId === controllerId && c.isCommander && c.instanceId !== stackItem.sourceInstanceId);
        const dmgAmt =
          stackItem.xValue !== undefined && stackItem.xValue > 0
            ? stackItem.xValue
            : cmdInst
              ? Math.max(0, getEffectivePowerToughness(state, cmdInst.instanceId)?.power ?? 0)
              : 0;
        if (dmgAmt <= 0) return true;
        const dmgSourceId = cmdInst?.instanceId ?? stackItem.sourceInstanceId;
        for (const opp of state.players) {
          if (opp.id === controllerId || opp.eliminated || opp.id === damagedOppId) continue;
          dealDamageToPlayer(state, dmgSourceId, controllerId, opp, dmgAmt, events, cb);
        }
        return true;
      }

      case 'disciple_of_bolas': {
        // Disciple of Bolas: Capture sacrificed creature's power BEFORE sacrificing it, then gain P life & draw P cards!
        const dobLayerMap = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const otherCreas = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter(
            (c): c is CardInstance =>
              Boolean(
                c &&
                  !isPhasedOut(c) &&
                  c.controllerId === controllerId &&
                  isCreature(c.card) &&
                  c.instanceId !== stackItem.sourceInstanceId
              )
          );
        const powerById = new Map<string, number>();
        for (const c of otherCreas) {
          powerById.set(c.instanceId, getEffectivePowerToughness(state, c.instanceId, dobLayerMap)?.power ?? 0);
        }
        otherCreas.sort((a, b) => (powerById.get(b.instanceId) ?? 0) - (powerById.get(a.instanceId) ?? 0));
        const victim = otherCreas[0];
        if (!victim) return true;
        const pow = Math.max(0, powerById.get(victim.instanceId) ?? 0);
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
        emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: victim.instanceId, actorPlayerId: controllerId }, events);
        if (pow > 0) {
          applyLifeDelta(state, controllerId, pow, events, cb);
          cb.drawCards(state, controllerId, pow, events);
        }
        return true;
      }

      case 'destroy_and_give_tokens': {
        // `v4:destroy_and_give_tokens:<filter>:<tokenName>:<count>[:tapped]`
        // Destroy target permanent and give the compensation tokens to THAT PERMANENT'S CONTROLLER (Get Lost, Cityscape Leveler)!
        const filter = parts[2] ?? 'target_nonland';
        const tokKey = (parts[3] ?? 'Map').toLowerCase();
        const cnt = Math.max(1, parseInt(parts[4] ?? '1', 10) || 1);
        const tapped = parts.includes('tapped');
        const tgt = findTargetPermanentForFilter(
          state,
          stackItem.targets,
          controllerId,
          stackItem.sourceInstanceId,
          filter,
          true
        );
        if (!tgt) return true;
        const victimCtrl = tgt.controllerId;
        if (!hasKeyword(getEffectiveKeywords(state, tgt.instanceId), 'indestructible')) {
          moveCardToZone(state, tgt.instanceId, 'graveyard', {
            events,
            onDied: (deadId, deadCtrl, prevFace) =>
              cb.fireTrigger(
                state,
                'dies',
                { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
                events
              ),
          });
        }
        const std = STANDARD_ARTIFACT_TOKENS[tokKey];
        if (std) {
          spawnDynamicTokens(
            state,
            victimCtrl,
            {
              count: cnt,
              name: std.name,
              power: std.power,
              toughness: std.toughness,
              colors: std.colors,
              typeLine: std.typeLine,
              tapped,
            },
            events,
            cb
          );
        }
        return true;
      }

      case 'tymma_draw': {
        // Tymna the Weaver: pay X life & draw X cards where X = opponents dealt combat damage this turn (0 if none!)
        // Match exact `entry.actorPlayerId` set by `combat.ts` (never substring-match short player names in creature names!).
        const damagedOpps = new Set<string>();
        const oppIds = new Set(
          state.players.filter((p) => p.id !== controllerId && !p.eliminated).map((p) => p.id)
        );
        for (const entry of state.log) {
          if (entry.turn !== state.turnNumber || entry.category !== 'damage') continue;
          if (!/combat damage/i.test(entry.message)) continue;
          if (entry.actorPlayerId) {
            if (oppIds.has(entry.actorPlayerId)) {
              damagedOpps.add(entry.actorPlayerId);
            }
            continue;
          }
          // Fallback only if a synthetic log entry omitted `actorPlayerId`: match exact `to <playerName>` clause!
          for (const opp of state.players) {
            if (!oppIds.has(opp.id)) continue;
            const escaped = opp.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            if (new RegExp(`\\bto\\s+${escaped}(?:\\b|\\s|\\(|\\.)`, 'i').test(entry.message)) {
              damagedOpps.add(opp.id);
            }
          }
        }
        const x = damagedOpps.size;
        if (x > 0 && controller.life > x) {
          applyLifeDelta(state, controllerId, -x, events, cb);
          cb.drawCards(state, controllerId, x, events);
        }
        return true;
      }

      case 'sivriss_activate': {
        // Sivriss, Nightmare Speaker: {T}, Sacrifice another creature or artifact: For each opp, YOU mill 1 & return unless opp pays 3 life!
        const sac = state.zones.battlefield
          .map((id) => state.cards[id])
          .find(
            (c): c is CardInstance =>
              Boolean(
                c &&
                  !isPhasedOut(c) &&
                  c.controllerId === controllerId &&
                  c.instanceId !== stackItem.sourceInstanceId &&
                  (isCreature(c.card) || isArtifact(c.card))
              )
          );
        if (!sac) return true;
        moveCardToZone(state, sac.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl, prevFace) =>
            cb.fireTrigger(
              state,
              'dies',
              { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
              events
            ),
        });
        emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: sac.instanceId, actorPlayerId: controllerId }, events);
        for (const opp of state.players) {
          if (opp.id === controllerId || opp.eliminated) continue;
          const topId = state.zones.libraries[controllerId]?.[0];
          if (!topId) break;
          moveCardToZone(state, topId, 'graveyard', { events });
          // Opponent doesn't pay 3 life by default -> card returns to controller's hand
          moveCardToZone(state, topId, 'hand', { events });
        }
        return true;
      }

      case 'koma_sac_serpent': {
        // Koma, Cosmos Serpent: Sacrifice another Serpent: tap target permanent or grant Koma indestructible EOT!
        const serpent = state.zones.battlefield
          .map((id) => state.cards[id])
          .find(
            (c): c is CardInstance =>
              Boolean(
                c &&
                  !isPhasedOut(c) &&
                  c.controllerId === controllerId &&
                  c.instanceId !== stackItem.sourceInstanceId &&
                  hasSubtype(c.card, 'serpent', state, controllerId)
              )
          );
        if (!serpent) return true;
        moveCardToZone(state, serpent.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl, prevFace) =>
            cb.fireTrigger(
              state,
              'dies',
              { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
              events
            ),
        });
        emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: serpent.instanceId, actorPlayerId: controllerId }, events);
        if (sourceInst && sourceInst.zone === 'battlefield') {
          sourceInst.tempGrantedKeywords = Array.from(new Set([...(sourceInst.tempGrantedKeywords ?? []), 'Indestructible']));
          sourceInst.counters['__temp_kw_turn'] = state.turnNumber;
          sourceInst.counters['__temp_kw_seq'] = state.actionSequence;
        }
        return true;
      }

      // ======================================================================
      // Wave 2 & Wave 3: fdtomlin Commanders & Staples (100% genuine Oracle!)
      // ======================================================================
      case 'hylda_tap_pay_modal': {
        // Hylda of the Icy Crown: you may pay {1}. When you do, choose one —
        // 0) 4/4 W/U Elemental token; 1) +1/+1 counter on each creature you control; 2) Scry 2, then draw a card.
        const oneMana = parseManaCost('{1}');
        const plan = computeAutoTapPlan(state, controllerId, oneMana, 0, 0);
        if (!plan) {
          events.push(`${controller.name} cannot pay {1} for Hylda of the Icy Crown.`);
          return true;
        }
        if (!state.pendingChoice && !controller.isBot) {
          state.pendingChoice = {
            id: `choice_hylda_${state.actionSequence}_${state.log.length}`,
            kind: 'modal',
            playerId: controllerId,
            prompt: 'Hylda of the Icy Crown: Pay {1} and choose one (or decline).',
            sourceInstanceId: stackItem.sourceInstanceId,
            cardName: 'Hylda of the Icy Crown',
            minSelections: 1,
            maxSelections: 1,
            options: [
              { id: 'mode_0', label: 'Pay {1}: Create a 4/4 white and blue Elemental creature token.' },
              { id: 'mode_1', label: 'Pay {1}: Put a +1/+1 counter on each creature you control.' },
              { id: 'mode_2', label: 'Pay {1}: Scry 2, then draw a card.' },
              { id: 'mode_decline', label: 'Decline (do not pay {1})' },
            ],
          };
          return true;
        }
        // Bot / automatic resolution: tap required mana source(s) & pay {1}, then pick smartest mode
        if (!tryPayManaWithAutoTap(state, controller, oneMana, 0, 0, events, cb)) return true;
        const ownCreaCount = state.zones.battlefield.filter((id) => {
          const c = state.cards[id];
          return Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && isActiveCreature(c, state.turnNumber));
        }).length;
        const handLen = state.zones.hands[controllerId]?.length ?? 0;
        if (ownCreaCount >= 3) {
          for (const id of state.zones.battlefield) {
            const c = state.cards[id];
            if (c && !isPhasedOut(c) && c.controllerId === controllerId && isActiveCreature(c, state.turnNumber)) {
              applyCountersToPermanent(state, c, '+1/+1', 1, controllerId);
            }
          }
          events.push(`${controller.name} pays {1} for Hylda (+1/+1 counter on each creature they control).`);
        } else if (handLen <= 1 && (state.zones.libraries[controllerId]?.length ?? 0) >= 3) {
          cb.drawCards(state, controllerId, 1, events);
          events.push(`${controller.name} pays {1} for Hylda (Scry 2, draw a card).`);
        } else {
          spawnDynamicTokens(
            state,
            controllerId,
            { count: 1, name: 'Elemental', power: 4, toughness: 4, colors: ['W', 'U'], typeLine: 'Token Creature — Elemental' },
            events,
            cb
          );
          events.push(`${controller.name} pays {1} for Hylda (4/4 Elemental token).`);
        }
        return true;
      }

      // ======================================================================
      // bkholler Decks (Radagast, Volo, Chatterfang) Dedicated Handlers
      // ======================================================================
      case 'tribute_to_world_tree': {
        // Tribute to the World Tree: Whenever a creature you control enters, draw a card if its power is 3 or greater; otherwise put two +1/+1 counters on IT!
        const tgtRef = stackItem.targets.find((t) => t.type === 'card');
        const entered = tgtRef && tgtRef.type === 'card' ? state.cards[tgtRef.instanceId] : undefined;
        if (!entered || entered.zone !== 'battlefield') return true;
        const pt = getEffectivePowerToughness(state, entered.instanceId);
        const pow = pt?.power ?? parseStatNumber(entered.card.power);
        if (pow >= 3) {
          cb.drawCards(state, controllerId, 1, events);
          events.push(`Tribute to the World Tree: ${entered.card.name} (power ${pow}) — ${controller.name} draws a card.`);
        } else {
          applyCountersToPermanent(state, entered, '+1/+1', 2, controllerId, cb, events);
          events.push(`Tribute to the World Tree: ${entered.card.name} (power ${pow}) gets two +1/+1 counters.`);
        }
        return true;
      }

      case 'surrak_and_goreclaw_etb': {
        // Surrak and Goreclaw: Whenever another nontoken creature you control enters, put a +1/+1 counter on IT and it gains haste until EOT.
        const tgtRef = stackItem.targets.find((t) => t.type === 'card');
        const entered = tgtRef && tgtRef.type === 'card' ? state.cards[tgtRef.instanceId] : undefined;
        if (!entered || entered.zone !== 'battlefield' || entered.isToken || entered.instanceId === stackItem.sourceInstanceId) {
          return true;
        }
        applyCountersToPermanent(state, entered, '+1/+1', 1, controllerId, cb, events);
        entered.tempGrantedKeywords = Array.from(new Set([...(entered.tempGrantedKeywords ?? []), 'Haste']));
        events.push(`Surrak and Goreclaw puts a +1/+1 counter on ${entered.card.name} and gives it haste until end of turn.`);
        return true;
      }

      case 'glademuse_draw': {
        // Glademuse: Whenever a player casts a spell, if it's not their turn, THAT player draws a card.
        const pRef = stackItem.targets.find((t) => t.type === 'player');
        const targetPid = pRef && pRef.type === 'player' ? pRef.playerId : controllerId;
        cb.drawCards(state, targetPid, 1, events);
        return true;
      }

      case 'put_from_hand': {
        // Elvish Piper (`v4:put_from_hand:creature`) or Ghalta, Stampede Tyrant (`v4:put_from_hand:all_creatures`)
        const mode = parts[2] ?? 'creature';
        const hand = [...(state.zones.hands[controllerId] ?? [])];
        const creatures = hand
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && isCreature(c.card)))
          .sort((a, b) => b.card.cmc - a.card.cmc);
        if (creatures.length === 0) return true;
        const toPut = mode === 'all_creatures' ? creatures : [creatures[0]];
        for (const c of toPut) {
          moveCardToZone(state, c.instanceId, 'battlefield', {
            toOwnerId: controllerId,
            events,
            onEnteredBattlefield: (enteredId) => {
              cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
            },
          });
        }
        events.push(`${stackItem.cardName} puts ${toPut.map((c) => c.card.name).join(', ')} from hand onto the battlefield.`);
        return true;
      }

      case 'ghalta_stampede_etb': {
        const hand = [...(state.zones.hands[controllerId] ?? [])];
        const creatures = hand
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && isCreature(c.card)))
          .sort((a, b) => b.card.cmc - a.card.cmc);
        for (const c of creatures) {
          moveCardToZone(state, c.instanceId, 'battlefield', {
            toOwnerId: controllerId,
            events,
            onEnteredBattlefield: (enteredId) => {
              cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
            },
          });
        }
        if (creatures.length > 0) {
          events.push(`Ghalta, Stampede Tyrant puts ${creatures.length} creature(s) from hand onto the battlefield.`);
        }
        return true;
      }

      case 'mana_vault_upkeep_untap': {
        // Mana Vault: "At the beginning of your upkeep, you may pay {4}. If you do, untap this artifact."
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        if (!sourceInst.tapped) {
          const msg = `${sourceInst.card.name} is already untapped during upkeep.`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: sourceInst.card.name });
          return true;
        }
        const paid = tryPayManaWithAutoTap(state, controller, parseManaCost('{4}'), 0, 0, events, cb);
        if (paid) {
          sourceInst.tapped = false;
          const msg = `${controller.name} pays {4} to untap ${sourceInst.card.name}.`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: sourceInst.card.name });
        } else {
          const msg = `${controller.name} declines or cannot pay {4}; ${sourceInst.card.name} remains tapped.`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: sourceInst.card.name });
        }
        return true;
      }

      case 'evelyn_etb_exile': {
        // Evelyn, the Covetous: exile the top card of each player's library with a collection counter on it.
        for (const p of state.players) {
          if (p.eliminated) continue;
          const lib = state.zones.libraries[p.id] ?? [];
          const topId = lib[0];
          if (!topId) continue;
          const topCard = state.cards[topId];
          if (!topCard) continue;
          moveCardToZone(state, topId, 'exile', { events });
          if (topCard.zone === 'exile') {
            topCard.counters['collection'] = (topCard.counters['collection'] ?? 0) + 1;
            const prev = getInternalTagValue(topCard, 'evelyn_exiled_by');
            const set = new Set((prev ? prev.split(',') : []).filter(Boolean));
            set.add(controllerId);
            setInternalTag(topCard, 'evelyn_exiled_by', Array.from(set).join(','));
          }
        }
        events.push(`Evelyn, the Covetous exiles the top card of each player's library with a collection counter.`);
        return true;
      }

      case 'bre_end_step': {
        // Bre of Clan Stoutarm: if you gained life this turn, exile from top until nonland;
        // cast without paying mana cost if MV <= life gained this turn, else put into hand!
        const gained = Math.max(
          controller.lifeGainedThisTurn ?? 0,
          state.turnStats?.lifeGainedByPlayer?.[controllerId] ?? 0
        );
        if (gained <= 0) return true;
        const lib = state.zones.libraries[controllerId] ?? [];
        let hit: CardInstance | undefined;
        while (lib.length > 0) {
          const topId = lib[0];
          const c = state.cards[topId];
          moveCardToZone(state, topId, 'exile', { events });
          if (c && !isLand(c.card)) {
            hit = c;
            break;
          }
        }
        if (!hit) return true;
        if ((hit.card.cmc ?? 0) <= gained && !hit.card.oracleText.toLowerCase().includes('counter target')) {
          // Cast immediately without paying mana cost onto stack!
          const hitCompiled = compileCard(hit.card);
          moveCardToZone(state, hit.instanceId, 'stack', { skipCommanderReplacement: true, events });
          setInternalTag(hit, 'cast_mana_spent', '0');
          setInternalTag(hit, 'cast_colors_spent', '0');
          const breStackId = `stk_bre_${state.actionSequence}_${state.stack.length + 1}_${hit.instanceId}`;
          state.stack.push({
            id: breStackId,
            kind: 'spell',
            sourceInstanceId: hit.instanceId,
            controllerId,
            cardName: hit.card.name,
            card: hit.card,
            targets: [],
            automationTier: hitCompiled.tier,
            compiledEffects: hitCompiled.effects,
            createdAtTurn: state.turnNumber,
          });
          recordTurnSpellCast(state, controllerId);
          emitTrigger(
            cb,
            state,
            'cast_spell',
            {
              sourceInstanceId: hit.instanceId,
              spellCard: hit,
              spellStackItemId: breStackId,
              actorPlayerId: controllerId,
              castFromZone: 'exile',
              manaSpent: 0,
            },
            events
          );
          events.push(`Bre of Clan Stoutarm casts ${hit.card.name} without paying its mana cost (MV ${hit.card.cmc} <= ${gained} life gained).`);
        } else {
          moveCardToZone(state, hit.instanceId, 'hand', { toOwnerId: controllerId, events });
          events.push(`Bre of Clan Stoutarm puts ${hit.card.name} into ${controller.name}'s hand (MV ${hit.card.cmc} > ${gained} life gained).`);
        }
        return true;
      }

      case 'kodama_east_tree_etb': {
        // Kodama of the East Tree: Whenever another permanent you control enters (not put by Kodama), may put a permanent card with MV <= entering's MV from hand onto BF.
        const tgtRef = stackItem.targets.find((t) => t.type === 'card');
        const entered = tgtRef && tgtRef.type === 'card' ? state.cards[tgtRef.instanceId] : undefined;
        if (!entered || entered.instanceId === stackItem.sourceInstanceId) return true;
        if (getInternalTagValue(entered, 'kodama_placed') === String(state.turnNumber)) return true;
        const maxMv = entered.card.cmc ?? 0;
        const hand = [...(state.zones.hands[controllerId] ?? [])];
        const candidate = hand
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && isPermanentCard(c.card) && (c.card.cmc ?? 0) <= maxMv))
          .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
        if (!candidate) return true;
        setInternalTag(candidate, 'kodama_placed', String(state.turnNumber));
        moveCardToZone(state, candidate.instanceId, 'battlefield', {
          toOwnerId: controllerId,
          events,
          onEnteredBattlefield: (enteredId) => {
            cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
            if (isLand(candidate.card)) {
              cb.fireTrigger(state, 'landfall', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
            }
          },
        });
        events.push(`Kodama of the East Tree puts ${candidate.card.name} (MV ${candidate.card.cmc}) onto the battlefield.`);
        return true;
      }

      case 'dancing_dark_to_dawn_cast': {
        // Dancing from Dark to Dawn: put X +1/+1 counters on target creature you control, where X is that spell's mana value.
        const mv = Math.max(0, stackItem.xValue ?? 0);
        if (mv <= 0) return true;
        const target = findTargetPermanentForFilter(
          state,
          stackItem.targets,
          controllerId,
          stackItem.sourceInstanceId,
          'own_creature',
          false
        );
        if (target) {
          applyCountersToPermanent(state, target, '+1/+1', mv, controllerId, cb, events);
          events.push(`Dancing from Dark to Dawn puts ${mv} +1/+1 counter(s) on ${target.card.name}.`);
        }
        return true;
      }

      case 'ancient_bronze_dragon_dmg': {
        // Roll a deterministic d20 -> put X +1/+1 counters on each of up to two target creatures you control.
        const step = nextInt(state.rngSeed, 20);
        state.rngSeed = step.nextSeed;
        const roll = step.value + 1;
        const ownCreas = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && isActiveCreature(c, state.turnNumber)))
          .sort((a, b) => (getEffectivePowerToughness(state, b.instanceId)?.power ?? 0) - (getEffectivePowerToughness(state, a.instanceId)?.power ?? 0));
        const targets = ownCreas.slice(0, 2);
        for (const t of targets) {
          applyCountersToPermanent(state, t, '+1/+1', roll, controllerId, cb, events);
        }
        events.push(`Ancient Bronze Dragon rolls a ${roll} (d20) and puts ${roll} +1/+1 counters on ${targets.length} creature(s).`);
        return true;
      }

      case 'ancient_silver_dragon_dmg': {
        // Roll a deterministic d20 -> draw that many cards and gain no max hand size emblem for the rest of the game.
        const step = nextInt(state.rngSeed, 20);
        state.rngSeed = step.nextSeed;
        const roll = step.value + 1;
        cb.drawCards(state, controllerId, roll, events);
        const anchor = getPlayerTagAnchor(state, controllerId, stackItem.sourceInstanceId);
        if (anchor) {
          const emblems = getPlayerEmblems(state, controllerId);
          if (!emblems.includes('no_max_hand_size')) {
            emblems.push('no_max_hand_size');
            setInternalTag(anchor, 'player_emblems', emblems.join(','));
          }
        }
        events.push(`Ancient Silver Dragon rolls a ${roll} (d20): ${controller.name} draws ${roll} card(s) and has no maximum hand size.`);
        return true;
      }

      case 'tail_swipe': {
        // Tail Swipe: If cast during your main phase, target own creature gets +1/+1 EOT. Then those creatures fight.
        const activePlayer = state.players[state.activePlayerIndex];
        const isOwnMain =
          activePlayer?.id === controllerId &&
          (state.step === 'precombat_main' || state.step === 'postcombat_main');
        const cardRefs = stackItem.targets
          .filter((t): t is { type: 'card'; instanceId: string } => t.type === 'card')
          .map((t) => state.cards[t.instanceId])
          .filter((c): c is CardInstance => Boolean(c && c.zone === 'battlefield' && !isPhasedOut(c) && isActiveCreature(c, state.turnNumber)));
        const ownCrea =
          cardRefs.find((c) => c.controllerId === controllerId) ??
          state.zones.battlefield
            .map((id) => state.cards[id])
            .filter((c): c is CardInstance => Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && isActiveCreature(c, state.turnNumber)))
            .sort((a, b) => (getEffectivePowerToughness(state, b.instanceId)?.power ?? 0) - (getEffectivePowerToughness(state, a.instanceId)?.power ?? 0))[0];
        if (ownCrea && isOwnMain) {
          ownCrea.tempPowerMod += 1;
          ownCrea.tempToughnessMod += 1;
        }
        executeFightOrBite(state, controllerId, stackItem, false, events, cb, '', ownCrea);
        return true;
      }

      case 'ram_through': {
        executeFightOrBite(state, controllerId, stackItem, true, events, cb);
        return true;
      }

      case 'silverback_elder_cast': {
        // Silverback Elder: Choose one — Destroy target artifact/enchantment; Look at top 5 -> put land onto BF tapped + rest bottom; Gain 4 life.
        const oppArtEnch = state.zones.battlefield
          .map((id) => state.cards[id])
          .find(
            (c) =>
              c &&
              !isPhasedOut(c) &&
              c.controllerId !== controllerId &&
              (isArtifact(c.card) || isEnchantment(c.card)) &&
              canTargetPermanent(state, c.instanceId, controllerId)
          );
        if (oppArtEnch) {
          if (!hasKeyword(getEffectiveKeywords(state, oppArtEnch.instanceId), 'indestructible')) {
            moveCardToZone(state, oppArtEnch.instanceId, 'graveyard', {
              events,
              onDied: (deadId, deadCtrl) =>
                cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
            });
          }
          events.push(`Silverback Elder destroys ${oppArtEnch.card.name}.`);
          return true;
        }
        const lib = state.zones.libraries[controllerId] ?? [];
        const top5 = lib.slice(0, 5);
        const landId = top5.find((id) => state.cards[id] && isLand(state.cards[id].card));
        if (landId && state.cards[landId]) {
          moveCardToZone(state, landId, 'battlefield', {
            toOwnerId: controllerId,
            tapped: true,
            events,
            onEnteredBattlefield: (enteredId) => {
              cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
              cb.fireTrigger(state, 'landfall', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
            },
          });
          const rest = top5.filter((id) => id !== landId);
          const shuf = shuffleArray(rest, state.rngSeed);
          state.rngSeed = shuf.nextSeed;
          for (const rid of shuf.value) {
            moveCardToZone(state, rid, 'library', { toOwnerId: controllerId, position: 'bottom', events });
          }
          events.push(`Silverback Elder puts ${state.cards[landId].card.name} onto the battlefield tapped.`);
          return true;
        }
        applyLifeDelta(state, controllerId, 4, events, cb);
        events.push(`Silverback Elder: ${controller.name} gains 4 life.`);
        return true;
      }

      case 'elder_gargaroth_choice': {
        // Elder Gargaroth: Choose ONE — Create 3/3 Beast; Gain 3 life; Draw a card.
        const handCount = (state.zones.hands[controllerId] ?? []).length;
        if (controller.life <= 15) {
          applyLifeDelta(state, controllerId, 3, events, cb);
          events.push(`Elder Gargaroth: ${controller.name} chooses to gain 3 life.`);
        } else if (handCount <= 4) {
          cb.drawCards(state, controllerId, 1, events);
          events.push(`Elder Gargaroth: ${controller.name} chooses to draw a card.`);
        } else {
          spawnDynamicTokens(
            state,
            controllerId,
            {
              count: 1,
              name: 'Beast',
              power: 3,
              toughness: 3,
              colors: ['G'],
              typeLine: 'Token Creature — Beast',
            },
            events,
            cb
          );
          events.push(`Elder Gargaroth: ${controller.name} chooses to create a 3/3 green Beast token.`);
        }
        return true;
      }

      case 'mana_vault_draw_damage': {
        // Mana Vault: "At the beginning of your draw step, if this artifact is tapped, it deals 1 damage to you."
        if (!sourceInst || sourceInst.zone !== 'battlefield' || !sourceInst.tapped) {
          const msg = `${stackItem.cardName} is untapped at draw step (0 damage dealt).`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
          return true;
        }
        const dealt = dealDamageToPlayer(state, sourceInst.instanceId, controllerId, controller, 1, events, cb);
        const msg = `${sourceInst.card.name} deals ${dealt} damage to ${controller.name} during draw step (life: ${controller.life}).`;
        events.push(msg);
        appendLog(state, 'damage', msg, { actorPlayerId: controllerId, cardName: sourceInst.card.name });
        return true;
      }

      case 'thousand_year_storm': {
        // Thousand-Year Storm: Use trigger-time prior instant/sorcery count (`stackItem.xValue`) + CR 707.10b LKI snapshot if triggering spell left the stack!
        const priorCount =
          typeof stackItem.xValue === 'number'
            ? Math.max(0, stackItem.xValue)
            : Math.max(0, getInstantSorceriesCastThisTurn(state, controllerId) - 1);
        const lkiKey = `tys_lki_${stackItem.id}`;
        const anchor = getPlayerTagAnchor(state, controllerId);
        const rawLki =
          (anchor ? getInternalTagValue(anchor, lkiKey) : null) ??
          (sourceInst ? getInternalTagValue(sourceInst, lkiKey) : null);
        if (anchor) removeInternalTag(anchor, lkiKey);
        if (sourceInst) removeInternalTag(sourceInst, lkiKey);

        let lkiSpellOverride: StackItem | undefined;
        if (rawLki) {
          try {
            const parsed = JSON.parse(decodeURIComponent(rawLki)) as {
              cardId?: string;
              cardName?: string;
              targets?: TargetRef[];
              chosenModes?: number[];
              xValue?: number;
            };
            const cardInst = parsed.cardId ? state.cards[parsed.cardId] : undefined;
            if (cardInst) {
              // CR 707.10b: Reconstruct exact chosen modal effects when copying a countered modal spell (e.g. Abrade Mode 1)!
              let reconstructedEffects = compileCard(cardInst.card).effects;
              if (parsed.chosenModes && parsed.chosenModes.length > 0 && cardInst.card.oracleText) {
                const modeClauses = getSelectedModeClauses(cardInst.card.oracleText, parsed.chosenModes);
                if (modeClauses.length > 0) {
                  reconstructedEffects = compileModalModeClauses(cardInst.card, modeClauses);
                }
              }
              lkiSpellOverride = {
                id: `tys_lki_spell_${stackItem.id}`,
                kind: 'spell',
                sourceInstanceId: cardInst.instanceId,
                controllerId,
                cardName: parsed.cardName ?? cardInst.card.name,
                card: cardInst.card,
                targets: Array.isArray(parsed.targets) ? parsed.targets : [],
                chosenModes: parsed.chosenModes,
                xValue: parsed.xValue,
                automationTier: cardInst.automationTier,
                compiledEffects: reconstructedEffects,
                createdAtTurn: state.turnNumber,
              };
            }
          } catch {
            // ignore malformed tag
          }
        }
        if (priorCount > 0) {
          executeSpellCopy(state, controllerId, stackItem, 'target_inst_sorc', priorCount, events, lkiSpellOverride);
        } else {
          const msg = `${stackItem.cardName} sees 0 prior instant/sorcery spells cast this turn (0 copies).`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        }
        return true;
      }

      case 'kogla_attack_destroy': {
        // Kogla, the Titan Ape: Whenever Kogla attacks, destroy target artifact or enchantment defending player controls.
        const atkEntry = state.combat.attackers.find((a) => a.attackerId === stackItem.sourceInstanceId);
        const explicitDefPlayer = stackItem.targets.find((t) => t.type === 'player');
        const defendingPlayerId =
          atkEntry?.defendingPlayerId ??
          (explicitDefPlayer && explicitDefPlayer.type === 'player' ? explicitDefPlayer.playerId : null);
        const explicitCardRef = stackItem.targets.find((t) => t.type === 'card');
        let target: CardInstance | undefined;
        if (explicitCardRef && explicitCardRef.type === 'card') {
          const cand = state.cards[explicitCardRef.instanceId];
          if (
            cand &&
            cand.zone === 'battlefield' &&
            !isPhasedOut(cand) &&
            cand.controllerId !== controllerId &&
            (!defendingPlayerId || cand.controllerId === defendingPlayerId) &&
            (isArtifact(cand.card) || isEnchantment(cand.card)) &&
            canTargetPermanent(state, cand.instanceId, controllerId)
          ) {
            target = cand;
          }
        } else if (defendingPlayerId) {
          target = state.zones.battlefield
            .map((id) => state.cards[id])
            .find(
              (c) =>
                c &&
                !isPhasedOut(c) &&
                c.controllerId === defendingPlayerId &&
                (isArtifact(c.card) || isEnchantment(c.card)) &&
                canTargetPermanent(state, c.instanceId, controllerId)
            );
        }
        if (!target) {
          events.push('Kogla, the Titan Ape: defending player controls no legal artifact or enchantment to destroy.');
          return true;
        }
        if (!hasKeyword(getEffectiveKeywords(state, target.instanceId), 'indestructible')) {
          moveCardToZone(state, target.instanceId, 'graveyard', {
            events,
            onDied: (deadId, deadCtrl) =>
              cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
          });
          events.push(`Kogla, the Titan Ape destroys ${target.card.name}.`);
        } else {
          events.push(`${target.card.name} is indestructible.`);
        }
        return true;
      }

      case 'kogla_bounce_human': {
        // Kogla, the Titan Ape: {1}{G}: Return target Human you control to its owner's hand. Kogla gains indestructible until EOT.
        const explicitRef = stackItem.targets.find((t) => t.type === 'card');
        let human: CardInstance | undefined;
        if (explicitRef && explicitRef.type === 'card') {
          const cand = state.cards[explicitRef.instanceId];
          if (
            cand &&
            cand.zone === 'battlefield' &&
            !isPhasedOut(cand) &&
            cand.controllerId === controllerId &&
            hasInstanceSubtype(state, cand, 'human') &&
            canTargetPermanent(state, cand.instanceId, controllerId)
          ) {
            human = cand;
          } else {
            events.push('Kogla, the Titan Ape: target Human is no longer legal — ability fizzles.');
            return true;
          }
        } else {
          human = state.zones.battlefield
            .map((id) => state.cards[id])
            .find(
              (c) =>
                c &&
                !isPhasedOut(c) &&
                c.controllerId === controllerId &&
                c.instanceId !== stackItem.sourceInstanceId &&
                hasInstanceSubtype(state, c, 'human') &&
                canTargetPermanent(state, c.instanceId, controllerId)
            );
        }
        if (!human) {
          events.push('Kogla, the Titan Ape: no Human you control to return.');
          return true;
        }
        moveCardToZone(state, human.instanceId, 'hand', { events });
        if (sourceInst && sourceInst.zone === 'battlefield') {
          sourceInst.tempGrantedKeywords = Array.from(new Set([...(sourceInst.tempGrantedKeywords ?? []), 'Indestructible']));
          sourceInst.counters['__temp_kw_turn'] = state.turnNumber;
          sourceInst.counters['__temp_kw_seq'] = state.actionSequence;
        }
        events.push(`Kogla returns ${human.card.name} to hand and gains indestructible until end of turn.`);
        return true;
      }

      case 'beorn_the_fierce_combat': {
        // Beorn the Fierce: Put a trample counter on up to one target own creature; it becomes a Bear in addition; then if >= 3 Bears, draw 2 cards.
        let target: CardInstance | null = null;
        if (stackItem.targets.some((t) => t.type === 'card')) {
          target = findTargetPermanentForFilter(
            state,
            stackItem.targets,
            controllerId,
            stackItem.sourceInstanceId,
            'own_creature',
            false
          );
        } else {
          const ownCreas = state.zones.battlefield
            .map((id) => state.cards[id])
            .filter(
              (c): c is CardInstance =>
                Boolean(
                  c &&
                    !isPhasedOut(c) &&
                    c.controllerId === controllerId &&
                    isInstanceEffectiveCreature(state, c) &&
                    canTargetPermanent(state, c.instanceId, controllerId)
                )
            );
          target =
            ownCreas.find((c) => c.instanceId !== stackItem.sourceInstanceId && !hasInstanceSubtype(state, c, 'bear')) ??
            ownCreas.find((c) => !hasInstanceSubtype(state, c, 'bear')) ??
            ownCreas.find((c) => c.instanceId !== stackItem.sourceInstanceId) ??
            ownCreas[0] ??
            null;
        }
        if (target) {
          applyCountersToPermanent(state, target, 'trample', 1, controllerId, cb, events);
          // CR 613.7b: Stamp resolution turn + sequence timestamp (NOT creature's ETB timestamp!)
          setInternalTag(target, 'added_subtype_bear', `${state.turnNumber}:${state.actionSequence}`);
        }
        const bearCount = state.zones.battlefield.filter((id) => {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.controllerId !== controllerId || !isInstanceEffectiveCreature(state, c)) return false;
          return hasInstanceSubtype(state, c, 'bear');
        }).length;
        if (bearCount >= 3) {
          cb.drawCards(state, controllerId, 2, events);
          events.push(`Beorn the Fierce: ${bearCount} Bears controlled — ${controller.name} draws 2 cards.`);
        }
        return true;
      }

      case 'freeze_tapped_source': {
        // Vorinclex, Voice of Hunger: "Whenever an opponent taps a land for mana, that land doesn't untap during its controller's next untap step."
        const cardRef = stackItem.targets.find((t) => t.type === 'card');
        let targetPerm: CardInstance | undefined;
        if (cardRef && cardRef.type === 'card') {
          // Explicit card ref attached at trigger time: NEVER fall back to an unrelated land if it left the battlefield!
          const explicit = state.cards[cardRef.instanceId];
          if (explicit && explicit.zone === 'battlefield' && !isPhasedOut(explicit)) {
            targetPerm = explicit;
          }
        } else {
          // Fallback only when triggered without an explicit card ref
          targetPerm = state.zones.battlefield
            .map((id) => state.cards[id])
            .find((c) => c && !isPhasedOut(c) && c.controllerId !== controllerId && isLand(c.card) && c.tapped);
        }
        if (targetPerm && targetPerm.zone === 'battlefield') {
          targetPerm.cantUntapNextUntap = true;
          const msg = `${stackItem.cardName} prevents ${targetPerm.card.name} from untapping during its controller's next untap step.`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: targetPerm.card.name });
        } else {
          const msg = `${stackItem.cardName} resolves (tapped land no longer on battlefield).`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        }
        return true;
      }

      case 'stuffy_doll_tap': {
        // Stuffy Doll: {T}: Deals 1 damage to itself (triggering its redirect to chosen player).
        if (sourceInst && sourceInst.zone === 'battlefield') {
          dealDamageToCreatureOrPlaneswalker(state, sourceInst.instanceId, controllerId, sourceInst, 1, events, cb);
        }
        return true;
      }

      case 'selvala_etb': {
        // Selvala, Heart of the Wilds: Whenever another creature enters, its controller may draw a card if its power is strictly greater than each other creature's power.
        const tgtRef = stackItem.targets.find((t) => t.type === 'card');
        const entered = tgtRef && tgtRef.type === 'card' ? state.cards[tgtRef.instanceId] : undefined;
        if (!entered || entered.zone !== 'battlefield' || entered.instanceId === stackItem.sourceInstanceId) return true;
        const enteredPow = getEffectivePowerToughness(state, entered.instanceId)?.power ?? 0;
        let isStrictlyGreatest = true;
        for (const id of state.zones.battlefield) {
          if (id === entered.instanceId) continue;
          const other = state.cards[id];
          if (!other || isPhasedOut(other) || !isCreature(other.card)) continue;
          const otherPow = getEffectivePowerToughness(state, id)?.power ?? 0;
          if (otherPow >= enteredPow) {
            isStrictlyGreatest = false;
            break;
          }
        }
        if (isStrictlyGreatest) {
          cb.drawCards(state, entered.controllerId, 1, events);
          events.push(`Selvala, Heart of the Wilds: ${entered.card.name} has greatest power (${enteredPow}) — controller draws a card.`);
        }
        return true;
      }

      case 'volo_itinerant_etb': {
        // Volo, Itinerant Scholar: Create Volo's Journal, a legendary colorless Book artifact token with hexproof.
        spawnDynamicTokens(
          state,
          controllerId,
          {
            count: 1,
            name: "Volo's Journal",
            power: 0,
            toughness: 0,
            colors: [],
            typeLine: 'Legendary Token Artifact — Book',
            keywords: ['Hexproof'],
          },
          events,
          cb
        );
        return true;
      }

      case 'volo_itinerant_draw': {
        // Volo, Itinerant Scholar: {2}, {T}: Draw a card for each creature type noted for target permanent you control named Volo's Journal.
        const journal = state.zones.battlefield
          .map((id) => state.cards[id])
          .find(
            (c) =>
              c &&
              !isPhasedOut(c) &&
              c.controllerId === controllerId &&
              c.card.name.trim().toLowerCase() === "volo's journal"
          );
        if (!journal) return true;
        const raw = getInternalTagValue(journal, 'noted_types') ?? '';
        const noted = raw ? raw.split(',').filter(Boolean) : [];
        if (noted.length > 0) {
          cb.drawCards(state, controllerId, noted.length, events);
          events.push(`Volo, Itinerant Scholar draws ${noted.length} card(s) from Volo's Journal (${noted.join(', ')}).`);
        }
        return true;
      }

      case 'bramble_sovereign_copy': {
        // Bramble Sovereign: Whenever another nontoken creature enters, you may pay {1}{G}. If you do, that creature's controller creates a token copy of it.
        const tgtRef = stackItem.targets.find((t) => t.type === 'card');
        const entered = tgtRef && tgtRef.type === 'card' ? state.cards[tgtRef.instanceId] : undefined;
        if (!entered || entered.zone !== 'battlefield' || entered.isToken || entered.instanceId === stackItem.sourceInstanceId) {
          return true;
        }
        // Optional "you may pay {1}{G}" — never auto-spend your own mana to copy an opponent's creature!
        if (entered.controllerId !== controllerId) {
          events.push(`Bramble Sovereign declines to pay {1}{G} for opponent's ${entered.card.name}.`);
          return true;
        }
        const cost = parseManaCost('{1}{G}');
        const remaining = payManaFromPoolForContext(state, controller, cost, 0, 0, null, null, null);
        if (!remaining) {
          const plan = computeAutoTapPlan(state, controllerId, cost);
          if (!plan) return true;
          applyDynamicAutoTapPlan(state, controller, plan.taps, events, cb);
          const after = payManaFromPoolForContext(state, controller, cost, 0, 0, null, null, null);
          if (!after) return true;
          controller.manaPool = after;
        } else {
          controller.manaPool = remaining;
        }
        const copyFake: StackItem = {
          ...stackItem,
          targets: [{ type: 'card', instanceId: entered.instanceId }],
        };
        executeTokenCopy(state, entered.controllerId, copyFake, 'target_creature', [], events, cb);
        return true;
      }

      case 'amphin_mutineer_etb': {
        // Amphin Mutineer: Exile up to one target non-Salamander creature. That creature's controller creates a 4/3 blue Salamander Warrior token.
        const target =
          stackItem.targets
            .filter((t): t is { type: 'card'; instanceId: string } => t.type === 'card')
            .map((t) => state.cards[t.instanceId])
            .find(
              (c) =>
                c &&
                c.zone === 'battlefield' &&
                !isPhasedOut(c) &&
                isCreature(c.card) &&
                !hasSubtype(c.card, 'salamander', state, c.controllerId)
            ) ??
          state.zones.battlefield
            .map((id) => state.cards[id])
            .find(
              (c) =>
                c &&
                !isPhasedOut(c) &&
                c.controllerId !== controllerId &&
                isCreature(c.card) &&
                !hasSubtype(c.card, 'salamander', state, c.controllerId) &&
                canTargetPermanent(state, c.instanceId, controllerId)
            );
        if (!target) return true;
        const victimCtrl = target.controllerId;
        moveCardToZone(state, target.instanceId, 'exile', { events });
        spawnDynamicTokens(
          state,
          victimCtrl,
          {
            count: 1,
            name: 'Salamander Warrior',
            power: 4,
            toughness: 3,
            colors: ['U'],
            typeLine: 'Token Creature — Salamander Warrior',
          },
          events,
          cb
        );
        events.push(`Amphin Mutineer exiles ${target.card.name}; its controller creates a 4/3 Salamander Warrior token.`);
        return true;
      }

      case 'mind_flayer_etb': {
        // Mind Flayer: Gain control of target creature for as long as you control Mind Flayer.
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const target = findTargetPermanentForFilter(
          state,
          stackItem.targets,
          controllerId,
          stackItem.sourceInstanceId,
          'target_creature',
          true
        );
        if (!target || target.controllerId === controllerId) return true;
        const origCtrl = target.controllerId;
        target.controllerId = controllerId;
        target.summoningSick = true;
        removePermanentFromCombat(state, target.instanceId);
        setInternalTag(target, 'control_while_source_controlled', `${sourceInst.instanceId}:${origCtrl}`);
        events.push(`Mind Flayer gains control of ${target.card.name}.`);
        return true;
      }

      case 'god_eternal_rhonas_etb': {
        // God-Eternal Rhonas: Double the power of each OTHER creature you control until EOT; they gain vigilance until EOT.
        let buffed = 0;
        for (const id of state.zones.battlefield) {
          if (id === stackItem.sourceInstanceId) continue;
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.controllerId !== controllerId || !isInstanceEffectiveCreature(state, c)) continue;
          const pt = getEffectivePowerToughness(state, id);
          const curPow = pt?.power ?? 0;
          if (curPow > 0) c.tempPowerMod += curPow;
          c.tempGrantedKeywords = Array.from(new Set([...(c.tempGrantedKeywords ?? []), 'Vigilance']));
          buffed++;
        }
        events.push(`God-Eternal Rhonas doubles the power of ${buffed} other creature(s) and grants them vigilance until EOT.`);
        return true;
      }

      case 'god_eternal_rhonas_dies': {
        // God-Eternal Rhonas: Put it into its owner's library third from the top.
        const selfCard = state.cards[stackItem.sourceInstanceId];
        if (!selfCard || (selfCard.zone !== 'graveyard' && selfCard.zone !== 'exile')) return true;
        const ownerLib = state.zones.libraries[selfCard.ownerId];
        if (!ownerLib) return true;
        moveCardToZone(state, selfCard.instanceId, 'library', { toOwnerId: selfCard.ownerId, position: 'top', events });
        const idx = ownerLib.indexOf(selfCard.instanceId);
        if (idx !== -1) {
          ownerLib.splice(idx, 1);
          const targetIdx = Math.min(2, ownerLib.length);
          ownerLib.splice(targetIdx, 0, selfCard.instanceId);
        }
        events.push(`God-Eternal Rhonas is tucked third from the top of its owner's library.`);
        return true;
      }

      case 'alchemists_refuge_flash': {
        // Alchemist's Refuge: You may cast spells this turn as though they had flash.
        const anchor = sourceInst ?? getPlayerTagAnchor(state, controllerId, stackItem.sourceInstanceId);
        if (anchor) {
          setInternalTag(anchor, 'flash_until_eot', `${state.turnNumber}:${controllerId}`);
        }
        events.push(`${controller.name} may cast spells this turn as though they had flash (${stackItem.cardName}).`);
        return true;
      }

      case 'animate_land': {
        // `v4:animate_land:<color>:<subtype>:<P/T_or_X>[:ward3]` (Lair of the Hydra, Hall of Storm Giants)
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const color = (parts[2] ?? 'G').toUpperCase();
        const subtype = parts[3] ?? 'Hydra';
        const ptSpec = parts[4] ?? 'X';
        let p = 1;
        let t = 1;
        if (ptSpec.toUpperCase() === 'X') {
          const x = Math.max(1, stackItem.xValue ?? 1);
          p = x;
          t = x;
        } else {
          const [ps, ts] = ptSpec.split('/');
          p = parseInt(ps ?? '1', 10) || 1;
          t = parseInt(ts ?? '1', 10) || 1;
        }
        setInternalTag(sourceInst, 'animated_land_eot', `${state.turnNumber}:${p}/${t}:${color}:${subtype}`);
        // CR 302.6: A land that entered the battlefield this turn becomes summoning sick once animated into a creature!
        if (sourceInst.enteredBattlefieldTurn === state.turnNumber) {
          sourceInst.summoningSick = true;
        }
        if (parts.includes('ward3')) {
          sourceInst.tempGrantedKeywords = Array.from(new Set([...(sourceInst.tempGrantedKeywords ?? []), 'Ward {3}']));
        }
        events.push(`${sourceInst.card.name} becomes a ${p}/${t} ${subtype} creature until end of turn.`);
        return true;
      }

      case 'scavenger_grounds_exile': {
        // Scavenger Grounds: {2}, {T}, Sacrifice a Desert: Exile all graveyards.
        // Note: Desert sacrifice cost is paid at activation time by reducer.ts (`parseScriptedDescCosts`).
        const gyLeaveBatchKeys = new Set<string>();
        for (const pid of Object.keys(state.zones.graveyards)) {
          const cards = [...state.zones.graveyards[pid]];
          for (const cid of cards) {
            moveCardToZone(state, cid, 'exile', { events, batchedGyLeaveKeys: gyLeaveBatchKeys });
          }
        }
        events.push(`Scavenger Grounds exiles all graveyards.`);
        return true;
      }

      case 'chatterfang_pump': {
        // Chatterfang, Squirrel General: {B}, Sacrifice X Squirrels: Target creature gets +X/-X until end of turn.
        const target = findTargetPermanentForFilter(
          state,
          stackItem.targets,
          controllerId,
          stackItem.sourceInstanceId,
          'target_creature',
          true
        );
        if (!target) return true;
        // Honor explicit X=0 (CR 107.1b: sacrificing 0 Squirrels gives +0/-0!)
        if (stackItem.xValue === 0) {
          events.push(`Chatterfang sacrifices 0 Squirrels (X=0): ${target.card.name} gets +0/-0.`);
          return true;
        }
        const ownSquirrels = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter(
            (c): c is CardInstance =>
              Boolean(
                c &&
                  !isPhasedOut(c) &&
                  c.controllerId === controllerId &&
                  hasInstanceSubtype(state, c, 'squirrel')
              )
          )
          // Prefer sacrificing tokens first; avoid sacrificing target itself or Chatterfang when other Squirrels exist!
          .sort((a, b) => {
            const rank = (c: CardInstance) =>
              c.instanceId === target.instanceId
                ? 3
                : c.instanceId === stackItem.sourceInstanceId
                  ? 2
                  : c.isToken
                    ? 0
                    : 1;
            return rank(a) - rank(b);
          });
        if (ownSquirrels.length === 0) {
          events.push('Chatterfang: no Squirrels to sacrifice.');
          return true;
        }
        let x =
          stackItem.xValue !== undefined && stackItem.xValue > 0
            ? Math.min(stackItem.xValue, ownSquirrels.length)
            : 1;
        if (stackItem.xValue === undefined) {
          // If targeting an opponent's creature, sacrifice enough non-Chatterfang Squirrels to kill it (at least 1)
          const nonSelfSquirrels = ownSquirrels.filter(
            (s) => s.instanceId !== stackItem.sourceInstanceId && s.instanceId !== target.instanceId
          );
          const tPt = getEffectivePowerToughness(state, target.instanceId);
          if (target.controllerId !== controllerId && tPt && tPt.remainingToughness > 1 && nonSelfSquirrels.length >= tPt.remainingToughness) {
            x = tPt.remainingToughness;
          }
        }
        const toSac = ownSquirrels.slice(0, x);
        for (const sq of toSac) {
          const sacSnapshot = { ...sq.card };
          moveCardToZone(state, sq.instanceId, 'graveyard', {
            events,
            onDied: (deadId, deadCtrl) =>
              cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
          });
          emitTrigger(
            cb,
            state,
            'sacrifice',
            { sourceInstanceId: sq.instanceId, actorPlayerId: controllerId, sacrificedCard: sacSnapshot },
            events
          );
        }
        target.tempPowerMod += toSac.length;
        target.tempToughnessMod -= toSac.length;
        events.push(`Chatterfang sacrifices ${toSac.length} Squirrel(s): ${target.card.name} gets +${toSac.length}/-${toSac.length} until EOT.`);
        return true;
      }

      case 'camellia_forage': {
        // Camellia, the Seedmiser: {2}, Forage (sacrifice a Food or exile 3 cards from GY): Put a +1/+1 counter on each OTHER Squirrel you control.
        const food = state.zones.battlefield
          .map((id) => state.cards[id])
          .find(
            (c) =>
              c &&
              !isPhasedOut(c) &&
              c.controllerId === controllerId &&
              c.card.typeLine.toLowerCase().includes('food')
          );
        const gy = state.zones.graveyards[controllerId] ?? [];
        if (food) {
          moveCardToZone(state, food.instanceId, 'graveyard', { events });
          emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: food.instanceId, actorPlayerId: controllerId }, events);
        } else if (gy.length >= 3) {
          const toExile = gy.slice(-3);
          for (const cid of toExile) {
            moveCardToZone(state, cid, 'exile', { events });
          }
        } else {
          events.push('Camellia, the Seedmiser: unable to Forage (need a Food or 3 cards in graveyard).');
          return true;
        }
        let buffed = 0;
        for (const id of state.zones.battlefield) {
          if (id === stackItem.sourceInstanceId) continue;
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.controllerId !== controllerId || !hasSubtype(c.card, 'squirrel', state, controllerId)) continue;
          applyCountersToPermanent(state, c, '+1/+1', 1, controllerId, cb, events);
          buffed++;
        }
        events.push(`Camellia Forages and puts a +1/+1 counter on ${buffed} other Squirrel(s).`);
        return true;
      }

      case 'chitterspitter_upkeep': {
        // Chitterspitter: At the beginning of your upkeep, you may sacrifice a token. If you do, put an acorn counter on Chitterspitter.
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const tok = state.zones.battlefield
          .map((id) => state.cards[id])
          .find((c) => c && !isPhasedOut(c) && c.controllerId === controllerId && c.isToken);
        if (!tok) return true;
        moveCardToZone(state, tok.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl) =>
            cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
        });
        emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: tok.instanceId, actorPlayerId: controllerId }, events);
        applyCountersToPermanent(state, sourceInst, 'acorn', 1, controllerId, cb, events);
        events.push(`Chitterspitter sacrifices ${tok.card.name} and gets an acorn counter (${sourceInst.counters['acorn'] ?? 0}).`);
        return true;
      }

      case 'enduring_vitality_dies': {
        // Enduring Vitality: When it dies, if it was a creature, return it to the battlefield under its owner's control. It's an enchantment (not a creature).
        const selfCard = state.cards[stackItem.sourceInstanceId];
        if (!selfCard || selfCard.zone !== 'graveyard') return true;
        if (getInternalTagValue(selfCard, 'died_as_enchantment_only') === '1') {
          removeInternalTag(selfCard, 'died_as_enchantment_only');
          return true;
        }
        moveCardToZone(state, selfCard.instanceId, 'battlefield', {
          toOwnerId: selfCard.ownerId,
          events,
        });
        if (state.cards[selfCard.instanceId]?.zone === 'battlefield') {
          setInternalTag(selfCard, 'not_a_creature', '1');
          setInternalTag(selfCard, 'enduring_noncreature_enchantment', '1');
          setInternalTag(selfCard, 'enduring_enchantment_only', '1');
          events.push(`${selfCard.card.name} returns to the battlefield as an enchantment (not a creature).`);
        }
        return true;
      }

      case 'honored_dreyleader_etb': {
        // Honored Dreyleader: When it enters, put a +1/+1 counter on it for each OTHER Squirrel and/or Food you control.
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        let count = 0;
        for (const id of state.zones.battlefield) {
          if (id === sourceInst.instanceId) continue;
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.controllerId !== controllerId) continue;
          if (hasSubtype(c.card, 'squirrel', state, controllerId) || c.card.typeLine.toLowerCase().includes('food')) {
            count++;
          }
        }
        if (count > 0) {
          applyCountersToPermanent(state, sourceInst, '+1/+1', count, controllerId, cb, events);
          events.push(`Honored Dreyleader enters with ${count} +1/+1 counter(s).`);
        }
        return true;
      }

      case 'maelstrom_pulse': {
        // Maelstrom Pulse: Destroy target nonland permanent and all other permanents with the same name.
        const target = findTargetPermanentForFilter(
          state,
          stackItem.targets,
          controllerId,
          stackItem.sourceInstanceId,
          'target_nonland',
          true
        );
        if (!target) return true;
        const targetNameLow = target.card.name.trim().toLowerCase();
        const matches = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter(
            (c): c is CardInstance =>
              Boolean(c && !isPhasedOut(c) && c.card.name.trim().toLowerCase() === targetNameLow)
          );
        let destroyed = 0;
        for (const m of matches) {
          if (hasKeyword(getEffectiveKeywords(state, m.instanceId), 'indestructible')) continue;
          moveCardToZone(state, m.instanceId, 'graveyard', {
            events,
            onDied: (deadId, deadCtrl) =>
              cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
          });
          destroyed++;
        }
        events.push(`Maelstrom Pulse destroys ${destroyed} permanent(s) named ${target.card.name}.`);
        return true;
      }

      case 'pest_infestation': {
        // Pest Infestation: Destroy up to X target artifacts/enchantments. Create 2X 1/1 B/G Pest tokens with "When this token dies, you gain 1 life."
        const x = Math.max(0, stackItem.xValue ?? 1);
        const explicitTargets = stackItem.targets
          .filter((t): t is { type: 'card'; instanceId: string } => t.type === 'card')
          .map((t) => state.cards[t.instanceId])
          .filter(
            (c): c is CardInstance =>
              Boolean(c && c.zone === 'battlefield' && !isPhasedOut(c) && (isArtifact(c.card) || isEnchantment(c.card)))
          );
        const autoOppTargets = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter(
            (c): c is CardInstance =>
              Boolean(
                c &&
                  !isPhasedOut(c) &&
                  c.controllerId !== controllerId &&
                  (isArtifact(c.card) || isEnchantment(c.card)) &&
                  canTargetPermanent(state, c.instanceId, controllerId) &&
                  !explicitTargets.some((et) => et.instanceId === c.instanceId)
              )
          );
        const toDestroy = [...explicitTargets, ...autoOppTargets].slice(0, x);
        for (const perm of toDestroy) {
          if (hasKeyword(getEffectiveKeywords(state, perm.instanceId), 'indestructible')) continue;
          moveCardToZone(state, perm.instanceId, 'graveyard', {
            events,
            onDied: (deadId, deadCtrl) =>
              cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
          });
        }
        if (x > 0) {
          spawnDynamicTokens(
            state,
            controllerId,
            {
              count: 2 * x,
              name: 'Pest',
              power: 1,
              toughness: 1,
              colors: ['B', 'G'],
              typeLine: 'Token Creature — Pest',
              oracleText: 'When this creature dies, you gain 1 life.',
            },
            events,
            cb
          );
        }
        events.push(`Pest Infestation destroys ${toDestroy.length} artifact/enchantment(s) and creates ${2 * x} Pest token(s).`);
        return true;
      }

      case 'ravenous_squirrel_sac': {
        // Ravenous Squirrel: {1}{B}{G}, Sacrifice an artifact or creature: You gain 1 life and draw a card.
        // Note: Artifact/creature sacrifice cost is paid at activation time by reducer.ts (`parseScriptedDescCosts`).
        applyLifeDelta(state, controllerId, 1, events, cb);
        cb.drawCards(state, controllerId, 1, events);
        return true;
      }

      case 'scurry_oak_evolve': {
        // Evolve: Whenever another creature you control enters, if its power or toughness > Scurry Oak's, put a +1/+1 counter on Scurry Oak (CR 603.4 + CR 608.2h LKI!).
        if (!sourceInst || sourceInst.zone !== 'battlefield' || isPhasedOut(sourceInst)) return true;
        const tgtRef = stackItem.targets.find((t) => t.type === 'card');
        const entered = tgtRef && tgtRef.type === 'card' ? state.cards[tgtRef.instanceId] : undefined;
        if (!entered || entered.instanceId === sourceInst.instanceId) return true;
        const selfPt = getEffectivePowerToughness(state, sourceInst.instanceId);
        if (!selfPt) return true;
        let entPow: number | null = null;
        let entTgh: number | null = null;
        if (entered.zone === 'battlefield' && !isPhasedOut(entered)) {
          const entPt = getEffectivePowerToughness(state, entered.instanceId);
          if (entPt) {
            entPow = entPt.power;
            entTgh = entPt.toughness;
          }
        } else if (entered.lastKnownInfo) {
          entPow = entered.lastKnownInfo.power;
          entTgh = entered.lastKnownInfo.toughness;
        }
        if (entPow !== null && entTgh !== null && (entPow > selfPt.power || entTgh > selfPt.toughness)) {
          applyCountersToPermanent(state, sourceInst, '+1/+1', 1, controllerId, cb, events);
          events.push(`Scurry Oak evolves from ${entered.card.name} (+1/+1 counter).`);
        }
        return true;
      }

      case 'squirrel_nest_token': {
        // Squirrel Nest: Enchanted land taps at activation time (or here if triggered directly) to create a 1/1 green Squirrel token.
        if (!sourceInst || !sourceInst.attachedTo) return true;
        const land = state.cards[sourceInst.attachedTo];
        if (!land || land.zone !== 'battlefield') return true;
        if (!land.tapped) {
          land.tapped = true;
        }
        spawnDynamicTokens(
          state,
          controllerId,
          {
            count: 1,
            name: 'Squirrel',
            power: 1,
            toughness: 1,
            colors: ['G'],
            typeLine: 'Token Creature — Squirrel',
          },
          events,
          cb
        );
        return true;
      }

      case 'swarmyard_massacre': {
        // Swarmyard Massacre: Create two 1/1 green Squirrel tokens. Then each creature that isn't an Insect, Rat, Spider, or Squirrel gets -X/-X EOT where X is your Insects/Rats/Spiders/Squirrels.
        spawnDynamicTokens(
          state,
          controllerId,
          {
            count: 2,
            name: 'Squirrel',
            power: 1,
            toughness: 1,
            colors: ['G'],
            typeLine: 'Token Creature — Squirrel',
          },
          events,
          cb
        );
        const isCritter = (c: CardInstance) =>
          hasSubtype(c.card, 'insect', state, c.controllerId) ||
          hasSubtype(c.card, 'rat', state, c.controllerId) ||
          hasSubtype(c.card, 'spider', state, c.controllerId) ||
          hasSubtype(c.card, 'squirrel', state, c.controllerId);
        const x = state.zones.battlefield.filter((id) => {
          const c = state.cards[id];
          return Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card) && isCritter(c));
        }).length;
        if (x > 0) {
          for (const id of state.zones.battlefield) {
            const c = state.cards[id];
            if (!c || isPhasedOut(c) || !isCreature(c.card) || isCritter(c)) continue;
            c.tempPowerMod -= x;
            c.tempToughnessMod -= x;
          }
        }
        events.push(`Swarmyard Massacre gives all non-Insect/Rat/Spider/Squirrel creatures -${x}/-${x} until end of turn.`);
        return true;
      }

      case 'odd_acorn_gang_pump': {
        // The Odd Acorn Gang: Squirrels you control have "{T}: Target Squirrel gets +2/+2 and gains trample until EOT."
        const targetSq =
          stackItem.targets
            .filter((t): t is { type: 'card'; instanceId: string } => t.type === 'card')
            .map((t) => state.cards[t.instanceId])
            .find((c) => c && c.zone === 'battlefield' && !isPhasedOut(c) && hasInstanceSubtype(state, c, 'squirrel')) ??
          state.zones.battlefield
            .map((id) => state.cards[id])
            .filter((c): c is CardInstance => Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && hasInstanceSubtype(state, c, 'squirrel')))
            .sort((a, b) => (getEffectivePowerToughness(state, b.instanceId)?.power ?? 0) - (getEffectivePowerToughness(state, a.instanceId)?.power ?? 0))[0];
        if (!targetSq) return true;
        const untappedSqs = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter(
            (c): c is CardInstance =>
              Boolean(
                c &&
                  !isPhasedOut(c) &&
                  c.controllerId === controllerId &&
                  !c.tapped &&
                  hasInstanceSubtype(state, c, 'squirrel') &&
                  (!c.summoningSick || hasKeyword(getEffectiveKeywords(state, c.instanceId), 'haste'))
              )
          );
        // Prefer tapping a Squirrel OTHER than the target itself so the pumped Squirrel stays untapped for combat!
        const untappedSq = untappedSqs.find((c) => c.instanceId !== targetSq.instanceId) ?? untappedSqs[0];
        if (!untappedSq) return true;
        untappedSq.tapped = true;
        targetSq.tempPowerMod += 2;
        targetSq.tempToughnessMod += 2;
        targetSq.tempGrantedKeywords = Array.from(new Set([...(targetSq.tempGrantedKeywords ?? []), 'Trample']));
        events.push(`${untappedSq.card.name} taps via The Odd Acorn Gang: ${targetSq.card.name} gets +2/+2 and trample until EOT.`);
        return true;
      }

      case 'valley_rotcaller_attack': {
        // Valley Rotcaller: Each opponent loses X life and you gain X life, where X is the number of OTHER Squirrels, Bats, Lizards, and Rats you control.
        let count = 0;
        for (const id of state.zones.battlefield) {
          if (id === stackItem.sourceInstanceId) continue;
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.controllerId !== controllerId || !isInstanceEffectiveCreature(state, c)) continue;
          if (
            hasSubtype(c.card, 'squirrel', state, controllerId) ||
            hasSubtype(c.card, 'bat', state, controllerId) ||
            hasSubtype(c.card, 'lizard', state, controllerId) ||
            hasSubtype(c.card, 'rat', state, controllerId)
          ) {
            count++;
          }
        }
        if (count > 0) {
          for (const opp of state.players) {
            if (opp.id === controllerId || opp.eliminated) continue;
            applyLifeDelta(state, opp.id, -count, events, cb);
          }
          applyLifeDelta(state, controllerId, count, events, cb);
          events.push(`Valley Rotcaller drains ${count} life from each opponent.`);
        }
        return true;
      }

      case 'vanishing_upkeep': {
        // Vanishing (Deep Forest Hermit): Remove a time counter; if 0 remain, sacrifice it.
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const cur = sourceInst.counters['time'] ?? 0;
        if (cur <= 0) return true;
        const next = cur - 1;
        if (next <= 0) {
          delete sourceInst.counters['time'];
          moveCardToZone(state, sourceInst.instanceId, 'graveyard', {
            events,
            onDied: (deadId, deadCtrl) =>
              cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
          });
          emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: sourceInst.instanceId, actorPlayerId: controllerId }, events);
          events.push(`${sourceInst.card.name} loses its last time counter and is sacrificed (Vanishing).`);
        } else {
          sourceInst.counters['time'] = next;
        events.push(`${sourceInst.card.name} removes a time counter (${next} remaining).`);
        }
        return true;
      }

      case 'cumulative_upkeep': {
        // CR 702.24a Cumulative upkeep: put an age counter on this permanent, then sacrifice it unless
        // you pay its upkeep cost for each age counter on it.
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const ageRep = applyCounterReplacements(state, sourceInst.instanceId, 'age', 1, 'effect', {
          actingPlayerId: controllerId,
        });
        if (ageRep.finalAmount > 0) {
          sourceInst.counters['age'] = (sourceInst.counters['age'] ?? 0) + ageRep.finalAmount;
        }
        const age = Math.max(0, sourceInst.counters['age'] ?? 0);
        const rawCost = parts.slice(2).join(':').trim() || '{1}';
        const rawLow = rawCost.toLowerCase();

        const sacUnpaid = (reason: string): true => {
          moveCardToZone(state, sourceInst.instanceId, 'graveyard', {
            events,
            onDied: (deadId, deadCtrl) =>
              cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
          });
          emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: sourceInst.instanceId, actorPlayerId: controllerId }, events);
          events.push(`${sourceInst.card.name} is sacrificed (cumulative upkeep ${reason} unpaid at age ${age}).`);
          return true;
        };

        // Braid of Fire: "Cumulative upkeep—Add {R}."
        const addManaMatch = rawCost.match(/^add\s+((?:\{[WUBRGC0-9]+\})+)$/i);
        if (addManaMatch) {
          const syms = addManaMatch[1].match(/\{([WUBRGC0-9]+)\}/gi) ?? [];
          for (let i = 0; i < age; i++) {
            for (const s of syms) {
              const inner = s.slice(1, -1).toUpperCase();
              if (inner === 'W' || inner === 'U' || inner === 'B' || inner === 'R' || inner === 'G' || inner === 'C') {
                controller.manaPool[inner] += 1;
              } else {
                const n = parseInt(inner, 10);
                if (!Number.isNaN(n) && n > 0) controller.manaPool.C += n;
              }
            }
          }
          events.push(`${sourceInst.card.name} cumulative upkeep (age ${age}) adds ${age}x ${addManaMatch[1]}.`);
          return true;
        }

        // Glacial Chasm / life cumulative upkeep: "Pay 2 life"
        const payLifeMatch = rawLow.match(/^pay\s+(\d+)\s+life$/);
        if (payLifeMatch) {
          const perAge = parseInt(payLifeMatch[1], 10);
          const totalLife = age * perAge;
          if (totalLife === 0) return true;
          const lifeRep = applyLifeChangeReplacements(state, controllerId, -totalLife);
          if (controller.life > totalLife && !lifeRep.blocked) {
            controller.life += lifeRep.finalDelta;
            recordTurnLifeChange(state, controllerId, lifeRep.finalDelta);
            if (lifeRep.finalDelta < 0) {
              emitTrigger(cb, state, 'lose_life', { actorPlayerId: controllerId, xValue: Math.abs(lifeRep.finalDelta) }, events);
            }
            events.push(`${controller.name} pays ${totalLife} life for ${sourceInst.card.name}'s cumulative upkeep (age ${age}).`);
            return true;
          }
          return sacUnpaid(`${totalLife} life`);
        }

        // Wall of Shards: opponent gains N life per age counter
        const oppGainMatch = rawLow.match(/^(?:have\s+an\s+opponent\s+gain|an\s+opponent\s+gains)\s+(\d+)\s+life$/);
        if (oppGainMatch) {
          const opp = state.players.find((p) => p.id !== controllerId && !p.eliminated);
          if (!opp) return sacUnpaid(rawCost);
          const totalGain = age * parseInt(oppGainMatch[1], 10);
          const lifeRep = applyLifeChangeReplacements(state, opp.id, totalGain);
          if (!lifeRep.blocked && lifeRep.finalDelta > 0) {
            opp.life += lifeRep.finalDelta;
            recordTurnLifeChange(state, opp.id, lifeRep.finalDelta);
            emitTrigger(cb, state, 'gain_life', { actorPlayerId: opp.id, xValue: lifeRep.finalDelta }, events);
          }
          events.push(`${opp.name} gains ${totalGain} life for ${sourceInst.card.name}'s cumulative upkeep (age ${age}).`);
          return true;
        }

        // Mana cumulative upkeep (e.g. Mystic Remora `{1}`, Hibernation's End `{1}`)
        const manaOnlyMatch = rawCost.match(/^(?:pay\s+)?((?:\{[0-9WUBRGC/]+\})+)$/i);
        if (manaOnlyMatch) {
          const unitCost = manaOnlyMatch[1];
          const repeated = age > 0 ? unitCost.repeat(age) : '{0}';
          const totalCost = parseManaCost(repeated);
          if (age === 0 || tryPayManaWithAutoTap(state, controller, totalCost, 0, 0, events, cb)) {
            events.push(`${controller.name} pays ${repeated} for ${sourceInst.card.name}'s cumulative upkeep (age ${age}).`);
            return true;
          }
          return sacUnpaid(repeated);
        }

        // Sacrifice a permanent cumulative upkeep
        const sacMatch = rawLow.match(/^sacrifice\s+(?:a|an)\s+(creature|land|artifact|enchantment|permanent)$/);
        if (sacMatch) {
          const sType = sacMatch[1];
          const candidates = state.zones.battlefield
            .map((id) => state.cards[id])
            .filter((c): c is CardInstance => {
              if (!c || isPhasedOut(c) || c.controllerId !== controllerId || c.instanceId === sourceInst.instanceId) {
                return false;
              }
              if (sType === 'creature') return isCreature(c.card);
              if (sType === 'land') return isLand(c.card);
              if (sType === 'artifact') return isArtifact(c.card);
              if (sType === 'enchantment') return isEnchantment(c.card);
              return true;
            });
          if (candidates.length >= age) {
            for (let i = 0; i < age; i++) {
              const vic = candidates[i];
              moveCardToZone(state, vic.instanceId, 'graveyard', {
                events,
                onDied: (deadId, deadCtrl) =>
                  cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
              });
              emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: vic.instanceId, actorPlayerId: controllerId }, events);
            }
            events.push(`${controller.name} sacrifices ${age} ${sType}(s) for ${sourceInst.card.name}'s cumulative upkeep.`);
            return true;
          }
          return sacUnpaid(rawCost);
        }

        return sacUnpaid(rawCost);
      }

      case 'next_spell_uncounterable': {
        // Mistrise Village: The next spell you cast this turn can't be countered.
        const anchor = getPlayerTagAnchor(state, controllerId) ?? sourceInst;
        if (anchor) {
          setInternalTag(anchor, 'next_spell_uncounterable_turn', String(state.turnNumber));
          events.push(`${controller.name}'s next spell cast this turn can't be countered (${stackItem.cardName}).`);
        }
        return true;
      }

      case 'shifting_woodland_copy': {
        // Shifting Woodland: Delirium — becomes a copy of target permanent card in your graveyard until end of turn.
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        if (countCardTypesInGraveyards(state, controllerId) < 4) {
          events.push(`${sourceInst.card.name}: Delirium not active (< 4 card types in graveyard).`);
          return true;
        }
        const gyIds = state.zones.graveyards[controllerId] ?? [];
        let chosen: CardInstance | undefined;
        for (const ref of stackItem.targets) {
          if (ref.type === 'card' && gyIds.includes(ref.instanceId)) {
            const c = state.cards[ref.instanceId];
            if (c && isPermanentCard(c.card)) {
              chosen = c;
              break;
            }
          }
        }
        if (!chosen) {
          chosen = gyIds
            .map((id) => state.cards[id])
            .filter((c): c is CardInstance => Boolean(c && isPermanentCard(c.card)))
            .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
        }
        if (!chosen) {
          events.push(`${sourceInst.card.name}: no permanent card in graveyard to copy.`);
          return true;
        }
        const cFace = chosen.card.cardFaces?.[0] ?? chosen.card;
        const cTypeLine = cFace.typeLine ?? chosen.card.typeLine;
        const tParts = cTypeLine.split(/\s*[—-]\s*/);
        const KNOWN_CT = new Set(['Artifact', 'Battle', 'Creature', 'Enchantment', 'Land', 'Planeswalker']);
        const cardTypes = (tParts[0] ?? '').split(/\s+/).filter((w) => KNOWN_CT.has(w));
        const subtypes = (tParts[1] ?? '').split(/\s+/).filter(Boolean);
        const isLeg = (tParts[0] ?? '').split(/\s+/).includes('Legendary');
        const cColors = (cFace.colors ?? chosen.card.colors).filter((c) => c !== 'C');

        sourceInst.counters['__sakashima_clone_active'] = 1;
        setInternalTag(sourceInst, 'clone_card_types', cardTypes.join(','));
        setInternalTag(sourceInst, 'clone_subtypes', subtypes.join(','));
        setInternalTag(sourceInst, 'clone_is_legendary', isLeg ? '1' : '0');
        setInternalTag(sourceInst, 'sakashima_copy_type', cTypeLine);
        setInternalTag(sourceInst, 'sakashima_copy_legendary', isLeg ? '1' : '0');
        setInternalTag(sourceInst, 'sakashima_copy_colors', cColors.join(','));
        setInternalTag(sourceInst, 'sakashima_copy_name', cFace.name);
        setInternalTag(sourceInst, 'sakashima_copy_source_id', chosen.instanceId);
        if (cardTypes.includes('Creature')) {
          setInternalTag(sourceInst, 'sakashima_copy_pow', String(parseStatNumber(cFace.power ?? chosen.card.power)));
          setInternalTag(sourceInst, 'sakashima_copy_tgh', String(parseStatNumber(cFace.toughness ?? chosen.card.toughness)));
        } else {
          removeInternalTag(sourceInst, 'sakashima_copy_pow');
          removeInternalTag(sourceInst, 'sakashima_copy_tgh');
        }
        if ((chosen.card.keywords ?? []).length > 0) {
          setInternalTag(sourceInst, 'sakashima_copy_kws', chosen.card.keywords.join('|'));
        } else {
          removeInternalTag(sourceInst, 'sakashima_copy_kws');
        }
        setInternalTag(sourceInst, 'shifting_woodland_eot_turn', String(state.turnNumber));
        events.push(`${sourceInst.card.name} becomes a copy of ${cFace.name} until end of turn.`);
        return true;
      }

      case 'offspring_etb_token': {
        // CR 702.175a Offspring: Create a token that's a copy of this creature, except it's 1/1 (preserves CR 707.2 manaCost/cmc & Chatterfang/Peregrin extraTokens).
        if (!sourceInst) return true;
        const tokRep = applyTokenReplacements(state, controllerId, 1, {
          isCreatureToken: true,
          tokenName: sourceInst.card.name,
        });
        const face = sourceInst.card.cardFaces?.[sourceInst.activeFaceIndex ?? 0] ?? sourceInst.card;
        const createdIds: Array<{ id: string; ctrlId: string }> = [];
        for (let i = 0; i < tokRep.finalCount; i++) {
          const tokId = nextDynTokenId(state, i);
          const tok = createTokenCardInstance({
            instanceId: tokId,
            controllerId,
            name: face.name,
            power: 1,
            toughness: 1,
            colors: [...(face.colors ?? sourceInst.card.colors)],
            typeLine: `Token ${(face.typeLine ?? sourceInst.card.typeLine).replace(/^Token\s+/i, '')}`,
            keywords: [...(sourceInst.card.keywords ?? [])],
            oracleText: face.oracleText ?? sourceInst.card.oracleText,
            turnNumber: state.turnNumber,
          });
          tok.card = {
            ...tok.card,
            manaCost: face.manaCost ?? sourceInst.card.manaCost,
            cmc: sourceInst.card.cmc,
          };
          state.cards[tokId] = tok;
          state.zones.battlefield.push(tokId);
          createdIds.push({ id: tokId, ctrlId: controllerId });
        }
        if (tokRep.finalCount > 0) {
          recordTokensCreatedThisTurn(state, controllerId, tokRep.finalCount);
        }
        let extraIdx = tokRep.finalCount + 1;
        for (const extra of tokRep.extraTokens ?? []) {
          for (let j = 0; j < extra.count; j++) {
            const extraId = nextDynTokenId(state, extraIdx++);
            state.cards[extraId] = createTokenCardInstance({
              instanceId: extraId,
              controllerId: extra.controllerId,
              name: extra.name,
              power: extra.power,
              toughness: extra.toughness,
              colors: extra.colors,
              typeLine: extra.typeLine,
              turnNumber: state.turnNumber,
            });
            state.zones.battlefield.push(extraId);
            createdIds.push({ id: extraId, ctrlId: extra.controllerId });
          }
          if (extra.count > 0) {
            recordTokensCreatedThisTurn(state, extra.controllerId, extra.count);
          }
        }
        for (const entry of createdIds) {
          cb.fireTrigger(state, 'etb', { sourceInstanceId: entry.id, actorPlayerId: entry.ctrlId }, events);
        }
        events.push(`Offspring creates ${tokRep.finalCount} 1/1 token copy of ${face.name}.`);
        return true;
      }

      case 'squad_etb_tokens': {
        // CR 702.157a Squad: Create N token copies of this creature (preserves CR 707.2 manaCost/cmc & Chatterfang/Peregrin extraTokens).
        if (!sourceInst) return true;
        const n = Math.max(1, parseInt(parts[2] ?? String(stackItem.xValue ?? 1), 10) || 1);
        const tokRep = applyTokenReplacements(state, controllerId, n, {
          isCreatureToken: true,
          tokenName: sourceInst.card.name,
        });
        const face = sourceInst.card.cardFaces?.[sourceInst.activeFaceIndex ?? 0] ?? sourceInst.card;
        const pow = Math.max(0, parseStatNumber(face.power ?? sourceInst.card.power));
        const tgh = Math.max(0, parseStatNumber(face.toughness ?? sourceInst.card.toughness));
        const createdIds: Array<{ id: string; ctrlId: string }> = [];
        for (let i = 0; i < tokRep.finalCount; i++) {
          const tokId = nextDynTokenId(state, i);
          const tok = createTokenCardInstance({
            instanceId: tokId,
            controllerId,
            name: face.name,
            power: pow,
            toughness: tgh,
            colors: [...(face.colors ?? sourceInst.card.colors)],
            typeLine: `Token ${(face.typeLine ?? sourceInst.card.typeLine).replace(/^Token\s+/i, '')}`,
            keywords: [...(sourceInst.card.keywords ?? [])],
            oracleText: face.oracleText ?? sourceInst.card.oracleText,
            turnNumber: state.turnNumber,
          });
          tok.card = {
            ...tok.card,
            manaCost: face.manaCost ?? sourceInst.card.manaCost,
            cmc: sourceInst.card.cmc,
          };
          state.cards[tokId] = tok;
          state.zones.battlefield.push(tokId);
          createdIds.push({ id: tokId, ctrlId: controllerId });
        }
        if (tokRep.finalCount > 0) {
          recordTokensCreatedThisTurn(state, controllerId, tokRep.finalCount);
        }
        let extraIdx = tokRep.finalCount + 1;
        for (const extra of tokRep.extraTokens ?? []) {
          for (let j = 0; j < extra.count; j++) {
            const extraId = nextDynTokenId(state, extraIdx++);
            state.cards[extraId] = createTokenCardInstance({
              instanceId: extraId,
              controllerId: extra.controllerId,
              name: extra.name,
              power: extra.power,
              toughness: extra.toughness,
              colors: extra.colors,
              typeLine: extra.typeLine,
              turnNumber: state.turnNumber,
            });
            state.zones.battlefield.push(extraId);
            createdIds.push({ id: extraId, ctrlId: extra.controllerId });
          }
          if (extra.count > 0) {
            recordTokensCreatedThisTurn(state, extra.controllerId, extra.count);
          }
        }
        for (const entry of createdIds) {
          cb.fireTrigger(state, 'etb', { sourceInstanceId: entry.id, actorPlayerId: entry.ctrlId }, events);
        }
        events.push(`Squad creates ${tokRep.finalCount} token copy/copies of ${face.name}.`);
        return true;
      }

      case 'svella_icy_manalith': {
        // Svella, Ice Shaper: Create a colorless snow artifact token named Icy Manalith with "{T}: Add one mana of any color."
        const tokRep = applyTokenReplacements(state, controllerId, 1, {
          isCreatureToken: false,
          tokenName: 'Icy Manalith',
        });
        for (let i = 0; i < tokRep.finalCount; i++) {
          const tokId = nextDynTokenId(state, i);
          const tok = createTokenCardInstance({
            instanceId: tokId,
            controllerId,
            name: 'Icy Manalith',
            power: 0,
            toughness: 0,
            colors: [],
            typeLine: 'Token Snow Artifact',
            oracleText: '{T}: Add one mana of any color.',
            turnNumber: state.turnNumber,
          });
          state.cards[tokId] = tok;
          state.zones.battlefield.push(tokId);
          cb.fireTrigger(state, 'etb', { sourceInstanceId: tokId, actorPlayerId: controllerId }, events);
        }
        if (tokRep.finalCount > 0) {
          recordTokensCreatedThisTurn(state, controllerId, tokRep.finalCount);
        }
        events.push(`Svella creates ${tokRep.finalCount} Icy Manalith snow artifact token(s).`);
        return true;
      }

      case 'zaxara_hydra_token': {
        // Zaxara, the Exemplary: Create a 0/0 green Hydra creature token, then put X +1/+1 counters on it.
        const xVal = Math.max(0, stackItem.xValue ?? 0);
        const tokRep = applyTokenReplacements(state, controllerId, 1, {
          isCreatureToken: true,
          tokenName: 'Hydra',
        });
        for (let i = 0; i < tokRep.finalCount; i++) {
          const tokId = nextDynTokenId(state, i);
          const tok = createTokenCardInstance({
            instanceId: tokId,
            controllerId,
            name: 'Hydra',
            power: 0,
            toughness: 0,
            colors: ['G'],
            typeLine: 'Token Creature — Hydra',
            turnNumber: state.turnNumber,
          });
          state.cards[tokId] = tok;
          state.zones.battlefield.push(tokId);
          if (xVal > 0) {
            const cRep = applyCounterReplacements(state, tokId, '+1/+1', xVal, 'effect', {
              actingPlayerId: controllerId,
            });
            if (cRep.finalAmount > 0) {
              tok.counters['+1/+1'] = (tok.counters['+1/+1'] ?? 0) + cRep.finalAmount;
            }
          }
          cb.fireTrigger(state, 'etb', { sourceInstanceId: tokId, actorPlayerId: controllerId }, events);
        }
        if (tokRep.finalCount > 0) {
          recordTokensCreatedThisTurn(state, controllerId, tokRep.finalCount);
        }
        events.push(`Zaxara creates ${tokRep.finalCount} 0/0 Hydra token(s) with ${xVal} +1/+1 counter(s).`);
        return true;
      }

      case 'omnath_creation_landfall': {
        // Omnath, Locus of Creation: 1st = gain 4 life, 2nd = add {R}{G}{W}{U}, 3rd = 4 dmg to each opp & their PWs, 4th+ = nothing
        if (!sourceInst) return true;
        const key = `omnath_lf_t${state.turnNumber}`;
        const nth = (parseInt(getInternalTagValue(sourceInst, key) ?? '0', 10) || 0) + 1;
        setInternalTag(sourceInst, key, String(nth));
        if (nth === 1) {
          const lifeRep = applyLifeChangeReplacements(state, controllerId, 4);
          if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
            controller.life += lifeRep.finalDelta;
            recordTurnLifeChange(state, controllerId, lifeRep.finalDelta);
            if (lifeRep.finalDelta > 0) {
              emitTrigger(cb, state, 'gain_life', { actorPlayerId: controllerId, xValue: lifeRep.finalDelta }, events);
            }
          }
          events.push(`Omnath, Locus of Creation (1st landfall): ${controller.name} gains 4 life.`);
        } else if (nth === 2) {
          controller.manaPool.R += 1;
          controller.manaPool.G += 1;
          controller.manaPool.W += 1;
          controller.manaPool.U += 1;
          events.push(`Omnath, Locus of Creation (2nd landfall): ${controller.name} adds {R}{G}{W}{U}.`);
        } else if (nth === 3) {
          for (const opp of state.players) {
            if (opp.id === controllerId || opp.eliminated) continue;
            const dRep = applyDamageReplacements(state, sourceInst.instanceId, { kind: 'player', id: opp.id }, 4, false);
            if (!dRep.prevented && dRep.finalAmount > 0) {
              const lRep = applyLifeChangeReplacements(state, opp.id, -dRep.finalAmount);
              if (!lRep.blocked && lRep.finalDelta !== 0) {
                opp.life += lRep.finalDelta;
                recordTurnLifeChange(state, opp.id, lRep.finalDelta);
                if (lRep.finalDelta < 0) {
                  emitTrigger(cb, state, 'lose_life', { actorPlayerId: opp.id, xValue: Math.abs(lRep.finalDelta) }, events);
                }
              }
            }
          }
          for (const bfId of state.zones.battlefield) {
            const pw = state.cards[bfId];
            if (pw && !isPhasedOut(pw) && pw.controllerId !== controllerId && isPlaneswalker(pw.card)) {
              damagePlaneswalker(state, pw.instanceId, 4, events);
            }
          }
          events.push(`Omnath, Locus of Creation (3rd landfall): deals 4 damage to each opponent and each planeswalker they control.`);
        }
        return true;
      }

      case 'thrakkus_double_dragons': {
        // Thrakkus the Butcher: Double the power of each Dragon you control until end of turn.
        let count = 0;
        for (const bfId of state.zones.battlefield) {
          const c = state.cards[bfId];
          if (!c || isPhasedOut(c) || c.controllerId !== controllerId || !isCreature(c.card)) continue;
          if (!hasSubtype(c.card, 'dragon', state, controllerId)) continue;
          const curPow = Math.max(0, getEffectivePowerToughness(state, bfId)?.power ?? 0);
          c.tempPowerMod += curPow;
          count++;
        }
        events.push(`Thrakkus doubles the power of ${count} Dragon(s) until end of turn.`);
        return true;
      }

      case 'zurgo_stormrender_ltb': {
        // Zurgo Stormrender: If departing creature token was attacking, draw a card; otherwise each opponent loses 1 life.
        if (stackItem.xValue === 1) {
          cb.drawCards(state, controllerId, 1, events);
          events.push(`Zurgo Stormrender: attacking token left battlefield — ${controller.name} draws a card.`);
        } else {
          for (const opp of state.players) {
            if (opp.id === controllerId || opp.eliminated) continue;
            const lRep = applyLifeChangeReplacements(state, opp.id, -1);
            if (!lRep.blocked && lRep.finalDelta !== 0) {
              opp.life += lRep.finalDelta;
              recordTurnLifeChange(state, opp.id, lRep.finalDelta);
              if (lRep.finalDelta < 0) {
                emitTrigger(cb, state, 'lose_life', { actorPlayerId: opp.id, xValue: Math.abs(lRep.finalDelta) }, events);
              }
            }
          }
          events.push(`Zurgo Stormrender: non-attacking token left battlefield — each opponent loses 1 life.`);
        }
        return true;
      }

      case 'master_of_keys_etb': {
        // The Master of Keys: Put X +1/+1 counters on it and mill twice X cards.
        const xVal = Math.max(
          0,
          stackItem.xValue ?? (sourceInst ? parseInt(getInternalTagValue(sourceInst, 'cast_x_value') ?? '0', 10) || 0 : 0)
        );
        if (xVal > 0 && sourceInst && sourceInst.zone === 'battlefield') {
          const cRep = applyCounterReplacements(state, sourceInst.instanceId, '+1/+1', xVal, 'effect', {
            actingPlayerId: controllerId,
          });
          if (cRep.finalAmount > 0) {
            sourceInst.counters['+1/+1'] = (sourceInst.counters['+1/+1'] ?? 0) + cRep.finalAmount;
            emitTrigger(cb, state, 'counters_put', {
              sourceInstanceId: sourceInst.instanceId,
              actorPlayerId: controllerId,
              counterType: '+1/+1',
              counterAmount: cRep.finalAmount,
            }, events);
          }
        }
        const millCount = 2 * xVal;
        let milled = 0;
        for (let i = 0; i < millCount; i++) {
          const topId = state.zones.libraries[controllerId]?.[0];
          if (!topId) break;
          moveCardToZone(state, topId, 'graveyard', { events });
          milled++;
        }
        events.push(`The Master of Keys gets ${xVal} +1/+1 counter(s) and mills ${milled} card(s).`);
        return true;
      }

      case 'wan_shi_tong_etb': {
        // Wan Shi Tong, Librarian: Put X +1/+1 counters on him. Then draw half X cards, rounded down.
        const xVal = Math.max(
          0,
          stackItem.xValue ?? (sourceInst ? parseInt(getInternalTagValue(sourceInst, 'cast_x_value') ?? '0', 10) || 0 : 0)
        );
        if (xVal > 0 && sourceInst && sourceInst.zone === 'battlefield') {
          const cRep = applyCounterReplacements(state, sourceInst.instanceId, '+1/+1', xVal, 'effect', {
            actingPlayerId: controllerId,
          });
          if (cRep.finalAmount > 0) {
            sourceInst.counters['+1/+1'] = (sourceInst.counters['+1/+1'] ?? 0) + cRep.finalAmount;
            emitTrigger(cb, state, 'counters_put', {
              sourceInstanceId: sourceInst.instanceId,
              actorPlayerId: controllerId,
              counterType: '+1/+1',
              counterAmount: cRep.finalAmount,
            }, events);
          }
        }
        const drawCount = Math.floor(xVal / 2);
        if (drawCount > 0) {
          cb.drawCards(state, controllerId, drawCount, events);
        }
        events.push(`Wan Shi Tong gets ${xVal} +1/+1 counter(s) and draws ${drawCount} card(s).`);
        return true;
      }

      case 'saddle_mount': {
        const powerReq = Math.max(1, parseInt(parts[2] ?? '1', 10) || 1);
        if (sourceInst && sourceInst.zone === 'battlefield') {
          const safeId = stackItem.id.replace(/[^a-zA-Z0-9_]/g, '_');
          const paidTagKey = `saddle_cost_paid_${safeId}`;
          if (getInternalTagValue(sourceInst, paidTagKey) === '1') {
            removeInternalTag(sourceInst, paidTagKey);
            setInternalTag(sourceInst, 'saddled_turn', String(state.turnNumber));
            events.push(`${sourceInst.card.name} is saddled until end of turn.`);
            return true;
          }
          const saddleLayerMap = hasActiveLayerEffects(state)
            ? evaluateContinuousEffects(state, { battlefieldOnly: true })
            : null;
          let saddledPower = 0;
          const riders: CardInstance[] = [];
          for (const id of state.zones.battlefield) {
            if (saddledPower >= powerReq) break;
            const c = state.cards[id];
            if (!c || isPhasedOut(c) || c.controllerId !== controllerId || c.tapped || c.instanceId === sourceInst.instanceId) {
              continue;
            }
            if (!(saddleLayerMap?.[id]?.isCreature ?? isActiveCreature(c, state.turnNumber))) continue;
            const pow = Math.max(0, getEffectivePowerToughness(state, id, saddleLayerMap)?.power ?? 0);
            if (pow > 0) {
              riders.push(c);
              saddledPower += pow;
            }
          }
          if (saddledPower >= powerReq) {
            for (const c of riders) c.tapped = true;
            setInternalTag(sourceInst, 'saddled_turn', String(state.turnNumber));
            events.push(`${sourceInst.card.name} is saddled until end of turn (total power ${saddledPower}).`);
          }
        }
        return true;
      }

      case 'flubs_trigger': {
        // Flubs, the Fool: draw a card if you have no cards in hand; otherwise discard a card.
        const hand = state.zones.hands[controllerId] ?? [];
        if (hand.length === 0) {
          cb.drawCards(state, controllerId, 1, events);
          events.push(`${stackItem.cardName}: ${controller.name}'s hand is empty — draws a card.`);
        } else {
          const discId = hand[hand.length - 1];
          if (discId) {
            moveCardToZone(state, discId, 'graveyard', { events });
            emitTrigger(cb, state, 'discard', { sourceInstanceId: discId, actorPlayerId: controllerId }, events);
            events.push(`${stackItem.cardName}: ${controller.name} discards a card.`);
          }
        }
        return true;
      }

      case 'black_panther_mine_vibranium': {
        // Mine Vibranium — Move all +1/+1 counters from target land you control onto target creature.
        // If one or more +1/+1 counters are moved this way, you gain that much life and draw a card.
        const bf = state.zones.battlefield;
        const bpLm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const explicitCardRefs = stackItem.targets.filter(
          (t): t is Extract<TargetRef, { type: 'card' }> => t.type === 'card'
        );
        let targetLand: CardInstance | null = null;
        let targetCrea: CardInstance | null = null;
        if (explicitCardRefs.length > 0) {
          // Explicit targets provided: enforce Shroud/Hexproof (`canTargetPermanent`) and NEVER silently retarget!
          const landRef = explicitCardRefs[0];
          const candLand = state.cards[landRef.instanceId];
          if (
            candLand &&
            candLand.zone === 'battlefield' &&
            !isPhasedOut(candLand) &&
            candLand.controllerId === controllerId &&
            (bpLm?.[candLand.instanceId]?.isLand ?? isLand(candLand.card)) &&
            canTargetPermanent(state, candLand.instanceId, controllerId, bpLm)
          ) {
            targetLand = candLand;
          }
          if (explicitCardRefs.length >= 2) {
            const creaRef = explicitCardRefs[1];
            const candCrea = state.cards[creaRef.instanceId];
            if (
              candCrea &&
              candCrea.zone === 'battlefield' &&
              !isPhasedOut(candCrea) &&
              (bpLm?.[candCrea.instanceId]?.isCreature ?? isActiveCreature(candCrea, state.turnNumber)) &&
              canTargetPermanent(state, candCrea.instanceId, controllerId, bpLm)
            ) {
              targetCrea = candCrea;
            }
            if (!targetLand || !targetCrea) return true;
          } else {
            // Only 1 explicit card target supplied: must be a legal land; pick a DIFFERENT targetable creature if legal
            if (!targetLand) return true;
            for (const id of bf) {
              if (id === targetLand.instanceId) continue;
              const inst = state.cards[id];
              if (
                inst &&
                !isPhasedOut(inst) &&
                inst.controllerId === controllerId &&
                (bpLm?.[id]?.isCreature ?? isActiveCreature(inst, state.turnNumber)) &&
                canTargetPermanent(state, id, controllerId, bpLm)
              ) {
                targetCrea = inst;
                break;
              }
            }
          }
        } else {
          // Untargeted fallback: prefer a targetable controlled land with +1/+1 counters, then any targetable controlled land
          for (const id of bf) {
            const inst = state.cards[id];
            if (
              inst &&
              !isPhasedOut(inst) &&
              inst.controllerId === controllerId &&
              (bpLm?.[id]?.isLand ?? isLand(inst.card)) &&
              (inst.counters['+1/+1'] ?? 0) > 0 &&
              canTargetPermanent(state, id, controllerId, bpLm)
            ) {
              targetLand = inst;
              break;
            }
          }
          if (!targetLand) {
            for (const id of bf) {
              const inst = state.cards[id];
              if (
                inst &&
                !isPhasedOut(inst) &&
                inst.controllerId === controllerId &&
                (bpLm?.[id]?.isLand ?? isLand(inst.card)) &&
                canTargetPermanent(state, id, controllerId, bpLm)
              ) {
                targetLand = inst;
                break;
              }
            }
          }
          if (targetLand) {
            for (const id of bf) {
              if (id === targetLand.instanceId) continue;
              const inst = state.cards[id];
              if (
                inst &&
                !isPhasedOut(inst) &&
                inst.controllerId === controllerId &&
                (bpLm?.[id]?.isCreature ?? isActiveCreature(inst, state.turnNumber)) &&
                canTargetPermanent(state, id, controllerId, bpLm)
              ) {
                targetCrea = inst;
                break;
              }
            }
          }
        }
        // CR 122.5: Moving counters from a permanent onto ITSELF (e.g. Dryad Arbor / animated land) moves 0 counters!
        if (!targetLand || !targetCrea || targetLand.instanceId === targetCrea.instanceId) return true;
        const moved = Math.max(0, targetLand.counters['+1/+1'] ?? 0);
        if (moved > 0) {
          delete targetLand.counters['+1/+1'];
          applyCountersToPermanent(state, targetCrea, '+1/+1', moved, controllerId, cb, events);
          applyLifeDelta(state, controllerId, moved, events, cb);
          cb.drawCards(state, controllerId, 1, events);
          events.push(
            `${stackItem.cardName} moves ${moved} +1/+1 counter(s) from ${targetLand.card.name} to ${targetCrea.card.name}, gaining ${moved} life and drawing a card.`
          );
        }
        return true;
      }

      case 'scouring_swarm_copy_or_insect': {
        // Scouring Swarm: create a tapped token copy of this creature if 7+ land cards are in your graveyard;
        // otherwise create a tapped 1/1 black Insect creature token with flying.
        const gyLandCount = (state.zones.graveyards[controllerId] ?? []).filter((id) => {
          const c = state.cards[id];
          return Boolean(c && isLand(c.card));
        }).length;
        if (gyLandCount >= 7 && sourceInst) {
          const beforeCount = state.zones.battlefield.length;
          executeTokenCopy(state, controllerId, stackItem, 'self', ['tapped'], events, cb);
          for (let i = beforeCount; i < state.zones.battlefield.length; i++) {
            recordStackAffectedId(stackItem, state.zones.battlefield[i]);
          }
        } else {
          const created = spawnDynamicTokens(
            state,
            controllerId,
            {
              count: 1,
              name: 'Insect',
              power: 1,
              toughness: 1,
              colors: ['B'],
              typeLine: 'Token Creature — Insect',
              keywords: ['Flying'],
              tapped: true,
            },
            events,
            cb
          );
          for (const cid of created) recordStackAffectedId(stackItem, cid);
        }
        return true;
      }

      case 'tevals_judgment_mode': {
        // Teval's Judgment: choose one that hasn't been chosen this turn — Draw a card / Treasure / 2/2 black Zombie Druid.
        const tagHost = sourceInst ?? getStablePlayerTagAnchor(state, controllerId);
        const key = `teval_modes_t${state.turnNumber}`;
        const rawChosen = tagHost ? getInternalTagValue(tagHost, key) ?? '' : '';
        const chosen = new Set(rawChosen ? rawChosen.split(',').filter(Boolean) : []);
        if (!chosen.has('draw')) {
          chosen.add('draw');
          if (tagHost) setInternalTag(tagHost, key, Array.from(chosen).join(','));
          cb.drawCards(state, controllerId, 1, events);
          events.push(`${stackItem.cardName}: ${controller.name} chooses Draw a card.`);
        } else if (!chosen.has('treasure')) {
          chosen.add('treasure');
          if (tagHost) setInternalTag(tagHost, key, Array.from(chosen).join(','));
          const created = spawnDynamicTokens(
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
          for (const cid of created) recordStackAffectedId(stackItem, cid);
          events.push(`${stackItem.cardName}: ${controller.name} chooses Create a Treasure token.`);
        } else if (!chosen.has('zombie_druid')) {
          chosen.add('zombie_druid');
          if (tagHost) setInternalTag(tagHost, key, Array.from(chosen).join(','));
          const created = spawnDynamicTokens(
            state,
            controllerId,
            {
              count: 1,
              name: 'Zombie Druid',
              power: 2,
              toughness: 2,
              colors: ['B'],
              typeLine: 'Token Creature — Zombie Druid',
            },
            events,
            cb
          );
          for (const cid of created) recordStackAffectedId(stackItem, cid);
          events.push(`${stackItem.cardName}: ${controller.name} chooses Create a 2/2 black Zombie Druid token.`);
        }
        return true;
      }

      case 'tuck_graveyard_bottom': {
        // Endurance: up to one target player puts all cards from their graveyard on the bottom of their library in a random order.
        const explicitPlayerRefs = stackItem.targets.filter(
          (t): t is Extract<TargetRef, { type: 'player' }> => t.type === 'player'
        );
        let targetPlayer: PlayerState | undefined;
        if (explicitPlayerRefs.length > 0) {
          targetPlayer = explicitPlayerRefs
            .map((t) =>
              canTargetPlayer(state, t.playerId, controllerId)
                ? state.players.find((p) => p.id === t.playerId && !p.eliminated)
                : undefined
            )
            .find((p): p is PlayerState => Boolean(p));
        } else {
          const opps = state.players
            .filter(
              (p) =>
                p.id !== controllerId &&
                !p.eliminated &&
                canTargetPlayer(state, p.id, controllerId) &&
                (state.zones.graveyards[p.id]?.length ?? 0) > 0
            )
            .sort((a, b) => (state.zones.graveyards[b.id]?.length ?? 0) - (state.zones.graveyards[a.id]?.length ?? 0));
          targetPlayer =
            opps[0] ??
            ((state.zones.graveyards[controllerId]?.length ?? 0) > 0 &&
            canTargetPlayer(state, controllerId, controllerId)
              ? controller
              : undefined);
        }
        if (targetPlayer) {
          const gyIds = [...(state.zones.graveyards[targetPlayer.id] ?? [])];
          if (gyIds.length > 0) {
            const shuffled = shuffleArray(gyIds, state.rngSeed);
            state.rngSeed = shuffled.nextSeed;
            const gyLeaveBatchKeys = new Set<string>();
            for (const cid of shuffled.value) {
              moveCardToZone(state, cid, 'library', {
                position: 'bottom',
                events,
                batchedGyLeaveKeys: gyLeaveBatchKeys,
              });
            }
            events.push(
              `${stackItem.cardName} puts ${gyIds.length} card(s) from ${targetPlayer.name}'s graveyard on the bottom of their library.`
            );
          }
        }
        return true;
      }

      case 'quartzwood_crasher_token': {
        // Quartzwood Crasher: create an X/X green Dinosaur Beast creature token with trample.
        const xAmt = Math.max(1, stackItem.xValue ?? 1);
        const created = spawnDynamicTokens(
          state,
          controllerId,
          {
            count: 1,
            name: 'Dinosaur Beast',
            power: xAmt,
            toughness: xAmt,
            colors: ['G'],
            typeLine: 'Token Creature — Dinosaur Beast',
            keywords: ['Trample'],
          },
          events,
          cb
        );
        for (const cid of created) recordStackAffectedId(stackItem, cid);
        events.push(`${stackItem.cardName} creates a ${xAmt}/${xAmt} green Dinosaur Beast token with trample.`);
        return true;
      }

      case 'druid_class_l3': {
        // Druid Class Level 3: target land you control becomes a creature with haste and P/T = lands you control
        // (applied purely via CR 613 Layers 4 / 6 / 7a from `__pt_equals_own_lands:1`, so Humility / Dress Down / Kutzil all work accurately!).
        const explicitCardRefs = stackItem.targets.filter(
          (t): t is Extract<TargetRef, { type: 'card' }> => t.type === 'card'
        );
        let targetLand: CardInstance | null = null;
        if (explicitCardRefs.length > 0) {
          for (const ref of explicitCardRefs) {
            const inst = state.cards[ref.instanceId];
            if (
              inst &&
              inst.zone === 'battlefield' &&
              !isPhasedOut(inst) &&
              inst.controllerId === controllerId &&
              isLand(inst.card) &&
              canTargetPermanent(state, inst.instanceId, controllerId)
            ) {
              targetLand = inst;
              break;
            }
          }
        } else {
          for (const id of state.zones.battlefield) {
            const inst = state.cards[id];
            if (
              inst &&
              !isPhasedOut(inst) &&
              inst.controllerId === controllerId &&
              isLand(inst.card) &&
              canTargetPermanent(state, inst.instanceId, controllerId)
            ) {
              targetLand = inst;
              break;
            }
          }
        }
        if (targetLand) {
          setInternalTag(targetLand, 'pt_equals_own_lands', '1');
          events.push(
            `${stackItem.cardName} animates ${targetLand.card.name} into a land creature with haste and P/T equal to lands you control.`
          );
        }
        return true;
      }

      case 'jeska_triple_combat_damage': {
        // Jeska, Thrice Reborn (0:): Choose target creature. Until your next turn, if it would deal combat damage to an opponent, triple it.
        // Explicit opponent creature targets are legal (Commander politics!), while untargeted fallback still prefers own creatures.
        const target = findTargetPermanentForFilter(
          state,
          stackItem.targets,
          controllerId,
          stackItem.sourceInstanceId,
          'creature',
          false
        );
        if (target) {
          setInternalTag(target, 'jeska_triple_combat', `${controllerId}:${state.turnNumber}`);
          events.push(
            `${stackItem.cardName} blesses ${target.card.name} to deal triple combat damage to opponents until ${controller.name}'s next turn.`
          );
        }
        return true;
      }

      case 'jeska_minus_x_damage': {
        // Jeska, Thrice Reborn (-X:): Jeska deals X damage to each of up to three targets (creatures, planeswalkers, or players only!).
        const dmg = Math.max(0, stackItem.xValue ?? 0);
        if (dmg <= 0) return true;
        const jeskaLm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const hitPlayers = new Set<string>();
        const hitCards = new Set<string>();
        let hits = 0;
        for (const ref of stackItem.targets) {
          if (hits >= 3) break;
          if (ref.type === 'card' && !hitCards.has(ref.instanceId)) {
            const c = state.cards[ref.instanceId];
            const isCreaOrPw = c
              ? jeskaLm?.[c.instanceId]
                ? jeskaLm[c.instanceId].isCreature || jeskaLm[c.instanceId].isPlaneswalker
                : isActiveCreature(c, state.turnNumber) || isActivePlaneswalker(c)
              : false;
            if (
              c &&
              c.zone === 'battlefield' &&
              !isPhasedOut(c) &&
              isCreaOrPw &&
              canTargetPermanent(state, c.instanceId, controllerId, jeskaLm)
            ) {
              hitCards.add(c.instanceId);
              dealDamageToCreatureOrPlaneswalker(state, stackItem.sourceInstanceId, controllerId, c, dmg, events, cb);
              hits++;
            }
          } else if (ref.type === 'player' && !hitPlayers.has(ref.playerId)) {
            const p = canTargetPlayer(state, ref.playerId, controllerId, jeskaLm)
              ? state.players.find((pl) => pl.id === ref.playerId && !pl.eliminated)
              : undefined;
            if (p) {
              hitPlayers.add(p.id);
              dealDamageToPlayer(state, stackItem.sourceInstanceId, controllerId, p, dmg, events, cb);
              hits++;
            }
          }
        }
        if (stackItem.targets.length === 0) {
          for (const opp of state.players) {
            if (hits >= 3) break;
            if (opp.id !== controllerId && !opp.eliminated && canTargetPlayer(state, opp.id, controllerId, jeskaLm)) {
              dealDamageToPlayer(state, stackItem.sourceInstanceId, controllerId, opp, dmg, events, cb);
              hits++;
            }
          }
        }
        return true;
      }

      case 'mirri_attack_restrict': {
        // Mirri, Weatherlight Duelist: store durable combat blocker restriction on player anchor (survives Mirri dying!)
        const anchor = getStablePlayerTagAnchor(state, controllerId) ?? sourceInst;
        if (anchor) {
          setInternalTag(anchor, 'mirri_single_blocker_turn', `${state.turnNumber}:${controllerId}`);
        }
        if (sourceInst && sourceInst.zone === 'battlefield') {
          setInternalTag(sourceInst, 'mirri_single_blocker_turn', `${state.turnNumber}:${controllerId}`);
        }
        events.push(`Mirri, Weatherlight Duelist restricts each opponent to at most one blocker this combat.`);
        return true;
      }

      case 'echo_upkeep': {
        // Echo (Deranged Hermit): On your next upkeep after entering, pay echo cost or sacrifice it.
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        if (getInternalTagValue(sourceInst, 'echo_pending') !== '1') return true;
        removeInternalTag(sourceInst, 'echo_pending');
        const echoCostStr = parts[2] ?? '{3}{G}{G}';
        const cost = parseManaCost(echoCostStr);
        const paidDirect = payManaFromPoolForContext(state, controller, cost, 0, 0, null, null, null);
        if (paidDirect) {
          controller.manaPool = paidDirect;
          events.push(`${controller.name} pays ${echoCostStr} for ${sourceInst.card.name}'s Echo.`);
          return true;
        }
        const plan = computeAutoTapPlan(state, controllerId, cost);
        if (plan) {
          applyDynamicAutoTapPlan(state, controller, plan.taps, events, cb);
          const after = payManaFromPoolForContext(state, controller, cost, 0, 0, null, null, null);
          if (after) {
            controller.manaPool = after;
            events.push(`${controller.name} pays ${echoCostStr} for ${sourceInst.card.name}'s Echo.`);
            return true;
          }
        }
        moveCardToZone(state, sourceInst.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl) =>
            cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
        });
        emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: sourceInst.instanceId, actorPlayerId: controllerId }, events);
        events.push(`${sourceInst.card.name} is sacrificed (Echo unpaid).`);
        return true;
      }

      case 'progenitor_mimic_upkeep': {
        // Progenitor Mimic: At your upkeep, if this creature isn't a token, create a token that's a copy of this creature.
        if (!sourceInst || sourceInst.zone !== 'battlefield' || sourceInst.isToken) return true;
        const copyFake: StackItem = { ...stackItem, targets: [{ type: 'card', instanceId: sourceInst.instanceId }] };
        executeTokenCopy(state, controllerId, copyFake, 'self', [], events, cb);
        return true;
      }

      case 'vesuvan_doppelganger_upkeep': {
        // Vesuvan Doppelganger: At your upkeep, you may have it become a copy of best creature on BF (except retains blue).
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const best = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && c.instanceId !== sourceInst.instanceId && !isPhasedOut(c) && !c.faceDown && isInstanceEffectiveCreature(state, c)))
          .sort((a, b) => (getEffectivePowerToughness(state, b.instanceId)?.power ?? 0) - (getEffectivePowerToughness(state, a.instanceId)?.power ?? 0))[0];
        if (best) {
          const bestIsClone = (best.counters?.['__sakashima_clone_active'] ?? 0) > 0;
          const pt = getEffectivePowerToughness(state, best.instanceId);
          const bestPowStr = bestIsClone ? getInternalTagValue(best, 'sakashima_copy_pow') : null;
          const bestTghStr = bestIsClone ? getInternalTagValue(best, 'sakashima_copy_tgh') : null;
          const p =
            bestPowStr !== null && !Number.isNaN(parseInt(bestPowStr, 10))
              ? parseInt(bestPowStr, 10)
              : (pt?.basePower ?? pt?.power ?? parseStatNumber(best.card.power));
          const t =
            bestTghStr !== null && !Number.isNaN(parseInt(bestTghStr, 10))
              ? parseInt(bestTghStr, 10)
              : (pt?.baseToughness ?? pt?.toughness ?? parseStatNumber(best.card.toughness));
          const copiedName = (bestIsClone ? getInternalTagValue(best, 'sakashima_copy_name') : null) ?? best.card.name;
          const copiedType =
            (bestIsClone ? getInternalTagValue(best, 'sakashima_copy_type') : null) ?? getEffectiveFaceData(best).typeLine;
          const copiedLeg = bestIsClone
            ? (getInternalTagValue(best, 'sakashima_copy_legendary') ?? (copiedType.toLowerCase().includes('legendary') ? '1' : '0'))
            : (isLegendary(best.card) ? '1' : '0');
          const copiedKws = bestIsClone
            ? (getInternalTagValue(best, 'sakashima_copy_kws') ?? '').split('|').map((s) => s.trim()).filter(Boolean)
            : best.card.keywords;
          sourceInst.counters['__sakashima_clone_active'] = 1;
          setInternalTag(sourceInst, 'sakashima_copy_pow', String(p));
          setInternalTag(sourceInst, 'sakashima_copy_tgh', String(t));
          setInternalTag(sourceInst, 'sakashima_copy_name', copiedName);
          setInternalTag(sourceInst, 'sakashima_copy_type', copiedType);
          setInternalTag(sourceInst, 'sakashima_copy_legendary', copiedLeg);
          setInternalTag(sourceInst, 'sakashima_copy_source_id', (bestIsClone ? getInternalTagValue(best, 'sakashima_copy_source_id') : null) ?? best.instanceId);
          if (copiedKws.length > 0) {
            setInternalTag(sourceInst, 'sakashima_copy_kws', copiedKws.join('|'));
          } else {
            removeInternalTag(sourceInst, 'sakashima_copy_kws');
          }
          events.push(`Vesuvan Doppelganger copies ${copiedName} (${p}/${t}).`);
        }
        return true;
      }

      case 'eldrazi_monument_upkeep': {
        // Eldrazi Monument: At your upkeep, sacrifice a creature. If you can't, sacrifice Eldrazi Monument.
        const ownCreas = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)))
          .sort((a, b) => (a.isToken ? 0 : 1) - (b.isToken ? 0 : 1) || a.card.cmc - b.card.cmc);
        if (ownCreas.length > 0) {
          const vic = ownCreas[0];
          moveCardToZone(state, vic.instanceId, 'graveyard', {
            events,
            onDied: (deadId, deadCtrl) =>
              cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
          });
          emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: vic.instanceId, actorPlayerId: controllerId }, events);
          events.push(`Eldrazi Monument: ${controller.name} sacrifices ${vic.card.name}.`);
        } else if (sourceInst && sourceInst.zone === 'battlefield') {
          moveCardToZone(state, sourceInst.instanceId, 'graveyard', { events });
          emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: sourceInst.instanceId, actorPlayerId: controllerId }, events);
          events.push(`Eldrazi Monument: no creature to sacrifice — Eldrazi Monument is sacrificed.`);
        }
        return true;
      }

      case 'goreclaw_attack': {
        // Goreclaw, Terror of Qal Sisma: Whenever Goreclaw attacks, each creature you control with power 4 or greater gets +1/+1 and gains trample until EOT.
        let count = 0;
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.controllerId !== controllerId || !isInstanceEffectiveCreature(state, c)) continue;
          const pt = getEffectivePowerToughness(state, id);
          if ((pt?.power ?? 0) >= 4) {
            c.tempPowerMod += 1;
            c.tempToughnessMod += 1;
            c.tempGrantedKeywords = Array.from(new Set([...(c.tempGrantedKeywords ?? []), 'Trample']));
            count++;
          }
        }
        events.push(`Goreclaw buffs ${count} creature(s) with power 4+ (+1/+1 and Trample until EOT).`);
        return true;
      }

      case 'swarmyard_regen': {
        // Swarmyard: {T}: Regenerate target Insect, Rat, Spider, or Squirrel.
        const isCritter = (c: CardInstance) =>
          hasSubtype(c.card, 'insect', state, c.controllerId) ||
          hasSubtype(c.card, 'rat', state, c.controllerId) ||
          hasSubtype(c.card, 'spider', state, c.controllerId) ||
          hasSubtype(c.card, 'squirrel', state, c.controllerId);
        const target =
          stackItem.targets
            .filter((t): t is { type: 'card'; instanceId: string } => t.type === 'card')
            .map((t) => state.cards[t.instanceId])
            .find((c) => c && c.zone === 'battlefield' && !isPhasedOut(c) && isCritter(c)) ??
          state.zones.battlefield
            .map((id) => state.cards[id])
            .find((c) => c && !isPhasedOut(c) && c.controllerId === controllerId && isCritter(c));
        if (target) {
          target.tempGrantedKeywords = Array.from(new Set([...(target.tempGrantedKeywords ?? []), 'Indestructible']));
          target.counters['__temp_kw_turn'] = state.turnNumber;
          target.counters['__temp_kw_seq'] = state.actionSequence;
          events.push(`Swarmyard regenerates ${target.card.name}.`);
        }
        return true;
      }

      case 'ancient_adamantoise_dies': {
        // Ancient Adamantoise: When it dies, exile it from graveyard and create ten tapped Treasure tokens.
        const selfCard = state.cards[stackItem.sourceInstanceId];
        if (selfCard && selfCard.zone === 'graveyard') {
          moveCardToZone(state, selfCard.instanceId, 'exile', { events });
        }
        spawnDynamicTokens(
          state,
          controllerId,
          {
            count: 10,
            name: 'Treasure',
            power: 0,
            toughness: 0,
            colors: [],
            typeLine: 'Token Artifact — Treasure',
            tapped: true,
          },
          events,
          cb
        );
        events.push(`Ancient Adamantoise is exiled and creates ten tapped Treasure tokens.`);
        return true;
      }

      case 'elenda_azor_attack': {
        // Elenda and Azor: "Whenever Elenda and Azor attacks, you may pay {X}{W}{U}{B}. If you do, draw X cards."
        const libLen = (state.zones.libraries[controllerId] ?? []).length;
        const maxDrawCap = Math.min(10, Math.max(0, libLen - 1));
        const baseCost = parseManaCost('{X}{W}{U}{B}');
        let chosenX = 0;
        for (let tryX = maxDrawCap; tryX >= 1; tryX--) {
          if (computeAutoTapPlan(state, controllerId, baseCost, 0, tryX) !== null) {
            chosenX = tryX;
            break;
          }
        }
        if (chosenX >= 1 && tryPayManaWithAutoTap(state, controller, baseCost, 0, chosenX, events, cb)) {
          cb.drawCards(state, controllerId, chosenX, events);
          const msg = `${controller.name} pays {${chosenX}}{W}{U}{B} for ${stackItem.cardName} and draws ${chosenX} card(s).`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        } else {
          const msg = `${controller.name} declines or cannot pay {X}{W}{U}{B} for ${stackItem.cardName}.`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        }
        return true;
      }

      case 'enduring_return_enchantment': {
        // Enduring Curiosity / Innocence / Vitality / Tenacity: return self from graveyard as noncreature Enchantment!
        const selfCard = state.cards[stackItem.sourceInstanceId];
        if (!selfCard || selfCard.zone !== 'graveyard') return true;
        if (getInternalTagValue(selfCard, 'died_as_enchantment_only') === '1') {
          removeInternalTag(selfCard, 'died_as_enchantment_only');
          return true;
        }
        moveCardToZone(state, selfCard.instanceId, 'battlefield', {
          toOwnerId: selfCard.ownerId,
          events,
        });
        if (state.cards[selfCard.instanceId]?.zone === 'battlefield') {
          setInternalTag(selfCard, 'not_a_creature', '1');
          setInternalTag(selfCard, 'enduring_noncreature_enchantment', '1');
          setInternalTag(selfCard, 'enduring_enchantment_only', '1');
          events.push(`${selfCard.card.name} returns to the battlefield as an enchantment (not a creature).`);
        }
        return true;
      }

      case 'gisa_upkeep_return': {
        // Gisa, Glorious Resurrector: put all creature cards exiled with THIS Gisa object (matching ETB epoch!) onto battlefield with decayed
        if (!sourceInst) return true;
        const expectedGisaTag = `${sourceInst.instanceId}@${getInternalTagValue(sourceInst, 'gisa_epoch') ?? '0'}`;
        const gisaIds = state.zones.exile.filter((eid) => {
          const ec = state.cards[eid];
          return Boolean(ec && isCreature(ec.card) && getInternalTagValue(ec, 'exiled_by_gisa') === expectedGisaTag);
        });
        for (const eid of gisaIds) {
          const ec = state.cards[eid];
          if (!ec) continue;
          removeInternalTag(ec, 'exiled_by_gisa');
          moveCardToZone(state, eid, 'battlefield', {
            toOwnerId: controllerId,
            events,
            onEnteredBattlefield: (entId) =>
              cb.fireTrigger(state, 'etb', { sourceInstanceId: entId, actorPlayerId: controllerId }, events),
          });
          if (ec.zone === 'battlefield') {
            ec.grantedKeywords = Array.from(new Set([...(ec.grantedKeywords ?? []), 'Decayed']));
          }
        }
        if (gisaIds.length > 0) events.push(`Gisa, Glorious Resurrector returns ${gisaIds.length} creature(s) with decayed.`);
        return true;
      }

      case 'solitary_upkeep': {
        // Solitary Confinement: sacrifice unless you discard a card
        const hand = state.zones.hands[controllerId] ?? [];
        if (hand.length > 0) {
          const discId = hand[hand.length - 1];
          moveCardToZone(state, discId, 'graveyard', { events });
          emitTrigger(cb, state, 'discard', { sourceInstanceId: discId, actorPlayerId: controllerId }, events);
          events.push(`${controller.name} discards a card for Solitary Confinement.`);
        } else if (sourceInst && sourceInst.zone === 'battlefield') {
          moveCardToZone(state, sourceInst.instanceId, 'graveyard', { events });
          events.push(`Solitary Confinement is sacrificed (empty hand).`);
        }
        return true;
      }

      case 'sac_self': {
        if (sourceInst && sourceInst.zone === 'battlefield') {
          moveCardToZone(state, sourceInst.instanceId, 'graveyard', {
            events,
            onDied: (deadId, deadCtrl) =>
              cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
          });
          emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: sourceInst.instanceId, actorPlayerId: controllerId }, events);
        }
        return true;
      }

      case 'berserk': {
        const tgt = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'creature', false);
        if (tgt) {
          const pt = getEffectivePowerToughness(state, tgt.instanceId);
          const bonus = Math.max(0, pt?.power ?? 0);
          tgt.tempPowerMod += bonus;
          tgt.tempGrantedKeywords = Array.from(new Set([...(tgt.tempGrantedKeywords ?? []), 'Trample']));
          setInternalTag(tgt, 'berserk_destroy_turn', String(state.turnNumber));
          events.push(`Berserk gives ${tgt.card.name} +${bonus}/+0 and trample until end of turn.`);
        }
        return true;
      }

      case 'bucknards_purse': {
        const step = nextInt(state.rngSeed, 4);
        state.rngSeed = step.nextSeed;
        const roll = step.value + 1;
        spawnDynamicTokens(
          state,
          controllerId,
          { count: roll, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' },
          events,
          cb
        );
        if (sourceInst && sourceInst.zone === 'battlefield') {
          const alive = state.players.filter((p) => !p.eliminated);
          const idx = alive.findIndex((p) => p.id === controllerId);
          if (alive.length > 1 && idx !== -1) {
            const rightPlayer = alive[(idx + alive.length - 1) % alive.length];
            sourceInst.controllerId = rightPlayer.id;
            events.push(`Bucknard's Everfull Purse rolls ${roll} (${roll} Treasures) and passes to ${rightPlayer.name}.`);
          }
        }
        return true;
      }

      case 'cauldron_of_souls': {
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card) && !c.isToken) {
            setInternalTag(c, 'persist_eot', '1');
            c.tempGrantedKeywords = Array.from(new Set([...(c.tempGrantedKeywords ?? []), 'Persist']));
          }
        }
        events.push(`Cauldron of Souls grants Persist until end of turn to ${controller.name}'s creatures.`);
        return true;
      }

      case 'comeuppance': {
        const anchor = getStablePlayerTagAnchor(state, controllerId) ?? sourceInst;
        if (anchor) setInternalTag(anchor, 'comeuppance_turn', `${controllerId}@${state.turnNumber}`);
        events.push(`Comeuppance prevents and reflects opposing damage this turn.`);
        return true;
      }

      case 'cone_of_cold': {
        const step = nextInt(state.rngSeed, 20);
        state.rngSeed = step.nextSeed;
        const roll = step.value + 1;
        const lm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.controllerId === controllerId) continue;
          const isCrea = lm?.[id] ? lm[id].isCreature : isActiveCreature(c, state.turnNumber);
          if (!isCrea) continue;
          c.tapped = true;
          if (roll >= 10) {
            c.cantUntapNextUntap = true;
            setInternalTag(c, 'dont_untap_next_turn', '1');
          }
        }
        if (roll === 20) {
          // Real Scryfall Oracle for roll 20: "Until your next turn, creatures your opponents control enter tapped."
          const anchor = getStablePlayerTagAnchor(state, controllerId) ?? sourceInst;
          if (anchor) setInternalTag(anchor, 'cone_of_cold_tapped_until', controllerId);
        }
        events.push(
          `Cone of Cold rolls ${roll} and taps all opposing creatures${roll >= 10 ? ' (frozen next untap)' : ''}${roll === 20 ? ' (opposing creatures enter tapped until your next turn)' : ''}.`
        );
        return true;
      }

      case 'dingus_staff': {
        // Whenever a creature dies, deal 2 damage to THAT creature's controller (never falling back to wrong player!)
        const explicitRef = stackItem.targets.find((t) => t.type === 'player');
        const targetPlayer =
          explicitRef && explicitRef.type === 'player'
            ? state.players.find((p) => p.id === explicitRef.playerId && !p.eliminated)
            : findTargetPlayer(state, stackItem.targets, controllerId, false);
        if (targetPlayer) {
          dealDamageToPlayer(state, stackItem.sourceInstanceId, controllerId, targetPlayer, 2, events, cb);
        }
        return true;
      }

      case 'distorting_lens': {
        const tgt = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'permanent', true);
        if (tgt) {
          setInternalTag(tgt, 'color_override_eot', `U@${state.turnNumber}`);
          setInternalTag(tgt, 'distorting_lens_color', `U@${state.turnNumber}`);
          events.push(`Distorting Lens changes ${tgt.card.name}'s color until end of turn.`);
        }
        return true;
      }

      case 'dragonclaw_strike': {
        const own = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'own_creature', false);
        if (own) {
          const pt = getEffectivePowerToughness(state, own.instanceId);
          own.tempPowerMod += Math.max(0, pt?.power ?? 0);
          own.tempToughnessMod += Math.max(0, pt?.toughness ?? 0);
          const opp = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'opp_creature', true);
          if (opp) {
            const ownPt2 = getEffectivePowerToughness(state, own.instanceId);
            const oppPt = getEffectivePowerToughness(state, opp.instanceId);
            const ownPow = Math.max(0, ownPt2?.power ?? 0);
            const oppPow = Math.max(0, oppPt?.power ?? 0);
            if (ownPow > 0) {
              opp.damageMarked += ownPow;
              recordCreatureDamagedBySource(state, opp, own.instanceId);
            }
            if (oppPow > 0) {
              own.damageMarked += oppPow;
              recordCreatureDamagedBySource(state, own, opp.instanceId);
            }
            events.push(`Dragonclaw Strike doubles ${own.card.name} and fights ${opp.card.name}.`);
          }
        }
        return true;
      }

      case 'engulf_the_shore': {
        const lm = evaluateContinuousEffects(state, { battlefieldOnly: true });
        const islands = state.zones.battlefield.filter((id) => {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.controllerId !== controllerId) return false;
          const comp = lm[id];
          if (comp) return comp.subtypes.some((s) => s.toLowerCase() === 'island');
          return !c.faceDown && c.card.typeLine.toLowerCase().includes('island');
        }).length;
        for (const id of [...state.zones.battlefield]) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c)) continue;
          const isCrea = lm[id] ? lm[id].isCreature : isActiveCreature(c, state.turnNumber);
          if (!isCrea) continue;
          const pt = getEffectivePowerToughness(state, id, lm);
          if (pt && pt.toughness <= islands) {
            moveCardToZone(state, id, 'hand', { events });
          }
        }
        events.push(`Engulf the Shore bounces all creatures with toughness ${islands} or less.`);
        return true;
      }

      case 'evra_exchange': {
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const pt = getEffectivePowerToughness(state, sourceInst.instanceId);
        const curPow = pt?.power ?? 4;
        const curLife = controller.life;
        const delta = curPow - curLife;
        const rep = applyLifeChangeReplacements(state, controllerId, delta);
        if (!rep.blocked) {
          controller.life += rep.finalDelta;
          recordTurnLifeChange(state, controllerId, rep.finalDelta);
          sourceInst.powerMod += curLife - curPow;
          events.push(`Evra, Halcyon Witness exchanges ${controller.name}'s life (${curLife}) with Evra's power (${curPow}).`);
        }
        return true;
      }

      case 'eyeblight_massacre': {
        const lm = evaluateContinuousEffects(state, { battlefieldOnly: true });
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c)) continue;
          const comp = lm[id];
          const isCrea = comp ? comp.isCreature : isActiveCreature(c, state.turnNumber);
          if (!isCrea) continue;
          const isElf = comp
            ? comp.subtypes.some((s) => s.toLowerCase() === 'elf') ||
              comp.keywords.some((k) => k.toLowerCase() === 'changeling')
            : hasSubtype(c.card, 'elf', state, c.controllerId);
          if (isElf) continue;
          c.tempPowerMod -= 2;
          c.tempToughnessMod -= 2;
        }
        events.push(`Eyeblight Massacre gives all non-Elf creatures -2/-2 until end of turn.`);
        return true;
      }

      case 'felidar_sovereign': {
        if (controller.life >= 40 && !playerCantWinGame(state, controllerId)) {
          state.status = 'finished';
          state.winnerId = controllerId;
          state.winnerIds = [controllerId];
          events.push(`${controller.name} wins the game with Felidar Sovereign (${controller.life} life)!`);
        }
        return true;
      }

      case 'filter_out': {
        const lm = evaluateContinuousEffects(state, { battlefieldOnly: true });
        for (const id of [...state.zones.battlefield]) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c)) continue;
          const comp = lm[id];
          const isCrea = comp ? comp.isCreature : isActiveCreature(c, state.turnNumber);
          const isLnd = comp ? comp.isLand : (!c.faceDown && isLand(c.card));
          if (isCrea || isLnd) continue;
          moveCardToZone(state, id, 'hand', { events });
        }
        events.push(`Filter Out returns all noncreature, nonland permanents to their owners' hands.`);
        return true;
      }

      case 'galadhrim_ambush': {
        const atkCount = state.combat.attackers.length;
        if (atkCount > 0) {
          spawnDynamicTokens(
            state,
            controllerId,
            { count: atkCount, name: 'Elf Warrior', power: 1, toughness: 1, colors: ['G'], typeLine: 'Token Creature — Elf Warrior' },
            events,
            cb
          );
        }
        const anchor = getStablePlayerTagAnchor(state, controllerId) ?? sourceInst;
        if (anchor) setInternalTag(anchor, 'galadhrim_ambush_turn', `${controllerId}@${state.turnNumber}`);
        events.push(`Galadhrim Ambush creates ${atkCount} Elf Warrior token(s) and prevents non-Elf combat damage this turn.`);
        return true;
      }

      case 'giant_opportunity': {
        const foods = state.zones.battlefield.filter((id) => {
          const c = state.cards[id];
          return Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && c.card.typeLine.toLowerCase().includes('food'));
        });
        if (foods.length >= 2) {
          for (const fid of foods.slice(0, 2)) {
            moveCardToZone(state, fid, 'graveyard', { events });
            emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: fid, actorPlayerId: controllerId }, events);
          }
          spawnDynamicTokens(
            state,
            controllerId,
            { count: 1, name: 'Giant', power: 7, toughness: 7, colors: ['G'], typeLine: 'Token Creature — Giant' },
            events,
            cb
          );
        } else {
          spawnDynamicTokens(
            state,
            controllerId,
            { count: 3, name: 'Food', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Food' },
            events,
            cb
          );
        }
        return true;
      }

      case 'excava_reanimate': {
        // Excava, the Risen Past: Return up to one artifact, creature, or non-Aura enchantment card with MV <= 3
        // from your graveyard to the battlefield with a finality counter on it; it's a 1/1 Spirit creature with flying.
        const gy = [...(state.zones.graveyards[controllerId] ?? [])].reverse();
        const isEligible = (c: CardInstance): boolean =>
          c.card.cmc <= 3 &&
          (isArtifact(c.card) || isCreature(c.card) || (isEnchantment(c.card) && !isAura(c.card)));
        let chosenId: string | undefined;
        const hasExplicitTarget = stackItem.targets.some((t) => t.type === 'card');
        for (const ref of stackItem.targets) {
          if (ref.type !== 'card') continue;
          const c = state.cards[ref.instanceId];
          if (c && c.zone === 'graveyard' && c.ownerId === controllerId && isEligible(c)) {
            chosenId = c.instanceId;
            break;
          }
        }
        if (!chosenId && !hasExplicitTarget) {
          chosenId = gy.find((id) => {
            const c = state.cards[id];
            return Boolean(c && isEligible(c));
          });
        }
        if (chosenId && state.cards[chosenId]) {
          const chosen = state.cards[chosenId];
          chosen.controllerId = controllerId;
          const enterTapped = evaluateEnteredTapped(state, chosenId).entersTapped;
          moveCardToZone(state, chosenId, 'battlefield', {
            toOwnerId: controllerId,
            tapped: enterTapped,
            events,
            onEnteredBattlefield: (enteredId) => {
              const perm = state.cards[enteredId];
              if (perm) {
                perm.counters['finality'] = (perm.counters['finality'] ?? 0) + 1;
                perm.basePowerOverride = 1;
                perm.baseToughnessOverride = 1;
                perm.grantedKeywords = Array.from(new Set([...(perm.grantedKeywords ?? []), 'Flying']));
                setInternalTag(perm, 'granted_subtypes', 'Spirit');
              }
              cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
            },
          });
          const msg = `${stackItem.cardName} returns ${chosen.card.name} from graveyard as a 1/1 Spirit with flying and a finality counter.`;
          events.push(msg);
          appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: chosen.card.name });
        } else {
          const msg = `${stackItem.cardName} finds no eligible MV <= 3 artifact, creature, or non-Aura enchantment in graveyard.`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        }
        return true;
      }

      case 'gisela_meld_check': {
        if (!sourceInst || sourceInst.zone !== 'battlefield' || sourceInst.ownerId !== controllerId) return true;
        const bruna = state.zones.battlefield
          .map((id) => state.cards[id])
          .find(
            (c): c is CardInstance =>
              Boolean(
                c &&
                  !isPhasedOut(c) &&
                  c.controllerId === controllerId &&
                  c.ownerId === controllerId &&
                  c.card.name.trim().toLowerCase() === 'bruna, the fading light'
              )
          );
        if (!bruna) return true;
        moveCardToZone(state, sourceInst.instanceId, 'exile', { events });
        moveCardToZone(state, bruna.instanceId, 'exile', { events });
        spawnDynamicTokens(
          state,
          controllerId,
          {
            count: 1,
            name: 'Brisela, Voice of Nightmares',
            power: 9,
            toughness: 10,
            colors: [],
            typeLine: 'Legendary Creature — Eldrazi Angel',
            keywords: ['Flying', 'First strike', 'Vigilance', 'Lifelink'],
          },
          events,
          cb
        );
        events.push(`Gisela and Bruna meld into Brisela, Voice of Nightmares (9/10)!`);
        return true;
      }

      case 'glaring_spotlight_sac': {
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)) {
            c.tempGrantedKeywords = Array.from(new Set([...(c.tempGrantedKeywords ?? []), 'Hexproof', 'Unblockable']));
            setInternalTag(c, 'unblockable_eot', '1');
          }
        }
        events.push(`Glaring Spotlight grants creatures you control hexproof and unblockable until end of turn.`);
        return true;
      }

      case 'gogo_copy_ability':
      case 'kirol_copy_trigger': {
        if (cmd === 'gogo_copy_ability' && (stackItem.xValue ?? 0) <= 0) {
          events.push("Gogo, Master of Mimicry: X can't be 0.");
          return true;
        }
        const copies = cmd === 'gogo_copy_ability' ? Math.max(1, stackItem.xValue ?? 1) : 1;
        const isGogoSelfAbility = (s: StackItem): boolean =>
          Boolean(
            s.compiledEffects?.some((e) =>
              e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:gogo_copy_ability')
            )
          );
        const explicitStackRef = stackItem.targets.find((t) => t.type === 'stack');
        const targetItem =
          explicitStackRef && explicitStackRef.type === 'stack'
            ? state.stack.find(
                (s) =>
                  s.id === explicitStackRef.stackItemId &&
                  s.id !== stackItem.id &&
                  s.controllerId === controllerId &&
                  !isGogoSelfAbility(s) &&
                  (cmd === 'kirol_copy_trigger' ? s.kind === 'triggered_ability' : s.kind !== 'spell')
              )
            : [...state.stack]
                .reverse()
                .find(
                  (s) =>
                    s.id !== stackItem.id &&
                    s.controllerId === controllerId &&
                    !isGogoSelfAbility(s) &&
                    (cmd === 'kirol_copy_trigger' ? s.kind === 'triggered_ability' : s.kind !== 'spell')
                );
        if (targetItem) {
          for (let i = 0; i < copies && state.stack.length <= 40; i++) {
            state.stack.push({
              ...targetItem,
              id: `${targetItem.id}_copy_${state.actionSequence}_${i}`,
              isCopy: true,
              targets: targetItem.targets.map((t) => ({ ...t })),
            });
          }
          events.push(`${stackItem.cardName} copies ${targetItem.cardName}'s ability ${copies} time(s).`);
        }
        return true;
      }

      case 'grave_betrayal_return': {
        // Delayed end-step return of THAT EXACT dying opponent nontoken creature (never steals an unrelated GY creature,
        // and fizzles cleanly if the card left the graveyard before resolution or before end step!).
        const deadRef = stackItem.targets.find((t) => t.type === 'card');
        const victim = deadRef && deadRef.type === 'card' ? state.cards[deadRef.instanceId] : undefined;
        if (victim && victim.zone === 'graveyard' && !victim.isToken) {
          setInternalTag(victim, 'grave_betrayal_pending', `${controllerId}@${state.actionSequence}`);
          events.push(`Grave Betrayal will return ${victim.card.name} under ${controller.name}'s control at the beginning of the next end step.`);
        }
        return true;
      }

      case 'high_perfect_morcant_blight': {
        // Each opponent blights 1 (puts a -1/-1 counter on a creature they control)
        for (const opp of state.players) {
          if (opp.id === controllerId || opp.eliminated) continue;
          const oppCrea = state.zones.battlefield
            .map((id) => state.cards[id])
            .find((c): c is CardInstance => Boolean(c && !isPhasedOut(c) && c.controllerId === opp.id && isCreature(c.card)));
          if (oppCrea) {
            applyCountersToPermanent(state, oppCrea, '-1/-1', 1, opp.id);
          }
        }
        return true;
      }

      case 'ilharg_attack': {
        const hand = state.zones.hands[controllerId] ?? [];
        const pick = hand
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && isCreature(c.card)))
          .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
        if (!pick) return true;
        moveCardToZone(state, pick.instanceId, 'battlefield', {
          toOwnerId: controllerId,
          tapped: true,
          events,
          onEnteredBattlefield: (entId) =>
            cb.fireTrigger(state, 'etb', { sourceInstanceId: entId, actorPlayerId: controllerId }, events),
        });
        const ilhargAtk = state.combat.attackers.find((a) => a.attackerId === stackItem.sourceInstanceId);
        if (ilhargAtk && pick.zone === 'battlefield') {
          state.combat.attackers.push({
            attackerId: pick.instanceId,
            defendingPlayerId: ilhargAtk.defendingPlayerId,
            defendingPlaneswalkerId: ilhargAtk.defendingPlaneswalkerId,
            blockerIds: [],
            blocked: false,
          });
        }
        events.push(`Ilharg, the Raze-Boar puts ${pick.card.name} onto the battlefield tapped and attacking.`);
        return true;
      }

      case 'ilharg_dies': {
        const selfCard = state.cards[stackItem.sourceInstanceId];
        if (selfCard && (selfCard.zone === 'graveyard' || selfCard.zone === 'exile')) {
          moveCardToZone(state, selfCard.instanceId, 'library', { toOwnerId: selfCard.ownerId, position: 2, events });
          events.push(`Ilharg, the Raze-Boar is put into its owner's library third from the top.`);
        }
        return true;
      }

      case 'ink_eyes_combat_steal': {
        const damaged = findTargetPlayer(state, stackItem.targets, controllerId, true);
        if (!damaged) return true;
        const gy = state.zones.graveyards[damaged.id] ?? [];
        const pick = gy
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && isCreature(c.card)))
          .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
        if (pick) {
          moveCardToZone(state, pick.instanceId, 'battlefield', {
            toOwnerId: controllerId,
            events,
            onEnteredBattlefield: (entId) =>
              cb.fireTrigger(state, 'etb', { sourceInstanceId: entId, actorPlayerId: controllerId }, events),
          });
          events.push(`Ink-Eyes, Servant of Oni returns ${pick.card.name} from ${damaged.name}'s graveyard under ${controller.name}'s control.`);
        }
        return true;
      }

      case 'invert_polarity': {
        const stackRef = stackItem.targets.find((t) => t.type === 'stack');
        const idx =
          stackRef && stackRef.type === 'stack'
            ? state.stack.findIndex((s) => s.id === stackRef.stackItemId)
            : state.stack.findIndex((s) => s.id !== stackItem.id && s.kind === 'spell');
        if (idx < 0) return true;
        const step = nextInt(state.rngSeed, 2);
        state.rngSeed = step.nextSeed;
        if (step.value === 1) {
          state.stack[idx].controllerId = controllerId;
          events.push(`Invert Polarity wins the flip and gains control of ${state.stack[idx].cardName}!`);
        } else {
          executeCounterStackItem(state, controllerId, stackItem, 'spell', events, cb);
        }
        return true;
      }

      case 'iron_maiden_upkeep': {
        const activeP = state.players[state.activePlayerIndex];
        if (!activeP || activeP.id === controllerId || activeP.eliminated) return true;
        const dmg = Math.max(0, (state.zones.hands[activeP.id]?.length ?? 0) - 4);
        if (dmg > 0) {
          const rep = applyDamageReplacements(state, stackItem.sourceInstanceId, { kind: 'player', id: activeP.id }, dmg, false);
          if (!rep.prevented && rep.finalAmount > 0) {
            applyLifeDelta(state, activeP.id, -rep.finalAmount, events, cb);
          }
        }
        return true;
      }

      case 'ivory_tower_upkeep': {
        const gain = Math.max(0, (state.zones.hands[controllerId]?.length ?? 0) - 4);
        if (gain > 0) applyLifeDelta(state, controllerId, gain, events, cb);
        return true;
      }

      case 'jazal_goldmane_pump': {
        const atkIds = state.combat.attackers
          .map((a) => a.attackerId)
          .filter((id) => state.cards[id]?.controllerId === controllerId);
        const x = atkIds.length;
        for (const id of atkIds) {
          const c = state.cards[id];
          if (c) {
            c.tempPowerMod += x;
            c.tempToughnessMod += x;
          }
        }
        events.push(`Jazal Goldmane gives ${x} attacking creature(s) +${x}/+${x} until end of turn.`);
        return true;
      }

      case 'judgment_of_alexander': {
        const anchor = getStablePlayerTagAnchor(state, controllerId) ?? sourceInst;
        if (anchor) setInternalTag(anchor, 'judgment_of_alexander_turn', `${controllerId}@${state.turnNumber}`);
        events.push(`Judgment of Alexander prevents damage from opposing sources this turn.`);
        return true;
      }

      case 'karmic_justice_destroy': {
        // Karmic Justice: destroy target permanent controlled STRICTLY by the opponent whose spell/ability destroyed our noncreature permanent!
        const oppRef = stackItem.targets.find((t) => t.type === 'player');
        const destroyingOppId = oppRef && oppRef.type === 'player' ? oppRef.playerId : null;
        if (!destroyingOppId || destroyingOppId === controllerId) return true;
        const explicitCardRef = stackItem.targets.find((t) => t.type === 'card');
        let targetPerm: CardInstance | undefined;
        if (explicitCardRef && explicitCardRef.type === 'card') {
          const cand = state.cards[explicitCardRef.instanceId];
          if (
            cand &&
            cand.zone === 'battlefield' &&
            !isPhasedOut(cand) &&
            cand.controllerId === destroyingOppId &&
            canTargetPermanent(state, cand.instanceId, controllerId)
          ) {
            targetPerm = cand;
          }
        } else {
          const oppPerms = state.zones.battlefield
            .map((id) => state.cards[id])
            .filter(
              (c): c is CardInstance =>
                Boolean(
                  c &&
                    !isPhasedOut(c) &&
                    c.controllerId === destroyingOppId &&
                    canTargetPermanent(state, c.instanceId, controllerId)
                )
            )
            .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0));
          targetPerm = oppPerms[0];
        }
        if (targetPerm) {
          const kws = getEffectiveKeywords(state, targetPerm.instanceId);
          if (hasKeyword(kws, 'indestructible')) {
            events.push(`${targetPerm.card.name} is indestructible.`);
          } else {
            destroyPermanentsSimultaneously(state, [targetPerm], events, cb, controllerId);
            events.push(`Karmic Justice destroys ${targetPerm.card.name}.`);
          }
        }
        return true;
      }

      case 'kira_counter_first': {
        // Counter ONLY the specific spell/ability that triggered Kira (respecting uncounterable spells!)
        const stackRef = stackItem.targets.find((t) => t.type === 'stack');
        const idx =
          stackRef && stackRef.type === 'stack'
            ? state.stack.findIndex((s) => s.id === stackRef.stackItemId)
            : -1;
        if (idx >= 0) {
          const countered = state.stack[idx];
          if (countered && countered.id !== stackItem.id) {
            const spellOracle = (countered.card?.oracleText ?? '').toLowerCase();
            const isSelfUncounterable =
              countered.kind === 'spell' &&
              (/this\s+spell\s+can't\s+be\s+countered|can't\s+be\s+countered\b/.test(spellOracle));
            const isBoardUncounterable = state.zones.battlefield.some((bid) => {
              const b = state.cards[bid];
              if (!b || isPhasedOut(b) || b.faceDown) return false;
              const bn = b.card.name.trim().toLowerCase();
              if (bn === 'spider-punk') return true;
              if (countered.kind !== 'spell') return false;
              if (bn === 'lier, disciple of the drowned') return true;
              if (b.controllerId !== countered.controllerId) return false;
              if (bn === 'chimil, the inner sun' || bn === 'hexing squelcher') return true;
              if ((bn === 'surrak dragonclaw' || bn === 'frenzied baloth') && countered.card && isCreature(countered.card)) return true;
              if (bn === 'destiny spinner' && countered.card && (isCreature(countered.card) || isEnchantment(countered.card))) return true;
              if (bn === 'allosaurus shepherd' && countered.card && countered.card.colors.includes('G')) return true;
              if (bn === 'thryx, the sudden storm' && countered.card && countered.card.cmc >= 5) return true;
              return false;
            });
            if (isSelfUncounterable || isBoardUncounterable) {
              events.push(`Kira, Great Glass-Spinner cannot counter ${countered.cardName} (can't be countered).`);
              return true;
            }
            const counteredCard = state.cards[countered.sourceInstanceId];
            state.stack.splice(idx, 1);
            if (countered.kind === 'spell' && !countered.isCopy && counteredCard) {
              moveCardToZone(state, countered.sourceInstanceId, 'graveyard', { events });
            } else if (countered.kind === 'spell' && countered.isCopy && counteredCard?.isToken) {
              delete state.cards[countered.sourceInstanceId];
            }
            events.push(`Kira, Great Glass-Spinner counters ${countered.cardName}.`);
            if (countered.kind === 'spell') {
              emitTrigger(
                cb,
                state,
                'cast_spell',
                { actorPlayerId: controllerId, counteredSpell: true, spellCard: counteredCard },
                events
              );
            }
          }
        }
        return true;
      }

      case 'lantern_shuffle': {
        const tgt = findTargetPlayer(state, stackItem.targets, controllerId, true) ?? controller;
        shufflePlayerLibrary(state, tgt.id);
        events.push(`${tgt.name} shuffles their library (Lantern of Insight).`);
        return true;
      }

      case 'legions_to_ashes': {
        const tgt = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'target_opp_nonland', true);
        if (tgt) {
          const tgtName = tgt.card.name;
          const tgtCtrl = tgt.controllerId;
          moveCardToZone(state, tgt.instanceId, 'exile', { events });
          for (const id of [...state.zones.battlefield]) {
            const c = state.cards[id];
            if (c && !isPhasedOut(c) && c.isToken && c.controllerId === tgtCtrl && c.card.name === tgtName) {
              moveCardToZone(state, id, 'exile', { events });
            }
          }
          events.push(`Legions to Ashes exiles ${tgtName} and all matching tokens.`);
        }
        return true;
      }

      case 'lightmine_field_dmg': {
        const atkCount = state.combat.attackers.length;
        if (atkCount > 0) {
          for (const a of state.combat.attackers) {
            const c = state.cards[a.attackerId];
            if (!c || c.zone !== 'battlefield') continue;
            const rep = applyDamageReplacements(state, stackItem.sourceInstanceId, { kind: 'creature', id: c.instanceId }, atkCount, false);
            if (!rep.prevented && rep.finalAmount > 0) {
              c.damageMarked += rep.finalAmount;
            }
          }
          events.push(`Lightmine Field deals ${atkCount} damage to each attacking creature.`);
        }
        return true;
      }

      case 'lightning_stagger': {
        const damaged = findTargetPlayer(state, stackItem.targets, controllerId, true);
        if (damaged) {
          const anchor = getStablePlayerTagAnchor(state, controllerId) ?? sourceInst;
          if (anchor) {
            const entry = `${damaged.id}@${controllerId}`;
            const prev = getInternalTagValue(anchor, 'stagger_double_dmg');
            setInternalTag(anchor, 'stagger_double_dmg', prev ? `${prev},${entry}` : entry);
          }
          events.push(`Lightning, Army of One staggers ${damaged.name} (double damage until ${controller.name}'s next turn).`);
        }
        return true;
      }

      case 'liquimetal_make_artifact': {
        const filter = (stackItem.card?.name.toLowerCase() ?? '').includes('torque') ? 'nonland' : 'permanent';
        const tgt = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, filter, true);
        if (tgt) {
          setInternalTag(tgt, 'liquimetal_artifact_turn', String(state.turnNumber));
          events.push(`${tgt.card.name} becomes an artifact in addition to its other types until end of turn.`);
        }
        return true;
      }

      case 'make_an_example': {
        const lm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const isCreaL4 = (c: CardInstance): boolean => {
          const ch = lm?.[c.instanceId];
          return ch ? ch.isCreature : isActiveCreature(c, state.turnNumber);
        };
        for (const opp of state.players) {
          if (opp.id === controllerId || opp.eliminated) continue;
          const creas = state.zones.battlefield
            .map((id) => state.cards[id])
            .filter((c): c is CardInstance => Boolean(c && !isPhasedOut(c) && c.controllerId === opp.id && isCreaL4(c)))
            .sort((a, b) => (b.faceDown ? 0 : (b.card.cmc ?? 0)) - (a.faceDown ? 0 : (a.card.cmc ?? 0)));
          const sacHalf = creas.slice(0, Math.ceil(creas.length / 2));
          for (const c of sacHalf) {
            moveCardToZone(state, c.instanceId, 'graveyard', {
              events,
              onDied: (deadId, deadCtrl) =>
                cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
            });
            emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: c.instanceId, actorPlayerId: opp.id }, events);
          }
        }
        return true;
      }

      case 'mandate_of_peace': {
        // CR 721.1: End the combat phase — exile all other spells/abilities on the stack, remove all attackers/blockers,
        // clear combat, and advance directly to postcombat main phase!
        const anchor = getStablePlayerTagAnchor(state, controllerId) ?? sourceInst;
        if (anchor) setInternalTag(anchor, 'opps_cant_cast_turn', `${controllerId}@${state.turnNumber}`);
        const remainingStack = state.stack.filter((s) => s.id === stackItem.id);
        for (const s of state.stack) {
          if (s.id === stackItem.id) continue;
          if (s.kind === 'spell' && !s.isCopy && s.sourceInstanceId && state.cards[s.sourceInstanceId]) {
            moveCardToZone(state, s.sourceInstanceId, 'exile', { events });
          } else if (s.kind === 'spell' && s.isCopy && s.sourceInstanceId && state.cards[s.sourceInstanceId]?.isToken) {
            delete state.cards[s.sourceInstanceId];
          }
        }
        state.stack = remainingStack;
        state.combat = { active: false, attackers: [], blockers: [], damageAssigned: false };
        if (
          state.step === 'beginning_of_combat' ||
          state.step === 'declare_attackers' ||
          state.step === 'declare_blockers' ||
          state.step === 'first_strike_damage' ||
          state.step === 'combat_damage' ||
          state.step === 'end_of_combat'
        ) {
          state.step = 'postcombat_main';
          state.phase = 'postcombat_main';
          state.priorityPlayerIndex = state.activePlayerIndex;
          state.passedPriorityPlayerIds = [];
        }
        events.push(`Mandate of Peace ends the combat phase and prevents opponents from casting spells this turn.`);
        return true;
      }

      case 'mazemind_tome_scry':
      case 'mazemind_tome_draw': {
        if (sourceInst && sourceInst.zone === 'battlefield') {
          applyCountersToPermanent(state, sourceInst, 'page', 1, controllerId, cb, events);
          if (cmd === 'mazemind_tome_scry') {
            executeDynamicInternal(state, 'v4:scry:1', stackItem, events, cb, depth + 1);
          } else {
            cb.drawCards(state, controllerId, 1, events);
          }
        }
        return true;
      }

      case 'minds_dilation_exile': {
        const opp = findTargetPlayer(state, stackItem.targets, controllerId, true);
        if (!opp) return true;
        const lib = state.zones.libraries[opp.id] ?? [];
        const topId = lib[0];
        if (!topId) return true;
        const topCard = state.cards[topId];
        moveCardToZone(state, topId, 'exile', { events });
        if (topCard && !isLand(topCard.card)) {
          setInternalTag(topCard, 'free_cast_exile', `${controllerId}@${state.turnNumber}`);
          events.push(`Mind's Dilation exiles ${topCard.card.name} — ${controller.name} may cast it without paying its mana cost.`);
        }
        return true;
      }

      case 'mirror_strike': {
        const tgt = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'creature', true);
        if (tgt) {
          setInternalTag(tgt, 'mirror_strike_turn', `${controllerId}@${state.turnNumber}`);
          events.push(`Mirror Strike redirects ${tgt.card.name}'s unblocked combat damage to its controller.`);
        }
        return true;
      }

      case 'phoenix_down_act': {
        // Choose one — Return target creature card with MV <= 4 from your graveyard to the battlefield tapped;
        // or exile target Skeleton, Spirit, or Zombie.
        const explicitCardRef = stackItem.targets.find((t) => t.type === 'card');
        const explicitCard = explicitCardRef && explicitCardRef.type === 'card' ? state.cards[explicitCardRef.instanceId] : undefined;
        if (explicitCard && explicitCard.zone === 'battlefield') {
          const tl = getActiveFaceTypeLine(explicitCard).toLowerCase();
          if (tl.includes('skeleton') || tl.includes('spirit') || tl.includes('zombie')) {
            moveCardToZone(state, explicitCard.instanceId, 'exile', { events });
            events.push(`Phoenix Down exiles ${explicitCard.card.name}.`);
            return true;
          }
        }
        const gy = state.zones.graveyards[controllerId] ?? [];
        const pick =
          explicitCard && explicitCard.zone === 'graveyard' && explicitCard.ownerId === controllerId && isCreature(explicitCard.card) && (explicitCard.card.cmc ?? 99) <= 4
            ? explicitCard
            : gy
                .map((id) => state.cards[id])
                .filter((c): c is CardInstance => Boolean(c && isCreature(c.card) && (c.card.cmc ?? 99) <= 4))
                .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
        if (pick) {
          moveCardToZone(state, pick.instanceId, 'battlefield', {
            toOwnerId: controllerId,
            tapped: true,
            events,
            onEnteredBattlefield: (entId) =>
              cb.fireTrigger(state, 'etb', { sourceInstanceId: entId, actorPlayerId: controllerId }, events),
          });
          events.push(`Phoenix Down returns ${pick.card.name} from graveyard to the battlefield tapped.`);
        }
        return true;
      }

      case 'polymorphists_jest': {
        const tgtP = findTargetPlayer(state, stackItem.targets, controllerId, true);
        if (tgtP) {
          const lm = hasActiveLayerEffects(state)
            ? evaluateContinuousEffects(state, { battlefieldOnly: true })
            : null;
          for (const id of state.zones.battlefield) {
            const c = state.cards[id];
            const isCreaL4 = c ? (lm?.[id] ? lm[id].isCreature : isActiveCreature(c, state.turnNumber)) : false;
            if (c && !isPhasedOut(c) && c.controllerId === tgtP.id && isCreaL4) {
              setInternalTag(c, 'polymorphists_jest_turn', String(state.turnNumber));
            }
          }
          events.push(`Polymorphist's Jest turns all of ${tgtP.name}'s creatures into 1/1 blue Frogs with no abilities until end of turn.`);
        }
        return true;
      }

      case 'redirect_spell': {
        const tgtItem = [...state.stack].reverse().find((s) => s.id !== stackItem.id && s.kind === 'spell' && s.targets.length > 0);
        if (tgtItem) {
          const opp = state.players.find((p) => p.id !== controllerId && !p.eliminated);
          const firstTgt = tgtItem.targets[0];
          if (firstTgt?.type === 'player' && opp) {
            tgtItem.targets[0] = { type: 'player', playerId: opp.id };
          } else if (firstTgt?.type === 'card') {
            const alt = state.zones.battlefield
              .map((id) => state.cards[id])
              .find((c) => c && !isPhasedOut(c) && c.instanceId !== firstTgt.instanceId && isCreature(c.card) && canTargetPermanent(state, c.instanceId, tgtItem.controllerId));
            if (alt) tgtItem.targets[0] = { type: 'card', instanceId: alt.instanceId };
          }
          events.push(`Redirect changes target of ${tgtItem.cardName}.`);
        }
        return true;
      }

      case 'reins_of_power': {
        const opp = findTargetPlayer(state, stackItem.targets, controllerId, true);
        if (!opp) return true;
        const lm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const isCreaCheck = (c: CardInstance) =>
          lm?.[c.instanceId] ? lm[c.instanceId].isCreature : isActiveCreature(c, state.turnNumber);
        const ownCreas = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && isCreaCheck(c)));
        const oppCreas = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && !isPhasedOut(c) && c.controllerId === opp.id && isCreaCheck(c)));
        for (const c of ownCreas) {
          c.tapped = false;
          c.controllerId = opp.id;
          removePermanentFromCombat(state, c.instanceId);
          setInternalTag(c, 'return_control_eot', controllerId);
          c.tempGrantedKeywords = Array.from(new Set([...(c.tempGrantedKeywords ?? []), 'Haste']));
        }
        for (const c of oppCreas) {
          c.tapped = false;
          c.controllerId = controllerId;
          removePermanentFromCombat(state, c.instanceId);
          setInternalTag(c, 'return_control_eot', opp.id);
          c.tempGrantedKeywords = Array.from(new Set([...(c.tempGrantedKeywords ?? []), 'Haste']));
        }
        events.push(`Reins of Power exchanges control of creatures between ${controller.name} and ${opp.name} until end of turn.`);
        return true;
      }

      case 'role_reversal': {
        const lm = evaluateContinuousEffects(state, { battlefieldOnly: true });
        const sharesPermanentType = (a: CardInstance, b: CardInstance): boolean => {
          const ca = lm[a.instanceId];
          const cbChars = lm[b.instanceId];
          const typesA = ca ? ca.cardTypes : [];
          const typesB = cbChars ? cbChars.cardTypes : [];
          if (typesA.length > 0 && typesB.length > 0) {
            return typesA.some((t) => typesB.includes(t));
          }
          return (
            (isActiveCreature(a, state.turnNumber) && isActiveCreature(b, state.turnNumber)) ||
            (isArtifact(a.card) && isArtifact(b.card)) ||
            (isEnchantment(a.card) && isEnchantment(b.card)) ||
            (isLand(a.card) && isLand(b.card)) ||
            (isActivePlaneswalker(a) && isActivePlaneswalker(b))
          );
        };
        const explicitCards = stackItem.targets
          .filter((t): t is Extract<TargetRef, { type: 'card' }> => t.type === 'card')
          .map((t) => state.cards[t.instanceId])
          .filter((c): c is CardInstance => Boolean(c && c.zone === 'battlefield' && !isPhasedOut(c)));
        let permA: CardInstance | undefined = explicitCards[0];
        let permB: CardInstance | undefined = explicitCards[1];
        if (!permA) {
          permA = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'own_permanent', false) ?? undefined;
        }
        if (permA && !permB) {
          permB = state.zones.battlefield
            .map((id) => state.cards[id])
            .find(
              (c) =>
                c &&
                c.instanceId !== permA!.instanceId &&
                !isPhasedOut(c) &&
                c.controllerId !== permA!.controllerId &&
                canTargetPermanent(state, c.instanceId, controllerId) &&
                sharesPermanentType(permA!, c)
            );
        }
        if (permA && permB && permA.instanceId !== permB.instanceId && permA.controllerId !== permB.controllerId && sharesPermanentType(permA, permB)) {
          const ctrlA = permA.controllerId;
          const ctrlB = permB.controllerId;
          permA.controllerId = ctrlB;
          permB.controllerId = ctrlA;
          if (lm[permA.instanceId]?.isCreature ?? isActiveCreature(permA, state.turnNumber)) {
            permA.summoningSick = true;
          }
          if (lm[permB.instanceId]?.isCreature ?? isActiveCreature(permB, state.turnNumber)) {
            permB.summoningSick = true;
          }
          removePermanentFromCombat(state, permA.instanceId);
          removePermanentFromCombat(state, permB.instanceId);
          events.push(`Role Reversal exchanges control of ${permA.card.name} and ${permB.card.name}.`);
        }
        return true;
      }

      case 'satoru_ninjutsu_look': {
        executeDynamicInternal(state, 'v4:look_top:3:1:any:hand', stackItem, events, cb, depth + 1);
        return true;
      }

      case 'settle_the_wreckage': {
        const explicitPlayerRef = stackItem.targets.find((t) => t.type === 'player');
        const targetPlayerId =
          explicitPlayerRef && explicitPlayerRef.type === 'player'
            ? explicitPlayerRef.playerId
            : state.combat.attackers.length > 0
              ? state.cards[state.combat.attackers[0].attackerId]?.controllerId
              : state.players[state.activePlayerIndex]?.id;
        if (!targetPlayerId) return true;
        const atkIds = state.combat.attackers
          .map((a) => a.attackerId)
          .filter((id) => {
            const c = state.cards[id];
            return Boolean(c && c.zone === 'battlefield' && c.controllerId === targetPlayerId);
          });
        let exiledCount = 0;
        for (const id of atkIds) {
          moveCardToZone(state, id, 'exile', { events });
          exiledCount++;
        }
        if (exiledCount > 0) {
          const lib = state.zones.libraries[targetPlayerId] ?? [];
          let found = 0;
          for (const lid of [...lib]) {
            if (found >= exiledCount) break;
            if (state.cards[lid] && isBasicLand(state.cards[lid].card)) {
              moveCardToZone(state, lid, 'battlefield', { toOwnerId: targetPlayerId, tapped: true, events });
              found++;
            }
          }
          shufflePlayerLibrary(state, targetPlayerId);
        }
        events.push(`Settle the Wreckage exiles ${exiledCount} attacking creature(s).`);
        return true;
      }

      case 'single_combat': {
        const lm = evaluateContinuousEffects(state, { battlefieldOnly: true });
        for (const p of state.players) {
          if (p.eliminated) continue;
          const cands = state.zones.battlefield
            .map((id) => state.cards[id])
            .filter((c): c is CardInstance => {
              if (!c || isPhasedOut(c) || c.controllerId !== p.id) return false;
              const comp = lm[c.instanceId];
              return comp
                ? comp.isCreature || comp.isPlaneswalker
                : isActiveCreature(c, state.turnNumber) || isActivePlaneswalker(c);
            })
            .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0));
          for (const sac of cands.slice(1)) {
            moveCardToZone(state, sac.instanceId, 'graveyard', {
              events,
              onDied: (deadId, deadCtrl) =>
                cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
            });
          }
        }
        // Expire at END of caster's NEXT turn (cleanup step when active === caster && turnNumber > castTurn!)
        const anchor = getStablePlayerTagAnchor(state, controllerId) ?? sourceInst;
        if (anchor) setInternalTag(anchor, 'cant_cast_creature_pw_until', `${controllerId}@${state.turnNumber}`);
        events.push(`Single Combat: each player keeps at most one creature or planeswalker and sacrifices the rest.`);
        return true;
      }

      case 'sleep_player': {
        const tgtP = findTargetPlayer(state, stackItem.targets, controllerId, true);
        if (tgtP) {
          const lm = hasActiveLayerEffects(state)
            ? evaluateContinuousEffects(state, { battlefieldOnly: true })
            : null;
          for (const id of state.zones.battlefield) {
            const c = state.cards[id];
            const isCreaL4 = c ? (lm?.[id] ? lm[id].isCreature : isActiveCreature(c, state.turnNumber)) : false;
            if (c && !isPhasedOut(c) && c.controllerId === tgtP.id && isCreaL4) {
              c.tapped = true;
              c.cantUntapNextUntap = true;
              setInternalTag(c, 'dont_untap_next_turn', '1');
            }
          }
          events.push(`Sleep taps all creatures ${tgtP.name} controls; they don't untap next untap step.`);
        }
        return true;
      }

      case 'strago_relm_exile': {
        const opp = findTargetPlayer(state, stackItem.targets, controllerId, true);
        if (!opp) return true;
        const lib = state.zones.libraries[opp.id] ?? [];
        while (lib.length > 0) {
          const topId = lib[0];
          const c = state.cards[topId];
          moveCardToZone(state, topId, 'exile', { events });
          if (c && (isInstant(c.card) || isSorcery(c.card) || isArtifact(c.card) || isCreature(c.card))) {
            setInternalTag(c, 'free_cast_exile', `${controllerId}@${state.turnNumber}`);
            events.push(`Strago and Relm exile ${c.card.name} — ${controller.name} may cast it without paying its mana cost.`);
            break;
          }
        }
        return true;
      }

      case 'strength_of_will': {
        const tgt = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'own_creature', false);
        if (tgt) {
          tgt.tempGrantedKeywords = Array.from(new Set([...(tgt.tempGrantedKeywords ?? []), 'Indestructible']));
          tgt.counters['__temp_kw_turn'] = state.turnNumber;
          tgt.counters['__temp_kw_seq'] = state.actionSequence;
          setInternalTag(tgt, 'strength_of_will_turn', String(state.turnNumber));
          events.push(`Strength of Will grants ${tgt.card.name} indestructible and damage-to-+1/+1-counters until end of turn.`);
        }
        return true;
      }

      case 'tangle_fog': {
        const anchor = sourceInst ?? getPlayerTagAnchor(state, controllerId);
        if (anchor) setInternalTag(anchor, 'fog_turn', String(state.turnNumber));
        for (const a of state.combat.attackers) {
          const c = state.cards[a.attackerId];
          if (c) {
            c.cantUntapNextUntap = true;
            setInternalTag(c, 'dont_untap_next_turn', '1');
          }
        }
        events.push(`Tangle prevents all combat damage this turn and freezes attacking creatures.`);
        return true;
      }

      case 'thickest_in_the_thicket_etb': {
        const tgt = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'own_creature', false);
        if (tgt) {
          const pow = Math.max(0, getEffectivePowerToughness(state, tgt.instanceId)?.power ?? 0);
          if (pow > 0) applyCountersToPermanent(state, tgt, '+1/+1', pow, controllerId);
        }
        return true;
      }

      case 'thickest_in_the_thicket_end': {
        let ownMax = -1;
        let allMax = -1;
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || !isCreature(c.card)) continue;
          const pow = getEffectivePowerToughness(state, id)?.power ?? 0;
          if (pow > allMax) allMax = pow;
          if (c.controllerId === controllerId && pow > ownMax) ownMax = pow;
        }
        if (ownMax >= 0 && ownMax >= allMax) {
          cb.drawCards(state, controllerId, 2, events);
        }
        return true;
      }

      case 'touch_of_darkness': {
        const explicitCreas = stackItem.targets
          .filter((t): t is Extract<TargetRef, { type: 'card' }> => t.type === 'card')
          .map((t) => state.cards[t.instanceId])
          .filter((c): c is CardInstance => Boolean(c && c.zone === 'battlefield' && !isPhasedOut(c)));
        const affected =
          explicitCreas.length > 0
            ? explicitCreas
            : (() => {
                const one = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'creature', true);
                return one ? [one] : [];
              })();
        for (const tgt of affected) {
          setInternalTag(tgt, 'color_override_eot', `B@${state.turnNumber}`);
          setInternalTag(tgt, 'touch_of_darkness_turn', String(state.turnNumber));
          events.push(`${tgt.card.name} becomes black until end of turn.`);
        }
        return true;
      }

      case 'tragic_arrogance': {
        const lm = evaluateContinuousEffects(state, { battlefieldOnly: true });
        for (const p of state.players) {
          if (p.eliminated) continue;
          // Tragic Arrogance ONLY affects artifacts, creatures, enchantments, and planeswalkers (NEVER lands or Battles!)
          const perms = state.zones.battlefield
            .map((id) => state.cards[id])
            .filter((c): c is CardInstance => {
              if (!c || isPhasedOut(c) || c.controllerId !== p.id) return false;
              const comp = lm[c.instanceId];
              if (comp) {
                return comp.isArtifact || comp.isCreature || comp.isEnchantment || comp.isPlaneswalker;
              }
              return (
                isArtifact(c.card) ||
                isActiveCreature(c, state.turnNumber) ||
                isEnchantment(c.card) ||
                isActivePlaneswalker(c)
              );
            });
          const kept = new Set<string>();
          const pickBest = (pred: (c: CardInstance) => boolean) => {
            const match = perms.filter((c) => !kept.has(c.instanceId) && pred(c)).sort((a, b) =>
              p.id === controllerId ? (b.card.cmc ?? 0) - (a.card.cmc ?? 0) : (a.card.cmc ?? 0) - (b.card.cmc ?? 0)
            )[0];
            if (match) kept.add(match.instanceId);
          };
          pickBest((c) => lm[c.instanceId]?.isArtifact ?? isArtifact(c.card));
          pickBest((c) => lm[c.instanceId]?.isCreature ?? isActiveCreature(c, state.turnNumber));
          pickBest((c) => lm[c.instanceId]?.isEnchantment ?? isEnchantment(c.card));
          pickBest((c) => lm[c.instanceId]?.isPlaneswalker ?? isActivePlaneswalker(c));
          for (const c of perms) {
            if (!kept.has(c.instanceId)) {
              moveCardToZone(state, c.instanceId, 'graveyard', {
                events,
                onDied: (deadId, deadCtrl) =>
                  cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
              });
            }
          }
        }
        events.push(`Tragic Arrogance sacrifices all unchosen artifacts, creatures, enchantments, and planeswalkers.`);
        return true;
      }

      case 'triskaidekaphile_upkeep': {
        if ((state.zones.hands[controllerId]?.length ?? 0) === 13 && !playerCantWinGame(state, controllerId)) {
          state.status = 'finished';
          state.winnerId = controllerId;
          state.winnerIds = [controllerId];
          events.push(`${controller.name} wins the game with Triskaidekaphile (13 cards in hand)!`);
        }
        return true;
      }

      case 'speed_demon_end_step': {
        // The Speed Demon: Start your engines! — At the beginning of your end step, draw X cards and lose X life, where X is your speed.
        // CR 702.179 / 704.5z: Speed is initialized by SBA/ETB, NEVER mutated during end-step resolution!
        const speed = getPlayerSpeed(state, controllerId);
        if (speed > 0) {
          cb.drawCards(state, controllerId, speed, events);
          applyLifeDelta(state, controllerId, -speed, events, cb);
          const msg = `The Speed Demon draws ${speed} card(s) and ${controller.name} loses ${speed} life (speed ${speed}).`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'The Speed Demon' });
        }
        return true;
      }

      case 'valkmira_ward_1': {
        // Valkmira, Protector's Shield (Back face of Reidane): counter the targeting spell or ability unless its controller pays {1}
        const stackRef = stackItem.targets.find((t) => t.type === 'stack');
        const idx =
          stackRef && stackRef.type === 'stack'
            ? state.stack.findIndex((s) => s.id === stackRef.stackItemId)
            : -1;
        if (idx < 0) return true;
        const countered = state.stack[idx];
        if (!countered || countered.id === stackItem.id) return true;
        const caster = state.players.find((p) => p.id === countered.controllerId && !p.eliminated);
        if (caster && tryPayManaWithAutoTap(state, caster, parseManaCost('{1}'), 0, 0, events, cb)) {
          events.push(`${caster.name} pays {1} for Valkmira, Protector's Shield.`);
          return true;
        }
        const spellOracle = (countered.card?.oracleText ?? '').toLowerCase();
        const isUncounterable =
          countered.kind === 'spell' &&
          /this\s+spell\s+can't\s+be\s+countered|can't\s+be\s+countered\b/.test(spellOracle);
        if (isUncounterable) {
          events.push(`Valkmira, Protector's Shield cannot counter ${countered.cardName} (can't be countered).`);
          return true;
        }
        const counteredCard = state.cards[countered.sourceInstanceId];
        state.stack.splice(idx, 1);
        if (countered.kind === 'spell' && !countered.isCopy && counteredCard) {
          moveCardToZone(state, countered.sourceInstanceId, 'graveyard', { events });
        } else if (countered.kind === 'spell' && countered.isCopy && counteredCard?.isToken) {
          delete state.cards[countered.sourceInstanceId];
        }
        events.push(`Valkmira, Protector's Shield counters ${countered.cardName} (unpaid {1}).`);
        if (countered.kind === 'spell') {
          emitTrigger(
            cb,
            state,
            'cast_spell',
            { actorPlayerId: controllerId, counteredSpell: true, spellCard: counteredCard },
            events
          );
        }
        return true;
      }

      case 'wash_out': {
        // Choose most common color among opponents' permanents using Layer 5 computed colors, bounce all permanents of that color!
        const lm = evaluateContinuousEffects(state, { battlefieldOnly: true });
        const colorCounts: Record<ManaColor, number> = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.controllerId === controllerId) continue;
          const cols = lm[id] ? lm[id].colors : (c.faceDown ? [] : c.card.colors);
          for (const col of cols) colorCounts[col] = (colorCounts[col] ?? 0) + 1;
        }
        const chosenColor = (['W', 'U', 'B', 'R', 'G'] as ManaColor[]).sort((a, b) => colorCounts[b] - colorCounts[a])[0];
        for (const id of [...state.zones.battlefield]) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c)) continue;
          const cols = lm[id] ? lm[id].colors : (c.faceDown ? [] : c.card.colors);
          if (cols.includes(chosenColor)) {
            moveCardToZone(state, id, 'hand', { events });
          }
        }
        events.push(`Wash Out returns all ${chosenColor} permanents to their owners' hands.`);
        return true;
      }

      case 'weapons_manufacturing_etb': {
        spawnDynamicTokens(
          state,
          controllerId,
          {
            count: 1,
            name: 'Munitions',
            power: 0,
            toughness: 0,
            colors: [],
            typeLine: 'Token Artifact',
            oracleText: 'When this token leaves the battlefield, it deals 2 damage to any target.',
          },
          events,
          cb
        );
        return true;
      }

      case 'high_market_sac': {
        const cands = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)))
          .sort((a, b) => (a.isToken ? 0 : 1) - (b.isToken ? 0 : 1) || (a.card.cmc ?? 0) - (b.card.cmc ?? 0));
        if (cands.length === 0) return true;
        const sac = cands[0];
        moveCardToZone(state, sac.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl) =>
            cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
        });
        emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: sac.instanceId, actorPlayerId: controllerId }, events);
        applyLifeDelta(state, controllerId, 1, events, cb);
        return true;
      }

      case 'generous_plunderer_upkeep': {
        // Create a Treasure for controller AND a tapped Treasure for target opponent!
        spawnDynamicTokens(
          state,
          controllerId,
          { count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' },
          events,
          cb
        );
        const opp = findTargetPlayer(state, stackItem.targets, controllerId, true);
        if (opp) {
          spawnDynamicTokens(
            state,
            opp.id,
            { count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure', tapped: true },
            events,
            cb
          );
        }
        return true;
      }

      case 'night_sweets_pump': {
        const foods = state.zones.battlefield.filter((id) => {
          const c = state.cards[id];
          return Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && c.card.typeLine.toLowerCase().includes('food'));
        }).length;
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)) {
            c.tempPowerMod += foods;
            c.tempToughnessMod += foods;
          }
        }
        events.push(`Night of the Sweets' Revenge gives your creatures +${foods}/+${foods} until end of turn.`);
        return true;
      }

      case 'buster_sword_dmg': {
        cb.drawCards(state, controllerId, 1, events);
        const dmg = stackItem.xValue ?? 3;
        const hand = state.zones.hands[controllerId] ?? [];
        const freeSpell = hand
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && !isLand(c.card) && (c.card.cmc ?? 99) <= dmg && !c.card.oracleText.toLowerCase().includes('counter target')))
          .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
        if (freeSpell) {
          const comp = compileCard(freeSpell.card);
          moveCardToZone(state, freeSpell.instanceId, 'stack', { skipCommanderReplacement: true, events });
          setInternalTag(freeSpell, 'cast_mana_spent', '0');
          setInternalTag(freeSpell, 'cast_colors_spent', '0');
          const busterStackId = `stk_buster_${state.actionSequence}_${state.stack.length + 1}_${freeSpell.instanceId}`;
          state.stack.push({
            id: busterStackId,
            kind: 'spell',
            sourceInstanceId: freeSpell.instanceId,
            controllerId,
            cardName: freeSpell.card.name,
            card: freeSpell.card,
            targets: [],
            automationTier: comp.tier,
            compiledEffects: comp.effects,
            createdAtTurn: state.turnNumber,
          });
          recordTurnSpellCast(state, controllerId);
          emitTrigger(
            cb,
            state,
            'cast_spell',
            {
              sourceInstanceId: freeSpell.instanceId,
              spellCard: freeSpell,
              spellStackItemId: busterStackId,
              actorPlayerId: controllerId,
              castFromZone: 'hand',
              manaSpent: 0,
            },
            events
          );
          events.push(`Buster Sword casts ${freeSpell.card.name} from hand without paying its mana cost.`);
        }
        return true;
      }

      case 'byrke_attack_double': {
        for (const a of state.combat.attackers) {
          const c = state.cards[a.attackerId];
          if (!c || c.controllerId !== controllerId) continue;
          const cur = c.counters['+1/+1'] ?? 0;
          if (cur > 0) applyCountersToPermanent(state, c, '+1/+1', cur, controllerId);
        }
        return true;
      }

      case 'elspeth_m3_wipe4': {
        for (const id of [...state.zones.battlefield]) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || !isCreature(c.card)) continue;
          const pt = getEffectivePowerToughness(state, id);
          if (pt && pt.power >= 4 && !hasKeyword(getEffectiveKeywords(state, id), 'indestructible')) {
            moveCardToZone(state, id, 'graveyard', {
              events,
              onDied: (deadId, deadCtrl) =>
                cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
            });
          }
        }
        return true;
      }

      case 'malcolm_combat': {
        if (sourceInst && sourceInst.zone === 'battlefield') {
          applyCountersToPermanent(state, sourceInst, 'chorus', 1, controllerId);
        }
        cb.drawCards(state, controllerId, 1, events);
        const hand = state.zones.hands[controllerId] ?? [];
        const discId = hand[hand.length - 1];
        if (discId) {
          const discCard = state.cards[discId];
          moveCardToZone(state, discId, 'graveyard', { events });
          emitTrigger(cb, state, 'discard', { sourceInstanceId: discId, actorPlayerId: controllerId }, events);
          if (
            sourceInst &&
            (sourceInst.counters['chorus'] ?? 0) >= 4 &&
            discCard &&
            !isLand(discCard.card) &&
            !discCard.card.oracleText.toLowerCase().includes('counter target')
          ) {
            const comp = compileCard(discCard.card);
            moveCardToZone(state, discCard.instanceId, 'stack', { skipCommanderReplacement: true, events });
            setInternalTag(discCard, 'cast_mana_spent', '0');
            setInternalTag(discCard, 'cast_colors_spent', '0');
            const malcolmStackId = `stk_malcolm_${state.actionSequence}_${state.stack.length + 1}_${discCard.instanceId}`;
            state.stack.push({
              id: malcolmStackId,
              kind: 'spell',
              sourceInstanceId: discCard.instanceId,
              controllerId,
              cardName: discCard.card.name,
              card: discCard.card,
              targets: [],
              automationTier: comp.tier,
              compiledEffects: comp.effects,
              createdAtTurn: state.turnNumber,
            });
            recordTurnSpellCast(state, controllerId);
            emitTrigger(
              cb,
              state,
              'cast_spell',
              {
                sourceInstanceId: discCard.instanceId,
                spellCard: discCard,
                spellStackItemId: malcolmStackId,
                actorPlayerId: controllerId,
                castFromZone: 'graveyard',
                manaSpent: 0,
              },
              events
            );
            events.push(`Malcolm casts ${discCard.card.name} without paying its mana cost (4+ chorus counters)!`);
          }
        }
        return true;
      }

      case 'stitch_together': {
        const gy = state.zones.graveyards[controllerId] ?? [];
        const threshold = gy.length >= 7;
        const pick = gy
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && isCreature(c.card)))
          .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
        if (pick) {
          if (threshold) {
            moveCardToZone(state, pick.instanceId, 'battlefield', {
              toOwnerId: controllerId,
              events,
              onEnteredBattlefield: (entId) =>
                cb.fireTrigger(state, 'etb', { sourceInstanceId: entId, actorPlayerId: controllerId }, events),
            });
          } else {
            moveCardToZone(state, pick.instanceId, 'hand', { toOwnerId: controllerId, events });
          }
        }
        return true;
      }

      case 'volatile_stormdrake_etb': {
        const oppCrea = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'opp_creature', true);
        if (sourceInst && sourceInst.zone === 'battlefield' && oppCrea) {
          const oppId = oppCrea.controllerId;
          sourceInst.controllerId = oppId;
          oppCrea.controllerId = controllerId;
          removePermanentFromCombat(state, sourceInst.instanceId);
          removePermanentFromCombat(state, oppCrea.instanceId);
          executeDynamicInternal(state, 'v4:energy:+4', stackItem, events, cb, depth + 1);
          const curE = readPlayerNumericTag(state, controllerId, 'player_energy');
          const mv = oppCrea.card.cmc ?? 0;
          if (curE >= mv) {
            writePlayerNumericTag(state, controllerId, 'player_energy', curE - mv, stackItem.sourceInstanceId);
            events.push(`Volatile Stormdrake exchanges control with ${oppCrea.card.name} (paid ${mv} energy).`);
          } else {
            moveCardToZone(state, oppCrea.instanceId, 'graveyard', {
              events,
              onDied: (deadId, deadCtrl) =>
                cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
            });
            events.push(`Volatile Stormdrake sacrifices ${oppCrea.card.name} (MV ${mv} > ${curE} energy).`);
          }
        }
        return true;
      }

      case 'exemplar_of_light_draw': {
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const key = `exemplar_draw_t${state.turnNumber}`;
        if (getInternalTagValue(sourceInst, key) !== '1') {
          setInternalTag(sourceInst, key, '1');
          cb.drawCards(state, controllerId, 1, events);
        }
        return true;
      }

      case 'soulherder_end_step': {
        const other = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'other_own_creature', false);
        if (other) {
          executeBlinkPermanent(state, other, other.ownerId, false, events, cb);
          if (sourceInst && sourceInst.zone === 'battlefield') {
            applyCountersToPermanent(state, sourceInst, '+1/+1', 1, controllerId);
          }
        }
        return true;
      }

      case 'retether_auras': {
        const gy = [...(state.zones.graveyards[controllerId] ?? [])];
        const creatures = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && !isPhasedOut(c) && isCreature(c.card)));
        if (creatures.length === 0) return true;
        const ownCrea = creatures.find((c) => c.controllerId === controllerId) ?? creatures[0];
        for (const aid of gy) {
          const aura = state.cards[aid];
          if (!aura || !aura.card.typeLine.toLowerCase().includes('aura')) continue;
          moveCardToZone(state, aid, 'battlefield', { toOwnerId: controllerId, events });
          if (aura.zone === 'battlefield') {
            aura.attachedTo = ownCrea.instanceId;
          }
        }
        return true;
      }

      case 'storm_of_souls': {
        const gy = [...(state.zones.graveyards[controllerId] ?? [])];
        for (const cid of gy) {
          const c = state.cards[cid];
          if (!c || !isCreature(c.card)) continue;
          moveCardToZone(state, cid, 'battlefield', {
            toOwnerId: controllerId,
            events,
            onEnteredBattlefield: (entId) =>
              cb.fireTrigger(state, 'etb', { sourceInstanceId: entId, actorPlayerId: controllerId }, events),
          });
          if (c.zone === 'battlefield') {
            setInternalTag(c, 'storm_of_souls_spirit', '1');
          }
        }
        if (sourceInst) moveCardToZone(state, sourceInst.instanceId, 'exile', { events });
        return true;
      }

      case 'dewdrop_cure': {
        const gy = [...(state.zones.graveyards[controllerId] ?? [])];
        const picks = gy
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && isCreature(c.card) && (c.card.cmc ?? 99) <= 2))
          .slice(0, 2);
        for (const c of picks) {
          moveCardToZone(state, c.instanceId, 'battlefield', {
            toOwnerId: controllerId,
            events,
            onEnteredBattlefield: (entId) =>
              cb.fireTrigger(state, 'etb', { sourceInstanceId: entId, actorPlayerId: controllerId }, events),
          });
        }
        return true;
      }

      case 'pact_of_the_serpent': {
        const tgtP = findTargetPlayer(state, stackItem.targets, controllerId, false) ?? controller;
        const tribeCounts = new Map<string, number>();
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.controllerId !== tgtP.id || !isCreature(c.card)) continue;
          const subPart = c.card.typeLine.split('—')[1] ?? '';
          for (const sub of subPart.trim().split(/\s+/).filter(Boolean)) {
            tribeCounts.set(sub, (tribeCounts.get(sub) ?? 0) + 1);
          }
        }
        let best = 0;
        for (const v of tribeCounts.values()) if (v > best) best = v;
        if (best > 0) {
          cb.drawCards(state, tgtP.id, best, events);
          applyLifeDelta(state, tgtP.id, -best, events, cb);
        }
        return true;
      }

      case 'rally_of_wings': {
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.controllerId !== controllerId || !isCreature(c.card)) continue;
          c.tapped = false;
          if (hasKeyword(getEffectiveKeywords(state, id), 'flying')) {
            c.tempPowerMod += 2;
            c.tempToughnessMod += 2;
          }
        }
        return true;
      }

      case 'grab_the_reins': {
        // Choose one — (0) Gain control of target creature until EOT, untap, haste;
        // or (1) Sacrifice a creature. Grab the Reins deals damage equal to that creature's power to any target.
        const modes = stackItem.chosenModes && stackItem.chosenModes.length > 0 ? stackItem.chosenModes : [0];
        const lm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        let stolenId: string | null = null;
        if (modes.includes(0)) {
          const tgt = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'creature', false);
          if (tgt) {
            if (tgt.controllerId !== controllerId) {
              setInternalTag(tgt, 'return_control_eot', tgt.controllerId);
              tgt.controllerId = controllerId;
              removePermanentFromCombat(state, tgt.instanceId);
            }
            tgt.tapped = false;
            tgt.tempGrantedKeywords = Array.from(new Set([...(tgt.tempGrantedKeywords ?? []), 'Haste']));
            stolenId = tgt.instanceId;
            events.push(`Grab the Reins gains control of ${tgt.card.name} until end of turn.`);
          }
        }
        if (modes.includes(1)) {
          const dmgTargetRef =
            modes.includes(0) && stackItem.targets.length > 1
              ? stackItem.targets[1]
              : stackItem.targets[0];
          const dmgTargetCardId = dmgTargetRef?.type === 'card' ? dmgTargetRef.instanceId : null;
          const ownCreas = state.zones.battlefield
            .map((id) => state.cards[id])
            .filter((c): c is CardInstance =>
              Boolean(
                c &&
                  !isPhasedOut(c) &&
                  c.controllerId === controllerId &&
                  (lm?.[c.instanceId] ? lm[c.instanceId].isCreature : isActiveCreature(c, state.turnNumber))
              )
            )
            .sort((a, b) => {
              // On Entwine, prefer sacrificing the stolen creature; otherwise prefer highest-power non-target creature
              if (stolenId) {
                if (a.instanceId === stolenId) return -1;
                if (b.instanceId === stolenId) return 1;
              }
              const aIsTgt = a.instanceId === dmgTargetCardId ? 1 : 0;
              const bIsTgt = b.instanceId === dmgTargetCardId ? 1 : 0;
              if (aIsTgt !== bIsTgt) return aIsTgt - bIsTgt;
              const pa = getEffectivePowerToughness(state, a.instanceId, lm)?.power ?? 0;
              const pb = getEffectivePowerToughness(state, b.instanceId, lm)?.power ?? 0;
              return pb - pa;
            });
          const sacCrea = ownCreas[0];
          if (sacCrea) {
            const sacPow = Math.max(
              0,
              getEffectivePowerToughness(state, sacCrea.instanceId, lm)?.power ?? parseStatNumber(sacCrea.card.power)
            );
            moveCardToZone(state, sacCrea.instanceId, 'graveyard', {
              events,
              onDied: (deadId, deadCtrl, prevFace) =>
                emitTrigger(
                  cb,
                  state,
                  'dies',
                  { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
                  events
                ),
            });
            emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: sacCrea.instanceId, actorPlayerId: controllerId }, events);
            if (sacPow > 0) {
              if (dmgTargetRef?.type === 'player') {
                const tp = state.players.find((p) => p.id === dmgTargetRef.playerId && !p.eliminated);
                if (tp) dealDamageToPlayer(state, stackItem.sourceInstanceId, controllerId, tp, sacPow, events, cb);
              } else if (dmgTargetRef?.type === 'card') {
                const tc = state.cards[dmgTargetRef.instanceId];
                if (tc && tc.zone === 'battlefield' && !isPhasedOut(tc)) {
                  dealDamageToCreatureOrPlaneswalker(state, stackItem.sourceInstanceId, controllerId, tc, sacPow, events, cb);
                }
              } else {
                const opp = state.players.find((p) => p.id !== controllerId && !p.eliminated);
                if (opp) dealDamageToPlayer(state, stackItem.sourceInstanceId, controllerId, opp, sacPow, events, cb);
              }
            }
            events.push(`Grab the Reins sacrifices ${sacCrea.card.name} and deals ${sacPow} damage.`);
          }
        }
        return true;
      }

      case 'pyroblast_resolve': {
        // Choose one — (0) Counter target spell if it's blue; or (1) Destroy target permanent if it's blue.
        const explicitMode = stackItem.chosenModes?.[0];
        const explicitStackRef = stackItem.targets.find((t) => t.type === 'stack');
        const explicitCardRef = stackItem.targets.find((t) => t.type === 'card');
        const mode =
          explicitMode !== undefined
            ? explicitMode
            : explicitStackRef
              ? 0
              : explicitCardRef
                ? 1
                : state.stack.some((s) => s.id !== stackItem.id && s.kind === 'spell' && s.card?.colors.includes('U'))
                  ? 0
                  : 1;

        if (mode === 0) {
          const targetIdx =
            explicitStackRef && explicitStackRef.type === 'stack'
              ? state.stack.findIndex((s) => s.id === explicitStackRef.stackItemId && s.kind === 'spell')
              : state.stack.findIndex((s) => s.id !== stackItem.id && s.kind === 'spell' && s.card?.colors.includes('U'));
          if (targetIdx !== -1) {
            const targetSpell = state.stack[targetIdx];
            if (targetSpell.id !== stackItem.id && targetSpell.card?.colors.includes('U')) {
              const spellOracle = (targetSpell.card.oracleText ?? '').toLowerCase();
              if (/this\s+spell\s+can't\s+be\s+countered|can't\s+be\s+countered\b/.test(spellOracle)) {
                const msg = `Pyroblast cannot counter ${targetSpell.cardName} (can't be countered).`;
                events.push(msg);
                appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'Pyroblast' });
                return true;
              }
              const counteredCard = state.cards[targetSpell.sourceInstanceId];
              state.stack.splice(targetIdx, 1);
              if (!targetSpell.isCopy && counteredCard) {
                moveCardToZone(state, targetSpell.sourceInstanceId, 'graveyard', { events });
              } else if (targetSpell.isCopy && counteredCard?.isToken) {
                delete state.cards[targetSpell.sourceInstanceId];
              }
              const msg = `Pyroblast counters ${targetSpell.cardName}.`;
              events.push(msg);
              appendLog(state, 'cast', msg, { actorPlayerId: controllerId, cardName: 'Pyroblast' });
              emitTrigger(
                cb,
                state,
                'cast_spell',
                { actorPlayerId: controllerId, counteredSpell: true, spellCard: counteredCard },
                events
              );
            } else {
              const msg = `Pyroblast does nothing (${targetSpell.cardName} is not blue).`;
              events.push(msg);
              appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'Pyroblast' });
            }
          }
          return true;
        }

        // Mode 1: Destroy target permanent if it's blue (checking Layer 5 computed colors!)
        const lm = evaluateContinuousEffects(state, { battlefieldOnly: true });
        const pyroBatch = {};
        const isBluePerm = (c: CardInstance): boolean => {
          const comp = lm[c.instanceId];
          const cols = comp ? comp.colors : (c.faceDown ? [] : c.card.colors);
          return cols.includes('U');
        };
        const targetPerm =
          explicitCardRef && explicitCardRef.type === 'card'
            ? (() => {
                const c = state.cards[explicitCardRef.instanceId];
                return c && c.zone === 'battlefield' && !isPhasedOut(c) ? c : undefined;
              })()
            : state.zones.battlefield
                .map((id) => state.cards[id])
                .find(
                  (c) =>
                    c &&
                    !isPhasedOut(c) &&
                    c.controllerId !== controllerId &&
                    isBluePerm(c) &&
                    canTargetPermanent(state, c.instanceId, controllerId, lm, pyroBatch)
                );
        if (targetPerm) {
          if (!isBluePerm(targetPerm)) {
            const msg = `Pyroblast does nothing (${targetPerm.card.name} is not blue).`;
            events.push(msg);
            appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'Pyroblast' });
            return true;
          }
          if (hasKeyword(getEffectiveKeywords(state, targetPerm.instanceId, lm, pyroBatch), 'indestructible')) {
            const msg = `${targetPerm.card.name} is indestructible.`;
            events.push(msg);
            appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'Pyroblast' });
            return true;
          }
          destroyPermanentsSimultaneously(state, [targetPerm], events, cb, controllerId);
          const msg = `Pyroblast destroys ${targetPerm.card.name}.`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'Pyroblast' });
        }
        return true;
      }

      case 'valki_etb_exile': {
        for (const opp of state.players) {
          if (opp.id === controllerId || opp.eliminated) continue;
          const hand = state.zones.hands[opp.id] ?? [];
          const pick = hand
            .map((id) => state.cards[id])
            .filter((c): c is CardInstance => Boolean(c && isCreature(c.card)))
            .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
          if (pick) {
            moveCardToZone(state, pick.instanceId, 'exile', { events });
            if (pick.zone === 'exile' && sourceInst) {
              setInternalTag(pick, 'exiled_by_valki', sourceInst.instanceId);
            }
          }
        }
        return true;
      }

      case 'valki_become_copy': {
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const exiledCreatures = state.zones.exile
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance =>
            Boolean(c && isCreature(c.card) && getInternalTagValue(c, 'exiled_by_valki') === sourceInst.instanceId)
          );
        const exiled =
          typeof stackItem.xValue === 'number'
            ? exiledCreatures.find((c) => (c.card.cmc ?? 0) === stackItem.xValue)
            : exiledCreatures[0];
        if (exiled) {
          const eFace = exiled.card.cardFaces?.[0] ?? exiled.card;
          const pt = parseStatNumber(eFace.power ?? exiled.card.power);
          const tgh = parseStatNumber(eFace.toughness ?? exiled.card.toughness);
          const eTypeLine = eFace.typeLine ?? exiled.card.typeLine;
          const tParts = eTypeLine.split(/\s*[—-]\s*/);
          const KNOWN_CT = new Set(['Artifact', 'Battle', 'Creature', 'Enchantment', 'Land', 'Planeswalker']);
          const cardTypes = (tParts[0] ?? '').split(/\s+/).filter((w) => KNOWN_CT.has(w));
          const subtypes = (tParts[1] ?? '').split(/\s+/).filter(Boolean);
          const isLeg = (tParts[0] ?? '').split(/\s+/).includes('Legendary');
          const eColors = (eFace.colors ?? exiled.card.colors).filter((c) => c !== 'C');

          sourceInst.counters['__sakashima_clone_active'] = 1;
          setInternalTag(sourceInst, 'clone_card_types', cardTypes.join(','));
          setInternalTag(sourceInst, 'clone_subtypes', subtypes.join(','));
          setInternalTag(sourceInst, 'clone_is_legendary', isLeg ? '1' : '0');
          setInternalTag(sourceInst, 'sakashima_copy_type', eTypeLine);
          setInternalTag(sourceInst, 'sakashima_copy_legendary', isLeg ? '1' : '0');
          setInternalTag(sourceInst, 'sakashima_copy_colors', eColors.join(','));
          setInternalTag(sourceInst, 'sakashima_copy_name', eFace.name);
          setInternalTag(sourceInst, 'sakashima_copy_source_id', exiled.instanceId);
          setInternalTag(sourceInst, 'sakashima_copy_pow', String(pt));
          setInternalTag(sourceInst, 'sakashima_copy_tgh', String(tgh));
          if (exiled.card.keywords.length > 0) {
            setInternalTag(sourceInst, 'sakashima_copy_kws', exiled.card.keywords.join('|'));
          } else {
            removeInternalTag(sourceInst, 'sakashima_copy_kws');
          }
          sourceInst.basePowerOverride = pt;
          sourceInst.baseToughnessOverride = tgh;
          events.push(`Valki becomes a copy of ${exiled.card.name} (${pt}/${tgh}).`);
        }
        return true;
      }

      case 'you_see_a_guard_approach': {
        const mode = stackItem.chosenModes?.[0] ?? 0;
        if (mode === 1) {
          const own = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'own_creature', false);
          if (own) own.tempGrantedKeywords = Array.from(new Set([...(own.tempGrantedKeywords ?? []), 'Hexproof']));
        } else {
          const tgt = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'opp_creature', true);
          if (tgt) tgt.tapped = true;
        }
        return true;
      }

      case 'your_temple_is_under_attack': {
        const mode = stackItem.chosenModes?.[0] ?? 0;
        if (mode === 1) {
          cb.drawCards(state, controllerId, 2, events);
          const opp = findTargetPlayer(state, stackItem.targets, controllerId, true);
          if (opp) cb.drawCards(state, opp.id, 2, events);
        } else {
          for (const id of state.zones.battlefield) {
            const c = state.cards[id];
            if (c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)) {
              c.tempGrantedKeywords = Array.from(new Set([...(c.tempGrantedKeywords ?? []), 'Indestructible']));
              c.counters['__temp_kw_turn'] = state.turnNumber;
              c.counters['__temp_kw_seq'] = state.actionSequence;
            }
          }
        }
        return true;
      }

      case 'coin_of_fate_act': {
        const gy = [...(state.zones.graveyards[controllerId] ?? [])];
        const creas = gy.filter((id) => state.cards[id] && isCreature(state.cards[id].card));
        if (creas.length >= 2) {
          // Exile 2 creatures; opponent puts stronger on bottom of library, other returns to battlefield tapped
          const sorted = creas
            .map((id) => state.cards[id])
            .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0));
          const toBottom = sorted[0];
          const toBf = sorted[1];
          moveCardToZone(state, toBottom.instanceId, 'library', { toOwnerId: controllerId, position: 'bottom', events });
          moveCardToZone(state, toBf.instanceId, 'battlefield', { toOwnerId: controllerId, tapped: true, events });
        } else if (creas.length === 1) {
          moveCardToZone(state, creas[0], 'battlefield', { toOwnerId: controllerId, tapped: true, events });
        }
        executeDynamicInternal(state, 'v4:monarch', stackItem, events, cb, depth + 1);
        return true;
      }

      case 'sundering_eruption_full': {
        const land = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'land', true);
        if (land) {
          const victimId = land.controllerId;
          moveCardToZone(state, land.instanceId, 'graveyard', { events });
          const lib = state.zones.libraries[victimId] ?? [];
          const basicId = lib.find((id) => {
            const c = state.cards[id];
            return Boolean(c && isBasicLand(c.card));
          });
          if (basicId) {
            moveCardToZone(state, basicId, 'battlefield', { toOwnerId: victimId, tapped: true, events });
            shufflePlayerLibrary(state, victimId);
          }
        }
        const anchor = sourceInst ?? getPlayerTagAnchor(state, controllerId);
        if (anchor) setInternalTag(anchor, 'nonflying_cant_block_turn', String(state.turnNumber));
        events.push(`Sundering Eruption: creatures without flying can't block this turn.`);
        return true;
      }

      case 'peregrin_sac_foods': {
        // Foods are sacrificed at activation time (CR 602.2b) when activated via ACTIVATE_ABILITY (`peregrin_cost_paid_<id>`).
        // If invoked directly in a sandbox resolution test without pre-paying, sacrifice 3 Foods here as fallback.
        const safeId = stackItem.id.replace(/[^a-zA-Z0-9_]/g, '_');
        const pAnchor = getStablePlayerTagAnchor(state, controllerId) ?? sourceInst;
        const alreadyPaid = Boolean(pAnchor && getInternalTagValue(pAnchor, `peregrin_cost_paid_${safeId}`) === '1');
        if (alreadyPaid && pAnchor) {
          removeInternalTag(pAnchor, `peregrin_cost_paid_${safeId}`);
        } else {
          const foods = state.zones.battlefield
            .map((id) => state.cards[id])
            .filter((c): c is CardInstance =>
              Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && c.card.typeLine.toLowerCase().includes('food'))
            )
            .slice(0, 3);
          if (foods.length < 3) return true;
          for (const f of foods) {
            moveCardToZone(state, f.instanceId, 'graveyard', { events });
            emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: f.instanceId, actorPlayerId: controllerId }, events);
          }
        }
        cb.drawCards(state, controllerId, 1, events);
        events.push(`${controller.name} draws a card (Peregrin Took).`);
        return true;
      }

      case 'morcant_proliferate': {
        const elves = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => {
            if (!c || isPhasedOut(c) || c.controllerId !== controllerId || c.tapped) return false;
            const tl = getActiveFaceTypeLine(c).toLowerCase();
            return tl.includes('elf') || hasKeyword(getEffectiveKeywords(state, c.instanceId), 'changeling');
          })
          .slice(0, 3);
        if (elves.length < 3) return true;
        for (const e of elves) e.tapped = true;
        executeDynamicInternal(state, 'v4:proliferate:1', stackItem, events, cb, depth + 1);
        events.push(`${controller.name} taps three Elves to High Perfect Morcant and proliferates.`);
        return true;
      }

      case 'cayth_modal': {
        const hasTokenCrea = state.zones.battlefield.some((id) => {
          const c = state.cards[id];
          return Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && c.isToken && isCreature(c.card));
        });
        if (hasTokenCrea) {
          executeDynamicInternal(state, 'v4:populate:1', stackItem, events, cb, depth + 1);
        } else {
          executeDynamicInternal(state, 'v4:proliferate:1', stackItem, events, cb, depth + 1);
        }
        return true;
      }

      case 'aggressive_mining_sac': {
        // Sacrifice-a-land cost is already enforced & paid at activation time via parseScriptedDescriptionCosts (CR 602.2h).
        cb.drawCards(state, controllerId, 2, events);
        events.push(`${controller.name} draws 2 cards from Aggressive Mining.`);
        return true;
      }

      case 'edgar_tools_pump': {
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        let maxMv = 0;
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && c.controllerId === controllerId && isArtifact(c.card)) {
            maxMv = Math.max(maxMv, c.card.cmc ?? 0);
          }
        }
        if (maxMv > 0) {
          sourceInst.tempPowerMod += maxMv;
          events.push(`Edgar, Master Machinist gets +${maxMv}/+0 until end of turn.`);
        }
        return true;
      }

      case 'faerie_trickery': {
        const spellRef = stackItem.targets.find((t) => t.type === 'stack');
        let targetIdx = spellRef ? state.stack.findIndex((s) => s.id === spellRef.stackItemId) : -1;
        if (targetIdx === -1) {
          for (let si = state.stack.length - 1; si >= 0; si--) {
            if (state.stack[si].kind === 'spell' && state.stack[si].id !== stackItem.id) {
              targetIdx = si;
              break;
            }
          }
        }
        if (targetIdx !== -1) {
          const targetItem = state.stack[targetIdx];
          const tl = (targetItem.card?.typeLine ?? '').toLowerCase();
          if (!tl.includes('faerie')) {
            state.stack.splice(targetIdx, 1);
            if (!targetItem.isCopy && targetItem.sourceInstanceId && state.cards[targetItem.sourceInstanceId]) {
              moveCardToZone(state, targetItem.sourceInstanceId, 'exile', { events });
            } else if (targetItem.isCopy && targetItem.sourceInstanceId && state.cards[targetItem.sourceInstanceId]?.isToken) {
              delete state.cards[targetItem.sourceInstanceId];
            }
            events.push(`Faerie Trickery counters and exiles ${targetItem.cardName}.`);
          }
        }
        return true;
      }

      case 'killer_service_etb': {
        const oppCount = state.players.filter((p) => p.id !== controllerId && !p.eliminated).length;
        if (oppCount > 0) {
          spawnDynamicTokens(
            state,
            controllerId,
            { count: oppCount, name: 'Food', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Food' },
            events,
            cb
          );
        }
        return true;
      }

      case 'killer_service_end': {
        const tok = state.zones.battlefield
          .map((id) => state.cards[id])
          .find((c) => c && !isPhasedOut(c) && c.controllerId === controllerId && c.isToken);
        if (tok) {
          moveCardToZone(state, tok.instanceId, 'graveyard', { events });
          emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: tok.instanceId, actorPlayerId: controllerId }, events);
          spawnDynamicTokens(
            state,
            controllerId,
            { count: 1, name: 'Rhino Warrior', power: 4, toughness: 4, colors: ['G'], typeLine: 'Token Creature — Rhino Warrior' },
            events,
            cb
          );
        }
        return true;
      }

      case 'black_vise_upkeep': {
        const activeP = state.players[state.activePlayerIndex];
        if (!activeP || activeP.id === controllerId || activeP.eliminated) return true;
        const chosenPid = sourceInst ? getInternalTagValue(sourceInst, 'chosen_player') : null;
        if (chosenPid && activeP.id !== chosenPid) return true;
        const handSz = (state.zones.hands[activeP.id] ?? []).length;
        const dmg = handSz - 4;
        if (dmg > 0) {
          const dmgRep = applyDamageReplacements(state, stackItem.sourceInstanceId, { kind: 'player', id: activeP.id }, dmg, false);
          if (!dmgRep.prevented && dmgRep.finalAmount > 0) {
            const lifeRep = applyLifeChangeReplacements(state, activeP.id, -dmgRep.finalAmount);
            if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
              activeP.life += lifeRep.finalDelta;
              recordTurnLifeChange(state, activeP.id, lifeRep.finalDelta);
            }
            events.push(`Black Vise deals ${dmgRep.finalAmount} damage to ${activeP.name}.`);
          }
        }
        return true;
      }

      case 'wick_etb': {
        // Wick, the Whorled Mind: "create a 1/1 black Snail creature token if you don't control a Snail.
        // Otherwise, put a +1/+1 counter on a Snail you control." (Layer-4 / Maskwood / Changeling aware!)
        const ownSnails: CardInstance[] = [];
        for (let i = 0; i < state.zones.battlefield.length; i++) {
          const perm = state.cards[state.zones.battlefield[i]];
          if (!perm || isPhasedOutFast(perm) || perm.controllerId !== controllerId) continue;
          if (!isInstanceEffectiveCreature(state, perm)) continue;
          if (hasInstanceSubtype(state, perm, 'snail')) {
            ownSnails.push(perm);
          }
        }
        if (ownSnails.length === 0) {
          spawnDynamicTokens(
            state,
            controllerId,
            {
              count: 1,
              name: 'Snail',
              power: 1,
              toughness: 1,
              colors: ['B'],
              typeLine: 'Token Creature — Snail',
            },
            events,
            cb
          );
          events.push(`${stackItem.cardName} creates a 1/1 black Snail creature token.`);
        } else {
          // Prefer growing a dedicated Snail token or highest-power Snail for Wick's sacrifice payoff
          const bestSnail = [...ownSnails].sort((a, b) => {
            const aTok = a.card.name.toLowerCase() === 'snail' ? 1 : 0;
            const bTok = b.card.name.toLowerCase() === 'snail' ? 1 : 0;
            if (bTok !== aTok) return bTok - aTok;
            return getFastInstancePower(b) - getFastInstancePower(a);
          })[0];
          applyCountersToPermanent(state, bestSnail, '+1/+1', 1, controllerId, cb, events);
          events.push(`${stackItem.cardName} puts a +1/+1 counter on ${bestSnail.card.name}.`);
        }
        return true;
      }

      case 'wick_sac_snail': {
        // {U}{B}{R}, Sacrifice a Snail: Wick deals damage equal to the sacrificed creature's power to each opponent.
        // Then draw cards equal to the sacrificed creature's power.
        // CR 602.2: If ACTIVATE_ABILITY already paid "Sacrifice a Snail" upfront, read its LKI power from `sac_lki_<id>`
        // without double-sacrificing a second Snail!
        const safeId = stackItem.id.replace(/[^a-zA-Z0-9_]/g, '_');
        const lkiAnchor = getStablePlayerTagAnchor(state, controllerId) ?? sourceInst;
        const rawLki = lkiAnchor ? getInternalTagValue(lkiAnchor, `sac_lki_${safeId}`) : null;
        let sacPower: number | null = null;
        if (rawLki !== null) {
          const parsedPow = parseInt(rawLki.split(',')[0] ?? '', 10);
          sacPower = Number.isNaN(parsedPow) ? 0 : Math.max(0, parsedPow);
        } else {
          const ownSnails: CardInstance[] = [];
          for (let i = 0; i < state.zones.battlefield.length; i++) {
            const perm = state.cards[state.zones.battlefield[i]];
            if (!perm || isPhasedOutFast(perm) || perm.controllerId !== controllerId) continue;
            if (!isInstanceEffectiveCreature(state, perm)) continue;
            if (hasInstanceSubtype(state, perm, 'snail')) {
              ownSnails.push(perm);
            }
          }
          if (ownSnails.length === 0) {
            events.push(`${stackItem.cardName}: no Snail to sacrifice.`);
            return true;
          }
          const wickLayerMap = hasActiveLayerEffects(state)
            ? evaluateContinuousEffects(state, { battlefieldOnly: true })
            : null;
          const sacTarget = [...ownSnails].sort((a, b) => {
            const ap = getEffectivePowerToughness(state, a.instanceId, wickLayerMap)?.power ?? getFastInstancePower(a);
            const bp = getEffectivePowerToughness(state, b.instanceId, wickLayerMap)?.power ?? getFastInstancePower(b);
            if (bp !== ap) return bp - ap;
            const tokDiff = (b.isToken ? 1 : 0) - (a.isToken ? 1 : 0);
            if (tokDiff !== 0) return tokDiff;
            const selfCmdRank = (x: CardInstance) =>
              x.instanceId === stackItem.sourceInstanceId ? 2 : x.isCommander ? 1 : 0;
            return selfCmdRank(a) - selfCmdRank(b);
          })[0];
          sacPower = Math.max(
            0,
            getEffectivePowerToughness(state, sacTarget.instanceId, wickLayerMap)?.power ?? getFastInstancePower(sacTarget)
          );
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
        }
        if (sacPower > 0) {
          for (const opp of state.players) {
            if (opp.id === controllerId || opp.eliminated) continue;
            const dmgRep = applyDamageReplacements(
              state,
              stackItem.sourceInstanceId,
              { kind: 'player', id: opp.id },
              sacPower,
              false
            );
            if (!dmgRep.prevented && dmgRep.finalAmount > 0) {
              const lifeRep = applyLifeChangeReplacements(state, opp.id, -dmgRep.finalAmount);
              if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
                opp.life += lifeRep.finalDelta;
                recordTurnLifeChange(state, opp.id, lifeRep.finalDelta);
                if (lifeRep.finalDelta < 0) {
                  emitTrigger(cb, state, 'lose_life', { actorPlayerId: opp.id, xValue: Math.abs(lifeRep.finalDelta) }, events);
                }
              }
              events.push(`${stackItem.cardName} deals ${dmgRep.finalAmount} damage to ${opp.name}.`);
            }
          }
          cb.drawCards(state, controllerId, sacPower, events);
        }
        return true;
      }

      case 'honest_work_etb': {
        const hostId = sourceInst?.attachedTo;
        const host = hostId ? state.cards[hostId] : undefined;
        if (host && host.zone === 'battlefield') {
          host.tapped = true;
          for (const k of Object.keys(host.counters)) {
            if (!k.startsWith('__')) delete host.counters[k];
          }
          events.push(`Honest Work taps ${host.card.name} and removes all counters from it.`);
        }
        return true;
      }

      case 'folio_draw': {
        const x = Math.max(0, stackItem.xValue ?? 0);
        if (x > 0) {
          for (const p of state.players) {
            if (!p.eliminated) cb.drawCards(state, p.id, x, events);
          }
        }
        return true;
      }

      case 'folio_mill': {
        for (const opp of state.players) {
          if (opp.id === controllerId || opp.eliminated) continue;
          const cnt = (state.zones.hands[opp.id] ?? []).length;
          const lib = state.zones.libraries[opp.id] ?? [];
          for (let i = 0; i < cnt && lib.length > 0; i++) {
            moveCardToZone(state, lib[0], 'graveyard', { events });
          }
        }
        return true;
      }

      case 'faerie_conclave_anim': {
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        setInternalTag(sourceInst, 'animated_creature_turn', String(state.turnNumber));
        sourceInst.basePowerOverride = 2;
        sourceInst.baseToughnessOverride = 1;
        sourceInst.tempGrantedKeywords = Array.from(new Set([...(sourceInst.tempGrantedKeywords ?? []), 'Flying']));
        events.push(`Faerie Conclave becomes a 2/1 blue Faerie creature with flying until end of turn.`);
        return true;
      }

      case 'restless_reef_anim': {
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        setInternalTag(sourceInst, 'animated_creature_turn', String(state.turnNumber));
        sourceInst.basePowerOverride = 4;
        sourceInst.baseToughnessOverride = 4;
        sourceInst.tempGrantedKeywords = Array.from(new Set([...(sourceInst.tempGrantedKeywords ?? []), 'Deathtouch']));
        events.push(`Restless Reef becomes a 4/4 blue and black Shark creature with deathtouch until end of turn.`);
        return true;
      }

      case 'notorious_throng': {
        let totalOppLost = 0;
        for (const opp of state.players) {
          if (opp.id !== controllerId && !opp.eliminated) {
            totalOppLost += opp.lifeLostThisTurn ?? 0;
          }
        }
        const x = Math.max(0, totalOppLost);
        if (x > 0) {
          spawnDynamicTokens(
            state,
            controllerId,
            { count: x, name: 'Faerie Rogue', power: 1, toughness: 1, colors: ['B'], typeLine: 'Token Creature — Faerie Rogue', keywords: ['Flying'] },
            events,
            cb
          );
        }
        return true;
      }

      case 'mistveil_plains_act': {
        const whiteCount = state.zones.battlefield.filter((id) => {
          const c = state.cards[id];
          return Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && c.card.colors.includes('W'));
        }).length;
        if (whiteCount < 2) return true;
        const gy = state.zones.graveyards[controllerId] ?? [];
        const pick = gy[gy.length - 1];
        if (pick) {
          moveCardToZone(state, pick, 'library', { toOwnerId: controllerId, position: 'bottom', events });
        }
        return true;
      }

      case 'tectonic_edge_act': {
        const eligible = state.players.some((p) => {
          if (p.id === controllerId || p.eliminated) return false;
          const landCnt = state.zones.battlefield.filter((id) => {
            const c = state.cards[id];
            return Boolean(c && !isPhasedOut(c) && c.controllerId === p.id && isLand(c.card));
          }).length;
          return landCnt >= 4;
        });
        if (!eligible) return true;
        const nonbasic = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'nonbasic_land', true);
        if (nonbasic) moveCardToZone(state, nonbasic.instanceId, 'graveyard', { events });
        return true;
      }

      case 'wear_down': {
        executeRemoval(state, controllerId, stackItem, 'destroy', 'target_artifact_or_enchantment', events, cb);
        return true;
      }

      case 'rootcast_apprenticeship': {
        const mode = stackItem.chosenModes?.[0] ?? 0;
        if (mode === 0) {
          const tgt = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'own_creature', false);
          if (tgt) applyCountersToPermanent(state, tgt, '+1/+1', 2, controllerId);
        } else {
          spawnDynamicTokens(
            state,
            controllerId,
            { count: 1, name: 'Squirrel', power: 1, toughness: 1, colors: ['G'], typeLine: 'Token Creature — Squirrel' },
            events,
            cb
          );
        }
        return true;
      }

      case 'season_of_the_burrow': {
        const tgt = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'opp_nonland', true);
        if (tgt) {
          const ctrlId = tgt.controllerId;
          moveCardToZone(state, tgt.instanceId, 'exile', { events });
          cb.drawCards(state, ctrlId, 1, events);
        }
        spawnDynamicTokens(
          state,
          controllerId,
          { count: 3, name: 'Rabbit', power: 1, toughness: 1, colors: ['W'], typeLine: 'Token Creature — Rabbit' },
          events,
          cb
        );
        return true;
      }

      case 'lupinflower_act': {
        const lib = state.zones.libraries[controllerId] ?? [];
        const top = lib.slice(0, 6);
        const pick = top.find((id) => {
          const tl = (state.cards[id]?.card.typeLine ?? '').toLowerCase();
          return /\b(?:bat|bird|mouse|rabbit)\b/.test(tl);
        });
        for (const id of top) {
          if (id === pick) {
            moveCardToZone(state, id, 'hand', { toOwnerId: controllerId, events });
          } else {
            moveCardToZone(state, id, 'library', { toOwnerId: controllerId, position: 'bottom', events });
          }
        }
        return true;
      }

      case 'oakhollow_act': {
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.controllerId !== controllerId || c.enteredBattlefieldTurn !== state.turnNumber) continue;
          if (['frog', 'rabbit', 'raccoon', 'squirrel'].some((sub) => hasInstanceSubtype(state, c, sub))) {
            applyCountersToPermanent(state, c, '+1/+1', 1, controllerId, cb, events);
          }
        }
        return true;
      }

      case 'persistent_constrictor_upkeep': {
        const activeP = state.players[state.activePlayerIndex];
        if (!activeP || activeP.id === controllerId || activeP.eliminated) return true;
        const lifeRep = applyLifeChangeReplacements(state, activeP.id, -1);
        if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
          activeP.life += lifeRep.finalDelta;
          recordTurnLifeChange(state, activeP.id, lifeRep.finalDelta);
        }
        const oppCrea = state.zones.battlefield
          .map((id) => state.cards[id])
          .find((c) => c && !isPhasedOut(c) && c.controllerId === activeP.id && isCreature(c.card));
        if (oppCrea) applyCountersToPermanent(state, oppCrea, '-1/-1', 1, controllerId);
        return true;
      }

      case 'goose_mother_etb': {
        const xVal = evaluateDynamicMetric(state, controllerId, 'x', stackItem);
        if (sourceInst && sourceInst.zone === 'battlefield' && xVal > 0 && getInternalTagValue(sourceInst, 'cr122_6_applied') !== '1') {
          applyCountersToPermanent(state, sourceInst, '+1/+1', xVal, controllerId);
        }
        const foods = Math.ceil(Math.max(0, xVal) / 2);
        if (foods > 0) {
          spawnDynamicTokens(
            state,
            controllerId,
            { count: foods, name: 'Food', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Food' },
            events,
            cb
          );
        }
        return true;
      }

      case 'nykthos_paragon_gain': {
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        if (getInternalTagValue(sourceInst, 'nykthos_paragon_turn') === String(state.turnNumber)) return true;
        setInternalTag(sourceInst, 'nykthos_paragon_turn', String(state.turnNumber));
        const amt = Math.max(1, stackItem.xValue ?? controller.lifeGainedThisTurn ?? 1);
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)) {
            applyCountersToPermanent(state, c, '+1/+1', amt, controllerId);
          }
        }
        return true;
      }

      case 'venom_attack': {
        // Venom, Lethal Protector: Whenever Venom attacks, you may sacrifice another creature.
        // If you do, draw X cards, then you may put a permanent card with MV <= X from your hand onto the battlefield,
        // where X is the sacrificed creature's mana value.
        const sacCandidate = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter(
            (c): c is CardInstance =>
              Boolean(
                c &&
                  !isPhasedOut(c) &&
                  c.controllerId === controllerId &&
                  c.instanceId !== stackItem.sourceInstanceId &&
                  isCreature(c.card) &&
                  !c.isCommander
              )
          )
          .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
        if (!sacCandidate) {
          const msg = `${stackItem.cardName} declines to sacrifice (no other creature to sacrifice).`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
          return true;
        }
        const xVal = Math.max(0, sacCandidate.card.cmc ?? 0);
        const sacSnapshot = { ...sacCandidate.card };
        moveCardToZone(state, sacCandidate.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl, prevFace) =>
            cb.fireTrigger(
              state,
              'dies',
              { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
              events
            ),
        });
        emitTrigger(
          cb,
          state,
          'sacrifice',
          { sourceInstanceId: sacCandidate.instanceId, actorPlayerId: controllerId, sacrificedCard: sacSnapshot },
          events
        );
        if (xVal > 0) {
          cb.drawCards(state, controllerId, xVal, events);
        }
        const handIds = state.zones.hands[controllerId] ?? [];
        const cheatPerm = handIds
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && isPermanentCard(c.card) && (c.card.cmc ?? 0) <= xVal))
          .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
        if (cheatPerm) {
          moveCardToZone(state, cheatPerm.instanceId, 'battlefield', {
            toOwnerId: controllerId,
            tapped: false,
            events,
            onEnteredBattlefield: (enteredId) => {
              cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
              if (state.cards[enteredId] && isLand(state.cards[enteredId].card)) {
                cb.fireTrigger(state, 'landfall', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
              }
            },
          });
        }
        const msg = `${stackItem.cardName} sacrifices ${sacCandidate.card.name} (MV ${xVal}), draws ${xVal} card(s)${cheatPerm ? `, and puts ${cheatPerm.card.name} onto the battlefield` : ''}.`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        return true;
      }

      // ======================================================================
      // Wave F1 Non-Creature & Flagged Bug Handlers
      // ======================================================================

      case 'f1_curse_pierced_heart': {
        const stackPlayerRef = stackItem.targets.find(
          (t): t is { type: 'player'; playerId: string } => t.type === 'player'
        );
        const enchPid =
          (sourceInst && sourceInst.zone === 'battlefield'
            ? getInternalTagValue(sourceInst, 'enchanted_player')
            : null) ??
          (sourceInst &&
          sourceInst.zone === 'battlefield' &&
          sourceInst.attachedTo &&
          state.players.some((p) => p.id === sourceInst.attachedTo)
            ? sourceInst.attachedTo
            : null) ??
          stackPlayerRef?.playerId ??
          null;
        const explicitPw = stackItem.targets.find((t) => t.type === 'card');
        if (explicitPw && explicitPw.type === 'card') {
          const pw = state.cards[explicitPw.instanceId];
          if (pw && pw.zone === 'battlefield' && !isPhasedOut(pw) && isActivePlaneswalker(pw) && (!enchPid || pw.controllerId === enchPid)) {
            dealDamageToCreatureOrPlaneswalker(state, stackItem.sourceInstanceId, controllerId, pw, 1, events, cb, stackItem.card);
            return true;
          }
        }
        const targetPlayer = enchPid ? state.players.find((p) => p.id === enchPid && !p.eliminated) : undefined;
        if (targetPlayer) {
          dealDamageToPlayer(state, stackItem.sourceInstanceId, controllerId, targetPlayer, 1, events, cb);
          events.push(`Curse of the Pierced Heart deals 1 damage to ${targetPlayer.name}.`);
        }
        return true;
      }

      case 'f1_curse_verbosity': {
        const stackPlayerRef = stackItem.targets.find(
          (t): t is { type: 'player'; playerId: string } => t.type === 'player'
        );
        const enchPid =
          (sourceInst && sourceInst.zone === 'battlefield'
            ? getInternalTagValue(sourceInst, 'enchanted_player')
            : null) ??
          (sourceInst &&
          sourceInst.zone === 'battlefield' &&
          sourceInst.attachedTo &&
          state.players.some((p) => p.id === sourceInst.attachedTo)
            ? sourceInst.attachedTo
            : null) ??
          stackPlayerRef?.playerId ??
          null;
        cb.drawCards(state, controllerId, 1, events);
        const oppAttackers = new Set<string>();
        for (const a of state.combat.attackers) {
          if (a.defendingPlaneswalkerId) continue;
          if (enchPid && a.defendingPlayerId !== enchPid) continue;
          const atkCard = state.cards[a.attackerId];
          if (atkCard && atkCard.controllerId !== controllerId) {
            oppAttackers.add(atkCard.controllerId);
          }
        }
        for (const oppId of oppAttackers) {
          const opp = state.players.find((p) => p.id === oppId && !p.eliminated);
          if (opp) cb.drawCards(state, opp.id, 1, events);
        }
        events.push(`Curse of Verbosity: ${controller.name} draws a card${oppAttackers.size > 0 ? ` and ${oppAttackers.size} attacking opponent(s) draw a card` : ''}.`);
        return true;
      }

      case 'f1_trespassers_curse': {
        const stackPlayerRef = stackItem.targets.find(
          (t): t is { type: 'player'; playerId: string } => t.type === 'player'
        );
        const enchPid =
          (sourceInst && sourceInst.zone === 'battlefield'
            ? getInternalTagValue(sourceInst, 'enchanted_player')
            : null) ??
          (sourceInst &&
          sourceInst.zone === 'battlefield' &&
          sourceInst.attachedTo &&
          state.players.some((p) => p.id === sourceInst.attachedTo)
            ? sourceInst.attachedTo
            : null) ??
          stackPlayerRef?.playerId ??
          null;
        if (enchPid) {
          applyLifeDelta(state, enchPid, -1, events, cb);
        }
        applyLifeDelta(state, controllerId, 1, events, cb);
        events.push(`Trespasser's Curse drains 1 life.`);
        return true;
      }

      case 'f1_paradox_haze': {
        const stackPlayerRef = stackItem.targets.find(
          (t): t is { type: 'player'; playerId: string } => t.type === 'player'
        );
        const enchPid =
          (sourceInst && sourceInst.zone === 'battlefield'
            ? getInternalTagValue(sourceInst, 'enchanted_player')
            : null) ??
          (sourceInst &&
          sourceInst.zone === 'battlefield' &&
          sourceInst.attachedTo &&
          state.players.some((p) => p.id === sourceInst.attachedTo)
            ? sourceInst.attachedTo
            : null) ??
          stackPlayerRef?.playerId ??
          state.players[state.activePlayerIndex]?.id ??
          null;
        if (enchPid) {
          const anchor = getStablePlayerTagAnchor(state, enchPid);
          if (anchor) {
            const key = `extra_upkeeps_t${state.turnNumber}`;
            const cur = parseInt(getInternalTagValue(anchor, key) ?? '0', 10) || 0;
            setInternalTag(anchor, key, String(cur + 1));
            const targetP = state.players.find((p) => p.id === enchPid);
            const msg = `Paradox Haze grants ${targetP?.name ?? 'enchanted player'} an additional upkeep step after this step.`;
            events.push(msg);
            appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'Paradox Haze' });
          }
        }
        return true;
      }

      case 'f1_tap_enchanted': {
        const host = sourceInst?.attachedTo ? state.cards[sourceInst.attachedTo] : undefined;
        if (host && host.zone === 'battlefield' && !isPhasedOut(host) && !host.tapped) {
          host.tapped = true;
          events.push(`${stackItem.cardName} taps ${host.card.name}.`);
        }
        return true;
      }

      case 'f1_combat_research_draw': {
        const host = sourceInst?.attachedTo ? state.cards[sourceInst.attachedTo] : undefined;
        const drawerId = host?.controllerId ?? controllerId;
        cb.drawCards(state, drawerId, 1, events);
        return true;
      }

      case 'f1_exile_enchanted': {
        const host = sourceInst?.attachedTo ? state.cards[sourceInst.attachedTo] : undefined;
        if (host && host.zone === 'battlefield' && !isPhasedOut(host)) {
          moveCardToZone(state, host.instanceId, 'exile', { events });
          const msg = `${stackItem.cardName} exiles ${host.card.name}.`;
          events.push(msg);
          appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        }
        return true;
      }

      case 'f1_attach_aura_own_creature': {
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const lm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const explicitRef = stackItem.targets.find((t) => t.type === 'card');
        let chosen: CardInstance | undefined;
        if (explicitRef && explicitRef.type === 'card') {
          const cand = state.cards[explicitRef.instanceId];
          if (
            cand &&
            cand.zone === 'battlefield' &&
            !isPhasedOut(cand) &&
            cand.controllerId === controllerId &&
            canTargetPermanent(state, cand.instanceId, controllerId, lm) &&
            isLegalAuraHost(sourceInst, cand, lm, state.turnNumber, getEffectiveKeywords(state, cand.instanceId, lm), state)
          ) {
            chosen = cand;
          }
        }
        if (!chosen && stackItem.targets.length === 0) {
          chosen = state.zones.battlefield
            .map((id) => state.cards[id])
            .filter(
              (c): c is CardInstance =>
                Boolean(
                  c &&
                    !isPhasedOut(c) &&
                    c.controllerId === controllerId &&
                    c.instanceId !== sourceInst.attachedTo &&
                    canTargetPermanent(state, c.instanceId, controllerId, lm) &&
                    isLegalAuraHost(sourceInst, c, lm, state.turnNumber, getEffectiveKeywords(state, c.instanceId, lm), state)
                )
            )
            .sort((a, b) => (getEffectivePowerToughness(state, b.instanceId, lm)?.power ?? 0) - (getEffectivePowerToughness(state, a.instanceId, lm)?.power ?? 0))[0];
        }
        if (chosen) {
          sourceInst.attachedTo = chosen.instanceId;
          setInternalTag(sourceInst, 'attached_turn', String(state.turnNumber));
          setInternalTag(sourceInst, 'attached_seq', String(state.actionSequence));
          events.push(`${sourceInst.card.name} attaches to ${chosen.card.name}.`);
        }
        return true;
      }

      case 'f1_idolized_pump': {
        const host = sourceInst?.attachedTo ? state.cards[sourceInst.attachedTo] : undefined;
        if (host && host.zone === 'battlefield' && !isPhasedOut(host)) {
          const lm = hasActiveLayerEffects(state)
            ? evaluateContinuousEffects(state, { battlefieldOnly: true })
            : null;
          let x = 0;
          for (const id of state.zones.battlefield) {
            const c = state.cards[id];
            if (!c || isPhasedOut(c) || c.controllerId !== host.controllerId) continue;
            const cIsLand = lm?.[id] ? lm[id].isLand : isLand(c.card);
            if (!cIsLand) x++;
          }
          if (x > 0) {
            host.tempPowerMod += x;
            host.tempToughnessMod += x;
            events.push(`Idolized gives ${host.card.name} +${x}/+${x} until end of turn.`);
          }
        }
        return true;
      }

      case 'f1_songbirds_blessing': {
        const lib = state.zones.libraries[controllerId] ?? [];
        if (lib.length === 0) return true;
        const revealed: string[] = [];
        let foundAuraId: string | null = null;
        for (const id of [...lib]) {
          revealed.push(id);
          const c = state.cards[id];
          if (c && isAura(c.card)) {
            foundAuraId = id;
            break;
          }
        }
        const restIds = revealed.filter((id) => id !== foundAuraId);
        if (foundAuraId) {
          const auraInst = state.cards[foundAuraId];
          if (auraInst) {
            const legalHost = findLegalAuraHost(state, auraInst, controllerId);
            if (legalHost) {
              if (legalHost.kind === 'player') {
                auraInst.attachedTo = legalHost.id;
                setInternalTag(auraInst, 'enchanted_player', legalHost.id);
              } else {
                auraInst.attachedTo = legalHost.id;
              }
              setInternalTag(auraInst, 'attached_turn', String(state.turnNumber));
              setInternalTag(auraInst, 'attached_seq', String(state.actionSequence));
              moveCardToZone(state, foundAuraId, 'battlefield', {
                toOwnerId: controllerId,
                revealTo: ['all'],
                events,
                onEnteredBattlefield: (enteredId) =>
                  cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events),
              });
              const msg = `Songbirds' Blessing puts ${auraInst.card.name} onto the battlefield.`;
              events.push(msg);
              appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: auraInst.card.name });
            } else {
              moveCardToZone(state, foundAuraId, 'hand', { toOwnerId: controllerId, revealTo: ['all'], events });
              const msg = `Songbirds' Blessing reveals ${auraInst.card.name} and puts it into ${controller.name}'s hand (no legal host).`;
              events.push(msg);
              appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: auraInst.card.name });
            }
          }
        }
        if (restIds.length > 0) {
          const shuf = shuffleArray(restIds, state.rngSeed);
          state.rngSeed = shuf.nextSeed;
          for (const id of shuf.value) {
            moveCardToZone(state, id, 'library', { toOwnerId: controllerId, position: 'bottom', events });
          }
        }
        return true;
      }

      case 'f1_explorers_scope': {
        const lib = state.zones.libraries[controllerId] ?? [];
        const topId = lib[0];
        if (!topId) return true;
        const topCard = state.cards[topId];
        if (topCard && isLand(topCard.card)) {
          moveCardToZone(state, topId, 'battlefield', {
            toOwnerId: controllerId,
            tapped: true,
            revealTo: ['all'],
            events,
            onEnteredBattlefield: (enteredId) => {
              cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
              cb.fireTrigger(state, 'landfall', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
            },
          });
          const msg = `Explorer's Scope puts ${topCard.card.name} onto the battlefield tapped.`;
          events.push(msg);
          appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: topCard.card.name });
        } else {
          // Private peek — NEVER leak nonland card name into public state.log!
          const msg = `${controller.name} looks at the top card of their library with Explorer's Scope (leaves it on top).`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: "Explorer's Scope" });
        }
        return true;
      }

      case 'f1_pip_boy_3000': {
        if (stackItem.chosenModes && stackItem.chosenModes.length > 0) {
          executePipBoyMode(state, controllerId, sourceInst, stackItem.chosenModes[0], events, cb);
          return true;
        }
        if (!controller.isBot && !state.pendingChoice) {
          state.pendingChoice = {
            id: `choice_pipboy_${state.actionSequence}_${sourceInst?.instanceId ?? 'src'}`,
            kind: 'modal',
            playerId: controllerId,
            prompt: 'Pip-Boy 3000 — Choose one:',
            sourceInstanceId: sourceInst?.instanceId,
            stackItemId: stackItem.id,
            cardName: 'Pip-Boy 3000',
            minSelections: 1,
            maxSelections: 1,
            options: [
              { id: 'mode_0', label: 'V.A.T.S. — Draw a card, then discard a card.' },
              { id: 'mode_1', label: 'S.P.E.C.I.A.L. — Put a +1/+1 counter on equipped creature.' },
              { id: 'mode_2', label: 'Fast Travel — Untap up to two target lands.' },
            ],
          };
          events.push(`${controller.name} must choose a mode for Pip-Boy 3000.`);
          return true;
        }
        // Smart bot / fallback choice: Fast Travel if >=2 tapped own lands, else S.P.E.C.I.A.L. if host alive, else V.A.T.S.
        const tappedLandsCount = state.zones.battlefield.filter((id) => {
          const c = state.cards[id];
          return Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && c.tapped && isLand(c.card));
        }).length;
        const host = sourceInst?.attachedTo ? state.cards[sourceInst.attachedTo] : undefined;
        const autoMode = tappedLandsCount >= 2 ? 2 : host && host.zone === 'battlefield' ? 1 : 0;
        executePipBoyMode(state, controllerId, sourceInst, autoMode, events, cb);
        return true;
      }

      case 'f1_sword_wealth_power': {
        spawnDynamicTokens(
          state,
          controllerId,
          { count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' },
          events,
          cb
        );
        const anchor = getStablePlayerTagAnchor(state, controllerId) ?? sourceInst;
        if (anchor) {
          const key = `sword_copy_inst_sorc_t${state.turnNumber}`;
          const cur = parseInt(getInternalTagValue(anchor, key) ?? '0', 10) || 0;
          setInternalTag(anchor, key, String(cur + 1));
        }
        const msg = `Sword of Wealth and Power creates a Treasure token and prepares to copy ${controller.name}'s next instant or sorcery spell this turn.`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'Sword of Wealth and Power' });
        return true;
      }

      case 'f1_key_to_the_vault': {
        const n = Math.max(0, stackItem.xValue ?? 1);
        const lib = state.zones.libraries[controllerId] ?? [];
        const looked = lib.slice(0, Math.min(n, lib.length));
        if (looked.length === 0) return true;
        const bestNonland = looked
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && !isLand(c.card)))
          .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
        const rest = looked.filter((id) => id !== bestNonland?.instanceId);
        if (bestNonland) {
          moveCardToZone(state, bestNonland.instanceId, 'exile', { revealTo: ['all'], events });
          setInternalTag(bestNonland, 'free_cast_exile', `${controllerId}@${state.turnNumber}`);
          const msg = `The Key to the Vault exiles ${bestNonland.card.name} (${controller.name} may cast it without paying its mana cost).`;
          events.push(msg);
          appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: 'The Key to the Vault' });
        } else {
          const msg = `${controller.name} looks at the top ${looked.length} card(s) with The Key to the Vault and puts them on the bottom.`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'The Key to the Vault' });
        }
        if (rest.length > 0) {
          const shuf = shuffleArray(rest, state.rngSeed);
          state.rngSeed = shuf.nextSeed;
          for (const id of shuf.value) {
            moveCardToZone(state, id, 'library', { toOwnerId: controllerId, position: 'bottom', events });
          }
        }
        return true;
      }

      case 'f1_double_equipped_power': {
        const host = sourceInst?.attachedTo ? state.cards[sourceInst.attachedTo] : undefined;
        if (host && host.zone === 'battlefield' && !isPhasedOut(host)) {
          const pow = Math.max(0, getEffectivePowerToughness(state, host.instanceId)?.power ?? 0);
          if (pow > 0) {
            host.tempPowerMod += pow;
            events.push(`Two-Handed Axe doubles ${host.card.name}'s power (+${pow}/+0 until end of turn).`);
          }
        }
        return true;
      }

      case 'f1_black_market_mana': {
        const n = Math.max(0, sourceInst?.counters['charge'] ?? 0);
        if (n > 0) {
          controller.manaPool.B += n;
          const msg = `Black Market adds ${n} {B} to ${controller.name}'s mana pool.`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'Black Market' });
        }
        return true;
      }

      case 'f1_court_of_ardenvale': {
        const gyIds = state.zones.graveyards[controllerId] ?? [];
        const isMonarch = (state as GameStateWithMonarch).monarchPlayerId === controllerId;
        const eligible = (c: CardInstance | undefined): boolean =>
          Boolean(c && c.zone === 'graveyard' && isPermanentCard(c.card) && (c.card.cmc ?? 0) <= 3);
        const explicitRef = stackItem.targets.find((t) => t.type === 'card');
        let chosen: CardInstance | undefined;
        if (explicitRef && explicitRef.type === 'card') {
          const cand = state.cards[explicitRef.instanceId];
          if (eligible(cand) && gyIds.includes(explicitRef.instanceId)) chosen = cand;
        }
        if (!chosen && stackItem.targets.length === 0) {
          chosen = [...gyIds]
            .reverse()
            .map((id) => state.cards[id])
            .filter((c): c is CardInstance => eligible(c))
            .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
        }
        if (chosen) {
          if (isMonarch) {
            if (isAura(chosen.card)) {
              const legalHost = findLegalAuraHost(state, chosen, controllerId);
              if (!legalHost) {
                moveCardToZone(state, chosen.instanceId, 'hand', { toOwnerId: controllerId, revealTo: ['all'], events });
                return true;
              }
              chosen.attachedTo = legalHost.id;
              if (legalHost.kind === 'player') setInternalTag(chosen, 'enchanted_player', legalHost.id);
              setInternalTag(chosen, 'attached_turn', String(state.turnNumber));
              setInternalTag(chosen, 'attached_seq', String(state.actionSequence));
            }
            chosen.controllerId = controllerId;
            const enterTapped = evaluateEnteredTapped(state, chosen.instanceId).entersTapped;
            moveCardToZone(state, chosen.instanceId, 'battlefield', {
              toOwnerId: controllerId,
              tapped: enterTapped,
              events,
              onEnteredBattlefield: (enteredId) => {
                cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
                if (state.cards[enteredId] && isLand(state.cards[enteredId].card)) {
                  cb.fireTrigger(state, 'landfall', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
                }
              },
            });
            const msg = `Court of Ardenvale (Monarch) returns ${chosen.card.name} to the battlefield.`;
            events.push(msg);
            appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: 'Court of Ardenvale' });
          } else {
            moveCardToZone(state, chosen.instanceId, 'hand', { toOwnerId: controllerId, revealTo: ['all'], events });
            const msg = `Court of Ardenvale returns ${chosen.card.name} to ${controller.name}'s hand.`;
            events.push(msg);
            appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: 'Court of Ardenvale' });
          }
        }
        return true;
      }

      case 'f1_court_of_garenbrig': {
        const lm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const explicitCreas = stackItem.targets
          .filter((t): t is Extract<TargetRef, { type: 'card' }> => t.type === 'card')
          .map((t) => state.cards[t.instanceId])
          .filter(
            (c): c is CardInstance =>
              Boolean(
                c &&
                  c.zone === 'battlefield' &&
                  !isPhasedOut(c) &&
                  (lm?.[c.instanceId] ? lm[c.instanceId].isCreature : isActiveCreature(c, state.turnNumber)) &&
                  canTargetPermanent(state, c.instanceId, controllerId, lm)
              )
          )
          .slice(0, 2);
        const ownCreas = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter(
            (c): c is CardInstance =>
              Boolean(
                c &&
                  !isPhasedOut(c) &&
                  c.controllerId === controllerId &&
                  (lm?.[c.instanceId] ? lm[c.instanceId].isCreature : isActiveCreature(c, state.turnNumber)) &&
                  canTargetPermanent(state, c.instanceId, controllerId, lm)
              )
          )
          .sort((a, b) => (getEffectivePowerToughness(state, b.instanceId, lm)?.power ?? 0) - (getEffectivePowerToughness(state, a.instanceId, lm)?.power ?? 0));
        const chosen = explicitCreas.length > 0 ? explicitCreas : ownCreas.slice(0, 2);
        if (chosen.length === 1) {
          applyCountersToPermanent(state, chosen[0], '+1/+1', 2, controllerId, cb, events);
        } else if (chosen.length >= 2) {
          applyCountersToPermanent(state, chosen[0], '+1/+1', 1, controllerId, cb, events);
          applyCountersToPermanent(state, chosen[1], '+1/+1', 1, controllerId, cb, events);
        }
        const isMonarch = (state as GameStateWithMonarch).monarchPlayerId === controllerId;
        if (isMonarch) {
          for (const id of state.zones.battlefield) {
            const c = state.cards[id];
            if (!c || isPhasedOut(c) || c.controllerId !== controllerId) continue;
            const cIsCrea = lm?.[id] ? lm[id].isCreature : isActiveCreature(c, state.turnNumber);
            if (!cIsCrea) continue;
            const cur = c.counters['+1/+1'] ?? 0;
            if (cur > 0) {
              applyCountersToPermanent(state, c, '+1/+1', cur, controllerId, cb, events);
            }
          }
          events.push(`Court of Garenbrig (Monarch) doubles +1/+1 counters on ${controller.name}'s creatures.`);
        }
        return true;
      }

      case 'f1_jeskai_pump_untap': {
        const lm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        let cnt = 0;
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.controllerId !== controllerId) continue;
          const cIsCrea = lm?.[id] ? lm[id].isCreature : isActiveCreature(c, state.turnNumber);
          if (!cIsCrea) continue;
          c.tempPowerMod += 1;
          c.tempToughnessMod += 1;
          if (c.tapped) {
            c.tapped = false;
            pushKeyToTheCityUntapTrigger(state, c);
          }
          cnt++;
        }
        events.push(`Jeskai Ascendancy gives ${cnt} creature(s) +1/+1 until end of turn and untaps them.`);
        return true;
      }

      case 'f1_jeskai_loot': {
        cb.drawCards(state, controllerId, 1, events);
        const hand = state.zones.hands[controllerId] ?? [];
        if (hand.length > 0) {
          const discId = hand[hand.length - 1];
          moveCardToZone(state, discId, 'graveyard', { events });
          emitTrigger(cb, state, 'discard', { sourceInstanceId: discId, actorPlayerId: controllerId }, events);
        }
        return true;
      }

      case 'f1_legions_initiative_act': {
        if (sourceInst && sourceInst.zone === 'battlefield') {
          moveCardToZone(state, sourceInst.instanceId, 'exile', { events });
        }
        const lm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const ownCreas = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => {
            if (!c || isPhasedOut(c) || c.controllerId !== controllerId) return false;
            return lm?.[c.instanceId] ? lm[c.instanceId].isCreature : isActiveCreature(c, state.turnNumber);
          });
        for (const c of ownCreas) {
          const wasToken = c.isToken;
          const origOwner = c.ownerId;
          moveCardToZone(state, c.instanceId, 'exile', { skipCommanderReplacement: true, events });
          if (!wasToken && state.cards[c.instanceId]) {
            setInternalTag(state.cards[c.instanceId], 'legions_return_next_combat', origOwner);
          }
        }
        const msg = `Legion's Initiative exiles itself and ${ownCreas.length} creature(s) until the next combat phase.`;
        events.push(msg);
        appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: "Legion's Initiative" });
        return true;
      }

      case 'f1_nine_lives_exile': {
        if (sourceInst && sourceInst.zone === 'battlefield' && (sourceInst.counters['incarnation'] ?? 0) >= 9) {
          moveCardToZone(state, sourceInst.instanceId, 'exile', { events });
          const msg = `Nine Lives has 9+ incarnation counters and is exiled!`;
          events.push(msg);
          appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: 'Nine Lives' });
        }
        return true;
      }

      case 'f1_lose_game_self': {
        if (hasPlatinumAngelEffect(state, controllerId)) {
          events.push(`${controller.name} can't lose the game.`);
          return true;
        }
        eliminatePlayer(state, controller, 'effect', events);
        checkWinCondition(state, events);
        return true;
      }

      case 'f1_oring_exile': {
        const lm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const isEligible = (c: CardInstance | undefined): boolean => {
          if (!c || c.zone !== 'battlefield' || isPhasedOut(c)) return false;
          if (c.instanceId === stackItem.sourceInstanceId) return false;
          const cIsLand = lm?.[c.instanceId] ? lm[c.instanceId].isLand : isLand(c.card);
          if (cIsLand) return false;
          return canTargetPermanent(state, c.instanceId, controllerId, lm);
        };
        const explicitRef = stackItem.targets.find((t) => t.type === 'card');
        let tgt: CardInstance | undefined;
        if (explicitRef && explicitRef.type === 'card') {
          const cand = state.cards[explicitRef.instanceId];
          if (isEligible(cand)) tgt = cand;
        }
        if (!tgt && stackItem.targets.length === 0) {
          const allElig = state.zones.battlefield
            .map((id) => state.cards[id])
            .filter((c): c is CardInstance => isEligible(c));
          tgt =
            allElig
              .filter((c) => c.controllerId !== controllerId)
              .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0] ??
            allElig[0];
        }
        if (tgt) {
          const wasToken = tgt.isToken;
          moveCardToZone(state, tgt.instanceId, 'exile', { events });
          // Classic Oblivion Ring ruling: if Oblivion Ring already left BF before ETB resolved, card stays exiled forever!
          if (!wasToken && sourceInst && sourceInst.zone === 'battlefield') {
            setInternalTag(sourceInst, 'oring_exiled_id', tgt.instanceId);
          }
          const msg = `Oblivion Ring exiles ${tgt.card.name}.`;
          events.push(msg);
          appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: 'Oblivion Ring' });
        }
        return true;
      }

      case 'f1_oring_return': {
        // CR 400.7: Read ONLY the LTB-snapshotted exiled card ID from `stackItem.targets` so flickering
        // Oblivion Ring before its first ETB resolves never prematurely returns the second ETB's exiled card!
        const snapRef = stackItem.targets.find(
          (t): t is { type: 'card'; instanceId: string } => t.type === 'card'
        );
        const exiledId = snapRef?.instanceId ?? null;
        if (sourceInst && exiledId && getInternalTagValue(sourceInst, 'oring_exiled_id') === exiledId) {
          removeInternalTag(sourceInst, 'oring_exiled_id');
        }
        if (exiledId) {
          const exiled = state.cards[exiledId];
          if (exiled && exiled.zone === 'exile') {
            if (isAura(exiled.card)) {
              const legalHost = findLegalAuraHost(state, exiled, exiled.ownerId);
              if (!legalHost) return true;
              exiled.attachedTo = legalHost.id;
              if (legalHost.kind === 'player') setInternalTag(exiled, 'enchanted_player', legalHost.id);
            }
            exiled.controllerId = exiled.ownerId;
            const enterTapped = evaluateEnteredTapped(state, exiled.instanceId).entersTapped;
            moveCardToZone(state, exiled.instanceId, 'battlefield', {
              toOwnerId: exiled.ownerId,
              tapped: enterTapped,
              events,
              onEnteredBattlefield: (enteredId) => {
                cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: exiled.ownerId }, events);
                if (state.cards[enteredId] && isLand(state.cards[enteredId].card)) {
                  cb.fireTrigger(state, 'landfall', { sourceInstanceId: enteredId, actorPlayerId: exiled.ownerId }, events);
                }
              },
            });
            const msg = `Oblivion Ring returns ${exiled.card.name} to the battlefield.`;
            events.push(msg);
            appendLog(state, 'zone', msg, { actorPlayerId: exiled.ownerId, cardName: 'Oblivion Ring' });
          }
        }
        return true;
      }

      case 'f1_paladin_class_l3': {
        const atkIds = state.combat.attackers.map((a) => a.attackerId);
        if (atkIds.length === 0) return true;
        const lm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const explicitRef = stackItem.targets.find((t) => t.type === 'card');
        let tgt: CardInstance | undefined;
        if (explicitRef && explicitRef.type === 'card' && atkIds.includes(explicitRef.instanceId)) {
          const cand = state.cards[explicitRef.instanceId];
          if (cand && cand.zone === 'battlefield' && !isPhasedOut(cand) && canTargetPermanent(state, cand.instanceId, controllerId, lm)) {
            tgt = cand;
          }
        }
        if (!tgt && stackItem.targets.length === 0) {
          tgt = atkIds
            .map((id) => state.cards[id])
            .filter((c): c is CardInstance => Boolean(c && c.zone === 'battlefield' && !isPhasedOut(c) && c.controllerId === controllerId && canTargetPermanent(state, c.instanceId, controllerId, lm)))
            .sort((a, b) => (getEffectivePowerToughness(state, b.instanceId, lm)?.power ?? 0) - (getEffectivePowerToughness(state, a.instanceId, lm)?.power ?? 0))[0];
        }
        if (tgt) {
          const bonus = Math.max(0, atkIds.length - 1);
          tgt.tempPowerMod += bonus;
          tgt.tempToughnessMod += bonus;
          tgt.tempGrantedKeywords = Array.from(new Set([...(tgt.tempGrantedKeywords ?? []), 'Double strike']));
          events.push(`Paladin Class (Level 3) gives ${tgt.card.name} +${bonus}/+${bonus} and double strike until end of turn.`);
        }
        return true;
      }

      case 'f1_protection_racket': {
        const ctrlIdx = state.players.findIndex((p) => p.id === controllerId);
        if (ctrlIdx === -1) return true;
        const orderedOpps: PlayerState[] = [];
        for (let offset = 1; offset < state.players.length; offset++) {
          const p = state.players[(ctrlIdx + offset) % state.players.length];
          if (p && !p.eliminated && p.id !== controllerId) orderedOpps.push(p);
        }
        for (const opp of orderedOpps) {
          const lib = state.zones.libraries[controllerId] ?? [];
          const topId = lib[0];
          if (!topId) break;
          const topCard = state.cards[topId];
          if (!topCard) break;
          const mv = Math.max(0, topCard.card.cmc ?? 0);
          // Opponent may pay mv life to exile it; otherwise put it into controller's hand.
          const wantsToPay = !isLand(topCard.card) && mv > 0 && mv <= 5 && opp.life > mv + 6;
          if (wantsToPay && payLifeWithAshiokReplacement(state, opp.id, mv, events).paid) {
            moveCardToZone(state, topId, 'exile', { revealTo: ['all'], events });
            const msg = `Protection Racket reveals ${topCard.card.name}: ${opp.name} pays ${mv} life to exile it.`;
            events.push(msg);
            appendLog(state, 'zone', msg, { actorPlayerId: opp.id, cardName: topCard.card.name });
          } else {
            moveCardToZone(state, topId, 'hand', { toOwnerId: controllerId, revealTo: ['all'], events });
            const msg = `Protection Racket reveals ${topCard.card.name}: ${opp.name} declines — put into ${controller.name}'s hand.`;
            events.push(msg);
            appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: topCard.card.name });
          }
        }
        return true;
      }

      case 'f1_revel_in_riches_win': {
        const lm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        let treasures = 0;
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.controllerId !== controllerId) continue;
          const tl = (lm?.[id]?.typeLine ?? getActiveFaceTypeLine(c)).toLowerCase();
          if (tl.includes('treasure')) treasures++;
        }
        if (treasures >= 10) {
          const oppBlocked = state.players.some(
            (p) => !p.eliminated && p.id !== controllerId && hasPlatinumAngelEffect(state, p.id)
          );
          if (!oppBlocked) {
            state.winnerId = controllerId;
            state.winnerIds = [controllerId];
            state.status = 'finished';
            state.completedAt = new Date().toISOString();
            const msg = `${controller.name} wins the game with Revel in Riches (${treasures} Treasures)!`;
            events.push(msg);
            appendLog(state, 'system', msg, { actorPlayerId: controllerId, cardName: 'Revel in Riches' });
          }
        }
        return true;
      }

      case 'f1_sphinxs_tutelage': {
        const opp = findTargetPlayer(state, stackItem.targets, controllerId, true);
        if (!opp) return true;
        let totalMilled = 0;
        for (let iter = 0; iter < 120; iter++) {
          const lib = state.zones.libraries[opp.id] ?? [];
          if (lib.length === 0) break;
          const milledCards: CardInstance[] = [];
          for (let k = 0; k < 2; k++) {
            const topId = state.zones.libraries[opp.id]?.[0];
            if (!topId) break;
            const inst = state.cards[topId];
            moveCardToZone(state, topId, 'graveyard', { events });
            if (inst) milledCards.push(inst);
            totalMilled++;
          }
          if (milledCards.length < 2) break;
          const [a, b] = milledCards;
          if (isLand(a.card) || isLand(b.card)) break;
          const sharesColor = a.card.colors.some((col) => b.card.colors.includes(col));
          if (!sharesColor) break;
        }
        const msg = `Sphinx's Tutelage mills ${totalMilled} card(s) from ${opp.name}.`;
        events.push(msg);
        appendLog(state, 'zone', msg, { actorPlayerId: opp.id, cardName: "Sphinx's Tutelage" });
        return true;
      }

      case 'f1_spiked_corridor_unlock': {
        spawnDynamicTokens(
          state,
          controllerId,
          {
            count: 3,
            name: 'Devil',
            power: 1,
            toughness: 1,
            colors: ['R'],
            typeLine: 'Token Creature — Devil',
            oracleText: 'When this creature dies, it deals 1 damage to any target.',
          },
          events,
          cb
        );
        const msg = `Spiked Corridor creates three 1/1 red Devil creature tokens.`;
        events.push(msg);
        appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: 'Spiked Corridor // Torture Pit' });
        return true;
      }

      case 'f1_unlock_room_door': {
        const doorIdx = parts[2] === '1' ? 1 : 0;
        if (sourceInst && sourceInst.zone === 'battlefield') {
          const tagKey = `room_door_${doorIdx}`;
          if (getInternalTagValue(sourceInst, tagKey) !== '1') {
            setInternalTag(sourceInst, tagKey, '1');
            const doorName = doorIdx === 0 ? 'Spiked Corridor' : 'Torture Pit';
            const msg = `${controller.name} unlocks ${doorName}.`;
            events.push(msg);
            appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: sourceInst.card.name });
            if (doorIdx === 0) {
              executeDynamicInternal(state, 'v4:f1_spiked_corridor_unlock', stackItem, events, cb, depth + 1);
            }
          }
        }
        return true;
      }

      case 'f1_trail_of_crumbs_sac': {
        const paid = tryPayManaWithAutoTap(state, controller, parseManaCost('{1}'), 0, 0, events, cb);
        if (!paid) return true;
        const lib = state.zones.libraries[controllerId] ?? [];
        const top = lib.slice(0, Math.min(2, lib.length));
        if (top.length === 0) return true;
        const pick = top
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && isPermanentCard(c.card)))
          .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
        for (const id of top) {
          if (pick && id === pick.instanceId) {
            moveCardToZone(state, id, 'hand', { toOwnerId: controllerId, revealTo: ['all'], events });
          } else {
            moveCardToZone(state, id, 'library', { toOwnerId: controllerId, position: 'bottom', events });
          }
        }
        const msg = pick
          ? `Trail of Crumbs reveals ${pick.card.name} and puts it into ${controller.name}'s hand.`
          : `Trail of Crumbs puts ${top.length} card(s) on the bottom of ${controller.name}'s library.`;
        events.push(msg);
        appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: 'Trail of Crumbs' });
        return true;
      }

      case 'f1_firdoch_core_anim': {
        if (sourceInst && sourceInst.zone === 'battlefield') {
          setInternalTag(sourceInst, 'animated_creature_turn', `${state.turnNumber}:4/4`);
          events.push(`Firdoch Core becomes a 4/4 artifact creature until end of turn.`);
        }
        return true;
      }

      case 'f1_hithlain_rope_ramp':
      case 'f1_hithlain_rope_draw': {
        if (cmd === 'f1_hithlain_rope_ramp') {
          executeTutor(state, controllerId, stackItem, 'basic_land', 'battlefield', true, 1, undefined, events, cb);
        } else {
          cb.drawCards(state, controllerId, 1, events);
        }
        if (sourceInst && sourceInst.zone === 'battlefield') {
          const alive = state.players.filter((p) => !p.eliminated);
          const idx = alive.findIndex((p) => p.id === controllerId);
          if (alive.length > 1 && idx !== -1) {
            const rightPlayer = alive[(idx + alive.length - 1) % alive.length];
            sourceInst.controllerId = rightPlayer.id;
            const msg = `Hithlain Rope passes control to ${rightPlayer.name}.`;
            events.push(msg);
            appendLog(state, 'ability', msg, { actorPlayerId: rightPlayer.id, cardName: 'Hithlain Rope' });
          }
        }
        return true;
      }

      case 'f1_hyldas_crown_draw': {
        const lm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        let tappedOpps = 0;
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.controllerId === controllerId || !c.tapped) continue;
          const cIsCrea = lm?.[id] ? lm[id].isCreature : isActiveCreature(c, state.turnNumber);
          if (cIsCrea) tappedOpps++;
        }
        if (tappedOpps > 0) {
          cb.drawCards(state, controllerId, tappedOpps, events);
        }
        events.push(`Hylda's Crown of Winter draws ${tappedOpps} card(s).`);
        return true;
      }

      case 'f1_isochron_imprint': {
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const hand = state.zones.hands[controllerId] ?? [];
        const bestInst = hand
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && isInstant(c.card) && (c.card.cmc ?? 0) <= 2))
          .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
        if (bestInst) {
          moveCardToZone(state, bestInst.instanceId, 'exile', { revealTo: ['all'], events });
          setInternalTag(sourceInst, 'imprinted_card_id', bestInst.instanceId);
          const msg = `Isochron Scepter imprints ${bestInst.card.name}.`;
          events.push(msg);
          appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: 'Isochron Scepter' });
        }
        return true;
      }

      case 'f1_isochron_copy_cast': {
        if (!sourceInst) return true;
        const impId = getInternalTagValue(sourceInst, 'imprinted_card_id');
        if (!impId) return true;
        const impCard = state.cards[impId];
        if (!impCard || impCard.zone !== 'exile') return true;
        const compiled = compileCard(impCard.card);
        const copyId = `stk_isochron_${state.actionSequence}_${state.stack.length + 1}_${impCard.instanceId}`;
        const spellItem: StackItem = {
          id: copyId,
          kind: 'spell',
          sourceInstanceId: impCard.instanceId,
          controllerId,
          cardName: impCard.card.name,
          card: impCard.card,
          targets: [...stackItem.targets],
          automationTier: compiled.tier,
          compiledEffects: compiled.effects,
          createdAtTurn: state.turnNumber,
          isCopy: true,
        };
        state.stack.push(spellItem);
        recordTurnSpellCast(state, controllerId);
        recordSpellCopyCreatedThisTurn(state, controllerId, 1);
        emitTrigger(
          cb,
          state,
          'cast_spell',
          { sourceInstanceId: impCard.instanceId, actorPlayerId: controllerId, spellCard: impCard, spellStackItemId: copyId, castFromZone: 'exile' },
          events
        );
        const msg = `Isochron Scepter casts a copy of ${impCard.card.name} without paying its mana cost.`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: impCard.card.name });
        return true;
      }

      case 'f1_key_to_city_untap_draw': {
        const paid = tryPayManaWithAutoTap(state, controller, parseManaCost('{2}'), 0, 0, events, cb);
        if (paid) {
          cb.drawCards(state, controllerId, 1, events);
          events.push(`${controller.name} pays {2} for Key to the City and draws a card.`);
        }
        return true;
      }

      case 'f1_shuffle_self_from_gy': {
        if (sourceInst && sourceInst.zone === 'graveyard') {
          moveCardToZone(state, sourceInst.instanceId, 'library', { toOwnerId: sourceInst.ownerId, events });
          shufflePlayerLibrary(state, sourceInst.ownerId);
          const msg = `${sourceInst.card.name} shuffles itself into its owner's library.`;
          events.push(msg);
          appendLog(state, 'zone', msg, { actorPlayerId: sourceInst.ownerId, cardName: sourceInst.card.name });
        }
        return true;
      }

      case 'f1_misleading_signpost': {
        if (!state.combat.active || state.combat.attackers.length === 0) return true;
        const explicitRef = stackItem.targets.find((t) => t.type === 'card');
        let atkEntry =
          explicitRef && explicitRef.type === 'card'
            ? state.combat.attackers.find((a) => a.attackerId === explicitRef.instanceId)
            : undefined;
        if (!atkEntry) {
          atkEntry = state.combat.attackers
            .filter((a) => a.defendingPlayerId === controllerId)
            .sort((a, b) => (getEffectivePowerToughness(state, b.attackerId)?.power ?? 0) - (getEffectivePowerToughness(state, a.attackerId)?.power ?? 0))[0]
            ?? state.combat.attackers[0];
        }
        if (!atkEntry) return true;
        const atkInst = state.cards[atkEntry.attackerId];
        if (!atkInst || !canTargetPermanent(state, atkInst.instanceId, controllerId)) return true;
        const altPlayer = state.players.find(
          (p) => !p.eliminated && p.id !== atkInst.controllerId && p.id !== atkEntry!.defendingPlayerId
        );
        if (altPlayer) {
          atkEntry.defendingPlayerId = altPlayer.id;
          atkEntry.defendingPlaneswalkerId = undefined;
          const msg = `Misleading Signpost redirects ${atkInst.card.name} to attack ${altPlayer.name}.`;
          events.push(msg);
          appendLog(state, 'combat', msg, { actorPlayerId: controllerId, cardName: 'Misleading Signpost' });
        } else {
          // 1v1 fallback: redirect to a different planeswalker controlled by defending player if available
          const altPw = state.zones.battlefield
            .map((id) => state.cards[id])
            .find(
              (c) =>
                c &&
                !isPhasedOut(c) &&
                c.controllerId !== atkInst.controllerId &&
                isActivePlaneswalker(c) &&
                c.instanceId !== atkEntry!.defendingPlaneswalkerId
            );
          if (altPw) {
            atkEntry.defendingPlayerId = altPw.controllerId;
            atkEntry.defendingPlaneswalkerId = altPw.instanceId;
            const msg = `Misleading Signpost redirects ${atkInst.card.name} to attack ${altPw.card.name}.`;
            events.push(msg);
            appendLog(state, 'combat', msg, { actorPlayerId: controllerId, cardName: 'Misleading Signpost' });
          }
        }
        return true;
      }

      case 'f1_pendant_of_prosperity': {
        const doDrawAndLand = (pid: string) => {
          const p = state.players.find((pl) => pl.id === pid && !pl.eliminated);
          if (!p) return;
          cb.drawCards(state, pid, 1, events);
          const hand = state.zones.hands[pid] ?? [];
          const landId = hand.find((id) => state.cards[id] && isLand(state.cards[id].card));
          if (landId) {
            const land = state.cards[landId];
            land.controllerId = pid;
            const enterTapped = evaluateEnteredTapped(state, landId).entersTapped;
            moveCardToZone(state, landId, 'battlefield', {
              toOwnerId: pid,
              tapped: enterTapped,
              events,
              onEnteredBattlefield: (enteredId) => {
                cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: pid }, events);
                cb.fireTrigger(state, 'landfall', { sourceInstanceId: enteredId, actorPlayerId: pid }, events);
              },
            });
          }
        };
        doDrawAndLand(controllerId);
        if (sourceInst && sourceInst.ownerId !== controllerId) {
          doDrawAndLand(sourceInst.ownerId);
        }
        events.push(`Pendant of Prosperity lets ${controller.name}${sourceInst && sourceInst.ownerId !== controllerId ? ' and its owner' : ''} draw a card and put a land onto the battlefield.`);
        return true;
      }

      case 'f1_sun_droplet_upkeep': {
        if (sourceInst && sourceInst.zone === 'battlefield' && (sourceInst.counters['charge'] ?? 0) >= 1) {
          sourceInst.counters['charge'] = Math.max(0, (sourceInst.counters['charge'] ?? 0) - 1);
          applyLifeDelta(state, controllerId, 1, events, cb);
          events.push(`Sun Droplet removes a charge counter and ${controller.name} gains 1 life.`);
        }
        return true;
      }

      case 'f1_the_falcon_dmg': {
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const gy = state.zones.graveyards[controllerId] ?? [];
        const targetCrea = [...gy]
          .reverse()
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && isCreature(c.card)))
          .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
        if (!targetCrea) return true;
        moveCardToZone(state, sourceInst.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl, prevFace) =>
            cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace }, events),
        });
        emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: sourceInst.instanceId, actorPlayerId: controllerId }, events);
        targetCrea.controllerId = controllerId;
        const enterTapped = evaluateEnteredTapped(state, targetCrea.instanceId).entersTapped;
        moveCardToZone(state, targetCrea.instanceId, 'battlefield', {
          toOwnerId: controllerId,
          tapped: enterTapped,
          events,
          onEnteredBattlefield: (enteredId) =>
            cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events),
        });
        const msg = `${controller.name} sacrifices The Falcon, Airship Restored and returns ${targetCrea.card.name} to the battlefield.`;
        events.push(msg);
        appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: targetCrea.card.name });
        return true;
      }

      case 'f1_ashiok_p1': {
        const lib = state.zones.libraries[controllerId] ?? [];
        const top = lib.slice(0, Math.min(2, lib.length));
        if (top.length === 0) return true;
        const sorted = top
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c))
          .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0));
        const toHand = sorted[0];
        const toExile = sorted[1];
        if (toHand) {
          moveCardToZone(state, toHand.instanceId, 'hand', { toOwnerId: controllerId, events });
        }
        if (toExile) {
          moveCardToZone(state, toExile.instanceId, 'exile', { revealTo: ['all'], events });
        }
        // Private look — never leak the hand card's name into public state.log!
        const msg = `Ashiok, Wicked Manipulator (+1): ${controller.name} looks at top ${top.length} card(s), puts 1 into hand${toExile ? ` and exiles ${toExile.card.name}` : ''}.`;
        events.push(msg);
        appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: 'Ashiok, Wicked Manipulator' });
        return true;
      }

      case 'f1_ashiok_m2': {
        spawnDynamicTokens(
          state,
          controllerId,
          {
            count: 2,
            name: 'Nightmare',
            power: 1,
            toughness: 1,
            colors: ['B'],
            typeLine: 'Token Creature — Nightmare',
            oracleText: 'At the beginning of combat on your turn, if a card was put into exile this turn, put a +1/+1 counter on this creature.',
          },
          events,
          cb
        );
        events.push(`Ashiok, Wicked Manipulator (-2) creates two 1/1 black Nightmare creature tokens.`);
        return true;
      }

      case 'f1_ashiok_m7': {
        const tgtP = findTargetPlayer(state, stackItem.targets, controllerId, true);
        if (!tgtP) return true;
        let totalMv = 0;
        for (const id of state.zones.exile) {
          const c = state.cards[id];
          if (c && c.ownerId === controllerId) {
            totalMv += Math.max(0, c.card.cmc ?? 0);
          }
        }
        const lib = state.zones.libraries[tgtP.id] ?? [];
        const exIds = lib.slice(0, Math.min(totalMv, lib.length));
        for (const id of exIds) {
          moveCardToZone(state, id, 'exile', { revealTo: ['all'], events });
        }
        const msg = `Ashiok, Wicked Manipulator (-7) exiles the top ${exIds.length} card(s) of ${tgtP.name}'s library (total MV ${totalMv}).`;
        events.push(msg);
        appendLog(state, 'zone', msg, { actorPlayerId: tgtP.id, cardName: 'Ashiok, Wicked Manipulator' });
        return true;
      }

      case 'f1_jace_wielder_p1': {
        const tgtP = findTargetPlayer(state, stackItem.targets, controllerId, false) ?? controller;
        for (let i = 0; i < 2; i++) {
          const topId = state.zones.libraries[tgtP.id]?.[0];
          if (!topId) break;
          moveCardToZone(state, topId, 'graveyard', { events });
        }
        cb.drawCards(state, controllerId, 1, events);
        events.push(`Jace, Wielder of Mysteries (+1): ${tgtP.name} mills 2 cards and ${controller.name} draws a card.`);
        return true;
      }

      case 'f1_jace_wielder_m8': {
        cb.drawCards(state, controllerId, 7, events);
        if (state.status === 'playing' && (state.zones.libraries[controllerId]?.length ?? 0) === 0) {
          const oppBlocked = state.players.some(
            (p) => !p.eliminated && p.id !== controllerId && hasPlatinumAngelEffect(state, p.id)
          );
          if (!oppBlocked) {
            state.winnerId = controllerId;
            state.winnerIds = [controllerId];
            state.status = 'finished';
            state.completedAt = new Date().toISOString();
            const msg = `${controller.name} wins the game with Jace, Wielder of Mysteries (-8)!`;
            events.push(msg);
            appendLog(state, 'system', msg, { actorPlayerId: controllerId, cardName: 'Jace, Wielder of Mysteries' });
          }
        }
        return true;
      }

      case 'f1_karn_p1': {
        const lib = state.zones.libraries[controllerId] ?? [];
        const top = lib.slice(0, Math.min(2, lib.length));
        if (top.length === 0) return true;
        const cards = top.map((id) => state.cards[id]).filter((c): c is CardInstance => Boolean(c));
        // Opponent chooses the less threatening (lower CMC) card for controller's hand; exile the other with a silver counter!
        const sorted = [...cards].sort((a, b) => (a.card.cmc ?? 0) - (b.card.cmc ?? 0));
        const toHand = sorted[0];
        const toExile = sorted[1];
        if (toHand) {
          moveCardToZone(state, toHand.instanceId, 'hand', { toOwnerId: controllerId, revealTo: ['all'], events });
        }
        if (toExile) {
          moveCardToZone(state, toExile.instanceId, 'exile', { revealTo: ['all'], events });
          toExile.counters['silver'] = (toExile.counters['silver'] ?? 0) + 1;
        }
        const msg = `Karn, Scion of Urza (+1) reveals ${cards.map((c) => c.card.name).join(' and ')}: ${toHand?.card.name ?? 'none'} to hand${toExile ? `, ${toExile.card.name} exiled with a silver counter` : ''}.`;
        events.push(msg);
        appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: 'Karn, Scion of Urza' });
        return true;
      }

      case 'f1_karn_m1': {
        const silverCard = state.zones.exile
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && c.ownerId === controllerId && (c.counters['silver'] ?? 0) > 0))
          .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
        if (silverCard) {
          moveCardToZone(state, silverCard.instanceId, 'hand', { toOwnerId: controllerId, revealTo: ['all'], events });
          const msg = `Karn, Scion of Urza (-1) puts ${silverCard.card.name} into ${controller.name}'s hand.`;
          events.push(msg);
          appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: 'Karn, Scion of Urza' });
        }
        return true;
      }

      case 'f1_karn_m2': {
        spawnDynamicTokens(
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
        events.push(`Karn, Scion of Urza (-2) creates a 0/0 colorless Construct artifact creature token.`);
        return true;
      }

      case 'f1_oko_p2': {
        spawnDynamicTokens(
          state,
          controllerId,
          { count: 1, name: 'Food', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Food' },
          events,
          cb
        );
        events.push(`Oko, Thief of Crowns (+2) creates a Food token.`);
        return true;
      }

      case 'f1_oko_p1': {
        const lm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const isArtOrCrea = (c: CardInstance | undefined): boolean => {
          if (!c || c.zone !== 'battlefield' || isPhasedOut(c)) return false;
          const isC = lm?.[c.instanceId] ? lm[c.instanceId].isCreature : isActiveCreature(c, state.turnNumber);
          const isA = lm?.[c.instanceId] ? lm[c.instanceId].isArtifact : isArtifact(c.card);
          return (isC || isA) && canTargetPermanent(state, c.instanceId, controllerId, lm);
        };
        const explicitRef = stackItem.targets.find((t) => t.type === 'card');
        let tgt: CardInstance | undefined;
        if (explicitRef && explicitRef.type === 'card') {
          const cand = state.cards[explicitRef.instanceId];
          if (isArtOrCrea(cand)) tgt = cand;
        }
        if (!tgt && stackItem.targets.length === 0) {
          const oppBest = state.zones.battlefield
            .map((id) => state.cards[id])
            .filter((c): c is CardInstance => Boolean(c && c.controllerId !== controllerId && isArtOrCrea(c)))
            .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
          const ownFood = state.zones.battlefield
            .map((id) => state.cards[id])
            .find((c) => c && c.controllerId === controllerId && isArtOrCrea(c) && c.card.typeLine.toLowerCase().includes('food'));
          tgt = oppBest ?? ownFood;
        }
        if (tgt) {
          setInternalTag(tgt, 'oko_elk', '1');
          setInternalTag(tgt, 'oko_elk_turn', String(state.turnNumber));
          setInternalTag(tgt, 'oko_elk_seq', String(state.actionSequence));
          const msg = `Oko, Thief of Crowns (+1) turns ${tgt.card.name} into a 3/3 green Elk creature with no abilities.`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'Oko, Thief of Crowns' });
        }
        return true;
      }

      case 'f1_oko_m5': {
        const lm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const cardTargets = stackItem.targets
          .filter((t): t is Extract<TargetRef, { type: 'card' }> => t.type === 'card')
          .map((t) => state.cards[t.instanceId])
          .filter((c): c is CardInstance => Boolean(c && c.zone === 'battlefield' && !isPhasedOut(c)));
        let ownTgt = cardTargets.find((c) => {
          const isC = lm?.[c.instanceId] ? lm[c.instanceId].isCreature : isActiveCreature(c, state.turnNumber);
          const isA = lm?.[c.instanceId] ? lm[c.instanceId].isArtifact : isArtifact(c.card);
          return c.controllerId === controllerId && (isC || isA) && canTargetPermanent(state, c.instanceId, controllerId, lm);
        });
        let oppTgt = cardTargets.find((c) => {
          const isC = lm?.[c.instanceId] ? lm[c.instanceId].isCreature : isActiveCreature(c, state.turnNumber);
          const pow = getEffectivePowerToughness(state, c.instanceId, lm)?.power ?? 0;
          return c.controllerId !== controllerId && isC && pow <= 3 && canTargetPermanent(state, c.instanceId, controllerId, lm);
        });
        if (!ownTgt) {
          ownTgt = state.zones.battlefield
            .map((id) => state.cards[id])
            .filter((c): c is CardInstance => {
              if (!c || isPhasedOut(c) || c.controllerId !== controllerId) return false;
              const isC = lm?.[c.instanceId] ? lm[c.instanceId].isCreature : isActiveCreature(c, state.turnNumber);
              const isA = lm?.[c.instanceId] ? lm[c.instanceId].isArtifact : isArtifact(c.card);
              return (isC || isA) && canTargetPermanent(state, c.instanceId, controllerId, lm);
            })
            .sort((a, b) => (a.card.cmc ?? 0) - (b.card.cmc ?? 0))[0];
        }
        if (!oppTgt) {
          oppTgt = state.zones.battlefield
            .map((id) => state.cards[id])
            .filter((c): c is CardInstance => {
              if (!c || isPhasedOut(c) || c.controllerId === controllerId) return false;
              const isC = lm?.[c.instanceId] ? lm[c.instanceId].isCreature : isActiveCreature(c, state.turnNumber);
              const pow = getEffectivePowerToughness(state, c.instanceId, lm)?.power ?? 0;
              return isC && pow <= 3 && canTargetPermanent(state, c.instanceId, controllerId, lm);
            })
            .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
        }
        if (ownTgt && oppTgt && ownTgt.controllerId !== oppTgt.controllerId) {
          const prevOppCtrl = oppTgt.controllerId;
          oppTgt.controllerId = controllerId;
          ownTgt.controllerId = prevOppCtrl;
          oppTgt.summoningSick = true;
          ownTgt.summoningSick = true;
          removePermanentFromCombat(state, oppTgt.instanceId);
          removePermanentFromCombat(state, ownTgt.instanceId);
          const msg = `Oko, Thief of Crowns (-5) exchanges control of ${ownTgt.card.name} and ${oppTgt.card.name}.`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'Oko, Thief of Crowns' });
        }
        return true;
      }

      case 'f1_tamiyo_p1': {
        const tgt = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'permanent', true);
        if (tgt && tgt.zone === 'battlefield' && !isPhasedOut(tgt)) {
          tgt.tapped = true;
          tgt.cantUntapNextUntap = true;
          const msg = `Tamiyo, the Moon Sage (+1) taps ${tgt.card.name} and locks it for its controller's next untap step.`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'Tamiyo, the Moon Sage' });
        }
        return true;
      }

      case 'f1_tamiyo_m2': {
        const tgtP = findTargetPlayer(state, stackItem.targets, controllerId, true) ?? controller;
        const lm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        let tappedCreas = 0;
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.controllerId !== tgtP.id || !c.tapped) continue;
          const isC = lm?.[id] ? lm[id].isCreature : isActiveCreature(c, state.turnNumber);
          if (isC) tappedCreas++;
        }
        if (tappedCreas > 0) {
          cb.drawCards(state, controllerId, tappedCreas, events);
        }
        events.push(`Tamiyo, the Moon Sage (-2) draws ${tappedCreas} card(s) for ${tgtP.name}'s tapped creatures.`);
        return true;
      }

      case 'f1_tamiyo_m8': {
        controller.emblems = controller.emblems ?? [];
        if (!controller.emblems.some((e) => e.id === 'emblem_tamiyo_moon_sage')) {
          controller.emblems.push({
            id: 'emblem_tamiyo_moon_sage',
            name: 'Tamiyo, the Moon Sage Emblem',
            text: 'You have no maximum hand size. Whenever a card is put into your graveyard from anywhere, you may return it to your hand.',
            sourceCardName: 'Tamiyo, the Moon Sage',
          });
        }
        const msg = `${controller.name} gets an emblem from Tamiyo, the Moon Sage.`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'Tamiyo, the Moon Sage' });
        return true;
      }

      case 'f1_tamiyo_emblem_return': {
        const ref = stackItem.targets.find((t) => t.type === 'card');
        if (ref && ref.type === 'card') {
          const c = state.cards[ref.instanceId];
          if (c && c.zone === 'graveyard' && c.ownerId === controllerId) {
            moveCardToZone(state, c.instanceId, 'hand', { toOwnerId: controllerId, events });
            const msg = `Tamiyo's emblem returns ${c.card.name} to ${controller.name}'s hand.`;
            events.push(msg);
            appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: c.card.name });
          }
        }
        return true;
      }

      case 'f1_tasha_p1': {
        cb.drawCards(state, controllerId, 1, events);
        let exiledCount = 0;
        for (const opp of state.players) {
          if (opp.eliminated || opp.id === controllerId) continue;
          const gy = state.zones.graveyards[opp.id] ?? [];
          const pick = [...gy]
            .reverse()
            .map((id) => state.cards[id])
            .filter((c): c is CardInstance => Boolean(c && (isInstant(c.card) || isSorcery(c.card))))
            .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
          if (pick) {
            moveCardToZone(state, pick.instanceId, 'exile', { revealTo: ['all'], events });
            pick.counters['page'] = (pick.counters['page'] ?? 0) + 1;
            exiledCount++;
          }
        }
        events.push(`Tasha, the Witch Queen (+1): ${controller.name} draws a card and exiles ${exiledCount} instant/sorcery card(s) with page counters.`);
        return true;
      }

      case 'f1_tasha_m3': {
        const pageCard = state.zones.exile
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && !isLand(c.card) && (c.counters['page'] ?? 0) > 0))
          .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
        if (pageCard) {
          const compiled = compileCard(pageCard.card);
          const idx = state.zones.exile.indexOf(pageCard.instanceId);
          if (idx !== -1) state.zones.exile.splice(idx, 1);
          pageCard.zone = 'stack';
          pageCard.controllerId = controllerId;
          const stkId = `stk_tasha_${state.actionSequence}_${state.stack.length + 1}_${pageCard.instanceId}`;
          state.stack.push({
            id: stkId,
            kind: 'spell',
            sourceInstanceId: pageCard.instanceId,
            controllerId,
            cardName: pageCard.card.name,
            card: pageCard.card,
            targets: [...stackItem.targets],
            automationTier: compiled.tier,
            compiledEffects: compiled.effects,
            createdAtTurn: state.turnNumber,
          });
          recordTurnSpellCast(state, controllerId);
          emitTrigger(
            cb,
            state,
            'cast_spell',
            { sourceInstanceId: pageCard.instanceId, actorPlayerId: controllerId, spellCard: pageCard, spellStackItemId: stkId, castFromZone: 'exile' },
            events
          );
          const msg = `Tasha, the Witch Queen (-3) casts ${pageCard.card.name} from exile without paying its mana cost.`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: pageCard.card.name });
        }
        return true;
      }

      case 'f1_minas_morgul_shadow': {
        const tgt = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'creature', true);
        if (tgt && tgt.zone === 'battlefield' && !isPhasedOut(tgt)) {
          applyCountersToPermanent(state, tgt, 'shadow', 1, controllerId, cb, events);
          setInternalTag(tgt, 'minas_morgul_wraith', '1');
          const msg = `Minas Morgul puts a shadow counter on ${tgt.card.name} (it becomes a Wraith with shadow).`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'Minas Morgul, Dark Fortress' });
        }
        return true;
      }

      case 'f1_scrying_sheets': {
        const lib = state.zones.libraries[controllerId] ?? [];
        const topId = lib[0];
        if (!topId) return true;
        const topCard = state.cards[topId];
        if (topCard && topCard.card.typeLine.toLowerCase().includes('snow')) {
          moveCardToZone(state, topId, 'hand', { toOwnerId: controllerId, revealTo: ['all'], events });
          const msg = `Scrying Sheets reveals ${topCard.card.name} (snow) and puts it into ${controller.name}'s hand.`;
          events.push(msg);
          appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: topCard.card.name });
        } else {
          // Private peek — never leak non-snow card name into public state.log!
          const msg = `${controller.name} looks at the top card of their library with Scrying Sheets (not snow; leaves it on top).`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'Scrying Sheets' });
        }
        return true;
      }

      case 'f1_animal_boneyard_act': {
        // If reducer's activation-cost handler already sacrificed the creature (storing LKI toughness in stackItem.xValue),
        // use that exact LKI toughness without double-sacrificing!
        const safeId = stackItem.id.replace(/[^a-zA-Z0-9_]/g, '_');
        const lkiAnchor = getStablePlayerTagAnchor(state, controllerId) ?? sourceInst;
        if (lkiAnchor && getInternalTagValue(lkiAnchor, `sac_paid_ids_${safeId}`) !== null) {
          const paidTough = Math.max(0, stackItem.xValue ?? evaluateDynamicMetric(state, controllerId, 'sac_toughness', stackItem));
          if (paidTough > 0) {
            applyLifeDelta(state, controllerId, paidTough, events, cb);
          }
          events.push(`Animal Boneyard gains ${controller.name} ${paidTough} life.`);
          return true;
        }
        // Fallback if invoked directly without activation-time sacrifice payment
        const lm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const sacTarget = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => {
            if (!c || isPhasedOut(c) || c.controllerId !== controllerId) return false;
            return lm?.[c.instanceId] ? lm[c.instanceId].isCreature : isActiveCreature(c, state.turnNumber);
          })
          .sort((a, b) => (getEffectivePowerToughness(state, a.instanceId, lm)?.toughness ?? 0) - (getEffectivePowerToughness(state, b.instanceId, lm)?.toughness ?? 0))[0];
        if (sacTarget) {
          const tough = Math.max(0, getEffectivePowerToughness(state, sacTarget.instanceId, lm)?.toughness ?? 0);
          moveCardToZone(state, sacTarget.instanceId, 'graveyard', {
            events,
            onDied: (deadId, deadCtrl, prevFace) =>
              cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace }, events),
          });
          emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: sacTarget.instanceId, actorPlayerId: controllerId }, events);
          if (tough > 0) {
            applyLifeDelta(state, controllerId, tough, events, cb);
          }
          events.push(`Animal Boneyard sacrifices ${sacTarget.card.name} and ${controller.name} gains ${tough} life.`);
        }
        return true;
      }

      case 'f1_rhys_regen': {
        const safeId = stackItem.id.replace(/[^a-zA-Z0-9_]/g, '_');
        const lkiAnchor = getStablePlayerTagAnchor(state, controllerId) ?? sourceInst;
        const alreadyPaid = Boolean(lkiAnchor && getInternalTagValue(lkiAnchor, `sac_paid_ids_${safeId}`) !== null);
        if (!alreadyPaid) {
          const elfToSac = state.zones.battlefield
            .map((id) => state.cards[id])
            .find(
              (c) =>
                c &&
                !isPhasedOut(c) &&
                c.controllerId === controllerId &&
                c.instanceId !== stackItem.sourceInstanceId &&
                hasInstanceSubtype(state, c, 'elf')
            );
          if (!elfToSac) return true;
          moveCardToZone(state, elfToSac.instanceId, 'graveyard', {
            events,
            onDied: (deadId, deadCtrl, prevFace) =>
              cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace }, events),
          });
          emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: elfToSac.instanceId, actorPlayerId: controllerId }, events);
        }
        if (sourceInst && sourceInst.zone === 'battlefield') {
          setInternalTag(sourceInst, 'regenerate_shield_turn', String(state.turnNumber));
          events.push(`Rhys the Exiled gains a regeneration shield until end of turn.`);
        }
        return true;
      }

      case 'f1_mazemind_tome_exile': {
        if (sourceInst && sourceInst.zone === 'battlefield' && (sourceInst.counters['page'] ?? 0) >= 4) {
          moveCardToZone(state, sourceInst.instanceId, 'exile', { events });
          applyLifeDelta(state, controllerId, 4, events, cb);
          const msg = `Mazemind Tome exiles itself at 4+ page counters and ${controller.name} gains 4 life.`;
          events.push(msg);
          appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: 'Mazemind Tome' });
        }
        return true;
      }

      case 'modular_dies': {
        const cnt = Math.max(0, sourceInst?.lastKnownInfo?.counters?.['+1/+1'] ?? sourceInst?.counters['+1/+1'] ?? 0);
        if (cnt <= 0) return true;
        const lm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const isArtCrea = (c: CardInstance | undefined): boolean => {
          if (!c || c.zone !== 'battlefield' || isPhasedOut(c)) return false;
          const isA = lm?.[c.instanceId] ? lm[c.instanceId].isArtifact : isArtifact(c.card);
          const isC = lm?.[c.instanceId] ? lm[c.instanceId].isCreature : isActiveCreature(c, state.turnNumber);
          return isA && isC && canTargetPermanent(state, c.instanceId, controllerId, lm);
        };
        const explicitRef = stackItem.targets.find((t) => t.type === 'card');
        let tgt: CardInstance | undefined;
        if (explicitRef && explicitRef.type === 'card') {
          const cand = state.cards[explicitRef.instanceId];
          if (isArtCrea(cand)) tgt = cand;
        }
        if (!tgt && stackItem.targets.length === 0) {
          tgt = state.zones.battlefield
            .map((id) => state.cards[id])
            .filter((c): c is CardInstance => Boolean(c && c.controllerId === controllerId && isArtCrea(c)))
            .sort((a, b) => (getEffectivePowerToughness(state, b.instanceId, lm)?.power ?? 0) - (getEffectivePowerToughness(state, a.instanceId, lm)?.power ?? 0))[0];
        }
        if (tgt) {
          applyCountersToPermanent(state, tgt, '+1/+1', cnt, controllerId, cb, events);
          events.push(`Modular moves ${cnt} +1/+1 counter(s) onto ${tgt.card.name}.`);
        }
        return true;
      }

      default:
        // Unknown v4 command? Return false so QA auditor catches typos!
        return false;
    }
  }

  // ==========================================================================
  // B. ALL `compilerPatterns.ts` Structured `scripted_handler` IDs
  // ==========================================================================

  // Static / keyword / cost markers — strict allowlist for static_engine:*!
  if (scriptId.startsWith('static_engine:')) {
    return IMPLEMENTED_STATIC_ENGINE_IDS.has(scriptId);
  }
  if (scriptId.startsWith('additional_cost:')) {
    const costKind = scriptId.slice('additional_cost:'.length).toLowerCase();
    if (costKind.includes('sacrifice_a_creature') || costKind.includes('sacrifice_creature')) {
      // CR 601.2h: Cast-time sacrifice already paid in `CAST_SPELL` binds `sac_lki_<stackItemId>` — never double-sacrifice on resolution!
      const safeId = stackItem.id.replace(/[^a-zA-Z0-9_]/g, '_');
      const lkiAnchor = getStablePlayerTagAnchor(state, controllerId) ?? sourceInst;
      if (lkiAnchor && getInternalTagValue(lkiAnchor, `sac_lki_${safeId}`) !== null) {
        return true;
      }
      const ownCrea = state.zones.battlefield
        .map((id) => state.cards[id])
        .filter((c): c is CardInstance => Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && isActiveCreature(c, state.turnNumber)))
        .sort((a, b) => (getEffectivePowerToughness(state, b.instanceId)?.power ?? 0) - (getEffectivePowerToughness(state, a.instanceId)?.power ?? 0))[0];
      if (ownCrea) {
        const sacPow = Math.max(0, getEffectivePowerToughness(state, ownCrea.instanceId)?.power ?? parseStatNumber(ownCrea.card.power));
        if (sourceInst) setInternalTag(sourceInst, 'last_sac_power', String(sacPow));
        if (lkiAnchor) setInternalTag(lkiAnchor, `sac_lki_${safeId}`, `${sacPow},,`);
        moveCardToZone(state, ownCrea.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl) => cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
        });
        emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: ownCrea.instanceId, actorPlayerId: controllerId }, events);
        events.push(`${controller.name} sacrifices ${ownCrea.card.name} (power ${sacPow}) as an additional cost.`);
      }
    } else if (costKind.includes('blight')) {
      const safeId = stackItem.id.replace(/[^a-zA-Z0-9_]/g, '_');
      const lkiAnchor = getStablePlayerTagAnchor(state, controllerId) ?? sourceInst;
      if (lkiAnchor && getInternalTagValue(lkiAnchor, `blight_paid_${safeId}`) !== null) {
        return true;
      }
      const xBlight = Math.max(0, stackItem.xValue ?? 0);
      if (xBlight > 0) {
        const ownCrea = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && isActiveCreature(c, state.turnNumber)))
          .sort((a, b) => (getEffectivePowerToughness(state, b.instanceId)?.toughness ?? 0) - (getEffectivePowerToughness(state, a.instanceId)?.toughness ?? 0))[0];
        if (ownCrea) {
          applyCountersToPermanent(state, ownCrea, '-1/-1', xBlight, controllerId, cb, events);
          events.push(`${controller.name} blights ${xBlight} on ${ownCrea.card.name}.`);
        }
      }
    }
    return true;
  }
  if (
    scriptId.startsWith('static_tribal_anthem:') ||
    scriptId.startsWith('static_anthem_param:') ||
    scriptId.startsWith('static_debuff:') ||
    scriptId === 'no_max_hand_size' ||
    scriptId === 'control_magic' ||
    scriptId === 'generic_utility_resolve'
  ) {
    return true;
  }

  // Keyword cost handlers (`cycling:*`, `kicker:*`, `overload:*`, `evoke:*`, `flashback:*`, `escape:*`, etc.)
  const basePrefix = scriptId.split(':')[0];
  if (KEYWORD_SCRIPT_PREFIXES.has(basePrefix)) {
    return true;
  }

  // `enters_with_counters:<type>:<amt>` / `dynamic:enters_with_counters:<type>:<formula>`
  if (scriptId.startsWith('enters_with_counters:') || scriptId.startsWith('dynamic:enters_with_counters:')) {
    const stripped = scriptId.replace(/^dynamic:/, '');
    const [, counterType = '+1/+1', amtSpec = '1'] = stripped.split(':');
    if (sourceInst && sourceInst.zone === 'battlefield') {
      const amt = Math.max(0, evaluateDynamicMetric(state, controllerId, amtSpec, stackItem));
      applyCountersToPermanent(state, sourceInst, counterType, amt, controllerId);
    }
    return true;
  }

  // Keyword triggers: `extort`, `exalted`, `cascade`, `storm`
  if (scriptId === 'extort') {
    // CR 702.101a: Optional {W/B} payment — only drains opponents and gains life if controller actually pays {W/B}!
    const paidExtort = tryPayManaWithAutoTap(state, controller, parseManaCost('{W/B}'), 0, 0, events, cb);
    if (!paidExtort) {
      events.push(`${controller.name} cannot pay {W/B} for ${stackItem.cardName}'s extort.`);
      return true;
    }
    let drained = 0;
    for (const opp of state.players) {
      if (opp.id !== controllerId && !opp.eliminated) {
        const d = applyLifeDelta(state, opp.id, -1, events, cb);
        drained += Math.abs(d);
      }
    }
    if (drained > 0) applyLifeDelta(state, controllerId, drained, events, cb);
    return true;
  }
  if (scriptId === 'exalted') {
    const attackerId = state.combat.attackers[0]?.attackerId;
    const attacker = attackerId ? state.cards[attackerId] : undefined;
    if (attacker && attacker.controllerId === controllerId) {
      attacker.tempPowerMod += 1;
      attacker.tempToughnessMod += 1;
    }
    return true;
  }
  if (scriptId === 'cascade') {
    const baseMv =
      typeof stackItem.xValue === 'number' && stackItem.xValue > 0
        ? stackItem.xValue
        : (stackItem.card?.cmc ?? sourceInst?.card.cmc ?? 1);
    const mv = Math.max(0, baseMv - 1);
    executeDiscover(state, controllerId, mv, stackItem, events, cb);
    return true;
  }
  if (scriptId === 'storm') {
    const totalCast = state.players.reduce((s, p) => s + Math.max(0, p.cardsCastThisTurn ?? 0), 0);
    const copies = Math.max(0, totalCast - 1);
    if (copies > 0) executeSpellCopy(state, controllerId, stackItem, 'self', copies, events);
    return true;
  }

  // `proliferate`, `populate`, `become_monarch`
  if (scriptId === 'proliferate') {
    executeProliferate(state, controllerId, 1, stackItem, events, cb);
    return true;
  }
  if (scriptId === 'populate') {
    executePopulate(state, controllerId, 1, stackItem, events, cb);
    return true;
  }
  if (scriptId === 'become_monarch') {
    (state as GameStateWithMonarch).monarchPlayerId = controllerId;
    events.push(`${controller.name} becomes the Monarch.`);
    return true;
  }

  // `destroy:*`, `exile:*`, `bounce:*`
  if (scriptId.startsWith('destroy:') || scriptId.startsWith('exile:') || scriptId.startsWith('bounce:')) {
    const mode = scriptId.slice(0, scriptId.indexOf(':')) as 'destroy' | 'exile' | 'bounce';
    const filter = scriptId.slice(scriptId.indexOf(':') + 1);
    executeRemoval(state, controllerId, stackItem, mode, filter, events, cb);
    return true;
  }

  // `counter_spell:*`, `counter_ability:*`
  if (scriptId.startsWith('counter_spell:')) {
    const filter = scriptId.slice('counter_spell:'.length);
    executeCounterStackItem(state, controllerId, stackItem, filter, events, cb);
    return true;
  }
  if (scriptId.startsWith('counter_ability:')) {
    executeCounterStackItem(state, controllerId, stackItem, 'ability', events);
    return true;
  }

  // `draw:*`, `dynamic:draw:*`
  if (scriptId.startsWith('draw:') || scriptId.startsWith('dynamic:draw:')) {
    const stripped = scriptId.replace(/^dynamic:/, '');
    const [, subj = 'self', amtSpec = '1'] = stripped.split(':');
    const amt = Math.max(0, evaluateDynamicMetric(state, controllerId, amtSpec, stackItem));
    for (const p of resolvePlayersForScope(state, controllerId, subj, stackItem.targets)) {
      cb.drawCards(state, p.id, amt, events);
    }
    return true;
  }

  // `gain_life:*`, `dynamic:gain_life:*`, `lose_life:*`, `dynamic:lose_life:*`
  if (
    scriptId.startsWith('gain_life:') ||
    scriptId.startsWith('dynamic:gain_life:') ||
    scriptId.startsWith('lose_life:') ||
    scriptId.startsWith('dynamic:lose_life:')
  ) {
    const stripped = scriptId.replace(/^dynamic:/, '');
    const isLose = stripped.startsWith('lose_life:');
    const [, subj = 'self', amtSpec = '1'] = stripped.split(':');
    const amt = Math.max(0, evaluateDynamicMetric(state, controllerId, amtSpec, stackItem));
    for (const p of resolvePlayersForScope(state, controllerId, subj, stackItem.targets, isLose)) {
      applyLifeDelta(state, p.id, isLose ? -amt : amt, events, cb);
    }
    return true;
  }

  // `mill:*`, `dynamic:mill:*`
  if (scriptId.startsWith('mill:') || scriptId.startsWith('dynamic:mill:')) {
    const stripped = scriptId.replace(/^dynamic:/, '');
    const [, subj = 'self', amtSpec = '1'] = stripped.split(':');
    const amt = Math.max(0, evaluateDynamicMetric(state, controllerId, amtSpec, stackItem));
    for (const p of resolvePlayersForScope(state, controllerId, subj, stackItem.targets, true)) {
      let milled = 0;
      for (let i = 0; i < amt; i++) {
        const topId = state.zones.libraries[p.id]?.[0];
        if (!topId) break;
        moveCardToZone(state, topId, 'graveyard', { events });
        milled++;
      }
      const msg = `${p.name} mills ${milled} card(s) (${stackItem.cardName}).`;
      events.push(msg);
      appendLog(state, 'zone', msg, { actorPlayerId: p.id, cardName: stackItem.cardName });
    }
    return true;
  }

  // `discard:*`, `dynamic:discard:*`, `discard_hand:*`
  if (scriptId.startsWith('discard_hand:')) {
    const subj = scriptId.slice('discard_hand:'.length);
    for (const p of resolvePlayersForScope(state, controllerId, subj, stackItem.targets, true)) {
      for (const id of [...(state.zones.hands[p.id] ?? [])]) {
        moveCardToZone(state, id, 'graveyard', { events });
        emitTrigger(cb, state, 'discard', { sourceInstanceId: id, actorPlayerId: p.id }, events);
      }
    }
    return true;
  }
  if (scriptId.startsWith('discard:') || scriptId.startsWith('dynamic:discard:')) {
    const stripped = scriptId.replace(/^dynamic:/, '');
    const [, subj = 'self', amtSpec = '1'] = stripped.split(':');
    const amt = Math.max(0, evaluateDynamicMetric(state, controllerId, amtSpec, stackItem));
    for (const p of resolvePlayersForScope(state, controllerId, subj, stackItem.targets, true)) {
      const hand = state.zones.hands[p.id] ?? [];
      const n = Math.min(amt, hand.length);
      for (let i = 0; i < n; i++) {
        const discId = hand[hand.length - 1];
        if (discId) {
          moveCardToZone(state, discId, 'graveyard', { events });
          emitTrigger(cb, state, 'discard', { sourceInstanceId: discId, actorPlayerId: p.id }, events);
        }
      }
    }
    return true;
  }

  // `sacrifice:*`, `dynamic:sacrifice:*`
  if (scriptId === 'sacrifice:self_card') {
    executeScopedSacrifice(state, controllerId, stackItem, 'self_card', 'permanent', 1, events, cb);
    return true;
  }
  if (scriptId.startsWith('sacrifice:') || scriptId.startsWith('dynamic:sacrifice:')) {
    const stripped = scriptId.replace(/^dynamic:/, '');
    const [, subj = 'self', cardType = 'creature', amtSpec = '1'] = stripped.split(':');
    const amt = Math.max(1, evaluateDynamicMetric(state, controllerId, amtSpec, stackItem));
    executeScopedSacrifice(state, controllerId, stackItem, subj, cardType, amt, events, cb);
    return true;
  }

  // `deal_damage:*`, `dynamic:deal_damage:*`
  if (scriptId.startsWith('deal_damage:') || scriptId.startsWith('dynamic:deal_damage:')) {
    const stripped = scriptId.replace(/^dynamic:/, '');
    const [, tgt = 'any', amtSpec = '1'] = stripped.split(':');
    const perPlayerHalfMatch =
      (tgt === 'each_player' || tgt === 'all_players')
        ? amtSpec.toLowerCase().match(/^half_that_players_life_total(?:_rounded_(down|up))?$/)
        : null;
    if (perPlayerHalfMatch) {
      const roundUp = perPlayerHalfMatch[1] === 'up';
      for (const p of state.players) {
        if (p.eliminated) continue;
        const dmgAmt = Math.max(0, roundUp ? Math.ceil(p.life / 2) : Math.floor(p.life / 2));
        if (dmgAmt > 0) {
          dealDamageToPlayer(state, stackItem.sourceInstanceId, controllerId, p, dmgAmt, events, cb);
        }
      }
      return true;
    }
    const amt = Math.max(0, evaluateDynamicMetric(state, controllerId, amtSpec, stackItem));
    const enteringId = getTriggerEnteringCreatureId(state, stackItem);
    const useEnteringSource = Boolean(
      enteringId &&
        /\b(?:it|that\s+creature)\s+deals\s+damage\b/i.test(stackItem.abilityText ?? '')
    );
    executeScopedDamage(
      state,
      controllerId,
      stackItem,
      tgt,
      amt,
      events,
      cb,
      useEnteringSource ? enteringId! : stackItem.sourceInstanceId
    );
    if (enteringId) clearTriggerEnteringCreatureId(state, stackItem);
    return true;
  }

  // `bite:*`, `fight:*`
  if (scriptId.startsWith('bite:')) {
    executeFightOrBite(state, controllerId, stackItem, true, events, cb, scriptId.slice('bite:'.length));
    return true;
  }
  if (scriptId.startsWith('fight:')) {
    executeFightOrBite(state, controllerId, stackItem, false, events, cb, scriptId.slice('fight:'.length));
    return true;
  }

  // `pump_eot:*`, `dynamic:pump_eot:*`, `grant_keywords_eot:*`, `grant_ability_eot:*`
  if (scriptId.startsWith('pump_eot:') || scriptId.startsWith('dynamic:pump_eot:')) {
    const stripped = scriptId.replace(/^dynamic:/, '');
    const parts = stripped.split(':');
    const subj = parts[1] ?? 'target_creature';
    const pt = parseSignedPT(parts[2] ?? '+1/+1', state, controllerId, stackItem);
    const kws = parts[3] && !parts[3].startsWith('per_') && !parts[3].startsWith('eq_') ? parseKeywordList(parts[3]) : parseKeywordList(parts[4]);
    const affected = collectAffectedPermanentsForScope(state, controllerId, stackItem, subj, pt.power < 0 || pt.toughness < 0);
    for (const c of affected) {
      c.tempPowerMod += pt.power;
      c.tempToughnessMod += pt.toughness;
      if (kws.length > 0) {
        c.tempGrantedKeywords = Array.from(new Set([...(c.tempGrantedKeywords ?? []), ...kws]));
        c.counters['__temp_kw_turn'] = state.turnNumber;
        c.counters['__temp_kw_seq'] = state.actionSequence;
      }
    }
    return true;
  }
  if (scriptId.startsWith('grant_keywords_eot:')) {
    const [, subj = 'target_creature', kwStr = ''] = scriptId.split(':');
    const kws = parseKeywordList(kwStr);
    const grantsUnblockable = kws.some((k) => k.toLowerCase() === 'unblockable');
    const affected = collectAffectedPermanentsForScope(state, controllerId, stackItem, subj, false);
    for (const c of affected) {
      if (kws.length > 0) {
        c.tempGrantedKeywords = Array.from(new Set([...(c.tempGrantedKeywords ?? []), ...kws]));
        c.counters['__temp_kw_turn'] = state.turnNumber;
        c.counters['__temp_kw_seq'] = state.actionSequence;
      }
      if (grantsUnblockable) setInternalTag(c, 'unblockable_eot', '1');
    }
    return true;
  }
  if (scriptId.startsWith('grant_ability_eot:')) {
    const target = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'target_creature', false);
    if (target) {
      setInternalTag(target, 'granted_ability_eot', String(state.turnNumber));
    }
    return true;
  }

  // `add_counters:*`, `dynamic:add_counters:*`
  if (scriptId.startsWith('add_counters:') || scriptId.startsWith('dynamic:add_counters:')) {
    const stripped = scriptId.replace(/^dynamic:/, '');
    const [, tgt = 'target_creature', counterType = '+1/+1', amtSpec = '1'] = stripped.split(':');
    const amt = Math.max(0, evaluateDynamicMetric(state, controllerId, amtSpec, stackItem));
    const affected = collectAffectedPermanentsForScope(state, controllerId, stackItem, tgt, counterType === '-1/-1');
    for (const c of affected) {
      applyCountersToPermanent(state, c, counterType, amt, controllerId, cb, events);
    }
    return true;
  }

  // `tap:*`, `untap:*`, `tap_or_untap:*`
  if (scriptId.startsWith('tap:') || scriptId.startsWith('untap:') || scriptId.startsWith('tap_or_untap:')) {
    const mode = scriptId.slice(0, scriptId.indexOf(':'));
    const tgt = scriptId.slice(scriptId.indexOf(':') + 1);
    const affected = collectAffectedPermanentsForScope(
      state,
      controllerId,
      stackItem,
      tgt,
      mode === 'tap',
      mode === 'untap' ? 'tapped' : mode === 'tap' ? 'untapped' : undefined
    );
    let changed = 0;
    for (const c of affected) {
      const nextTapped = mode === 'tap' ? true : mode === 'untap' ? false : !c.tapped;
      if (c.tapped !== nextTapped) {
        c.tapped = nextTapped;
        if (!nextTapped) {
          pushKeyToTheCityUntapTrigger(state, c);
        }
        changed++;
      }
    }
    if (changed > 0) {
      const verb = mode === 'tap' ? 'taps' : mode === 'untap' ? 'untaps' : 'toggles';
      const msg = `${stackItem.cardName} ${verb} ${changed} permanent(s).`;
      events.push(msg);
      appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
    }
    return true;
  }

  // `scoped_create_token:*`, `create_token_with_ability:*`, `dynamic:create_token:*`, `dynamic:investigate:*`
  if (
    scriptId.startsWith('scoped_create_token:') ||
    scriptId.startsWith('create_token_with_ability:') ||
    scriptId.startsWith('dynamic:create_token:')
  ) {
    const stripped = scriptId.replace(/^dynamic:/, '');
    const parts = stripped.split(':');
    const subj = parts[1] ?? 'self';
    const players = resolvePlayersForScope(state, controllerId, subj, stackItem.targets);
    const tapped = parts.includes('tapped');
    const arg2 = parts[2] ?? '1';
    const arg3 = parts[3] ?? '1/1_C_Token';

    for (const p of players) {
      const std = STANDARD_ARTIFACT_TOKENS[arg2.toLowerCase()];
      if (std) {
        const cnt = Math.max(0, evaluateDynamicMetric(state, controllerId, arg3, stackItem));
        spawnDynamicTokens(
          state,
          p.id,
          { count: cnt, name: std.name, power: std.power, toughness: std.toughness, colors: std.colors, typeLine: std.typeLine, tapped },
          events,
          cb
        );
      } else {
        const cnt = Math.max(0, evaluateDynamicMetric(state, controllerId, arg2, stackItem));
        // Parse `<P>/<T>_<colors>_<subtype>`
        const specMatch = arg3.match(/^([^/_]+)\/([^_]+)_([A-Z]+)_(.+)$/i);
        const pt = specMatch
          ? parseSignedPT(`${specMatch[1]}/${specMatch[2]}`, state, controllerId, stackItem)
          : { power: 1, toughness: 1 };
        const colors = specMatch ? parseColorsCode(specMatch[3]) : [];
        const rawSub = (specMatch ? specMatch[4] : arg3).replace(/_/g, ' ');
        const displayName = rawSub
          .split(' ')
          .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : ''))
          .join(' ');
        const kwPart = parts[4] && parts[4] !== 'tapped' ? parts[4] : undefined;
        const parsedKws = parseKeywordList(kwPart);
        if (
          parsedKws.length === 0 &&
          /\bwith\s+flying\b/i.test(stackItem.card?.oracleText ?? stackItem.abilityText ?? '')
        ) {
          parsedKws.push('Flying');
        }
        spawnDynamicTokens(
          state,
          p.id,
          {
            count: cnt,
            name: displayName || 'Token',
            power: Math.max(0, pt.power),
            toughness: Math.max(0, pt.toughness),
            colors,
            typeLine: `Token Creature — ${displayName || 'Creature'}`,
            keywords: parsedKws,
            tapped,
          },
          events,
          cb
        );
      }
    }
    return true;
  }
  if (scriptId.startsWith('dynamic:investigate:')) {
    const [, , subj = 'self', formula = '1'] = scriptId.split(':');
    const cnt = Math.max(0, evaluateDynamicMetric(state, controllerId, formula, stackItem));
    for (const p of resolvePlayersForScope(state, controllerId, subj, stackItem.targets)) {
      spawnDynamicTokens(
        state,
        p.id,
        { count: cnt, name: 'Clue', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Clue' },
        events,
        cb
      );
    }
    return true;
  }

  // `create_token_copy:<count>:<tgtId>`
  if (scriptId.startsWith('create_token_copy:')) {
    const [, cntStr = '1', tgt = 'target_creature'] = scriptId.split(':');
    executeTokenCopy(state, controllerId, stackItem, tgt, [`count=${cntStr}`], events, cb);
    return true;
  }

  // `scoped_ramp_basic_land:*`, `dynamic:ramp_basic_land:*`, `search_library:*`, `dynamic:search_library:*`
  if (scriptId.startsWith('scoped_ramp_basic_land:') || scriptId.startsWith('dynamic:ramp_basic_land:')) {
    const stripped = scriptId.replace(/^dynamic:/, '');
    const [, subj = 'self', cntSpec = '1', dest = 'battlefield', tapFlag = 'tapped'] = stripped.split(':');
    const cnt = Math.max(1, evaluateDynamicMetric(state, controllerId, cntSpec, stackItem));
    for (const p of resolvePlayersForScope(state, controllerId, subj, stackItem.targets)) {
      executeTutor(state, p.id, stackItem, 'basic_land', dest, tapFlag === 'tapped', cnt, undefined, events, cb);
    }
    return true;
  }
  if (scriptId.startsWith('search_library:') || scriptId.startsWith('dynamic:search_library:')) {
    const stripped = scriptId.replace(/^dynamic:/, '');
    const sParts = stripped.split(':');
    const subj = sParts[1] ?? 'self';
    // Handle BOTH 6-part (`search_library:self:1:artifact:hand:untapped`) AND 5-part arg-shifted (`search_library:self:forest:battlefield:untapped`)!
    const rawArg2 = sParts[2] ?? '1';
    const looksLikeCount = /^(?:up_to_)?(?:\d+|x|one|two|three)$/i.test(rawArg2);
    const cntSpec = looksLikeCount ? rawArg2 : '1';
    const filter = (looksLikeCount ? sParts[3] : sParts[2]) ?? 'any';
    const dest = (looksLikeCount ? sParts[4] : sParts[3]) ?? 'hand';
    const tapFlag = (looksLikeCount ? sParts[5] : sParts[4]) ?? 'untapped';
    const cnt = Math.max(1, evaluateDynamicMetric(state, controllerId, cntSpec.replace(/^up_to_/, ''), stackItem));
    for (const p of resolvePlayersForScope(state, controllerId, subj, stackItem.targets)) {
      executeTutor(state, p.id, stackItem, filter, dest, tapFlag === 'tapped', cnt, undefined, events, cb);
    }
    return true;
  }

  // `reanimate:*`, `return_gy_to_hand:*`, `return_self_from_gy:*`
  if (scriptId.startsWith('reanimate:')) {
    const [, gyOwner = 'your', rawCardTarget = 'creature', tapFlag = 'untapped'] = scriptId.split(':');
    const gyLow = gyOwner.toLowerCase();
    const prefix = gyLow.includes('opponent') ? 'opp_' : gyLow === 'your' ? 'own_' : 'any_';
    const tgtLow = rawCardTarget.toLowerCase();
    let cardType = rawCardTarget;
    let mvConstraint = 'any';
    const isDynamicTotalPower =
      tgtLow.includes('total_power') &&
      (tgtLow.includes('x_or_less') || tgtLow.includes('lte_x') || tgtLow.includes('_power'));
    const isDynamicPowerLteX =
      !isDynamicTotalPower &&
      (tgtLow.includes('power_x_or_less') ||
        tgtLow.includes('power_lte_x') ||
        tgtLow.includes('with_power_x_or_less') ||
        (tgtLow.includes('power') && (tgtLow.includes('x_or_less') || tgtLow.includes('lte_x'))));
    const isDynamicMvLtePowerOrX =
      (tgtLow.includes('mana_value') || tgtLow.includes('mv_')) &&
      (tgtLow.includes('this_creatures_power') ||
        tgtLow.includes('its_power') ||
        tgtLow.includes('_x_or_less') ||
        tgtLow.includes('mv_lte_x'));
    if (isDynamicTotalPower || isDynamicPowerLteX || isDynamicMvLtePowerOrX) {
      mvConstraint = isDynamicTotalPower ? 'total_power_lte_x' : isDynamicPowerLteX ? 'power_lte_x' : 'mv_lte_x';
      if (tgtLow.includes('creature')) cardType = 'creature';
      else if (tgtLow.includes('artifact')) cardType = 'artifact';
      else if (tgtLow.includes('enchantment')) cardType = 'enchantment';
      else if (tgtLow.includes('planeswalker')) cardType = 'planeswalker';
      else if (tgtLow.includes('land')) cardType = 'land';
      else if (tgtLow.includes('permanent')) cardType = 'permanent';
    }
    executeReanimate(state, controllerId, stackItem, `${prefix}${cardType}`, mvConstraint, tapFlag === 'tapped', 'battlefield', events, cb);
    return true;
  }
  if (scriptId.startsWith('return_gy_to_hand:')) {
    const target = scriptId.slice('return_gy_to_hand:'.length);
    executeReanimate(state, controllerId, stackItem, `own_${target}`, 'any', false, 'hand', events, cb);
    return true;
  }
  if (scriptId.startsWith('return_self_from_gy:')) {
    const [, dest = 'hand', tapFlag = 'untapped'] = scriptId.split(':');
    if (sourceInst && sourceInst.zone === 'graveyard') {
      if (dest === 'battlefield') {
        moveCardToZone(state, sourceInst.instanceId, 'battlefield', {
          toOwnerId: controllerId,
          tapped: tapFlag === 'tapped',
          events,
          onEnteredBattlefield: (enteredId) =>
            cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events),
        });
      } else {
        moveCardToZone(state, sourceInst.instanceId, 'hand', { events });
      }
    }
    return true;
  }

  // `blink:*`, `impulse_play:*`, `impulse_draw:*`, `look_top_take:*`, `gain_control:*`
  if (scriptId.startsWith('blink:')) {
    const [, tgt = 'own_creature', timing = 'immediate', ctrl = 'owner', tapFlag = 'untapped'] = scriptId.split(':');
    let affected: CardInstance[] = [];
    const isMultiUpTo = /^up_to_(?:(\d+)_)?target_creature_you_control$/i.test(tgt);
    const isXTarget =
      tgt === 'target_creature_you_control' &&
      /\bexile\s+x\s+target\s+creatures\s+you\s+control\b/i.test(stackItem.abilityText ?? stackItem.card?.oracleText ?? '');
    if (isMultiUpTo || isXTarget) {
      const limitMatch = tgt.match(/^up_to_(\d+)_/i);
      const maxTargets = limitMatch
        ? parseInt(limitMatch[1], 10)
        : isXTarget
          ? Math.max(0, stackItem.xValue ?? 0)
          : Number.POSITIVE_INFINITY;
      for (const ref of stackItem.targets) {
        if (affected.length >= maxTargets) break;
        if (ref.type !== 'card') continue;
        const c = state.cards[ref.instanceId];
        if (c && c.zone === 'battlefield' && !isPhasedOut(c) && c.controllerId === controllerId && isActiveCreature(c, state.turnNumber)) {
          affected.push(c);
        }
      }
      if (affected.length === 0 && maxTargets > 0) {
        for (const bfId of state.zones.battlefield) {
          if (affected.length >= maxTargets) break;
          const c = state.cards[bfId];
          if (c && !isPhasedOut(c) && c.controllerId === controllerId && isActiveCreature(c, state.turnNumber)) {
            affected.push(c);
          }
        }
      }
    } else {
      affected = collectAffectedPermanentsForScope(state, controllerId, stackItem, tgt, false);
    }
    if (timing === 'next_end_step') {
      // Delayed blink (Eerie Interlude, Waterbender's Restoration): exile now, return at beginning of next end step!
      // CR 513.2: If cast during end_step or cleanup, the "next end step" is on turnNumber + 1 (never trapped in exile!).
      const returnTurn =
        state.step === 'end_step' || state.step === 'cleanup' ? state.turnNumber + 1 : state.turnNumber;
      for (const c of affected) {
        if (c.zone !== 'battlefield' || isPhasedOut(c)) continue;
        const wasToken = c.isToken;
        for (const bfId of state.zones.battlefield) {
          const att = state.cards[bfId];
          if (att && att.attachedTo === c.instanceId) att.attachedTo = undefined;
        }
        moveCardToZone(state, c.instanceId, 'exile', { skipCommanderReplacement: true, events });
        if (!wasToken && state.cards[c.instanceId]) {
          const retCtrl = ctrl === 'your_control' ? controllerId : c.ownerId;
          setInternalTag(state.cards[c.instanceId], 'return_at_end_step', `${returnTurn}:${retCtrl}:${tapFlag}`);
        }
      }
    } else {
      for (const c of affected) {
        executeBlinkPermanent(state, c, ctrl === 'your_control' ? controllerId : c.ownerId, tapFlag === 'tapped', events, cb);
      }
    }
    return true;
  }
  if (scriptId.startsWith('impulse_play:') || scriptId.startsWith('impulse_draw:')) {
    const amt = Math.max(1, evaluateDynamicMetric(state, controllerId, scriptId.split(':')[1] ?? '1', stackItem));
    executeImpulse(state, controllerId, amt, 'self', stackItem, events);
    return true;
  }
  if (scriptId.startsWith('look_top_take:')) {
    const [, topNStr = '3', takeMStr = '1'] = scriptId.split(':');
    const topN = Math.max(1, evaluateDynamicMetric(state, controllerId, topNStr, stackItem));
    const takeM = Math.max(1, parseInt(takeMStr, 10) || 1);
    executeDynamicInternal(state, `v4:look_top:${topN}:${takeM}:any:hand`, stackItem, events, cb, depth + 1);
    return true;
  }
  if (scriptId.startsWith('gain_control:')) {
    const filter = scriptId.slice('gain_control:'.length);
    executeGainControl(state, controllerId, stackItem, filter, false, events);
    return true;
  }

  // `goad:*`, `explore:*`, `connive:*`, `amass:*`, `phase_out:*`
  if (scriptId.startsWith('goad:')) {
    const tgt = scriptId.slice('goad:'.length);
    const affected = collectAffectedPermanentsForScope(state, controllerId, stackItem, tgt, true);
    for (const c of affected) executeGoadPermanent(state, c, controllerId, events);
    return true;
  }
  if (scriptId.startsWith('explore:')) {
    const [, subj = 'self', countStr = '1'] = scriptId.split(':');
    const count = Math.max(1, evaluateDynamicMetric(state, controllerId, countStr, stackItem));
    const affected = collectAffectedPermanentsForScope(state, controllerId, stackItem, subj, false);
    executeExplore(state, controllerId, affected[0] ?? sourceInst ?? null, count, stackItem, events, cb);
    return true;
  }
  if (scriptId.startsWith('connive:')) {
    const [, subj = 'self', amtStr = '1'] = scriptId.split(':');
    const amt = Math.max(1, evaluateDynamicMetric(state, controllerId, amtStr, stackItem));
    const affected = collectAffectedPermanentsForScope(state, controllerId, stackItem, subj, false);
    executeConnive(state, controllerId, affected[0] ?? sourceInst ?? null, amt, stackItem, events, cb);
    return true;
  }
  if (scriptId.startsWith('amass:')) {
    const [, subtype = 'Zombie', amtStr = '1'] = scriptId.split(':');
    const amt = Math.max(1, evaluateDynamicMetric(state, controllerId, amtStr, stackItem));
    executeAmass(state, controllerId, subtype, amt, stackItem, events, cb);
    return true;
  }
  if (scriptId.startsWith('phase_out:')) {
    const subj = scriptId.slice('phase_out:'.length);
    const affected = collectAffectedPermanentsForScope(state, controllerId, stackItem, subj, subj.startsWith('target_'));
    for (const c of affected) executePhaseOutPermanent(state, c, events);
    return true;
  }

  // `extra_turn:*`, `add_energy:*`, `player_counter:*`, `dynamic:player_counter:*`, `dynamic:add_mana:*`
  if (scriptId.startsWith('extra_turn:')) {
    const n = Math.max(1, evaluateDynamicMetric(state, controllerId, scriptId.split(':')[1] ?? '1', stackItem));
    executeDynamicInternal(state, `v4:extra_turn:${n}`, stackItem, events, cb, depth + 1);
    return true;
  }
  if (scriptId.startsWith('add_energy:')) {
    const [, , amtStr = '1'] = scriptId.split(':');
    executeDynamicInternal(state, `v4:energy:${amtStr}`, stackItem, events, cb, depth + 1);
    return true;
  }
  if (scriptId.startsWith('player_counter:') || scriptId.startsWith('dynamic:player_counter:')) {
    const stripped = scriptId.replace(/^dynamic:/, '');
    const [, subj = 'self', counterKind = 'poison', amtSpec = '1'] = stripped.split(':');
    executeDynamicInternal(state, `v4:counters:${subj}:${counterKind}:${amtSpec}`, stackItem, events, cb, depth + 1);
    return true;
  }
  if (scriptId.startsWith('dynamic:add_mana:')) {
    const [, , color = 'G', formula = '1'] = scriptId.split(':');
    executeDynamicInternal(state, `v4:mana_scaled:${color}:${formula}`, stackItem, events, cb, depth + 1);
    return true;
  }

  // `scry:*`, `dynamic:scry:*`, `surveil:*`, `dynamic:surveil:*`
  if (
    scriptId.startsWith('scry:') ||
    scriptId.startsWith('dynamic:scry:') ||
    scriptId.startsWith('surveil:') ||
    scriptId.startsWith('dynamic:surveil:')
  ) {
    const stripped = scriptId.replace(/^dynamic:/, '');
    const isSurveil = stripped.startsWith('surveil:');
    const [, , amtSpec = '1'] = stripped.split(':');
    const amt = Math.max(1, evaluateDynamicMetric(state, controllerId, amtSpec, stackItem));
    executeDynamicInternal(state, `v4:${isSurveil ? 'surveil' : 'scry'}:${amt}`, stackItem, events, cb, depth + 1);
    return true;
  }

  // `equip:<qualifier>:<cost>`
  if (scriptId.startsWith('equip:')) {
    const qualifier = scriptId.split(':')[1] ?? '';
    if (sourceInst && sourceInst.zone === 'battlefield') {
      const target = findTargetPermanentForFilter(
        state,
        stackItem.targets,
        controllerId,
        sourceInst.instanceId,
        qualifier === 'planeswalker' ? 'own_planeswalker' : 'own_creature',
        false
      );
      const valid =
        target &&
        (!qualifier ||
          qualifier === 'creature' ||
          qualifier === 'planeswalker' ||
          hasSubtype(target.card, qualifier));
      if (valid && target) {
        sourceInst.attachedTo = target.instanceId;
        setInternalTag(sourceInst, 'attached_turn', String(state.turnNumber));
        setInternalTag(sourceInst, 'attached_seq', String(state.actionSequence));
        events.push(`${sourceInst.card.name} attaches to ${target.card.name}.`);
      }
    }
    return true;
  }

  // `crew_vehicle:<powerReq>`
  if (scriptId.startsWith('crew_vehicle:')) {
    const powerReq = Math.max(1, parseInt(scriptId.split(':')[1] ?? '1', 10) || 1);
    if (sourceInst && sourceInst.zone === 'battlefield') {
      let crewedPower = 0;
      const crewers: CardInstance[] = [];
      for (const id of state.zones.battlefield) {
        if (crewedPower >= powerReq) break;
        const c = state.cards[id];
        if (!c || isPhasedOut(c) || c.controllerId !== controllerId || c.tapped || c.instanceId === sourceInst.instanceId) {
          continue;
        }
        if (!isCreature(c.card)) continue;
        const pow = Math.max(0, getEffectivePowerToughness(state, id)?.power ?? 0);
        if (pow > 0) {
          crewers.push(c);
          crewedPower += pow;
        }
      }
      if (crewedPower >= powerReq) {
        for (const c of crewers) c.tapped = true;
        setInternalTag(sourceInst, 'crewed_turn', String(state.turnNumber));
        events.push(`${sourceInst.card.name} is crewed (total power ${crewedPower}).`);
      }
    }
    return true;
  }

  // `saddle_mount:<powerReq>` (CR 702.171a)
  if (scriptId.startsWith('saddle_mount:')) {
    const powerReq = Math.max(1, parseInt(scriptId.split(':')[1] ?? '1', 10) || 1);
    if (sourceInst && sourceInst.zone === 'battlefield') {
      const safeId = stackItem.id.replace(/[^a-zA-Z0-9_]/g, '_');
      const paidTagKey = `saddle_cost_paid_${safeId}`;
      if (getInternalTagValue(sourceInst, paidTagKey) === '1') {
        removeInternalTag(sourceInst, paidTagKey);
        setInternalTag(sourceInst, 'saddled_turn', String(state.turnNumber));
        events.push(`${sourceInst.card.name} is saddled until end of turn.`);
        return true;
      }
      const saddleLayerMap = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
      let saddledPower = 0;
      const riders: CardInstance[] = [];
      for (const id of state.zones.battlefield) {
        if (saddledPower >= powerReq) break;
        const c = state.cards[id];
        if (!c || isPhasedOut(c) || c.controllerId !== controllerId || c.tapped || c.instanceId === sourceInst.instanceId) {
          continue;
        }
        if (!(saddleLayerMap?.[id]?.isCreature ?? isActiveCreature(c, state.turnNumber))) continue;
        const pow = Math.max(0, getEffectivePowerToughness(state, id, saddleLayerMap)?.power ?? 0);
        if (pow > 0) {
          riders.push(c);
          saddledPower += pow;
        }
      }
      if (saddledPower >= powerReq) {
        for (const c of riders) c.tapped = true;
        setInternalTag(sourceInst, 'saddled_turn', String(state.turnNumber));
        events.push(`${sourceInst.card.name} is saddled until end of turn (total power ${saddledPower}).`);
      }
    }
    return true;
  }

  // `modal:min=<m>:max=<M>:modes=<mode1|mode2|...>`
  if (scriptId.startsWith('modal:')) {
    const modesIdx = scriptId.indexOf(':modes=');
    if (modesIdx !== -1) {
      const minMatch = scriptId.match(/min=(\d+)/);
      const minChoices = minMatch ? Math.max(1, parseInt(minMatch[1], 10)) : 1;
      const modesList = scriptId.slice(modesIdx + ':modes='.length).split('|');
      let selectedIndices: number[];
      if (stackItem.chosenModes && stackItem.chosenModes.length > 0) {
        selectedIndices = stackItem.chosenModes;
      } else {
        // Smart auto-mode selection when no explicit modes were supplied (e.g. Drown in the Loch!):
        // Prefer modes whose target type matches explicit targets or currently exists on stack/battlefield.
        const hasCardTarget = stackItem.targets.some((t) => t.type === 'card');
        const hasStackTarget = stackItem.targets.some((t) => t.type === 'stack');
        const viable: number[] = [];
        for (let idx = 0; idx < modesList.length; idx++) {
          const expr = modesList[idx];
          if (!expr || expr === 'manual') continue;
          if (expr.startsWith('counter_spell:')) {
            if (hasCardTarget && !hasStackTarget) continue;
            const filter = expr.slice('counter_spell:'.length);
            const hasLegalSpell = findLegalCounterableStackIndex(state, controllerId, stackItem, filter) >= 0;
            if (!hasLegalSpell) continue;
          } else if (expr.startsWith('destroy:') || expr.startsWith('exile:') || expr.startsWith('bounce:')) {
            if (hasStackTarget && !hasCardTarget) continue;
            const filter = expr.slice(expr.indexOf(':') + 1);
            const affected = collectAffectedPermanentsForScope(state, controllerId, stackItem, filter, true);
            if (affected.length === 0) continue;
          } else if (/^v4:counters:self:\+1\/\+1:double$/i.test(expr)) {
            if (!sourceInst || (sourceInst.counters['+1/+1'] ?? 0) <= 0) continue;
          } else if (expr.startsWith('fight:')) {
            const hasOppCrea = state.zones.battlefield.some((id) => {
              const c = state.cards[id];
              return Boolean(
                c &&
                  !isPhasedOut(c) &&
                  c.controllerId !== controllerId &&
                  isActiveCreature(c, state.turnNumber) &&
                  canTargetPermanent(state, id, controllerId)
              );
            });
            if (!hasOppCrea) continue;
          }
          viable.push(idx);
          if (viable.length >= minChoices) break;
        }
        selectedIndices =
          viable.length > 0
            ? viable
            : Array.from({ length: Math.min(minChoices, modesList.length) }, (_, idx) => idx);
      }
      for (const idx of selectedIndices) {
        const modeExpr = modesList[idx];
        if (!modeExpr || modeExpr === 'manual') continue;
        for (const trimmed of splitPlusActions(modeExpr)) {
          if (!trimmed || trimmed === 'manual') continue;
          if (trimmed.includes(':')) {
            const ok = executeDynamicInternal(state, trimmed, stackItem, events, cb, depth + 1);
            if (!ok) executeExtendedScriptedHandler(state, trimmed, stackItem, events, cb);
          } else {
            // Simple compiled action type token (`draw`, `gain_life`, `scry`, `create_token`, etc.)
            executeSimpleActionToken(state, controllerId, stackItem, trimmed, events, cb);
          }
        }
      }
    }
    return true;
  }

  // `if_kicked:<inner>`
  if (scriptId.startsWith('if_kicked:')) {
    const isKicked =
      evaluateDynamicCondition(state, controllerId, 'kicked', sourceInst) ||
      (stackItem.xValue !== undefined && stackItem.xValue > 0);
    if (isKicked) {
      const inner = scriptId.slice('if_kicked:'.length);
      for (const trimmed of splitPlusActions(inner)) {
        if (!trimmed) continue;
        if (trimmed.includes(':')) {
          executeDynamicInternal(state, trimmed, stackItem, events, cb, depth + 1);
        } else {
          executeSimpleActionToken(state, controllerId, stackItem, trimmed, events, cb);
        }
      }
    }
    return true;
  }

  // `optional_do:<costSlug>-><actions>`
  if (scriptId.startsWith('optional_do:')) {
    const rest = scriptId.slice('optional_do:'.length);
    const arrowIdx = rest.indexOf('->');
    if (arrowIdx > 0) {
      const costSlug = rest.slice(0, arrowIdx);
      const effList = rest.slice(arrowIdx + 2);
      const effTrim = effList.trim();
      const costLow = costSlug.trim().toLowerCase();

      // Smart pre-payment guards: NEVER waste mana/life/taps on optional triggers with no valid target or 0 payoff!
      if (effTrim === 'v4:zinnia_offspring') {
        const hasCreatureSpellOnStack = state.stack.some(
          (s) => s.kind === 'spell' && s.id !== stackItem.id && s.controllerId === controllerId && s.card && isCreature(s.card)
        );
        const hasCreatureTarget = stackItem.targets.some((t) => {
          if (t.type !== 'card') return false;
          const inst = state.cards[t.instanceId];
          return Boolean(inst && isCreature(inst.card));
        });
        if (!hasCreatureSpellOnStack && !hasCreatureTarget) {
          return true;
        }
      }
      if (effTrim.startsWith('return_self_from_gy:')) {
        if (!sourceInst || sourceInst.zone !== 'graveyard') {
          return true;
        }
      }
      if (effTrim.startsWith('v4:spell_copy:') || effTrim === 'copy_target_spell') {
        const needInstSorc = effTrim.includes('target_inst_sorc') || effTrim === 'copy_target_spell';
        const stackRef = stackItem.targets.find((t) => t.type === 'stack');
        const hasCopyableSpell = stackRef && stackRef.type === 'stack'
          ? state.stack.some(
              (s) =>
                s.id === stackRef.stackItemId &&
                s.kind === 'spell' &&
                (!needInstSorc || !s.card || isInstant(s.card) || isSorcery(s.card))
            )
          : state.stack.some(
              (s) =>
                s.kind === 'spell' &&
                s.id !== stackItem.id &&
                (!needInstSorc || !s.card || isInstant(s.card) || isSorcery(s.card))
            );
        if (!hasCopyableSpell) {
          const msg = `${stackItem.cardName}: no legal spell on stack to copy (optional cost not paid).`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
          return true;
        }
      }
      if (effTrim.startsWith('v4:token_copy:')) {
        const scope = effTrim.split(':')[2] ?? 'target_creature';
        const affected = collectAffectedPermanentsForScope(state, controllerId, stackItem, scope, false);
        if (affected.length === 0) {
          const msg = `${stackItem.cardName}: no eligible permanent to copy (optional cost not paid).`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
          return true;
        }
      }
      if (effTrim === 'v4:untap:self' && (!sourceInst || sourceInst.zone !== 'battlefield' || !sourceInst.tapped)) {
        const msg = `${stackItem.cardName} is already untapped (optional cost not paid).`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        return true;
      }
      if (effTrim.includes('cards_drawn_this_turn') && getCardsDrawnThisTurn(state, controllerId) <= 0) {
        const msg = `${stackItem.cardName}: 0 cards drawn this turn (optional cost not paid).`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        return true;
      }

      // Special Case 1: Optional `{X}` mana/life costs (`Well of Lost Dreams` life-gain cap vs colored `{X}{U}` / `{X}{W}{U}{B}` vs `pay_x_life`)
      if (costLow === 'pay_x_life') {
        const capX = Math.max(0, stackItem.xValue ?? 0);
        const payX = Math.min(capX, Math.max(0, controller.life - 1));
        if (payX >= 1) {
          const lifeRep = applyLifeChangeReplacements(state, controller.id, -payX);
          if (!lifeRep.blocked && lifeRep.finalDelta < 0) {
            controller.life += lifeRep.finalDelta;
            recordTurnLifeChange(state, controller.id, lifeRep.finalDelta);
            emitTrigger(cb, state, 'lose_life', { actorPlayerId: controller.id, xValue: Math.abs(lifeRep.finalDelta) }, events);
            const xStackItem: StackItem = { ...stackItem, xValue: payX };
            for (const trimmed of splitPlusActions(effList)) {
              if (!trimmed) continue;
              if (trimmed.includes(':')) {
                executeDynamicInternal(state, trimmed, xStackItem, events, cb, depth + 1);
              } else {
                executeSimpleActionToken(state, controllerId, xStackItem, trimmed, events, cb);
              }
            }
            const msg = `${controller.name} pays ${payX} life for ${stackItem.cardName} (X=${payX}).`;
            events.push(msg);
            appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
            return true;
          }
        }
        const msg = `${controller.name} declines or cannot pay X life for ${stackItem.cardName}.`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        return true;
      }

      const isWellLifeGainPayX =
        costLow === 'pay_x_where_x_is_less_than_or_equal_to_the_amount_of_life_you_gained' ||
        costLow.includes('amount_of_life_you_gained') ||
        (costLow === 'pay_x' && stackItem.cardName.trim().toLowerCase() === 'well of lost dreams');
      const coloredXBraceMatch = !isWellLifeGainPayX
        ? costSlug.trim().match(/^pay_((?:\{[0-9WUBRGCX]+\})+)$/i)
        : null;
      const coloredXBareMatch = !isWellLifeGainPayX && !coloredXBraceMatch
        ? costLow.match(/^pay_x(?:_([wubrgc0-9]+(?:_[wubrgc0-9]+)*))?$/)
        : null;
      const hasXCost =
        isWellLifeGainPayX ||
        Boolean(coloredXBraceMatch && coloredXBraceMatch[1].toUpperCase().includes('{X}')) ||
        Boolean(coloredXBareMatch);

      if (hasXCost) {
        const manaCostStr = isWellLifeGainPayX
          ? '{X}'
          : coloredXBraceMatch
            ? coloredXBraceMatch[1]
            : `{X}${
                coloredXBareMatch?.[1]
                  ? coloredXBareMatch[1]
                      .split('_')
                      .map((tok) => `{${tok.toUpperCase()}}`)
                      .join('')
                  : ''
              }`;
        const parsedXCost = parseManaCost(manaCostStr);
        const libLen = (state.zones.libraries[controllerId] ?? []).length;
        const drawsCards = effTrim.includes('draw');
        const maxCap = isWellLifeGainPayX
          ? Math.min(
              Math.max(0, stackItem.xValue ?? getLastLifeGained(state, controllerId)),
              Math.max(0, libLen - 1),
              20
            )
          : Math.min(
              typeof stackItem.xValue === 'number' && stackItem.xValue > 0 ? stackItem.xValue : 10,
              drawsCards ? Math.max(0, libLen - 1) : 10
            );
        let chosenX = 0;
        for (let tryX = maxCap; tryX >= 1; tryX--) {
          if (computeAutoTapPlan(state, controllerId, parsedXCost, 0, tryX) !== null) {
            chosenX = tryX;
            break;
          }
        }
        if (chosenX >= 1 && tryPayManaWithAutoTap(state, controller, parsedXCost, 0, chosenX, events, cb)) {
          const xStackItem: StackItem = { ...stackItem, xValue: chosenX };
          for (const trimmed of splitPlusActions(effList)) {
            if (!trimmed) continue;
            if (trimmed.includes(':')) {
              executeDynamicInternal(state, trimmed, xStackItem, events, cb, depth + 1);
            } else {
              executeSimpleActionToken(state, controllerId, xStackItem, trimmed, events, cb);
            }
          }
          const msg = `${controller.name} pays ${manaCostStr.replace(/\{X\}/gi, `{${chosenX}}`)} for ${stackItem.cardName} (X=${chosenX}).`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        } else {
          const msg = `${controller.name} declines or cannot pay ${manaCostStr} for ${stackItem.cardName}.`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        }
        return true;
      }

      // Special Case 2: Barrowgoyf / mill-and-pick (`mill_that_many_cards->...` — respects requested card type!)
      if (costLow.startsWith('mill_that_many_cards') || /^mill_(\d+|a|one|two|three|four)_cards?$/.test(costLow)) {
        const lib = state.zones.libraries[controllerId] ?? [];
        const millCount = costLow.startsWith('mill_that_many_cards')
          ? Math.max(1, stackItem.xValue ?? 1)
          : parseSmallWordOrInt(costLow.replace(/^mill_|_cards?$/g, ''), 1);
        if (lib.length === 0) {
          const msg = `${controller.name} declines to mill for ${stackItem.cardName} (library empty).`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
          return true;
        }
        const milledIds: string[] = [];
        for (let i = 0; i < millCount; i++) {
          const topId = state.zones.libraries[controllerId]?.[0];
          if (!topId) break;
          moveCardToZone(state, topId, 'graveyard', { events });
          milledIds.push(topId);
        }
        const abTextLow = (stackItem.abilityText ?? stackItem.card?.oracleText ?? '').toLowerCase();
        if (
          /from\s+among\s+them\s+into\s+your\s+hand/.test(abTextLow) ||
          /(?:creature|land|artifact|enchantment|permanent|instant_or_sorcery|nonland):hand/.test(effTrim.toLowerCase())
        ) {
          const pickClause = `${effTrim} ${abTextLow}`.toLowerCase();
          let cardTypeLabel = 'matching';
          const matchesMilledPick = (c: CardInstance): boolean => {
            if (/\binstant\s+or\s+sorcery\b|instant_or_sorcery/.test(pickClause)) {
              cardTypeLabel = 'instant or sorcery';
              return isInstant(c.card) || isSorcery(c.card);
            }
            if (/\bcreature\s+card\b|creature:hand/.test(pickClause)) {
              cardTypeLabel = 'creature';
              return isCreature(c.card);
            }
            if (/\bland\s+card\b|land:hand/.test(pickClause)) {
              cardTypeLabel = 'land';
              return isLand(c.card);
            }
            if (/\bartifact\s+card\b|artifact:hand/.test(pickClause)) {
              cardTypeLabel = 'artifact';
              return isArtifact(c.card);
            }
            if (/\benchantment\s+card\b|enchantment:hand/.test(pickClause)) {
              cardTypeLabel = 'enchantment';
              return isEnchantment(c.card);
            }
            if (/\bnonland\s+permanent\b|nonland_permanent:hand/.test(pickClause)) {
              cardTypeLabel = 'nonland permanent';
              return isPermanentCard(c.card) && !isLand(c.card);
            }
            if (/\bpermanent\s+card\b|permanent:hand/.test(pickClause)) {
              cardTypeLabel = 'permanent';
              return isPermanentCard(c.card);
            }
            cardTypeLabel = 'card';
            return true;
          };
          const bestPickedId = milledIds
            .filter((id) => {
              const c = state.cards[id];
              return Boolean(c && c.zone === 'graveyard' && matchesMilledPick(c));
            })
            .sort((a, b) => (state.cards[b]?.card.cmc ?? 0) - (state.cards[a]?.card.cmc ?? 0))[0];
          if (bestPickedId && state.cards[bestPickedId]) {
            const picked = state.cards[bestPickedId];
            moveCardToZone(state, bestPickedId, 'hand', { events, revealTo: ['all'] });
            const msg = `${stackItem.cardName} mills ${milledIds.length} card(s) and puts ${picked.card.name} into ${controller.name}'s hand.`;
            events.push(msg);
            appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: picked.card.name });
          } else {
            const msg = `${stackItem.cardName} mills ${milledIds.length} card(s) (no ${cardTypeLabel} card milled).`;
            events.push(msg);
            appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
          }
          return true;
        }
        for (const trimmed of splitPlusActions(effList)) {
          if (!trimmed) continue;
          if (trimmed.includes(':')) {
            executeDynamicInternal(state, trimmed, stackItem, events, cb, depth + 1);
          } else {
            executeSimpleActionToken(state, controllerId, stackItem, trimmed, events, cb);
          }
        }
        return true;
      }

      const paid = tryPayOptionalCost(state, controller, costSlug, stackItem, events, cb);
      if (paid) {
        for (const trimmed of splitPlusActions(effList)) {
          if (!trimmed) continue;
          if (trimmed.includes(':')) {
            executeDynamicInternal(state, trimmed, stackItem, events, cb, depth + 1);
          } else {
            executeSimpleActionToken(state, controllerId, stackItem, trimmed, events, cb);
          }
        }
        const msg = `${controller.name} pays optional cost for ${stackItem.cardName}.`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
      } else {
        const msg = `${controller.name} declines or cannot pay optional cost for ${stackItem.cardName}.`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
      }
    }
    return true;
  }

  return false;
}

// ============================================================================
// 7. Scoped Sub-Executors Used by Dispatcher
// ============================================================================

function collectAffectedPermanentsForScope(
  state: GameState,
  controllerId: string,
  stackItem: StackItem,
  scope: string,
  preferOpponent: boolean,
  preferTappedState?: 'tapped' | 'untapped'
): CardInstance[] {
  const s = scope.toLowerCase();
  if (s === 'self' || s === 'self_card') {
    const self = state.cards[stackItem.sourceInstanceId];
    return self && self.zone === 'battlefield' && !isPhasedOut(self) ? [self] : [];
  }
  if (s === 'equipped_creature' || s === 'enchanted_creature') {
    const self = state.cards[stackItem.sourceInstanceId];
    if (self?.attachedTo) {
      const host = state.cards[self.attachedTo];
      if (host && host.zone === 'battlefield' && !isPhasedOut(host)) return [host];
    }
    return [];
  }
  if (isMassSelector(s)) {
    const massLayerMap = hasActiveLayerEffects(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;
    const massBatchKey = {};
    const out: CardInstance[] = [];
    for (let i = 0; i < state.zones.battlefield.length; i++) {
      const c = state.cards[state.zones.battlefield[i]];
      if (c && matchesPermanentFilter(state, c, controllerId, stackItem.sourceInstanceId, s, stackItem.xValue, massLayerMap, massBatchKey)) {
        out.push(c);
      }
    }
    return out;
  }
  const optionalNoSelfHarm =
    preferOpponent &&
    (/\b(?:you may|up to one|an opponent controls)\b/i.test(stackItem.abilityText ?? stackItem.card?.oracleText ?? '') ||
      s.includes('up_to_'));
  const single = findTargetPermanentForFilter(
    state,
    stackItem.targets,
    controllerId,
    stackItem.sourceInstanceId,
    s,
    preferOpponent,
    stackItem.xValue,
    optionalNoSelfHarm,
    false,
    preferTappedState
  );
  return single ? [single] : [];
}

function executeScopedDamage(
  state: GameState,
  controllerId: string,
  stackItem: StackItem,
  scope: string,
  amount: number,
  events: string[],
  cb: DynamicRuntimeCallbacks,
  damageSourceId: string = stackItem.sourceInstanceId
): void {
  if (amount <= 0) return;
  const s = scope.toLowerCase();

  if (s === 'each_opponent' || s === 'opponents') {
    for (const p of state.players) {
      if (p.id !== controllerId && !p.eliminated) {
        dealDamageToPlayer(state, damageSourceId, controllerId, p, amount, events, cb);
      }
    }
    return;
  }
  if (s === 'each_player' || s === 'all_players') {
    for (const p of state.players) {
      if (!p.eliminated) {
        dealDamageToPlayer(state, damageSourceId, controllerId, p, amount, events, cb);
      }
    }
    return;
  }
  if (s === 'self_player' || s === 'you' || s === 'self') {
    const selfP = state.players.find((p) => p.id === controllerId);
    if (selfP) dealDamageToPlayer(state, damageSourceId, controllerId, selfP, amount, events, cb);
    return;
  }
  if (s === 'that_player' || s === 'its_controller') {
    const ref = stackItem.targets.find((t): t is Extract<TargetRef, { type: 'player' }> => t.type === 'player');
    const p = ref ? state.players.find((pl) => pl.id === ref.playerId && !pl.eliminated) : undefined;
    if (p) dealDamageToPlayer(state, damageSourceId, controllerId, p, amount, events, cb);
    return;
  }
  if (s === 'target_player' || s === 'target_opponent') {
    const p = findTargetPlayer(state, stackItem.targets, controllerId, true);
    if (p) dealDamageToPlayer(state, damageSourceId, controllerId, p, amount, events, cb);
    return;
  }
  if (s === 'target_opp_or_opp_crea_pw') {
    // All Will Be One: target opponent, creature an opponent controls, or planeswalker an opponent controls.
    for (const ref of stackItem.targets) {
      if (ref.type === 'card') {
        const c = state.cards[ref.instanceId];
        if (
          c &&
          c.zone === 'battlefield' &&
          !isPhasedOut(c) &&
          c.controllerId !== controllerId &&
          (isActiveCreature(c, state.turnNumber) || isActivePlaneswalker(c)) &&
          canTargetPermanent(state, c.instanceId, controllerId)
        ) {
          dealDamageToCreatureOrPlaneswalker(state, damageSourceId, controllerId, c, amount, events, cb, stackItem.card);
          return;
        }
      } else if (ref.type === 'player' && ref.playerId !== controllerId) {
        const p = state.players.find((pl) => pl.id === ref.playerId && !pl.eliminated);
        if (p) {
          dealDamageToPlayer(state, damageSourceId, controllerId, p, amount, events, cb);
          return;
        }
      }
    }
    if (stackItem.targets.some((t) => t.type === 'card' || t.type === 'player')) {
      return;
    }
    const fallbackOpp = findTargetPlayer(state, [], controllerId, true);
    if (fallbackOpp) {
      dealDamageToPlayer(state, damageSourceId, controllerId, fallbackOpp, amount, events, cb);
    }
    return;
  }
  if (
    s === 'each_creature' ||
    s === 'all_creatures' ||
    s === 'opp_creatures' ||
    s === 'opp_creatures_and_planeswalkers' ||
    s === 'other_creatures'
  ) {
    const dmgLayerMap = hasActiveLayerEffects(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;
    for (const id of [...state.zones.battlefield]) {
      const c = state.cards[id];
      if (!c || isPhasedOut(c)) continue;
      const cIsCrea = dmgLayerMap?.[id] ? dmgLayerMap[id].isCreature : isActiveCreature(c, state.turnNumber);
      const cIsPw = dmgLayerMap?.[id] ? dmgLayerMap[id].isPlaneswalker : isActivePlaneswalker(c);
      if (s === 'opp_creatures_and_planeswalkers') {
        if (c.controllerId === controllerId || (!cIsCrea && !cIsPw)) continue;
      } else {
        if (!cIsCrea) continue;
        if (s === 'opp_creatures' && c.controllerId === controllerId) continue;
        if (s === 'other_creatures' && c.instanceId === stackItem.sourceInstanceId) continue;
      }
      dealDamageToCreatureOrPlaneswalker(state, damageSourceId, controllerId, c, amount, events, cb, stackItem.card);
    }
    return;
  }
  if (s === 'target_creature' || s === 'target_creature_or_planeswalker') {
    const tgt = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, s, true);
    if (tgt) dealDamageToCreatureOrPlaneswalker(state, damageSourceId, controllerId, tgt, amount, events, cb, stackItem.card);
    return;
  }

  // `any` / `target_any`: prefer explicit card target, else explicit player target, else opponent
  for (const ref of stackItem.targets) {
    if (ref.type === 'card') {
      const c = state.cards[ref.instanceId];
      if (c && c.zone === 'battlefield' && canTargetPermanent(state, c.instanceId, controllerId)) {
        dealDamageToCreatureOrPlaneswalker(state, damageSourceId, controllerId, c, amount, events, cb, stackItem.card);
        return;
      }
    } else if (ref.type === 'player') {
      const p = state.players.find((pl) => pl.id === ref.playerId && !pl.eliminated);
      if (p) {
        dealDamageToPlayer(state, damageSourceId, controllerId, p, amount, events, cb);
        return;
      }
    }
  }
  if (stackItem.targets.some((t) => t.type === 'card' || t.type === 'player')) {
    return;
  }
  const fallbackOpp = findTargetPlayer(state, [], controllerId, true);
  if (fallbackOpp) {
    dealDamageToPlayer(state, damageSourceId, controllerId, fallbackOpp, amount, events, cb);
  }
}

function executeScopedSacrifice(
  state: GameState,
  controllerId: string,
  stackItem: StackItem,
  scope: string,
  cardType: string,
  count: number,
  events: string[],
  cb: DynamicRuntimeCallbacks
): number {
  if (scope === 'self_card') {
    const self = state.cards[stackItem.sourceInstanceId];
    if (self && self.zone === 'battlefield') {
      const sacCtrl = self.controllerId;
      moveCardToZone(state, self.instanceId, 'graveyard', {
        events,
        onDied: (deadId, deadCtrl, prevFace) =>
          cb.fireTrigger(
            state,
            'dies',
            { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
            events
          ),
      });
      emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: self.instanceId, actorPlayerId: sacCtrl }, events);
      return 1;
    }
    return 0;
  }

  const players = resolvePlayersForScope(state, controllerId, scope, stackItem.targets);
  const ct = cardType.toLowerCase();
  const typeBranches = ct.split('_or_').filter(Boolean);
  const sacLayerMap = hasActiveLayerEffects(state)
    ? evaluateContinuousEffects(state, { battlefieldOnly: true })
    : null;
  const isCreaPerm = (c: CardInstance): boolean =>
    sacLayerMap?.[c.instanceId] ? sacLayerMap[c.instanceId].isCreature : isActiveCreature(c, state.turnNumber);
  const isArtPerm = (c: CardInstance): boolean =>
    sacLayerMap?.[c.instanceId] ? sacLayerMap[c.instanceId].isArtifact : isArtifact(c.card);
  const isEnchPerm = (c: CardInstance): boolean =>
    sacLayerMap?.[c.instanceId] ? sacLayerMap[c.instanceId].isEnchantment : isEnchantment(c.card);
  const isLandPerm = (c: CardInstance): boolean =>
    sacLayerMap?.[c.instanceId] ? sacLayerMap[c.instanceId].isLand : isLand(c.card);
  const isPwPerm = (c: CardInstance): boolean =>
    sacLayerMap?.[c.instanceId] ? sacLayerMap[c.instanceId].isPlaneswalker : isActivePlaneswalker(c);

  const matchesSacType = (c: CardInstance, t: string): boolean =>
    t === 'permanent' ||
    ((t === 'nonland' || t === 'nonland_permanent') && !isLandPerm(c)) ||
    (t === 'creature' && isCreaPerm(c)) ||
    (t === 'nontoken_creature' && isCreaPerm(c) && !c.isToken) ||
    (t === 'artifact' && isArtPerm(c)) ||
    (t === 'enchantment' && isEnchPerm(c)) ||
    (t === 'land' && isLandPerm(c)) ||
    (t === 'planeswalker' && isPwPerm(c)) ||
    hasSubtype(c.card, t, state, c.controllerId);

  const descLow = (stackItem.abilityText ?? '').toLowerCase();
  const excludeSelf = scope === 'self' && /\bsacrifice\s+(?:another\b|(?:\w+\s+)?other\b)/i.test(descLow);

  let totalSacced = 0;
  for (const p of players) {
    let sacced = 0;
    const orderedBf = [...state.zones.battlefield].sort((a, b) => {
      const aIsSrc = a === stackItem.sourceInstanceId ? 1 : 0;
      const bIsSrc = b === stackItem.sourceInstanceId ? 1 : 0;
      return aIsSrc - bIsSrc;
    });
    for (const id of orderedBf) {
      if (sacced >= count) break;
      if (excludeSelf && id === stackItem.sourceInstanceId) continue;
      const c = state.cards[id];
      if (!c || isPhasedOut(c) || c.controllerId !== p.id) continue;
      // Hithlain Rope: "Hithlain Rope can't be sacrificed."
      if (
        !c.faceDown &&
        !sacLayerMap?.[id]?.abilitiesRemoved &&
        (sacLayerMap?.[id]?.activeName ?? c.card.name).trim().toLowerCase() === 'hithlain rope'
      ) {
        continue;
      }
      const match = typeBranches.some((part) => matchesSacType(c, part));
      if (match) {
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
        emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: id, actorPlayerId: p.id }, events);
        sacced++;
        totalSacced++;
      }
    }
  }
  return totalSacced;
}

/**
 * CR 113.6m / 603.10a: Simultaneously destroy a batch of permanents, snapshotting pre-wipe observers
 * and `simultaneousDiedIds` BEFORE moving any permanent to graveyard so battlefield-dying creatures
 * (e.g. Blood Artist) see all simultaneous deaths AND graveyard-only triggers (e.g. Nether Traitor)
 * NEVER fire when they die simultaneously with another creature!
 */
function destroyPermanentsSimultaneously(
  state: GameState,
  toDestroy: CardInstance[],
  events: string[],
  cb: DynamicRuntimeCallbacks,
  destroyedByPlayerId?: string
): number {
  const liveTargets = toDestroy.filter((c) => c.zone === 'battlefield');
  if (liveTargets.length === 0) return 0;
  if (liveTargets.length === 1) {
    const c = liveTargets[0];
    if (
      tryApplyUmbraArmor(state, c.instanceId, events, (deadId, deadCtrl, prevFace) =>
        emitTrigger(
          cb,
          state,
          'dies',
          {
            sourceInstanceId: deadId,
            actorPlayerId: deadCtrl,
            previousActiveFaceIndex: prevFace,
            destroyedByPlayerId,
          },
          events
        )
      )
    ) {
      return 0;
    }
    if (c.zone !== 'battlefield') return 0;
    moveCardToZone(state, c.instanceId, 'graveyard', {
      events,
      onDied: (deadId, deadCtrl, prevFace) =>
        emitTrigger(
          cb,
          state,
          'dies',
          {
            sourceInstanceId: deadId,
            actorPlayerId: deadCtrl,
            previousActiveFaceIndex: prevFace,
            destroyedByPlayerId,
          },
          events
        ),
    });
    return 1;
  }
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
  // CR 702.89a: Evaluate Umbra Armor replacements on the target set BEFORE moving any simultaneously destroyed Auras off the battlefield!
  const umbraSavedHostIds = new Set<string>();
  for (const c of liveTargets) {
    if (
      tryApplyUmbraArmor(
        state,
        c.instanceId,
        events,
        (deadId, deadCtrl, prevFace) =>
          emitTrigger(
            cb,
            state,
            'dies',
            {
              sourceInstanceId: deadId,
              actorPlayerId: deadCtrl,
              previousActiveFaceIndex: prevFace,
              destroyedByPlayerId,
            },
            events
          ),
        wipeLayerMap
      )
    ) {
      umbraSavedHostIds.add(c.instanceId);
    }
  }
  const finalToDestroy = liveTargets.filter((c) => !umbraSavedHostIds.has(c.instanceId) && c.zone === 'battlefield');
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
              destroyedByPlayerId,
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
        destroyedByPlayerId,
      },
      events
    );
  }
  return toDestroy.length;
}

function executeRemoval(
  state: GameState,
  controllerId: string,
  stackItem: StackItem,
  mode: 'destroy' | 'exile' | 'bounce',
  filter: string,
  events: string[],
  cb: DynamicRuntimeCallbacks
): void {
  const f = filter.toLowerCase();

  // Stack spell bounce (e.g. Reprieve: "Return target spell to its owner's hand.")
  if (mode === 'bounce' && (f === 'target_spell' || f === 'spell' || f === 'target_noncreature_spell')) {
    const stackRef = stackItem.targets.find((t) => t.type === 'stack');
    let idx = -1;
    if (stackRef && stackRef.type === 'stack') {
      idx = state.stack.findIndex((s) => s.id === stackRef.stackItemId && s.kind === 'spell');
    } else {
      for (let i = state.stack.length - 1; i >= 0; i--) {
        const s = state.stack[i];
        if (s.id === stackItem.id || s.kind !== 'spell') continue;
        if (f === 'target_noncreature_spell' && s.card && isCreature(s.card)) continue;
        idx = i;
        break;
      }
    }
    if (idx !== -1) {
      const [bounced] = state.stack.splice(idx, 1);
      if (!bounced.isCopy && bounced.sourceInstanceId && state.cards[bounced.sourceInstanceId]) {
        moveCardToZone(state, bounced.sourceInstanceId, 'hand', { events });
      } else if (bounced.isCopy && bounced.sourceInstanceId && state.cards[bounced.sourceInstanceId]?.isToken) {
        delete state.cards[bounced.sourceInstanceId];
      }
      events.push(`${stackItem.cardName} returns ${bounced.cardName} to its owner's hand.`);
    }
    return;
  }

  // Self exile from graveyard or battlefield (e.g. Moorland Rescuer: "Exile Moorland Rescuer.")
  if (mode === 'exile' && (f === 'self' || f === 'self_card')) {
    const selfInst = stackItem.sourceInstanceId ? state.cards[stackItem.sourceInstanceId] : undefined;
    if (selfInst && (selfInst.zone === 'battlefield' || selfInst.zone === 'graveyard')) {
      moveCardToZone(state, selfInst.instanceId, 'exile', { events });
      const msg = `${stackItem.cardName} exiles itself.`;
      events.push(msg);
      appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
    }
    return;
  }

  // Graveyard exile scopes (`gy_target`, `gy_opp`, `gy_all`, `target_card_from_a_graveyard`)
  if (
    mode === 'exile' &&
    (f === 'gy_target' ||
      f === 'gy_opp' ||
      f === 'gy_all' ||
      (f.includes('graveyard') && !f.includes('number_of_cards_in_its_controllers_graveyard')))
  ) {
    if (f === 'gy_all') {
      for (const p of state.players) {
        for (const id of [...(state.zones.graveyards[p.id] ?? [])]) {
          moveCardToZone(state, id, 'exile', { events });
        }
      }
      return;
    }
    if (f === 'gy_opp') {
      for (const p of state.players) {
        if (p.id === controllerId) continue;
        for (const id of [...(state.zones.graveyards[p.id] ?? [])]) {
          moveCardToZone(state, id, 'exile', { events });
        }
      }
      return;
    }
    // Single target card in graveyard
    const explicit = stackItem.targets.find((t) => t.type === 'card' && state.cards[t.instanceId]?.zone === 'graveyard');
    if (explicit && explicit.type === 'card') {
      moveCardToZone(state, explicit.instanceId, 'exile', { events });
      return;
    }
    for (const p of state.players) {
      const gy = state.zones.graveyards[p.id] ?? [];
      if (gy.length > 0) {
        moveCardToZone(state, gy[gy.length - 1], 'exile', { events });
        return;
      }
    }
    return;
  }

  const dest = mode === 'destroy' ? 'graveyard' : mode === 'exile' ? 'exile' : 'hand';
  const srcOracleLow = (state.cards[stackItem.sourceInstanceId]?.card.oracleText ?? stackItem.card?.oracleText ?? '').toLowerCase();
  const oppOnlyByOracle =
    f.startsWith('target_') &&
    !f.includes('own') &&
    (/\ban\s+opponent\s+controls\b/.test(srcOracleLow) || /\byou\s+don't\s+control\b/.test(srcOracleLow));
  const effFilter = oppOnlyByOracle && !f.includes('opp') ? f.replace(/^target_/, 'target_opp_') : filter;
  const targets = collectAffectedPermanentsForScope(state, controllerId, stackItem, effFilter, true);
  const isUntilLtb =
    mode === 'exile' &&
    (/until\s+[^.\n]*leaves\s+the\s+battlefield/.test(srcOracleLow) ||
      /leaves\s+the\s+battlefield,\s*return\s+the\s+exiled\s+card/.test(srcOracleLow));

  let affectedCount = 0;
  if (mode === 'destroy') {
    const destroyable: CardInstance[] = [];
    for (const c of targets) {
      if (c.zone !== 'battlefield') continue;
      const kws = getEffectiveKeywords(state, c.instanceId);
      if (hasKeyword(kws, 'indestructible')) {
        events.push(`${c.card.name} is indestructible.`);
        continue;
      }
      destroyable.push(c);
    }
    // Delegate all Umbra Armor 2-pass replacement handling cleanly to `destroyPermanentsSimultaneously`
    // so destroyed Auras are NEVER moved twice (e.g. under Dauthi Voidwalker or Kalitas)!
    affectedCount = destroyPermanentsSimultaneously(state, destroyable, events, cb, controllerId);
  } else {
    for (const c of targets) {
      moveCardToZone(state, c.instanceId, dest, { events });
      affectedCount++;
    }
  }
  const verb = mode === 'destroy' ? 'destroys' : mode === 'exile' ? 'exiles' : 'returns to hand';
  const msg =
    affectedCount > 0
      ? `${stackItem.cardName} ${verb} ${affectedCount} permanent(s).`
      : `${stackItem.cardName} finds no eligible target to ${mode}.`;
  events.push(msg);
  appendLog(state, affectedCount > 0 ? 'zone' : 'ability', msg, {
    actorPlayerId: controllerId,
    cardName: stackItem.cardName,
  });
}

function findLegalCounterableStackIndex(
  state: GameState,
  controllerId: string,
  stackItem: StackItem,
  filter: string
): number {
  const f = filter.toLowerCase();
  const isLoyaltyStackItem = (s: StackItem): boolean => {
    if (s.kind !== 'activated_ability') return false;
    if (s.card && isPlaneswalker(s.card)) return true;
    const src = state.cards[s.sourceInstanceId];
    return Boolean(src && isPlaneswalker(src.card));
  };
  const matchesFilter = (s: StackItem): boolean => {
    if (s.id === stackItem.id) return false;
    if (f === 'loyalty_ability') {
      if (!isLoyaltyStackItem(s)) return false;
    } else if (f === 'ability') {
      if (s.kind === 'spell') return false;
    } else {
      if (s.kind !== 'spell') return false;
    }
    if (f.includes('noncreature') && s.card && isCreature(s.card)) return false;
    if (f.includes('creature_spell') && s.card && !isCreature(s.card)) return false;
    if (f.includes('number_of_cards_in_its_controllers_graveyard') && s.card) {
      const gyLen = (state.zones.graveyards[s.controllerId] ?? []).length;
      if (s.card.cmc > gyLen) return false;
    }
    return true;
  };
  const stackRef = stackItem.targets.find((t) => t.type === 'stack');
  if (stackRef && stackRef.type === 'stack') {
    const idx = state.stack.findIndex((s) => s.id === stackRef.stackItemId);
    if (idx >= 0 && matchesFilter(state.stack[idx])) return idx;
    return -1;
  }
  for (let i = state.stack.length - 1; i >= 0; i--) {
    const s = state.stack[i];
    if (s.controllerId !== controllerId && matchesFilter(s)) return i;
  }
  for (let i = state.stack.length - 1; i >= 0; i--) {
    if (matchesFilter(state.stack[i])) return i;
  }
  return -1;
}

function applyDynamicAutoTapPlan(
  state: GameState,
  player: PlayerState,
  taps: NonNullable<ReturnType<typeof computeAutoTapPlan>>['taps'],
  events: string[],
  cb: DynamicRuntimeCallbacks
): void {
  for (const tap of taps) {
    const src = state.cards[tap.instanceId];
    if (!src) continue;
    src.tapped = true;
    if (tap.consumedColors && tap.consumedColors.length > 0) {
      for (const c of tap.consumedColors) {
        if (player.manaPool[c] > 0) player.manaPool[c] -= 1;
      }
    }
    if (tap.bundle) {
      const restrictedDelta: Partial<Record<ManaColor, number>> = {};
      for (const c of tap.bundle) {
        player.manaPool[c] += 1;
        restrictedDelta[c] = (restrictedDelta[c] ?? 0) + 1;
      }
      if (tap.spendRestriction) {
        addPlayerRestrictedMana(state, player.id, tap.spendRestriction, restrictedDelta);
      }
    } else {
      player.manaPool[tap.color] += tap.amount;
      if (tap.spendRestriction) {
        addPlayerRestrictedMana(state, player.id, tap.spendRestriction, { [tap.color]: tap.amount });
      }
    }
    if (tap.bonusBlue && tap.bonusBlue > 0) {
      player.manaPool.U += tap.bonusBlue;
    }
    if (tap.bonusMana && tap.bonusMana.length > 0) {
      for (const bc of tap.bonusMana) player.manaPool[bc] += 1;
    }
    if (tap.painDamage && tap.painDamage > 0) {
      dealDamageToPlayer(state, src.instanceId, player.id, player, tap.painDamage, events, cb);
    }
    emitTrigger(cb, state, 'tap_for_mana', { sourceInstanceId: src.instanceId, actorPlayerId: player.id }, events);
  }
}

function executeCounterStackItem(
  state: GameState,
  controllerId: string,
  stackItem: StackItem,
  filter: string,
  events: string[],
  cb?: DynamicRuntimeCallbacks
): void {
  const f = filter.toLowerCase();
  const idx = findLegalCounterableStackIndex(state, controllerId, stackItem, filter);
  if (idx < 0) return;

  const countered = state.stack[idx];
  if (countered.kind === 'spell' && isSpellUncounterable(state, countered)) {
    events.push(`${countered.cardName} cannot be countered.`);
    return;
  }

  // Enforce MV <= X constraints (e.g. Spellstutter Sprite: "with mana value X or less, where X is the number of Faeries you control")
  const mvTribeMatch =
    f.match(/mana_value_x_or_less.*number_of_([a-z]+)_you_control/) ??
    f.match(/mv_le_([a-z]+)/);
  if (mvTribeMatch && countered.card) {
    const tribe = mvTribeMatch[1];
    const tribeCount = state.zones.battlefield.filter((id) => {
      const c = state.cards[id];
      return Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && hasSubtype(c.card, tribe, state, controllerId));
    }).length;
    if (countered.card.cmc > tribeCount) {
      events.push(`${stackItem.cardName} cannot counter ${countered.cardName} (MV ${countered.card.cmc} > ${tribeCount} ${tribe}(s)).`);
      return;
    }
  } else if (f.includes('mana_value_x_or_less') && countered.card && stackItem.xValue !== undefined) {
    if (countered.card.cmc > stackItem.xValue) {
      events.push(`${stackItem.cardName} cannot counter ${countered.cardName} (MV ${countered.card.cmc} > X=${stackItem.xValue}).`);
      return;
    }
  }

  // Enforce `:unless_pay:...` tax counters (e.g. Spell Stutter, Mana Leak, Quench)
  const unlessIdx = f.indexOf(':unless_pay:');
  if (unlessIdx !== -1) {
    const taxSpec = filter.slice(unlessIdx + ':unless_pay:'.length).trim();
    const baseManaMatch = taxSpec.match(/\{(\d+)\}/);
    let taxGeneric = baseManaMatch ? parseInt(baseManaMatch[1], 10) : 0;
    const extraTribeMatch = taxSpec.match(/additional\s+\{(\d+)\}\s+for\s+each\s+([a-z]+)\s+you\s+control/i);
    if (extraTribeMatch) {
      const per = parseInt(extraTribeMatch[1], 10) || 1;
      const tribe = extraTribeMatch[2];
      const count = state.zones.battlefield.filter((id) => {
        const c = state.cards[id];
        return Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && hasSubtype(c.card, tribe, state, controllerId));
      }).length;
      taxGeneric += per * count;
    }
    if (taxGeneric > 0) {
      const spellOwner = state.players.find((p) => p.id === countered.controllerId && !p.eliminated);
      if (spellOwner) {
        const remaining = payManaFromPoolForContext(state, spellOwner, parseManaCost(`{${taxGeneric}}`), 0, 0, null, null, null);
        if (remaining) {
          spellOwner.manaPool = remaining;
          const payMsg = `${spellOwner.name} pays {${taxGeneric}} to prevent ${stackItem.cardName} from countering ${countered.cardName}.`;
          events.push(payMsg);
          appendLog(state, 'cast', payMsg, { actorPlayerId: spellOwner.id, cardName: countered.cardName });
          return;
        }
      }
    }
  }

  const counteredCard = state.cards[countered.sourceInstanceId];
  state.stack.splice(idx, 1);
  if (countered.kind === 'spell' && !countered.isCopy && counteredCard) {
    moveCardToZone(state, countered.sourceInstanceId, 'graveyard', { events });
  } else if (countered.kind === 'spell' && countered.isCopy && counteredCard?.isToken) {
    delete state.cards[countered.sourceInstanceId];
  }
  const msg = `${stackItem.cardName} counters ${countered.cardName}.`;
  events.push(msg);
  appendLog(state, 'cast', msg, { actorPlayerId: controllerId, cardName: countered.cardName });
  if (countered.kind === 'spell' && cb) {
    emitTrigger(
      cb,
      state,
      'cast_spell',
      {
        actorPlayerId: controllerId,
        counteredSpell: true,
        spellCard: counteredCard,
      },
      events
    );
  }
}

function executeSimpleActionToken(
  state: GameState,
  controllerId: string,
  stackItem: StackItem,
  token: string,
  events: string[],
  cb: DynamicRuntimeCallbacks
): void {
  const t = token.toLowerCase();
  const abilityLower = (stackItem.abilityText ?? '').toLowerCase();
  const wordNumMap: Record<string, number> = {
    a: 1,
    an: 1,
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
  };
  const parseWordOrInt = (s: string | undefined, fallback: number): number => {
    if (!s) return fallback;
    const clean = s.trim().toLowerCase();
    if (/^\d+$/.test(clean)) return parseInt(clean, 10);
    return wordNumMap[clean] ?? fallback;
  };

  if (t === 'draw') {
    const dm = abilityLower.match(/draw\s+(a|one|two|three|four|five|six|\d+)\s+cards?/i);
    cb.drawCards(state, controllerId, parseWordOrInt(dm?.[1], 1), events);
  } else if (t === 'gain_life') {
    const lm = abilityLower.match(/gain\s+(\d+)\s+life/i);
    applyLifeDelta(state, controllerId, lm ? parseInt(lm[1], 10) : 2, events, cb);
  } else if (t === 'lose_life') {
    const lm = abilityLower.match(/loses?\s+(\d+)\s+life/i);
    applyLifeDelta(state, controllerId, -(lm ? parseInt(lm[1], 10) : 1), events, cb);
  } else if (t === 'deal_damage') {
    const dm = abilityLower.match(/deals?\s+(\d+)\s+damage/i);
    executeScopedDamage(state, controllerId, stackItem, 'target_any', dm ? parseInt(dm[1], 10) : 2, events, cb);
  } else if (t === 'destroy') {
    executeRemoval(state, controllerId, stackItem, 'destroy', 'target_creature', events, cb);
  } else if (t === 'exile') {
    executeRemoval(state, controllerId, stackItem, 'exile', 'target_creature', events, cb);
  } else if (t === 'bounce') {
    executeRemoval(state, controllerId, stackItem, 'bounce', 'target_nonland', events, cb);
  } else if (t === 'add_mana') {
    const controller = state.players.find((p) => p.id === controllerId);
    if (controller) {
      // Strictly parse mana symbols from the `add ...` effect clause, NEVER from activation costs before `:`!
      const addClause = (stackItem.abilityText ?? '').match(/\badd\b([^.\n]*)/i)?.[1] ?? '';
      const symMatches = addClause.match(/\{([WUBRGC])\}/gi);
      if (symMatches && symMatches.length > 0) {
        for (const sym of symMatches) {
          const code = sym.slice(1, -1).toUpperCase() as ManaColor;
          if ((ALL_MANA as readonly string[]).includes(code)) controller.manaPool[code] += 1;
        }
      } else {
        const pref: ManaColor =
          (controller.commanders[0] && state.cards[controller.commanders[0]]?.card.colorIdentity[0]) || 'C';
        controller.manaPool[pref] += 1;
      }
    }
  } else if (t === 'scry') {
    const sm = abilityLower.match(/scry\s+(\d+)/i);
    executeDynamicInternal(state, `v4:scry:${sm ? sm[1] : '1'}`, stackItem, events, cb, 1);
  } else if (t === 'surveil') {
    const sm = abilityLower.match(/surveil\s+(\d+)/i);
    executeDynamicInternal(state, `v4:surveil:${sm ? sm[1] : '1'}`, stackItem, events, cb, 1);
  } else if (t === 'mill') {
    const mm = abilityLower.match(/mills?\s+(a|one|two|three|four|five|six|\d+)/i);
    executeDynamicInternal(state, `v4:mill:self:${parseWordOrInt(mm?.[1], 1)}`, stackItem, events, cb, 1);
  } else if (t === 'discard') {
    const dm = abilityLower.match(/discards?\s+(a|one|two|three|\d+)\s+cards?/i);
    executeDynamicInternal(state, `v4:discard:self:${parseWordOrInt(dm?.[1], 1)}`, stackItem, events, cb, 1);
  } else if (t === 'tap_or_untap' || t === 'untap' || t === 'tap') {
    const mode = t === 'untap' || /\buntap\b/i.test(abilityLower) ? 'untap' : 'tap';
    const tgt = findTargetPermanentForFilter(
      state,
      stackItem.targets,
      controllerId,
      stackItem.sourceInstanceId,
      mode === 'untap' ? 'own_permanent' : 'opp_creature',
      mode === 'tap'
    );
    if (tgt) tgt.tapped = mode === 'tap';
  } else if (t === 'sacrifice') {
    executeScopedSacrifice(state, controllerId, stackItem, 'self', 'creature', 1, events, cb);
  } else if (t === 'create_token') {
    // Inspect abilityText for exact token specification (count, colors, Artifact Creature, subtypes, keywords) instead of blindly defaulting!
    const cntMatch = abilityLower.match(/create\s+(a|an|one|two|three|four|five|six|\d+)\s+/i);
    const tokenCount = parseWordOrInt(cntMatch?.[1], 1);
    const stdKey = Object.keys(STANDARD_ARTIFACT_TOKENS).find((k) =>
      new RegExp(`\\b${k}\\s+tokens?\\b`, 'i').test(abilityLower)
    );
    if (stdKey) {
      const std = STANDARD_ARTIFACT_TOKENS[stdKey];
      const tapped = /\btapped\b/i.test(abilityLower);
      spawnDynamicTokens(
        state,
        controllerId,
        {
          count: tokenCount,
          name: std.name,
          power: std.power,
          toughness: std.toughness,
          colors: std.colors,
          typeLine: std.typeLine,
          tapped,
        },
        events,
        cb
      );
    } else {
      const spec = (stackItem.abilityText ?? '').match(
        /create\s+(a|an|one|two|three|four|five|six|\d+)\s+(\d+)\/(\d+)\s+([a-z\s]+?)\s+([A-Z][a-z]+)(?:\s+(artifact\s+)?creature)?\s+tokens?/i
      );
      if (spec) {
        const cnt = parseWordOrInt(spec[1], tokenCount);
        const p = parseInt(spec[2], 10);
        const tg = parseInt(spec[3], 10);
        const cols = parseColorsCode(spec[4]);
        const sub = spec[5].charAt(0).toUpperCase() + spec[5].slice(1).toLowerCase();
        const isArtifactCreature =
          Boolean(spec[6]) || /\bartifact\s+creature\s+tokens?\b/i.test(stackItem.abilityText ?? '');
        const kws = extractKnownKeywords(abilityLower);
        spawnDynamicTokens(
          state,
          controllerId,
          {
            count: cnt,
            name: sub,
            power: p,
            toughness: tg,
            colors: cols,
            typeLine: isArtifactCreature ? `Token Artifact Creature — ${sub}` : `Token Creature — ${sub}`,
            keywords: kws,
          },
          events,
          cb
        );
      } else {
        spawnDynamicTokens(
          state,
          controllerId,
          { count: tokenCount, name: 'Soldier', power: 1, toughness: 1, colors: ['W'], typeLine: 'Token Creature — Soldier' },
          events,
          cb
        );
      }
    }
  } else if (t === 'add_counters') {
    const tgt = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'own_creature', false);
    if (tgt) applyCountersToPermanent(state, tgt, '+1/+1', 1, controllerId, cb, events);
  } else if (t === 'pump_until_eot') {
    const ptMatch = abilityLower.match(/([+-]\d+)\/([+-]\d+)/);
    const dP = ptMatch ? parseInt(ptMatch[1], 10) : 2;
    const dT = ptMatch ? parseInt(ptMatch[2], 10) : 2;
    const isDebuff = dP < 0 || dT < 0;
    const tgt = findTargetPermanentForFilter(
      state,
      stackItem.targets,
      controllerId,
      stackItem.sourceInstanceId,
      isDebuff ? 'opp_creature' : 'own_creature',
      isDebuff
    );
    if (tgt) {
      tgt.tempPowerMod += dP;
      tgt.tempToughnessMod += dT;
    }
  } else if (t === 'ramp_basic_land') {
    executeTutor(state, controllerId, stackItem, 'basic_land', 'battlefield', true, 1, undefined, events, cb);
  } else if (t === 'scripted_handler') {
    // Graceful recovery when a legacy `optional_do:...->scripted_handler` slug arrives (e.g. Riku of Two Reflections)
    if (/\bcopy\s+(?:that|target)\s+spell\b/i.test(abilityLower)) {
      executeSpellCopy(state, controllerId, stackItem, 'top_spell', 1, events);
    } else if (/\bcreate\s+a\s+token\s+that's\s+a\s+copy\b/i.test(abilityLower)) {
      executeTokenCopy(state, controllerId, stackItem, 'own_creature', [], events, cb);
    } else if (/\bdraw\b/i.test(abilityLower)) {
      cb.drawCards(state, controllerId, 1, events);
    }
  }
}

function parseSmallWordOrInt(raw: string, fallback = 1): number {
  const s = raw.trim().toLowerCase();
  const map: Record<string, number> = {
    a: 1,
    an: 1,
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
  };
  if (map[s] !== undefined) return map[s];
  const n = parseInt(s, 10);
  return Number.isNaN(n) ? fallback : n;
}

/**
 * Pay `cost` from `controller.manaPool`, automatically tapping available mana sources if needed (CR 608.2g).
 * Atomic pre-validation ensures zero partial mutations on failure, and fires `tap_for_mana` + `lose_life` triggers cleanly!
 */
function tryPayManaWithAutoTap(
  state: GameState,
  controller: PlayerState,
  cost: ReturnType<typeof parseManaCost>,
  additionalGeneric: number,
  xValue: number,
  events: string[],
  cb?: DynamicRuntimeCallbacks
): boolean {
  const direct = payManaFromPoolForContext(state, controller, cost, additionalGeneric, xValue, null, null, null);
  if (direct) {
    controller.manaPool = direct;
    return true;
  }
  const plan = computeAutoTapPlan(state, controller.id, cost, additionalGeneric, xValue);
  if (!plan || !plan.resultingPool) return false;

  // Atomic pre-validation BEFORE mutating any card or pool!
  const simPool = getSpendableManaPoolForContext(state, controller, null, null, null);
  const verifiedTaps: typeof plan.taps = [];
  for (const tap of plan.taps) {
    const src = state.cards[tap.instanceId];
    if (!src || src.zone !== 'battlefield' || src.tapped || isPhasedOut(src)) return false;
    verifiedTaps.push(tap);
    if (tap.consumedColors && tap.consumedColors.length > 0) {
      for (const cc of tap.consumedColors) {
        if (simPool[cc] <= 0) return false;
        simPool[cc] -= 1;
      }
    }
    if (tap.bundle && tap.bundle.length > 0) {
      for (const bc of tap.bundle) simPool[bc] += 1;
    } else {
      simPool[tap.color] += tap.amount;
    }
    if (tap.bonusBlue && tap.bonusBlue > 0) simPool.U += tap.bonusBlue;
    if (tap.bonusMana && tap.bonusMana.length > 0) {
      for (const bc of tap.bonusMana) simPool[bc] += 1;
    }
  }
  const verifiedRemaining = payManaCost(simPool, cost, additionalGeneric, xValue);
  if (!verifiedRemaining) return false;

  // Commit taps, pain damage, mana payment, and `tap_for_mana` triggers (Vorinclex, Mirari's Wake, Zendikar Resurgent!)
  for (const tap of verifiedTaps) {
    const src = state.cards[tap.instanceId]!;
    src.tapped = true;
    if (tap.consumedColors && tap.consumedColors.length > 0) {
      for (const cc of tap.consumedColors) {
        if (controller.manaPool[cc] > 0) controller.manaPool[cc] -= 1;
      }
    }
    if (tap.bundle && tap.bundle.length > 0) {
      const restrictedDelta: Partial<Record<ManaColor, number>> = {};
      for (const bc of tap.bundle) {
        controller.manaPool[bc] += 1;
        restrictedDelta[bc] = (restrictedDelta[bc] ?? 0) + 1;
      }
      if (tap.spendRestriction) {
        addPlayerRestrictedMana(state, controller.id, tap.spendRestriction, restrictedDelta);
      }
    } else {
      controller.manaPool[tap.color] += tap.amount;
      if (tap.spendRestriction) {
        addPlayerRestrictedMana(state, controller.id, tap.spendRestriction, { [tap.color]: tap.amount });
      }
    }
    if (tap.bonusBlue && tap.bonusBlue > 0) controller.manaPool.U += tap.bonusBlue;
    if (tap.bonusMana && tap.bonusMana.length > 0) {
      for (const bc of tap.bonusMana) controller.manaPool[bc] += 1;
    }
    if (tap.painDamage && tap.painDamage > 0) {
      const dmgRep = applyDamageReplacements(
        state,
        src.instanceId,
        { kind: 'player', id: controller.id },
        tap.painDamage,
        false
      );
      if (!dmgRep.prevented && dmgRep.finalAmount > 0) {
        const lifeRep = applyLifeChangeReplacements(state, controller.id, -dmgRep.finalAmount);
        if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
          controller.life += lifeRep.finalDelta;
          recordTurnLifeChange(state, controller.id, lifeRep.finalDelta);
          if (lifeRep.finalDelta < 0 && cb) {
            emitTrigger(cb, state, 'lose_life', { actorPlayerId: controller.id, xValue: Math.abs(lifeRep.finalDelta) }, events);
          }
        }
        events.push(`${src.card.name} deals ${dmgRep.finalAmount} damage to ${controller.name}.`);
      }
    }
    if (cb) {
      emitTrigger(
        cb,
        state,
        'tap_for_mana',
        { sourceInstanceId: src.instanceId, actorPlayerId: controller.id, producedColor: tap.bundle?.[0] ?? tap.color },
        events
      );
    }
  }
  const rem = payManaFromPoolForContext(state, controller, cost, additionalGeneric, xValue, null, null, null);
  if (!rem) return false;
  controller.manaPool = rem;
  return true;
}

type ParsedOptionalSubCost =
  | { kind: 'life'; amount: number }
  | { kind: 'mana'; costStr: string }
  | { kind: 'draw'; count: number }
  | { kind: 'transform_self' }
  | { kind: 'exile_self' }
  | { kind: 'tap_permanents'; count: number; filter: 'creature' | 'artifact' | 'token' | 'permanent' }
  | { kind: 'discard'; count: number; all?: boolean }
  | {
      kind: 'bounce_permanent';
      count: number;
      filter: 'creature' | 'artifact' | 'enchantment' | 'land' | 'permanent';
      otherOnly?: boolean;
    }
  | {
      kind: 'sacrifice';
      count: number;
      filter: 'self' | 'food' | 'treasure' | 'creature' | 'artifact' | 'enchantment' | 'land' | 'permanent';
      otherOnly?: boolean;
    };

function parseOptionalSubCost(rawPart: string, abilityText: string): ParsedOptionalSubCost | null {
  const part = rawPart.trim();
  const c = part.toLowerCase();
  if (!c) return null;

  // Anchored life payment (`pay_2_life`, `2_life`)
  const lifeMatch = c.match(/^(?:pay_)?(\d+)_life$/);
  if (lifeMatch) {
    const amount = parseInt(lifeMatch[1], 10);
    return amount > 0 ? { kind: 'life', amount } : null;
  }

  // Anchored braced mana (`pay_{4}`, `pay_{1}{u}`, `{2}{b}`) or bare slug mana (`pay_2`, `pay_b`, `pay_u_r`, `pay_1_u`, `pay_w_b_w_b`)
  const manaBraceMatch = part.match(/^(?:(?:mana|pay)_)?((?:\{[0-9WUBRGC/P]+\})+)$/i);
  if (manaBraceMatch) {
    return { kind: 'mana', costStr: manaBraceMatch[1] };
  }
  const manaBareMatch = c.match(/^(?:mana|pay)_((?:[0-9]+|[wubrgc])(?:_(?:[0-9]+|[wubrgc]))*)$/);
  if (manaBareMatch) {
    // Check explicit braced optional payment in `abilityText` first when slugified compact mana could have lost `/`
    // on hybrid costs (e.g. `{W/B}{W/B}` slugified as `pay_w_b_w_b` — never double-charge 4 mana!).
    const abilityPayBrace = abilityText.match(/\bpay\s+((?:\{[0-9WUBRGCX/P]+\})+)/i);
    const compactNorm = manaBareMatch[1].replace(/_/g, '').toLowerCase();
    const abilityNorm = abilityPayBrace
      ? abilityPayBrace[1].replace(/[{}/]/g, '').toLowerCase()
      : '';
    const costStr =
      abilityPayBrace && abilityNorm === compactNorm
        ? abilityPayBrace[1]
        : manaBareMatch[1]
            .split('_')
            .map((tok) => `{${tok.toUpperCase()}}`)
            .join('');
    return { kind: 'mana', costStr };
  }

  // Convert / transform optional cost (e.g. Megatron: "you may convert Megatron. If you do, ...")
  if (/^(?:convert|transform)\b/.test(c)) {
    return { kind: 'transform_self' };
  }

  // Optional exile self cost (e.g. Sandbender Scavengers: "you may exile it. When you do, ...")
  if (/^exile_(?:it|this_(?:card|creature|artifact|enchantment|land|permanent))$/.test(c)) {
    return { kind: 'exile_self' };
  }

  // Optional draw cost (`draw_a_card`, `draw_1`, `draw_one_card`)
  const drawMatch = c.match(/^draw_(a|an|one|two|three|\d+)(?:_cards?)?$/);
  if (drawMatch) {
    return { kind: 'draw', count: parseSmallWordOrInt(drawMatch[1], 1) };
  }

  // Optional tap untapped permanents cost (`tap_three_untapped_creatures_you_control`, `tap_two_untapped_artifacts`)
  const tapPermMatch = c.match(/^tap_(a|an|one|two|three|four|five|\d+)_untapped_(.+)$/);
  if (tapPermMatch) {
    const fRaw = tapPermMatch[2];
    const filter: 'creature' | 'artifact' | 'token' | 'permanent' = fRaw.includes('creature')
      ? 'creature'
      : fRaw.includes('artifact')
        ? 'artifact'
        : fRaw.includes('token')
          ? 'token'
          : 'permanent';
    return { kind: 'tap_permanents', count: parseSmallWordOrInt(tapPermMatch[1], 1), filter };
  }

  // Optional discard cost (`discard_your_hand`, `discard_a_card`, `discard_two_cards`, `discard_1`)
  if (/^discard_(?:your_hand|all(?:_cards)?)$/.test(c)) {
    return { kind: 'discard', count: 1, all: true };
  }
  const discardMatch = c.match(/^discard_(?:(a|an|one|two|three|\d+)_)?cards?(?:_from_your_hand)?$|^discard_(\d+)$/);
  if (discardMatch) {
    return { kind: 'discard', count: parseSmallWordOrInt(discardMatch[1] ?? discardMatch[2] ?? '1', 1) };
  }

  // Optional sacrifice cost (`sacrifice_a_creature`, `sacrifice_another_creature`, `sacrifice_a_food`, `sacrifice_it`)
  if (/^sacrifice_(?:it|this_(?:creature|artifact|enchantment|land|permanent))$/.test(c)) {
    return { kind: 'sacrifice', count: 1, filter: 'self', otherOnly: false };
  }
  const sacMatch = c.match(
    /^sacrifice_(?:(a|an|one|two|three|\d+)_)?(other_|another_)?(?:nontoken_)?(food|treasure|creature|artifact|enchantment|land|permanent)s?(?:_you_control)?$/
  );
  if (sacMatch) {
    return {
      kind: 'sacrifice',
      count: parseSmallWordOrInt(sacMatch[1] ?? '1', 1),
      filter: sacMatch[3] as 'food' | 'treasure' | 'creature' | 'artifact' | 'enchantment' | 'land' | 'permanent',
      otherOnly: Boolean(sacMatch[2]),
    };
  }

  // Optional bounce cost (e.g. Temur Sabertooth: "return another creature you control to its owner's hand")
  const bounceMatch = c.match(
    /^return_(another_|other_|a_|an_)?(creature|artifact|enchantment|land|permanent)(?:_you_control)?_to_its_owners_hand$/
  );
  if (bounceMatch) {
    return {
      kind: 'bounce_permanent',
      count: 1,
      filter: bounceMatch[2] as 'creature' | 'artifact' | 'enchantment' | 'land' | 'permanent',
      otherOnly: bounceMatch[1] === 'another_' || bounceMatch[1] === 'other_',
    };
  }

  // Fail closed on ANY unrecognized sub-cost!
  return null;
}

function tryPayOptionalCost(
  state: GameState,
  controller: PlayerState,
  costSlug: string,
  stackItem: StackItem,
  events: string[],
  cb: DynamicRuntimeCallbacks
): boolean {
  const rawParts = costSlug
    .trim()
    .split(/_and_/i)
    .map((p) => p.trim())
    .filter(Boolean);
  if (rawParts.length === 0) return false;

  const abilityText = stackItem.abilityText ?? '';
  // Parse EVERY sub-cost strictly; fail closed immediately if ANY sub-cost is unrecognized!
  const parsed: ParsedOptionalSubCost[] = [];
  for (const part of rawParts) {
    const sub = parseOptionalSubCost(part, abilityText);
    if (!sub) return false;
    parsed.push(sub);
  }

  // PHASE 1: Transactional validation — verify ALL sub-costs can be paid BEFORE mutating any state!
  let totalLife = 0;
  let combinedManaStr = '';
  let totalDraw = 0;
  let totalDiscard = 0;
  let discardAll = false;
  let wantTransformSelf = false;
  let wantExileSelf = false;
  const tapRequirements: Array<{ count: number; filter: 'creature' | 'artifact' | 'token' | 'permanent' }> = [];
  const sacRequirements: Array<{
    count: number;
    filter: Extract<ParsedOptionalSubCost, { kind: 'sacrifice' }>['filter'];
    otherOnly?: boolean;
  }> = [];
  const bounceRequirements: Array<{
    count: number;
    filter: Extract<ParsedOptionalSubCost, { kind: 'bounce_permanent' }>['filter'];
    otherOnly?: boolean;
  }> = [];

  for (const sub of parsed) {
    if (sub.kind === 'life') totalLife += sub.amount;
    else if (sub.kind === 'mana') combinedManaStr += sub.costStr;
    else if (sub.kind === 'draw') totalDraw += sub.count;
    else if (sub.kind === 'transform_self') wantTransformSelf = true;
    else if (sub.kind === 'exile_self') wantExileSelf = true;
    else if (sub.kind === 'discard') {
      if (sub.all) discardAll = true;
      totalDiscard += sub.count;
    } else if (sub.kind === 'tap_permanents') {
      tapRequirements.push({ count: sub.count, filter: sub.filter });
    } else if (sub.kind === 'sacrifice') {
      sacRequirements.push({ count: sub.count, filter: sub.filter, otherOnly: sub.otherOnly });
    } else if (sub.kind === 'bounce_permanent') {
      bounceRequirements.push({ count: sub.count, filter: sub.filter, otherOnly: sub.otherOnly });
    }
  }

  if (wantTransformSelf) {
    const self = state.cards[stackItem.sourceInstanceId];
    if (!self || self.zone !== 'battlefield' || (self.card.cardFaces?.length ?? 0) < 2) {
      return false;
    }
  }
  if (wantExileSelf) {
    const self = state.cards[stackItem.sourceInstanceId];
    if (!self || (self.zone !== 'battlefield' && self.zone !== 'graveyard')) {
      return false;
    }
  }

  const parsedMana = combinedManaStr ? parseManaCost(combinedManaStr) : null;
  let manaPlan: ReturnType<typeof computeAutoTapPlan> = null;
  if (parsedMana) {
    if (parsedMana.xCount > 0) return false;
    const canPayDirect =
      payManaCost(getSpendableManaPoolForContext(state, controller, null, null, null), parsedMana, 0, 0) !== null;
    if (!canPayDirect) {
      manaPlan = computeAutoTapPlan(state, controller.id, parsedMana, 0, 0);
      if (manaPlan === null) return false;
    }
  }
  const plannedManaTapIds = new Set((manaPlan?.taps ?? []).map((t) => t.instanceId));
  const plannedPainDamage = (manaPlan?.taps ?? []).reduce((sum, t) => sum + (t.painDamage ?? 0), 0);

  // CR 119.4: Account for pain-land / Ancient Tomb damage incurred while paying mana BEFORE committing life payment!
  if (totalLife > 0) {
    if (controller.life - plannedPainDamage <= totalLife) return false;
    if (applyLifeChangeReplacements(state, controller.id, -totalLife).blocked) return false;
  }

  if (totalDraw > 0 && (state.zones.libraries[controller.id]?.length ?? 0) < totalDraw) {
    return false;
  }
  if (totalDiscard > 0 && (state.zones.hands[controller.id]?.length ?? 0) + totalDraw < totalDiscard) {
    return false;
  }

  // Reserve sacrifice targets (excluding planned mana taps so a mana dork isn't both tapped and sacrificed unexpectedly!)
  const reservedSacIds: string[] = [];
  const reservedSacSet = new Set<string>();
  for (const req of sacRequirements) {
    if (req.filter === 'self') {
      const self = state.cards[stackItem.sourceInstanceId];
      if (
        !self ||
        self.zone !== 'battlefield' ||
        isPhasedOut(self) ||
        self.controllerId !== controller.id ||
        reservedSacSet.has(self.instanceId) ||
        plannedManaTapIds.has(self.instanceId)
      ) {
        return false;
      }
      reservedSacSet.add(self.instanceId);
      reservedSacIds.push(self.instanceId);
      continue;
    }
    const candidates = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((card): card is CardInstance => {
        if (!card || isPhasedOut(card) || card.controllerId !== controller.id) return false;
        if (reservedSacSet.has(card.instanceId) || plannedManaTapIds.has(card.instanceId)) return false;
        if (req.otherOnly && card.instanceId === stackItem.sourceInstanceId) return false;
        if (req.filter === 'food') return hasSubtype(card.card, 'food', state, controller.id);
        if (req.filter === 'treasure') return hasSubtype(card.card, 'treasure', state, controller.id);
        if (req.filter === 'creature') return isActiveCreature(card, state.turnNumber);
        if (req.filter === 'artifact') return isArtifact(card.card);
        if (req.filter === 'enchantment') return isEnchantment(card.card);
        if (req.filter === 'land') return isLand(card.card);
        return true;
      })
      .sort((a, b) => {
        const rank = (x: CardInstance) =>
          x.instanceId === stackItem.sourceInstanceId ? 4 : x.isCommander ? 3 : x.isToken ? 0 : 1;
        return rank(a) - rank(b);
      });
    if (candidates.length < req.count) return false;
    for (let i = 0; i < req.count; i++) {
      reservedSacSet.add(candidates[i].instanceId);
      reservedSacIds.push(candidates[i].instanceId);
    }
  }

  // Reserve tap targets EXCLUDING `reservedSacSet` AND `plannedManaTapIds` so a single mana dork
  // (e.g. Llanowar Elves) can NEVER pay BOTH `{1}` AND "tap an untapped creature"!
  const tapPermanentIds: string[] = [];
  const reservedTapSet = new Set<string>();
  for (const req of tapRequirements) {
    const eligible = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((card): card is CardInstance => {
        if (!card || isPhasedOut(card) || card.controllerId !== controller.id || card.tapped) return false;
        if (reservedSacSet.has(card.instanceId) || reservedTapSet.has(card.instanceId) || plannedManaTapIds.has(card.instanceId)) {
          return false;
        }
        if (req.filter === 'creature') return isActiveCreature(card, state.turnNumber);
        if (req.filter === 'artifact') return isArtifact(card.card);
        if (req.filter === 'token') return card.isToken;
        return true;
      })
      .sort((a, b) => {
        // Prefer tapping non-mana-producing permanents first
        const aMana = a.card.producedMana && a.card.producedMana.length > 0 ? 1 : 0;
        const bMana = b.card.producedMana && b.card.producedMana.length > 0 ? 1 : 0;
        return aMana - bMana;
      });
    if (eligible.length < req.count) return false;
    for (let i = 0; i < req.count; i++) {
      reservedTapSet.add(eligible[i].instanceId);
      tapPermanentIds.push(eligible[i].instanceId);
    }
  }

  // Reserve bounce targets excluding sacrificed/tapped/mana-planned permanents
  const reservedBounceIds: string[] = [];
  const reservedBounceSet = new Set<string>();
  for (const req of bounceRequirements) {
    const candidates = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((card): card is CardInstance => {
        if (!card || isPhasedOut(card) || card.controllerId !== controller.id) return false;
        if (
          reservedSacSet.has(card.instanceId) ||
          reservedTapSet.has(card.instanceId) ||
          reservedBounceSet.has(card.instanceId) ||
          plannedManaTapIds.has(card.instanceId)
        ) {
          return false;
        }
        if (req.otherOnly && card.instanceId === stackItem.sourceInstanceId) return false;
        if (req.filter === 'creature') return isActiveCreature(card, state.turnNumber);
        if (req.filter === 'artifact') return isArtifact(card.card);
        if (req.filter === 'enchantment') return isEnchantment(card.card);
        if (req.filter === 'land') return isLand(card.card);
        return true;
      })
      .sort((a, b) => {
        // Prefer bouncing nontoken creatures over tokens (since tokens vanish when bounced), and non-self first
        const rank = (x: CardInstance) =>
          x.instanceId === stackItem.sourceInstanceId ? 4 : x.isToken ? 2 : x.isCommander ? 1 : 0;
        return rank(a) - rank(b);
      });
    if (candidates.length < req.count) return false;
    for (let i = 0; i < req.count; i++) {
      reservedBounceSet.add(candidates[i].instanceId);
      reservedBounceIds.push(candidates[i].instanceId);
    }
  }

  // PHASE 2: Execute validated payments atomically!
  if (parsedMana) {
    if (!tryPayManaWithAutoTap(state, controller, parsedMana, 0, 0, events, cb)) {
      return false;
    }
  }
  if (totalLife > 0) {
    const lifeRep = applyLifeChangeReplacements(state, controller.id, -totalLife);
    if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
      controller.life += lifeRep.finalDelta;
      recordTurnLifeChange(state, controller.id, lifeRep.finalDelta);
      if (lifeRep.finalDelta < 0) {
        emitTrigger(cb, state, 'lose_life', { actorPlayerId: controller.id, xValue: Math.abs(lifeRep.finalDelta) }, events);
      }
    }
  }
  if (totalDraw > 0) {
    cb.drawCards(state, controller.id, totalDraw, events);
  }
  for (const tid of tapPermanentIds) {
    const c = state.cards[tid];
    if (c && !c.tapped) c.tapped = true;
  }
  if (discardAll) {
    const hand = [...(state.zones.hands[controller.id] ?? [])];
    for (const discId of hand) {
      moveCardToZone(state, discId, 'graveyard', { events });
      emitTrigger(cb, state, 'discard', { sourceInstanceId: discId, actorPlayerId: controller.id }, events);
    }
  } else {
    for (let i = 0; i < totalDiscard; i++) {
      const hand = state.zones.hands[controller.id] ?? [];
      const discId = hand[hand.length - 1];
      if (discId) {
        moveCardToZone(state, discId, 'graveyard', { events });
        emitTrigger(cb, state, 'discard', { sourceInstanceId: discId, actorPlayerId: controller.id }, events);
      }
    }
  }
  for (const sid of reservedSacIds) {
    const sacPerm = state.cards[sid];
    if (sacPerm && sacPerm.zone === 'battlefield') {
      moveCardToZone(state, sid, 'graveyard', {
        events,
        onDied: (deadId, deadCtrl, prevFace) =>
          cb.fireTrigger(
            state,
            'dies',
            { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
            events
          ),
      });
      emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: sid, actorPlayerId: controller.id }, events);
    }
  }
  for (const bid of reservedBounceIds) {
    const bouncePerm = state.cards[bid];
    if (bouncePerm && bouncePerm.zone === 'battlefield') {
      moveCardToZone(state, bid, 'hand', { events });
    }
  }
  if (wantTransformSelf) {
    executeTransformSelf(state, controller.id, stackItem, events, cb);
  }
  if (wantExileSelf) {
    const self = state.cards[stackItem.sourceInstanceId];
    if (self && (self.zone === 'battlefield' || self.zone === 'graveyard')) {
      const savedLki = self.lastKnownInfo;
      moveCardToZone(state, self.instanceId, 'exile', { events });
      // Preserve prior dies-LKI if source was exiled from graveyard as part of its own dies trigger (e.g. Sandbender Scavengers)
      if (savedLki && state.cards[self.instanceId] && !state.cards[self.instanceId].lastKnownInfo) {
        state.cards[self.instanceId].lastKnownInfo = savedLki;
      }
    }
  }
  return true;
}
