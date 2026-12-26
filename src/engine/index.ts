/**
 * Public API barrel for the 100% headless pure TypeScript MTG Commander rules engine.
 * Downstream layers (`services`, `ui`) MUST import engine primitives exclusively from `@/engine`.
 */

// Core 17 Canonical Exports (strictly backwards-compatible across services, ui-core, ui-game)
export {
  DEFAULT_GAME_SETTINGS,
  createGame,
  createSandboxGame,
  applyAction,
  getLegalActions,
  computeEffectiveSpellCost,
  canCastSpellAtInstantSpeed,
  shouldAutoPassPriority,
  shouldAutoSkipEmptyBeginningStep,
  buildMatchRecordFromGame,
  type CreateSandboxGameOptions,
  type CreateSandboxPlayerInput,
  type SandboxCardPlacement,
} from './reducer';

export {
  getEffectivePowerToughness,
  getEffectiveKeywords,
  getPlayerBoardPower,
  getEffectiveColors,
  getEffectiveTypeLine,
  getEffectiveManualBasePT,
  getManualColorOverride,
  getManualTypeOverride,
  getManualCharacteristicsSummary,
  isManualColorOverrideActive,
  isManualTypeOverrideActive,
  hasManualAbilitiesRemoved,
  type ManualCharacteristicsSummary,
  type ManualTypeOverrideState,
} from './cardUtils';

export {
  buildPendingDamageAssignment,
  canCreatureBlockAttacker,
  computeDefaultDamageAssignment,
  getBlockIneligibilityReason,
  getAttackablePlaneswalkers,
  hasDefenderDeclaredBlockers,
  hasFirstStrikeDamageStep,
  isActivePlaneswalker,
  validateCombatDamageAssignment,
} from './combat';

export { parseManaCost, canPayManaCost } from './mana';

export { compileCard, getCardAutomationTier } from './compiler';

export { computeBotAction, runBotLoop } from './bot';

export {
  redactGameStateForPublic,
  mergePrivateView,
  syncStaticRevealState,
  computeStaticRevealExposure,
  isCardRevealedToAll,
  isCardRevealedToPlayer,
  canPlayerSeeFaceDownCard,
  isCardKnownToOpponents,
  getKnownHandCardsForViewer,
  getKnownTopLibraryCardForViewer,
} from './privacy';

export { validateDeck } from './deckValidator';

// Extended CR 613 Continuous-Effect Layers, CR 614 Replacements, Planeswalkers & Mechanics Exports
export {
  evaluateContinuousEffects,
  evaluateCardCharacteristics,
  getLayerSummaryForCard,
} from './layers';

export {
  applyTokenReplacements,
  applyCounterReplacements,
  applyZoneChangeReplacements,
  applyDamageReplacements,
  applyLifeChangeReplacements,
  shouldPermanentEnterTapped,
  evaluateEnteredTapped,
  isPhasedOut,
  hasTeferisProtection,
} from './replacements';

export {
  parseLoyaltyAbilities,
  getStartingLoyalty,
  getCurrentLoyalty,
  canActivateLoyaltyAbility,
  activateLoyaltyAbility,
  damagePlaneswalker,
  checkPlaneswalkerSBA,
} from './planeswalkers';

export {
  parseModalChoices,
  hasStorm,
  countSpellsCastThisTurn,
  createStormCopies,
  hasCascade,
  resolveCascade,
  parseCyclingCost,
  canActivateCycling,
  activateCycling,
  parseAlternateCosts,
  resolveProliferate,
  resolveFight,
  resolveBlink,
  resolvePopulate,
  phaseOutPermanent,
  phaseOutPlayerBoard,
  phaseInPlayerBoard,
  activateStandardTokenAbility,
  goadCreature,
  getGoadConstraints,
  getMonarch,
  setMonarch,
} from './mechanics';

export {
  isFullManualMode,
  getFullManualLegalActions,
  executeManualTabletopAction,
  resolveFullManualStackItem,
  pruneActivePeeksForCard,
  closePeeksForZone,
  hasLandFace,
  isPureLandCard,
  isCardPermanentFace,
  MANUAL_STEP_TO_PHASE,
} from './manualActions';

export {
  createPuzzleGame,
  checkPuzzleOutcome,
  advanceOpponentPriority,
  computePuzzleDefenderBlocks,
  verifyPuzzleSolution,
} from './puzzle';

export { EXTRA_SCRIPTED_STAPLE_NAMES } from './staplesExtra';
export { TOP500_STAPLE_NAMES } from './staplesTop500';
export { TOP2000_STAPLE_NAMES } from './staplesTop2000';
export { COMMANDERS_TOP1000_NAMES } from './commandersTop1000';
export { COMMANDERS_TOP2000_NAMES } from './commandersTop2000';
export { FDTOMLIN_NON_CREATURE_NAMES } from './fdtomlinNonCreatures';
export { FDTOMLIN_CREATURES_B, FDTOMLIN_CREATURES_B_NAMES } from './fdtomlinCreaturesB';
export { classifyCardCoverage } from './compilerPatterns';
export {
  executeDynamicScriptedHandler,
  getRequiredTargetForDynamicScriptId,
  evaluateDynamicStaticPTBonus,
  evaluateDynamicStaticKeywords,
  evaluateDynamicCostReduction,
  evaluateDynamicCondition,
  hasCastMatchingSpellThisTurn,
} from './dynamicRuntime';

export {
  mulberry32,
  seededShuffle,
  expandDeckLibrary,
  hypergeometricPMF,
  hypergeometricAtLeast,
  computeOpeningHandOdds,
  createSampleHandSession,
  mulliganSampleHand,
  keepSampleHand,
  drawNextSampleCard,
  type SampleHandCard,
  type SampleHandState,
  type ColorCurveOdds,
  type OpeningHandOdds,
} from './sampleHand';

export {
  ALL_STEPS_ORDER,
  PHASE_STOP_STEPS,
  VALID_PHASE_STOP_KEYS,
  createDefaultPriorityFlowState,
  cancelYieldMode,
  startYieldMode,
  togglePhaseStop,
  addYieldedTriggerName,
  removeYieldedTriggerName,
  arePriorityFlowStatesEqual,
  getPhaseStopKeyForState,
  hasActivePhaseStop,
  isFutureStepInCurrentTurn,
  evaluatePriorityAutoYield,
  getAutoTapPreviewForCard,
  type PhaseStopScope,
  type PhaseStopStep,
  type PhaseStopKey,
  type YieldMode,
  type PriorityFlowState,
  type PriorityAutoYieldResult,
} from './priorityFlow';
