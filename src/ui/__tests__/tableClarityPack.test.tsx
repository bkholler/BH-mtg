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
import {
  evaluateTriggeredReminders,
  GameTableView,
  TableArrowsOverlay,
  type PhaseReminder,
} from '@/ui/game';

beforeEach(() => {
  try {
    window.localStorage?.clear();
  } catch {
    // Ignore jsdom storage limits
  }
});

afterEach(() => {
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
});
