import React from 'react';
import type { QuickTablePingId, RoomTablePing } from '@/types';

export const TABLE_PING_THROTTLE_MS = 2000;
export const TABLE_PING_TTL_MS = 4500;

export const QUICK_TABLE_PINGS: Array<{
  id: QuickTablePingId;
  label: string;
  accent: string;
}> = [
  { id: 'thinking', label: 'Thinking…', accent: 'var(--accent-hover)' },
  { id: 'in_response', label: 'Hold on, in response!', accent: 'var(--status-warning)' },
  { id: 'nice', label: 'Nice!', accent: 'var(--status-buff)' },
  { id: 'oops', label: 'Oops!', accent: 'var(--status-damage)' },
  { id: 'pass_turn', label: 'Pass the turn?', accent: 'var(--text-primary)' },
  { id: 'good_game', label: 'Good game!', accent: 'var(--status-success)' },
];

export function SeatPingBubble({
  ping,
  align = 'center',
}: {
  ping: RoomTablePing;
  align?: 'left' | 'center' | 'right';
}): React.JSX.Element {
  const preset = QUICK_TABLE_PINGS.find((p) => p.id === ping.pingId);
  const accentColor = preset?.accent ?? 'var(--accent-hover)';
  const alignClass =
    align === 'left'
      ? 'left-2'
      : align === 'right'
        ? 'right-2'
        : 'left-1/2 -translate-x-1/2';

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid={`seat-ping-bubble-${ping.senderPlayerId}`}
      className={`pointer-events-none absolute -top-2.5 ${alignClass} z-40 mtg-ping-bubble`}
    >
      <div
        className="relative inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold shadow-xl border whitespace-nowrap max-w-[230px]"
        style={{
          backgroundColor: 'var(--mtg-popover-bg, var(--bg-elevated))',
          borderColor: accentColor,
          color: 'var(--text-primary)',
          boxShadow: '0 8px 24px rgba(0, 0, 0, 0.55)',
        }}
      >
        <span
          className="w-1.5 h-1.5 rounded-full shrink-0"
          style={{ backgroundColor: accentColor }}
        />
        <span className="truncate">{ping.message}</span>
      </div>
    </div>
  );
}
