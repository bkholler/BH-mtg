import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Pin, PinOff, Trash2 } from 'lucide-react';
import type { TableArrow, TableArrowAnchor } from '@/types';

interface Point {
  x: number;
  y: number;
}

export interface TableArrowPreview {
  from: TableArrowAnchor;
  toPoint: Point;
  color: string;
  label?: string;
}

export interface TableArrowsOverlayProps {
  arrows: TableArrow[];
  preview?: TableArrowPreview | null;
  pinNewArrows: boolean;
  readOnly?: boolean;
  onTogglePinNewArrows: () => void;
  onRemoveArrow: (arrowId: string) => void;
  onClearAll: () => void;
}

interface ResolvedArrowGeometry {
  arrow: TableArrow;
  from: Point;
  to: Point;
  ctrl: Point;
  mid: Point;
  d: string;
  angleDeg: number;
  opacity: number;
}

const FADE_WINDOW_MS = 2_200;

function escapeCssAttr(value: string): string {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replace(/["\\]/g, '\\$&');
}

function getElementCenter(el: HTMLElement | null, layerRect: DOMRect): Point | null {
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  return {
    x: rect.left + rect.width / 2 - layerRect.left,
    y: rect.top + rect.height / 2 - layerRect.top,
  };
}

/**
 * Resolve the live DOM anchor center for a card, stack item, or player header
 * relative to the overlay layer bounding box.
 */
export function resolveTableArrowAnchorPoint(
  anchor: TableArrowAnchor,
  layerRect: DOMRect
): Point | null {
  if (typeof document === 'undefined') return null;
  const escaped = escapeCssAttr(anchor.id);

  if (anchor.kind === 'card') {
    const el =
      document.querySelector<HTMLElement>(`[data-card-id="${escaped}"]`) ??
      document.querySelector<HTMLElement>(`[data-vfx-card="${escaped}"]`);
    return getElementCenter(el, layerRect);
  }

  if (anchor.kind === 'stack') {
    const el =
      document.querySelector<HTMLElement>(`[data-stack-id="${escaped}"]`) ??
      document.querySelector<HTMLElement>(`[data-card-id="${escaped}"]`);
    return getElementCenter(el, layerRect);
  }

  // Player seat header anchor (skip transient VFX life-delta pills)
  const preferred = document.querySelector<HTMLElement>(`[data-arrow-player="${escaped}"]`);
  if (preferred) {
    const pt = getElementCenter(preferred, layerRect);
    if (pt) return pt;
  }

  const playerCandidates = document.querySelectorAll<HTMLElement>(`[data-player-id="${escaped}"]`);
  for (const el of playerCandidates) {
    if (el.getAttribute('data-testid') === 'vfx-life-delta') continue;
    const pt = getElementCenter(el, layerRect);
    if (pt) return pt;
  }

  const vfxFallback = document.querySelector<HTMLElement>(`[data-vfx-player="${escaped}"]`);
  return getElementCenter(vfxFallback, layerRect);
}

function computeQuadraticCurve(from: Point, to: Point): {
  ctrl: Point;
  mid: Point;
  d: string;
  angleDeg: number;
} {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy);
  const arch = Math.min(Math.max(dist * 0.2, 26), 96);
  // Subtle perpendicular offset so overlapping horizontal/vertical arrows curve gracefully
  const midX = (from.x + to.x) / 2;
  const midY = (from.y + to.y) / 2;
  const ctrl: Point = {
    x: midX,
    y: midY - arch,
  };
  // Exact quadratic Bézier midpoint at t = 0.5
  const mid: Point = {
    x: 0.25 * from.x + 0.5 * ctrl.x + 0.25 * to.x,
    y: 0.25 * from.y + 0.5 * ctrl.y + 0.25 * to.y,
  };
  const d = `M ${from.x.toFixed(1)} ${from.y.toFixed(1)} Q ${ctrl.x.toFixed(1)} ${ctrl.y.toFixed(1)} ${to.x.toFixed(1)} ${to.y.toFixed(1)}`;
  const angleDeg = (Math.atan2(to.y - ctrl.y, to.x - ctrl.x) * 180) / Math.PI;
  return { ctrl, mid, d, angleDeg };
}

/**
 * Cockatrice-style pointing & politics curved SVG arrow overlay.
 *
 * - Container is `pointer-events: none` so normal clicks/drags pass right through.
 * - Individual arrows & the compact floating Clear/Pin badge opt into `pointer-events: auto`.
 * - Tracks live DOM `[data-card-id]`, `[data-stack-id]`, and `[data-player-id]` rects via
 *   ResizeObserver, window resize, and scroll listeners.
 */
export function TableArrowsOverlay({
  arrows,
  preview = null,
  pinNewArrows,
  readOnly = false,
  onTogglePinNewArrows,
  onRemoveArrow,
  onClearAll,
}: TableArrowsOverlayProps): React.JSX.Element | null {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [resolved, setResolved] = useState<ResolvedArrowGeometry[]>([]);
  const [previewGeom, setPreviewGeom] = useState<{
    d: string;
    from: Point;
    to: Point;
    mid: Point;
    angleDeg: number;
    color: string;
    label?: string;
  } | null>(null);

  const visibleArrows = arrows.filter(
    (a) => Boolean(a.pinned) || typeof a.expiresAt !== 'number' || a.expiresAt > nowMs
  );

  // Tick periodically ONLY while non-pinned arrows have not yet expired so the interval stops cleanly after expiry
  const hasActiveExpiring = arrows.some(
    (a) => !a.pinned && typeof a.expiresAt === 'number' && a.expiresAt > nowMs
  );
  useEffect(() => {
    if (!hasActiveExpiring) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 350);
    return () => window.clearInterval(timer);
  }, [hasActiveExpiring]);

  const recomputeGeometry = useCallback(() => {
    const layerEl = layerRef.current;
    if (!layerEl) return;
    const layerRect = layerEl.getBoundingClientRect();
    const now = Date.now();

    const nextResolved: ResolvedArrowGeometry[] = [];
    for (const arrow of arrows) {
      if (!arrow.pinned && typeof arrow.expiresAt === 'number' && arrow.expiresAt <= now) {
        continue;
      }
      const from = resolveTableArrowAnchorPoint(arrow.from, layerRect);
      const to = resolveTableArrowAnchorPoint(arrow.to, layerRect);
      if (!from || !to) continue;

      const { ctrl, mid, d, angleDeg } = computeQuadraticCurve(from, to);
      let opacity = 0.94;
      if (!arrow.pinned && typeof arrow.expiresAt === 'number') {
        const remaining = arrow.expiresAt - now;
        if (remaining < FADE_WINDOW_MS) {
          opacity = Math.max(0.18, Math.min(0.94, (remaining / FADE_WINDOW_MS) * 0.94));
        }
      }
      nextResolved.push({ arrow, from, to, ctrl, mid, d, angleDeg, opacity });
    }
    setResolved(nextResolved);

    if (preview) {
      const fromPt = resolveTableArrowAnchorPoint(preview.from, layerRect);
      if (fromPt) {
        const toPt: Point = {
          x: preview.toPoint.x - layerRect.left,
          y: preview.toPoint.y - layerRect.top,
        };
        const { mid, d, angleDeg } = computeQuadraticCurve(fromPt, toPt);
        setPreviewGeom({
          d,
          from: fromPt,
          to: toPt,
          mid,
          angleDeg,
          color: preview.color,
          label: preview.label,
        });
      } else {
        setPreviewGeom(null);
      }
    } else {
      setPreviewGeom(null);
    }
  }, [arrows, preview]);

  useLayoutEffect(() => {
    recomputeGeometry();
  }, [recomputeGeometry, nowMs]);

  // Keep arrows locked to cards/players during scroll, resize, or layout changes
  useEffect(() => {
    if (visibleArrows.length === 0 && !preview) return;

    let rafId: number | null = null;
    const schedule = () => {
      if (rafId !== null) return;
      if (typeof window.requestAnimationFrame === 'function') {
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          recomputeGeometry();
        });
      } else {
        recomputeGeometry();
      }
    };

    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && layerRef.current) {
      ro = new ResizeObserver(schedule);
      ro.observe(layerRef.current);
      const parentEl = layerRef.current.parentElement;
      if (parentEl) {
        ro.observe(parentEl);
        const mainEl = parentEl.querySelector('main');
        if (mainEl) ro.observe(mainEl);
        const sidebarEl = parentEl.querySelector('aside');
        if (sidebarEl) ro.observe(sidebarEl);
      }
    }

    let mo: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined' && layerRef.current?.parentElement) {
      mo = new MutationObserver(schedule);
      mo.observe(layerRef.current.parentElement, { childList: true });
    }

    return () => {
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
      ro?.disconnect();
      mo?.disconnect();
      if (rafId !== null && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [visibleArrows.length, preview, recomputeGeometry]);

  const hasVisibleArrows = visibleArrows.length > 0;
  if (!hasVisibleArrows && !preview) {
    return null;
  }

  return (
    <div
      ref={layerRef}
      data-testid="table-arrows-overlay"
      className="pointer-events-none fixed inset-0 z-[25] overflow-visible"
      aria-label="Table pointing arrows"
    >
      <svg
        className="absolute inset-0 h-full w-full overflow-visible"
        data-testid="table-arrows-svg"
        aria-hidden={resolved.length === 0 && !previewGeom}
      >
        {/* Active synced / local politics arrows */}
        {resolved.map(({ arrow, from, to, mid, d, angleDeg, opacity }) => {
          const pillText = arrow.label ? `${arrow.authorName}: ${arrow.label}` : arrow.authorName;
          return (
            <g
              key={arrow.id}
              data-testid={`table-arrow-${arrow.id}`}
              data-arrow-id={arrow.id}
              style={{ opacity, transition: 'opacity 300ms linear' }}
            >
              {/* Wide invisible hit target so clicking an arrow removes it effortlessly (disabled in read-only spectator mode) */}
              <path
                d={d}
                fill="none"
                stroke="transparent"
                strokeWidth={18}
                className={readOnly ? 'pointer-events-none' : 'pointer-events-auto cursor-pointer'}
                onClick={
                  readOnly
                    ? undefined
                    : (e) => {
                        e.stopPropagation();
                        onRemoveArrow(arrow.id);
                      }
                }
              >
                <title>{readOnly ? pillText : `${pillText} — click to remove arrow`}</title>
              </path>

              {/* Subtle dark halo for crisp contrast over art & rustic wood */}
              <path
                d={d}
                fill="none"
                stroke="rgba(8, 10, 14, 0.72)"
                strokeWidth={6}
                strokeLinecap="round"
                className="pointer-events-none"
              />

              {/* Primary colored curved shaft */}
              <path
                d={d}
                fill="none"
                stroke={arrow.color}
                strokeWidth={3}
                strokeLinecap="round"
                strokeDasharray={arrow.pinned ? undefined : '10 4'}
                className="pointer-events-none"
              />

              {/* Origin anchor dot */}
              <circle
                cx={from.x}
                cy={from.y}
                r={4.5}
                fill={arrow.color}
                stroke="#0c0e12"
                strokeWidth={1.5}
                className="pointer-events-none"
              />

              {/* Arrowhead polygon oriented along curve end tangent */}
              <polygon
                points="-2,-6.5 11,0 -2,6.5"
                fill={arrow.color}
                stroke="#0c0e12"
                strokeWidth={1.2}
                strokeLinejoin="round"
                transform={`translate(${to.x.toFixed(1)}, ${to.y.toFixed(1)}) rotate(${angleDeg.toFixed(1)})`}
                className="pointer-events-none"
              />

              {/* Subtle clickable author/politics label pill near curve midpoint */}
              <foreignObject
                x={mid.x - 76}
                y={mid.y - 13}
                width={152}
                height={26}
                className="overflow-visible pointer-events-none"
              >
                <div className="flex items-center justify-center w-full h-full">
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={
                      readOnly
                        ? undefined
                        : (e) => {
                            e.stopPropagation();
                            onRemoveArrow(arrow.id);
                          }
                    }
                    className={`${readOnly ? 'pointer-events-none' : 'pointer-events-auto cursor-pointer hover:brightness-115'} inline-flex items-center gap-1 max-w-[148px] truncate rounded-full px-2 py-0.5 text-[10px] font-semibold shadow-md`}
                    style={{
                      backgroundColor: 'rgba(12, 14, 18, 0.9)',
                      color: arrow.color,
                      border: `1px solid ${arrow.color}`,
                    }}
                    title={readOnly ? pillText : 'Click to remove arrow'}
                  >
                    {arrow.pinned && <span aria-hidden="true">📌</span>}
                    <span className="truncate">{pillText}</span>
                  </button>
                </div>
              </foreignObject>
            </g>
          );
        })}

        {/* Live Shift+Drag preview arrow */}
        {previewGeom && (
          <g data-testid="table-arrow-preview" className="pointer-events-none">
            <path
              d={previewGeom.d}
              fill="none"
              stroke="rgba(8, 10, 14, 0.65)"
              strokeWidth={5.5}
              strokeLinecap="round"
            />
            <path
              d={previewGeom.d}
              fill="none"
              stroke={previewGeom.color}
              strokeWidth={2.75}
              strokeDasharray="6 4"
              strokeLinecap="round"
            />
            <circle
              cx={previewGeom.from.x}
              cy={previewGeom.from.y}
              r={4.5}
              fill={previewGeom.color}
              stroke="#0c0e12"
              strokeWidth={1.4}
            />
            <polygon
              points="-2,-6 10,0 -2,6"
              fill={previewGeom.color}
              stroke="#0c0e12"
              strokeWidth={1.2}
              transform={`translate(${previewGeom.to.x.toFixed(1)}, ${previewGeom.to.y.toFixed(1)}) rotate(${previewGeom.angleDeg.toFixed(1)})`}
            />
          </g>
        )}
      </svg>

      {/* Compact floating Clear Arrows & Pin toggle badge (hidden for read-only spectators) */}
      {hasVisibleArrows && !readOnly && (
        <div
          data-testid="table-arrows-controls"
          className="pointer-events-auto fixed bottom-[168px] lg:bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-2.5 lg:left-3 z-[26] inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold shadow-xl backdrop-blur-md"
          style={{
            backgroundColor: 'rgba(15, 19, 27, 0.94)',
            borderColor: 'var(--border-strong)',
            color: 'var(--text-primary)',
          }}
        >
          <button
            type="button"
            onClick={onTogglePinNewArrows}
            aria-pressed={pinNewArrows}
            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium cursor-pointer hover:bg-white/10"
            style={{
              color: pinNewArrows ? 'var(--status-warning)' : 'var(--text-secondary)',
              backgroundColor: pinNewArrows ? 'rgba(251, 191, 36, 0.16)' : 'transparent',
            }}
            title={
              pinNewArrows
                ? 'New arrows stay pinned until cleared'
                : 'New arrows auto-fade after 12s (click to pin)'
            }
          >
            {pinNewArrows ? <Pin className="w-3 h-3" /> : <PinOff className="w-3 h-3" />}
            <span>{pinNewArrows ? 'Pinned' : '12s'}</span>
          </button>
          <span className="h-3 w-px" style={{ backgroundColor: 'var(--border-subtle)' }} />
          <button
            type="button"
            onClick={onClearAll}
            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold cursor-pointer hover:bg-white/10"
            style={{ color: 'var(--status-damage)' }}
            title="Clear all pointing arrows (Esc)"
          >
            <Trash2 className="w-3 h-3" />
            Clear Arrows ({visibleArrows.length})
          </button>
        </div>
      )}
    </div>
  );
}
