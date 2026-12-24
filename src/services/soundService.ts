import type { GameState } from '@/types';

/** Synthesized Web Audio cues for tabletop clarity and turn alerts (zero external audio files). */
export type SoundCue =
  | 'turn_priority'
  | 'spell_cast'
  | 'combat_declared'
  | 'card_draw'
  | 'damage_hit'
  | 'victory_fanfare'
  | 'phase_reminder';

export interface AudioSettings {
  muted: boolean;
  /** Master volume percentage (0–100). */
  volume: number;
  /** Play subtle 2-note chime when turn or priority transfers to you (and phase reminders). */
  turnPriorityChime: boolean;
  /** Play gameplay SFX (spell cast, combat declared, card draw, damage hit, victory fanfare). */
  gameplaySfx: boolean;
}

export const DEFAULT_AUDIO_SETTINGS: AudioSettings = {
  muted: false,
  volume: 65,
  turnPriorityChime: true,
  gameplaySfx: true,
};

type AudioContextCtor = new () => AudioContext;

function resolveAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

function clampVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 0.65;
  return Math.max(0, Math.min(100, volume)) / 100;
}

function isCueEnabled(cue: SoundCue, settings: AudioSettings): boolean {
  if (settings.muted || !Number.isFinite(settings.volume) || settings.volume <= 0) return false;
  if (cue === 'turn_priority' || cue === 'phase_reminder') {
    return settings.turnPriorityChime;
  }
  return settings.gameplaySfx;
}

/**
 * Pure Web Audio API procedural sound synthesizer.
 * - Zero external `.mp3`/`.wav` assets.
 * - Safe no-op in jsdom / SSR / browsers without Web Audio support.
 * - Unlocks cleanly on the first user pointer/keyboard gesture.
 */
export class SoundService {
  private ctx: AudioContext | null = null;
  private unlockListenersAttached = false;
  private lastPlayedAt = new Map<SoundCue, number>();

  /** Attach one-time user gesture listeners so suspended AudioContexts resume cleanly. */
  ensureUnlockedOnGesture(): void {
    if (this.unlockListenersAttached || typeof window === 'undefined') return;
    if (!resolveAudioContextCtor()) return;
    this.unlockListenersAttached = true;

    const handleGesture = () => {
      this.unlock();
      window.removeEventListener('pointerdown', handleGesture, true);
      window.removeEventListener('keydown', handleGesture, true);
      window.removeEventListener('touchstart', handleGesture, true);
    };

    window.addEventListener('pointerdown', handleGesture, { capture: true, passive: true });
    window.addEventListener('keydown', handleGesture, { capture: true, passive: true });
    window.addEventListener('touchstart', handleGesture, { capture: true, passive: true });
  }

  /** Attempt to create or resume the AudioContext (safe no-op if unavailable). */
  unlock(): boolean {
    const ctx = this.getOrCreateContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      try {
        void ctx.resume().catch(() => {
          // Ignore autoplay policy rejection until next gesture
        });
      } catch {
        // Ignore resume errors
      }
    }
    return true;
  }

  /** Whether Web Audio API is available in the current runtime. */
  isSupported(): boolean {
    return resolveAudioContextCtor() !== null;
  }

  /**
   * Play a procedural audio cue honoring mute, master volume, and category toggles.
   * Returns `true` if synthesized, `false` if muted, disabled, throttled, or unsupported.
   */
  play(cue: SoundCue, settingsOverride?: Partial<AudioSettings>): boolean {
    const settings: AudioSettings = {
      ...DEFAULT_AUDIO_SETTINGS,
      ...(settingsOverride ?? {}),
    };

    if (!isCueEnabled(cue, settings)) return false;

    const nowMs = Date.now();
    const minCooldown = cue === 'card_draw' ? 75 : 140;
    const prevMs = this.lastPlayedAt.get(cue) ?? 0;
    if (nowMs - prevMs < minCooldown) return false;

    const ctx = this.getOrCreateContext();
    if (!ctx) return false;

    if (ctx.state !== 'running') {
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        try {
          void ctx.resume().catch(() => {});
        } catch {
          // Ignore resume errors
        }
      }
      // Do NOT schedule oscillators onto a frozen/suspended context (prevents stale sound bursts on first click)
      return false;
    }

    const masterGain = clampVolume(settings.volume) * 0.24;
    if (masterGain <= 0.0005) return false;

    try {
      this.synthesizeCue(ctx, cue, masterGain);
      this.lastPlayedAt.set(cue, nowMs);
      return true;
    } catch {
      return false;
    }
  }

  /** Reset internal AudioContext & cooldowns (useful for tests). */
  reset(): void {
    if (this.ctx && typeof this.ctx.close === 'function') {
      try {
        void this.ctx.close().catch(() => {});
      } catch {
        // Ignore close errors
      }
    }
    this.ctx = null;
    this.lastPlayedAt.clear();
  }

  private getOrCreateContext(): AudioContext | null {
    if (this.ctx && this.ctx.state !== 'closed') return this.ctx;
    this.ctx = null;
    const Ctor = resolveAudioContextCtor();
    if (!Ctor) return null;
    try {
      this.ctx = new Ctor();
      return this.ctx;
    } catch {
      return null;
    }
  }

  private scheduleTone(
    ctx: AudioContext,
    opts: {
      type: OscillatorType;
      freqStart: number;
      freqEnd?: number;
      startOffset: number;
      duration: number;
      peakGain: number;
      attack?: number;
    }
  ): void {
    const t0 = ctx.currentTime + opts.startOffset;
    const tEnd = t0 + opts.duration;
    const attack = Math.min(opts.attack ?? 0.014, opts.duration * 0.35);

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = opts.type;
    osc.frequency.setValueAtTime(opts.freqStart, t0);
    if (opts.freqEnd !== undefined && opts.freqEnd !== opts.freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, opts.freqEnd), tEnd);
    }

    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(Math.max(0.0002, opts.peakGain), t0 + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, tEnd);

    osc.onended = () => {
      try {
        osc.disconnect();
        gain.disconnect();
      } catch {
        // Ignore disconnect errors on already-cleaned nodes
      }
    };

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(tEnd + 0.02);
  }

  private synthesizeCue(ctx: AudioContext, cue: SoundCue, master: number): void {
    switch (cue) {
      case 'turn_priority': {
        // Gentle warm 2-note ascending chime (E5 -> B5)
        this.scheduleTone(ctx, {
          type: 'sine',
          freqStart: 659.25,
          startOffset: 0,
          duration: 0.22,
          peakGain: master * 0.72,
          attack: 0.015,
        });
        this.scheduleTone(ctx, {
          type: 'triangle',
          freqStart: 987.77,
          startOffset: 0.11,
          duration: 0.28,
          peakGain: master * 0.62,
          attack: 0.015,
        });
        break;
      }

      case 'phase_reminder': {
        // Soft crystalline bell double-ping (G5 -> D6)
        this.scheduleTone(ctx, {
          type: 'sine',
          freqStart: 783.99,
          startOffset: 0,
          duration: 0.2,
          peakGain: master * 0.6,
          attack: 0.012,
        });
        this.scheduleTone(ctx, {
          type: 'sine',
          freqStart: 1174.66,
          startOffset: 0.09,
          duration: 0.26,
          peakGain: master * 0.45,
          attack: 0.012,
        });
        break;
      }

      case 'spell_cast': {
        // Subtle mystical 3-note shimmer (A4 -> C#5 -> E5)
        this.scheduleTone(ctx, {
          type: 'triangle',
          freqStart: 440,
          freqEnd: 466.16,
          startOffset: 0,
          duration: 0.12,
          peakGain: master * 0.52,
          attack: 0.01,
        });
        this.scheduleTone(ctx, {
          type: 'sine',
          freqStart: 554.37,
          startOffset: 0.055,
          duration: 0.14,
          peakGain: master * 0.56,
          attack: 0.01,
        });
        this.scheduleTone(ctx, {
          type: 'sine',
          freqStart: 659.25,
          startOffset: 0.11,
          duration: 0.18,
          peakGain: master * 0.5,
          attack: 0.01,
        });
        break;
      }

      case 'combat_declared': {
        // Muted tactical double drum/horn pulse
        this.scheduleTone(ctx, {
          type: 'triangle',
          freqStart: 175,
          freqEnd: 130,
          startOffset: 0,
          duration: 0.12,
          peakGain: master * 0.85,
          attack: 0.008,
        });
        this.scheduleTone(ctx, {
          type: 'triangle',
          freqStart: 233.08,
          freqEnd: 196,
          startOffset: 0.11,
          duration: 0.18,
          peakGain: master * 0.78,
          attack: 0.01,
        });
        break;
      }

      case 'card_draw': {
        // Soft delicate parchment flick
        this.scheduleTone(ctx, {
          type: 'sine',
          freqStart: 880,
          freqEnd: 520,
          startOffset: 0,
          duration: 0.065,
          peakGain: master * 0.34,
          attack: 0.005,
        });
        break;
      }

      case 'damage_hit': {
        // Punchy muted low thud
        this.scheduleTone(ctx, {
          type: 'triangle',
          freqStart: 155,
          freqEnd: 55,
          startOffset: 0,
          duration: 0.16,
          peakGain: master * 0.92,
          attack: 0.006,
        });
        this.scheduleTone(ctx, {
          type: 'sine',
          freqStart: 95,
          freqEnd: 44,
          startOffset: 0.01,
          duration: 0.18,
          peakGain: master * 0.72,
          attack: 0.008,
        });
        break;
      }

      case 'victory_fanfare': {
        // Warm 4-note major chord resolve (C5 -> E5 -> G5 -> C6)
        const notes = [523.25, 659.25, 783.99, 1046.5];
        notes.forEach((freq, idx) => {
          this.scheduleTone(ctx, {
            type: idx === notes.length - 1 ? 'triangle' : 'sine',
            freqStart: freq,
            startOffset: idx * 0.11,
            duration: idx === notes.length - 1 ? 0.55 : 0.28,
            peakGain: master * (idx === notes.length - 1 ? 0.8 : 0.62),
            attack: 0.016,
          });
        });
        break;
      }
    }
  }
}

export const soundService = new SoundService();

/**
 * Pure deterministic diff helper mapping consecutive `GameState` snapshots
 * to the tasteful `SoundCue`s that should fire for `myPlayerId`.
 */
export function detectGameAudioCues(
  prev: GameState | null,
  next: GameState,
  myPlayerId: string
): SoundCue[] {
  if (!prev || prev === next || prev.gameId !== next.gameId) {
    return [];
  }

  // Suppress false SFX on undo rollback, sandbox reset, or undo approval resolution
  if (
    next.actionSequence < prev.actionSequence ||
    next.turnNumber < prev.turnNumber ||
    prev.pendingChoice?.kind === 'undo_approval'
  ) {
    return [];
  }
  const newestLog = next.log.length > 0 ? next.log[next.log.length - 1] : undefined;
  const prevLastLog = prev.log.length > 0 ? prev.log[prev.log.length - 1] : undefined;
  if (newestLog && newestLog.category === 'undo' && newestLog.id !== prevLastLog?.id) {
    return [];
  }

  const cues: SoundCue[] = [];

  // 1. Victory Fanfare (game transitioned to finished)
  if (prev.status !== 'finished' && next.status === 'finished') {
    cues.push('victory_fanfare');
    return cues;
  }

  if (next.status !== 'playing') {
    return cues;
  }

  // 2. Priority or Active Turn transferred to the local human player (skip in 1-player Solo Goldfish)
  const prevPrioId = prev.players[prev.priorityPlayerIndex]?.id;
  const nextPrioId = next.players[next.priorityPlayerIndex]?.id;
  const prevActiveId = prev.players[prev.activePlayerIndex]?.id;
  const nextActiveId = next.players[next.activePlayerIndex]?.id;

  const gainedPriority = prevPrioId !== myPlayerId && nextPrioId === myPlayerId;
  const startedMyNewTurn =
    nextActiveId === myPlayerId &&
    (prevActiveId !== myPlayerId || prev.turnNumber !== next.turnNumber);

  if (next.players.length > 1 && (gainedPriority || startedMyNewTurn)) {
    cues.push('turn_priority');
  }

  // 3. Spell Cast / Stack Push
  if (next.stack.length > prev.stack.length) {
    cues.push('spell_cast');
  }

  // 4. Combat Declared (attackers locked in)
  if (prev.combat.attackers.length === 0 && next.combat.attackers.length > 0) {
    cues.push('combat_declared');
  }

  // 5. Life / Damage Hit (any player lost life or any creature took new marked damage)
  let hadDamageHit = false;
  for (const nextP of next.players) {
    const prevP = prev.players.find((p) => p.id === nextP.id);
    if (prevP && nextP.life < prevP.life) {
      hadDamageHit = true;
      break;
    }
  }
  if (!hadDamageHit) {
    for (const bfId of next.zones.battlefield) {
      const nextC = next.cards[bfId];
      const prevC = prev.cards[bfId];
      if (nextC && prevC && nextC.damageMarked > prevC.damageMarked) {
        hadDamageHit = true;
        break;
      }
    }
  }
  if (hadDamageHit) {
    cues.push('damage_hit');
  }

  // 6. Card Drawn (local player's hand grew while library shrank)
  const prevMyHand = prev.zones.hands[myPlayerId]?.length ?? 0;
  const nextMyHand = next.zones.hands[myPlayerId]?.length ?? 0;
  const prevMyLib = prev.zones.libraries[myPlayerId]?.length ?? 0;
  const nextMyLib = next.zones.libraries[myPlayerId]?.length ?? 0;
  if (nextMyHand > prevMyHand && nextMyLib < prevMyLib) {
    cues.push('card_draw');
  }

  return cues;
}
