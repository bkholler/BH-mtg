export { isFirebaseConfigured, getAppMode, type AppMode } from './firebaseClient';
export { authService, type AuthSnapshot, type AuthActionResult } from './authService';
export { scryfallService } from './scryfallService';
export { archidektService } from './archidektService';
export { deckService, getDeckVisibility } from './deckService';
export { roomService } from './roomService';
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
