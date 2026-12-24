import { useLayoutEffect, useRef, useState, type JSX } from 'react';
import type { GameState } from '@/types';
import type { GameVfxState, VfxEvent, VfxEventKind } from './types';

interface EventTheme {
  accent: string;
  glow: string;
  bg: string;
  border: string;
  tag: string;
}

interface Point {
  x: number;
  y: number;
}

interface BezierArc {
  id: string;
  kind: 'steal' | 'combat' | 'block';
  d: string;
  endX: number;
  endY: number;
  angleDeg: number;
}

const EVENT_THEMES: Record<VfxEventKind, EventTheme> = {
  steal: {
    accent: '#a78bfa',
    glow: 'rgba(139, 92, 246, 0.28)',
    bg: 'rgba(18, 17, 29, 0.9)',
    border: 'rgba(167, 139, 250, 0.44)',
    tag: 'Control',
  },
  destroy: {
    accent: '#f87171',
    glow: 'rgba(239, 68, 68, 0.24)',
    bg: 'rgba(24, 15, 18, 0.9)',
    border: 'rgba(248, 113, 113, 0.42)',
    tag: 'Destroy',
  },
  exile: {
    accent: '#fde68a',
    glow: 'rgba(245, 158, 11, 0.24)',
    bg: 'rgba(24, 21, 15, 0.9)',
    border: 'rgba(253, 230, 138, 0.42)',
    tag: 'Exile',
  },
  counter: {
    accent: '#60a5fa',
    glow: 'rgba(59, 130, 246, 0.26)',
    bg: 'rgba(14, 20, 31, 0.9)',
    border: 'rgba(96, 165, 250, 0.45)',
    tag: 'Countered',
  },
  combat_damage: {
    accent: '#f87171',
    glow: 'rgba(239, 68, 68, 0.24)',
    bg: 'rgba(24, 15, 18, 0.9)',
    border: 'rgba(248, 113, 113, 0.4)',
    tag: 'Combat',
  },
  life_gain: {
    accent: '#34d399',
    glow: 'rgba(16, 185, 129, 0.22)',
    bg: 'rgba(13, 24, 21, 0.9)',
    border: 'rgba(52, 211, 153, 0.4)',
    tag: 'Life',
  },
  life_loss: {
    accent: '#fb7185',
    glow: 'rgba(244, 63, 94, 0.22)',
    bg: 'rgba(24, 15, 20, 0.9)',
    border: 'rgba(251, 113, 133, 0.38)',
    tag: 'Life',
  },
  summon: {
    accent: '#cbd5e1',
    glow: 'rgba(148, 163, 184, 0.16)',
    bg: 'rgba(18, 22, 30, 0.88)',
    border: 'rgba(148, 163, 184, 0.34)',
    tag: 'Enters',
  },
  token: {
    accent: '#34d399',
    glow: 'rgba(52, 211, 153, 0.22)',
    bg: 'rgba(14, 24, 22, 0.9)',
    border: 'rgba(52, 211, 153, 0.38)',
    tag: 'Token',
  },
  buff: {
    accent: '#34d399',
    glow: 'rgba(16, 185, 129, 0.22)',
    bg: 'rgba(14, 24, 21, 0.9)',
    border: 'rgba(52, 211, 153, 0.38)',
    tag: 'Buff',
  },
  bounce: {
    accent: '#38bdf8',
    glow: 'rgba(56, 189, 248, 0.22)',
    bg: 'rgba(14, 22, 30, 0.9)',
    border: 'rgba(56, 189, 248, 0.38)',
    tag: 'Bounce',
  },
  mill: {
    accent: '#818cf8',
    glow: 'rgba(99, 102, 241, 0.22)',
    bg: 'rgba(17, 18, 30, 0.9)',
    border: 'rgba(129, 140, 248, 0.38)',
    tag: 'Mill',
  },
  ramp: {
    accent: '#4ca973',
    glow: 'rgba(76, 169, 115, 0.22)',
    bg: 'rgba(14, 24, 19, 0.9)',
    border: 'rgba(76, 169, 115, 0.4)',
    tag: 'Ramp',
  },
  commander_cast: {
    accent: '#fbbf24',
    glow: 'rgba(245, 158, 11, 0.28)',
    bg: 'rgba(25, 20, 14, 0.92)',
    border: 'rgba(251, 191, 36, 0.48)',
    tag: 'Commander',
  },
};

const BURST_PRIORITY: Partial<Record<VfxEventKind, number>> = {
  steal: 9,
  counter: 8,
  exile: 7,
  commander_cast: 6,
  destroy: 5,
  combat_damage: 4,
  token: 3,
  bounce: 2,
  ramp: 1,
};

function selectFeaturedBurstEvent(events: VfxEvent[]): VfxEvent | null {
  let best: VfxEvent | null = null;
  let bestPriority = 0;

  for (const ev of events) {
    const p = BURST_PRIORITY[ev.kind] ?? 0;
    if (p > 0 && p >= bestPriority) {
      best = ev;
      bestPriority = p;
    }
  }
  return best;
}

function escapeAttr(value: string): string {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replace(/["\\]/g, '\\$&');
}

function getAnchorCenter(
  layerRect: DOMRect,
  selector: string,
): Point | null {
  if (typeof document === 'undefined') return null;
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  return {
    x: rect.left + rect.width / 2 - layerRect.left,
    y: rect.top + rect.height / 2 - layerRect.top,
  };
}

function buildQuadraticArc(
  id: string,
  kind: 'steal' | 'combat' | 'block',
  from: Point,
  to: Point,
): BezierArc {
  const midX = (from.x + to.x) / 2;
  const midY = (from.y + to.y) / 2;
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  const arch = Math.min(dist * 0.22, 88);
  const cx = midX;
  const cy = midY - arch;
  const d = `M ${from.x.toFixed(1)} ${from.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${to.x.toFixed(1)} ${to.y.toFixed(1)}`;
  const angleDeg = (Math.atan2(to.y - cy, to.x - cx) * 180) / Math.PI;
  return { id, kind, d, endX: to.x, endY: to.y, angleDeg };
}

function EventMiniIcon({ kind, color }: { kind: VfxEventKind; color: string }): JSX.Element {
  const shared = {
    width: 15,
    height: 15,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: color,
    strokeWidth: 1.5,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    className: 'shrink-0',
  };

  switch (kind) {
    case 'steal':
      return (
        <svg {...shared}>
          <path d="M2.5 11C4.5 5.5 9.5 4.5 13 6.2" />
          <path d="M10.4 3.8L13.4 6.4L9.8 7.8" />
          <circle cx="3" cy="11.5" r="1.4" />
        </svg>
      );
    case 'destroy':
      return (
        <svg {...shared}>
          <path d="M8 2L6.6 6.8L2.5 8L7 9.4L8.2 14L9.6 9.2L13.5 7.8L9.2 6.6L8 2Z" />
        </svg>
      );
    case 'exile':
      return (
        <svg {...shared}>
          <circle cx="8" cy="8" r="5.2" strokeDasharray="3 2.2" />
          <circle cx="8" cy="8" r="2.1" />
        </svg>
      );
    case 'counter':
      return (
        <svg {...shared}>
          <circle cx="8" cy="8" r="5.4" />
          <path d="M4.2 11.8L11.8 4.2" />
        </svg>
      );
    case 'combat_damage':
      return (
        <svg {...shared}>
          <path d="M3 13L13 3" />
          <path d="M9.5 3H13V6.5" />
          <path d="M4 4L12 12" />
        </svg>
      );
    case 'life_gain':
      return (
        <svg {...shared}>
          <path d="M8 3.2V12.8M3.2 8H12.8" />
        </svg>
      );
    case 'life_loss':
      return (
        <svg {...shared}>
          <path d="M3.5 8H12.5" />
        </svg>
      );
    case 'commander_cast':
      return (
        <svg {...shared}>
          <path d="M2.5 11.5L3.8 5.2L8 8.2L12.2 5.2L13.5 11.5H2.5Z" />
        </svg>
      );
    case 'token':
      return (
        <svg {...shared}>
          <circle cx="8" cy="8" r="5" />
          <path d="M8 5.4V10.6M5.4 8H10.6" />
        </svg>
      );
    case 'buff':
      return (
        <svg {...shared}>
          <path d="M8 12.5V3.5" />
          <path d="M4.5 6.8L8 3.3L11.5 6.8" />
        </svg>
      );
    case 'bounce':
      return (
        <svg {...shared}>
          <path d="M12.5 9.5A4.8 4.8 0 1 1 8 3.2H11.5" />
          <path d="M9.5 1.6L11.8 3.2L9.5 5" />
        </svg>
      );
    case 'mill':
      return (
        <svg {...shared}>
          <rect x="3.5" y="2.8" width="9" height="10.4" rx="1.5" />
          <path d="M6 6.2H10M6 9H9" />
        </svg>
      );
    case 'ramp':
      return (
        <svg {...shared}>
          <path d="M8 13V5" />
          <path d="M8 7.5C5.2 7.5 3.8 5.8 3.8 3.8C6 3.8 7.8 5.2 8 7.5Z" />
          <path d="M8 9.2C10.8 9.2 12.2 7.5 12.2 5.5C10 5.5 8.2 6.9 8 9.2Z" />
        </svg>
      );
    default:
      return (
        <svg {...shared}>
          <path d="M8 2.5L13 8L8 13.5L3 8L8 2.5Z" />
        </svg>
      );
  }
}

function MechanicBurstSvg({ event }: { event: VfxEvent }): JSX.Element {
  const theme = EVENT_THEMES[event.kind];

  switch (event.kind) {
    case 'steal':
      return (
        <svg
          width="220"
          height="140"
          viewBox="0 0 220 140"
          fill="none"
          aria-hidden="true"
        >
          <path
            className="vfx-svg-steal-arc"
            d="M24 106 C 68 24, 152 24, 194 74"
            stroke="#a78bfa"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
          <path
            className="vfx-svg-steal-arc"
            d="M28 112 C 74 38, 148 38, 188 82"
            stroke="#38bdf8"
            strokeWidth="1.2"
            strokeOpacity="0.72"
            strokeLinecap="round"
          />
          <polygon
            points="110,44 126,60 110,76 94,60"
            stroke="#a78bfa"
            strokeWidth="1.5"
            fill="rgba(139, 92, 246, 0.14)"
          />
          <circle cx="24" cy="106" r="4" fill="#38bdf8" fillOpacity="0.7" />
          <path
            d="M184 65 L196 76 L181 80"
            stroke="#a78bfa"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case 'destroy':
      return (
        <svg
          width="180"
          height="180"
          viewBox="0 0 180 180"
          fill="none"
          aria-hidden="true"
        >
          <path
            className="vfx-svg-fracture-line"
            d="M90 90 L46 34 M90 90 L138 40 M90 90 L150 102 M90 90 L122 148 M90 90 L42 134 M90 90 L30 78"
            stroke="#f87171"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <path
            className="vfx-svg-fracture-line"
            d="M72 67 L54 68 M112 66 L128 76 M108 114 L92 132 M68 112 L58 100"
            stroke="#fb923c"
            strokeWidth="1.2"
            strokeOpacity="0.8"
            strokeLinecap="round"
          />
          <polygon
            points="90,74 102,86 96,102 80,100 76,84"
            stroke="#fca5a5"
            strokeWidth="1.4"
            fill="rgba(239, 68, 68, 0.12)"
          />
        </svg>
      );

    case 'exile':
      return (
        <svg
          width="180"
          height="180"
          viewBox="0 0 180 180"
          fill="none"
          aria-hidden="true"
        >
          <circle
            className="vfx-svg-exile-ring-cw"
            cx="90"
            cy="90"
            r="58"
            stroke="#fde68a"
            strokeWidth="1.6"
            strokeDasharray="18 10 6 10"
            strokeOpacity="0.82"
          />
          <circle
            className="vfx-svg-exile-ring-ccw"
            cx="90"
            cy="90"
            r="38"
            stroke="#f59e0b"
            strokeWidth="1.4"
            strokeDasharray="12 8"
            strokeOpacity="0.78"
          />
          <circle
            cx="90"
            cy="90"
            r="14"
            stroke="#fef3c7"
            strokeWidth="1.2"
            fill="rgba(254, 243, 199, 0.14)"
          />
        </svg>
      );

    case 'counter':
      return (
        <svg
          width="180"
          height="180"
          viewBox="0 0 180 180"
          fill="none"
          aria-hidden="true"
        >
          <g className="vfx-svg-counter-ring">
            <circle
              cx="90"
              cy="90"
              r="52"
              stroke="#60a5fa"
              strokeWidth="1.8"
              strokeDasharray="24 9 14 11"
            />
            <polygon
              points="90,46 128,90 90,134 52,90"
              stroke="#38bdf8"
              strokeWidth="1.2"
              strokeOpacity="0.75"
              fill="rgba(59, 130, 246, 0.1)"
            />
            <path d="M58 122 L122 58" stroke="#93c5fd" strokeWidth="2.2" strokeLinecap="round" />
          </g>
        </svg>
      );

    case 'combat_damage':
      return (
        <svg
          width="180"
          height="180"
          viewBox="0 0 180 180"
          fill="none"
          aria-hidden="true"
        >
          <path
            className="vfx-svg-clash-slash"
            d="M42 138 L138 42"
            stroke="#f87171"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
          <path
            className="vfx-svg-clash-slash"
            d="M48 48 L132 132"
            stroke="#fca5a5"
            strokeWidth="1.8"
            strokeOpacity="0.82"
            strokeLinecap="round"
          />
          <circle
            cx="90"
            cy="90"
            r="10"
            stroke="#f87171"
            strokeWidth="1.2"
            fill="rgba(248, 113, 113, 0.15)"
          />
        </svg>
      );

    default:
      return (
        <svg
          width="180"
          height="180"
          viewBox="0 0 180 180"
          fill="none"
          aria-hidden="true"
        >
          <g className="vfx-svg-summon-ring">
            <circle
              cx="90"
              cy="90"
              r="52"
              stroke={theme.accent}
              strokeWidth="1.6"
              strokeOpacity="0.78"
            />
            <polygon
              points="90,50 124,90 90,130 56,90"
              stroke={theme.accent}
              strokeWidth="1.3"
              strokeOpacity="0.7"
              fill={theme.glow}
            />
          </g>
        </svg>
      );
  }
}

export interface TableVfxLayerProps {
  gameState: GameState;
  vfx: GameVfxState;
  enabled: boolean;
  /** Optional live combat draft overlays for red attack arcs & blue block arcs */
  draftAttackers?: Record<string, { defendingPlayerId: string; defendingPlaneswalkerId?: string }>;
  draftBlockers?: Record<string, string>;
}

/**
 * Pointer-events-none tabletop overlay (scoped cleanly inside the playmat column
 * so banners never overlap the RightSidebar LIFO Stack).
 *
 * Progressively enhances with DOM anchors (`[data-vfx-player]` & `[data-vfx-card]`)
 * when present to anchor floating life popups and quadratic Bézier steal/combat/block arcs
 * directly onto exact seats and cards, while falling back cleanly to center-stage bursts.
 */
export function TableVfxLayer({
  gameState,
  vfx,
  enabled,
  draftAttackers,
  draftBlockers,
}: TableVfxLayerProps): JSX.Element | null {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const [anchoredLifeCoords, setAnchoredLifeCoords] = useState<Record<string, Point>>({});
  const [bezierArcs, setBezierArcs] = useState<BezierArc[]>([]);

  useLayoutEffect(() => {
    if (!enabled) return;
    const layerEl = layerRef.current;
    if (!layerEl) return;

    const layerRect = layerEl.getBoundingClientRect();
    if (layerRect.width === 0 && layerRect.height === 0) {
      setAnchoredLifeCoords({});
      setBezierArcs([]);
      return;
    }

    // 1. Resolve DOM-anchored life delta positions over `[data-vfx-player]`
    const nextLifeCoords: Record<string, Point> = {};
    for (const playerId of Object.keys(vfx.playerLifeDeltas)) {
      const pt = getAnchorCenter(layerRect, `[data-vfx-player="${escapeAttr(playerId)}"]`);
      if (pt) nextLifeCoords[playerId] = pt;
    }
    setAnchoredLifeCoords(nextLifeCoords);

    // 2. Resolve live quadratic Bézier arcs for active Steal events + active Combat attacks
    const arcs: BezierArc[] = [];
    for (const ev of vfx.events) {
      if (ev.kind !== 'steal') continue;
      const fromPt = ev.sourcePlayerId
        ? getAnchorCenter(layerRect, `[data-vfx-player="${escapeAttr(ev.sourcePlayerId)}"]`)
        : null;
      const toPt =
        (ev.targetInstanceId
          ? getAnchorCenter(layerRect, `[data-vfx-card="${escapeAttr(ev.targetInstanceId)}"]`)
          : null) ??
        (ev.targetPlayerId
          ? getAnchorCenter(layerRect, `[data-vfx-player="${escapeAttr(ev.targetPlayerId)}"]`)
          : null);

      if (fromPt && toPt) {
        arcs.push(buildQuadraticArc(ev.id, 'steal', fromPt, toPt));
      }
    }

    if (gameState.combat.active && gameState.combat.attackers.length > 0) {
      for (const atk of gameState.combat.attackers.slice(0, 12)) {
        const fromPt = getAnchorCenter(
          layerRect,
          `[data-vfx-card="${escapeAttr(atk.attackerId)}"]`,
        );
        if (!fromPt) continue;

        // Attack arc: points to targeted Planeswalker if present, otherwise defending player seat
        const targetPt =
          (atk.defendingPlaneswalkerId
            ? getAnchorCenter(
                layerRect,
                `[data-vfx-card="${escapeAttr(atk.defendingPlaneswalkerId)}"]`,
              )
            : null) ??
          getAnchorCenter(
            layerRect,
            `[data-vfx-player="${escapeAttr(atk.defendingPlayerId)}"]`,
          );
        if (targetPt) {
          arcs.push(buildQuadraticArc(`combat-${atk.attackerId}`, 'combat', fromPt, targetPt));
        }

        // Blue dashed blocking arcs from EVERY assigned blocker to this attacker
        for (const blockerId of atk.blockerIds) {
          const blkPt = getAnchorCenter(
            layerRect,
            `[data-vfx-card="${escapeAttr(blockerId)}"]`,
          );
          if (blkPt) {
            arcs.push(
              buildQuadraticArc(`block-${blockerId}-${atk.attackerId}`, 'block', blkPt, fromPt),
            );
          }
        }
      }
    } else if (draftAttackers) {
      // Live preview arcs while selecting attackers (including Planeswalker targets)
      for (const [attackerId, target] of Object.entries(draftAttackers).slice(0, 12)) {
        const fromPt = getAnchorCenter(
          layerRect,
          `[data-vfx-card="${escapeAttr(attackerId)}"]`,
        );
        if (!fromPt) continue;
        const targetPt =
          (target.defendingPlaneswalkerId
            ? getAnchorCenter(
                layerRect,
                `[data-vfx-card="${escapeAttr(target.defendingPlaneswalkerId)}"]`,
              )
            : null) ??
          getAnchorCenter(
            layerRect,
            `[data-vfx-player="${escapeAttr(target.defendingPlayerId)}"]`,
          );
        if (targetPt) {
          arcs.push(buildQuadraticArc(`draft-combat-${attackerId}`, 'combat', fromPt, targetPt));
        }
      }
    }

    if (draftBlockers) {
      for (const [blockerId, attackerId] of Object.entries(draftBlockers).slice(0, 12)) {
        const blkPt = getAnchorCenter(
          layerRect,
          `[data-vfx-card="${escapeAttr(blockerId)}"]`,
        );
        const atkPt = getAnchorCenter(
          layerRect,
          `[data-vfx-card="${escapeAttr(attackerId)}"]`,
        );
        if (blkPt && atkPt) {
          arcs.push(
            buildQuadraticArc(`draft-block-${blockerId}-${attackerId}`, 'block', blkPt, atkPt),
          );
        }
      }
    }

    setBezierArcs(arcs);
  }, [enabled, vfx.events, vfx.playerLifeDeltas, gameState.combat, draftAttackers, draftBlockers]);

  if (!enabled) return null;

  const visibleBanners = vfx.events.slice(-3);
  const featuredBurst = selectFeaturedBurstEvent(vfx.events);
  const lifeDeltaEntries = Object.entries(vfx.playerLifeDeltas);

  const hasLiveStealArc =
    featuredBurst?.kind === 'steal' &&
    bezierArcs.some((arc) => arc.id === featuredBurst.id);

  const anchoredLifeEntries = lifeDeltaEntries.filter(([pid]) => Boolean(anchoredLifeCoords[pid]));
  const fallbackLifeEntries = lifeDeltaEntries.filter(([pid]) => !anchoredLifeCoords[pid]);

  return (
    <div
      ref={layerRef}
      className="vfx-table-layer"
      data-testid="table-vfx-layer"
      aria-live="polite"
      aria-atomic="false"
    >
      {/* Live DOM-anchored quadratic Bézier arcs (Steal tethers & active Combat lines) */}
      {bezierArcs.length > 0 && (
        <svg
          className="absolute inset-0 h-full w-full overflow-visible"
          data-testid="vfx-bezier-layer"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="vfx-steal-grad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.85" />
              <stop offset="100%" stopColor="#a78bfa" stopOpacity="0.95" />
            </linearGradient>
          </defs>
          {bezierArcs.map((arc) => {
            const strokeColor =
              arc.kind === 'steal'
                ? 'url(#vfx-steal-grad)'
                : arc.kind === 'block'
                  ? 'rgba(96, 165, 250, 0.85)'
                  : 'rgba(248, 113, 113, 0.78)';
            const arrowColor =
              arc.kind === 'steal'
                ? '#a78bfa'
                : arc.kind === 'block'
                  ? '#60a5fa'
                  : '#f87171';
            return (
              <g key={arc.id} data-vfx-arc={arc.kind}>
                <path
                  d={arc.d}
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth={arc.kind === 'steal' ? 2.4 : arc.kind === 'block' ? 2.0 : 1.8}
                  strokeDasharray={arc.kind === 'block' ? '5 4' : undefined}
                  strokeLinecap="round"
                  className={arc.kind === 'steal' ? 'vfx-svg-bezier-arc' : 'vfx-svg-combat-arc'}
                />
                <polygon
                  points="0,-4.5 9,0 0,4.5"
                  fill={arrowColor}
                  transform={`translate(${arc.endX.toFixed(1)}, ${arc.endY.toFixed(1)}) rotate(${arc.angleDeg.toFixed(1)})`}
                />
              </g>
            );
          })}
        </svg>
      )}

      {/* Center-stage restrained SVG mechanic burst (skipped when a live DOM Steal arc is active) */}
      {featuredBurst && !hasLiveStealArc && (
        <div
          key={featuredBurst.id}
          data-testid="vfx-burst"
          data-vfx-kind={featuredBurst.kind}
          className="vfx-burst-stage absolute left-1/2 top-[40%] -translate-x-1/2 -translate-y-1/2 flex flex-col items-center justify-center"
        >
          <MechanicBurstSvg event={featuredBurst} />
        </div>
      )}

      {/* DOM-anchored floating life-change pills positioned over exact player life badges */}
      {anchoredLifeEntries.map(([playerId, entry], idx) => {
        const pt = anchoredLifeCoords[playerId];
        const playerName =
          gameState.players.find((p) => p.id === playerId)?.name ?? playerId;
        const isGain = entry.delta > 0;
        const signText = isGain ? `+${entry.delta}` : `${entry.delta}`;
        const scatterX = ((idx % 3) - 1) * 14;

        return (
          <div
            key={entry.id}
            data-testid="vfx-life-delta"
            data-player-id={playerId}
            data-anchored="true"
            className="vfx-life-pill absolute -translate-x-1/2 -translate-y-1/2 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold shadow-lg backdrop-blur-sm"
            style={{
              left: `${pt.x + scatterX}px`,
              top: `${Math.max(24, pt.y - 18)}px`,
              backgroundColor: isGain
                ? 'rgba(12, 28, 22, 0.94)'
                : 'rgba(30, 14, 18, 0.94)',
              border: `1px solid ${
                isGain ? 'rgba(52, 211, 153, 0.5)' : 'rgba(248, 113, 113, 0.5)'
              }`,
              color: isGain ? '#34d399' : '#f87171',
            }}
          >
            <span className="font-mono text-sm font-bold">{signText}</span>
            <span className="text-[11px] font-medium text-[#edf1f7]/85">{playerName}</span>
          </div>
        );
      })}

      {/* Fallback centered floating life-change pills (when seat anchor is not mounted) */}
      {fallbackLifeEntries.length > 0 && (
        <div className="absolute left-1/2 top-[22%] -translate-x-1/2 flex flex-wrap items-center justify-center gap-2.5">
          {fallbackLifeEntries.map(([playerId, entry]) => {
            const playerName =
              gameState.players.find((p) => p.id === playerId)?.name ?? playerId;
            const isGain = entry.delta > 0;
            const signText = isGain ? `+${entry.delta}` : `${entry.delta}`;

            return (
              <div
                key={entry.id}
                data-testid="vfx-life-delta"
                data-player-id={playerId}
                className="vfx-life-pill inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold shadow-lg backdrop-blur-sm"
                style={{
                  backgroundColor: isGain
                    ? 'rgba(12, 28, 22, 0.92)'
                    : 'rgba(30, 14, 18, 0.92)',
                  border: `1px solid ${
                    isGain ? 'rgba(52, 211, 153, 0.48)' : 'rgba(248, 113, 113, 0.48)'
                  }`,
                  color: isGain ? '#34d399' : '#f87171',
                }}
              >
                <span className="font-mono text-sm font-bold">{signText}</span>
                <span className="text-[11px] font-medium text-[#edf1f7]/85">
                  {playerName}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* Restrained mechanic event ribbon (top-right of playmat, clear of RightSidebar Stack) */}
      {visibleBanners.length > 0 && (
        <div className="absolute right-3 top-3 flex w-72 max-w-[calc(100%-1.5rem)] flex-col gap-1.5">
          {visibleBanners.map((event) => {
            const theme = EVENT_THEMES[event.kind];

            return (
              <div
                key={event.id}
                data-testid="vfx-event-banner"
                data-vfx-kind={event.kind}
                className="vfx-banner flex items-start gap-2.5 rounded-lg px-3 py-2 shadow-lg backdrop-blur-sm"
                style={{
                  backgroundColor: theme.bg,
                  border: `1px solid ${theme.border}`,
                  borderLeft: `3px solid ${theme.accent}`,
                  boxShadow: `0 8px 20px -8px rgba(0, 0, 0, 0.72), 0 0 14px -4px ${theme.glow}`,
                }}
              >
                <div className="mt-0.5">
                  <EventMiniIcon kind={event.kind} color={theme.accent} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-semibold text-[#edf1f7]">
                      {event.label}
                    </span>
                    <span
                      className="shrink-0 text-[10px] font-medium uppercase tracking-wider"
                      style={{ color: theme.accent }}
                    >
                      {theme.tag}
                    </span>
                  </div>
                  {event.detail && (
                    <p className="mt-0.5 truncate text-[11px] text-[#a4b0c3]">
                      {event.detail}
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
