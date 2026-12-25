import React from 'react';
import { compileCard, getEffectiveTypeLine, parseManaCost } from '@/engine';
import type {
  AutomationTier,
  CardData,
  CardInstance,
  CompiledEffectAction,
  GameState,
  ManaColor,
  Phase,
  Step,
  TargetRef,
} from '@/types';
import type { PlaymatTintMode, TableTheme } from './displayPrefs';

/** Ordered visual phase rail items for the Top Control Bar. */
export interface PhaseRailItem {
  id: string;
  label: string;
  shortLabel: string;
  steps: Step[];
  phase: Phase;
}

export const PHASE_RAIL: PhaseRailItem[] = [
  { id: 'untap', label: 'Untap', shortLabel: 'Untap', steps: ['untap'], phase: 'beginning' },
  { id: 'upkeep', label: 'Upkeep', shortLabel: 'Upkeep', steps: ['upkeep'], phase: 'beginning' },
  { id: 'draw', label: 'Draw', shortLabel: 'Draw', steps: ['draw'], phase: 'beginning' },
  { id: 'main1', label: 'Main 1', shortLabel: 'Main 1', steps: ['precombat_main'], phase: 'precombat_main' },
  {
    id: 'combat',
    label: 'Combat',
    shortLabel: 'Combat',
    steps: [
      'beginning_of_combat',
      'declare_attackers',
      'declare_blockers',
      'first_strike_damage',
      'combat_damage',
      'end_of_combat',
    ],
    phase: 'combat',
  },
  { id: 'main2', label: 'Main 2', shortLabel: 'Main 2', steps: ['postcombat_main'], phase: 'postcombat_main' },
  { id: 'end', label: 'End', shortLabel: 'End', steps: ['end_step', 'cleanup'], phase: 'ending' },
];

export const STEP_LABELS: Record<Step, string> = {
  untap: 'Untap',
  upkeep: 'Upkeep',
  draw: 'Draw',
  precombat_main: 'Main 1',
  beginning_of_combat: 'Begin Combat',
  declare_attackers: 'Declare Attackers',
  declare_blockers: 'Declare Blockers',
  first_strike_damage: 'First Strike',
  combat_damage: 'Combat Damage',
  end_of_combat: 'End Combat',
  postcombat_main: 'Main 2',
  end_step: 'End Step',
  cleanup: 'Cleanup',
};

/** Compact combat substep chip labels shown inside the TopControlBar phase rail. */
export const COMBAT_SUBSTEP_SHORT: Partial<Record<Step, string>> = {
  beginning_of_combat: 'Begin',
  declare_attackers: 'Attackers',
  declare_blockers: 'Blockers',
  first_strike_damage: 'First Strike',
  combat_damage: 'Damage',
  end_of_combat: 'End',
};

/** Represents a drafted or active attack destination: either a defending player or a defending Planeswalker. */
export interface DraftAttackTarget {
  defendingPlayerId: string;
  defendingPlaneswalkerId?: string;
}

export function encodeAttackTargetKey(target: DraftAttackTarget): string {
  return target.defendingPlaneswalkerId
    ? `${target.defendingPlayerId}::pw::${target.defendingPlaneswalkerId}`
    : target.defendingPlayerId;
}

export function decodeAttackTargetKey(key: string): DraftAttackTarget {
  const sepIdx = key.indexOf('::pw::');
  if (sepIdx !== -1) {
    return {
      defendingPlayerId: key.slice(0, sepIdx),
      defendingPlaneswalkerId: key.slice(sepIdx + 6),
    };
  }
  return { defendingPlayerId: key };
}

export function isSameAttackTarget(
  a: DraftAttackTarget | null | undefined,
  b: DraftAttackTarget | null | undefined,
): boolean {
  if (!a || !b) return false;
  return (
    a.defendingPlayerId === b.defendingPlayerId &&
    (a.defendingPlaneswalkerId ?? undefined) === (b.defendingPlaneswalkerId ?? undefined)
  );
}

export function formatAttackTargetName(state: GameState, target: DraftAttackTarget): string {
  if (target.defendingPlaneswalkerId) {
    const pw = state.cards[target.defendingPlaneswalkerId];
    return pw ? `◆ ${pw.card.name}` : '◆ Planeswalker';
  }
  return state.players.find((p) => p.id === target.defendingPlayerId)?.name ?? 'Opponent';
}

/** Collect damage log messages emitted during the current combat phase for clean inline combat feedback. */
export function getRecentCombatDamageSummary(state: GameState): string[] {
  const results: string[] = [];
  for (let i = state.log.length - 1; i >= 0; i--) {
    const entry = state.log[i];
    if (entry.turn !== state.turnNumber) break;
    if (entry.category === 'combat' && entry.message.includes('declares attackers')) break;
    if (
      entry.category === 'damage' &&
      (entry.step === 'first_strike_damage' || entry.step === 'combat_damage')
    ) {
      results.push(entry.message);
    }
  }
  return results.reverse();
}

export const MANA_COLORS: ManaColor[] = ['W', 'U', 'B', 'R', 'G', 'C'];

export const MANA_TOKEN_VAR: Record<ManaColor, string> = {
  W: 'var(--mana-w)',
  U: 'var(--mana-u)',
  B: 'var(--mana-b)',
  R: 'var(--mana-r)',
  G: 'var(--mana-g)',
  C: 'var(--mana-c)',
};

export const MANA_TEXT_COLOR: Record<ManaColor, string> = {
  W: '#181a1f',
  U: '#0b1220',
  B: '#f4f1fa',
  R: '#1a0c0a',
  G: '#091a10',
  C: '#111318',
};

export const MANA_COLOR_NAMES: Record<ManaColor, string> = {
  W: 'White',
  U: 'Blue',
  B: 'Black',
  R: 'Red',
  G: 'Green',
  C: 'Colorless',
};

function sanitizeImageUrl(url?: string): string | undefined {
  if (!url) return undefined;
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('/')) {
    return trimmed;
  }
  return undefined;
}

/** Returns a cropped art URL suitable for battlefield permanent frames. */
export function getCardArtUrl(card: CardData, activeFaceIndex = 0): string | undefined {
  const faceUris = card.cardFaces?.[activeFaceIndex]?.imageUris;
  const uris = faceUris ?? card.imageUris ?? card.cardFaces?.[0]?.imageUris;
  return sanitizeImageUrl(uris?.artCrop ?? uris?.borderCrop ?? uris?.normal ?? uris?.small);
}

/** Returns a full card image URL suitable for the Card Inspector, Hand, and Mulligan overlay. */
export function getCardFullImageUrl(card: CardData, activeFaceIndex = 0): string | undefined {
  const faceUris = card.cardFaces?.[activeFaceIndex]?.imageUris;
  const uris = faceUris ?? card.imageUris ?? card.cardFaces?.[0]?.imageUris;
  return sanitizeImageUrl(
    uris?.normal ?? uris?.large ?? uris?.borderCrop ?? uris?.png ?? uris?.small ?? uris?.artCrop,
  );
}

/** Returns a subtle semantic mana accent color for a card's frame border/indicator. */
export function getCardAccentColor(card: CardData): string {
  const colors = card.colors.length > 0 ? card.colors : card.colorIdentity;
  if (colors.length === 0) return 'var(--mana-c)';
  if (colors.length === 1) return MANA_TOKEN_VAR[colors[0]];
  return 'var(--status-warning)';
}

/** Returns true if a card's type line indicates a creature. */
export function isCreatureType(typeLine: string): boolean {
  return /\bcreature\b/i.test(typeLine);
}

/** Returns true if a card's type line indicates a land. */
export function isLandType(typeLine: string): boolean {
  return /\bland\b/i.test(typeLine);
}

/** Returns true if a card's type line indicates a basic land. */
export function isBasicLandType(typeLine: string): boolean {
  return /\bbasic\b/i.test(typeLine) && /\bland\b/i.test(typeLine);
}

/** Returns true if a card's type line indicates a planeswalker. */
export function isPlaneswalkerType(typeLine: string): boolean {
  return /\bplaneswalker\b/i.test(typeLine);
}

/** Returns true if a card's type line indicates an artifact. */
export function isArtifactType(typeLine: string): boolean {
  return /\bartifact\b/i.test(typeLine);
}

/** Returns true if a card's type line indicates an enchantment. */
export function isEnchantmentType(typeLine: string): boolean {
  return /\benchantment\b/i.test(typeLine);
}

/** Categorizes a permanent for clean visual grouping on the battlefield (display only). */
export type BattlefieldCategory = 'creatures' | 'lands' | 'permanents';

export function getBattlefieldCategory(
  instance: CardInstance,
  turnNumber?: number,
): BattlefieldCategory {
  const tl = getEffectiveTypeLine(instance, turnNumber);
  if (isCreatureType(tl)) return 'creatures';
  if (isLandType(tl)) return 'lands';
  return 'permanents';
}

/** Fine-grained dedicated tabletop zone trays: Creatures, Lands, Artifacts, Enchantments, Other (Planeswalkers/Battles). */
export type DedicatedZoneCategory =
  | 'creatures'
  | 'lands'
  | 'artifacts'
  | 'enchantments'
  | 'other';

export function getDedicatedZoneCategory(
  instance: CardInstance,
  turnNumber?: number,
): DedicatedZoneCategory {
  const tl = getEffectiveTypeLine(instance, turnNumber);
  if (isCreatureType(tl)) return 'creatures';
  if (isLandType(tl)) return 'lands';
  if (isArtifactType(tl)) return 'artifacts';
  if (isEnchantmentType(tl)) return 'enchantments';
  return 'other';
}

const PLAYMAT_RGB: Record<ManaColor, string> = {
  W: '244, 238, 215',
  U: '74, 144, 217',
  B: '155, 123, 184',
  R: '224, 100, 83',
  G: '76, 169, 115',
  C: '156, 163, 175',
};

const NAMED_PLAYMAT_TINT_RGB: Record<Exclude<PlaymatTintMode, 'default'>, { rgb: string; secondaryRgb: string }> = {
  slate: { rgb: '100, 116, 139', secondaryRgb: '71, 85, 105' },
  forest: { rgb: '34, 150, 96', secondaryRgb: '16, 94, 62' },
  velvet: { rgb: '147, 81, 196', secondaryRgb: '88, 38, 128' },
  amber: { rgb: '217, 136, 52', secondaryRgb: '154, 78, 22' },
  midnight: { rgb: '49, 102, 204', secondaryRgb: '24, 48, 114' },
};

/**
 * Computes a restrained Commander or cosmetic playmat surface style for either the
 * Obsidian Matte tabletop or the warm Rustic Wood Table aesthetic.
 * - 'default': ambient radial tint derived from the seat's Commander color identity.
 * - 'slate' | 'forest' | 'velvet' | 'amber' | 'midnight': bespoke table felt washes.
 */
export function getCommanderPlaymatStyle(
  gameState: GameState,
  playerId: string,
  tintMode: PlaymatTintMode,
  tableTheme: TableTheme = 'obsidian',
): React.CSSProperties {
  const isRustic = tableTheme === 'rustic';
  // Translucent dark-walnut glaze in Rustic mode so ~65–70% of tactile wood grain shows beneath cards
  const baseBg = isRustic ? 'rgba(24, 14, 8, 0.28)' : '#101319';
  const rusticSheen =
    'linear-gradient(180deg, rgba(242, 192, 122, 0.05) 0%, rgba(16, 8, 3, 0.14) 100%)';

  const withRusticFinish = (layers: string[]): React.CSSProperties => ({
    backgroundColor: baseBg,
    backgroundImage: isRustic ? [...layers, rusticSheen].join(', ') : layers.join(', '),
  });

  if (tintMode !== 'default') {
    const named = NAMED_PLAYMAT_TINT_RGB[tintMode] ?? NAMED_PLAYMAT_TINT_RGB.slate;
    const primaryAlpha = tintMode === 'slate' ? (isRustic ? 0.06 : 0.05) : isRustic ? 0.13 : 0.12;
    const secondaryAlpha = tintMode === 'slate' ? (isRustic ? 0.04 : 0.03) : isRustic ? 0.08 : 0.075;
    return withRusticFinish([
      `radial-gradient(ellipse at 32% 28%, rgba(${named.rgb}, ${primaryAlpha}) 0%, transparent 72%)`,
      `radial-gradient(ellipse at 76% 74%, rgba(${named.secondaryRgb}, ${secondaryAlpha}) 0%, transparent 74%)`,
    ]);
  }

  const player = gameState.players.find((p) => p.id === playerId);
  const identitySet = new Set<ManaColor>();
  if (player) {
    for (const cmdId of player.commanders) {
      const cmdCard = gameState.cards[cmdId]?.card;
      if (cmdCard) {
        const src = cmdCard.colorIdentity.length > 0 ? cmdCard.colorIdentity : cmdCard.colors;
        for (const col of src) {
          if (col !== 'C') identitySet.add(col);
        }
      }
    }
  }

  const colors = Array.from(identitySet);

  if (colors.length === 0) {
    return withRusticFinish([
      `radial-gradient(ellipse at 50% 35%, rgba(${PLAYMAT_RGB.C}, ${isRustic ? 0.06 : 0.05}) 0%, transparent 72%)`,
    ]);
  }

  if (colors.length === 1) {
    return withRusticFinish([
      `radial-gradient(ellipse at 50% 35%, rgba(${PLAYMAT_RGB[colors[0]]}, ${isRustic ? 0.085 : 0.075}) 0%, transparent 74%)`,
    ]);
  }

  const c1 = PLAYMAT_RGB[colors[0]];
  const c2 = PLAYMAT_RGB[colors[1]];
  const c3 = colors[2] ? PLAYMAT_RGB[colors[2]] : null;
  const layers = [
    `radial-gradient(ellipse at 26% 32%, rgba(${c1}, ${isRustic ? 0.08 : 0.07}) 0%, transparent 66%)`,
    `radial-gradient(ellipse at 74% 38%, rgba(${c2}, ${isRustic ? 0.08 : 0.07}) 0%, transparent 66%)`,
  ];
  if (c3) {
    layers.push(
      `radial-gradient(ellipse at 50% 78%, rgba(${c3}, ${isRustic ? 0.07 : 0.06}) 0%, transparent 68%)`,
    );
  }

  return withRusticFinish(layers);
}

/** Returns a single mana pip visual badge for a symbol like "W", "2", "U/B", "T", "X". */
export function ManaSymbol({
  symbol,
  size = 'sm',
}: {
  symbol: string;
  size?: 'xs' | 'sm' | 'md';
}): React.JSX.Element {
  const normalized = symbol.trim().toUpperCase();
  const dimClass =
    size === 'xs'
      ? 'h-3.5 min-w-3.5 px-0.5 text-[9px]'
      : size === 'md'
        ? 'h-5 min-w-5 px-1 text-[11px]'
        : 'h-4 min-w-4 px-1 text-[10px]';

  let bg = 'var(--bg-elevated)';
  let fg = 'var(--text-primary)';
  let border = 'var(--border-strong)';
  let label = normalized;

  if (normalized === 'W' || normalized === 'U' || normalized === 'B' || normalized === 'R' || normalized === 'G' || normalized === 'C') {
    bg = MANA_TOKEN_VAR[normalized];
    fg = MANA_TEXT_COLOR[normalized];
    border = 'transparent';
  } else if (normalized === 'T') {
    label = 'T';
    bg = 'var(--bg-elevated)';
    fg = 'var(--text-secondary)';
  } else if (normalized.includes('/')) {
    const first = normalized.split('/')[0] as ManaColor;
    if (first in MANA_TOKEN_VAR) {
      bg = MANA_TOKEN_VAR[first];
      fg = MANA_TEXT_COLOR[first];
    }
  }

  return (
    <span
      className={`inline-flex items-center justify-center rounded-full font-mono font-semibold leading-none select-none shrink-0 ${dimClass}`}
      style={{
        backgroundColor: bg,
        color: fg,
        border: `1px solid ${border}`,
      }}
      title={`{${symbol}}`}
    >
      {label}
    </span>
  );
}

/** Safely parses a mana cost string such as "{2}{W}{U}" into React ManaSymbol elements (zero HTML injection). */
export function ManaPips({
  manaCost,
  size = 'sm',
  nowrap = false,
}: {
  manaCost?: string;
  size?: 'xs' | 'sm' | 'md';
  nowrap?: boolean;
}): React.JSX.Element | null {
  if (!manaCost) return null;
  const matches = manaCost.match(/\{[^}]+\}/g);
  if (!matches || matches.length === 0) return null;

  return (
    <span className={`inline-flex items-center gap-0.5 shrink-0 ${nowrap ? 'flex-nowrap' : 'flex-wrap'}`}>
      {matches.map((token, idx) => {
        const inner = token.slice(1, -1);
        return <ManaSymbol key={`${inner}-${idx}`} symbol={inner} size={size} />;
      })}
    </span>
  );
}

/** Renders MTG Oracle text safely as React nodes with inline mana symbol pills. */
export function OracleTextView({
  text,
  className = '',
}: {
  text?: string;
  className?: string;
}): React.JSX.Element | null {
  if (!text) return null;
  const paragraphs = text.split('\n');

  return (
    <div className={`space-y-1.5 ${className}`}>
      {paragraphs.map((para, pIdx) => {
        const parts = para.split(/(\{[^}]+\})/g);
        return (
          <p key={pIdx} className="leading-relaxed">
            {parts.map((part, idx) => {
              if (part.startsWith('{') && part.endsWith('}')) {
                return (
                  <span key={idx} className="inline-flex align-middle mx-0.5">
                    <ManaSymbol symbol={part.slice(1, -1)} size="xs" />
                  </span>
                );
              }
              return <React.Fragment key={idx}>{part}</React.Fragment>;
            })}
          </p>
        );
      })}
    </div>
  );
}

/** Compact indicator for the card's hybrid automation tier. */
export function AutomationBadge({
  tier,
  compact = false,
}: {
  tier: AutomationTier;
  compact?: boolean;
}): React.JSX.Element {
  const config: Record<
    AutomationTier,
    { label: string; shortLabel: string; color: string; bg: string; title: string }
  > = {
    scripted: {
      label: 'Scripted',
      shortLabel: 'Auto',
      color: 'var(--status-success)',
      bg: 'rgba(34, 197, 94, 0.14)',
      title: 'Hand-scripted Commander staple automation',
    },
    compiled: {
      label: 'Compiled',
      shortLabel: 'Auto',
      color: 'var(--accent-hover)',
      bg: 'var(--mtg-accent-soft-bg, rgba(59, 130, 246, 0.14))',
      title: 'Automatically compiled from Oracle text',
    },
    partial: {
      label: 'Partial',
      shortLabel: 'Partial',
      color: 'var(--status-warning)',
      bg: 'rgba(251, 191, 36, 0.14)',
      title: 'Core stats automated; secondary rules text uses Tabletop Assist',
    },
    manual: {
      label: 'Manual Assist',
      shortLabel: 'Assist',
      color: 'var(--text-secondary)',
      bg: 'rgba(164, 176, 195, 0.14)',
      title: 'Resolved with Tabletop Assist controls',
    },
  };

  const c = config[tier];
  return (
    <span
      title={c.title}
      className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium tracking-wide uppercase leading-none shrink-0"
      style={{
        color: c.color,
        backgroundColor: c.bg,
        border: `1px solid ${c.color}33`,
      }}
    >
      {compact ? c.shortLabel : c.label}
    </span>
  );
}

/** Formats a TargetRef into a readable card or player label. */
export function formatTargetRef(state: GameState, target: TargetRef): string {
  if (target.type === 'player') {
    const p = state.players.find((pl) => pl.id === target.playerId);
    return p ? p.name : 'Player';
  }
  if (target.type === 'card') {
    const inst = state.cards[target.instanceId];
    return inst ? inst.card.name : 'Permanent';
  }
  const item = state.stack.find((s) => s.id === target.stackItemId);
  return item ? `${item.cardName} (Stack)` : 'Spell on Stack';
}

/** Target descriptor derived purely from the engine's compiled card output for pre-cast UI picking. */
export interface SpellTargetPromptSpec {
  label: string;
  allowPlayers: boolean;
  allowStack: boolean;
  allowGraveyards: boolean;
  allowBattlefield: boolean;
  battlefieldFilter?: 'creature' | 'artifact' | 'enchantment' | 'permanent' | 'nonland';
  nonCreatureStackOnly?: boolean;
  ownGraveyardOnly?: boolean;
}

function targetSpecFromAction(action: CompiledEffectAction): SpellTargetPromptSpec | null {
  switch (action.type) {
    case 'deal_damage':
      if (action.target === 'any') {
        return { label: 'Any target (creature or player)', allowPlayers: true, allowStack: false, allowGraveyards: false, allowBattlefield: true, battlefieldFilter: 'creature' };
      }
      if (action.target === 'creature') {
        return { label: 'Target creature', allowPlayers: false, allowStack: false, allowGraveyards: false, allowBattlefield: true, battlefieldFilter: 'creature' };
      }
      if (action.target === 'player') {
        return { label: 'Target player', allowPlayers: true, allowStack: false, allowGraveyards: false, allowBattlefield: false };
      }
      return null;
    case 'destroy':
      if (action.target === 'target_creature') {
        return { label: 'Target creature', allowPlayers: false, allowStack: false, allowGraveyards: false, allowBattlefield: true, battlefieldFilter: 'creature' };
      }
      if (action.target === 'target_artifact') {
        return { label: 'Target artifact', allowPlayers: false, allowStack: false, allowGraveyards: false, allowBattlefield: true, battlefieldFilter: 'artifact' };
      }
      if (action.target === 'target_enchantment') {
        return { label: 'Target enchantment', allowPlayers: false, allowStack: false, allowGraveyards: false, allowBattlefield: true, battlefieldFilter: 'enchantment' };
      }
      if (action.target === 'target_permanent') {
        return { label: 'Target permanent', allowPlayers: false, allowStack: false, allowGraveyards: false, allowBattlefield: true, battlefieldFilter: 'permanent' };
      }
      if (action.target === 'target_nonland_permanent') {
        return { label: 'Target nonland permanent', allowPlayers: false, allowStack: false, allowGraveyards: false, allowBattlefield: true, battlefieldFilter: 'nonland' };
      }
      return null;
    case 'exile':
      if (action.target === 'target_creature') {
        return { label: 'Target creature', allowPlayers: false, allowStack: false, allowGraveyards: false, allowBattlefield: true, battlefieldFilter: 'creature' };
      }
      if (action.target === 'target_permanent') {
        return { label: 'Target permanent', allowPlayers: false, allowStack: false, allowGraveyards: false, allowBattlefield: true, battlefieldFilter: 'permanent' };
      }
      if (action.target === 'target_nonland_permanent') {
        return { label: 'Target nonland permanent', allowPlayers: false, allowStack: false, allowGraveyards: false, allowBattlefield: true, battlefieldFilter: 'nonland' };
      }
      if (action.target === 'target_graveyard_card') {
        return { label: 'Target card in a graveyard', allowPlayers: false, allowStack: false, allowGraveyards: true, allowBattlefield: false };
      }
      return null;
    case 'bounce':
      if (action.target === 'target_creature') {
        return { label: 'Target creature', allowPlayers: false, allowStack: false, allowGraveyards: false, allowBattlefield: true, battlefieldFilter: 'creature' };
      }
      if (action.target === 'target_nonland_permanent') {
        return { label: 'Target nonland permanent', allowPlayers: false, allowStack: false, allowGraveyards: false, allowBattlefield: true, battlefieldFilter: 'nonland' };
      }
      if (action.target === 'target_permanent') {
        return { label: 'Target permanent', allowPlayers: false, allowStack: false, allowGraveyards: false, allowBattlefield: true, battlefieldFilter: 'permanent' };
      }
      return null;
    case 'counter_spell':
      return {
        label: action.target === 'target_noncreature_spell' ? 'Target noncreature spell' : 'Target spell',
        allowPlayers: false,
        allowStack: true,
        allowGraveyards: false,
        allowBattlefield: false,
        nonCreatureStackOnly: action.target === 'target_noncreature_spell',
      };
    case 'add_counters':
    case 'pump_until_eot':
      if (action.target === 'target_creature') {
        return { label: 'Target creature', allowPlayers: false, allowStack: false, allowGraveyards: false, allowBattlefield: true, battlefieldFilter: 'creature' };
      }
      return null;
    case 'tap_or_untap':
      if (action.target === 'target_creature') {
        return { label: 'Target creature', allowPlayers: false, allowStack: false, allowGraveyards: false, allowBattlefield: true, battlefieldFilter: 'creature' };
      }
      if (action.target === 'target_permanent') {
        return { label: 'Target permanent', allowPlayers: false, allowStack: false, allowGraveyards: false, allowBattlefield: true, battlefieldFilter: 'permanent' };
      }
      return null;
    case 'draw':
    case 'gain_life':
    case 'lose_life':
    case 'mill':
    case 'discard':
    case 'sacrifice':
      if (action.target === 'target_player') {
        return { label: 'Target player', allowPlayers: true, allowStack: false, allowGraveyards: false, allowBattlefield: false };
      }
      return null;
    case 'reanimate':
      return {
        label:
          action.target === 'own_graveyard_creature'
            ? 'Target creature in your graveyard'
            : 'Target creature in a graveyard',
        allowPlayers: false,
        allowStack: false,
        allowGraveyards: true,
        allowBattlefield: false,
        ownGraveyardOnly: action.target === 'own_graveyard_creature',
      };
    default:
      return null;
  }
}

/** Uses the engine's compiler & mana parser to detect whether casting this card needs a pre-cast target or X value. */
export function inspectCastRequirements(card: CardData): {
  targetSpec: SpellTargetPromptSpec | null;
  needsX: boolean;
} {
  const parsedMana = parseManaCost(card.manaCost || '');
  const needsX = parsedMana.xCount > 0;
  const compiled = compileCard(card);
  let targetSpec: SpellTargetPromptSpec | null = null;

  for (const effect of compiled.effects) {
    if (effect.timing === 'spell_resolution') {
      for (const action of effect.actions) {
        const spec = targetSpecFromAction(action);
        if (spec) {
          targetSpec = spec;
          break;
        }
      }
    }
    if (targetSpec) break;
  }

  return { targetSpec, needsX };
}

/** Checks whether a battlefield permanent matches a SpellTargetPromptSpec display filter. */
export function matchesBattlefieldTargetSpec(
  instance: CardInstance,
  spec: SpellTargetPromptSpec,
): boolean {
  if (!spec.allowBattlefield) return false;
  const tl = instance.card.typeLine.toLowerCase();
  switch (spec.battlefieldFilter) {
    case 'creature':
      return tl.includes('creature');
    case 'artifact':
      return tl.includes('artifact');
    case 'enchantment':
      return tl.includes('enchantment');
    case 'nonland':
      return !tl.includes('land');
    case 'permanent':
    default:
      return true;
  }
}

/** Formats an elimination reason cleanly for UI badges. */
export function formatEliminationReason(reason?: string): string {
  switch (reason) {
    case 'commander_damage':
      return '21+ Commander Damage';
    case 'poison':
      return '10+ Poison';
    case 'deck_out':
      return 'Empty Library';
    case 'concede':
      return 'Conceded';
    case 'effect':
      return 'Card Effect';
    case 'life':
    default:
      return '0 Life';
  }
}
