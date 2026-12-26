import React, { useState } from 'react';
import {
  Archive,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Crown,
  Eye,
  Flame,
  MoreHorizontal,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import { isCardKnownToOpponents } from '@/engine';
import type { CardInstance, GameAction, GameState } from '@/types';
import {
  createTouchContextEvent,
  useItemTouchLongPress,
  useTouchLongPress,
} from './BattlefieldCard';
import type { CardDisplayStyle } from './displayPrefs';
import {
  clearCardDrag,
  encodeCardDrag,
  type CardDragPayload,
} from './dragTypes';
import {
  getCardAccentColor,
  getCardArtUrl,
  getCardFullImageUrl,
  isLandType,
  MANA_COLORS,
  MANA_TEXT_COLOR,
  MANA_TOKEN_VAR,
  ManaPips,
} from './helpers';
import {
  computeHandCardMetrics,
  computeManaBarMetrics,
  DEFAULT_PANEL_SIZES,
  PANEL_SIZE_BOUNDS,
} from './panelLayout';
import { ResizeHandle } from './ResizeHandle';

export interface HandAndZonesDockProps {
  gameState: GameState;
  myPlayerId: string;
  cardStyle: CardDisplayStyle;
  /** When true (e.g. 2x2 Quad layout), also show compact Command Zone & Zone piles in the dock. */
  showCompactZones?: boolean;
  playableLandIds: Set<string>;
  castableSpellIds: Set<string>;
  /** Optional contextual action hint/toast rendered right in the hand bar. */
  statusHint?: { tone: 'info' | 'warning'; text: string } | null;
  onCardDragChange?: (payload: CardDragPayload | null) => void;
  onInspectHover: (instanceId: string | null) => void;
  onInspectPin: (instanceId: string) => void;
  onCardContextMenu?: (e: React.MouseEvent, instance: CardInstance) => void;
  onLibraryContextMenu?: (e: React.MouseEvent, targetPlayerId: string) => void;
  onClickHandCard: (instance: CardInstance) => void;
  onClickCastCommander: (instance: CardInstance) => void;
  onOpenZoneViewer: (playerId: string, zone: 'graveyard' | 'exile' | 'library') => void;
  onDispatchAction: (action: GameAction) => void;
  /** Resizable desktop panel heights & callbacks (optional; defaults to standard sizes). */
  handHeight?: number;
  manaBarHeight?: number;
  onResizeHandHeight?: (nextHeight: number) => void;
  onCommitHandHeight?: (finalHeight: number) => void;
  onResetHandHeight?: () => void;
  onResizeManaBarHeight?: (nextHeight: number) => void;
  onCommitManaBarHeight?: (finalHeight: number) => void;
  onResetManaBarHeight?: () => void;
  onResizeStateChange?: (active: boolean) => void;
  /** When true, hand dock renders strictly read-only (hiding cards behind CSS sleeves unless opted in). */
  isSpectator?: boolean;
  spectatorCanSeeHand?: boolean;
}

export function HandAndZonesDock({
  gameState,
  myPlayerId,
  cardStyle,
  showCompactZones = false,
  playableLandIds,
  castableSpellIds,
  statusHint,
  onCardDragChange,
  onInspectHover,
  onInspectPin,
  onCardContextMenu,
  onLibraryContextMenu,
  onClickHandCard,
  onClickCastCommander,
  onOpenZoneViewer,
  onDispatchAction,
  handHeight = DEFAULT_PANEL_SIZES.handHeight,
  manaBarHeight = DEFAULT_PANEL_SIZES.manaBarHeight,
  onResizeHandHeight,
  onCommitHandHeight,
  onResetHandHeight,
  onResizeManaBarHeight,
  onCommitManaBarHeight,
  onResetManaBarHeight,
  onResizeStateChange,
  isSpectator = false,
  spectatorCanSeeHand = false,
}: HandAndZonesDockProps): React.JSX.Element {
  const [openHandMenuId, setOpenHandMenuId] = useState<string | null>(null);
  const [mobileHandCollapsed, setMobileHandCollapsed] = useState(false);

  const handMetrics = computeHandCardMetrics(handHeight);
  const manaMetrics = computeManaBarMetrics(manaBarHeight);

  const cardLongPress = useItemTouchLongPress<CardInstance>(
    onCardContextMenu
      ? (inst, { clientX, clientY }) => {
          onCardContextMenu(createTouchContextEvent(clientX, clientY), inst);
        }
      : undefined,
  );

  const libLongPress = useTouchLongPress(
    onLibraryContextMenu
      ? ({ clientX, clientY }) => {
          onLibraryContextMenu(createTouchContextEvent(clientX, clientY), myPlayerId);
        }
      : undefined,
  );
  const myPlayer = gameState.players.find((p) => p.id === myPlayerId);
  const isFullManual = gameState.settings.rulesMode === 'full_manual';
  const handIds = gameState.zones.hands[myPlayerId] ?? [];
  const cmdZoneIds = gameState.zones.command[myPlayerId] ?? [];
  const libraryCount = gameState.zones.libraries[myPlayerId]?.length ?? 0;
  const graveyardIds = gameState.zones.graveyards[myPlayerId] ?? [];
  const myExileCount = gameState.zones.exile.filter(
    (id) => gameState.cards[id]?.ownerId === myPlayerId,
  ).length;

  const manaPool = myPlayer?.manaPool ?? { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
  const totalFloatingMana = MANA_COLORS.reduce((sum, c) => sum + manaPool[c], 0);

  return (
    <section
      aria-label="Mana Pool and Hand"
      className="relative z-20 border-t shrink-0 mtg-hand-dock"
      style={
        {
          '--hand-tray-h': `${handHeight}px`,
          '--hand-card-w': `${handMetrics.fullCardWidth}px`,
          '--hand-arena-w': `${handMetrics.arenaCardWidth}px`,
          '--hand-arena-art-h': `${handMetrics.arenaArtHeight}px`,
          '--mana-bar-h': `${manaBarHeight}px`,
          '--mana-chip-fs': `${manaMetrics.chipFontPx}px`,
          '--mana-chip-px': `${manaMetrics.chipPadXPx}px`,
          '--mana-chip-py': `${manaMetrics.chipPadYPx}px`,
        } as React.CSSProperties
      }
    >
      {/* Draggable Top-Edge Hand Dock Height Splitter (desktop lg+) */}
      {onResizeHandHeight && (
        <ResizeHandle
          orientation="horizontal"
          variant="edge-top"
          label="Resize hand dock height"
          title="Drag up or down to resize Hand box and scale cards"
          value={handHeight}
          min={PANEL_SIZE_BOUNDS.handHeight.min}
          max={PANEL_SIZE_BOUNDS.handHeight.max}
          direction={-1}
          onChange={onResizeHandHeight}
          onCommit={onCommitHandHeight}
          onReset={() => onResetHandHeight?.()}
          onDragStateChange={onResizeStateChange}
        />
      )}

      {/* Top thin utility bar: Mana Pool + Compact Zones (Quad & Mobile <md) + Untap All + Mobile Hand Collapse */}
      <div
        data-testid="mana-pool-bar"
        className="flex flex-nowrap md:flex-wrap items-center justify-between gap-2 px-2 sm:px-3 py-1 sm:py-1.5 border-b mtg-chrome-subbar mtg-mana-bar overflow-x-auto no-scrollbar md:overflow-visible"
      >
        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0 md:shrink md:min-w-0 md:flex-wrap">
          <span
            className="hidden sm:inline text-[10px] font-semibold uppercase tracking-wider mr-1"
            style={{ color: 'var(--text-muted)' }}
          >
            Mana Pool
          </span>
          {MANA_COLORS.map((color) => {
            const amount = manaPool[color];
            const active = amount > 0;
            return isFullManual && !isSpectator ? (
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
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[11px] font-bold transition-opacity cursor-pointer hover:brightness-110 mtg-mana-chip"
                style={{
                  backgroundColor: active ? MANA_TOKEN_VAR[color] : 'rgba(11, 13, 17, 0.7)',
                  color: active ? MANA_TEXT_COLOR[color] : 'var(--text-muted)',
                  border: `1px solid ${active ? 'transparent' : 'rgba(255,255,255,0.14)'}`,
                  opacity: active ? 1 : 0.85,
                }}
                title={`${color} Mana: ${amount} (Click: +1, Right-click: -1)`}
              >
                <span>{color}</span>
                <span>{amount}</span>
              </button>
            ) : (
              <div
                key={color}
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[11px] font-bold transition-opacity mtg-mana-chip"
                style={{
                  backgroundColor: active ? MANA_TOKEN_VAR[color] : 'rgba(11, 13, 17, 0.7)',
                  color: active ? MANA_TEXT_COLOR[color] : 'var(--text-muted)',
                  border: `1px solid ${active ? 'transparent' : 'rgba(255,255,255,0.08)'}`,
                  opacity: active ? 1 : 0.65,
                }}
                title={`${color} Mana: ${amount}`}
              >
                <span>{color}</span>
                <span>{amount}</span>
              </div>
            );
          })}
          {totalFloatingMana > 0 && (
            <span className="text-[11px] font-mono ml-1" style={{ color: 'var(--text-secondary)' }}>
              Total: {totalFloatingMana}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 md:shrink md:min-w-0 md:flex-wrap">
          <div
            className={
              showCompactZones
                ? 'flex items-center gap-1.5 shrink-0 md:shrink md:min-w-0 md:flex-wrap'
                : 'flex md:hidden items-center gap-1.5 shrink-0'
            }
          >
            {(myPlayer?.commanders ?? []).map((cmdId) => {
              const inst = gameState.cards[cmdId];
              if (!inst) return null;
              const inCmd = cmdZoneIds.includes(cmdId);
              const tax = myPlayer?.commanderTax[cmdId] ?? 0;
              const canCast = !isSpectator && inCmd && castableSpellIds.has(cmdId);
              return (
                <button
                  key={cmdId}
                  type="button"
                  data-card-id={cmdId}
                  draggable={inCmd && !isSpectator}
                  onDragStart={(e) => {
                    if (isSpectator) return;
                    if (e.shiftKey) {
                      e.preventDefault();
                      return;
                    }
                    if (!inCmd) return;
                    const payload: CardDragPayload = {
                      source: 'command',
                      instanceId: cmdId,
                      cardName: inst.card.name,
                      isLand: false,
                    };
                    encodeCardDrag(e, payload);
                    onCardDragChange?.(payload);
                  }}
                  onDragEnd={() => {
                    clearCardDrag();
                    onCardDragChange?.(null);
                  }}
                  onClick={() => {
                    if (cardLongPress.consumeLongPressClick()) return;
                    if (canCast) {
                      onClickCastCommander(inst);
                    } else {
                      onInspectPin(cmdId);
                    }
                  }}
                  onContextMenu={(e) => !isSpectator && onCardContextMenu?.(e, inst)}
                  {...(isSpectator ? {} : cardLongPress.bind(inst))}
                  onMouseEnter={() => onInspectHover(cmdId)}
                  onMouseLeave={() => onInspectHover(null)}
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold cursor-pointer whitespace-nowrap"
                  style={{
                    backgroundColor: canCast ? 'var(--status-warning)' : 'rgba(255,255,255,0.06)',
                    color: canCast ? '#0c0e12' : 'var(--text-primary)',
                  }}
                >
                  <Crown className="w-3 h-3 shrink-0" />
                  <span className="truncate max-w-[84px] sm:max-w-[110px]">{inst.card.name}</span>
                  {tax > 0 && <span className="font-mono">+{tax}</span>}
                </button>
              );
            })}

            <button
              type="button"
              onClick={() => {
                if (libLongPress.consumeLongPressClick()) return;
                onOpenZoneViewer(myPlayerId, 'library');
              }}
              onContextMenu={(e) => onLibraryContextMenu?.(e, myPlayerId)}
              {...libLongPress.handlers}
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-mono cursor-pointer whitespace-nowrap"
              style={{ backgroundColor: 'rgba(255,255,255,0.05)', color: 'var(--text-secondary)' }}
            >
              <BookOpen className="w-3 h-3 shrink-0" />
              Lib {libraryCount}
            </button>
            <button
              type="button"
              onClick={() => onOpenZoneViewer(myPlayerId, 'graveyard')}
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-mono cursor-pointer whitespace-nowrap"
              style={{ backgroundColor: 'rgba(255,255,255,0.05)', color: 'var(--text-secondary)' }}
            >
              <Archive className="w-3 h-3 shrink-0" />
              GY {graveyardIds.length}
            </button>
            <button
              type="button"
              onClick={() => onOpenZoneViewer(myPlayerId, 'exile')}
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-mono cursor-pointer whitespace-nowrap"
              style={{ backgroundColor: 'rgba(255,255,255,0.05)', color: 'var(--text-secondary)' }}
            >
              <Flame className="w-3 h-3 shrink-0" />
              Ex {myExileCount}
            </button>
          </div>

          <span className="text-[11px] font-mono whitespace-nowrap" style={{ color: 'var(--text-secondary)' }}>
            Hand: <strong style={{ color: 'var(--text-primary)' }}>{handIds.length}</strong>
          </span>
          {!isSpectator && (
            <button
              type="button"
              onClick={() => onDispatchAction({ type: 'UNTAP_ALL', playerId: myPlayerId })}
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-medium cursor-pointer whitespace-nowrap"
              style={{
                backgroundColor: 'rgba(255,255,255,0.05)',
                color: 'var(--text-secondary)',
                border: '1px solid rgba(255,255,255,0.08)',
              }}
              title="Untap all permanents you control (Tabletop Assist)"
            >
              <RotateCcw className="w-3 h-3" />
              Untap All
            </button>
          )}
          <button
            type="button"
            onClick={() => setMobileHandCollapsed((prev) => !prev)}
            aria-expanded={!mobileHandCollapsed}
            aria-label="Toggle hand tray"
            className="lg:hidden inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-semibold cursor-pointer whitespace-nowrap"
            style={{
              backgroundColor: mobileHandCollapsed
                ? 'var(--mtg-accent-soft-bg, rgba(59, 130, 246, 0.16))'
                : 'rgba(255,255,255,0.06)',
              color: mobileHandCollapsed ? 'var(--accent-hover)' : 'var(--text-secondary)',
              border: '1px solid var(--border-subtle)',
            }}
            title={mobileHandCollapsed ? 'Open hand cards' : 'Minimize hand cards'}
          >
            {mobileHandCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Draggable Mana Pool <-> Hand Tray Horizontal Resize Handle (desktop lg+) */}
      {onResizeManaBarHeight && (
        <ResizeHandle
          orientation="horizontal"
          variant="bar"
          label="Resize mana pool height"
          title="Drag down or up to resize Mana Pool bar"
          value={manaBarHeight}
          min={PANEL_SIZE_BOUNDS.manaBarHeight.min}
          max={PANEL_SIZE_BOUNDS.manaBarHeight.max}
          direction={1}
          onChange={onResizeManaBarHeight}
          onCommit={onCommitManaBarHeight}
          onReset={() => onResetManaBarHeight?.()}
          onDragStateChange={onResizeStateChange}
          className="border-t-0"
        />
      )}

      {/* Floating Non-Reflowing Contextual Guidance / Feedback Pill */}
      {statusHint && (
        <div
          role="status"
          className="pointer-events-none absolute -top-9 left-1/2 -translate-x-1/2 z-30 max-w-[92%] rounded-full px-3.5 py-1 text-[11px] font-medium border shadow-lg backdrop-blur-md whitespace-nowrap truncate"
          style={
            statusHint.tone === 'warning'
              ? {
                  backgroundColor: 'rgba(38, 26, 10, 0.94)',
                  borderColor: 'rgba(251, 191, 36, 0.5)',
                  color: '#fde68a',
                }
              : {
                  backgroundColor: 'rgba(10, 32, 24, 0.94)',
                  borderColor: 'rgba(52, 211, 153, 0.45)',
                  color: '#a7f3d0',
                }
          }
        >
          <span>{statusHint.text}</span>
        </div>
      )}

      {/* Crisp 2D Slightly Fanned Physical Hand (Horizontal touch scroll on <lg; overflow-visible on lg+ for ≤9 cards so hover lift never clips) */}
      <div
        data-testid="hand-tray"
        className={`${mobileHandCollapsed ? 'hidden lg:block' : 'block'} mtg-hand-tray px-2 sm:px-4 pt-1.5 sm:pt-2 pb-2 sm:pb-2.5 overflow-x-auto touch-pan-x no-scrollbar ${
          handIds.length > 9 ? 'lg:overflow-x-auto' : 'lg:overflow-visible'
        }`}
      >
        {isSpectator && !spectatorCanSeeHand ? (
          <div
            data-testid="spectator-hidden-hand"
            className="h-[88px] sm:h-[112px] lg:h-full rounded-[var(--radius-md)] border border-dashed px-4 flex flex-col items-center justify-center gap-2"
            style={{
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-muted)',
            }}
          >
            <div className="flex items-center justify-center -space-x-2" aria-hidden="true">
              {Array.from({ length: Math.min(7, Math.max(0, handIds.length)) }).map((_, i) => (
                <div
                  key={i}
                  className="w-8 h-11 sm:w-9 sm:h-12 rounded-[5px] border shadow-md mtg-card-back"
                />
              ))}
            </div>
            <span className="text-[11px] text-center">
              {myPlayer?.name ?? 'Player'}&apos;s hand ({handIds.length} card{handIds.length === 1 ? '' : 's'}) is private — visible only if they enable &ldquo;Let spectators see my hand&rdquo;.
            </span>
          </div>
        ) : handIds.length === 0 ? (
          <div
            className="h-[88px] sm:h-[120px] lg:h-full rounded-[var(--radius-md)] border border-dashed flex items-center justify-center text-xs"
            style={{
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-muted)',
            }}
          >
            {isSpectator ? `${myPlayer?.name ?? 'Player'}'s hand is empty` : 'Your hand is empty'}
          </div>
        ) : (
          <div className="flex items-end min-h-full w-max mx-auto pt-1 pb-0.5">
            {handIds.map((instanceId, idx) => {
              const inst = gameState.cards[instanceId];
              if (!inst) return null;
              const canPlayLand = playableLandIds.has(instanceId);
              const canCast = castableSpellIds.has(instanceId);
              const fullImg = getCardFullImageUrl(inst.card);
              const artCrop = getCardArtUrl(inst.card);
              const accent = getCardAccentColor(inst.card);
              const shortType =
                inst.card.power !== undefined && inst.card.toughness !== undefined
                  ? `${inst.card.power}/${inst.card.toughness}`
                  : (inst.card.typeLine.split('—')[0] ?? inst.card.typeLine)
                      .replace(/\b(Basic|Legendary|Snow)\b/gi, '')
                      .trim();

              // Subtle fan geometry (-3deg to +3deg, slight arc keeping outer corners cleanly inside viewport)
              const count = handIds.length;
              const mid = (count - 1) / 2;
              const offset = count > 1 ? (idx - mid) / Math.max(mid, 1) : 0;
              const angle = count > 2 ? offset * Math.min(3.0, count * 0.45) : 0;
              const dropY = count > 2 ? Math.abs(offset) * 2.5 : 0;
              const liftY = canPlayLand || canCast ? -6 : 0;
              const overlapClass =
                idx === 0
                  ? ''
                  : count > 8
                    ? 'ml-1 sm:-ml-2 lg:-ml-7'
                    : count > 6
                      ? 'ml-1 sm:-ml-1 lg:-ml-4'
                      : count > 4
                        ? 'ml-1.5 sm:ml-0 lg:-ml-1.5'
                        : 'ml-1.5 lg:ml-2';

              const isKnownToOpps = isCardKnownToOpponents(gameState, inst);
              const isPubliclyRevealed = Boolean(
                inst.revealedToAll || inst.revealedTo?.includes('all')
              );

              return (
                <div key={instanceId} className={`group/hand mtg-hand-slot ${overlapClass}`}>
                  <button
                    type="button"
                    data-card-id={instanceId}
                    draggable={!isSpectator}
                    onDragStart={(e) => {
                      if (isSpectator) return;
                      if (e.shiftKey) {
                        e.preventDefault();
                        return;
                      }
                      const payload: CardDragPayload = {
                        source: 'hand',
                        instanceId: inst.instanceId,
                        cardName: inst.card.name,
                        isLand: isLandType(inst.card.typeLine),
                      };
                      encodeCardDrag(e, payload);
                      onCardDragChange?.(payload);
                    }}
                    onDragEnd={() => {
                      clearCardDrag();
                      onCardDragChange?.(null);
                    }}
                    onClick={() => {
                      if (cardLongPress.consumeLongPressClick()) return;
                      if (isSpectator) {
                        onInspectPin(inst.instanceId);
                        return;
                      }
                      onClickHandCard(inst);
                    }}
                    onContextMenu={(e) => {
                      if (isSpectator) return;
                      onCardContextMenu?.(e, inst);
                    }}
                    {...(isSpectator ? {} : cardLongPress.bind(inst))}
                    onMouseEnter={() => onInspectHover(instanceId)}
                    onMouseLeave={() => onInspectHover(null)}
                    className={`relative shrink-0 rounded-[8px] border text-left overflow-hidden mtg-hand-card cursor-grab active:cursor-grabbing focus:outline-none ${
                      cardStyle === 'full'
                        ? 'w-[78px] sm:w-[100px] mtg-hand-card-full aspect-[5/7]'
                        : 'w-[116px] sm:w-[136px] mtg-hand-card-arena flex flex-col'
                    } ${
                      canPlayLand
                        ? 'mtg-hand-playable-land'
                        : canCast
                          ? 'mtg-hand-playable-spell'
                          : ''
                    }`}
                    style={{
                      backgroundColor: 'var(--mtg-card-bg, #151922)',
                      borderColor: canPlayLand
                        ? 'rgba(52, 211, 153, 0.78)'
                        : canCast
                          ? 'rgba(96, 165, 250, 0.78)'
                          : 'var(--border-subtle)',
                      transform: `translateY(${dropY + liftY}px) rotate(${angle.toFixed(2)}deg)`,
                    }}
                  >
                    {cardStyle === 'full' ? (
                      <>
                        {isKnownToOpps && (
                          <span
                            data-testid={`known-card-badge-${inst.instanceId}`}
                            className="absolute top-[22%] left-1 z-20 inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[8px] font-bold uppercase shadow"
                            style={{
                              backgroundColor: 'rgba(11, 13, 17, 0.92)',
                              color: 'var(--status-warning)',
                              border: '1px solid rgba(251, 191, 36, 0.55)',
                            }}
                            title="Known to opponents"
                          >
                            <Eye className="w-2.5 h-2.5" aria-hidden="true" />
                            Known
                          </span>
                        )}
                        {fullImg ? (
                          <img
                            src={fullImg}
                            alt={inst.card.name}
                            draggable={false}
                            loading="lazy"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="w-full h-full p-2.5 flex flex-col justify-between">
                            <div>
                              <div className="h-0.5 w-full rounded mb-1.5" style={{ backgroundColor: accent }} />
                              <div className="text-xs font-semibold leading-snug line-clamp-2" style={{ color: 'var(--text-primary)' }}>
                                {inst.card.name}
                              </div>
                              <div className="mt-1">
                                <ManaPips manaCost={inst.card.manaCost} size="sm" />
                              </div>
                            </div>
                            <div className="text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>
                              {inst.card.typeLine}
                            </div>
                          </div>
                        )}
                        {(canPlayLand || canCast) && (
                          <span
                            className="absolute bottom-1.5 inset-x-1.5 rounded py-0.5 text-center text-[10px] font-bold uppercase tracking-wide shadow"
                            style={{
                              backgroundColor: canPlayLand
                                ? 'rgba(6, 78, 59, 0.94)'
                                : 'rgba(30, 58, 138, 0.94)',
                              color: canPlayLand ? '#d1fae5' : '#dbeafe',
                            }}
                          >
                            {canPlayLand ? 'Play Land' : 'Cast'}
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <div className="h-0.5 w-full" style={{ backgroundColor: accent }} />
                        <div className="flex items-center justify-between gap-1.5 px-2 py-1.5 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                          <span className="text-[11px] font-semibold truncate min-w-0" style={{ color: 'var(--text-primary)' }}>
                            {inst.card.name}
                          </span>
                          <ManaPips manaCost={inst.card.manaCost} size="xs" nowrap />
                        </div>
                        <div className="relative h-[56px] sm:h-[68px] mtg-hand-card-arena-art w-full overflow-hidden bg-[#101319]">
                          {isKnownToOpps && (
                            <span
                              data-testid={`known-card-badge-${inst.instanceId}`}
                              className="absolute bottom-1 left-1 z-20 inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[8px] font-bold uppercase shadow"
                              style={{
                                backgroundColor: 'rgba(11, 13, 17, 0.92)',
                                color: 'var(--status-warning)',
                                border: '1px solid rgba(251, 191, 36, 0.55)',
                              }}
                              title="Known to opponents"
                            >
                              <Eye className="w-2.5 h-2.5" aria-hidden="true" />
                              Known
                            </span>
                          )}
                          {artCrop ? (
                            <img src={artCrop} alt={inst.card.name} draggable={false} loading="lazy" className="w-full h-full object-cover" />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center px-2 text-center text-[10px]" style={{ color: 'var(--text-muted)' }}>
                              {inst.card.typeLine}
                            </div>
                          )}
                        </div>
                        <div className="px-2 py-1 flex items-center justify-between gap-1">
                          {canPlayLand ? (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold" style={{ color: 'var(--status-buff)' }}>
                              <Sparkles className="w-3 h-3" />
                              Play Land
                            </span>
                          ) : canCast ? (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold" style={{ color: 'var(--accent-hover)' }}>
                              <Sparkles className="w-3 h-3" />
                              Cast
                            </span>
                          ) : (
                            <span className="text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>
                              {shortType || 'Card'}
                            </span>
                          )}
                        </div>
                      </>
                    )}
                  </button>

                  {/* Tiny unobtrusive touch ⋯ trigger on <lg for 1-tap Cockatrice hand actions (Play Tapped/Face-Down/Stack/Discard/Reveal) */}
                  {onCardContextMenu && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        const rect = e.currentTarget.getBoundingClientRect();
                        onCardContextMenu(
                          createTouchContextEvent(rect.left, Math.max(12, rect.top - 180)),
                          inst,
                        );
                      }}
                      className="lg:hidden absolute top-2 right-1 z-30 inline-flex items-center justify-center w-5 h-5 rounded-full border shadow-md cursor-pointer"
                      style={{
                        backgroundColor: 'rgba(13, 16, 23, 0.9)',
                        borderColor: isFullManual ? 'rgba(251, 191, 36, 0.55)' : 'rgba(255, 255, 255, 0.24)',
                        color: isFullManual ? 'var(--status-warning)' : 'var(--text-primary)',
                      }}
                      aria-label={`Card menu for ${inst.card.name}`}
                      title="Card actions (or long-press card)"
                    >
                      <MoreHorizontal className="w-3 h-3" />
                    </button>
                  )}

                  {/* Full Manual 1-click Hand Actions Bar (desktop lg+ hover; mobile uses long-press or ⋯) */}
                  {isFullManual && !isSpectator && (
                    <div
                      className="hidden lg:flex opacity-0 group-hover/hand:opacity-100 focus-within:opacity-100 transition-opacity absolute -top-7 left-1/2 -translate-x-1/2 z-40 items-center gap-0.5 rounded-full px-1.5 py-0.5 border shadow-xl whitespace-nowrap"
                      style={{
                        backgroundColor: 'rgba(13, 16, 23, 0.96)',
                        borderColor: 'rgba(251, 191, 36, 0.45)',
                      }}
                    >
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDispatchAction({
                            type: 'MANUAL_MOVE_CARD',
                            playerId: myPlayerId,
                            instanceId: inst.instanceId,
                            toZone: 'battlefield',
                            toOwnerId: myPlayerId,
                          });
                        }}
                        className="rounded px-1.5 py-0.5 text-[9px] font-bold cursor-pointer hover:bg-white/10"
                        style={{ color: 'var(--status-buff)' }}
                        title={`Play ${inst.card.name} to battlefield untapped`}
                      >
                        Field
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDispatchAction({
                            type: 'MANUAL_MOVE_CARD',
                            playerId: myPlayerId,
                            instanceId: inst.instanceId,
                            toZone: 'battlefield',
                            toOwnerId: myPlayerId,
                            tapped: true,
                          });
                        }}
                        className="rounded px-1 py-0.5 text-[9px] font-medium cursor-pointer hover:bg-white/10"
                        style={{ color: 'var(--text-secondary)' }}
                        title={`Play ${inst.card.name} tapped`}
                      >
                        Tap
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDispatchAction({
                            type: 'MANUAL_MOVE_CARD',
                            playerId: myPlayerId,
                            instanceId: inst.instanceId,
                            toZone: 'battlefield',
                            toOwnerId: myPlayerId,
                            faceDown: true,
                          });
                        }}
                        className="rounded px-1 py-0.5 text-[9px] font-medium cursor-pointer hover:bg-white/10"
                        style={{ color: '#c4b5fd' }}
                        title={`Play ${inst.card.name} face-down (2/2)`}
                      >
                        2/2
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDispatchAction({
                            type: 'MANUAL_MOVE_CARD',
                            playerId: myPlayerId,
                            instanceId: inst.instanceId,
                            toZone: 'stack',
                          });
                        }}
                        className="rounded px-1 py-0.5 text-[9px] font-bold cursor-pointer hover:bg-white/10"
                        style={{ color: 'var(--accent-hover)' }}
                        title={`Put ${inst.card.name} on stack`}
                      >
                        Stack
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpenHandMenuId((prev) => (prev === inst.instanceId ? null : inst.instanceId));
                        }}
                        className="rounded px-1 py-0.5 text-[9px] font-medium cursor-pointer hover:bg-white/10"
                        style={{ color: 'var(--status-warning)' }}
                        title="More destinations (GY, Exile, Library, Reveal)"
                      >
                        •••
                      </button>

                      {openHandMenuId === inst.instanceId && (
                        <div
                          className="absolute bottom-7 right-0 z-50 w-36 rounded border p-1.5 shadow-2xl grid grid-cols-2 gap-1 text-[9px]"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            borderColor: 'var(--border-strong)',
                          }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              onDispatchAction({ type: 'MANUAL_MOVE_CARD', playerId: myPlayerId, instanceId: inst.instanceId, toZone: 'graveyard' });
                              setOpenHandMenuId(null);
                            }}
                            className="rounded px-1 py-0.5 cursor-pointer"
                            style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                          >
                            Discard (GY)
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onDispatchAction({ type: 'MANUAL_MOVE_CARD', playerId: myPlayerId, instanceId: inst.instanceId, toZone: 'exile' });
                              setOpenHandMenuId(null);
                            }}
                            className="rounded px-1 py-0.5 cursor-pointer"
                            style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-warning)' }}
                          >
                            Exile
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onDispatchAction({ type: 'MANUAL_MOVE_CARD', playerId: myPlayerId, instanceId: inst.instanceId, toZone: 'exile', faceDown: true });
                              setOpenHandMenuId(null);
                            }}
                            className="rounded px-1 py-0.5 cursor-pointer"
                            style={{ backgroundColor: 'var(--bg-surface)', color: '#c4b5fd' }}
                          >
                            Exile FD
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onDispatchAction({ type: 'MANUAL_MOVE_CARD', playerId: myPlayerId, instanceId: inst.instanceId, toZone: 'library', position: 'top' });
                              setOpenHandMenuId(null);
                            }}
                            className="rounded px-1 py-0.5 cursor-pointer"
                            style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                          >
                            Lib Top
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onDispatchAction({ type: 'MANUAL_MOVE_CARD', playerId: myPlayerId, instanceId: inst.instanceId, toZone: 'library', position: 'bottom' });
                              setOpenHandMenuId(null);
                            }}
                            className="rounded px-1 py-0.5 cursor-pointer"
                            style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                          >
                            Lib Bottom
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onDispatchAction({
                                type: 'MANUAL_REVEAL_CARDS',
                                playerId: myPlayerId,
                                instanceIds: [inst.instanceId],
                                toPlayers: 'all',
                                hide: isPubliclyRevealed,
                              });
                              setOpenHandMenuId(null);
                            }}
                            className="rounded px-1 py-0.5 cursor-pointer"
                            style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--accent-hover)' }}
                          >
                            {isPubliclyRevealed ? 'Hide Card' : 'Reveal Card'}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
