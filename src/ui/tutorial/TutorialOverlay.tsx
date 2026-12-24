import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  BarChart3,
  Check,
  ChevronLeft,
  ChevronRight,
  Eye,
  FlaskConical,
  Hand,
  HelpCircle,
  Keyboard,
  Layers,
  Lightbulb,
  PanelRight,
  Play,
  Settings,
  Sparkles,
  Swords,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import {
  TUTORIAL_TOURS,
  type TutorialStepIcon,
  type TutorialTourId,
} from './tutorialSteps';
import type { TutorialController } from './useTutorial';

export interface TutorialOverlayProps {
  controller: TutorialController;
  /** Suppress the first-time floating welcome prompt (e.g. during Mulligan or Victory overlays). */
  suppressPrompt?: boolean;
}

interface SpotlightRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

interface CardPosition {
  top: number;
  left: number;
  centered: boolean;
}

const VIEWPORT_PADDING = 10;
const SPOTLIGHT_PADDING = 6;
const CARD_GAP = 12;
const DEFAULT_CARD_WIDTH = 416;
const DEFAULT_CARD_HEIGHT = 340;

function renderStepIcon(icon: TutorialStepIcon): React.JSX.Element {
  const cls = 'w-4 h-4 shrink-0';
  switch (icon) {
    case 'play':
      return <Play className={cls} />;
    case 'layers':
      return <Layers className={cls} />;
    case 'flask':
      return <FlaskConical className={cls} />;
    case 'settings':
      return <Settings className={cls} />;
    case 'chart':
      return <BarChart3 className={cls} />;
    case 'help':
      return <HelpCircle className={cls} />;
    case 'priority':
      return <Zap className={cls} />;
    case 'hand':
      return <Hand className={cls} />;
    case 'swords':
      return <Swords className={cls} />;
    case 'eye':
      return <Eye className={cls} />;
    case 'panel':
      return <PanelRight className={cls} />;
    case 'wrench':
      return <Wrench className={cls} />;
    case 'keyboard':
      return <Keyboard className={cls} />;
  }
}

function clamp(val: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(val, max));
}

function findSpotlightRect(selectors?: string[]): SpotlightRect | null {
  if (!selectors || selectors.length === 0 || typeof document === 'undefined') {
    return null;
  }

  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;

  for (const selector of selectors) {
    let el: HTMLElement | null = null;
    try {
      el = document.querySelector<HTMLElement>(selector);
    } catch {
      el = null;
    }
    if (!el) continue;

    const raw = el.getBoundingClientRect();
    if (raw.width <= 0 || raw.height <= 0) continue;
    if (raw.right <= 0 || raw.left >= vw || raw.bottom <= 0 || raw.top >= vh) continue;

    // Clamp visible spotlight rectangle accurately inside viewport bounds (including narrow phones)
    const pad = vw < 640 ? 4 : SPOTLIGHT_PADDING;
    const left = clamp(raw.left - pad, 4, Math.max(4, vw - 16));
    const top = clamp(raw.top - pad, 4, Math.max(4, vh - 16));
    const right = clamp(raw.right + pad, Math.min(vw - 4, left + 12), vw - 4);
    const bottom = clamp(raw.bottom + pad, Math.min(vh - 4, top + 12), vh - 4);

    return {
      top,
      left,
      width: Math.max(0, right - left),
      height: Math.max(0, bottom - top),
    };
  }

  return null;
}

function computeCardPosition(
  rect: SpotlightRect | null,
  preferred: 'bottom' | 'top' | 'left' | 'right' | 'center' | undefined,
  cardWidth: number,
  cardHeight: number,
): CardPosition {
  const vw = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 800;

  const effectiveWidth = Math.min(cardWidth, Math.max(220, vw - VIEWPORT_PADDING * 2));
  const effectiveHeight = Math.min(cardHeight, Math.max(160, Math.floor(vh * 0.8)));

  const maxLeft = Math.max(VIEWPORT_PADDING, vw - effectiveWidth - VIEWPORT_PADDING);
  const maxTop = Math.max(VIEWPORT_PADDING, vh - effectiveHeight - VIEWPORT_PADDING);

  if (!rect || preferred === 'center') {
    return {
      top: clamp(Math.round((vh - effectiveHeight) / 2), VIEWPORT_PADDING, maxTop),
      left: clamp(Math.round((vw - effectiveWidth) / 2), VIEWPORT_PADDING, maxLeft),
      centered: true,
    };
  }

  const targetCenterX = rect.left + rect.width / 2;
  const targetCenterY = rect.top + rect.height / 2;

  const fitsBottom = rect.top + rect.height + CARD_GAP + effectiveHeight <= vh - VIEWPORT_PADDING;
  const fitsTop = rect.top - CARD_GAP - effectiveHeight >= VIEWPORT_PADDING;
  const fitsLeft = rect.left - CARD_GAP - effectiveWidth >= VIEWPORT_PADDING;
  const fitsRight = rect.left + rect.width + CARD_GAP + effectiveWidth <= vw - VIEWPORT_PADDING;

  const order: Array<'bottom' | 'top' | 'left' | 'right'> = [
    preferred ?? 'bottom',
    'bottom',
    'top',
    'left',
    'right',
  ].filter((side, idx, arr) => arr.indexOf(side) === idx) as Array<
    'bottom' | 'top' | 'left' | 'right'
  >;

  for (const side of order) {
    if (side === 'bottom' && fitsBottom) {
      return {
        top: clamp(Math.round(rect.top + rect.height + CARD_GAP), VIEWPORT_PADDING, maxTop),
        left: clamp(Math.round(targetCenterX - effectiveWidth / 2), VIEWPORT_PADDING, maxLeft),
        centered: false,
      };
    }
    if (side === 'top' && fitsTop) {
      return {
        top: clamp(Math.round(rect.top - CARD_GAP - effectiveHeight), VIEWPORT_PADDING, maxTop),
        left: clamp(Math.round(targetCenterX - effectiveWidth / 2), VIEWPORT_PADDING, maxLeft),
        centered: false,
      };
    }
    if (side === 'left' && fitsLeft) {
      return {
        top: clamp(Math.round(targetCenterY - effectiveHeight / 2), VIEWPORT_PADDING, maxTop),
        left: clamp(Math.round(rect.left - CARD_GAP - effectiveWidth), VIEWPORT_PADDING, maxLeft),
        centered: false,
      };
    }
    if (side === 'right' && fitsRight) {
      return {
        top: clamp(Math.round(targetCenterY - effectiveHeight / 2), VIEWPORT_PADDING, maxTop),
        left: clamp(Math.round(rect.left + rect.width + CARD_GAP), VIEWPORT_PADDING, maxLeft),
        centered: false,
      };
    }
  }

  // Fallback for very large targets (or small viewports): center gracefully without clipping
  return {
    top: clamp(Math.round((vh - effectiveHeight) / 2), VIEWPORT_PADDING, maxTop),
    left: clamp(Math.round((vw - effectiveWidth) / 2), VIEWPORT_PADDING, maxLeft),
    centered: true,
  };
}

export function TutorialOverlay({
  controller,
  suppressPrompt = false,
}: TutorialOverlayProps): React.JSX.Element | null {
  const {
    defaultTourId,
    activeTourId,
    isOpen,
    stepIndex,
    steps,
    currentStep,
    totalSteps,
    showPrompt,
    startFromPrompt,
    dismissPrompt,
    switchTour,
    nextStep,
    prevStep,
    goToStep,
    skipTour,
    completeTour,
    closeTour,
  } = controller;

  const cardRef = useRef<HTMLDivElement | null>(null);
  const [spotlightRect, setSpotlightRect] = useState<SpotlightRect | null>(null);
  const [cardPos, setCardPos] = useState<CardPosition>(() =>
    computeCardPosition(null, 'center', DEFAULT_CARD_WIDTH, DEFAULT_CARD_HEIGHT),
  );

  const recalculatePosition = useCallback(() => {
    if (!isOpen) return;
    const rect = findSpotlightRect(currentStep.targetSelectors);
    setSpotlightRect(rect);

    const vw = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 800;
    const maxCardWidth = Math.max(220, vw - VIEWPORT_PADDING * 2);
    const maxCardHeight = Math.max(160, Math.floor(vh * 0.8));
    const measuredWidth = Math.min(cardRef.current?.offsetWidth || DEFAULT_CARD_WIDTH, maxCardWidth);
    const measuredHeight = Math.min(cardRef.current?.offsetHeight || DEFAULT_CARD_HEIGHT, maxCardHeight);
    setCardPos(computeCardPosition(rect, currentStep.preferredPlacement, measuredWidth, measuredHeight));
  }, [currentStep, isOpen]);

  useLayoutEffect(() => {
    if (!isOpen) {
      setSpotlightRect(null);
      return;
    }
    recalculatePosition();
    const frame = window.requestAnimationFrame(recalculatePosition);
    window.addEventListener('resize', recalculatePosition);
    window.addEventListener('scroll', recalculatePosition, true);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', recalculatePosition);
      window.removeEventListener('scroll', recalculatePosition, true);
    };
  }, [isOpen, recalculatePosition]);

  // Focus the dialog card cleanly when the tour opens so keyboard navigation works immediately
  useEffect(() => {
    if (isOpen) {
      cardRef.current?.focus({ preventScroll: true });
    }
  }, [isOpen]);

  // Keyboard navigation while guided tour is open (ArrowRight / ArrowLeft / Escape)
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTextInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (isTextInput) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeTour();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        if (stepIndex < totalSteps - 1) {
          nextStep();
        }
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        if (stepIndex > 0) {
          prevStep();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [closeTour, isOpen, nextStep, prevStep, stepIndex, totalSteps]);

  // 1. Friendly, non-blocking first-time welcome toast (never hijacks clicks or modals)
  if (!isOpen && showPrompt && !suppressPrompt) {
    const welcomeMeta = TUTORIAL_TOURS[defaultTourId];
    return (
      <div
        role="region"
        aria-label="Interactive Guide Prompt"
        data-testid="tutorial-welcome-prompt"
        className="fixed left-3 right-3 bottom-16 sm:left-auto sm:right-4 sm:bottom-4 z-[35] w-auto sm:w-[340px] max-w-[calc(100vw-1.5rem)] border p-3.5 shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          borderRadius: 'var(--radius-lg)',
          color: 'var(--text-primary)',
          boxShadow: '0 14px 36px rgba(0, 0, 0, 0.5)',
          marginBottom: 'env(safe-area-inset-bottom)',
        }}
      >
        <div className="flex items-start justify-between gap-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className="w-7 h-7 flex items-center justify-center border shrink-0"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--accent-primary)',
                color: 'var(--accent-hover)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="text-xs font-semibold leading-tight">{welcomeMeta.welcomeTitle}</div>
              <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                {welcomeMeta.label} · {welcomeMeta.steps.length} quick steps
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={dismissPrompt}
            aria-label="Dismiss guide prompt"
            className="p-1 cursor-pointer transition-colors hover:brightness-125"
            style={{ color: 'var(--text-muted)', borderRadius: 'var(--radius-sm)' }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <p
          className="mt-2 text-[11px] leading-relaxed"
          style={{ color: 'var(--text-secondary)' }}
        >
          {welcomeMeta.welcomeDescription}
        </p>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={startFromPrompt}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] sm:min-h-0 text-xs font-semibold cursor-pointer transition-colors hover:brightness-110"
            style={{
              backgroundColor: 'var(--accent-primary)',
              color: '#ffffff',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <Play className="w-3 h-3" aria-hidden="true" />
            Start 1-Minute Tour
          </button>
          <button
            type="button"
            onClick={dismissPrompt}
            className="px-2.5 py-1.5 min-h-[36px] sm:min-h-0 text-[11px] font-medium border cursor-pointer transition-colors hover:brightness-110"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            Skip (Open anytime via ? Guide)
          </button>
        </div>
      </div>
    );
  }

  if (!isOpen) return null;

  const isFirstStep = stepIndex === 0;
  const isLastStep = stepIndex === totalSteps - 1;
  const tourIds: TutorialTourId[] = ['shell', 'table'];

  return (
    <div
      data-testid="tutorial-overlay"
      data-active-tour={activeTourId}
      data-spotlight-active={spotlightRect ? 'true' : 'false'}
      className="fixed inset-0 z-[80]"
    >
      {/* Clickable backdrop (dimmed directly when centered; spotlight cutout handles dimming when targeting) */}
      <div
        aria-hidden="true"
        data-testid="tutorial-backdrop"
        onClick={closeTour}
        className="fixed inset-0"
        style={{
          backgroundColor: spotlightRect ? 'transparent' : 'rgba(7, 9, 13, 0.64)',
        }}
      />

      {/* Live DOM Target Spotlight Ring */}
      {spotlightRect && (
        <div
          aria-hidden="true"
          data-testid="tutorial-spotlight"
          className="fixed pointer-events-none"
          style={{
            top: `${spotlightRect.top}px`,
            left: `${spotlightRect.left}px`,
            width: `${spotlightRect.width}px`,
            height: `${spotlightRect.height}px`,
            borderRadius: 'var(--radius-md)',
            border: '2px solid var(--accent-hover)',
            boxShadow:
              '0 0 0 9999px rgba(7, 9, 13, 0.62), 0 0 0 4px var(--mtg-accent-soft-bg, rgba(59, 130, 246, 0.25)), 0 0 24px var(--mtg-accent-border, rgba(59, 130, 246, 0.35))',
            transition: 'top 180ms ease, left 180ms ease, width 180ms ease, height 180ms ease',
          }}
        />
      )}

      {/* Floating Pop-Up Walkthrough Card */}
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tutorial-step-title"
        aria-describedby="tutorial-step-subtitle"
        tabIndex={-1}
        data-testid="tutorial-card"
        data-centered={cardPos.centered ? 'true' : 'false'}
        onClick={(e) => e.stopPropagation()}
        className="fixed w-[416px] max-w-[calc(100vw-1.25rem)] max-h-[80dvh] overflow-y-auto border shadow-2xl flex flex-col outline-none"
        style={{
          top: `${cardPos.top}px`,
          left: `${cardPos.left}px`,
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          borderRadius: 'var(--radius-lg)',
          color: 'var(--text-primary)',
          boxShadow: '0 22px 48px rgba(0, 0, 0, 0.6)',
        }}
      >
        {/* Top Tour Switcher + Close */}
        <div
          className="sticky top-0 z-10 flex items-center justify-between gap-2 px-3 sm:px-4 py-2.5 border-b shrink-0"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div
            role="tablist"
            aria-label="Tutorial Tours"
            className="inline-flex items-center gap-1 p-0.5 border overflow-x-auto no-scrollbar [scrollbar-width:none] [&::-webkit-scrollbar]:hidden max-w-full"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            {tourIds.map((tid) => {
              const meta = TUTORIAL_TOURS[tid];
              const selected = activeTourId === tid;
              return (
                <button
                  key={tid}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => switchTour(tid)}
                  className="px-2 sm:px-2.5 py-1 min-h-[32px] sm:min-h-0 text-[11px] font-semibold cursor-pointer transition-colors whitespace-nowrap shrink-0"
                  style={{
                    backgroundColor: selected ? 'var(--bg-elevated)' : 'transparent',
                    color: selected ? 'var(--text-primary)' : 'var(--text-muted)',
                    border: `1px solid ${selected ? 'var(--accent-primary)' : 'transparent'}`,
                    borderRadius: 'var(--radius-sm)',
                  }}
                >
                  {meta.shortLabel} ({meta.steps.length})
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={closeTour}
            aria-label="Close tutorial"
            title="Close tutorial (Esc)"
            className="p-1.5 sm:p-1 min-h-[34px] min-w-[34px] sm:min-h-0 sm:min-w-0 flex items-center justify-center cursor-pointer transition-colors hover:brightness-125 shrink-0"
            style={{
              color: 'var(--text-muted)',
              borderRadius: 'var(--radius-sm)',
            }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Step Content */}
        <div className="px-3.5 sm:px-4 py-3 sm:py-3.5 space-y-3">
          <div className="flex items-start gap-3">
            <div
              className="w-9 h-9 flex items-center justify-center border shrink-0 mt-0.5"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--accent-primary)',
                color: 'var(--accent-hover)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              {renderStepIcon(currentStep.icon)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span
                  className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 border"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--accent-hover)',
                    fontFamily: 'var(--font-mono)',
                    borderRadius: 'var(--radius-sm)',
                  }}
                >
                  Step {stepIndex + 1} of {totalSteps}
                </span>
              </div>
              <h2
                id="tutorial-step-title"
                className="mt-1 text-sm font-semibold leading-snug"
                style={{ color: 'var(--text-primary)' }}
              >
                {currentStep.title}
              </h2>
              <p
                id="tutorial-step-subtitle"
                className="mt-0.5 text-xs leading-relaxed"
                style={{ color: 'var(--text-secondary)' }}
              >
                {currentStep.subtitle}
              </p>
            </div>
          </div>

          <ul className="space-y-2 text-xs leading-relaxed">
            {currentStep.bullets.map((bullet, idx) => (
              <li
                key={`${currentStep.id}-b-${idx}`}
                className="flex items-start gap-2"
                style={{ color: 'var(--text-secondary)' }}
              >
                <span
                  aria-hidden="true"
                  className="w-1.5 h-1.5 rounded-full mt-1.5 shrink-0"
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                />
                <span>
                  {bullet.label && (
                    <strong style={{ color: 'var(--text-primary)' }}>{bullet.label}: </strong>
                  )}
                  {bullet.text}
                </span>
              </li>
            ))}
          </ul>

          {currentStep.tip && (
            <div
              className="flex items-start gap-2 px-2.5 py-2 border text-[11px] leading-snug"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <Lightbulb
                className="w-3.5 h-3.5 shrink-0 mt-0.5"
                style={{ color: 'var(--status-warning)' }}
                aria-hidden="true"
              />
              <span>{currentStep.tip}</span>
            </div>
          )}
        </div>

        {/* Footer: Interactive Progress Dots + Navigation Controls */}
        <div
          className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2.5 border-t shrink-0"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          {/* Clickable Step Dots */}
          <div className="flex items-center gap-1.5" role="group" aria-label="Tutorial progress">
            {steps.map((step, idx) => {
              const active = idx === stepIndex;
              const visited = idx < stepIndex;
              return (
                <button
                  key={step.id}
                  type="button"
                  onClick={() => goToStep(idx)}
                  aria-label={`Go to step ${idx + 1}: ${step.title}`}
                  aria-current={active ? 'step' : undefined}
                  title={`${idx + 1}. ${step.title}`}
                  className="h-2 rounded-full cursor-pointer transition-all"
                  style={{
                    width: active ? '18px' : '8px',
                    backgroundColor: active
                      ? 'var(--accent-primary)'
                      : visited
                        ? 'var(--accent-hover)'
                        : 'var(--border-strong)',
                    opacity: active ? 1 : visited ? 0.7 : 0.55,
                  }}
                />
              );
            })}
          </div>

          {/* Back / Skip / Next / Done */}
          <div className="flex items-center gap-1.5">
            {!isLastStep && (
              <button
                type="button"
                onClick={skipTour}
                className="px-2 py-1 min-h-[34px] sm:min-h-0 text-[11px] font-medium cursor-pointer transition-colors hover:brightness-125"
                style={{
                  color: 'var(--text-muted)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                Skip
              </button>
            )}

            <button
              type="button"
              disabled={isFirstStep}
              onClick={prevStep}
              className="inline-flex items-center gap-1 px-2.5 py-1 min-h-[34px] sm:min-h-0 text-xs font-medium border cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors hover:brightness-110"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
              Back
            </button>

            {isLastStep ? (
              <button
                type="button"
                onClick={completeTour}
                className="inline-flex items-center gap-1 px-3 py-1 min-h-[34px] sm:min-h-0 text-xs font-semibold cursor-pointer transition-colors hover:brightness-110"
                style={{
                  backgroundColor: 'var(--status-success)',
                  color: '#0c0e12',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                Done
              </button>
            ) : (
              <button
                type="button"
                onClick={nextStep}
                className="inline-flex items-center gap-1 px-3 py-1 min-h-[34px] sm:min-h-0 text-xs font-semibold cursor-pointer transition-colors hover:brightness-110"
                style={{
                  backgroundColor: 'var(--accent-primary)',
                  color: '#ffffff',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                Next
                <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
