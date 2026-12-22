import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import type { CardData, CardInstance, GameState, PlayerState } from '@/types';
import {
  KeywordBadgeStrip,
  TableVfxLayer,
  detectVfxDiff,
  getCardVfxClass,
  useGameVfx,
  type GameVfxState,
  type VfxEvent,
} from '@/ui/vfx';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function makeCardData(overrides: Partial<CardData> = {}): CardData {
  return {
    id: 'card-1',
    oracleId: 'oracle-1',
    name: 'Serra Angel',
    manaCost: '{3}{W}{W}',
    cmc: 5,
    typeLine: 'Creature — Angel',
    oracleText: 'Flying, vigilance',
    colors: ['W'],
    colorIdentity: ['W'],
    keywords: ['Flying', 'Vigilance'],
    power: '4',
    toughness: '4',
    legalities: { commander: 'legal' },
    set: 'fdn',
    collectorNumber: '147',
    layout: 'normal',
    ...overrides,
  };
}

function makeCardInstance(overrides: Partial<CardInstance> = {}): CardInstance {
  return {
    instanceId: 'inst-1',
    card: makeCardData(),
    ownerId: 'p1',
    controllerId: 'p1',
    zone: 'battlefield',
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

function makePlayer(overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    id: 'p1',
    uid: 'uid-p1',
    name: 'Alice',
    isBot: false,
    seatIndex: 0,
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

function makeGameState(overrides: Partial<GameState> = {}): GameState {
  const p1 = makePlayer({ id: 'p1', uid: 'uid-p1', name: 'Alice', seatIndex: 0 });
  const p2 = makePlayer({ id: 'p2', uid: 'uid-p2', name: 'Bob', seatIndex: 1 });
  return {
    gameId: 'game-vfx-1',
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
    turnNumber: 3,
    activePlayerIndex: 0,
    priorityPlayerIndex: 0,
    passedPriorityPlayerIds: [],
    phase: 'precombat_main',
    step: 'precombat_main',
    players: [p1, p2],
    cards: {},
    zones: {
      libraries: { p1: [], p2: [] },
      hands: { p1: [], p2: [] },
      battlefield: [],
      graveyards: { p1: [], p2: [] },
      exile: [],
      command: { p1: [], p2: [] },
    },
    stack: [],
    combat: {
      active: false,
      attackers: [],
      blockers: [],
      damageAssigned: false,
    },
    pendingChoice: null,
    log: [],
    rngSeed: 1,
    actionSequence: 10,
    startedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('detectVfxDiff — deterministic MTG mechanic detection', () => {
  it('returns empty diff on initial null state, identical reference, or gameId switch', () => {
    const state = makeGameState();
    expect(detectVfxDiff(null, state)).toEqual({
      events: [],
      cardPulses: {},
      playerLifeDeltas: {},
    });
    expect(detectVfxDiff(state, state)).toEqual({
      events: [],
      cardPulses: {},
      playerLifeDeltas: {},
    });
    const otherGame = makeGameState({ gameId: 'game-vfx-2' });
    expect(detectVfxDiff(state, otherGame)).toEqual({
      events: [],
      cardPulses: {},
      playerLifeDeltas: {},
    });
  });

  it('detects stealing cards (battlefield controllerId change) with steal event and pulse', () => {
    const angelPrev = makeCardInstance({
      instanceId: 'angel-1',
      ownerId: 'p2',
      controllerId: 'p2',
      zone: 'battlefield',
    });
    const angelNext = { ...angelPrev, controllerId: 'p1' };

    const prev = makeGameState({
      cards: { 'angel-1': angelPrev },
      zones: { ...makeGameState().zones, battlefield: ['angel-1'] },
    });
    const next = makeGameState({
      actionSequence: 11,
      cards: { 'angel-1': angelNext },
      zones: { ...makeGameState().zones, battlefield: ['angel-1'] },
    });

    const diff = detectVfxDiff(prev, next, 1000);
    expect(diff.cardPulses['angel-1']).toBe('steal');
    expect(diff.events).toHaveLength(1);
    expect(diff.events[0]).toMatchObject({
      kind: 'steal',
      sourcePlayerId: 'p2',
      targetInstanceId: 'angel-1',
      targetPlayerId: 'p1',
    });
    expect(diff.events[0].detail).toContain('Bob → Alice');
  });

  it('detects destroying permanents (battlefield -> graveyard)', () => {
    const prevCard = makeCardInstance({
      instanceId: 'creature-1',
      card: makeCardData({ name: 'Llanowar Elves' }),
      zone: 'battlefield',
      controllerId: 'p2',
      ownerId: 'p2',
    });
    const nextCard = { ...prevCard, zone: 'graveyard' as const };

    const prev = makeGameState({ cards: { 'creature-1': prevCard } });
    const next = makeGameState({ actionSequence: 12, cards: { 'creature-1': nextCard } });

    const diff = detectVfxDiff(prev, next, 1000);
    expect(diff.cardPulses['creature-1']).toBe('destroy');
    expect(diff.events.some((e) => e.kind === 'destroy' && e.targetInstanceId === 'creature-1')).toBe(true);
  });

  it('detects exiling permanents (battlefield -> exile)', () => {
    const prevCard = makeCardInstance({
      instanceId: 'exile-1',
      card: makeCardData({ name: 'Blightsteel Colossus' }),
      zone: 'battlefield',
    });
    const nextCard = { ...prevCard, zone: 'exile' as const };

    const prev = makeGameState({ cards: { 'exile-1': prevCard } });
    const next = makeGameState({ actionSequence: 13, cards: { 'exile-1': nextCard } });

    const diff = detectVfxDiff(prev, next, 1000);
    expect(diff.cardPulses['exile-1']).toBe('exile');
    expect(diff.events.some((e) => e.kind === 'exile' && e.targetInstanceId === 'exile-1')).toBe(true);
  });

  it('detects countering spells (stack item removed with "countered" log entry)', () => {
    const prev = makeGameState({
      stack: [
        {
          id: 'stack-sol',
          kind: 'spell',
          sourceInstanceId: 'sol-1',
          controllerId: 'p1',
          cardName: 'Sol Ring',
          targets: [],
          automationTier: 'scripted',
          createdAtTurn: 3,
        },
        {
          id: 'stack-cs',
          kind: 'spell',
          sourceInstanceId: 'cs-1',
          controllerId: 'p2',
          cardName: 'Counterspell',
          targets: [{ type: 'stack', stackItemId: 'stack-sol' }],
          automationTier: 'compiled',
          createdAtTurn: 3,
        },
      ],
    });

    const next = makeGameState({
      actionSequence: 14,
      stack: [],
      log: [
        {
          id: 'log-counter-1',
          turn: 3,
          phase: 'precombat_main',
          step: 'precombat_main',
          timestamp: '2026-01-01T00:01:00.000Z',
          category: 'cast',
          actorPlayerId: 'p2',
          cardName: 'Sol Ring',
          message: 'Sol Ring is countered by Counterspell.',
        },
      ],
    });

    const diff = detectVfxDiff(prev, next, 1000);
    expect(diff.cardPulses['sol-1']).toBe('counter');
    expect(diff.events).toHaveLength(1);
    expect(diff.events[0]).toMatchObject({
      kind: 'counter',
      sourceInstanceId: 'sol-1',
      targetInstanceId: 'sol-1',
      targetPlayerId: 'p1',
    });
    expect(diff.events[0].label).toContain('Sol Ring');
  });

  it('detects combat damage on players and marked damage on creatures', () => {
    const bearPrev = makeCardInstance({
      instanceId: 'bear-1',
      card: makeCardData({ name: 'Grizzly Bears' }),
      zone: 'battlefield',
      damageMarked: 0,
    });
    const bearNext = { ...bearPrev, damageMarked: 2 };

    const base = makeGameState({ phase: 'combat', step: 'combat_damage' });
    const prev = makeGameState({
      phase: 'combat',
      step: 'combat_damage',
      cards: { 'bear-1': bearPrev },
    });
    const next = makeGameState({
      actionSequence: 15,
      phase: 'combat',
      step: 'combat_damage',
      players: [
        base.players[0],
        { ...base.players[1], life: 34 },
      ],
      cards: { 'bear-1': bearNext },
    });

    const diff = detectVfxDiff(prev, next, 1000);
    expect(diff.cardPulses['bear-1']).toBe('damage');
    expect(diff.playerLifeDeltas['p2']?.delta).toBe(-6);
    expect(
      diff.events.some((e) => e.kind === 'combat_damage' && e.targetPlayerId === 'p2' && e.amount === 6),
    ).toBe(true);
    expect(
      diff.events.some((e) => e.kind === 'combat_damage' && e.targetInstanceId === 'bear-1' && e.amount === 2),
    ).toBe(true);
  });

  it('detects life gain and non-combat life loss with playerLifeDeltas', () => {
    const base = makeGameState({ phase: 'precombat_main', step: 'precombat_main' });
    const next = makeGameState({
      actionSequence: 16,
      phase: 'precombat_main',
      step: 'precombat_main',
      players: [
        { ...base.players[0], life: 44 },
        { ...base.players[1], life: 37 },
      ],
    });

    const diff = detectVfxDiff(base, next, 1000);
    expect(diff.playerLifeDeltas['p1']?.delta).toBe(4);
    expect(diff.playerLifeDeltas['p2']?.delta).toBe(-3);
    expect(diff.events.some((e) => e.kind === 'life_gain' && e.targetPlayerId === 'p1' && e.amount === 4)).toBe(true);
    expect(diff.events.some((e) => e.kind === 'life_loss' && e.targetPlayerId === 'p2' && e.amount === 3)).toBe(true);
  });

  it('detects summoning permanents, creating tokens, and casting commanders from command zone', () => {
    const prevPermanent = makeCardInstance({
      instanceId: 'perm-1',
      card: makeCardData({ name: 'Rhystic Study', typeLine: 'Enchantment' }),
      zone: 'stack',
    });
    const prevCommander = makeCardInstance({
      instanceId: 'cmd-1',
      card: makeCardData({ name: 'Aurelia, the Warleader' }),
      zone: 'command',
      isCommander: true,
    });
    const token1 = makeCardInstance({
      instanceId: 'tok-1',
      card: makeCardData({ name: 'Soldier', typeLine: 'Token Creature — Soldier' }),
      zone: 'battlefield',
      isToken: true,
    });
    const token2 = makeCardInstance({
      instanceId: 'tok-2',
      card: makeCardData({ name: 'Soldier', typeLine: 'Token Creature — Soldier' }),
      zone: 'battlefield',
      isToken: true,
    });

    const prev = makeGameState({
      cards: { 'perm-1': prevPermanent, 'cmd-1': prevCommander },
    });
    const next = makeGameState({
      actionSequence: 17,
      cards: {
        'perm-1': { ...prevPermanent, zone: 'battlefield' },
        'cmd-1': { ...prevCommander, zone: 'battlefield' },
        'tok-1': token1,
        'tok-2': token2,
      },
    });

    const diff = detectVfxDiff(prev, next, 1000);
    expect(diff.cardPulses['perm-1']).toBe('summon');
    expect(diff.cardPulses['cmd-1']).toBe('summon');
    expect(diff.cardPulses['tok-1']).toBe('summon');
    expect(diff.cardPulses['tok-2']).toBe('summon');
    expect(diff.events.some((e) => e.kind === 'summon' && e.targetInstanceId === 'perm-1')).toBe(true);
    expect(diff.events.some((e) => e.kind === 'commander_cast' && e.targetInstanceId === 'cmd-1')).toBe(true);
    expect(diff.events.some((e) => e.kind === 'token' && e.amount === 2)).toBe(true);
  });

  it('detects buffing via +1/+1 counters and power/toughness modifiers', () => {
    const c1 = makeCardInstance({ instanceId: 'c1', counters: {} });
    const c2 = makeCardInstance({ instanceId: 'c2', tempPowerMod: 0, tempToughnessMod: 0 });

    const prev = makeGameState({ cards: { c1, c2 } });
    const next = makeGameState({
      actionSequence: 18,
      cards: {
        c1: { ...c1, counters: { '+1/+1': 2 } },
        c2: { ...c2, tempPowerMod: 3, tempToughnessMod: 3 },
      },
    });

    const diff = detectVfxDiff(prev, next, 1000);
    expect(diff.cardPulses['c1']).toBe('buff');
    expect(diff.cardPulses['c2']).toBe('buff');
    expect(diff.events.filter((e) => e.kind === 'buff')).toHaveLength(2);
  });

  it('detects bouncing (battlefield -> hand), milling (library -> graveyard), and ramping (land library -> battlefield)', () => {
    const bounceCard = makeCardInstance({
      instanceId: 'b1',
      card: makeCardData({ name: 'Sol Ring', typeLine: 'Artifact' }),
      zone: 'battlefield',
    });
    const millCard1 = makeCardInstance({
      instanceId: 'm1',
      card: makeCardData({ name: 'Brainstorm' }),
      zone: 'library',
    });
    const millCard2 = makeCardInstance({
      instanceId: 'm2',
      card: makeCardData({ name: 'Ponder' }),
      zone: 'library',
    });
    const rampLand = makeCardInstance({
      instanceId: 'r1',
      card: makeCardData({ name: 'Forest', typeLine: 'Basic Land — Forest' }),
      zone: 'library',
    });

    const prev = makeGameState({
      cards: { b1: bounceCard, m1: millCard1, m2: millCard2, r1: rampLand },
    });
    const next = makeGameState({
      actionSequence: 19,
      cards: {
        b1: { ...bounceCard, zone: 'hand' },
        m1: { ...millCard1, zone: 'graveyard' },
        m2: { ...millCard2, zone: 'graveyard' },
        r1: { ...rampLand, zone: 'battlefield' },
      },
    });

    const diff = detectVfxDiff(prev, next, 1000);
    expect(diff.events.some((e) => e.kind === 'bounce' && e.targetInstanceId === 'b1')).toBe(true);
    expect(diff.events.some((e) => e.kind === 'mill' && e.amount === 2)).toBe(true);
    expect(diff.events.some((e) => e.kind === 'ramp' && e.targetInstanceId === 'r1')).toBe(true);
    expect(diff.cardPulses['r1']).toBe('summon');
  });

  it('coalesces Commander mass events (>=3 simultaneous destroys, bounces, buffs, exiles, creature damage) into single compound banners', () => {
    const cardsPrev: Record<string, CardInstance> = {};
    const cardsNext: Record<string, CardInstance> = {};

    // 4 creatures destroyed in a Wrath of God board wipe
    for (let i = 1; i <= 4; i++) {
      const id = `wipe-${i}`;
      const c = makeCardInstance({
        instanceId: id,
        card: makeCardData({ name: `Angel ${i}` }),
        zone: 'battlefield',
      });
      cardsPrev[id] = c;
      cardsNext[id] = { ...c, zone: 'graveyard' };
    }

    // 3 permanents bounced in Cyclonic Rift
    for (let i = 1; i <= 3; i++) {
      const id = `rift-${i}`;
      const c = makeCardInstance({
        instanceId: id,
        card: makeCardData({ name: `Artifact ${i}`, typeLine: 'Artifact' }),
        zone: 'battlefield',
      });
      cardsPrev[id] = c;
      cardsNext[id] = { ...c, zone: 'hand' };
    }

    // 3 creatures buffed in Craterhoof / Team Buff
    for (let i = 1; i <= 3; i++) {
      const id = `buff-${i}`;
      const c = makeCardInstance({
        instanceId: id,
        card: makeCardData({ name: `Elf ${i}` }),
        zone: 'battlefield',
      });
      cardsPrev[id] = c;
      cardsNext[id] = { ...c, tempPowerMod: 5, tempToughnessMod: 5 };
    }

    const prev = makeGameState({ cards: cardsPrev });
    const next = makeGameState({ actionSequence: 25, cards: cardsNext });
    const diff = detectVfxDiff(prev, next, 2000);

    const destroyEvents = diff.events.filter((e) => e.kind === 'destroy');
    expect(destroyEvents).toHaveLength(1);
    expect(destroyEvents[0].label).toContain('Board Wipe');
    expect(destroyEvents[0].amount).toBe(4);
    expect(diff.cardPulses['wipe-1']).toBe('destroy');
    expect(diff.cardPulses['wipe-4']).toBe('destroy');

    const bounceEvents = diff.events.filter((e) => e.kind === 'bounce');
    expect(bounceEvents).toHaveLength(1);
    expect(bounceEvents[0].label).toContain('Mass Bounce');
    expect(bounceEvents[0].amount).toBe(3);

    const buffEvents = diff.events.filter((e) => e.kind === 'buff');
    expect(buffEvents).toHaveLength(1);
    expect(buffEvents[0].label).toContain('Team Buff');
    expect(buffEvents[0].amount).toBe(3);
    expect(diff.cardPulses['buff-1']).toBe('buff');
  });
});

describe('getCardVfxClass', () => {
  it('emits orthogonal flying plus single highest-priority diegetic rim aura and active pulse', () => {
    expect(getCardVfxClass([])).toBe('');
    // Flying composes with highest-priority rim (Indestructible > Ward > First Strike)
    expect(
      getCardVfxClass(['Flying', 'First Strike', 'Indestructible', 'Ward {2}', 'flying'], 'steal'),
    ).toBe('vfx-kw-flying vfx-kw-indestructible vfx-pulse-steal');
    // Hexproof outranks Deathtouch for single rim
    expect(getCardVfxClass(['Deathtouch', 'Hexproof'], 'buff')).toBe(
      'vfx-kw-hexproof vfx-pulse-buff',
    );
    // Single keyword still resolves cleanly
    expect(getCardVfxClass(['Ward {2}'])).toBe('vfx-kw-ward');
    expect(getCardVfxClass(['Double Strike'])).toBe('vfx-kw-double-strike');
  });
});

describe('KeywordBadgeStrip', () => {
  const ALL_MAJOR_KEYWORDS = [
    'Flying',
    'Trample',
    'Deathtouch',
    'Lifelink',
    'First Strike',
    'Double Strike',
    'Vigilance',
    'Haste',
    'Hexproof',
    'Shroud',
    'Indestructible',
    'Menace',
    'Reach',
    'Defender',
    'Flash',
    'Ward',
  ];

  it('returns null when no keywords are provided', () => {
    const { container } = render(<KeywordBadgeStrip keywords={[]} />);
    expect(container.firstChild).toBeNull();
  });

  it('renders crisp accessible inline SVG badges for all 16 major MTG keywords', () => {
    render(<KeywordBadgeStrip keywords={ALL_MAJOR_KEYWORDS} />);

    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(ALL_MAJOR_KEYWORDS.length);

    for (const kw of ALL_MAJOR_KEYWORDS) {
      const badge = screen.getByText(kw).closest('[role="listitem"]');
      expect(badge).not.toBeNull();
      expect(badge?.querySelector('svg')).not.toBeNull();
      expect(badge).toHaveAttribute('title');
      expect(badge).toHaveAttribute('aria-label');
    }
  });

  it('supports compact icon-only mode and maxVisible overflow indicator', () => {
    render(
      <KeywordBadgeStrip
        keywords={['Flying', 'Vigilance', 'Haste', 'Lifelink', 'Indestructible']}
        compact
        maxVisible={3}
      />,
    );

    expect(screen.queryByText('Flying')).not.toBeInTheDocument();
    expect(screen.getByText('+2')).toBeInTheDocument();
    const listItems = screen.getAllByRole('listitem');
    expect(listItems).toHaveLength(4); // 3 visible icons + 1 overflow pill
  });
});

describe('TableVfxLayer & useGameVfx', () => {
  it('renders nothing when enabled is false', () => {
    const state = makeGameState();
    const vfx: GameVfxState = {
      events: [
        {
          id: 'ev-1',
          kind: 'steal',
          label: 'Serra Angel Stolen',
          detail: 'Bob → Alice',
          createdAt: 1000,
        },
      ],
      cardPulses: { 'inst-1': 'steal' },
      playerLifeDeltas: { p2: { delta: -5, id: 'life-1' } },
      dismissEvent: vi.fn(),
    };

    const { container } = render(<TableVfxLayer gameState={state} vfx={vfx} enabled={false} />);
    expect(container.firstChild).toBeNull();
  });

  it('renders SVG burst, life delta pills, and caps event ribbon at 3 simultaneous banners', () => {
    const state = makeGameState();
    const events: VfxEvent[] = [
      { id: 'e1', kind: 'summon', label: 'Sol Ring Enters', createdAt: 1001 },
      { id: 'e2', kind: 'buff', label: 'Serra Angel Buffed', detail: '+2/+2', createdAt: 1002 },
      { id: 'e3', kind: 'exile', label: 'Blightsteel Exiled', createdAt: 1003 },
      { id: 'e4', kind: 'steal', label: 'Rhystic Study Stolen', detail: 'Bob → Alice', createdAt: 1004 },
    ];
    const vfx: GameVfxState = {
      events,
      cardPulses: {},
      playerLifeDeltas: {
        p1: { delta: 3, id: 'lg-1' },
        p2: { delta: -4, id: 'll-1' },
      },
      dismissEvent: vi.fn(),
    };

    render(<TableVfxLayer gameState={state} vfx={vfx} enabled />);

    const layer = screen.getByTestId('table-vfx-layer');
    expect(layer).toHaveClass('vfx-table-layer');

    const burst = screen.getByTestId('vfx-burst');
    expect(burst).toHaveAttribute('data-vfx-kind', 'steal');
    expect(burst.querySelector('svg')).not.toBeNull();

    const banners = screen.getAllByTestId('vfx-event-banner');
    expect(banners).toHaveLength(3);
    expect(screen.queryByText('Sol Ring Enters')).not.toBeInTheDocument();
    expect(screen.getByText('Rhystic Study Stolen')).toBeInTheDocument();

    const lifePills = screen.getAllByTestId('vfx-life-delta');
    expect(lifePills).toHaveLength(2);
    expect(screen.getByText('+3')).toBeInTheDocument();
    expect(screen.getByText('-4')).toBeInTheDocument();
  });

  it('anchors life popups and traces quadratic Bézier steal arcs when DOM anchors are mounted', () => {
    const state = makeGameState();
    const vfx: GameVfxState = {
      events: [
        {
          id: 'steal-arc-1',
          kind: 'steal',
          label: 'Serra Angel Stolen',
          detail: 'Bob → Alice',
          sourcePlayerId: 'p2',
          targetInstanceId: 'angel-1',
          targetPlayerId: 'p1',
          createdAt: 1000,
        },
      ],
      cardPulses: { 'angel-1': 'steal' },
      playerLifeDeltas: { p2: { delta: -5, id: 'life-dom-1' } },
      dismissEvent: vi.fn(),
    };

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this.dataset.testid === 'table-vfx-layer') {
          return { left: 0, top: 0, right: 900, bottom: 700, width: 900, height: 700, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
        }
        if (this.dataset.vfxPlayer === 'p2') {
          return { left: 400, top: 40, right: 500, bottom: 80, width: 100, height: 40, x: 400, y: 40, toJSON: () => ({}) } as DOMRect;
        }
        if (this.dataset.vfxCard === 'angel-1') {
          return { left: 320, top: 420, right: 420, bottom: 560, width: 100, height: 140, x: 320, y: 420, toJSON: () => ({}) } as DOMRect;
        }
        return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
      });

    try {
      render(
        <div className="relative">
          <div data-vfx-player="p2">Bob 35</div>
          <div data-vfx-card="angel-1">Serra Angel</div>
          <TableVfxLayer gameState={state} vfx={vfx} enabled />
        </div>,
      );

      const bezierLayer = screen.getByTestId('vfx-bezier-layer');
      expect(bezierLayer.querySelector('[data-vfx-arc="steal"] path')).not.toBeNull();

      const lifePill = screen.getByTestId('vfx-life-delta');
      expect(lifePill).toHaveAttribute('data-anchored', 'true');
      expect(lifePill).toHaveTextContent('-5');
    } finally {
      rectSpy.mockRestore();
    }
  });

  it('useGameVfx emits transitions, auto-expires cleanly, and clears when disabled', () => {
    vi.useFakeTimers();

    const cardPrev = makeCardInstance({ instanceId: 'angel-1', controllerId: 'p2', ownerId: 'p2' });
    const prevState = makeGameState({ cards: { 'angel-1': cardPrev } });
    const stolenState = makeGameState({
      actionSequence: 20,
      cards: { 'angel-1': { ...cardPrev, controllerId: 'p1' } },
    });

    const { result, rerender } = renderHook(
      ({ state, enabled }: { state: GameState; enabled: boolean }) => useGameVfx(state, enabled),
      { initialProps: { state: prevState, enabled: true } },
    );

    expect(result.current.events).toHaveLength(0);

    rerender({ state: stolenState, enabled: true });
    expect(result.current.cardPulses['angel-1']).toBe('steal');
    expect(result.current.events).toHaveLength(1);

    act(() => {
      vi.advanceTimersByTime(2600);
    });
    expect(result.current.cardPulses['angel-1']).toBeUndefined();
    expect(result.current.events).toHaveLength(0);

    // Verify disabling immediately clears active VFX
    const destroyedState = makeGameState({
      actionSequence: 21,
      cards: { 'angel-1': { ...cardPrev, controllerId: 'p1', zone: 'graveyard' } },
    });
    rerender({ state: destroyedState, enabled: true });
    expect(result.current.events).toHaveLength(1);

    rerender({ state: destroyedState, enabled: false });
    expect(result.current.events).toHaveLength(0);
    expect(result.current.cardPulses).toEqual({});
  });
});
