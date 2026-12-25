import type React from 'react';
import type { CardInstance } from '@/types';
import { getDedicatedZoneCategory, type DedicatedZoneCategory } from './helpers';

export type CardDragSource = 'hand' | 'command' | 'battlefield';

export type BoardZoneTarget = DedicatedZoneCategory;

export interface CardDragPayload {
  source: CardDragSource;
  instanceId: string;
  cardName: string;
  isLand?: boolean;
}

export const CARD_DRAG_MIME = 'application/x-bh-mtg-card';
export const ZONE_OVERRIDE_PREFIX = '__zone:';

const VALID_ZONES = new Set<BoardZoneTarget>([
  'creatures',
  'lands',
  'artifacts',
  'enchantments',
  'other',
]);

// Module-level active drag cache so `dragOver` handlers can inspect payload reliably across browsers
let currentDragPayload: CardDragPayload | null = null;

export function getActiveCardDrag(): CardDragPayload | null {
  return currentDragPayload;
}

export function setActiveCardDrag(payload: CardDragPayload | null): void {
  currentDragPayload = payload;
}

export function encodeCardDrag(e: React.DragEvent, payload: CardDragPayload): void {
  currentDragPayload = payload;
  try {
    e.dataTransfer.effectAllowed = 'move';
    const serialized = JSON.stringify(payload);
    e.dataTransfer.setData(CARD_DRAG_MIME, serialized);
    e.dataTransfer.setData('text/plain', serialized);
  } catch {
    // Some headless/test DataTransfer shims reject custom MIME types; module fallback handles it.
  }
}

export function decodeCardDrag(e: React.DragEvent): CardDragPayload | null {
  try {
    const raw =
      e.dataTransfer?.getData(CARD_DRAG_MIME) || e.dataTransfer?.getData('text/plain');
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CardDragPayload>;
      if (
        parsed &&
        typeof parsed.instanceId === 'string' &&
        (parsed.source === 'hand' || parsed.source === 'command' || parsed.source === 'battlefield')
      ) {
        return {
          source: parsed.source,
          instanceId: parsed.instanceId,
          cardName: typeof parsed.cardName === 'string' ? parsed.cardName : 'Card',
          isLand: Boolean(parsed.isLand),
        };
      }
    }
  } catch {
    // Fall back to module state
  }
  return currentDragPayload;
}

export function clearCardDrag(): void {
  currentDragPayload = null;
}

/** Resolves which visual tabletop area a battlefield permanent currently belongs to. */
export function resolveBoardPlacement(
  instance: CardInstance,
  turnNumber?: number,
): { kind: 'zone'; zone: BoardZoneTarget } | { kind: 'custom'; groupName: string } {
  const raw = instance.customGroup?.trim();
  if (raw) {
    if (raw.startsWith(ZONE_OVERRIDE_PREFIX)) {
      const zone = raw.slice(ZONE_OVERRIDE_PREFIX.length) as BoardZoneTarget;
      if (VALID_ZONES.has(zone)) {
        return { kind: 'zone', zone };
      }
    }
    return { kind: 'custom', groupName: raw };
  }
  return { kind: 'zone', zone: getDedicatedZoneCategory(instance, turnNumber) };
}

/** Computes the `SET_CUSTOM_GROUP` value when dropping a battlefield permanent into a standard tray. */
export function computeCustomGroupForZoneDrop(
  instance: CardInstance,
  targetZone: BoardZoneTarget,
  turnNumber?: number,
): string | null {
  const natural = getDedicatedZoneCategory(instance, turnNumber);
  if (natural === targetZone) {
    return null;
  }
  return `${ZONE_OVERRIDE_PREFIX}${targetZone}`;
}
