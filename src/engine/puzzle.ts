import type {
  CardData,
  CardInstance,
  GameAction,
  GameState,
  ManaColor,
  ManaPool,
  Phase,
  PlayerState,
  PuzzleCardPlacement,
  PuzzleDefinition,
  PuzzleInitialStep,
  PuzzleOutcome,
  PuzzleSeatSetup,
  PuzzleVerificationResult,
} from '@/types';
import { computeBotAction } from './bot';
import {
  createFallbackCardData,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  hasKeyword,
  isCreature,
  isPlaneswalker,
} from './cardUtils';
import {
  canCreatureBlockAttacker,
  getEligibleBlockers,
  hasDefenderDeclaredBlockers,
} from './combat';
import { compileCard } from './compiler';
import { createEmptyManaPool } from './mana';
import { getStartingLoyalty } from './planeswalkers';
import { applyAction, DEFAULT_GAME_SETTINGS } from './reducer';
import { applyDamageReplacements, applyLifeChangeReplacements } from './replacements';
import { hashStringToSeed } from './rng';

const INITIAL_STEP_TO_PHASE: Record<PuzzleInitialStep, Phase> = {
  precombat_main: 'precombat_main',
  beginning_of_combat: 'combat',
  declare_attackers: 'combat',
  postcombat_main: 'postcombat_main',
};

const DETERMINISTIC_PUZZLE_TIMESTAMP = '2026-01-01T00:00:00.000Z';
const DEFAULT_LIBRARY_PAD_COUNT = 5;

function buildLowercaseLookup(cardLookup: Record<string, CardData>): Record<string, CardData> {
  const lower: Record<string, CardData> = {};
  for (const [k, v] of Object.entries(cardLookup)) {
    lower[k.trim().toLowerCase()] = v;
    if (v?.name) {
      lower[v.name.trim().toLowerCase()] = v;
    }
  }
  return lower;
}

function buildTokenCardData(
  placement: PuzzleCardPlacement,
  instanceId: string,
  baseLookup?: CardData
): CardData {
  const td = placement.tokenData ?? {};
  const name = td.name ?? placement.cardName;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const typeLine = td.typeLine ?? baseLookup?.typeLine ?? 'Token Creature';
  const isCreatureTok = typeLine.toLowerCase().includes('creature');
  const colors: ManaColor[] = td.colors ?? baseLookup?.colors ?? [];

  return {
    id: td.id ?? `tok-${instanceId}`,
    oracleId: td.oracleId ?? `tok-oracle-${slug}`,
    name,
    manaCost: td.manaCost ?? '',
    cmc: td.cmc ?? 0,
    typeLine,
    oracleText:
      td.oracleText ??
      baseLookup?.oracleText ??
      (name.toLowerCase() === 'treasure'
        ? '{T}, Sacrifice this artifact: Add one mana of any color.'
        : (td.keywords ?? []).join(', ')),
    colors,
    colorIdentity: td.colorIdentity ?? colors,
    keywords: [...(td.keywords ?? baseLookup?.keywords ?? [])],
    power: td.power ?? baseLookup?.power ?? (isCreatureTok ? '1' : undefined),
    toughness: td.toughness ?? baseLookup?.toughness ?? (isCreatureTok ? '1' : undefined),
    loyalty: td.loyalty ?? baseLookup?.loyalty,
    imageUris: td.imageUris ?? baseLookup?.imageUris,
    cardFaces: td.cardFaces ?? baseLookup?.cardFaces,
    legalities: td.legalities ?? { commander: 'legal' },
    set: td.set ?? 'tok',
    collectorNumber: td.collectorNumber ?? '0',
    layout: td.layout ?? 'token',
    producedMana:
      td.producedMana ??
      baseLookup?.producedMana ??
      (name.toLowerCase() === 'treasure' ? ['W', 'U', 'B', 'R', 'G'] : undefined),
    rarity: td.rarity ?? 'common',
    canBeCommander: false,
  };
}

function resolvePlacementCard(
  placement: PuzzleCardPlacement,
  instanceId: string,
  cardLookup: Record<string, CardData>,
  lowerLookup: Record<string, CardData>
): CardData {
  const found =
    cardLookup[placement.cardName] ?? lowerLookup[placement.cardName.trim().toLowerCase()];

  if (placement.isToken) {
    return buildTokenCardData(placement, instanceId, found);
  }

  if (found) {
    return found;
  }

  return createFallbackCardData({
    cardName: placement.cardName,
    quantity: 1,
    categories: [],
    isCommander: placement.isCommander ?? placement.zone === 'command',
  });
}

function resolveFillerBasicLand(
  seat: PuzzleSeatSetup,
  cardLookup: Record<string, CardData>,
  lowerLookup: Record<string, CardData>
): CardData {
  const candidates = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes'];
  // Prefer a basic land matching a color present on the seat's cards if available
  const seatCardNamesLower = new Set(seat.cards.map((c) => c.cardName.trim().toLowerCase()));
  for (const name of candidates) {
    if (seatCardNamesLower.has(name.toLowerCase())) {
      const hit = cardLookup[name] ?? lowerLookup[name.toLowerCase()];
      if (hit) return hit;
    }
  }
  for (const name of candidates) {
    const hit = cardLookup[name] ?? lowerLookup[name.toLowerCase()];
    if (hit) return hit;
  }
  return createFallbackCardData({ cardName: 'Forest', quantity: 1, categories: [] });
}

function createManaPoolFromPartial(partial?: Partial<ManaPool>): ManaPool {
  const pool = createEmptyManaPool();
  if (!partial) return pool;
  const colors: ManaColor[] = ['W', 'U', 'B', 'R', 'G', 'C'];
  for (const c of colors) {
    const val = partial[c];
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      pool[c] = val;
    }
  }
  return pool;
}

/**
 * Construct a 100% deterministic, ready-to-play `'playing'` `GameState` from a `PuzzleDefinition`.
 *
 * Conventions:
 * - Seat 0 is `puzzle.player` (`isBot: false`), active & holding priority.
 * - Opponents are seats 1..N (`isBot: true`).
 * - Deterministic `instanceId`: `placement.id` if provided, otherwise `puz_${seatId}_${zone}_${index}`.
 * - Library ordering matches engine convention: index 0 is the TOP of the library.
 * - Graveyard ordering matches engine convention: last element is the TOP of the graveyard.
 */
export function createPuzzleGame(
  puzzle: PuzzleDefinition,
  cardLookup: Record<string, CardData>,
  playerName?: string
): GameState {
  const lowerLookup = buildLowercaseLookup(cardLookup);
  const turnNumber = puzzle.turnNumber ?? 5;
  const initialStep: PuzzleInitialStep = puzzle.initialStep ?? 'precombat_main';
  const phase = INITIAL_STEP_TO_PHASE[initialStep];

  const allSeats: PuzzleSeatSetup[] = [puzzle.player, ...puzzle.opponents];
  const cards: Record<string, CardInstance> = {};
  const libraries: Record<string, string[]> = {};
  const hands: Record<string, string[]> = {};
  const battlefield: string[] = [];
  const graveyards: Record<string, string[]> = {};
  const exile: string[] = [];
  const command: Record<string, string[]> = {};
  const players: PlayerState[] = [];
  const usedIds = new Set<string>();

  allSeats.forEach((seat, seatIndex) => {
    const pid = seat.id;
    const isHuman = seatIndex === 0;
    libraries[pid] = [];
    hands[pid] = [];
    graveyards[pid] = [];
    command[pid] = [];

    const zoneCounters: Record<string, number> = {};
    const commanderIds: string[] = [];
    const deckCardNames: string[] = [];
    let hasExplicitLibrary = false;

    for (const placement of seat.cards) {
      const zIdx = zoneCounters[placement.zone] ?? 0;
      zoneCounters[placement.zone] = zIdx + 1;

      let instanceId = placement.id ?? `puz_${pid}_${placement.zone}_${zIdx}`;
      while (usedIds.has(instanceId)) {
        instanceId = `${instanceId}_dup`;
      }
      usedIds.add(instanceId);

      const cardData = resolvePlacementCard(placement, instanceId, cardLookup, lowerLookup);
      const { tier } = compileCard(cardData);
      const counters: Record<string, number> = { ...(placement.counters ?? {}) };
      if (
        placement.zone === 'battlefield' &&
        isPlaneswalker(cardData) &&
        counters.loyalty === undefined
      ) {
        counters.loyalty = getStartingLoyalty(cardData);
      }

      const summoningSick =
        placement.zone === 'battlefield' ? Boolean(placement.summoningSick) : false;

      const inst: CardInstance = {
        instanceId,
        card: cardData,
        ownerId: pid,
        controllerId: pid,
        zone: placement.zone,
        tapped: placement.zone === 'battlefield' ? Boolean(placement.tapped) : false,
        summoningSick,
        damageMarked: placement.zone === 'battlefield' ? (placement.damageMarked ?? 0) : 0,
        counters,
        powerMod: placement.powerMod ?? 0,
        toughnessMod: placement.toughnessMod ?? 0,
        tempPowerMod: placement.tempPowerMod ?? 0,
        tempToughnessMod: placement.tempToughnessMod ?? 0,
        attachedTo: placement.attachedToId,
        isCommander: placement.isCommander ?? placement.zone === 'command',
        isToken: Boolean(placement.isToken),
        automationTier: tier,
        grantedKeywords: [],
        tempGrantedKeywords: [],
        enteredBattlefieldTurn:
          placement.zone === 'battlefield'
            ? summoningSick
              ? turnNumber
              : Math.max(1, turnNumber - 1)
            : undefined,
      };

      cards[instanceId] = inst;
      if (!inst.isToken) {
        deckCardNames.push(cardData.name);
      }
      if (inst.isCommander) {
        commanderIds.push(instanceId);
      }

      switch (placement.zone) {
        case 'battlefield':
          battlefield.push(instanceId);
          break;
        case 'hand':
          hands[pid].push(instanceId);
          break;
        case 'graveyard':
          graveyards[pid].push(instanceId);
          break;
        case 'exile':
          exile.push(instanceId);
          break;
        case 'command':
          command[pid].push(instanceId);
          break;
        case 'library':
          hasExplicitLibrary = true;
          libraries[pid].push(instanceId);
          break;
      }
    }

    // Pad library with deterministic basic lands when no explicit library cards were configured
    // (unless explicitly disabled via `padLibrary: false`), or whenever `padLibrary: true` is set
    // (appending filler lands BELOW any explicit library cards) so incidental draws do not deck out.
    const shouldPad = seat.padLibrary ?? !hasExplicitLibrary;
    if (shouldPad) {
      const fillerLand = resolveFillerBasicLand(seat, cardLookup, lowerLookup);
      const { tier } = compileCard(fillerLand);
      for (let i = 0; i < DEFAULT_LIBRARY_PAD_COUNT; i++) {
        let padId = `puz_${pid}_libpad_${i}`;
        while (usedIds.has(padId)) {
          padId = `${padId}_x`;
        }
        usedIds.add(padId);
        cards[padId] = {
          instanceId: padId,
          card: fillerLand,
          ownerId: pid,
          controllerId: pid,
          zone: 'library',
          tapped: false,
          summoningSick: false,
          damageMarked: 0,
          counters: {},
          powerMod: 0,
          toughnessMod: 0,
          tempPowerMod: 0,
          tempToughnessMod: 0,
          isCommander: false,
          isToken: false,
          automationTier: tier,
          grantedKeywords: [],
          tempGrantedKeywords: [],
        };
        libraries[pid].push(padId);
        deckCardNames.push(fillerLand.name);
      }
    }

    const commanderTax: Record<string, number> = { ...(seat.commanderTax ?? {}) };
    for (const cmdId of commanderIds) {
      if (commanderTax[cmdId] === undefined) {
        commanderTax[cmdId] = 0;
      }
    }

    const landPlaysRemaining = seat.landPlaysRemaining ?? 1;

    players.push({
      id: pid,
      uid: isHuman ? `puzzle-player-${pid}` : `puzzle-opponent-${pid}`,
      name: isHuman && playerName?.trim() ? playerName.trim() : seat.name,
      isBot: !isHuman,
      botDifficulty: isHuman ? undefined : 'standard',
      seatIndex,
      deckId: `puzzle-${puzzle.id}-${pid}`,
      deckName: puzzle.title,
      life: seat.life,
      poison: seat.poison ?? 0,
      commanderDamageTaken: { ...(seat.commanderDamageTaken ?? {}) },
      commanderTax,
      manaPool: createManaPoolFromPartial(seat.manaPool),
      landPlaysRemaining,
      landPlaysPerTurn: Math.max(1, landPlaysRemaining),
      mulliganCount: 0,
      hasKeptHand: true,
      eliminated: false,
      commanders: commanderIds,
      autoPass: false,
      holdFullControl: false,
      cardsCastThisGame: {},
      cardsCastThisTurn: 0,
      deckCardNames,
    });
  });

  const state: GameState = {
    gameId: `puzzle_${puzzle.id}`,
    roomId: `puzzle_${puzzle.id}`,
    format: 'commander',
    settings: {
      ...DEFAULT_GAME_SETTINGS,
      allowUndo: true,
      rulesMode: 'auto',
      format: 'commander',
    },
    status: 'playing',
    turnNumber,
    activePlayerIndex: 0,
    priorityPlayerIndex: 0,
    passedPriorityPlayerIds: [],
    phase,
    step: initialStep,
    players,
    cards,
    zones: {
      libraries,
      hands,
      battlefield,
      graveyards,
      exile,
      command,
    },
    stack: [],
    combat: {
      active: false,
      attackers: [],
      blockers: [],
      damageAssigned: false,
    },
    pendingChoice: null,
    log: [
      {
        id: 'log_0_1',
        turn: turnNumber,
        phase,
        step: initialStep,
        timestamp: DETERMINISTIC_PUZZLE_TIMESTAMP,
        category: 'system',
        message: `Puzzle started: ${puzzle.title} — ${puzzle.objective}`,
      },
    ],
    rngSeed: hashStringToSeed(`puzzle:${puzzle.id}`),
    actionSequence: 0,
    startedAt: DETERMINISTIC_PUZZLE_TIMESTAMP,
    undoHistory: [],
  };

  return state;
}

/**
 * Evaluate the current puzzle outcome:
 * - `'solved'` iff `puzzle.player.id` won the game on the exact starting turn (`puzzle.turnNumber ?? 5`).
 * - `'failed_lost'` iff the puzzle player was eliminated or another player won.
 * - `'failed_turn_ended'` iff the turn passed away from the puzzle player or advanced past the target turn.
 * - `'in_progress'` otherwise.
 */
export function checkPuzzleOutcome(state: GameState, puzzle: PuzzleDefinition): PuzzleOutcome {
  const targetTurn = puzzle.turnNumber ?? 5;
  const playerId = puzzle.player.id;
  const player = state.players.find((p) => p.id === playerId);

  if (player?.eliminated || (state.status === 'finished' && state.winnerId !== playerId)) {
    return 'failed_lost';
  }

  if (state.status === 'finished' && state.winnerId === playerId && state.turnNumber === targetTurn) {
    return 'solved';
  }

  const activePlayer = state.players[state.activePlayerIndex];
  if (state.turnNumber > targetTurn || !activePlayer || activePlayer.id !== playerId) {
    return 'failed_turn_ended';
  }

  return 'in_progress';
}

interface AttackerProfile {
  attackerId: string;
  power: number;
  toughness: number;
  damageMarked: number;
  hasDoubleStrike: boolean;
  hasFirstStrike: boolean;
  hasTrample: boolean;
  hasDeathtouch: boolean;
  hasMenace: boolean;
  hasIndestructible: boolean;
  isCommander: boolean;
  givesFynnPoison: boolean;
  attacksPlaneswalker: boolean;
}

interface BlockerProfile {
  blockerId: string;
  power: number;
  toughness: number;
  damageMarked: number;
  hasDoubleStrike: boolean;
  hasFirstStrike: boolean;
  hasDeathtouch: boolean;
  hasLifelink: boolean;
  hasIndestructible: boolean;
  legalAttackerIndices: number[];
}

interface BlockEvalScore {
  survives: number;
  lifeRemaining: number;
  worstCommanderDanger: number;
  poisonAfter: number;
  tradeScore: number;
}

type SimDamageFn = (
  sourceId: string,
  targetKind: 'player' | 'creature',
  targetId: string,
  amount: number
) => number;

type SimLifeDeltaFn = (delta: number) => number;

function isBetterBlockScore(a: BlockEvalScore, b: BlockEvalScore): boolean {
  if (a.survives !== b.survives) return a.survives > b.survives;
  if (a.survives === 1) {
    if (a.lifeRemaining !== b.lifeRemaining) return a.lifeRemaining > b.lifeRemaining;
    if (a.worstCommanderDanger !== b.worstCommanderDanger) {
      return a.worstCommanderDanger < b.worstCommanderDanger;
    }
    if (a.poisonAfter !== b.poisonAfter) return a.poisonAfter < b.poisonAfter;
    return a.tradeScore > b.tradeScore;
  }
  // Even when doomed, minimize lethal damage taken & maximize favorable trades
  if (a.lifeRemaining !== b.lifeRemaining) return a.lifeRemaining > b.lifeRemaining;
  return a.tradeScore > b.tradeScore;
}

function evaluateBlockingAssignment(
  state: GameState,
  defender: PlayerState,
  attackers: AttackerProfile[],
  blockers: BlockerProfile[],
  assignment: number[],
  simDamage: SimDamageFn,
  simLifeDelta: SimLifeDeltaFn
): BlockEvalScore | null {
  const blockersPerAtk: BlockerProfile[][] = attackers.map(() => []);
  for (let bi = 0; bi < blockers.length; bi++) {
    const ai = assignment[bi];
    if (ai >= 0) {
      blockersPerAtk[ai].push(blockers[bi]);
    }
  }

  // Enforce Menace legality: 0 or >= 2 blockers per Menace attacker
  for (let ai = 0; ai < attackers.length; ai++) {
    if (attackers[ai].hasMenace && blockersPerAtk[ai].length === 1) {
      return null;
    }
  }

  const cmdThreshold = state.settings.commanderDamageThreshold;
  const poisonThreshold = state.settings.poisonThreshold;

  const atkStates = attackers.map((atk, ai) => ({
    atk,
    damageMarked: atk.damageMarked,
    alive: true,
    tookDeathtouch: false,
    blockers: blockersPerAtk[ai].map((b) => ({
      profile: b,
      damageMarked: b.damageMarked,
      alive: true,
      tookDeathtouch: false,
    })),
  }));

  const hasFirstStrikeStep = atkStates.some(
    (as) =>
      as.atk.hasFirstStrike ||
      as.atk.hasDoubleStrike ||
      as.blockers.some((b) => b.profile.hasFirstStrike || b.profile.hasDoubleStrike)
  );

  const runCombatStep = (isFs: boolean) => {
    let stepLifeDelta = 0;
    let stepRawLifelink = 0;
    const stepCmdDmgByAttacker: Record<string, number> = {};
    let stepFynnPoison = 0;

    for (const as of atkStates) {
      if (!as.alive) continue;
      const { atk } = as;
      const atkDeals = isFs
        ? atk.hasFirstStrike || atk.hasDoubleStrike
        : !atk.hasFirstStrike || atk.hasDoubleStrike;

      const liveBlockers = as.blockers.filter((b) => b.alive);

      // Attacker assigns & deals damage
      let assignedToPlayer = 0;
      if (atkDeals && atk.power > 0) {
        if (as.blockers.length === 0) {
          assignedToPlayer = atk.power;
        } else if (liveBlockers.length === 0) {
          if (atk.hasTrample) {
            assignedToPlayer = atk.power;
          }
        } else {
          let rem = atk.power;
          for (let i = 0; i < liveBlockers.length && rem > 0; i++) {
            const bs = liveBlockers[i];
            const remTough = Math.max(0, bs.profile.toughness - bs.damageMarked);
            const needed = remTough <= 0 ? 0 : atk.hasDeathtouch ? 1 : remTough;
            const isLast = i === liveBlockers.length - 1;
            const assigned = isLast && !atk.hasTrample ? rem : Math.min(rem, needed);
            if (assigned > 0) {
              const actualDealt = simDamage(atk.attackerId, 'creature', bs.profile.blockerId, assigned);
              bs.damageMarked += actualDealt;
              if (atk.hasDeathtouch && actualDealt > 0) {
                bs.tookDeathtouch = true;
              }
              rem -= assigned;
            }
          }
          if (rem > 0 && atk.hasTrample) {
            assignedToPlayer = rem;
          }
        }
      }

      // Skip direct player-life / commander-damage / poison lethality for attackers targeting a planeswalker
      if (assignedToPlayer > 0 && !atk.attacksPlaneswalker) {
        const dealtToPlayer = simDamage(atk.attackerId, 'player', defender.id, assignedToPlayer);
        if (dealtToPlayer > 0) {
          stepLifeDelta += simLifeDelta(-dealtToPlayer);
          if (atk.isCommander) {
            stepCmdDmgByAttacker[atk.attackerId] =
              (stepCmdDmgByAttacker[atk.attackerId] ?? 0) + dealtToPlayer;
          }
          if (atk.givesFynnPoison) {
            stepFynnPoison += 2;
          }
        }
      }

      // Live blockers deal damage back simultaneously
      for (const bs of liveBlockers) {
        const b = bs.profile;
        const blkDeals = isFs
          ? b.hasFirstStrike || b.hasDoubleStrike
          : !b.hasFirstStrike || b.hasDoubleStrike;
        if (blkDeals && b.power > 0) {
          const actualDealt = simDamage(b.blockerId, 'creature', atk.attackerId, b.power);
          as.damageMarked += actualDealt;
          if (b.hasDeathtouch && actualDealt > 0) {
            as.tookDeathtouch = true;
          }
          if (b.hasLifelink && actualDealt > 0) {
            stepRawLifelink += actualDealt;
          }
        }
      }
    }

    // Apply lethal creature SBAs at the end of this combat damage step
    for (const as of atkStates) {
      if (
        as.alive &&
        !as.atk.hasIndestructible &&
        (as.damageMarked >= as.atk.toughness || as.tookDeathtouch)
      ) {
        as.alive = false;
      }
      for (const bs of as.blockers) {
        if (
          bs.alive &&
          !bs.profile.hasIndestructible &&
          (bs.damageMarked >= bs.profile.toughness || bs.tookDeathtouch)
        ) {
          bs.alive = false;
        }
      }
    }

    return {
      lifeDelta: stepLifeDelta,
      rawLifelink: stepRawLifelink,
      cmdDmgByAttacker: stepCmdDmgByAttacker,
      fynnPoison: stepFynnPoison,
    };
  };

  let currentLife = defender.life;
  let currentPoison = defender.poison;
  const totalCmdDmgByAttacker: Record<string, number> = {};
  let diedInFirstStrike = false;
  let diesToCommander = false;
  let worstCommanderDanger = 0;

  const applyStepOutcome = (step: {
    lifeDelta: number;
    rawLifelink: number;
    cmdDmgByAttacker: Record<string, number>;
    fynnPoison: number;
  }) => {
    const lifelinkDelta = step.rawLifelink > 0 ? simLifeDelta(step.rawLifelink) : 0;
    currentLife += step.lifeDelta + lifelinkDelta;
    currentPoison += step.fynnPoison;
    for (const [atkId, dmg] of Object.entries(step.cmdDmgByAttacker)) {
      totalCmdDmgByAttacker[atkId] = (totalCmdDmgByAttacker[atkId] ?? 0) + dmg;
      const totalCmd = (defender.commanderDamageTaken[atkId] ?? 0) + totalCmdDmgByAttacker[atkId];
      if (totalCmd >= cmdThreshold) diesToCommander = true;
      if (totalCmd > worstCommanderDanger) worstCommanderDanger = totalCmd;
    }
  };

  // Step 1: First-Strike combat damage across ALL attackers first (defender dies before regular-step Lifelink!)
  if (hasFirstStrikeStep) {
    const fsStep = runCombatStep(true);
    applyStepOutcome(fsStep);
    if (currentLife <= 0 || diesToCommander || currentPoison >= poisonThreshold) {
      diedInFirstStrike = true;
    }
  }

  // Step 2: Regular combat damage (only reached if defender survived First-Strike step)
  if (!diedInFirstStrike) {
    const regStep = runCombatStep(false);
    applyStepOutcome(regStep);
  }

  let attackersKilled = 0;
  let blockersSurviving = blockers.length;
  for (const as of atkStates) {
    if (!as.alive) attackersKilled += 1;
    for (const bs of as.blockers) {
      if (!bs.alive) blockersSurviving -= 1;
    }
  }

  const survives =
    !diedInFirstStrike &&
    currentLife > 0 &&
    !diesToCommander &&
    currentPoison < poisonThreshold
      ? 1
      : 0;
  const tradeScore = attackersKilled * 4 + blockersSurviving * 3;

  return {
    survives,
    lifeRemaining: currentLife,
    worstCommanderDanger,
    poisonAfter: currentPoison,
    tradeScore,
  };
}

/**
 * Compute optimal deterministic defensive blockers for a puzzle opponent seat (`defenderId`).
 * Accounts for exact combat math: Trample, First/Double Strike (including First-Strike lethality
 * before regular-step Lifelink), pre-existing `damageMarked`, CR 614/615 damage & life-change
 * replacements, Deathtouch, Menace, Lifelink, Flying/Reach/Evasion, 21 Commander Damage,
 * and Fynn Deathtouch Poison lethality.
 */
export function computePuzzleDefenderBlocks(
  state: GameState,
  defenderId: string
): Array<{ blockerId: string; blockingAttackerId: string }> {
  if (state.step !== 'declare_blockers') return [];
  if (hasDefenderDeclaredBlockers(state, defenderId)) return [];

  const defender = state.players.find((p) => p.id === defenderId);
  if (!defender || defender.eliminated) return [];

  const incoming = state.combat.attackers.filter((a) => a.defendingPlayerId === defenderId);
  if (incoming.length === 0) return [];

  const eligibleBlockerIds = getEligibleBlockers(state, defenderId);
  if (eligibleBlockerIds.length === 0) return [];

  const activePlayer = state.players[state.activePlayerIndex];
  const attackerControlsFynn = Boolean(
    activePlayer &&
      state.zones.battlefield.some((id) => {
        const c = state.cards[id];
        return (
          c &&
          c.controllerId === activePlayer.id &&
          c.card.name.toLowerCase() === 'fynn, the fangbearer'
        );
      })
  );

  const attackers: AttackerProfile[] = incoming.map((a) => {
    const pt = getEffectivePowerToughness(state, a.attackerId);
    const kws = getEffectiveKeywords(state, a.attackerId);
    const hasDeathtouch = hasKeyword(kws, 'deathtouch');
    return {
      attackerId: a.attackerId,
      power: Math.max(0, pt?.power ?? 0),
      toughness: Math.max(1, pt?.toughness ?? 1),
      damageMarked: state.cards[a.attackerId]?.damageMarked ?? 0,
      hasDoubleStrike: hasKeyword(kws, 'double strike'),
      hasFirstStrike: hasKeyword(kws, 'first strike'),
      hasTrample: hasKeyword(kws, 'trample'),
      hasDeathtouch,
      hasMenace: hasKeyword(kws, 'menace'),
      hasIndestructible: hasKeyword(kws, 'indestructible'),
      isCommander: Boolean(state.cards[a.attackerId]?.isCommander),
      givesFynnPoison: attackerControlsFynn && hasDeathtouch,
      attacksPlaneswalker: Boolean(a.defendingPlaneswalkerId),
    };
  });

  const blockers: BlockerProfile[] = eligibleBlockerIds
    .map((bid) => {
      const pt = getEffectivePowerToughness(state, bid);
      const kws = getEffectiveKeywords(state, bid);
      const legalAttackerIndices: number[] = [];
      for (let ai = 0; ai < attackers.length; ai++) {
        if (canCreatureBlockAttacker(state, bid, attackers[ai].attackerId)) {
          legalAttackerIndices.push(ai);
        }
      }
      return {
        blockerId: bid,
        power: Math.max(0, pt?.power ?? 0),
        toughness: Math.max(1, pt?.toughness ?? 1),
        damageMarked: state.cards[bid]?.damageMarked ?? 0,
        hasDoubleStrike: hasKeyword(kws, 'double strike'),
        hasFirstStrike: hasKeyword(kws, 'first strike'),
        hasDeathtouch: hasKeyword(kws, 'deathtouch'),
        hasLifelink: hasKeyword(kws, 'lifelink'),
        hasIndestructible: hasKeyword(kws, 'indestructible'),
        legalAttackerIndices,
      };
    })
    .filter((b) => b.legalAttackerIndices.length > 0);

  if (blockers.length === 0) return [];

  // Pure per-search memoization over CR 614/615 damage & life-change replacements (`state` is immutable here)
  const dmgCache = new Map<string, number>();
  const simDamage: SimDamageFn = (sourceId, targetKind, targetId, amount) => {
    if (amount <= 0) return 0;
    const key = `${sourceId}|${targetKind}|${targetId}|${amount}`;
    const cached = dmgCache.get(key);
    if (cached !== undefined) return cached;
    const rep = applyDamageReplacements(state, sourceId, { kind: targetKind, id: targetId }, amount, true);
    const dealt = rep.prevented ? 0 : Math.max(0, rep.finalAmount);
    dmgCache.set(key, dealt);
    return dealt;
  };

  const lifeCache = new Map<number, number>();
  const simLifeDelta: SimLifeDeltaFn = (delta) => {
    if (delta === 0) return 0;
    const cached = lifeCache.get(delta);
    if (cached !== undefined) return cached;
    const rep = applyLifeChangeReplacements(state, defender.id, delta);
    const finalDelta = rep.blocked ? 0 : rep.finalDelta;
    lifeCache.set(delta, finalDelta);
    return finalDelta;
  };

  // Exact bounded backtracking search for globally optimal legal blocking assignment
  const MAX_SEARCH_NODES = 2000;
  let nodesVisited = 0;
  const currentAssignment = new Array<number>(blockers.length).fill(-1);
  let bestAssignment: number[] | null = null;
  let bestScore: BlockEvalScore | null = null;

  const search = (bi: number) => {
    if (nodesVisited >= MAX_SEARCH_NODES) return;
    if (bi === blockers.length) {
      nodesVisited += 1;
      const score = evaluateBlockingAssignment(
        state,
        defender,
        attackers,
        blockers,
        currentAssignment,
        simDamage,
        simLifeDelta
      );
      if (score && (!bestScore || isBetterBlockScore(score, bestScore))) {
        bestScore = score;
        bestAssignment = [...currentAssignment];
      }
      return;
    }

    // Try blocking each legal attacker first (prioritize survival blocks before leaving unblocked)
    const legalChoices = blockers[bi].legalAttackerIndices;
    for (let i = 0; i < legalChoices.length; i++) {
      if (nodesVisited >= MAX_SEARCH_NODES) return;
      currentAssignment[bi] = legalChoices[i];
      search(bi + 1);
    }

    // Option: do not block with this creature
    if (nodesVisited < MAX_SEARCH_NODES) {
      currentAssignment[bi] = -1;
      search(bi + 1);
    }
  };

  // If branching factor is compact, run exact search; otherwise greedy fallback sorted by threat
  let estimatedLeaves = 1;
  for (const b of blockers) {
    estimatedLeaves *= b.legalAttackerIndices.length + 1;
    if (estimatedLeaves > MAX_SEARCH_NODES) break;
  }

  if (estimatedLeaves <= MAX_SEARCH_NODES) {
    search(0);
  } else {
    // Deterministic greedy assignment for huge boards: block highest-threat player-attacking threats first
    const used = new Set<number>();
    const greedy = new Array<number>(blockers.length).fill(-1);
    const atkOrder = attackers
      .map((atk, idx) => ({
        idx,
        threat: atk.attacksPlaneswalker
          ? 0
          : simDamage(atk.attackerId, 'player', defender.id, atk.power) *
              (atk.hasDoubleStrike ? 2 : 1) +
            (atk.isCommander ? 10 : 0) +
            (atk.givesFynnPoison ? 12 : 0),
      }))
      .filter((entry) => entry.threat > 0)
      .sort((a, b) => b.threat - a.threat);

    for (const { idx: ai } of atkOrder) {
      const atk = attackers[ai];
      const candidates = blockers
        .map((b, bi) => ({ b, bi }))
        .filter(({ b, bi }) => !used.has(bi) && b.legalAttackerIndices.includes(ai))
        .sort((x, y) => x.b.power + x.b.toughness - (y.b.power + y.b.toughness));

      if (atk.hasMenace) {
        if (candidates.length >= 2) {
          greedy[candidates[0].bi] = ai;
          greedy[candidates[1].bi] = ai;
          used.add(candidates[0].bi);
          used.add(candidates[1].bi);
        }
      } else if (candidates.length >= 1) {
        greedy[candidates[0].bi] = ai;
        used.add(candidates[0].bi);
      }
    }
    bestAssignment = greedy;
  }

  if (!bestAssignment) return [];

  const declarations: Array<{ blockerId: string; blockingAttackerId: string }> = [];
  for (let bi = 0; bi < blockers.length; bi++) {
    const ai = bestAssignment[bi];
    if (ai >= 0 && attackers[ai]) {
      declarations.push({
        blockerId: blockers[bi].blockerId,
        blockingAttackerId: attackers[ai].attackerId,
      });
    }
  }
  return declarations;
}

/**
 * Pure deterministic helper that resolves all non-`puzzlePlayerId` opponent priority passes,
 * pending choices, and optimal puzzle blocking declarations during `puzzlePlayerId`'s turn.
 *
 * Stops immediately once:
 * - `state.status === 'finished'`
 * - the active turn passes away from `puzzlePlayerId` (so callers immediately detect `failed_turn_ended`)
 * - priority or a `pendingChoice` returns to `puzzlePlayerId`
 */
export function advanceOpponentPriority(
  state: GameState,
  puzzlePlayerId: string,
  maxSteps = 80
): { state: GameState; actionsExecuted: number; events: string[] } {
  // Preserve the human player's undo history so opponent auto-responses (blockers, counterspells,
  // pending choices) never pollute undoHistory and cause infinite undo loops.
  const preservedUndoHistory = state.undoHistory ? [...state.undoHistory] : [];
  const actedSpellOpponents = new Set<string>();
  let current = state;
  let actionsExecuted = 0;
  const events: string[] = [];

  for (let step = 0; step < maxSteps; step++) {
    if (current.status === 'finished') break;

    const activePlayer = current.players[current.activePlayerIndex];
    if (!activePlayer || activePlayer.id !== puzzlePlayerId) {
      break;
    }

    // 1. Resolve opponent pendingChoice if any
    if (current.pendingChoice) {
      const targetId = current.pendingChoice.playerId;
      if (targetId === puzzlePlayerId) break;
      const oppChoiceAction = computeBotAction(current, targetId);
      if (!oppChoiceAction) break;
      const res = applyAction(current, oppChoiceAction);
      if (!res.ok) break;
      current = res.state;
      actionsExecuted += 1;
      events.push(...res.events);
      continue;
    }

    // 2. Check current priority holder
    const prioPlayer = current.players[current.priorityPlayerIndex];
    if (!prioPlayer || prioPlayer.id === puzzlePlayerId || prioPlayer.eliminated) {
      break;
    }

    let action: GameAction;

    // 2a. Optimal deterministic puzzle blocking when defending against incoming attackers
    if (
      current.step === 'declare_blockers' &&
      current.combat.attackers.some((a) => a.defendingPlayerId === prioPlayer.id) &&
      !hasDefenderDeclaredBlockers(current, prioPlayer.id)
    ) {
      const blockers = computePuzzleDefenderBlocks(current, prioPlayer.id);
      action = {
        type: 'DECLARE_BLOCKERS',
        playerId: prioPlayer.id,
        blockers,
      };
    } else if (current.stack.length > 0 && !actedSpellOpponents.has(prioPlayer.id)) {
      // Allow opponents holding explicit counterspells in hand (e.g. Medium/Hard bait puzzles)
      // to cast at most 1 spell per priority round before passing priority to `puzzlePlayerId`.
      const botResp = computeBotAction(current, prioPlayer.id);
      action =
        botResp && botResp.type === 'CAST_SPELL'
          ? botResp
          : { type: 'PASS_PRIORITY', playerId: prioPlayer.id };
    } else {
      action = { type: 'PASS_PRIORITY', playerId: prioPlayer.id };
    }

    let res = applyAction(current, action);
    const didCastSpell = res.ok && action.type === 'CAST_SPELL';
    if (!res.ok && action.type === 'DECLARE_BLOCKERS') {
      res = applyAction(current, {
        type: 'DECLARE_BLOCKERS',
        playerId: prioPlayer.id,
        blockers: [],
      });
    } else if (!res.ok && action.type !== 'PASS_PRIORITY') {
      res = applyAction(current, {
        type: 'PASS_PRIORITY',
        playerId: prioPlayer.id,
      });
    }
    if (!res.ok) break;

    if (didCastSpell) {
      actedSpellOpponents.add(prioPlayer.id);
    }

    current = res.state;
    actionsExecuted += 1;
    events.push(...res.events);
  }

  if (actionsExecuted > 0) {
    current = {
      ...current,
      undoHistory: preservedUndoHistory,
    };
  }

  return { state: current, actionsExecuted, events };
}

/**
 * Verify a puzzle's canonical solution end-to-end through the pure rules engine (`applyAction`).
 * Returns `ok: true` iff every action in `puzzle.solution` executes cleanly without error AND
 * `checkPuzzleOutcome(finalState, puzzle) === 'solved'` on the exact starting turn.
 */
export function verifyPuzzleSolution(
  puzzle: PuzzleDefinition,
  cardLookup: Record<string, CardData>
): PuzzleVerificationResult {
  let state = createPuzzleGame(puzzle, cardLookup);
  let stepsExecuted = 0;

  state = advanceOpponentPriority(state, puzzle.player.id).state;

  for (let i = 0; i < puzzle.solution.length; i++) {
    const action = puzzle.solution[i];
    state = advanceOpponentPriority(state, puzzle.player.id).state;

    if (state.status === 'finished') {
      const earlyOutcome = checkPuzzleOutcome(state, puzzle);
      return {
        puzzleId: puzzle.id,
        ok: earlyOutcome === 'solved',
        outcome: earlyOutcome,
        stepsExecuted,
        error:
          earlyOutcome === 'solved'
            ? undefined
            : `Game finished early with outcome '${earlyOutcome}' before step ${i}.`,
        finalState: state,
      };
    }

    const res = applyAction(state, action);
    if (!res.ok) {
      return {
        puzzleId: puzzle.id,
        ok: false,
        outcome: checkPuzzleOutcome(state, puzzle),
        stepsExecuted,
        failedStepIndex: i,
        failedAction: action,
        error: res.error ?? `Action ${action.type} failed at step ${i}.`,
        finalState: state,
      };
    }

    state = res.state;
    stepsExecuted += 1;
    state = advanceOpponentPriority(state, puzzle.player.id).state;
  }

  const outcome = checkPuzzleOutcome(state, puzzle);
  return {
    puzzleId: puzzle.id,
    ok: outcome === 'solved',
    outcome,
    stepsExecuted,
    error:
      outcome === 'solved'
        ? undefined
        : `Solution completed ${stepsExecuted} action(s) without solving (outcome: ${outcome}, step: ${state.step}, turn: ${state.turnNumber}).`,
    finalState: state,
  };
}

/** Check whether a puzzle card instance is an active creature (re-exported convenience check). */
export function isPuzzleCreature(card: CardData): boolean {
  return isCreature(card);
}
