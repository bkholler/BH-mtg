import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, BellOff, Plus, Trash2, X } from 'lucide-react';
import { localStore } from '@/services/localStore';
import type { Step } from '@/types';
import { STEP_LABELS } from './helpers';

export type ReminderFrequency = 'every_turn' | 'only_my_turns' | 'one_shot';

export interface PhaseReminder {
  id: string;
  step: Step;
  note: string;
  frequency: ReminderFrequency;
  enabled: boolean;
  createdAt: number;
}

export interface ActiveReminderBanner {
  id: string;
  reminderId: string;
  step: Step;
  note: string;
  turnNumber: number;
}

export const REMINDER_STEP_OPTIONS: ReadonlyArray<{ step: Step; label: string }> = [
  { step: 'upkeep', label: 'Upkeep' },
  { step: 'draw', label: 'Draw' },
  { step: 'precombat_main', label: 'Main 1' },
  { step: 'beginning_of_combat', label: 'Begin Combat' },
  { step: 'declare_attackers', label: 'Declare Attackers' },
  { step: 'declare_blockers', label: 'Declare Blockers' },
  { step: 'postcombat_main', label: 'Main 2' },
  { step: 'end_step', label: 'End Step' },
];

const QUICK_REMINDER_PRESETS: ReadonlyArray<{
  step: Step;
  note: string;
  frequency: ReminderFrequency;
}> = [
  { step: 'upkeep', note: 'Pay for Pact / upkeep triggers', frequency: 'only_my_turns' },
  { step: 'beginning_of_combat', note: 'Check combat triggers before attackers', frequency: 'only_my_turns' },
  { step: 'end_step', note: 'Cast instant / crack fetchland on end step', frequency: 'one_shot' },
  { step: 'draw', note: 'Check draw-step triggers', frequency: 'every_turn' },
];

const FREQUENCY_LABELS: Record<ReminderFrequency, string> = {
  every_turn: 'Trigger every turn',
  only_my_turns: 'Only my turns',
  one_shot: 'One-shot (auto-clear)',
};

const STORAGE_KEY = 'bh-mtg:phase-reminders:v1';
const REMINDERS_SYNC_EVENT = 'bh-mtg:phase-reminders-changed';
const MAX_REMINDERS = 24;

function isValidStep(value: unknown): value is Step {
  return typeof value === 'string' && value in STEP_LABELS;
}

function isValidFrequency(value: unknown): value is ReminderFrequency {
  return value === 'every_turn' || value === 'only_my_turns' || value === 'one_shot';
}

export function readStoredPhaseReminders(): PhaseReminder[] {
  try {
    const raw = localStore.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: PhaseReminder[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Partial<PhaseReminder>;
      if (
        typeof rec.id === 'string' &&
        isValidStep(rec.step) &&
        typeof rec.note === 'string' &&
        rec.note.trim().length > 0
      ) {
        out.push({
          id: rec.id,
          step: rec.step,
          note: rec.note.trim().slice(0, 140),
          frequency: isValidFrequency(rec.frequency) ? rec.frequency : 'every_turn',
          enabled: typeof rec.enabled === 'boolean' ? rec.enabled : true,
          createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : Date.now(),
        });
      }
    }
    return out.slice(0, MAX_REMINDERS);
  } catch {
    return [];
  }
}

export function writeStoredPhaseReminders(reminders: PhaseReminder[]): void {
  try {
    localStore.setItem(STORAGE_KEY, JSON.stringify(reminders.slice(0, MAX_REMINDERS)));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

/**
 * Pure helper evaluating which active reminders match the newly entered `(step, isMyTurn)`.
 * Automatically removes any `'one_shot'` reminders that fire from `remaining`.
 */
export function evaluateTriggeredReminders(
  reminders: PhaseReminder[],
  step: Step,
  isMyTurn: boolean
): { triggered: PhaseReminder[]; remaining: PhaseReminder[] } {
  const triggered: PhaseReminder[] = [];
  const remaining: PhaseReminder[] = [];

  for (const r of reminders) {
    if (!r.enabled || r.step !== step) {
      remaining.push(r);
      continue;
    }

    const matchesTurn = r.frequency !== 'only_my_turns' || isMyTurn;
    if (!matchesTurn) {
      remaining.push(r);
      continue;
    }

    triggered.push(r);
    if (r.frequency !== 'one_shot') {
      remaining.push(r);
    }
  }

  return { triggered, remaining };
}

let activeReminderHoldPhaseKey: string | null = null;

/**
 * Record a step-scoped auto-skip hold when a reminder (including a one-shot note that auto-clears
 * synchronously) fires on `phaseKey` (`gameId:turnNumber:activePlayerIndex:step`).
 */
export function markPhaseReminderHold(phaseKey: string): void {
  activeReminderHoldPhaseKey = phaseKey;
}

/** Clear the step-scoped auto-skip hold once the game leaves the held step (or during test cleanup). */
export function clearPhaseReminderHold(keepIfMatchingPhaseKey?: string): void {
  if (!keepIfMatchingPhaseKey || activeReminderHoldPhaseKey !== keepIfMatchingPhaseKey) {
    activeReminderHoldPhaseKey = null;
  }
}

/**
 * Check whether any enabled reminder is pinned to `(step, isMyTurn)` OR whether a reminder
 * (including a `one_shot` note that auto-cleared on entry) already triggered on `phaseKey`.
 */
export function hasActivePhaseReminderForStep(
  step: Step,
  isMyTurn: boolean,
  phaseKey?: string
): boolean {
  if (phaseKey && activeReminderHoldPhaseKey === phaseKey) {
    return true;
  }
  const reminders = readStoredPhaseReminders();
  return reminders.some(
    (r) => r.enabled && r.step === step && (r.frequency !== 'only_my_turns' || isMyTurn)
  );
}

/** React hook managing persisted personal phase reminder notes with cross-component sync. */
export function usePhaseReminders(): {
  reminders: PhaseReminder[];
  activeCount: number;
  addReminder: (input: { step: Step; note: string; frequency: ReminderFrequency }) => PhaseReminder | null;
  toggleReminder: (id: string) => void;
  removeReminder: (id: string) => void;
  clearReminders: () => void;
  replaceReminders: (next: PhaseReminder[]) => void;
} {
  const [reminders, setReminders] = useState<PhaseReminder[]>(() => readStoredPhaseReminders());
  const remindersRef = useRef<PhaseReminder[]>(reminders);
  remindersRef.current = reminders;

  const commit = useCallback((next: PhaseReminder[]) => {
    const bounded = next.slice(0, MAX_REMINDERS);
    remindersRef.current = bounded;
    setReminders(bounded);
    writeStoredPhaseReminders(bounded);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(REMINDERS_SYNC_EVENT, { detail: bounded }));
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onSync = (e: Event) => {
      const detail = (e as CustomEvent<PhaseReminder[]>).detail;
      if (Array.isArray(detail)) {
        remindersRef.current = detail;
        setReminders(detail);
      }
    };
    window.addEventListener(REMINDERS_SYNC_EVENT, onSync);
    return () => window.removeEventListener(REMINDERS_SYNC_EVENT, onSync);
  }, []);

  const addReminder = useCallback(
    (input: { step: Step; note: string; frequency: ReminderFrequency }): PhaseReminder | null => {
      const cleaned = input.note.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 140);
      if (!cleaned) return null;
      const created: PhaseReminder = {
        id: `rem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        step: input.step,
        note: cleaned,
        frequency: input.frequency,
        enabled: true,
        createdAt: Date.now(),
      };
      commit([created, ...remindersRef.current]);
      return created;
    },
    [commit]
  );

  const toggleReminder = useCallback(
    (id: string) => {
      commit(
        remindersRef.current.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r))
      );
    },
    [commit]
  );

  const removeReminder = useCallback(
    (id: string) => {
      commit(remindersRef.current.filter((r) => r.id !== id));
    },
    [commit]
  );

  const clearReminders = useCallback(() => {
    commit([]);
  }, [commit]);

  const activeCount = reminders.filter((r) => r.enabled).length;

  return {
    reminders,
    activeCount,
    addReminder,
    toggleReminder,
    removeReminder,
    clearReminders,
    replaceReminders: commit,
  };
}

export interface PhaseReminderBannersProps {
  banners: ActiveReminderBanner[];
  onDismiss: (bannerId: string) => void;
  onOpenManage: () => void;
}

/** Crisp, dismissible non-blocking reminder banner strip rendered directly below `TopControlBar`. */
export function PhaseReminderBanners({
  banners,
  onDismiss,
  onOpenManage,
}: PhaseReminderBannersProps): React.JSX.Element | null {
  if (banners.length === 0) return null;

  return (
    <div
      data-testid="phase-reminder-banners"
      aria-live="polite"
      className="flex flex-col gap-1 px-2.5 sm:px-3 py-1.5 border-b shrink-0 z-30"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      {banners.map((banner) => (
        <div
          key={banner.id}
          role="status"
          data-testid={`phase-reminder-banner-${banner.reminderId}`}
          className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border px-2.5 sm:px-3 py-1.5 text-xs"
          style={{
            backgroundColor: 'rgba(251, 191, 36, 0.14)',
            borderColor: 'rgba(251, 191, 36, 0.45)',
            color: '#fde68a',
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Bell className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--status-warning)' }} />
            <span className="font-semibold truncate">
              <span aria-hidden="true">🔔 </span>
              Reminder ({STEP_LABELS[banner.step]}): {banner.note}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onOpenManage}
              className="rounded px-1.5 py-0.5 text-[10px] font-medium hover:bg-white/10 cursor-pointer"
              style={{ color: 'var(--status-warning)' }}
            >
              Notes
            </button>
            <button
              type="button"
              onClick={() => onDismiss(banner.id)}
              aria-label={`Dismiss reminder: ${banner.note}`}
              className="p-0.5 rounded hover:bg-white/10 cursor-pointer"
              style={{ color: 'inherit' }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

export interface PhaseRemindersModalProps {
  open: boolean;
  reminders: PhaseReminder[];
  currentStep?: Step;
  onAddReminder: (input: { step: Step; note: string; frequency: ReminderFrequency }) => void;
  onToggleReminder: (id: string) => void;
  onRemoveReminder: (id: string) => void;
  onClearReminders: () => void;
  onClose: () => void;
}

/**
 * Cockatrice / Tabletop personal phase reminder notes modal.
 * Responsive across desktop dialogs and 375px mobile bottom sheets.
 */
export function PhaseRemindersModal({
  open,
  reminders,
  currentStep = 'upkeep',
  onAddReminder,
  onToggleReminder,
  onRemoveReminder,
  onClearReminders,
  onClose,
}: PhaseRemindersModalProps): React.JSX.Element | null {
  const defaultStep: Step = REMINDER_STEP_OPTIONS.some((o) => o.step === currentStep)
    ? currentStep
    : 'upkeep';
  const [step, setStep] = useState<Step>(defaultStep);
  const [note, setNote] = useState('');
  const [frequency, setFrequency] = useState<ReminderFrequency>('only_my_turns');

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = note.trim();
    if (!trimmed) return;
    onAddReminder({ step, note: trimmed, frequency });
    setNote('');
  };

  return (
    <div
      className="fixed inset-0 z-[75] flex items-end sm:items-center justify-center sm:p-4 bg-black/60 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Phase Reminder Notes"
        data-testid="phase-reminders-modal"
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-md max-h-[88dvh] flex flex-col rounded-t-2xl sm:rounded-[var(--radius-lg)] border shadow-2xl overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          color: 'var(--text-primary)',
        }}
      >
        {/* Mobile bottom-sheet drag indicator */}
        <div className="sm:hidden flex justify-center pt-2" aria-hidden="true">
          <span className="w-10 h-1 rounded-full" style={{ backgroundColor: 'var(--border-strong)' }} />
        </div>

        {/* Header */}
        <div
          className="flex items-center justify-between gap-2 px-4 py-3 border-b shrink-0"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Bell className="w-4 h-4 shrink-0" style={{ color: 'var(--status-warning)' }} />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold truncate">Phase Reminder Notes</h2>
              <p className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                Personal tabletop triggers — never misses an upkeep pact or end-step play
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Phase Reminders"
            className="p-1.5 rounded hover:bg-white/10 cursor-pointer shrink-0"
            style={{ color: 'var(--text-secondary)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))] space-y-4">
          {/* Add Reminder Form */}
          <form onSubmit={handleSubmit} className="space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <label className="space-y-1 text-[11px]">
                <span className="font-semibold uppercase tracking-wide block" style={{ color: 'var(--text-muted)' }}>
                  Phase / Step
                </span>
                <select
                  aria-label="Reminder phase"
                  value={step}
                  onChange={(e) => setStep(e.target.value as Step)}
                  className="w-full rounded-[var(--radius-sm)] border px-2.5 py-2 sm:py-1.5 text-xs outline-none"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  {REMINDER_STEP_OPTIONS.map((opt) => (
                    <option key={opt.step} value={opt.step}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1 text-[11px]">
                <span className="font-semibold uppercase tracking-wide block" style={{ color: 'var(--text-muted)' }}>
                  Repeat Rule
                </span>
                <select
                  aria-label="Reminder frequency"
                  value={frequency}
                  onChange={(e) => setFrequency(e.target.value as ReminderFrequency)}
                  className="w-full rounded-[var(--radius-sm)] border px-2.5 py-2 sm:py-1.5 text-xs outline-none"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <option value="every_turn">{FREQUENCY_LABELS.every_turn}</option>
                  <option value="only_my_turns">{FREQUENCY_LABELS.only_my_turns}</option>
                  <option value="one_shot">{FREQUENCY_LABELS.one_shot}</option>
                </select>
              </label>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="phase-reminder-note-input"
                className="text-[11px] font-semibold uppercase tracking-wide block"
                style={{ color: 'var(--text-muted)' }}
              >
                Reminder Note
              </label>
              <div className="flex gap-1.5">
                <input
                  id="phase-reminder-note-input"
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  maxLength={140}
                  placeholder="e.g. Pay for Pact of Negation!"
                  className="flex-1 min-w-0 rounded-[var(--radius-sm)] border px-2.5 py-2 sm:py-1.5 text-xs outline-none"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <button
                  type="submit"
                  disabled={!note.trim()}
                  className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-3 py-2 sm:py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
                  style={{
                    backgroundColor: 'var(--accent-primary)',
                    color: '#ffffff',
                  }}
                >
                  <Plus className="w-3.5 h-3.5" />
                  Pin
                </button>
              </div>
            </div>

            {/* Quick Presets */}
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {QUICK_REMINDER_PRESETS.map((preset) => (
                <button
                  key={preset.note}
                  type="button"
                  onClick={() => onAddReminder(preset)}
                  className="rounded-full border px-2 py-0.5 text-[10px] hover:brightness-110 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                  title={`Quick add: ${STEP_LABELS[preset.step]} (${FREQUENCY_LABELS[preset.frequency]})`}
                >
                  + {STEP_LABELS[preset.step]}: {preset.note}
                </button>
              ))}
            </div>
          </form>

          {/* Active Reminders List */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                Pinned Reminders ({reminders.length})
              </span>
              {reminders.length > 0 && (
                <button
                  type="button"
                  onClick={onClearReminders}
                  className="text-[11px] hover:underline cursor-pointer"
                  style={{ color: 'var(--status-damage)' }}
                >
                  Clear All
                </button>
              )}
            </div>

            {reminders.length === 0 ? (
              <div
                className="rounded-[var(--radius-md)] border border-dashed py-6 px-4 text-center text-xs"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
              >
                No phase reminders pinned yet. Add one above to get a banner alert (and gentle chime) when that phase begins.
              </div>
            ) : (
              <ul className="space-y-1.5">
                {reminders.map((rem) => (
                  <li
                    key={rem.id}
                    className={`flex items-start justify-between gap-2 rounded-[var(--radius-md)] border p-2.5 ${
                      rem.enabled ? '' : 'opacity-55'
                    }`}
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: rem.enabled ? 'var(--border-strong)' : 'var(--border-subtle)',
                    }}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className="rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase"
                          style={{
                            backgroundColor: 'rgba(251, 191, 36, 0.16)',
                            color: 'var(--status-warning)',
                          }}
                        >
                          {STEP_LABELS[rem.step]}
                        </span>
                        <span
                          className="rounded px-1.5 py-0.5 text-[10px]"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          {FREQUENCY_LABELS[rem.frequency]}
                        </span>
                      </div>
                      <p className="text-xs font-medium break-words" style={{ color: 'var(--text-primary)' }}>
                        {rem.note}
                      </p>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => onToggleReminder(rem.id)}
                        aria-label={rem.enabled ? `Pause reminder: ${rem.note}` : `Resume reminder: ${rem.note}`}
                        aria-pressed={rem.enabled}
                        className="p-1.5 rounded hover:bg-white/10 cursor-pointer"
                        style={{ color: rem.enabled ? 'var(--status-warning)' : 'var(--text-muted)' }}
                        title={rem.enabled ? 'Pause reminder' : 'Enable reminder'}
                      >
                        {rem.enabled ? <Bell className="w-3.5 h-3.5" /> : <BellOff className="w-3.5 h-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemoveReminder(rem.id)}
                        aria-label={`Delete reminder: ${rem.note}`}
                        className="p-1.5 rounded hover:bg-white/10 cursor-pointer"
                        style={{ color: 'var(--status-damage)' }}
                        title="Delete reminder"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
