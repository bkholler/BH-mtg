import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  ArrowUpRight,
  Ban,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Ghost,
  Link2,
  Palette,
  Plus,
  RefreshCw,
  RotateCw,
  Shield,
  Sliders,
  Snowflake,
  Sparkles,
  StickyNote,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import {
  canPlayerSeeFaceDownCard,
  getEffectiveColors,
  hasManualAbilitiesRemoved,
  isCardPermanentFace,
  isPhasedOut as isPermanentPhasedOut,
} from '@/engine';
import type { CardInstance, GameAction, GameState, ManaColor, ZoneType } from '@/types';
import { MANA_TEXT_COLOR, MANA_TOKEN_VAR } from './helpers';
import {
  getActiveCardFaceDisplay,
  QUICK_CARD_COUNTERS,
  QUICK_CARD_NOTES,
  QUICK_KEYWORDS,
} from './manualPresets';

export interface CardContextMenuState {
  instanceId: string;
  x: number;
  y: number;
}

export interface CardContextMenuProps {
  gameState: GameState;
  menu: CardContextMenuState;
  myPlayerId: string;
  onClose: () => void;
  onOpenCardMods: (instanceId: string) => void;
  onStartPointArrow?: (instance: CardInstance) => void;
  onDispatchAction: (action: GameAction) => void;
}

type SubPanel =
  | 'none'
  | 'counters'
  | 'pt'
  | 'keywords'
  | 'characteristics'
  | 'clone'
  | 'attach'
  | 'control'
  | 'note'
  | 'move';

/**
 * Cockatrice-style right-click context menu for ANY card in ANY zone
 * (Battlefield, Hand, Command Zone, Graveyard, Exile).
 */
export function CardContextMenu({
  gameState,
  menu,
  myPlayerId,
  onClose,
  onOpenCardMods,
  onStartPointArrow,
  onDispatchAction,
}: CardContextMenuProps): React.JSX.Element | null {
  const instance = gameState.cards[menu.instanceId];
  const [subPanel, setSubPanel] = useState<SubPanel>('none');
  const [customCounter, setCustomCounter] = useState('+1/+1');
  const [baseP, setBaseP] = useState(1);
  const [baseT, setBaseT] = useState(1);
  const [kwText, setKwText] = useState('Flying');
  const [noteText, setNoteText] = useState(instance?.note ?? '');
  const [typeInput, setTypeInput] = useState('');
  const [charEot, setCharEot] = useState(false);
  const [libDepth, setLibDepth] = useState(1);
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1280,
    h: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));

  useEffect(() => {
    const onResize = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const canSeeInstance =
    !instance || canPlayerSeeFaceDownCard(gameState, instance, myPlayerId);

  useEffect(() => {
    setNoteText(canSeeInstance ? (instance?.note ?? '') : '');
    setSubPanel('none');
    setTypeInput('');
    setCharEot(false);
  }, [menu.instanceId, instance?.note, canSeeInstance]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const battlefieldTargets = useMemo<CardInstance[]>(
    () =>
      gameState.zones.battlefield
        .map((id) => gameState.cards[id])
        .filter((c): c is CardInstance => Boolean(c && c.instanceId !== menu.instanceId)),
    [gameState.zones.battlefield, gameState.cards, menu.instanceId],
  );

  if (!instance) return null;

  const isHidden =
    instance.card.name === 'Hidden Card' ||
    (Boolean(instance.faceDown) && !canPlayerSeeFaceDownCard(gameState, instance, myPlayerId));
  const face = getActiveCardFaceDisplay(instance);
  const displayName = instance.faceDown
    ? isHidden
      ? 'Face-Down Card (2/2)'
      : `Face-Down (${face.name})`
    : face.name;
  const isPhasedOut = isPermanentPhasedOut(instance);
  const isBattlefield = instance.zone === 'battlefield';
  const canPlayBackFace =
    instance.card.layout === 'modal_dfc' &&
    (instance.card.cardFaces?.length ?? 0) >= 2 &&
    isCardPermanentFace(instance.card, 1);
  const backFaceName = canPlayBackFace
    ? instance.card.cardFaces?.[1]?.name ?? 'Back Face'
    : null;
  const activeColors = getEffectiveColors(instance, gameState.turnNumber);
  const abilitiesRemoved = hasManualAbilitiesRemoved(instance, gameState.turnNumber);
  const isStolen = instance.ownerId !== instance.controllerId;
  const ownerName = gameState.players.find((p) => p.id === instance.ownerId)?.name ?? instance.ownerId;

  // Clamp coordinates cleanly inside viewport (safe even on narrow windows)
  const vw = viewport.w || 1280;
  const vh = viewport.h || 800;
  const menuW = Math.min(264, Math.max(200, vw - 16));
  const menuMaxH = Math.min(520, Math.max(160, Math.floor(vh * 0.82)));
  const left = Math.max(8, Math.min(menu.x, Math.max(8, vw - menuW - 8)));
  const top = Math.max(8, Math.min(menu.y, Math.max(8, vh - menuMaxH - 8)));

  const rowBtnClass =
    'w-full flex items-center gap-2 rounded px-3 md:px-2 py-2 md:py-1 min-h-[40px] md:min-h-0 text-left hover:bg-white/10 cursor-pointer';
  const subToggleBtnClass =
    'w-full flex items-center justify-between rounded px-3 md:px-2 py-2 md:py-1 min-h-[40px] md:min-h-0 text-left hover:bg-white/10 cursor-pointer';

  const dispatchAndClose = (action: GameAction) => {
    onDispatchAction(action);
    onClose();
  };

  const moveTo = (
    toZone: ZoneType,
    opts?: {
      toOwnerId?: string;
      position?: 'top' | 'bottom' | number;
      tapped?: boolean;
      faceDown?: boolean;
      activeFaceIndex?: number;
    },
  ) => {
    dispatchAndClose({
      type: 'MANUAL_MOVE_CARD',
      playerId: myPlayerId,
      instanceId: instance.instanceId,
      toZone,
      toOwnerId: opts?.toOwnerId,
      position: opts?.position,
      tapped: opts?.tapped,
      faceDown: opts?.faceDown,
      activeFaceIndex: opts?.activeFaceIndex,
    });
  };

  const toggleSub = (panel: SubPanel) => {
    setSubPanel((prev) => (prev === panel ? 'none' : panel));
  };

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/55 backdrop-blur-[2px] md:bg-transparent md:backdrop-blur-none"
      onClick={onClose}
      onContextMenu={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div
        role="menu"
        aria-label={`Card actions for ${displayName}`}
        data-testid="card-context-menu"
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        className="fixed left-0 right-0 bottom-0 md:right-auto md:bottom-auto md:left-[var(--ctx-left)] md:top-[var(--ctx-top)] w-full md:w-[264px] md:max-w-[calc(100vw-16px)] max-h-[82dvh] overflow-y-auto rounded-t-2xl md:rounded-[var(--radius-md)] border-t md:border shadow-2xl text-sm md:text-xs pt-2 md:py-1.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:pb-1.5"
        style={
          {
            '--ctx-left': `${left}px`,
            '--ctx-top': `${top}px`,
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-strong)',
            color: 'var(--text-primary)',
          } as React.CSSProperties
        }
      >
        {/* Mobile bottom-sheet drag pill */}
        <div className="md:hidden flex justify-center pb-2" aria-hidden="true">
          <span
            className="w-10 h-1 rounded-full"
            style={{ backgroundColor: 'var(--border-strong)' }}
          />
        </div>

        {/* Header */}
        <div
          className="flex items-center justify-between gap-2 px-3.5 md:px-3 py-2 md:py-1.5 border-b mb-1"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="min-w-0">
            <div className="text-xs md:text-[11px] font-semibold truncate">{displayName}</div>
            <div className="text-[11px] md:text-[10px] font-mono uppercase" style={{ color: 'var(--text-muted)' }}>
              Zone: {instance.zone}
              {instance.tapped ? ' · Tapped' : ''}
              {isPhasedOut ? ' · Phased Out' : ''}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close card menu"
            className="p-1.5 md:p-0.5 min-h-[36px] min-w-[36px] md:min-h-0 md:min-w-0 flex items-center justify-center rounded hover:bg-white/10 cursor-pointer shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4 md:w-3.5 md:h-3.5" />
          </button>
        </div>

        {/* Point Arrow (Cockatrice politics arrow — works in any zone, desktop & mobile!) */}
        {onStartPointArrow && (
          <div className="px-2 md:px-1.5 pb-1.5 mb-1 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onStartPointArrow(instance);
                onClose();
              }}
              className={`${rowBtnClass} font-semibold`}
              style={{ color: 'var(--accent-hover)' }}
            >
              <ArrowUpRight className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" />
              Point Arrow...
            </button>
          </div>
        )}

        {/* Section 1: Play / Move Quick Actions (Top of menu when NOT on battlefield!) */}
        {!isBattlefield && (
          <div className="px-2 md:px-1.5 pb-1.5 mb-1 border-b space-y-0.5" style={{ borderColor: 'var(--border-subtle)' }}>
            <button
              type="button"
              role="menuitem"
              onClick={() => moveTo('battlefield', { toOwnerId: myPlayerId })}
              className={`${rowBtnClass} font-semibold`}
              style={{ color: 'var(--status-buff)' }}
            >
              <Sparkles className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" />
              Play to Battlefield (Untapped)
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => moveTo('battlefield', { toOwnerId: myPlayerId, tapped: true })}
              className={rowBtnClass}
            >
              <RotateCw className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" style={{ color: 'var(--text-secondary)' }} />
              Play to Battlefield (Tapped)
            </button>
            {backFaceName && (
              <>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() =>
                    moveTo('battlefield', { toOwnerId: myPlayerId, activeFaceIndex: 1 })
                  }
                  className={rowBtnClass}
                  style={{ color: 'var(--status-warning)' }}
                >
                  <RefreshCw className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" />
                  <span className="truncate">Play Back Face ({backFaceName})</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() =>
                    moveTo('battlefield', { toOwnerId: myPlayerId, activeFaceIndex: 1, tapped: true })
                  }
                  className={rowBtnClass}
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <RefreshCw className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" />
                  <span className="truncate">Play Back Face Tapped ({backFaceName})</span>
                </button>
              </>
            )}
            <button
              type="button"
              role="menuitem"
              onClick={() => moveTo('battlefield', { toOwnerId: myPlayerId, faceDown: true })}
              className={rowBtnClass}
              style={{ color: '#c4b5fd' }}
            >
              <EyeOff className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" />
              Play Face-Down (2/2)
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => moveTo('stack')}
              className={`${rowBtnClass} font-medium`}
              style={{ color: 'var(--accent-hover)' }}
            >
              <ArrowRightLeft className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" />
              Put on Stack
            </button>
            {instance.zone === 'hand' && (() => {
              const isPubliclyRevealed = Boolean(
                instance.revealedToAll || instance.revealedTo?.includes('all')
              );
              return (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() =>
                    dispatchAndClose({
                      type: 'MANUAL_REVEAL_CARDS',
                      playerId: myPlayerId,
                      instanceIds: [instance.instanceId],
                      toPlayers: 'all',
                      hide: isPubliclyRevealed,
                    })
                  }
                  className={rowBtnClass}
                  style={{ color: 'var(--status-warning)' }}
                >
                  <Eye className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" />
                  {isPubliclyRevealed ? 'Hide Revealed Card' : 'Reveal Card to Table'}
                </button>
              );
            })()}
          </div>
        )}

        {/* Section 2: Battlefield Permanent State Toggles */}
        {isBattlefield && (
          <div className="px-2 md:px-1.5 pb-1.5 mb-1 border-b space-y-0.5" style={{ borderColor: 'var(--border-subtle)' }}>
            <button
              type="button"
              role="menuitem"
              onClick={() =>
                dispatchAndClose({
                  type: 'MANUAL_TOGGLE_TAP',
                  playerId: myPlayerId,
                  instanceId: instance.instanceId,
                })
              }
              className={rowBtnClass}
            >
              <RotateCw className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" style={{ color: 'var(--text-secondary)' }} />
              {instance.tapped ? 'Untap' : 'Tap'}
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() =>
                dispatchAndClose({
                  type: 'MANUAL_TOGGLE_CANT_UNTAP',
                  playerId: myPlayerId,
                  instanceId: instance.instanceId,
                })
              }
              className={rowBtnClass}
            >
              <Snowflake className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" style={{ color: '#7dd3fc' }} />
              {instance.cantUntapNextUntap ? 'Allow Normal Untap' : "Toggle Doesn't Untap"}
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() =>
                dispatchAndClose({
                  type: 'MANUAL_TOGGLE_DFC_FACE',
                  playerId: myPlayerId,
                  instanceId: instance.instanceId,
                })
              }
              className={rowBtnClass}
            >
              <RefreshCw className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" style={{ color: 'var(--status-warning)' }} />
              Flip / Transform DFC
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() =>
                dispatchAndClose({
                  type: 'MANUAL_TOGGLE_FACE_DOWN',
                  playerId: myPlayerId,
                  instanceId: instance.instanceId,
                })
              }
              className={rowBtnClass}
            >
              <EyeOff className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" style={{ color: '#c4b5fd' }} />
              {instance.faceDown ? 'Turn Face-Up' : 'Turn Face-Down (2/2)'}
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() =>
                dispatchAndClose({
                  type: 'MANUAL_TOGGLE_PHASE_OUT',
                  playerId: myPlayerId,
                  instanceId: instance.instanceId,
                })
              }
              className={rowBtnClass}
            >
              <Ghost className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" style={{ color: '#7dd3fc' }} />
              {isPhasedOut ? 'Phase In' : 'Phase Out'}
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() =>
                dispatchAndClose({
                  type: 'MANUAL_CLONE_PERMANENT',
                  playerId: myPlayerId,
                  instanceId: instance.instanceId,
                  controllerId: myPlayerId,
                  count: 1,
                })
              }
              className={rowBtnClass}
              style={{ color: 'var(--status-buff)' }}
            >
              <Copy className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" />
              Clone (Token Copy)
            </button>
            <button
              type="button"
              onClick={() => toggleSub('clone')}
              className={subToggleBtnClass}
            >
              <span className="inline-flex items-center gap-2">
                <Copy className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" style={{ color: 'var(--accent-hover)' }} />
                Clone Variants (1/1, Non-Leg)...
              </span>
              <ChevronRight className={`w-4 h-4 md:w-3.5 md:h-3.5 shrink-0 transition-transform ${subPanel === 'clone' ? 'rotate-90' : ''}`} />
            </button>
            {subPanel === 'clone' && (
              <div className="mx-1 my-1 rounded p-2 md:p-1.5 space-y-1 border text-xs md:text-[10px]" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                <button
                  type="button"
                  onClick={() =>
                    dispatchAndClose({
                      type: 'MANUAL_CLONE_PERMANENT',
                      playerId: myPlayerId,
                      instanceId: instance.instanceId,
                      controllerId: myPlayerId,
                      count: 1,
                      basePowerOverride: 1,
                      baseToughnessOverride: 1,
                    })
                  }
                  className="w-full rounded px-2 py-1.5 md:py-1 text-left hover:bg-white/10 cursor-pointer"
                >
                  1/1 Token Copy (Offspring / Zinnia)
                </button>
                <button
                  type="button"
                  onClick={() =>
                    dispatchAndClose({
                      type: 'MANUAL_CLONE_PERMANENT',
                      playerId: myPlayerId,
                      instanceId: instance.instanceId,
                      controllerId: myPlayerId,
                      count: 1,
                      makeNonLegendary: true,
                    })
                  }
                  className="w-full rounded px-2 py-1.5 md:py-1 text-left hover:bg-white/10 cursor-pointer"
                >
                  Non-Legendary Copy (Sakashima / Spark Double)
                </button>
                <button
                  type="button"
                  onClick={() =>
                    dispatchAndClose({
                      type: 'MANUAL_CLONE_PERMANENT',
                      playerId: myPlayerId,
                      instanceId: instance.instanceId,
                      controllerId: myPlayerId,
                      count: 1,
                      basePowerOverride: 1,
                      baseToughnessOverride: 1,
                      makeNonLegendary: true,
                    })
                  }
                  className="w-full rounded px-2 py-1.5 md:py-1 text-left hover:bg-white/10 cursor-pointer"
                >
                  1/1 Non-Legendary Copy (Delina)
                </button>
                <button
                  type="button"
                  onClick={() =>
                    dispatchAndClose({
                      type: 'MANUAL_CLONE_PERMANENT',
                      playerId: myPlayerId,
                      instanceId: instance.instanceId,
                      controllerId: myPlayerId,
                      count: 3,
                      tapped: true,
                    })
                  }
                  className="w-full rounded px-2 py-1.5 md:py-1 text-left hover:bg-white/10 cursor-pointer"
                >
                  3x Tapped Copies (Myriad / Blade of Selves)
                </button>
              </div>
            )}
          </div>
        )}

        {/* Section 3: Expandable Inline Submenus (Counters, P/T & Damage, Keywords, Attach, Give Control, Note, Move Zone) */}
        <div className="px-2 md:px-1.5 space-y-0.5">
          {/* Counters */}
          <button
            type="button"
            onClick={() => toggleSub('counters')}
            className={subToggleBtnClass}
          >
            <span className="inline-flex items-center gap-2">
              <Plus className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" style={{ color: 'var(--status-buff)' }} />
              Counters (+1/+1, -1/-1, Custom)
            </span>
            <ChevronRight className={`w-4 h-4 md:w-3.5 md:h-3.5 shrink-0 transition-transform ${subPanel === 'counters' ? 'rotate-90' : ''}`} />
          </button>
          {subPanel === 'counters' && (
            <div className="mx-1 my-1 rounded p-2.5 md:p-2 space-y-2 md:space-y-1.5 border" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
              <div className="grid grid-cols-2 gap-1.5 md:gap-1">
                {(['+1/+1', '-1/-1', 'loyalty', 'lore', 'stun', 'shield'] as const).map((ctr) => (
                  <div key={ctr} className="flex items-center justify-between rounded px-2 md:px-1.5 py-1 md:py-0.5 text-xs md:text-[10px]" style={{ backgroundColor: 'var(--bg-surface)' }}>
                    <span className="font-mono">{ctr}</span>
                    <div className="flex gap-1 md:gap-0.5">
                      <button
                        type="button"
                        onClick={() =>
                          onDispatchAction({
                            type: 'MANUAL_ADD_COUNTER',
                            playerId: myPlayerId,
                            instanceId: instance.instanceId,
                            counterType: ctr,
                            delta: -1,
                          })
                        }
                        className="px-2 md:px-1 py-0.5 font-mono cursor-pointer min-h-[28px] md:min-h-0"
                        style={{ color: 'var(--status-damage)' }}
                      >
                        -
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onDispatchAction({
                            type: 'MANUAL_ADD_COUNTER',
                            playerId: myPlayerId,
                            instanceId: instance.instanceId,
                            counterType: ctr,
                            delta: 1,
                          })
                        }
                        className="px-2 md:px-1 py-0.5 font-mono cursor-pointer min-h-[28px] md:min-h-0"
                        style={{ color: 'var(--status-buff)' }}
                      >
                        +
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <div className="flex gap-1.5 md:gap-1">
                <input
                  type="text"
                  list="ctx-counter-presets"
                  value={customCounter}
                  onChange={(e) => setCustomCounter(e.target.value)}
                  placeholder="Custom counter..."
                  className="flex-1 min-w-0 rounded px-2 md:px-1.5 py-1.5 md:py-0.5 text-xs md:text-[10px] outline-none"
                  style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
                />
                <datalist id="ctx-counter-presets">
                  {QUICK_CARD_COUNTERS.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
                <button
                  type="button"
                  onClick={() =>
                    onDispatchAction({
                      type: 'MANUAL_ADD_COUNTER',
                      playerId: myPlayerId,
                      instanceId: instance.instanceId,
                      counterType: customCounter.trim() || '+1/+1',
                      delta: 1,
                    })
                  }
                  className="rounded px-2.5 md:px-1.5 py-1.5 md:py-0.5 text-xs md:text-[10px] font-semibold cursor-pointer"
                  style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
                >
                  +1
                </button>
              </div>
            </div>
          )}

          {/* P/T & Damage */}
          {isBattlefield && (
            <>
              <button
                type="button"
                onClick={() => toggleSub('pt')}
                className={subToggleBtnClass}
              >
                <span className="inline-flex items-center gap-2">
                  <Sliders className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" style={{ color: 'var(--accent-hover)' }} />
                  Modify P/T, Base P/T &amp; Damage
                </span>
                <ChevronRight className={`w-4 h-4 md:w-3.5 md:h-3.5 shrink-0 transition-transform ${subPanel === 'pt' ? 'rotate-90' : ''}`} />
              </button>
              {subPanel === 'pt' && (
                <div className="mx-1 my-1 rounded p-2.5 md:p-2 space-y-2 md:space-y-1.5 border text-xs md:text-[10px]" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                  <div className="grid grid-cols-3 gap-1.5 md:gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        onDispatchAction({
                          type: 'MANUAL_MODIFY_PT',
                          playerId: myPlayerId,
                          instanceId: instance.instanceId,
                          powerDelta: 1,
                          toughnessDelta: 1,
                          untilEndOfTurn: true,
                        })
                      }
                      className="rounded py-1.5 md:py-0.5 font-mono cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-buff)' }}
                    >
                      +1/+1 EOT
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onDispatchAction({
                          type: 'MANUAL_MODIFY_PT',
                          playerId: myPlayerId,
                          instanceId: instance.instanceId,
                          powerDelta: -1,
                          toughnessDelta: -1,
                          untilEndOfTurn: true,
                        })
                      }
                      className="rounded py-1.5 md:py-0.5 font-mono cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-damage)' }}
                    >
                      -1/-1 EOT
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onDispatchAction({
                          type: 'MANUAL_MODIFY_PT',
                          playerId: myPlayerId,
                          instanceId: instance.instanceId,
                          powerDelta: 0,
                          toughnessDelta: 0,
                          switchPT: true,
                        })
                      }
                      className="rounded py-1.5 md:py-0.5 cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                    >
                      Switch P/T
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 md:gap-1">
                    <span style={{ color: 'var(--text-muted)' }}>Dmg ({instance.damageMarked}):</span>
                    <button
                      type="button"
                      onClick={() =>
                        onDispatchAction({ type: 'MANUAL_SET_DAMAGE', playerId: myPlayerId, instanceId: instance.instanceId, delta: 1 })
                      }
                      className="rounded px-2.5 md:px-1.5 py-1 md:py-0.5 font-mono cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-damage)' }}
                    >
                      +1
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onDispatchAction({ type: 'MANUAL_SET_DAMAGE', playerId: myPlayerId, instanceId: instance.instanceId, delta: 3 })
                      }
                      className="rounded px-2.5 md:px-1.5 py-1 md:py-0.5 font-mono cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-damage)' }}
                    >
                      +3
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onDispatchAction({ type: 'MANUAL_SET_DAMAGE', playerId: myPlayerId, instanceId: instance.instanceId, amount: 0 })
                      }
                      className="rounded px-2.5 md:px-1.5 py-1 md:py-0.5 cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-buff)' }}
                    >
                      Clear
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 md:gap-1">
                    <span style={{ color: 'var(--text-muted)' }}>Base:</span>
                    <input
                      type="number"
                      aria-label="Context base power"
                      value={baseP}
                      onChange={(e) => setBaseP(Number(e.target.value) || 0)}
                      className="w-12 md:w-10 rounded px-1.5 md:px-1 py-1 md:py-0.5 font-mono"
                      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
                    />
                    <span>/</span>
                    <input
                      type="number"
                      aria-label="Context base toughness"
                      value={baseT}
                      onChange={(e) => setBaseT(Number(e.target.value) || 0)}
                      className="w-12 md:w-10 rounded px-1.5 md:px-1 py-1 md:py-0.5 font-mono"
                      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
                    />
                    <button
                      type="button"
                      onClick={() =>
                        dispatchAndClose({
                          type: 'MANUAL_SET_BASE_PT',
                          playerId: myPlayerId,
                          instanceId: instance.instanceId,
                          power: baseP,
                          toughness: baseT,
                        })
                      }
                      className="rounded px-2.5 md:px-1.5 py-1 md:py-0.5 font-semibold cursor-pointer"
                      style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
                    >
                      Set
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        dispatchAndClose({
                          type: 'MANUAL_SET_BASE_PT',
                          playerId: myPlayerId,
                          instanceId: instance.instanceId,
                          power: null,
                          toughness: null,
                        })
                      }
                      className="rounded px-2 md:px-1 py-1 md:py-0.5 cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-muted)' }}
                    >
                      Clr
                    </button>
                  </div>
                </div>
              )}

              {/* Grant / Remove Keywords */}
              <button
                type="button"
                onClick={() => toggleSub('keywords')}
                className={subToggleBtnClass}
              >
                <span className="inline-flex items-center gap-2">
                  <Shield className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" style={{ color: 'var(--status-buff)' }} />
                  Grant / Remove Keywords
                </span>
                <ChevronRight className={`w-4 h-4 md:w-3.5 md:h-3.5 shrink-0 transition-transform ${subPanel === 'keywords' ? 'rotate-90' : ''}`} />
              </button>
              {subPanel === 'keywords' && (
                <div className="mx-1 my-1 rounded p-2.5 md:p-2 space-y-2 md:space-y-1.5 border text-xs md:text-[10px]" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                  <div className="flex flex-wrap gap-1.5 md:gap-1">
                    {QUICK_KEYWORDS.slice(0, 10).map((kw) => (
                      <button
                        key={kw}
                        type="button"
                        onClick={() => setKwText(kw)}
                        className="rounded px-2 md:px-1 py-1 md:py-0.5 cursor-pointer"
                        style={
                          kwText === kw
                            ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                            : { backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }
                        }
                      >
                        {kw}
                      </button>
                    ))}
                  </div>
                  <div className="flex gap-1.5 md:gap-1">
                    <input
                      type="text"
                      value={kwText}
                      onChange={(e) => setKwText(e.target.value)}
                      className="flex-1 min-w-0 rounded px-2 md:px-1.5 py-1.5 md:py-0.5 outline-none"
                      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
                    />
                    <button
                      type="button"
                      disabled={!kwText.trim()}
                      onClick={() => {
                        if (!kwText.trim()) return;
                        dispatchAndClose({
                          type: 'MANUAL_MODIFY_KEYWORDS',
                          playerId: myPlayerId,
                          instanceId: instance.instanceId,
                          mode: 'add',
                          keyword: kwText.trim(),
                        });
                      }}
                      className="rounded px-2.5 md:px-1.5 py-1.5 md:py-0.5 font-semibold cursor-pointer disabled:opacity-40"
                      style={{ backgroundColor: 'rgba(52, 211, 153, 0.2)', color: 'var(--status-buff)' }}
                    >
                      +Add
                    </button>
                    <button
                      type="button"
                      disabled={!kwText.trim()}
                      onClick={() => {
                        if (!kwText.trim()) return;
                        dispatchAndClose({
                          type: 'MANUAL_MODIFY_KEYWORDS',
                          playerId: myPlayerId,
                          instanceId: instance.instanceId,
                          mode: 'remove',
                          keyword: kwText.trim(),
                        });
                      }}
                      className="rounded px-2.5 md:px-1.5 py-1.5 md:py-0.5 font-semibold cursor-pointer disabled:opacity-40"
                      style={{ backgroundColor: 'rgba(248, 113, 113, 0.2)', color: 'var(--status-damage)' }}
                    >
                      -Rem
                    </button>
                  </div>
                </div>
              )}

              {/* Color, Type & Abilities Overrides */}
              <button
                type="button"
                onClick={() => toggleSub('characteristics')}
                className={subToggleBtnClass}
              >
                <span className="inline-flex items-center gap-2">
                  <Palette className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" style={{ color: '#f472b6' }} />
                  Color, Type &amp; Abilities
                </span>
                <ChevronRight className={`w-4 h-4 md:w-3.5 md:h-3.5 shrink-0 transition-transform ${subPanel === 'characteristics' ? 'rotate-90' : ''}`} />
              </button>
              {subPanel === 'characteristics' && (
                <div className="mx-1 my-1 rounded p-2.5 md:p-2 space-y-2 md:space-y-1.5 border text-xs md:text-[10px]" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                  <div className="flex items-center justify-between gap-1">
                    <span style={{ color: 'var(--text-muted)' }}>Set Color:</span>
                    <label className="inline-flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={charEot}
                        onChange={(e) => setCharEot(e.target.checked)}
                      />
                      Until EOT
                    </label>
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    {(['W', 'U', 'B', 'R', 'G'] as ManaColor[]).map((c) => {
                      const active = activeColors.includes(c);
                      return (
                        <button
                          key={c}
                          type="button"
                          onClick={() =>
                            onDispatchAction({
                              type: 'MANUAL_MODIFY_CHARACTERISTICS',
                              playerId: myPlayerId,
                              instanceId: instance.instanceId,
                              colors: [c],
                              untilEndOfTurn: charEot,
                            })
                          }
                          className="w-6 h-6 md:w-5 md:h-5 rounded-full font-mono text-[10px] font-bold cursor-pointer"
                          style={{
                            backgroundColor: active ? MANA_TOKEN_VAR[c] : 'var(--bg-surface)',
                            color: active ? MANA_TEXT_COLOR[c] : 'var(--text-secondary)',
                            border: `1px solid ${active ? 'var(--text-primary)' : 'var(--border-subtle)'}`,
                          }}
                          title={`Set color to ${c}`}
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
                          instanceId: instance.instanceId,
                          colors: [],
                          untilEndOfTurn: charEot,
                        })
                      }
                      className="rounded px-1.5 py-0.5 cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                    >
                      Colorless
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {(['Artifact', 'Enchantment', 'Creature', 'Pirate', 'Food'] as const).map((tp) => (
                      <button
                        key={tp}
                        type="button"
                        onClick={() =>
                          onDispatchAction({
                            type: 'MANUAL_MODIFY_CHARACTERISTICS',
                            playerId: myPlayerId,
                            instanceId: instance.instanceId,
                            addTypes: [tp],
                            untilEndOfTurn: charEot,
                          })
                        }
                        className="rounded px-1.5 py-0.5 cursor-pointer"
                        style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-buff)' }}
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
                          instanceId: instance.instanceId,
                          removeTypes: ['Creature'],
                          untilEndOfTurn: charEot,
                        })
                      }
                      className="rounded px-1.5 py-0.5 cursor-pointer"
                      style={{ backgroundColor: 'rgba(248, 113, 113, 0.16)', color: 'var(--status-damage)' }}
                    >
                      -Creature
                    </button>
                  </div>
                  <div className="flex gap-1">
                    <input
                      type="text"
                      aria-label="Context type or subtype override"
                      value={typeInput}
                      onChange={(e) => setTypeInput(e.target.value)}
                      placeholder="Replace type line..."
                      className="flex-1 min-w-0 rounded px-2 md:px-1.5 py-1 md:py-0.5 outline-none"
                      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
                    />
                    <button
                      type="button"
                      disabled={!typeInput.trim()}
                      onClick={() => {
                        if (!typeInput.trim()) return;
                        dispatchAndClose({
                          type: 'MANUAL_MODIFY_CHARACTERISTICS',
                          playerId: myPlayerId,
                          instanceId: instance.instanceId,
                          addTypes: [typeInput.trim()],
                          untilEndOfTurn: charEot,
                        });
                      }}
                      className="rounded px-1.5 py-1 md:py-0.5 font-semibold cursor-pointer disabled:opacity-40"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-buff)' }}
                      title="Add this type or subtype in addition to existing types"
                    >
                      +Add
                    </button>
                    <button
                      type="button"
                      disabled={!typeInput.trim()}
                      onClick={() => {
                        if (!typeInput.trim()) return;
                        dispatchAndClose({
                          type: 'MANUAL_MODIFY_CHARACTERISTICS',
                          playerId: myPlayerId,
                          instanceId: instance.instanceId,
                          typeLineOverride: typeInput.trim(),
                          untilEndOfTurn: charEot,
                        });
                      }}
                      className="rounded px-2 py-1 md:py-0.5 font-semibold cursor-pointer disabled:opacity-40"
                      style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
                      title="Replace the entire type line"
                    >
                      Set
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        dispatchAndClose({
                          type: 'MANUAL_MODIFY_CHARACTERISTICS',
                          playerId: myPlayerId,
                          instanceId: instance.instanceId,
                          abilitiesRemoved: !abilitiesRemoved,
                          untilEndOfTurn: charEot,
                        })
                      }
                      className="inline-flex items-center justify-center gap-1 rounded py-1 font-semibold cursor-pointer"
                      style={{
                        backgroundColor: abilitiesRemoved
                          ? 'rgba(52, 211, 153, 0.16)'
                          : 'rgba(248, 113, 113, 0.18)',
                        color: abilitiesRemoved ? 'var(--status-buff)' : 'var(--status-damage)',
                      }}
                    >
                      <Ban className="w-3 h-3 shrink-0" />
                      {abilitiesRemoved ? 'Restore Abilities' : 'Lose Abilities'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        dispatchAndClose({
                          type: 'MANUAL_MODIFY_CHARACTERISTICS',
                          playerId: myPlayerId,
                          instanceId: instance.instanceId,
                          reset: true,
                        })
                      }
                      className="rounded py-1 cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-muted)' }}
                    >
                      Reset All
                    </button>
                  </div>
                </div>
              )}

              {/* Attach / Detach */}
              <button
                type="button"
                onClick={() => toggleSub('attach')}
                className={subToggleBtnClass}
              >
                <span className="inline-flex items-center gap-2">
                  <Link2 className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" style={{ color: '#93c5fd' }} />
                  Attach / Detach
                </span>
                <ChevronRight className={`w-4 h-4 md:w-3.5 md:h-3.5 shrink-0 transition-transform ${subPanel === 'attach' ? 'rotate-90' : ''}`} />
              </button>
              {subPanel === 'attach' && (
                <div className="mx-1 my-1 rounded p-2 md:p-1.5 space-y-1 max-h-44 md:max-h-36 overflow-y-auto border text-xs md:text-[10px]" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                  {instance.attachedTo && (
                    <button
                      type="button"
                      onClick={() =>
                        dispatchAndClose({
                          type: 'MANUAL_ATTACH_CARD',
                          playerId: myPlayerId,
                          instanceId: instance.instanceId,
                          targetId: null,
                        })
                      }
                      className="w-full rounded px-2.5 md:px-2 py-2 md:py-1 text-left font-semibold cursor-pointer"
                      style={{ backgroundColor: 'rgba(248, 113, 113, 0.16)', color: 'var(--status-damage)' }}
                    >
                      Detach
                    </button>
                  )}
                  {gameState.players.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() =>
                        dispatchAndClose({
                          type: 'MANUAL_ATTACH_CARD',
                          playerId: myPlayerId,
                          instanceId: instance.instanceId,
                          targetId: p.id,
                        })
                      }
                      className="w-full rounded px-2.5 md:px-2 py-1.5 md:py-0.5 text-left hover:bg-white/10 cursor-pointer truncate"
                      style={
                        instance.attachedTo === p.id
                          ? { color: '#e9d5ff', fontWeight: 600 }
                          : undefined
                      }
                    >
                      {instance.attachedTo === p.id ? '✓ ' : ''}Player (Curse): {p.name}
                    </button>
                  ))}
                  {battlefieldTargets.map((perm) => {
                    const permLabel = perm.faceDown
                      ? !canPlayerSeeFaceDownCard(gameState, perm, myPlayerId)
                        ? 'Face-Down Card (2/2)'
                        : `Face-Down (${getActiveCardFaceDisplay(perm).name})`
                      : getActiveCardFaceDisplay(perm).name;
                    return (
                      <button
                        key={perm.instanceId}
                        type="button"
                        onClick={() =>
                          dispatchAndClose({
                            type: 'MANUAL_ATTACH_CARD',
                            playerId: myPlayerId,
                            instanceId: instance.instanceId,
                            targetId: perm.instanceId,
                          })
                        }
                        className="w-full rounded px-2.5 md:px-2 py-1.5 md:py-0.5 text-left hover:bg-white/10 cursor-pointer truncate"
                        style={
                          instance.attachedTo === perm.instanceId
                            ? { color: '#93c5fd', fontWeight: 600 }
                            : undefined
                        }
                      >
                        {instance.attachedTo === perm.instanceId ? '✓ ' : ''}
                        {permLabel}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Give Control To Player */}
              <button
                type="button"
                onClick={() => toggleSub('control')}
                className={subToggleBtnClass}
              >
                <span className="inline-flex items-center gap-2">
                  <Users className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" style={{ color: '#c4b5fd' }} />
                  Give Control To...
                </span>
                <ChevronRight className={`w-4 h-4 md:w-3.5 md:h-3.5 shrink-0 transition-transform ${subPanel === 'control' ? 'rotate-90' : ''}`} />
              </button>
              {subPanel === 'control' && (
                <div className="mx-1 my-1 rounded p-2 md:p-1.5 space-y-1 md:space-y-0.5 border text-xs md:text-[10px]" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                  {gameState.players.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => moveTo('battlefield', { toOwnerId: p.id })}
                      className="w-full rounded px-2.5 md:px-2 py-2 md:py-1 text-left hover:bg-white/10 cursor-pointer"
                    >
                      {p.name}
                      {p.id === instance.controllerId ? ' (Current)' : ''}
                      {isStolen && p.id === instance.ownerId ? ' (Owner)' : ''}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}

          {/* Set Card Note / Label */}
          <button
            type="button"
            onClick={() => toggleSub('note')}
            className={subToggleBtnClass}
          >
            <span className="inline-flex items-center gap-2">
              <StickyNote className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" style={{ color: 'var(--status-warning)' }} />
              Set Card Note / Label
            </span>
            <ChevronRight className={`w-4 h-4 md:w-3.5 md:h-3.5 shrink-0 transition-transform ${subPanel === 'note' ? 'rotate-90' : ''}`} />
          </button>
          {subPanel === 'note' && (
            <div className="mx-1 my-1 rounded p-2.5 md:p-2 space-y-2 md:space-y-1.5 border text-xs md:text-[10px]" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
              <div className="flex flex-wrap gap-1.5 md:gap-1">
                {QUICK_CARD_NOTES.slice(0, 5).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() =>
                      dispatchAndClose({
                        type: 'MANUAL_SET_NOTE',
                        playerId: myPlayerId,
                        instanceId: instance.instanceId,
                        note: preset,
                      })
                    }
                    className="rounded px-2 md:px-1.5 py-1 md:py-0.5 cursor-pointer"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <div className="flex gap-1.5 md:gap-1">
                <input
                  type="text"
                  aria-label="Context card note"
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                  placeholder="Note / Label..."
                  className="flex-1 min-w-0 rounded px-2 md:px-1.5 py-1.5 md:py-0.5 outline-none"
                  style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
                />
                <button
                  type="button"
                  onClick={() =>
                    dispatchAndClose({
                      type: 'MANUAL_SET_NOTE',
                      playerId: myPlayerId,
                      instanceId: instance.instanceId,
                      note: noteText.trim() || null,
                    })
                  }
                  className="rounded px-3 md:px-2 py-1.5 md:py-0.5 font-semibold cursor-pointer"
                  style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
                >
                  Set
                </button>
              </div>
            </div>
          )}

          {/* Move To Any Zone */}
          <button
            type="button"
            onClick={() => toggleSub('move')}
            className={subToggleBtnClass}
          >
            <span className="inline-flex items-center gap-2">
              <ArrowRightLeft className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" style={{ color: 'var(--text-secondary)' }} />
              Move To Zone...
            </span>
            <ChevronRight className={`w-4 h-4 md:w-3.5 md:h-3.5 shrink-0 transition-transform ${subPanel === 'move' ? 'rotate-90' : ''}`} />
          </button>
          {subPanel === 'move' && (
            <div className="mx-1 my-1 rounded p-2.5 md:p-2 space-y-2 md:space-y-1.5 border text-xs md:text-[10px]" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
              <div className="grid grid-cols-2 gap-1.5 md:gap-1">
                <button type="button" onClick={() => moveTo('battlefield', { toOwnerId: myPlayerId })} className="rounded px-2 md:px-1.5 py-2 md:py-1 text-left cursor-pointer" style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-buff)' }}>
                  Battlefield
                </button>
                <button type="button" onClick={() => moveTo('battlefield', { toOwnerId: myPlayerId, tapped: true })} className="rounded px-2 md:px-1.5 py-2 md:py-1 text-left cursor-pointer" style={{ backgroundColor: 'var(--bg-surface)' }}>
                  Field (Tapped)
                </button>
                <button type="button" onClick={() => moveTo('battlefield', { toOwnerId: myPlayerId, faceDown: true })} className="rounded px-2 md:px-1.5 py-2 md:py-1 text-left cursor-pointer" style={{ backgroundColor: 'var(--bg-surface)', color: '#c4b5fd' }}>
                  Field (2/2 FD)
                </button>
                <button type="button" onClick={() => moveTo('stack')} className="rounded px-2 md:px-1.5 py-2 md:py-1 text-left cursor-pointer" style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--accent-hover)' }}>
                  Stack
                </button>
                <button type="button" onClick={() => moveTo('hand')} className="rounded px-2 md:px-1.5 py-2 md:py-1 text-left cursor-pointer truncate" style={{ backgroundColor: 'var(--bg-surface)' }}>
                  {isStolen ? `Hand (${ownerName})` : 'Hand'}
                </button>
                <button type="button" onClick={() => moveTo('graveyard')} className="rounded px-2 md:px-1.5 py-2 md:py-1 text-left cursor-pointer truncate" style={{ backgroundColor: 'var(--bg-surface)' }}>
                  {isStolen ? `GY (${ownerName})` : 'Graveyard'}
                </button>
                <button type="button" onClick={() => moveTo('exile')} className="rounded px-2 md:px-1.5 py-2 md:py-1 text-left cursor-pointer" style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-warning)' }}>
                  Exile
                </button>
                <button type="button" onClick={() => moveTo('exile', { faceDown: true })} className="rounded px-2 md:px-1.5 py-2 md:py-1 text-left cursor-pointer" style={{ backgroundColor: 'var(--bg-surface)', color: '#c4b5fd' }}>
                  Exile Face-Down
                </button>
                <button type="button" onClick={() => moveTo('library', { position: 'top' })} className="rounded px-2 md:px-1.5 py-2 md:py-1 text-left cursor-pointer" style={{ backgroundColor: 'var(--bg-surface)' }}>
                  Library Top
                </button>
                <button type="button" onClick={() => moveTo('library', { position: 'bottom' })} className="rounded px-2 md:px-1.5 py-2 md:py-1 text-left cursor-pointer" style={{ backgroundColor: 'var(--bg-surface)' }}>
                  Library Bottom
                </button>
                <button type="button" onClick={() => moveTo('command')} className="col-span-2 rounded px-2 md:px-1.5 py-2 md:py-1 text-left cursor-pointer" style={{ backgroundColor: 'rgba(251, 191, 36, 0.14)', color: 'var(--status-warning)' }}>
                  Command Zone
                </button>
              </div>
              <div className="flex items-center gap-1.5 md:gap-1 pt-1.5 md:pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                <span style={{ color: 'var(--text-muted)' }}>Lib Nth:</span>
                <input
                  type="number"
                  aria-label="Library Nth index"
                  min={0}
                  max={99}
                  value={libDepth}
                  onChange={(e) => setLibDepth(Math.max(0, Number(e.target.value) || 0))}
                  className="w-14 md:w-12 rounded px-1.5 md:px-1 py-1 md:py-0.5 font-mono"
                  style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
                />
                <button
                  type="button"
                  onClick={() => moveTo('library', { position: libDepth })}
                  className="flex-1 rounded py-1.5 md:py-0.5 font-semibold cursor-pointer"
                  style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
                >
                  Put #{libDepth + 1} from Top
                </button>
              </div>
            </div>
          )}

          {/* Open Full Card Mods Drawer */}
          <div className="pt-1 mt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onClose();
                onOpenCardMods(instance.instanceId);
              }}
              className={`${rowBtnClass} font-medium`}
              style={{ color: 'var(--accent-hover)' }}
            >
              <Wrench className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" />
              Open Full Card Mods Drawer...
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
