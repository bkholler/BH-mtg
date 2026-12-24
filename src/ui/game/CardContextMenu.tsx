import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Ghost,
  Link2,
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
import type { CardInstance, GameAction, GameState, ZoneType } from '@/types';
import {
  getActiveCardFaceDisplay,
  isPermanentPhasedOutDisplay,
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
  onDispatchAction: (action: GameAction) => void;
}

type SubPanel = 'none' | 'counters' | 'pt' | 'keywords' | 'attach' | 'control' | 'note' | 'move';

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
  onDispatchAction,
}: CardContextMenuProps): React.JSX.Element | null {
  const instance = gameState.cards[menu.instanceId];
  const [subPanel, setSubPanel] = useState<SubPanel>('none');
  const [customCounter, setCustomCounter] = useState('+1/+1');
  const [baseP, setBaseP] = useState(1);
  const [baseT, setBaseT] = useState(1);
  const [kwText, setKwText] = useState('Flying');
  const [noteText, setNoteText] = useState(instance?.note ?? '');
  const [libDepth, setLibDepth] = useState(1);

  useEffect(() => {
    setNoteText(instance?.note ?? '');
    setSubPanel('none');
  }, [menu.instanceId, instance?.note]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const battlefieldTargets = useMemo<CardInstance[]>(
    () =>
      gameState.zones.battlefield
        .map((id) => gameState.cards[id])
        .filter((c): c is CardInstance => Boolean(c && c.instanceId !== menu.instanceId)),
    [gameState.zones.battlefield, gameState.cards, menu.instanceId],
  );

  if (!instance) return null;

  const isHidden = instance.card.name === 'Hidden Card';
  const face = getActiveCardFaceDisplay(instance);
  const displayName = instance.faceDown
    ? isHidden
      ? 'Face-Down Card (2/2)'
      : `Face-Down (${face.name})`
    : face.name;
  const isPhasedOut = isPermanentPhasedOutDisplay(instance);
  const isBattlefield = instance.zone === 'battlefield';

  // Clamp coordinates cleanly inside viewport
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const menuW = 264;
  const menuMaxH = 520;
  const left = Math.max(8, Math.min(menu.x, vw - menuW - 12));
  const top = Math.max(8, Math.min(menu.y, vh - Math.min(menuMaxH, vh - 24) - 8));

  const dispatchAndClose = (action: GameAction) => {
    onDispatchAction(action);
    onClose();
  };

  const moveTo = (
    toZone: ZoneType,
    opts?: { toOwnerId?: string; position?: 'top' | 'bottom' | number; tapped?: boolean; faceDown?: boolean },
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
    });
  };

  const toggleSub = (panel: SubPanel) => {
    setSubPanel((prev) => (prev === panel ? 'none' : panel));
  };

  return (
    <div
      className="fixed inset-0 z-[70]"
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
        className="fixed w-[264px] max-h-[82vh] overflow-y-auto rounded-[var(--radius-md)] border shadow-2xl text-xs py-1.5"
        style={{
          left: `${left}px`,
          top: `${top}px`,
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          color: 'var(--text-primary)',
        }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between gap-2 px-3 py-1.5 border-b mb-1"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="min-w-0">
            <div className="text-[11px] font-semibold truncate">{displayName}</div>
            <div className="text-[10px] font-mono uppercase" style={{ color: 'var(--text-muted)' }}>
              Zone: {instance.zone}
              {instance.tapped ? ' · Tapped' : ''}
              {isPhasedOut ? ' · Phased Out' : ''}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-0.5 rounded hover:bg-white/10 cursor-pointer shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Section 1: Play / Move Quick Actions (Top of menu when NOT on battlefield!) */}
        {!isBattlefield && (
          <div className="px-1.5 pb-1.5 mb-1 border-b space-y-0.5" style={{ borderColor: 'var(--border-subtle)' }}>
            <button
              type="button"
              role="menuitem"
              onClick={() => moveTo('battlefield', { toOwnerId: myPlayerId })}
              className="w-full flex items-center gap-2 rounded px-2 py-1 text-left font-semibold hover:bg-white/10 cursor-pointer"
              style={{ color: 'var(--status-buff)' }}
            >
              <Sparkles className="w-3.5 h-3.5" />
              Play to Battlefield (Untapped)
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => moveTo('battlefield', { toOwnerId: myPlayerId, tapped: true })}
              className="w-full flex items-center gap-2 rounded px-2 py-1 text-left hover:bg-white/10 cursor-pointer"
            >
              <RotateCw className="w-3.5 h-3.5" style={{ color: 'var(--text-secondary)' }} />
              Play to Battlefield (Tapped)
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => moveTo('battlefield', { toOwnerId: myPlayerId, faceDown: true })}
              className="w-full flex items-center gap-2 rounded px-2 py-1 text-left hover:bg-white/10 cursor-pointer"
              style={{ color: '#c4b5fd' }}
            >
              <EyeOff className="w-3.5 h-3.5" />
              Play Face-Down (2/2)
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => moveTo('stack')}
              className="w-full flex items-center gap-2 rounded px-2 py-1 text-left font-medium hover:bg-white/10 cursor-pointer"
              style={{ color: 'var(--accent-hover)' }}
            >
              <ArrowRightLeft className="w-3.5 h-3.5" />
              Put on Stack
            </button>
            {instance.zone === 'hand' && (
              <button
                type="button"
                role="menuitem"
                onClick={() =>
                  dispatchAndClose({
                    type: 'MANUAL_REVEAL_CARDS',
                    playerId: myPlayerId,
                    instanceIds: [instance.instanceId],
                    toPlayers: 'all',
                    hide: Boolean(instance.revealedToAll),
                  })
                }
                className="w-full flex items-center gap-2 rounded px-2 py-1 text-left hover:bg-white/10 cursor-pointer"
                style={{ color: 'var(--status-warning)' }}
              >
                <Eye className="w-3.5 h-3.5" />
                {instance.revealedToAll ? 'Hide Revealed Card' : 'Reveal Card to Table'}
              </button>
            )}
          </div>
        )}

        {/* Section 2: Battlefield Permanent State Toggles */}
        {isBattlefield && (
          <div className="px-1.5 pb-1.5 mb-1 border-b space-y-0.5" style={{ borderColor: 'var(--border-subtle)' }}>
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
              className="w-full flex items-center gap-2 rounded px-2 py-1 text-left hover:bg-white/10 cursor-pointer"
            >
              <RotateCw className="w-3.5 h-3.5" style={{ color: 'var(--text-secondary)' }} />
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
              className="w-full flex items-center gap-2 rounded px-2 py-1 text-left hover:bg-white/10 cursor-pointer"
            >
              <Snowflake className="w-3.5 h-3.5" style={{ color: '#7dd3fc' }} />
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
              className="w-full flex items-center gap-2 rounded px-2 py-1 text-left hover:bg-white/10 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" style={{ color: 'var(--status-warning)' }} />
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
              className="w-full flex items-center gap-2 rounded px-2 py-1 text-left hover:bg-white/10 cursor-pointer"
            >
              <EyeOff className="w-3.5 h-3.5" style={{ color: '#c4b5fd' }} />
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
              className="w-full flex items-center gap-2 rounded px-2 py-1 text-left hover:bg-white/10 cursor-pointer"
            >
              <Ghost className="w-3.5 h-3.5" style={{ color: '#7dd3fc' }} />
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
              className="w-full flex items-center gap-2 rounded px-2 py-1 text-left hover:bg-white/10 cursor-pointer"
              style={{ color: 'var(--status-buff)' }}
            >
              <Copy className="w-3.5 h-3.5" />
              Clone (Token Copy)
            </button>
          </div>
        )}

        {/* Section 3: Expandable Inline Submenus (Counters, P/T & Damage, Keywords, Attach, Give Control, Note, Move Zone) */}
        <div className="px-1.5 space-y-0.5">
          {/* Counters */}
          <button
            type="button"
            onClick={() => toggleSub('counters')}
            className="w-full flex items-center justify-between rounded px-2 py-1 text-left hover:bg-white/10 cursor-pointer"
          >
            <span className="inline-flex items-center gap-2">
              <Plus className="w-3.5 h-3.5" style={{ color: 'var(--status-buff)' }} />
              Counters (+1/+1, -1/-1, Custom)
            </span>
            <ChevronRight className={`w-3.5 h-3.5 transition-transform ${subPanel === 'counters' ? 'rotate-90' : ''}`} />
          </button>
          {subPanel === 'counters' && (
            <div className="mx-1 my-1 rounded p-2 space-y-1.5 border" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
              <div className="grid grid-cols-2 gap-1">
                {(['+1/+1', '-1/-1', 'loyalty', 'lore', 'stun', 'shield'] as const).map((ctr) => (
                  <div key={ctr} className="flex items-center justify-between rounded px-1.5 py-0.5 text-[10px]" style={{ backgroundColor: 'var(--bg-surface)' }}>
                    <span className="font-mono">{ctr}</span>
                    <div className="flex gap-0.5">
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
                        className="px-1 font-mono cursor-pointer"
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
                        className="px-1 font-mono cursor-pointer"
                        style={{ color: 'var(--status-buff)' }}
                      >
                        +
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <div className="flex gap-1">
                <input
                  type="text"
                  list="ctx-counter-presets"
                  value={customCounter}
                  onChange={(e) => setCustomCounter(e.target.value)}
                  placeholder="Custom counter..."
                  className="flex-1 min-w-0 rounded px-1.5 py-0.5 text-[10px] outline-none"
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
                  className="rounded px-1.5 py-0.5 text-[10px] font-semibold cursor-pointer"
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
                className="w-full flex items-center justify-between rounded px-2 py-1 text-left hover:bg-white/10 cursor-pointer"
              >
                <span className="inline-flex items-center gap-2">
                  <Sliders className="w-3.5 h-3.5" style={{ color: 'var(--accent-hover)' }} />
                  Modify P/T, Base P/T &amp; Damage
                </span>
                <ChevronRight className={`w-3.5 h-3.5 transition-transform ${subPanel === 'pt' ? 'rotate-90' : ''}`} />
              </button>
              {subPanel === 'pt' && (
                <div className="mx-1 my-1 rounded p-2 space-y-1.5 border text-[10px]" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                  <div className="grid grid-cols-3 gap-1">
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
                      className="rounded py-0.5 font-mono cursor-pointer"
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
                      className="rounded py-0.5 font-mono cursor-pointer"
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
                      className="rounded py-0.5 cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                    >
                      Switch P/T
                    </button>
                  </div>
                  <div className="flex items-center gap-1">
                    <span style={{ color: 'var(--text-muted)' }}>Dmg ({instance.damageMarked}):</span>
                    <button
                      type="button"
                      onClick={() =>
                        onDispatchAction({ type: 'MANUAL_SET_DAMAGE', playerId: myPlayerId, instanceId: instance.instanceId, delta: 1 })
                      }
                      className="rounded px-1.5 py-0.5 font-mono cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-damage)' }}
                    >
                      +1
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onDispatchAction({ type: 'MANUAL_SET_DAMAGE', playerId: myPlayerId, instanceId: instance.instanceId, delta: 3 })
                      }
                      className="rounded px-1.5 py-0.5 font-mono cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-damage)' }}
                    >
                      +3
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onDispatchAction({ type: 'MANUAL_SET_DAMAGE', playerId: myPlayerId, instanceId: instance.instanceId, amount: 0 })
                      }
                      className="rounded px-1.5 py-0.5 cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-buff)' }}
                    >
                      Clear
                    </button>
                  </div>
                  <div className="flex items-center gap-1">
                    <span style={{ color: 'var(--text-muted)' }}>Base:</span>
                    <input
                      type="number"
                      aria-label="Context base power"
                      value={baseP}
                      onChange={(e) => setBaseP(Number(e.target.value) || 0)}
                      className="w-10 rounded px-1 py-0.5 font-mono"
                      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
                    />
                    <span>/</span>
                    <input
                      type="number"
                      aria-label="Context base toughness"
                      value={baseT}
                      onChange={(e) => setBaseT(Number(e.target.value) || 0)}
                      className="w-10 rounded px-1 py-0.5 font-mono"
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
                      className="rounded px-1.5 py-0.5 font-semibold cursor-pointer"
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
                      className="rounded px-1 py-0.5 cursor-pointer"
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
                className="w-full flex items-center justify-between rounded px-2 py-1 text-left hover:bg-white/10 cursor-pointer"
              >
                <span className="inline-flex items-center gap-2">
                  <Shield className="w-3.5 h-3.5" style={{ color: 'var(--status-buff)' }} />
                  Grant / Remove Keywords
                </span>
                <ChevronRight className={`w-3.5 h-3.5 transition-transform ${subPanel === 'keywords' ? 'rotate-90' : ''}`} />
              </button>
              {subPanel === 'keywords' && (
                <div className="mx-1 my-1 rounded p-2 space-y-1.5 border text-[10px]" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                  <div className="flex flex-wrap gap-1">
                    {QUICK_KEYWORDS.slice(0, 10).map((kw) => (
                      <button
                        key={kw}
                        type="button"
                        onClick={() => setKwText(kw)}
                        className="rounded px-1 py-0.5 cursor-pointer"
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
                  <div className="flex gap-1">
                    <input
                      type="text"
                      value={kwText}
                      onChange={(e) => setKwText(e.target.value)}
                      className="flex-1 min-w-0 rounded px-1.5 py-0.5 outline-none"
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
                      className="rounded px-1.5 py-0.5 font-semibold cursor-pointer disabled:opacity-40"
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
                      className="rounded px-1.5 py-0.5 font-semibold cursor-pointer disabled:opacity-40"
                      style={{ backgroundColor: 'rgba(248, 113, 113, 0.2)', color: 'var(--status-damage)' }}
                    >
                      -Rem
                    </button>
                  </div>
                </div>
              )}

              {/* Attach / Detach */}
              <button
                type="button"
                onClick={() => toggleSub('attach')}
                className="w-full flex items-center justify-between rounded px-2 py-1 text-left hover:bg-white/10 cursor-pointer"
              >
                <span className="inline-flex items-center gap-2">
                  <Link2 className="w-3.5 h-3.5" style={{ color: '#93c5fd' }} />
                  Attach / Detach
                </span>
                <ChevronRight className={`w-3.5 h-3.5 transition-transform ${subPanel === 'attach' ? 'rotate-90' : ''}`} />
              </button>
              {subPanel === 'attach' && (
                <div className="mx-1 my-1 rounded p-1.5 space-y-1 max-h-36 overflow-y-auto border text-[10px]" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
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
                      className="w-full rounded px-2 py-1 text-left font-semibold cursor-pointer"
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
                      className="w-full rounded px-2 py-0.5 text-left hover:bg-white/10 cursor-pointer truncate"
                    >
                      Player: {p.name}
                    </button>
                  ))}
                  {battlefieldTargets.map((perm) => {
                    const permLabel = perm.faceDown
                      ? perm.card.name === 'Hidden Card'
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
                        className="w-full rounded px-2 py-0.5 text-left hover:bg-white/10 cursor-pointer truncate"
                      >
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
                className="w-full flex items-center justify-between rounded px-2 py-1 text-left hover:bg-white/10 cursor-pointer"
              >
                <span className="inline-flex items-center gap-2">
                  <Users className="w-3.5 h-3.5" style={{ color: '#c4b5fd' }} />
                  Give Control To...
                </span>
                <ChevronRight className={`w-3.5 h-3.5 transition-transform ${subPanel === 'control' ? 'rotate-90' : ''}`} />
              </button>
              {subPanel === 'control' && (
                <div className="mx-1 my-1 rounded p-1.5 space-y-0.5 border text-[10px]" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                  {gameState.players.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => moveTo('battlefield', { toOwnerId: p.id })}
                      className="w-full rounded px-2 py-1 text-left hover:bg-white/10 cursor-pointer"
                    >
                      {p.name} {p.id === instance.controllerId ? '(Current)' : ''}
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
            className="w-full flex items-center justify-between rounded px-2 py-1 text-left hover:bg-white/10 cursor-pointer"
          >
            <span className="inline-flex items-center gap-2">
              <StickyNote className="w-3.5 h-3.5" style={{ color: 'var(--status-warning)' }} />
              Set Card Note / Label
            </span>
            <ChevronRight className={`w-3.5 h-3.5 transition-transform ${subPanel === 'note' ? 'rotate-90' : ''}`} />
          </button>
          {subPanel === 'note' && (
            <div className="mx-1 my-1 rounded p-2 space-y-1.5 border text-[10px]" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
              <div className="flex flex-wrap gap-1">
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
                    className="rounded px-1.5 py-0.5 cursor-pointer"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <div className="flex gap-1">
                <input
                  type="text"
                  aria-label="Context card note"
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                  placeholder="Note / Label..."
                  className="flex-1 min-w-0 rounded px-1.5 py-0.5 outline-none"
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
                  className="rounded px-2 py-0.5 font-semibold cursor-pointer"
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
            className="w-full flex items-center justify-between rounded px-2 py-1 text-left hover:bg-white/10 cursor-pointer"
          >
            <span className="inline-flex items-center gap-2">
              <ArrowRightLeft className="w-3.5 h-3.5" style={{ color: 'var(--text-secondary)' }} />
              Move To Zone...
            </span>
            <ChevronRight className={`w-3.5 h-3.5 transition-transform ${subPanel === 'move' ? 'rotate-90' : ''}`} />
          </button>
          {subPanel === 'move' && (
            <div className="mx-1 my-1 rounded p-2 space-y-1.5 border text-[10px]" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
              <div className="grid grid-cols-2 gap-1">
                <button type="button" onClick={() => moveTo('battlefield', { toOwnerId: myPlayerId })} className="rounded px-1.5 py-1 text-left cursor-pointer" style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-buff)' }}>
                  Battlefield
                </button>
                <button type="button" onClick={() => moveTo('battlefield', { toOwnerId: myPlayerId, tapped: true })} className="rounded px-1.5 py-1 text-left cursor-pointer" style={{ backgroundColor: 'var(--bg-surface)' }}>
                  Field (Tapped)
                </button>
                <button type="button" onClick={() => moveTo('battlefield', { toOwnerId: myPlayerId, faceDown: true })} className="rounded px-1.5 py-1 text-left cursor-pointer" style={{ backgroundColor: 'var(--bg-surface)', color: '#c4b5fd' }}>
                  Field (2/2 FD)
                </button>
                <button type="button" onClick={() => moveTo('stack')} className="rounded px-1.5 py-1 text-left cursor-pointer" style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--accent-hover)' }}>
                  Stack
                </button>
                <button type="button" onClick={() => moveTo('hand')} className="rounded px-1.5 py-1 text-left cursor-pointer" style={{ backgroundColor: 'var(--bg-surface)' }}>
                  Hand
                </button>
                <button type="button" onClick={() => moveTo('graveyard')} className="rounded px-1.5 py-1 text-left cursor-pointer" style={{ backgroundColor: 'var(--bg-surface)' }}>
                  Graveyard
                </button>
                <button type="button" onClick={() => moveTo('exile')} className="rounded px-1.5 py-1 text-left cursor-pointer" style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-warning)' }}>
                  Exile
                </button>
                <button type="button" onClick={() => moveTo('exile', { faceDown: true })} className="rounded px-1.5 py-1 text-left cursor-pointer" style={{ backgroundColor: 'var(--bg-surface)', color: '#c4b5fd' }}>
                  Exile Face-Down
                </button>
                <button type="button" onClick={() => moveTo('library', { position: 'top' })} className="rounded px-1.5 py-1 text-left cursor-pointer" style={{ backgroundColor: 'var(--bg-surface)' }}>
                  Library Top
                </button>
                <button type="button" onClick={() => moveTo('library', { position: 'bottom' })} className="rounded px-1.5 py-1 text-left cursor-pointer" style={{ backgroundColor: 'var(--bg-surface)' }}>
                  Library Bottom
                </button>
                <button type="button" onClick={() => moveTo('command')} className="col-span-2 rounded px-1.5 py-1 text-left cursor-pointer" style={{ backgroundColor: 'rgba(251, 191, 36, 0.14)', color: 'var(--status-warning)' }}>
                  Command Zone
                </button>
              </div>
              <div className="flex items-center gap-1 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                <span style={{ color: 'var(--text-muted)' }}>Lib Nth:</span>
                <input
                  type="number"
                  aria-label="Library Nth index"
                  min={0}
                  max={99}
                  value={libDepth}
                  onChange={(e) => setLibDepth(Math.max(0, Number(e.target.value) || 0))}
                  className="w-12 rounded px-1 py-0.5 font-mono"
                  style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
                />
                <button
                  type="button"
                  onClick={() => moveTo('library', { position: libDepth })}
                  className="flex-1 rounded py-0.5 font-semibold cursor-pointer"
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
              className="w-full flex items-center gap-2 rounded px-2 py-1 text-left font-medium hover:bg-white/10 cursor-pointer"
              style={{ color: 'var(--accent-hover)' }}
            >
              <Wrench className="w-3.5 h-3.5" />
              Open Full Card Mods Drawer...
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
