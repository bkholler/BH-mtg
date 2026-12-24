import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CardData, GameAction, GameRoom, GameState, PlayerState, UserProfile } from '@/types';
import { AppShell } from '@/ui/layout/AppShell';
import { GameTableView } from '@/ui/game';
import {
  SHELL_TUTORIAL_STEPS,
  TABLE_TUTORIAL_STEPS,
  TUTORIAL_STORAGE_KEY,
  TutorialOverlay,
  readTutorialSeenState,
  useTutorial,
  type TutorialTourId,
} from '../index';

const TEST_USER: UserProfile = {
  uid: 'local-ben',
  email: 'ben@pod.local',
  displayName: 'Ben',
  isLocalDev: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  lastSeenAt: '2026-01-01T00:00:00.000Z',
};

function TutorialHarness({
  tourId = 'table',
  suppressPrompt = false,
  includeTargets = true,
}: {
  tourId?: TutorialTourId;
  suppressPrompt?: boolean;
  includeTargets?: boolean;
}) {
  const tutorial = useTutorial(tourId);
  return (
    <div>
      <button type="button" data-tutorial-target="table-guide-btn" onClick={() => tutorial.openTour()}>
        Guide
      </button>
      {includeTargets && (
        <>
          <div data-tutorial-target="table-priority-controls">Priority Controls</div>
          <section aria-label="Mana Pool and Hand">Hand Dock</section>
          <section aria-label="Your Battlefield">Battlefield</section>
          <section aria-label="Opponents">Opponents</section>
          <aside aria-label="Stack, Card Inspector and Game Log">Sidebar</aside>
          <button type="button" title="Open Tabletop Assist manual controls">
            Assist
          </button>
        </>
      )}
      <TutorialOverlay controller={tutorial} suppressPrompt={suppressPrompt} />
    </div>
  );
}

const originalStorageDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');

function installMemoryStorage(): Map<string, string> {
  const store = new Map<string, string>();
  const fakeStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
  Object.defineProperty(window, 'localStorage', {
    value: fakeStorage,
    configurable: true,
    writable: true,
  });
  return store;
}

beforeEach(() => {
  installMemoryStorage();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  if (originalStorageDescriptor) {
    Object.defineProperty(window, 'localStorage', originalStorageDescriptor);
  }
});

describe('Interactive Tutorial (TutorialOverlay + useTutorial)', () => {
  it('defines 6 Website Overview steps and 7 In-Game Table Controls steps', () => {
    expect(SHELL_TUTORIAL_STEPS).toHaveLength(6);
    expect(TABLE_TUTORIAL_STEPS).toHaveLength(7);
    expect(SHELL_TUTORIAL_STEPS[0].title).toMatch(/Welcome & Quick Launch/i);
    expect(TABLE_TUTORIAL_STEPS[0].title).toMatch(/Priority & Advancing Steps/i);
    expect(TABLE_TUTORIAL_STEPS[2].title).toMatch(/Combat Made Easy/i);
  });

  it('shows non-blocking first-time welcome prompt and persists Skip to localStorage', () => {
    render(<TutorialHarness tourId="table" />);

    expect(screen.getByTestId('tutorial-welcome-prompt')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Start 1-Minute Tour/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Skip \(Open anytime via \? Guide\)/i }));

    expect(screen.queryByTestId('tutorial-welcome-prompt')).not.toBeInTheDocument();
    expect(readTutorialSeenState()).toEqual({ shell: false, table: true });

    // Remounting respects persisted localStorage state and does not show the prompt again
    cleanup();
    render(<TutorialHarness tourId="table" />);
    expect(screen.queryByTestId('tutorial-welcome-prompt')).not.toBeInTheDocument();
  });

  it('suppresses the auto welcome prompt when suppressPrompt is true but still opens via Guide button', () => {
    render(<TutorialHarness tourId="table" suppressPrompt />);

    expect(screen.queryByTestId('tutorial-welcome-prompt')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Guide$/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Step 1 of 7')).toBeInTheDocument();
  });

  it('steps forward/backward, jumps via progress dots, completes with Done, and persists seen state', () => {
    render(<TutorialHarness tourId="table" />);

    // Launch directly from the welcome prompt
    fireEvent.click(screen.getByRole('button', { name: /Start 1-Minute Tour/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Step 1 of 7')).toBeInTheDocument();
    expect(screen.getByText('Priority & Advancing Steps')).toBeInTheDocument();

    // Back is disabled on step 1
    expect(screen.getByRole('button', { name: /^Back$/i })).toBeDisabled();

    // Next advances to step 2
    fireEvent.click(screen.getByRole('button', { name: /^Next$/i }));
    expect(screen.getByText('Step 2 of 7')).toBeInTheDocument();
    expect(screen.getByText('Playing Cards & Commander')).toBeInTheDocument();

    // Back returns to step 1
    fireEvent.click(screen.getByRole('button', { name: /^Back$/i }));
    expect(screen.getByText('Step 1 of 7')).toBeInTheDocument();

    // Jump directly to final step via progress dot
    fireEvent.click(screen.getByRole('button', { name: /Go to step 7:/i }));
    expect(screen.getByText('Step 7 of 7')).toBeInTheDocument();
    expect(screen.getByText('Quick Hotkeys & Replay Anytime')).toBeInTheDocument();

    // Final step replaces Next with Done and hides Skip
    expect(screen.queryByRole('button', { name: /^Next$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Skip$/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Done$/i }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(readTutorialSeenState().table).toBe(true);
    expect(window.localStorage.getItem(TUTORIAL_STORAGE_KEY)).toBeTruthy();
  });

  it('supports keyboard navigation (ArrowRight, ArrowLeft, Escape) and Skip inside the tour', () => {
    render(<TutorialHarness tourId="shell" />);

    fireEvent.click(screen.getByRole('button', { name: /^Guide$/i }));
    expect(screen.getByText('Step 1 of 6')).toBeInTheDocument();

    // ArrowRight advances
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByText('Step 2 of 6')).toBeInTheDocument();
    expect(screen.getByText('Importing & Organizing Decks')).toBeInTheDocument();

    // ArrowLeft goes back
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.getByText('Step 1 of 6')).toBeInTheDocument();

    // ArrowLeft on step 1 stays safely on step 1
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.getByText('Step 1 of 6')).toBeInTheDocument();

    // Escape closes the tour cleanly and persists seen state
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(readTutorialSeenState().shell).toBe(true);

    // Reopen and use Skip button
    fireEvent.click(screen.getByRole('button', { name: /^Guide$/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Skip$/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('allows switching between Website Overview and Table Controls tours inside the overlay', () => {
    render(<TutorialHarness tourId="shell" />);

    fireEvent.click(screen.getByRole('button', { name: /^Guide$/i }));
    expect(screen.getByText('Step 1 of 6')).toBeInTheDocument();
    expect(screen.getByTestId('tutorial-overlay')).toHaveAttribute('data-active-tour', 'shell');

    // Switch to Table Controls tour tab
    fireEvent.click(screen.getByRole('tab', { name: /Table Controls \(7\)/i }));
    expect(screen.getByTestId('tutorial-overlay')).toHaveAttribute('data-active-tour', 'table');
    expect(screen.getByText('Step 1 of 7')).toBeInTheDocument();
    expect(screen.getByText('Priority & Advancing Steps')).toBeInTheDocument();

    // Switch back to Website Overview resets cleanly to step 1
    fireEvent.click(screen.getByRole('tab', { name: /Website Overview \(6\)/i }));
    expect(screen.getByTestId('tutorial-overlay')).toHaveAttribute('data-active-tour', 'shell');
    expect(screen.getByText('Step 1 of 6')).toBeInTheDocument();
  });

  it('renders a live spotlight ring when the target DOM element has visible bounds and centers gracefully otherwise', () => {
    const { container } = render(<TutorialHarness tourId="table" />);

    const priorityEl = container.querySelector('[data-tutorial-target="table-priority-controls"]') as HTMLElement;
    vi.spyOn(priorityEl, 'getBoundingClientRect').mockReturnValue({
      top: 10,
      left: 700,
      right: 940,
      bottom: 42,
      width: 240,
      height: 32,
      x: 700,
      y: 10,
      toJSON: () => ({}),
    });

    fireEvent.click(screen.getByRole('button', { name: /^Guide$/i }));

    expect(screen.getByTestId('tutorial-overlay')).toHaveAttribute('data-spotlight-active', 'true');
    expect(screen.getByTestId('tutorial-spotlight')).toBeInTheDocument();
    expect(screen.getByTestId('tutorial-card')).toHaveAttribute('data-centered', 'false');

    // Advance to step 2 whose jsdom target has 0x0 bounds -> gracefully centers without spotlight
    fireEvent.click(screen.getByRole('button', { name: /^Next$/i }));
    expect(screen.getByTestId('tutorial-overlay')).toHaveAttribute('data-spotlight-active', 'false');
    expect(screen.queryByTestId('tutorial-spotlight')).not.toBeInTheDocument();
    expect(screen.getByTestId('tutorial-card')).toHaveAttribute('data-centered', 'true');
  });

  it('integrates the Guide button cleanly inside AppShell header without blocking navigation', () => {
    const onSelectTab = vi.fn();
    render(
      <AppShell
        activeTab="lobby"
        onSelectTab={onSelectTab}
        user={TEST_USER}
        mode="local-dev"
        activeRoom={null}
        onSignOut={vi.fn(async () => undefined)}
      >
        <div>Lobby Body</div>
      </AppShell>,
    );

    // Navigation buttons remain immediately clickable even while first-time prompt is visible
    expect(screen.getByTestId('tutorial-welcome-prompt')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Decks$/i }));
    expect(onSelectTab).toHaveBeenCalledWith('decks');

    // Clicking the header Guide button launches the 6-step Website Overview tour
    fireEvent.click(screen.getByRole('button', { name: /Open Website Guide/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Step 1 of 6')).toBeInTheDocument();
    expect(screen.getByText('Welcome & Quick Launch')).toBeInTheDocument();

    // Every Website Overview step selector resolves to a real DOM element inside AppShell
    for (const step of SHELL_TUTORIAL_STEPS) {
      const matched = (step.targetSelectors ?? []).some((sel) => Boolean(document.querySelector(sel)));
      expect(matched, `Expected AppShell DOM target for step "${step.id}"`).toBe(true);
    }
  });

  it('integrates inside GameTableView with all 7 real DOM targets and prevents Space from passing priority while open', () => {
    const onDispatch = vi.fn<(action: GameAction) => void>();
    const makePlayer = (id: string, name: string, seatIndex: number): PlayerState => ({
      id,
      uid: id,
      name,
      isBot: seatIndex > 0,
      seatIndex,
      life: 40,
      poison: 0,
      commanderDamageTaken: {},
      commanderTax: {},
      manaPool: { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 },
      landPlaysRemaining: 1,
      mulliganCount: 0,
      hasKeptHand: true,
      eliminated: false,
      commanders: [],
      autoPass: false,
      holdFullControl: false,
      cardsCastThisGame: {},
    });

    const forest: CardData = {
      id: 'card-forest',
      oracleId: 'oracle-forest',
      name: 'Forest',
      manaCost: '',
      cmc: 0,
      typeLine: 'Basic Land — Forest',
      oracleText: '({T}: Add {G}.)',
      colors: [],
      colorIdentity: ['G'],
      keywords: [],
      legalities: { commander: 'legal' },
      set: 'fdn',
      collectorNumber: '280',
      layout: 'normal',
      producedMana: ['G'],
    };

    const room: GameRoom = {
      id: 'room-tut',
      code: 'GUIDE1',
      name: 'Tutorial Test Table',
      hostUid: 'p1',
      hostName: 'Ben',
      status: 'playing',
      maxPlayers: 2,
      settings: {
        startingLife: 40,
        commanderDamageThreshold: 21,
        poisonThreshold: 10,
        freeFirstMulligan: true,
        allowUndo: true,
        softLegalityWarnings: true,
        format: 'commander',
      },
      seats: [
        { seatIndex: 0, playerId: 'p1', uid: 'p1', displayName: 'Ben', isBot: false, ready: true, connected: true },
        { seatIndex: 1, playerId: 'p2', displayName: 'Bot', isBot: true, ready: true, connected: true },
      ],
      actionSequence: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const state: GameState = {
      gameId: 'game-tut',
      roomId: 'room-tut',
      format: 'commander',
      settings: room.settings,
      status: 'playing',
      turnNumber: 1,
      activePlayerIndex: 0,
      priorityPlayerIndex: 0,
      passedPriorityPlayerIds: [],
      phase: 'precombat_main',
      step: 'precombat_main',
      players: [makePlayer('p1', 'Ben', 0), makePlayer('p2', 'Bot', 1)],
      cards: {
        'c-f1': {
          instanceId: 'c-f1',
          card: forest,
          ownerId: 'p1',
          controllerId: 'p1',
          zone: 'hand',
          tapped: false,
          summoningSick: false,
          damageMarked: 0,
          counters: {},
          powerMod: 0,
          toughnessMod: 0,
          tempPowerMod: 0,
          tempToughnessMod: 0,
          isCommander: false,
          isToken: false,
          automationTier: 'scripted',
          grantedKeywords: [],
        },
      },
      zones: {
        libraries: { p1: [], p2: [] },
        hands: { p1: ['c-f1'], p2: [] },
        battlefield: [],
        graveyards: { p1: [], p2: [] },
        exile: [],
        command: { p1: [], p2: [] },
      },
      stack: [],
      combat: { active: false, attackers: [], blockers: [], damageAssigned: false },
      pendingChoice: null,
      log: [],
      rngSeed: 1,
      actionSequence: 1,
      startedAt: '2026-01-01T00:00:00.000Z',
      undoHistory: [],
    };

    render(
      <GameTableView
        room={room}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    // Every Table Controls step selector resolves to a real DOM element in GameTableView
    for (const step of TABLE_TUTORIAL_STEPS) {
      const matched = (step.targetSelectors ?? []).some((sel) => Boolean(document.querySelector(sel)));
      expect(matched, `Expected GameTableView DOM target for step "${step.id}"`).toBe(true);
    }

    // Open the In-Game Table Guide from TopControlBar
    fireEvent.click(screen.getByRole('button', { name: /Open Table Guide/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Step 1 of 7')).toBeInTheDocument();

    // Pressing Space while the tutorial is open must NOT pass priority
    fireEvent.keyDown(window, { key: ' ' });
    expect(onDispatch).not.toHaveBeenCalled();

    // Pressing Escape closes the tutorial, after which Space passes priority normally
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: ' ' });
    expect(onDispatch).toHaveBeenCalledWith({ type: 'PASS_PRIORITY', playerId: 'p1' });
  });

  it('handles malformed or throwing localStorage gracefully without crashing', () => {
    window.localStorage.setItem(TUTORIAL_STORAGE_KEY, '{broken-json');
    expect(readTutorialSeenState()).toEqual({ shell: false, table: false });

    window.localStorage.setItem(TUTORIAL_STORAGE_KEY, 'null');
    expect(readTutorialSeenState()).toEqual({ shell: false, table: false });

    window.localStorage.setItem(TUTORIAL_STORAGE_KEY, 'true');
    expect(readTutorialSeenState()).toEqual({ shell: true, table: true });
  });
});
