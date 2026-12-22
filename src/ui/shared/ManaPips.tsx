import type { AutomationTier, CardData, ManaColor } from '@/types';

const MANA_BG: Record<ManaColor, string> = {
  W: 'var(--mana-w)',
  U: 'var(--mana-u)',
  B: 'var(--mana-b)',
  R: 'var(--mana-r)',
  G: 'var(--mana-g)',
  C: 'var(--mana-c)',
};

const MANA_TEXT: Record<ManaColor, string> = {
  W: '#16181d',
  U: '#0b1220',
  B: '#0f0c16',
  R: '#1a0c0a',
  G: '#091810',
  C: '#111318',
};

const MANA_ORDER: ManaColor[] = ['W', 'U', 'B', 'R', 'G', 'C'];

export function parseManaSymbols(manaCost?: string): string[] {
  if (!manaCost) return [];
  const matches = manaCost.match(/\{([^}]+)\}/g);
  if (!matches) return [];
  return matches.map((m) => m.slice(1, -1).toUpperCase());
}

function getSymbolStyle(symbol: string): { backgroundColor: string; color: string; borderColor: string } {
  const clean = symbol.replace(/\/P$/i, '');
  if (clean in MANA_BG) {
    const key = clean as ManaColor;
    return {
      backgroundColor: MANA_BG[key],
      color: MANA_TEXT[key],
      borderColor: 'rgba(0,0,0,0.22)',
    };
  }
  if (clean.includes('/')) {
    const first = clean.split('/')[0] as ManaColor;
    if (first in MANA_BG) {
      return {
        backgroundColor: MANA_BG[first],
        color: MANA_TEXT[first],
        borderColor: 'var(--border-strong)',
      };
    }
  }
  return {
    backgroundColor: 'var(--bg-elevated)',
    color: 'var(--text-primary)',
    borderColor: 'var(--border-strong)',
  };
}

export function ManaCostDisplay({
  manaCost,
  size = 'sm',
}: {
  manaCost?: string;
  size?: 'xs' | 'sm' | 'md';
}) {
  const symbols = parseManaSymbols(manaCost);
  if (symbols.length === 0) return null;

  const dim =
    size === 'xs'
      ? 'h-4 min-w-4 text-[10px] px-1'
      : size === 'md'
        ? 'h-6 min-w-6 text-xs px-1.5'
        : 'h-[18px] min-w-[18px] text-[10px] px-1';

  return (
    <span className="inline-flex items-center gap-0.5 shrink-0" aria-label={`Mana cost ${manaCost}`}>
      {symbols.map((sym, idx) => {
        const style = getSymbolStyle(sym);
        return (
          <span
            key={`${sym}-${idx}`}
            className={`inline-flex items-center justify-center rounded-full font-semibold leading-none border ${dim}`}
            style={{
              ...style,
              fontFamily: 'var(--font-mono)',
            }}
          >
            {sym}
          </span>
        );
      })}
    </span>
  );
}

export function ColorIdentityPips({
  colors,
  size = 'sm',
  showColorlessFallback = true,
}: {
  colors: ManaColor[];
  size?: 'xs' | 'sm' | 'md';
  showColorlessFallback?: boolean;
}) {
  const uniqueOrdered = MANA_ORDER.filter((c) => colors.includes(c) && c !== 'C');
  const display: ManaColor[] =
    uniqueOrdered.length > 0 ? uniqueOrdered : showColorlessFallback ? ['C'] : [];

  const dim =
    size === 'xs'
      ? 'h-3.5 w-3.5 text-[9px]'
      : size === 'md'
        ? 'h-5 w-5 text-[11px]'
        : 'h-4 w-4 text-[10px]';

  return (
    <span className="inline-flex items-center gap-1" aria-label={`Color identity ${display.join('')}`}>
      {display.map((c) => (
        <span
          key={c}
          title={c}
          className={`inline-flex items-center justify-center rounded-full font-bold leading-none border ${dim}`}
          style={{
            backgroundColor: MANA_BG[c],
            color: MANA_TEXT[c],
            borderColor: 'rgba(0,0,0,0.25)',
            fontFamily: 'var(--font-mono)',
          }}
        >
          {c}
        </span>
      ))}
    </span>
  );
}

export function AutomationTierBadge({
  tier,
  verbose = false,
}: {
  tier: AutomationTier;
  verbose?: boolean;
}) {
  const isAuto = tier === 'scripted' || tier === 'compiled';
  const isPartial = tier === 'partial';

  const label = verbose
    ? tier === 'scripted'
      ? 'Scripted Staple'
      : tier === 'compiled'
        ? 'Auto-Compiled'
        : tier === 'partial'
          ? 'Partial Auto + Assist'
          : 'Tabletop Assist'
    : isAuto
      ? 'Auto'
      : 'Assist';

  const color = isAuto
    ? 'var(--status-success)'
    : isPartial
      ? 'var(--status-warning)'
      : 'var(--text-secondary)';

  return (
    <span
      className="inline-flex items-center px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider border shrink-0"
      style={{
        color,
        borderColor: 'var(--border-subtle)',
        backgroundColor: 'var(--bg-canvas)',
        borderRadius: 'var(--radius-sm)',
      }}
      title={
        tier === 'scripted'
          ? 'Hand-scripted Commander staple'
          : tier === 'compiled'
            ? 'Automatically compiled from Oracle text'
            : tier === 'partial'
              ? 'Core mechanics automated; secondary text uses Tabletop Assist'
              : 'Resolved with Tabletop Assist manual controls'
      }
    >
      {label}
    </span>
  );
}

export function sanitizeImageUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  const trimmed = url.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function getCardImageUrl(
  card?: CardData | null,
  variant: 'small' | 'normal' | 'artCrop' = 'normal'
): string | undefined {
  if (!card) return undefined;
  const candidates = [
    card.imageUris?.[variant],
    card.cardFaces?.[0]?.imageUris?.[variant],
    card.imageUris?.normal,
    card.cardFaces?.[0]?.imageUris?.normal,
    card.imageUris?.small,
  ];
  for (const candidate of candidates) {
    const safe = sanitizeImageUrl(candidate);
    if (safe) return safe;
  }
  if (!card.name) return undefined;

  const version = variant === 'artCrop' ? 'art_crop' : variant === 'small' ? 'small' : 'normal';
  return `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(card.name)}&format=image&version=${version}`;
}

export function getPrimaryCardType(typeLine?: string): string {
  if (!typeLine) return 'Other';
  const front = typeLine.split('//')[0] ?? typeLine;
  const lower = front.toLowerCase();
  if (lower.includes('land')) return 'Land';
  if (lower.includes('creature')) return 'Creature';
  if (lower.includes('planeswalker')) return 'Planeswalker';
  if (lower.includes('instant')) return 'Instant';
  if (lower.includes('sorcery')) return 'Sorcery';
  if (lower.includes('artifact')) return 'Artifact';
  if (lower.includes('enchantment')) return 'Enchantment';
  if (lower.includes('battle')) return 'Battle';
  return 'Other';
}

export function formatDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return '0m';
  const rounded = Math.round(totalSeconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const seconds = rounded % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}
