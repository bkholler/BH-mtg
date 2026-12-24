import { useCallback, useEffect, useRef, useState } from 'react';
import { getTourSteps, type TutorialStep, type TutorialTourId } from './tutorialSteps';

export const TUTORIAL_STORAGE_KEY = 'bh-mtg:tutorial-seen-v1';
const TUTORIAL_SYNC_EVENT = 'bh-mtg:tutorial-seen-changed';

export interface TutorialSeenState {
  shell: boolean;
  table: boolean;
}

const DEFAULT_SEEN_STATE: TutorialSeenState = {
  shell: false,
  table: false,
};

export function readTutorialSeenState(): TutorialSeenState {
  try {
    if (typeof window === 'undefined' || typeof window.localStorage?.getItem !== 'function') {
      return { ...DEFAULT_SEEN_STATE };
    }
    const raw = window.localStorage.getItem(TUTORIAL_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SEEN_STATE };
    if (raw === 'true' || raw === '1') {
      return { shell: true, table: true };
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_SEEN_STATE };
    }
    const record = parsed as Partial<TutorialSeenState>;
    return {
      shell: Boolean(record.shell),
      table: Boolean(record.table),
    };
  } catch {
    return { ...DEFAULT_SEEN_STATE };
  }
}

function writeTutorialSeenState(next: TutorialSeenState): void {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
      window.localStorage.setItem(TUTORIAL_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Gracefully ignore storage quota or private-mode restrictions
  }
}

function broadcastTutorialSeenState(next: TutorialSeenState): void {
  writeTutorialSeenState(next);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<TutorialSeenState>(TUTORIAL_SYNC_EVENT, { detail: next }));
  }
}

export interface TutorialController {
  defaultTourId: TutorialTourId;
  activeTourId: TutorialTourId;
  isOpen: boolean;
  stepIndex: number;
  steps: TutorialStep[];
  currentStep: TutorialStep;
  totalSteps: number;
  showPrompt: boolean;
  seen: TutorialSeenState;
  openTour: (tourId?: TutorialTourId, startIndex?: number) => void;
  startFromPrompt: () => void;
  dismissPrompt: () => void;
  switchTour: (tourId: TutorialTourId) => void;
  nextStep: () => void;
  prevStep: () => void;
  goToStep: (index: number) => void;
  skipTour: () => void;
  completeTour: () => void;
  closeTour: () => void;
}

export function useTutorial(defaultTourId: TutorialTourId): TutorialController {
  const [seen, setSeen] = useState<TutorialSeenState>(() => readTutorialSeenState());
  const seenRef = useRef<TutorialSeenState>(seen);
  seenRef.current = seen;
  const [isOpen, setIsOpen] = useState(false);
  const [activeTourId, setActiveTourId] = useState<TutorialTourId>(defaultTourId);
  const [stepIndex, setStepIndex] = useState(0);

  // Sync across multiple mounted hooks (e.g. AppShell and GameTableView)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onSync = (event: Event) => {
      const detail = (event as CustomEvent<TutorialSeenState>).detail;
      if (detail) {
        seenRef.current = detail;
        setSeen(detail);
      }
    };
    window.addEventListener(TUTORIAL_SYNC_EVENT, onSync);
    return () => window.removeEventListener(TUTORIAL_SYNC_EVENT, onSync);
  }, []);

  const markToursSeen = useCallback((tourIds: TutorialTourId[]) => {
    const prev = seenRef.current;
    let changed = false;
    const next: TutorialSeenState = { ...prev };
    for (const tid of tourIds) {
      if (!next[tid]) {
        next[tid] = true;
        changed = true;
      }
    }
    if (!changed) return;
    seenRef.current = next;
    setSeen(next);
    broadcastTutorialSeenState(next);
  }, []);

  const steps = getTourSteps(activeTourId);
  const clampedStepIndex = Math.max(0, Math.min(stepIndex, steps.length - 1));
  const currentStep = steps[clampedStepIndex] ?? steps[0];

  const openTour = useCallback(
    (tourId?: TutorialTourId, startIndex = 0) => {
      const targetTour = tourId ?? defaultTourId;
      const targetSteps = getTourSteps(targetTour);
      const bounded = Math.max(0, Math.min(startIndex, targetSteps.length - 1));
      setActiveTourId(targetTour);
      setStepIndex(bounded);
      setIsOpen(true);
    },
    [defaultTourId],
  );

  const startFromPrompt = useCallback(() => {
    markToursSeen([defaultTourId]);
    openTour(defaultTourId, 0);
  }, [defaultTourId, markToursSeen, openTour]);

  const dismissPrompt = useCallback(() => {
    markToursSeen([defaultTourId]);
  }, [defaultTourId, markToursSeen]);

  const switchTour = useCallback((tourId: TutorialTourId) => {
    setActiveTourId(tourId);
    setStepIndex(0);
  }, []);

  const nextStep = useCallback(() => {
    const tourSteps = getTourSteps(activeTourId);
    setStepIndex((prev) => Math.min(prev + 1, tourSteps.length - 1));
  }, [activeTourId]);

  const prevStep = useCallback(() => {
    setStepIndex((prev) => Math.max(prev - 1, 0));
  }, []);

  const goToStep = useCallback(
    (index: number) => {
      const tourSteps = getTourSteps(activeTourId);
      setStepIndex(Math.max(0, Math.min(index, tourSteps.length - 1)));
    },
    [activeTourId],
  );

  const finishTour = useCallback(() => {
    markToursSeen([defaultTourId, activeTourId]);
    setIsOpen(false);
  }, [activeTourId, defaultTourId, markToursSeen]);

  const closeTour = useCallback(() => {
    markToursSeen([defaultTourId]);
    setIsOpen(false);
  }, [defaultTourId, markToursSeen]);

  return {
    defaultTourId,
    activeTourId,
    isOpen,
    stepIndex: clampedStepIndex,
    steps,
    currentStep,
    totalSteps: steps.length,
    showPrompt: !isOpen && !seen[defaultTourId],
    seen,
    openTour,
    startFromPrompt,
    dismissPrompt,
    switchTour,
    nextStep,
    prevStep,
    goToStep,
    skipTour: finishTour,
    completeTour: finishTour,
    closeTour,
  };
}
