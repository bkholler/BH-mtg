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
  attachedTo?: string;
  isCommander: boolean;
  isToken: boolean;
  customGroup?: string;
  automationTier: AutomationTier;
  grantedKeywords: string[];
  tempGrantedKeywords?: string[];
  faceDown?: boolean;
  activeFaceIndex?: number;
  enteredBattlefieldTurn?: number;
  cantUntapNextUntap?: boolean;
  notes?: string;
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

export interface PlayerState {
  id: string;
  uid: string;
  name: string;
  isBot: boolean;
  botDifficulty?: 'casual' | 'standard';
  seatIndex: number;
  deckId?: string;
  deckName?: string;
  life: number;
  poison: number;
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
  cardsCastThisGame: Record<string, number>;
  cardsCastThisTurn?: number;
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
  log: GameLogEntry[];
  rngSeed: number;
  actionSequence: number;
  winnerId?: string;
  winnerIds?: string[];
  startedAt: string;
  completedAt?: string;
  undoHistory?: GameStateSnapshot[];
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
  | { type: 'ADVANCE_STEP'; playerId: string }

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

  // Undo & Concede & Chat
  | { type: 'REQUEST_UNDO'; playerId: string; targetSequence?: number; reason?: string }
  | { type: 'RESPOND_UNDO'; playerId: string; choiceId: string; approved: boolean }
  | { type: 'CONCEDE'; playerId: string }
  | { type: 'SEND_CHAT'; playerId: string; message: string }

  // Tabletop Assist Manual Fallback Actions
  | { type: 'MANUAL_ADJUST_LIFE'; playerId: string; targetPlayerId: string; delta: number }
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
    }
  | { type: 'MANUAL_TOGGLE_TAP'; playerId: string; instanceId: string; tapped?: boolean }
  | {
      type: 'MANUAL_ADD_COUNTER';
      playerId: string;
      instanceId: string;
      counterType: string;
      delta: number;
    }
  | {
      type: 'MANUAL_MODIFY_PT';
      playerId: string;
      instanceId: string;
      powerDelta: number;
      toughnessDelta: number;
      untilEndOfTurn?: boolean;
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
      count?: number;
      tapped?: boolean;
    }
  | { type: 'MANUAL_SHUFFLE_LIBRARY'; playerId: string; targetPlayerId?: string }
  | {
      type: 'MANUAL_RESOLVE_TOP_STACK';
      playerId: string;
      mode: 'resolve' | 'counter' | 'exile';
    }
  | {
      type: 'SET_CUSTOM_GROUP';
      playerId: string;
      instanceId: string;
      customGroup: string | null;
    }
  | { type: 'UNTAP_ALL'; playerId: string; targetPlayerId?: string }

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
