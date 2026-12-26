import React, { useCallback, useEffect, useRef, useState } from 'react';
import { GripHorizontal, GripVertical } from 'lucide-react';
import { clampNumber } from './panelLayout';

export interface ResizeHandleProps {
  /** 'horizontal' = top/bottom divider (row-resize); 'vertical' = left/right divider (col-resize). */
  orientation: 'horizontal' | 'vertical';
  /** Accessible name for `role="separator"`. */
  label: string;
  /** Descriptive hover tooltip (reset instructions are appended automatically). */
  title?: string;
  /** Current value reported to assistive tech & used as keyboard baseline. */
  value: number;
  min: number;
  max: number;
  /**
   * Drag & keyboard direction multiplier:
   *  1 = dragging right/down increases value;
   * -1 = dragging left/up increases value.
   */
  direction?: 1 | -1;
  /** Optional lazy reader for the starting dimension (useful when `value === 0` auto-fit). */
  getStartValue?: () => number;
  /** Optional pixel-delta-to-value converter (e.g. percentage splitters). */
  pixelsToDelta?: (deltaPx: number) => number;
  /** Keyboard Arrow step (default 12). */
  step?: number;
  /** Keyboard Shift+Arrow step (default 24). */
  largeStep?: number;
  /** Unit suffix for `aria-valuetext` (default `'px'`). */
  unit?: string;
  /** Live update during drag (or keyboard nudge). */
  onChange: (nextValue: number) => void;
  /** Final commit called on mouseup/touchend/keyboard change so callers can persist without thrashing storage. */
  onCommit?: (finalValue: number) => void;
  /** Called on double-click or pressing Home to reset this panel back to its default. */
  onReset: () => void;
  /** Optional notification when drag begins/ends (e.g. to apply `select-none` on tabletop canvas). */
  onDragStateChange?: (dragging: boolean) => void;
  /** Visual geometry preset. */
  variant?: 'bar' | 'edge-left' | 'edge-top' | 'subtle-bar';
  /** Extra Tailwind/utility classes (e.g. `lg:order-2` or border tweaks). */
  className?: string;
  /** Optional `data-testid` for targeted tests. */
  testId?: string;
}

export function ResizeHandle({
  orientation,
  label,
  title,
  value,
  min,
  max,
  direction = 1,
  getStartValue,
  pixelsToDelta,
  step = 12,
  largeStep = 24,
  unit = 'px',
  onChange,
  onCommit,
  onReset,
  onDragStateChange,
  variant = 'bar',
  className = '',
  testId,
}: ResizeHandleProps): React.JSX.Element {
  const [dragging, setDragging] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);
  const lastTouchAtRef = useRef(0);
  const onChangeRef = useRef(onChange);
  const onCommitRef = useRef(onCommit);
  const onDragStateChangeRef = useRef(onDragStateChange);
  const pixelsToDeltaRef = useRef(pixelsToDelta);
  onChangeRef.current = onChange;
  onCommitRef.current = onCommit;
  onDragStateChangeRef.current = onDragStateChange;
  pixelsToDeltaRef.current = pixelsToDelta;

  useEffect(() => {
    return () => {
      if (cleanupRef.current) {
        cleanupRef.current();
        cleanupRef.current = null;
        onDragStateChangeRef.current?.(false);
      }
    };
  }, []);

  const resolveStartValue = useCallback((): number => {
    const raw = getStartValue ? getStartValue() : value;
    return clampNumber(raw, min, max);
  }, [getStartValue, max, min, value]);

  const computeNext = useCallback(
    (startVal: number, deltaPx: number): number => {
      const scaledDelta = pixelsToDeltaRef.current ? pixelsToDeltaRef.current(deltaPx) : deltaPx;
      return clampNumber(startVal + scaledDelta * direction, min, max);
    },
    [direction, max, min],
  );

  const handleMouseDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      // Suppress browser-synthesized mouse events immediately following touch interaction
      if (Date.now() - lastTouchAtRef.current < 800) return;
      e.preventDefault();
      e.stopPropagation();

      // Clear any orphaned drag before starting a fresh one
      cleanupRef.current?.();

      const startPos = orientation === 'vertical' ? e.clientX : e.clientY;
      const startVal = resolveStartValue();
      let latestVal = startVal;
      let didMove = false;

      setDragging(true);
      onDragStateChangeRef.current?.(true);

      const handleMouseMove = (moveEvent: MouseEvent) => {
        const currentPos = orientation === 'vertical' ? moveEvent.clientX : moveEvent.clientY;
        const deltaPx = currentPos - startPos;
        if (deltaPx !== 0) {
          didMove = true;
        }
        if (!didMove) return;
        const nextVal = computeNext(startVal, deltaPx);
        latestVal = nextVal;
        onChangeRef.current(nextVal);
      };

      const finishDrag = () => {
        cleanup();
        setDragging(false);
        onDragStateChangeRef.current?.(false);
        if (didMove) {
          onCommitRef.current?.(latestVal);
        }
      };

      const cleanup = () => {
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', finishDrag);
        window.removeEventListener('blur', finishDrag);
        cleanupRef.current = null;
      };

      cleanupRef.current = cleanup;
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', finishDrag);
      window.addEventListener('blur', finishDrag);
    },
    [computeNext, orientation, resolveStartValue],
  );

  const handleTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (e.touches.length !== 1) return;
      lastTouchAtRef.current = Date.now();
      e.stopPropagation();

      cleanupRef.current?.();

      const touch = e.touches[0];
      const startPos = orientation === 'vertical' ? touch.clientX : touch.clientY;
      const startVal = resolveStartValue();
      let latestVal = startVal;
      let didMove = false;

      setDragging(true);
      onDragStateChangeRef.current?.(true);

      const handleTouchMove = (moveEvent: TouchEvent) => {
        const moveTouch = moveEvent.touches[0];
        if (!moveTouch) return;
        if (moveEvent.cancelable) {
          moveEvent.preventDefault();
        }
        const currentPos = orientation === 'vertical' ? moveTouch.clientX : moveTouch.clientY;
        const deltaPx = currentPos - startPos;
        if (deltaPx !== 0) {
          didMove = true;
        }
        if (!didMove) return;
        const nextVal = computeNext(startVal, deltaPx);
        latestVal = nextVal;
        onChangeRef.current(nextVal);
      };

      const finishTouch = () => {
        lastTouchAtRef.current = Date.now();
        cleanup();
        setDragging(false);
        onDragStateChangeRef.current?.(false);
        if (didMove) {
          onCommitRef.current?.(latestVal);
        }
      };

      const cleanup = () => {
        window.removeEventListener('touchmove', handleTouchMove);
        window.removeEventListener('touchend', finishTouch);
        window.removeEventListener('touchcancel', finishTouch);
        cleanupRef.current = null;
      };

      cleanupRef.current = cleanup;
      window.addEventListener('touchmove', handleTouchMove, { passive: false });
      window.addEventListener('touchend', finishTouch);
      window.addEventListener('touchcancel', finishTouch);
    },
    [computeNext, orientation, resolveStartValue],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'Home') {
        e.preventDefault();
        e.stopPropagation();
        onReset();
        return;
      }

      const isVertical = orientation === 'vertical';
      const isDecreaseKey = isVertical ? e.key === 'ArrowLeft' : e.key === 'ArrowUp';
      const isIncreaseKey = isVertical ? e.key === 'ArrowRight' : e.key === 'ArrowDown';
      if (!isDecreaseKey && !isIncreaseKey) return;

      e.preventDefault();
      e.stopPropagation();

      const stepSize = e.shiftKey ? largeStep : step;
      const moveDir = isIncreaseKey ? 1 : -1;
      const baseVal = resolveStartValue();
      const nextVal = clampNumber(baseVal + moveDir * stepSize * direction, min, max);
      onChangeRef.current(nextVal);
      onCommitRef.current?.(nextVal);
    },
    [direction, largeStep, max, min, onReset, orientation, resolveStartValue, step],
  );

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      onReset();
    },
    [onReset],
  );

  const isVertical = orientation === 'vertical';
  const baseTitle = title ?? label;
  const fullTitle = baseTitle.toLowerCase().includes('double-click')
    ? baseTitle
    : `${baseTitle} (double-click or press Home to reset)`;

  const variantClasses = (() => {
    if (variant === 'edge-left') {
      return 'absolute inset-y-0 left-0 w-2 z-30 cursor-col-resize';
    }
    if (variant === 'edge-top') {
      return 'absolute inset-x-0 top-0 h-2 -mt-1 z-30 cursor-row-resize';
    }
    if (variant === 'subtle-bar') {
      return isVertical
        ? 'relative w-2 shrink-0 cursor-col-resize rounded-sm'
        : 'relative h-2 shrink-0 cursor-row-resize rounded-sm';
    }
    return isVertical
      ? 'relative w-2 shrink-0 cursor-col-resize mtg-sidebar-splitter border-x'
      : 'relative h-2 shrink-0 cursor-row-resize mtg-sidebar-splitter border-y';
  })();

  const ariaValueNow = value > 0 ? clampNumber(value, min, max) : min;

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation={orientation}
      aria-label={label}
      aria-valuenow={ariaValueNow}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={value === 0 ? 'Auto' : `${ariaValueNow}${unit}`}
      data-testid={testId}
      data-dragging={dragging ? 'true' : 'false'}
      data-resize-orientation={orientation}
      title={fullTitle}
      onMouseDown={handleMouseDown}
      onTouchStart={handleTouchStart}
      onKeyDown={handleKeyDown}
      onDoubleClick={handleDoubleClick}
      className={`hidden lg:flex items-center justify-center group select-none touch-none mtg-resize-handle focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-hover)] transition-colors ${variantClasses} ${className}`}
    >
      {isVertical ? (
        <GripVertical
          aria-hidden="true"
          className={`w-2.5 h-4 transition-opacity mtg-resize-grip ${
            variant === 'edge-left'
              ? dragging
                ? 'opacity-100'
                : 'opacity-0 group-hover:opacity-90 group-focus-visible:opacity-90'
              : dragging
                ? 'opacity-100'
                : 'opacity-55 group-hover:opacity-100 group-focus-visible:opacity-100'
          }`}
        />
      ) : (
        <GripHorizontal
          aria-hidden="true"
          className={`w-4 h-2.5 transition-opacity mtg-resize-grip ${
            variant === 'edge-top'
              ? dragging
                ? 'opacity-100'
                : 'opacity-0 group-hover:opacity-90 group-focus-visible:opacity-90'
              : dragging
                ? 'opacity-100'
                : 'opacity-55 group-hover:opacity-100 group-focus-visible:opacity-100'
          }`}
        />
      )}
    </div>
  );
}
