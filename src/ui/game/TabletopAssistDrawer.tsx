import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  Ban,
  BookOpen,
  Coins,
  Copy,
  Crown,
  Dices,
  Eye,
  EyeOff,
  FlaskConical,
  Ghost,
  Heart,
  Layers,
  Link2,
  Loader2,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Shuffle,
  Sliders,
  Snowflake,
  Sparkles,
  StickyNote,
  Trash2,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import type { CardData, CardInstance, GameAction, GameState, ManaColor, Step, ZoneType } from '@/types';
import { SAMPLE_CARDS_BY_NAME } from '@/data';
import {
  canPlayerSeeFaceDownCard,
  getCardAutomationTier,
  getEffectiveColors,
  getEffectiveTypeLine,
  getManualTypeOverride,
  hasManualAbilitiesRemoved,
  isCardPermanentFace,
  isPhasedOut as isPermanentPhasedOut,
} from '@/engine';
import { scryfallService } from '@/services';
import { AutomationTierBadge, getCardImageUrl, ManaCostDisplay } from '@/ui/shared/ManaPips';
import { MANA_COLORS, MANA_TEXT_COLOR, MANA_TOKEN_VAR } from './helpers';
import {
  ALL_MOVE_ZONES,
  EXPANDED_TOKEN_PRESETS,
  getActiveCardFaceDisplay,
  getCardDisplayLabel,
  QUICK_CARD_COUNTERS,
  QUICK_CARD_NOTES,
  QUICK_CHARACTERISTIC_PRESETS,
  QUICK_KEYWORDS,
  QUICK_MANUAL_TYPES,
  QUICK_PLAYER_COUNTERS,
} from './manualPresets';

export interface TabletopAssistDrawerProps {
  open: boolean;
  onClose: () => void;
  gameState: GameState;
  myPlayerId: string;
  selectedCardId: string | null;
  initialTab?: AssistTab;
  sandboxMode?: boolean;
  manualToolbarOpen?: boolean;
  onToggleManualToolbar?: () => void;
  onDispatchAction: (action: GameAction) => void;
}

export type AssistTab = 'sandbox' | 'players' | 'permanent' | 'tokens' | 'zones';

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

const TOKEN_PRESETS = EXPANDED_TOKEN_PRESETS;
const QUICK_COUNTERS = QUICK_CARD_COUNTERS;
const ALL_ZONES: ZoneType[] = ALL_MOVE_ZONES;

export function TabletopAssistDrawer({
  open,
  onClose,
  gameState,
  myPlayerId,
  selectedCardId,
  initialTab,
  sandboxMode = false,
  manualToolbarOpen,
  onToggleManualToolbar,
  onDispatchAction,
}: TabletopAssistDrawerProps): React.JSX.Element | null {
  const [activeTab, setActiveTab] = useState<AssistTab>(
    initialTab ?? (sandboxMode ? 'sandbox' : 'players'),
  );
  const [targetPlayerId, setTargetPlayerId] = useState(myPlayerId);
  const [drawCount, setDrawCount] = useState(1);
  const [millCount, setMillCount] = useState(1);
  const [setLifeInput, setSetLifeInput] = useState('');
  const [customPlayerCounter, setCustomPlayerCounter] = useState('');
  const [emblemName, setEmblemName] = useState('');
  const [emblemText, setEmblemText] = useState('');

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
    if (open && initialTab) {
      setActiveTab(initialTab);
    } else if (sandboxMode) {
      setActiveTab('sandbox');
    }
  }, [open, initialTab, sandboxMode]);

  useEffect(() => {
    if (selectedCardId) {
      setOverrideCardId(selectedCardId);
    }
  }, [selectedCardId]);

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
  const [basePowerInput, setBasePowerInput] = useState(1);
  const [baseToughnessInput, setBaseToughnessInput] = useState(1);
  const [keywordInput, setKeywordInput] = useState('Flying');
  const [keywordUntilEot, setKeywordUntilEot] = useState(false);
  const [charTypeLineInput, setCharTypeLineInput] = useState('');
  const [charUntilEot, setCharUntilEot] = useState(false);
  const [attachTargetId, setAttachTargetId] = useState<string>('');
  const [noteInput, setNoteInput] = useState<string>('');
  const [customGroupName, setCustomGroupName] = useState('');

  // Move card / Steal controller controls
  const [moveToZone, setMoveToZone] = useState<ZoneType>('battlefield');
  const [movePosition, setMovePosition] = useState<'top' | 'bottom' | 'nth'>('top');
  const [moveLibIndex, setMoveLibIndex] = useState<number>(1);
  const [moveTapped, setMoveTapped] = useState(false);
  const [moveFaceDown, setMoveFaceDown] = useState(false);
  const [moveKeepCounters, setMoveKeepCounters] = useState(false);
  const [moveBackFace, setMoveBackFace] = useState(false);
  const [stealNewControllerId, setStealNewControllerId] = useState<string>(myPlayerId);

  // Token creator & Copy Permanent controls
  const [tokenName, setTokenName] = useState('Soldier');
  const [tokenPower, setTokenPower] = useState(1);
  const [tokenToughness, setTokenToughness] = useState(1);
  const [tokenColors, setTokenColors] = useState<ManaColor[]>(['W']);
  const [tokenTypeLine, setTokenTypeLine] = useState('Token Creature — Soldier');
  const [tokenKeywords, setTokenKeywords] = useState('');
  const [tokenOracleText, setTokenOracleText] = useState('');
  const [tokenCount, setTokenCount] = useState(1);
  const [tokenTapped, setTokenTapped] = useState(false);
  const [cloneSourceId, setCloneSourceId] = useState('');
  const [cloneAs11, setCloneAs11] = useState(false);
  const [cloneNonLegendary, setCloneNonLegendary] = useState(false);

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
      .filter((c) => {
        if (c.card.name !== 'Hidden Card') return true;
        return c.zone === 'battlefield' && c.faceDown;
      })
      .sort((a, b) => getCardDisplayLabel(a).localeCompare(getCardDisplayLabel(b)));
  }, [gameState.cards]);

  const battlefieldCards = useMemo(() => {
    return gameState.zones.battlefield
      .map((id) => gameState.cards[id])
      .filter((c): c is CardInstance => Boolean(c));
  }, [gameState.zones.battlefield, gameState.cards]);

  const effectiveCloneSourceId =
    cloneSourceId && battlefieldCards.some((c) => c.instanceId === cloneSourceId)
      ? cloneSourceId
      : battlefieldCards[0]?.instanceId ?? '';

  const activeCardId =
    (overrideCardId && gameState.cards[overrideCardId] ? overrideCardId : null) ??
    (selectedCardId && gameState.cards[selectedCardId] ? selectedCardId : null) ??
    gameState.zones.battlefield[0] ??
    null;

  const activeCard: CardInstance | undefined = activeCardId
    ? gameState.cards[activeCardId]
    : undefined;

  const activeManualTypeLine = activeCard
    ? getManualTypeOverride(activeCard, gameState.turnNumber)?.typeLineOverride ?? ''
    : '';
  const activeCanPlayBackFace = Boolean(
    activeCard &&
      activeCard.card.layout === 'modal_dfc' &&
      (activeCard.card.cardFaces?.length ?? 0) >= 2 &&
      isCardPermanentFace(activeCard.card, 1),
  );

  const activeCanSeeCard =
    !activeCard || canPlayerSeeFaceDownCard(gameState, activeCard, myPlayerId);

  useEffect(() => {
    setNoteInput(activeCanSeeCard ? (activeCard?.note ?? '') : '');
    setAttachTargetId(activeCard?.attachedTo ?? '');
    setCharTypeLineInput(activeManualTypeLine);
    setMoveBackFace(false);
  }, [activeCardId, activeCard?.note, activeCard?.attachedTo, activeManualTypeLine, activeCanSeeCard]);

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
    setTokenOracleText(preset.oracleText ?? '');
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
      oracleText: tokenOracleText.trim() || undefined,
      count: Math.max(1, Math.min(50, tokenCount)),
      tapped: tokenTapped,
    });
  };

  return (
    <aside
      aria-label="Tabletop Assist Controls"
      className="fixed inset-y-0 right-0 z-50 w-full sm:w-[440px] max-w-[100vw] h-[100dvh] border-l shadow-2xl flex flex-col"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-strong)',
      }}
    >
      {/* Header */}
      <div
        className="flex items-center justify-between gap-2 px-3.5 sm:px-4 py-3 border-b shrink-0"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-2 min-w-0">
          {sandboxMode ? (
            <FlaskConical className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
          ) : (
            <Wrench className="w-4 h-4 shrink-0" style={{ color: 'var(--status-warning)' }} />
          )}
          <div className="min-w-0">
            <h2 className="text-sm font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
              {sandboxMode ? 'Sandbox Lab & Tabletop Assist' : 'Tabletop Assist'}
            </h2>
            <p className="text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>
              {sandboxMode
                ? 'Spawn any card, set mana/phases, and edit both boards live'
                : 'Manual fallback controls — logged transparently to all players'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {onToggleManualToolbar && (
            <button
              type="button"
              onClick={onToggleManualToolbar}
              className="rounded px-2.5 sm:px-2 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-[10px] font-semibold cursor-pointer whitespace-nowrap"
              style={{
                backgroundColor: manualToolbarOpen
                  ? 'rgba(251, 191, 36, 0.2)'
                  : 'var(--bg-surface)',
                color: manualToolbarOpen ? 'var(--status-warning)' : 'var(--text-secondary)',
                border: '1px solid var(--border-subtle)',
              }}
              title="Toggle compact Manual Tabletop Toolbar above the board"
            >
              {manualToolbarOpen ? 'Hide Bar' : 'Manual Bar'}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Tabletop Assist"
            className="p-1.5 sm:p-1 min-h-[36px] min-w-[36px] sm:min-h-0 sm:min-w-0 flex items-center justify-center rounded hover:bg-white/10 cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
            title="Close Tabletop Assist"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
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
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold truncate" style={{ color: 'var(--status-warning)' }}>
              <Layers className="w-3.5 h-3.5 shrink-0" />
              Top of Stack: {topStack.cardName}
            </span>
            <button
              type="button"
              onClick={() =>
                onDispatchAction({
                  type: 'MANUAL_CLONE_PERMANENT',
                  playerId: myPlayerId,
                  stackItemId: topStack.id,
                  controllerId: myPlayerId,
                })
              }
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold cursor-pointer shrink-0"
              style={{
                backgroundColor: 'rgba(59, 130, 246, 0.18)',
                color: 'var(--accent-hover)',
                border: '1px solid rgba(59, 130, 246, 0.35)',
              }}
              title="Copy top spell or ability onto the stack"
            >
              <Copy className="w-2.5 h-2.5" />
              Copy
            </button>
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
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() =>
                onDispatchAction({
                  type: 'MANUAL_RESOLVE_TOP_STACK',
                  playerId: myPlayerId,
                  mode: 'to_hand',
                })
              }
              className="rounded px-2 py-0.5 text-[10px] font-medium cursor-pointer"
              style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }}
            >
              Return to Hand (Remand)
            </button>
            <button
              type="button"
              onClick={() =>
                onDispatchAction({
                  type: 'MANUAL_RESOLVE_TOP_STACK',
                  playerId: myPlayerId,
                  mode: 'to_library_top',
                })
              }
              className="rounded px-2 py-0.5 text-[10px] font-medium cursor-pointer"
              style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }}
            >
              Put Top Library (Lapse)
            </button>
          </div>
        </div>
      )}

      {/* Navigation Tabs (horizontally scrollable on narrow phones, full-width on wider screens) */}
      <div
        className="flex items-stretch overflow-x-auto no-scrollbar [scrollbar-width:none] [&::-webkit-scrollbar]:hidden border-b shrink-0"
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
              className="flex-1 min-w-[76px] shrink-0 flex flex-col items-center justify-center gap-0.5 py-2.5 sm:py-2 px-2 min-h-[44px] sm:min-h-0 text-[11px] sm:text-[10px] font-semibold border-b-2 transition-colors cursor-pointer whitespace-nowrap"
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
      <div className="flex-1 min-h-0 overflow-y-auto p-3.5 sm:p-4 pb-[max(1rem,env(safe-area-inset-bottom))] space-y-4">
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
              <div className="flex gap-1.5">
                <input
                  type="number"
                  aria-label="Set exact life total"
                  value={setLifeInput}
                  onChange={(e) => setSetLifeInput(e.target.value)}
                  placeholder={`Set life (current ${targetPlayer.life})`}
                  className="flex-1 min-w-0 rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 font-mono text-xs outline-none"
                  style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
                />
                <button
                  type="button"
                  disabled={setLifeInput.trim() === ''}
                  onClick={() => {
                    const parsed = Number(setLifeInput);
                    if (Number.isNaN(parsed)) return;
                    onDispatchAction({
                      type: 'MANUAL_ADJUST_LIFE',
                      playerId: myPlayerId,
                      targetPlayerId: targetPlayer.id,
                      setLife: parsed,
                    });
                    setSetLifeInput('');
                  }}
                  className="rounded px-3 sm:px-2.5 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-xs font-semibold cursor-pointer disabled:opacity-40 shrink-0"
                  style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
                >
                  Set
                </button>
              </div>
            </div>

            {/* Manual Mana Pool (works for ALL seated players) */}
            <div
              className="rounded-[var(--radius-md)] border p-3 space-y-2"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold inline-flex items-center gap-1" style={{ color: 'var(--text-primary)' }}>
                  <Zap className="w-3.5 h-3.5" style={{ color: 'var(--status-warning)' }} />
                  Manual Mana Pool
                </span>
                <button
                  type="button"
                  onClick={() =>
                    onDispatchAction({
                      type: 'MANUAL_ADJUST_MANA',
                      playerId: myPlayerId,
                      targetPlayerId: targetPlayer.id,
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
                        type: 'MANUAL_ADJUST_MANA',
                        playerId: myPlayerId,
                        targetPlayerId: targetPlayer.id,
                        color,
                        delta: 1,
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
            </div>

            {/* Dice & Coin Quick Strip */}
            <div
              className="rounded-[var(--radius-md)] border p-3 space-y-2"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <span className="text-xs font-semibold flex items-center gap-1" style={{ color: 'var(--text-primary)' }}>
                <Dices className="w-3.5 h-3.5" style={{ color: 'var(--status-warning)' }} />
                Dice &amp; Coin Flip
              </span>
              <div className="flex flex-wrap gap-1">
                {[4, 6, 8, 10, 12, 20].map((sides) => (
                  <button
                    key={sides}
                    type="button"
                    onClick={() =>
                      onDispatchAction({ type: 'MANUAL_ROLL_DIE', playerId: myPlayerId, sides })
                    }
                    className="rounded px-2 py-1 font-mono text-[11px] font-semibold cursor-pointer"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
                  >
                    d{sides}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    onDispatchAction({ type: 'MANUAL_FLIP_COIN', playerId: myPlayerId, count: 1 })
                  }
                  className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-semibold cursor-pointer"
                  style={{ backgroundColor: 'rgba(251, 191, 36, 0.16)', color: 'var(--status-warning)', border: '1px solid rgba(251, 191, 36, 0.35)' }}
                >
                  <Coins className="w-3 h-3" />
                  Flip Coin
                </button>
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

            {/* Player Counters & Markers (Energy, XP, Rad, Storm, Monarch, Initiative, Ring, Blessing, Emblem) */}
            <div
              className="rounded-[var(--radius-md)] border p-3 space-y-2.5"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <span className="text-xs font-semibold flex items-center gap-1" style={{ color: 'var(--text-primary)' }}>
                <Crown className="w-3.5 h-3.5" style={{ color: 'var(--status-warning)' }} />
                Player Counters, Markers &amp; Emblems
              </span>
              <div className="grid grid-cols-2 gap-1.5">
                {QUICK_PLAYER_COUNTERS.map((ctr) => (
                  <div
                    key={ctr.key}
                    className="flex items-center justify-between rounded px-2 py-1 text-[11px]"
                    style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}
                  >
                    <span>{ctr.label}: <strong className="font-mono">{targetPlayer.playerCounters?.[ctr.key] ?? 0}</strong></span>
                    <div className="flex gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          onDispatchAction({
                            type: 'MANUAL_ADJUST_PLAYER_COUNTER',
                            playerId: myPlayerId,
                            targetPlayerId: targetPlayer.id,
                            counterType: ctr.key,
                            delta: -1,
                          })
                        }
                        className="rounded px-1 font-mono text-[10px] cursor-pointer"
                        style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--status-damage)' }}
                      >
                        -
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onDispatchAction({
                            type: 'MANUAL_ADJUST_PLAYER_COUNTER',
                            playerId: myPlayerId,
                            targetPlayerId: targetPlayer.id,
                            counterType: ctr.key,
                            delta: 1,
                          })
                        }
                        className="rounded px-1 font-mono text-[10px] cursor-pointer"
                        style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--status-buff)' }}
                      >
                        +
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={customPlayerCounter}
                  onChange={(e) => setCustomPlayerCounter(e.target.value)}
                  placeholder="Custom player counter..."
                  className="flex-1 min-w-0 rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-xs outline-none"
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
                  className="rounded px-3 sm:px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-xs font-semibold cursor-pointer disabled:opacity-40 shrink-0"
                  style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
                >
                  +1
                </button>
              </div>
              <div className="grid grid-cols-3 gap-1">
                <button
                  type="button"
                  onClick={() => {
                    const isMonarch = (gameState.markers?.monarchPlayerId ?? gameState.monarchPlayerId) === targetPlayer.id;
                    onDispatchAction({
                      type: 'MANUAL_SET_GAME_MARKER',
                      playerId: myPlayerId,
                      marker: 'monarch',
                      targetPlayerId: isMonarch ? null : targetPlayer.id,
                    });
                  }}
                  className="rounded py-1 text-[10px] font-semibold cursor-pointer"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-warning)', border: '1px solid var(--border-subtle)' }}
                >
                  Monarch
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const isInit = gameState.markers?.initiativePlayerId === targetPlayer.id;
                    onDispatchAction({
                      type: 'MANUAL_SET_GAME_MARKER',
                      playerId: myPlayerId,
                      marker: 'initiative',
                      targetPlayerId: isInit ? null : targetPlayer.id,
                    });
                  }}
                  className="rounded py-1 text-[10px] font-semibold cursor-pointer"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-buff)', border: '1px solid var(--border-subtle)' }}
                >
                  Initiative
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const has = Boolean(gameState.markers?.citysBlessingByPlayer?.[targetPlayer.id]);
                    onDispatchAction({
                      type: 'MANUAL_SET_GAME_MARKER',
                      playerId: myPlayerId,
                      marker: 'citys_blessing',
                      targetPlayerId: targetPlayer.id,
                      citysBlessing: !has,
                    });
                  }}
                  className="rounded py-1 text-[10px] font-semibold cursor-pointer"
                  style={{ backgroundColor: 'var(--bg-surface)', color: '#c4b5fd', border: '1px solid var(--border-subtle)' }}
                >
                  Blessing
                </button>
              </div>
              <div className="flex flex-wrap sm:flex-nowrap gap-1.5">
                <input
                  type="text"
                  value={emblemName}
                  onChange={(e) => setEmblemName(e.target.value)}
                  placeholder="Emblem name..."
                  className="flex-1 min-w-[120px] rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-xs outline-none"
                  style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
                />
                <input
                  type="text"
                  value={emblemText}
                  onChange={(e) => setEmblemText(e.target.value)}
                  placeholder="Effect..."
                  className="flex-1 min-w-[120px] rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-xs outline-none"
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
                      emblem: { name: emblemName.trim(), text: emblemText.trim() || emblemName.trim() },
                    });
                    setEmblemName('');
                    setEmblemText('');
                  }}
                  className="rounded px-2.5 sm:px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[10px] font-semibold cursor-pointer disabled:opacity-40 shrink-0"
                  style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
                >
                  +Emblem
                </button>
              </div>
            </div>

            {/* Library & Board Actions: Draw, Mill, Peek, Reveal, Shuffle, Untap All */}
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
                      type: 'MANUAL_PEEK_LIBRARY',
                      playerId: myPlayerId,
                      targetPlayerId: targetPlayer.id,
                      zone: 'library',
                      count: Math.max(1, drawCount),
                      from: 'top',
                    })
                  }
                  className="inline-flex items-center justify-center gap-1 rounded py-1.5 text-xs font-medium cursor-pointer"
                  style={{
                    backgroundColor: 'rgba(251, 191, 36, 0.16)',
                    color: 'var(--status-warning)',
                    border: '1px solid rgba(251, 191, 36, 0.35)',
                  }}
                >
                  <Eye className="w-3.5 h-3.5" />
                  Peek Top {drawCount}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onDispatchAction({
                      type: 'MANUAL_PEEK_LIBRARY',
                      playerId: myPlayerId,
                      targetPlayerId: targetPlayer.id,
                      zone: 'library',
                      count: 'all',
                      from: 'top',
                    })
                  }
                  className="inline-flex items-center justify-center gap-1 rounded py-1.5 text-xs font-medium cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <Search className="w-3.5 h-3.5" />
                  Search Lib
                </button>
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
                aria-label="Selected card or permanent"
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
                    {getCardDisplayLabel(c)} ({c.zone})
                  </option>
                ))}
              </select>
            </div>

            {activeCard ? (
              <>
                {/* Core Permanent State Toggles: Tap, Doesn't Untap, Phase Out, Face-Down, Flip DFC, Clone */}
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onDispatchAction({
                        type: 'MANUAL_TOGGLE_TAP',
                        playerId: myPlayerId,
                        instanceId: activeCard.instanceId,
                      })
                    }
                    className="rounded py-1.5 text-xs font-semibold cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      color: 'var(--text-primary)',
                      border: '1px solid var(--border-strong)',
                    }}
                  >
                    {activeCard.tapped ? 'Untap Permanent' : 'Tap Permanent'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onDispatchAction({
                        type: 'MANUAL_TOGGLE_CANT_UNTAP',
                        playerId: myPlayerId,
                        instanceId: activeCard.instanceId,
                      })
                    }
                    className="inline-flex items-center justify-center gap-1 rounded py-1.5 text-xs font-medium cursor-pointer"
                    style={{
                      backgroundColor: activeCard.cantUntapNextUntap
                        ? 'rgba(14, 116, 144, 0.25)'
                        : 'var(--bg-elevated)',
                      color: activeCard.cantUntapNextUntap ? '#7dd3fc' : 'var(--text-secondary)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <Snowflake className="w-3 h-3" />
                    {activeCard.cantUntapNextUntap ? 'Allow Untap' : "Doesn't Untap"}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onDispatchAction({
                        type: 'MANUAL_TOGGLE_FACE_DOWN',
                        playerId: myPlayerId,
                        instanceId: activeCard.instanceId,
                      })
                    }
                    className="inline-flex items-center justify-center gap-1 rounded py-1.5 text-xs font-medium cursor-pointer"
                    style={{
                      backgroundColor: activeCard.faceDown
                        ? 'rgba(139, 92, 246, 0.22)'
                        : 'var(--bg-elevated)',
                      color: activeCard.faceDown ? '#e9d5ff' : 'var(--text-primary)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <EyeOff className="w-3 h-3" />
                    {activeCard.faceDown ? 'Turn Face-Up' : 'Face-Down (2/2)'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onDispatchAction({
                        type: 'MANUAL_TOGGLE_PHASE_OUT',
                        playerId: myPlayerId,
                        instanceId: activeCard.instanceId,
                      })
                    }
                    className="inline-flex items-center justify-center gap-1 rounded py-1.5 text-xs font-medium cursor-pointer"
                    style={{
                      backgroundColor: isPermanentPhasedOut(activeCard)
                        ? 'rgba(56, 189, 248, 0.2)'
                        : 'var(--bg-elevated)',
                      color: isPermanentPhasedOut(activeCard) ? '#bae6fd' : 'var(--text-primary)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <Ghost className="w-3 h-3" />
                    {isPermanentPhasedOut(activeCard) ? 'Phase In' : 'Phase Out'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onDispatchAction({
                        type: 'MANUAL_TOGGLE_DFC_FACE',
                        playerId: myPlayerId,
                        instanceId: activeCard.instanceId,
                      })
                    }
                    className="inline-flex items-center justify-center gap-1 rounded py-1.5 text-xs font-medium cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      color: getActiveCardFaceDisplay(activeCard).hasMultipleFaces
                        ? 'var(--status-warning)'
                        : 'var(--text-secondary)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <RefreshCw className="w-3 h-3" />
                    Flip / Transform DFC
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onDispatchAction({
                        type: 'MANUAL_CLONE_PERMANENT',
                        playerId: myPlayerId,
                        instanceId: activeCard.instanceId,
                        controllerId: myPlayerId,
                        count: 1,
                      })
                    }
                    className="inline-flex items-center justify-center gap-1 rounded py-1.5 text-xs font-semibold cursor-pointer"
                    style={{
                      backgroundColor: 'rgba(52, 211, 153, 0.14)',
                      color: 'var(--status-buff)',
                      border: '1px solid rgba(52, 211, 153, 0.35)',
                    }}
                  >
                    <Copy className="w-3 h-3" />
                    Clone Copy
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
                  <div className="flex gap-1.5">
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
                      className="flex-1 rounded py-1.5 text-xs font-semibold cursor-pointer"
                      style={{
                        backgroundColor: 'var(--accent-primary)',
                        color: '#fff',
                      }}
                    >
                      Apply {ptPowerDelta >= 0 ? `+${ptPowerDelta}` : ptPowerDelta}/
                      {ptToughnessDelta >= 0 ? `+${ptToughnessDelta}` : ptToughnessDelta}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onDispatchAction({
                          type: 'MANUAL_MODIFY_PT',
                          playerId: myPlayerId,
                          instanceId: activeCard.instanceId,
                          powerDelta: 0,
                          toughnessDelta: 0,
                          switchPT: true,
                        })
                      }
                      className="rounded px-2 py-1.5 text-[11px] font-medium cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
                      title="Switch Power and Toughness"
                    >
                      Switch P/T
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onDispatchAction({
                          type: 'MANUAL_MODIFY_PT',
                          playerId: myPlayerId,
                          instanceId: activeCard.instanceId,
                          powerDelta: 0,
                          toughnessDelta: 0,
                          reset: true,
                        })
                      }
                      className="rounded px-2 py-1.5 text-[11px] font-medium cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-muted)', border: '1px solid var(--border-subtle)' }}
                      title="Reset all P/T modifications"
                    >
                      Reset
                    </button>
                  </div>
                </div>

                {/* Mark / Clear Damage & Set Base P/T Override */}
                <div
                  className="rounded-[var(--radius-md)] border p-3 space-y-2.5"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                      Damage Marked
                    </span>
                    <span className="font-mono font-bold" style={{ color: 'var(--status-damage)' }}>
                      {activeCard.damageMarked} dmg
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        onDispatchAction({
                          type: 'MANUAL_SET_DAMAGE',
                          playerId: myPlayerId,
                          instanceId: activeCard.instanceId,
                          delta: -1,
                        })
                      }
                      className="rounded py-1 font-mono text-xs cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }}
                    >
                      -1
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onDispatchAction({
                          type: 'MANUAL_SET_DAMAGE',
                          playerId: myPlayerId,
                          instanceId: activeCard.instanceId,
                          delta: 1,
                        })
                      }
                      className="rounded py-1 font-mono text-xs font-semibold cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-damage)', border: '1px solid var(--border-subtle)' }}
                    >
                      +1
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onDispatchAction({
                          type: 'MANUAL_SET_DAMAGE',
                          playerId: myPlayerId,
                          instanceId: activeCard.instanceId,
                          delta: 3,
                        })
                      }
                      className="rounded py-1 font-mono text-xs font-semibold cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-damage)', border: '1px solid var(--border-subtle)' }}
                    >
                      +3
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onDispatchAction({
                          type: 'MANUAL_SET_DAMAGE',
                          playerId: myPlayerId,
                          instanceId: activeCard.instanceId,
                          amount: 0,
                        })
                      }
                      className="rounded py-1 text-[11px] font-medium cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-buff)', border: '1px solid var(--border-subtle)' }}
                    >
                      Clear
                    </button>
                  </div>

                  <div className="pt-2 border-t space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
                    <span className="text-xs font-semibold block" style={{ color: 'var(--text-primary)' }}>
                      Set Base P/T Override (Humility / Crew / Manland)
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <input
                        type="number"
                        aria-label="Base power override"
                        value={basePowerInput}
                        onChange={(e) => setBasePowerInput(Number(e.target.value) || 0)}
                        className="w-14 rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 font-mono text-xs"
                        style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
                      />
                      <span className="font-mono text-xs" style={{ color: 'var(--text-muted)' }}>/</span>
                      <input
                        type="number"
                        aria-label="Base toughness override"
                        value={baseToughnessInput}
                        onChange={(e) => setBaseToughnessInput(Number(e.target.value) || 0)}
                        className="w-14 rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 font-mono text-xs"
                        style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
                      />
                      <button
                        type="button"
                        onClick={() =>
                          onDispatchAction({
                            type: 'MANUAL_SET_BASE_PT',
                            playerId: myPlayerId,
                            instanceId: activeCard.instanceId,
                            power: basePowerInput,
                            toughness: baseToughnessInput,
                          })
                        }
                        className="flex-1 min-w-[96px] rounded py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-xs font-semibold cursor-pointer"
                        style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
                      >
                        Set Base P/T
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onDispatchAction({
                            type: 'MANUAL_SET_BASE_PT',
                            playerId: myPlayerId,
                            instanceId: activeCard.instanceId,
                            power: null,
                            toughness: null,
                          })
                        }
                        className="rounded px-2.5 sm:px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] cursor-pointer"
                        style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-muted)', border: '1px solid var(--border-subtle)' }}
                      >
                        Clear
                      </button>
                    </div>
                  </div>
                </div>

                {/* Grant / Remove Keywords */}
                <div
                  className="rounded-[var(--radius-md)] border p-3 space-y-2"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <span className="text-xs font-semibold block" style={{ color: 'var(--text-primary)' }}>
                    Grant / Remove Keywords
                  </span>
                  <div className="flex flex-wrap gap-1">
                    {QUICK_KEYWORDS.map((kw) => (
                      <button
                        key={kw}
                        type="button"
                        onClick={() => setKeywordInput(kw)}
                        className="rounded px-1.5 py-0.5 text-[10px] cursor-pointer"
                        style={
                          keywordInput === kw
                            ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                            : { backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }
                        }
                      >
                        {kw}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      aria-label="Keyword name"
                      value={keywordInput}
                      onChange={(e) => setKeywordInput(e.target.value)}
                      placeholder="Keyword..."
                      className="flex-1 rounded px-2 py-1 text-xs outline-none"
                      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
                    />
                    <label className="inline-flex items-center gap-1 text-[10px] cursor-pointer shrink-0">
                      <input
                        type="checkbox"
                        checked={keywordUntilEot}
                        onChange={(e) => setKeywordUntilEot(e.target.checked)}
                      />
                      EOT
                    </label>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      type="button"
                      disabled={!keywordInput.trim()}
                      onClick={() =>
                        onDispatchAction({
                          type: 'MANUAL_MODIFY_KEYWORDS',
                          playerId: myPlayerId,
                          instanceId: activeCard.instanceId,
                          mode: 'add',
                          keyword: keywordInput.trim(),
                          untilEndOfTurn: keywordUntilEot,
                        })
                      }
                      className="rounded py-1 text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                      style={{ backgroundColor: 'rgba(52, 211, 153, 0.16)', color: 'var(--status-buff)', border: '1px solid rgba(52, 211, 153, 0.35)' }}
                    >
                      Grant
                    </button>
                    <button
                      type="button"
                      disabled={!keywordInput.trim()}
                      onClick={() =>
                        onDispatchAction({
                          type: 'MANUAL_MODIFY_KEYWORDS',
                          playerId: myPlayerId,
                          instanceId: activeCard.instanceId,
                          mode: 'remove',
                          keyword: keywordInput.trim(),
                        })
                      }
                      className="rounded py-1 text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                      style={{ backgroundColor: 'rgba(248, 113, 113, 0.16)', color: 'var(--status-damage)', border: '1px solid rgba(248, 113, 113, 0.35)' }}
                    >
                      Remove
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onDispatchAction({
                          type: 'MANUAL_MODIFY_KEYWORDS',
                          playerId: myPlayerId,
                          instanceId: activeCard.instanceId,
                          mode: 'clear_overrides',
                        })
                      }
                      className="rounded py-1 text-[11px] font-medium cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-muted)', border: '1px solid var(--border-subtle)' }}
                    >
                      Reset
                    </button>
                  </div>
                </div>

                {/* Color, Type & Ability-Loss Overrides (Scuttlemutt, Liquimetal, Oko, Darksteel Mutation, Imprisoned in the Moon, Final Showdown, Enduring) */}
                {activeCard.zone === 'battlefield' && (() => {
                  const effColors = getEffectiveColors(activeCard, gameState.turnNumber);
                  const effTypeLine = getEffectiveTypeLine(activeCard, gameState.turnNumber);
                  const abilitiesLost = hasManualAbilitiesRemoved(activeCard, gameState.turnNumber);
                  return (
                    <div
                      className="rounded-[var(--radius-md)] border p-3 space-y-2.5"
                      style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold flex items-center gap-1" style={{ color: 'var(--text-primary)' }}>
                          <Palette className="w-3.5 h-3.5" style={{ color: '#f472b6' }} />
                          Color, Type &amp; Abilities
                        </span>
                        <label className="inline-flex items-center gap-1 text-[10px] cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
                          <input
                            type="checkbox"
                            checked={charUntilEot}
                            onChange={(e) => setCharUntilEot(e.target.checked)}
                          />
                          Until EOT
                        </label>
                      </div>

                      <div className="text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>
                        Current: <strong style={{ color: 'var(--text-secondary)' }}>{effTypeLine}</strong>
                        {abilitiesLost ? ' · No Abilities' : ''}
                      </div>

                      {/* Color Toggles */}
                      <div className="space-y-1">
                        <span className="text-[10px] uppercase font-semibold block" style={{ color: 'var(--text-muted)' }}>
                          Colors (Click to toggle)
                        </span>
                        <div className="flex flex-wrap items-center gap-1">
                          {(['W', 'U', 'B', 'R', 'G'] as ManaColor[]).map((c) => {
                            const active = effColors.includes(c);
                            return (
                              <button
                                key={c}
                                type="button"
                                aria-pressed={active}
                                onClick={() => {
                                  const nextColors = active
                                    ? effColors.filter((x) => x !== c)
                                    : [...effColors, c];
                                  onDispatchAction({
                                    type: 'MANUAL_MODIFY_CHARACTERISTICS',
                                    playerId: myPlayerId,
                                    instanceId: activeCard.instanceId,
                                    colors: nextColors,
                                    untilEndOfTurn: charUntilEot,
                                  });
                                }}
                                className="w-6 h-6 rounded-full font-mono text-[10px] font-bold cursor-pointer"
                                style={{
                                  backgroundColor: active ? MANA_TOKEN_VAR[c] : 'var(--bg-canvas)',
                                  color: active ? MANA_TEXT_COLOR[c] : 'var(--text-muted)',
                                  border: `1px solid ${active ? 'transparent' : 'var(--border-strong)'}`,
                                }}
                                title={`Toggle ${c} color`}
                              >
                                {c}
                              </button>
                            );
                          })}
                          <button
                            type="button"
                            onClick={() =>
                              onDispatchAction({
                                type: 'MANUAL_MODIFY_CHARACTERISTICS',
                                playerId: myPlayerId,
                                instanceId: activeCard.instanceId,
                                colors: [],
                                untilEndOfTurn: charUntilEot,
                              })
                            }
                            className="rounded px-2 py-1 text-[10px] font-medium cursor-pointer"
                            style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }}
                          >
                            Colorless
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onDispatchAction({
                                type: 'MANUAL_MODIFY_CHARACTERISTICS',
                                playerId: myPlayerId,
                                instanceId: activeCard.instanceId,
                                colors: null,
                              })
                            }
                            className="rounded px-1.5 py-1 text-[10px] cursor-pointer"
                            style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-muted)', border: '1px solid var(--border-subtle)' }}
                          >
                            Clr
                          </button>
                        </div>
                      </div>

                      {/* Type Line Override & Quick Type Chips */}
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap gap-1">
                          {QUICK_MANUAL_TYPES.map((tp) => (
                            <button
                              key={tp}
                              type="button"
                              onClick={() =>
                                onDispatchAction({
                                  type: 'MANUAL_MODIFY_CHARACTERISTICS',
                                  playerId: myPlayerId,
                                  instanceId: activeCard.instanceId,
                                  addTypes: [tp],
                                  untilEndOfTurn: charUntilEot,
                                })
                              }
                              className="rounded px-1.5 py-0.5 text-[10px] cursor-pointer"
                              style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-buff)', border: '1px solid var(--border-subtle)' }}
                              title={`Add ${tp} in addition to its other types`}
                            >
                              +{tp}
                            </button>
                          ))}
                          <button
                            type="button"
                            onClick={() =>
                              onDispatchAction({
                                type: 'MANUAL_MODIFY_CHARACTERISTICS',
                                playerId: myPlayerId,
                                instanceId: activeCard.instanceId,
                                removeTypes: ['Creature'],
                                untilEndOfTurn: charUntilEot,
                              })
                            }
                            className="rounded px-1.5 py-0.5 text-[10px] font-semibold cursor-pointer"
                            style={{ backgroundColor: 'rgba(248, 113, 113, 0.16)', color: 'var(--status-damage)', border: '1px solid rgba(248, 113, 113, 0.35)' }}
                            title="Remove Creature type (Enduring Glimmers / Devotion Gods)"
                          >
                            -Creature
                          </button>
                        </div>
                        <div className="flex gap-1.5">
                          <input
                            type="text"
                            aria-label="Type line override"
                            value={charTypeLineInput}
                            onChange={(e) => setCharTypeLineInput(e.target.value)}
                            placeholder="Replace type line (e.g. Creature — Elk)..."
                            className="flex-1 min-w-0 rounded px-2 py-1 text-xs outline-none"
                            style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
                          />
                          <button
                            type="button"
                            disabled={!charTypeLineInput.trim()}
                            onClick={() => {
                              if (!charTypeLineInput.trim()) return;
                              onDispatchAction({
                                type: 'MANUAL_MODIFY_CHARACTERISTICS',
                                playerId: myPlayerId,
                                instanceId: activeCard.instanceId,
                                typeLineOverride: charTypeLineInput.trim(),
                                untilEndOfTurn: charUntilEot,
                              });
                            }}
                            className="rounded px-2.5 py-1 text-xs font-semibold cursor-pointer disabled:opacity-40"
                            style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
                          >
                            Set Type
                          </button>
                        </div>
                      </div>

                      {/* Lose All Abilities + Reset */}
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            onDispatchAction({
                              type: 'MANUAL_MODIFY_CHARACTERISTICS',
                              playerId: myPlayerId,
                              instanceId: activeCard.instanceId,
                              abilitiesRemoved: !abilitiesLost,
                              untilEndOfTurn: charUntilEot,
                            })
                          }
                          className="inline-flex items-center justify-center gap-1 rounded py-1.5 text-[11px] font-semibold cursor-pointer"
                          style={{
                            backgroundColor: abilitiesLost
                              ? 'rgba(52, 211, 153, 0.16)'
                              : 'rgba(248, 113, 113, 0.16)',
                            color: abilitiesLost ? 'var(--status-buff)' : 'var(--status-damage)',
                            border: `1px solid ${abilitiesLost ? 'rgba(52, 211, 153, 0.35)' : 'rgba(248, 113, 113, 0.35)'}`,
                          }}
                        >
                          <Ban className="w-3 h-3" />
                          {abilitiesLost ? 'Restore Abilities' : 'Loses All Abilities'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCharTypeLineInput('');
                            onDispatchAction({
                              type: 'MANUAL_MODIFY_CHARACTERISTICS',
                              playerId: myPlayerId,
                              instanceId: activeCard.instanceId,
                              reset: true,
                            });
                          }}
                          className="rounded py-1.5 text-[11px] font-medium cursor-pointer"
                          style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-muted)', border: '1px solid var(--border-subtle)' }}
                        >
                          Reset Characteristics
                        </button>
                      </div>

                      {/* 1-Click Common Transformation Presets */}
                      <div className="space-y-1 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                        <span className="text-[10px] uppercase font-semibold block" style={{ color: 'var(--text-muted)' }}>
                          Quick Transform Presets
                        </span>
                        <div className="flex flex-wrap gap-1">
                          {QUICK_CHARACTERISTIC_PRESETS.map((preset) => (
                            <button
                              key={preset.label}
                              type="button"
                              title={preset.title}
                              onClick={() => {
                                onDispatchAction({
                                  type: 'MANUAL_MODIFY_CHARACTERISTICS',
                                  playerId: myPlayerId,
                                  instanceId: activeCard.instanceId,
                                  colors: preset.colors,
                                  typeLineOverride: preset.typeLineOverride,
                                  addTypes: preset.addTypes,
                                  removeTypes: preset.removeTypes,
                                  abilitiesRemoved: preset.abilitiesRemoved,
                                  basePower: preset.basePower,
                                  baseToughness: preset.baseToughness,
                                  grantKeywords: preset.grantKeyword ? [preset.grantKeyword] : undefined,
                                  untilEndOfTurn: preset.untilEndOfTurn ?? charUntilEot,
                                });
                              }}
                              className="rounded px-1.5 py-0.5 text-[10px] cursor-pointer hover:brightness-110"
                              style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
                            >
                              {preset.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {/* Attach / Detach (Aura / Equipment / Curse to Permanent OR Player) */}
                {activeCard.zone === 'battlefield' && (
                  <div
                    className="rounded-[var(--radius-md)] border p-3 space-y-2"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  >
                    <span className="text-xs font-semibold flex items-center gap-1" style={{ color: 'var(--text-primary)' }}>
                      <Link2 className="w-3.5 h-3.5" style={{ color: 'var(--accent-hover)' }} />
                      Attach / Detach (Permanent or Player)
                    </span>
                    <div className="flex flex-wrap sm:flex-nowrap gap-1.5">
                      <select
                        aria-label="Attach target"
                        value={attachTargetId}
                        onChange={(e) => setAttachTargetId(e.target.value)}
                        className="flex-1 min-w-[150px] rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-xs outline-none"
                        style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
                      >
                        <option value="">-- Choose Permanent or Player --</option>
                        <optgroup label="Battlefield Permanents">
                          {battlefieldCards
                            .filter((c) => c.instanceId !== activeCard.instanceId)
                            .map((c) => (
                              <option key={c.instanceId} value={c.instanceId}>
                                {getCardDisplayLabel(c)} ({gameState.players.find((p) => p.id === c.controllerId)?.name ?? ''})
                              </option>
                            ))}
                        </optgroup>
                        <optgroup label="Players (Curses / Auras)">
                          {gameState.players.map((p) => (
                            <option key={p.id} value={p.id}>
                              Player: {p.name}
                            </option>
                          ))}
                        </optgroup>
                      </select>
                      <button
                        type="button"
                        disabled={!attachTargetId}
                        onClick={() =>
                          onDispatchAction({
                            type: 'MANUAL_ATTACH_CARD',
                            playerId: myPlayerId,
                            instanceId: activeCard.instanceId,
                            targetId: attachTargetId || null,
                          })
                        }
                        className="rounded px-2.5 py-1 text-xs font-semibold cursor-pointer disabled:opacity-40"
                        style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
                      >
                        Attach
                      </button>
                      {activeCard.attachedTo && (
                        <button
                          type="button"
                          onClick={() =>
                            onDispatchAction({
                              type: 'MANUAL_ATTACH_CARD',
                              playerId: myPlayerId,
                              instanceId: activeCard.instanceId,
                              targetId: null,
                            })
                          }
                          className="rounded px-2 py-1 text-xs font-medium cursor-pointer"
                          style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-damage)', border: '1px solid var(--border-subtle)' }}
                        >
                          Detach
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* User Card Note / Label (`card.note`, never internal `notes`) */}
                <div
                  className="rounded-[var(--radius-md)] border p-3 space-y-2"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <span className="text-xs font-semibold flex items-center gap-1" style={{ color: 'var(--text-primary)' }}>
                    <StickyNote className="w-3.5 h-3.5" style={{ color: 'var(--status-warning)' }} />
                    Card Note / Label
                  </span>
                  <div className="flex flex-wrap gap-1">
                    {QUICK_CARD_NOTES.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() =>
                          onDispatchAction({
                            type: 'MANUAL_SET_NOTE',
                            playerId: myPlayerId,
                            instanceId: activeCard.instanceId,
                            note: preset,
                          })
                        }
                        className="rounded px-1.5 py-0.5 text-[10px] cursor-pointer"
                        style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap sm:flex-nowrap gap-1.5">
                    <input
                      type="text"
                      aria-label="Card note text"
                      value={noteInput}
                      onChange={(e) => setNoteInput(e.target.value)}
                      placeholder={
                        (activeCanSeeCard ? activeCard.note : undefined) ?? 'e.g. Named: Faeries'
                      }
                      className="flex-1 min-w-[140px] rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-xs outline-none"
                      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
                    />
                    <button
                      type="button"
                      onClick={() =>
                        onDispatchAction({
                          type: 'MANUAL_SET_NOTE',
                          playerId: myPlayerId,
                          instanceId: activeCard.instanceId,
                          note: noteInput.trim() || null,
                        })
                      }
                      className="rounded px-2.5 py-1 text-xs font-semibold cursor-pointer"
                      style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
                    >
                      Set Note
                    </button>
                    {activeCard.note && (
                      <button
                        type="button"
                        onClick={() => {
                          setNoteInput('');
                          onDispatchAction({
                            type: 'MANUAL_SET_NOTE',
                            playerId: myPlayerId,
                            instanceId: activeCard.instanceId,
                            note: null,
                          });
                        }}
                        className="rounded px-2 py-1 text-xs cursor-pointer"
                        style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-damage)', border: '1px solid var(--border-subtle)' }}
                      >
                        Clear
                      </button>
                    )}
                  </div>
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
                      Controller:{' '}
                      <strong>
                        {gameState.players.find((p) => p.id === activeCard.controllerId)?.name ??
                          activeCard.controllerId}
                      </strong>
                      {activeCard.controllerId !== activeCard.ownerId && (
                        <>
                          {' · '}Owner:{' '}
                          <strong style={{ color: '#c4b5fd' }}>
                            {gameState.players.find((p) => p.id === activeCard.ownerId)?.name ??
                              activeCard.ownerId}
                          </strong>
                        </>
                      )}
                    </p>
                    <div className="flex flex-wrap sm:flex-nowrap gap-1.5">
                      <select
                        aria-label="New Controller"
                        value={stealNewControllerId}
                        onChange={(e) => setStealNewControllerId(e.target.value)}
                        className="flex-1 min-w-[140px] rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-xs outline-none"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          color: 'var(--text-primary)',
                          border: '1px solid var(--border-subtle)',
                        }}
                      >
                        {gameState.players.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} {p.id === myPlayerId ? '(You)' : ''}
                            {activeCard.controllerId !== activeCard.ownerId && p.id === activeCard.ownerId
                              ? ' (Owner)'
                              : ''}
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
                    {activeCard.controllerId !== activeCard.ownerId && (
                      <button
                        type="button"
                        onClick={() =>
                          onDispatchAction({
                            type: 'MANUAL_MOVE_CARD',
                            playerId: myPlayerId,
                            instanceId: activeCard.instanceId,
                            toZone: 'battlefield',
                            toOwnerId: activeCard.ownerId,
                          })
                        }
                        className="w-full rounded py-1 text-[11px] font-semibold cursor-pointer"
                        style={{
                          backgroundColor: 'rgba(167, 139, 250, 0.16)',
                          color: '#c4b5fd',
                          border: '1px solid rgba(167, 139, 250, 0.35)',
                        }}
                      >
                        Return Control to Owner (
                        {gameState.players.find((p) => p.id === activeCard.ownerId)?.name ??
                          activeCard.ownerId}
                        )
                      </button>
                    )}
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
                      className="flex-1 min-w-0 rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-xs outline-none"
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
                    Remove {getCardDisplayLabel(activeCard)} from Sandbox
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

        {/* TAB 3: CREATE CUSTOM TOKEN + COPY ANY PERMANENT */}
        {activeTab === 'tokens' && (
          <div className="space-y-4">
            {/* Copy Any Permanent */}
            <div
              className="rounded-[var(--radius-md)] border p-3 space-y-2"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <span className="text-xs font-semibold flex items-center gap-1" style={{ color: 'var(--accent-hover)' }}>
                <Copy className="w-3.5 h-3.5" />
                Copy Any Permanent on Battlefield
              </span>
              <select
                aria-label="Select permanent to copy"
                value={effectiveCloneSourceId}
                onChange={(e) => setCloneSourceId(e.target.value)}
                className="w-full rounded px-2 py-1.5 text-xs outline-none"
                style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
              >
                {battlefieldCards.length === 0 && <option value="">No permanents on battlefield</option>}
                {battlefieldCards.map((c) => (
                  <option key={c.instanceId} value={c.instanceId}>
                    {getCardDisplayLabel(c)} ({gameState.players.find((p) => p.id === c.controllerId)?.name ?? ''})
                  </option>
                ))}
              </select>
              <div className="flex flex-wrap items-center gap-3 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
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
                disabled={!effectiveCloneSourceId}
                onClick={() => {
                  if (!effectiveCloneSourceId) return;
                  onDispatchAction({
                    type: 'MANUAL_CLONE_PERMANENT',
                    playerId: myPlayerId,
                    instanceId: effectiveCloneSourceId,
                    controllerId: targetPlayer?.id ?? myPlayerId,
                    count: Math.max(1, Math.min(20, tokenCount)),
                    tapped: tokenTapped,
                    basePowerOverride: cloneAs11 ? 1 : undefined,
                    baseToughnessOverride: cloneAs11 ? 1 : undefined,
                    makeNonLegendary: cloneNonLegendary,
                  });
                }}
                className="w-full rounded py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-40"
                style={{ backgroundColor: 'rgba(59, 130, 246, 0.2)', color: 'var(--accent-hover)', border: '1px solid rgba(59, 130, 246, 0.45)' }}
              >
                Create Token Copy of Permanent
              </button>
            </div>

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
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-sm)] py-2.5 sm:py-2 min-h-[40px] sm:min-h-0 text-xs font-semibold cursor-pointer"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: '#fff',
              }}
            >
              <Plus className="w-4 h-4" />
              Create {tokenCount}x {tokenName || 'Token'}
            </button>
          </form>
          </div>
        )}

        {/* TAB 4: MOVE CARD BETWEEN ZONES */}
        {activeTab === 'zones' && (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold uppercase" style={{ color: 'var(--text-secondary)' }}>
                Card to Move
              </label>
              <select
                aria-label="Selected card or permanent"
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
                    {getCardDisplayLabel(c)} ({c.zone})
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
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 text-xs">
                  <span style={{ color: 'var(--text-secondary)' }}>Position:</span>
                  {(['top', 'bottom', 'nth'] as const).map((pos) => (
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
                      {pos === 'nth' ? 'Nth from top' : pos}
                    </button>
                  ))}
                </div>
                {movePosition === 'nth' && (
                  <label className="flex items-center gap-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
                    <span>Depth from top (0 = top, 1 = 2nd):</span>
                    <input
                      type="number"
                      min={0}
                      max={99}
                      value={moveLibIndex}
                      onChange={(e) => setMoveLibIndex(Math.max(0, Number(e.target.value) || 0))}
                      className="w-16 rounded px-2 py-0.5 font-mono text-xs"
                      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
                    />
                  </label>
                )}
              </div>
            )}

            {(moveToZone === 'battlefield' || moveToZone === 'exile') && (
              <div className="space-y-2">
                {moveToZone === 'battlefield' && (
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
                )}
                <div className="flex flex-wrap gap-3 text-xs" style={{ color: 'var(--text-secondary)' }}>
                  {moveToZone === 'battlefield' && (
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={moveTapped}
                        onChange={(e) => setMoveTapped(e.target.checked)}
                      />
                      Enters tapped
                    </label>
                  )}
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={moveFaceDown}
                      onChange={(e) => setMoveFaceDown(e.target.checked)}
                    />
                    Face-Down
                  </label>
                  {activeCanPlayBackFace && moveToZone === 'battlefield' && (
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={moveBackFace}
                        onChange={(e) => setMoveBackFace(e.target.checked)}
                      />
                      Play Back Face
                    </label>
                  )}
                </div>
              </div>
            )}

            <label
              className="inline-flex items-center gap-1.5 text-xs cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <input
                type="checkbox"
                checked={moveKeepCounters}
                onChange={(e) => setMoveKeepCounters(e.target.checked)}
              />
              Keep Counters
            </label>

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
                  position:
                    moveToZone === 'library'
                      ? movePosition === 'nth'
                        ? moveLibIndex
                        : movePosition
                      : undefined,
                  tapped: moveToZone === 'battlefield' ? moveTapped : undefined,
                  faceDown:
                    moveToZone === 'battlefield' || moveToZone === 'exile'
                      ? moveFaceDown || undefined
                      : undefined,
                  keepCounters: moveKeepCounters || undefined,
                  activeFaceIndex:
                    moveToZone === 'battlefield' && activeCanPlayBackFace && moveBackFace
                      ? 1
                      : undefined,
                });
              }}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-sm)] py-2.5 sm:py-2 min-h-[40px] sm:min-h-0 text-xs font-semibold disabled:opacity-40 cursor-pointer"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: '#fff',
              }}
            >
              <ArrowRightLeft className="w-3.5 h-3.5" />
              Move {activeCard ? getCardDisplayLabel(activeCard) : 'Card'} to {moveToZone}
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
