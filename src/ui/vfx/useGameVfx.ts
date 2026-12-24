import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CardInstance, GameLogEntry, GameState, PlayerState, StackItem } from '@/types';
import type { CardVfxPulse, GameVfxState, VfxDiffResult, VfxEvent, VfxEventKind } from './types';

const PULSE_DURATION_MS = 1900;
const LIFE_DELTA_DURATION_MS = 2100;
const EVENT_DURATION_MS = 2500;
const MAX_STORED_EVENTS = 12;
const MASS_BATCH_THRESHOLD = 3;
const MAX_MASS_CARD_PULSES = 16;

const PULSE_PRIORITY: Record<CardVfxPulse, number> = {
  summon: 1,
  buff: 2,
  damage: 3,
  counter: 4,
  exile: 5,
  destroy: 6,
  steal: 7,
};

function getPlayerName(state: GameState, playerId: string): string {
  return state.players.find((p) => p.id === playerId)?.name ?? playerId;
}

function isLandCard(card: CardInstance): boolean {
  return card.card.typeLine.toLowerCase().includes('land');
}

function hasCommanderDamageIncrease(prevPlayer: PlayerState, nextPlayer: PlayerState): boolean {
  for (const [cmdId, nextDmg] of Object.entries(nextPlayer.commanderDamageTaken)) {
    const prevDmg = prevPlayer.commanderDamageTaken[cmdId] ?? 0;
    if (nextDmg > prevDmg) return true;
  }
  return false;
}

function didCommanderTaxIncrease(
  prevPlayer: PlayerState | undefined,
  nextPlayer: PlayerState | undefined,
  instanceId: string,
): boolean {
  if (!prevPlayer || !nextPlayer) return false;
  return (nextPlayer.commanderTax[instanceId] ?? 0) > (prevPlayer.commanderTax[instanceId] ?? 0);
}

function matchCounteredStackItem(
  logEntry: GameLogEntry,
  removedStackItems: StackItem[],
  usedStackIds: Set<string>,
): StackItem | undefined {
  const candidates = removedStackItems.filter((item) => !usedStackIds.has(item.id));
  if (candidates.length === 0) return undefined;

  if (logEntry.cardName) {
    const byLogCardName = candidates.find((item) => item.cardName === logEntry.cardName);
    if (byLogCardName) return byLogCardName;
  }

  const lowerMsg = logEntry.message.toLowerCase();
  const isCounteredIdx = lowerMsg.indexOf('is countered');
  if (isCounteredIdx > 0) {
    const prefix = lowerMsg.slice(0, isCounteredIdx).trim();
    const byPrefix = candidates.find((item) => prefix.includes(item.cardName.toLowerCase()));
    if (byPrefix) return byPrefix;
  }

  const byMsg = candidates.find((item) => lowerMsg.includes(item.cardName.toLowerCase()));
  if (byMsg) return byMsg;

  return candidates[0];
}

function formatNamePreview(names: string[]): string {
  if (names.length <= 2) return names.join(', ');
  return `${names[0]}, ${names[1]} +${names.length - 2} more`;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

interface PendingCardEntry {
  instanceId: string;
  cardName: string;
  playerId: string;
  detail: string;
  amount?: number;
}

/**
 * Pure deterministic diffing helper comparing consecutive `GameState` snapshots
 * and translating MTG transitions into visual VFX events, card pulses, and life deltas.
 *
 * Automatically coalesces mass Commander transitions (board wipes, Cyclonic Rift,
 * mass exile, team buffs, mass creature damage — `>= 3` simultaneous cards) into
 * crisp single summary banners while preserving per-card pulses.
 */
export function detectVfxDiff(
  prev: GameState | null,
  next: GameState,
  now: number = Date.now(),
): VfxDiffResult {
  if (!prev || prev === next || prev.gameId !== next.gameId) {
    return { events: [], cardPulses: {}, playerLifeDeltas: {} };
  }

  const events: VfxEvent[] = [];
  const cardPulses: Record<string, CardVfxPulse> = {};
  const playerLifeDeltas: Record<string, { delta: number; id: string }> = {};

  let seq = 0;
  const makeId = (kind: VfxEventKind, key: string): string => {
    seq += 1;
    return `${next.actionSequence}-${kind}-${key}-${seq}`;
  };

  const setPulse = (instanceId: string, pulse: CardVfxPulse): void => {
    const current = cardPulses[instanceId];
    if (!current || PULSE_PRIORITY[pulse] >= PULSE_PRIORITY[current]) {
      cardPulses[instanceId] = pulse;
    }
  };

  const pushEvent = (
    kind: VfxEventKind,
    key: string,
    payload: Omit<VfxEvent, 'id' | 'kind' | 'createdAt'>,
  ): void => {
    events.push({
      id: makeId(kind, key),
      kind,
      createdAt: now,
      ...payload,
    });
  };

  const prevLogIds = new Set(prev.log.map((entry) => entry.id));
  const newLogs = next.log.filter((entry) => !prevLogIds.has(entry.id));

  const prevPlayerMap = new Map(prev.players.map((p) => [p.id, p]));
  const nextPlayerMap = new Map(next.players.map((p) => [p.id, p]));

  // ---------------------------------------------------------------------------
  // 1. Counterspells (stack item removed + log mentions "countered")
  // ---------------------------------------------------------------------------
  const nextStackIds = new Set(next.stack.map((item) => item.id));
  const removedStackItems = prev.stack.filter((item) => !nextStackIds.has(item.id));
  if (removedStackItems.length > 0) {
    const counterLogs = newLogs.filter((entry) => /\bcountered\b/i.test(entry.message));
    const usedStackIds = new Set<string>();

    for (const logEntry of counterLogs) {
      const matched = matchCounteredStackItem(logEntry, removedStackItems, usedStackIds);
      if (!matched) continue;
      usedStackIds.add(matched.id);
      if (matched.sourceInstanceId) {
        setPulse(matched.sourceInstanceId, 'counter');
      }
      pushEvent('counter', matched.sourceInstanceId || matched.id, {
        label: `${matched.cardName} Countered`,
        detail: logEntry.message,
        sourceInstanceId: matched.sourceInstanceId,
        targetInstanceId: matched.sourceInstanceId,
        targetPlayerId: matched.controllerId,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // 2. Card Zone, Controller, Counter, Buff & Damage Transitions
  // ---------------------------------------------------------------------------
  const milledByOwner = new Map<string, CardInstance[]>();
  const tokensByGroup = new Map<
    string,
    { controllerId: string; name: string; cards: CardInstance[] }
  >();

  // Batch buckets for mass Commander actions (>=3 simultaneous)
  const destroyBatch: PendingCardEntry[] = [];
  const exileBatch: PendingCardEntry[] = [];
  const bounceBatch: PendingCardEntry[] = [];
  const buffBatch: PendingCardEntry[] = [];
  const creatureDamageBatch: PendingCardEntry[] = [];

  const allCardIds = new Set<string>([
    ...Object.keys(prev.cards),
    ...Object.keys(next.cards),
  ]);

  for (const id of allCardIds) {
    const prevCard = prev.cards[id];
    const nextCard = next.cards[id];

    // Token or ephemeral card removed completely from state after leaving battlefield
    if (prevCard && !nextCard) {
      if (prevCard.zone === 'battlefield') {
        const wasExiled = newLogs.some(
          (l) =>
            /\bexile[ds]?\b/i.test(l.message) &&
            (l.instanceId === id || l.cardName === prevCard.card.name),
        );
        if (wasExiled) {
          exileBatch.push({
            instanceId: id,
            cardName: prevCard.card.name,
            playerId: prevCard.controllerId,
            detail: 'Banished from battlefield',
          });
        } else {
          destroyBatch.push({
            instanceId: id,
            cardName: prevCard.card.name,
            playerId: prevCard.controllerId,
            detail: `${getPlayerName(prev, prevCard.controllerId)}'s ${prevCard.isToken ? 'token' : 'permanent'} left play`,
          });
        }
      }
      continue;
    }

    if (!nextCard) continue;

    // A. Steal / Control Change (stays on battlefield, controllerId changes)
    if (
      prevCard &&
      prevCard.zone === 'battlefield' &&
      nextCard.zone === 'battlefield' &&
      prevCard.controllerId !== nextCard.controllerId
    ) {
      const fromName = getPlayerName(next, prevCard.controllerId);
      const toName = getPlayerName(next, nextCard.controllerId);
      setPulse(id, 'steal');
      pushEvent('steal', id, {
        label: `${nextCard.card.name} Stolen`,
        detail: `${fromName} → ${toName}`,
        sourcePlayerId: prevCard.controllerId,
        targetInstanceId: id,
        targetPlayerId: nextCard.controllerId,
      });
    }

    // B. Destroy (battlefield -> graveyard)
    if (prevCard && prevCard.zone === 'battlefield' && nextCard.zone === 'graveyard') {
      destroyBatch.push({
        instanceId: id,
        cardName: nextCard.card.name,
        playerId: prevCard.controllerId,
        detail: `${getPlayerName(next, prevCard.controllerId)}'s permanent`,
      });
    }

    // B2. Commander SBA replacement (battlefield -> command zone on destroy/exile)
    if (
      prevCard &&
      prevCard.zone === 'battlefield' &&
      prevCard.isCommander &&
      nextCard.zone === 'command'
    ) {
      const wasExiled = newLogs.some(
        (l) =>
          /\bexile[ds]?\b/i.test(l.message) &&
          (l.instanceId === id ||
            l.cardName === nextCard.card.name ||
            l.message.includes(nextCard.card.name)),
      );
      if (wasExiled) {
        exileBatch.push({
          instanceId: id,
          cardName: nextCard.card.name,
          playerId: nextCard.ownerId,
          detail: 'Returned to Command Zone',
        });
      } else {
        destroyBatch.push({
          instanceId: id,
          cardName: nextCard.card.name,
          playerId: nextCard.ownerId,
          detail: 'Returned to Command Zone',
        });
      }
    }

    // C. Exile (any non-exile zone -> exile)
    if ((!prevCard || prevCard.zone !== 'exile') && nextCard.zone === 'exile') {
      exileBatch.push({
        instanceId: id,
        cardName: nextCard.card.name,
        playerId: nextCard.ownerId,
        detail: prevCard ? `Banished from ${prevCard.zone}` : 'Banished to exile',
      });
    }

    // D. Bounce (battlefield -> hand)
    if (prevCard && prevCard.zone === 'battlefield' && nextCard.zone === 'hand') {
      bounceBatch.push({
        instanceId: id,
        cardName: nextCard.card.name,
        playerId: nextCard.ownerId,
        detail: `Returned to ${getPlayerName(next, nextCard.ownerId)}'s hand`,
      });
    }

    // E. Mill (library -> graveyard)
    if (prevCard && prevCard.zone === 'library' && nextCard.zone === 'graveyard') {
      const bucket = milledByOwner.get(nextCard.ownerId) ?? [];
      bucket.push(nextCard);
      milledByOwner.set(nextCard.ownerId, bucket);
    }

    // F. Commander Cast onto stack (command -> stack)
    if (prevCard && prevCard.zone === 'command' && nextCard.zone === 'stack') {
      pushEvent('commander_cast', id, {
        label: `Commander Cast: ${nextCard.card.name}`,
        detail: `${getPlayerName(next, nextCard.controllerId)} casts from Command Zone`,
        sourceInstanceId: id,
        targetInstanceId: id,
        targetPlayerId: nextCard.controllerId,
      });
    }

    // G. Entering Battlefield (Token / Commander Cast / Ramp / Summon)
    if (nextCard.zone === 'battlefield' && (!prevCard || prevCard.zone !== 'battlefield')) {
      setPulse(id, 'summon');

      if (nextCard.isToken) {
        const groupKey = `${nextCard.controllerId}::${nextCard.card.name}`;
        const existing = tokensByGroup.get(groupKey);
        if (existing) {
          existing.cards.push(nextCard);
        } else {
          tokensByGroup.set(groupKey, {
            controllerId: nextCard.controllerId,
            name: nextCard.card.name,
            cards: [nextCard],
          });
        }
      } else {
        const prevCtrl = prevPlayerMap.get(nextCard.controllerId);
        const nextCtrl = nextPlayerMap.get(nextCard.controllerId);
        const logMentionsCmdZone = newLogs.some(
          (l) =>
            /from the command zone/i.test(l.message) &&
            (l.instanceId === id ||
              l.cardName === nextCard.card.name ||
              l.message.includes(nextCard.card.name)),
        );
        const isCommanderFromCommand =
          nextCard.isCommander &&
          (prevCard?.zone === 'command' ||
            didCommanderTaxIncrease(prevCtrl, nextCtrl, id) ||
            logMentionsCmdZone);

        const isRampLand =
          isLandCard(nextCard) &&
          (prevCard?.zone === 'library' ||
            (prevCard?.zone === 'hand' &&
              prevCtrl !== undefined &&
              nextCtrl !== undefined &&
              prevCtrl.landPlaysRemaining === 0 &&
              nextCtrl.landPlaysRemaining === 0));

        if (isCommanderFromCommand) {
          pushEvent('commander_cast', id, {
            label: `Commander Cast: ${nextCard.card.name}`,
            detail: `${getPlayerName(next, nextCard.controllerId)}'s Commander enters`,
            sourceInstanceId: id,
            targetInstanceId: id,
            targetPlayerId: nextCard.controllerId,
          });
        } else if (isRampLand) {
          pushEvent('ramp', id, {
            label: `Ramped ${nextCard.card.name}`,
            detail: `${getPlayerName(next, nextCard.controllerId)} fetched land`,
            targetInstanceId: id,
            targetPlayerId: nextCard.controllerId,
          });
        } else {
          pushEvent('summon', id, {
            label: `${nextCard.card.name} Enters`,
            detail: `${getPlayerName(next, nextCard.controllerId)}'s battlefield`,
            targetInstanceId: id,
            targetPlayerId: nextCard.controllerId,
          });
        }
      }
    }

    // H. Battlefield Creature Damage & Buffs (card remains on battlefield)
    if (prevCard && prevCard.zone === 'battlefield' && nextCard.zone === 'battlefield') {
      const dmgDelta = nextCard.damageMarked - prevCard.damageMarked;
      if (dmgDelta > 0) {
        creatureDamageBatch.push({
          instanceId: id,
          cardName: nextCard.card.name,
          playerId: nextCard.controllerId,
          detail: `${nextCard.damageMarked} damage marked`,
          amount: dmgDelta,
        });
      }

      // Detect Planeswalker loyalty damage during combat or direct damage
      const prevLoyalty = prevCard.counters['loyalty'] ?? 0;
      const nextLoyalty = nextCard.counters['loyalty'] ?? 0;
      const loyaltyLoss = prevLoyalty - nextLoyalty;
      if (loyaltyLoss > 0 && nextCard.card.typeLine.toLowerCase().includes('planeswalker')) {
        const isDamageHit =
          next.phase === 'combat' ||
          newLogs.some(
            (l) =>
              l.category === 'damage' &&
              (l.instanceId === id || l.cardName === nextCard.card.name),
          );
        if (isDamageHit) {
          setPulse(id, 'damage');
          pushEvent('combat_damage', `pw-${id}`, {
            label: `${nextCard.card.name} -${loyaltyLoss} Loyalty`,
            detail: `Loyalty: ${nextLoyalty}`,
            targetInstanceId: id,
            targetPlayerId: nextCard.controllerId,
            amount: loyaltyLoss,
          });
        }
      }

      const prevPlus = prevCard.counters['+1/+1'] ?? 0;
      const nextPlus = nextCard.counters['+1/+1'] ?? 0;
      const plusDelta = nextPlus - prevPlus;

      const powerDelta =
        nextCard.powerMod +
        nextCard.tempPowerMod -
        (prevCard.powerMod + prevCard.tempPowerMod);
      const toughnessDelta =
        nextCard.toughnessMod +
        nextCard.tempToughnessMod -
        (prevCard.toughnessMod + prevCard.tempToughnessMod);

      if (plusDelta > 0 || powerDelta > 0 || (toughnessDelta > 0 && powerDelta >= 0)) {
        const detailParts: string[] = [];
        if (plusDelta > 0) {
          detailParts.push(`+${plusDelta} +1/+1 counter${plusDelta > 1 ? 's' : ''}`);
        }
        if (powerDelta > 0 || toughnessDelta > 0) {
          const pStr = powerDelta >= 0 ? `+${powerDelta}` : `${powerDelta}`;
          const tStr = toughnessDelta >= 0 ? `+${toughnessDelta}` : `${toughnessDelta}`;
          detailParts.push(`${pStr}/${tStr}`);
        }
        buffBatch.push({
          instanceId: id,
          cardName: nextCard.card.name,
          playerId: nextCard.controllerId,
          detail: detailParts.join(' · '),
          amount: Math.max(plusDelta, powerDelta, toughnessDelta),
        });
      }
    }
  }

  // Emit Destroy events (coalesced if >=3 — e.g. Wrath of God / Damnation)
  if (destroyBatch.length >= MASS_BATCH_THRESHOLD) {
    for (const item of destroyBatch.slice(0, MAX_MASS_CARD_PULSES)) {
      setPulse(item.instanceId, 'destroy');
    }
    pushEvent('destroy', 'board-wipe', {
      label: `Board Wipe · ${destroyBatch.length} Permanents Destroyed`,
      detail: formatNamePreview(destroyBatch.map((d) => d.cardName)),
      targetInstanceId: destroyBatch[0].instanceId,
      amount: destroyBatch.length,
    });
  } else {
    for (const item of destroyBatch) {
      setPulse(item.instanceId, 'destroy');
      pushEvent('destroy', item.instanceId, {
        label: `${item.cardName} Destroyed`,
        detail: item.detail,
        targetInstanceId: item.instanceId,
        targetPlayerId: item.playerId,
      });
    }
  }

  // Emit Exile events (coalesced if >=3 — e.g. Farewell / Merciless Eviction)
  if (exileBatch.length >= MASS_BATCH_THRESHOLD) {
    for (const item of exileBatch.slice(0, MAX_MASS_CARD_PULSES)) {
      setPulse(item.instanceId, 'exile');
    }
    pushEvent('exile', 'mass-exile', {
      label: `Mass Exile · ${exileBatch.length} Cards Banished`,
      detail: formatNamePreview(exileBatch.map((d) => d.cardName)),
      targetInstanceId: exileBatch[0].instanceId,
      amount: exileBatch.length,
    });
  } else {
    for (const item of exileBatch) {
      setPulse(item.instanceId, 'exile');
      pushEvent('exile', item.instanceId, {
        label: `${item.cardName} Exiled`,
        detail: item.detail,
        targetInstanceId: item.instanceId,
        targetPlayerId: item.playerId,
      });
    }
  }

  // Emit Bounce events (coalesced if >=3 — e.g. Cyclonic Rift)
  if (bounceBatch.length >= MASS_BATCH_THRESHOLD) {
    pushEvent('bounce', 'mass-bounce', {
      label: `Mass Bounce · ${bounceBatch.length} Permanents Returned`,
      detail: formatNamePreview(bounceBatch.map((d) => d.cardName)),
      targetInstanceId: bounceBatch[0].instanceId,
      amount: bounceBatch.length,
    });
  } else {
    for (const item of bounceBatch) {
      pushEvent('bounce', item.instanceId, {
        label: `${item.cardName} Bounced`,
        detail: item.detail,
        targetInstanceId: item.instanceId,
        targetPlayerId: item.playerId,
      });
    }
  }

  // Emit Buff events (coalesced if >=3 — e.g. Craterhoof / Proliferate / Anthem)
  if (buffBatch.length >= MASS_BATCH_THRESHOLD) {
    for (const item of buffBatch.slice(0, MAX_MASS_CARD_PULSES)) {
      setPulse(item.instanceId, 'buff');
    }
    pushEvent('buff', 'team-buff', {
      label: `Team Buff · ${buffBatch.length} Permanents Empowered`,
      detail: formatNamePreview(buffBatch.map((d) => d.cardName)),
      targetInstanceId: buffBatch[0].instanceId,
      amount: buffBatch.length,
    });
  } else {
    for (const item of buffBatch) {
      setPulse(item.instanceId, 'buff');
      pushEvent('buff', item.instanceId, {
        label: `${item.cardName} Buffed`,
        detail: item.detail,
        targetInstanceId: item.instanceId,
        targetPlayerId: item.playerId,
        amount: item.amount,
      });
    }
  }

  // Emit Creature Marked Damage events (coalesced if >=3 — e.g. Blasphemous Act)
  if (creatureDamageBatch.length >= MASS_BATCH_THRESHOLD) {
    for (const item of creatureDamageBatch.slice(0, MAX_MASS_CARD_PULSES)) {
      setPulse(item.instanceId, 'damage');
    }
    const uniformAmount = creatureDamageBatch.every(
      (item) => item.amount === creatureDamageBatch[0].amount,
    )
      ? creatureDamageBatch[0].amount
      : undefined;
    pushEvent('combat_damage', 'mass-damage', {
      label: uniformAmount
        ? `Mass Damage · ${creatureDamageBatch.length} Creatures (-${uniformAmount})`
        : `Mass Damage · ${creatureDamageBatch.length} Creatures Hit`,
      detail: formatNamePreview(creatureDamageBatch.map((d) => d.cardName)),
      targetInstanceId: creatureDamageBatch[0].instanceId,
      amount: creatureDamageBatch.length,
    });
  } else {
    for (const item of creatureDamageBatch) {
      setPulse(item.instanceId, 'damage');
      pushEvent('combat_damage', item.instanceId, {
        label: `${item.cardName} Took ${item.amount ?? 0} Damage`,
        detail: item.detail,
        targetInstanceId: item.instanceId,
        targetPlayerId: item.playerId,
        amount: item.amount,
      });
    }
  }

  // Emit grouped token events
  for (const [, group] of tokensByGroup) {
    const count = group.cards.length;
    const firstId = group.cards[0].instanceId;
    pushEvent('token', firstId, {
      label: count > 1 ? `${count}× ${group.name} Tokens` : `${group.name} Token`,
      detail: `${getPlayerName(next, group.controllerId)} created token${count > 1 ? 's' : ''}`,
      targetInstanceId: firstId,
      targetPlayerId: group.controllerId,
      amount: count,
    });
  }

  // Emit grouped mill events per owner
  for (const [ownerId, cards] of milledByOwner) {
    const count = cards.length;
    const ownerName = getPlayerName(next, ownerId);
    const firstId = cards[0].instanceId;
    pushEvent('mill', ownerId, {
      label: count === 1 ? `${cards[0].card.name} Milled` : `${ownerName} Milled ${count}`,
      detail:
        count === 1
          ? `${ownerName}'s library → graveyard`
          : formatNamePreview(cards.map((c) => c.card.name)),
      targetInstanceId: firstId,
      targetPlayerId: ownerId,
      amount: count,
    });
  }

  // ---------------------------------------------------------------------------
  // 3. Player Life Gain / Life Loss / Combat Damage
  // ---------------------------------------------------------------------------
  for (const nextPlayer of next.players) {
    const prevPlayer = prevPlayerMap.get(nextPlayer.id);
    if (!prevPlayer) continue;

    const delta = nextPlayer.life - prevPlayer.life;
    if (delta === 0) continue;

    const deltaId = `${next.actionSequence}-life-${nextPlayer.id}-${nextPlayer.life}`;
    playerLifeDeltas[nextPlayer.id] = { delta, id: deltaId };

    if (delta > 0) {
      pushEvent('life_gain', nextPlayer.id, {
        label: `${nextPlayer.name} +${delta} Life`,
        detail: `Life total: ${nextPlayer.life}`,
        targetPlayerId: nextPlayer.id,
        amount: delta,
      });
    } else {
      const lost = Math.abs(delta);
      const isCombatStep =
        next.phase === 'combat' ||
        prev.phase === 'combat' ||
        next.step === 'combat_damage' ||
        next.step === 'first_strike_damage' ||
        prev.step === 'combat_damage' ||
        prev.step === 'first_strike_damage';

      const cmdDmgIncreased = hasCommanderDamageIncrease(prevPlayer, nextPlayer);
      let cmdDetailSuffix = '';
      if (cmdDmgIncreased) {
        let maxNewCmd = 0;
        for (const [cmdId, nextDmg] of Object.entries(nextPlayer.commanderDamageTaken)) {
          const prevDmg = prevPlayer.commanderDamageTaken[cmdId] ?? 0;
          if (nextDmg > prevDmg && nextDmg > maxNewCmd) {
            maxNewCmd = nextDmg;
          }
        }
        if (maxNewCmd > 0) {
          cmdDetailSuffix = ` · Cmd dmg: ${maxNewCmd}/${next.settings.commanderDamageThreshold}`;
        }
      }
      const combatLogHit = newLogs.some(
        (entry) =>
          /combat damage/i.test(entry.message) &&
          (entry.actorPlayerId === nextPlayer.id || entry.message.includes(nextPlayer.name)),
      );

      const isCombat = isCombatStep || cmdDmgIncreased || combatLogHit;
      pushEvent(isCombat ? 'combat_damage' : 'life_loss', nextPlayer.id, {
        label: isCombat
          ? `${nextPlayer.name} -${lost} Combat`
          : `${nextPlayer.name} -${lost} Life`,
        detail: `Life total: ${nextPlayer.life}${cmdDetailSuffix}`,
        targetPlayerId: nextPlayer.id,
        amount: lost,
      });
    }
  }

  return { events, cardPulses, playerLifeDeltas };
}

/**
 * Snapshot `[data-vfx-card]` screen coordinates for compositor-only WAAPI FLIP
 * cross-board steal flights across `3D Focus`, `4-Player Full Quad`, and `3D Tilted Quad`.
 */
function snapshotCardRects(cache: Map<string, DOMRect>): void {
  if (typeof document === 'undefined') return;
  const nodes = document.querySelectorAll<HTMLElement>('[data-vfx-card]');
  for (const el of nodes) {
    const id = el.dataset.vfxCard;
    if (!id) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      cache.set(id, rect);
    }
  }
}

function playFlipStealFlight(instanceId: string, prevRect: DOMRect | undefined): void {
  if (!prevRect || typeof document === 'undefined' || prefersReducedMotion()) return;
  const node = document.querySelector<HTMLElement>(
    `[data-vfx-card="${CSS.escape ? CSS.escape(instanceId) : instanceId}"]`,
  );
  if (!node || typeof node.animate !== 'function') return;

  const nextRect = node.getBoundingClientRect();
  if (nextRect.width === 0 || nextRect.height === 0) return;

  const dx = prevRect.left - nextRect.left;
  const dy = prevRect.top - nextRect.top;
  if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;

  node.animate(
    [
      { transform: `translate3d(${dx}px, ${dy}px, 0) scale(1.06)` },
      {
        transform: `translate3d(${dx * 0.38}px, ${dy * 0.38 - 20}px, 0) scale(1.1)`,
        offset: 0.45,
      },
      { transform: 'translate3d(0, 0, 0) scale(1)' },
    ],
    { duration: 440, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
  );
}

/**
 * React hook tracking consecutive `GameState` diffs and surfacing transient
 * tabletop VFX events, per-card mechanic pulses, floating life deltas, and
 * cross-board WAAPI FLIP flights on control steals with automatic cleanup.
 */
export function useGameVfx(gameState: GameState, enabled: boolean = true): GameVfxState {
  const prevStateRef = useRef<GameState | null>(null);
  const cardRectsRef = useRef<Map<string, DOMRect>>(new Map());
  const eventTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const pulseTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const lifeTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const [events, setEvents] = useState<VfxEvent[]>([]);
  const [cardPulses, setCardPulses] = useState<Record<string, CardVfxPulse>>({});
  const [playerLifeDeltas, setPlayerLifeDeltas] = useState<
    Record<string, { delta: number; id: string }>
  >({});

  const clearAllTimers = useCallback((): void => {
    for (const timer of eventTimersRef.current.values()) clearTimeout(timer);
    for (const timer of pulseTimersRef.current.values()) clearTimeout(timer);
    for (const timer of lifeTimersRef.current.values()) clearTimeout(timer);
    eventTimersRef.current.clear();
    pulseTimersRef.current.clear();
    lifeTimersRef.current.clear();
  }, []);

  const dismissEvent = useCallback((id: string): void => {
    const existingTimer = eventTimersRef.current.get(id);
    if (existingTimer) {
      clearTimeout(existingTimer);
      eventTimersRef.current.delete(id);
    }
    setEvents((prev) => prev.filter((ev) => ev.id !== id));
  }, []);

  // Cleanup all active timers on unmount
  useEffect(() => clearAllTimers, [clearAllTimers]);

  // Run WAAPI FLIP flights for stolen cards before paint, then refresh rect cache
  useLayoutEffect(() => {
    if (!enabled) return;
    const prev = prevStateRef.current;
    if (prev && prev !== gameState && prev.gameId === gameState.gameId) {
      for (const [id, nextCard] of Object.entries(gameState.cards)) {
        const prevCard = prev.cards[id];
        if (
          prevCard &&
          prevCard.zone === 'battlefield' &&
          nextCard.zone === 'battlefield' &&
          prevCard.controllerId !== nextCard.controllerId
        ) {
          playFlipStealFlight(id, cardRectsRef.current.get(id));
        }
      }
    }
    snapshotCardRects(cardRectsRef.current);
  }, [gameState, enabled]);

  // Diff gameState transitions whenever gameState or enabled changes
  useEffect(() => {
    const prev = prevStateRef.current;
    prevStateRef.current = gameState;

    if (!enabled) {
      clearAllTimers();
      setEvents([]);
      setCardPulses({});
      setPlayerLifeDeltas({});
      return;
    }

    if (!prev || prev === gameState) return;

    if (prev.gameId !== gameState.gameId) {
      clearAllTimers();
      cardRectsRef.current.clear();
      setEvents([]);
      setCardPulses({});
      setPlayerLifeDeltas({});
      return;
    }

    const diff = detectVfxDiff(prev, gameState);

    if (diff.events.length > 0) {
      setEvents((current) => {
        const merged = [...current, ...diff.events];
        if (merged.length <= MAX_STORED_EVENTS) return merged;
        const dropped = merged.slice(0, merged.length - MAX_STORED_EVENTS);
        for (const item of dropped) {
          const t = eventTimersRef.current.get(item.id);
          if (t) {
            clearTimeout(t);
            eventTimersRef.current.delete(item.id);
          }
        }
        return merged.slice(-MAX_STORED_EVENTS);
      });

      for (const ev of diff.events) {
        const existingTimer = eventTimersRef.current.get(ev.id);
        if (existingTimer) clearTimeout(existingTimer);
        const timer = setTimeout(() => {
          eventTimersRef.current.delete(ev.id);
          setEvents((current) => current.filter((item) => item.id !== ev.id));
        }, EVENT_DURATION_MS);
        eventTimersRef.current.set(ev.id, timer);
      }
    }

    const pulseEntries = Object.entries(diff.cardPulses);
    if (pulseEntries.length > 0) {
      setCardPulses((current) => ({ ...current, ...diff.cardPulses }));
      for (const [instanceId] of pulseEntries) {
        const existingTimer = pulseTimersRef.current.get(instanceId);
        if (existingTimer) clearTimeout(existingTimer);
        const timer = setTimeout(() => {
          pulseTimersRef.current.delete(instanceId);
          setCardPulses((current) => {
            if (!(instanceId in current)) return current;
            const nextMap = { ...current };
            delete nextMap[instanceId];
            return nextMap;
          });
        }, PULSE_DURATION_MS);
        pulseTimersRef.current.set(instanceId, timer);
      }
    }

    const lifeEntries = Object.entries(diff.playerLifeDeltas);
    if (lifeEntries.length > 0) {
      setPlayerLifeDeltas((current) => ({ ...current, ...diff.playerLifeDeltas }));
      for (const [playerId, entry] of lifeEntries) {
        const existingTimer = lifeTimersRef.current.get(playerId);
        if (existingTimer) clearTimeout(existingTimer);
        const timer = setTimeout(() => {
          lifeTimersRef.current.delete(playerId);
          setPlayerLifeDeltas((current) => {
            if (current[playerId]?.id !== entry.id) return current;
            const nextMap = { ...current };
            delete nextMap[playerId];
            return nextMap;
          });
        }, LIFE_DELTA_DURATION_MS);
        lifeTimersRef.current.set(playerId, timer);
      }
    }
  }, [gameState, enabled, clearAllTimers]);

  return {
    events,
    cardPulses,
    playerLifeDeltas,
    dismissEvent,
  };
}
