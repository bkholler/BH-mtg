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
  getEffectiveKeywords,
  getEffectivePowerToughness,
  hasActiveLayerEffects,
  hasKeyword,
  isActiveCreature,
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
  parseStatNumber,
} from './cardUtils';
import { compileCard } from './compiler';
import { evaluateContinuousEffects, type ComputedCardCharacteristics } from './layers';
import { computeAutoTapPlan, createEmptyManaPool, parseManaCost, payManaCost } from './mana';
import { damagePlaneswalker } from './planeswalkers';
import {
  applyCounterReplacements,
  applyDamageReplacements,
  applyLifeChangeReplacements,
  applyTokenReplacements,
  isPhasedOut,
} from './replacements';
import { nextInt, shuffleArray } from './rng';
import {
  executeExtendedScriptedHandler,
  IMPLEMENTED_STATIC_ENGINE_IDS,
  type ExtendedRuntimeCallbacks,
} from './runtimeHandlers';
import {
  appendLog,
  canTargetPermanent,
  getInternalTagValue,
  moveCardToZone,
  recordTurnLifeChange,
  recordTurnSpellCast,
  removeInternalTag,
  removePermanentFromCombat,
  setInternalTag,
  shufflePlayerLibrary,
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
    counterType?: string;
    sacrificedCard?: CardData;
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
        counterType?: string;
        sacrificedCard?: CardData;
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
  | 'noncreature_spell'
  | 'instant_spell'
  | 'sorcery_spell'
  | 'graveyard_card'
  | 'own_graveyard_creature'
  | 'any_graveyard_creature'
  | 'any'
  | 'own_creature';

export interface DynamicStaticPTOptions {
  /** Skip star/star CDAs already computed by `layers.ts` (`evaluateCdaStarValue`) to avoid double-counting. */
  skipLayerHandledCdas?: boolean;
  /** Skip opponent-wide static debuffs already applied by `layers.ts` when layer pipeline ran. */
  skipLayerHandledGlobalDebuffs?: boolean;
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
  'maralen_free_cast',
  'partner',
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
]);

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
  'bounce',
  'counter',
  'untap',
  'tap',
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
  'caretakers_talent_l2',
  'caretakers_talent_l3',
  'class_level_up',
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
  'living_death',
  'victimize',
  'proliferate_all',
  'flicker_target_creature',
  'copy_target_spell',
  'deflecting_swat',
  'mother_of_runes',
  'field_of_the_dead_trigger',
  'krenko_goblins',
  'kenrith_all_haste_trample',
  'kenrith_reanimate_owner',
  'bounce_own_land_etb',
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
      return IMPLEMENTED_V4_STATIC_ABILITIES.has(parts[3] ?? '');
    }
    return VALID_V4_STATIC_KINDS.has(kind);
  }
  if (trimmed.startsWith('v4:noop:')) {
    return trimmed.slice('v4:noop:'.length).trim().length > 0;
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
  if (cleaned.endsWith('ves') && cleaned.length > 4) return cleaned.slice(0, -3) + 'f';
  if (cleaned.endsWith('s') && cleaned.length > 3 && !cleaned.endsWith('ss')) {
    return cleaned.slice(0, -1);
  }
  return cleaned;
}

function hasSubtype(card: CardData, rawSubtype: string, state?: GameState, controllerId?: string): boolean {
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
  // CR 702.73a: Changeling grants every creature type to ALL card types (including Kindred artifacts/enchantments!)
  if (
    card.keywords.some((k) => k.toLowerCase() === 'changeling') ||
    (oracle.includes('changeling') && /\bchangeling\b/.test(oracle))
  ) {
    return true;
  }
  // Ragost, Deft Gastronaut: "Artifacts you control are Foods in addition to their other types."
  if (target === 'food' && state && controllerId && isArtifact(card)) {
    const hasRagost = state.zones.battlefield.some((id) => {
      const c = state.cards[id];
      return Boolean(
        c &&
          !c.isToken &&
          !isPhasedOutFast(c) &&
          c.controllerId === controllerId &&
          c.card.name.toLowerCase() === 'ragost, deft gastronaut'
      );
    });
    if (hasRagost) return true;
  }
  // Maskwood Nexus: "Creatures you control are every creature type."
  if (state && controllerId && tl.includes('creature')) {
    const hasMaskwood = state.zones.battlefield.some((id) => {
      const c = state.cards[id];
      return Boolean(
        c &&
          !c.isToken &&
          !isPhasedOutFast(c) &&
          c.controllerId === controllerId &&
          c.card.name.toLowerCase() === 'maskwood nexus'
      );
    });
    if (hasMaskwood) return true;
  }
  return false;
}

/**
 * Recursion-free Layer-4-aware creature check for battlefield permanents:
 * honors animated lands (`__animated_land_eot`), crewed Vehicles, face-down 2/2s, DFC active faces,
 * Enduring Vitality enchantment-only, noncreature Clones (`__sakashima_copy_type`), AND Song of the Dryads!
 */
function isInstanceEffectiveCreature(state: GameState, inst: CardInstance): boolean {
  if (inst.zone === 'battlefield' && !inst.faceDown) {
    for (const bfId of state.zones.battlefield) {
      const aura = state.cards[bfId];
      if (!aura || aura.attachedTo !== inst.instanceId || isPhasedOutFast(aura) || aura.faceDown) continue;
      if (aura.card.name.trim().toLowerCase() === 'song of the dryads') {
        return false;
      }
    }
  }
  return isActiveCreature(inst, state.turnNumber);
}

/**
 * Recursion-free Layer-4-aware subtype check for battlefield permanents:
 * respects Lignify (Treefolk only), Kenrith's Transformation (Elk only), Song of the Dryads (Forest only),
 * Beorn the Fierce (`__added_subtype_bear:<turn>:<seq>` timestamped vs Lignify/Kenrith!), active Clones
 * (`__sakashima_copy_type`), active DFC faces, Changeling (unless abilities stripped), Maskwood Nexus, and Ragost.
 */
function hasInstanceSubtype(state: GameState, inst: CardInstance, rawSubtype: string): boolean {
  const target = normalizeTribe(rawSubtype);
  if (!target) return false;

  if (inst.zone !== 'battlefield') {
    return hasSubtype(inst.card, rawSubtype, state, inst.controllerId);
  }
  if (inst.faceDown) {
    if (target === 'bear' && inst.notes && inst.notes.includes('__added_subtype_bear:')) return true;
    return state.zones.battlefield.some((id) => {
      const c = state.cards[id];
      return Boolean(
        c &&
          !c.isToken &&
          !isPhasedOutFast(c) &&
          !c.faceDown &&
          c.controllerId === inst.controllerId &&
          c.card.name.trim().toLowerCase() === 'maskwood nexus'
      );
    });
  }

  // Parse Beorn bear-grant timestamp if present
  let beornTurn = -1;
  let beornOrder = -1;
  if (inst.notes && inst.notes.includes('__added_subtype_bear:')) {
    const bm = inst.notes.match(/__added_subtype_bear:([^|\s]+)/);
    if (bm) {
      const parts = bm[1].split(':');
      if (parts.length >= 2) {
        beornTurn = parseInt(parts[0], 10);
        beornOrder = parseInt(parts[1], 10);
      } else {
        beornTurn = state.turnNumber;
        beornOrder = Number.MAX_SAFE_INTEGER;
      }
    }
  }

  // Inspect attached type-overriding Auras (Lignify, Kenrith's Transformation, Song of the Dryads)
  let latestOverrideKind: 'lignify' | 'kenrith' | 'song' | null = null;
  let latestOverrideTurn = -1;
  let latestOverrideIdx = -1;
  const bf = state.zones.battlefield;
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
            : null;
    if (!kind) continue;
    const aTurn = aura.enteredBattlefieldTurn ?? 0;
    if (aTurn > latestOverrideTurn || (aTurn === latestOverrideTurn && i > latestOverrideIdx)) {
      latestOverrideKind = kind;
      latestOverrideTurn = aTurn;
      latestOverrideIdx = i;
    }
  }

  if (latestOverrideKind === 'song') {
    return target === 'forest';
  }
  if (latestOverrideKind === 'lignify' || latestOverrideKind === 'kenrith') {
    const overrideSub = latestOverrideKind === 'lignify' ? 'treefolk' : 'elk';
    if (target === overrideSub) return true;
    // Beorn's Bear grant still applies if it resolved AFTER Lignify/Kenrith's Transformation (CR 613.7)!
    if (
      target === 'bear' &&
      beornTurn >= 0 &&
      (beornTurn > latestOverrideTurn || (beornTurn === latestOverrideTurn && beornOrder >= latestOverrideIdx))
    ) {
      return true;
    }
    const hasMaskwood = bf.some((id) => {
      const c = state.cards[id];
      return Boolean(
        c &&
          !c.isToken &&
          !isPhasedOutFast(c) &&
          !c.faceDown &&
          c.controllerId === inst.controllerId &&
          c.card.name.trim().toLowerCase() === 'maskwood nexus'
      );
    });
    return hasMaskwood;
  }

  if (target === 'bear' && beornTurn >= 0) return true;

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
  return hasSubtype(effectiveCard, rawSubtype, state, inst.controllerId);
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
  const player = state.players.find((p) => p.id === playerId);
  if (player && player.commanders.length > 0) {
    const cmd = state.cards[player.commanders[0]];
    if (cmd) return cmd;
  }
  if (preferredInstanceId) {
    const pref = state.cards[preferredInstanceId];
    if (pref && pref.ownerId === playerId && !pref.isToken) return pref;
  }
  for (const inst of Object.values(state.cards)) {
    if (inst.ownerId === playerId && !inst.isToken) return inst;
  }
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
  if (preferredInstanceId && state.cards[preferredInstanceId] && state.cards[preferredInstanceId] !== anchor) {
    const pref = state.cards[preferredInstanceId];
    if (pref.ownerId === playerId && !pref.isToken && tagKey === 'player_experience') {
      setInternalTag(pref, tagKey, String(clamped));
    }
  }
  return clamped;
}

export function getPlayerEnergy(state: GameState, playerId: string): number {
  return readPlayerNumericTag(state, playerId, 'player_energy');
}

export function getPlayerExperience(state: GameState, playerId: string): number {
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
  const xVal = Math.max(0, stackItem?.xValue ?? 0);
  const player = state.players.find((p) => p.id === controllerId);
  const srcInst = stackItem?.sourceInstanceId ? state.cards[stackItem.sourceInstanceId] : undefined;

  if (m === 'x') return xVal;
  if (m === 'half_x_floor') return Math.floor(xVal / 2);
  if (m === 'half_x_ceil') return Math.ceil(xVal / 2);
  if (m === '2x' || m === 'twice_x') return xVal * 2;
  const xPlus = m.match(/^x_plus_(\d+)$/);
  if (xPlus) return xVal + parseInt(xPlus[1], 10);
  const xMinus = m.match(/^x_minus_(\d+)$/);
  if (xMinus) return Math.max(0, xVal - parseInt(xMinus[1], 10));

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
  if (m === 'own_creatures_with_counters' || m === 'creatures_with_counters') {
    return bfCount(
      (c) =>
        c.controllerId === controllerId &&
        isCreature(c.card) &&
        Object.entries(c.counters).some(([k, v]) => !isInternalCounter(k) && v > 0)
    );
  }
  if (m === 'own_artifacts' || m === 'artifacts_you_control' || m === 'count_artifacts_you_control' || m === 'artifact_you_control') {
    return bfCount((c) => c.controllerId === controllerId && isArtifact(c.card));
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

  // Basic land subtypes
  for (const sub of BASIC_SUBTYPE_NAMES) {
    if (m === sub || m === `${sub}s` || m === `${sub}_you_control` || m === `${sub}s_you_control`) {
      return bfCount((c) => c.controllerId === controllerId && c.card.typeLine.toLowerCase().includes(sub));
    }
  }

  // Tribal count: `tribe_<subtype>`
  if (m.startsWith('tribe_')) {
    const tribe = m.slice('tribe_'.length);
    return bfCount((c) => c.controllerId === controllerId && hasSubtype(c.card, tribe));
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

  // Power / Toughness / Counters / MV metrics
  const readPow = (c: CardInstance): number =>
    useFastPT ? getFastInstancePower(c) : getEffectivePowerToughness(state, c.instanceId)?.power ?? getFastInstancePower(c);
  const readTgh = (c: CardInstance): number =>
    useFastPT
      ? getFastInstanceToughness(c)
      : getEffectivePowerToughness(state, c.instanceId)?.toughness ?? getFastInstanceToughness(c);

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
    // Honor CR 608.2h LKI captured by trigger creation (e.g. Terror of the Peaks sets entering creature's power in xValue!)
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
  if (m === 'self_power' || m === 'its_power' || m === 'power') {
    return srcInst ? Math.max(0, readPow(srcInst)) : 1;
  }
  if (m === 'self_toughness' || m === 'its_toughness' || m === 'toughness') {
    return srcInst ? Math.max(0, readTgh(srcInst)) : 1;
  }
  if (m === 'self_counters' || m === 'plus_counters') {
    if (!srcInst) return 0;
    if (srcInst.counters['+1/+1']) return srcInst.counters['+1/+1'];
    return Object.entries(srcInst.counters)
      .filter(([k]) => !isInternalCounter(k))
      .reduce((s, [, v]) => s + Math.max(0, v), 0);
  }
  if (m === 'self_mv' || m === 'mana_value') {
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
    case 'ferocious':
      return ownPerms.some((c) => isCreature(c.card) && getFastInstancePower(c) >= 4);
    case 'formidable': {
      const total = ownPerms
        .filter((c) => isCreature(c.card))
        .reduce((s, c) => s + Math.max(0, getFastInstancePower(c)), 0);
      return total >= 8;
    }
    case 'morbid': {
      return (state.turnStats?.creaturesDiedThisTurn ?? 0) > 0 || (state.creaturesDiedThisTurn ?? 0) > 0;
    }
    case 'is_transformed': {
      return sourceInst?.activeFaceIndex === 1;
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
      if (state.combat.attackers.some((a) => state.cards[a.attackerId]?.controllerId === controllerId)) {
        return true;
      }
      return state.log.some(
        (e) =>
          e.turn === state.turnNumber &&
          e.actorPlayerId === controllerId &&
          /\battack(?:s|ed|ing)\b/i.test(e.message)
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
    return source.attachedTo === target.instanceId;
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
  /equal to the number of (?:plains|islands|swamps|mountains|forests) you control/i,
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
];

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
  if (/^lands?\s+you\s+control$/.test(p)) return 'own_lands';
  if (/^lands?\s+on\s+the\s+battlefield$/.test(p)) return 'all_lands';
  if (/^(plains|islands?|swamps?|mountains?|forests?)\s+you\s+control$/.test(p)) {
    const m = p.match(/^(plains|island|swamp|mountain|forest)/);
    return m ? `${m[1]}_you_control` : null;
  }
  if (/^other\s+creatures?\s+you\s+control$/.test(p)) return 'other_own_creatures';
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
  if (/^creature\s+cards?\s+in\s+your\s+graveyard$/.test(p)) return 'own_gy_creatures';
  if (/^creature\s+cards?\s+in\s+all\s+graveyards$/.test(p)) return 'all_gy_creatures';
  if (/^instant\s+(?:and|or)\s+sorcery\s+cards?\s+in\s+your\s+graveyard$/.test(p)) return 'own_gy_inst_sorc';
  if (/^land\s+cards?\s+in\s+your\s+graveyard$/.test(p)) return 'own_gy_lands';
  if (/^cards?\s+in\s+your\s+graveyard$/.test(p)) return 'own_gy';
  if (/^cards?\s+in\s+all\s+graveyards$/.test(p)) return 'all_gy';
  if (/^card\s+types?\s+among\s+cards?\s+in\s+all\s+graveyards$/.test(p)) return 'gy_card_types';
  if (/^your\s+life\s+total$/.test(p)) return 'life';
  if (/^basic\s+land\s+types?\s+among\s+lands?\s+you\s+control$/.test(p)) return 'domain';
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
]);

const EXT_HANDLED_STD_COST_FILTERS = new Set<string>([
  'instant_sorcery',
  'artifact',
  'enchantment',
  'creature',
  'historic',
  'W',
  'U',
  'B',
  'R',
  'G',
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
  | { kind: 'anthem_pt'; scope: string; power: number; toughness: number; skipIfLayerDebuff: boolean }
  | { kind: 'anthem_param'; scope: string; power: number; toughness: number }
  | { kind: 'debuff'; scope: string; power: number; toughness: number }
  | { kind: 'scale_pt'; scope: string; metric: string; multP: number; multT: number }
  | {
      kind: 'oracle_scale';
      subjKind: 'attached' | 'self' | 'own_creatures' | 'other_own_creatures' | 'own_legendary';
      metric: string;
      multP: number;
      multT: number;
    }
  | { kind: 'oracle_special_anthem'; scope: string; power: number; toughness: number };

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
  | { kind: 'v4_cost'; filter: string; reqLevel: number; amountSpec: string }
  | { kind: 'v4_cost_first'; filter: string; amountSpec: string }
  | { kind: 'oracle_first'; filterKey: string; amount: number }
  | { kind: 'oracle_global'; amount: number; isHelm: boolean }
  | {
      kind: 'oracle_scaled';
      filterKey: string;
      step: number;
      scaleKind: 'plus_counter' | 'experience' | 'own_creatures_with_counters' | 'metric';
      metric?: string;
    }
  | { kind: 'oracle_power'; filterKey: string }
  | {
      kind: 'oracle_std';
      filterKey: string;
      expectedZone: 'exile' | 'graveyard' | 'library' | null;
      amount: number;
      skipIfExtOnBf: boolean;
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
    sc === 'equipped_or_enchanted' ||
    sc === 'own' ||
    sc === 'other_own'
  );
}

function buildDynamicStaticSourceMeta(src: CardInstance): DynamicStaticSourceMeta {
  const card = src.card;
  const compiled = compileCard(card);
  const srcOracle = getEffectiveFaceData(src).oracleText;
  const srcNameLower = card.name.trim().toLowerCase();
  const srcNameShort = card.name.toLowerCase().split(',')[0];
  const srcNameLowerExact = card.name.toLowerCase();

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

  for (let ei = 0; ei < compiled.effects.length; ei++) {
    const eff = compiled.effects[ei];
    if (eff.timing !== 'static') continue;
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
              allowNonCreature: isNonCreatureAllowedStaticScope(scope),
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
              allowNonCreature: true,
              requireCreatureCheck: false,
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
        (ptRules ??= []).push({
          kind: 'anthem_pt',
          scope,
          power: pt.power,
          toughness: pt.toughness,
          skipIfLayerDebuff,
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
              allowNonCreature: true,
              requireCreatureCheck: false,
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
        const [, , , scope = 'self', metric = 'own_artifacts', multPt = '+1/+1'] = sid.split(':');
        const mult = parseSignedPT(multPt);
        (ptRules ??= []).push({
          kind: 'scale_pt',
          scope,
          metric,
          multP: mult.power,
          multT: mult.toughness,
        });
        handledByStructuredStatic = true;
      } else if (sid.startsWith('v4:static:cost_reduce_first:')) {
        const [, , , filter = 'any', amountSpec = '1'] = sid.split(':');
        matchedStructuredCost = true;
        (costRules ??= []).push({
          kind: 'v4_cost_first',
          filter,
          amountSpec,
        });
      } else if (sid.startsWith('v4:static:cost_reduce:')) {
        const [, , , filter = 'any', amountSpec = '1'] = sid.split(':');
        matchedStructuredCost = true;
        if (filter === 'self') continue;
        const effDescLower = (eff.description ?? '').toLowerCase();
        if (
          /\b(?:this spell costs|affinity for)\b/.test(effDescLower) &&
          !/\bspells you cast\b/.test(effDescLower)
        ) {
          continue;
        }
        if (srcNameLower === 'helm of awakening') {
          (costRules ??= []).push({ kind: 'v4_helm' });
          continue;
        }
        const lvlGate = filter.match(/^(.*)_if_level([23])$/);
        const reqLevel = lvlGate ? parseInt(lvlGate[2], 10) : 0;
        const effectiveFilter = lvlGate ? lvlGate[1] || 'any' : filter;
        (costRules ??= []).push({
          kind: 'v4_cost',
          filter: effectiveFilter,
          reqLevel,
          amountSpec,
        });
      }
    }
  }

  // Oracle text fallbacks for P/T (only when !handledByStructuredStatic && !hasStandardStaticAnthem)
  if (!handledByStructuredStatic && !hasStandardStaticAnthem && srcOracle) {
    const oracleLower = srcOracle.toLowerCase();
    if (oracleLower.includes('get')) {
      if (oracleLower.includes('for each')) {
        const scaleRegex =
          /(equipped creature|enchanted creature|this creature|creatures you control|other creatures you control|legendary creatures you control|[A-Z][a-z]+(?:,\s+[^,\n]+)?)\s+gets?\s+([+-]\d+)\/([+-]\d+)\s+for\s+each\s+([^.\n]+)/gi;
        let sm: RegExpExecArray | null;
        while ((sm = scaleRegex.exec(srcOracle)) !== null) {
          const subj = sm[1].trim().toLowerCase();
          const metric = phraseToMetric(sm[4]);
          if (!metric) continue;
          let subjKind: 'attached' | 'self' | 'own_creatures' | 'other_own_creatures' | 'own_legendary' | null =
            null;
          if (subj === 'equipped creature' || subj === 'enchanted creature') {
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
    const globalMatch = srcOracle.match(/^(?:all\s+)?spells\s+cost\s+\{(\d+)\}\s+less\s+to\s+cast/im);
    if (globalMatch) {
      (costRules ??= []).push({
        kind: 'oracle_global',
        amount: parseInt(globalMatch[1], 10) || 1,
        isHelm: srcNameLowerExact === 'helm of awakening',
      });
    } else {
      const scaledReducer = srcOracle.match(
        /(?:^|\n)(?:eminence\s*—\s*)?(?:if\s+[^,]+,\s*)?(other\s+)?([a-z\s]+?)\s*spells\s+you\s+cast\s+cost\s+\{(\d+|x)\}\s+less\s+to\s+cast\s+for\s+each\s+([^.\n]+)/i
      );
      if (scaledReducer) {
        const filterRaw = scaledReducer[2].trim().toLowerCase();
        const step = scaledReducer[3].toLowerCase() === 'x' ? 1 : parseInt(scaledReducer[3], 10) || 1;
        const scaleDesc = scaledReducer[4].trim().toLowerCase();
        const filterKey = mapOracleSpellFilterToKey(filterRaw);
        if (filterKey) {
          if (/\+1\/\+1\s+counter\s+on\s+/i.test(scaleDesc)) {
            (costRules ??= []).push({ kind: 'oracle_scaled', filterKey, step, scaleKind: 'plus_counter' });
          } else if (/experience\s+counter/i.test(scaleDesc)) {
            (costRules ??= []).push({ kind: 'oracle_scaled', filterKey, step, scaleKind: 'experience' });
          } else if (/creature\s+you\s+control\s+with\s+a\s+\+1\/\+1\s+counter/i.test(scaleDesc)) {
            (costRules ??= []).push({
              kind: 'oracle_scaled',
              filterKey,
              step,
              scaleKind: 'own_creatures_with_counters',
            });
          } else {
            const metric = phraseToMetric(scaleDesc);
            if (metric) {
              (costRules ??= []).push({ kind: 'oracle_scaled', filterKey, step, scaleKind: 'metric', metric });
            }
          }
        }
      } else {
        const powerReducer = srcOracle.match(
          /([a-z\s]+?)\s*spells\s+you\s+cast\s+cost\s+\{x\}\s+less\s+to\s+cast,\s*where\s+x\s+is\s+[^.\n]*power/i
        );
        if (powerReducer) {
          const filterKey = mapOracleSpellFilterToKey(powerReducer[1].trim().toLowerCase());
          if (filterKey) {
            (costRules ??= []).push({ kind: 'oracle_power', filterKey });
          }
        } else {
          const firstSpellRegex =
            /(?:^|\n)the\s+first\s+([a-z\s]*?)spell\s+you\s+cast\s+each\s+turn\s+costs\s+\{(\d+)\}\s+less\s+to\s+cast/gim;
          let fm: RegExpExecArray | null;
          while ((fm = firstSpellRegex.exec(srcOracle)) !== null) {
            const filterRaw = fm[1].trim().toLowerCase();
            const amount = parseInt(fm[2], 10) || 1;
            const filterKey = filterRaw ? mapOracleSpellFilterToKey(filterRaw) : 'any';
            if (!filterKey) continue;
            (costRules ??= []).push({ kind: 'oracle_first', filterKey, amount });
          }

          const stdRegex =
            /(?:^|\n)(?:(?:eminence\s*—\s*)?(?:as\s+long\s+as\s+[^,]+,\s*)?(?:other\s+)?)?([a-z\s]*?)spells\s+you\s+cast(?:\s+from\s+(exile|your\s+graveyard|the\s+top\s+of\s+your\s+library))?\s+cost\s+\{(\d+)\}\s+less\s+to\s+cast/gim;
          let rm: RegExpExecArray | null;
          while ((rm = stdRegex.exec(srcOracle)) !== null) {
            const filterRaw = rm[1].trim().toLowerCase();
            const fromZone = rm[2]?.trim().toLowerCase();
            const amount = parseInt(rm[3], 10) || 1;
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
              skipIfExtOnBf: !expectedZone && EXT_HANDLED_STD_COST_FILTERS.has(filterKey),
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

function getDynamicStaticSourceMeta(src: CardInstance): DynamicStaticSourceMeta {
  const card = src.card;
  const faceIdx = src.activeFaceIndex;
  let cached = dynamicStaticMetaCache.get(card);
  if (
    !cached ||
    cached.name !== card.name ||
    cached.typeLine !== card.typeLine ||
    cached.oracleText !== card.oracleText ||
    cached.cardFaces !== card.cardFaces
  ) {
    cached = {
      name: card.name,
      typeLine: card.typeLine,
      oracleText: card.oracleText,
      cardFaces: card.cardFaces,
      defaultFace: null,
    };
    dynamicStaticMetaCache.set(card, cached);
  }
  if (faceIdx === undefined) {
    if (!cached.defaultFace) {
      cached.defaultFace = buildDynamicStaticSourceMeta(src);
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
    faceMeta = buildDynamicStaticSourceMeta(src);
    extra.set(faceIdx, faceMeta);
  }
  return faceMeta;
}

/**
 * Evaluate dynamic static P/T bonuses for `instanceId`:
 * - Tribal lords (`static_tribal_anthem:*`, `v4:static:tribal_pt:*`, Oracle text)
 * - Opponent debuffs & specialized anthems (`static_debuff:*`, `static_anthem_param:*`, `v4:static:anthem_pt:*`)
 * - Scaling P/T buffs (`v4:static:scale_pt:*`, `"gets +N/+M for each ..."`, equipped/enchanted scaling)
 * - star/star CDA scaling (artifacts, enchantments, lands, hand-size, creatures, graveyard, tribes, devotion!)
 * - Planeswalker anthem emblems
 */
export function evaluateDynamicStaticPTBonus(
  state: GameState,
  instanceId: string,
  options?: DynamicStaticPTOptions
): { power: number; toughness: number } {
  const target = state.cards[instanceId];
  if (!target || target.zone !== 'battlefield' || isPhasedOutFast(target)) {
    return { power: 0, toughness: 0 };
  }
  const targetFace = getEffectiveFaceData(target);
  const targetIsCreature = isInstanceEffectiveCreature(state, target);
  if (!targetIsCreature) {
    return { power: 0, toughness: 0 };
  }

  let power = 0;
  let toughness = 0;

  // 1. Self `*/*` CDA evaluation (when printed power or toughness contains `*`)
  const hasStarPower = Boolean(targetFace.power?.includes('*'));
  const hasStarTough = Boolean(targetFace.toughness?.includes('*'));
  let selfStarCdaHandled = false;
  if (!target.faceDown && (hasStarPower || hasStarTough)) {
    const oracle = targetFace.oracleText;
    const isLayerHandled =
      Boolean(options?.skipLayerHandledCdas) &&
      LAYER_HANDLED_CDA_PATTERNS.some((re) => re.test(oracle));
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

  // 1b. Non-destructive Sakashima clone P/T override (skip when Layer 1 already applied clone base P/T!)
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

  // 2. Battlefield sources (WeakMap pre-parsed static P/T rules — O(1) skip for ~95% of cards!)
  const bf = state.zones.battlefield;
  const cards = state.cards;
  for (let bi = 0; bi < bf.length; bi++) {
    const src = cards[bf[bi]];
    if (!src || isPhasedOutFast(src) || src.faceDown) continue;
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
            hasInstanceSubtype(state, target, 'squirrel')
          ) {
            power += acorns;
            toughness += acorns;
          }
          break;
        }
        case 'tendershoot_dryad':
          if (
            target.controllerId === src.controllerId &&
            hasInstanceSubtype(state, target, 'saproling')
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
            hasInstanceSubtype(state, target, rule.tribe)
          ) {
            power += rule.power;
            toughness += rule.toughness;
          }
          break;
        case 'anthem_pt':
          if (options?.skipLayerHandledGlobalDebuffs && rule.skipIfLayerDebuff) break;
          if (matchesStaticScope(state, src, target, rule.scope)) {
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
            const count = evaluateDynamicMetric(state, src.controllerId, rule.metric, metricCtx, true);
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
            const count = evaluateDynamicMetric(state, src.controllerId, rule.metric, undefined, true);
            power += count * rule.multP;
            toughness += count * rule.multT;
          }
          break;
        }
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
export function evaluateDynamicStaticKeywords(state: GameState, instanceId: string): string[] {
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
    // 1b. Non-destructive Sakashima clone keywords (gated by internal sentinel counter auto-cleared by moveCardToZone per CR 400.7)
    if ((targetCounters['__sakashima_clone_active'] ?? 0) > 0) {
      const copyKwsRaw = getInternalTagValue(target, 'sakashima_copy_kws');
      if (copyKwsRaw) {
        for (const kw of copyKwsRaw.split('|')) {
          if (kw.trim()) addKw(kw);
        }
      }
    }
  }

  const targetIsCreature = isInstanceEffectiveCreature(state, target);

  // 2. Battlefield static sources (WeakMap pre-parsed static keyword rules — O(1) skip for ~95% of cards!)
  const bf = state.zones.battlefield;
  const cards = state.cards;
  for (let bi = 0; bi < bf.length; bi++) {
    const src = cards[bf[bi]];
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
            hasInstanceSubtype(state, target, rule.tribe)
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
            hasInstanceSubtype(state, target, rule.tribe)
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
  const f = filter.trim().toLowerCase();
  const card = cardInst.card;
  const tl = card.typeLine.toLowerCase();
  if (f === 'any' || f === 'all' || f === 'spell') return true;
  if (f === 'creature') return isCreature(card);
  if (f === 'creature_pow4') return isCreature(card) && parseStatNumber(card.power) >= 4;
  if (f === 'flying_creature') {
    const kws = [...card.keywords, ...(cardInst.grantedKeywords ?? [])];
    return isCreature(card) && (hasKeyword(kws, 'flying') || /\bflying\b/i.test(card.oracleText ?? ''));
  }
  if (f === 'noncreature') return !isCreature(card);
  if (f === 'instant_sorcery' || f === 'instant_and_sorcery') return isInstant(card) || isSorcery(card);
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
 * Return true if `player` has ALREADY cast at least one spell matching `filter` during `state.turnNumber`.
 * Used for `"The first <filter> spell you cast each turn costs {N} less to cast [and can be cast as though it had flash]"`
 * (e.g. Radagast of Rhosgobel, Acolyte of Bahamut, Momo, Friendly Flier).
 * Checks BOTH `player.castSpellIdsThisTurn` AND fallback `state.log` cast entries (strictly matching `' casts '`).
 */
export function hasCastMatchingSpellThisTurn(
  state: GameState,
  player: PlayerState,
  filter: string
): boolean {
  const seenIds = new Set<string>();
  for (const id of player.castSpellIdsThisTurn ?? []) {
    seenIds.add(id);
    const castInst = state.cards[id];
    if (castInst && matchesSpellCostFilter(castInst, filter)) {
      return true;
    }
  }
  // Fallback for synthetic test logs where spells were logged directly without updating castSpellIdsThisTurn
  for (const entry of state.log) {
    if (
      entry.turn === state.turnNumber &&
      entry.category === 'cast' &&
      entry.actorPlayerId === player.id &&
      entry.message.includes(' casts ')
    ) {
      const id = entry.instanceId;
      if (id && !seenIds.has(id)) {
        seenIds.add(id);
        const castInst = state.cards[id];
        if (castInst && matchesSpellCostFilter(castInst, filter)) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Determine whether `spell` on the stack cannot be countered (CR 101.2):
 * - Intrinsic `"This spell can't be countered"` (e.g. Toski, Frenzied Baloth, Dovin's Veto)
 * - Active `Frenzied Baloth` / `Allosaurus Shepherd` / `Rhythm of the Wild` / `Destiny Spinner` on caster's board for creature spells
 */
export function isSpellUncounterable(state: GameState, spell: StackItem): boolean {
  if (spell.kind !== 'spell' || !spell.card) return false;
  const oracle = (spell.card.oracleText ?? '').toLowerCase();
  if (/this\s+spell\s+can't\s+be\s+countered/i.test(oracle)) return true;

  const isCrea = isCreature(spell.card);
  if (isCrea) {
    const layerMap = hasActiveLayerEffects(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;
    for (const bfId of state.zones.battlefield) {
      const perm = state.cards[bfId];
      if (!perm || isPhasedOutFast(perm) || perm.faceDown || perm.controllerId !== spell.controllerId) continue;
      if (layerMap?.[bfId]?.abilitiesRemoved) continue;
      const pName = perm.card.name.trim().toLowerCase();
      if (
        pName === 'frenzied baloth' ||
        pName === 'rhythm of the wild' ||
        pName === 'destiny spinner' ||
        pName === 'prowling serpopard' ||
        /creature\s+spells\s+you\s+control\s+can't\s+be\s+countered/i.test(perm.card.oracleText ?? '')
      ) {
        return true;
      }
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
  const selfOracle = (cardInst.card.oracleText ?? '').toLowerCase();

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
    const affMatch = selfOracle.match(/\baffinity\s+for\s+([a-z\s]+?)(?:\s*\(|$|\n|\.)/i);
    if (affMatch) {
      const affTarget = affMatch[1].trim().toLowerCase();
      if (!(skipExt && affTarget === 'artifacts')) {
        const metric =
          affTarget === 'artifacts'
            ? 'own_artifacts'
            : affTarget === 'enchantments'
              ? 'own_enchantments'
              : affTarget === 'equipment'
                ? 'own_equipment'
                : affTarget === 'creatures'
                  ? 'own_creatures'
                  : affTarget === 'historic' || affTarget === 'historic permanents'
                    ? 'own_historic'
                    : affTarget === 'outlaws'
                      ? 'tribe_outlaw'
                      : BASIC_SUBTYPE_NAMES.some((b) => affTarget.startsWith(b))
                        ? `${affTarget.replace(/s$/, '')}_you_control`
                        : `tribe_${normalizeTribe(affTarget)}`;
        reduction += evaluateDynamicMetric(state, player.id, metric, undefined, true);
      }
    }
  }

  if (selfOracle.includes('less to cast for each')) {
    const selfForEach = selfOracle.match(
      /this\s+spell\s+costs\s+\{(\d+)\}\s+less\s+to\s+cast\s+for\s+each\s+([^.\n]+)/i
    );
    if (selfForEach) {
      const step = parseInt(selfForEach[1], 10) || 1;
      const rawPhrase = selfForEach[2].trim();
      const alreadyInExt =
        skipExt &&
        (/creature\s+on\s+the\s+battlefield/i.test(rawPhrase) ||
          /(?:instant\s+and\s+sorcery|card)\s+in\s+your\s+graveyard/i.test(rawPhrase));
      if (!alreadyInExt) {
        const metric = phraseToMetric(rawPhrase);
        if (metric) {
          reduction += step * evaluateDynamicMetric(state, player.id, metric, undefined, true);
        } else if (/opponent/i.test(rawPhrase)) {
          reduction += step * state.players.filter((p) => p.id !== player.id && !p.eliminated).length;
        } else if (/spell\s+(?:you've\s+|you\s+)?cast\s+this\s+turn/i.test(rawPhrase)) {
          reduction += step * (player.cardsCastThisTurn ?? 0);
        }
      }
    }
  }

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
        case 'v4_cost':
          if (!isOwn) break;
          if (rule.reqLevel > 0) {
            const curLvl = parseInt(getInternalTagValue(src, 'class_level') ?? '1', 10) || 1;
            if (curLvl < rule.reqLevel) break;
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
        case 'v4_cost_first':
          if (!isOwn) break;
          // Background (e.g. Acolyte of Bahamut) grants this ability ONLY to commander creatures you own on the battlefield!
          if (src.card.name.trim().toLowerCase() === 'acolyte of bahamut') {
            const hasActiveCommanderCreature = state.zones.battlefield.some((cid) => {
              const c = state.cards[cid];
              if (
                !c ||
                cid === src.instanceId ||
                c.ownerId !== player.id ||
                c.controllerId !== player.id ||
                !c.isCommander ||
                isPhasedOutFast(c) ||
                c.faceDown
              ) {
                return false;
              }
              if (evalLayerMap?.[cid]?.abilitiesRemoved) return false;
              return evalLayerMap?.[cid] ? evalLayerMap[cid].isCreature : isActiveCreature(c, state.turnNumber);
            });
            if (!hasActiveCommanderCreature) break;
          }
          if (
            matchesSpellCostFilter(cardInst, rule.filter) &&
            !hasCastMatchingSpellThisTurn(state, player, rule.filter)
          ) {
            const fakeItem: StackItem = {
              id: 'cost_probe_first',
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
        case 'oracle_first':
          if (!isOwn) break;
          if (
            matchesSpellCostFilter(cardInst, rule.filterKey) &&
            !hasCastMatchingSpellThisTurn(state, player, rule.filterKey)
          ) {
            reduction += rule.amount;
          }
          break;
        case 'oracle_global':
          if (!(skipExt && rule.isHelm)) {
            reduction += rule.amount;
          }
          break;
        case 'oracle_scaled':
          if (!isOwn) break;
          if (matchesSpellCostFilter(cardInst, rule.filterKey)) {
            if (rule.scaleKind === 'plus_counter') {
              reduction += rule.step * (src.counters['+1/+1'] ?? 0);
            } else if (rule.scaleKind === 'experience') {
              reduction += rule.step * getPlayerExperience(state, player.id);
            } else if (rule.scaleKind === 'own_creatures_with_counters') {
              reduction += rule.step * evaluateDynamicMetric(state, player.id, 'own_creatures_with_counters', undefined, true);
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
          if (rule.expectedZone && cardInst.zone !== rule.expectedZone) break;
          if (skipExt && rule.skipIfExtOnBf && src.zone === 'battlefield') break;
          if (matchesSpellCostFilter(cardInst, rule.filterKey)) {
            reduction += rule.amount;
          }
          break;
      }
    }
  };

  const evalLayerMap =
    options?.precomputedLayerMap !== undefined
      ? options.precomputedLayerMap
      : hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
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

    if (cmd === 'destroy' || cmd === 'exile' || cmd === 'bounce' || cmd === 'destroy_and_give_tokens') {
      return mapFilterToTargetKind(arg1, true);
    }
    if (cmd === 'sharae_etb') {
      return 'creature';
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
    if (cmd === 'tap' || cmd === 'untap') {
      if (arg1 === 'target_creature_you_control' || arg1 === 'target_own_creature') return 'own_creature';
      if (arg1 === 'target_creature') return 'creature';
      if (arg1 === 'target_permanent' || arg1 === 'target_land' || arg1 === 'target_artifact') return 'permanent';
      return null;
    }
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
    return 'own_creature';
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
  if (f === 'gy_target' || f.includes('graveyard')) return 'graveyard_card';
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
  let result = baseAmt;
  for (const id of state.zones.battlefield) {
    const perm = state.cards[id];
    if (!perm || isPhasedOut(perm) || perm.faceDown) continue;
    if (perm.card.name.trim().toLowerCase() === 'vorinclex, monstrous raider') {
      if (perm.controllerId === controllerId) result *= 2;
      else result = Math.floor(result / 2);
    }
  }
  return result;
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
  if (s === 'target_player' || s === 'chosen_player' || s === 'that_player' || s === 'its_controller' || s === 'its_owner') {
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
  xValue?: number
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

  // Negated qualifiers
  if (f.includes('nonland') && isLand(card)) return false;
  if (f.includes('nonbasic') && isBasicLand(card)) return false;
  if (f.includes('nontoken') && inst.isToken) return false;
  if (f.includes('noncreature') && isCreature(card)) return false;
  if (f.includes('nonartifact') && isArtifact(card)) return false;
  if (f.includes('nonenchantment') && isEnchantment(card)) return false;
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
    const pt = getEffectivePowerToughness(state, inst.instanceId);
    const val = field === 'mv' ? card.cmc : field === 'power' ? (pt?.power ?? 0) : (pt?.toughness ?? 0);
    if (cmp === 'gte' && val < bound) return false;
    if (cmp === 'lte' && val > bound) return false;
  }
  if (xValue !== undefined) {
    if (/with_mana_value_x_or_less|mana_value_x_or_less/.test(f)) {
      if (card.cmc > xValue) return false;
    } else if (/with_mana_value_x(?:\b|_|$)/.test(f)) {
      if (card.cmc !== xValue) return false;
    }
  }

  // Keyword filters (`with_flying`, `without_flying`)
  const withoutKw = f.match(/without_([a-z]+)/);
  if (withoutKw) {
    if (hasKeyword(getEffectiveKeywords(state, inst.instanceId), withoutKw[1])) return false;
  }
  const withKw = f.match(/with_(flying|trample|haste|deathtouch|lifelink|vigilance|reach|defender|menace|indestructible|hexproof)/);
  if (withKw) {
    if (!hasKeyword(getEffectiveKeywords(state, inst.instanceId), withKw[1])) return false;
  }

  // Positive card types (OR-ed together if compound like `artifact_or_enchantment`)
  const stripped = f
    .replace(/nonland/g, '')
    .replace(/nonbasic/g, '')
    .replace(/nontoken/g, '')
    .replace(/noncreature/g, '')
    .replace(/nonartifact/g, '')
    .replace(/nonenchantment/g, '');

  const typeChecks: boolean[] = [];
  if (stripped.includes('creature')) typeChecks.push(isCreature(card) || Boolean(inst.faceDown));
  if (stripped.includes('artifact')) typeChecks.push(isArtifact(card));
  if (stripped.includes('enchantment')) typeChecks.push(isEnchantment(card));
  if (stripped.includes('planeswalker')) typeChecks.push(isPlaneswalker(card));
  if (stripped.includes('land')) typeChecks.push(isLand(card));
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
  optionalNoSelfHarm = false
): CardInstance | null {
  // 1. Honor explicit legal target first
  for (const ref of targets) {
    if (ref.type !== 'card') continue;
    const c = state.cards[ref.instanceId];
    if (!c || c.zone !== 'battlefield') continue;
    if (!canTargetPermanent(state, c.instanceId, controllerId)) continue;
    if (matchesPermanentFilter(state, c, controllerId, sourceInstanceId, filter, xValue)) return c;
  }
  // If an explicit card target WAS provided by caller but failed the filter (e.g. Stolen by the Fae X=2 targeting MV 7),
  // do NOT silently retarget a different permanent!
  if (targets.some((t) => t.type === 'card')) {
    return null;
  }
  // 2. Deterministic fallback (prefer opponent's permanent for removal, own for buffs)
  const candidates = state.zones.battlefield
    .map((id) => state.cards[id])
    .filter(
      (c): c is CardInstance =>
        Boolean(
          c &&
            canTargetPermanent(state, c.instanceId, controllerId) &&
            matchesPermanentFilter(state, c, controllerId, sourceInstanceId, filter, xValue)
        )
    );
  if (candidates.length === 0) return null;
  if (preferOpponent) {
    const oppPick = candidates.find((c) => c.controllerId !== controllerId);
    if (oppPick) return oppPick;
    // Never auto-destroy/bounce/exile YOUR OWN permanent on optional ("you may" / "up to one") triggers!
    if (optionalNoSelfHarm) return null;
    return candidates[0];
  }
  return candidates.find((c) => c.controllerId === controllerId) ?? candidates[0];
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
  },
  events: string[],
  cb: DynamicRuntimeCallbacks
): string[] {
  const createdIds: string[] = [];
  if (spec.count <= 0) return createdIds;
  const isCreatureTok = spec.typeLine.toLowerCase().includes('creature');
  const rep = applyTokenReplacements(state, controllerId, spec.count, {
    isCreatureToken: isCreatureTok,
  });
  for (let i = 0; i < rep.finalCount; i++) {
    const id = nextDynId(state, 'dtok', i);
    const inst = createTokenCardInstance({
      instanceId: id,
      controllerId,
      name: spec.name,
      power: spec.power,
      toughness: spec.toughness,
      colors: spec.colors,
      typeLine: spec.typeLine,
      keywords: spec.keywords,
      tapped: spec.tapped,
      turnNumber: state.turnNumber,
    });
    if (spec.oracleText) {
      inst.card = { ...inst.card, oracleText: spec.oracleText };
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
    cb.fireTrigger(state, 'etb', { sourceInstanceId: id, actorPlayerId: controllerId }, events);
  }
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
        cb.fireTrigger(state, 'etb', { sourceInstanceId: extraId, actorPlayerId: extra.controllerId }, events);
      }
    }
  }
  return createdIds;
}

export function handleNoncombatCreatureDamageHooks(
  state: GameState,
  damagedInst: CardInstance,
  amount: number,
  events: string[],
  cb: DynamicRuntimeCallbacks
): void {
  if (amount <= 0 || damagedInst.zone !== 'battlefield' || damagedInst.faceDown) return;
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
  cb: DynamicRuntimeCallbacks
): number {
  if (amount <= 0 || target.zone !== 'battlefield' || isPhasedOut(target)) return 0;
  const src = sourceInstanceId ? state.cards[sourceInstanceId] : undefined;
  const srcKws = src ? getEffectiveKeywords(state, src.instanceId) : [];
  const hasDT = hasKeyword(srcKws, 'deathtouch');
  const hasLL = hasKeyword(srcKws, 'lifelink');

  const rep = applyDamageReplacements(
    state,
    sourceInstanceId,
    { kind: 'creature', id: target.instanceId },
    amount,
    false
  );
  if (rep.vigorTargetId && rep.vigorCounterCount && rep.vigorCounterCount > 0) {
    const vTarget = state.cards[rep.vigorTargetId];
    if (vTarget && vTarget.zone === 'battlefield') {
      applyCountersToPermanent(state, vTarget, '+1/+1', rep.vigorCounterCount, vTarget.controllerId, events, cb);
      events.push(`Vigor prevents ${rep.vigorCounterCount} damage to ${vTarget.card.name} and adds +1/+1 counters.`);
    }
    return 0;
  }
  if (rep.prevented || rep.finalAmount <= 0) return 0;

  if (rep.redirectToCreatureId && state.cards[rep.redirectToCreatureId]?.zone === 'battlefield') {
    const redir = state.cards[rep.redirectToCreatureId];
    redir.damageMarked += rep.finalAmount;
    if (hasDT) setInternalTag(redir, 'deathtouch_damaged', '1');
    if (hasLL) applyLifeDelta(state, controllerId, rep.finalAmount, events, cb);
    handleNoncombatCreatureDamageHooks(state, redir, rep.finalAmount, events, cb);
    return rep.finalAmount;
  }

  if (isPlaneswalker(target.card)) {
    damagePlaneswalker(state, target.instanceId, rep.finalAmount, events);
    if (hasLL) {
      applyLifeDelta(state, controllerId, rep.finalAmount, events, cb);
    }
    return rep.finalAmount;
  }

  target.damageMarked += rep.finalAmount;
  if (hasDT) setInternalTag(target, 'deathtouch_damaged', '1');
  if (hasLL) applyLifeDelta(state, controllerId, rep.finalAmount, events, cb);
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
      applyCountersToPermanent(state, vTarget, '+1/+1', rep.vigorCounterCount, vTarget.controllerId, events, cb);
      events.push(`Vigor prevents ${rep.vigorCounterCount} damage to ${vTarget.card.name} and adds +1/+1 counters.`);
    }
    return 0;
  }
  if (rep.prevented || rep.finalAmount <= 0) return 0;
  if (rep.redirectToCreatureId && state.cards[rep.redirectToCreatureId]?.zone === 'battlefield') {
    const redir = state.cards[rep.redirectToCreatureId];
    redir.damageMarked += rep.finalAmount;
    if (hasDT) setInternalTag(redir, 'deathtouch_damaged', '1');
    if (hasLL) applyLifeDelta(state, controllerId, rep.finalAmount, events, cb);
    handleNoncombatCreatureDamageHooks(state, redir, rep.finalAmount, events, cb);
    return rep.finalAmount;
  }
  const lifeRep = applyLifeChangeReplacements(state, targetPlayer.id, -rep.finalAmount);
  if (!lifeRep.blocked) {
    targetPlayer.life += lifeRep.finalDelta;
    recordTurnLifeChange(state, targetPlayer.id, lifeRep.finalDelta);
  }
  if (hasLL) applyLifeDelta(state, controllerId, rep.finalAmount, events, cb);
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
    cb.fireTrigger(state, 'gain_life', { actorPlayerId: playerId }, events);
  }
  return rep.finalDelta;
}

function applyCountersToPermanent(
  state: GameState,
  target: CardInstance,
  counterType: string,
  amount: number,
  actingPlayerId: string,
  events?: string[],
  cb?: DynamicRuntimeCallbacks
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
    if (cb && events && (normalized === '+1/+1' || normalized === '-1/-1')) {
      emitTrigger(
        cb,
        state,
        'counters_put',
        { sourceInstanceId: target.instanceId, actorPlayerId: actingPlayerId, counterType: normalized },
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
  let count = 1;
  for (const fl of flags) {
    const cm = fl.match(/^count=(\d+|x|[a-z0-9_]+)$/i);
    if (cm) count = Math.max(1, evaluateDynamicMetric(state, controllerId, cm[1], stackItem));
    else if (/^\d+$/.test(fl)) count = Math.max(1, parseInt(fl, 10));
  }

  let source: CardInstance | null = null;
  if (scope === 'self') {
    source = state.cards[stackItem.sourceInstanceId] ?? null;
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
          ownCreas[0] ??
          null;
      }
    }
  } else if (scope === 'opp_creature') {
    source = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'opp_creature', true);
  } else {
    source = findTargetPermanentForFilter(
      state,
      stackItem.targets,
      controllerId,
      stackItem.sourceInstanceId,
      scope,
      false
    );
  }

  if (!source) return;
  // CR 707.2: If `source` is itself an active Clone (e.g. Progenitor Mimic or Spark Double),
  // copy its copied copiable values (`sakashima_copy_*` tags / original template) rather than raw 0/0 clone stats!
  const isSourceActiveClone = (source.counters?.['__sakashima_clone_active'] ?? 0) > 0;
  const templateInstId = isSourceActiveClone ? getInternalTagValue(source, 'sakashima_copy_source_id') : null;
  const templateInst = templateInstId ? state.cards[templateInstId] : undefined;
  const baseSource = templateInst ?? source;
  const face = getEffectiveFaceData(baseSource);
  const copiedName = (isSourceActiveClone ? getInternalTagValue(source, 'sakashima_copy_name') : null) ?? face.name;
  const copiedRawTypeLine = (isSourceActiveClone ? getInternalTagValue(source, 'sakashima_copy_type') : null) ?? face.typeLine;
  const rawTypeLine = nonlegendary
    ? copiedRawTypeLine.replace(/\bLegendary\s+/gi, '')
    : copiedRawTypeLine;
  const typeLine = rawTypeLine.toLowerCase().startsWith('token ') ? rawTypeLine : `Token ${rawTypeLine}`;
  const isCrea = typeLine.toLowerCase().includes('creature');
  const clonePowStr = isSourceActiveClone ? getInternalTagValue(source, 'sakashima_copy_pow') : null;
  const cloneTghStr = isSourceActiveClone ? getInternalTagValue(source, 'sakashima_copy_tgh') : null;
  const finalPow = clonePowStr !== null && !Number.isNaN(parseInt(clonePowStr, 10))
    ? parseInt(clonePowStr, 10)
    : parseStatNumber(face.power);
  const finalTgh = cloneTghStr !== null && !Number.isNaN(parseInt(cloneTghStr, 10))
    ? parseInt(cloneTghStr, 10)
    : parseStatNumber(face.toughness);
  const cloneKwsRaw = isSourceActiveClone ? getInternalTagValue(source, 'sakashima_copy_kws') : null;
  const baseKws = isSourceActiveClone
    ? (cloneKwsRaw ? cloneKwsRaw.split('|').map((s) => s.trim()).filter(Boolean) : [])
    : [...baseSource.card.keywords];
  const kws = Array.from(new Set([...baseKws, ...(haste ? ['Haste'] : [])]));

  const rep = applyTokenReplacements(state, controllerId, count, { isCreatureToken: isCrea });
  for (let i = 0; i < rep.finalCount; i++) {
    const id = nextDynId(state, 'tcopy', i);
    const copiedCard: CardData = {
      ...baseSource.card,
      id: `token-copy-${id}`,
      name: copiedName,
      typeLine,
      oracleText: face.oracleText,
      colors: [...face.colors],
      keywords: kws,
      power: isCrea ? String(finalPow) : undefined,
      toughness: isCrea ? String(finalTgh) : undefined,
      layout: 'token',
    };
    const tokInst: CardInstance = {
      instanceId: id,
      card: copiedCard,
      ownerId: controllerId,
      controllerId,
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
    cb.fireTrigger(state, 'etb', { sourceInstanceId: id, actorPlayerId: controllerId }, events);
  }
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
        cb.fireTrigger(state, 'etb', { sourceInstanceId: extraId, actorPlayerId: extra.controllerId }, events);
      }
    }
  }

  const msg = `${stackItem.cardName} creates ${rep.finalCount} token copy/copies of ${copiedName}${nonlegendary ? ' (nonlegendary)' : ''}.`;
  events.push(msg);
  appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: copiedName });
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
  events: string[]
): void {
  let targetSpell: StackItem | undefined;
  const stackRef = stackItem.targets.find((t) => t.type === 'stack');
  if (stackRef && stackRef.type === 'stack') {
    targetSpell = state.stack.find((s) => s.id === stackRef.stackItemId);
  }
  if (!targetSpell && scope === 'self') {
    targetSpell = stackItem;
  }
  if (!targetSpell) {
    for (let i = state.stack.length - 1; i >= 0; i--) {
      const s = state.stack[i];
      if (s.kind !== 'spell' || s.id === stackItem.id) continue;
      if (scope === 'target_inst_sorc' && s.card && !isInstant(s.card) && !isSorcery(s.card)) continue;
      targetSpell = s;
      break;
    }
  }
  if (!targetSpell) return;

  const extraFromStaff = countTwinningStaffs(state, controllerId);
  const copiesToMake = Math.max(1, Math.min(20, count + extraFromStaff));
  const srcEffects =
    targetSpell.compiledEffects ?? (targetSpell.card ? compileCard(targetSpell.card).effects : []);
  const resolutionEffects = srcEffects.filter((e) => e.timing === 'spell_resolution');
  const isPermSpell = Boolean(targetSpell.card && isPermanentCard(targetSpell.card));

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
      targets: targetSpell.targets.map((t) => ({ ...t })),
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
  events: string[]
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

/** CR 701.28: Transform double-faced card by cleanly toggling `activeFaceIndex` 0 <-> 1. */
function executeTransformSelf(
  state: GameState,
  controllerId: string,
  stackItem: StackItem,
  events: string[]
): void {
  const self = state.cards[stackItem.sourceInstanceId];
  if (!self) return;
  const prevFace = self.activeFaceIndex ?? 0;
  const nextFace = prevFace === 0 ? 1 : 0;
  self.activeFaceIndex = nextFace;
  const newFaceName = self.card.cardFaces?.[nextFace]?.name ?? `${self.card.name} (face ${nextFace})`;

  const msg = `${self.card.name} transforms (active face -> ${newFaceName}).`;
  events.push(msg);
  appendLog(state, 'ability', msg, {
    actorPlayerId: controllerId,
    cardName: newFaceName,
    instanceId: self.instanceId,
  });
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
  const maxMv =
    !maxMvSpec || maxMvSpec === 'any'
      ? Number.POSITIVE_INFINITY
      : evaluateDynamicMetric(state, controllerId, maxMvSpec, stackItem);

  const searchOwnOnly = !f.startsWith('any_') && !f.startsWith('opp_') && f !== 'any_creature';
  const searchOppOnly = f.startsWith('opp_');
  const gyPools = searchOppOnly
    ? state.players.filter((p) => p.id !== controllerId).map((p) => p.id)
    : searchOwnOnly
      ? [controllerId]
      : state.players.map((p) => p.id);

  // Patch Up ("Return up to three target creature cards with total mana value 3 or less from your graveyard to the battlefield.")
  if (
    f.includes('total_mana_value_3_or_less') ||
    f.includes('up_to_three_target_creature') ||
    f.includes('creature_total_mv')
  ) {
    const budgetCap = Number.isFinite(maxMv) ? Math.max(0, maxMv) : 3;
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
        moveCardToZone(state, c.instanceId, 'battlefield', {
          toOwnerId: controllerId,
          tapped,
          events,
          onEnteredBattlefield: (enteredId) =>
            cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events),
        });
      }
    }
    events.push(`${stackItem.cardName} returns ${moved} creature card(s) with total mana value <= ${budgetCap} to the battlefield.`);
    return;
  }

  const cleanFilter = f.replace(/^(?:target_|own_|any_|opp_)/, '');
  const matchesCard = (c: CardInstance): boolean => {
    if (c.card.cmc > maxMv) return false;
    if (!cleanFilter || cleanFilter === 'any' || cleanFilter === 'card') return true;
    if (cleanFilter === 'creature_pow3') return isCreature(c.card) && parseStatNumber(c.card.power) <= 3;
    if (cleanFilter === 'creature') return isCreature(c.card);
    if (cleanFilter === 'artifact') return isArtifact(c.card);
    if (cleanFilter === 'enchantment') return isEnchantment(c.card);
    if (cleanFilter === 'land') return isLand(c.card);
    if (cleanFilter === 'permanent') return isPermanentCard(c.card);
    if (cleanFilter === 'inst_sorc' || cleanFilter === 'instant_or_sorcery') {
      return isInstant(c.card) || isSorcery(c.card);
    }
    if (cleanFilter === 'historic') {
      return isArtifact(c.card) || isLegendary(c.card) || c.card.typeLine.toLowerCase().includes('saga');
    }
    if (cleanFilter === 'nonland') return !isLand(c.card);
    return hasSubtype(c.card, cleanFilter);
  };

  let chosenId: string | undefined;
  for (const ref of stackItem.targets) {
    if (ref.type !== 'card') continue;
    const c = state.cards[ref.instanceId];
    if (c && c.zone === 'graveyard' && gyPools.includes(c.ownerId) && matchesCard(c)) {
      chosenId = c.instanceId;
      break;
    }
  }
  if (!chosenId) {
    for (const pid of gyPools) {
      const gy = state.zones.graveyards[pid] ?? [];
      const found = [...gy].reverse().find((id) => {
        const c = state.cards[id];
        return Boolean(c && matchesCard(c));
      });
      if (found) {
        chosenId = found;
        break;
      }
    }
  }

  if (!chosenId || !state.cards[chosenId]) return;
  const chosen = state.cards[chosenId];
  const dest = destZoneRaw === 'hand' ? 'hand' : destZoneRaw === 'top' ? 'library' : 'battlefield';
  if (dest === 'battlefield') {
    moveCardToZone(state, chosenId, 'battlefield', {
      toOwnerId: controllerId,
      tapped,
      events,
      onEnteredBattlefield: (enteredId) => {
        cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
        if (state.cards[enteredId] && isLand(state.cards[enteredId].card)) {
          cb.fireTrigger(state, 'landfall', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
        }
      },
    });
  } else if (dest === 'library') {
    moveCardToZone(state, chosenId, 'library', { position: 'top', events });
  } else {
    moveCardToZone(state, chosenId, 'hand', { events });
  }

  const msg = `${stackItem.cardName} returns ${chosen.card.name} from graveyard to ${dest}.`;
  events.push(msg);
  appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: chosen.card.name });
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
    const subs = f.split(/_or_|_/).filter((s) => s.length > 0 && s !== 'card' && s !== 'cards');
    return subs.some((sub) => hasSubtype(c.card, sub) || tl.includes(sub));
  };

  const foundIds: string[] = [];
  for (const id of [...lib]) {
    if (foundIds.length >= count) break;
    const inst = state.cards[id];
    if (inst && matches(inst)) foundIds.push(id);
  }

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

  const sourceCard = state.cards[stackItem.sourceInstanceId]?.card ?? stackItem.card;
  const oracleSaysReveal = Boolean(
    sourceCard?.oracleText && /\breveal\b/i.test(sourceCard.oracleText)
  );
  const shouldRevealTutor = oracleSaysReveal || (f !== '' && f !== 'any' && f !== 'card');

  if (dest === 'library') {
    // CR 701.20: Shuffle library first, then put tutored card(s) on top!
    shufflePlayerLibrary(state, controllerId);
  }

  for (const id of foundIds) {
    if (dest === 'battlefield') {
      moveCardToZone(state, id, 'battlefield', {
        toOwnerId: controllerId,
        tapped,
        events,
        onEnteredBattlefield: (enteredId) => {
          cb.fireTrigger(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: controllerId }, events);
          if (state.cards[enteredId] && isLand(state.cards[enteredId].card)) {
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
    }
  }

  if (dest !== 'library') {
    shufflePlayerLibrary(state, controllerId);
  }

  const msg = `${stackItem.cardName} tutors ${foundIds.length} card(s) to ${dest}.`;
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
  for (const p of players) {
    for (let i = 0; i < amount; i++) {
      const topId = state.zones.libraries[p.id]?.[0];
      if (!topId) break;
      const inst = state.cards[topId];
      moveCardToZone(state, topId, 'exile', { events });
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
  events: string[]
): void {
  const iterations = Math.max(1, Math.min(10, times));
  let totalPerms = 0;
  let totalPlayers = 0;
  for (let t = 0; t < iterations; t++) {
    for (const id of state.zones.battlefield) {
      const inst = state.cards[id];
      if (!inst || isPhasedOut(inst)) continue;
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
  events: string[]
): void {
  const iterations = Math.max(1, Math.min(10, times));
  for (let t = 0; t < iterations; t++) {
    const lib = state.zones.libraries[controllerId] ?? [];
    const topId = lib[0];
    if (!topId || !state.cards[topId]) {
      if (target && target.zone === 'battlefield') {
        applyCountersToPermanent(state, target, '+1/+1', 1, controllerId);
      }
      continue;
    }
    const topCard = state.cards[topId];
    if (isLand(topCard.card)) {
      moveCardToZone(state, topId, 'hand', { revealTo: ['all'], events });
    } else {
      if (target && target.zone === 'battlefield') {
        applyCountersToPermanent(state, target, '+1/+1', 1, controllerId);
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
    applyCountersToPermanent(state, target, '+1/+1', nonlandDiscarded, controllerId);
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
    applyCountersToPermanent(state, army, '+1/+1', n, controllerId);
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
  forcedOwnCreature?: CardInstance
): void {
  const cardRefs = stackItem.targets
    .filter((t): t is { type: 'card'; instanceId: string } => t.type === 'card')
    .map((t) => state.cards[t.instanceId])
    .filter((c): c is CardInstance => Boolean(c && c.zone === 'battlefield' && !isPhasedOut(c) && isInstanceEffectiveCreature(state, c)));

  // CR 701.12b: If a permanent's own self-fight triggered ability ("~ fights up to one target creature", e.g. Apex Altisaur, Kogla)
  // resolves after that permanent left the battlefield, neither creature deals damage — NEVER substitute another random creature!
  const srcCard = state.cards[stackItem.sourceInstanceId];
  const isSelfFightTrigger =
    stackItem.kind === 'triggered_ability' &&
    Boolean(srcCard && isCreature(srcCard.card)) &&
    !forcedOwnCreature &&
    !cardRefs.some((c) => c.controllerId === controllerId);
  if (isSelfFightTrigger) {
    if (!srcCard || srcCard.zone !== 'battlefield' || isPhasedOut(srcCard) || !isInstanceEffectiveCreature(state, srcCard)) {
      events.push(`${stackItem.cardName} left the battlefield — fight trigger has no effect (CR 701.12b).`);
      return;
    }
  }

  const ownCreature =
    forcedOwnCreature ??
    cardRefs.find((c) => c.controllerId === controllerId) ??
    (srcCard && srcCard.zone === 'battlefield' && !isPhasedOut(srcCard) && isInstanceEffectiveCreature(state, srcCard)
      ? srcCard
      : state.zones.battlefield
          .map((id) => state.cards[id])
          .find((c) => c && !isPhasedOut(c) && c.controllerId === controllerId && isInstanceEffectiveCreature(state, c)));

  const oppCreature =
    cardRefs.find((c) => c.instanceId !== ownCreature?.instanceId) ??
    state.zones.battlefield
      .map((id) => state.cards[id])
      .find(
        (c) =>
          c &&
          !isPhasedOut(c) &&
          c.controllerId !== controllerId &&
          isCreature(c.card) &&
          canTargetPermanent(state, c.instanceId, controllerId)
      );

  if (!ownCreature || !oppCreature) return;
  const powA = Math.max(0, getEffectivePowerToughness(state, ownCreature.instanceId)?.power ?? 0);
  const powB = Math.max(0, getEffectivePowerToughness(state, oppCreature.instanceId)?.power ?? 0);
  const oppPtBefore = getEffectivePowerToughness(state, oppCreature.instanceId);
  const ownKws = getEffectiveKeywords(state, ownCreature.instanceId);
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

    // 3. Static no-op on stack — strict allowlist of genuinely implemented static kinds & abilities (FAIL-CLOSED!)
    if (scriptId.startsWith('v4:static:')) {
      const staticParts = scriptId.split(':');
      const staticKind = staticParts[2] ?? '';
      if (staticKind === 'ability') {
        const slug = staticParts[3] ?? '';
        return IMPLEMENTED_V4_STATIC_ABILITIES.has(slug);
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
        executeTokenCopy(state, controllerId, stackItem, scope, flags, events, cb);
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
        executeDiscover(state, controllerId, n, stackItem, events);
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
        executeTransformSelf(state, controllerId, stackItem, events);
        return true;
      }

      case 'energy': {
        const rawDelta = parts[2] ?? '1';
        const sign = rawDelta.startsWith('-') ? -1 : 1;
        const mag = evaluateDynamicMetric(state, controllerId, rawDelta.replace(/^[+-]/, ''), stackItem);
        const prev = getPlayerEnergy(state, controllerId);
        const next = writePlayerNumericTag(state, controllerId, 'player_energy', prev + sign * mag, stackItem.sourceInstanceId);
        const msg = `${controller.name} ${sign >= 0 ? 'gets' : 'pays'} ${mag} energy counter(s) (total: ${next}).`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        return true;
      }

      case 'experience': {
        const rawDelta = parts[2] ?? '1';
        const sign = rawDelta.startsWith('-') ? -1 : 1;
        const mag = evaluateDynamicMetric(state, controllerId, rawDelta.replace(/^[+-]/, ''), stackItem);
        const prev = getPlayerExperience(state, controllerId);
        const next = writePlayerNumericTag(state, controllerId, 'player_experience', prev + sign * mag, stackItem.sourceInstanceId);
        const msg = `${controller.name} gets ${sign * mag} experience counter(s) (total: ${next}).`;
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
            applyCountersToPermanent(state, fromInst, actualKind, -moved, controllerId);
            applyCountersToPermanent(state, toInst, actualKind, moved, controllerId);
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
          // Explicit amount with color choices (e.g. `v4:mana_add:WUBRG:1` = add 1 mana of any of those colors, NOT 5!)
          const cols = colorsRaw.split('').filter((ch) => (ALL_MANA as readonly string[]).includes(ch)) as ManaColor[];
          const cmdColors = controller.commanders.flatMap((cid) => state.cards[cid]?.card.colorIdentity ?? []);
          const prefCol = cols.find((c) => cmdColors.includes(c)) ?? cols[0] ?? 'C';
          controller.manaPool[prefCol] += amount;
        }
        events.push(`${controller.name} adds mana (${stackItem.cardName}).`);
        return true;
      }

      case 'grant_eot': {
        const scope = parts[2] ?? 'own_creatures';
        const kws = parseKeywordList(parts[3]);
        const pt = parseSignedPT(parts[4] ?? '+0/+0', state, controllerId, stackItem);
        const affected = collectAffectedPermanentsForScope(state, controllerId, stackItem, scope, false);
        const grantsUnblockable = kws.some((k) => k.toLowerCase() === 'unblockable');
        for (const c of affected) {
          c.tempPowerMod += pt.power;
          c.tempToughnessMod += pt.toughness;
          if (kws.length > 0) {
            c.tempGrantedKeywords = Array.from(new Set([...(c.tempGrantedKeywords ?? []), ...kws]));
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
            if (ctLower === 'poison') {
              const effAmt = amt > 0 ? applyVorinclexPoison(state, controllerId, amt) : amt;
              p.poison = Math.max(0, p.poison + effAmt);
            } else if (ctLower === 'energy') {
              writePlayerNumericTag(state, p.id, 'player_energy', getPlayerEnergy(state, p.id) + amt);
            } else if (ctLower === 'experience') {
              writePlayerNumericTag(state, p.id, 'player_experience', getPlayerExperience(state, p.id) + amt);
            } else {
              const prev = readPlayerNumericTag(state, p.id, `player_${ctLower}`);
              writePlayerNumericTag(state, p.id, `player_${ctLower}`, prev + amt);
            }
          }
          events.push(`${stackItem.cardName} gives ${amt} ${counterType} counter(s) to ${players.length} player(s).`);
          return true;
        }

        const isDoubleOnTarget =
          (cleanAmtSpec.toLowerCase() === 'self_counters' ||
            cleanAmtSpec.toLowerCase() === 'target_counters' ||
            cleanAmtSpec.toLowerCase() === 'double') &&
          scope !== 'self' &&
          scope !== 'self_card';
        const effectiveScope =
          isDoubleOnTarget && sourceInst?.attachedTo && scope === 'target_creature' && stackItem.targets.length === 0
            ? 'enchanted_creature'
            : scope;
        const affected = collectAffectedPermanentsForScope(state, controllerId, stackItem, effectiveScope, amt < 0);
        for (const c of affected) {
          const finalAmt = isDoubleOnTarget
            ? sign * Math.max(0, c.counters[counterType] ?? 0)
            : amt;
          applyCountersToPermanent(state, c, counterType, finalAmt, controllerId, events, cb);
        }
        events.push(`${stackItem.cardName} places ${amt} ${counterType} counter(s) on ${affected.length} permanent(s).`);
        return true;
      }

      case 'tokens': {
        // `v4:tokens:<name>:<P/T>:<colors>:<count|metric>[:keywords][:tapped][:attach_self]`
        const rawName = (parts[2] ?? 'Token').replace(/_/g, ' ');
        const ptStr = parts[3] ?? '1/1';
        const colorsRaw = parts[4] ?? 'C';
        const countSpec = parts[5] ?? '1';
        const rest = parts.slice(6);
        const tapped = rest.includes('tapped');
        const attachSelf = rest.includes('attach_self');
        const kwPart = rest.find((r) => r !== 'tapped' && r !== 'untapped' && r !== 'attach_self');
        const kws = parseKeywordList(kwPart);
        const count = Math.max(0, evaluateDynamicMetric(state, controllerId, countSpec, stackItem));
        const std = STANDARD_ARTIFACT_TOKENS[rawName.toLowerCase()];
        if (std) {
          spawnDynamicTokens(
            state,
            controllerId,
            {
              count,
              name: std.name,
              power: std.power,
              toughness: std.toughness,
              colors: std.colors,
              typeLine: std.typeLine,
              keywords: kws,
              tapped,
            },
            events,
            cb
          );
        } else if (rawName.toLowerCase() === 'construct artifacts') {
          // Urza Construct token: 0/0 Artifact Creature — Construct with "This creature gets +1/+1 for each artifact you control."
          // Set oracleText BEFORE ETB triggers fire so power-checking triggers (Garruk's Uprising, Elemental Bond) see real power!
          spawnDynamicTokens(
            state,
            controllerId,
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
            },
            events,
            cb
          );
        } else {
          const pt = parseSignedPT(ptStr, state, controllerId, stackItem);
          const colors = parseColorsCode(colorsRaw);
          const displayName = rawName
            .split(' ')
            .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : ''))
            .join(' ');
          spawnDynamicTokens(
            state,
            controllerId,
            {
              count,
              name: displayName,
              power: Math.max(0, pt.power),
              toughness: Math.max(0, pt.toughness),
              colors,
              typeLine: `Token Creature — ${displayName}`,
              keywords: kws,
              tapped,
              attachSourceId:
                attachSelf && sourceInst && sourceInst.zone === 'battlefield' ? sourceInst.instanceId : undefined,
            },
            events,
            cb
          );
        }
        return true;
      }

      case 'damage': {
        const scope = parts[2] ?? 'target_any';
        const metricSpec = parts[3] ?? '1';
        const amount = Math.max(0, evaluateDynamicMetric(state, controllerId, metricSpec, stackItem));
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
        executeScopedDamage(state, controllerId, dmgStackItem, scope, amount, events, cb);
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

      case 'counter': {
        const filter = parts.slice(2).join(':') || 'spell';
        executeCounterStackItem(state, controllerId, stackItem, filter, events);
        return true;
      }

      case 'untap':
      case 'tap': {
        const scope = parts[2] ?? 'self';
        const limit = parts[3] ? Math.max(1, evaluateDynamicMetric(state, controllerId, parts[3], stackItem)) : Number.POSITIVE_INFINITY;
        const affected = collectAffectedPermanentsForScope(state, controllerId, stackItem, scope, cmd === 'tap');
        let touched = 0;
        for (const c of affected) {
          if (touched >= limit) break;
          c.tapped = cmd === 'tap';
          touched++;
        }
        events.push(`${stackItem.cardName} ${cmd}s ${touched} permanent(s).`);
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
        events.push(`${stackItem.cardName} prevents ${scope} damage this turn.`);
        return true;
      }

      case 'goad': {
        const scope = parts[2] ?? 'target_creature';
        if (scope === 'damaged_opp_creature') {
          const damagedRef = stackItem.targets.find((t) => t.type === 'player');
          const damagedId = damagedRef && damagedRef.type === 'player' ? damagedRef.playerId : undefined;
          const explicitCard = stackItem.targets.find((t) => t.type === 'card');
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
              canTargetPermanent(state, c.instanceId, controllerId)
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
                      canTargetPermanent(state, c.instanceId, controllerId)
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
        executeProliferate(state, controllerId, n, stackItem, events);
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
        executeExplore(state, controllerId, tgt, n, stackItem, events);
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
        executeFightOrBite(state, controllerId, stackItem, false, events, cb);
        return true;
      }

      case 'bite': {
        executeFightOrBite(state, controllerId, stackItem, true, events, cb);
        return true;
      }

      case 'monarch': {
        (state as GameStateWithMonarch).monarchPlayerId = controllerId;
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
          const compiled = compileCard(c.card);
          state.stack.push({
            id: `stk_${state.actionSequence}_${state.stack.length + 1}_${c.instanceId}_free`,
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
        executeExplore(state, controllerId, sourceInst, 1, stackItem, events);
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
          for (const victim of toDestroy) {
            moveCardToZone(state, victim.instanceId, 'graveyard', {
              events,
              onDied: (deadId, deadCtrl) =>
                cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
            });
          }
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
            return Boolean(att && !isPhasedOut(att) && att.attachedTo === perm.instanceId);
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
          if (!c || isPhasedOut(c) || c.controllerId !== controllerId || !isCreature(c.card)) continue;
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
        // Momo, Friendly Flier: ONLY gets +1/+1 EOT if another creature you control WITH FLYING entered!
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        let entered: CardInstance | undefined;
        for (const ref of stackItem.targets) {
          if (ref.type === 'card') {
            const c = state.cards[ref.instanceId];
            if (c && c.instanceId !== sourceInst.instanceId && c.controllerId === controllerId && isCreature(c.card)) {
              entered = c;
              break;
            }
          }
        }
        if (!entered) {
          const ownCreas = state.zones.battlefield
            .map((id) => state.cards[id])
            .filter(
              (c): c is CardInstance =>
                Boolean(
                  c &&
                    !isPhasedOut(c) &&
                    c.controllerId === controllerId &&
                    isCreature(c.card) &&
                    c.instanceId !== sourceInst.instanceId &&
                    c.enteredBattlefieldTurn === state.turnNumber
                )
            );
          entered = ownCreas[ownCreas.length - 1];
        }
        if (entered && hasKeyword(getEffectiveKeywords(state, entered.instanceId), 'flying')) {
          sourceInst.tempPowerMod += 1;
          sourceInst.tempToughnessMod += 1;
        }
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
        // High Tide: do NOT dump fake mana immediately on cast; mark active turn flag!
        const anchor = sourceInst ?? getPlayerTagAnchor(state, controllerId);
        if (anchor) {
          setInternalTag(anchor, 'high_tide_turn', String(state.turnNumber));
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
            canTargetPermanent(state, c.instanceId, controllerId)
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
                    canTargetPermanent(state, c.instanceId, controllerId)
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
        for (const c of chosenTargets) {
          if (!hasKeyword(getEffectiveKeywords(state, c.instanceId), 'indestructible')) {
            moveCardToZone(state, c.instanceId, 'graveyard', {
              events,
              onDied: (deadId, deadCtrl) =>
                cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
            });
          }
        }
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
        if (isCreature(discCard.card)) {
          spawnDynamicTokens(
            state,
            controllerId,
            { count: 1, name: 'Zombie', power: 2, toughness: 2, colors: ['B'], typeLine: 'Token Creature — Zombie' },
            events,
            cb
          );
        } else if (isLand(discCard.card)) {
          controller.manaPool.B += 2;
        } else {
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
                onDied: (deadId, deadCtrl) =>
                  cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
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
        for (const id of [...state.zones.battlefield]) {
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || !isCreature(c.card)) continue;
          if (chosenTribe && hasSubtype(c.card, chosenTribe, state, c.controllerId)) continue;
          if (!hasKeyword(getEffectiveKeywords(state, id), 'indestructible')) {
            moveCardToZone(state, id, 'graveyard', {
              events,
              onDied: (deadId, deadCtrl) =>
                cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
            });
          }
        }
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
        const isSakashimaImpostor = sourceInst.card.name.trim().toLowerCase() === 'sakashima the impostor';
        const effectiveCopyName = isSakashimaImpostor ? sourceInst.card.name : copiedNameRaw;
        const effectiveCopyType = isSakashimaImpostor && !copiedTypeRaw.toLowerCase().includes('legendary')
          ? `Legendary ${copiedTypeRaw}`
          : copiedTypeRaw;
        sourceInst.counters['__sakashima_clone_active'] = 1;
        setInternalTag(sourceInst, 'sakashima_copy_pow', String(copiedPow));
        setInternalTag(sourceInst, 'sakashima_copy_tgh', String(copiedTgh));
        setInternalTag(sourceInst, 'sakashima_copy_type', effectiveCopyType);
        setInternalTag(
          sourceInst,
          'sakashima_copy_legendary',
          isSakashimaImpostor || effectiveCopyType.toLowerCase().includes('legendary') ? '1' : '0'
        );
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
                  onDied: (deadId, deadCtrl) =>
                    cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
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
          )
          .sort(
            (a, b) =>
              (getEffectivePowerToughness(state, b.instanceId)?.power ?? 0) -
              (getEffectivePowerToughness(state, a.instanceId)?.power ?? 0)
          );
        const victim = otherCreas[0];
        if (!victim) return true;
        const pow = Math.max(0, getEffectivePowerToughness(state, victim.instanceId)?.power ?? 0);
        moveCardToZone(state, victim.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl) =>
            cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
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
            onDied: (deadId, deadCtrl) =>
              cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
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
          onDied: (deadId, deadCtrl) =>
            cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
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
          onDied: (deadId, deadCtrl) =>
            cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
        });
        emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: serpent.instanceId, actorPlayerId: controllerId }, events);
        if (sourceInst && sourceInst.zone === 'battlefield') {
          sourceInst.tempGrantedKeywords = Array.from(new Set([...(sourceInst.tempGrantedKeywords ?? []), 'Indestructible']));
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
          applyCountersToPermanent(state, entered, '+1/+1', 2, controllerId, events, cb);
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
        applyCountersToPermanent(state, entered, '+1/+1', 1, controllerId, events, cb);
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
          applyCountersToPermanent(state, target, '+1/+1', mv, controllerId, events, cb);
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
          .filter((c): c is CardInstance => Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)))
          .sort((a, b) => (getEffectivePowerToughness(state, b.instanceId)?.power ?? 0) - (getEffectivePowerToughness(state, a.instanceId)?.power ?? 0));
        const targets = ownCreas.slice(0, 2);
        for (const t of targets) {
          applyCountersToPermanent(state, t, '+1/+1', roll, controllerId, events, cb);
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
          .filter((c): c is CardInstance => Boolean(c && c.zone === 'battlefield' && !isPhasedOut(c) && isCreature(c.card)));
        const ownCrea =
          cardRefs.find((c) => c.controllerId === controllerId) ??
          state.zones.battlefield
            .map((id) => state.cards[id])
            .filter((c): c is CardInstance => Boolean(c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)))
            .sort((a, b) => (getEffectivePowerToughness(state, b.instanceId)?.power ?? 0) - (getEffectivePowerToughness(state, a.instanceId)?.power ?? 0))[0];
        if (ownCrea && isOwnMain) {
          ownCrea.tempPowerMod += 1;
          ownCrea.tempToughnessMod += 1;
        }
        executeFightOrBite(state, controllerId, stackItem, false, events, cb, ownCrea);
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
          applyCountersToPermanent(state, target, 'trample', 1, controllerId, events, cb);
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
        const remaining = payManaCost(controller.manaPool, cost);
        if (!remaining) {
          const plan = computeAutoTapPlan(state, controllerId, cost);
          if (!plan) return true;
          applyDynamicAutoTapPlan(state, controller, plan.taps, events, cb);
          const after = payManaCost(controller.manaPool, cost);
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
          if (!c || isPhasedOut(c) || c.controllerId !== controllerId || !isCreature(c.card)) continue;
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
        const desert = state.zones.battlefield
          .map((id) => state.cards[id])
          .find(
            (c) =>
              c &&
              !isPhasedOut(c) &&
              c.controllerId === controllerId &&
              c.card.typeLine.toLowerCase().includes('desert')
          );
        if (!desert) return true;
        moveCardToZone(state, desert.instanceId, 'graveyard', { events });
        emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: desert.instanceId, actorPlayerId: controllerId }, events);
        for (const pid of Object.keys(state.zones.graveyards)) {
          const cards = [...state.zones.graveyards[pid]];
          for (const cid of cards) {
            moveCardToZone(state, cid, 'exile', { events });
          }
        }
        events.push(`Scavenger Grounds sacrifices ${desert.card.name} and exiles all graveyards.`);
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
          applyCountersToPermanent(state, c, '+1/+1', 1, controllerId, events, cb);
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
        applyCountersToPermanent(state, sourceInst, 'acorn', 1, controllerId, events, cb);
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
        setInternalTag(selfCard, 'enduring_enchantment_only', '1');
        events.push(`Enduring Vitality returns to the battlefield as an enchantment (not a creature).`);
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
          applyCountersToPermanent(state, sourceInst, '+1/+1', count, controllerId, events, cb);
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
        const fodder = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter(
            (c): c is CardInstance =>
              Boolean(
                c &&
                  !isPhasedOut(c) &&
                  c.controllerId === controllerId &&
                  (isArtifact(c.card) || isCreature(c.card))
              )
          )
          .sort((a, b) => {
            const aRank = a.instanceId === stackItem.sourceInstanceId ? 3 : a.isToken ? 0 : 1;
            const bRank = b.instanceId === stackItem.sourceInstanceId ? 3 : b.isToken ? 0 : 1;
            return aRank - bRank || a.card.cmc - b.card.cmc;
          })[0];
        if (!fodder) {
          events.push('Ravenous Squirrel: no artifact or creature to sacrifice.');
          return true;
        }
        moveCardToZone(state, fodder.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl) =>
            cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
        });
        emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: fodder.instanceId, actorPlayerId: controllerId }, events);
        applyLifeDelta(state, controllerId, 1, events, cb);
        cb.drawCards(state, controllerId, 1, events);
        return true;
      }

      case 'scurry_oak_evolve': {
        // Evolve: Whenever another creature you control enters, if its power or toughness > Scurry Oak's, put a +1/+1 counter on Scurry Oak.
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        const tgtRef = stackItem.targets.find((t) => t.type === 'card');
        const entered = tgtRef && tgtRef.type === 'card' ? state.cards[tgtRef.instanceId] : undefined;
        if (!entered || entered.zone !== 'battlefield' || entered.instanceId === sourceInst.instanceId) return true;
        const selfPt = getEffectivePowerToughness(state, sourceInst.instanceId);
        const entPt = getEffectivePowerToughness(state, entered.instanceId);
        if (selfPt && entPt && (entPt.power > selfPt.power || entPt.toughness > selfPt.toughness)) {
          applyCountersToPermanent(state, sourceInst, '+1/+1', 1, controllerId, events, cb);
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
          if (!c || isPhasedOut(c) || c.controllerId !== controllerId || !isCreature(c.card)) continue;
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

      case 'echo_upkeep': {
        // Echo (Deranged Hermit): On your next upkeep after entering, pay echo cost or sacrifice it.
        if (!sourceInst || sourceInst.zone !== 'battlefield') return true;
        if (getInternalTagValue(sourceInst, 'echo_pending') !== '1') return true;
        removeInternalTag(sourceInst, 'echo_pending');
        const echoCostStr = parts[2] ?? '{3}{G}{G}';
        const cost = parseManaCost(echoCostStr);
        const paidDirect = payManaCost(controller.manaPool, cost);
        if (paidDirect) {
          controller.manaPool = paidDirect;
          events.push(`${controller.name} pays ${echoCostStr} for ${sourceInst.card.name}'s Echo.`);
          return true;
        }
        const plan = computeAutoTapPlan(state, controllerId, cost);
        if (plan) {
          applyDynamicAutoTapPlan(state, controller, plan.taps, events, cb);
          const after = payManaCost(controller.manaPool, cost);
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
          if (!c || isPhasedOut(c) || c.controllerId !== controllerId || !isCreature(c.card)) continue;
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
  if (
    scriptId.startsWith('static_tribal_anthem:') ||
    scriptId.startsWith('static_anthem_param:') ||
    scriptId.startsWith('static_debuff:') ||
    scriptId === 'no_max_hand_size' ||
    scriptId === 'control_magic' ||
    scriptId.startsWith('additional_cost:') ||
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
    const mv = Math.max(0, (stackItem.card?.cmc ?? sourceInst?.card.cmc ?? 1) - 1);
    executeDiscover(state, controllerId, mv, stackItem, events);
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
    executeProliferate(state, controllerId, 1, stackItem, events);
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
    executeCounterStackItem(state, controllerId, stackItem, filter, events);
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
      for (let i = 0; i < amt; i++) {
        const topId = state.zones.libraries[p.id]?.[0];
        if (!topId) break;
        moveCardToZone(state, topId, 'graveyard', { events });
      }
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
    const amt = Math.max(0, evaluateDynamicMetric(state, controllerId, amtSpec, stackItem));
    executeScopedDamage(state, controllerId, stackItem, tgt, amt, events, cb);
    return true;
  }

  // `bite:*`, `fight:*`
  if (scriptId.startsWith('bite:')) {
    executeFightOrBite(state, controllerId, stackItem, true, events, cb);
    return true;
  }
  if (scriptId.startsWith('fight:')) {
    executeFightOrBite(state, controllerId, stackItem, false, events, cb);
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
      c.tempGrantedKeywords = Array.from(new Set([...(c.tempGrantedKeywords ?? []), ...kws]));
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
      applyCountersToPermanent(state, c, counterType, amt, controllerId);
    }
    return true;
  }

  // `tap:*`, `untap:*`, `tap_or_untap:*`
  if (scriptId.startsWith('tap:') || scriptId.startsWith('untap:') || scriptId.startsWith('tap_or_untap:')) {
    const mode = scriptId.slice(0, scriptId.indexOf(':'));
    const tgt = scriptId.slice(scriptId.indexOf(':') + 1);
    const affected = collectAffectedPermanentsForScope(state, controllerId, stackItem, tgt, mode === 'tap');
    for (const c of affected) {
      if (mode === 'tap') c.tapped = true;
      else if (mode === 'untap') c.tapped = false;
      else c.tapped = !c.tapped;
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
    const [, gyOwner = 'your', cardTarget = 'creature', tapFlag = 'untapped'] = scriptId.split(':');
    const prefix = gyOwner === 'your' ? 'own_' : 'any_';
    executeReanimate(state, controllerId, stackItem, `${prefix}${cardTarget}`, 'any', tapFlag === 'tapped', 'battlefield', events, cb);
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
    const [, tgt = 'own_creature', , ctrl = 'owner', tapFlag = 'untapped'] = scriptId.split(':');
    const affected = collectAffectedPermanentsForScope(state, controllerId, stackItem, tgt, false);
    for (const c of affected) {
      executeBlinkPermanent(state, c, ctrl === 'your_control' ? controllerId : c.ownerId, tapFlag === 'tapped', events, cb);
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
    executeExplore(state, controllerId, affected[0] ?? sourceInst ?? null, count, stackItem, events);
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
        'own_creature',
        false
      );
      const valid =
        target && (!qualifier || qualifier === 'creature' || hasSubtype(target.card, qualifier));
      if (valid && target) {
        sourceInst.attachedTo = target.instanceId;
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

  // `modal:min=<m>:max=<M>:modes=<mode1|mode2|...>`
  if (scriptId.startsWith('modal:')) {
    const modesIdx = scriptId.indexOf(':modes=');
    if (modesIdx !== -1) {
      const minMatch = scriptId.match(/min=(\d+)/);
      const minChoices = minMatch ? Math.max(1, parseInt(minMatch[1], 10)) : 1;
      const modesList = scriptId.slice(modesIdx + ':modes='.length).split('|');
      const selectedIndices =
        stackItem.chosenModes && stackItem.chosenModes.length > 0
          ? stackItem.chosenModes
          : Array.from({ length: Math.min(minChoices, modesList.length) }, (_, idx) => idx);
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
      // Guard Zinnia Offspring: NEVER spend {2} unless an eligible creature spell/target actually exists!
      if (effList.trim() === 'v4:zinnia_offspring') {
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
  preferOpponent: boolean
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
    return state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c): c is CardInstance =>
        Boolean(c && matchesPermanentFilter(state, c, controllerId, stackItem.sourceInstanceId, s, stackItem.xValue))
      );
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
    optionalNoSelfHarm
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
  cb: DynamicRuntimeCallbacks
): void {
  if (amount <= 0) return;
  const s = scope.toLowerCase();

  if (s === 'each_opponent' || s === 'opponents') {
    for (const p of state.players) {
      if (p.id !== controllerId && !p.eliminated) {
        dealDamageToPlayer(state, stackItem.sourceInstanceId, controllerId, p, amount, events, cb);
      }
    }
    return;
  }
  if (s === 'each_player' || s === 'all_players') {
    for (const p of state.players) {
      if (!p.eliminated) {
        dealDamageToPlayer(state, stackItem.sourceInstanceId, controllerId, p, amount, events, cb);
      }
    }
    return;
  }
  if (s === 'self_player' || s === 'you' || s === 'self') {
    const selfP = state.players.find((p) => p.id === controllerId);
    if (selfP) dealDamageToPlayer(state, stackItem.sourceInstanceId, controllerId, selfP, amount, events, cb);
    return;
  }
  if (s === 'target_player' || s === 'that_player' || s === 'target_opponent' || s === 'its_controller') {
    const p = findTargetPlayer(state, stackItem.targets, controllerId, true);
    if (p) dealDamageToPlayer(state, stackItem.sourceInstanceId, controllerId, p, amount, events, cb);
    return;
  }
  if (s === 'each_creature' || s === 'all_creatures' || s === 'opp_creatures' || s === 'other_creatures') {
    for (const id of [...state.zones.battlefield]) {
      const c = state.cards[id];
      if (!c || isPhasedOut(c) || !isCreature(c.card)) continue;
      if (s === 'opp_creatures' && c.controllerId === controllerId) continue;
      if (s === 'other_creatures' && c.instanceId === stackItem.sourceInstanceId) continue;
      dealDamageToCreatureOrPlaneswalker(state, stackItem.sourceInstanceId, controllerId, c, amount, events, cb);
    }
    return;
  }
  if (s === 'target_creature' || s === 'target_creature_or_planeswalker') {
    const tgt = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, s, true);
    if (tgt) dealDamageToCreatureOrPlaneswalker(state, stackItem.sourceInstanceId, controllerId, tgt, amount, events, cb);
    return;
  }

  // `any` / `target_any`: prefer explicit card target, else explicit player target, else opponent
  for (const ref of stackItem.targets) {
    if (ref.type === 'card') {
      const c = state.cards[ref.instanceId];
      if (c && c.zone === 'battlefield' && canTargetPermanent(state, c.instanceId, controllerId)) {
        dealDamageToCreatureOrPlaneswalker(state, stackItem.sourceInstanceId, controllerId, c, amount, events, cb);
        return;
      }
    } else if (ref.type === 'player') {
      const p = state.players.find((pl) => pl.id === ref.playerId && !pl.eliminated);
      if (p) {
        dealDamageToPlayer(state, stackItem.sourceInstanceId, controllerId, p, amount, events, cb);
        return;
      }
    }
  }
  const fallbackOpp = findTargetPlayer(state, [], controllerId, true);
  if (fallbackOpp) {
    dealDamageToPlayer(state, stackItem.sourceInstanceId, controllerId, fallbackOpp, amount, events, cb);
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
): void {
  if (scope === 'self_card') {
    const self = state.cards[stackItem.sourceInstanceId];
    if (self && self.zone === 'battlefield') {
      const sacCtrl = self.controllerId;
      moveCardToZone(state, self.instanceId, 'graveyard', {
        events,
        onDied: (deadId, deadCtrl) =>
          cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
      });
      emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: self.instanceId, actorPlayerId: sacCtrl }, events);
    }
    return;
  }

  const players = resolvePlayersForScope(state, controllerId, scope, stackItem.targets);
  const ct = cardType.toLowerCase();
  const typeBranches = ct.split('_or_').filter(Boolean);
  const matchesSacType = (c: CardInstance, t: string): boolean =>
    t === 'permanent' ||
    ((t === 'nonland' || t === 'nonland_permanent') && !isLand(c.card)) ||
    (t === 'creature' && (isCreature(c.card) || Boolean(c.faceDown))) ||
    (t === 'nontoken_creature' && (isCreature(c.card) || Boolean(c.faceDown)) && !c.isToken) ||
    (t === 'artifact' && isArtifact(c.card)) ||
    (t === 'enchantment' && isEnchantment(c.card)) ||
    (t === 'land' && isLand(c.card)) ||
    (t === 'planeswalker' && isPlaneswalker(c.card)) ||
    hasSubtype(c.card, t, state, c.controllerId);

  for (const p of players) {
    let sacced = 0;
    for (const id of [...state.zones.battlefield]) {
      if (sacced >= count) break;
      const c = state.cards[id];
      if (!c || isPhasedOut(c) || c.controllerId !== p.id) continue;
      const match = typeBranches.some((part) => matchesSacType(c, part));
      if (match) {
        moveCardToZone(state, id, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl) =>
            cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
        });
        emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: id, actorPlayerId: p.id }, events);
        sacced++;
      }
    }
  }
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
      }
      events.push(`${stackItem.cardName} returns ${bounced.cardName} to its owner's hand.`);
    }
    return;
  }

  // Graveyard exile scopes (`gy_target`, `gy_opp`, `gy_all`, `target_card_from_a_graveyard`)
  if (mode === 'exile' && (f === 'gy_target' || f === 'gy_opp' || f === 'gy_all' || f.includes('graveyard'))) {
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
  const targets = collectAffectedPermanentsForScope(state, controllerId, stackItem, filter, true);

  for (const c of targets) {
    if (mode === 'destroy') {
      const kws = getEffectiveKeywords(state, c.instanceId);
      if (hasKeyword(kws, 'indestructible')) {
        events.push(`${c.card.name} is indestructible.`);
        continue;
      }
    }
    moveCardToZone(state, c.instanceId, dest, {
      events,
      onDied:
        mode === 'destroy'
          ? (deadId, deadCtrl) =>
              cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
          : undefined,
    });
  }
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
      for (const c of tap.bundle) player.manaPool[c] += 1;
    } else {
      player.manaPool[tap.color] += tap.amount;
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
  events: string[]
): void {
  const f = filter.toLowerCase();
  const isLoyaltyStackItem = (s: StackItem): boolean => {
    if (s.kind !== 'activated_ability') return false;
    if (s.card && isPlaneswalker(s.card)) return true;
    const src = state.cards[s.sourceInstanceId];
    return Boolean(src && isPlaneswalker(src.card));
  };
  const stackRef = stackItem.targets.find((t) => t.type === 'stack');
  let idx = -1;
  if (stackRef && stackRef.type === 'stack') {
    const found = state.stack.findIndex((s) => s.id === stackRef.stackItemId);
    if (found >= 0) {
      const cand = state.stack[found];
      if (f === 'loyalty_ability' && !isLoyaltyStackItem(cand)) {
        events.push(`${stackItem.cardName} cannot counter ${cand.cardName} (not a loyalty ability).`);
        return;
      }
      if (f === 'ability' && cand.kind === 'spell') {
        events.push(`${stackItem.cardName} cannot counter ${cand.cardName} (not an ability).`);
        return;
      }
      idx = found;
    }
  } else {
    for (let i = state.stack.length - 1; i >= 0; i--) {
      const s = state.stack[i];
      if (s.id === stackItem.id) continue;
      if (f === 'loyalty_ability') {
        if (!isLoyaltyStackItem(s)) continue;
      } else if (f === 'ability') {
        if (s.kind === 'spell') continue;
      } else {
        if (s.kind !== 'spell') continue;
      }
      if (f.includes('noncreature') && s.card && isCreature(s.card)) continue;
      if (f.includes('creature_spell') && s.card && !isCreature(s.card)) continue;
      idx = i;
      break;
    }
  }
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
        const remaining = payManaCost(spellOwner.manaPool, parseManaCost(`{${taxGeneric}}`), 0, 0);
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

  state.stack.splice(idx, 1);
  if (countered.kind === 'spell' && state.cards[countered.sourceInstanceId]) {
    moveCardToZone(state, countered.sourceInstanceId, 'graveyard', { events });
  }
  const msg = `${stackItem.cardName} counters ${countered.cardName}.`;
  events.push(msg);
  appendLog(state, 'cast', msg, { actorPlayerId: controllerId, cardName: countered.cardName });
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
  if (t === 'draw') cb.drawCards(state, controllerId, 1, events);
  else if (t === 'gain_life') applyLifeDelta(state, controllerId, 2, events, cb);
  else if (t === 'lose_life') applyLifeDelta(state, controllerId, -1, events, cb);
  else if (t === 'deal_damage') executeScopedDamage(state, controllerId, stackItem, 'target_any', 2, events, cb);
  else if (t === 'destroy') executeRemoval(state, controllerId, stackItem, 'destroy', 'target_creature', events, cb);
  else if (t === 'exile') executeRemoval(state, controllerId, stackItem, 'exile', 'target_creature', events, cb);
  else if (t === 'bounce') executeRemoval(state, controllerId, stackItem, 'bounce', 'target_nonland', events, cb);
  else if (t === 'create_token') {
    spawnDynamicTokens(
      state,
      controllerId,
      { count: 1, name: 'Soldier', power: 1, toughness: 1, colors: ['W'], typeLine: 'Token Creature — Soldier' },
      events,
      cb
    );
  } else if (t === 'add_counters') {
    const tgt = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'own_creature', false);
    if (tgt) applyCountersToPermanent(state, tgt, '+1/+1', 1, controllerId);
  } else if (t === 'pump_until_eot') {
    const tgt = findTargetPermanentForFilter(state, stackItem.targets, controllerId, stackItem.sourceInstanceId, 'own_creature', false);
    if (tgt) {
      tgt.tempPowerMod += 2;
      tgt.tempToughnessMod += 2;
    }
  } else if (t === 'ramp_basic_land') {
    executeTutor(state, controllerId, stackItem, 'basic_land', 'battlefield', true, 1, undefined, events, cb);
  }
}

function tryPayOptionalCost(
  state: GameState,
  controller: PlayerState,
  costSlug: string,
  stackItem: StackItem,
  events: string[],
  cb: DynamicRuntimeCallbacks
): boolean {
  const c = costSlug.trim().toLowerCase();
  const lifeMatch = c.match(/pay_(\d+)_life/);
  if (lifeMatch) {
    const cost = parseInt(lifeMatch[1], 10);
    if (controller.life > cost) {
      controller.life -= cost;
      recordTurnLifeChange(state, controller.id, -cost);
      return true;
    }
    return false;
  }

  // Real mana cost payment: `mana_{4}`, `pay_{2}`, `pay_2`, `pay_{1}{u}`, `{2}`
  const manaBraceMatch = costSlug.match(/(?:mana_|pay_)?((?:\{[0-9WUBRGCX/P]+\})+)/i);
  const manaNumMatch = !manaBraceMatch ? c.match(/^(?:mana|pay)_(\d+)$/) : null;
  if (manaBraceMatch || manaNumMatch) {
    const manaStr = manaBraceMatch ? manaBraceMatch[1] : `{${manaNumMatch![1]}}`;
    const parsed = parseManaCost(manaStr);
    const remaining = payManaCost(controller.manaPool, parsed, 0, 0);
    if (!remaining) {
      return false;
    }
    controller.manaPool = remaining;
    return true;
  }

  if (c.includes('discard')) {
    const hand = state.zones.hands[controller.id] ?? [];
    if (hand.length > 0) {
      const discId = hand[hand.length - 1];
      moveCardToZone(state, discId, 'graveyard', { events });
      emitTrigger(cb, state, 'discard', { sourceInstanceId: discId, actorPlayerId: controller.id }, events);
      return true;
    }
    return false;
  }
  if (c.includes('sacrifice')) {
    const sacFood = c.includes('food');
    const sacTreasure = c.includes('treasure');
    const sacCreature = c.includes('creature');
    const sacArtifact = c.includes('artifact');
    const sacLand = c.includes('land');
    const own = state.zones.battlefield
      .map((id) => state.cards[id])
      .find((card) => {
        if (!card || isPhasedOut(card) || card.controllerId !== controller.id) return false;
        if (card.instanceId === stackItem.sourceInstanceId) return false;
        if (sacFood) return hasSubtype(card.card, 'food', state, controller.id);
        if (sacTreasure) return hasSubtype(card.card, 'treasure', state, controller.id);
        if (sacCreature) return isCreature(card.card);
        if (sacArtifact) return isArtifact(card.card);
        if (sacLand) return isLand(card.card);
        return true;
      });
    if (own) {
      moveCardToZone(state, own.instanceId, 'graveyard', {
        events,
        onDied: (deadId, deadCtrl) =>
          cb.fireTrigger(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
      });
      emitTrigger(cb, state, 'sacrifice', { sourceInstanceId: own.instanceId, actorPlayerId: controller.id }, events);
      return true;
    }
    return false;
  }
  // Fail-closed: unrecognized optional cost MUST NOT grant free effects!
  return false;
}
