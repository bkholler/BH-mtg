import type { JSX } from 'react';
import { normalizeKeywordKey, type CanonicalKeyword } from './cardVfx';

interface KeywordMeta {
  label: string;
  hint: string;
  accent: string;
  bg: string;
  border: string;
}

const KEYWORD_META: Record<CanonicalKeyword, KeywordMeta> = {
  flying: {
    label: 'Flying',
    hint: 'Can only be blocked by creatures with flying or reach.',
    accent: '#93c5fd',
    bg: 'rgba(30, 58, 138, 0.42)',
    border: 'rgba(147, 197, 253, 0.36)',
  },
  trample: {
    label: 'Trample',
    hint: 'Excess combat damage is dealt to the defending player or planeswalker.',
    accent: '#6ee7b7',
    bg: 'rgba(6, 78, 59, 0.44)',
    border: 'rgba(110, 231, 183, 0.35)',
  },
  deathtouch: {
    label: 'Deathtouch',
    hint: 'Any amount of damage this deals to a creature is lethal.',
    accent: '#34d399',
    bg: 'rgba(6, 78, 59, 0.52)',
    border: 'rgba(52, 211, 153, 0.42)',
  },
  lifelink: {
    label: 'Lifelink',
    hint: 'Damage dealt by this creature also causes you to gain that much life.',
    accent: '#fde68a',
    bg: 'rgba(120, 53, 15, 0.42)',
    border: 'rgba(253, 230, 138, 0.38)',
  },
  'first-strike': {
    label: 'First Strike',
    hint: 'Deals combat damage before creatures without first strike.',
    accent: '#e2e8f0',
    bg: 'rgba(51, 65, 85, 0.54)',
    border: 'rgba(203, 213, 225, 0.38)',
  },
  'double-strike': {
    label: 'Double Strike',
    hint: 'Deals both first-strike and regular combat damage.',
    accent: '#fef08a',
    bg: 'rgba(113, 63, 18, 0.48)',
    border: 'rgba(254, 240, 138, 0.42)',
  },
  vigilance: {
    label: 'Vigilance',
    hint: 'Attacking does not cause this creature to tap.',
    accent: '#f4eed7',
    bg: 'rgba(71, 66, 52, 0.5)',
    border: 'rgba(244, 238, 215, 0.36)',
  },
  haste: {
    label: 'Haste',
    hint: 'Can attack and activate tap abilities the turn it enters.',
    accent: '#fb923c',
    bg: 'rgba(124, 45, 18, 0.46)',
    border: 'rgba(251, 146, 60, 0.4)',
  },
  hexproof: {
    label: 'Hexproof',
    hint: 'Cannot be the target of spells or abilities opponents control.',
    accent: '#38bdf8',
    bg: 'rgba(12, 74, 110, 0.48)',
    border: 'rgba(56, 189, 248, 0.4)',
  },
  shroud: {
    label: 'Shroud',
    hint: 'Cannot be the target of spells or abilities from any player.',
    accent: '#c4b5fd',
    bg: 'rgba(76, 29, 149, 0.44)',
    border: 'rgba(196, 181, 253, 0.38)',
  },
  indestructible: {
    label: 'Indestructible',
    hint: 'Destroy effects and lethal damage do not destroy this permanent.',
    accent: '#fbbf24',
    bg: 'rgba(120, 53, 15, 0.5)',
    border: 'rgba(251, 191, 36, 0.46)',
  },
  menace: {
    label: 'Menace',
    hint: 'Cannot be blocked except by two or more creatures.',
    accent: '#f87171',
    bg: 'rgba(127, 29, 29, 0.48)',
    border: 'rgba(248, 113, 113, 0.4)',
  },
  reach: {
    label: 'Reach',
    hint: 'Can block creatures with flying.',
    accent: '#86efac',
    bg: 'rgba(20, 83, 45, 0.44)',
    border: 'rgba(134, 239, 172, 0.35)',
  },
  defender: {
    label: 'Defender',
    hint: 'Cannot attack.',
    accent: '#cbd5e1',
    bg: 'rgba(30, 41, 59, 0.55)',
    border: 'rgba(148, 163, 184, 0.36)',
  },
  flash: {
    label: 'Flash',
    hint: 'May be cast any time you could cast an instant.',
    accent: '#60a5fa',
    bg: 'rgba(30, 58, 138, 0.48)',
    border: 'rgba(96, 165, 250, 0.4)',
  },
  ward: {
    label: 'Ward',
    hint: 'Opponent spells or abilities targeting this are countered unless they pay its ward cost.',
    accent: '#7dd3fc',
    bg: 'rgba(12, 74, 110, 0.44)',
    border: 'rgba(125, 211, 252, 0.38)',
  },
};

const FALLBACK_META: KeywordMeta = {
  label: 'Keyword',
  hint: 'Special card ability.',
  accent: '#cbd5e1',
  bg: 'rgba(30, 41, 59, 0.55)',
  border: 'rgba(148, 163, 184, 0.32)',
};

function KeywordSvgIcon({
  keyword,
  color,
  size,
}: {
  keyword: CanonicalKeyword | null;
  color: string;
  size: number;
}): JSX.Element {
  const shared = {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: color,
    strokeWidth: 1.4,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    className: 'shrink-0',
  };

  switch (keyword) {
    case 'flying':
      return (
        <svg {...shared}>
          <path d="M2.5 11.5C3.5 7 7 4 13.5 3.5C12 6.8 9.8 9.2 6.5 10.5" />
          <path d="M4.8 12.2C6.8 11.4 8.8 10.2 10.8 8.3" />
          <path d="M2.5 11.5L5 12.5" />
        </svg>
      );
    case 'trample':
      return (
        <svg {...shared}>
          <path d="M2.5 12.5H13.5" />
          <path d="M4.5 10.5L6.5 4.5H10.5L12 10.5" />
          <path d="M6.5 10.5V7.5M9.5 10.5V7.5" />
        </svg>
      );
    case 'deathtouch':
      return (
        <svg {...shared}>
          <path d="M8 2.2C5.4 5.6 4.2 7.8 4.2 9.8A3.8 3.8 0 0 0 11.8 9.8C11.8 7.8 10.6 5.6 8 2.2Z" />
          <path d="M6.8 10.2C6.8 11.1 7.3 11.7 8 11.9" />
        </svg>
      );
    case 'lifelink':
      return (
        <svg {...shared}>
          <path d="M8 13.2L3.3 8.8A2.8 2.8 0 0 1 7.2 4.8L8 5.6L8.8 4.8A2.8 2.8 0 0 1 12.7 8.8L8 13.2Z" />
          <path d="M8 6.8V10.4M6.2 8.6H9.8" />
        </svg>
      );
    case 'first-strike':
      return (
        <svg {...shared}>
          {/* Crisp angled single spear/blade (distinct from Flash's lightning bolt) */}
          <path d="M3 13L12.8 3.2" />
          <path d="M9.6 3.2H12.8V6.4" />
          <path d="M5.4 8.2L7.8 10.6" />
          <path d="M2.6 8.6L5.4 5.8" strokeOpacity="0.6" />
        </svg>
      );
    case 'double-strike':
      return (
        <svg {...shared}>
          <path d="M3 12.5L12.5 3" />
          <path d="M10 3H12.5V5.5" />
          <path d="M3.5 3.5L13 13" />
          <path d="M3.5 6V3.5H6" />
        </svg>
      );
    case 'vigilance':
      return (
        <svg {...shared}>
          <path d="M1.8 8C3.3 5.2 5.4 4 8 4C10.6 4 12.7 5.2 14.2 8C12.7 10.8 10.6 12 8 12C5.4 12 3.3 10.8 1.8 8Z" />
          <circle cx="8" cy="8" r="1.9" />
        </svg>
      );
    case 'haste':
      return (
        <svg {...shared}>
          <path d="M8.8 2.2C9.4 4.8 7.4 6 7.4 7.7C7.4 8.6 8.1 9.2 8.9 9.2C10.2 9.2 10.8 7.8 10.4 6.2C12 7.4 12.8 9 12.4 10.8C11.9 12.7 10.1 13.8 8 13.8C5.4 13.8 3.6 11.9 3.8 9.2C4 6.5 6.4 4.6 8.8 2.2Z" />
        </svg>
      );
    case 'hexproof':
      return (
        <svg {...shared}>
          <path d="M8 2L13 4.8V11.2L8 14L3 11.2V4.8L8 2Z" />
          <path d="M8 5.2L10.4 6.6V9.4L8 10.8L5.6 9.4V6.6L8 5.2Z" />
        </svg>
      );
    case 'shroud':
      return (
        <svg {...shared}>
          <path d="M8 2.2L13.2 8L8 13.8L2.8 8L8 2.2Z" />
          <path d="M5.5 8C6.3 6.8 9.7 6.8 10.5 8" />
          <path d="M6.2 10.1H9.8" />
        </svg>
      );
    case 'indestructible':
      return (
        <svg {...shared}>
          <path d="M8 2L13 4V8.3C13 11.2 10.9 13.1 8 14C5.1 13.1 3 11.2 3 8.3V4L8 2Z" />
          <path d="M8 5.2V10.6M5.8 7.5H10.2" />
        </svg>
      );
    case 'menace':
      return (
        <svg {...shared}>
          <path d="M3.2 4.5L5.8 12L7.5 6.8" />
          <path d="M12.8 4.5L10.2 12L8.5 6.8" />
          <path d="M4.2 3.5H11.8" />
        </svg>
      );
    case 'reach':
      return (
        <svg {...shared}>
          <path d="M3.5 11.5C4.5 7 7 4.5 11.5 3.5" />
          <path d="M5.5 12.5L12.5 5.5" />
          <path d="M9.5 5.5H12.5V8.5" />
        </svg>
      );
    case 'defender':
      return (
        <svg {...shared}>
          <path d="M3 13H13" />
          <path d="M4.2 13V4.5H6.2V6.3H9.8V4.5H11.8V13" />
          <path d="M7.2 13V9.6H8.8V13" />
        </svg>
      );
    case 'flash':
      return (
        <svg {...shared}>
          <path d="M8.8 1.8L3.8 8.4H7.6L6.8 14.2L12.2 7.2H8.2L8.8 1.8Z" />
        </svg>
      );
    case 'ward':
      return (
        <svg {...shared}>
          <path d="M8 2L12.8 4.4V8.4C12.8 11 10.7 12.9 8 13.8C5.3 12.9 3.2 11 3.2 8.4V4.4L8 2Z" />
          <circle cx="8" cy="7.8" r="1.8" />
        </svg>
      );
    default:
      return (
        <svg {...shared}>
          <path d="M8 2.4L9.7 6.3L13.6 8L9.7 9.7L8 13.6L6.3 9.7L2.4 8L6.3 6.3L8 2.4Z" />
        </svg>
      );
  }
}

export interface KeywordBadgeStripProps {
  keywords: string[];
  compact?: boolean;
  maxVisible?: number;
}

/**
 * Renders crisp inline SVG MTG keyword badges with accessible tooltips.
 * Supports `compact` mode (icon-only chips for MTG Arena Art Tiles) and full
 * labeled mode (for card inspectors & hover previews).
 */
export function KeywordBadgeStrip({
  keywords,
  compact = false,
  maxVisible,
}: KeywordBadgeStripProps): JSX.Element | null {
  const deduped: Array<{ raw: string; canonical: CanonicalKeyword | null; display: string }> = [];
  const seen = new Set<string>();

  for (const raw of keywords) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const canonical = normalizeKeywordKey(trimmed);
    const dedupeKey = canonical ?? trimmed.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const meta = canonical ? KEYWORD_META[canonical] : null;
    const display =
      canonical === 'ward' && trimmed.length > 4
        ? trimmed
        : meta?.label ?? trimmed;

    deduped.push({ raw: trimmed, canonical, display });
  }

  if (deduped.length === 0) return null;

  const limit = maxVisible ?? (compact ? 4 : deduped.length);
  const visible = deduped.slice(0, Math.max(1, limit));
  const hidden = deduped.slice(visible.length);

  return (
    <div
      role="list"
      aria-label="Card keywords"
      className={`inline-flex flex-wrap items-center ${compact ? 'gap-1' : 'gap-1.5'}`}
      data-testid="keyword-badge-strip"
    >
      {visible.map(({ canonical, display, raw }) => {
        const meta = canonical ? KEYWORD_META[canonical] : FALLBACK_META;
        const tooltip = `${display} — ${meta.hint}`;

        return (
          <span
            key={canonical ?? raw.toLowerCase()}
            role="listitem"
            title={tooltip}
            aria-label={`${display}: ${meta.hint}`}
            data-keyword={canonical ?? raw.toLowerCase()}
            className={
              compact
                ? 'inline-flex items-center justify-center rounded px-1 py-0.5 leading-none backdrop-blur-xs select-none'
                : 'inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium tracking-tight leading-tight select-none'
            }
            style={{
              backgroundColor: meta.bg,
              border: `1px solid ${meta.border}`,
              color: meta.accent,
            }}
          >
            <KeywordSvgIcon
              keyword={canonical}
              color={meta.accent}
              size={compact ? 12 : 13}
            />
            {!compact && <span>{display}</span>}
          </span>
        );
      })}

      {hidden.length > 0 && (
        <span
          role="listitem"
          title={`More keywords: ${hidden.map((h) => h.display).join(', ')}`}
          aria-label={`${hidden.length} more keywords: ${hidden.map((h) => h.display).join(', ')}`}
          className="inline-flex items-center justify-center rounded px-1.5 py-0.5 text-[10px] font-semibold leading-none select-none"
          style={{
            backgroundColor: 'rgba(20, 24, 32, 0.82)',
            border: '1px solid rgba(148, 163, 184, 0.35)',
            color: '#cbd5e1',
          }}
        >
          +{hidden.length}
        </span>
      )}
    </div>
  );
}
