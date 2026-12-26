import type { AutomationTier, CardData, ManaColor } from './card';

export type ZoneType =
  | 'library'
  | 'hand'
  | 'battlefield'
  | 'graveyard'
  | 'exile'
  | 'command'
  | 'stack';

export type Phase =
  | 'beginning'
  | 'precombat_main'
  | 'combat'
  | 'postcombat_main'
  | 'ending';

export type Step =
  | 'untap'
  | 'upkeep'
  | 'draw'
  | 'precombat_main'
  | 'beginning_of_combat'
  | 'declare_attackers'
  | 'declare_blockers'
  | 'first_strike_damage'
  | 'combat_damage'
  | 'end_of_combat'
  | 'postcombat_main'
  | 'end_step'
  | 'cleanup';

export type RulesMode = 'auto' | 'full_manual';
export type BotDifficulty = 'casual' | 'standard' | 'competitive';
export type DayNightState = 'day' | 'night' | null;

/** Internal CR 608.2h Last Known Information snapshot captured right before leaving the battlefield. */
export interface CardLastKnownInfo {
  power: number;
  toughness: number;
  manaValue: number;
  isCreature: boolean;
  isLand: boolean;
  isLegendary: boolean;
  activeFaceIndex: number;
  controllerId: string;
  counters?: Record<string, number>;
  keywords?: string[];
  etbSeq?: string;
}

/** Runtime instance of a card (or token) inside an active game. */
export interface CardInstance {
  instanceId: string;
  card: CardData;
  ownerId: string;
  controllerId: string;
  zone: ZoneType;
  tapped: boolean;
  summoningSick: boolean;
  damageMarked: number;
  counters: Record<string, number>;
  powerMod: number;
  toughnessMod: number;
  tempPowerMod: number;
  tempToughnessMod: number;
  /** Target permanent instanceId OR playerId (for Curses / player-enchanting Auras). */
  attachedTo?: string;
  isCommander: boolean;
  isToken: boolean;
  customGroup?: string;
  automationTier: AutomationTier;
  grantedKeywords: string[];
  tempGrantedKeywords?: string[];
  /** Explicitly removed keywords (strips printed, DFC-face, static, and granted keywords). */
  removedKeywords?: string[];
  faceDown?: boolean;
  activeFaceIndex?: number;
  enteredBattlefieldTurn?: number;
  cantUntapNextUntap?: boolean;
  /** Engine-internal tag storage (`__phased_out:...`, `__goaded_by:...`). Do NOT store user labels here. */
  notes?: string;
  /** User-facing freeform label/annotation (e.g. "Named: Faeries", "Goaded", "Ring-bearer"). */
  note?: string;
  /** Manual Layer 7b base power override (animates non-creatures when paired with baseToughnessOverride). */
  basePowerOverride?: number;
  /** Manual Layer 7b base toughness override. */
  baseToughnessOverride?: number;
  /** Synced with `__phased_out` internal tag for CR 702.26 phasing compatibility. */
  phasedOut?: boolean;
  /** Publicly visible to all players even while in hand, library, or face-down. */
  revealedToAll?: boolean;
  /** Privately visible to these specific playerIds (e.g. face-down exile, face-down battlefield, private reveal). */
  visibleToPlayerIds?: string[];
  /**
   * Known/revealed hand or library card memory (MTG Arena style):
   * `['all']` when publicly known to the table, or specific viewer playerIds.
   * Automatically cleared whenever the card leaves `hand` / `library` or the library is shuffled.
   */
  revealedTo?: string[];
  /** Internal CR 608.2h Last Known Information snapshot from the last battlefield departure (cleared on entering BF/hand/library). */
  lastKnownInfo?: CardLastKnownInfo;
}

export type TargetRef =
  | { type: 'card'; instanceId: string }
  | { type: 'player'; playerId: string }
  | { type: 'stack'; stackItemId: string };

export interface ManaPool {
  W: number;
  U: number;
  B: number;
  R: number;
  G: number;
  C: number;
}

export type TriggerCondition =
  | 'etb'
  | 'dies'
  | 'leaves_battlefield'
  | 'attacks'
  | 'deals_combat_damage_to_player'
  | 'upkeep'
  | 'end_step'
  | 'cast_spell'
  | 'landfall'
  | 'draw_card'
  | 'gain_life'
  | 'beginning_of_combat'
  | 'draw_step'
  | 'sacrifice'
  | 'discard'
  | 'becomes_target'
  | 'tap_for_mana'
  | 'counters_put'
  | 'lose_life'
  | 'precombat_main'
  | 'postcombat_main';

export type CompiledEffectAction =
  | { type: 'draw'; amount: number; target?: 'self' | 'each_player' | 'target_player' }
  | { type: 'gain_life'; amount: number; target?: 'self' | 'each_player' | 'target_player' }
  | { type: 'lose_life'; amount: number; target: 'self' | 'each_opponent' | 'each_player' | 'target_player' }
  | {
      type: 'deal_damage';
      amount: number;
      target: 'any' | 'creature' | 'player' | 'each_opponent' | 'each_creature' | 'each_player';
    }
  | {
      type: 'destroy';
      target:
        | 'target_creature'
        | 'target_artifact'
        | 'target_enchantment'
        | 'target_permanent'
        | 'target_nonland_permanent'
        | 'all_creatures'
        | 'all_artifacts'
        | 'all_enchantments'
        | 'all_nonland_permanents';
    }
  | {
      type: 'exile';
      target:
        | 'target_creature'
        | 'target_permanent'
        | 'target_nonland_permanent'
        | 'target_graveyard_card'
        | 'all_creatures';
    }
  | {
      type: 'bounce';
      target:
        | 'target_creature'
        | 'target_nonland_permanent'
        | 'target_permanent'
        | 'all_nonland_permanents_opponents';
    }
  | { type: 'counter_spell'; target: 'target_spell' | 'target_noncreature_spell' }
  | { type: 'add_mana'; colors: ManaColor[]; amount: number; anyColor?: boolean }
  | { type: 'ramp_basic_land'; count: number; tapped: boolean; toZone: 'battlefield' | 'hand' }
  | {
      type: 'search_library';
      filter: 'any' | 'basic_land' | 'land' | 'creature' | 'instant_or_sorcery' | 'artifact' | 'enchantment';
      toZone: 'hand' | 'battlefield' | 'top_of_library';
      tapped?: boolean;
      reveal?: boolean;
    }
  | {
      type: 'create_token';
      count: number;
      name: string;
      power: number;
      toughness: number;
      colors: ManaColor[];
      typeLine: string;
      keywords?: string[];
      tapped?: boolean;
    }
  | {
      type: 'add_counters';
      counterType: string;
      amount: number;
      target: 'self' | 'target_creature' | 'all_own_creatures';
    }
  | {
      type: 'pump_until_eot';
      power: number;
      toughness: number;
      keywords?: string[];
      target: 'self' | 'target_creature' | 'all_own_creatures';
    }
  | { type: 'scry'; amount: number }
  | { type: 'surveil'; amount: number }
  | { type: 'mill'; amount: number; target: 'self' | 'target_player' | 'each_opponent' }
  | { type: 'discard'; amount: number; target: 'self' | 'target_player' | 'each_opponent' }
  | { type: 'reanimate'; target: 'own_graveyard_creature' | 'any_graveyard_creature'; tapped?: boolean }
  | { type: 'tap_or_untap'; mode: 'tap' | 'untap'; target: 'self' | 'target_permanent' | 'target_creature' }
  | {
      type: 'sacrifice';
      cardType: 'creature' | 'permanent' | 'artifact' | 'land';
      count: number;
      target: 'self' | 'each_opponent' | 'target_player';
    }
  | { type: 'equip'; cost: string; powerMod?: number; toughnessMod?: number; keywords?: string[] }
  | {
      type: 'static_anthem';
      powerMod: number;
      toughnessMod: number;
      keywords?: string[];
      scope: 'own_creatures' | 'other_own_creatures' | 'equipped_or_enchanted';
    }
  | { type: 'extra_land_drop'; amount: number }
  | { type: 'scripted_handler'; scriptId: string }
  | { type: 'manual_fallback'; oracleText: string };

/** Output of the Oracle-text auto-compiler or scripted staple registry for a card. */
export interface CompiledCardEffect {
  id: string;
  timing: 'spell_resolution' | 'activated' | 'triggered' | 'static' | 'mana_ability';
  trigger?: TriggerCondition;
  activationCost?: {
    mana?: string;
    tap?: boolean;
    sacrificeSelf?: boolean;
    life?: number;
    discard?: number;
  };
  actions: CompiledEffectAction[];
  description: string;
  tier: AutomationTier;
}

export interface StackItem {
  id: string;
  kind: 'spell' | 'activated_ability' | 'triggered_ability';
  sourceInstanceId: string;
  controllerId: string;
  cardName: string;
  card?: CardData;
  abilityText?: string;
  targets: TargetRef[];
  chosenModes?: number[];
  xValue?: number;
  manaPaid?: Partial<ManaPool>;
  automationTier: AutomationTier;
  compiledEffects?: CompiledCardEffect[];
  requiresManualResolution?: boolean;
  /** True for spell/ability copies (a permanent spell copy resolves into a Token on the battlefield per CR 707.10f). */
  isCopy?: boolean;
  createdAtTurn: number;
}

export interface CombatAttacker {
  attackerId: string;
  defendingPlayerId: string;
  defendingPlaneswalkerId?: string;
  blockerIds: string[];
  blocked: boolean;
}

export interface CombatBlocker {
  blockerId: string;
  blockingAttackerId: string;
}

export interface CombatState {
  active: boolean;
  attackers: CombatAttacker[];
  blockers: CombatBlocker[];
  damageAssigned: boolean;
}

export type EliminationReason =
  | 'life'
  | 'commander_damage'
  | 'poison'
  | 'deck_out'
  | 'concede'
  | 'effect';

export interface EmblemEntry {
  id: string;
  name: string;
  text: string;
  sourceCardName?: string;
}

export interface PlayerState {
  id: string;
  uid: string;
  name: string;
  isBot: boolean;
  botDifficulty?: BotDifficulty;
  seatIndex: number;
  deckId?: string;
  deckName?: string;
  life: number;
  poison: number;
  /** Additional player counters (energy, experience, rad, ticket, speed, storm, or custom counters). */
  playerCounters?: Record<string, number>;
  /** Emblems owned/controlled by this player in the Command Zone. */
  emblems?: EmblemEntry[];
  /** Combat damage taken from each opposing commander, keyed by commander instanceId. */
  commanderDamageTaken: Record<string, number>;
  /** Additional generic mana tax owed when casting from command zone (0, 2, 4, ...), keyed by commander instanceId. */
  commanderTax: Record<string, number>;
  manaPool: ManaPool;
  landPlaysRemaining: number;
  landPlaysPerTurn?: number;
  mulliganCount: number;
  hasKeptHand: boolean;
  eliminated: boolean;
  eliminatedReason?: EliminationReason;
  eliminationOrder?: number;
  commanders: string[];
  autoPass: boolean;
  holdFullControl: boolean;
  /** Opt-in MTG Arena-style manual ordering when 2+ simultaneous triggered abilities enter the stack. */
  manualTriggerOrdering?: boolean;
  /** Opt-in MTG Arena-style manual combat damage assignment when an attacker is blocked by 2+ creatures. */
  manualCombatDamageAssignment?: boolean;
  cardsCastThisGame: Record<string, number>;
  cardsCastThisTurn?: number;
  /** Instance IDs of spells cast by this player during the current turn (reset at the start of every turn). */
  castSpellIdsThisTurn?: string[];
  /** Number of spells cast by this player this turn (synced with `cardsCastThisTurn`). */
  spellsCastThisTurn?: number;
  /** Number of creatures that died under this player's control this turn. */
  creaturesDiedThisTurn?: number;
  /** Total life gained by this player this turn. */
  lifeGainedThisTurn?: number;
  /** Total life lost by this player this turn (including combat damage, noncombat damage, and life payments). */
  lifeLostThisTurn?: number;
  /** Number of lands played by this player this turn. */
  landsPlayedThisTurn?: number;
  deckCardNames?: string[];
}

export interface GameSettings {
  startingLife: number;
  commanderDamageThreshold: number;
  poisonThreshold: number;
  freeFirstMulligan: boolean;
  allowUndo: boolean;
  softLegalityWarnings: boolean;
  format: 'commander';
  /** 'auto' enforces hybrid CR automation; 'full_manual' bypasses restrictions/triggers for pure tabletop play. */
  rulesMode?: RulesMode;
}

export interface GameMarkers {
  monarchPlayerId?: string | null;
  initiativePlayerId?: string | null;
  dayNight?: DayNightState;
  ringLevelByPlayer?: Record<string, number>;
  citysBlessingByPlayer?: Record<string, boolean>;
  dungeonRoomByPlayer?: Record<string, string>;
}

export interface PeekSession {
  id: string;
  viewerPlayerId: string;
  targetPlayerId: string;
  zone: 'library' | 'hand' | 'exile';
  /** Redacted to [] in publicState unless revealToAll is true. */
  cardInstanceIds: string[];
  count: number;
  from?: 'top' | 'bottom';
  revealToAll?: boolean;
  createdAtSequence: number;
}

export type GameLogCategory =
  | 'system'
  | 'turn'
  | 'cast'
  | 'ability'
  | 'combat'
  | 'damage'
  | 'zone'
  | 'manual'
  | 'chat'
  | 'undo';

export interface GameLogEntry {
  id: string;
  turn: number;
  phase: Phase;
  step: Step;
  timestamp: string;
  category: GameLogCategory;
  actorPlayerId?: string;
  message: string;
  cardName?: string;
  instanceId?: string;
  isManualOverride?: boolean;
}

export type PendingChoiceKind =
  | 'targeting'
  | 'modal'
  | 'scry'
  | 'discard'
  | 'tutor'
  | 'undo_approval'
  | 'manual_resolve'
  | 'mulligan_bottom'
  | 'commander_zone_replacement';

export interface PendingChoiceOption {
  id: string;
  label: string;
  description?: string;
  target?: TargetRef;
  instanceId?: string;
}

export interface PendingChoice {
  id: string;
  kind: PendingChoiceKind;
  playerId: string;
  prompt: string;
  sourceInstanceId?: string;
  stackItemId?: string;
  cardName?: string;
  minSelections: number;
  maxSelections: number;
  options: PendingChoiceOption[];
  candidateInstanceIds?: string[];
  undoRequest?: {
    requestedByPlayerId: string;
    targetSequence: number;
    reason?: string;
    approvals: Record<string, boolean>;
  };
  oracleText?: string;
  /** True when a tutor choice must reveal the chosen card to all players (e.g. Worldly Tutor, Cultivate). */
  revealTutoredCard?: boolean;
  /** Simultaneous trigger stack item IDs deferred until this PendingChoice resolves (CR 601.2c -> 603.3). */
  deferredTriggerOrderIds?: string[];
}

/** Pending MTG Arena-style APNAP simultaneous trigger ordering prompt. */
export interface PendingTriggerOrder {
  id: string;
  controllerId: string;
  /** Simultaneous triggers controlled by `controllerId` in default APNAP order (index 0 = bottom / resolves last, last index = top / resolves first). */
  items: StackItem[];
  /** Remaining simultaneous triggers waiting in APNAP order behind this controller's batch. */
  remainingQueue?: StackItem[];
}

/** Engine-computed blocker combat damage metadata for the multi-blocker assignment UI. */
export interface CombatDamageBlockerInfo {
  blockerId: string;
  cardName: string;
  power: number;
  toughness: number;
  damageMarked: number;
  remainingToughness: number;
  /** Minimum damage required for lethal damage (1 if attacker has Deathtouch and remainingToughness > 0, else max(0, remainingToughness)). */
  lethalNeeded: number;
  keywords: string[];
}

/** A single attacker's combat damage assignment payload submitted by `ASSIGN_COMBAT_DAMAGE`. */
export interface CombatDamageAssignment {
  attackerId: string;
  blockerOrder: string[];
  blockerDamage: Record<string, number>;
  trampleOverflow?: number;
}

/** Engine-computed multi-blocked attacker info for the combat damage assignment UI. */
export interface PendingAttackerDamageInfo {
  attackerId: string;
  cardName: string;
  power: number;
  toughness: number;
  hasTrample: boolean;
  hasDeathtouch: boolean;
  hasFirstStrike: boolean;
  hasDoubleStrike: boolean;
  hasLifelink: boolean;
  defendingPlayerId: string;
  defendingPlayerName: string;
  defendingPlaneswalkerId?: string;
  defendingPlaneswalkerName?: string;
  blockers: CombatDamageBlockerInfo[];
  /** Engine-computed legal default assignment for this attacker. */
  defaultAssignment: CombatDamageAssignment;
}

/** Pending MTG Arena-style multi-blocker combat damage assignment prompt. */
export interface PendingDamageAssignment {
  id: string;
  playerId: string;
  isFirstStrikeStep: boolean;
  attackers: PendingAttackerDamageInfo[];
}

/** Deterministic per-turn telemetry counters (reset cleanly at the start of every turn). */
export interface TurnStats {
  /** Total spells cast by ALL players this turn (exact Storm count per CR 702.40). */
  spellsCastThisTurn: number;
  /** Total creatures that died across ALL players this turn (CR 700.4). */
  creaturesDiedThisTurn: number;
  /** Creatures that died under each player's control this turn. */
  creaturesDiedByPlayer: Record<string, number>;
  /** Total life gained by each player this turn. */
  lifeGainedByPlayer: Record<string, number>;
  /** Total life lost by each player this turn. */
  lifeLostByPlayer: Record<string, number>;
  /** Number of lands played by each player this turn. */
  landsPlayedByPlayer: Record<string, number>;
}

export interface GameStateSnapshot {
  sequence: number;
  turnNumber: number;
  activePlayerId: string;
  label: string;
  serializedState: string;
}

/**
 * Complete deterministic game state managed by the pure TypeScript rules engine.
 *
 * Zone ordering conventions:
 * - `zones.libraries[playerId]`: index 0 is the TOP of the library.
 * - `zones.graveyards[playerId]`: last element is the TOP of the graveyard.
 * - `stack`: last element is the TOP of the stack (LIFO).
 */
export interface GameState {
  gameId: string;
  roomId?: string;
  format: 'commander';
  settings: GameSettings;
  status: 'mulligan' | 'playing' | 'finished';
  turnNumber: number;
  activePlayerIndex: number;
  priorityPlayerIndex: number;
  passedPriorityPlayerIds: string[];
  phase: Phase;
  step: Step;
  players: PlayerState[];
  cards: Record<string, CardInstance>;
  zones: {
    libraries: Record<string, string[]>;
    hands: Record<string, string[]>;
    battlefield: string[];
    graveyards: Record<string, string[]>;
    exile: string[];
    command: Record<string, string[]>;
  };
  stack: StackItem[];
  combat: CombatState;
  pendingChoice: PendingChoice | null;
  /** Pending opt-in APNAP ordering of 2+ simultaneous triggered abilities controlled by one player. */
  pendingTriggerOrder?: PendingTriggerOrder;
  /** Pending opt-in combat damage assignment for attacker(s) blocked by 2+ creatures. */
  pendingDamageAssignment?: PendingDamageAssignment;
  /** Deterministic per-turn telemetry counters (Storm count, creatures died, life gained/lost, lands played). */
  turnStats?: TurnStats;
  log: GameLogEntry[];
  rngSeed: number;
  actionSequence: number;
  winnerId?: string;
  winnerIds?: string[];
  startedAt: string;
  completedAt?: string;
  undoHistory?: GameStateSnapshot[];
  /** Synced with `markers.monarchPlayerId` for mechanics.ts compatibility. */
  monarchPlayerId?: string | null;
  /** Shared tabletop game markers (Monarch, Initiative, Day/Night, Ring level, City's Blessing, Dungeon room). */
  markers?: GameMarkers;
  /** Active non-blocking private or public peek sessions over library, hand, or exile. */
  activePeeks?: PeekSession[];
  /** FIFO queue of playerIds scheduled to take extra turns before normal turn order resumes. */
  extraTurnQueue?: string[];
  /** Number of creatures that died during the current turn (Morbid / Purple Worm, reset every turn). */
  creaturesDiedThisTurn?: number;
}

/** Full discriminated union of standard gameplay, Commander, undo, and Tabletop Assist actions. */
export type GameAction =
  // Mulligan
  | { type: 'KEEP_HAND'; playerId: string; bottomInstanceIds?: string[] }
  | { type: 'TAKE_MULLIGAN'; playerId: string }

  // Core Gameplay & Commander
  | { type: 'PLAY_LAND'; playerId: string; instanceId: string }
  | {
      type: 'CAST_SPELL';
      playerId: string;
      instanceId: string;
      targets?: TargetRef[];
      chosenModes?: number[];
      xValue?: number;
      fromZone?: ZoneType;
    }
  | {
      type: 'ACTIVATE_ABILITY';
      playerId: string;
      instanceId: string;
      effectId?: string;
      abilityIndex?: number;
      targets?: TargetRef[];
      manaColorChoice?: ManaColor;
      xValue?: number;
    }
  | {
      type: 'TAP_FOR_MANA';
      playerId: string;
      instanceId: string;
      color?: ManaColor;
    }

  // Priority & Turn Control
  | { type: 'PASS_PRIORITY'; playerId: string }
  | { type: 'TOGGLE_AUTO_PASS'; playerId: string; enabled?: boolean }
  | { type: 'TOGGLE_FULL_CONTROL'; playerId: string; enabled?: boolean }
  | {
      type: 'SET_PLAYER_PREFERENCES';
      playerId: string;
      manualTriggerOrdering?: boolean;
      manualCombatDamageAssignment?: boolean;
    }
  | { type: 'ADVANCE_STEP'; playerId: string }

  // Simultaneous Trigger Ordering & Multi-Blocker Combat Damage Assignment
  | {
      type: 'ORDER_TRIGGERS';
      playerId: string;
      /** Bottom-to-top stack order: index 0 resolves LAST (bottom), last index resolves FIRST (top). */
      orderedItemIds: string[];
      /** Optional fallback to immediately commit default APNAP order. */
      autoOrder?: boolean;
    }
  | {
      type: 'ASSIGN_COMBAT_DAMAGE';
      playerId: string;
      assignments: CombatDamageAssignment[];
      /** Optional fallback to immediately commit engine default damage assignments. */
      useDefault?: boolean;
    }

  // Combat
  | {
      type: 'DECLARE_ATTACKERS';
      playerId: string;
      attackers: Array<{
        attackerId: string;
        defendingPlayerId: string;
        defendingPlaneswalkerId?: string;
      }>;
    }
  | {
      type: 'DECLARE_BLOCKERS';
      playerId: string;
      blockers: Array<{
        blockerId: string;
        blockingAttackerId: string;
      }>;
    }

  // Choices & Prompts (targeting, modal, scry, discard, tutor, commander replacement, manual_resolve)
  | {
      type: 'RESOLVE_CHOICE';
      playerId: string;
      choiceId: string;
      selectedIds?: string[];
      scryBottomIds?: string[];
      scryTopOrderIds?: string[];
      approved?: boolean;
      customData?: Record<string, unknown>;
    }

  // Undo & Concede & Chat & Presence
  | { type: 'REQUEST_UNDO'; playerId: string; targetSequence?: number; reason?: string }
  | { type: 'RESPOND_UNDO'; playerId: string; choiceId: string; approved: boolean }
  | { type: 'CONCEDE'; playerId: string }
  | { type: 'SEND_CHAT'; playerId: string; message: string }
  | {
      type: 'SYSTEM_PLAYER_PRESENCE';
      playerId: string;
      targetPlayerId: string;
      playerName?: string;
      status: 'left' | 'rejoined';
    }

  // Tabletop Assist & Full-Manual Tabletop Actions
  | { type: 'MANUAL_ADJUST_LIFE'; playerId: string; targetPlayerId: string; delta?: number; setLife?: number }
  | { type: 'MANUAL_ADJUST_POISON'; playerId: string; targetPlayerId: string; delta: number }
  | {
      type: 'MANUAL_ADJUST_COMMANDER_DAMAGE';
      playerId: string;
      targetPlayerId: string;
      commanderInstanceId: string;
      delta: number;
    }
  | { type: 'MANUAL_DRAW'; playerId: string; targetPlayerId?: string; count: number }
  | { type: 'MANUAL_MILL'; playerId: string; targetPlayerId?: string; count: number }
  | {
      type: 'MANUAL_MOVE_CARD';
      playerId: string;
      instanceId: string;
      toZone: ZoneType;
      toOwnerId?: string;
      position?: 'top' | 'bottom' | number;
      faceDown?: boolean;
      tapped?: boolean;
      activeFaceIndex?: number;
      keepCounters?: boolean;
    }
  | { type: 'MANUAL_TOGGLE_TAP'; playerId: string; instanceId: string; tapped?: boolean }
  | {
      type: 'MANUAL_ADD_COUNTER';
      playerId: string;
      instanceId: string;
      counterType: string;
      delta?: number;
      setAmount?: number;
    }
  | {
      type: 'MANUAL_MODIFY_PT';
      playerId: string;
      instanceId: string;
      powerDelta?: number;
      toughnessDelta?: number;
      untilEndOfTurn?: boolean;
      reset?: boolean;
      switchPT?: boolean;
    }
  | {
      type: 'MANUAL_CREATE_TOKEN';
      playerId: string;
      controllerId?: string;
      name: string;
      power: number;
      toughness: number;
      colors: ManaColor[];
      typeLine?: string;
      keywords?: string[];
      oracleText?: string;
      counters?: Record<string, number>;
      count?: number;
      tapped?: boolean;
    }
  | { type: 'MANUAL_SHUFFLE_LIBRARY'; playerId: string; targetPlayerId?: string }
  | {
      type: 'MANUAL_RESOLVE_TOP_STACK';
      playerId: string;
      mode: 'resolve' | 'counter' | 'exile' | 'to_hand' | 'to_library_top' | 'to_library_bottom';
      stackItemId?: string;
    }
  | {
      type: 'SET_CUSTOM_GROUP';
      playerId: string;
      instanceId: string;
      customGroup: string | null;
    }
  | { type: 'UNTAP_ALL'; playerId: string; targetPlayerId?: string }

  // Extended Full-Manual Tabletop Primitives (100% MTG Card Feature Coverage)
  | { type: 'MANUAL_TOGGLE_DFC_FACE'; playerId: string; instanceId: string; faceIndex?: number }
  | {
      type: 'MANUAL_TOGGLE_FACE_DOWN';
      playerId: string;
      instanceId: string;
      faceDown?: boolean;
      visibleToPlayerIds?: string[];
    }
  | {
      type: 'MANUAL_ATTACH_CARD';
      playerId: string;
      instanceId: string;
      /** Target permanent instanceId OR playerId (for Curses), or null to detach. */
      targetId: string | null;
    }
  | {
      type: 'MANUAL_TOGGLE_PHASE_OUT';
      playerId: string;
      instanceId?: string;
      /** Optional: phase out/in all battlefield permanents controlled by targetPlayerId (Teferi's Protection). */
      targetPlayerId?: string;
      phasedOut?: boolean;
    }
  | {
      type: 'MANUAL_CLONE_PERMANENT';
      playerId: string;
      /** Battlefield/existing card to create token copy(ies) of. */
      instanceId?: string;
      /** Stack item to copy onto the stack (Ivy, Fork, Storm, Lithoform Engine). */
      stackItemId?: string;
      controllerId?: string;
      count?: number;
      tapped?: boolean;
      basePowerOverride?: number;
      baseToughnessOverride?: number;
      makeNonLegendary?: boolean;
    }
  | {
      type: 'MANUAL_MODIFY_KEYWORDS';
      playerId: string;
      instanceId: string;
      mode: 'add' | 'remove' | 'clear_overrides';
      keyword?: string;
      untilEndOfTurn?: boolean;
    }
  | {
      type: 'MANUAL_SET_BASE_PT';
      playerId: string;
      instanceId: string;
      /** Pass null for both to clear override back to printed stats. */
      power: number | null;
      toughness: number | null;
    }
  | {
      type: 'MANUAL_MODIFY_CHARACTERISTICS';
      playerId: string;
      instanceId: string;
      /** Set explicit colors (`[]` = colorless), or `null` to clear color override. */
      colors?: ManaColor[] | null;
      /** Add color(s) in addition to the permanent's current effective colors. */
      addColors?: ManaColor[];
      /** Set full replacement type line, or `null` to clear. */
      typeLineOverride?: string | null;
      /** Add card type(s) or subtype(s) in addition to existing types (e.g. ["Artifact"], ["Pirate"], ["Food"]). */
      addTypes?: string[];
      /** Remove card type(s) or subtype(s) (e.g. ["Creature"]). */
      removeTypes?: string[];
      /** Set/clear "loses all abilities" override (`true` = loses all abilities, `false`/`null` = clear). */
      abilitiesRemoved?: boolean | null;
      /** Optional atomic base power override (e.g. Darksteel Mutation 0/1, Oko 3/3 Elk). Pass `null` to clear. */
      basePower?: number | null;
      /** Optional atomic base toughness override. Pass `null` to clear. */
      baseToughness?: number | null;
      /** Optional atomic keywords to grant alongside this transformation (e.g. ["Indestructible"]). */
      grantKeywords?: string[];
      /** When true, overrides applied by this action expire automatically after the current turn. */
      untilEndOfTurn?: boolean;
      /** Clear all manual color, type, and ability-loss overrides on this permanent. */
      reset?: boolean;
    }
  | {
      type: 'MANUAL_SET_DAMAGE';
      playerId: string;
      instanceId: string;
      amount?: number;
      delta?: number;
    }
  | {
      type: 'MANUAL_SET_NOTE';
      playerId: string;
      instanceId: string;
      note: string | null;
    }
  | {
      type: 'MANUAL_ADJUST_MANA';
      playerId: string;
      targetPlayerId?: string;
      color?: ManaColor;
      delta?: number;
      mana?: Partial<ManaPool>;
      clear?: boolean;
    }
  | {
      type: 'MANUAL_ADJUST_COMMANDER_TAX';
      playerId: string;
      targetPlayerId: string;
      commanderInstanceId: string;
      delta?: number;
      setAmount?: number;
    }
  | {
      type: 'MANUAL_ADJUST_PLAYER_COUNTER';
      playerId: string;
      targetPlayerId: string;
      counterType: string;
      delta?: number;
      setAmount?: number;
    }
  | {
      type: 'MANUAL_SET_GAME_MARKER';
      playerId: string;
      marker:
        | 'monarch'
        | 'initiative'
        | 'day_night'
        | 'ring_level'
        | 'citys_blessing'
        | 'dungeon_room'
        | 'add_emblem'
        | 'remove_emblem';
      targetPlayerId?: string | null;
      dayNight?: DayNightState;
      ringLevel?: number;
      citysBlessing?: boolean;
      dungeonRoom?: string | null;
      emblem?: { id?: string; name: string; text: string; sourceCardName?: string };
      emblemId?: string;
    }
  | {
      type: 'MANUAL_REVEAL_CARDS';
      playerId: string;
      instanceIds?: string[];
      targetPlayerId?: string;
      revealHand?: boolean;
      revealTopLibrary?: number;
      toPlayers?: 'all' | string[];
      hide?: boolean;
    }
  | {
      type: 'MANUAL_PEEK_LIBRARY';
      playerId: string;
      targetPlayerId: string;
      zone?: 'library' | 'hand' | 'exile';
      count: number | 'all';
      from?: 'top' | 'bottom';
      revealToAll?: boolean;
    }
  | {
      type: 'MANUAL_CLOSE_PEEK';
      playerId: string;
      peekId?: string;
      shuffleAfter?: boolean;
    }
  | {
      type: 'MANUAL_ROLL_DIE';
      playerId: string;
      sides: number;
      count?: number;
      kind?: 'standard' | 'planar';
      reason?: string;
    }
  | {
      type: 'MANUAL_FLIP_COIN';
      playerId: string;
      count?: number;
      called?: 'heads' | 'tails';
      reason?: string;
    }
  | {
      type: 'MANUAL_SET_STEP';
      playerId: string;
      step: Step;
      activePlayerId?: string;
      priorityPlayerId?: string;
      clearManaPools?: boolean;
    }
  | {
      type: 'MANUAL_PASS_TURN';
      playerId: string;
      nextActivePlayerId?: string;
      extraTurn?: boolean;
      queueExtraTurnOnly?: boolean;
      keepMana?: boolean;
      untapActiveBoard?: boolean;
    }
  | {
      type: 'MANUAL_TOGGLE_CANT_UNTAP';
      playerId: string;
      instanceId: string;
      cantUntap?: boolean;
    }
  | {
      type: 'MANUAL_PUSH_STACK_ITEM';
      playerId: string;
      kind: 'activated_ability' | 'triggered_ability';
      sourceInstanceId?: string;
      cardName: string;
      abilityText: string;
      targets?: TargetRef[];
    }
  | {
      type: 'MANUAL_EXILE_TOP';
      playerId: string;
      targetPlayerId?: string;
      count: number;
      faceDown?: boolean;
      visibleToPlayerIds?: string[];
    }
  | {
      type: 'MANUAL_RANDOM_FROM_HAND';
      playerId: string;
      targetPlayerId?: string;
      mode: 'discard' | 'exile' | 'reveal';
      count?: number;
    }
  | {
      type: 'MANUAL_REORDER_LIBRARY_TOP';
      playerId: string;
      targetPlayerId?: string;
      topOrderIds: string[];
      bottomIds?: string[];
      graveyardIds?: string[];
    }

  // Interactive Rules Sandbox / Test Lab Actions (host / local sandbox only)
  | {
      type: 'SANDBOX_SPAWN_CARD';
      playerId: string;
      targetPlayerId: string;
      card: CardData;
      zone: ZoneType;
      count?: number;
      tapped?: boolean;
      summoningSick?: boolean;
      isCommander?: boolean;
      triggerEtb?: boolean;
    }
  | {
      type: 'SANDBOX_ADD_MANA';
      playerId: string;
      targetPlayerId: string;
      mana: Partial<ManaPool>;
      clear?: boolean;
    }
  | {
      type: 'SANDBOX_SET_PHASE';
      playerId: string;
      step: Step;
      activePlayerId?: string;
      priorityPlayerId?: string;
      resetLandPlays?: boolean;
    }
  | {
      type: 'SANDBOX_REMOVE_CARD';
      playerId: string;
      instanceId: string;
    }
  | {
      type: 'SANDBOX_RESET_BOARD';
      playerId: string;
      clearHands?: boolean;
      resetLife?: number;
    }

  // Ephemeral Table Politics / Pointing Arrows (synced via room annotations; zero GameState mutation)
  | {
      type: 'TABLE_ARROW';
      playerId: string;
      op: 'add' | 'remove' | 'clear';
      arrow?: {
        id: string;
        from: { kind: 'card' | 'player' | 'stack'; id: string };
        to: { kind: 'card' | 'player' | 'stack'; id: string };
        label?: string;
        pinned?: boolean;
        color?: string;
      };
      arrowId?: string;
    };

/** Result of executing a single GameAction in the deterministic rules engine. */
export interface EngineStepResult {
  state: GameState;
  ok: boolean;
  error?: string;
  events: string[];
  manualAssistNeeded?: {
    instanceId?: string;
    cardName: string;
    oracleText: string;
    reason: string;
  };
}
