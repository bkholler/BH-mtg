import React, { useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  BookOpen,
  Heart,
  Layers,
  Plus,
  RotateCcw,
  Shuffle,
  Sliders,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import type { CardInstance, GameAction, GameState, ManaColor, ZoneType } from '@/types';
import { MANA_COLORS, MANA_TEXT_COLOR, MANA_TOKEN_VAR } from './helpers';

export interface TabletopAssistDrawerProps {
  open: boolean;
  onClose: () => void;
  gameState: GameState;
  myPlayerId: string;
  selectedCardId: string | null;
  onDispatchAction: (action: GameAction) => void;
}

type AssistTab = 'players' | 'permanent' | 'tokens' | 'zones';

const TOKEN_PRESETS: Array<{
  label: string;
  name: string;
  power: number;
  toughness: number;
  colors: ManaColor[];
  typeLine: string;
  keywords: string[];
}> = [
  { label: '1/1 Soldier', name: 'Soldier', power: 1, toughness: 1, colors: ['W'], typeLine: 'Token Creature — Soldier', keywords: [] },
  { label: '1/1 Elf', name: 'Elf Warrior', power: 1, toughness: 1, colors: ['G'], typeLine: 'Token Creature — Elf Warrior', keywords: [] },
  { label: '2/2 Zombie', name: 'Zombie', power: 2, toughness: 2, colors: ['B'], typeLine: 'Token Creature — Zombie', keywords: [] },
  { label: '1/1 Goblin', name: 'Goblin', power: 1, toughness: 1, colors: ['R'], typeLine: 'Token Creature — Goblin', keywords: [] },
  { label: '3/3 Beast', name: 'Beast', power: 3, toughness: 3, colors: ['G'], typeLine: 'Token Creature — Beast', keywords: [] },
  { label: '4/4 Angel', name: 'Angel', power: 4, toughness: 4, colors: ['W'], typeLine: 'Token Creature — Angel', keywords: ['Flying'] },
  { label: 'Treasure', name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure', keywords: [] },
];

const QUICK_COUNTERS = ['+1/+1', '-1/-1', 'loyalty', 'charge', 'shield', 'stun', 'flying'];
const ALL_ZONES: ZoneType[] = ['battlefield', 'hand', 'graveyard', 'exile', 'command', 'library'];

export function TabletopAssistDrawer({
  open,
  onClose,
  gameState,
  myPlayerId,
  selectedCardId,
  onDispatchAction,
}: TabletopAssistDrawerProps): React.JSX.Element | null {
  const [activeTab, setActiveTab] = useState<AssistTab>('players');
  const [targetPlayerId, setTargetPlayerId] = useState(myPlayerId);
  const [drawCount, setDrawCount] = useState(1);
  const [millCount, setMillCount] = useState(1);

  // Selected card controls
  const [overrideCardId, setOverrideCardId] = useState<string>('');
  const [customCounterName, setCustomCounterName] = useState('+1/+1');
  const [ptPowerDelta, setPtPowerDelta] = useState(1);
  const [ptToughnessDelta, setPtToughnessDelta] = useState(1);
  const [ptUntilEot, setPtUntilEot] = useState(true);
  const [customGroupName, setCustomGroupName] = useState('');

  // Move card / Steal controller controls
  const [moveToZone, setMoveToZone] = useState<ZoneType>('battlefield');
  const [movePosition, setMovePosition] = useState<'top' | 'bottom'>('top');
  const [moveTapped, setMoveTapped] = useState(false);
  const [stealNewControllerId, setStealNewControllerId] = useState<string>(myPlayerId);

  // Token creator controls
  const [tokenName, setTokenName] = useState('Soldier');
  const [tokenPower, setTokenPower] = useState(1);
  const [tokenToughness, setTokenToughness] = useState(1);
  const [tokenColors, setTokenColors] = useState<ManaColor[]>(['W']);
  const [tokenTypeLine, setTokenTypeLine] = useState('Token Creature — Soldier');
  const [tokenKeywords, setTokenKeywords] = useState('');
  const [tokenCount, setTokenCount] = useState(1);
  const [tokenTapped, setTokenTapped] = useState(false);

  // Commander damage selector
  const allCommanders = useMemo(() => {
    const list: Array<{ instanceId: string; name: string; ownerName: string }> = [];
    for (const p of gameState.players) {
      for (const cmdId of p.commanders) {
        const inst = gameState.cards[cmdId];
        if (inst) {
          list.push({ instanceId: cmdId, name: inst.card.name, ownerName: p.name });
        }
      }
    }
    return list;
  }, [gameState.players, gameState.cards]);

  const [selectedCmdId, setSelectedCmdId] = useState<string>('');
  const effectiveCmdId = selectedCmdId || allCommanders[0]?.instanceId || '';

  const selectableCards = useMemo(() => {
    return Object.values(gameState.cards)
      .filter((c) => !c.faceDown)
      .sort((a, b) => a.card.name.localeCompare(b.card.name));
  }, [gameState.cards]);

  const activeCardId =
    (overrideCardId && gameState.cards[overrideCardId] ? overrideCardId : null) ??
    (selectedCardId && gameState.cards[selectedCardId] ? selectedCardId : null) ??
    gameState.zones.battlefield[0] ??
    null;

  const activeCard: CardInstance | undefined = activeCardId
    ? gameState.cards[activeCardId]
    : undefined;

  if (!open) return null;

  const targetPlayer =
    gameState.players.find((p) => p.id === targetPlayerId) ?? gameState.players[0];
  const topStack =
    gameState.stack.length > 0 ? gameState.stack[gameState.stack.length - 1] : null;

  const toggleTokenColor = (color: ManaColor) => {
    setTokenColors((prev) =>
      prev.includes(color) ? prev.filter((c) => c !== color) : [...prev, color],
    );
  };

  const applyTokenPreset = (preset: (typeof TOKEN_PRESETS)[number]) => {
    setTokenName(preset.name);
    setTokenPower(preset.power);
    setTokenToughness(preset.toughness);
    setTokenColors(preset.colors);
    setTokenTypeLine(preset.typeLine);
    setTokenKeywords(preset.keywords.join(', '));
  };

  const handleCreateToken = (e: React.FormEvent) => {
    e.preventDefault();
    const keywords = tokenKeywords
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    onDispatchAction({
      type: 'MANUAL_CREATE_TOKEN',
      playerId: myPlayerId,
      controllerId: targetPlayer?.id ?? myPlayerId,
      name: tokenName.trim() || 'Token',
      power: tokenPower,
      toughness: tokenToughness,
      colors: tokenColors,
      typeLine: tokenTypeLine.trim() || 'Token Creature',
      keywords,
      count: Math.max(1, Math.min(20, tokenCount)),
      tapped: tokenTapped,
    });
  };

  return (
    <aside
      aria-label="Tabletop Assist Controls"
      className="fixed inset-y-0 right-0 z-50 w-full max-w-[390px] border-l shadow-2xl flex flex-col"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-strong)',
      }}
    >
      {/* Header */}
      <div
        className="flex items-center justify-between px-4 py-3 border-b shrink-0"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-2">
          <Wrench className="w-4 h-4" style={{ color: 'var(--status-warning)' }} />
          <div>
            <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              Tabletop Assist
            </h2>
            <p className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
              Manual fallback controls — logged transparently to all players
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded hover:bg-white/10 cursor-pointer"
          style={{ color: 'var(--text-secondary)' }}
          title="Close Tabletop Assist"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Top-of-Stack Override Banner (shown whenever stack is non-empty) */}
      {topStack && (
        <div
          className="px-4 py-2.5 border-b space-y-2 shrink-0"
          style={{
            backgroundColor: 'rgba(251, 191, 36, 0.08)',
            borderColor: 'rgba(251, 191, 36, 0.35)',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold" style={{ color: 'var(--status-warning)' }}>
              <Layers className="w-3.5 h-3.5" />
              Top of Stack: {topStack.cardName}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={() =>
                onDispatchAction({
                  type: 'MANUAL_RESOLVE_TOP_STACK',
                  playerId: myPlayerId,
                  mode: 'resolve',
                })
              }
              className="rounded px-2 py-1 text-[11px] font-semibold cursor-pointer"
              style={{
                backgroundColor: 'rgba(34, 197, 94, 0.18)',
                color: 'var(--status-success)',
                border: '1px solid rgba(34, 197, 94, 0.35)',
              }}
            >
              Force Resolve
            </button>
            <button
              type="button"
              onClick={() =>
                onDispatchAction({
                  type: 'MANUAL_RESOLVE_TOP_STACK',
                  playerId: myPlayerId,
                  mode: 'counter',
                })
              }
              className="rounded px-2 py-1 text-[11px] font-semibold cursor-pointer"
              style={{
                backgroundColor: 'rgba(248, 113, 113, 0.16)',
                color: 'var(--status-damage)',
                border: '1px solid rgba(248, 113, 113, 0.35)',
              }}
            >
              Counter (GY)
            </button>
            <button
              type="button"
              onClick={() =>
                onDispatchAction({
                  type: 'MANUAL_RESOLVE_TOP_STACK',
                  playerId: myPlayerId,
                  mode: 'exile',
                })
              }
              className="rounded px-2 py-1 text-[11px] font-semibold cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                color: 'var(--text-primary)',
                border: '1px solid var(--border-strong)',
              }}
            >
              Exile
            </button>
          </div>
        </div>
      )}

      {/* Navigation Tabs */}
      <div
        className="grid grid-cols-4 border-b shrink-0"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        {(
          [
            { id: 'players', label: 'Players', icon: Heart },
            { id: 'permanent', label: 'Card Mods', icon: Sliders },
            { id: 'tokens', label: 'Tokens', icon: Sparkles },
            { id: 'zones', label: 'Move Card', icon: ArrowRightLeft },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className="flex flex-col items-center gap-0.5 py-2 text-[10px] font-semibold border-b-2 transition-colors cursor-pointer"
              style={{
                borderColor: active ? 'var(--accent-primary)' : 'transparent',
                color: active ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
            >
              <Icon className="w-3.5 h-3.5" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* TAB 1: PLAYERS (Life, Poison, Commander Damage, Draw/Mill/Shuffle/Untap) */}
        {activeTab === 'players' && targetPlayer && (
          <>
            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold uppercase" style={{ color: 'var(--text-secondary)' }}>
                Target Player
              </label>
              <select
                value={targetPlayer.id}
                onChange={(e) => setTargetPlayerId(e.target.value)}
                className="w-full rounded-[var(--radius-sm)] px-2.5 py-1.5 text-xs outline-none"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-strong)',
                }}
              >
                {gameState.players.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} (Life: {p.life}, Poison: {p.poison})
                  </option>
                ))}
              </select>
            </div>

            {/* Life Total Adjuster */}
            <div
              className="rounded-[var(--radius-md)] border p-3 space-y-2"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Life Total
                </span>
                <span className="font-mono text-base font-bold" style={{ color: 'var(--text-primary)' }}>
                  {targetPlayer.life}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {[-5, -1, 1, 5].map((delta) => (
                  <button
                    key={delta}
                    type="button"
                    onClick={() =>
                      onDispatchAction({
                        type: 'MANUAL_ADJUST_LIFE',
                        playerId: myPlayerId,
                        targetPlayerId: targetPlayer.id,
                        delta,
                      })
                    }
                    className="rounded py-1.5 font-mono text-xs font-semibold cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      color: delta < 0 ? 'var(--status-damage)' : 'var(--status-buff)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    {delta > 0 ? `+${delta}` : delta}
                  </button>
                ))}
              </div>
            </div>

            {/* Poison Adjuster */}
            <div
              className="rounded-[var(--radius-md)] border p-3 space-y-2"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Poison Counters
                </span>
                <span className="font-mono text-sm font-bold" style={{ color: 'var(--status-buff)' }}>
                  {targetPlayer.poison} / {gameState.settings.poisonThreshold}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {[-1, 1].map((delta) => (
                  <button
                    key={delta}
                    type="button"
                    onClick={() =>
                      onDispatchAction({
                        type: 'MANUAL_ADJUST_POISON',
                        playerId: myPlayerId,
                        targetPlayerId: targetPlayer.id,
                        delta,
                      })
                    }
                    className="rounded py-1.5 font-mono text-xs font-semibold cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      color: delta > 0 ? 'var(--status-damage)' : 'var(--text-secondary)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    {delta > 0 ? '+1 Poison' : '-1 Poison'}
                  </button>
                ))}
              </div>
            </div>

            {/* Commander Damage Adjuster */}
            {allCommanders.length > 0 && (
              <div
                className="rounded-[var(--radius-md)] border p-3 space-y-2"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                    Commander Damage
                  </span>
                  <span className="font-mono text-xs font-bold" style={{ color: 'var(--status-warning)' }}>
                    {targetPlayer.commanderDamageTaken[effectiveCmdId] ?? 0} /{' '}
                    {gameState.settings.commanderDamageThreshold}
                  </span>
                </div>
                <select
                  value={effectiveCmdId}
                  onChange={(e) => setSelectedCmdId(e.target.value)}
                  className="w-full rounded px-2 py-1 text-xs outline-none"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  {allCommanders.map((c) => (
                    <option key={c.instanceId} value={c.instanceId}>
                      {c.name} ({c.ownerName})
                    </option>
                  ))}
                </select>
                <div className="grid grid-cols-3 gap-1.5">
                  {[-1, 1, 5].map((delta) => (
                    <button
                      key={delta}
                      type="button"
                      disabled={!effectiveCmdId}
                      onClick={() =>
                        onDispatchAction({
                          type: 'MANUAL_ADJUST_COMMANDER_DAMAGE',
                          playerId: myPlayerId,
                          targetPlayerId: targetPlayer.id,
                          commanderInstanceId: effectiveCmdId,
                          delta,
                        })
                      }
                      className="rounded py-1.5 font-mono text-xs font-semibold cursor-pointer"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        color: delta > 0 ? 'var(--status-damage)' : 'var(--text-secondary)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      {delta > 0 ? `+${delta}` : delta}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Library & Board Actions: Draw, Mill, Shuffle, Untap All */}
            <div
              className="rounded-[var(--radius-md)] border p-3 space-y-2.5"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <span className="text-xs font-semibold block" style={{ color: 'var(--text-primary)' }}>
                Library &amp; Board Utility
              </span>

              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={drawCount}
                  onChange={(e) => setDrawCount(Math.max(1, Number(e.target.value) || 1))}
                  className="w-14 rounded px-2 py-1 font-mono text-xs"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-subtle)',
                  }}
                />
                <button
                  type="button"
                  onClick={() =>
                    onDispatchAction({
                      type: 'MANUAL_DRAW',
                      playerId: myPlayerId,
                      targetPlayerId: targetPlayer.id,
                      count: drawCount,
                    })
                  }
                  className="flex-1 inline-flex items-center justify-center gap-1 rounded py-1.5 text-xs font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--accent-primary)',
                    color: '#fff',
                  }}
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  Draw {drawCount}
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={millCount}
                  onChange={(e) => setMillCount(Math.max(1, Number(e.target.value) || 1))}
                  className="w-14 rounded px-2 py-1 font-mono text-xs"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-subtle)',
                  }}
                />
                <button
                  type="button"
                  onClick={() =>
                    onDispatchAction({
                      type: 'MANUAL_MILL',
                      playerId: myPlayerId,
                      targetPlayerId: targetPlayer.id,
                      count: millCount,
                    })
                  }
                  className="flex-1 rounded py-1.5 text-xs font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-strong)',
                  }}
                >
                  Mill {millCount}
                </button>
              </div>

              <div className="grid grid-cols-2 gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() =>
                    onDispatchAction({
                      type: 'MANUAL_SHUFFLE_LIBRARY',
                      playerId: myPlayerId,
                      targetPlayerId: targetPlayer.id,
                    })
                  }
                  className="inline-flex items-center justify-center gap-1 rounded py-1.5 text-xs font-medium cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <Shuffle className="w-3.5 h-3.5" />
                  Shuffle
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
                  className="inline-flex items-center justify-center gap-1 rounded py-1.5 text-xs font-medium cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Untap All
                </button>
              </div>
            </div>
          </>
        )}

        {/* TAB 2: PERMANENT MODIFIERS (Tap, Counters, P/T, Custom Group) */}
        {activeTab === 'permanent' && (
          <>
            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold uppercase" style={{ color: 'var(--text-secondary)' }}>
                Selected Card / Permanent
              </label>
              <select
                value={activeCardId ?? ''}
                onChange={(e) => setOverrideCardId(e.target.value)}
                className="w-full rounded-[var(--radius-sm)] px-2.5 py-1.5 text-xs outline-none"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-strong)',
                }}
              >
                {selectableCards.length === 0 && <option value="">No visible cards</option>}
                {selectableCards.map((c) => (
                  <option key={c.instanceId} value={c.instanceId}>
                    {c.card.name} ({c.zone})
                  </option>
                ))}
              </select>
            </div>

            {activeCard ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      onDispatchAction({
                        type: 'MANUAL_TOGGLE_TAP',
                        playerId: myPlayerId,
                        instanceId: activeCard.instanceId,
                      })
                    }
                    className="flex-1 rounded py-1.5 text-xs font-semibold cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      color: 'var(--text-primary)',
                      border: '1px solid var(--border-strong)',
                    }}
                  >
                    {activeCard.tapped ? 'Untap Permanent' : 'Tap Permanent'}
                  </button>
                </div>

                {/* Counters */}
                <div
                  className="rounded-[var(--radius-md)] border p-3 space-y-2"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <span className="text-xs font-semibold block" style={{ color: 'var(--text-primary)' }}>
                    Counters
                  </span>
                  <div className="flex flex-wrap gap-1">
                    {QUICK_COUNTERS.map((ctr) => (
                      <button
                        key={ctr}
                        type="button"
                        onClick={() => setCustomCounterName(ctr)}
                        className="rounded px-1.5 py-0.5 text-[10px] font-mono cursor-pointer"
                        style={
                          customCounterName === ctr
                            ? {
                                backgroundColor: 'var(--accent-primary)',
                                color: '#fff',
                              }
                            : {
                                backgroundColor: 'var(--bg-surface)',
                                color: 'var(--text-secondary)',
                                border: '1px solid var(--border-subtle)',
                              }
                        }
                      >
                        {ctr}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={customCounterName}
                      onChange={(e) => setCustomCounterName(e.target.value)}
                      placeholder="Counter type..."
                      className="flex-1 rounded px-2 py-1 text-xs outline-none"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        color: 'var(--text-primary)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    />
                    <button
                      type="button"
                      onClick={() =>
                        onDispatchAction({
                          type: 'MANUAL_ADD_COUNTER',
                          playerId: myPlayerId,
                          instanceId: activeCard.instanceId,
                          counterType: customCounterName.trim() || '+1/+1',
                          delta: -1,
                        })
                      }
                      className="rounded px-2.5 py-1 font-mono text-xs font-bold cursor-pointer"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--status-damage)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      -1
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onDispatchAction({
                          type: 'MANUAL_ADD_COUNTER',
                          playerId: myPlayerId,
                          instanceId: activeCard.instanceId,
                          counterType: customCounterName.trim() || '+1/+1',
                          delta: 1,
                        })
                      }
                      className="rounded px-2.5 py-1 font-mono text-xs font-bold cursor-pointer"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--status-buff)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      +1
                    </button>
                  </div>
                </div>

                {/* Modify P/T */}
                <div
                  className="rounded-[var(--radius-md)] border p-3 space-y-2"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <span className="text-xs font-semibold block" style={{ color: 'var(--text-primary)' }}>
                    Modify Power / Toughness
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-[11px] space-y-1 block" style={{ color: 'var(--text-secondary)' }}>
                      Power Delta
                      <input
                        type="number"
                        value={ptPowerDelta}
                        onChange={(e) => setPtPowerDelta(Number(e.target.value) || 0)}
                        className="w-full rounded px-2 py-1 font-mono text-xs"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          color: 'var(--text-primary)',
                          border: '1px solid var(--border-subtle)',
                        }}
                      />
                    </label>
                    <label className="text-[11px] space-y-1 block" style={{ color: 'var(--text-secondary)' }}>
                      Toughness Delta
                      <input
                        type="number"
                        value={ptToughnessDelta}
                        onChange={(e) => setPtToughnessDelta(Number(e.target.value) || 0)}
                        className="w-full rounded px-2 py-1 font-mono text-xs"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          color: 'var(--text-primary)',
                          border: '1px solid var(--border-subtle)',
                        }}
                      />
                    </label>
                  </div>
                  <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
                    <input
                      type="checkbox"
                      checked={ptUntilEot}
                      onChange={(e) => setPtUntilEot(e.target.checked)}
                    />
                    Until end of turn
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      onDispatchAction({
                        type: 'MANUAL_MODIFY_PT',
                        playerId: myPlayerId,
                        instanceId: activeCard.instanceId,
                        powerDelta: ptPowerDelta,
                        toughnessDelta: ptToughnessDelta,
                        untilEndOfTurn: ptUntilEot,
                      })
                    }
                    className="w-full rounded py-1.5 text-xs font-semibold cursor-pointer"
                    style={{
                      backgroundColor: 'var(--accent-primary)',
                      color: '#fff',
                    }}
                  >
                    Apply {ptPowerDelta >= 0 ? `+${ptPowerDelta}` : ptPowerDelta}/
                    {ptToughnessDelta >= 0 ? `+${ptToughnessDelta}` : ptToughnessDelta}
                  </button>
                </div>

                {/* Steal / Change Controller (triggers steal VFX & updates battlefield controller) */}
                {activeCard.zone === 'battlefield' && (
                  <div
                    className="rounded-[var(--radius-md)] border p-3 space-y-2"
                    style={{
                      backgroundColor: 'rgba(59, 130, 246, 0.08)',
                      borderColor: 'rgba(59, 130, 246, 0.3)',
                    }}
                  >
                    <span className="text-xs font-semibold block" style={{ color: 'var(--text-primary)' }}>
                      Steal / Change Controller
                    </span>
                    <p className="text-[10px]" style={{ color: 'var(--text-secondary)' }}>
                      Current controller:{' '}
                      <strong>
                        {gameState.players.find((p) => p.id === activeCard.controllerId)?.name ??
                          activeCard.controllerId}
                      </strong>
                    </p>
                    <div className="flex gap-1.5">
                      <select
                        aria-label="New Controller"
                        value={stealNewControllerId}
                        onChange={(e) => setStealNewControllerId(e.target.value)}
                        className="flex-1 rounded px-2 py-1 text-xs outline-none"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          color: 'var(--text-primary)',
                          border: '1px solid var(--border-subtle)',
                        }}
                      >
                        {gameState.players.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} {p.id === myPlayerId ? '(You)' : ''}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() =>
                          onDispatchAction({
                            type: 'MANUAL_MOVE_CARD',
                            playerId: myPlayerId,
                            instanceId: activeCard.instanceId,
                            toZone: 'battlefield',
                            toOwnerId: stealNewControllerId,
                          })
                        }
                        className="rounded px-2.5 py-1 text-xs font-semibold cursor-pointer"
                        style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
                      >
                        Steal / Transfer
                      </button>
                    </div>
                  </div>
                )}

                {/* Custom Group Assignment */}
                <div
                  className="rounded-[var(--radius-md)] border p-3 space-y-2"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <span className="text-xs font-semibold block" style={{ color: 'var(--text-primary)' }}>
                    Custom Battlefield Group
                  </span>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={customGroupName}
                      onChange={(e) => setCustomGroupName(e.target.value)}
                      placeholder={activeCard.customGroup ?? 'e.g. Combo Pieces'}
                      className="flex-1 rounded px-2 py-1 text-xs outline-none"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        color: 'var(--text-primary)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    />
                    <button
                      type="button"
                      onClick={() =>
                        onDispatchAction({
                          type: 'SET_CUSTOM_GROUP',
                          playerId: myPlayerId,
                          instanceId: activeCard.instanceId,
                          customGroup: customGroupName.trim() || null,
                        })
                      }
                      className="rounded px-3 py-1 text-xs font-semibold cursor-pointer"
                      style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
                    >
                      Set
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                Click any card on the battlefield to modify it.
              </p>
            )}
          </>
        )}

        {/* TAB 3: CREATE CUSTOM TOKEN */}
        {activeTab === 'tokens' && (
          <form onSubmit={handleCreateToken} className="space-y-3">
            <div className="space-y-1.5">
              <span className="text-[11px] font-semibold uppercase block" style={{ color: 'var(--text-secondary)' }}>
                Quick Presets
              </span>
              <div className="flex flex-wrap gap-1.5">
                {TOKEN_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => applyTokenPreset(preset)}
                    className="rounded px-2 py-1 text-[11px] cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      color: 'var(--text-primary)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                Token Controller
              </label>
              <select
                value={targetPlayer?.id ?? myPlayerId}
                onChange={(e) => setTargetPlayerId(e.target.value)}
                className="w-full rounded px-2.5 py-1.5 text-xs outline-none"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                {gameState.players.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                Token Name
              </label>
              <input
                type="text"
                value={tokenName}
                onChange={(e) => setTokenName(e.target.value)}
                className="w-full rounded px-2.5 py-1.5 text-xs outline-none"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-subtle)',
                }}
              />
            </div>

            <div className="grid grid-cols-3 gap-2">
              <label className="text-[11px] space-y-1 block" style={{ color: 'var(--text-secondary)' }}>
                Power
                <input
                  type="number"
                  value={tokenPower}
                  onChange={(e) => setTokenPower(Number(e.target.value) || 0)}
                  className="w-full rounded px-2 py-1 font-mono text-xs"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-subtle)',
                  }}
                />
              </label>
              <label className="text-[11px] space-y-1 block" style={{ color: 'var(--text-secondary)' }}>
                Toughness
                <input
                  type="number"
                  value={tokenToughness}
                  onChange={(e) => setTokenToughness(Number(e.target.value) || 0)}
                  className="w-full rounded px-2 py-1 font-mono text-xs"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-subtle)',
                  }}
                />
              </label>
              <label className="text-[11px] space-y-1 block" style={{ color: 'var(--text-secondary)' }}>
                Count
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={tokenCount}
                  onChange={(e) => setTokenCount(Math.max(1, Number(e.target.value) || 1))}
                  className="w-full rounded px-2 py-1 font-mono text-xs"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-subtle)',
                  }}
                />
              </label>
            </div>

            <div className="space-y-1">
              <span className="text-[11px] block" style={{ color: 'var(--text-secondary)' }}>
                Colors
              </span>
              <div className="flex items-center gap-1.5">
                {MANA_COLORS.map((c) => {
                  const active = tokenColors.includes(c);
                  return (
                    <button
                      key={c}
                      type="button"
                      onClick={() => toggleTokenColor(c)}
                      className="w-7 h-7 rounded-full font-mono text-xs font-bold cursor-pointer transition-opacity"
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
            </div>

            <div className="space-y-1">
              <label className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                Type Line
              </label>
              <input
                type="text"
                value={tokenTypeLine}
                onChange={(e) => setTokenTypeLine(e.target.value)}
                className="w-full rounded px-2.5 py-1.5 text-xs outline-none"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-subtle)',
                }}
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                Keywords (comma-separated)
              </label>
              <input
                type="text"
                value={tokenKeywords}
                onChange={(e) => setTokenKeywords(e.target.value)}
                placeholder="Flying, Vigilance, Lifelink"
                className="w-full rounded px-2.5 py-1.5 text-xs outline-none"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-subtle)',
                }}
              />
            </div>

            <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
              <input
                type="checkbox"
                checked={tokenTapped}
                onChange={(e) => setTokenTapped(e.target.checked)}
              />
              Enters tapped
            </label>

            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-sm)] py-2 text-xs font-semibold cursor-pointer"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: '#fff',
              }}
            >
              <Plus className="w-4 h-4" />
              Create {tokenCount}x {tokenName || 'Token'}
            </button>
          </form>
        )}

        {/* TAB 4: MOVE CARD BETWEEN ZONES */}
        {activeTab === 'zones' && (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold uppercase" style={{ color: 'var(--text-secondary)' }}>
                Card to Move
              </label>
              <select
                value={activeCardId ?? ''}
                onChange={(e) => setOverrideCardId(e.target.value)}
                className="w-full rounded-[var(--radius-sm)] px-2.5 py-1.5 text-xs outline-none"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-strong)',
                }}
              >
                {selectableCards.map((c) => (
                  <option key={c.instanceId} value={c.instanceId}>
                    {c.card.name} ({c.zone})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold uppercase" style={{ color: 'var(--text-secondary)' }}>
                Destination Zone
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                {ALL_ZONES.map((z) => (
                  <button
                    key={z}
                    type="button"
                    onClick={() => setMoveToZone(z)}
                    className="rounded py-1.5 text-xs capitalize cursor-pointer"
                    style={
                      moveToZone === z
                        ? {
                            backgroundColor: 'var(--accent-primary)',
                            color: '#fff',
                          }
                        : {
                            backgroundColor: 'var(--bg-elevated)',
                            color: 'var(--text-secondary)',
                            border: '1px solid var(--border-subtle)',
                          }
                    }
                  >
                    {z}
                  </button>
                ))}
              </div>
            </div>

            {moveToZone === 'library' && (
              <div className="flex items-center gap-2 text-xs">
                <span style={{ color: 'var(--text-secondary)' }}>Position:</span>
                {(['top', 'bottom'] as const).map((pos) => (
                  <button
                    key={pos}
                    type="button"
                    onClick={() => setMovePosition(pos)}
                    className="rounded px-2.5 py-1 capitalize cursor-pointer"
                    style={
                      movePosition === pos
                        ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                        : { backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }
                    }
                  >
                    {pos}
                  </button>
                ))}
              </div>
            )}

            {moveToZone === 'battlefield' && (
              <div className="space-y-2">
                <label className="text-[11px] space-y-1 block" style={{ color: 'var(--text-secondary)' }}>
                  Battlefield Controller
                  <select
                    value={stealNewControllerId}
                    onChange={(e) => setStealNewControllerId(e.target.value)}
                    className="w-full rounded px-2 py-1 text-xs outline-none"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      color: 'var(--text-primary)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    {gameState.players.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} {p.id === myPlayerId ? '(You)' : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
                  <input
                    type="checkbox"
                    checked={moveTapped}
                    onChange={(e) => setMoveTapped(e.target.checked)}
                  />
                  Enter battlefield tapped
                </label>
              </div>
            )}

            <button
              type="button"
              disabled={!activeCard}
              onClick={() => {
                if (!activeCard) return;
                onDispatchAction({
                  type: 'MANUAL_MOVE_CARD',
                  playerId: myPlayerId,
                  instanceId: activeCard.instanceId,
                  toZone: moveToZone,
                  toOwnerId: moveToZone === 'battlefield' ? stealNewControllerId : undefined,
                  position: moveToZone === 'library' ? movePosition : undefined,
                  tapped: moveToZone === 'battlefield' ? moveTapped : undefined,
                });
              }}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-sm)] py-2 text-xs font-semibold disabled:opacity-40 cursor-pointer"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: '#fff',
              }}
            >
              <ArrowRightLeft className="w-3.5 h-3.5" />
              Move {activeCard ? activeCard.card.name : 'Card'} to {moveToZone}
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
