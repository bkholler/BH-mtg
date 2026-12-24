import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  BookOpen,
  FlaskConical,
  Heart,
  Layers,
  Loader2,
  Plus,
  RotateCcw,
  Search,
  Shuffle,
  Sliders,
  Sparkles,
  Trash2,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import type { CardData, CardInstance, GameAction, GameState, ManaColor, Step, ZoneType } from '@/types';
import { SAMPLE_CARDS_BY_NAME } from '@/data';
import { getCardAutomationTier } from '@/engine';
import { scryfallService } from '@/services';
import { AutomationTierBadge, getCardImageUrl, ManaCostDisplay } from '@/ui/shared/ManaPips';
import { MANA_COLORS, MANA_TEXT_COLOR, MANA_TOKEN_VAR } from './helpers';

export interface TabletopAssistDrawerProps {
  open: boolean;
  onClose: () => void;
  gameState: GameState;
  myPlayerId: string;
  selectedCardId: string | null;
  sandboxMode?: boolean;
  onDispatchAction: (action: GameAction) => void;
}

type AssistTab = 'sandbox' | 'players' | 'permanent' | 'tokens' | 'zones';

const QUICK_SPAWN_STAPLES = [
  'Sol Ring',
  'Counterspell',
  'Swords to Plowshares',
  'Lightning Bolt',
  'Wrath of God',
  'Rhystic Study',
  'Command Tower',
  'Forest',
  'Island',
  'Swamp',
  'Plains',
  'Mountain',
];

const QUICK_PHASE_JUMPS: Array<{ step: Step; label: string }> = [
  { step: 'precombat_main', label: 'Main 1' },
  { step: 'declare_attackers', label: 'Attackers' },
  { step: 'declare_blockers', label: 'Blockers' },
  { step: 'postcombat_main', label: 'Main 2' },
  { step: 'end_step', label: 'End Step' },
];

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
  sandboxMode = false,
  onDispatchAction,
}: TabletopAssistDrawerProps): React.JSX.Element | null {
  const [activeTab, setActiveTab] = useState<AssistTab>(sandboxMode ? 'sandbox' : 'players');
  const [targetPlayerId, setTargetPlayerId] = useState(myPlayerId);
  const [drawCount, setDrawCount] = useState(1);
  const [millCount, setMillCount] = useState(1);

  // Sandbox live card spawner controls
  const [spawnQuery, setSpawnQuery] = useState('');
  const [spawnResults, setSpawnResults] = useState<CardData[]>([]);
  const [spawnLoading, setSpawnLoading] = useState(false);
  const [spawnZone, setSpawnZone] = useState<ZoneType>('battlefield');
  const [spawnCount, setSpawnCount] = useState(1);
  const [spawnTapped, setSpawnTapped] = useState(false);
  const [spawnTriggerEtb, setSpawnTriggerEtb] = useState(true);
  const [spawnFeedback, setSpawnFeedback] = useState<string | null>(null);

  useEffect(() => {
    setTargetPlayerId(myPlayerId);
  }, [myPlayerId]);

  useEffect(() => {
    if (sandboxMode) {
      setActiveTab('sandbox');
    }
  }, [sandboxMode]);

  useEffect(() => {
    if (!open || activeTab !== 'sandbox') return;
    const trimmed = spawnQuery.trim();
    if (trimmed.length < 2) {
      setSpawnResults([]);
      setSpawnLoading(false);
      return;
    }
    let cancelled = false;
    setSpawnLoading(true);
    const timer = window.setTimeout(() => {
      void scryfallService
        .searchCards(trimmed, 1)
        .then((res) => {
          if (!cancelled) setSpawnResults(res.cards.slice(0, 10));
        })
        .catch(() => {
          if (!cancelled) setSpawnResults([]);
        })
        .finally(() => {
          if (!cancelled) setSpawnLoading(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, activeTab, spawnQuery]);

  useEffect(() => {
    if (!spawnFeedback) return;
    const t = window.setTimeout(() => setSpawnFeedback(null), 2200);
    return () => window.clearTimeout(t);
  }, [spawnFeedback]);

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
          {sandboxMode ? (
            <FlaskConical className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
          ) : (
            <Wrench className="w-4 h-4" style={{ color: 'var(--status-warning)' }} />
          )}
          <div>
            <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              {sandboxMode ? 'Sandbox Lab & Tabletop Assist' : 'Tabletop Assist'}
            </h2>
            <p className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
              {sandboxMode
                ? 'Spawn any card, set mana/phases, and edit both boards live'
                : 'Manual fallback controls — logged transparently to all players'}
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
        className={`grid ${sandboxMode ? 'grid-cols-5' : 'grid-cols-4'} border-b shrink-0`}
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        {(sandboxMode
          ? ([
              { id: 'sandbox', label: 'Spawn', icon: FlaskConical },
              { id: 'players', label: 'Players', icon: Heart },
              { id: 'permanent', label: 'Mods', icon: Sliders },
              { id: 'tokens', label: 'Tokens', icon: Sparkles },
              { id: 'zones', label: 'Move', icon: ArrowRightLeft },
            ] as const)
          : ([
              { id: 'players', label: 'Players', icon: Heart },
              { id: 'permanent', label: 'Card Mods', icon: Sliders },
              { id: 'tokens', label: 'Tokens', icon: Sparkles },
              { id: 'zones', label: 'Move Card', icon: ArrowRightLeft },
            ] as const)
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
        {/* TAB 0: SANDBOX SPAWN CARD, MANA & PHASE JUMP */}
        {sandboxMode && activeTab === 'sandbox' && targetPlayer && (
          <>
            {/* Target Seat & Zone */}
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1 block">
                <span className="text-[10px] font-semibold uppercase" style={{ color: 'var(--text-secondary)' }}>
                  Target Player
                </span>
                <select
                  aria-label="Sandbox spawn target player"
                  value={targetPlayer.id}
                  onChange={(e) => setTargetPlayerId(e.target.value)}
                  className="w-full rounded-[var(--radius-sm)] px-2 py-1.5 text-xs outline-none"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-strong)',
                  }}
                >
                  {gameState.players.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} {p.id === myPlayerId ? '(Active View)' : ''}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1 block">
                <span className="text-[10px] font-semibold uppercase" style={{ color: 'var(--text-secondary)' }}>
                  Destination Zone
                </span>
                <select
                  aria-label="Sandbox spawn destination zone"
                  value={spawnZone}
                  onChange={(e) => setSpawnZone(e.target.value as ZoneType)}
                  className="w-full rounded-[var(--radius-sm)] px-2 py-1.5 text-xs outline-none"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-strong)',
                  }}
                >
                  {ALL_ZONES.map((z) => (
                    <option key={z} value={z}>
                      {z === 'library' ? 'library (top)' : z}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {/* Spawn Options */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
              <label className="inline-flex items-center gap-1">
                <span>Qty</span>
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={spawnCount}
                  onChange={(e) => setSpawnCount(Math.max(1, Math.min(10, Number(e.target.value) || 1)))}
                  className="w-11 rounded px-1.5 py-0.5 font-mono text-xs"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-subtle)',
                  }}
                />
              </label>
              {spawnZone === 'battlefield' && (
                <>
                  <label className="inline-flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={spawnTapped}
                      onChange={(e) => setSpawnTapped(e.target.checked)}
                    />
                    Tapped
                  </label>
                  <label className="inline-flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={spawnTriggerEtb}
                      onChange={(e) => setSpawnTriggerEtb(e.target.checked)}
                    />
                    Trigger ETB
                  </label>
                </>
              )}
            </div>

            {/* Live Scryfall Card Spawner */}
            <div
              className="rounded-[var(--radius-md)] border p-3 space-y-2.5"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Spawn Any Card (Live Scryfall)
                </span>
                {spawnFeedback && (
                  <span className="text-[10px] font-medium" style={{ color: 'var(--status-success)' }}>
                    {spawnFeedback}
                  </span>
                )}
              </div>

              <div className="relative">
                <Search
                  className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2"
                  style={{ color: 'var(--text-muted)' }}
                />
                <input
                  type="text"
                  aria-label="Search Scryfall to spawn card"
                  value={spawnQuery}
                  onChange={(e) => setSpawnQuery(e.target.value)}
                  placeholder="Type any card name (e.g. Chatterfang, Sol Ring)..."
                  className="w-full pl-8 pr-7 py-1.5 rounded text-xs outline-none"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-strong)',
                  }}
                />
                {spawnQuery && (
                  <button
                    type="button"
                    onClick={() => setSpawnQuery('')}
                    aria-label="Clear spawn search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>

              {(spawnLoading || spawnResults.length > 0) && (
                <div
                  className="rounded border p-1.5 space-y-1 max-h-56 overflow-y-auto"
                  style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                >
                  {spawnLoading && (
                    <div className="px-2 py-1 text-[11px] flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                      <Loader2 className="w-3 h-3 animate-spin" />
                      Searching Scryfall...
                    </div>
                  )}
                  {spawnResults.map((card) => {
                    const art = getCardImageUrl(card, 'artCrop');
                    const tier = getCardAutomationTier(card);
                    return (
                      <div
                        key={card.id}
                        className="p-1.5 rounded border flex items-center justify-between gap-2"
                        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {art && (
                            <img
                              src={art}
                              alt=""
                              className="w-8 h-6 object-cover rounded border shrink-0"
                              style={{ borderColor: 'var(--border-subtle)' }}
                            />
                          )}
                          <div className="min-w-0">
                            <div className="flex items-center gap-1">
                              <span className="text-[11px] font-semibold truncate">{card.name}</span>
                              <ManaCostDisplay manaCost={card.manaCost} size="xs" />
                            </div>
                            <div className="flex items-center gap-1">
                              <AutomationTierBadge tier={tier} />
                              <span className="text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>
                                {card.typeLine}
                              </span>
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            onDispatchAction({
                              type: 'SANDBOX_SPAWN_CARD',
                              playerId: myPlayerId,
                              targetPlayerId: targetPlayer.id,
                              card,
                              zone: spawnZone,
                              count: spawnCount,
                              tapped: spawnTapped,
                              summoningSick: false,
                              triggerEtb: spawnTriggerEtb,
                            });
                            setSpawnFeedback(`Spawned ${card.name}`);
                          }}
                          className="px-2 py-1 rounded text-[11px] font-semibold flex items-center gap-0.5 cursor-pointer shrink-0"
                          style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
                        >
                          <Plus className="w-3 h-3" />
                          Spawn
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Quick Staple Chips */}
              <div className="space-y-1">
                <span className="text-[10px] uppercase font-semibold block" style={{ color: 'var(--text-muted)' }}>
                  Quick Spawn Staples
                </span>
                <div className="flex flex-wrap gap-1">
                  {QUICK_SPAWN_STAPLES.map((name) => {
                    const card = SAMPLE_CARDS_BY_NAME[name];
                    if (!card) return null;
                    return (
                      <button
                        key={name}
                        type="button"
                        onClick={() => {
                          onDispatchAction({
                            type: 'SANDBOX_SPAWN_CARD',
                            playerId: myPlayerId,
                            targetPlayerId: targetPlayer.id,
                            card,
                            zone: spawnZone,
                            count: spawnCount,
                            tapped: spawnTapped,
                            summoningSick: false,
                            triggerEtb: spawnTriggerEtb,
                          });
                          setSpawnFeedback(`Spawned ${name}`);
                        }}
                        className="rounded px-1.5 py-0.5 text-[10px] cursor-pointer hover:brightness-110"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          color: 'var(--text-primary)',
                          border: '1px solid var(--border-subtle)',
                        }}
                      >
                        + {name}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Instant Mana Pool Controls */}
            <div
              className="rounded-[var(--radius-md)] border p-3 space-y-2"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold inline-flex items-center gap-1" style={{ color: 'var(--text-primary)' }}>
                  <Zap className="w-3.5 h-3.5" style={{ color: 'var(--status-warning)' }} />
                  Floating Mana ({targetPlayer.name})
                </span>
                <button
                  type="button"
                  onClick={() =>
                    onDispatchAction({
                      type: 'SANDBOX_ADD_MANA',
                      playerId: myPlayerId,
                      targetPlayerId: targetPlayer.id,
                      mana: {},
                      clear: true,
                    })
                  }
                  className="text-[10px] underline cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                >
                  Clear
                </button>
              </div>
              <div className="grid grid-cols-6 gap-1">
                {MANA_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    onClick={() =>
                      onDispatchAction({
                        type: 'SANDBOX_ADD_MANA',
                        playerId: myPlayerId,
                        targetPlayerId: targetPlayer.id,
                        mana: { [color]: 1 },
                      })
                    }
                    className="rounded py-1 font-mono text-xs font-bold cursor-pointer"
                    style={{
                      backgroundColor: MANA_TOKEN_VAR[color],
                      color: MANA_TEXT_COLOR[color],
                    }}
                    title={`Add +1 ${color} mana to ${targetPlayer.name}`}
                  >
                    +{color}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() =>
                  onDispatchAction({
                    type: 'SANDBOX_ADD_MANA',
                    playerId: myPlayerId,
                    targetPlayerId: targetPlayer.id,
                    mana: { W: 10, U: 10, B: 10, R: 10, G: 10, C: 10 },
                  })
                }
                className="w-full rounded py-1.5 text-xs font-semibold cursor-pointer"
                style={{
                  backgroundColor: 'rgba(59, 130, 246, 0.16)',
                  color: 'var(--accent-hover)',
                  border: '1px solid rgba(59, 130, 246, 0.45)',
                }}
              >
                +10 All Colors to {targetPlayer.name}
              </button>
            </div>

            {/* Phase & Turn Jump Controls */}
            <div
              className="rounded-[var(--radius-md)] border p-3 space-y-2"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <span className="text-xs font-semibold block" style={{ color: 'var(--text-primary)' }}>
                Jump Phase / Active Turn
              </span>
              <div className="grid grid-cols-3 gap-1">
                {QUICK_PHASE_JUMPS.map((jump) => (
                  <button
                    key={jump.step}
                    type="button"
                    onClick={() =>
                      onDispatchAction({
                        type: 'SANDBOX_SET_PHASE',
                        playerId: myPlayerId,
                        step: jump.step,
                        activePlayerId: targetPlayer.id,
                        priorityPlayerId: targetPlayer.id,
                      })
                    }
                    className="rounded py-1 px-1.5 text-[11px] font-medium cursor-pointer"
                    style={{
                      backgroundColor:
                        gameState.step === jump.step ? 'var(--accent-primary)' : 'var(--bg-surface)',
                      color: gameState.step === jump.step ? '#fff' : 'var(--text-primary)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    {jump.label}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() =>
                    onDispatchAction({
                      type: 'UNTAP_ALL',
                      playerId: myPlayerId,
                      targetPlayerId: targetPlayer.id,
                    })
                  }
                  className="inline-flex items-center justify-center gap-1 rounded py-1.5 text-[11px] font-medium cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <RotateCcw className="w-3 h-3" />
                  Untap / No Sick
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onDispatchAction({
                      type: 'SANDBOX_RESET_BOARD',
                      playerId: myPlayerId,
                      clearHands: false,
                    })
                  }
                  className="inline-flex items-center justify-center gap-1 rounded py-1.5 text-[11px] font-medium cursor-pointer"
                  style={{
                    backgroundColor: 'rgba(248, 113, 113, 0.12)',
                    color: 'var(--status-damage)',
                    border: '1px solid rgba(248, 113, 113, 0.35)',
                  }}
                >
                  <Trash2 className="w-3 h-3" />
                  Clear Board
                </button>
              </div>
            </div>
          </>
        )}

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

                {sandboxMode && (
                  <button
                    type="button"
                    onClick={() =>
                      onDispatchAction({
                        type: 'SANDBOX_REMOVE_CARD',
                        playerId: myPlayerId,
                        instanceId: activeCard.instanceId,
                      })
                    }
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded py-1.5 text-xs font-semibold cursor-pointer"
                    style={{
                      backgroundColor: 'rgba(248, 113, 113, 0.14)',
                      color: 'var(--status-damage)',
                      border: '1px solid rgba(248, 113, 113, 0.4)',
                    }}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Remove {activeCard.card.name} from Sandbox
                  </button>
                )}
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
