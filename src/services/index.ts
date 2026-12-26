export { isFirebaseConfigured, getAppMode, type AppMode } from './firebaseClient';
export { authService, type AuthSnapshot, type AuthActionResult } from './authService';
export { scryfallService } from './scryfallService';
export {
  archidektService,
  buildDeckFromImportResult,
  extractArchidektDeckId,
  extractArchidektUsername,
  fetchArchidektProfileDecks,
  formatRefreshSummary,
  mergeRefreshedDeck,
  type BuildDeckFromImportParams,
  type MergeRefreshedDeckResult,
} from './archidektService';
export { deckService, getDeckVisibility } from './deckService';
export {
  roomService,
  MAX_ACTIVE_TABLE_ARROWS,
  DEFAULT_TABLE_ARROW_TTL_MS,
  SEAT_ARROW_COLORS,
  getSeatArrowColor,
  pruneTableArrows,
  applyTableArrowMutation,
} from './roomService';
export {
  soundService,
  SoundService,
  DEFAULT_AUDIO_SETTINGS,
  detectGameAudioCues,
  type SoundCue,
  type AudioSettings,
} from './soundService';
export { statsService, computePodStats } from './statsService';
export {
  replayService,
  buildMatchReplayFromGame,
  buildReplayFilename,
  captureTurnCheckpoint,
  enforceReplayPayloadBudget,
  exportReplayAsMarkdown,
  exportReplayAsText,
  summarizeActionForReplay,
} from './replayService';
