import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CardData, CardInstance, GameAction, GameRoom, GameState, PlayerState, TableArrow } from '@/types';
import {
  applyTableArrowMutation,
  detectGameAudioCues,
  MAX_ACTIVE_TABLE_ARROWS,
  SoundService,
} from '@/services';
import { localStore } from '@/services/localStore';
import {
  clearPhaseReminderHold,
  evaluateTriggeredReminders,
  GameTableView,
  HandAndZonesDock,
  hasActivePhaseReminderForStep,
  TableArrowsOverlay,
  type PhaseReminder,
} from '@/ui/game';

beforeEach(() => {
  clearPhaseReminderHold();
  localStore.clear();
});

afterEach(() => {
  clearPhaseReminderHold();
  localStore.clear();
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function makeCard(overrides: Partial<CardData> & { name: string }): CardData {
  return {
    id: `card-${overrides.name.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
    oracleId: `oracle-${overrides.name.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
    manaCost: '',
    cmc: 0,
    typeLine: 'Creature — Human',
    oracleText: '',
    colors: [],
    colorIdentity: [],
    keywords: [],
    legalities: { commander: 'legal' },
    set: 'cmm',
    collectorNumber: '1',
    layout: 'normal',
    ...overrides,
  };
}

function makeInstance(
  instanceId: string,
  card: CardData,
  ownerId: string,
  zone: CardInstance['zone'],
  overrides?: Partial<CardInstance>
): CardInstance {
  return {
    instanceId,
    card,
    ownerId,
    controllerId: ownerId,
    zone,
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
    automationTier: 'compiled',
    grantedKeywords: [],
    ...overrides,
  };
}

function makePlayer(id: string, name: string, seatIndex: number, overrides?: Partial<PlayerState>): PlayerState {
  return {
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
    ...overrides,
  };
}

function buildTestRoom(): GameRoom {
  return {
    id: 'room-clarity-1',
    code: 'CLR42',
    name: 'Clarity Pod',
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
      { seatIndex: 1, playerId: 'p2', displayName: 'Aurelia Bot', isBot: true, ready: true, connected: true },
    ],
    actionSequence: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function buildTableState(overrides?: Partial<GameState>): GameState {
  const knownOwnCard = makeCard({
    name: 'Pact of Negation',
    manaCost: '{0}',
    cmc: 0,
    typeLine: 'Instant',
    colors: ['U'],
  });
  const hiddenOwnCard = makeCard({
    name: 'Sol Ring',
    manaCost: '{1}',
    cmc: 1,
    typeLine: 'Artifact',
  });
  const oppKnownCard = makeCard({
    name: 'Cyclonic Rift',
    manaCost: '{1}{U}',
    cmc: 2,
    typeLine: 'Instant',
    colors: ['U'],
  });
  const oppHiddenCard = makeCard({
    name: 'Secret Wrath',
    manaCost: '{2}{W}{W}',
    cmc: 4,
    typeLine: 'Sorcery',
    colors: ['W'],
  });
  const myCreature = makeCard({
    name: 'Questing Beast',
    manaCost: '{2}{G}{G}',
    cmc: 4,
    typeLine: 'Legendary Creature — Beast',
    colors: ['G'],
    power: '4',
    toughness: '4',
  });

  return {
    gameId: 'game-clarity-1',
    roomId: 'room-clarity-1',
    format: 'commander',
    settings: {
      startingLife: 40,
      commanderDamageThreshold: 21,
      poisonThreshold: 10,
      freeFirstMulligan: true,
      allowUndo: true,
      softLegalityWarnings: true,
      format: 'commander',
    },
    status: 'playing',
    turnNumber: 1,
    activePlayerIndex: 0,
    priorityPlayerIndex: 0,
    passedPriorityPlayerIds: [],
    phase: 'precombat_main',
    step: 'precombat_main',
    players: [makePlayer('p1', 'Ben', 0), makePlayer('p2', 'Aurelia Bot', 1)],
    cards: {
      c_own_known: makeInstance('c_own_known', knownOwnCard, 'p1', 'hand', { revealedTo: ['all'] }),
      c_own_hidden: makeInstance('c_own_hidden', hiddenOwnCard, 'p1', 'hand'),
      c_my_beast: makeInstance('c_my_beast', myCreature, 'p1', 'battlefield'),
      c_opp_known: makeInstance('c_opp_known', oppKnownCard, 'p2', 'hand', { revealedTo: ['all'] }),
      c_opp_hidden: makeInstance('c_opp_hidden', oppHiddenCard, 'p2', 'hand'),
    },
    zones: {
      libraries: { p1: [], p2: [] },
      hands: { p1: ['c_own_known', 'c_own_hidden'], p2: ['c_opp_known', 'c_opp_hidden'] },
      battlefield: ['c_my_beast'],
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
    ...overrides,
  };
}

describe('Pack A: SoundService safe fallback, Web Audio synthesis & prefs', () => {
  it('acts as a safe no-op when AudioContext is unavailable in jsdom', () => {
    const svc = new SoundService();
    expect(svc.isSupported()).toBe(false);
    expect(svc.unlock()).toBe(false);
    expect(svc.play('turn_priority')).toBe(false);
    expect(svc.play('spell_cast')).toBe(false);
    expect(svc.play('victory_fanfare')).toBe(false);
  });

  it('synthesizes Web Audio cues and honors mute, volume, and category toggles', () => {
    const startMock = vi.fn();
    const stopMock = vi.fn();
    const oscMock = {
      type: 'sine' as OscillatorType,
      frequency: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      start: startMock,
      stop: stopMock,
    };
    const gainMock = {
      gain: {
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    };
    const resumeMock = vi.fn().mockResolvedValue(undefined);
    class FakeAudioContext {
      state = 'running';
      currentTime = 0;
      destination = {};
      resume = resumeMock;
      close = vi.fn().mockResolvedValue(undefined);
      createOscillator = vi.fn(() => oscMock);
      createGain = vi.fn(() => gainMock);
    }

    const win = window as unknown as { AudioContext?: unknown };
    const prevCtor = win.AudioContext;
    win.AudioContext = FakeAudioContext;
    try {
      const svc = new SoundService();
      expect(svc.isSupported()).toBe(true);

      // Muted blocks all cues
      expect(svc.play('turn_priority', { muted: true, volume: 80 })).toBe(false);
      // Zero volume blocks cues
      expect(svc.play('turn_priority', { muted: false, volume: 0 })).toBe(false);
      // Disabled category blocks only that category
      expect(
        svc.play('turn_priority', { muted: false, volume: 70, turnPriorityChime: false, gameplaySfx: true })
      ).toBe(false);
      expect(
        svc.play('spell_cast', { muted: false, volume: 70, turnPriorityChime: true, gameplaySfx: false })
      ).toBe(false);

      // Enabled cues synthesize oscillator tones cleanly
      expect(svc.play('turn_priority', { muted: false, volume: 70, turnPriorityChime: true })).toBe(true);
      expect(startMock).toHaveBeenCalled();
      expect(stopMock).toHaveBeenCalled();

      expect(svc.play('combat_declared', { muted: false, volume: 70, gameplaySfx: true })).toBe(true);
      expect(svc.play('victory_fanfare', { muted: false, volume: 70, gameplaySfx: true })).toBe(true);
    } finally {
      if (prevCtor === undefined) {
        delete win.AudioContext;
      } else {
        win.AudioContext = prevCtor;
      }
    }
  });

  it('detectGameAudioCues maps priority transfer, stack push, combat, draw, damage, and victory', () => {
    const base = buildTableState({ priorityPlayerIndex: 1, activePlayerIndex: 1 });
    const myTurn = buildTableState({
      priorityPlayerIndex: 0,
      activePlayerIndex: 0,
      turnNumber: 2,
      stack: [
        {
          id: 'stk-1',
          kind: 'spell',
          sourceInstanceId: 'c_own_hidden',
          controllerId: 'p1',
          cardName: 'Sol Ring',
          targets: [],
          automationTier: 'scripted',
          createdAtTurn: 2,
        },
      ],
      combat: {
        active: true,
        attackers: [{ attackerId: 'c_my_beast', defendingPlayerId: 'p2', blockerIds: [], blocked: false }],
        blockers: [],
        damageAssigned: false,
      },
      players: [makePlayer('p1', 'Ben', 0), makePlayer('p2', 'Aurelia Bot', 1, { life: 36 })],
    });

    const cues = detectGameAudioCues(base, myTurn, 'p1');
    expect(cues).toContain('turn_priority');
    expect(cues).toContain('spell_cast');
    expect(cues).toContain('combat_declared');
    expect(cues).toContain('damage_hit');

    const victory = buildTableState({ status: 'finished', winnerId: 'p1' });
    expect(detectGameAudioCues(base, victory, 'p1')).toEqual(['victory_fanfare']);
  });

  it('disconnects audio nodes onended, skips scheduling while suspended, recreates closed contexts, and suppresses undo/solo cues', () => {
    const disconnectOsc = vi.fn();
    const disconnectGain = vi.fn();
    const createdOscs: Array<{ onended: (() => void) | null; disconnect: ReturnType<typeof vi.fn> }> = [];
    let ctxState: AudioContextState = 'suspended';
    let ctorCount = 0;

    class InstrumentedAudioContext {
      get state() {
        return ctxState;
      }
      currentTime = 0;
      destination = {};
      resume = vi.fn().mockResolvedValue(undefined);
      close = vi.fn().mockResolvedValue(undefined);
      createOscillator = vi.fn(() => {
        const osc = {
          type: 'sine' as OscillatorType,
          frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
          connect: vi.fn(),
          disconnect: disconnectOsc,
          start: vi.fn(),
          stop: vi.fn(),
          onended: null as (() => void) | null,
        };
        createdOscs.push(osc);
        return osc;
      });
      createGain = vi.fn(() => ({
        gain: {
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
        disconnect: disconnectGain,
      }));
      constructor() {
        ctorCount += 1;
      }
    }

    const win = window as unknown as { AudioContext?: unknown };
    const prevCtor = win.AudioContext;
    win.AudioContext = InstrumentedAudioContext;
    try {
      const svc = new SoundService();
      // 1. Suspended AudioContext MUST NOT schedule stale oscillators onto t=0!
      expect(svc.play('turn_priority', { muted: false, volume: 70 })).toBe(false);
      expect(createdOscs.length).toBe(0);

      // 2. NaN / non-finite volume rejected cleanly
      ctxState = 'running';
      expect(svc.play('turn_priority', { muted: false, volume: Number.NaN })).toBe(false);

      // 3. Running AudioContext synthesizes and attaches onended node cleanup
      expect(svc.play('card_draw', { muted: false, volume: 70 })).toBe(true);
      expect(createdOscs.length).toBe(1);
      expect(typeof createdOscs[0].onended).toBe('function');
      createdOscs[0].onended?.();
      expect(disconnectOsc).toHaveBeenCalledTimes(1);
      expect(disconnectGain).toHaveBeenCalledTimes(1);

      // 4. Closed AudioContext recreates cleanly
      ctxState = 'closed';
      const beforeCtors = ctorCount;
      ctxState = 'closed';
      expect(svc.play('spell_cast', { muted: false, volume: 70 })).toBe(false);
      expect(ctorCount).toBe(beforeCtors + 1);
      ctxState = 'running';
      expect(svc.play('spell_cast', { muted: false, volume: 70 })).toBe(true);
    } finally {
      if (prevCtor === undefined) delete win.AudioContext;
      else win.AudioContext = prevCtor;
    }

    // 5. detectGameAudioCues returns [] on undo rollback / sequence regression / undo log
    const curr = buildTableState({ actionSequence: 8, turnNumber: 3, priorityPlayerIndex: 1 });
    const rolledBack = buildTableState({ actionSequence: 7, turnNumber: 3, priorityPlayerIndex: 0 });
    expect(detectGameAudioCues(curr, rolledBack, 'p1')).toEqual([]);

    const undoApprovalPrev = buildTableState({
      actionSequence: 8,
      pendingChoice: {
        id: 'undo-1',
        kind: 'undo_approval',
        playerId: 'p1',
        prompt: 'Approve undo?',
        minSelections: 1,
        maxSelections: 1,
        options: [],
      },
    });
    const afterUndoApproval = buildTableState({ actionSequence: 9, priorityPlayerIndex: 0 });
    expect(detectGameAudioCues(undoApprovalPrev, afterUndoApproval, 'p1')).toEqual([]);

    const undoLogNext = buildTableState({
      actionSequence: 9,
      priorityPlayerIndex: 0,
      log: [
        {
          id: 'log-undo-1',
          turn: 2,
          phase: 'precombat_main',
          step: 'precombat_main',
          timestamp: '2026-01-01',
          category: 'undo',
          message: 'Undo applied',
        },
      ],
    });
    expect(detectGameAudioCues(curr, undoLogNext, 'p1')).toEqual([]);

    // 6. Solo Goldfish (1 player) NEVER fires turn_priority chime on new turn!
    const soloPrev = buildTableState({
      players: [makePlayer('p1', 'Ben', 0)],
      turnNumber: 1,
      actionSequence: 1,
    });
    const soloNext = buildTableState({
      players: [makePlayer('p1', 'Ben', 0)],
      turnNumber: 2,
      actionSequence: 2,
    });
    expect(detectGameAudioCues(soloPrev, soloNext, 'p1')).not.toContain('turn_priority');
  });
});

describe('Pack A: TableArrowsOverlay SVG rendering, clearing & cap enforcement', () => {
  it('renders curved SVG arrow paths from live data-card-id to data-player-id and clears on click', () => {
    const now = Date.now();
    const arrow: TableArrow = {
      id: 'arr-test-1',
      authorPlayerId: 'p1',
      authorName: 'Ben',
      color: '#38bdf8',
      from: { kind: 'card', id: 'c_my_beast' },
      to: { kind: 'player', id: 'p2' },
      label: 'Threat!',
      pinned: true,
      createdAt: now,
      expiresAt: null,
    };

    const onRemove = vi.fn();
    const onClear = vi.fn();

    // Mock DOM anchors with non-zero bounding rects
    const cardEl = document.createElement('div');
    cardEl.setAttribute('data-card-id', 'c_my_beast');
    cardEl.getBoundingClientRect = () =>
      ({ left: 100, top: 300, width: 90, height: 126, right: 190, bottom: 426, x: 100, y: 300, toJSON: () => ({}) }) as DOMRect;

    const playerEl = document.createElement('div');
    playerEl.setAttribute('data-player-id', 'p2');
    playerEl.getBoundingClientRect = () =>
      ({ left: 420, top: 40, width: 180, height: 42, right: 600, bottom: 82, x: 420, y: 40, toJSON: () => ({}) }) as DOMRect;

    document.body.appendChild(cardEl);
    document.body.appendChild(playerEl);

    try {
      render(
        <TableArrowsOverlay
          arrows={[arrow]}
          pinNewArrows
          onTogglePinNewArrows={vi.fn()}
          onRemoveArrow={onRemove}
          onClearAll={onClear}
        />
      );

      expect(screen.getByTestId('table-arrows-overlay')).toBeInTheDocument();
      const arrowGroup = screen.getByTestId('table-arrow-arr-test-1');
      expect(arrowGroup.querySelectorAll('path').length).toBeGreaterThanOrEqual(2);
      expect(arrowGroup.querySelector('polygon')).not.toBeNull();

      // Clicking the label pill removes the individual arrow
      fireEvent.click(screen.getByRole('button', { name: /Ben: Threat!/ }));
      expect(onRemove).toHaveBeenCalledWith('arr-test-1');

      // Clicking Clear Arrows clears all arrows
      fireEvent.click(screen.getByRole('button', { name: /Clear Arrows \(1\)/i }));
      expect(onClear).toHaveBeenCalledTimes(1);
    } finally {
      cardEl.remove();
      playerEl.remove();
    }
  });

  it('enforces strict sanitization and max 12 active arrows cap in applyTableArrowMutation', () => {
    let arrows: TableArrow[] = [];
    for (let i = 0; i < MAX_ACTIVE_TABLE_ARROWS + 5; i++) {
      arrows = applyTableArrowMutation(
        arrows,
        {
          type: 'TABLE_ARROW',
          playerId: 'p1',
          op: 'add',
          arrow: {
            id: `arr-${i}`,
            from: { kind: 'card', id: `card-${i}` },
            to: { kind: 'player', id: 'p2' },
            pinned: true,
          },
        },
        'Ben',
        0,
        1_000 + i
      );
    }
    expect(arrows.length).toBe(MAX_ACTIVE_TABLE_ARROWS);
    expect(arrows[0].id).toBe('arr-5');
    expect(arrows[arrows.length - 1].id).toBe(`arr-${MAX_ACTIVE_TABLE_ARROWS + 4}`);

    // Self-arrows are rejected cleanly
    const beforeLen = arrows.length;
    arrows = applyTableArrowMutation(
      arrows,
      {
        type: 'TABLE_ARROW',
        playerId: 'p1',
        op: 'add',
        arrow: {
          id: 'self-arrow',
          from: { kind: 'card', id: 'same' },
          to: { kind: 'card', id: 'same' },
        },
      },
      'Ben',
      0
    );
    expect(arrows.length).toBe(beforeLen);
    expect(arrows.some((a) => a.id === 'self-arrow')).toBe(false);
  });

  it('uses z-[25] stacking below TopControlBar and stops its 350ms timer once arrows expire', () => {
    vi.useFakeTimers();
    const startNow = Date.now();
    const expiringArrow: TableArrow = {
      id: 'arr-exp-1',
      authorPlayerId: 'p1',
      authorName: 'Ben',
      color: '#38bdf8',
      from: { kind: 'card', id: 'c_my_beast' },
      to: { kind: 'player', id: 'p2' },
      pinned: false,
      createdAt: startNow,
      expiresAt: startNow + 1000,
    };

    const cardEl = document.createElement('div');
    cardEl.setAttribute('data-card-id', 'c_my_beast');
    cardEl.getBoundingClientRect = () =>
      ({ left: 100, top: 300, width: 90, height: 126, right: 190, bottom: 426, x: 100, y: 300, toJSON: () => ({}) }) as DOMRect;
    const playerEl = document.createElement('div');
    playerEl.setAttribute('data-player-id', 'p2');
    playerEl.getBoundingClientRect = () =>
      ({ left: 420, top: 40, width: 180, height: 42, right: 600, bottom: 82, x: 420, y: 40, toJSON: () => ({}) }) as DOMRect;
    document.body.appendChild(cardEl);
    document.body.appendChild(playerEl);

    try {
      render(
        <TableArrowsOverlay
          arrows={[expiringArrow]}
          pinNewArrows={false}
          onTogglePinNewArrows={vi.fn()}
          onRemoveArrow={vi.fn()}
          onClearAll={vi.fn()}
        />
      );

      const overlay = screen.getByTestId('table-arrows-overlay');
      expect(overlay.className).toContain('z-[25]');
      expect(screen.getByTestId('table-arrows-controls').className).toContain('z-[26]');
      expect(vi.getTimerCount()).toBeGreaterThan(0);

      // Advance past expiry -> overlay unmounts AND 350ms interval cleans up to 0 timers!
      act(() => {
        vi.advanceTimersByTime(1500);
      });
      expect(screen.queryByTestId('table-arrows-overlay')).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      cardEl.remove();
      playerEl.remove();
    }
  });
});

describe('Pack A: PhaseReminders firing, one-shot auto-clear & GameTableView integration', () => {
  it('evaluateTriggeredReminders respects every_turn, only_my_turns, and auto-clears one_shot', () => {
    const reminders: PhaseReminder[] = [
      { id: 'r1', step: 'upkeep', note: 'Every upkeep trigger', frequency: 'every_turn', enabled: true, createdAt: 1 },
      { id: 'r2', step: 'upkeep', note: 'My upkeep pact', frequency: 'only_my_turns', enabled: true, createdAt: 2 },
      { id: 'r3', step: 'upkeep', note: 'One-shot reminder', frequency: 'one_shot', enabled: true, createdAt: 3 },
      { id: 'r4', step: 'end_step', note: 'End step fetch', frequency: 'every_turn', enabled: true, createdAt: 4 },
    ];

    // Opponent's upkeep: r1 and r3 fire; r2 does NOT fire; r3 auto-clears!
    const oppUpkeep = evaluateTriggeredReminders(reminders, 'upkeep', false);
    expect(oppUpkeep.triggered.map((r) => r.id)).toEqual(['r1', 'r3']);
    expect(oppUpkeep.remaining.map((r) => r.id)).toEqual(['r1', 'r2', 'r4']);

    // Next: My upkeep using remaining reminders -> r1 and r2 fire; r3 is gone!
    const myUpkeep = evaluateTriggeredReminders(oppUpkeep.remaining, 'upkeep', true);
    expect(myUpkeep.triggered.map((r) => r.id)).toEqual(['r1', 'r2']);
    expect(myUpkeep.remaining.map((r) => r.id)).toEqual(['r1', 'r2', 'r4']);
  });

  it('pins a one-shot reminder in GameTableView, fires banner on matching phase, and renders known-card eye badges & mute toggle', () => {
    const dispatched: GameAction[] = [];
    const room = buildTestRoom();
    const mainState = buildTableState({ step: 'precombat_main', phase: 'precombat_main', turnNumber: 1 });

    const { rerender } = render(
      <GameTableView
        room={room}
        gameState={mainState}
        myPlayerId="p1"
        isHost
        onDispatchAction={(a) => dispatched.push(a)}
        onExitGame={vi.fn()}
      />
    );

    // 1. Known-card eye badge on own known hand card ONLY (never on unrevealed Sol Ring!)
    expect(screen.getByTestId('known-card-badge-c_own_known')).toHaveTextContent('Known');
    expect(screen.queryByTestId('known-card-badge-c_own_hidden')).toBeNull();

    // 2. Opponent known hand card appears face-up in OpponentsStrip, while opponent's unrevealed card NEVER leaks!
    expect(screen.getByTestId('opponent-known-hand-card-c_opp_known')).toHaveTextContent('Cyclonic Rift');
    expect(screen.queryByTestId('opponent-known-hand-card-c_opp_hidden')).toBeNull();
    expect(screen.queryByText('Secret Wrath')).toBeNull();

    // 3. TopControlBar quick mute button toggles audioMuted
    const muteBtn = screen.getByTestId('topbar-mute-btn');
    expect(muteBtn).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(muteBtn);
    expect(muteBtn).toHaveAttribute('aria-pressed', 'true');

    // 4. Open Phase Reminders modal, pin a one-shot reminder for Upkeep
    fireEvent.click(screen.getByTestId('topbar-reminders-btn'));
    expect(screen.getByTestId('phase-reminders-modal')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Reminder phase'), { target: { value: 'upkeep' } });
    fireEvent.change(screen.getByLabelText('Reminder frequency'), { target: { value: 'one_shot' } });
    fireEvent.change(screen.getByPlaceholderText(/Pay for Pact of Negation/i), {
      target: { value: 'Pay for Pact of Negation!' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Pin$/i }));

    // Active count badge shows 1
    expect(screen.getByTestId('topbar-reminders-badge')).toHaveTextContent('1');
    fireEvent.click(screen.getByLabelText('Close Phase Reminders'));

    // 5. Transition to Turn 2 Upkeep -> banner appears AND one-shot reminder auto-clears!
    const upkeepState = buildTableState({
      step: 'upkeep',
      phase: 'beginning',
      turnNumber: 2,
      actionSequence: 2,
    });
    act(() => {
      rerender(
        <GameTableView
          room={room}
          gameState={upkeepState}
          myPlayerId="p1"
          isHost
          onDispatchAction={(a) => dispatched.push(a)}
          onExitGame={vi.fn()}
        />
      );
    });

    const banners = screen.getByTestId('phase-reminder-banners');
    expect(banners).toHaveTextContent('Reminder (Upkeep): Pay for Pact of Negation!');
    // One-shot auto-cleared -> badge disappears!
    expect(screen.queryByTestId('topbar-reminders-badge')).toBeNull();

    // 6. Right-click card -> "Point Arrow..." -> click opponent seat dispatches TABLE_ARROW add, Escape clears!
    const beastEl = document.querySelector<HTMLElement>('[data-card-id="c_my_beast"]');
    expect(beastEl).not.toBeNull();
    fireEvent.contextMenu(beastEl!);
    fireEvent.click(screen.getByRole('menuitem', { name: /Point Arrow/i }));
    expect(screen.getByTestId('pointing-arrow-banner')).toBeInTheDocument();

    const oppHeader = document.querySelector<HTMLElement>('[data-arrow-player="p2"]');
    expect(oppHeader).not.toBeNull();
    fireEvent.click(oppHeader!);

    expect(dispatched.some((a) => a.type === 'TABLE_ARROW' && a.op === 'add')).toBe(true);
    expect(screen.getByTestId('table-arrows-overlay')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(dispatched.some((a) => a.type === 'TABLE_ARROW' && a.op === 'clear')).toBe(true);
  });

  it('preserves one_shot phase-reminder auto-skip hold, guards Spacebar while reminders modal is open, and layers Escape cleanly', () => {
    const dispatched: GameAction[] = [];
    const pinnedArrow: TableArrow = {
      id: 'arr-pinned-1',
      authorPlayerId: 'p1',
      authorName: 'Ben',
      color: '#38bdf8',
      from: { kind: 'card', id: 'c_my_beast' },
      to: { kind: 'player', id: 'p2' },
      pinned: true,
      createdAt: Date.now(),
      expiresAt: null,
    };
    const room: GameRoom = { ...buildTestRoom(), tableArrows: [pinnedArrow] };
    const mainState = buildTableState({ step: 'precombat_main', phase: 'precombat_main', turnNumber: 1 });

    const { rerender } = render(
      <GameTableView
        room={room}
        gameState={mainState}
        myPlayerId="p1"
        isHost
        onDispatchAction={(a) => dispatched.push(a)}
        onExitGame={vi.fn()}
      />
    );

    // 1. Escape inside TableSettingsPopover closes Settings WITHOUT wiping existing pinned arrows!
    fireEvent.click(screen.getByTitle('Visual & Tabletop Settings'));
    expect(screen.getByRole('dialog', { name: 'Visual & Tabletop Settings' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Visual & Tabletop Settings' })).toBeNull();
    expect(dispatched.some((a) => a.type === 'TABLE_ARROW' && a.op === 'clear')).toBe(false);

    // 2. Open Phase Reminders modal -> Spacebar MUST NOT pass priority while modal is open!
    fireEvent.click(screen.getByTestId('topbar-reminders-btn'));
    expect(screen.getByTestId('phase-reminders-modal')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: ' ' });
    expect(dispatched.some((a) => a.type === 'PASS_PRIORITY')).toBe(false);

    // Pin a one_shot Upkeep reminder and close modal
    fireEvent.change(screen.getByLabelText('Reminder phase'), { target: { value: 'upkeep' } });
    fireEvent.change(screen.getByLabelText('Reminder frequency'), { target: { value: 'one_shot' } });
    fireEvent.change(screen.getByPlaceholderText(/Pay for Pact of Negation/i), {
      target: { value: 'Trigger pact check!' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Pin$/i }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('phase-reminders-modal')).toBeNull();
    // Closing PhaseRemindersModal via Escape also did NOT wipe arrows!
    expect(dispatched.some((a) => a.type === 'TABLE_ARROW' && a.op === 'clear')).toBe(false);

    // 3. Enter Turn 2 Upkeep -> one_shot auto-clears from storage, YET hasActivePhaseReminderForStep returns TRUE for this exact phaseKey!
    const upkeepState = buildTableState({
      step: 'upkeep',
      phase: 'beginning',
      turnNumber: 2,
      actionSequence: 2,
    });
    act(() => {
      rerender(
        <GameTableView
          room={room}
          gameState={upkeepState}
          myPlayerId="p1"
          isHost
          onDispatchAction={(a) => dispatched.push(a)}
          onExitGame={vi.fn()}
        />
      );
    });
    const upkeepPhaseKey = `${upkeepState.gameId}:2:0:upkeep`;
    expect(hasActivePhaseReminderForStep('upkeep', true, upkeepPhaseKey)).toBe(true);
    // Leaving upkeep to draw releases the hold
    const drawState = buildTableState({
      step: 'draw',
      phase: 'beginning',
      turnNumber: 2,
      actionSequence: 3,
    });
    act(() => {
      rerender(
        <GameTableView
          room={room}
          gameState={drawState}
          myPlayerId="p1"
          isHost
          onDispatchAction={(a) => dispatched.push(a)}
          onExitGame={vi.fn()}
        />
      );
    });
    expect(hasActivePhaseReminderForStep('upkeep', true, upkeepPhaseKey)).toBe(false);

    // 4. Escape inside pointing-arrow label <input> cancels pointing mode cleanly
    const beastEl = document.querySelector<HTMLElement>('[data-card-id="c_my_beast"]')!;
    fireEvent.contextMenu(beastEl);
    fireEvent.click(screen.getByRole('menuitem', { name: /Point Arrow/i }));
    const labelInput = screen.getByLabelText('Optional arrow label');
    fireEvent.keyDown(labelInput, { key: 'Escape' });
    expect(screen.queryByTestId('pointing-arrow-banner')).toBeNull();

    // 5. Shift+Drag starting on an <svg> child inside a card resolves card anchor & creates arrow!
    const svgChild = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    beastEl.appendChild(svgChild);
    const oppHeader = document.querySelector<HTMLElement>('[data-arrow-player="p2"]')!;
    const prevElementFromPoint = document.elementFromPoint;
    document.elementFromPoint = vi.fn(() => oppHeader);
    try {
      const addsBefore = dispatched.filter((a) => a.type === 'TABLE_ARROW' && a.op === 'add').length;
      fireEvent.mouseDown(svgChild, { shiftKey: true, button: 0, clientX: 50, clientY: 50 });
      fireEvent.mouseMove(window, { clientX: 120, clientY: 30 });
      fireEvent.mouseUp(window, { clientX: 120, clientY: 30 });
      const addsAfter = dispatched.filter((a) => a.type === 'TABLE_ARROW' && a.op === 'add').length;
      expect(addsAfter).toBe(addsBefore + 1);
    } finally {
      document.elementFromPoint = prevElementFromPoint;
      svgChild.remove();
    }
  });

  it('positions Known badge inside art window for both full and arena card styles and restores custom document.title', () => {
    const state = buildTableState();

    // Full card style: top-[22%] left-1
    const { rerender } = render(
      <HandAndZonesDock
        gameState={state}
        myPlayerId="p1"
        cardStyle="full"
        playableLandIds={new Set()}
        castableSpellIds={new Set()}
        onInspectHover={vi.fn()}
        onInspectPin={vi.fn()}
        onClickHandCard={vi.fn()}
        onClickCastCommander={vi.fn()}
        onOpenZoneViewer={vi.fn()}
        onDispatchAction={vi.fn()}
      />
    );
    const fullBadge = screen.getByTestId('known-card-badge-c_own_known');
    expect(fullBadge.className).toContain('top-[22%]');

    // Arena card style: bottom-1 left-1 inside art-crop container
    rerender(
      <HandAndZonesDock
        gameState={state}
        myPlayerId="p1"
        cardStyle="arena"
        playableLandIds={new Set()}
        castableSpellIds={new Set()}
        onInspectHover={vi.fn()}
        onInspectPin={vi.fn()}
        onClickHandCard={vi.fn()}
        onClickCastCommander={vi.fn()}
        onOpenZoneViewer={vi.fn()}
        onDispatchAction={vi.fn()}
      />
    );
    const arenaBadge = screen.getByTestId('known-card-badge-c_own_known');
    expect(arenaBadge.className).toContain('bottom-1');
    expect(arenaBadge.className).toContain('left-1');

    // Hidden-tab document.title pulse preserves custom title and restores on window focus
    const prevTitle = document.title;
    document.title = 'Commander Table — MTG';
    const hiddenDesc = Object.getOwnPropertyDescriptor(document, 'hidden');
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    try {
      const { unmount } = render(
        <GameTableView
          room={buildTestRoom()}
          gameState={buildTableState({ priorityPlayerIndex: 0, activePlayerIndex: 0 })}
          myPlayerId="p1"
          isHost
          onDispatchAction={vi.fn()}
          onExitGame={vi.fn()}
        />
      );
      expect(document.title).toBe('🔔 Your Turn — BH-MTG');
      fireEvent(window, new Event('focus'));
      expect(document.title).toBe('Commander Table — MTG');
      unmount();
    } finally {
      if (hiddenDesc) Object.defineProperty(document, 'hidden', hiddenDesc);
      else delete (document as unknown as { hidden?: boolean }).hidden;
      document.title = prevTitle;
    }
  });

  it('pauses unified baseline autoSkipEmptyUpkeepDraw when a one_shot Phase Reminder fires in GameTableView', () => {
    vi.useFakeTimers();
    const dispatched: GameAction[] = [];
    const room = buildTestRoom();
    const mainState = buildTableState({
      step: 'precombat_main',
      phase: 'precombat_main',
      turnNumber: 1,
      actionSequence: 1,
    });

    const { rerender } = render(
      <GameTableView
        room={room}
        gameState={mainState}
        myPlayerId="p1"
        isHost
        enableBaselineAutoPass
        onDispatchAction={(a) => dispatched.push(a)}
        onExitGame={vi.fn()}
      />
    );

    // Pin a one_shot reminder on Upkeep
    fireEvent.click(screen.getByTestId('topbar-reminders-btn'));
    fireEvent.change(screen.getByLabelText('Reminder phase'), { target: { value: 'upkeep' } });
    fireEvent.change(screen.getByLabelText('Reminder frequency'), { target: { value: 'one_shot' } });
    fireEvent.change(screen.getByPlaceholderText(/Pay for Pact of Negation/i), {
      target: { value: 'Stop for upkeep pact!' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Pin$/i }));
    fireEvent.click(screen.getByLabelText('Close Phase Reminders'));

    // Enter Turn 2 Upkeep with empty stack & no instants -> one_shot fires AND MUST pause autoSkipEmptyUpkeepDraw!
    const upkeepState = buildTableState({
      step: 'upkeep',
      phase: 'beginning',
      turnNumber: 2,
      actionSequence: 2,
      cards: {
        c_my_beast: makeInstance(
          'c_my_beast',
          makeCard({ name: 'Questing Beast', typeLine: 'Legendary Creature — Beast', power: '4', toughness: '4' }),
          'p1',
          'battlefield'
        ),
      },
      zones: {
        libraries: { p1: [], p2: [] },
        hands: { p1: [], p2: [] },
        battlefield: ['c_my_beast'],
        graveyards: { p1: [], p2: [] },
        exile: [],
        command: { p1: [], p2: [] },
      },
    });
    act(() => {
      rerender(
        <GameTableView
          room={room}
          gameState={upkeepState}
          myPlayerId="p1"
          isHost
          enableBaselineAutoPass
          onDispatchAction={(a) => dispatched.push(a)}
          onExitGame={vi.fn()}
        />
      );
    });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(screen.getByTestId('phase-reminder-banners')).toHaveTextContent('Stop for upkeep pact!');
    expect(dispatched.filter((a) => a.type === 'PASS_PRIORITY').length).toBe(0);

    // Move to Turn 2 Draw (no reminder pinned there) -> unified baseline auto-skip resumes cleanly!
    const drawState = { ...upkeepState, step: 'draw' as const, actionSequence: 3 };
    act(() => {
      rerender(
        <GameTableView
          room={room}
          gameState={drawState}
          myPlayerId="p1"
          isHost
          enableBaselineAutoPass
          onDispatchAction={(a) => dispatched.push(a)}
          onExitGame={vi.fn()}
        />
      );
    });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(dispatched.filter((a) => a.type === 'PASS_PRIORITY').length).toBe(1);
  });

  it('enforces strict Spectator Isolation for Table Arrows, Phase Reminders, and Hidden-Tab Title Pulse', () => {
    const dispatched: GameAction[] = [];
    const pinnedArrow: TableArrow = {
      id: 'arr-spec-1',
      authorPlayerId: 'p1',
      authorName: 'Ben',
      color: '#38bdf8',
      from: { kind: 'card', id: 'c_my_beast' },
      to: { kind: 'player', id: 'p2' },
      label: 'Watch this!',
      pinned: true,
      createdAt: Date.now(),
      expiresAt: null,
    };
    const room: GameRoom = { ...buildTestRoom(), tableArrows: [pinnedArrow] };
    const state = buildTableState({ priorityPlayerIndex: 0, activePlayerIndex: 0 });

    const prevTitle = document.title;
    document.title = 'Spectator View — MTG';
    const hiddenDesc = Object.getOwnPropertyDescriptor(document, 'hidden');
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });

    try {
      const { unmount } = render(
        <GameTableView
          room={room}
          gameState={state}
          myPlayerId="p1"
          isHost={false}
          isSpectator
          onDispatchAction={(a) => dispatched.push(a)}
          onExitGame={vi.fn()}
        />
      );

      // 1. Spectators see active arrows read-only, with NO Clear/Pin controls pill
      expect(screen.getByTestId('table-arrows-overlay')).toBeInTheDocument();
      expect(screen.queryByTestId('table-arrows-controls')).toBeNull();

      // 2. Spectators have NO Phase Reminders button
      expect(screen.queryByTestId('topbar-reminders-btn')).toBeNull();

      // 3. Hidden-tab title NEVER pulses for spectators
      expect(document.title).toBe('Spectator View — MTG');

      // 4. Shift+Drag & Escape NEVER emit TABLE_ARROW mutations for spectators
      const beastEl = document.querySelector<HTMLElement>('[data-card-id="c_my_beast"]');
      const oppHeader = document.querySelector<HTMLElement>('[data-arrow-player="p2"]');
      if (beastEl && oppHeader) {
        const prevFromPoint = document.elementFromPoint;
        document.elementFromPoint = vi.fn(() => oppHeader);
        try {
          fireEvent.mouseDown(beastEl, { shiftKey: true, button: 0, clientX: 50, clientY: 50 });
          fireEvent.mouseMove(window, { clientX: 120, clientY: 30 });
          fireEvent.mouseUp(window, { clientX: 120, clientY: 30 });
        } finally {
          document.elementFromPoint = prevFromPoint;
        }
      }
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(dispatched.filter((a) => a.type === 'TABLE_ARROW').length).toBe(0);
      unmount();
    } finally {
      if (hiddenDesc) Object.defineProperty(document, 'hidden', hiddenDesc);
      else delete (document as unknown as { hidden?: boolean }).hidden;
      document.title = prevTitle;
    }
  });
});
