import React, { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Coins,
  Copy,
  Crown,
  Dices,
  Eye,
  FastForward,
  Hand,
  Keyboard,
  Layers,
  Moon,
  Plus,
  RotateCcw,
  ScrollText,
  Shuffle,
  Sparkles,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type { CardInstance, GameAction, GameState, ManaColor } from '@/types';
import { MANA_COLORS, MANA_TEXT_COLOR, MANA_TOKEN_VAR } from './helpers';
import {
  ALL_MANUAL_STEPS,
  EXPANDED_TOKEN_PRESETS,
  getCardDisplayLabel,
  QUICK_PLAYER_COUNTERS,
  UNDERCITY_ROOMS,
} from './manualPresets';

export interface ManualTabletopToolbarProps {
  gameState: GameState;
  myPlayerId: string;
  /** Optional imperative trigger to open the Tokens/Copy popover (e.g. Ctrl+T hotkey). */
  tokenDialogTrigger?: number;
  onDispatchAction: (action: GameAction) => void;
  onClose?: () => void;
}

type OpenPopover = 'dice' | 'markers' | 'library' | 'turn' | 'tokens' | 'hotkeys' | null;

const DIE_SIDES = [4, 6, 8, 10, 12, 20, 100];

const FULL_MANUAL_HOTKEYS: Array<{ keys: string; label: string }> = [
  { keys: 'Ctrl + D', label: 'Draw 1 card' },
  { keys: 'Ctrl + S', label: 'Shuffle library' },
  { keys: 'Ctrl + U', label: 'Untap all permanents' },
  { keys: 'Ctrl + I', label: 'Roll d20' },
  { keys: 'Ctrl + F', label: 'Flip a coin' },
  { keys: 'Ctrl + T', label: 'Open Token / Clone dialog' },
  { keys: 'Ctrl + M', label: 'Peek top 3 of library' },
  { keys: 'Ctrl + Enter', label: 'Pass turn' },
  { keys: 'Right-Click Card', label: 'Cockatrice card actions menu' },
  { keys: 'Right-Click Library', label: 'Draw / Mill / Peek / Search / Shuffle menu' },
];

/**
 * Compact Full-Manual Tabletop Toolbar providing 1-click access to EVERY MTG tabletop action:
 * Dice & Coins, Manual Mana Pool, Player Counters/Markers/Emblems, Library & Hand Tools
 * (for self OR any opponent), Phase/Turn/Stack Controls, and Expanded Tokens & Clone Permanent.
 */
export function ManualTabletopToolbar({
  gameState,
  myPlayerId,
  tokenDialogTrigger = 0,
  onDispatchAction,
  onClose,
}: ManualTabletopToolbarProps): React.JSX.Element {
  const [openPopover, setOpenPopover] = useState<OpenPopover>(null);
  const [targetPlayerId, setTargetPlayerId] = useState<string>(myPlayerId);

  // Dice / Coin state
  const [dieCount, setDieCount] = useState<number>(1);
  const [coinCount, setCoinCount] = useState<number>(1);
  const [coinCall, setCoinCall] = useState<'none' | 'heads' | 'tails'>('none');

  // Markers / Counters / Emblems state
  const [customPlayerCounter, setCustomPlayerCounter] = useState<string>('');
  const [emblemName, setEmblemName] = useState<string>('');
  const [emblemText, setEmblemText] = useState<string>('');

  useEffect(() => {
    setTargetPlayerId(myPlayerId);
  }, [myPlayerId]);

  useEffect(() => {
    if (tokenDialogTrigger > 0) {
      setOpenPopover('tokens');
    }
  }, [tokenDialogTrigger]);

  useEffect(() => {
    if (!openPopover) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setOpenPopover(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [openPopover]);

  // Library / Hand state
  const [libCount, setLibCount] = useState<number>(1);
  const [peekCount, setPeekCount] = useState<number>(3);
  const [peekRevealAll, setPeekRevealAll] = useState<boolean>(false);

  // Turn / Stack state
  const [stackSourceName, setStackSourceName] = useState<string>('');
  const [stackAbilityText, setStackAbilityText] = useState<string>('');
  const [stackKind, setStackKind] = useState<'triggered_ability' | 'activated_ability'>('triggered_ability');

  // Token / Copy state
  const [tokenCount, setTokenCount] = useState<number>(1);
  const [tokenTapped, setTokenTapped] = useState<boolean>(false);
  const [customTokenName, setCustomTokenName] = useState<string>('Custom Token');
  const [customTokenPower, setCustomTokenPower] = useState<number>(1);
  const [customTokenToughness, setCustomTokenToughness] = useState<number>(1);
  const [customTokenColors, setCustomTokenColors] = useState<ManaColor[]>(['G']);
  const [customTokenTypeLine, setCustomTokenTypeLine] = useState<string>('Token Creature');
  const [customTokenKeywords, setCustomTokenKeywords] = useState<string>('');
  const [cloneTargetId, setCloneTargetId] = useState<string>('');
  const [cloneCount, setCloneCount] = useState<number>(1);
  const [cloneAs11, setCloneAs11] = useState<boolean>(false);
  const [cloneNonLegendary, setCloneNonLegendary] = useState<boolean>(false);

  const effectiveTargetId = gameState.players.some((p) => p.id === targetPlayerId)
    ? targetPlayerId
    : myPlayerId;
  const targetPlayer =
    gameState.players.find((p) => p.id === effectiveTargetId) ?? gameState.players[0];
  const myPlayer = gameState.players.find((p) => p.id === myPlayerId);
  const isFullManual = gameState.settings.rulesMode === 'full_manual';

  const battlefieldPermanents = useMemo<CardInstance[]>(
    () =>
      gameState.zones.battlefield
        .map((id) => gameState.cards[id])
        .filter((c): c is CardInstance => Boolean(c && (c.card.name !== 'Hidden Card' || c.faceDown))),
    [gameState.zones.battlefield, gameState.cards],
  );

  const effectiveCloneTargetId =
    cloneTargetId && battlefieldPermanents.some((p) => p.instanceId === cloneTargetId)
      ? cloneTargetId
      : battlefieldPermanents[0]?.instanceId ?? '';

  const latestRollLog = useMemo(() => {
    for (let i = gameState.log.length - 1; i >= 0; i--) {
      const entry = gameState.log[i];
      if (/\b(rolled|flipped|coin|d\d+|planar)\b/i.test(entry.message)) {
        return entry.message;
      }
    }
    return null;
  }, [gameState.log]);

  const togglePopover = (key: Exclude<OpenPopover, null>) => {
    setOpenPopover((prev) => (prev === key ? null : key));
  };

  const dayNight = gameState.markers?.dayNight ?? null;
  const myMana = myPlayer?.manaPool ?? { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
  const totalMyMana = MANA_COLORS.reduce((sum, c) => sum + myMana[c], 0);

  return (
    <div
      aria-label="Full Manual Tabletop Toolbar"
      data-testid="manual-tabletop-toolbar"
      className="relative z-30 border-b text-[11px] shrink-0"
      style={{
        backgroundColor: isFullManual
          ? 'rgba(251, 191, 36, 0.08)'
          : 'var(--mtg-chrome-subbar-bg, #141821)',
        borderColor: isFullManual ? 'rgba(251, 191, 36, 0.34)' : 'var(--border-subtle)',
      }}
    >
      {/* Sleek single-line horizontally scrollable strip on mobile; wraps freely on desktop */}
      <div className="flex items-center justify-between gap-2 px-2 sm:px-3 py-1.5 sm:py-1 overflow-x-auto no-scrollbar [scrollbar-width:none] [&::-webkit-scrollbar]:hidden flex-nowrap lg:flex-wrap lg:overflow-visible">
        {/* Left: Quick Action Popover Triggers */}
        <div className="flex items-center gap-1.5 flex-nowrap lg:flex-wrap shrink-0">
          <span
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider shrink-0 whitespace-nowrap"
            style={{
              backgroundColor: 'rgba(251, 191, 36, 0.2)',
              color: 'var(--status-warning)',
              border: '1px solid rgba(251, 191, 36, 0.4)',
            }}
          >
            <Hand className="w-3 h-3 shrink-0" />
            Manual Tools
          </span>

          {/* 1. Dice & Coin */}
          <button
            type="button"
            onClick={() => togglePopover('dice')}
            className="inline-flex items-center gap-1 rounded px-2 py-1 sm:py-0.5 min-h-[30px] sm:min-h-0 text-[11px] font-medium cursor-pointer shrink-0 whitespace-nowrap"
            style={
              openPopover === 'dice'
                ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                : {
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-subtle)',
                  }
            }
          >
            <Dices className="w-3 h-3 shrink-0" />
            Dice / Coin
          </button>

          {/* 2. Markers & Counters */}
          <button
            type="button"
            onClick={() => togglePopover('markers')}
            className="inline-flex items-center gap-1 rounded px-2 py-1 sm:py-0.5 min-h-[30px] sm:min-h-0 text-[11px] font-medium cursor-pointer shrink-0 whitespace-nowrap"
            style={
              openPopover === 'markers'
                ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                : {
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-subtle)',
                  }
            }
          >
            <Crown className="w-3 h-3 shrink-0" style={{ color: openPopover === 'markers' ? '#fff' : 'var(--status-warning)' }} />
            Markers &amp; Counters
          </button>

          {/* 3. Library & Hand */}
          <button
            type="button"
            onClick={() => togglePopover('library')}
            className="inline-flex items-center gap-1 rounded px-2 py-1 sm:py-0.5 min-h-[30px] sm:min-h-0 text-[11px] font-medium cursor-pointer shrink-0 whitespace-nowrap"
            style={
              openPopover === 'library'
                ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                : {
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-subtle)',
                  }
            }
          >
            <BookOpen className="w-3 h-3 shrink-0" />
            Library &amp; Hand
          </button>

          {/* 4. Phase / Turn / Stack */}
          <button
            type="button"
            onClick={() => togglePopover('turn')}
            className="inline-flex items-center gap-1 rounded px-2 py-1 sm:py-0.5 min-h-[30px] sm:min-h-0 text-[11px] font-medium cursor-pointer shrink-0 whitespace-nowrap"
            style={
              openPopover === 'turn'
                ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                : {
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-subtle)',
                  }
            }
          >
            <FastForward className="w-3 h-3 shrink-0" />
            Phase / Turn
          </button>

          {/* 5. Tokens & Copy */}
          <button
            type="button"
            onClick={() => togglePopover('tokens')}
            className="inline-flex items-center gap-1 rounded px-2 py-1 sm:py-0.5 min-h-[30px] sm:min-h-0 text-[11px] font-medium cursor-pointer shrink-0 whitespace-nowrap"
            style={
              openPopover === 'tokens'
                ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                : {
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-subtle)',
                  }
            }
          >
            <Sparkles className="w-3 h-3 shrink-0" style={{ color: openPopover === 'tokens' ? '#fff' : 'var(--status-buff)' }} />
            Tokens / Copy
          </button>

          {/* 6. Hotkeys Cheat-Sheet */}
          <button
            type="button"
            onClick={() => togglePopover('hotkeys')}
            className="inline-flex items-center gap-1 rounded px-2 py-1 sm:py-0.5 min-h-[30px] sm:min-h-0 text-[11px] font-medium cursor-pointer shrink-0 whitespace-nowrap"
            style={
              openPopover === 'hotkeys'
                ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                : {
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-secondary)',
                    border: '1px solid var(--border-subtle)',
                  }
            }
            title="View Cockatrice-style keyboard shortcuts & right-click menus"
          >
            <Keyboard className="w-3 h-3 shrink-0" />
            Hotkeys
          </button>

          {/* Quick 1-click Untap All & Draw 1 & Pass Turn */}
          <div className="h-3.5 w-px shrink-0" style={{ backgroundColor: 'var(--border-subtle)' }} />
          <button
            type="button"
            onClick={() =>
              onDispatchAction({
                type: 'MANUAL_DRAW',
                playerId: myPlayerId,
                targetPlayerId: myPlayerId,
                count: 1,
              })
            }
            className="rounded px-2 py-1 sm:py-0.5 min-h-[30px] sm:min-h-0 text-[11px] font-medium cursor-pointer shrink-0 whitespace-nowrap"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-subtle)',
            }}
            title="Draw 1 card"
          >
            +Draw
          </button>
          <button
            type="button"
            onClick={() =>
              onDispatchAction({
                type: 'UNTAP_ALL',
                playerId: myPlayerId,
                targetPlayerId: myPlayerId,
              })
            }
            className="inline-flex items-center gap-1 rounded px-2 py-1 sm:py-0.5 min-h-[30px] sm:min-h-0 text-[11px] font-medium cursor-pointer shrink-0 whitespace-nowrap"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-secondary)',
              border: '1px solid var(--border-subtle)',
            }}
            title="Untap all your permanents"
          >
            <RotateCcw className="w-3 h-3 shrink-0" />
            Untap
          </button>
          <button
            type="button"
            onClick={() =>
              onDispatchAction({
                type: 'MANUAL_PASS_TURN',
                playerId: myPlayerId,
                untapActiveBoard: true,
              })
            }
            className="rounded px-2 py-1 sm:py-0.5 min-h-[30px] sm:min-h-0 text-[11px] font-semibold cursor-pointer shrink-0 whitespace-nowrap"
            style={{
              backgroundColor: 'rgba(59, 130, 246, 0.16)',
              color: 'var(--accent-hover)',
              border: '1px solid rgba(59, 130, 246, 0.35)',
            }}
            title="Pass to next player's turn"
          >
            Next Turn
          </button>

          {dayNight && (
            <button
              type="button"
              onClick={() =>
                onDispatchAction({
                  type: 'MANUAL_SET_GAME_MARKER',
                  playerId: myPlayerId,
                  marker: 'day_night',
                  dayNight: dayNight === 'day' ? 'night' : 'day',
                })
              }
              className="inline-flex items-center gap-1 rounded px-2 py-1 sm:py-0.5 min-h-[30px] sm:min-h-0 text-[10px] font-bold uppercase cursor-pointer shrink-0 whitespace-nowrap"
              style={{
                backgroundColor:
                  dayNight === 'day' ? 'rgba(251, 191, 36, 0.2)' : 'rgba(99, 102, 241, 0.22)',
                color: dayNight === 'day' ? '#fde68a' : '#c7d2fe',
                border: `1px solid ${dayNight === 'day' ? 'rgba(251, 191, 36, 0.45)' : 'rgba(129, 140, 248, 0.45)'}`,
              }}
              title="Click to toggle Day / Night"
            >
              {dayNight === 'day' ? <Sun className="w-3 h-3 shrink-0" /> : <Moon className="w-3 h-3 shrink-0" />}
              {dayNight}
            </button>
          )}
        </div>

        {/* Right: Inline Manual Mana Pool (+W +U +B +R +G +C / Clear) */}
        <div className="flex items-center gap-1 flex-nowrap lg:flex-wrap shrink-0">
          <span className="text-[10px] font-semibold uppercase mr-0.5 shrink-0 whitespace-nowrap" style={{ color: 'var(--text-muted)' }}>
            Mana:
          </span>
          {MANA_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              onClick={() =>
                onDispatchAction({
                  type: 'MANUAL_ADJUST_MANA',
                  playerId: myPlayerId,
                  targetPlayerId: myPlayerId,
                  color,
                  delta: 1,
                })
              }
              onContextMenu={(e) => {
                e.preventDefault();
                onDispatchAction({
                  type: 'MANUAL_ADJUST_MANA',
                  playerId: myPlayerId,
                  targetPlayerId: myPlayerId,
                  color,
                  delta: -1,
                });
              }}
              className="rounded px-2 sm:px-1.5 py-1 sm:py-0.5 min-h-[28px] sm:min-h-0 font-mono text-[10px] font-bold cursor-pointer hover:brightness-110 shrink-0 whitespace-nowrap"
              style={{
                backgroundColor: MANA_TOKEN_VAR[color],
                color: MANA_TEXT_COLOR[color],
              }}
              title={`Click: +1 ${color} mana | Right-click: -1 ${color} mana (current: ${myMana[color]})`}
            >
              +{color}
              {myMana[color] > 0 ? `(${myMana[color]})` : ''}
            </button>
          ))}
          <button
            type="button"
            onClick={() =>
              onDispatchAction({
                type: 'MANUAL_ADJUST_MANA',
                playerId: myPlayerId,
                targetPlayerId: myPlayerId,
                clear: true,
              })
            }
            disabled={totalMyMana === 0}
            className="rounded px-2 sm:px-1.5 py-1 sm:py-0.5 min-h-[28px] sm:min-h-0 text-[10px] font-medium cursor-pointer disabled:opacity-40 shrink-0 whitespace-nowrap"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-secondary)',
              border: '1px solid var(--border-subtle)',
            }}
            title="Clear your floating mana pool"
          >
            Clear
          </button>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Hide Manual Tools bar"
              className="p-1 sm:p-0.5 min-h-[28px] min-w-[28px] sm:min-h-0 sm:min-w-0 flex items-center justify-center rounded hover:bg-white/10 cursor-pointer ml-1 shrink-0"
              style={{ color: 'var(--text-muted)' }}
              title="Hide Manual Tools bar"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* ================================================================= */}
      {/* POPOVERS                                                          */}
      {/* ================================================================= */}

      {/* POPOVER 1: DICE & COIN FLIP */}
      {openPopover === 'dice' && (
        <div
          role="dialog"
          aria-label="Roll Dice and Flip Coins"
          className="absolute left-2 right-2 sm:left-3 sm:right-auto top-full mt-1 z-50 sm:w-[380px] max-w-[calc(100vw-1rem)] max-h-[65dvh] sm:max-h-[75dvh] overflow-y-auto rounded-[var(--radius-md)] border p-3 shadow-2xl space-y-3"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
              <Dices className="w-3.5 h-3.5" style={{ color: 'var(--status-warning)' }} />
              Roll Dice &amp; Flip Coins (Logged to Table)
            </span>
            <button type="button" onClick={() => setOpenPopover(null)} className="p-0.5 cursor-pointer" style={{ color: 'var(--text-muted)' }}>
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span style={{ color: 'var(--text-secondary)' }}>Roll Dice</span>
              <label className="inline-flex items-center gap-1">
                <span style={{ color: 'var(--text-muted)' }}>Qty</span>
                <input
                  type="number"
                  aria-label="Dice count"
                  min={1}
                  max={20}
                  value={dieCount}
                  onChange={(e) => setDieCount(Math.max(1, Math.min(20, Number(e.target.value) || 1)))}
                  className="w-12 rounded px-1.5 py-0.5 font-mono text-xs"
                  style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
                />
              </label>
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {DIE_SIDES.map((sides) => (
                <button
                  key={sides}
                  type="button"
                  onClick={() =>
                    onDispatchAction({
                      type: 'MANUAL_ROLL_DIE',
                      playerId: myPlayerId,
                      sides,
                      count: dieCount,
                    })
                  }
                  className="rounded py-1.5 font-mono text-xs font-semibold cursor-pointer hover:brightness-110"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-strong)',
                  }}
                >
                  {dieCount > 1 ? `${dieCount}d${sides}` : `d${sides}`}
                </button>
              ))}
              <button
                type="button"
                onClick={() =>
                  onDispatchAction({
                    type: 'MANUAL_ROLL_DIE',
                    playerId: myPlayerId,
                    sides: 6,
                    count: 1,
                    kind: 'planar',
                  })
                }
                className="rounded py-1.5 text-[10px] font-semibold cursor-pointer"
                style={{
                  backgroundColor: 'rgba(167, 139, 250, 0.16)',
                  color: '#c4b5fd',
                  border: '1px solid rgba(167, 139, 250, 0.35)',
                }}
              >
                Planar
              </button>
            </div>
          </div>

          <div className="pt-2 border-t space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="inline-flex items-center gap-1" style={{ color: 'var(--text-secondary)' }}>
                <Coins className="w-3 h-3" style={{ color: 'var(--status-warning)' }} />
                Flip Coin(s)
              </span>
              <div className="flex items-center gap-1.5">
                <select
                  aria-label="Coin call"
                  value={coinCall}
                  onChange={(e) => setCoinCall(e.target.value as 'none' | 'heads' | 'tails')}
                  className="rounded px-1.5 py-0.5 text-[11px]"
                  style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
                >
                  <option value="none">No call</option>
                  <option value="heads">Call Heads</option>
                  <option value="tails">Call Tails</option>
                </select>
                <input
                  type="number"
                  aria-label="Coin count"
                  min={1}
                  max={20}
                  value={coinCount}
                  onChange={(e) => setCoinCount(Math.max(1, Math.min(20, Number(e.target.value) || 1)))}
                  className="w-12 rounded px-1.5 py-0.5 font-mono text-xs"
                  style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
                />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() =>
                  onDispatchAction({
                    type: 'MANUAL_FLIP_COIN',
                    playerId: myPlayerId,
                    count: 1,
                    called: coinCall === 'none' ? undefined : coinCall,
                  })
                }
                className="rounded py-1.5 text-xs font-semibold cursor-pointer"
                style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
              >
                Flip 1 Coin
              </button>
              <button
                type="button"
                onClick={() =>
                  onDispatchAction({
                    type: 'MANUAL_FLIP_COIN',
                    playerId: myPlayerId,
                    count: 2,
                    called: coinCall === 'none' ? undefined : coinCall,
                  })
                }
                className="rounded py-1.5 text-xs font-medium cursor-pointer"
                style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)', border: '1px solid var(--border-strong)' }}
              >
                Flip 2 (Thumb)
              </button>
              <button
                type="button"
                onClick={() =>
                  onDispatchAction({
                    type: 'MANUAL_FLIP_COIN',
                    playerId: myPlayerId,
                    count: coinCount,
                    called: coinCall === 'none' ? undefined : coinCall,
                  })
                }
                className="rounded py-1.5 text-xs font-medium cursor-pointer"
                style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)', border: '1px solid var(--border-strong)' }}
              >
                Flip {coinCount}
              </button>
            </div>
          </div>

          {latestRollLog && (
            <div
              className="rounded px-2.5 py-1.5 text-[11px] font-mono"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                color: 'var(--status-warning)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              Last: {latestRollLog}
            </div>
          )}
        </div>
      )}

      {/* POPOVER 2: PLAYER COUNTERS, MARKERS & EMBLEMS */}
      {openPopover === 'markers' && targetPlayer && (
        <div
          role="dialog"
          aria-label="Player Counters, Markers and Emblems"
          className="absolute left-2 right-2 sm:left-3 sm:right-auto top-full mt-1 z-50 sm:w-[440px] max-w-[calc(100vw-1rem)] max-h-[65dvh] sm:max-h-[75dvh] overflow-y-auto rounded-[var(--radius-md)] border p-3 shadow-2xl space-y-3"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
              <Crown className="w-3.5 h-3.5" style={{ color: 'var(--status-warning)' }} />
              Counters, Markers &amp; Emblems
            </span>
            <button type="button" onClick={() => setOpenPopover(null)} className="p-0.5 cursor-pointer" style={{ color: 'var(--text-muted)' }}>
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Target Player Selector */}
          <label className="flex items-center gap-2 text-[11px]">
            <span style={{ color: 'var(--text-secondary)' }}>Player:</span>
            <select
              aria-label="Markers target player"
              value={targetPlayer.id}
              onChange={(e) => setTargetPlayerId(e.target.value)}
              className="flex-1 rounded px-2 py-1 text-xs outline-none"
              style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-strong)' }}
            >
              {gameState.players.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} {p.id === myPlayerId ? '(You)' : ''} — Life {p.life}
                </option>
              ))}
            </select>
          </label>

          {/* Player Counters: Poison + Energy/Experience/Rad/Storm/Ticket/Speed */}
          <div className="rounded border p-2.5 space-y-2" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
            <span className="text-[10px] font-semibold uppercase tracking-wider block" style={{ color: 'var(--text-muted)' }}>
              Player Counters
            </span>
            <div className="grid grid-cols-2 gap-1.5">
              {/* Poison */}
              <div className="flex items-center justify-between rounded px-2 py-1 border" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
                <span className="text-[11px]">Poison: <strong className="font-mono">{targetPlayer.poison}</strong></span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-label="Decrease Poison"
                    onClick={() => onDispatchAction({ type: 'MANUAL_ADJUST_POISON', playerId: myPlayerId, targetPlayerId: targetPlayer.id, delta: -1 })}
                    className="rounded px-1.5 py-0.5 font-mono text-[10px] cursor-pointer"
                    style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--status-damage)' }}
                  >
                    -1
                  </button>
                  <button
                    type="button"
                    aria-label="Increase Poison"
                    onClick={() => onDispatchAction({ type: 'MANUAL_ADJUST_POISON', playerId: myPlayerId, targetPlayerId: targetPlayer.id, delta: 1 })}
                    className="rounded px-1.5 py-0.5 font-mono text-[10px] cursor-pointer"
                    style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--status-buff)' }}
                  >
                    +1
                  </button>
                </div>
              </div>

              {QUICK_PLAYER_COUNTERS.map((ctr) => {
                const current = targetPlayer.playerCounters?.[ctr.key] ?? 0;
                return (
                  <div
                    key={ctr.key}
                    className="flex items-center justify-between rounded px-2 py-1 border"
                    style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                  >
                    <span className="text-[11px] truncate">
                      {ctr.label}: <strong className="font-mono">{current}</strong>
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        aria-label={`Decrease ${ctr.label}`}
                        onClick={() =>
                          onDispatchAction({
                            type: 'MANUAL_ADJUST_PLAYER_COUNTER',
                            playerId: myPlayerId,
                            targetPlayerId: targetPlayer.id,
                            counterType: ctr.key,
                            delta: -1,
                          })
                        }
                        className="rounded px-1.5 py-0.5 font-mono text-[10px] cursor-pointer"
                        style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--status-damage)' }}
                      >
                        -1
                      </button>
                      <button
                        type="button"
                        aria-label={`Increase ${ctr.label}`}
                        onClick={() =>
                          onDispatchAction({
                            type: 'MANUAL_ADJUST_PLAYER_COUNTER',
                            playerId: myPlayerId,
                            targetPlayerId: targetPlayer.id,
                            counterType: ctr.key,
                            delta: 1,
                          })
                        }
                        className="rounded px-1.5 py-0.5 font-mono text-[10px] cursor-pointer"
                        style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--status-buff)' }}
                      >
                        +1
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Custom Player Counter */}
            <div className="flex gap-1.5">
              <input
                type="text"
                value={customPlayerCounter}
                onChange={(e) => setCustomPlayerCounter(e.target.value)}
                placeholder="Custom player counter..."
                className="flex-1 min-w-0 rounded px-2 py-1 text-xs outline-none"
                style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
              />
              <button
                type="button"
                disabled={!customPlayerCounter.trim()}
                onClick={() => {
                  if (!customPlayerCounter.trim()) return;
                  onDispatchAction({
                    type: 'MANUAL_ADJUST_PLAYER_COUNTER',
                    playerId: myPlayerId,
                    targetPlayerId: targetPlayer.id,
                    counterType: customPlayerCounter.trim(),
                    delta: 1,
                  });
                }}
                className="rounded px-2 py-1 text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
              >
                +1
              </button>
            </div>
          </div>

          {/* Commander Tax */}
          {targetPlayer.commanders.length > 0 && (
            <div className="rounded border p-2.5 space-y-1.5" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
              <span className="text-[10px] font-semibold uppercase tracking-wider block" style={{ color: 'var(--text-muted)' }}>
                Commander Tax
              </span>
              {targetPlayer.commanders.map((cmdId) => {
                const cmd = gameState.cards[cmdId];
                const tax = targetPlayer.commanderTax[cmdId] ?? 0;
                return (
                  <div key={cmdId} className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate">{cmd?.card.name ?? 'Commander'}</span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          onDispatchAction({
                            type: 'MANUAL_ADJUST_COMMANDER_TAX',
                            playerId: myPlayerId,
                            targetPlayerId: targetPlayer.id,
                            commanderInstanceId: cmdId,
                            delta: -2,
                          })
                        }
                        className="rounded px-1.5 py-0.5 font-mono text-[10px] cursor-pointer"
                        style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-buff)', border: '1px solid var(--border-subtle)' }}
                      >
                        -2
                      </button>
                      <span className="font-mono font-bold px-1">+{tax}</span>
                      <button
                        type="button"
                        onClick={() =>
                          onDispatchAction({
                            type: 'MANUAL_ADJUST_COMMANDER_TAX',
                            playerId: myPlayerId,
                            targetPlayerId: targetPlayer.id,
                            commanderInstanceId: cmdId,
                            delta: 2,
                          })
                        }
                        className="rounded px-1.5 py-0.5 font-mono text-[10px] cursor-pointer"
                        style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-damage)', border: '1px solid var(--border-subtle)' }}
                      >
                        +2
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Game Markers: Monarch, Initiative, Dungeon Room, Ring Level, City's Blessing, Day/Night */}
          <div className="rounded border p-2.5 space-y-2.5" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
            <span className="text-[10px] font-semibold uppercase tracking-wider block" style={{ color: 'var(--text-muted)' }}>
              Table &amp; Player Markers
            </span>

            <div className="grid grid-cols-3 gap-1.5">
              {(() => {
                const isMonarch =
                  (gameState.markers?.monarchPlayerId ?? gameState.monarchPlayerId) === targetPlayer.id;
                return (
                  <button
                    type="button"
                    onClick={() =>
                      onDispatchAction({
                        type: 'MANUAL_SET_GAME_MARKER',
                        playerId: myPlayerId,
                        marker: 'monarch',
                        targetPlayerId: isMonarch ? null : targetPlayer.id,
                      })
                    }
                    className="rounded py-1.5 px-2 text-[11px] font-semibold cursor-pointer"
                    style={
                      isMonarch
                        ? { backgroundColor: 'var(--status-warning)', color: '#0c0e12' }
                        : { backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }
                    }
                  >
                    {isMonarch ? '✓ Monarch' : 'Monarch'}
                  </button>
                );
              })()}

              {(() => {
                const isInit = gameState.markers?.initiativePlayerId === targetPlayer.id;
                return (
                  <button
                    type="button"
                    onClick={() =>
                      onDispatchAction({
                        type: 'MANUAL_SET_GAME_MARKER',
                        playerId: myPlayerId,
                        marker: 'initiative',
                        targetPlayerId: isInit ? null : targetPlayer.id,
                      })
                    }
                    className="rounded py-1.5 px-2 text-[11px] font-semibold cursor-pointer"
                    style={
                      isInit
                        ? { backgroundColor: 'var(--status-buff)', color: '#08150d' }
                        : { backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }
                    }
                  >
                    {isInit ? '✓ Initiative' : 'Initiative'}
                  </button>
                );
              })()}

              {(() => {
                const hasBlessing = Boolean(gameState.markers?.citysBlessingByPlayer?.[targetPlayer.id]);
                return (
                  <button
                    type="button"
                    onClick={() =>
                      onDispatchAction({
                        type: 'MANUAL_SET_GAME_MARKER',
                        playerId: myPlayerId,
                        marker: 'citys_blessing',
                        targetPlayerId: targetPlayer.id,
                        citysBlessing: !hasBlessing,
                      })
                    }
                    className="rounded py-1.5 px-2 text-[11px] font-semibold cursor-pointer"
                    style={
                      hasBlessing
                        ? { backgroundColor: '#a78bfa', color: '#110c21' }
                        : { backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }
                    }
                  >
                    {hasBlessing ? "✓ Blessing" : "City's Blessing"}
                  </button>
                );
              })()}
            </div>

            {/* Ring Level (0-4) */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>Ring Level:</span>
              <div className="flex items-center gap-1">
                {[0, 1, 2, 3, 4].map((lvl) => {
                  const active = (gameState.markers?.ringLevelByPlayer?.[targetPlayer.id] ?? 0) === lvl;
                  return (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() =>
                        onDispatchAction({
                          type: 'MANUAL_SET_GAME_MARKER',
                          playerId: myPlayerId,
                          marker: 'ring_level',
                          targetPlayerId: targetPlayer.id,
                          ringLevel: lvl,
                        })
                      }
                      className="w-7 rounded py-0.5 font-mono text-[11px] font-bold cursor-pointer"
                      style={
                        active
                          ? { backgroundColor: 'var(--status-warning)', color: '#0c0e12' }
                          : { backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }
                      }
                    >
                      {lvl}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Day / Night */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>Day / Night:</span>
              <div className="flex items-center gap-1">
                {([
                  { value: null, label: 'None' },
                  { value: 'day' as const, label: 'Day' },
                  { value: 'night' as const, label: 'Night' },
                ]).map((opt) => (
                  <button
                    key={String(opt.value)}
                    type="button"
                    onClick={() =>
                      onDispatchAction({
                        type: 'MANUAL_SET_GAME_MARKER',
                        playerId: myPlayerId,
                        marker: 'day_night',
                        dayNight: opt.value,
                      })
                    }
                    className="rounded px-2 py-0.5 text-[11px] font-semibold cursor-pointer"
                    style={
                      dayNight === opt.value
                        ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                        : { backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }
                    }
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Dungeon / Undercity Room */}
            <div className="flex items-center gap-1.5">
              <select
                aria-label="Dungeon room"
                value={gameState.markers?.dungeonRoomByPlayer?.[targetPlayer.id] ?? ''}
                onChange={(e) => {
                  const room = e.target.value;
                  onDispatchAction({
                    type: 'MANUAL_SET_GAME_MARKER',
                    playerId: myPlayerId,
                    marker: 'dungeon_room',
                    targetPlayerId: targetPlayer.id,
                    dungeonRoom: room || null,
                  });
                }}
                className="flex-1 rounded px-2 py-1 text-[11px] outline-none"
                style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
              >
                <option value="">Dungeon / Undercity Room (None)</option>
                {UNDERCITY_ROOMS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Emblems */}
          <div className="rounded border p-2.5 space-y-2" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
            <span className="text-[10px] font-semibold uppercase tracking-wider flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
              <ScrollText className="w-3 h-3" />
              Create Emblem ({targetPlayer.name})
            </span>
            <div className="space-y-1.5">
              <input
                type="text"
                value={emblemName}
                onChange={(e) => setEmblemName(e.target.value)}
                placeholder="Emblem name (e.g. Teferi Emblem)"
                className="w-full rounded px-2 py-1 text-xs outline-none"
                style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
              />
              <div className="flex flex-wrap sm:flex-nowrap gap-1.5">
                <input
                  type="text"
                  value={emblemText}
                  onChange={(e) => setEmblemText(e.target.value)}
                  placeholder="Emblem rules text..."
                  className="flex-1 min-w-0 rounded px-2 py-1 text-xs outline-none"
                  style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
                />
                <button
                  type="button"
                  disabled={!emblemName.trim()}
                  onClick={() => {
                    if (!emblemName.trim()) return;
                    onDispatchAction({
                      type: 'MANUAL_SET_GAME_MARKER',
                      playerId: myPlayerId,
                      marker: 'add_emblem',
                      targetPlayerId: targetPlayer.id,
                      emblem: {
                        name: emblemName.trim(),
                        text: emblemText.trim() || emblemName.trim(),
                      },
                    });
                    setEmblemName('');
                    setEmblemText('');
                  }}
                  className="rounded px-2.5 py-1 text-xs font-semibold cursor-pointer disabled:opacity-40"
                  style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
                >
                  Create Emblem
                </button>
              </div>
            </div>

            {(targetPlayer.emblems ?? []).length > 0 && (
              <div className="space-y-1 pt-1">
                {(targetPlayer.emblems ?? []).map((em) => (
                  <div
                    key={em.id}
                    className="flex items-center justify-between gap-2 rounded px-2 py-1 text-[11px]"
                    style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}
                  >
                    <div className="min-w-0">
                      <strong className="block truncate">{em.name}</strong>
                      <span className="text-[10px] block truncate" style={{ color: 'var(--text-muted)' }}>
                        {em.text}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        onDispatchAction({
                          type: 'MANUAL_SET_GAME_MARKER',
                          playerId: myPlayerId,
                          marker: 'remove_emblem',
                          targetPlayerId: targetPlayer.id,
                          emblemId: em.id,
                        })
                      }
                      aria-label={`Remove emblem ${em.name}`}
                      className="p-1 cursor-pointer shrink-0"
                      style={{ color: 'var(--status-damage)' }}
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* POPOVER 3: LIBRARY & HAND TOOLS (Self OR Any Opponent!) */}
      {openPopover === 'library' && targetPlayer && (
        <div
          role="dialog"
          aria-label="Library and Hand Tools"
          className="absolute left-2 right-2 sm:left-3 sm:right-auto top-full mt-1 z-50 sm:w-[420px] max-w-[calc(100vw-1rem)] max-h-[65dvh] sm:max-h-[75dvh] overflow-y-auto rounded-[var(--radius-md)] border p-3 shadow-2xl space-y-3"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
              <BookOpen className="w-3.5 h-3.5" style={{ color: 'var(--accent-hover)' }} />
              Library &amp; Hand Tools (Any Player)
            </span>
            <button type="button" onClick={() => setOpenPopover(null)} className="p-0.5 cursor-pointer" style={{ color: 'var(--text-muted)' }}>
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <label className="flex items-center gap-2 text-[11px]">
            <span style={{ color: 'var(--text-secondary)' }}>Target Player:</span>
            <select
              aria-label="Library tools target player"
              value={targetPlayer.id}
              onChange={(e) => setTargetPlayerId(e.target.value)}
              className="flex-1 min-w-0 rounded px-2 py-1 text-xs outline-none"
              style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-strong)' }}
            >
              {gameState.players.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} {p.id === myPlayerId ? '(You)' : ''} — Lib {gameState.zones.libraries[p.id]?.length ?? 0} / Hand {gameState.zones.hands[p.id]?.length ?? 0}
                </option>
              ))}
            </select>
          </label>

          {/* Draw / Mill / Exile Top N / Shuffle */}
          <div className="rounded border p-2.5 space-y-2" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="font-semibold">Draw, Mill &amp; Exile Top</span>
              <label className="inline-flex items-center gap-1">
                <span style={{ color: 'var(--text-muted)' }}>N =</span>
                <input
                  type="number"
                  aria-label="Draw or mill count"
                  min={1}
                  max={30}
                  value={libCount}
                  onChange={(e) => setLibCount(Math.max(1, Math.min(30, Number(e.target.value) || 1)))}
                  className="w-12 rounded px-1.5 py-0.5 font-mono text-xs"
                  style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
                />
              </label>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() =>
                  onDispatchAction({
                    type: 'MANUAL_DRAW',
                    playerId: myPlayerId,
                    targetPlayerId: targetPlayer.id,
                    count: libCount,
                  })
                }
                className="rounded py-1.5 text-xs font-semibold cursor-pointer"
                style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
              >
                Draw {libCount}
              </button>
              <button
                type="button"
                onClick={() =>
                  onDispatchAction({
                    type: 'MANUAL_MILL',
                    playerId: myPlayerId,
                    targetPlayerId: targetPlayer.id,
                    count: libCount,
                  })
                }
                className="rounded py-1.5 text-xs font-medium cursor-pointer"
                style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)', border: '1px solid var(--border-strong)' }}
              >
                Mill {libCount}
              </button>
              <button
                type="button"
                onClick={() =>
                  onDispatchAction({
                    type: 'MANUAL_EXILE_TOP',
                    playerId: myPlayerId,
                    targetPlayerId: targetPlayer.id,
                    count: libCount,
                    faceDown: false,
                  })
                }
                className="rounded py-1.5 text-[11px] font-medium cursor-pointer"
                style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-warning)', border: '1px solid var(--border-subtle)' }}
              >
                Exile Top {libCount}
              </button>
              <button
                type="button"
                onClick={() =>
                  onDispatchAction({
                    type: 'MANUAL_EXILE_TOP',
                    playerId: myPlayerId,
                    targetPlayerId: targetPlayer.id,
                    count: libCount,
                    faceDown: true,
                    visibleToPlayerIds: [myPlayerId],
                  })
                }
                className="rounded py-1.5 text-[11px] font-medium cursor-pointer"
                style={{ backgroundColor: 'rgba(251, 191, 36, 0.14)', color: 'var(--status-warning)', border: '1px solid rgba(251, 191, 36, 0.35)' }}
              >
                Exile Top {libCount} Face-Down
              </button>
            </div>
            <button
              type="button"
              onClick={() =>
                onDispatchAction({
                  type: 'MANUAL_SHUFFLE_LIBRARY',
                  playerId: myPlayerId,
                  targetPlayerId: targetPlayer.id,
                })
              }
              className="w-full inline-flex items-center justify-center gap-1 rounded py-1.5 text-xs font-medium cursor-pointer"
              style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
            >
              <Shuffle className="w-3.5 h-3.5" />
              Shuffle {targetPlayer.name}&apos;s Library
            </button>
          </div>

          {/* Scry / Peek Top N / Search Full Library / Peek Hand */}
          <div className="rounded border p-2.5 space-y-2" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="font-semibold flex items-center gap-1">
                <Eye className="w-3 h-3" style={{ color: 'var(--status-warning)' }} />
                Scry / Peek / Search
              </span>
              <div className="flex items-center gap-2">
                <label className="inline-flex items-center gap-1 text-[10px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={peekRevealAll}
                    onChange={(e) => setPeekRevealAll(e.target.checked)}
                  />
                  Reveal to Table
                </label>
                <input
                  type="number"
                  aria-label="Peek count"
                  min={1}
                  max={20}
                  value={peekCount}
                  onChange={(e) => setPeekCount(Math.max(1, Math.min(20, Number(e.target.value) || 1)))}
                  className="w-11 rounded px-1 py-0.5 font-mono text-xs"
                  style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => {
                  onDispatchAction({
                    type: 'MANUAL_PEEK_LIBRARY',
                    playerId: myPlayerId,
                    targetPlayerId: targetPlayer.id,
                    zone: 'library',
                    count: peekCount,
                    from: 'top',
                    revealToAll: peekRevealAll,
                  });
                  setOpenPopover(null);
                }}
                className="rounded py-1.5 text-[11px] font-semibold cursor-pointer"
                style={{ backgroundColor: 'rgba(251, 191, 36, 0.18)', color: 'var(--status-warning)', border: '1px solid rgba(251, 191, 36, 0.4)' }}
              >
                Peek Top {peekCount}
              </button>
              <button
                type="button"
                onClick={() => {
                  onDispatchAction({
                    type: 'MANUAL_PEEK_LIBRARY',
                    playerId: myPlayerId,
                    targetPlayerId: targetPlayer.id,
                    zone: 'library',
                    count: 'all',
                    from: 'top',
                    revealToAll: peekRevealAll,
                  });
                  setOpenPopover(null);
                }}
                className="rounded py-1.5 text-[11px] font-semibold cursor-pointer"
                style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)', border: '1px solid var(--border-strong)' }}
              >
                Search Full Library
              </button>
              <button
                type="button"
                onClick={() => {
                  onDispatchAction({
                    type: 'MANUAL_PEEK_LIBRARY',
                    playerId: myPlayerId,
                    targetPlayerId: targetPlayer.id,
                    zone: 'library',
                    count: peekCount,
                    from: 'bottom',
                    revealToAll: peekRevealAll,
                  });
                  setOpenPopover(null);
                }}
                className="rounded py-1.5 text-[11px] font-medium cursor-pointer"
                style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }}
              >
                Peek Bottom {peekCount}
              </button>
              <button
                type="button"
                onClick={() => {
                  onDispatchAction({
                    type: 'MANUAL_PEEK_LIBRARY',
                    playerId: myPlayerId,
                    targetPlayerId: targetPlayer.id,
                    zone: 'hand',
                    count: 'all',
                    revealToAll: peekRevealAll,
                  });
                  setOpenPopover(null);
                }}
                className="rounded py-1.5 text-[11px] font-medium cursor-pointer"
                style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }}
              >
                Peek Hand
              </button>
              <button
                type="button"
                onClick={() => {
                  onDispatchAction({
                    type: 'MANUAL_PEEK_LIBRARY',
                    playerId: myPlayerId,
                    targetPlayerId: targetPlayer.id,
                    zone: 'exile',
                    count: 'all',
                    revealToAll: peekRevealAll,
                  });
                  setOpenPopover(null);
                }}
                className="col-span-2 rounded py-1.5 text-[11px] font-medium cursor-pointer"
                style={{ backgroundColor: 'rgba(139, 92, 246, 0.14)', color: '#c4b5fd', border: '1px solid rgba(139, 92, 246, 0.35)' }}
                title="Privately peek at target player's exiled cards (including face-down exile like Gonti / Evelyn / Thief of Sanity)"
              >
                Peek Exile (Incl. Face-Down)
              </button>
            </div>
          </div>

          {/* Reveal Hand / Random from Hand */}
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() =>
                onDispatchAction({
                  type: 'MANUAL_REVEAL_CARDS',
                  playerId: myPlayerId,
                  targetPlayerId: targetPlayer.id,
                  revealHand: true,
                  toPlayers: 'all',
                })
              }
              className="rounded py-1.5 text-[11px] font-semibold cursor-pointer"
              style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--accent-hover)', border: '1px solid var(--border-subtle)' }}
            >
              Reveal Hand to Table
            </button>
            <button
              type="button"
              onClick={() =>
                onDispatchAction({
                  type: 'MANUAL_REVEAL_CARDS',
                  playerId: myPlayerId,
                  targetPlayerId: targetPlayer.id,
                  revealTopLibrary: 1,
                  toPlayers: 'all',
                })
              }
              className="rounded py-1.5 text-[11px] font-medium cursor-pointer"
              style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
            >
              Reveal Top of Library
            </button>
            <button
              type="button"
              onClick={() =>
                onDispatchAction({
                  type: 'MANUAL_RANDOM_FROM_HAND',
                  playerId: myPlayerId,
                  targetPlayerId: targetPlayer.id,
                  mode: 'discard',
                  count: 1,
                })
              }
              className="rounded py-1.5 text-[11px] font-medium cursor-pointer"
              style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--status-damage)', border: '1px solid var(--border-subtle)' }}
            >
              Random Discard (1)
            </button>
            <button
              type="button"
              onClick={() =>
                onDispatchAction({
                  type: 'MANUAL_RANDOM_FROM_HAND',
                  playerId: myPlayerId,
                  targetPlayerId: targetPlayer.id,
                  mode: 'exile',
                  count: 1,
                })
              }
              className="rounded py-1.5 text-[11px] font-medium cursor-pointer"
              style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--status-warning)', border: '1px solid var(--border-subtle)' }}
            >
              Random Exile (1)
            </button>
          </div>
        </div>
      )}

      {/* POPOVER 4: PHASE, TURN, BOARD PHASE-OUT & MANUAL STACK ABILITY */}
      {openPopover === 'turn' && targetPlayer && (
        <div
          role="dialog"
          aria-label="Phase and Turn Controls"
          className="absolute left-2 right-2 sm:left-3 sm:right-auto top-full mt-1 z-50 sm:w-[430px] max-w-[calc(100vw-1rem)] max-h-[65dvh] sm:max-h-[75dvh] overflow-y-auto rounded-[var(--radius-md)] border p-3 shadow-2xl space-y-3"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
              <FastForward className="w-3.5 h-3.5" style={{ color: 'var(--accent-hover)' }} />
              Phase, Turn &amp; Stack Controls
            </span>
            <button type="button" onClick={() => setOpenPopover(null)} className="p-0.5 cursor-pointer" style={{ color: 'var(--text-muted)' }}>
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <label className="flex items-center gap-2 text-[11px]">
            <span style={{ color: 'var(--text-secondary)' }}>Active / Target Seat:</span>
            <select
              aria-label="Turn controls target player"
              value={targetPlayer.id}
              onChange={(e) => setTargetPlayerId(e.target.value)}
              className="flex-1 rounded px-2 py-1 text-xs outline-none"
              style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-strong)' }}
            >
              {gameState.players.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} {p.id === myPlayerId ? '(You)' : ''}
                </option>
              ))}
            </select>
          </label>

          {/* Jump to Any Step */}
          <div className="space-y-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-wider block" style={{ color: 'var(--text-muted)' }}>
              Jump to Any Phase / Step
            </span>
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-1">
              {ALL_MANUAL_STEPS.map((s) => {
                const isCurrent = gameState.step === s.step;
                return (
                  <button
                    key={s.step}
                    type="button"
                    onClick={() =>
                      onDispatchAction({
                        type: 'MANUAL_SET_STEP',
                        playerId: myPlayerId,
                        step: s.step,
                        activePlayerId: targetPlayer.id,
                        priorityPlayerId: targetPlayer.id,
                      })
                    }
                    className="rounded py-1 px-1 text-[10px] font-medium cursor-pointer"
                    style={
                      isCurrent
                        ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                        : { backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }
                    }
                  >
                    {s.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Turn & Board Buttons */}
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() =>
                onDispatchAction({
                  type: 'MANUAL_PASS_TURN',
                  playerId: myPlayerId,
                  untapActiveBoard: true,
                })
              }
              className="rounded py-1.5 text-xs font-semibold cursor-pointer"
              style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
            >
              Pass Turn (Next Seat)
            </button>
            <button
              type="button"
              onClick={() =>
                onDispatchAction({
                  type: 'MANUAL_PASS_TURN',
                  playerId: myPlayerId,
                  nextActivePlayerId: targetPlayer.id,
                  extraTurn: true,
                  untapActiveBoard: true,
                })
              }
              className="rounded py-1.5 text-xs font-semibold cursor-pointer"
              style={{ backgroundColor: 'rgba(251, 191, 36, 0.18)', color: 'var(--status-warning)', border: '1px solid rgba(251, 191, 36, 0.4)' }}
            >
              Take Extra Turn
            </button>
            <button
              type="button"
              onClick={() =>
                onDispatchAction({
                  type: 'MANUAL_PASS_TURN',
                  playerId: myPlayerId,
                  nextActivePlayerId: targetPlayer.id,
                  queueExtraTurnOnly: true,
                })
              }
              className="col-span-2 rounded py-1 text-[11px] font-medium cursor-pointer"
              style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--status-warning)', border: '1px solid rgba(251, 191, 36, 0.3)' }}
              title="Queue an extra turn for the selected player without ending the current turn"
            >
              Queue Extra Turn for {targetPlayer.name}
              {gameState.extraTurnQueue && gameState.extraTurnQueue.length > 0
                ? ` (${gameState.extraTurnQueue.length} queued)`
                : ''}
            </button>
            <button
              type="button"
              onClick={() =>
                onDispatchAction({
                  type: 'UNTAP_ALL',
                  playerId: myPlayerId,
                  targetPlayerId: targetPlayer.id,
                })
              }
              className="rounded py-1.5 text-[11px] font-medium cursor-pointer"
              style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
            >
              Untap All ({targetPlayer.name})
            </button>
            <button
              type="button"
              onClick={() =>
                onDispatchAction({
                  type: 'MANUAL_TOGGLE_PHASE_OUT',
                  playerId: myPlayerId,
                  targetPlayerId: targetPlayer.id,
                })
              }
              className="rounded py-1.5 text-[11px] font-medium cursor-pointer"
              style={{ backgroundColor: 'rgba(56, 189, 248, 0.14)', color: '#7dd3fc', border: '1px solid rgba(56, 189, 248, 0.35)' }}
              title="Toggle Phase Out / Phase In all permanents controlled by selected player (Teferi's Protection)"
            >
              Phase Out/In Board
            </button>
          </div>

          {/* Put Trigger / Activated Ability on Stack */}
          <div className="rounded border p-2.5 space-y-2" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
            <span className="text-[10px] font-semibold uppercase tracking-wider flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
              <Layers className="w-3 h-3" />
              Put Trigger / Ability on Stack
            </span>
            <div className="flex gap-1.5">
              <select
                aria-label="Stack item kind"
                value={stackKind}
                onChange={(e) => setStackKind(e.target.value as 'triggered_ability' | 'activated_ability')}
                className="rounded px-2 py-1 text-[11px] shrink-0"
                style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
              >
                <option value="triggered_ability">Trigger</option>
                <option value="activated_ability">Activated</option>
              </select>
              <input
                type="text"
                value={stackSourceName}
                onChange={(e) => setStackSourceName(e.target.value)}
                placeholder="Card / Source name..."
                className="flex-1 min-w-0 rounded px-2 py-1 text-xs outline-none"
                style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
              />
            </div>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={stackAbilityText}
                onChange={(e) => setStackAbilityText(e.target.value)}
                placeholder="Effect description..."
                className="flex-1 min-w-0 rounded px-2 py-1 text-xs outline-none"
                style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
              />
              <button
                type="button"
                disabled={!stackSourceName.trim()}
                onClick={() => {
                  if (!stackSourceName.trim()) return;
                  onDispatchAction({
                    type: 'MANUAL_PUSH_STACK_ITEM',
                    playerId: myPlayerId,
                    kind: stackKind,
                    cardName: stackSourceName.trim(),
                    abilityText: stackAbilityText.trim() || `${stackSourceName.trim()} ability`,
                  });
                  setStackSourceName('');
                  setStackAbilityText('');
                }}
                className="rounded px-2.5 py-1 text-xs font-semibold cursor-pointer disabled:opacity-40"
                style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
              >
                Push Stack
              </button>
            </div>
          </div>
        </div>
      )}

      {/* POPOVER 5: EXPANDED TOKENS & COPY ANY PERMANENT */}
      {openPopover === 'tokens' && targetPlayer && (
        <div
          role="dialog"
          aria-label="Create Tokens and Copy Permanents"
          className="absolute left-2 right-2 sm:left-3 sm:right-auto top-full mt-1 z-50 sm:w-[470px] max-w-[calc(100vw-1rem)] max-h-[65dvh] sm:max-h-[78dvh] overflow-y-auto rounded-[var(--radius-md)] border p-3 shadow-2xl space-y-3"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
              <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--status-buff)' }} />
              Create Token or Copy Permanent
            </span>
            <button type="button" onClick={() => setOpenPopover(null)} className="p-0.5 cursor-pointer" style={{ color: 'var(--text-muted)' }}>
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Controller + Count + Tapped */}
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <select
              aria-label="Token controller"
              value={targetPlayer.id}
              onChange={(e) => setTargetPlayerId(e.target.value)}
              className="flex-1 min-w-[140px] rounded px-2 py-1 text-xs outline-none"
              style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-strong)' }}
            >
              {gameState.players.map((p) => (
                <option key={p.id} value={p.id}>
                  Controller: {p.name}
                </option>
              ))}
            </select>
            <label className="inline-flex items-center gap-1">
              <span>Qty</span>
              <input
                type="number"
                aria-label="Token quantity"
                min={1}
                max={50}
                value={tokenCount}
                onChange={(e) => setTokenCount(Math.max(1, Math.min(50, Number(e.target.value) || 1)))}
                className="w-12 rounded px-1.5 py-0.5 font-mono text-xs"
                style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
              />
            </label>
            <label className="inline-flex items-center gap-1 cursor-pointer">
              <input
                type="checkbox"
                checked={tokenTapped}
                onChange={(e) => setTokenTapped(e.target.checked)}
              />
              Tapped
            </label>
          </div>

          {/* 1-Click Presets */}
          <div className="space-y-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-wider block" style={{ color: 'var(--text-muted)' }}>
              1-Click Token Presets
            </span>
            <div className="flex flex-wrap gap-1">
              {EXPANDED_TOKEN_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() =>
                    onDispatchAction({
                      type: 'MANUAL_CREATE_TOKEN',
                      playerId: myPlayerId,
                      controllerId: targetPlayer.id,
                      name: preset.name,
                      power: preset.power,
                      toughness: preset.toughness,
                      colors: preset.colors,
                      typeLine: preset.typeLine,
                      keywords: preset.keywords,
                      oracleText: preset.oracleText,
                      count: tokenCount,
                      tapped: tokenTapped,
                    })
                  }
                  className="rounded px-2 py-1 text-[10px] font-medium cursor-pointer hover:brightness-110"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  + {preset.label}
                </button>
              ))}
            </div>
          </div>

          {/* Copy Any Battlefield Permanent */}
          <div className="rounded border p-2.5 space-y-2" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
            <span className="text-[10px] font-semibold uppercase tracking-wider flex items-center gap-1" style={{ color: 'var(--accent-hover)' }}>
              <Copy className="w-3 h-3" />
              Copy Any Permanent (Clone / Offspring / Helm)
            </span>
            <div className="flex gap-1.5">
              <select
                aria-label="Permanent to clone"
                value={effectiveCloneTargetId}
                onChange={(e) => setCloneTargetId(e.target.value)}
                className="flex-1 min-w-0 rounded px-2 py-1 text-xs outline-none"
                style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
              >
                {battlefieldPermanents.length === 0 && <option value="">No permanents on battlefield</option>}
                {battlefieldPermanents.map((p) => {
                  const ownerName = gameState.players.find((pl) => pl.id === p.controllerId)?.name ?? '';
                  const label = getCardDisplayLabel(p);
                  return (
                    <option key={p.instanceId} value={p.instanceId}>
                      {label} ({ownerName})
                    </option>
                  );
                })}
              </select>
              <input
                type="number"
                aria-label="Clone count"
                min={1}
                max={20}
                value={cloneCount}
                onChange={(e) => setCloneCount(Math.max(1, Math.min(20, Number(e.target.value) || 1)))}
                className="w-12 rounded px-1.5 py-1 font-mono text-xs"
                style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-3">
                <label className="inline-flex items-center gap-1 cursor-pointer">
                  <input type="checkbox" checked={cloneAs11} onChange={(e) => setCloneAs11(e.target.checked)} />
                  1/1 Copy (Offspring)
                </label>
                <label className="inline-flex items-center gap-1 cursor-pointer">
                  <input type="checkbox" checked={cloneNonLegendary} onChange={(e) => setCloneNonLegendary(e.target.checked)} />
                  Non-Legendary
                </label>
              </div>
              <button
                type="button"
                disabled={!effectiveCloneTargetId}
                onClick={() => {
                  if (!effectiveCloneTargetId) return;
                  onDispatchAction({
                    type: 'MANUAL_CLONE_PERMANENT',
                    playerId: myPlayerId,
                    instanceId: effectiveCloneTargetId,
                    controllerId: targetPlayer.id,
                    count: cloneCount,
                    tapped: tokenTapped,
                    basePowerOverride: cloneAs11 ? 1 : undefined,
                    baseToughnessOverride: cloneAs11 ? 1 : undefined,
                    makeNonLegendary: cloneNonLegendary,
                  });
                }}
                className="rounded px-2.5 py-1 text-xs font-semibold cursor-pointer disabled:opacity-40"
                style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
              >
                Create Copy
              </button>
            </div>
          </div>

          {/* Custom Token Form */}
          <div className="rounded border p-2.5 space-y-2" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
            <span className="text-[10px] font-semibold uppercase tracking-wider block" style={{ color: 'var(--text-muted)' }}>
              Custom Token
            </span>
            <div className="grid grid-cols-4 gap-1.5">
              <input
                type="text"
                aria-label="Custom token name"
                value={customTokenName}
                onChange={(e) => setCustomTokenName(e.target.value)}
                placeholder="Name"
                className="col-span-2 rounded px-2 py-1 text-xs outline-none"
                style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
              />
              <input
                type="number"
                aria-label="Custom token power"
                value={customTokenPower}
                onChange={(e) => setCustomTokenPower(Number(e.target.value) || 0)}
                className="rounded px-2 py-1 font-mono text-xs"
                style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
              />
              <input
                type="number"
                aria-label="Custom token toughness"
                value={customTokenToughness}
                onChange={(e) => setCustomTokenToughness(Number(e.target.value) || 0)}
                className="rounded px-2 py-1 font-mono text-xs"
                style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
              />
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <input
                type="text"
                value={customTokenTypeLine}
                onChange={(e) => setCustomTokenTypeLine(e.target.value)}
                placeholder="Type line..."
                className="rounded px-2 py-1 text-xs outline-none"
                style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
              />
              <input
                type="text"
                value={customTokenKeywords}
                onChange={(e) => setCustomTokenKeywords(e.target.value)}
                placeholder="Keywords (Flying, Haste)"
                className="rounded px-2 py-1 text-xs outline-none"
                style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                {MANA_COLORS.map((c) => {
                  const active = customTokenColors.includes(c);
                  return (
                    <button
                      key={c}
                      type="button"
                      onClick={() =>
                        setCustomTokenColors((prev) =>
                          prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c],
                        )
                      }
                      className="w-6 h-6 rounded-full font-mono text-[10px] font-bold cursor-pointer"
                      style={{
                        backgroundColor: active ? MANA_TOKEN_VAR[c] : 'var(--bg-canvas)',
                        color: active ? MANA_TEXT_COLOR[c] : 'var(--text-muted)',
                        border: `1px solid ${active ? 'transparent' : 'var(--border-strong)'}`,
                      }}
                    >
                      {c}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() =>
                  onDispatchAction({
                    type: 'MANUAL_CREATE_TOKEN',
                    playerId: myPlayerId,
                    controllerId: targetPlayer.id,
                    name: customTokenName.trim() || 'Token',
                    power: customTokenPower,
                    toughness: customTokenToughness,
                    colors: customTokenColors,
                    typeLine: customTokenTypeLine.trim() || 'Token Creature',
                    keywords: customTokenKeywords
                      .split(',')
                      .map((s) => s.trim())
                      .filter(Boolean),
                    count: tokenCount,
                    tapped: tokenTapped,
                  })
                }
                className="inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-semibold cursor-pointer"
                style={{ backgroundColor: 'var(--status-buff)', color: '#08150d' }}
              >
                <Plus className="w-3 h-3" />
                Create Custom
              </button>
            </div>
          </div>
        </div>
      )}

      {/* POPOVER 6: COCKATRICE-STYLE HOTKEYS CHEAT-SHEET */}
      {openPopover === 'hotkeys' && (
        <div
          role="dialog"
          aria-label="Full Manual Tabletop Hotkeys"
          className="absolute left-2 right-2 sm:left-3 sm:right-auto top-full mt-1 z-50 sm:w-[340px] max-w-[calc(100vw-1rem)] max-h-[65dvh] sm:max-h-[75dvh] overflow-y-auto rounded-[var(--radius-md)] border p-3 shadow-2xl space-y-2"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
              <Keyboard className="w-3.5 h-3.5" style={{ color: 'var(--status-warning)' }} />
              Cockatrice-Style Shortcuts
            </span>
            <button type="button" onClick={() => setOpenPopover(null)} className="p-0.5 cursor-pointer" style={{ color: 'var(--text-muted)' }}>
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="space-y-1">
            {FULL_MANUAL_HOTKEYS.map((item) => (
              <div
                key={item.keys}
                className="flex items-center justify-between gap-2 rounded px-2 py-1 text-[11px]"
                style={{ backgroundColor: 'var(--bg-elevated)' }}
              >
                <span style={{ color: 'var(--text-secondary)' }}>{item.label}</span>
                <kbd
                  className="rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold shrink-0"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    color: 'var(--status-warning)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  {item.keys}
                </kbd>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
