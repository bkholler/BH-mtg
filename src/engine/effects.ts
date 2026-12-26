import type {
  CardData,
  CardInstance,
  CompiledCardEffect,
  CompiledEffectAction,
  GameState,
  ManaColor,
  StackItem,
  TargetRef,
  TriggerCondition,
  ZoneType,
} from '@/types';
import {
  boardMayHaveAbilityRemoval,
  createTokenCardInstance,
  effectBelongsToActiveFace,
  getActiveFaceTypeLine,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  hasActiveLayerEffects,
  hasKeyword,
  hasPrintedChangeling,
  isActiveAura,
  isActiveCreature,
  isActiveLand,
  isActiveLegendary,
  isActivePlaneswalker,
  isArtifact,
  isAura,
  isBasicLand,
  isCreature,
  isEnchantment,
  isEquipment,
  isInstant,
  isLand,
  isLegendary,
  isPermanentCard,
  isPlaneswalker,
  isSorcery,
  parseStatNumber,
  registerDynamicStaticResolvers,
  registerLayerBatchResolver,
  sourceBlockedByTargetProtection,
  stripTransformDestinationNames,
} from './cardUtils';
import { compileCard } from './compiler';
import { parseTriggerHeader } from './compilerPatterns';
import { parseV4TriggerHeader } from './compilerV4';
import {
  evaluateDynamicStaticKeywords,
  evaluateDynamicStaticPTBonus,
  executeDynamicScriptedHandler,
  getPlayerExperience,
  getRequiredTargetForDynamicScriptId,
  handleNoncombatCreatureDamageHooks,
  hasPlatinumAngelEffect,
  isSpellUncounterable,
  pushKeyToTheCityUntapTrigger,
  recordStackAffectedId,
} from './dynamicRuntime';
import {
  buildF2TriggeredTargets,
  checkF2EndBlazeDeathTrigger,
  fireF2ExileFromLibOrGyTriggers,
  isStackSpellAdventure,
  isStackSpellCreature,
  isStackSpellInstant,
  isStackSpellSorcery,
  matchesF2Trigger,
  recordNoncombatDamageToOpponent,
  registerF2RuntimeHooks,
} from './fdtomlinSpellsCreaturesA';
import { evaluateContinuousEffects, type ComputedCardCharacteristics } from './layers';
import { parseManaCost } from './mana';
import { damagePlaneswalker } from './planeswalkers';
import {
  applyCounterReplacements,
  applyDamageReplacements,
  applyLifeChangeReplacements,
  applyPlayerCounterReplacements,
  applyTokenReplacements,
  evaluateEnteredTapped,
  isPhasedOut,
} from './replacements';
import { nextInt } from './rng';
import {
  executeExtendedScriptedHandler,
  getRequiredTargetForExtendedScriptId,
} from './runtimeHandlers';
import {
  appendLog,
  canTargetPermanent,
  canTargetPlayer,
  ensureTurnStats,
  getDeletedTokenCardSnapshot,
  getInstantSorceriesCastThisTurn,
  getInternalTagValue,
  getLastLifeGained,
  getStablePlayerTagAnchor,
  hadLkiAbilitiesRemoved,
  hasCardBeenExiledThisTurn,
  hasPlayerAttackedThisTurn,
  isLegalAuraHost,
  moveCardToZone,
  recordCreatureDamagedBySource,
  recordTokensCreatedThisTurn,
  recordTurnLifeChange,
  tryApplyUmbraArmor,
  registerZoneTriggerHooks,
  removeInternalTag,
  removePermanentFromCombat,
  runStateBasedActions,
  setInternalTag,
  shufflePlayerLibrary,
  wasCreatureDamagedBySourceThisTurn,
} from './sba';

export type ExtendedTriggerCondition = TriggerCondition;

export interface TriggerContext {
  sourceInstanceId?: string;
  actorPlayerId?: string;
  targetPlayerId?: string;
  damageAmount?: number;
  attackingPlaneswalker?: boolean;
  batchedTriggerKeys?: Set<string>;
  /** Map from batchKey -> all already-queued StackItems (used to sum multi-trampler combat damage across Quartzwood Crasher + trigger doubler copies). */
  batchedStackItemByKey?: Map<string, StackItem[]>;
  spellCard?: CardInstance;
  spellStackItemId?: string;
  spellTargets?: TargetRef[];
  castFromZone?: ZoneType;
  producedColor?: ManaColor;
  xValue?: number;
  counterType?: string;
  counterAmount?: number;
  sacrificedCard?: CardData;
  extraObservers?: Array<{ instanceId: string; controllerId: string; activeFaceIndex?: number }>;
  simultaneousDiedIds?: Set<string>;
  selfAbilitiesRemoved?: boolean;
  previousActiveFaceIndex?: number;
  enteredFromCast?: boolean;
  wasCast?: boolean;
  leftGraveyard?: boolean;
  /** Controller of the spell or ability that destroyed the permanent (for Karmic Justice — NOT sacrifice or SBA!). */
  destroyedByPlayerId?: string;
  /** Stack item ID of the spell or ability that targeted a permanent (for Kira, Great Glass-Spinner). */
  targetingStackItemId?: string;
  /** Exact total mana spent to cast the spell (0 for free casts / {0} spells; for Vexing Bauble, Boromir, Lavinia, Satoru). */
  manaSpent?: number;
  /** True when a land entered specifically via PLAY_LAND (for Flubs, the Fool "Whenever you play a land"). */
  fromLandPlay?: boolean;
  /** True when firing Baral's "Whenever a spell or ability you control counters a spell" trigger. */
  counteredSpell?: boolean;
}

/** Hooks registered by `reducer.ts` to avoid ESM cycle between `effects.ts` <-> `mechanics.ts`. */
let evokeSacrificeHook: ((state: GameState, instanceId: string, events: string[]) => void) | null = null;
let flashbackExileHook: ((state: GameState, instanceId: string, events: string[]) => boolean) | null = null;
let resolveGiftHook:
  | ((state: GameState, controllerId: string, cardInst: CardInstance, giftKind: string, events: string[]) => boolean)
  | null = null;
let wardEnforcementHook:
  | ((
      state: GameState,
      actorPlayerId: string,
      targets: TargetRef[],
      stackItem: StackItem,
      events: string[],
      layerMap?: Record<string, ComputedCardCharacteristics> | null
    ) => boolean)
  | null = null;

registerF2RuntimeHooks({
  getTriggerCopies: (state, perm, condition, sourceInstanceId, actorPlayerId, lm) =>
    computeTriggerCopies(
      state,
      perm,
      condition,
      { sourceInstanceId, actorPlayerId },
      false,
      lm !== undefined ? () => lm : undefined
    ),
  isSpellUncounterable,
});

export function registerWardEnforcementHook(
  hook: (
    state: GameState,
    actorPlayerId: string,
    targets: TargetRef[],
    stackItem: StackItem,
    events: string[],
    layerMap?: Record<string, ComputedCardCharacteristics> | null
  ) => boolean
): void {
  wardEnforcementHook = hook;
}

export function registerMechanicsEffectHooks(hooks: {
  resolveEvokeSacrifice: (state: GameState, instanceId: string, events: string[]) => void;
  exileIfFlashback: (state: GameState, instanceId: string, events: string[]) => boolean;
  resolveGiftPromise?: (
    state: GameState,
    controllerId: string,
    cardInst: CardInstance,
    giftKind: string,
    events: string[]
  ) => boolean;
}): void {
  evokeSacrificeHook = hooks.resolveEvokeSacrifice;
  flashbackExileHook = hooks.exileIfFlashback;
  resolveGiftHook = hooks.resolveGiftPromise ?? null;
}

registerDynamicStaticResolvers({
  evaluatePTBonus: evaluateDynamicStaticPTBonus,
  evaluateKeywords: evaluateDynamicStaticKeywords,
});
registerLayerBatchResolver((state) => evaluateContinuousEffects(state, { battlefieldOnly: true }));

registerZoneTriggerHooks({
  onTokenCreated: (state, tokenInstanceId, controllerId, events) => {
    fireTriggers(
      state,
      'etb',
      { sourceInstanceId: tokenInstanceId, actorPlayerId: controllerId },
      events
    );
  },
  onLeftBattlefield: (state, instanceId, previousControllerId, events, previousActiveFaceIndex) => {
    fireTriggers(
      state,
      'leaves_battlefield',
      { sourceInstanceId: instanceId, actorPlayerId: previousControllerId, previousActiveFaceIndex },
      events
    );
  },
  onSacrificed: (state, instanceId, controllerId, events) => {
    fireTriggers(state, 'sacrifice', { sourceInstanceId: instanceId, actorPlayerId: controllerId }, events);
  },
  onLeftGraveyard: (state, instanceId, ownerId, events, batchedGyLeaveKeys) => {
    fireTriggers(
      state,
      'leaves_battlefield',
      { sourceInstanceId: instanceId, actorPlayerId: ownerId, leftGraveyard: true, batchedTriggerKeys: batchedGyLeaveKeys },
      events
    );
  },
  onExiledFromLibOrGy: (state, ownerId, fromZone, events, batchedKeys) => {
    fireF2ExileFromLibOrGyTriggers(state, ownerId, fromZone, events, batchedKeys);
  },
  onDiedDefault: (state, instanceId, previousControllerId, events, previousActiveFaceIndex) => {
    fireTriggers(
      state,
      'dies',
      { sourceInstanceId: instanceId, actorPlayerId: previousControllerId, previousActiveFaceIndex },
      events
    );
  },
  onSimultaneousBatchDied: (state, diedBatch, preDeathObservers, events) => {
    const simultaneousDiedIds = new Set(diedBatch.map((d) => d.instanceId));
    for (const dead of diedBatch) {
      fireTriggers(
        state,
        'dies',
        {
          sourceInstanceId: dead.instanceId,
          actorPlayerId: dead.controllerId,
          extraObservers: preDeathObservers,
          simultaneousDiedIds,
          selfAbilitiesRemoved: dead.abilitiesRemoved,
          previousActiveFaceIndex: dead.previousActiveFaceIndex,
        },
        events
      );
    }
  },
  onEnteredBattlefield: (state, instanceId, controllerId, events) => {
    fireTriggers(
      state,
      'etb',
      { sourceInstanceId: instanceId, actorPlayerId: controllerId },
      events
    );
    const ent = state.cards[instanceId];
    if (ent && ent.zone === 'battlefield' && isActiveLand(ent)) {
      fireTriggers(
        state,
        'landfall',
        { sourceInstanceId: instanceId, actorPlayerId: controllerId },
        events
      );
    }
  },
  onEnteredGraveyard: (state, instanceId, ownerId, events) => {
    const moved = state.cards[instanceId];
    if (!moved || moved.isToken) return;
    // 1. Profane Memento: "Whenever a creature card is put into an opponent's graveyard from anywhere, you gain 1 life."
    if (isCreature(moved.card)) {
      const lm =
        hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
      for (const bfId of state.zones.battlefield) {
        const perm = state.cards[bfId];
        if (!perm || isPhasedOut(perm) || perm.faceDown || perm.controllerId === ownerId) continue;
        if (lm?.[bfId]?.abilitiesRemoved) continue;
        if ((lm?.[bfId]?.activeName ?? perm.card.name).trim().toLowerCase() !== 'profane memento') continue;
        if (state.stack.length <= 40) {
          const eff: CompiledCardEffect = {
            id: `f1_profane_memento_trig_${state.actionSequence}_${state.stack.length}`,
            timing: 'triggered',
            actions: [{ type: 'gain_life', amount: 1, target: 'self' }],
            description: "Whenever a creature card is put into an opponent's graveyard from anywhere, you gain 1 life.",
            tier: 'scripted',
          };
          state.stack.push({
            id: `stk_profane_${state.actionSequence}_${state.stack.length + 1}_${bfId}`,
            kind: 'triggered_ability',
            sourceInstanceId: bfId,
            controllerId: perm.controllerId,
            cardName: perm.card.name,
            card: perm.card,
            abilityText: eff.description,
            targets: [],
            automationTier: 'scripted',
            compiledEffects: [eff],
            createdAtTurn: state.turnNumber,
          });
          events.push(`Profane Memento triggers (gain 1 life).`);
        }
      }
    }
    // 2. Tamiyo, the Moon Sage emblem: "Whenever a card is put into your graveyard from anywhere, you may return it to your hand."
    const ownerPlayer = state.players.find((p) => p.id === ownerId && !p.eliminated);
    const hasTamiyoEmblem = Boolean(
      ownerPlayer?.emblems?.some((e) => e.id === 'emblem_tamiyo_moon_sage')
    );
    if (hasTamiyoEmblem && state.stack.length <= 40) {
      const eff: CompiledCardEffect = {
        id: `f1_tamiyo_emblem_trig_${state.actionSequence}_${state.stack.length}`,
        timing: 'triggered',
        actions: [{ type: 'scripted_handler', scriptId: 'v4:f1_tamiyo_emblem_return' }],
        description: 'Tamiyo Emblem: Return card from your graveyard to your hand.',
        tier: 'scripted',
      };
      state.stack.push({
        id: `stk_tamiyo_emb_${state.actionSequence}_${state.stack.length + 1}_${instanceId}`,
        kind: 'triggered_ability',
        sourceInstanceId: instanceId,
        controllerId: ownerId,
        cardName: 'Tamiyo, the Moon Sage Emblem',
        abilityText: eff.description,
        targets: [{ type: 'card', instanceId }],
        automationTier: 'scripted',
        compiledEffects: [eff],
        createdAtTurn: state.turnNumber,
      });
      events.push(`Tamiyo, the Moon Sage Emblem triggers for ${moved.card.name}.`);
    }
  },
});

export interface EffectExecutionResult {
  events: string[];
  manualAssistNeeded?: {
    instanceId?: string;
    cardName: string;
    oracleText: string;
    reason: string;
  };
}

/** Pure deterministic token ID derived solely from `state` (zero module-level mutable counters!). */
function nextDeterministicTokenId(state: GameState, salt = 0): string {
  let n = salt;
  let candidate = `tok_${state.actionSequence}_${state.turnNumber}_${Object.keys(state.cards).length}_${n}`;
  while (state.cards[candidate]) {
    n += 1;
    candidate = `tok_${state.actionSequence}_${state.turnNumber}_${Object.keys(state.cards).length}_${n}`;
  }
  return candidate;
}

function getPlayerAnchorCard(state: GameState, playerId: string): CardInstance | null {
  return getStablePlayerTagAnchor(state, playerId);
}

function incrementPlayerTurnCounter(
  state: GameState,
  playerId: string,
  prefix: 'draws_t' | 'life_gained_t',
  delta: number
): number {
  if (delta <= 0) return 0;
  const anchor = getPlayerAnchorCard(state, playerId);
  if (!anchor) return 0;
  const key = `${prefix}${state.turnNumber}`;
  const prev = parseInt(getInternalTagValue(anchor, key) ?? '0', 10) || 0;
  const next = prev + delta;
  setInternalTag(anchor, key, String(next));
  return next;
}

/**
 * Draw `count` cards for `playerId`.
 * CR 704.5b: Attempting to draw from an empty library flags `deck_out` for the next SBA check
 * (rather than terminating mid-resolution), and fires `draw_card` triggers cleanly.
 */
export function drawCardsForPlayer(
  state: GameState,
  playerId: string,
  count: number,
  events: string[],
  skipTriggers = false,
  isDrawStepTurnDraw = false
): void {
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.eliminated || count <= 0) return;

  // Lazily evaluate Layer 6 ability removal when relevant (e.g. Humility / Dress Down / Imprisoned in the Moon)
  const drawLayerMap =
    state.status === 'playing' && boardMayHaveAbilityRemoval(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;

  // Check Alhammarret's Archive ("If you would draw a card except the first one you draw in each of your draw steps, draw two cards instead.")
  let archiveMultiplier = 1;
  if (state.status === 'playing') {
    const activePlayer = state.players[state.activePlayerIndex];
    const isOwnDrawStepFirst = isDrawStepTurnDraw && activePlayer?.id === playerId;
    if (!isOwnDrawStepFirst) {
      let archiveCount = 0;
      for (const bfId of state.zones.battlefield) {
        const perm = state.cards[bfId];
        if (!perm || isPhasedOut(perm) || perm.faceDown || perm.controllerId !== playerId) continue;
        if (drawLayerMap?.[bfId]?.abilitiesRemoved) continue;
        if (perm.card.name.trim().toLowerCase() === "alhammarret's archive") {
          archiveCount++;
        }
      }
      if (archiveCount > 0) {
        archiveMultiplier = Math.pow(2, Math.min(archiveCount, 4));
      }
    }
  }
  const effectiveCount = count * archiveMultiplier;

  for (let i = 0; i < effectiveCount; i++) {
    const lib = state.zones.libraries[playerId] ?? [];
    if (lib.length === 0) {
      // Laboratory Maniac & Jace, Wielder of Mysteries: "If you would draw a card while your library has no cards in it, you win the game instead."
      const winDrawerPerm = state.zones.battlefield
        .map((bfId) => state.cards[bfId])
        .find((perm) => {
          if (!perm || isPhasedOut(perm) || perm.faceDown || perm.controllerId !== playerId) return false;
          if (drawLayerMap?.[perm.instanceId]?.abilitiesRemoved) return false;
          const nLow = (drawLayerMap?.[perm.instanceId]?.activeName ?? perm.card.name).trim().toLowerCase();
          return nLow === 'laboratory maniac' || nLow === 'jace, wielder of mysteries';
        });
      if (winDrawerPerm) {
        // CR 104.3b / CR 614.6: Platinum Angel on an opponent prevents you from winning via Jace / Lab Maniac,
        // while still replacing the empty-library draw so you don't lose to deck-out!
        const winBlockedByPlatinum = state.players.some(
          (opp) => !opp.eliminated && opp.id !== playerId && hasPlatinumAngelEffect(state, opp.id)
        );
        if (winBlockedByPlatinum) {
          const blkMsg = `${player.name} would win via ${winDrawerPerm.card.name}, but cannot win the game (Platinum Angel).`;
          events.push(blkMsg);
          appendLog(state, 'system', blkMsg, { actorPlayerId: playerId, cardName: winDrawerPerm.card.name });
          return;
        }
        state.winnerId = playerId;
        state.winnerIds = [playerId];
        state.status = 'finished';
        state.completedAt = new Date().toISOString();
        const winMsg = `${player.name} wins the game via ${winDrawerPerm.card.name}!`;
        events.push(winMsg);
        appendLog(state, 'system', winMsg, { actorPlayerId: playerId, cardName: winDrawerPerm.card.name });
        return;
      }
      player.eliminatedReason = 'deck_out';
      return;
    }
    const topId = lib[0];
    moveCardToZone(state, topId, 'hand', { events });
    if (state.status === 'playing') {
      const drawNum = incrementPlayerTurnCounter(state, playerId, 'draws_t', 1);
      if (drawNum === 1) {
        const drawnInst = state.cards[topId];
        const drawnOracle = (drawnInst?.card.oracleText ?? '').replace(/\([^)]*\)/g, '');
        if (drawnInst && /(?:^|\n)\s*miracle(?:\s*(?:—|\u2014|-)\s*|\s+)(?:\{[^}]+\})+/im.test(drawnOracle)) {
          setInternalTag(drawnInst, 'miracle_eligible_turn', String(state.turnNumber));
          events.push(`${drawnInst.card.name} is eligible for Miracle this turn.`);
        }
      }
    }
    if (!skipTriggers && state.status === 'playing') {
      fireTriggers(state, 'draw_card', { actorPlayerId: playerId }, events);
    }
  }
}

function normalizeDescWithSelf(description: string, cardName: string): string {
  const frontName = cardName.split(/\s*\/\/\s*/)[0].trim();
  const escaped = frontName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let normalized = escaped.length >= 2
    ? description.replace(new RegExp(escaped, 'gi'), '~')
    : description;
  // Handle short legendary names before comma (e.g. "Alela, Cunning Conqueror" -> "Alela"),
  // " of " / " the " phrases (e.g. "Loran of the Third Path" -> "Loran", "Rosie Cotton of South Lane" -> "Rosie Cotton", "Ureni of the Unwritten" -> "Ureni"),
  // and non-comma legendary names ("Kaalia of the Vast" -> "Kaalia", "Rhys the Exiled" -> "Rhys", "Elanor Gardner" -> "Elanor").
  // CRITICAL: NEVER replace a creature subtype/common card noun (e.g. "Cleric" in "Cleric of Life's Bond") or a word preceded by
  // determiners (`a`, `an`, `another`, `other`, `each`, `target`, `nontoken`) so tribal headers like "Whenever another Cleric you control enters" stay intact!
  const nonLegendaryFirstWordRe = /^(?:The|A|An|This|That|Your|Each|Any|Advisor|Agent|Ally|Angel|Ancient|Ape|Archer|Archfiend|Archon|Artificer|Assassin|Astartes|Avatar|Aven|Bard|Bat|Battle|Bear|Beast|Beholder|Bird|Blighted|Blood|Boar|Bountiful|Brave|Cabal|Castle|Cat|Centaur|Citizen|Cleric|Clever|Cloud|Coastal|Command|Construct|Copperhorn|Coward|Crab|Crypt|Curiosity|Cyclops|Darksteel|Dauthi|Deadeye|Demon|Detective|Devil|Dinosaur|Djinn|Doctor|Dog|Dragon|Drake|Dread|Druid|Dryad|Dwarf|Efreet|Eldrazi|Elemental|Elephant|Elf|Elk|Elvish|Enduring|Eternal|Faerie|Favorable|Felidar|Fierce|Firemane|Fish|Flawless|Fortune|Fox|Frog|Frostcliff|Fungus|Gargoyle|Generous|Ghostly|Giant|Gilded|Glaring|Glen|Glimmer|Gnome|Goat|Goblin|God|Goldvein|Golem|Gorgon|Grand|Grave|Griffin|Grim|Guardian|Hagra|Halfling|Hammers|Harpy|Hero|High|Honest|Horror|Horse|Hound|Human|Hungering|Hydra|Hydroid|Imp|Impact|Incarnation|Insect|Invisible|Iron|Ivory|Jackal|Jellyfish|Killer|Kithkin|Klingon|Knight|Kor|Kraken|Kuldotha|Laboratory|Lantern|Leviathan|Leyline|Lightmine|Lion|Liquimetal|Lizard|Lunarch|Lupinflower|Maze|Mercenary|Merfolk|Midnight|Military|Minister|Minotaur|Mirror|Mistveil|Mockingbird|Molten|Monastery|Monk|Monkey|Mount|Mouse|Mutant|Myr|Myriad|Mystic|Necron|Nesting|Night|Nightmare|Nimbus|Ninja|No|Noble|Notorious|Nykthos|Nymph|Oakhollow|Ocelot|Octopus|Ogre|Ooze|Orc|Orzhov|Otter|Outlaw|Ox|Paladin|Parting|Patchwork|Path|Pawn|Peasant|Pegasus|Persistent|Phantasmal|Phoenix|Phyrexian|Pilot|Pirate|Placid|Plant|Polymorphist|Praetor|Primordial|Prismatic|Professional|Professor|Prowess|Rabbit|Raccoon|Ranger|Rat|Rathi|Realmwalker|Reassembling|Rebel|Reckless|Reliquary|Restless|Retreat|Rhino|Righteous|Rimewood|Robot|Rogue|Rootcast|Rustvale|Sacred|Samurai|Sanguine|Saproling|Satyr|Scarecrow|Scientist|Scoured|Scourge|Scout|Sculpting|Sea|Season|Second|Secret|Serpent|Servo|Shade|Shaman|Shamanic|Shambling|Shardmage|Shark|Sheep|Sheltered|Shoreline|Shrine|Silent|Silundi|Single|Siren|Skeleton|Skyhunter|Slayers|Slime|Sliver|Snake|Soldier|Solitary|Spark|Specter|Spellstutter|Sphere|Sphinx|Spider|Spirit|Split|Springleaf|Squirrel|Starfield|Starscape|Stitch|Stocking|Stone|Storm|Sunblast|Sundering|Sunhome|Sunlit|Sunset|Supreme|Suture|Talisman|Tangled|Tectonic|Teleportation|Tempest|Temple|Tender|Terramorphic|Terror|Thopter|Thought|Three|Thriving|Thundering|Tiefling|Timely|Tome|Touch|Toxic|Tragic|Tramway|Treasure|Treefolk|Troll|Turtle|Twinflame|Tyranid|Unbound|Undergrowth|Unicorn|Unstoppable|Utopia|Valakut|Vampire|Vastwood|Vault|Vaultborn|Vedalken|Verdant|Village|Villain|Vineglimmer|Voice|Void|Volatile|Voracious|Wall|Warlock|Warren|Warrior|Wash|Waterlogged|Weapons|Wear|Weftstalker|Welcoming|Whale|Wild|Wilderness|Wind|Windborn|Windswept|Witch|Witty|Wizard|Woe|Wolf|Wooded|Woodland|Wraith|Wurm|Wyvern|Zombie)$/i;
  const replaceShortSelf = (input: string, shortToken: string): string => {
    const re = new RegExp(`\\b${shortToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi');
    return input.replace(re, (match, offset: number, full: string) => {
      const before = full.slice(Math.max(0, offset - 28), offset).toLowerCase();
      if (/(?:^|[\s,(—-])(?:a|an|another|other|each|target|nontoken|non-[a-z]+)\s+$/.test(before)) {
        return match;
      }
      return '~';
    });
  };
  if (frontName.includes(',')) {
    const shortName = frontName.split(',')[0].trim();
    if (shortName.length >= 3 && !nonLegendaryFirstWordRe.test(shortName)) {
      normalized = replaceShortSelf(normalized, shortName);
    }
  } else {
    const ofMatch = frontName.match(/^([A-Za-zÀ-ÖØ-öø-ÿ'’-]+(?:\s+[A-Za-zÀ-ÖØ-öø-ÿ'’-]+)?)\s+(?:of|the)\s+/i);
    if (ofMatch && ofMatch[1]) {
      const ofShort = ofMatch[1].trim();
      if (ofShort.length >= 4 && !nonLegendaryFirstWordRe.test(ofShort)) {
        normalized = replaceShortSelf(normalized, ofShort);
      }
    }
    const firstWordMatch = frontName.match(/^([A-Z][a-z'\u2019-]{2,})(?:\s+(?:of|the)\s+|\s+[A-Z][a-z'\u2019-]+)/);
    if (firstWordMatch) {
      const shortWord = firstWordMatch[1];
      if (!nonLegendaryFirstWordRe.test(shortWord)) {
        normalized = replaceShortSelf(normalized, shortWord);
      }
    }
  }
  return normalized;
}

function requiresEnteredFromCast(description: string, cardName: string): boolean {
  const normLower = normalizeDescWithSelf(description, cardName).toLowerCase();
  return /\bif\s+(?:it|this\s+\w+|he|she|they|~)\s+was\s+cast\b|\bif\s+you\s+cast\s+(?:it|this\s+\w+|~)\b/.test(
    normLower
  );
}

function requiresEnteredNotCast(description: string, cardName: string): boolean {
  const normLower = normalizeDescWithSelf(description, cardName).toLowerCase();
  return /\bif\s+(?:it|that\s+creature|this\s+\w+|he|she|they|~)\s+wasn['’]t\s+cast\b|\bif\s+(?:it|that\s+creature|this\s+\w+|he|she|they|~)\s+was\s+not\s+cast\b/.test(
    normLower
  );
}

function extractTriggerHeaderPart(description: string, cardName: string): string {
  const normalized = normalizeDescWithSelf(description, cardName);
  // Preserve multi-comma type enumerations before the trigger verb ("Whenever an artifact, creature, or enchantment you control enters, ...")
  const etbLeadMatch = normalized.match(
    /(?:^|[.\n]\s*)((?:[A-Za-z0-9'\s!-]{2,32}\s+—\s+)?when(?:ever)?\s+[^.\n]+?\benters?(?:\s+the\s+battlefield)?(?:\s+or\s+attacks)?(?:\s+(?:under|from)\s+[^,.\n]+)?(?:\s+with\s+[^,.\n]+)?)(?:,|$)/i
  );
  if (etbLeadMatch) {
    return etbLeadMatch[1].trim();
  }
  // Preserve multi-comma spell type enumerations ("Whenever you cast an artifact, instant, or sorcery spell, ...")
  const castLeadMatch = normalized.match(
    /(?:^|[.\n]\s*)((?:[A-Za-z0-9'\s!-]{2,32}\s+—\s+)?when(?:ever)?\s+(?:you|an?\s+opponent|a\s+player)\s+casts?\s+[^.\n]+?\bspells?(?:\s+(?:from|during|with|of|other)\s+[^,.\n]+)*)(?:,|$)/i
  );
  if (castLeadMatch) {
    return castLeadMatch[1].trim();
  }
  // Preserve multi-comma creature/subtype attack enumerations ("Whenever an Insect, Leech, Slug, or Worm you control attacks, ...")
  // Do NOT cross another trigger verb (dies/leaves/deals/draws/discards/sacrifices/gains/loses/becomes/taps) before "attacks"!
  const atkLeadMatch = normalized.match(
    /(?:^|[.\n]\s*)((?:[A-Za-z0-9'\s!-]{2,32}\s+—\s+)?when(?:ever)?\s+[^.\n]+?\battacks?(?:\s+[^,.\n]+)?)(?:,|$)/i
  );
  if (
    atkLeadMatch &&
    !/\b(?:dies?|leaves?\s+the\s+battlefield|deals?\s+(?:combat\s+)?damage|draws?|discards?|sacrifices?|gains?\s+life|loses?\s+life|becomes?\s+the\s+target|is\s+tapped|taps?\b|casts?\s+)\b/i.test(
      atkLeadMatch[1].replace(/\battacks?.*$/i, '')
    )
  ) {
    return atkLeadMatch[1].trim();
  }
  // If prefixed by keywords (e.g. "Deathtouch. Whenever a nontoken creature..."), jump to trigger keyword
  const leadMatch = normalized.match(
    /(?:^|[.\n]\s*)((?:[A-Za-z0-9'\s-]{2,28}\s+—\s+)?(?:when|whenever|at\s+the\s+beginning\s+of)[^,]+)/i
  );
  if (leadMatch) {
    return leadMatch[1].trim();
  }
  return normalized.split(',')[0] ?? '';
}

function parsePrintedPower(raw?: string): number | null {
  if (!raw) return null;
  const n = parseInt(raw, 10);
  return Number.isNaN(n) ? null : n;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function spawnTokensWithEtb(
  state: GameState,
  spec: {
    controllerId: string;
    count: number;
    name: string;
    power: number;
    toughness: number;
    colors: ManaColor[];
    typeLine: string;
    keywords?: string[];
    tapped?: boolean;
    initialCounters?: Record<string, number>;
  },
  events: string[]
): { finalCount: number; createdIds: string[] } {
  const isCreatureToken = spec.typeLine.toLowerCase().includes('creature');
  const isArtifactToken = spec.typeLine.toLowerCase().includes('artifact');
  const tokRep = applyTokenReplacements(state, spec.controllerId, spec.count, {
    isCreatureToken,
    isArtifactToken,
    tokenName: spec.name,
    tokenTypeLine: spec.typeLine,
  });
  const createdEntries: Array<{ id: string; controllerId: string }> = [];

  const esixCopy = tokRep.replaceWithCopyOf;
  for (let i = 0; i < tokRep.finalCount; i++) {
    const tokenId = nextDeterministicTokenId(state, i);
    const tokInst = createTokenCardInstance({
      instanceId: tokenId,
      controllerId: spec.controllerId,
      name: esixCopy ? esixCopy.name : spec.name,
      power: esixCopy ? esixCopy.power : spec.power,
      toughness: esixCopy ? esixCopy.toughness : spec.toughness,
      colors: esixCopy ? esixCopy.colors : spec.colors,
      typeLine: esixCopy ? esixCopy.typeLine : spec.typeLine,
      keywords: esixCopy ? esixCopy.keywords : spec.keywords,
      oracleText: esixCopy ? esixCopy.oracleText : undefined,
      tapped: spec.tapped,
      turnNumber: state.turnNumber,
    });
    state.cards[tokenId] = tokInst;
    state.zones.battlefield.push(tokenId);
    if (spec.initialCounters) {
      for (const [cType, amt] of Object.entries(spec.initialCounters)) {
        if (amt <= 0) continue;
        const cRep = applyCounterReplacements(state, tokenId, cType, amt, 'etb', {
          actingPlayerId: spec.controllerId,
        });
        if (cRep.finalAmount > 0) {
          tokInst.counters[cType] = (tokInst.counters[cType] ?? 0) + cRep.finalAmount;
        }
      }
    }
    createdEntries.push({ id: tokenId, controllerId: spec.controllerId });
  }
  if (tokRep.finalCount > 0) {
    recordTokensCreatedThisTurn(state, spec.controllerId, tokRep.finalCount);
  }

  if (tokRep.extraTokens && tokRep.extraTokens.length > 0) {
    let extraSalt = tokRep.finalCount + 1;
    for (const extra of tokRep.extraTokens) {
      for (let j = 0; j < extra.count; j++) {
        const extraId = nextDeterministicTokenId(state, extraSalt++);
        state.cards[extraId] = createTokenCardInstance({
          instanceId: extraId,
          controllerId: extra.controllerId,
          name: extra.name,
          power: extra.power,
          toughness: extra.toughness,
          colors: extra.colors,
          typeLine: extra.typeLine,
          keywords: extra.keywords,
          turnNumber: state.turnNumber,
        });
        state.zones.battlefield.push(extraId);
        createdEntries.push({ id: extraId, controllerId: extra.controllerId });
      }
      if (extra.count > 0) {
        recordTokensCreatedThisTurn(state, extra.controllerId, extra.count);
      }
    }
  }

  // CR 603.6a: Fire ETB triggers AFTER all simultaneous tokens have entered the battlefield
  for (const entry of createdEntries) {
    fireTriggers(
      state,
      'etb',
      { sourceInstanceId: entry.id, actorPlayerId: entry.controllerId },
      events
    );
  }

  return {
    finalCount: tokRep.finalCount,
    createdIds: createdEntries.map((e) => e.id),
  };
}

/**
 * Apply No Mercy ("Whenever a creature deals damage to you, destroy it.") and
 * Dissipation Field ("Whenever a permanent deals damage to you, return it to its owner's hand.")
 * independently (no `else if` so Indestructible creatures still bounce to Dissipation Field!),
 * respecting Layer 6 ability removal, face-down, and phasing.
 * Returns true if any permanent was destroyed or moved.
 */
export function applyNoMercyAndDissipationField(
  state: GameState,
  sourceInstanceId: string | null | undefined,
  damagedPlayerId: string,
  events: string[]
): boolean {
  if (!sourceInstanceId) return false;
  const srcPerm = state.cards[sourceInstanceId];
  if (!srcPerm || srcPerm.zone !== 'battlefield' || isPhasedOut(srcPerm)) return false;

  const hasCandidate = state.zones.battlefield.some((id) => {
    const p = state.cards[id];
    if (!p || isPhasedOut(p) || p.faceDown || p.controllerId !== damagedPlayerId) return false;
    const n = p.card.name.trim().toLowerCase();
    return n === 'no mercy' || n === 'dissipation field';
  });
  if (!hasCandidate) return false;

  const layerMap =
    hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;
  let hasNoMercy = false;
  let hasDissipation = false;
  for (const id of state.zones.battlefield) {
    const p = state.cards[id];
    if (!p || isPhasedOut(p) || p.faceDown || p.controllerId !== damagedPlayerId) continue;
    if (layerMap?.[id]?.abilitiesRemoved) continue;
    const n = (layerMap?.[id]?.activeName ?? p.card.name).trim().toLowerCase();
    if (n === 'no mercy') hasNoMercy = true;
    if (n === 'dissipation field') hasDissipation = true;
  }
  if (!hasNoMercy && !hasDissipation) return false;

  let changed = false;
  const srcIsCrea = layerMap?.[srcPerm.instanceId]
    ? layerMap[srcPerm.instanceId].isCreature
    : isActiveCreature(srcPerm, state.turnNumber);

  if (hasNoMercy && srcIsCrea && srcPerm.zone === 'battlefield') {
    const kws = getEffectiveKeywords(state, srcPerm.instanceId, layerMap);
    if (
      !hasKeyword(kws, 'indestructible') &&
      !tryApplyUmbraArmor(
        state,
        srcPerm.instanceId,
        events,
        (deadId, deadCtrl, prevFace) =>
          fireTriggers(
            state,
            'dies',
            {
              sourceInstanceId: deadId,
              actorPlayerId: deadCtrl,
              previousActiveFaceIndex: prevFace,
              destroyedByPlayerId: damagedPlayerId,
            },
            events
          ),
        layerMap
      )
    ) {
      moveCardToZone(state, srcPerm.instanceId, 'graveyard', {
        events,
        onDied: (deadId, deadCtrl, prevFace) =>
          fireTriggers(
            state,
            'dies',
            {
              sourceInstanceId: deadId,
              actorPlayerId: deadCtrl,
              previousActiveFaceIndex: prevFace,
              destroyedByPlayerId: damagedPlayerId,
            },
            events
          ),
      });
      events.push(`No Mercy destroys ${srcPerm.card.name}.`);
      changed = true;
    }
  }

  // Evaluate Dissipation Field INDEPENDENTLY (never `else if`!) so indestructible creatures or noncreature permanents still bounce!
  if (hasDissipation && srcPerm.zone === 'battlefield') {
    moveCardToZone(state, srcPerm.instanceId, 'hand', { events });
    events.push(`Dissipation Field returns ${srcPerm.card.name} to its owner's hand.`);
    changed = true;
  }

  return changed;
}

type LazyLayerMapGetter = () => Record<string, ComputedCardCharacteristics> | null;

const tribeWordRegexCache = new Map<string, RegExp>();
function getTribeWordRegex(tribe: string): RegExp {
  let re = tribeWordRegexCache.get(tribe);
  if (!re) {
    re = new RegExp(`\\b${escapeRegExp(tribe)}\\b`, 'i');
    if (tribeWordRegexCache.size > 1024) tribeWordRegexCache.clear();
    tribeWordRegexCache.set(tribe, re);
  }
  return re;
}

// CR 702.73a: Changeling grants ALL CREATURE TYPES only — never artifact, enchantment, land, or spell subtypes!
const NON_CREATURE_SUBTYPES = new Set<string>([
  'food', 'clue', 'treasure', 'blood', 'map', 'shard', 'powerstone', 'junk', 'gold', 'incubator',
  'vehicle', 'equipment', 'fortification', 'aura', 'saga', 'shrine', 'curse', 'class', 'case',
  'room', 'background', 'forest', 'plains', 'island', 'swamp', 'mountain', 'desert', 'gate',
  'cave', 'locus', 'lair', 'sphere', 'town', 'mine', 'tower', 'power-plant', 'urza', 'siege',
  'adventure', 'arcane', 'lesson', 'trap', 'omen', 'attraction', 'contraption', 'role', 'bobblehead',
]);

function cardHasSubtypeOrChangeling(
  state: GameState,
  inst: CardInstance,
  rawTribe: string,
  getLayerMap?: LazyLayerMapGetter
): boolean {
  const rawParts = rawTribe
    .split(/\||\s+or\s+/i)
    .map((p) => p.trim().toLowerCase().replace(/_/g, ' '))
    .filter(Boolean);
  // CR 700.12: Outlaws are Assassins, Mercenaries, Pirates, Rogues, and Warlocks
  const parts: string[] = [];
  for (const p of rawParts) {
    if (p === 'outlaw' || p === 'outlaws') {
      parts.push('assassin', 'mercenary', 'pirate', 'rogue', 'warlock');
    } else {
      parts.push(p);
    }
  }
  if (parts.length === 0) return false;

  const layerMap = getLayerMap ? getLayerMap() : undefined;
  const layerEntry = layerMap?.[inst.instanceId];

  if (layerEntry) {
    if (layerEntry.subtypes.length > 0) {
      const lowerLayerSubs = layerEntry.subtypes.map((s) => s.toLowerCase());
      if (parts.some((p) => lowerLayerSubs.includes(p))) {
        return true;
      }
    }
  } else if (!inst.faceDown) {
    const tl = getActiveFaceTypeLine(inst);
    for (let i = 0; i < parts.length; i++) {
      if (getTribeWordRegex(parts[i]).test(tl)) {
        return true;
      }
    }
  }

  // Check per-instance granted subtypes (e.g. Excava's reanimated Spirit, Coercive Recruiter Pirate)
  const notes = inst.notes;
  if (notes && notes.includes('__granted_subtypes:')) {
    for (const seg of notes.split(' | ')) {
      const trimmed = seg.trim();
      if (!trimmed.startsWith('__granted_subtypes:')) continue;
      const subs = trimmed
        .slice('__granted_subtypes:'.length)
        .split(',')
        .map((s) => s.trim().toLowerCase());
      if (parts.some((p) => subs.includes(p))) {
        return true;
      }
    }
  }

  // CR 702.73a: Changeling & Maskwood Nexus grant ONLY creature types (never Food, Clue, Treasure, Forest, Aura, Equipment, etc.!)
  const hasAnyCreatureSubtypeTarget = parts.some((p) => !NON_CREATURE_SUBTYPES.has(p));
  if (!hasAnyCreatureSubtypeTarget) {
    return false;
  }

  // CR 613.3: Check whether a Layer-4 subtype-setting effect (Lignify, Kenrith's Transformation, Song of the Dryads,
  // Darksteel Mutation, Imprisoned in the Moon, Polymorphist's Jest) overwrote this permanent's creature types —
  // distinct from Layer-6-only ability removal (Humility / Dress Down), which does NOT overwrite Changeling in Layer 4!
  // NOTE: Do NOT rely on `layerEntry.appliedEffects`, which is empty unless `evaluateContinuousEffects` ran with `recordLog: true`!
  let subtypeOverwrittenInLayer4 = false;
  if (inst.zone === 'battlefield' && !inst.faceDown) {
    if (inst.notes && inst.notes.includes(`__polymorphists_jest_turn:${state.turnNumber}`)) {
      subtypeOverwrittenInLayer4 = true;
    } else {
      for (const bfId of state.zones.battlefield) {
        const aura = state.cards[bfId];
        if (!aura || aura.attachedTo !== inst.instanceId || isPhasedOut(aura) || aura.faceDown) continue;
        if (layerMap?.[bfId]?.abilitiesRemoved) continue;
        const aLow = aura.card.name.trim().toLowerCase();
        if (
          aLow === 'lignify' ||
          aLow === "kenrith's transformation" ||
          aLow === 'song of the dryads' ||
          aLow === 'darksteel mutation' ||
          aLow === 'imprisoned in the moon'
        ) {
          subtypeOverwrittenInLayer4 = true;
          break;
        }
      }
    }
  }

  // CR 702.73a: Changeling applies in ALL zones and on non-creature Kindred cards (e.g. Firdoch Core), unless face-down
  // OR overwritten by a Layer-4 subtype-setting effect!
  if (
    !inst.faceDown &&
    !subtypeOverwrittenInLayer4 &&
    hasPrintedChangeling(inst.card)
  ) {
    return true;
  }
  if (!subtypeOverwrittenInLayer4) {
    const kws = getEffectiveKeywords(state, inst.instanceId, layerMap);
    if (hasKeyword(kws, 'changeling')) {
      return true;
    }
  }

  // Maskwood Nexus: "Creatures you control are every creature type. The same is true for creature spells you control
  // and creature cards you own that aren't on the battlefield."
  const isEffectiveCreature = layerEntry
    ? layerEntry.cardTypes.includes('Creature')
    : inst.faceDown && inst.zone === 'battlefield'
    ? true
    : isCreature(inst.card);
  if (isEffectiveCreature) {
    const relevantController =
      inst.zone === 'battlefield' || inst.zone === 'stack' ? inst.controllerId : inst.ownerId;
    for (const bfId of state.zones.battlefield) {
      const bfInst = state.cards[bfId];
      if (!bfInst || isPhasedOut(bfInst) || bfInst.faceDown || bfInst.controllerId !== relevantController) continue;
      if (bfInst.card.name.trim().toLowerCase() !== 'maskwood nexus') continue;
      if (layerMap?.[bfId]?.abilitiesRemoved) continue;
      return true;
    }
  }

  return false;
}

function isModifiedCreature(state: GameState, inst: CardInstance): boolean {
  if (!isCreature(inst.card)) return false;
  if (Object.entries(inst.counters).some(([k, v]) => !k.startsWith('__') && v > 0)) return true;
  for (const id of state.zones.battlefield) {
    const att = state.cards[id];
    if (!att || isPhasedOut(att) || att.attachedTo !== inst.instanceId) continue;
    if (att.card.typeLine.toLowerCase().includes('equipment')) return true;
    if (isAura(att.card) && att.controllerId === inst.controllerId) return true;
  }
  return false;
}

type ParsedTriggerHeader = ReturnType<typeof parseTriggerHeader> | ReturnType<typeof parseV4TriggerHeader>;

const parsedTriggerHeaderCache = new Map<string, ParsedTriggerHeader>();
const effectiveTriggerEventsCache = new Map<string, ExtendedTriggerCondition[]>();
const cardTriggerEventSetCache = new Map<string, Set<ExtendedTriggerCondition>>();
const EMPTY_EVENT_SET = new Set<ExtendedTriggerCondition>();

function getParsedTriggerHeader(card: CardData, description: string): ParsedTriggerHeader {
  const key = `${card.name}::${description}`;
  if (parsedTriggerHeaderCache.has(key)) {
    return parsedTriggerHeaderCache.get(key) ?? null;
  }
  const headerPart = extractTriggerHeaderPart(description, card.name);
  const hdr = parseTriggerHeader(headerPart, card) ?? parseV4TriggerHeader(headerPart, card);
  if (parsedTriggerHeaderCache.size > 4000) parsedTriggerHeaderCache.clear();
  parsedTriggerHeaderCache.set(key, hdr);
  return hdr;
}

interface WeakTriggerEventSetEntry {
  name: string;
  typeLine: string;
  oracleText: string | undefined;
  producedMana: readonly string[] | undefined;
  events: Set<ExtendedTriggerCondition>;
}

const weakCardTriggerEventSetCache = new WeakMap<CardData, WeakTriggerEventSetEntry>();

function getCardTriggerEventSet(card: CardData): Set<ExtendedTriggerCondition> {
  if (!card.oracleText && card.typeLine.includes('Basic Land')) return EMPTY_EVENT_SET;
  const weakHit = weakCardTriggerEventSetCache.get(card);
  if (
    weakHit &&
    weakHit.name === card.name &&
    weakHit.typeLine === card.typeLine &&
    weakHit.oracleText === card.oracleText &&
    weakHit.producedMana === card.producedMana
  ) {
    return weakHit.events;
  }
  const key = `${card.id}::${card.name}::${card.oracleText ?? ''}`;
  const cached = cardTriggerEventSetCache.get(key);
  if (cached) {
    weakCardTriggerEventSetCache.set(card, {
      name: card.name,
      typeLine: card.typeLine,
      oracleText: card.oracleText,
      producedMana: card.producedMana,
      events: cached,
    });
    return cached;
  }
  const compiled = compileCard(card);
  let set: Set<ExtendedTriggerCondition> | null = null;
  for (const eff of compiled.effects) {
    if (eff.timing !== 'triggered') continue;
    for (const ev of resolveEffectiveTriggerEvents(eff, card, compiled.effects)) {
      if (!set) set = new Set<ExtendedTriggerCondition>();
      set.add(ev);
    }
  }
  const result = set ?? EMPTY_EVENT_SET;
  if (cardTriggerEventSetCache.size > 4000) cardTriggerEventSetCache.clear();
  cardTriggerEventSetCache.set(key, result);
  weakCardTriggerEventSetCache.set(card, {
    name: card.name,
    typeLine: card.typeLine,
    oracleText: card.oracleText,
    producedMana: card.producedMana,
    events: result,
  });
  return result;
}

/**
 * Determine which runtime trigger lifecycle events an effect actually listens to,
 * reconciling legacy staple `trigger` tags (`upkeep` on draw-step/main-phase triggers,
 * `attacks` on beginning-of-combat triggers, `cast_spell` on Guardian Project / Baral,
 * `draw_card` on Waste Not, and dual `etb`+`attacks` triggers).
 */
function resolveEffectiveTriggerEvents(
  eff: CompiledCardEffect,
  card: CardData,
  allEffects?: CompiledCardEffect[]
): ExtendedTriggerCondition[] {
  if (eff.timing !== 'triggered') return [];
  const hasSiblingEtb = Boolean(allEffects?.some((e) => e !== eff && e.timing === 'triggered' && e.trigger === 'etb'));
  const hasSiblingAtk = Boolean(allEffects?.some((e) => e !== eff && e.timing === 'triggered' && e.trigger === 'attacks'));
  const cacheKey = `${card.name}::${eff.id}::${eff.trigger ?? ''}::${hasSiblingEtb ? 1 : 0}${hasSiblingAtk ? 1 : 0}::${eff.description}`;
  const cached = effectiveTriggerEventsCache.get(cacheKey);
  if (cached) return cached;

  const compute = (): ExtendedTriggerCondition[] => {
    const descLower = (eff.description ?? '').toLowerCase();
    const idLower = eff.id.toLowerCase();

    // Dual ETB + Attacks triggers (single compiled effect like `ext_trig:self_etb_or_attacks:` or `t5_kindred_discovery_etb`);
    // if the card ALREADY declares separate sibling `etb` and `attacks` effects (e.g. Nadaar), keep each on its own trigger!
    if (
      idLower.includes('self_etb_or_attacks') ||
      /\benters(?:\s+the\s+battlefield)?\s+or\s+attacks\b/.test(descLower)
    ) {
      if (eff.trigger === 'etb' && hasSiblingAtk) return ['etb'];
      if (eff.trigger === 'attacks' && hasSiblingEtb) return ['attacks'];
      return ['etb', 'attacks'];
    }

    // Baral triggers ONLY on countering a spell (`context.counteredSpell: true`), NEVER on normal spell casts
    if (idLower === 't5_baral_loot') {
      return ['cast_spell'];
    }
    if (/\bcounters?\s+a\s+spell\b/.test(descLower)) {
      return [];
    }

    // Guardian Project triggers when a nontoken creature ENTERS, not on cast
    if (idLower === 'guardian_project_trigger') {
      return ['etb'];
    }

    // Waste Not triggers on opponent discard, NEVER on draw_card
    if (
      idLower === 't2k_waste_not_trig' ||
      /^whenever\s+(?:an\s+opponent|a\s+player|you)\s+discards?\b/.test(descLower)
    ) {
      return ['discard'];
    }

    // Main phase triggers (e.g. Black Market, v4_your_first_main / v4_your_postcombat_main)
    if (
      idLower.includes('v4_your_first_main') ||
      /\bat\s+(?:the\s+beginning\s+of\s+)?your\s+(?:first|precombat)\s+main\s+phase\b/.test(descLower)
    ) {
      return ['precombat_main'];
    }
    if (
      idLower.includes('v4_your_postcombat_main') ||
      /\bat\s+(?:the\s+beginning\s+of\s+)?your\s+postcombat\s+main\s+phase\b/.test(descLower)
    ) {
      return ['postcombat_main'];
    }

    // Draw step triggers (Kami of the Crescent Moon, Howling Mine, Font of Mythos, Nekusar, Sylvan Library)
    if (
      idLower.includes('draw_step') ||
      /\bat\s+the\s+beginning\s+of\s+(?:your|each\s+player's|each\s+opponent's)\s+draw\s+step\b/.test(descLower)
    ) {
      return ['draw_step'];
    }

    // Beginning of combat triggers (Helm of the Host, Unnatural Growth, Luminarch Aspirant, Eshki)
    if (
      idLower === 't5_helm_of_the_host_combat' ||
      idLower === 't5_unnatural_growth_combat' ||
      /\bat\s+the\s+beginning\s+of\s+(?:each\s+|your\s+)?combat\b/.test(descLower)
    ) {
      return ['beginning_of_combat'];
    }

    // Mangara: `t5_mangara_attacked` handles attacks and `t5_mangara_draw` handles 2nd spell cast
    if (idLower === 't5_mangara_draw') {
      return hasSiblingAtk ? ['cast_spell'] : ['attacks', 'cast_spell'];
    }

    if (eff.trigger) {
      return [eff.trigger];
    }

    // Fallback for compiled triggers whose `trigger` field was omitted
    const hdr = getParsedTriggerHeader(card, eff.description);
    if (hdr?.baseTrigger) return [hdr.baseTrigger];
    if (hdr?.kind === 'v4_your_first_main') return ['precombat_main'];
    if (hdr?.kind === 'v4_your_postcombat_main') return ['postcombat_main'];
    return [];
  };

  const out = compute();
  if (effectiveTriggerEventsCache.size > 4000) effectiveTriggerEventsCache.clear();
  effectiveTriggerEventsCache.set(cacheKey, out);
  return out;
}

/** Track once-per-attack-declaration batching for "Whenever you attack" / "Whenever one or more ... attack". */
function claimAttackBatchOnce(state: GameState, perm: CardInstance, effId: string): boolean {
  const live = state.cards[perm.instanceId] ?? perm;
  const key = `atk_batch_${effId.replace(/[^a-z0-9_]/gi, '')}`;
  const stamp = `${state.turnNumber}@${state.actionSequence}`;
  if (getInternalTagValue(live, key) === stamp) {
    return false;
  }
  setInternalTag(live, key, stamp);
  return true;
}

/**
 * Shared mana-spent check for `cast_spell` triggers like Vexing Bauble, Boromir, Warden of the Tower,
 * Lavinia, Azorius Renegade, Roiling Vortex, and Void Mirror.
 * Returns `false` if the trigger requires 0 mana (or 0 colored mana) spent and mana WAS spent!
 */
function matchesCastManaSpentGate(
  spell: CardInstance,
  context: TriggerContext,
  textLower: string
): boolean {
  const requiresNoMana =
    /\bif\s+no\s+mana\s+was\s+spent\b|\bwith\s+no\s+mana\s+spent\b|\bno\s+mana\s+was\s+spent\s+to\s+cast\b/.test(
      textLower
    );
  if (requiresNoMana) {
    let spent: number;
    if (context.manaSpent !== undefined) {
      spent = context.manaSpent;
    } else {
      const rawTag = getInternalTagValue(spell, 'cast_mana_spent');
      if (rawTag !== null) {
        const parsed = parseInt(rawTag, 10);
        spent = Number.isNaN(parsed) ? (spell.card.cmc > 0 ? spell.card.cmc : 0) : parsed;
      } else {
        spent = spell.card.cmc > 0 ? spell.card.cmc : 0;
      }
    }
    if (spent !== 0) return false;
  }

  const requiresNoColoredMana =
    /\bif\s+no\s+colored\s+mana\s+was\s+spent\b|\bwith\s+no\s+colored\s+mana\s+(?:was\s+)?spent\b/.test(
      textLower
    );
  if (requiresNoColoredMana) {
    const rawColors = getInternalTagValue(spell, 'cast_colors_spent');
    if (rawColors !== null) {
      const parsed = parseInt(rawColors, 10);
      if (!Number.isNaN(parsed) && parsed !== 0) return false;
    } else if (spell.card.colors.length > 0 && (context.manaSpent ?? spell.card.cmc) > 0) {
      return false;
    }
  }

  return true;
}

/** Shared counter-type and target filter for `counters_put` triggers (Shalai and Hallar, Hapatra, Wildwood Scourge, Enduring Scalelord, etc.). */
function matchesCounterPutFilter(
  state: GameState,
  perm: CardInstance,
  rawText: string,
  context: TriggerContext,
  scopeIsOwn: boolean,
  scopeIsOpp: boolean,
  getLayerMap?: LazyLayerMapGetter
): boolean {
  const hdr = extractTriggerHeaderPart(rawText, perm.card.name).toLowerCase();
  const text = hdr || rawText.toLowerCase();
  const targetPerm = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;

  if (scopeIsOwn && context.actorPlayerId !== perm.controllerId) return false;
  if (scopeIsOpp && context.actorPlayerId === perm.controllerId) return false;
  if (/\byou\s+put\b/.test(text) && context.actorPlayerId !== perm.controllerId) return false;

  // Enforce explicit counter type filter (`+1/+1`, `-1/-1`, `loyalty`, `stun`, `charge`, `oil`, `shield`, `time`, `lore`)
  const explicitCounterMatch = text.match(/(\+1\/\+1|-1\/-1|\bloyalty|\bstun|\bcharge|\boil|\bshield|\btime|\blore)\s+counters?/i);
  if (explicitCounterMatch) {
    const expected = explicitCounterMatch[1].trim().toLowerCase();
    const actual = (context.counterType ?? '').trim().toLowerCase();
    if (!actual || actual !== expected) return false;
  }

  const isSelfTarget = context.sourceInstanceId === perm.instanceId;
  const allowsSelfAndOther =
    /\b(?:~|this\s+creature|this\s+permanent)\s+(?:or|and\/or)\s+(?:another|one\s+or\s+more\s+other)\b/.test(text);
  const excludesSelf = !allowsSelfAndOther && /\banother\b|\bother\b/.test(text);
  if (excludesSelf && isSelfTarget) return false;

  const permNameLow = perm.card.name.trim().toLowerCase();
  const permShortLow = permNameLow.includes(',') ? permNameLow.split(',')[0].trim() : '';
  if (
    !allowsSelfAndOther &&
    !excludesSelf &&
    (/\bon\s+(?:~(?![a-z0-9_])|(?:this\s+creature|this\s+permanent|it)\b)/.test(text) ||
      (permNameLow.length >= 3 && text.includes(`on ${permNameLow}`)) ||
      (permShortLow.length >= 3 && text.includes(`on ${permShortLow}`)))
  ) {
    return isSelfTarget;
  }

  if (!targetPerm) return false;

  const lm = getLayerMap ? getLayerMap() : null;
  const targetChars = lm?.[targetPerm.instanceId];
  const targetIsCrea = targetChars ? targetChars.isCreature : isActiveCreature(targetPerm, state.turnNumber);
  const targetIsArt = targetChars ? targetChars.isArtifact : (!targetPerm.faceDown && isArtifact(targetPerm.card));
  const targetIsEnch = targetChars ? targetChars.isEnchantment : (!targetPerm.faceDown && isEnchantment(targetPerm.card));
  const targetIsLand = targetChars ? targetChars.isLand : (!targetPerm.faceDown && isLand(targetPerm.card));

  // Strictly enforce ALL negated qualifiers (`non-Hydra`, `non-Human`, `non-Elf`, `nontoken`, `nonlegendary`, etc.)
  // using Layer-4/5 aware subtype, supertype, and color checking!
  const targetColors = targetChars?.colors ?? (targetPerm.faceDown ? [] : targetPerm.card.colors);
  const targetIsLeg = targetChars
    ? targetChars.supertypes.includes('Legendary')
    : !targetPerm.faceDown && isActiveLegendary(targetPerm);
  const nonMatches = text.matchAll(/\bnon-?([a-z]+)\b/g);
  for (const m of nonMatches) {
    const excluded = m[1].toLowerCase();
    if (excluded === 'token') {
      if (targetPerm.isToken) return false;
    } else if (excluded === 'legendary') {
      if (targetIsLeg) return false;
    } else if (excluded === 'creature') {
      if (targetIsCrea) return false;
    } else if (excluded === 'artifact') {
      if (targetIsArt) return false;
    } else if (excluded === 'enchantment') {
      if (targetIsEnch) return false;
    } else if (excluded === 'land') {
      if (targetIsLand) return false;
    } else if (excluded === 'white') {
      if (targetColors.includes('W')) return false;
    } else if (excluded === 'blue') {
      if (targetColors.includes('U')) return false;
    } else if (excluded === 'black') {
      if (targetColors.includes('B')) return false;
    } else if (excluded === 'red') {
      if (targetColors.includes('R')) return false;
    } else if (excluded === 'green') {
      if (targetColors.includes('G')) return false;
    } else if (excluded.length >= 2) {
      if (cardHasSubtypeOrChangeling(state, targetPerm, excluded, getLayerMap)) return false;
    }
  }

  // Enforce controller qualifier
  if (/\b(?:an\s+opponent\s+controls|opponents?\s+control)\b/.test(text)) {
    if (targetPerm.controllerId === perm.controllerId) return false;
  } else if (/\byou\s+control\b/.test(text)) {
    if (targetPerm.controllerId !== perm.controllerId) return false;
  }

  // Enforce positive subtype filters (e.g. "on a Hydra", "on another Elf you control")
  const posSubs = extractTriggerSubtypesFromHeader(text);
  if (posSubs.length > 0 && !posSubs.some((sub) => cardHasSubtypeOrChangeling(state, targetPerm, sub, getLayerMap))) {
    return false;
  }

  // Enforce card-type qualifier (creature / artifact / enchantment / permanent)
  const textWithoutNons = text.replace(/\bnon-?[a-z]+\b/g, ' ');
  if (/\bcreatures?\b/.test(textWithoutNons)) {
    return targetIsCrea;
  }
  if (/\bartifacts?\b/.test(textWithoutNons) && !/\bpermanents?\b/.test(textWithoutNons)) {
    return targetIsArt;
  }
  if (/\benchantments?\b/.test(textWithoutNons) && !/\bpermanents?\b/.test(textWithoutNons)) {
    return targetIsEnch;
  }
  if (/\bpermanents?\b/.test(textWithoutNons) || posSubs.length > 0) {
    return true;
  }

  // Fail closed: never match self if excluded, otherwise only match self when no broader permanent noun existed
  return !excludesSelf && isSelfTarget;
}

/** Extract creature/permanent subtype list from a card's type line (for Volo unique-type check & tribal triggers). */
function getCardSubtypesLower(card: CardData): string[] {
  const idx = card.typeLine.indexOf('—');
  const dashIdx = idx >= 0 ? idx : card.typeLine.indexOf(' - ');
  if (dashIdx < 0) return [];
  return card.typeLine
    .slice(dashIdx + 1)
    .toLowerCase()
    .split(/[\s/]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2 && s !== '-' && s !== '//');
}

const KNOWN_TRIGGER_SUBTYPES = [
  'faerie', 'insect', 'cat', 'cleric', 'elf', 'goblin', 'zombie', 'vampire', 'angel', 'dragon',
  'wizard', 'soldier', 'knight', 'spirit', 'human', 'warrior', 'saproling', 'squirrel', 'sliver',
  'rat', 'ally', 'demon', 'beast', 'bird', 'merfolk', 'rogue', 'shaman', 'druid', 'elemental',
  'dinosaur', 'pirate', 'samurai', 'ninja', 'assassin', 'eldrazi', 'phyrexian', 'noble', 'outlaw',
  'wolf', 'werewolf', 'fungus', 'treefolk', 'plant', 'hydra', 'sphinx', 'leviathan', 'kraken',
  'serpent', 'octopus', 'shark', 'dog', 'fox', 'mouse', 'rabbit', 'otter', 'frog', 'lizard',
  'bat', 'raccoon', 'horse', 'unicorn', 'pegasus', 'mount', 'vehicle', 'clue', 'food',
  'treasure', 'blood', 'map', 'shard', 'powerstone', 'saga', 'shrine', 'aura', 'equipment',
  'dwarf', 'devil', 'mutant', 'spider', 'god', 'villain', 'lesson', 'klingon', 'hero', 'mercenary',
  'warlock', 'archer', 'artificer', 'rebel', 'giant', 'orc', 'kithkin', 'bear', 'pest', 'avatar',
  'construct', 'golem', 'minotaur', 'centaur', 'rhino', 'elephant', 'ox', 'boar', 'turtle', 'crab',
  'drake', 'phoenix', 'imp', 'horror', 'ooze', 'skeleton', 'gorgon', 'troll', 'ogre', 'kobold',
  'wurm', 'monk', 'advisor', 'bard', 'citizen', 'detective', 'scout', 'ranger', 'berserker',
  'barbarian', 'minion', 'pilot', 'robot', 'alien', 'spacecraft', 'town', 'gate', 'desert',
  'forest', 'island', 'plains', 'swamp', 'mountain', 'adventure', 'arcane', 'fish', 'snail',
  'monkey', 'ape', 'sloth', 'hamster', 'vulcan', 'doctor', 'tyranid', 'necron', 'astartes',
  'leech', 'slug', 'worm',
] as const;

const IRREGULAR_SUBTYPE_PLURALS: Record<string, string> = {
  elf: 'elves',
  wolf: 'wolves',
  werewolf: 'werewolves',
  dwarf: 'dwarves',
  mouse: 'mice',
  fungus: 'fungi',
  sphinx: 'sphinxes',
  fox: 'foxes',
  octopus: 'octopuses',
  hero: 'heroes',
  phoenix: 'phoenixes',
  ox: 'oxen',
  merfolk: 'merfolk',
  fish: 'fish',
  plains: 'plains',
  kithkin: 'kithkin',
  eldrazi: 'eldrazi',
  samurai: 'samurai',
  ninja: 'ninjas',
};

function extractTriggerSubtypesFromHeader(headerLower: string): string[] {
  const cleaned = headerLower.replace(/\bnon-?[a-z]+\b/g, ' ');
  const found: string[] = [];
  for (const sub of KNOWN_TRIGGER_SUBTYPES) {
    const plural =
      IRREGULAR_SUBTYPE_PLURALS[sub] ??
      (sub.endsWith('y') && !/[aeiou]y$/.test(sub) ? `${sub.slice(0, -1)}ies` : `${sub}s`);
    const re = new RegExp(`\\b(?:${sub}|${plural})\\b`, 'i');
    if (re.test(cleaned)) {
      found.push(sub);
    }
  }
  return found;
}

/**
 * Shared attack-trigger qualifier filter enforcing power thresholds, total-power thresholds,
 * Ferocious ("while you control a creature with power N or greater"), and subtype filters.
 */
function checkAttackQualifiers(
  state: GameState,
  perm: CardInstance,
  attacker: CardInstance,
  hdrLower: string,
  getLayerMap?: LazyLayerMapGetter
): boolean {
  const lMap = getLayerMap ? getLayerMap() : undefined;

  // CR 702.171: "while saddled" attack triggers (e.g. Calamity, Galloping Inferno, Ornery Tumblewagg)
  if (/\bwhile\s+saddled\b/.test(hdrLower)) {
    const saddleTarget = attacker.instanceId === perm.instanceId ? perm : attacker;
    if (getInternalTagValue(saddleTarget, 'saddled_turn') !== String(state.turnNumber)) {
      return false;
    }
  }

  // "while you control a creature with power N or greater" (Ferocious!)
  const whileCtrlPow = hdrLower.match(
    /\bwhile\s+you\s+control\s+a\s+creature\s+with\s+power\s+(\d+)\s+or\s+greater\b/
  );
  if (whileCtrlPow) {
    const minPow = parseInt(whileCtrlPow[1], 10);
    const hasQualifying = state.zones.battlefield.some((id) => {
      const c = state.cards[id];
      if (!c || isPhasedOut(c) || c.controllerId !== perm.controllerId || !isActiveCreature(c, state.turnNumber)) {
        return false;
      }
      return (getEffectivePowerToughness(state, id, lMap)?.power ?? 0) >= minPow;
    });
    if (!hasQualifying) return false;
  }

  // "while creatures you control have total power N or greater" (e.g. Tactical Officer)
  const whileTotalPow = hdrLower.match(
    /\bwhile\s+creatures\s+you\s+control\s+have\s+total\s+power\s+(\d+)\s+or\s+greater\b/
  );
  if (whileTotalPow) {
    const minTotal = parseInt(whileTotalPow[1], 10);
    let total = 0;
    for (const id of state.zones.battlefield) {
      const c = state.cards[id];
      if (!c || isPhasedOut(c) || c.controllerId !== perm.controllerId || !isActiveCreature(c, state.turnNumber)) {
        continue;
      }
      total += Math.max(0, getEffectivePowerToughness(state, id, lMap)?.power ?? 0);
    }
    if (total < minTotal) return false;
  }

  // "with creatures with total power N or greater" (e.g. Desert Were-Worm)
  const atkTotalPow = hdrLower.match(/\bwith\s+total\s+power\s+(\d+)\s+or\s+greater\b/);
  if (atkTotalPow && !whileTotalPow) {
    const minTotal = parseInt(atkTotalPow[1], 10);
    const atkIds =
      state.combat.attackers.length > 0
        ? state.combat.attackers.map((a) => a.attackerId)
        : [attacker.instanceId];
    let total = 0;
    for (const aid of atkIds) {
      const ac = state.cards[aid];
      if (!ac || ac.controllerId !== attacker.controllerId) continue;
      total += Math.max(0, getEffectivePowerToughness(state, aid, lMap)?.power ?? 0);
    }
    if (total < minTotal) return false;
  }

  // Individual creature power threshold ("with power N or greater" / "with power N or less")
  if (!whileCtrlPow && !whileTotalPow && !atkTotalPow) {
    const powGte = hdrLower.match(/\bwith\s+power\s+(\d+)\s+or\s+greater\b/);
    if (powGte) {
      const minPow = parseInt(powGte[1], 10);
      const atkPow = getEffectivePowerToughness(state, attacker.instanceId, lMap)?.power ?? 0;
      if (atkPow < minPow) return false;
    }
    const powLte = hdrLower.match(/\bwith\s+power\s+(\d+)\s+or\s+less\b/);
    if (powLte) {
      const maxPow = parseInt(powLte[1], 10);
      const atkPow = getEffectivePowerToughness(state, attacker.instanceId, lMap)?.power ?? 99;
      if (atkPow > maxPow) return false;
    }
  }

  // "non-Human" check
  if (/\bnon-?human\b/.test(hdrLower) && cardHasSubtypeOrChangeling(state, attacker, 'human', getLayerMap)) {
    return false;
  }

  return true;
}

/** Track per-player draws seen this turn by `perm` and evaluate extra/2nd/3rd draw rules accurately. */
function checkPerTurnDrawTrigger(
  state: GameState,
  perm: CardInstance,
  actorPlayerId: string | undefined,
  mode: 'second' | 'third' | 'extra' | 'first_or_second',
  onlyDuringActorsTurn = false
): boolean {
  if (!actorPlayerId) return false;
  const activePlayer = state.players[state.activePlayerIndex];
  const isActorsTurn = activePlayer?.id === actorPlayerId;
  if (onlyDuringActorsTurn && !isActorsTurn) return false;

  const live = state.cards[perm.instanceId] ?? perm;
  const drawKey = `seen_draws_${actorPlayerId}_t${state.turnNumber}`;
  const nextCount = (parseInt(getInternalTagValue(live, drawKey) ?? '0', 10) || 0) + 1;
  setInternalTag(live, drawKey, String(nextCount));

  if (mode === 'extra') {
    // CR: "except the first one they draw in each of their draw steps"
    // On an opponent's own turn, their 1st draw is their draw-step draw (skip);
    // on ANY other player's turn, even their 1st draw is an extra draw (triggers)!
    return !(isActorsTurn && nextCount === 1);
  }
  if (mode === 'first_or_second') {
    return nextCount === 1 || nextCount === 2;
  }
  if (mode === 'third') {
    return nextCount === 3;
  }
  return nextCount === 2;
}

function checkColorFilter(card: CardData, filterLower: string): boolean {
  if (filterLower.includes('multicolored') && card.colors.length < 2) return false;
  if (filterLower.includes('colorless') && card.colors.length > 0) return false;
  if (/\bwhite\b/.test(filterLower) && !card.colors.includes('W')) return false;
  if (/\bblue\b/.test(filterLower) && !card.colors.includes('U')) return false;
  if (/\bblack\b/.test(filterLower) && !card.colors.includes('B')) return false;
  if (/\bred\b/.test(filterLower) && !card.colors.includes('R')) return false;
  if (/\bgreen\b/.test(filterLower) && !card.colors.includes('G')) return false;
  return true;
}

/**
 * Exhaustive, fail-closed matcher for Compiler v2/v4 trigger kinds (`ext_trig:<kind>:` and parsed v4 headers).
 * Strictly honors `actorScope` (`'you' | 'self' | 'opponent' | 'any'`), `excludeSelf`, `nontokenOnly`,
 * and exact spell/permanent card types — returns `false` on any unrecognized kind so triggers NEVER leak!
 */
function checkEtbStatQualifiers(
  state: GameState,
  entered: CardInstance,
  hdrLower: string,
  getLayerMap?: LazyLayerMapGetter
): boolean {
  const mvGte = hdrLower.match(/\b(?:mana\s+value|mv)\s*(?:>=\s*(\d+)|(\d+)\s*(?:\+|or\s+greater))\b/);
  if (mvGte && entered.card.cmc < parseInt(mvGte[1] ?? mvGte[2], 10)) return false;
  const mvLte = hdrLower.match(/\b(?:mana\s+value|mv)\s*(?:<=\s*(\d+)|(\d+)\s+or\s+less)\b/);
  if (mvLte && entered.card.cmc > parseInt(mvLte[1] ?? mvLte[2], 10)) return false;
  const powGte = hdrLower.match(/\bpower\s*(?:>=\s*(\d+)|(\d+)\s*(?:\+|or\s+greater))\b/);
  if (
    powGte &&
    (getEffectivePowerToughness(state, entered.instanceId, getLayerMap ? getLayerMap() : undefined)?.power ?? 0) <
      parseInt(powGte[1] ?? powGte[2], 10)
  ) {
    return false;
  }
  const powLte = hdrLower.match(/\bpower\s*(?:<=\s*(\d+)|(\d+)\s+or\s+less)\b/);
  if (
    powLte &&
    (getEffectivePowerToughness(state, entered.instanceId, getLayerMap ? getLayerMap() : undefined)?.power ?? 99) >
      parseInt(powLte[1] ?? powLte[2], 10)
  ) {
    return false;
  }
  return true;
}

function matchesTriggerByKind(
  state: GameState,
  perm: CardInstance,
  kind: string,
  hdr: {
    actorScope?: 'self' | 'you' | 'opponent' | 'any';
    subjectFilter?: string;
    excludeSelf?: boolean;
    nontokenOnly?: boolean;
    rawHeader?: string;
  } | null,
  effDescription: string,
  effId: string,
  condition: ExtendedTriggerCondition,
  context: TriggerContext,
  getLayerMap?: LazyLayerMapGetter
): boolean {
  if (kind === 'cast_self' || kind === 'v4_cast_self') return false; // Handled directly on CAST_SPELL

  const scopeIsOwn = hdr?.actorScope === 'you' || hdr?.actorScope === 'self';
  const scopeIsOpp = hdr?.actorScope === 'opponent';
  const excludeSelf = Boolean(hdr?.excludeSelf);
  const filterStr = (hdr?.subjectFilter ?? '').toLowerCase();
  const rawHdrLower = (hdr?.rawHeader ?? extractTriggerHeaderPart(effDescription, perm.card.name) ?? effDescription).toLowerCase();
  const nontokenOnly = Boolean(hdr?.nontokenOnly) || /\bnontoken\b/.test(rawHdrLower);

  switch (condition) {
    case 'etb': {
      const entered = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!entered) return false;
      const isSelf = context.sourceInstanceId === perm.instanceId;
      if (nontokenOnly && entered.isToken && !(isSelf && /\bor\s+another\s+nontoken\b/.test(rawHdrLower))) return false;
      // CR 111.1 / 601.2 / 603.4: "if it / he / she / they / this <type> was cast" / "if you cast it" requires entering from a cast spell (not blink, reanimate, or token copy);
      // conversely "if it wasn't cast" (e.g. Preston, the Vanisher) MUST NOT trigger on a cast creature spell!
      const fromCast = Boolean(context.enteredFromCast || context.wasCast);
      if (requiresEnteredFromCast(effDescription, perm.card.name) && (!fromCast || entered.isToken)) {
        return false;
      }
      if (requiresEnteredNotCast(effDescription, perm.card.name) && fromCast) {
        return false;
      }

      if (kind.startsWith('v4_tribe_etb_')) {
        const tribe = kind.slice('v4_tribe_etb_'.length);
        const allowsSelfViaOrAnother = /\bor\s+another\b/i.test(rawHdrLower);
        if (isSelf && allowsSelfViaOrAnother) return checkEtbStatQualifiers(state, entered, rawHdrLower, getLayerMap);
        if ((excludeSelf || (!allowsSelfViaOrAnother && /\banother\b/i.test(rawHdrLower))) && isSelf) return false;
        const tribeScopeOwn = scopeIsOwn || /\byou\s+control\b|\bunder\s+your\s+control\b/.test(rawHdrLower);
        const tribeScopeOpp = scopeIsOpp || /\ban?\s+opponents?\s+controls?\b|\byour\s+opponents?\s+control\b/.test(rawHdrLower);
        if (tribeScopeOpp && entered.controllerId === perm.controllerId) return false;
        if (!tribeScopeOpp && tribeScopeOwn && entered.controllerId !== perm.controllerId) return false;
        const tribeParts = tribe.split('|').map((s) => s.trim().toLowerCase()).filter(Boolean);
        const matchedTribeOrType = tribeParts.some((part) => {
          if (part === 'artifact') {
            const lm = getLayerMap ? getLayerMap() : null;
            return lm?.[entered.instanceId] ? lm[entered.instanceId].isArtifact : isArtifact(entered.card);
          }
          if (part === 'enchantment') {
            const lm = getLayerMap ? getLayerMap() : null;
            return lm?.[entered.instanceId] ? lm[entered.instanceId].isEnchantment : isEnchantment(entered.card);
          }
          return cardHasSubtypeOrChangeling(state, entered, part, getLayerMap);
        });
        if (!matchedTribeOrType) return false;
        return checkEtbStatQualifiers(state, entered, rawHdrLower, getLayerMap);
      }

      const enteredLm = getLayerMap ? getLayerMap() : null;
      const enteredChars = enteredLm?.[entered.instanceId];
      const enteredIsCrea = enteredChars
        ? enteredChars.isCreature
        : isActiveCreature(entered, state.turnNumber);
      const enteredIsArt = enteredChars ? enteredChars.isArtifact : isArtifact(entered.card);
      const enteredIsEnch = enteredChars ? enteredChars.isEnchantment : isEnchantment(entered.card);
      const enteredIsLand = enteredChars ? enteredChars.isLand : isLand(entered.card);

      switch (kind) {
        case 'self_etb':
        case 'self_etb_or_attacks':
          return isSelf;
        case 'v4_commander_etb':
          return entered.isCommander && entered.controllerId === perm.controllerId;
        case 'v4_token_etb': {
          if (!entered.isToken) return false;
          if (scopeIsOpp || /\bopponents?\b/.test(rawHdrLower)) {
            if (entered.controllerId === perm.controllerId) return false;
          } else if (scopeIsOwn || /\byou\s+control\b|\bunder\s+your\s+control\b/.test(rawHdrLower)) {
            if (entered.controllerId !== perm.controllerId) return false;
          }
          return checkEtbStatQualifiers(state, entered, rawHdrLower, getLayerMap);
        }
        case 'v4_own_typed_etb': {
          if (scopeIsOpp) {
            if (entered.controllerId === perm.controllerId) return false;
          } else if (scopeIsOwn || (hdr?.actorScope !== 'any' && !/\bany\b/.test(rawHdrLower))) {
            if (entered.controllerId !== perm.controllerId) return false;
          }
          if (excludeSelf && isSelf) return false;
          const isSelfOrAnotherClause = /\bthis\s+(?:creature|artifact|enchantment|permanent)\s+or\s+another\b/.test(rawHdrLower);
          if (isSelf && isSelfOrAnotherClause) {
            return checkEtbStatQualifiers(state, entered, rawHdrLower, getLayerMap);
          }
          const filterWords = (
            isSelfOrAnotherClause
              ? rawHdrLower.replace(/\bthis\s+(?:creature|artifact|enchantment|permanent)\s+or\s+another\b/, '')
              : filterStr.replace(/_/g, ' ')
          ).trim();
          if (!checkColorFilter(entered.card, filterWords)) return false;
          if (/\blegendary\b/.test(filterWords) && !isLegendary(entered.card)) return false;
          if (
            /\bhistoric\b/.test(filterWords) &&
            !isArtifact(entered.card) &&
            !isLegendary(entered.card) &&
            !entered.card.typeLine.toLowerCase().includes('saga')
          ) {
            return false;
          }
          if (/\bequipment\b/.test(filterWords) && !entered.card.typeLine.toLowerCase().includes('equipment')) {
            return false;
          }
          if (/\bauras?\b/.test(filterWords) && !isAura(entered.card)) return false;
          if (/\bartifact\s+creatures?\b/.test(filterWords) && (!enteredIsArt || !enteredIsCrea)) {
            return false;
          }
          if (/\benchantment\s+creatures?\b/.test(filterWords) && (!enteredIsEnch || !enteredIsCrea)) {
            return false;
          }
          if (/\bartifacts?\b/.test(filterWords) && !/\bartifact\s+creatures?\b/.test(filterWords) && !enteredIsArt) {
            return false;
          }
          if (/\benchantments?\b/.test(filterWords) && !/\benchantment\s+creatures?\b/.test(filterWords) && !enteredIsEnch) {
            return false;
          }
          if (/\blands?\b/.test(filterWords) && !/\bnonland\b/.test(filterWords) && !enteredIsLand) {
            return false;
          }
          if (/\bnonland\b/.test(filterWords) && enteredIsLand) return false;
          if (/\bcreatures?\b/.test(filterWords) && !enteredIsCrea) return false;
          const enteredTlLow = (getLayerMap?.()?.[entered.instanceId]?.typeLine ?? entered.card.typeLine).toLowerCase();
          if (/\bswamp\b/.test(rawHdrLower) && !enteredTlLow.includes('swamp')) return false;
          if (/\bisland\b/.test(rawHdrLower) && !enteredTlLow.includes('island')) return false;
          if (/\bplains\b/.test(rawHdrLower) && !enteredTlLow.includes('plains')) return false;
          if (/\bmountain\b/.test(rawHdrLower) && !enteredTlLow.includes('mountain')) return false;
          if (/\bforest\b/.test(rawHdrLower) && !enteredTlLow.includes('forest')) return false;
          if (filterStr.includes('chosen_type') || /\bchosen\s+(?:creature\s+)?type\b/.test(rawHdrLower)) {
            const chosenType = getInternalTagValue(perm, 'chosen_type');
            if (!chosenType || !cardHasSubtypeOrChangeling(state, entered, chosenType, getLayerMap)) return false;
          }
          const kwMatch = rawHdrLower.match(
            /\bwith\s+(flying|trample|haste|lifelink|deathtouch|vigilance|menace|first\s+strike|double\s+strike|reach|hexproof|indestructible|defender|flash)\b/
          );
          if (kwMatch) {
            const kws = getEffectiveKeywords(state, entered.instanceId, getLayerMap ? getLayerMap() : undefined);
            if (!hasKeyword(kws, kwMatch[1])) return false;
          }
          return checkEtbStatQualifiers(state, entered, rawHdrLower, getLayerMap);
        }
        case 'v4_zone_creature_etb':
          if (!enteredIsCrea) return false;
          if (scopeIsOwn && entered.controllerId !== perm.controllerId) return false;
          return checkEtbStatQualifiers(state, entered, rawHdrLower, getLayerMap);
        case 'creature_power_4_enters': {
          if (!enteredIsCrea || entered.controllerId !== perm.controllerId) return false;
          if (excludeSelf && isSelf) return false;
          const pt = getEffectivePowerToughness(state, entered.instanceId, getLayerMap ? getLayerMap() : undefined);
          const powGte = rawHdrLower.match(/\bpower\s*(?:>=\s*(\d+)|(\d+)\s*(?:\+|or\s+greater))\b/);
          const powLte = rawHdrLower.match(/\bpower\s*(?:<=\s*(\d+)|(\d+)\s+or\s+less)\b/);
          if (powLte) return (pt?.power ?? 99) <= parseInt(powLte[1] ?? powLte[2], 10);
          const threshold = powGte ? parseInt(powGte[1] ?? powGte[2], 10) : 4;
          return (pt?.power ?? 0) >= threshold;
        }
        case 'other_creature_etb':
          if (isSelf || !enteredIsCrea) return false;
          if (scopeIsOwn && entered.controllerId !== perm.controllerId) return false;
          if (scopeIsOpp && entered.controllerId === perm.controllerId) return false;
          return checkEtbStatQualifiers(state, entered, rawHdrLower, getLayerMap);
        case 'v4_evolve': {
          // CR 702.100a: Whenever another creature enters under your control, if it has greater power or toughness than this creature
          if (isSelf || !enteredIsCrea || entered.controllerId !== perm.controllerId) return false;
          const lMap = getLayerMap ? getLayerMap() : undefined;
          const selfPt = getEffectivePowerToughness(state, perm.instanceId, lMap);
          const entPt = getEffectivePowerToughness(state, entered.instanceId, lMap);
          if (!selfPt || !entPt) return false;
          return entPt.power > selfPt.power || entPt.toughness > selfPt.toughness;
        }
        case 'own_creature_etb': {
          if (!enteredIsCrea || entered.controllerId !== perm.controllerId) return false;
          if (excludeSelf && isSelf) return false;
          if (effId.includes('evolve') || /^evolve\b/.test(rawHdrLower)) {
            if (isSelf) return false;
            const lMap = getLayerMap ? getLayerMap() : undefined;
            const selfPt = getEffectivePowerToughness(state, perm.instanceId, lMap);
            const entPt = getEffectivePowerToughness(state, entered.instanceId, lMap);
            if (!selfPt || !entPt) return false;
            return entPt.power > selfPt.power || entPt.toughness > selfPt.toughness;
          }
          return checkEtbStatQualifiers(state, entered, rawHdrLower, getLayerMap);
        }
        case 'opponent_creature_etb':
          if (!enteredIsCrea || entered.controllerId === perm.controllerId) return false;
          return checkEtbStatQualifiers(state, entered, rawHdrLower, getLayerMap);
        case 'any_creature_etb':
          if (!enteredIsCrea) return false;
          if (excludeSelf && isSelf) return false;
          return checkEtbStatQualifiers(state, entered, rawHdrLower, getLayerMap);
        case 'artifact_etb':
          if (!enteredIsArt) return false;
          if (excludeSelf && isSelf) return false;
          if (scopeIsOwn && entered.controllerId !== perm.controllerId) return false;
          if (scopeIsOpp && entered.controllerId === perm.controllerId) return false;
          return checkEtbStatQualifiers(state, entered, rawHdrLower, getLayerMap);
        case 'enchantment_etb':
          if (!enteredIsEnch) return false;
          if (excludeSelf && isSelf) return false;
          if (scopeIsOwn && entered.controllerId !== perm.controllerId) return false;
          if (scopeIsOpp && entered.controllerId === perm.controllerId) return false;
          return checkEtbStatQualifiers(state, entered, rawHdrLower, getLayerMap);
        default:
          return false;
      }
    }

    case 'landfall': {
      const entered = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!entered || !isLand(entered.card)) return false;
      if (/\bwhenever\s+you\s+play\s+a\s+land\b/.test(rawHdrLower) && context.fromLandPlay !== true) {
        return false;
      }
      if ((excludeSelf || /\banother\s+land\b/.test(rawHdrLower)) && entered.instanceId === perm.instanceId) {
        return false;
      }
      if (kind === 'v4_opp_landfall') return entered.controllerId !== perm.controllerId;
      return kind === 'landfall' && entered.controllerId === perm.controllerId;
    }

    case 'dies': {
      const dead = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!dead) return false;
      const isSelf = context.sourceInstanceId === perm.instanceId;
      if (nontokenOnly && dead.isToken && !(isSelf && /\bor\s+another\s+nontoken\b/.test(rawHdrLower))) return false;
      if (/\bduring\s+your\s+turn\b/.test(rawHdrLower)) {
        const activeP = state.players[state.activePlayerIndex];
        if (activeP?.id !== perm.controllerId) return false;
      }
      if (/\bowned\s+by\s+another\s+player\b/.test(rawHdrLower) && dead.ownerId === perm.controllerId) {
        return false;
      }
      if (/\bdealt\s+damage\s+by\s+(?:~|this\s+creature|it)\s+this\s+turn\b/.test(rawHdrLower)) {
        const deadWasCrea = dead.lastKnownInfo !== undefined ? dead.lastKnownInfo.isCreature : isCreature(dead.card);
        return !isSelf && deadWasCrea && wasCreatureDamagedBySourceThisTurn(state, dead, perm.instanceId);
      }

      if (kind.startsWith('v4_tribe_dies_')) {
        const tribe = kind.slice('v4_tribe_dies_'.length);
        if (excludeSelf && isSelf) return false;
        if (scopeIsOwn && context.actorPlayerId !== perm.controllerId) return false;
        if (scopeIsOpp && context.actorPlayerId === perm.controllerId) return false;
        return cardHasSubtypeOrChangeling(state, dead, tribe);
      }

      switch (kind) {
        case 'self_dies':
          return isSelf;
        case 'v4_put_into_gy': {
          if (excludeSelf && isSelf) return false;
          if (scopeIsOwn && context.actorPlayerId !== perm.controllerId) return false;
          if (scopeIsOpp && context.actorPlayerId === perm.controllerId) return false;
          const deadWasLand = dead.lastKnownInfo !== undefined ? dead.lastKnownInfo.isLand : isLand(dead.card);
          const deadWasCrea = dead.lastKnownInfo !== undefined ? dead.lastKnownInfo.isCreature : isCreature(dead.card);
          const deadWasLeg = dead.lastKnownInfo !== undefined ? dead.lastKnownInfo.isLegendary : isLegendary(dead.card);
          if (/\bland\b/.test(rawHdrLower) && !/\bnonland\b/.test(rawHdrLower) && !deadWasLand) return false;
          if (/\bnonland\b/.test(rawHdrLower) && deadWasLand) return false;
          if (/\bartifact\b/.test(rawHdrLower) && !/\bpermanent\b/.test(rawHdrLower) && !isArtifact(dead.card)) return false;
          if (/\benchantment\b/.test(rawHdrLower) && !/\bpermanent\b/.test(rawHdrLower) && !isEnchantment(dead.card)) return false;
          if (/\bcreature\b/.test(rawHdrLower) && !/\bpermanent\b/.test(rawHdrLower) && !deadWasCrea) return false;
          if (/\blegendary\b/.test(rawHdrLower) && !deadWasLeg) return false;
          if (/\btoken\b/.test(rawHdrLower) && !/\bnontoken\b/.test(rawHdrLower) && !dead.isToken) return false;
          const hdrSubs = extractTriggerSubtypesFromHeader(rawHdrLower);
          if (hdrSubs.length > 0 && !hdrSubs.some((sub) => cardHasSubtypeOrChangeling(state, dead, sub, getLayerMap))) {
            return false;
          }
          return true;
        }
        case 'equipped_creature_dies':
        case 'enchanted_creature_dies': {
          const detached = getInternalTagValue(perm, 'just_detached_from');
          return (
            perm.attachedTo === dead.instanceId ||
            detached === `${dead.instanceId}@${state.actionSequence}`
          );
        }
        case 'other_own_creature_dies':
        case 'own_creature_dies':
        case 'opponent_creature_dies':
        case 'any_creature_dies': {
          const deadWasCrea = dead.lastKnownInfo !== undefined ? dead.lastKnownInfo.isCreature : isCreature(dead.card);
          if (!deadWasCrea) return false;
          if (kind === 'other_own_creature_dies') {
            if (isSelf || context.actorPlayerId !== perm.controllerId) return false;
          } else if (kind === 'own_creature_dies') {
            if (context.actorPlayerId !== perm.controllerId) return false;
            if (excludeSelf && isSelf) return false;
          } else if (kind === 'opponent_creature_dies') {
            if (isSelf || context.actorPlayerId === perm.controllerId) return false;
          } else {
            if (excludeSelf && isSelf) return false;
          }
          const deadWasLeg = dead.lastKnownInfo !== undefined ? dead.lastKnownInfo.isLegendary : isLegendary(dead.card);
          if (/\blegendary\b/.test(rawHdrLower) && !deadWasLeg) return false;
          if (/\btoken\b/.test(rawHdrLower) && !/\bnontoken\b/.test(rawHdrLower) && !dead.isToken) return false;
          const deadPow = dead.lastKnownInfo ? dead.lastKnownInfo.power : parseStatNumber(dead.card.power);
          const powGte = rawHdrLower.match(/power\s+(\d+)\s+or\s+greater/);
          if (powGte && deadPow < parseInt(powGte[1], 10)) return false;
          const powLte = rawHdrLower.match(/power\s+(\d+)\s+or\s+less/);
          if (powLte && deadPow > parseInt(powLte[1], 10)) return false;
          return true;
        }
        default:
          return false;
      }
    }

    case 'leaves_battlefield': {
      const left = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      const isSelf = context.sourceInstanceId === perm.instanceId;
      const isGyLeaveTrig = /\bleaves?\s+your\s+graveyard\b/.test(rawHdrLower);
      if (context.leftGraveyard) {
        if (!isGyLeaveTrig || !left) return false;
        if (context.actorPlayerId !== perm.controllerId) return false;
        if (/\bcreature\s+cards?\b/.test(rawHdrLower) && !isCreature(left.card)) return false;
        if (/\bartifact\s+cards?\b/.test(rawHdrLower) && !isArtifact(left.card)) return false;
        return true;
      }
      if (isGyLeaveTrig) return false;
      if (/\bduring\s+your\s+turn\b/.test(rawHdrLower)) {
        const activeP = state.players[state.activePlayerIndex];
        if (activeP?.id !== perm.controllerId) return false;
      }
      if (kind === 'leaves_battlefield') {
        if (/\bwithout\s+dying\b/.test(rawHdrLower) && (!left || left.zone === 'graveyard')) {
          return false;
        }
        if (/\bthe\s+chosen\s+creature\b/.test(rawHdrLower)) {
          if (!left || !isCreature(left.card)) return false;
          const chosenId = getInternalTagValue(perm, 'chosen_creature');
          if (chosenId) return chosenId === left.instanceId;
          return left.controllerId !== perm.controllerId;
        }
        if (
          /\b(?:a|an|another|one\s+or\s+more)\s+(?:nontoken\s+)?(?:creatures?|permanents?|artifacts?|enchantments?|tokens?|creature\s+tokens?)\b/.test(
            rawHdrLower
          )
        ) {
          if (!left) return false;
          if (excludeSelf && isSelf) return false;
          if (/\banother\b/.test(rawHdrLower) && isSelf) return false;
          if (nontokenOnly && left.isToken) return false;
          if (/\bcreature\s+tokens?\b/.test(rawHdrLower) && !nontokenOnly && !left.isToken) return false;
          if (/\btokens?\b/.test(rawHdrLower) && !nontokenOnly && !/\bcreature\b/.test(rawHdrLower) && !left.isToken) return false;
          if (scopeIsOwn && context.actorPlayerId !== perm.controllerId) return false;
          if (scopeIsOpp && context.actorPlayerId === perm.controllerId) return false;
          if (/\bcreatures?\b/.test(rawHdrLower) && !isCreature(left.card)) return false;
          if (/\bartifacts?\s+or\s+enchantments?\b|\benchantments?\s+or\s+artifacts?\b/.test(rawHdrLower)) {
            if (!isArtifact(left.card) && !isEnchantment(left.card)) return false;
          } else {
            if (/\bartifacts?\b/.test(rawHdrLower) && !/\bcreatures?\b/.test(rawHdrLower) && !isArtifact(left.card)) return false;
            if (/\benchantments?\b/.test(rawHdrLower) && !/\bcreatures?\b/.test(rawHdrLower) && !isEnchantment(left.card)) return false;
          }
          return true;
        }
        return isSelf;
      }
      return false;
    }

    case 'attacks': {
      const attacker = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!attacker) return false;
      const isSelf = context.sourceInstanceId === perm.instanceId;

      if (kind.startsWith('v4_tribe_attacks_')) {
        const tribe = kind.slice('v4_tribe_attacks_'.length);
        if (excludeSelf && isSelf) return false;
        if (!isCreature(attacker.card)) return false;
        if (scopeIsOwn && attacker.controllerId !== perm.controllerId) return false;
        if (scopeIsOpp && attacker.controllerId === perm.controllerId) return false;
        if (!cardHasSubtypeOrChangeling(state, attacker, tribe)) return false;
        if (/\bone\s+or\s+more\b/.test(rawHdrLower)) {
          return claimAttackBatchOnce(state, perm, effId);
        }
        return true;
      }
      if (kind === 'self_attacks' || kind === 'self_etb_or_attacks') {
        if (!isSelf) return false;
        // CR 702.134a Mentor: requires another attacking creature you control with strictly lesser power
        if (effId.includes(':mentor') || /^mentor\b/.test(rawHdrLower)) {
          if (state.combat.attackers.length > 0) {
            const lMap = getLayerMap ? getLayerMap() : undefined;
            const myPow = getEffectivePowerToughness(state, perm.instanceId, lMap)?.power ?? 0;
            const hasLesserAlly = state.combat.attackers.some((a) => {
              if (a.attackerId === perm.instanceId) return false;
              const ally = state.cards[a.attackerId];
              if (!ally || ally.controllerId !== perm.controllerId) return false;
              return (getEffectivePowerToughness(state, ally.instanceId, lMap)?.power ?? 0) < myPow;
            });
            if (!hasLesserAlly) return false;
          }
        }
        // CR 702.149a Training: requires another attacking creature you control with strictly greater power
        if (effId.includes(':training') || /^training\b/.test(rawHdrLower)) {
          if (state.combat.attackers.length > 0) {
            const lMap = getLayerMap ? getLayerMap() : undefined;
            const myPow = getEffectivePowerToughness(state, perm.instanceId, lMap)?.power ?? 0;
            const hasGreaterAlly = state.combat.attackers.some((a) => {
              if (a.attackerId === perm.instanceId) return false;
              const ally = state.cards[a.attackerId];
              if (!ally || ally.controllerId !== perm.controllerId) return false;
              return (getEffectivePowerToughness(state, ally.instanceId, lMap)?.power ?? 0) > myPow;
            });
            if (!hasGreaterAlly) return false;
          }
        }
        // CR 702.105a Dethrone: defending player must have the most life (or tied), and MUST attack a player (NOT a planeswalker!)
        if (effId.includes(':dethrone') || /^dethrone\b/.test(rawHdrLower)) {
          const atkEntry = state.combat.attackers.find((a) => a.attackerId === attacker.instanceId);
          if (atkEntry?.defendingPlaneswalkerId || context.attackingPlaneswalker) return false;
          const defId = atkEntry?.defendingPlayerId ?? context.targetPlayerId;
          if (!defId) return false;
          const defPlayer = state.players.find((p) => p.id === defId && !p.eliminated);
          if (!defPlayer) return false;
          const maxLife = Math.max(...state.players.filter((p) => !p.eliminated).map((p) => p.life));
          if (defPlayer.life < maxLife) return false;
        }
        const normPreComma = normalizeDescWithSelf(effDescription ?? '', perm.card.name)
          .toLowerCase()
          .split(',')[0] ?? '';
        const selfAtkHdr = normPreComma.includes('attack') ? `${rawHdrLower} ${normPreComma}` : rawHdrLower;
        return checkAttackQualifiers(state, perm, attacker, selfAtkHdr, getLayerMap);
      }
      if (kind === 'equipped_creature_attacks' || kind === 'enchanted_creature_attacks') {
        return perm.attachedTo === attacker.instanceId;
      }
      if (kind === 'own_creature_attacks_alone') {
        const atkCount =
          state.combat.attackers.length > 0
            ? state.combat.attackers.length
            : parseInt(getInternalTagValue(attacker, 'declared_attackers_batch') ?? '0', 10) || 0;
        return (
          isCreature(attacker.card) &&
          attacker.controllerId === perm.controllerId &&
          atkCount === 1
        );
      }
      if (kind === 'v4_you_attack' || kind === 'v4_you_attack_with') {
        if (!isCreature(attacker.card)) return false;
        const isAnyPlayerAttacksOpp =
          /\ba\s+player\s+attacks\s+(?:one\s+or\s+more\s+of\s+)?your\s+opponents\b/.test(rawHdrLower);
        if (isAnyPlayerAttacksOpp) {
          const atkEntry = state.combat.attackers.find((a) => a.attackerId === attacker.instanceId);
          const defId = atkEntry?.defendingPlayerId ?? context.targetPlayerId;
          if (defId && defId === perm.controllerId) return false;
        } else if (scopeIsOpp) {
          if (attacker.controllerId === perm.controllerId) return false;
        } else if (scopeIsOwn || !/\ba\s+player\s+attacks\b/.test(rawHdrLower)) {
          if (attacker.controllerId !== perm.controllerId) return false;
        }
        if (/\bartifact\s+creatures?\b/.test(rawHdrLower) && !isArtifact(attacker.card)) return false;
        // Extract ONLY trigger header + any pre-comma `while`/`if` condition clause — NEVER feed post-comma effect body into checkAttackQualifiers!
        const descLow = (effDescription ?? '').toLowerCase();
        const preCommaDesc = descLow.split(',')[0] ?? '';
        const atkFullHdr = preCommaDesc.includes('attack') ? `${rawHdrLower} ${preCommaDesc}` : rawHdrLower;
        if (!checkAttackQualifiers(state, perm, attacker, atkFullHdr, getLayerMap)) return false;
        const atkWithSubs = extractTriggerSubtypesFromHeader(rawHdrLower);
        if (
          atkWithSubs.length > 0 &&
          !atkWithSubs.some((sub) => cardHasSubtypeOrChangeling(state, attacker, sub, getLayerMap))
        ) {
          return false;
        }
        const cntMatch = rawHdrLower.match(/\bwith\s+(two|three|four|five|\d+)\s+or\s+more\b/);
        if (cntMatch) {
          const wordMap: Record<string, number> = { two: 2, three: 3, four: 4, five: 5 };
          const req = wordMap[cntMatch[1]] ?? (parseInt(cntMatch[1], 10) || 1);
          const atkCount =
            state.combat.attackers.length > 0
              ? state.combat.attackers.length
              : parseInt(getInternalTagValue(attacker, 'declared_attackers_batch') ?? '0', 10) || 0;
          if (atkCount < req) return false;
        }
        return claimAttackBatchOnce(state, perm, effId);
      }
      if (kind === 'own_creatures_attack') {
        if (excludeSelf && isSelf) return false;
        if (!isCreature(attacker.card) || attacker.controllerId !== perm.controllerId) return false;
        if (!checkAttackQualifiers(state, perm, attacker, rawHdrLower, getLayerMap)) return false;
        if (/\bartifact\s+creatures?\b/.test(rawHdrLower) && !isArtifact(attacker.card)) return false;
        if (/\bchosen\s+(?:creature\s+)?type\b/.test(rawHdrLower)) {
          const chosenType = getInternalTagValue(perm, 'chosen_type');
          if (!chosenType || !cardHasSubtypeOrChangeling(state, attacker, chosenType, getLayerMap)) return false;
        }
        const atkSubs = extractTriggerSubtypesFromHeader(rawHdrLower);
        if (atkSubs.length > 0 && !atkSubs.some((sub) => cardHasSubtypeOrChangeling(state, attacker, sub, getLayerMap))) {
          return false;
        }
        if (/\bone\s+or\s+more\b/.test(rawHdrLower)) {
          return claimAttackBatchOnce(state, perm, effId);
        }
        return true;
      }
      if (kind === 'v4_opp_attacks') {
        if (!isCreature(attacker.card) || attacker.controllerId === perm.controllerId) return false;
        if (/\battacks?\s+you\b/.test(rawHdrLower)) {
          const atkEntry = state.combat.attackers.find((a) => a.attackerId === attacker.instanceId);
          const defId = atkEntry?.defendingPlayerId ?? context.targetPlayerId;
          if (defId && defId !== perm.controllerId) return false;
        }
        if (!checkAttackQualifiers(state, perm, attacker, rawHdrLower, getLayerMap)) return false;
        if (/\bone\s+or\s+more\b/.test(rawHdrLower)) {
          return claimAttackBatchOnce(state, perm, effId);
        }
        return true;
      }
      return false;
    }

    case 'deals_combat_damage_to_player': {
      const source = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!source) return false;
      const isSelf = context.sourceInstanceId === perm.instanceId;

      if (kind.startsWith('v4_tribe_combat_damage_')) {
        const tribe = kind.slice('v4_tribe_combat_damage_'.length);
        if (excludeSelf && isSelf) return false;
        if (!isCreature(source.card)) return false;
        if (scopeIsOwn && source.controllerId !== perm.controllerId) return false;
        if (scopeIsOpp && source.controllerId === perm.controllerId) return false;
        if (!cardHasSubtypeOrChangeling(state, source, tribe)) return false;
        if (/\bone\s+of\s+your\s+opponents\b|\ban\s+opponent\b|\byour\s+opponents\b/.test(rawHdrLower)) {
          if (context.targetPlayerId === perm.controllerId) return false;
        }
        return true;
      }
      if (kind === 'self_combat_damage_player') {
        if (isSelf) return true;
        if (/\benchanted\s+creature\s+you\s+control\b/.test(rawHdrLower)) {
          if (!isCreature(source.card) || source.controllerId !== perm.controllerId) return false;
          return state.zones.battlefield.some((id) => {
            const att = state.cards[id];
            return Boolean(att && !isPhasedOut(att) && att.attachedTo === source.instanceId && isAura(att.card));
          });
        }
        return false;
      }
      if (kind === 'equipped_creature_combat_damage' || kind === 'enchanted_creature_combat_damage') {
        return perm.attachedTo === source.instanceId;
      }
      if (kind === 'own_creatures_combat_damage_player') {
        if (!isCreature(source.card)) return false;
        if (excludeSelf && isSelf) return false;
        if (filterStr === 'self_or_enchanted' || /\bor\s+an\s+enchanted\s+creature\s+you\s+control\b/.test(rawHdrLower)) {
          if (isSelf) return true;
          if (source.controllerId !== perm.controllerId) return false;
          return state.zones.battlefield.some((id) => {
            const att = state.cards[id];
            return Boolean(att && !isPhasedOut(att) && att.attachedTo === source.instanceId && isAura(att.card));
          });
        }
        if (scopeIsOpp || /\ban\s+opponent\s+controls\b/.test(rawHdrLower)) {
          if (source.controllerId === perm.controllerId) return false;
          if (
            /\bto\s+(?:one\s+(?:or\s+more\s+)?of\s+your\s+opponents|your\s+opponents|an\s+opponent)\b/.test(rawHdrLower) &&
            context.targetPlayerId === perm.controllerId
          ) {
            return false;
          }
          return true;
        }
        if (/\bone\s+of\s+your\s+opponents\b/.test(rawHdrLower)) {
          // Edric / Gix: ANY creature dealing combat damage to an opponent of perm's controller!
          return context.targetPlayerId !== perm.controllerId;
        }
        if (hdr?.actorScope !== 'any') {
          if (source.controllerId !== perm.controllerId) return false;
        }
        if (/\bmodified\b/.test(rawHdrLower) && !isModifiedCreature(state, source)) return false;
        if (
          /\b(?:creature\s+token|token\s+creature|a\s+token|tokens?)\b/.test(rawHdrLower) &&
          !/\bnontoken\b/.test(rawHdrLower) &&
          !source.isToken
        ) {
          return false;
        }
        if (/\bnontoken\b/.test(rawHdrLower) && source.isToken) return false;
        if (/\bcombat\s+damage\s+to\s+an\s+opponent\b/.test(rawHdrLower) && context.targetPlayerId === perm.controllerId) {
          return false;
        }
        return true;
      }
      return false;
    }

    case 'upkeep': {
      const isOwnTurn = context.actorPlayerId === perm.controllerId;
      if (kind === 'your_upkeep') return isOwnTurn;
      if (kind === 'each_upkeep') return true;
      if (kind === 'each_opponent_upkeep') return !isOwnTurn;
      return false;
    }

    case 'draw_step': {
      const isOwnTurn = context.actorPlayerId === perm.controllerId;
      if (kind === 'v4_your_draw_step') return isOwnTurn;
      if (kind === 'v4_each_draw_step') return true;
      if (kind === 'v4_opp_draw_step') return !isOwnTurn;
      if (/\beach\s+opponent's\b/.test(rawHdrLower)) return !isOwnTurn;
      if (/\beach\s+player's\b/.test(rawHdrLower)) return true;
      return isOwnTurn;
    }

    case 'precombat_main': {
      return context.actorPlayerId === perm.controllerId;
    }

    case 'postcombat_main': {
      return context.actorPlayerId === perm.controllerId;
    }

    case 'beginning_of_combat': {
      const isOwnTurn = context.actorPlayerId === perm.controllerId;
      if (kind === 'each_combat' || /\beach\s+combat\b/.test(rawHdrLower)) return true;
      if (/\bopponent's\b/.test(rawHdrLower)) return !isOwnTurn;
      return isOwnTurn;
    }

    case 'end_step': {
      // Intervening-if gate (e.g. Y'shtola, Night's Blessed: "if a player lost 4 or more life this turn")
      const fullEndLow = effDescription.toLowerCase();
      const lifeLostGate = fullEndLow.match(/\bif\s+a\s+player\s+lost\s+(\d+)\s+or\s+more\s+life\s+this\s+turn\b/);
      if (lifeLostGate) {
        const thresh = parseInt(lifeLostGate[1], 10);
        const lostMap = state.turnStats?.lifeLostByPlayer ?? {};
        const anyPlayerMet = state.players.some(
          (p) => Math.max(lostMap[p.id] ?? 0, p.lifeLostThisTurn ?? 0) >= thresh
        );
        if (!anyPlayerMet) return false;
      }
      const isOwnTurn = context.actorPlayerId === perm.controllerId;
      if (kind === 'your_end_step') return isOwnTurn;
      if (kind === 'each_end_step') return true;
      if (kind === 'each_opponent_end_step') return !isOwnTurn;
      return false;
    }

    case 'cast_spell': {
      if (context.counteredSpell) return false;
      const spell = context.spellCard;
      if (!spell) return false;
      if (!matchesCastManaSpentGate(spell, context, `${rawHdrLower} ${effDescription.toLowerCase()}`)) {
        return false;
      }
      const isOwnCast = context.actorPlayerId === perm.controllerId;
      const isInstOrSorc = isInstant(spell.card) || isSorcery(spell.card);
      const isHistoric =
        isArtifact(spell.card) ||
        isLegendary(spell.card) ||
        spell.card.typeLine.toLowerCase().includes('saga');

      // Turn-timing constraint ("during each opponent's turn" / "during an opponent's turn", e.g. Alela)
      if (/\bduring\s+(?:each|an)\s+opponent's\s+turn\b/.test(rawHdrLower)) {
        const activePlayer = state.players[state.activePlayerIndex];
        if (activePlayer?.id === perm.controllerId) return false;
      }

      // Origin-zone cast constraints ("from exile", "from your graveyard", "from anywhere other than your hand")
      if (/\bfrom\s+exile\b/.test(rawHdrLower) && context.castFromZone !== 'exile') return false;
      if (/\bfrom\s+(?:your\s+)?graveyard\b/.test(rawHdrLower) && context.castFromZone !== 'graveyard') return false;
      if (
        /\bfrom\s+anywhere\s+other\s+than\s+(?:your\s+)?hand\b|\bother\s+than\s+(?:your\s+)?hand\b/.test(rawHdrLower) &&
        (!context.castFromZone || context.castFromZone === 'hand')
      ) {
        return false;
      }

      if (kind.startsWith('v4_cast_tribe_')) {
        const tribe = kind.slice('v4_cast_tribe_'.length);
        if (scopeIsOwn && !isOwnCast) return false;
        if (scopeIsOpp && isOwnCast) return false;
        return cardHasSubtypeOrChangeling(state, spell, tribe);
      }

      if (kind.endsWith('_cast_first_spell') || kind.endsWith('_cast_second_spell')) {
        if (scopeIsOwn && !isOwnCast) return false;
        if (scopeIsOpp && isOwnCast) return false;
        const caster = state.players.find((p) => p.id === context.actorPlayerId);
        const expectedCount = kind.endsWith('_cast_first_spell') ? 1 : 2;
        if ((caster?.cardsCastThisTurn ?? 0) !== expectedCount) return false;
        if (filterStr.includes('noncreature') && isCreature(spell.card)) return false;
        if (filterStr === 'creature' && !isCreature(spell.card)) return false;
        if (filterStr.includes('instant') && !isInstOrSorc) return false;
        return true;
      }

      if (kind.endsWith('_cast_qualified')) {
        if (scopeIsOwn && !isOwnCast) return false;
        if (scopeIsOpp && isOwnCast) return false;
        if (/\bfrom\s+your\s+hand\b/.test(rawHdrLower) && context.castFromZone !== 'hand') return false;
        if (filterStr.includes('noncreature') && isCreature(spell.card)) return false;
        if (/(?:^|_)creature(?:_|$)/.test(filterStr) && !filterStr.includes('noncreature') && !isCreature(spell.card)) {
          return false;
        }
        if (filterStr.includes('colorless') && spell.card.colors.length !== 0) return false;
        if (filterStr.includes('multicolored') && spell.card.colors.length < 2) return false;
        if (filterStr.includes('legendary') && !isLegendary(spell.card)) return false;
        const reqCols: ManaColor[] = [];
        if (/(?:^|_)white(?:_|$)/.test(filterStr)) reqCols.push('W');
        if (/(?:^|_)blue(?:_|$)/.test(filterStr)) reqCols.push('U');
        if (/(?:^|_)black(?:_|$)/.test(filterStr)) reqCols.push('B');
        if (/(?:^|_)red(?:_|$)/.test(filterStr)) reqCols.push('R');
        if (/(?:^|_)green(?:_|$)/.test(filterStr)) reqCols.push('G');
        if (reqCols.length > 0) {
          const isOrColors = filterStr.includes('_or_') || /\b(?:white|blue|black|red|green)\s+or\s+(?:white|blue|black|red|green)\b/.test(rawHdrLower);
          if (isOrColors) {
            if (!reqCols.some((c) => spell.card.colors.includes(c))) return false;
          } else {
            if (!reqCols.every((c) => spell.card.colors.includes(c))) return false;
          }
        }
        if (filterStr.includes('artifact_or_enchantment') && !isArtifact(spell.card) && !isEnchantment(spell.card)) {
          return false;
        }
        if (filterStr.includes('aura_equipment_or_vehicle') || /\baura,\s*equipment,\s*or\s+vehicle\b/.test(rawHdrLower)) {
          const tl = spell.card.typeLine.toLowerCase();
          if (!isAura(spell.card) && !tl.includes('equipment') && !tl.includes('vehicle')) return false;
        } else if (filterStr.includes('aura_or_equipment')) {
          if (!isAura(spell.card) && !spell.card.typeLine.toLowerCase().includes('equipment')) return false;
        } else {
          if (filterStr.includes('aura') && !isAura(spell.card)) return false;
          if (filterStr.includes('equipment') && !spell.card.typeLine.toLowerCase().includes('equipment')) return false;
        }
        if (filterStr.includes('planeswalker') && !isPlaneswalker(spell.card)) return false;
        if (filterStr.includes('saga') && !spell.card.typeLine.toLowerCase().includes('saga')) return false;
        if (
          (filterStr.includes('instant_or_sorcery') ||
            filterStr.includes('instant_and_sorcery') ||
            /\binstant\s+(?:or|and)\s+sorcery\b/.test(rawHdrLower)) &&
          !isInstOrSorc
        ) {
          return false;
        }
        if (filterStr.includes('instant') && !filterStr.includes('sorcery') && !isInstant(spell.card)) return false;
        if (filterStr.includes('sorcery') && !filterStr.includes('instant') && !isSorcery(spell.card)) return false;
        if (filterStr.includes('with_x') && !(spell.card.manaCost ?? '').toUpperCase().includes('{X}')) return false;
        if (filterStr.includes('chosen_type') || /\bchosen\s+(?:creature\s+)?type\b/.test(rawHdrLower)) {
          const isCreaOrKindred =
            isCreature(spell.card) || /\b(?:kindred|tribal)\b/i.test(spell.card.typeLine);
          if (!isCreaOrKindred) return false;
          const chosenType = getInternalTagValue(perm, 'chosen_type');
          if (!chosenType || !cardHasSubtypeOrChangeling(state, spell, chosenType, getLayerMap)) return false;
        }
        const powGte = filterStr.match(/power_(\d+)_or_greater/) ?? rawHdrLower.match(/power\s+(\d+)\s+or\s+greater/);
        if (powGte && (!isCreature(spell.card) || parseStatNumber(spell.card.power) < parseInt(powGte[1], 10))) {
          return false;
        }
        const powLte = filterStr.match(/power_(\d+)_or_less/) ?? rawHdrLower.match(/power\s+(\d+)\s+or\s+less/);
        if (powLte && (!isCreature(spell.card) || parseStatNumber(spell.card.power) > parseInt(powLte[1], 10))) {
          return false;
        }
        const mvGte = filterStr.match(/mana_value_(\d+)_or_greater/) ?? rawHdrLower.match(/mana\s+value\s+(\d+)\s+or\s+greater/);
        if (mvGte && spell.card.cmc < parseInt(mvGte[1], 10)) return false;
        const mvLte = filterStr.match(/mana_value_(\d+)_or_less/) ?? rawHdrLower.match(/mana\s+value\s+(\d+)\s+or\s+less/);
        if (mvLte && spell.card.cmc > parseInt(mvLte[1], 10)) return false;
        return true;
      }

      if (kind === 'v4_cast_special') {
        if (scopeIsOwn && !isOwnCast) return false;
        if (scopeIsOpp && isOwnCast) return false;
        if (rawHdrLower.includes('commander')) return spell.isCommander;
        if (/\bfrom\s+exile\b/.test(rawHdrLower)) return context.castFromZone === 'exile';
        if (/\bfrom\s+(?:your\s+)?graveyard\b/.test(rawHdrLower)) return context.castFromZone === 'graveyard';
        if (/\bfrom\s+anywhere\s+other\s+than\s+(?:your\s+)?hand\b|\bother\s+than\s+(?:your\s+)?hand\b/.test(rawHdrLower)) {
          return Boolean(context.castFromZone && context.castFromZone !== 'hand');
        }
        if (/\bchosen\s+(?:creature\s+)?type\b/.test(rawHdrLower)) {
          const isCreaOrKindred =
            isCreature(spell.card) || /\b(?:kindred|tribal)\b/i.test(spell.card.typeLine);
          if (!isCreaOrKindred) return false;
          const chosenType = getInternalTagValue(perm, 'chosen_type');
          if (!chosenType || !cardHasSubtypeOrChangeling(state, spell, chosenType, getLayerMap)) return false;
          return true;
        }
        if (/\bwithout\s+paying\s+its\s+mana\s+cost\b/.test(rawHdrLower)) {
          return false;
        }
        return true;
      }

      switch (kind) {
        case 'you_cast_spell':
          return isOwnCast;
        case 'opponent_casts_spell':
          return !isOwnCast;
        case 'any_casts_spell':
          return true;
        case 'you_cast_instant_or_sorcery':
          return isOwnCast && isInstOrSorc;
        case 'opponent_casts_instant_or_sorcery':
          return !isOwnCast && isInstOrSorc;
        case 'any_casts_instant_or_sorcery':
          return isInstOrSorc;
        case 'you_cast_noncreature':
          return isOwnCast && !isCreature(spell.card);
        case 'opponent_casts_noncreature':
          return !isOwnCast && !isCreature(spell.card);
        case 'any_casts_noncreature':
          return !isCreature(spell.card);
        case 'you_cast_creature':
          return isOwnCast && isCreature(spell.card);
        case 'opponent_casts_creature':
          return !isOwnCast && isCreature(spell.card);
        case 'any_casts_creature':
          return isCreature(spell.card);
        case 'you_cast_artifact':
          return isOwnCast && isArtifact(spell.card);
        case 'you_cast_enchantment':
          return isOwnCast && isEnchantment(spell.card);
        case 'you_cast_historic':
          return isOwnCast && isHistoric;
        default:
          return false;
      }
    }

    case 'draw_card': {
      const isOwnDraw = context.actorPlayerId === perm.controllerId;
      if (/\bduring\s+(?:an|each)\s+opponent's\s+turn\b/.test(rawHdrLower)) {
        const activeP = state.players[state.activePlayerIndex];
        if (activeP?.id === perm.controllerId) return false;
      }
      if (kind === 'you_draw_card') return isOwnDraw;
      if (kind === 'opponent_draws_card') return !isOwnDraw;
      if (kind === 'any_draws_card') return true;
      if (
        kind === 'you_draw_second_card' ||
        kind === 'v4_you_draw_second' ||
        kind === 'v4_opponent_draw_second' ||
        kind === 'v4_any_draw_second' ||
        kind === 'v4_opp_extra_draw'
      ) {
        const wantOwn = kind === 'you_draw_second_card' || kind === 'v4_you_draw_second';
        const wantOpp = kind === 'v4_opponent_draw_second' || kind === 'v4_opp_extra_draw';
        if (wantOwn && !isOwnDraw) return false;
        if (wantOpp && isOwnDraw) return false;
        const onlyDuringTurn = /\bduring\s+(?:their|your|each)\s+turn\b/.test(rawHdrLower);
        const mode =
          kind === 'v4_opp_extra_draw'
            ? 'extra'
            : /\bfirst\s+or\s+second\s+card\b/.test(rawHdrLower)
            ? 'first_or_second'
            : /\b(?:third|3rd)\s+card\b/.test(rawHdrLower)
            ? 'third'
            : 'second';
        return checkPerTurnDrawTrigger(state, perm, context.actorPlayerId, mode, onlyDuringTurn);
      }
      return false;
    }

    case 'gain_life':
      return kind === 'you_gain_life' && context.actorPlayerId === perm.controllerId;

    case 'lose_life': {
      if (/\bfor\s+the\s+first\s+time\s+during\s+each\s+of\s+their\s+turns\b/.test(rawHdrLower)) {
        if (!context.actorPlayerId || context.actorPlayerId === perm.controllerId) return false;
        const activeP = state.players[state.activePlayerIndex];
        if (activeP?.id !== context.actorPlayerId) return false;
        if (getInternalTagValue(perm, `first_lifeloss_${context.actorPlayerId}_t${state.turnNumber}`) === '1') {
          return false;
        }
        return true;
      }
      if (scopeIsOpp || kind === 'opponent_loses_life') {
        return Boolean(context.actorPlayerId && context.actorPlayerId !== perm.controllerId);
      }
      if (scopeIsOwn) return context.actorPlayerId === perm.controllerId;
      return Boolean(context.actorPlayerId);
    }

    case 'sacrifice': {
      const sacCard = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      const sacCardData =
        context.sacrificedCard ??
        (context.sourceInstanceId
          ? sacCard?.card ?? getDeletedTokenCardSnapshot(state, context.sourceInstanceId)
          : undefined);
      if (scopeIsOwn && context.actorPlayerId !== perm.controllerId) return false;
      if (scopeIsOpp && context.actorPlayerId === perm.controllerId) return false;
      if (nontokenOnly && (sacCard?.isToken || (!sacCard && Boolean(context.sourceInstanceId && getDeletedTokenCardSnapshot(state, context.sourceInstanceId))))) {
        return false;
      }
      const needsTypeFilter =
        /\b(?:artifact|creature|treasure|clue|foods?|land)\b/.test(rawHdrLower) &&
        !/\bpermanent\b/.test(rawHdrLower);
      if (!sacCardData) {
        return !needsTypeFilter;
      }
      const sacColorPairs: Array<[RegExp, ManaColor]> = [
        [/\bwhite\b/, 'W'],
        [/\bblue\b/, 'U'],
        [/\bblack\b/, 'B'],
        [/\bred\b/, 'R'],
        [/\bgreen\b/, 'G'],
      ];
      const sacReqCols = sacColorPairs.filter(([re]) => re.test(rawHdrLower)).map(([, col]) => col);
      if (sacReqCols.length > 0) {
        const isOr = /\b(?:white|blue|black|red|green)\s+or\s+(?:white|blue|black|red|green)\b/.test(rawHdrLower);
        if (isOr) {
          if (!sacReqCols.some((c) => sacCardData.colors.includes(c))) return false;
        } else if (!sacReqCols.every((c) => sacCardData.colors.includes(c))) {
          return false;
        }
      }
      if (/\bartifact\s+or\s+creature\b|\bcreature\s+or\s+artifact\b/.test(rawHdrLower)) {
        if (!isArtifact(sacCardData) && !isCreature(sacCardData)) return false;
      } else {
        if (/\bcreature\b/.test(rawHdrLower) && !/\bpermanent\b/.test(rawHdrLower) && !isCreature(sacCardData)) return false;
        if (/\bartifact\b/.test(rawHdrLower) && !/\bpermanent\b/.test(rawHdrLower) && !isArtifact(sacCardData)) return false;
      }
      if (/\btreasure\b/.test(rawHdrLower) && !sacCardData.typeLine.toLowerCase().includes('treasure')) return false;
      if (/\bclue\b/.test(rawHdrLower) && !sacCardData.typeLine.toLowerCase().includes('clue')) return false;
      if (/\bfoods?\b/.test(rawHdrLower) && !sacCardData.typeLine.toLowerCase().includes('food')) return false;
      if (/\bland\b/.test(rawHdrLower) && !/\bpermanent\b/.test(rawHdrLower) && !isLand(sacCardData)) return false;
      return true;
    }

    case 'discard': {
      if (scopeIsOwn && context.actorPlayerId !== perm.controllerId) return false;
      if (scopeIsOpp && context.actorPlayerId === perm.controllerId) return false;
      return Boolean(context.actorPlayerId);
    }

    case 'becomes_target': {
      const tgt = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!tgt) return false;
      const isSelf = context.sourceInstanceId === perm.instanceId;
      const targetingItem = context.targetingStackItemId
        ? state.stack.find((s) => s.id === context.targetingStackItemId)
        : undefined;
      if (/\bactivated\s+abilit(?:y|ies)\b/.test(rawHdrLower) && !/\bspell\b/.test(rawHdrLower)) {
        if (targetingItem?.kind !== 'activated_ability') return false;
      } else if (/\bof\s+a\s+spell\b/.test(rawHdrLower) && !/\babilit(?:y|ies)\b/.test(rawHdrLower)) {
        if (targetingItem && targetingItem.kind !== 'spell') return false;
      }
      if (/\bbecomes?\s+the\s+target\b/.test(rawHdrLower)) {
        if (/\b(?:a|any|one\s+or\s+more)\s+creatures?\b/.test(rawHdrLower)) {
          if (!isCreature(tgt.card)) return false;
          if (/\ban\s+opponent\s+controls\b/.test(rawHdrLower)) {
            if (tgt.controllerId === perm.controllerId) return false;
            if (/\b(?:spell|ability)\s+you\s+control\b/.test(rawHdrLower) && context.actorPlayerId !== perm.controllerId) {
              return false;
            }
            return true;
          }
          if (/\bcreatures?\s+you\s+control\b/.test(rawHdrLower) && tgt.controllerId !== perm.controllerId) {
            return false;
          }
          if (
            perm.card.name.trim().toLowerCase() === 'professor hojo' &&
            getInternalTagValue(perm, 'hojo_draw_used_turn') === String(state.turnNumber)
          ) {
            return false;
          }
          return true;
        }
        if (isSelf) {
          if (/\b(?:spell|ability)\s+you\s+control\b/.test(rawHdrLower) && context.actorPlayerId !== perm.controllerId) {
            return false;
          }
          if (
            /\b(?:spell|ability)\s+an\s+opponent\s+controls\b/.test(rawHdrLower) &&
            context.actorPlayerId === perm.controllerId
          ) {
            return false;
          }
          return true;
        }
        return false;
      }
      return isSelf;
    }

    case 'tap_for_mana': {
      const tappedSrc = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!tappedSrc) return false;
      // Enchanted land aura triggers (Wild Growth, Utopia Sprawl, Overgrowth, Fertile Ground)
      if (/\benchanted\b/.test(rawHdrLower)) {
        return perm.attachedTo === tappedSrc.instanceId;
      }
      // Self-tap triggers (City of Brass, "Whenever ~ becomes tapped" / "Whenever this land is tapped")
      const permNameLow = perm.card.name.toLowerCase();
      if (
        /(?:(?<![a-z0-9_])~|\bthis\s+(?:land|permanent|artifact|creature))\s+(?:is\s+tapped|becomes\s+tapped)\b/.test(rawHdrLower) ||
        (permNameLow.length >= 3 && rawHdrLower.includes(permNameLow) && /\b(?:becomes\s+tapped|is\s+tapped)\b/.test(rawHdrLower))
      ) {
        return tappedSrc.instanceId === perm.instanceId;
      }
      if (scopeIsOwn && context.actorPlayerId !== perm.controllerId) return false;
      if (scopeIsOpp && context.actorPlayerId === perm.controllerId) return false;
      if (/\bforest\b/.test(rawHdrLower) && !tappedSrc.card.typeLine.toLowerCase().includes('forest')) return false;
      if (/\bisland\b/.test(rawHdrLower) && !tappedSrc.card.typeLine.toLowerCase().includes('island')) return false;
      if (/\bswamp\b/.test(rawHdrLower) && !tappedSrc.card.typeLine.toLowerCase().includes('swamp')) return false;
      if (/\bmountain\b/.test(rawHdrLower) && !tappedSrc.card.typeLine.toLowerCase().includes('mountain')) return false;
      if (/\bplains\b/.test(rawHdrLower) && !tappedSrc.card.typeLine.toLowerCase().includes('plains')) return false;
      if (/\bsnow\s+land\b/.test(rawHdrLower) && !tappedSrc.card.typeLine.toLowerCase().includes('snow')) return false;
      if (/\bland\b/.test(rawHdrLower) && !isLand(tappedSrc.card)) return false;
      if (/\bcreature\b/.test(rawHdrLower) && !/\bland\b/.test(rawHdrLower) && !isCreature(tappedSrc.card)) return false;
      return true;
    }

    case 'counters_put': {
      return matchesCounterPutFilter(state, perm, rawHdrLower, context, scopeIsOwn, scopeIsOpp, getLayerMap);
    }

    default:
      return false;
  }
}

function matchesExtendedTrigger(
  state: GameState,
  perm: CardInstance,
  eff: CompiledCardEffect,
  condition: ExtendedTriggerCondition,
  context: TriggerContext,
  getLayerMap?: LazyLayerMapGetter
): boolean {
  // Ranger Class Level 2 attack trigger MUST NEVER fire at Level 1!
  if (condition === 'attacks' && perm.card.name.trim().toLowerCase() === 'ranger class') {
    const curLvl = parseInt(getInternalTagValue(perm, 'class_level') ?? '1', 10) || 1;
    if (curLvl < 2) return false;
    const attacker = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
    if (!attacker || !isCreature(attacker.card) || attacker.controllerId !== perm.controllerId) return false;
    return claimAttackBatchOnce(state, perm, eff.id);
  }
  const kind = eff.id.split(':')[1] ?? '';
  const hdr = getParsedTriggerHeader(perm.card, eff.description);
  return matchesTriggerByKind(state, perm, kind, hdr, eff.description, eff.id, condition, context, getLayerMap);
}

/**
 * Unified smart trigger matcher for ALL non-`ext_trig:` scripted triggers
 * (`staples.ts`, `staplesExtra.ts`, `staplesTop500.ts`, `t2k_*`, `c1k_*`, `c2k_*`).
 * Handles named Commander staples whose descriptions are abbreviated, delegates standard
 * Oracle headers to `matchesTriggerByKind`, and fails CLOSED (never default-true!).
 */
export function matchesScriptedTrigger(
  state: GameState,
  perm: CardInstance,
  eff: CompiledCardEffect,
  condition: ExtendedTriggerCondition,
  context: TriggerContext,
  getLayerMap?: LazyLayerMapGetter
): boolean {
  if (eff.id.startsWith('f2_')) {
    return matchesF2Trigger(state, perm, eff, condition, context, getLayerMap);
  }
  const nameLower = perm.card.name.toLowerCase();
  const desc = (eff.description ?? '').toLowerCase();
  const isSelf = context.sourceInstanceId === perm.instanceId;

  // --- 1. Exact named-staple overrides where descriptions are abbreviated or carry special MTG rules ---
  if (condition === 'etb') {
    const entered = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
    if (!entered) return false;
    const enteredLm = getLayerMap ? getLayerMap() : null;
    const enteredIsCrea = enteredLm?.[entered.instanceId]
      ? enteredLm[entered.instanceId].isCreature
      : isActiveCreature(entered, state.turnNumber);

    if (nameLower === 'field of the dead') {
      const enteredIsLand = enteredLm?.[entered.instanceId]
        ? enteredLm[entered.instanceId].isLand
        : isActiveLand(entered);
      if (!enteredIsLand || entered.controllerId !== perm.controllerId) return false;
      const landNames = new Set<string>();
      for (const bid of state.zones.battlefield) {
        const b = state.cards[bid];
        if (!b || isPhasedOut(b) || b.controllerId !== perm.controllerId) continue;
        const bIsLand = enteredLm?.[bid] ? enteredLm[bid].isLand : isActiveLand(b);
        if (bIsLand) landNames.add(b.card.name.trim().toLowerCase());
      }
      return landNames.size >= 7;
    }
    if (
      nameLower === 'chrome mox' ||
      nameLower === 'mithril coat' ||
      nameLower === 'embercleave' ||
      nameLower === 'silver shroud costume'
    ) {
      return isSelf;
    }
    if (nameLower === "hero's blade") {
      return !isSelf && enteredIsCrea && isLegendary(entered.card) && entered.controllerId === perm.controllerId;
    }
    if (nameLower === 'geralf, the fleshwright') {
      return (
        enteredIsCrea &&
        entered.controllerId === perm.controllerId &&
        cardHasSubtypeOrChangeling(state, entered, 'zombie', getLayerMap)
      );
    }
    if (nameLower === 'black panther, wakandan king') {
      return isSelf || (enteredIsCrea && entered.controllerId === perm.controllerId);
    }
    if (
      nameLower === 'impact tremors' ||
      nameLower === 'purphoros, god of the forge' ||
      nameLower === "cathars' crusade"
    ) {
      return !isSelf && enteredIsCrea && entered.controllerId === perm.controllerId;
    }
    if (nameLower === 'the great henge') {
      return !isSelf && enteredIsCrea && !entered.isToken && entered.controllerId === perm.controllerId;
    }
    if (nameLower === 'satoru, the infiltrator') {
      if (!isSelf && (!enteredIsCrea || entered.isToken || entered.controllerId !== perm.controllerId)) {
        return false;
      }
      const fromCast = Boolean(context.enteredFromCast || context.wasCast);
      if (!fromCast) return true;
      if (context.manaSpent !== undefined) return context.manaSpent === 0;
      const rawSpent = getInternalTagValue(entered, 'cast_mana_spent');
      return rawSpent !== null && parseInt(rawSpent, 10) === 0;
    }
    if (nameLower === 'guardian project') {
      if (isSelf || !enteredIsCrea || entered.isToken || entered.controllerId !== perm.controllerId) {
        return false;
      }
      const enteredName = entered.card.name.trim().toLowerCase();
      const dupOnBf = state.zones.battlefield.some((id) => {
        if (id === entered.instanceId) return false;
        const c = state.cards[id];
        const cIsCrea = c
          ? enteredLm?.[id]
            ? enteredLm[id].isCreature
            : isActiveCreature(c, state.turnNumber)
          : false;
        return c && !isPhasedOut(c) && c.controllerId === perm.controllerId && cIsCrea && c.card.name.trim().toLowerCase() === enteredName;
      });
      const dupInGy = (state.zones.graveyards[perm.controllerId] ?? []).some((id) => {
        const c = state.cards[id];
        return c && isCreature(c.card) && c.card.name.trim().toLowerCase() === enteredName;
      });
      return !dupOnBf && !dupInGy;
    }
    if (nameLower === "garruk's uprising" || nameLower === 'elemental bond') {
      if (eff.id.includes('_self_etb')) return isSelf;
      if (isSelf || !enteredIsCrea || entered.controllerId !== perm.controllerId) return false;
      const minP = nameLower === 'elemental bond' ? 3 : 4;
      return (getEffectivePowerToughness(state, entered.instanceId, getLayerMap ? getLayerMap() : undefined)?.power ?? 0) >= minP;
    }
    if (nameLower === 'soul warden' || nameLower === "soul's attendant") {
      return !isSelf && enteredIsCrea;
    }
    if (nameLower === 'suture priest') {
      if (isSelf || !enteredIsCrea) return false;
      // Legacy combined single effect handles both; split own/opp triggers (e.g. t2k_suture_priest_own_etb / _opp_etb) filter strictly!
      if (eff.id === 't2k_suture_priest_etb') return true;
      if (eff.id.includes('_opp_') || /\bopponent\b|\bopposing\b/.test(desc)) {
        return entered.controllerId !== perm.controllerId;
      }
      if (eff.id.includes('_own_') || /\byou\s+control\b|\bunder\s+your\s+control\b|\byour\s+creature\b/.test(desc)) {
        return entered.controllerId === perm.controllerId;
      }
      return true;
    }
    if (nameLower === 'welcoming vampire') {
      if (isSelf || !isCreature(entered.card) || entered.controllerId !== perm.controllerId) return false;
      return (getEffectivePowerToughness(state, entered.instanceId, getLayerMap ? getLayerMap() : undefined)?.power ?? 99) <= 2;
    }
    if (/^evolve\b/.test(desc.trim()) || /\bevolve\s*[—.]/.test(desc)) {
      // CR 702.100a: Whenever another creature enters under your control, if it has greater power or toughness than this creature
      if (isSelf || !enteredIsCrea || entered.controllerId !== perm.controllerId) return false;
      const lMap = getLayerMap ? getLayerMap() : undefined;
      const selfPt = getEffectivePowerToughness(state, perm.instanceId, lMap);
      const entPt = getEffectivePowerToughness(state, entered.instanceId, lMap);
      if (!selfPt || !entPt) return false;
      return entPt.power > selfPt.power || entPt.toughness > selfPt.toughness;
    }
    if (
      /^living\s+weapon\b|^for\s+mirrodin\b|^job\s+select\b|^hideaway\b|^backup\s+\d+\b/.test(
        desc.trim()
      )
    ) {
      return isSelf;
    }
    if (nameLower === 'authority of the consuls') {
      return !isSelf && isCreature(entered.card) && entered.controllerId !== perm.controllerId;
    }
    if (nameLower === 'charismatic conqueror') {
      const enteredIsArt = enteredLm?.[entered.instanceId]
        ? enteredLm[entered.instanceId].isArtifact
        : !entered.faceDown && getActiveFaceTypeLine(entered).toLowerCase().includes('artifact');
      return (
        !isSelf &&
        entered.controllerId !== perm.controllerId &&
        !entered.tapped &&
        (enteredIsArt || enteredIsCrea)
      );
    }
    if (nameLower === 'terror of the peaks') {
      return !isSelf && isCreature(entered.card) && entered.controllerId === perm.controllerId;
    }
    if (nameLower === 'kindred discovery') {
      if (eff.id === 't5_kindred_discovery_choose') return isSelf;
      if (isSelf || !isCreature(entered.card) || entered.controllerId !== perm.controllerId) return false;
      const chosenType = getInternalTagValue(perm, 'chosen_type');
      return Boolean(chosenType && cardHasSubtypeOrChangeling(state, entered, chosenType, getLayerMap));
    }
    if (nameLower === 'weftstalker ardent') {
      return !isSelf && entered.controllerId === perm.controllerId && (isCreature(entered.card) || isArtifact(entered.card));
    }
    if (nameLower === 'evelyn, the covetous') {
      return isSelf || (entered.controllerId === perm.controllerId && cardHasSubtypeOrChangeling(state, entered, 'vampire', getLayerMap));
    }
    if (nameLower === 'momo, friendly flier') {
      return !isSelf && entered.controllerId === perm.controllerId && isCreature(entered.card) && hasKeyword(getEffectiveKeywords(state, entered.instanceId, getLayerMap ? getLayerMap() : undefined), 'flying');
    }
    if (nameLower === 'high perfect morcant') {
      return isSelf || (entered.controllerId === perm.controllerId && cardHasSubtypeOrChangeling(state, entered, 'elf', getLayerMap));
    }
    if (nameLower === 'haliya, guided by light') {
      return isSelf || (entered.controllerId === perm.controllerId && (isCreature(entered.card) || isArtifact(entered.card)));
    }
    if (nameLower === 'elvish warmaster') {
      return !isSelf && entered.controllerId === perm.controllerId && cardHasSubtypeOrChangeling(state, entered, 'elf', getLayerMap);
    }
    if (nameLower === 'ingenious artillerist') {
      const enteredIsArt = enteredLm?.[entered.instanceId]
        ? enteredLm[entered.instanceId].isArtifact
        : !entered.faceDown && isArtifact(entered.card);
      return entered.controllerId === perm.controllerId && enteredIsArt;
    }
    if (nameLower === 'kappa cannoneer') {
      return isSelf || (entered.controllerId === perm.controllerId && isArtifact(entered.card));
    }
    if (nameLower === 'weapons manufacturing') {
      return !isSelf && entered.controllerId === perm.controllerId && !entered.isToken && isArtifact(entered.card);
    }
    if (nameLower === 'tome of legends') {
      return Boolean(entered.isCommander && entered.controllerId === perm.controllerId);
    }
    if (nameLower === "trespasser's curse") {
      const enchantedPid =
        getInternalTagValue(perm, 'enchanted_player') ??
        (perm.attachedTo && state.players.some((p) => p.id === perm.attachedTo) ? perm.attachedTo : null);
      return Boolean(enchantedPid && enteredIsCrea && entered.controllerId === enchantedPid);
    }
    if (nameLower === 'satoru umezawa') {
      // Triggers ONLY when activating a Ninjutsu ability (fired explicitly from Ninjutsu activation), NEVER on normal ETB!
      return false;
    }
    if (nameLower === 'misleading signpost' || nameLower === 'windshaper planetar') {
      return isSelf && state.step === 'declare_attackers';
    }
    if (nameLower === 'rose room treasurer') {
      return !isSelf && enteredIsCrea && entered.controllerId === perm.controllerId;
    }
    if (nameLower === 'sarinth steelseeker' || nameLower === 'teething wurmlet') {
      const lMap = getLayerMap ? getLayerMap() : undefined;
      const enteredIsArt = lMap?.[entered.instanceId]
        ? lMap[entered.instanceId].isArtifact
        : (!entered.faceDown && isArtifact(entered.card));
      return enteredIsArt && entered.controllerId === perm.controllerId;
    }
    if (nameLower === 'spectrum sentinel') {
      const lMap = getLayerMap ? getLayerMap() : undefined;
      const enteredIsLnd = lMap?.[entered.instanceId]
        ? lMap[entered.instanceId].isLand
        : (!entered.faceDown && isLand(entered.card));
      if (!enteredIsLnd || entered.controllerId === perm.controllerId) return false;
      const isBasic = lMap?.[entered.instanceId]
        ? lMap[entered.instanceId].isBasicLand
        : entered.card.typeLine.toLowerCase().includes('basic');
      return !isBasic;
    }
    if (nameLower === 'tuktuk scrapper') {
      if (isSelf) return true;
      return entered.controllerId === perm.controllerId && cardHasSubtypeOrChangeling(state, entered, 'ally', getLayerMap);
    }
    if (nameLower === 'valley mightcaller') {
      if (isSelf || entered.controllerId !== perm.controllerId) return false;
      return (
        cardHasSubtypeOrChangeling(state, entered, 'frog', getLayerMap) ||
        cardHasSubtypeOrChangeling(state, entered, 'rabbit', getLayerMap) ||
        cardHasSubtypeOrChangeling(state, entered, 'raccoon', getLayerMap) ||
        cardHasSubtypeOrChangeling(state, entered, 'squirrel', getLayerMap)
      );
    }
    if (nameLower === 'valley questcaller') {
      if (isSelf || entered.controllerId !== perm.controllerId) return false;
      const matchesKindred =
        cardHasSubtypeOrChangeling(state, entered, 'rabbit', getLayerMap) ||
        cardHasSubtypeOrChangeling(state, entered, 'bat', getLayerMap) ||
        cardHasSubtypeOrChangeling(state, entered, 'bird', getLayerMap) ||
        cardHasSubtypeOrChangeling(state, entered, 'mouse', getLayerMap);
      if (!matchesKindred) return false;
      if (context.batchedTriggerKeys) {
        const bKey = `vq_${perm.instanceId}`;
        if (context.batchedTriggerKeys.has(bKey)) return false;
        context.batchedTriggerKeys.add(bKey);
      }
      return true;
    }
    if (nameLower === 'season of growth') {
      return enteredIsCrea && entered.controllerId === perm.controllerId;
    }
    if (nameLower === 'spiked corridor // torture pit' || nameLower === 'spiked corridor') {
      return isSelf && getInternalTagValue(perm, 'room_door_0') === '1';
    }
    if (nameLower === 'pollywog prodigy') {
      if (isSelf || entered.controllerId !== perm.controllerId || !isCreature(entered.card)) return false;
      const lMap = getLayerMap ? getLayerMap() : undefined;
      const selfPt = getEffectivePowerToughness(state, perm.instanceId, lMap);
      const entPt = getEffectivePowerToughness(state, entered.instanceId, lMap);
      return Boolean(selfPt && entPt && (entPt.power > selfPt.power || entPt.toughness > selfPt.toughness));
    }
    if (
      nameLower === 'claim jumper' ||
      nameLower === 'aven interrupter' ||
      nameLower === 'guardian of faith' ||
      nameLower === 'karmic guide' ||
      nameLower === 'moonshaker cavalry' ||
      nameLower === 'loran of the third path' ||
      nameLower === 'elanor gardner' ||
      nameLower === 'rhoda, geist avenger' ||
      nameLower === 'sharae of numbing depths' ||
      nameLower === 'thickest in the thicket' ||
      nameLower === 'coin of fate' ||
      nameLower === 'honest work' ||
      nameLower === 'journey to nowhere' ||
      nameLower === 'angel of sanctions' ||
      nameLower === 'killer service' ||
      nameLower === 'illusions of grandeur' ||
      nameLower === 'volatile stormdrake' ||
      nameLower === 'colossification' ||
      nameLower === "hydra's growth" ||
      nameLower === 'shielding plax' ||
      nameLower === "traveler's cloak" ||
      nameLower === 'glimmer lens' ||
      nameLower === 'kyoshi battle fan' ||
      nameLower === 'court of ardenvale' ||
      nameLower === 'court of garenbrig' ||
      nameLower === 'nowhere to run' ||
      nameLower === 'oblivion ring' ||
      nameLower === 'solitary sanctuary' ||
      nameLower === 'stasis snare' ||
      nameLower === 'trail of crumbs' ||
      nameLower === 'isochron scepter' ||
      nameLower === 'lembas' ||
      nameLower === "mogis's marauder" ||
      nameLower === 'palace jailer' ||
      nameLower === 'primaris eliminator' ||
      nameLower === 'quickling' ||
      nameLower === 'resolute archangel' ||
      nameLower === 'seasoned dungeoneer' ||
      nameLower === 'selfless safewright' ||
      nameLower === 'selfless squire' ||
      nameLower === 'setzer, wandering gambler' ||
      nameLower === 'shadow puppeteers' ||
      nameLower === 'shrieking drake' ||
      nameLower === 'songcrafter mage' ||
      nameLower === 'topplegeist' ||
      nameLower === 'tough cookie' ||
      nameLower === 'vedalken plotter'
    ) {
      return isSelf;
    }
    if (nameLower === 'lunarch veteran // luminous phantom') {
      return !isSelf && perm.activeFaceIndex !== 1 && entered.controllerId === perm.controllerId && isCreature(entered.card);
    }
    if (nameLower === 'cayth, famed mechanist') {
      if (eff.id.endsWith('_0')) return isSelf;
      return !isSelf && !entered.isToken && entered.controllerId === perm.controllerId && isCreature(entered.card);
    }
    if (/\bfabricat(?:e|ing)\b|\bfor\s+mirrodin\b|\bliving\s+weapon\b/.test(desc)) {
      return isSelf;
    }
    if (nameLower === 'selvala, heart of the wilds') {
      if (isSelf || !isCreature(entered.card)) return false;
      const lMap = getLayerMap ? getLayerMap() : undefined;
      const enteredP = getEffectivePowerToughness(state, entered.instanceId, lMap)?.power ?? 0;
      let maxOtherP = -999;
      for (const bid of state.zones.battlefield) {
        if (bid === entered.instanceId) continue;
        const other = state.cards[bid];
        if (!other || isPhasedOut(other) || !isCreature(other.card)) continue;
        maxOtherP = Math.max(maxOtherP, getEffectivePowerToughness(state, bid, lMap)?.power ?? 0);
      }
      return enteredP > maxOtherP;
    }
    if (nameLower === 'tribute to the world tree') {
      return isCreature(entered.card) && entered.controllerId === perm.controllerId;
    }
    if (nameLower === 'surrak and goreclaw') {
      return !isSelf && !entered.isToken && isCreature(entered.card) && entered.controllerId === perm.controllerId;
    }
    if (nameLower === 'bramble sovereign') {
      return !isSelf && !entered.isToken && isCreature(entered.card);
    }
    if (nameLower === 'kodama of the east tree') {
      if (isSelf || entered.controllerId !== perm.controllerId) return false;
      if (getInternalTagValue(entered, 'kodama_placed') === String(state.turnNumber)) return false;
      const maxMv = entered.card.cmc ?? 0;
      const hand = state.zones.hands[perm.controllerId] ?? [];
      return hand.some((hid) => {
        const hc = state.cards[hid];
        return Boolean(hc && isPermanentCard(hc.card) && (hc.card.cmc ?? 0) <= maxMv);
      });
    }
    if (nameLower === 'honored dreyleader') {
      if (eff.id.includes('_self_etb')) return isSelf;
      if (isSelf || entered.controllerId !== perm.controllerId) return false;
      return (
        cardHasSubtypeOrChangeling(state, entered, 'squirrel') ||
        entered.card.typeLine.toLowerCase().includes('food')
      );
    }
    if (nameLower === 'soul of the harvest') {
      return !isSelf && !entered.isToken && isCreature(entered.card) && entered.controllerId === perm.controllerId;
    }
  }

  if (condition === 'beginning_of_combat') {
    if (nameLower === 'helm of the host') {
      // CR 603.4: Helm of the Host has NO intervening-if clause — it always triggers at your beginning of combat
      // (and simply creates no token on resolution if not attached to a creature).
      return context.actorPlayerId === perm.controllerId;
    }
    if (nameLower === 'unnatural growth') {
      return true;
    }
    if (
      nameLower === 'nightmare' &&
      /if\s+a\s+card\s+was\s+put\s+into\s+exile\s+this\s+turn/i.test(perm.card.oracleText ?? '')
    ) {
      return context.actorPlayerId === perm.controllerId && hasCardBeenExiledThisTurn(state);
    }
  }

  if (condition === 'draw_step') {
    if (nameLower === 'howling mine') {
      return !perm.tapped;
    }
    if (nameLower === 'mana vault') {
      return context.actorPlayerId === perm.controllerId && perm.tapped;
    }
    if (nameLower === 'nekusar, the mindrazer' || nameLower === 'kami of the crescent moon' || nameLower === 'font of mythos') {
      return true;
    }
  }

  if (condition === 'attacks') {
    const attacker = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
    if (!attacker) return false;

    if (nameLower === 'noble hierarch' || nameLower === 'ignoble hierarch' || /\bexalted\b/.test(desc)) {
      const atkCount =
        state.combat.attackers.length > 0
          ? state.combat.attackers.length
          : parseInt(getInternalTagValue(attacker, 'declared_attackers_batch') ?? '0', 10) || 0;
      return (
        isCreature(attacker.card) &&
        attacker.controllerId === perm.controllerId &&
        atkCount === 1
      );
    }
    if (
      nameLower === 'sword of the animist' ||
      nameLower === "songbirds' blessing" ||
      nameLower === "explorer's scope" ||
      nameLower === 'pip-boy 3000' ||
      nameLower === 'two-handed axe // sweeping cleave' ||
      nameLower === 'two-handed axe'
    ) {
      return perm.attachedTo === attacker.instanceId;
    }
    if (nameLower === 'idolized') {
      if (perm.attachedTo !== attacker.instanceId) return false;
      const lMap = getLayerMap ? getLayerMap() : undefined;
      if (lMap?.[attacker.instanceId]?.abilitiesRemoved) return false;
      const atkCount =
        state.combat.attackers.length > 0
          ? state.combat.attackers.length
          : parseInt(getInternalTagValue(attacker, 'declared_attackers_batch') ?? '0', 10) || 0;
      return atkCount === 1;
    }
    if (nameLower === 'glimmer lens') {
      if (perm.attachedTo !== attacker.instanceId) return false;
      const atkCount =
        state.combat.attackers.length > 0
          ? state.combat.attackers.length
          : parseInt(getInternalTagValue(attacker, 'declared_attackers_batch') ?? '0', 10) || 0;
      if (atkCount < 2) return false;
      return claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'paladin class') {
      const curLvl = parseInt(getInternalTagValue(perm, 'class_level') ?? '1', 10) || 1;
      if (curLvl < 3) return false;
      if (!isCreature(attacker.card) || attacker.controllerId !== perm.controllerId) return false;
      return claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'trouble in pairs') {
      if (attacker.controllerId === perm.controllerId) return false;
      const attackersAtMe =
        state.combat.attackers.length > 0
          ? state.combat.attackers.filter((a) => a.defendingPlayerId === perm.controllerId).length
          : parseInt(getInternalTagValue(attacker, `declared_atk_def_${perm.controllerId}`) ?? '0', 10) || 0;
      if (attackersAtMe < 2) return false;
      return claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'kaalia of the vast') {
      return isSelf && !context.attackingPlaneswalker;
    }
    if (
      nameLower === 'ilharg, the raze-boar' ||
      nameLower === 'rhys the exiled' ||
      nameLower === "smuggler's copter" ||
      nameLower === 'katara, waterbending master' ||
      nameLower === 'edgar, master machinist' ||
      nameLower === 'restless reef' ||
      nameLower === 'sunset saboteur' ||
      nameLower === 'nefashu' ||
      nameLower === 'steel-plume marshal'
    ) {
      return isSelf;
    }
    if (nameLower === 'seasoned dungeoneer') {
      const lMap = getLayerMap ? getLayerMap() : undefined;
      const atkIsCrea = lMap?.[attacker.instanceId]
        ? lMap[attacker.instanceId].isCreature
        : isActiveCreature(attacker, state.turnNumber);
      if (!atkIsCrea || attacker.controllerId !== perm.controllerId) return false;
      return claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'seasoned warrenguard') {
      // Non-intervening-if: "Whenever this creature attacks, it gets +2/+0 until end of turn if you control a token."
      return isSelf;
    }
    if (nameLower === 'selfless samurai') {
      const atkCount =
        state.combat.attackers.length > 0
          ? state.combat.attackers.length
          : parseInt(getInternalTagValue(attacker, 'declared_attackers_batch') ?? '0', 10) || 0;
      if (atkCount !== 1 || attacker.controllerId !== perm.controllerId) return false;
      return (
        cardHasSubtypeOrChangeling(state, attacker, 'samurai', getLayerMap) ||
        cardHasSubtypeOrChangeling(state, attacker, 'warrior', getLayerMap)
      );
    }
    if (nameLower === 'shadow puppeteers') {
      if (attacker.controllerId !== perm.controllerId) return false;
      const lMap = getLayerMap ? getLayerMap() : undefined;
      return hasKeyword(getEffectiveKeywords(state, attacker.instanceId, lMap), 'flying');
    }
    if (nameLower === 'warren warleader') {
      return isCreature(attacker.card) && attacker.controllerId === perm.controllerId && claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'byrke, long ear of the law') {
      return isCreature(attacker.card) && attacker.controllerId === perm.controllerId && (attacker.counters['+1/+1'] ?? 0) > 0;
    }
    if (nameLower === "banon, the returners' leader") {
      return isCreature(attacker.card) && attacker.controllerId === perm.controllerId && claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'tome of legends') {
      return Boolean(attacker.isCommander && attacker.controllerId === perm.controllerId);
    }
    if (nameLower === 'lightmine field') {
      return isCreature(attacker.card) && claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'military intelligence' || nameLower === 'firemane commando' || nameLower === 'twenty-toed toad') {
      const atkCount =
        state.combat.attackers.length > 0
          ? state.combat.attackers.length
          : parseInt(getInternalTagValue(attacker, 'declared_attackers_batch') ?? '0', 10) || 0;
      if (atkCount < 2) return false;
      if (attacker.controllerId !== perm.controllerId) {
        return false;
      }
      return claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'scourge of the throne' && eff.id === 't2k_scourge_throne_atk') {
      if (!isSelf) return false;
      const atkEntry = state.combat.attackers.find((a) => a.attackerId === attacker.instanceId);
      if (atkEntry?.defendingPlaneswalkerId || context.attackingPlaneswalker) return false;
      const defId = atkEntry?.defendingPlayerId ?? context.targetPlayerId;
      if (!defId) return false;
      const defPlayer = state.players.find((p) => p.id === defId && !p.eliminated);
      if (!defPlayer) return false;
      const maxLife = Math.max(...state.players.filter((p) => !p.eliminated).map((p) => p.life));
      if (defPlayer.life < maxLife) return false;
      return getInternalTagValue(perm, 'scourge_extra_combat_turn') !== String(state.turnNumber);
    }
    if (nameLower === 'breena, the demagogue') {
      if (attacker.controllerId === perm.controllerId && context.targetPlayerId === perm.controllerId) return false;
      return Boolean(context.targetPlayerId && context.targetPlayerId !== perm.controllerId) && claimAttackBatchOnce(state, perm, eff.id);
    }
    if (/\bmyriad\b|\bmelee\b|\bmobilize\b/.test(desc)) {
      return perm.attachedTo ? perm.attachedTo === attacker.instanceId : isSelf;
    }
    if (nameLower === 'winota, joiner of forces') {
      return (
        isCreature(attacker.card) &&
        attacker.controllerId === perm.controllerId &&
        !cardHasSubtypeOrChangeling(state, attacker, 'human')
      );
    }
    if (nameLower === 'the ur-dragon') {
      if (!isCreature(attacker.card) || attacker.controllerId !== perm.controllerId) return false;
      if (!cardHasSubtypeOrChangeling(state, attacker, 'dragon')) return false;
      return claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'adeline, resplendent cathar') {
      if (!isCreature(attacker.card) || attacker.controllerId !== perm.controllerId) return false;
      return claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'kindred discovery') {
      if (!isCreature(attacker.card) || attacker.controllerId !== perm.controllerId) return false;
      const chosenType = getInternalTagValue(perm, 'chosen_type');
      return Boolean(chosenType && cardHasSubtypeOrChangeling(state, attacker, chosenType));
    }
    if (nameLower === 'mangara, the diplomat') {
      if (attacker.controllerId === perm.controllerId) return false;
      const attackersAtMe =
        state.combat.attackers.length > 0
          ? state.combat.attackers.filter((a) => a.defendingPlayerId === perm.controllerId).length
          : parseInt(getInternalTagValue(attacker, `declared_atk_def_${perm.controllerId}`) ?? '0', 10) || 0;
      if (attackersAtMe < 2) return false;
      return claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'alibou, ancient witness') {
      if (!isCreature(attacker.card) || !isArtifact(attacker.card) || attacker.controllerId !== perm.controllerId) {
        return false;
      }
      return claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'curse of opulence' || /\benchanted\s+player\s+is\s+attacked\b/.test(desc)) {
      const enchantedPlayerId =
        getInternalTagValue(perm, 'enchanted_player') ??
        (perm.attachedTo && state.players.some((p) => p.id === perm.attachedTo) ? perm.attachedTo : null);
      if (!enchantedPlayerId) return false;
      const attacksEnchanted = state.combat.attackers.some(
        (a) =>
          !a.defendingPlaneswalkerId &&
          a.defendingPlayerId === enchantedPlayerId &&
          a.attackerId === attacker.instanceId
      );
      if (!attacksEnchanted) return false;
      return claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'aurelia, the law above') {
      const reqCount = /\bfive\b/.test(desc) ? 5 : 3;
      const atkCount =
        state.combat.attackers.length > 0
          ? state.combat.attackers.length
          : parseInt(getInternalTagValue(attacker, 'declared_attackers_batch') ?? '0', 10) || 0;
      if (atkCount < reqCount) return false;
      return claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'magda, brazen outlaw') {
      return (
        isCreature(attacker.card) &&
        attacker.controllerId === perm.controllerId &&
        cardHasSubtypeOrChangeling(state, attacker, 'dwarf', getLayerMap)
      );
    }
    if (
      /^myriad\b|^mobilize\s+\d+\b|^firebending\s+(?:\d+|x)\b|^battle\s+cry\b|^melee\b|^annihilator\s+\d+\b/.test(
        desc.trim()
      )
    ) {
      if (isEquipment(perm.card) || isAura(perm.card)) {
        return perm.attachedTo === attacker.instanceId;
      }
      return isSelf;
    }
    if (/^mentor\b/.test(desc.trim())) {
      if (!isSelf) return false;
      if (state.combat.attackers.length > 0) {
        const lMap = getLayerMap ? getLayerMap() : undefined;
        const myPow = getEffectivePowerToughness(state, perm.instanceId, lMap)?.power ?? 0;
        return state.combat.attackers.some((a) => {
          if (a.attackerId === perm.instanceId) return false;
          const ally = state.cards[a.attackerId];
          if (!ally || ally.controllerId !== perm.controllerId) return false;
          return (getEffectivePowerToughness(state, ally.instanceId, lMap)?.power ?? 0) < myPow;
        });
      }
      return true;
    }
    if (nameLower === 'ranger class') {
      const curLvl = parseInt(getInternalTagValue(perm, 'class_level') ?? '1', 10) || 1;
      if (curLvl < 2) return false;
      if (!isCreature(attacker.card) || attacker.controllerId !== perm.controllerId) return false;
      return claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'beastmaster ascension') {
      return isCreature(attacker.card) && attacker.controllerId === perm.controllerId;
    }
    if (nameLower === 'the unbeatable squirrel girl' || nameLower === 'elder gargaroth') {
      return isSelf;
    }
    if (nameLower === 'najeela, the blade-blossom') {
      return isCreature(attacker.card) && cardHasSubtypeOrChangeling(state, attacker, 'warrior', getLayerMap);
    }
  }

  if (condition === 'deals_combat_damage_to_player') {
    const src = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
    if (!src) return false;

    if (nameLower === 'kediss, emberclaw familiar') {
      return (
        src.isCommander &&
        src.controllerId === perm.controllerId &&
        Boolean(context.targetPlayerId && context.targetPlayerId !== perm.controllerId)
      );
    }
    if (nameLower === 'gonti, night minister') {
      return (
        isCreature(src.card) &&
        Boolean(context.targetPlayerId && context.targetPlayerId !== perm.controllerId)
      );
    }

    if (
      nameLower === 'curiosity' ||
      nameLower === 'keen sense' ||
      nameLower === 'ophidian eye' ||
      nameLower === 'sword of feast and famine' ||
      nameLower === 'sword of fire and ice' ||
      nameLower === 'buster sword' ||
      nameLower === 'sword of wealth and power' ||
      nameLower === 'the key to the vault'
    ) {
      return perm.attachedTo === src.instanceId;
    }
    if (nameLower === 'combat research' || nameLower === 'sixth sense') {
      if (perm.attachedTo !== src.instanceId) return false;
      const lMap = getLayerMap ? getLayerMap() : undefined;
      return !lMap?.[src.instanceId]?.abilitiesRemoved;
    }
    if (nameLower === 'the falcon, airship restored') {
      return isSelf;
    }
    if (nameLower === 'edric, spymaster of trest' || nameLower === 'gix, yawgmoth praetor' || nameLower === 'gonti, night minister') {
      return isCreature(src.card) && context.targetPlayerId !== perm.controllerId;
    }
    if (nameLower === 'kodama of the west tree') {
      return src.controllerId === perm.controllerId && isModifiedCreature(state, src);
    }
    if (nameLower === 'frostcliff siege') {
      return isCreature(src.card) && src.controllerId === perm.controllerId;
    }
    if (
      nameLower === 'ancient copper dragon' ||
      nameLower === 'hellkite tyrant' ||
      nameLower === 'battle angels of tyr' ||
      nameLower === 'unstoppable slasher' ||
      nameLower === 'silent hallcreeper' ||
      nameLower === 'ink-eyes, servant of oni' ||
      nameLower === 'lightning, army of one' ||
      nameLower === 'sea-dasher octopus'
    ) {
      return isSelf;
    }
    if (nameLower === 'etali, primal conqueror // etali, primal sickness') {
      return isSelf && perm.activeFaceIndex === 1;
    }
    if (/\bon\s+combat\s+damage\s+to\s+player\b/.test(desc)) {
      if (isEquipment(perm.card) || isAura(perm.card)) {
        return perm.attachedTo === src.instanceId;
      }
      return isSelf;
    }
    if (
      nameLower === 'toski, bearer of secrets' ||
      nameLower === 'ohran frostfang' ||
      nameLower === 'bident of thassa' ||
      nameLower === 'tandem lookout'
    ) {
      return isCreature(src.card) && src.controllerId === perm.controllerId;
    }
    if (nameLower === 'curiosity crafter') {
      return isCreature(src.card) && src.isToken && src.controllerId === perm.controllerId;
    }
    if (nameLower === 'kutzil, malamet exemplar') {
      if (src.controllerId !== perm.controllerId) return false;
      const lMap = getLayerMap ? getLayerMap() : undefined;
      const curPt = getEffectivePowerToughness(state, src.instanceId, lMap);
      const baseP = curPt?.basePower ?? parsePrintedPower(src.card.power);
      return Boolean(curPt && baseP !== null && curPt.power > baseP);
    }
    if (nameLower === 'quartzwood crasher') {
      if (!isCreature(src.card) || src.controllerId !== perm.controllerId) return false;
      const lMap = getLayerMap ? getLayerMap() : undefined;
      return hasKeyword(getEffectiveKeywords(state, src.instanceId, lMap), 'trample');
    }
    if (nameLower === "yuriko, the tiger's shadow") {
      const lMap = getLayerMap ? getLayerMap() : undefined;
      const srcIsCrea = lMap?.[src.instanceId]
        ? lMap[src.instanceId].isCreature
        : isActiveCreature(src, state.turnNumber);
      return (
        srcIsCrea &&
        src.controllerId === perm.controllerId &&
        cardHasSubtypeOrChangeling(state, src, 'ninja', getLayerMap)
      );
    }
    if (
      nameLower === "nashi, moon sage's scion" ||
      nameLower === 'shoreline looter' ||
      nameLower === 'thief of sanity'
    ) {
      return isSelf;
    }
    if (nameLower === 'setzer, wandering gambler') {
      return (
        src.controllerId === perm.controllerId &&
        cardHasSubtypeOrChangeling(state, src, 'vehicle', getLayerMap)
      );
    }
    if (nameLower === 'the odd acorn gang') {
      if (
        !isCreature(src.card) ||
        src.controllerId !== perm.controllerId ||
        !cardHasSubtypeOrChangeling(state, src, 'squirrel')
      ) {
        return false;
      }
      const batchKey = `odd_acorn_${perm.instanceId}_${context.targetPlayerId ?? 'any'}`;
      if (context.batchedTriggerKeys) {
        if (context.batchedTriggerKeys.has(batchKey)) return false;
        context.batchedTriggerKeys.add(batchKey);
      }
      return true;
    }
  }

  if (condition === 'dies') {
    const dead = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
    if (!dead) return false;
    if (/\bnontoken\b/.test(desc) && dead.isToken) return false;
    const deadWasCrea = dead.lastKnownInfo !== undefined ? dead.lastKnownInfo.isCreature : isCreature(dead.card);

    if (nameLower === 'skullclamp') {
      const detached = getInternalTagValue(perm, 'just_detached_from');
      return (
        perm.attachedTo === dead.instanceId ||
        detached === `${dead.instanceId}@${state.actionSequence}`
      );
    }
    if (nameLower === 'meren of clan nel toth') {
      return !isSelf && deadWasCrea && context.actorPlayerId === perm.controllerId;
    }
    if (nameLower === 'blood artist') {
      return deadWasCrea;
    }
    if (nameLower === 'morbid opportunist') {
      if (isSelf || !deadWasCrea) return false;
      const key = `morbid_opp_t${state.turnNumber}`;
      if (getInternalTagValue(perm, key) === '1') return false;
      setInternalTag(perm, key, '1');
      return true;
    }
    if (nameLower === 'syr konrad, the grim' || nameLower === 'falkenrath noble') {
      return !isSelf && deadWasCrea;
    }
    if (nameLower === 'cruel celebrant') {
      return (
        (deadWasCrea || isPlaneswalker(dead.card)) &&
        context.actorPlayerId === perm.controllerId
      );
    }
    if (
      nameLower === 'zulaport cutthroat' ||
      nameLower === 'bastion of remembrance' ||
      nameLower === 'the meathook massacre' ||
      nameLower === 'pitiless plunderer'
    ) {
      return deadWasCrea && context.actorPlayerId === perm.controllerId;
    }
    if (nameLower === 'wilhelt, the rotcleaver') {
      if (isSelf || !deadWasCrea || context.actorPlayerId !== perm.controllerId) return false;
      if (!cardHasSubtypeOrChangeling(state, dead, 'zombie', getLayerMap)) return false;
      if (hasKeyword(getEffectiveKeywords(state, dead.instanceId, getLayerMap ? getLayerMap() : undefined), 'decayed')) return false;
      return true;
    }
    if (nameLower === 'midnight reaper' || nameLower === 'grim haruspex' || nameLower === 'pawn of ulamog') {
      return !isSelf && !dead.isToken && deadWasCrea && context.actorPlayerId === perm.controllerId;
    }
    if (nameLower === 'shelob, child of ungoliant') {
      if (isSelf || !deadWasCrea) return false;
      const dmgTag = getInternalTagValue(dead, `damaged_by_spider_t${state.turnNumber}`);
      return dmgTag === perm.controllerId;
    }
    if (nameLower === 'starfield mystic') {
      return !isSelf && isEnchantment(dead.card) && context.actorPlayerId === perm.controllerId;
    }
    if (nameLower === 'karmic justice') {
      const deadCtrl = context.actorPlayerId ?? dead.controllerId;
      return Boolean(
        !isSelf &&
          deadCtrl === perm.controllerId &&
          !deadWasCrea &&
          context.destroyedByPlayerId &&
          context.destroyedByPlayerId !== perm.controllerId
      );
    }
    if (
      nameLower === 'enduring curiosity' ||
      nameLower === 'enduring innocence' ||
      nameLower === 'enduring vitality'
    ) {
      return (
        isSelf &&
        deadWasCrea &&
        getInternalTagValue(dead, 'died_as_noncreature_enchantment') !== String(state.actionSequence)
      );
    }
    if (
      nameLower === 'unstoppable slasher' ||
      nameLower === 'ilharg, the raze-boar' ||
      nameLower === 'vigor' ||
      nameLower === 'murderous rider // swift end' ||
      nameLower === 'spirit loop' ||
      nameLower === 'lembas' ||
      nameLower === 'power depot' ||
      nameLower === 'nested shambler'
    ) {
      return isSelf;
    }
    if (nameLower === 'soulcatcher') {
      if (!deadWasCrea) return false;
      // Prefer CR 608.2h LKI keywords captured BEFORE moveCardToZone cleared granted/temp keywords (respects Humility & face-down!).
      if (dead.lastKnownInfo) {
        return hasKeyword(dead.lastKnownInfo.keywords ?? [], 'flying');
      }
      if (dead.faceDown) return false;
      const lMap = getLayerMap ? getLayerMap() : undefined;
      if (lMap?.[dead.instanceId]) {
        return hasKeyword(lMap[dead.instanceId].keywords, 'flying');
      }
      return hasKeyword(
        [...(dead.card.keywords ?? []), ...(dead.grantedKeywords ?? []), ...(dead.tempGrantedKeywords ?? [])],
        'flying'
      );
    }
    if (nameLower === 'black market') {
      return deadWasCrea;
    }
    if (nameLower === 'elderfang venom') {
      return (
        deadWasCrea &&
        context.actorPlayerId === perm.controllerId &&
        cardHasSubtypeOrChangeling(state, dead, 'elf', getLayerMap)
      );
    }
    if (nameLower === 'revel in riches') {
      return deadWasCrea && context.actorPlayerId !== perm.controllerId;
    }
    if (
      nameLower === 'ojer taq, deepest foundation // temple of civilization' ||
      nameLower === 'ojer axonil, deepest might // temple of power' ||
      nameLower === 'ojer kaslem, deepest growth // temple of cultivation' ||
      nameLower === 'ojer pakpatiq, deepest epoch // temple of cyclical time'
    ) {
      return isSelf && (context.previousActiveFaceIndex ?? perm.activeFaceIndex ?? 0) === 0;
    }
    if (nameLower === 'bloodchief ascension') {
      return !isSelf && context.actorPlayerId !== perm.controllerId && (perm.counters['quest'] ?? 0) >= 3;
    }
    if (nameLower === 'dingus staff') {
      return deadWasCrea;
    }
    if (nameLower === 'grave betrayal') {
      return !isSelf && deadWasCrea && !dead.isToken && context.actorPlayerId !== perm.controllerId;
    }
    if (nameLower === 'prowess of the fair') {
      return !isSelf && !dead.isToken && context.actorPlayerId === perm.controllerId && cardHasSubtypeOrChangeling(state, dead, 'elf', getLayerMap);
    }
    if (nameLower === 'massacre wurm') {
      return !isSelf && deadWasCrea && context.actorPlayerId !== perm.controllerId;
    }
    if (nameLower === 'zurgo helmsmasher') {
      return !isSelf && deadWasCrea && wasCreatureDamagedBySourceThisTurn(state, dead, perm.instanceId);
    }
  }

  if (condition === 'cast_spell') {
    const isOwnCast = context.actorPlayerId === perm.controllerId;
    if (nameLower === 'baral, chief of compliance') {
      return Boolean(context.counteredSpell && isOwnCast);
    }
    if (context.counteredSpell) return false;
    const spell = context.spellCard;
    if (!spell) return false;
    if (!matchesCastManaSpentGate(spell, context, desc)) return false;
    if (nameLower === 'sram, senior edificer') {
      if (!isOwnCast) return false;
      const tl = spell.card.typeLine.toLowerCase();
      return isAura(spell.card) || tl.includes('equipment') || tl.includes('vehicle');
    }
    if (nameLower === "vanquisher's banner") {
      if (!isOwnCast || !isCreature(spell.card)) return false;
      const chosenType = getInternalTagValue(perm, 'chosen_type');
      return Boolean(chosenType && cardHasSubtypeOrChangeling(state, spell, chosenType));
    }
    if (nameLower === 'esper sentinel') {
      if (isOwnCast || isCreature(spell.card)) return false;
      const casterKey = `esper_seen_${context.actorPlayerId ?? 'opp'}_t${state.turnNumber}`;
      if (getInternalTagValue(perm, casterKey) === '1') return false;
      setInternalTag(perm, casterKey, '1');
      return true;
    }
    if (nameLower === 'mangara, the diplomat' || nameLower === 'trouble in pairs') {
      if (isOwnCast) return false;
      const caster = state.players.find((p) => p.id === context.actorPlayerId);
      return (caster?.cardsCastThisTurn ?? 0) === 2;
    }
    if (nameLower === 'niblis of frost') {
      if (!isOwnCast) return false;
      if (eff.id === 'f3_niblis_prowess' || /\bprowess\b/.test(desc)) {
        return !isCreature(spell.card);
      }
      return isInstant(spell.card) || isSorcery(spell.card);
    }
    if (nameLower === 'voracious tome-skimmer') {
      const activeP = state.players[state.activePlayerIndex];
      return isOwnCast && Boolean(activeP && activeP.id !== perm.controllerId);
    }
    if (nameLower === 'weeping angel') {
      return !isOwnCast && isCreature(spell.card);
    }
    if (nameLower === 'jeskai ascendancy') {
      return isOwnCast && !isCreature(spell.card);
    }
    if (nameLower === 'season of growth') {
      if (!isOwnCast) return false;
      const cardTargets = (context.spellTargets ?? []).filter((t) => t.type === 'card');
      return cardTargets.some((t) => {
        const tc = state.cards[t.instanceId];
        return Boolean(tc && tc.controllerId === perm.controllerId && isActiveCreature(tc, state.turnNumber));
      });
    }
    if (nameLower === 'lotho, corrupt shirriff') {
      const caster = state.players.find((p) => p.id === context.actorPlayerId);
      return (caster?.cardsCastThisTurn ?? 0) === 2;
    }
    if (nameLower === 'arcane bombardment') {
      if (!isOwnCast || (!isInstant(spell.card) && !isSorcery(spell.card))) return false;
      const instSorcKey = `ab_seen_t${state.turnNumber}`;
      if (getInternalTagValue(perm, instSorcKey) === '1') return false;
      setInternalTag(perm, instSorcKey, '1');
      return true;
    }
    if (nameLower === 'ivy, gleeful spellthief') {
      const cardTargets = (context.spellTargets ?? []).filter((t) => t.type === 'card');
      if ((context.spellTargets ?? []).length !== 1 || cardTargets.length !== 1) return false;
      const onlyTgt = state.cards[cardTargets[0].instanceId];
      return Boolean(onlyTgt && isCreature(onlyTgt.card) && onlyTgt.instanceId !== perm.instanceId);
    }
    if (nameLower === 'the council of four') {
      const activePlayer = state.players[state.activePlayerIndex];
      if (activePlayer?.id !== context.actorPlayerId) return false;
      const caster = state.players.find((p) => p.id === context.actorPlayerId);
      return (caster?.cardsCastThisTurn ?? 0) === 2;
    }
    if (nameLower === 'up the beanstalk') {
      const parsedSpellCost = parseManaCost(spell.card.manaCost);
      const effectiveMv = (spell.card.cmc ?? 0) + parsedSpellCost.xCount * Math.max(0, context.xValue ?? 0);
      return isOwnCast && effectiveMv >= 5;
    }
    if (nameLower === 'gwenna, eyes of gaea') {
      return isOwnCast && isCreature(spell.card) && (parsePrintedPower(spell.card.power) ?? 0) >= 5;
    }
    if (nameLower === 'glademuse') {
      const activePlayer = state.players[state.activePlayerIndex];
      return Boolean(context.actorPlayerId && activePlayer?.id !== context.actorPlayerId);
    }
    if (nameLower === 'dancing from dark to dawn') {
      // Whenever you cast a spell during an opponent's turn (ANY spell, NOT during your own turn!)
      const activePlayer = state.players[state.activePlayerIndex];
      return isOwnCast && Boolean(activePlayer && activePlayer.id !== perm.controllerId);
    }
    if (nameLower === 'silverback elder' || nameLower === "rhonas's monument") {
      return isOwnCast && isCreature(spell.card);
    }
    if (nameLower === 'volo, guide to monsters') {
      if (!isOwnCast || !isCreature(spell.card)) return false;
      const extractCardSubtypes = (card: CardData, activeFaceIndex?: number): string[] => {
        const rawFaceTl =
          activeFaceIndex !== undefined && card.cardFaces?.[activeFaceIndex]?.typeLine
            ? card.cardFaces[activeFaceIndex].typeLine
            : (card.cardFaces?.[0]?.typeLine ?? card.typeLine);
        // Strip Adventure / DFC back-face after `//` so `Creature — Faerie Rogue // Instant — Adventure` NEVER leaks `//` or `adventure`!
        const tl = rawFaceTl.split('//')[0].trim();
        const dashIdx = tl.indexOf('—');
        if (dashIdx === -1) return [];
        return tl
          .slice(dashIdx + 1)
          .replace(/\bTime\s+Lord\b/gi, 'Time_Lord')
          .split(/\s+/)
          .map((s) => s.trim().toLowerCase())
          .filter((s) => Boolean(s) && !NON_CREATURE_SUBTYPES.has(s));
      };
      const spellIsChangeling =
        hasKeyword(spell.card.keywords ?? [], 'changeling') ||
        /\bchangeling\b/i.test(spell.card.oracleText ?? '');
      const spellSubs = extractCardSubtypes(spell.card, spell.activeFaceIndex);
      if (!spellIsChangeling && spellSubs.length === 0) return true;
      const lMap = getLayerMap ? getLayerMap() : null;
      const hasSharedTypeWith = (other: CardInstance, onBattlefield: boolean): boolean => {
        const chars = onBattlefield ? lMap?.[other.instanceId] : undefined;
        const otherIsCrea = onBattlefield
          ? (chars ? chars.isCreature : isActiveCreature(other, state.turnNumber))
          : isCreature(other.card);
        if (!otherIsCrea) return false;
        const otherIsChangeling = onBattlefield && chars
          ? !chars.abilitiesRemoved && hasKeyword(chars.keywords, 'changeling')
          : hasKeyword(other.card.keywords ?? [], 'changeling') ||
            /\bchangeling\b/i.test(other.card.oracleText ?? '');
        const otherSubs =
          onBattlefield && chars
            ? chars.subtypes.map((s) => s.trim().toLowerCase()).filter((s) => Boolean(s) && !NON_CREATURE_SUBTYPES.has(s))
            : extractCardSubtypes(other.card, other.activeFaceIndex);
        if (spellIsChangeling && (otherIsChangeling || otherSubs.length > 0)) return true;
        if (otherIsChangeling && spellSubs.length > 0) return true;
        return spellSubs.some((s) => otherSubs.includes(s));
      };
      // Check creatures you control on battlefield (Layer-4-aware!)
      for (const bid of state.zones.battlefield) {
        const b = state.cards[bid];
        if (b && !isPhasedOut(b) && !b.faceDown && b.controllerId === perm.controllerId && hasSharedTypeWith(b, true)) {
          return false;
        }
      }
      // Check creature cards in your graveyard
      for (const gid of state.zones.graveyards[perm.controllerId] ?? []) {
        const g = state.cards[gid];
        if (g && hasSharedTypeWith(g, false)) {
          return false;
        }
      }
      return true;
    }
    if (nameLower === 'zhulodok, void gorger') {
      return (
        isOwnCast &&
        spell.card.colors.length === 0 &&
        spell.card.cmc >= 7 &&
        context.castFromZone === 'hand'
      );
    }
    if (/\bprowess\b/.test(desc)) {
      return isOwnCast && !isCreature(spell.card);
    }
    if (/\bextort\b/.test(desc)) {
      return isOwnCast;
    }
    if (nameLower === 'folk hero') {
      if (!isOwnCast) return false;
      const isCreaOrKindred =
        isCreature(spell.card) || /\b(?:kindred|tribal)\b/i.test(spell.card.typeLine);
      if (!isCreaOrKindred) return false;
      const lMap = getLayerMap ? getLayerMap() : undefined;
      const ownCommanders = state.zones.battlefield
        .map((id) => state.cards[id])
        .filter(
          (c): c is CardInstance =>
            Boolean(
              c &&
                !c.faceDown &&
                !isPhasedOut(c) &&
                !lMap?.[c.instanceId]?.abilitiesRemoved &&
                c.ownerId === perm.controllerId &&
                c.controllerId === perm.controllerId &&
                c.isCommander &&
                (lMap?.[c.instanceId] ? lMap[c.instanceId].isCreature : isActiveCreature(c, state.turnNumber))
            )
        );
      if (ownCommanders.length === 0) return false;
      const spellIsChangeling =
        hasKeyword(spell.card.keywords ?? [], 'changeling') ||
        /\bchangeling\b/i.test(spell.card.oracleText ?? '');
      const spellSubs = getCardSubtypesLower(spell.card).filter((s) => !NON_CREATURE_SUBTYPES.has(s));
      return ownCommanders.some((cmd) => {
        const cmdLayer = lMap?.[cmd.instanceId];
        const cmdIsChangeling =
          hasKeyword(cmdLayer?.keywords ?? cmd.card.keywords ?? [], 'changeling') ||
          (!cmdLayer?.abilitiesRemoved && /\bchangeling\b/i.test(cmd.card.oracleText ?? ''));
        const cmdSubs = (cmdLayer ? cmdLayer.subtypes.map((s) => s.toLowerCase()) : getCardSubtypesLower(cmd.card)).filter(
          (s) => !NON_CREATURE_SUBTYPES.has(s)
        );
        if (spellIsChangeling) return cmdIsChangeling || cmdSubs.length > 0;
        if (cmdIsChangeling) return spellSubs.length > 0;
        return spellSubs.some((s) => cmdSubs.includes(s));
      });
    }
    if (nameLower === 'dragonlord kolaghan') {
      if (isOwnCast) return false;
      if (!isCreature(spell.card) && !isPlaneswalker(spell.card)) return false;
      const casterGy = state.zones.graveyards[context.actorPlayerId ?? ''] ?? [];
      const spellNameLow = spell.card.name.trim().toLowerCase();
      return casterGy.some((gid) => state.cards[gid]?.card.name.trim().toLowerCase() === spellNameLow);
    }
    if (nameLower === 'kalamax, the stormsire') {
      if (!isOwnCast || !isInstant(spell.card) || !perm.tapped) return false;
      const anchor = getPlayerAnchorCard(state, perm.controllerId);
      const instantCount = anchor
        ? parseInt(getInternalTagValue(anchor, `instants_cast_t${state.turnNumber}`) ?? '1', 10) || 1
        : 1;
      return instantCount === 1;
    }
    if (nameLower === 'zimone, infinite analyst') {
      return isOwnCast && (spell.card.manaCost ?? '').toUpperCase().includes('{X}');
    }
    if (nameLower === 'legolas, master archer') {
      if (!isOwnCast) return false;
      const cardTargets = (context.spellTargets ?? []).filter((t) => t.type === 'card');
      if (/\btargets?\s+(?:legolas|~)\b/.test(desc)) {
        return cardTargets.some((t) => t.instanceId === perm.instanceId);
      }
      if (/\btargets?\s+a\s+creature\s+you\s+don't\s+control\b/.test(desc)) {
        return cardTargets.some((t) => {
          const tc = state.cards[t.instanceId];
          return Boolean(tc && tc.controllerId !== perm.controllerId && isCreature(tc.card));
        });
      }
    }
    if (nameLower === 'sokka, bold boomeranger') {
      return (
        isOwnCast &&
        (isArtifact(spell.card) || cardHasSubtypeOrChangeling(state, spell, 'lesson', getLayerMap))
      );
    }
    if (nameLower === 'alela, cunning conqueror' || nameLower === "nymris, oona's trickster") {
      if (!isOwnCast) return false;
      const activeP = state.players[state.activePlayerIndex];
      if (!activeP || activeP.id === perm.controllerId) return false;
      const caster = state.players.find((p) => p.id === context.actorPlayerId);
      return (caster?.cardsCastThisTurn ?? 0) === 1;
    }
    if (nameLower === 'katara, waterbending master') {
      if (!isOwnCast) return false;
      const activeP = state.players[state.activePlayerIndex];
      return Boolean(activeP && activeP.id !== perm.controllerId);
    }
    if (nameLower === 'insight') {
      return !isOwnCast && spell.card.colors.includes('G');
    }
    if (nameLower === 'gadwick, the wizened') {
      return isOwnCast && spell.card.colors.includes('U');
    }
    if (nameLower === 'reflections of littjara') {
      if (!isOwnCast) return false;
      const chosenType = getInternalTagValue(perm, 'chosen_type');
      if (!chosenType) return false;
      return cardHasSubtypeOrChangeling(state, spell, chosenType, getLayerMap);
    }
    if (nameLower === 'pollywog prodigy') {
      if (isOwnCast || isCreature(spell.card)) return false;
      const pPow = getEffectivePowerToughness(state, perm.instanceId, getLayerMap ? getLayerMap() : undefined)?.power ?? 0;
      return (spell.card.cmc ?? 0) < pPow;
    }
    if (nameLower === "mind's dilation") {
      if (isOwnCast) return false;
      const caster = state.players.find((p) => p.id === context.actorPlayerId);
      return (caster?.cardsCastThisTurn ?? 0) === 1;
    }
    if (nameLower === 'unbound flourishing') {
      if (!isOwnCast) return false;
      return (spell.card.manaCost ?? '').toUpperCase().includes('{X}');
    }
    if (nameLower === 'tasha, the witch queen') {
      return isOwnCast && spell.ownerId !== perm.controllerId;
    }
    if (nameLower === 'geralf, the fleshwright') {
      const activeP = state.players[state.activePlayerIndex];
      if (!isOwnCast || activeP?.id !== perm.controllerId) return false;
      const caster = state.players.find((p) => p.id === context.actorPlayerId);
      return (caster?.cardsCastThisTurn ?? 0) >= 2;
    }
    if (nameLower === 'jin-gitaxias, progress tyrant') {
      const matchesType = isArtifact(spell.card) || isInstant(spell.card) || isSorcery(spell.card);
      if (!matchesType) return false;
      const isOppAbility = /\bopponent\b/.test(desc);
      if (isOppAbility && isOwnCast) return false;
      if (!isOppAbility && !isOwnCast) return false;
      // Once-per-turn gating is enforced side-effect-free in `fireTriggers` (`isStrictOncePerTurn`)!
      return true;
    }
  }

  if (condition === 'upkeep') {
    const isOwnTurn = context.actorPlayerId === perm.controllerId;
    if (nameLower === 'simic ascendancy') {
      return isOwnTurn && (perm.counters['growth'] ?? 0) >= 20;
    }
    if (nameLower === 'hellkite tyrant') {
      if (!isOwnTurn) return false;
      const lm = getLayerMap ? getLayerMap() : null;
      let ownArts = 0;
      for (const bid of state.zones.battlefield) {
        const b = state.cards[bid];
        if (!b || isPhasedOut(b) || b.controllerId !== perm.controllerId) continue;
        if (lm?.[bid] ? lm[bid].isArtifact : isArtifact(b.card)) ownArts++;
      }
      return ownArts >= 20;
    }
    if (
      nameLower === 'felidar sovereign' ||
      nameLower === 'ivory tower' ||
      nameLower === 'triskaidekaphile' ||
      nameLower === 'solitary confinement' ||
      nameLower === 'gisa, glorious resurrector' ||
      nameLower === 'generous plunderer' ||
      nameLower === "hydra's growth" ||
      nameLower === 'court of ardenvale' ||
      nameLower === 'court of garenbrig' ||
      nameLower === 'protection racket' ||
      nameLower === 'master of ceremonies' ||
      nameLower === 'primordial hydra'
    ) {
      return isOwnTurn;
    }
    if (nameLower === 'ruthless winnower') {
      return true;
    }
    if (nameLower === 'topplegeist') {
      if (isOwnTurn) return false;
      const gyIds = state.zones.graveyards[perm.controllerId] ?? [];
      const cardTypesFound = new Set<string>();
      const DELIRIUM_TYPES = ['artifact', 'battle', 'creature', 'enchantment', 'instant', 'kindred', 'land', 'planeswalker', 'sorcery', 'tribal'];
      for (const gid of gyIds) {
        const gc = state.cards[gid];
        if (!gc) continue;
        const tl = gc.card.typeLine.split('//')[0].toLowerCase();
        for (const dt of DELIRIUM_TYPES) {
          if (new RegExp(`\\b${dt}\\b`).test(tl)) {
            cardTypesFound.add(dt === 'tribal' ? 'kindred' : dt);
          }
        }
      }
      return cardTypesFound.size >= 4;
    }
    if (nameLower === 'revel in riches') {
      if (!isOwnTurn) return false;
      let treasureCount = 0;
      for (const bid of state.zones.battlefield) {
        const b = state.cards[bid];
        if (!b || isPhasedOut(b) || b.faceDown || b.controllerId !== perm.controllerId) continue;
        if (cardHasSubtypeOrChangeling(state, b, 'treasure', getLayerMap)) treasureCount++;
      }
      return treasureCount >= 10;
    }
    if (nameLower === 'curse of the pierced heart') {
      const enchantedPid =
        getInternalTagValue(perm, 'enchanted_player') ??
        (perm.attachedTo && state.players.some((p) => p.id === perm.attachedTo) ? perm.attachedTo : null);
      return Boolean(enchantedPid && context.actorPlayerId === enchantedPid);
    }
    if (nameLower === 'paradox haze') {
      const enchantedPid =
        getInternalTagValue(perm, 'enchanted_player') ??
        (perm.attachedTo && state.players.some((p) => p.id === perm.attachedTo) ? perm.attachedTo : null);
      if (!enchantedPid || context.actorPlayerId !== enchantedPid) return false;
      const anchor = getStablePlayerTagAnchor(state, enchantedPid);
      const upkeepIdx = anchor
        ? parseInt(getInternalTagValue(anchor, `upkeep_index_t${state.turnNumber}`) ?? '1', 10) || 1
        : 1;
      return upkeepIdx === 1;
    }
    if (nameLower === 'curse of chains' || nameLower === 'sun droplet') {
      return true;
    }
    if (nameLower === 'narcolepsy') {
      const host = perm.attachedTo ? state.cards[perm.attachedTo] : undefined;
      return Boolean(host && host.zone === 'battlefield' && !isPhasedOut(host) && !host.tapped);
    }
    if (nameLower === 'black vise') {
      if (isOwnTurn) return false;
      const chosenPid = getInternalTagValue(perm, 'chosen_player');
      if (chosenPid) {
        return context.actorPlayerId === chosenPid;
      }
      return true;
    }
    if (nameLower === 'iron maiden' || nameLower === 'persistent constrictor') {
      return !isOwnTurn;
    }
  }

  if (condition === 'leaves_battlefield' && !context.leftGraveyard) {
    const left = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
    if (
      nameLower === 'illusions of grandeur' ||
      nameLower === 'nine lives' ||
      nameLower === 'oblivion ring'
    ) {
      return isSelf;
    }
    if (nameLower === 'lunarch veteran // luminous phantom') {
      return Boolean(left && !isSelf && perm.activeFaceIndex === 1 && left.controllerId === perm.controllerId && isCreature(left.card));
    }
  }

  if (condition === 'counters_put') {
    if (nameLower === 'exemplar of light') {
      return isSelf && (!context.counterType || context.counterType === '+1/+1');
    }
    if (nameLower === 'terrasymbiosis') {
      const tgt = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!tgt || tgt.controllerId !== perm.controllerId || !isActiveCreature(tgt, state.turnNumber)) return false;
      if (context.actorPlayerId && context.actorPlayerId !== perm.controllerId) return false;
      if (context.counterType && context.counterType !== '+1/+1') return false;
      if ((context.counterAmount ?? context.xValue ?? 1) <= 0) return false;
      // Once-per-turn gating is enforced side-effect-free in `fireTriggers` (`isStrictOncePerTurn`)!
      return true;
    }
    if (nameLower === 'all will be one') {
      if (context.actorPlayerId && context.actorPlayerId !== perm.controllerId) return false;
      return (context.counterAmount ?? context.xValue ?? 1) > 0;
    }
    if (nameLower === 'simic ascendancy') {
      const tgt = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!tgt || tgt.controllerId !== perm.controllerId || !isActiveCreature(tgt, state.turnNumber)) return false;
      if (context.counterType && context.counterType !== '+1/+1') return false;
      return (context.counterAmount ?? context.xValue ?? 1) > 0;
    }
    if (nameLower === 'nine lives') {
      return isSelf && (perm.counters['incarnation'] ?? 0) >= 9;
    }
    if (nameLower === 'mazemind tome') {
      return isSelf && (perm.counters['page'] ?? 0) >= 4;
    }
  }

  if (condition === 'gain_life') {
    if (nameLower === 'exemplar of light' || nameLower === 'nykthos paragon' || nameLower === 'voice of the blessed') {
      return context.actorPlayerId === perm.controllerId;
    }
  }

  if (condition === 'tap_for_mana') {
    if (nameLower === 'wild growth' || nameLower === 'utopia sprawl') {
      return Boolean(perm.attachedTo && perm.attachedTo === context.sourceInstanceId);
    }
    if (nameLower === 'forbidden orchard') {
      return isSelf;
    }
  }

  if (condition === 'becomes_target') {
    if (nameLower === 'phantasmal image') {
      return isSelf;
    }
    if (
      nameLower === 'meletis astronomer' ||
      nameLower === 'sage of hours' ||
      nameLower === 'setessan oathsworn' ||
      nameLower === 'triton fortune hunter' ||
      nameLower === 'war-wing siren'
    ) {
      if (!isSelf || context.actorPlayerId !== perm.controllerId) return false;
      const targetingItem = context.targetingStackItemId
        ? state.stack.find((s) => s.id === context.targetingStackItemId)
        : undefined;
      return Boolean(targetingItem && targetingItem.kind === 'spell' && !targetingItem.isCopy);
    }
    if (nameLower === 'kira, great glass-spinner') {
      const tgt = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!tgt || tgt.controllerId !== perm.controllerId) return false;
      const lm = getLayerMap ? getLayerMap() : null;
      const tgtIsCrea = lm?.[tgt.instanceId]
        ? lm[tgt.instanceId].isCreature
        : isActiveCreature(tgt, state.turnNumber);
      if (!tgtIsCrea) return false;
      const kiraKey = `kira_shield_used_t${state.turnNumber}`;
      return getInternalTagValue(tgt, kiraKey) !== '1';
    }
    if (
      nameLower === "reidane, god of the worthy // valkmira, protector's shield" ||
      nameLower === "valkmira, protector's shield"
    ) {
      // Back face ONLY (Valkmira, Protector's Shield): never triggers on front face Reidane!
      if (nameLower.startsWith('reidane,') && perm.activeFaceIndex !== 1) return false;
      if (!context.actorPlayerId || context.actorPlayerId === perm.controllerId) return false;
      if (context.targetPlayerId === perm.controllerId) return true;
      const tgt = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      return Boolean(tgt && tgt.controllerId === perm.controllerId);
    }
  }

  if (condition === 'draw_card') {
    const isOwnDraw = context.actorPlayerId === perm.controllerId;
    if (nameLower === 'wizard class') {
      if (!isOwnDraw) return false;
      const curLvl = parseInt(getInternalTagValue(perm, 'class_level') ?? '1', 10) || 1;
      return curLvl >= 3;
    }
    if (nameLower === 'orcish bowmasters') {
      if (isOwnDraw) return false;
      return checkPerTurnDrawTrigger(state, perm, context.actorPlayerId, 'extra');
    }
    if (nameLower === 'faerie mastermind') {
      if (isOwnDraw) return false;
      return checkPerTurnDrawTrigger(state, perm, context.actorPlayerId, 'second');
    }
    if (nameLower === 'the council of four') {
      return checkPerTurnDrawTrigger(state, perm, context.actorPlayerId, 'second', true);
    }
    if (nameLower === 'nekusar, the mindrazer' || nameLower === 'smothering tithe' || nameLower === 'consecrated sphinx') {
      return !isOwnDraw;
    }
    if (nameLower === 'sheoldred, the apocalypse') {
      if (/\bopponent\s+draws\b/.test(desc)) return !isOwnDraw;
      if (/\byou\s+draw\b/.test(desc)) return isOwnDraw;
      return true;
    }
  }

  if (condition === 'end_step') {
    const isOwnTurn = context.actorPlayerId === perm.controllerId;
    if (nameLower === "smuggler's share") {
      return true;
    }
    if (nameLower === 'archfiend of depravity') {
      return !isOwnTurn;
    }
    if (
      nameLower === 'gisela, the broken blade' ||
      nameLower === 'thickest in the thicket' ||
      nameLower === 'elanor gardner' ||
      nameLower === 'soulherder' ||
      nameLower === 'killer service' ||
      nameLower === 'nils, discipline enforcer' ||
      nameLower === 'prosper, tome-bound'
    ) {
      return isOwnTurn;
    }
    const lifeLostGate = desc.match(/\bif\s+a\s+player\s+lost\s+(\d+)\s+or\s+more\s+life\s+this\s+turn\b/);
    if (lifeLostGate) {
      const thresh = parseInt(lifeLostGate[1], 10);
      const lostMap = state.turnStats?.lifeLostByPlayer ?? {};
      const anyPlayerMet = state.players.some(
        (p) => Math.max(lostMap[p.id] ?? 0, p.lifeLostThisTurn ?? 0) >= thresh
      );
      if (!anyPlayerMet) return false;
    }
  }

  // --- 2. Standard header parser routing ---
  const hdr = getParsedTriggerHeader(perm.card, eff.description);
  if (hdr && (!hdr.baseTrigger || hdr.baseTrigger === condition)) {
    return matchesTriggerByKind(state, perm, hdr.kind, hdr, eff.description, eff.id, condition, context, getLayerMap);
  }

  // --- 3. Strict fail-closed phrasing fallback (NO unrestricted default-true leaks!) ---
  switch (condition) {
    case 'etb': {
      const entered = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!entered) return false;
      // Amulet of Vigor / Tiller Engine ("Whenever a permanent/land you control enters tapped, ...")
      // Strictly anchored to watcher wording so Hideaway lands / Arid Archway ("This land enters tapped. When this land enters...") NEVER misfire!
      if (
        eff.id === 't2k_amulet_of_vigor_etb' ||
        /\bwhenever\s+(?:a|an|another)\s+[^.,;]*\benters(?:\s+the\s+battlefield)?\s+tapped\b/.test(desc)
      ) {
        if (/\bwhenever\s+another\b/.test(desc) && isSelf) return false;
        if (/\b(?:opponents?|opposing)\b/.test(desc)) {
          if (entered.controllerId === perm.controllerId) return false;
        } else if (entered.controllerId !== perm.controllerId) {
          return false;
        }
        if (entered.tapped !== true) return false;
        if (/\bland\b/.test(desc) && !/\bpermanent\b/.test(desc) && !isLand(entered.card)) return false;
        if (/\bcreature\b/.test(desc) && !/\bpermanent\b/.test(desc) && !isCreature(entered.card)) return false;
        if (/\bartifact\b/.test(desc) && !/\bpermanent\b/.test(desc) && !isArtifact(entered.card)) return false;
        return true;
      }
      // Normalize card.name -> `~`, strip optional ability word ("Avalanche! — ..."), and isolate the trigger verb
      // clause up through `enters?...` before `,` so multi-comma lists ("an artifact, creature, or enchantment you control enters")
      // stay intact while effect text after the comma ("create a 2/2 red Rebel creature token") NEVER contaminates type filters!
      const cleanDesc = normalizeDescWithSelf(eff.description, perm.card.name)
        .toLowerCase()
        .replace(/^[a-z0-9'\s!-]{2,32}\s+—\s+/i, '');
      const verbClauseMatch = cleanDesc.match(
        /^([^.\n]+?\benters?(?:\s+the\s+battlefield)?(?:\s+(?:un)?tapped)?(?:\s+or\s+attacks)?(?:\s+(?:under|from)\s+[^,.\n]+)?(?:\s+with\s+[^,.\n]+)?(?:\s+(?:un)?tapped)?)(?:,|$)/
      );
      const commaIdx = cleanDesc.indexOf(',');
      const headerDesc = verbClauseMatch
        ? verbClauseMatch[1]
        : commaIdx !== -1
          ? cleanDesc.slice(0, commaIdx)
          : cleanDesc;
      const etbSubs = extractTriggerSubtypesFromHeader(headerDesc);

      const fromCast = Boolean(context.enteredFromCast || context.wasCast);
      if (requiresEnteredFromCast(eff.description, perm.card.name) && (!fromCast || entered.isToken)) {
        return false;
      }
      if (requiresEnteredNotCast(eff.description, perm.card.name) && fromCast) {
        return false;
      }
      if (/\bnontoken\b/.test(headerDesc) && entered.isToken && !(isSelf && /\bor\s+another\s+nontoken\b/.test(headerDesc))) return false;
      if (/\benters(?:\s+the\s+battlefield)?\s+untapped\b/.test(headerDesc) && entered.tapped) return false;

      const checkHeaderTypeAndStats = (): boolean => {
        if (/\btokens?\b/.test(headerDesc) && !/\bnontoken\b/.test(headerDesc) && !entered.isToken) return false;
        if (/\bnonlands?\b/.test(headerDesc) && isLand(entered.card)) return false;
        if (/\bnon-?auras?\b/.test(headerDesc) && isAura(entered.card)) return false;
        if (/\blegendary\b/.test(headerDesc) && !/\bnonlegendary\b/.test(headerDesc) && !isLegendary(entered.card)) return false;
        if (
          /\bhistoric\b/.test(headerDesc) &&
          !isArtifact(entered.card) &&
          !isLegendary(entered.card) &&
          !entered.card.typeLine.toLowerCase().includes('saga')
        ) {
          return false;
        }

        const mentionsArt = /\bartifacts?\b/.test(headerDesc);
        const mentionsEnch = /\benchantments?\b/.test(headerDesc);
        const mentionsCrea = /\bcreatures?\b/.test(headerDesc);
        const mentionsLand = /\blands?\b/.test(headerDesc) && !/\bnonlands?\b/.test(headerDesc);
        const mentionsPw = /\bplaneswalkers?\b/.test(headerDesc);
        const mentionsEquip = /\bequipments?\b/.test(headerDesc);
        const mentionsAura = /\bauras?\b/.test(headerDesc) && !/\bnon-?auras?\b/.test(headerDesc);
        const mentionsVeh = /\bvehicles?\b/.test(headerDesc);

        const typeChecks: Array<() => boolean> = [];
        if (mentionsArt) typeChecks.push(() => isArtifact(entered.card));
        if (mentionsEnch) typeChecks.push(() => isEnchantment(entered.card));
        if (mentionsCrea) typeChecks.push(() => isCreature(entered.card));
        if (mentionsLand) typeChecks.push(() => isLand(entered.card));
        if (mentionsPw) typeChecks.push(() => isPlaneswalker(entered.card));
        if (mentionsEquip) typeChecks.push(() => isEquipment(entered.card));
        if (mentionsAura) typeChecks.push(() => isAura(entered.card));
        if (mentionsVeh) typeChecks.push(() => entered.card.typeLine.toLowerCase().includes('vehicle'));

        const hasTypeDisjunction = /\bor\b/.test(
          headerDesc.replace(/\b(?:one\s+or\s+more|or\s+another|or\s+attacks)\b/g, '')
        );
        const remainingEtbSubs = etbSubs.filter(
          (sub) => sub !== 'aura' && sub !== 'equipment' && sub !== 'vehicle'
        );

        if (hasTypeDisjunction) {
          const combinedChecks: Array<() => boolean> = [...typeChecks];
          for (const sub of remainingEtbSubs) {
            combinedChecks.push(() => cardHasSubtypeOrChangeling(state, entered, sub, getLayerMap));
          }
          if (combinedChecks.length > 0 && !combinedChecks.some((fn) => fn())) {
            return false;
          }
        } else {
          if (typeChecks.length > 0 && !typeChecks.every((fn) => fn())) {
            return false;
          }
          if (
            remainingEtbSubs.length > 0 &&
            !remainingEtbSubs.some((sub) => cardHasSubtypeOrChangeling(state, entered, sub, getLayerMap))
          ) {
            return false;
          }
        }
        return checkEtbStatQualifiers(state, entered, headerDesc, getLayerMap);
      };

      if (/\bor\s+another\b/.test(headerDesc)) {
        if (isSelf) return checkEtbStatQualifiers(state, entered, headerDesc, getLayerMap);
        if (/\byou\s+control\b|\bunder\s+your\s+control\b/.test(headerDesc) && entered.controllerId !== perm.controllerId) {
          return false;
        }
        if (/\b(?:opponents?|opposing)\b/.test(headerDesc) && entered.controllerId === perm.controllerId) return false;
        if (/\benters(?:\s+the\s+battlefield)?\s+untapped\b/.test(headerDesc) && entered.tapped) return false;
        return checkHeaderTypeAndStats();
      }
      if (/\bwhenever\s+another\b/.test(headerDesc)) {
        if (isSelf) return false;
        if (/\b(?:opponents?|opposing)\b/.test(headerDesc) && entered.controllerId === perm.controllerId) return false;
        if (/\byou\s+control\b|\bunder\s+your\s+control\b/.test(headerDesc) && entered.controllerId !== perm.controllerId) {
          return false;
        }
        if (/\benters(?:\s+the\s+battlefield)?\s+untapped\b/.test(headerDesc) && entered.tapped) return false;
        return checkHeaderTypeAndStats();
      }
      if (/\bwhenever\s+(?:a|an|one\s+or\s+more)\s+/.test(headerDesc)) {
        if (/\b(?:opponents?|opposing)\b/.test(headerDesc) && entered.controllerId === perm.controllerId) return false;
        if (/\byou\s+control\b|\bunder\s+your\s+control\b/.test(headerDesc) && entered.controllerId !== perm.controllerId) {
          return false;
        }
        if (/\benters(?:\s+the\s+battlefield)?\s+untapped\b/.test(headerDesc) && entered.tapped) return false;
        return checkHeaderTypeAndStats();
      }
      if (/\bentering\b/.test(headerDesc) && !isSelf) {
        if (/\b(?:opponents?|opposing)\b/.test(headerDesc) && entered.controllerId === perm.controllerId) return false;
        if (!/\b(?:opponents?|opposing)\b/.test(headerDesc) && entered.controllerId !== perm.controllerId) return false;
        if (/\bdragons?\b/.test(headerDesc) && cardHasSubtypeOrChangeling(state, entered, 'dragon', getLayerMap)) {
          return true;
        }
        if (/\bflying\b/.test(headerDesc) && hasKeyword(getEffectiveKeywords(state, entered.instanceId, getLayerMap ? getLayerMap() : undefined), 'flying')) {
          return true;
        }
        if (/\bcreatures?\s+entering\b/.test(headerDesc) && isCreature(entered.card)) {
          return true;
        }
        if (/\bartifacts?\s+entering\b/.test(headerDesc) && isArtifact(entered.card)) {
          return true;
        }
        if (/\benchantments?\s+entering\b/.test(headerDesc) && isEnchantment(entered.card)) {
          return true;
        }
        if (/\bpermanents?\s+entering\b/.test(headerDesc)) {
          return true;
        }
        return false;
      }
      return isSelf;
    }

    case 'landfall': {
      const entered = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!entered || !isLand(entered.card)) return false;
      if (/\bwhenever\s+you\s+play\s+a\s+land\b/.test(desc) && context.fromLandPlay !== true) return false;
      if (/\banother\s+land\b/.test(desc) && entered.instanceId === perm.instanceId) return false;
      if (/\bopponent/.test(desc)) return entered.controllerId !== perm.controllerId;
      return entered.controllerId === perm.controllerId;
    }

    case 'dies': {
      const dead = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!dead) return false;
      const diesHdr = extractTriggerHeaderPart(eff.description, perm.card.name).toLowerCase() || desc;
      const deadWasLand = dead.lastKnownInfo !== undefined ? dead.lastKnownInfo.isLand : isLand(dead.card);
      const deadWasCrea = dead.lastKnownInfo !== undefined ? dead.lastKnownInfo.isCreature : isCreature(dead.card);
      const deadWasLeg = dead.lastKnownInfo !== undefined ? dead.lastKnownInfo.isLegendary : isLegendary(dead.card);
      if (/\bnontoken\b/.test(diesHdr) && dead.isToken && !(isSelf && /\bor\s+another\s+nontoken\b/.test(diesHdr))) return false;
      if (/\bduring\s+your\s+turn\b/.test(diesHdr) && state.players[state.activePlayerIndex]?.id !== perm.controllerId) {
        return false;
      }
      if (/\bowned\s+by\s+another\s+player\b/.test(diesHdr) && dead.ownerId === perm.controllerId) {
        return false;
      }
      if (/\bequipped\b|\benchanted\b/.test(diesHdr)) {
        const detached = getInternalTagValue(perm, 'just_detached_from');
        return perm.attachedTo === dead.instanceId || detached === `${dead.instanceId}@${state.actionSequence}`;
      }
      if (/\bdealt\s+damage\s+by\s+(?:~|this\s+creature|it)\s+this\s+turn\b/.test(diesHdr)) {
        return !isSelf && deadWasCrea && wasCreatureDamagedBySourceThisTurn(state, dead, perm.instanceId);
      }
      // Noncreature permanent / land / artifact / enchantment / clue / token put-into-graveyard triggers (Titania, Sarulf, Teysa)
      if (/\b(?:a|an|another|one\s+or\s+more)\s+(?:nontoken\s+)?(?:land|permanent|artifact|enchantment|clue|token)\b/.test(diesHdr)) {
        if (/\banother\b/.test(diesHdr) && isSelf) return false;
        if (/\b(?:an\s+opponent\s+controls|opponent's)\b/.test(diesHdr)) {
          if (context.actorPlayerId === perm.controllerId) return false;
        } else if (/\byou\s+control\b/.test(diesHdr)) {
          if (context.actorPlayerId !== perm.controllerId) return false;
        }
        if (/\bland\b/.test(diesHdr) && !/\bnonland\b/.test(diesHdr) && !deadWasLand) return false;
        if (/\bnonland\b/.test(diesHdr) && deadWasLand) return false;
        if (/\bartifact\b/.test(diesHdr) && !/\bcreature\b/.test(diesHdr) && !isArtifact(dead.card)) return false;
        if (/\benchantment\b/.test(diesHdr) && !/\bcreature\b/.test(diesHdr) && !isEnchantment(dead.card)) return false;
        if (/\bclue\b/.test(diesHdr) && !cardHasSubtypeOrChangeling(state, dead, 'clue', getLayerMap)) return false;
        if (/\btoken\b/.test(diesHdr) && !/\bnontoken\b/.test(diesHdr) && !dead.isToken) return false;
        return true;
      }
      // Tribal, legendary, colored, and generic creature dies triggers (Tegwyll, Aatchik, Ajani, Ratadrabik, Orah, Teysa Orzhov Scion)
      if (
        /\bwhenever\s+(?:another|a|an|one\s+or\s+more)\b/.test(diesHdr) ||
        /\b(?:or\s+another)\b/.test(diesHdr)
      ) {
        if (/\bor\s+another\b/.test(diesHdr) && isSelf) return true;
        if (/\banother\b/.test(diesHdr) && isSelf) return false;
        if (/\b(?:an\s+opponent\s+controls|opponent's)\b/.test(diesHdr)) {
          if (context.actorPlayerId === perm.controllerId) return false;
        } else if (/\byou\s+control\b/.test(diesHdr)) {
          if (context.actorPlayerId !== perm.controllerId) return false;
        }
        if (!deadWasCrea) return false;
        if (/\btokens?\b/.test(diesHdr) && !/\bnontoken\b/.test(diesHdr) && !dead.isToken) return false;
        if (/\blegendary\b/.test(diesHdr) && !deadWasLeg) return false;
        if (/\bwhite\b/.test(diesHdr) && !dead.card.colors.includes('W')) return false;
        if (/\bblue\b/.test(diesHdr) && !dead.card.colors.includes('U')) return false;
        if (/\bblack\b/.test(diesHdr) && !dead.card.colors.includes('B')) return false;
        if (/\bred\b/.test(diesHdr) && !dead.card.colors.includes('R')) return false;
        if (/\bgreen\b/.test(diesHdr) && !dead.card.colors.includes('G')) return false;
        if (/\bartifact\s+creature\b/.test(diesHdr) && !isArtifact(dead.card)) return false;
        const diesSubs = extractTriggerSubtypesFromHeader(diesHdr);
        if (diesSubs.length > 0 && !diesSubs.some((sub) => cardHasSubtypeOrChangeling(state, dead, sub, getLayerMap))) {
          return false;
        }
        return true;
      }
      return isSelf;
    }

    case 'leaves_battlefield': {
      const left = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      const ltbHdr = extractTriggerHeaderPart(eff.description, perm.card.name).toLowerCase() || (desc.split(',')[0] ?? desc);
      const isGyLeave = /\bleaves?\s+your\s+graveyard\b/.test(ltbHdr);
      if (context.leftGraveyard) {
        if (!isGyLeave || !left) return false;
        if (context.actorPlayerId !== perm.controllerId) return false;
        if (/\bcreature\s+cards?\b/.test(ltbHdr) && !isCreature(left.card)) return false;
        if (/\bartifact\s+cards?\b/.test(ltbHdr) && !isArtifact(left.card)) return false;
        return true;
      }
      if (isGyLeave) return false;
      if (/\bduring\s+your\s+turn\b/.test(ltbHdr)) {
        const activeP = state.players[state.activePlayerIndex];
        if (activeP?.id !== perm.controllerId) return false;
      }
      if (/\bwithout\s+dying\b/.test(ltbHdr) && (!left || left.zone === 'graveyard')) {
        return false;
      }
      if (/\bthe\s+chosen\s+creature\b/.test(ltbHdr)) {
        if (!left || !isCreature(left.card)) return false;
        const chosenId = getInternalTagValue(perm, 'chosen_creature');
        return chosenId ? chosenId === left.instanceId : left.controllerId !== perm.controllerId;
      }
      if (/\b(?:a|an|another|one\s+or\s+more)\s+(?:nontoken\s+)?(?:creatures?|permanents?|artifacts?|enchantments?|creature\s+tokens?|tokens?)\b/.test(ltbHdr)) {
        if (!left) return false;
        if (/\banother\b/.test(ltbHdr) && isSelf) return false;
        if (/\bnontoken\b/.test(ltbHdr) && left.isToken) return false;
        if (/\bcreature\s+tokens?\b/.test(ltbHdr) && !/\bnontoken\b/.test(ltbHdr) && !left.isToken) return false;
        if (/\btokens?\b/.test(ltbHdr) && !/\bnontoken\b/.test(ltbHdr) && !/\bcreature\b/.test(ltbHdr) && !left.isToken) return false;
        if (/\byou\s+control\b/.test(ltbHdr) && context.actorPlayerId !== perm.controllerId) return false;
        if (/\bcreatures?\b/.test(ltbHdr) && !isCreature(left.card)) return false;
        if (/\bartifacts?\s+or\s+enchantments?\b|\benchantments?\s+or\s+artifacts?\b/.test(ltbHdr)) {
          if (!isArtifact(left.card) && !isEnchantment(left.card)) return false;
        } else {
          if (/\bartifacts?\b/.test(ltbHdr) && !/\bcreatures?\b/.test(ltbHdr) && !isArtifact(left.card)) return false;
          if (/\benchantments?\b/.test(ltbHdr) && !/\bcreatures?\b/.test(ltbHdr) && !isEnchantment(left.card)) return false;
        }
        return true;
      }
      return isSelf;
    }

    case 'attacks': {
      const attacker = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!attacker) return false;
      const atkHdr = extractTriggerHeaderPart(eff.description, perm.card.name).toLowerCase() || desc;
      if (/\bdethrone\b/.test(desc)) {
        const grantsOtherDethrone = /\bcreatures?\s+you\s+control\s+have\s+dethrone\b|\bother\s+creatures?\s+you\s+control\s+have\s+dethrone\b/.test(desc);
        if (grantsOtherDethrone) {
          if (attacker.controllerId !== perm.controllerId) return false;
        } else if (!isSelf) {
          return false;
        }
        const atkEntry = state.combat.attackers.find((a) => a.attackerId === attacker.instanceId);
        if (atkEntry?.defendingPlaneswalkerId || context.attackingPlaneswalker) return false;
        const defId = atkEntry?.defendingPlayerId ?? context.targetPlayerId;
        if (!defId) return false;
        const defPlayer = state.players.find((p) => p.id === defId && !p.eliminated);
        if (!defPlayer) return false;
        const maxLife = Math.max(...state.players.filter((p) => !p.eliminated).map((p) => p.life));
        return defPlayer.life >= maxLife;
      }
      if (/\benchanted\s+player\s+is\s+attacked\b/.test(desc)) {
        const enchantedPlayerId =
          getInternalTagValue(perm, 'enchanted_player') ??
          (perm.attachedTo && state.players.some((p) => p.id === perm.attachedTo) ? perm.attachedTo : null);
        if (!enchantedPlayerId) return false;
        const attacksEnchanted = state.combat.attackers.some(
          (a) =>
            !a.defendingPlaneswalkerId &&
            a.defendingPlayerId === enchantedPlayerId &&
            a.attackerId === attacker.instanceId
        );
        if (!attacksEnchanted) return false;
        return claimAttackBatchOnce(state, perm, eff.id);
      }
      if (/\bequipped\b|\benchanted\b/.test(atkHdr)) return perm.attachedTo === attacker.instanceId;
      if (/\bwhenever\s+(?:you\s+attack|one\s+or\s+more|a\s+|an\s+|another\s+)/.test(atkHdr)) {
        if (!isCreature(attacker.card)) return false;
        if (/\banother\b/.test(atkHdr) && isSelf) return false;
        if (/\bopponent/.test(atkHdr) && !/\battack(?:s|ing)?\s+an\s+opponent/.test(atkHdr)) {
          if (attacker.controllerId === perm.controllerId) return false;
        } else if (/\byou\s+(?:control|attack)\b/.test(atkHdr)) {
          if (attacker.controllerId !== perm.controllerId) return false;
        }
        if (!checkAttackQualifiers(state, perm, attacker, atkHdr, getLayerMap)) return false;
        const atkSubs = extractTriggerSubtypesFromHeader(atkHdr);
        if (atkSubs.length > 0 && !atkSubs.some((sub) => cardHasSubtypeOrChangeling(state, attacker, sub, getLayerMap))) {
          return false;
        }
        if (/\bone\s+or\s+more\b|\bwhenever\s+you\s+attack\b/.test(atkHdr)) {
          return claimAttackBatchOnce(state, perm, eff.id);
        }
        return true;
      }
      return isSelf && checkAttackQualifiers(state, perm, attacker, atkHdr, getLayerMap);
    }

    case 'deals_combat_damage_to_player': {
      const src = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!src) return false;
      const dmgHdr = extractTriggerHeaderPart(eff.description, perm.card.name).toLowerCase() || (desc.split(',')[0] ?? desc);
      // Edric, Spymaster of Trest: triggers whenever ANY creature deals combat damage to one of your opponents
      if (perm.card.name.toLowerCase() === 'edric, spymaster of trest') {
        return (
          isCreature(src.card) &&
          Boolean(context.targetPlayerId && context.targetPlayerId !== perm.controllerId)
        );
      }
      if (/\benchanted\s+creature\s+you\s+control\b/.test(dmgHdr) && /\bor\s+an\s+enchanted\b/.test(dmgHdr)) {
        if (isSelf) return true;
        if (!isCreature(src.card) || src.controllerId !== perm.controllerId) return false;
        return state.zones.battlefield.some((id) => {
          const att = state.cards[id];
          return Boolean(att && !isPhasedOut(att) && att.attachedTo === src.instanceId && isAura(att.card));
        });
      }
      if (/\bequipped\b|\benchanted\b/.test(dmgHdr)) return perm.attachedTo === src.instanceId;
      if (/\bwhenever\s+(?:one\s+or\s+more|a\s+|an\s+|another\s+)/.test(dmgHdr)) {
        if (!isCreature(src.card)) return false;
        if (/\ban\s+opponent\s+controls\b/.test(dmgHdr)) {
          if (src.controllerId === perm.controllerId) return false;
          if (
            /\bto\s+(?:one\s+(?:or\s+more\s+)?of\s+your\s+opponents|your\s+opponents|an\s+opponent)\b/.test(dmgHdr) &&
            context.targetPlayerId === perm.controllerId
          ) {
            return false;
          }
          return true;
        }
        if (src.controllerId !== perm.controllerId) return false;
        const dmgSubs = extractTriggerSubtypesFromHeader(dmgHdr);
        if (dmgSubs.length > 0 && !dmgSubs.some((sub) => cardHasSubtypeOrChangeling(state, src, sub, getLayerMap))) {
          return false;
        }
        if (/\b(?:creature\s+token|token\s+creature|a\s+token|tokens?)\b/.test(dmgHdr) && !/\bnontoken\b/.test(dmgHdr) && !src.isToken) {
          return false;
        }
        if (/\bnontoken\b/.test(dmgHdr) && src.isToken) return false;
        if (
          /\bto\s+(?:one\s+(?:or\s+more\s+)?of\s+your\s+opponents|your\s+opponents|an\s+opponent)\b/.test(dmgHdr) &&
          context.targetPlayerId === perm.controllerId
        ) {
          return false;
        }
        return true;
      }
      return isSelf;
    }

    case 'upkeep':
    case 'end_step': {
      const isOwnTurn = context.actorPlayerId === perm.controllerId;
      if (/\beach\s+opponent's\b/.test(desc)) return !isOwnTurn;
      if (/\beach\s+(?:player's\s+)?(?:upkeep|end\s+step)\b|\beach\s+end\s+step\b|\beach\s+upkeep\b/.test(desc)) {
        return true;
      }
      return isOwnTurn;
    }

    case 'draw_step': {
      const isOwnTurn = context.actorPlayerId === perm.controllerId;
      if (/\beach\s+opponent's\b/.test(desc)) return !isOwnTurn;
      if (/\beach\s+player's\b/.test(desc)) return true;
      return isOwnTurn;
    }

    case 'precombat_main':
    case 'postcombat_main':
      return context.actorPlayerId === perm.controllerId;

    case 'beginning_of_combat': {
      const isOwnTurn = context.actorPlayerId === perm.controllerId;
      if (/\beach\s+combat\b/.test(desc)) return true;
      if (/\bopponent's\b/.test(desc)) return !isOwnTurn;
      return isOwnTurn;
    }

    case 'cast_spell': {
      if (context.counteredSpell) return false;
      const spell = context.spellCard;
      if (!spell) return false;
      if (!matchesCastManaSpentGate(spell, context, desc)) return false;
      // Never trigger self-cast ("When you cast this spell") from the battlefield!
      if (/\bwhen(?:ever)?\s+you\s+cast\s+this\s+spell\b/.test(desc)) return false;
      // Fail closed if description does not describe a spell-cast trigger
      if (!/\bcasts?\b|\bmagecraft\b|\bprowess\b|\bextort\b/.test(desc)) return false;

      const castHdr = extractTriggerHeaderPart(eff.description, perm.card.name).toLowerCase() || desc;
      const isOwnCast = context.actorPlayerId === perm.controllerId;
      if (/\bduring\s+(?:each|an)\s+opponent's\s+turn\b/.test(castHdr)) {
        const activePlayer = state.players[state.activePlayerIndex];
        if (activePlayer?.id === perm.controllerId) return false;
      }
      if (/\bwhenever\s+an\s+opponent\s+casts\b/.test(castHdr)) {
        if (isOwnCast) return false;
      } else if (!/\bwhenever\s+a\s+player\s+casts\b/.test(castHdr)) {
        if (!isOwnCast) return false;
      }
      if (/\bfrom\s+your\s+hand\b/.test(castHdr) && context.castFromZone !== 'hand') return false;
      if (/\bfrom\s+exile\b/.test(castHdr) && context.castFromZone !== 'exile') return false;
      if (/\bfrom\s+(?:your\s+)?graveyard\b/.test(castHdr) && context.castFromZone !== 'graveyard') return false;
      if (/\banywhere\s+other\s+than\s+(?:your\s+)?hand\b/.test(castHdr) && (!context.castFromZone || context.castFromZone === 'hand')) {
        return false;
      }
      if (/\btargets?\s+only\s+a\s+single\s+creature\b/.test(castHdr)) {
        const cardTargets = (context.spellTargets ?? []).filter((t) => t.type === 'card');
        if ((context.spellTargets ?? []).length !== 1 || cardTargets.length !== 1) return false;
        const onlyTgt = state.cards[cardTargets[0].instanceId];
        if (!onlyTgt || !isCreature(onlyTgt.card) || onlyTgt.instanceId === perm.instanceId) return false;
      }
      if (/\bchosen\s+(?:creature\s+)?type\b/.test(castHdr)) {
        const isCreaOrKindred =
          isCreature(spell.card) || /\b(?:kindred|tribal)\b/i.test(spell.card.typeLine);
        if (!isCreaOrKindred) return false;
        const chosenType = getInternalTagValue(perm, 'chosen_type');
        if (!chosenType || !cardHasSubtypeOrChangeling(state, spell, chosenType, getLayerMap)) return false;
      }
      if (/\bwith\s+\{x\}\s+in\s+its\s+mana\s+cost\b/.test(castHdr)) {
        if (!(spell.card.manaCost ?? '').toUpperCase().includes('{X}')) return false;
      }
      if (/\bartifact,\s*instant,\s*or\s+sorcery\b/.test(castHdr)) {
        if (!isArtifact(spell.card) && !isInstant(spell.card) && !isSorcery(spell.card)) return false;
      } else if (/\bartifact\s+or\s+lesson\b/.test(castHdr)) {
        if (!isArtifact(spell.card) && !cardHasSubtypeOrChangeling(state, spell, 'lesson', getLayerMap)) return false;
      } else if (/\bcreature\s+or\s+planeswalker\b/.test(castHdr)) {
        if (!isCreature(spell.card) && !isPlaneswalker(spell.card)) return false;
      } else if (/\binstant\s+or\s+sorcery\b/.test(castHdr)) {
        if (!isInstant(spell.card) && !isSorcery(spell.card)) return false;
      }
      if (/\bmana\s+value\s+greater\s+than\s+the\s+number\s+of\s+experience\s+counters\b/.test(castHdr)) {
        if (spell.card.cmc <= getPlayerExperience(state, perm.controllerId)) return false;
      }
      // Conjunctive card-type, color, mana-value & subtype filters (fixes Helga, Y'shtola, K'rrik, Ardbert, Aragorn!)
      if (/\bnoncreature\b/.test(castHdr) && isCreature(spell.card)) return false;
      if (/\bcreature\s+spell\b/.test(castHdr) && !/\bnoncreature\b/.test(castHdr) && !isCreature(spell.card)) return false;
      if (/\bartifact\s+spell\b/.test(castHdr) && !isArtifact(spell.card)) return false;
      if (/\benchantment\s+spell\b/.test(castHdr) && !isEnchantment(spell.card)) return false;
      if (/\baura\s+spell\b/.test(castHdr) && !isAura(spell.card)) return false;
      if (/\bequipment\s+spell\b/.test(castHdr) && !spell.card.typeLine.toLowerCase().includes('equipment')) return false;
      if (/\bhistoric\s+spell\b/.test(castHdr)) {
        if (!isArtifact(spell.card) && !isLegendary(spell.card) && !spell.card.typeLine.toLowerCase().includes('saga')) {
          return false;
        }
      }
      if (/\blegendary\b/.test(castHdr) && !isLegendary(spell.card)) return false;
      if (/\bcolorless\b/.test(castHdr) && spell.card.colors.length !== 0) return false;
      if (/\bmulticolored\b/.test(castHdr) && spell.card.colors.length < 2) return false;
      const colorWords: Array<[RegExp, ManaColor]> = [
        [/\bwhite\b/, 'W'],
        [/\bblue\b/, 'U'],
        [/\bblack\b/, 'B'],
        [/\bred\b/, 'R'],
        [/\bgreen\b/, 'G'],
      ];
      const matchedCols = colorWords.filter(([re]) => re.test(castHdr)).map(([, col]) => col);
      if (matchedCols.length > 0) {
        const isOrColor = /\b(?:white|blue|black|red|green)\s+or\s+(?:white|blue|black|red|green)\b/.test(castHdr);
        if (isOrColor) {
          if (!matchedCols.some((c) => spell.card.colors.includes(c))) return false;
        } else {
          if (!matchedCols.every((c) => spell.card.colors.includes(c))) return false;
        }
      }
      const mvGte = castHdr.match(/mana\s+value\s+(\d+)\s+or\s+greater/);
      if (mvGte && spell.card.cmc < parseInt(mvGte[1], 10)) return false;
      const mvLte = castHdr.match(/mana\s+value\s+(\d+)\s+or\s+less/);
      if (mvLte && spell.card.cmc > parseInt(mvLte[1], 10)) return false;
      const castSubs = extractTriggerSubtypesFromHeader(castHdr);
      if (castSubs.length > 0 && !castSubs.some((sub) => cardHasSubtypeOrChangeling(state, spell, sub, getLayerMap))) {
        return false;
      }
      if (/\blegendary\s+spell\b/.test(desc)) return isLegendary(spell.card);
      if (/\bwhite\s+spell\b/.test(desc)) return spell.card.colors.includes('W');
      if (/\bblue\s+spell\b/.test(desc)) return spell.card.colors.includes('U');
      if (/\bblack\s+spell\b/.test(desc)) return spell.card.colors.includes('B');
      if (/\bred\s+spell\b/.test(desc)) return spell.card.colors.includes('R');
      if (/\bgreen\s+spell\b/.test(desc)) return spell.card.colors.includes('G');
      if (/\bmulticolored\s+spell\b/.test(desc)) return spell.card.colors.length >= 2;
      if (/\bcolorless\s+spell\b/.test(desc)) return spell.card.colors.length === 0;
      if (/\bfirst\s+spell\b/.test(desc)) {
        const caster = state.players.find((p) => p.id === context.actorPlayerId);
        return (caster?.cardsCastThisTurn ?? 0) === 1;
      }
      if (/\bsecond\s+spell\b/.test(desc)) {
        const caster = state.players.find((p) => p.id === context.actorPlayerId);
        return (caster?.cardsCastThisTurn ?? 0) === 2;
      }
      return true;
    }

    case 'draw_card': {
      // Fail closed: non-draw descriptions (e.g. Waste Not discard trigger) MUST NEVER match draw_card!
      if (!/\bdraws?\b/.test(desc)) return false;
      if (/\bduring\s+(?:an|each)\s+opponent's\s+turn\b/.test(desc)) {
        const activeP = state.players[state.activePlayerIndex];
        if (activeP?.id === perm.controllerId) return false;
      }
      const isOwnDraw = context.actorPlayerId === perm.controllerId;
      // Match BOTH direct "whenever an opponent draws" AND multi-clause "whenever an opponent ..., draws ..." (fixes Trouble in Pairs!)
      if (
        /\bwhenever\s+(?:an\s+opponent|opponents?)\b/.test(desc) &&
        !/\bwhenever\s+(?:a|each)\s+player\b/.test(desc)
      ) {
        if (isOwnDraw) return false;
      } else if (!/\bwhenever\s+(?:a|each)\s+player\s+draws\b/.test(desc)) {
        if (!isOwnDraw) return false;
      }
      const onlyDuringTurn = /\bduring\s+(?:their|your|each)\s+turn\b/.test(desc);
      if (/\bfirst\s+or\s+second\s+card\b/.test(desc)) {
        return checkPerTurnDrawTrigger(state, perm, context.actorPlayerId, 'first_or_second', onlyDuringTurn);
      }
      if (/\b(?:third|3rd)\s+card\b/.test(desc)) {
        return checkPerTurnDrawTrigger(state, perm, context.actorPlayerId, 'third', onlyDuringTurn);
      }
      if (/\b(?:second|2nd)\s+card\b/.test(desc)) {
        return checkPerTurnDrawTrigger(state, perm, context.actorPlayerId, 'second', onlyDuringTurn);
      }
      if (/\bextra\s+card\b|\bexcept\s+the\s+first\b/.test(desc)) {
        return checkPerTurnDrawTrigger(state, perm, context.actorPlayerId, 'extra', onlyDuringTurn);
      }
      return true;
    }

    case 'gain_life':
      return context.actorPlayerId === perm.controllerId;

    case 'lose_life': {
      if (/\bfor\s+the\s+first\s+time\s+during\s+each\s+of\s+their\s+turns\b/.test(desc)) {
        if (!context.actorPlayerId || context.actorPlayerId === perm.controllerId) return false;
        const activeP = state.players[state.activePlayerIndex];
        if (activeP?.id !== context.actorPlayerId) return false;
        if (getInternalTagValue(perm, `first_lifeloss_${context.actorPlayerId}_t${state.turnNumber}`) === '1') {
          return false;
        }
        return true;
      }
      if (/\bopponent\b/.test(desc)) return Boolean(context.actorPlayerId && context.actorPlayerId !== perm.controllerId);
      if (/\byou\b/.test(desc) && !/\bplayer\b/.test(desc)) return context.actorPlayerId === perm.controllerId;
      return Boolean(context.actorPlayerId);
    }

    case 'discard': {
      if (/\bopponent\b/.test(desc)) return Boolean(context.actorPlayerId && context.actorPlayerId !== perm.controllerId);
      if (/\ba\s+player\b/.test(desc)) return Boolean(context.actorPlayerId);
      return context.actorPlayerId === perm.controllerId;
    }

    case 'sacrifice': {
      const sacCard = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      const sacCardData =
        context.sacrificedCard ??
        (context.sourceInstanceId
          ? sacCard?.card ?? getDeletedTokenCardSnapshot(state, context.sourceInstanceId)
          : undefined);
      const sacHdr = extractTriggerHeaderPart(eff.description, perm.card.name).toLowerCase() || desc;
      if (
        /\bnontoken\b/.test(sacHdr) &&
        (sacCard?.isToken || (!sacCard && Boolean(context.sourceInstanceId && getDeletedTokenCardSnapshot(state, context.sourceInstanceId))))
      ) {
        return false;
      }
      if (/\bopponent\b/.test(sacHdr)) {
        if (!context.actorPlayerId || context.actorPlayerId === perm.controllerId) return false;
      } else if (!/\ba\s+player\b/.test(sacHdr)) {
        if (context.actorPlayerId !== perm.controllerId) return false;
      }
      const needsTypeFilter =
        /\b(?:artifact|creature|foods?|treasures?|clues?|land)\b/.test(sacHdr) &&
        !/\bpermanent\b/.test(sacHdr);
      if (!sacCardData) {
        return !needsTypeFilter;
      }
      if (/\bartifact\s+or\s+creature\b|\bcreature\s+or\s+artifact\b/.test(sacHdr)) {
        if (!isArtifact(sacCardData) && !isCreature(sacCardData)) return false;
      } else {
        if (/\bcreature\b/.test(sacHdr) && !/\bpermanent\b/.test(sacHdr) && !isCreature(sacCardData)) return false;
        if (/\bartifact\b/.test(sacHdr) && !/\bpermanent\b/.test(sacHdr) && !isArtifact(sacCardData)) return false;
      }
      if (/\bland\b/.test(sacHdr) && !/\bpermanent\b/.test(sacHdr) && !isLand(sacCardData)) return false;
      if (/\bfoods?\b/.test(sacHdr) && !sacCardData.typeLine.toLowerCase().includes('food')) return false;
      if (/\btreasures?\b/.test(sacHdr) && !sacCardData.typeLine.toLowerCase().includes('treasure')) return false;
      if (/\bclues?\b/.test(sacHdr) && !sacCardData.typeLine.toLowerCase().includes('clue')) return false;
      const colorPairs: Array<[RegExp, ManaColor]> = [
        [/\bwhite\b/, 'W'],
        [/\bblue\b/, 'U'],
        [/\bblack\b/, 'B'],
        [/\bred\b/, 'R'],
        [/\bgreen\b/, 'G'],
      ];
      const reqCols = colorPairs.filter(([re]) => re.test(sacHdr)).map(([, col]) => col);
      if (reqCols.length > 0) {
        const isOr = /\b(?:white|blue|black|red|green)\s+or\s+(?:white|blue|black|red|green)\b/.test(sacHdr);
        if (isOr) {
          if (!reqCols.some((c) => sacCardData.colors.includes(c))) return false;
        } else if (!reqCols.every((c) => sacCardData.colors.includes(c))) {
          return false;
        }
      }
      return true;
    }

    case 'becomes_target': {
      const tgt = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!tgt) return false;
      const tgtHdr = extractTriggerHeaderPart(eff.description, perm.card.name).toLowerCase() || (desc.split(',')[0] ?? desc);
      const targetingItem = context.targetingStackItemId
        ? state.stack.find((s) => s.id === context.targetingStackItemId)
        : undefined;
      if (/\bactivated\s+abilit(?:y|ies)\b/.test(tgtHdr) && !/\bspell\b/.test(tgtHdr)) {
        if (targetingItem?.kind !== 'activated_ability') return false;
      } else if (/\bof\s+a\s+spell\b/.test(tgtHdr) && !/\babilit(?:y|ies)\b/.test(tgtHdr)) {
        if (targetingItem && targetingItem.kind !== 'spell') return false;
      }
      if (/\bbecomes?\s+the\s+target\b/.test(tgtHdr)) {
        if (/\b(?:a|any|one\s+or\s+more)\s+creatures?\b/.test(tgtHdr)) {
          if (!isCreature(tgt.card)) return false;
          if (/\ban\s+opponent\s+controls\b/.test(tgtHdr)) {
            if (tgt.controllerId === perm.controllerId) return false;
            if (/\b(?:spell|ability)\s+you\s+control\b/.test(tgtHdr) && context.actorPlayerId !== perm.controllerId) {
              return false;
            }
            return true;
          }
          if (/\bcreatures?\s+you\s+control\b/.test(tgtHdr) && tgt.controllerId !== perm.controllerId) {
            return false;
          }
          if (
            perm.card.name.trim().toLowerCase() === 'professor hojo' &&
            getInternalTagValue(perm, 'hojo_draw_used_turn') === String(state.turnNumber)
          ) {
            return false;
          }
          return true;
        }
      }
      return isSelf;
    }

    case 'tap_for_mana': {
      const tappedSrc = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!tappedSrc) return false;
      if (/\benchanted\b/.test(desc)) {
        return perm.attachedTo === tappedSrc.instanceId;
      }
      const permNameLow = perm.card.name.toLowerCase();
      if (
        /(?:(?<![a-z0-9_])~|\bthis\s+(?:land|permanent|artifact|creature))\s+(?:is\s+tapped|becomes\s+tapped)\b/.test(desc) ||
        (permNameLow.length >= 3 && desc.includes(permNameLow) && /\b(?:becomes\s+tapped|is\s+tapped)\b/.test(desc))
      ) {
        return tappedSrc.instanceId === perm.instanceId;
      }
      if (!/\ba\s+player\b/.test(desc) && !/\ban\s+opponent\b/.test(desc)) {
        if (context.actorPlayerId !== perm.controllerId) return false;
      } else if (/\ban\s+opponent\b/.test(desc) && context.actorPlayerId === perm.controllerId) {
        return false;
      }
      if (/\bforest\b/.test(desc) && !tappedSrc.card.typeLine.toLowerCase().includes('forest')) return false;
      if (/\bisland\b/.test(desc) && !tappedSrc.card.typeLine.toLowerCase().includes('island')) return false;
      if (/\bswamp\b/.test(desc) && !tappedSrc.card.typeLine.toLowerCase().includes('swamp')) return false;
      if (/\bmountain\b/.test(desc) && !tappedSrc.card.typeLine.toLowerCase().includes('mountain')) return false;
      if (/\bplains\b/.test(desc) && !tappedSrc.card.typeLine.toLowerCase().includes('plains')) return false;
      if (/\bsnow\s+land\b/.test(desc) && !tappedSrc.card.typeLine.toLowerCase().includes('snow')) return false;
      if (/\bland\b/.test(desc) && !isLand(tappedSrc.card)) return false;
      if (/\bcreature\b/.test(desc) && !/\bland\b/.test(desc) && !isCreature(tappedSrc.card)) return false;
      return true;
    }

    case 'counters_put':
      return matchesCounterPutFilter(state, perm, eff.description ?? '', context, false, false, getLayerMap);

    default:
      return false;
  }
}

const TRIGGER_DOUBLER_NAMES = new Set<string>([
  'elesh norn, mother of machines',
  'hushbringer',
  'torpor orb',
  'hushwing gryff',
  'tocatli honor guard',
  'doorkeeper thrull',
  'panharmonicon',
  'yarok, the desecrated',
  'isshin, two heavens as one',
  'wulfgar of icewind dale',
  'teysa karlov',
  'drivnod, carnage dominus',
  'veyran, voice of duality',
  'harmonic prodigy',
  'roaming throne',
  'delney, streetwise lookout',
  'annie joins up',
  'gandalf the white',
  'cloud, midgar mercenary',
]);

/**
 * Compute CR 603.2d trigger multiplier and suppression across all iconic Commander trigger doublers & suppressors:
 * Panharmonicon, Yarok, Elesh Norn Mother of Machines, Hushbringer, Torpor Orb, Hushwing Gryff, Tocatli Honor Guard,
 * Doorkeeper Thrull, Isshin, Wulfgar, Teysa Karlov, Drivnod, Veyran, Harmonic Prodigy, Roaming Throne, Delney,
 * Annie Joins Up, Gandalf the White.
 */
function computeTriggerCopies(
  state: GameState,
  perm: CardInstance,
  condition: ExtendedTriggerCondition,
  context: TriggerContext,
  isSelfDiesPath = false,
  getLayerMap?: LazyLayerMapGetter,
  eff?: CompiledCardEffect
): number {
  const srcCard = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
  const isSpecialActionLandPlayTrigger =
    condition === 'landfall' &&
    Boolean(context.fromLandPlay) &&
    /\bwhenever\s+you\s+play\s+a\s+land\b/i.test(eff?.description ?? '');
  let copies = 1;
  let suppressorLayerMap: Record<string, ComputedCardCharacteristics> | null | undefined;
  const boardHasLayers = hasActiveLayerEffects(state);

  for (const bid of state.zones.battlefield) {
    const b = state.cards[bid];
    if (!b || b.faceDown) continue;
    if (isPhasedOut(b)) continue;
    if (suppressorLayerMap === undefined && (boardHasLayers || boardMayHaveAbilityRemoval(state))) {
      suppressorLayerMap = getLayerMap ? getLayerMap() : evaluateContinuousEffects(state, { battlefieldOnly: true });
    }
    const bName = (suppressorLayerMap?.[bid]?.activeName ?? b.card.name).trim().toLowerCase();
    if (!TRIGGER_DOUBLER_NAMES.has(bName)) continue;
    if (suppressorLayerMap?.[bid]?.abilitiesRemoved) continue;

    // Symmetric creature ETB / dies trigger suppressors (Hushbringer, Torpor Orb, Hushwing Gryff, Tocatli Honor Guard, Doorkeeper Thrull)
    if (bName === 'hushbringer' && (condition === 'etb' || condition === 'dies') && srcCard && isCreature(srcCard.card)) {
      return 0;
    }
    if (
      (bName === 'torpor orb' || bName === 'hushwing gryff' || bName === 'tocatli honor guard') &&
      condition === 'etb' &&
      srcCard &&
      isCreature(srcCard.card)
    ) {
      return 0;
    }
    if (
      bName === 'doorkeeper thrull' &&
      condition === 'etb' &&
      srcCard &&
      (isCreature(srcCard.card) || isArtifact(srcCard.card))
    ) {
      return 0;
    }

    // Elesh Norn, Mother of Machines: suppresses opponents' ETB/landfall triggers!
    // CR 305.1: Special-action "Whenever you play a land" triggers (e.g. Flubs, the Fool) are NOT ETB triggers!
    if (
      bName === 'elesh norn, mother of machines' &&
      b.controllerId !== perm.controllerId &&
      (condition === 'etb' || condition === 'landfall') &&
      !isSpecialActionLandPlayTrigger &&
      srcCard
    ) {
      return 0;
    }

    if (b.controllerId !== perm.controllerId) continue;

    if (bName === 'panharmonicon' && condition === 'etb' && srcCard) {
      if (isCreature(srcCard.card) || isArtifact(srcCard.card)) copies += 1;
    } else if (
      (bName === 'yarok, the desecrated' || bName === 'elesh norn, mother of machines') &&
      (condition === 'etb' || condition === 'landfall') &&
      !isSpecialActionLandPlayTrigger &&
      srcCard
    ) {
      copies += 1;
    } else if (
      bName === 'isshin, two heavens as one' &&
      condition === 'attacks' &&
      srcCard
    ) {
      // Isshin doubles ANY creature attacking triggering a permanent you control (including opponent attackers!)
      copies += 1;
    } else if (
      bName === 'wulfgar of icewind dale' &&
      condition === 'attacks' &&
      srcCard &&
      srcCard.controllerId === perm.controllerId
    ) {
      copies += 1;
    } else if (
      (bName === 'teysa karlov' || bName === 'drivnod, carnage dominus') &&
      condition === 'dies' &&
      srcCard &&
      isCreature(srcCard.card)
    ) {
      copies += 1;
    } else if (
      bName === 'veyran, voice of duality' &&
      condition === 'cast_spell' &&
      !context.counteredSpell &&
      context.actorPlayerId === perm.controllerId &&
      context.spellCard &&
      (isInstant(context.spellCard.card) || isSorcery(context.spellCard.card))
    ) {
      copies += 1;
    } else if (
      bName === 'harmonic prodigy' &&
      b.instanceId !== perm.instanceId &&
      (cardHasSubtypeOrChangeling(state, perm, 'shaman', getLayerMap) ||
        cardHasSubtypeOrChangeling(state, perm, 'wizard', getLayerMap))
    ) {
      copies += 1;
    } else if (
      bName === 'roaming throne' &&
      b.instanceId !== perm.instanceId &&
      isCreature(perm.card)
    ) {
      const chosenType = getInternalTagValue(b, 'chosen_type');
      if (chosenType && cardHasSubtypeOrChangeling(state, perm, chosenType, getLayerMap)) {
        copies += 1;
      }
    } else if (
      bName === 'delney, streetwise lookout' &&
      (isSelfDiesPath
        ? (perm.lastKnownInfo !== undefined ? perm.lastKnownInfo.isCreature : isCreature(perm.card))
        : (suppressorLayerMap?.[perm.instanceId]?.isCreature ?? isActiveCreature(perm, state.turnNumber))) &&
      ((isSelfDiesPath
        ? (perm.lastKnownInfo !== undefined ? perm.lastKnownInfo.power : parsePrintedPower(perm.card.power))
        : getEffectivePowerToughness(state, perm.instanceId, getLayerMap ? getLayerMap() : suppressorLayerMap)?.power) ?? 99) <= 2
    ) {
      copies += 1;
    } else if (
      bName === 'annie joins up' &&
      isLegendary(perm.card) &&
      isCreature(perm.card)
    ) {
      copies += 1;
    } else if (
      bName === 'gandalf the white' &&
      (condition === 'etb' || condition === 'dies' || condition === 'leaves_battlefield') &&
      srcCard &&
      (isLegendary(srcCard.card) || isArtifact(srcCard.card))
    ) {
      copies += 1;
    } else if (bName === 'cloud, midgar mercenary') {
      const cloudEquipped = state.zones.battlefield.some((eqId) => {
        const eq = state.cards[eqId];
        return Boolean(eq && !isPhasedOut(eq) && eq.attachedTo === b.instanceId && isEquipment(eq.card));
      });
      if (
        cloudEquipped &&
        (perm.instanceId === b.instanceId ||
          (perm.attachedTo === b.instanceId && isEquipment(perm.card)))
      ) {
        copies += 1;
      }
    }
  }

  return Math.min(copies, 6);
}

/**
 * Return true ONLY when a triggered ability genuinely references the triggering/active/attacking/damaged
 * player (`that player`, `they lose/draw/discard/sacrifice`, `to them`, `its controller`, `its owner`,
 * or known scripted single-player context triggers).
 * Prevents (a) attaching an opponent ref to UNTARGETED triggers (`Rhystic Study`, `Smothering Tithe`, `Soul Warden`),
 * and (b) attaching `p1` as target on own-turn upkeep/end-step targeting triggers (`Court of Ire`).
 */
function triggerReferencesContextPlayer(eff: CompiledCardEffect): boolean {
  const idLower = eff.id.toLowerCase();
  if (
    idLower === 'nekusar_draw_step_extra' ||
    idLower === 'nekusar_opponent_draw_damage' ||
    idLower === 't2k_howling_mine_draw' ||
    idLower === 't2k_suture_priest_etb' ||
    idLower === 't2k_suture_priest_opp_etb' ||
    idLower === 't2k_underworld_dreams_draw' ||
    idLower === 't2k_fate_unraveler_draw' ||
    idLower === 't2k_razorkin_needlehead_draw' ||
    idLower === 't5_massacre_wurm_dies' ||
    idLower === 't2k_dingus_staff'
  ) {
    return true;
  }
  const descLower = (eff.description ?? '').toLowerCase();
  if (
    /\b(?:that\s+player|to\s+them|its\s+controller|that\s+creature's\s+controller|its\s+owner|each\s+other\s+opponent|they\s+lose|they\s+draw|they\s+discard|they\s+sacrifice|they\s+mill)\b/.test(
      descLower
    )
  ) {
    return true;
  }
  for (const act of eff.actions) {
    if (act.type === 'scripted_handler') {
      const sid = act.scriptId.toLowerCase();
      if (
        sid === 'kediss_damage' ||
        sid === 'gonti_exile_steal' ||
        sid === 'v4:kediss_damage' ||
        sid === 'v4:gonti_exile_steal' ||
        sid.includes(':that_player') ||
        sid.includes(':its_controller') ||
        sid.includes(':its_owner') ||
        sid.includes(':active_player') ||
        sid.includes(':attacking_player') ||
        sid.includes(':defending_player')
      ) {
        return true;
      }
    }
  }
  return false;
}

/** Build context-propagated `TargetRef[]` for a triggered ability pushed onto the stack. */
function buildTriggeredTargets(
  state: GameState,
  perm: CardInstance,
  eff: CompiledCardEffect,
  condition: ExtendedTriggerCondition,
  context: TriggerContext
): TargetRef[] {
  // ONLY inherit cast-time `spellTargets` onto the entering permanent's OWN ETB triggers — NEVER onto
  // bystander ETB watchers, and NEVER leak an attached Aura's Enchant host into an ETB trigger (Sheltered by Ghosts / Chains of Custody)
  // while preserving graveyard targets for Animate Dead / Necromancy!
  if (
    condition === 'etb' &&
    context.sourceInstanceId === perm.instanceId &&
    context.spellTargets &&
    context.spellTargets.length > 0
  ) {
    const filtered = isAura(perm.card)
      ? context.spellTargets.filter(
          (t) => !(t.type === 'card' && perm.attachedTo && t.instanceId === perm.attachedTo)
        )
      : context.spellTargets;
    if (filtered.length > 0) {
      return filtered.map((t) => ({ ...t }));
    }
  }

  if (eff.id.startsWith('f2_')) {
    const f2Targets = buildF2TriggeredTargets(state, perm, eff, context);
    if (f2Targets !== null) return f2Targets;
  }
  const targets: TargetRef[] = [];
  const descLower = (eff.description ?? '').toLowerCase();
  const refsContextPlayer = triggerReferencesContextPlayer(eff);
  const hasScript = (substr: string) =>
    eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId.toLowerCase().includes(substr));

  if (condition === 'deals_combat_damage_to_player' && (hasScript('gonti_exile_steal') || hasScript('kediss_damage'))) {
    // Pass BOTH damaged opponent (`player`) AND attacking creature (`card`) so Gonti & Kediss never mis-target!
    if (context.targetPlayerId && context.targetPlayerId !== perm.controllerId) {
      targets.push({ type: 'player', playerId: context.targetPlayerId });
    }
    if (context.sourceInstanceId) {
      targets.push({ type: 'card', instanceId: context.sourceInstanceId });
    }
    return targets;
  }

  // Propagate entering permanent for "untap it" (Amulet of Vigor — including self under Blind Obedience!) or "copy of that creature" (Riku of Two Reflections)
  const isAmuletSelfOrOtherUntap =
    eff.id === 't2k_amulet_of_vigor_etb' ||
    (/\bwhenever\s+(?:a|an)\s+[^.,;]*\benters(?:\s+the\s+battlefield)?\s+tapped\b/.test(descLower) &&
      /\buntap\s+it\b/.test(descLower));
  if (
    condition === 'etb' &&
    context.sourceInstanceId &&
    (isAmuletSelfOrOtherUntap || context.sourceInstanceId !== perm.instanceId) &&
    state.cards[context.sourceInstanceId]?.zone === 'battlefield' &&
    (isAmuletSelfOrOtherUntap ||
      /\buntap\s+it\b/.test(descLower) ||
      /\bcopy\s+of\s+that\s+(?:creature|artifact|permanent)\b/.test(descLower))
  ) {
    targets.push({ type: 'card', instanceId: context.sourceInstanceId });
  }

  // Propagate tapped land for Vorinclex / tap_for_mana triggers referencing "that land" / "doesn't untap"
  if (
    condition === 'tap_for_mana' &&
    context.sourceInstanceId &&
    state.cards[context.sourceInstanceId]?.zone === 'battlefield' &&
    (/\bthat\s+(?:land|permanent|artifact|creature)\b/.test(descLower) ||
      /\bdoesn't\s+untap\b/.test(descLower) ||
      /\bthat\s+land\s+produced\b/.test(descLower))
  ) {
    targets.push({ type: 'card', instanceId: context.sourceInstanceId });
  }

  // Propagate the cast spell's StackItem for spell-copy and spell-counter triggers (Thousand-Year Storm, Riku, Vexing Bauble, Boromir, Lavinia)
  if (
    condition === 'cast_spell' &&
    context.spellStackItemId &&
    (/\bcopy\s+(?:it|that\s+spell)\b/.test(descLower) ||
      /\bcounter\s+(?:it|that\s+spell)\b/.test(descLower) ||
      hasScript('v4:counter'))
  ) {
    targets.push({ type: 'stack', stackItemId: context.spellStackItemId });
  }

  // Propagate targeted creature/permanent for becomes_target triggers referencing "that creature" (e.g. Shay Cormac bounty counter!)
  if (
    condition === 'becomes_target' &&
    context.sourceInstanceId &&
    state.cards[context.sourceInstanceId]?.zone === 'battlefield' &&
    /\bthat\s+(?:creature|permanent|artifact|enchantment)\b/.test(descLower)
  ) {
    targets.push({ type: 'card', instanceId: context.sourceInstanceId });
  }

  // Propagate discarded card + discarding player for discard-type-checking triggers (Waste Not, Bone Miser, etc.)
  if (
    condition === 'discard' &&
    (hasScript('waste_not_discard') ||
      /\bdiscards?\s+(?:a|an)\s+(?:creature|land|nonland|noncreature|permanent|artifact|enchantment|instant|sorcery)\b/.test(
        descLower
      ))
  ) {
    if (context.sourceInstanceId && state.cards[context.sourceInstanceId]) {
      targets.push({ type: 'card', instanceId: context.sourceInstanceId });
    }
    if (context.actorPlayerId) {
      targets.push({ type: 'player', playerId: context.actorPlayerId });
    }
    return targets;
  }

  if (condition === 'dies') {
    const permLow = perm.card.name.trim().toLowerCase();
    if (permLow === 'karmic justice' && context.destroyedByPlayerId) {
      targets.push({ type: 'player', playerId: context.destroyedByPlayerId });
      return targets;
    }
    if ((permLow === 'grave betrayal' || hasScript('grave_betrayal_return')) && context.sourceInstanceId) {
      targets.push({ type: 'card', instanceId: context.sourceInstanceId });
      return targets;
    }
  }

  if (refsContextPlayer) {
    if (condition === 'deals_combat_damage_to_player') {
      const dmgControllerId =
        context.actorPlayerId ??
        (context.sourceInstanceId ? state.cards[context.sourceInstanceId]?.controllerId : undefined);
      if (/\bits\s+controller\b/.test(descLower) && dmgControllerId) {
        targets.push({ type: 'player', playerId: dmgControllerId });
      } else if (context.targetPlayerId && context.targetPlayerId !== perm.controllerId) {
        targets.push({ type: 'player', playerId: context.targetPlayerId });
      }
    } else if (
      condition === 'draw_step' ||
      condition === 'upkeep' ||
      condition === 'end_step' ||
      condition === 'precombat_main' ||
      condition === 'postcombat_main'
    ) {
      // ONLY attach active player when trigger genuinely references "that player" / "they" (e.g. Kami, Howling Mine, Nekusar draw step)
      if (context.actorPlayerId) {
        targets.push({ type: 'player', playerId: context.actorPlayerId });
      }
    } else if (
      condition === 'draw_card' ||
      condition === 'discard' ||
      condition === 'cast_spell' ||
      condition === 'lose_life' ||
      condition === 'dies' ||
      condition === 'sacrifice' ||
      condition === 'etb' ||
      condition === 'landfall'
    ) {
      const actor =
        context.actorPlayerId ??
        (context.sourceInstanceId ? state.cards[context.sourceInstanceId]?.controllerId : undefined);
      if (actor && actor !== perm.controllerId) {
        targets.push({ type: 'player', playerId: actor });
      } else if (
        actor === perm.controllerId &&
        (/\bthat\s+player\s+draws\b/.test(descLower) ||
          /\bits\s+controller\s+draws\b/.test(descLower) ||
          /\bdeals?\s+\d+\s+damage\s+to\s+that\s+player\b/.test(descLower) ||
          eff.id.toLowerCase() === 't2k_dingus_staff' ||
          /\bthat\s+(?:creature|land|permanent|artifact|enchantment)'s\s+controller\b/.test(descLower) ||
          hasScript(':that_player'))
      ) {
        targets.push({ type: 'player', playerId: actor });
      }
    }
  }

  if (condition === 'becomes_target') {
    if (
      context.sourceInstanceId &&
      state.cards[context.sourceInstanceId]?.zone === 'battlefield' &&
      !targets.some((t) => t.type === 'card' && t.instanceId === context.sourceInstanceId)
    ) {
      targets.push({ type: 'card', instanceId: context.sourceInstanceId });
    }
    if (
      context.targetingStackItemId &&
      (perm.card.name.trim().toLowerCase() === 'kira, great glass-spinner' ||
        hasScript('kira_counter_first') ||
        hasScript('valkmira_ward_1'))
    ) {
      targets.push({ type: 'stack', stackItemId: context.targetingStackItemId });
    }
  }

  // Pass entering permanent ref for ETB triggers that inspect or modify THAT entering permanent!
  if (
    condition === 'etb' &&
    context.sourceInstanceId &&
    context.sourceInstanceId !== perm.instanceId &&
    state.cards[context.sourceInstanceId]?.zone === 'battlefield'
  ) {
    const pLow = perm.card.name.trim().toLowerCase();
    if (
      pLow === 'the great henge' ||
      pLow === 'tribute to the world tree' ||
      pLow === 'surrak and goreclaw' ||
      pLow === 'bramble sovereign' ||
      pLow === 'kodama of the east tree' ||
      pLow === 'selvala, heart of the wilds' ||
      pLow === 'scurry oak' ||
      pLow === 'geralf, the fleshwright'
    ) {
      if (!targets.some((t) => t.type === 'card' && t.instanceId === context.sourceInstanceId)) {
        targets.push({ type: 'card', instanceId: context.sourceInstanceId });
      }
    }
  }

  // Pass spell-caster player ref for Glademuse ("Whenever a player casts a spell, if it's not their turn, that player draws a card.")
  if (
    condition === 'cast_spell' &&
    perm.card.name.trim().toLowerCase() === 'glademuse' &&
    context.actorPlayerId &&
    !targets.some((t) => t.type === 'player')
  ) {
    targets.push({ type: 'player', playerId: context.actorPlayerId });
  }

  // Propagate triggering permanent reference for token-copy triggers (Miirym, Riku, Ratadrabik)
  if (
    (condition === 'etb' || condition === 'dies') &&
    context.sourceInstanceId &&
    context.sourceInstanceId !== perm.instanceId &&
    (hasScript('token_copy') || hasScript('create_token_copy')) &&
    !targets.some((t) => t.type === 'card' && t.instanceId === context.sourceInstanceId)
  ) {
    targets.push({ type: 'card', instanceId: context.sourceInstanceId });
  }

  return targets;
}

/** Check if a tap_for_mana trigger is a CR 605.4a triggered mana ability (resolves immediately without stack). */
function isTriggeredManaAbility(eff: CompiledCardEffect): boolean {
  if (eff.actions.length === 0) return false;
  return eff.actions.every(
    (a) =>
      a.type === 'add_mana' ||
      (a.type === 'scripted_handler' &&
        (a.scriptId.startsWith('v4:mana_add:') || a.scriptId.startsWith('v4:mana_scaled:')))
  );
}

/** Normalize text for DFC face matching: strip reminder text, normalize Unicode minus/quotes, collapse whitespace. */
function normalizeDfcFaceText(raw: string): string {
  let s = raw;
  for (let pass = 0; pass < 2; pass++) {
    const next = s.replace(/\([^()]*\)/g, ' ');
    if (next === s) break;
    s = next;
  }
  return s
    .replace(/[−–]/g, '-')
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Determine whether `eff` belongs to the currently active face (`activeFaceIndex`, defaulting to 0) of a DFC.
 * Enforced across battlefield observers, self-dies, and self-LTB trigger loops.
 */
function isEffectOnActiveFace(
  card: CardData,
  activeFaceIndex: number | undefined,
  eff: CompiledCardEffect
): boolean {
  const activeIdx: 0 | 1 = activeFaceIndex === 1 ? 1 : 0;
  const taggedFace = (eff as CompiledCardEffect & { faceIndex?: 0 | 1 }).faceIndex;
  if (taggedFace === 0 || taggedFace === 1) {
    return taggedFace === activeIdx;
  }

  let faceNames: [string, string] | null = null;
  let faceOracles: [string, string] | null = null;
  if (card.cardFaces && card.cardFaces.length >= 2) {
    faceNames = [card.cardFaces[0]?.name ?? '', card.cardFaces[1]?.name ?? ''];
    faceOracles = [card.cardFaces[0]?.oracleText ?? '', card.cardFaces[1]?.oracleText ?? ''];
  } else if (card.oracleText?.includes('\n//\n')) {
    const oParts = card.oracleText.split(/\n\/\/\n/);
    const nParts = card.name.split(/\s*\/\/\s*/);
    faceNames = [nParts[0] ?? '', nParts[1] ?? ''];
    faceOracles = [oParts[0] ?? '', oParts[1] ?? ''];
  }
  if (!faceOracles || !faceNames) return true;

  const inactiveIdx: 0 | 1 = activeIdx === 1 ? 0 : 1;
  const rawDesc = eff.description ?? '';
  const descNorm = normalizeDfcFaceText(rawDesc);
  if (!descNorm) return true;

  const activeOracleNorm = normalizeDfcFaceText(faceOracles[activeIdx]);
  const inactiveOracleNorm = normalizeDfcFaceText(faceOracles[inactiveIdx]);

  // 1. Check explicit face-name prefixes / mentions (handles paraphrased scripted DFCs like Sephiroth, Venom, Ojer Taq!)
  const buildNameKeys = (faceName: string): string[] => {
    const full = faceName.trim().replace(/[’‘]/g, "'").toLowerCase();
    if (!full) return [];
    const keys = [full];
    if (full.includes(',')) {
      const short = full.split(',')[0].trim();
      if (short.length >= 4 && !keys.includes(short)) keys.push(short);
    }
    return keys;
  };
  const activeKeys = buildNameKeys(faceNames[activeIdx]);
  const inactiveKeys = buildNameKeys(faceNames[inactiveIdx]).filter((k) => !activeKeys.includes(k));
  const activeUniqueKeys = activeKeys.filter((k) => !buildNameKeys(faceNames[inactiveIdx]).includes(k));

  // Explicit prefix check (`BackFaceName — ...` or `When <FaceName> ...`)
  const startsWithFace = (keys: string[]): boolean =>
    keys.some((k) => {
      const esc = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`^(?:(?:when(?:ever)?\\s+)?${esc}\\b|${esc}\\s*[—:])`, 'i').test(descNorm);
    });

  const startsActive = startsWithFace(activeUniqueKeys);
  const startsInactive = startsWithFace(inactiveKeys);
  if (startsInactive && !startsActive) return false;
  if (startsActive && !startsInactive) return true;

  // 2. Normalized full description / sentence / header matching (handles reminder text, Unicode minus, short triggers < 16 chars)
  const probes: string[] = [];
  if (descNorm.length >= 8) probes.push(descNorm.slice(0, Math.min(140, descNorm.length)).trim());
  const firstSentence = descNorm.split('.')[0]?.trim() ?? '';
  if (firstSentence.length >= 8 && !probes.includes(firstSentence)) probes.push(firstSentence);
  const headerClause = descNorm.split(',')[0]?.trim() ?? '';
  if (headerClause.length >= 8 && !probes.includes(headerClause)) probes.push(headerClause);

  for (const probe of probes) {
    const inActive = activeOracleNorm.includes(probe);
    const inInactive = inactiveOracleNorm.includes(probe);
    if (inInactive && !inActive) return false;
    if (inActive && !inInactive) return true;
  }

  // 3. Fallback: non-prefix face name mention check (strip ONLY destination face names in imperative/past-participle
  // transform clauses while preserving owning subjects and `"when(ever)/as ... transforms into <BackFace>"` headers!)
  const withoutTransformInto = stripTransformDestinationNames(descNorm, faceNames);
  const mentionsInactiveClean = inactiveKeys.some((k) => {
    const esc = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${esc}\\b`, 'i').test(withoutTransformInto);
  });
  const mentionsActiveClean = activeUniqueKeys.some((k) => {
    const esc = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${esc}\\b`, 'i').test(withoutTransformInto);
  });
  if (mentionsInactiveClean && !mentionsActiveClean) return false;

  return true;
}

/**
 * Fire triggers for tapping an untapped creature an opponent controls:
 * - **Hylda of the Icy Crown**: pay {1} -> modal (4/4 Elemental / +1/+1 on own creatures / scry 2 + draw 1)
 * - **Sharae of Numbing Depths**: once each turn, draw a card
 * - **Rhoda, Geist Avenger**: whenever an opponent's creature becomes tapped (not attacking), put a +1/+1 counter on Rhoda
 */
export function fireTapOpponentCreatureTriggers(
  state: GameState,
  actorPlayerId: string,
  tappedInstanceId: string,
  events: string[],
  options?: { fromAttacking?: boolean }
): void {
  if (state.status !== 'playing' || state.settings.rulesMode === 'full_manual') return;
  const tapped = state.cards[tappedInstanceId];
  if (!tapped || tapped.zone !== 'battlefield') return;
  const layerMap = hasActiveLayerEffects(state)
    ? evaluateContinuousEffects(state, { battlefieldOnly: true })
    : null;
  const tappedIsCreature = layerMap?.[tappedInstanceId]
    ? layerMap[tappedInstanceId].isCreature
    : isActiveCreature(tapped, state.turnNumber);

  for (const bfId of state.zones.battlefield) {
    const perm = state.cards[bfId];
    if (!perm || isPhasedOut(perm) || perm.faceDown) continue;
    if (layerMap?.[bfId]?.abilitiesRemoved) continue;
    const n = (layerMap?.[bfId]?.activeName ?? perm.card.name).trim().toLowerCase();

    if (
      !options?.fromAttacking &&
      n === 'hylda of the icy crown' &&
      perm.controllerId === actorPlayerId &&
      tapped.controllerId !== actorPlayerId
    ) {
      if (state.stack.length <= 40) {
        const eff: CompiledCardEffect = {
          id: `hylda_tap_trig_${state.actionSequence}_${state.stack.length}`,
          timing: 'triggered',
          actions: [{ type: 'scripted_handler', scriptId: 'v4:hylda_tap_pay_modal' }],
          description:
            'Whenever you tap an untapped creature an opponent controls, you may pay {1}. When you do, choose one — create a 4/4 Elemental, put a +1/+1 counter on each creature you control, or scry 2 then draw a card.',
          tier: 'scripted',
        };
        state.stack.push({
          id: `stk_hylda_${state.actionSequence}_${state.stack.length + 1}_${bfId}`,
          kind: 'triggered_ability',
          sourceInstanceId: bfId,
          controllerId: perm.controllerId,
          cardName: perm.card.name,
          card: perm.card,
          abilityText: eff.description,
          targets: [],
          automationTier: 'scripted',
          compiledEffects: [eff],
          createdAtTurn: state.turnNumber,
        });
        events.push(`Hylda of the Icy Crown triggers!`);
      }
    } else if (
      !options?.fromAttacking &&
      n === 'sharae of numbing depths' &&
      perm.controllerId === actorPlayerId &&
      tapped.controllerId !== actorPlayerId
    ) {
      const sharaeKey = `sharae_draw_t${state.turnNumber}`;
      if (getInternalTagValue(perm, sharaeKey) !== '1' && state.stack.length <= 40) {
        setInternalTag(perm, sharaeKey, '1');
        const eff: CompiledCardEffect = {
          id: `sharae_tap_draw_${state.actionSequence}`,
          timing: 'triggered',
          actions: [{ type: 'draw', amount: 1, target: 'self' }],
          description: 'Whenever you tap one or more untapped creatures your opponents control, draw a card.',
          tier: 'scripted',
        };
        state.stack.push({
          id: `stk_sharae_${state.actionSequence}_${state.stack.length + 1}_${bfId}`,
          kind: 'triggered_ability',
          sourceInstanceId: bfId,
          controllerId: perm.controllerId,
          cardName: perm.card.name,
          card: perm.card,
          abilityText: eff.description,
          targets: [],
          automationTier: 'scripted',
          compiledEffects: [eff],
          createdAtTurn: state.turnNumber,
        });
        events.push(`Sharae of Numbing Depths triggers (draw a card).`);
      }
    } else if (!options?.fromAttacking && n === 'rhoda, geist avenger' && tappedIsCreature && tapped.controllerId !== perm.controllerId) {
      const cRep = applyCounterReplacements(state, bfId, '+1/+1', 1, 'effect', {
        actingPlayerId: perm.controllerId,
      });
      if (cRep.finalAmount > 0) {
        perm.counters['+1/+1'] = (perm.counters['+1/+1'] ?? 0) + cRep.finalAmount;
        events.push(`Rhoda, Geist Avenger gets ${cRep.finalAmount} +1/+1 counter(s).`);
        fireTriggers(
          state,
          'counters_put',
          {
            sourceInstanceId: bfId,
            actorPlayerId: perm.controllerId,
            counterType: '+1/+1',
            counterAmount: cRep.finalAmount,
            xValue: cRep.finalAmount,
          },
          events
        );
      }
    } else if (n === "gideon's avenger" && tappedIsCreature && tapped.controllerId !== perm.controllerId) {
      const avengerCopies = computeTriggerCopies(
        state,
        perm,
        'upkeep',
        { sourceInstanceId: bfId, actorPlayerId: perm.controllerId },
        false,
        () => layerMap
      );
      for (let gi = 0; gi < avengerCopies; gi++) {
        const rep = applyCounterReplacements(state, bfId, '+1/+1', 1, 'effect', {
          actingPlayerId: perm.controllerId,
        });
        if (rep.finalAmount > 0) {
          perm.counters['+1/+1'] = (perm.counters['+1/+1'] ?? 0) + rep.finalAmount;
          events.push(`Gideon's Avenger gets ${rep.finalAmount} +1/+1 counter(s).`);
          fireTriggers(
            state,
            'counters_put',
            {
              sourceInstanceId: bfId,
              actorPlayerId: perm.controllerId,
              counterType: '+1/+1',
              counterAmount: rep.finalAmount,
              xValue: rep.finalAmount,
            },
            events
          );
        }
      }
    } else if (
      !options?.fromAttacking &&
      n === 'solitary sanctuary' &&
      perm.controllerId === actorPlayerId &&
      tapped.controllerId !== actorPlayerId
    ) {
      if (state.stack.length <= 40) {
        const eff: CompiledCardEffect = {
          id: `f1_solitary_sanctuary_tap_${state.actionSequence}_${state.stack.length}`,
          timing: 'triggered',
          actions: [{ type: 'scripted_handler', scriptId: 'v4:counters:target_own_creature:+1/+1:1' }],
          description:
            'Whenever you tap an untapped creature an opponent controls, put a +1/+1 counter on target creature you control.',
          tier: 'scripted',
        };
        state.stack.push({
          id: `stk_solsan_${state.actionSequence}_${state.stack.length + 1}_${bfId}`,
          kind: 'triggered_ability',
          sourceInstanceId: bfId,
          controllerId: perm.controllerId,
          cardName: perm.card.name,
          card: perm.card,
          abilityText: eff.description,
          targets: [],
          automationTier: 'scripted',
          compiledEffects: [eff],
          createdAtTurn: state.turnNumber,
        });
        events.push(`Solitary Sanctuary triggers (+1/+1 counter on target creature you control).`);
      }
    } else if (!options?.fromAttacking && n === 'verity circle' && tappedIsCreature && tapped.controllerId !== perm.controllerId) {
      if (state.stack.length <= 40) {
        const eff: CompiledCardEffect = {
          id: `f1_verity_circle_tap_${state.actionSequence}_${state.stack.length}`,
          timing: 'triggered',
          actions: [{ type: 'draw', amount: 1, target: 'self' }],
          description:
            "Whenever a creature an opponent controls becomes tapped, if it isn't being declared as an attacker, you may draw a card.",
          tier: 'scripted',
        };
        state.stack.push({
          id: `stk_verity_${state.actionSequence}_${state.stack.length + 1}_${bfId}`,
          kind: 'triggered_ability',
          sourceInstanceId: bfId,
          controllerId: perm.controllerId,
          cardName: perm.card.name,
          card: perm.card,
          abilityText: eff.description,
          targets: [],
          automationTier: 'scripted',
          compiledEffects: [eff],
          createdAtTurn: state.turnNumber,
        });
        events.push(`Verity Circle triggers (draw a card).`);
      }
    }
  }
}

/** Put 1 incarnation counter on Nine Lives after it prevented damage and fire `counters_put`. */
export function applyNineLivesPreventCounter(
  state: GameState,
  nineLivesId: string,
  events: string[]
): void {
  const nl = state.cards[nineLivesId];
  if (!nl || nl.zone !== 'battlefield' || isPhasedOut(nl)) return;
  const cRep = applyCounterReplacements(state, nineLivesId, 'incarnation', 1, 'effect', {
    actingPlayerId: nl.controllerId,
  });
  if (cRep.finalAmount > 0) {
    nl.counters['incarnation'] = (nl.counters['incarnation'] ?? 0) + cRep.finalAmount;
    const msg = `Nine Lives prevents damage and gets ${cRep.finalAmount} incarnation counter(s) (total: ${nl.counters['incarnation']}).`;
    events.push(msg);
    appendLog(state, 'ability', msg, {
      actorPlayerId: nl.controllerId,
      cardName: nl.card.name,
      instanceId: nineLivesId,
    });
    fireTriggers(
      state,
      'counters_put',
      {
        sourceInstanceId: nineLivesId,
        actorPlayerId: nl.controllerId,
        counterType: 'incarnation',
        counterAmount: cRep.finalAmount,
        xValue: cRep.finalAmount,
      },
      events
    );
  }
}

/**
 * Spirit Link / Spirit Loop: "Whenever enchanted creature deals damage, you gain that much life."
 * Triggered ability controlled by the Aura's controller (distinct from Lifelink; stacks with Lifelink).
 */
export function fireSpiritLinkDamageTriggers(
  state: GameState,
  sourceInstanceId: string | null | undefined,
  amount: number,
  events: string[]
): void {
  if (!sourceInstanceId || amount <= 0 || state.status !== 'playing' || state.settings.rulesMode === 'full_manual') {
    return;
  }
  const lm =
    hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;
  for (const bfId of state.zones.battlefield) {
    const aura = state.cards[bfId];
    if (!aura || isPhasedOut(aura) || aura.faceDown || aura.attachedTo !== sourceInstanceId) continue;
    if (lm?.[bfId]?.abilitiesRemoved) continue;
    const nLow = (lm?.[bfId]?.activeName ?? aura.card.name).trim().toLowerCase();
    if (nLow !== 'spirit link' && nLow !== 'spirit loop') continue;
    if (state.stack.length <= 40) {
      const eff: CompiledCardEffect = {
        id: `f1_spirit_link_trig_${state.actionSequence}_${state.stack.length}`,
        timing: 'triggered',
        actions: [{ type: 'gain_life', amount, target: 'self' }],
        description: `Whenever enchanted creature deals damage, you gain ${amount} life.`,
        tier: 'scripted',
      };
      state.stack.push({
        id: `stk_splink_${state.actionSequence}_${state.stack.length + 1}_${bfId}`,
        kind: 'triggered_ability',
        sourceInstanceId: bfId,
        controllerId: aura.controllerId,
        cardName: aura.card.name,
        card: aura.card,
        abilityText: eff.description,
        targets: [],
        automationTier: 'scripted',
        compiledEffects: [eff],
        createdAtTurn: state.turnNumber,
      });
      events.push(`${aura.card.name} triggers (gain ${amount} life).`);
    }
  }
}

/** Sun Droplet: "Whenever you're dealt damage, put that many charge counters on this artifact." */
export function fireSunDropletDamageTriggers(
  state: GameState,
  damagedPlayerId: string,
  amount: number,
  events: string[]
): void {
  if (amount <= 0 || state.status !== 'playing' || state.settings.rulesMode === 'full_manual') {
    return;
  }
  const lm =
    hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;
  for (const bfId of state.zones.battlefield) {
    const perm = state.cards[bfId];
    if (!perm || isPhasedOut(perm) || perm.faceDown) continue;
    if (lm?.[bfId]?.abilitiesRemoved) continue;
    const activeNameLow = (lm?.[bfId]?.activeName ?? perm.card.name).trim().toLowerCase();
    if (activeNameLow === 'sun droplet' && perm.controllerId === damagedPlayerId) {
      if (state.stack.length <= 40) {
        const eff: CompiledCardEffect = {
          id: `f1_sun_droplet_dmg_${state.actionSequence}_${state.stack.length}`,
          timing: 'triggered',
          actions: [{ type: 'add_counters', counterType: 'charge', amount, target: 'self' }],
          description: `Put ${amount} charge counter(s) on Sun Droplet.`,
          tier: 'scripted',
        };
        state.stack.push({
          id: `stk_sundrop_${state.actionSequence}_${state.stack.length + 1}_${bfId}`,
          kind: 'triggered_ability',
          sourceInstanceId: bfId,
          controllerId: perm.controllerId,
          cardName: perm.card.name,
          card: perm.card,
          abilityText: eff.description,
          targets: [],
          automationTier: 'scripted',
          compiledEffects: [eff],
          createdAtTurn: state.turnNumber,
        });
        events.push(`Sun Droplet triggers (+${amount} charge counter(s)).`);
      }
    } else if (activeNameLow === 'sower of discord') {
      const pairRaw = getInternalTagValue(perm, 'sower_players');
      if (!pairRaw) continue;
      const pair = pairRaw.split(',').map((s) => s.trim()).filter(Boolean);
      if (pair.length !== 2 || !pair.includes(damagedPlayerId)) continue;
      const otherId = pair[0] === damagedPlayerId ? pair[1] : pair[0];
      if (!otherId || otherId === damagedPlayerId) continue;
      const otherPlayer = state.players.find((p) => p.id === otherId && !p.eliminated);
      if (!otherPlayer || state.stack.length > 40) continue;
      const eff: CompiledCardEffect = {
        id: `f3_sower_dmg_${state.actionSequence}_${state.stack.length}`,
        timing: 'triggered',
        actions: [{ type: 'lose_life', amount, target: 'target_player' }],
        description: `Sower of Discord causes ${otherPlayer.name} to lose ${amount} life.`,
        tier: 'scripted',
      };
      state.stack.push({
        id: `stk_sower_${state.actionSequence}_${state.stack.length + 1}_${bfId}`,
        kind: 'triggered_ability',
        sourceInstanceId: bfId,
        controllerId: perm.controllerId,
        cardName: perm.card.name,
        card: perm.card,
        abilityText: eff.description,
        targets: [{ type: 'player', playerId: otherId }],
        automationTier: 'scripted',
        compiledEffects: [eff],
        createdAtTurn: state.turnNumber,
      });
      events.push(`Sower of Discord triggers (${otherPlayer.name} loses ${amount} life).`);
    }
  }
}

/** Metropolis Reformer: "Whenever this creature is dealt damage, you gain that much life." */
export function fireMetropolisReformerDamageTrigger(
  state: GameState,
  damagedInst: CardInstance,
  amount: number,
  events: string[],
  precomputedLayerMap?: Record<string, { abilitiesRemoved: boolean; activeName?: string }> | null
): void {
  if (amount <= 0 || state.status !== 'playing' || state.settings.rulesMode === 'full_manual') return;
  if (damagedInst.zone !== 'battlefield' || damagedInst.faceDown || isPhasedOut(damagedInst)) return;
  const lm =
    precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
  if (lm?.[damagedInst.instanceId]?.abilitiesRemoved) return;
  const activeNameLow = (lm?.[damagedInst.instanceId]?.activeName ?? damagedInst.card.name).trim().toLowerCase();
  if (activeNameLow !== 'metropolis reformer') return;
  if (state.stack.length > 40) return;
  const eff: CompiledCardEffect = {
    id: `f3_metropolis_dmg_${state.actionSequence}_${state.stack.length}`,
    timing: 'triggered',
    actions: [{ type: 'gain_life', amount, target: 'self' }],
    description: `Metropolis Reformer was dealt ${amount} damage: you gain ${amount} life.`,
    tier: 'scripted',
  };
  state.stack.push({
    id: `stk_metro_${state.actionSequence}_${state.stack.length + 1}_${damagedInst.instanceId}`,
    kind: 'triggered_ability',
    sourceInstanceId: damagedInst.instanceId,
    controllerId: damagedInst.controllerId,
    cardName: damagedInst.card.name,
    card: damagedInst.card,
    abilityText: eff.description,
    targets: [],
    automationTier: 'scripted',
    compiledEffects: [eff],
    createdAtTurn: state.turnNumber,
  });
  events.push(`Metropolis Reformer triggers (gain ${amount} life).`);
}

/** Selfless Squire: "Whenever damage that would be dealt to you is prevented, put that many +1/+1 counters on this creature." */
export function firePreventedPlayerDamageTriggers(
  state: GameState,
  protectedPlayerId: string,
  preventedAmount: number,
  events: string[]
): void {
  if (preventedAmount <= 0 || state.status !== 'playing' || state.settings.rulesMode === 'full_manual') return;
  const lm =
    hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;
  for (const bfId of state.zones.battlefield) {
    const perm = state.cards[bfId];
    if (!perm || isPhasedOut(perm) || perm.faceDown || perm.controllerId !== protectedPlayerId) continue;
    if (lm?.[bfId]?.abilitiesRemoved) continue;
    if ((lm?.[bfId]?.activeName ?? perm.card.name).trim().toLowerCase() !== 'selfless squire') continue;
    if (state.stack.length > 40) break;
    const eff: CompiledCardEffect = {
      id: `f3_squire_prevent_${state.actionSequence}_${state.stack.length}`,
      timing: 'triggered',
      actions: [{ type: 'add_counters', counterType: '+1/+1', amount: preventedAmount, target: 'self' }],
      description: `Put ${preventedAmount} +1/+1 counter(s) on Selfless Squire.`,
      tier: 'scripted',
    };
    state.stack.push({
      id: `stk_squire_${state.actionSequence}_${state.stack.length + 1}_${bfId}`,
      kind: 'triggered_ability',
      sourceInstanceId: bfId,
      controllerId: perm.controllerId,
      cardName: perm.card.name,
      card: perm.card,
      abilityText: eff.description,
      targets: [],
      automationTier: 'scripted',
      compiledEffects: [eff],
      createdAtTurn: state.turnNumber,
    });
    events.push(`Selfless Squire triggers (+${preventedAmount} +1/+1 counter(s)).`);
  }
}

/** Prosper, Tome-Bound: "Pact Boon — Whenever you play a card from exile, create a Treasure token." */
export function fireProsperPactBoonTriggers(
  state: GameState,
  actorPlayerId: string,
  events: string[]
): void {
  if (state.status !== 'playing' || state.settings.rulesMode === 'full_manual') return;
  const lm =
    hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;
  for (const bfId of state.zones.battlefield) {
    const perm = state.cards[bfId];
    if (!perm || isPhasedOut(perm) || perm.faceDown || perm.controllerId !== actorPlayerId) continue;
    if (lm?.[bfId]?.abilitiesRemoved) continue;
    if ((lm?.[bfId]?.activeName ?? perm.card.name).trim().toLowerCase() !== 'prosper, tome-bound') continue;
    if (state.stack.length > 40) break;
    const eff: CompiledCardEffect = {
      id: `f3_prosper_pact_${state.actionSequence}_${state.stack.length}`,
      timing: 'triggered',
      actions: [
        {
          type: 'create_token',
          count: 1,
          name: 'Treasure',
          power: 0,
          toughness: 0,
          colors: [],
          typeLine: 'Token Artifact — Treasure',
        },
      ],
      description: 'Pact Boon — Create a Treasure token.',
      tier: 'scripted',
    };
    state.stack.push({
      id: `stk_prosper_${state.actionSequence}_${state.stack.length + 1}_${bfId}`,
      kind: 'triggered_ability',
      sourceInstanceId: bfId,
      controllerId: perm.controllerId,
      cardName: perm.card.name,
      card: perm.card,
      abilityText: eff.description,
      targets: [],
      automationTier: 'scripted',
      compiledEffects: [eff],
      createdAtTurn: state.turnNumber,
    });
    events.push(`Prosper, Tome-Bound's Pact Boon triggers (create a Treasure token).`);
  }
}

/** Setzer, Wandering Gambler: "Whenever you win a coin flip, create two tapped Treasure tokens." */
export function fireSetzerCoinWinTriggers(
  state: GameState,
  winnerPlayerId: string,
  events: string[]
): void {
  if (state.status !== 'playing' || state.settings.rulesMode === 'full_manual') return;
  const lm =
    hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;
  for (const bfId of state.zones.battlefield) {
    const perm = state.cards[bfId];
    if (!perm || isPhasedOut(perm) || perm.faceDown || perm.controllerId !== winnerPlayerId) continue;
    if (lm?.[bfId]?.abilitiesRemoved) continue;
    if ((lm?.[bfId]?.activeName ?? perm.card.name).trim().toLowerCase() !== 'setzer, wandering gambler') continue;
    if (state.stack.length > 40) break;
    const eff: CompiledCardEffect = {
      id: `f3_setzer_win_${state.actionSequence}_${state.stack.length}`,
      timing: 'triggered',
      actions: [
        {
          type: 'create_token',
          count: 2,
          name: 'Treasure',
          power: 0,
          toughness: 0,
          colors: [],
          typeLine: 'Token Artifact — Treasure',
          tapped: true,
        },
      ],
      description: 'Whenever you win a coin flip, create two tapped Treasure tokens.',
      tier: 'scripted',
    };
    state.stack.push({
      id: `stk_setzer_win_${state.actionSequence}_${state.stack.length + 1}_${bfId}`,
      kind: 'triggered_ability',
      sourceInstanceId: bfId,
      controllerId: perm.controllerId,
      cardName: perm.card.name,
      card: perm.card,
      abilityText: eff.description,
      targets: [],
      automationTier: 'scripted',
      compiledEffects: [eff],
      createdAtTurn: state.turnNumber,
    });
    events.push(`Setzer, Wandering Gambler triggers (create two tapped Treasure tokens).`);
  }
}

/**
 * Fire triggered abilities across battlefield permanents in APNAP order,
 * pushing matching `StackItem`s onto `state.stack`.
 */
export function fireTriggers(
  state: GameState,
  condition: ExtendedTriggerCondition,
  context: TriggerContext,
  events: string[]
): void {
  if (state.status !== 'playing') return;
  // CR 119.8 / 614: Prevented or zero-amount life gain NEVER triggers `gain_life` abilities!
  if (condition === 'gain_life' && context.xValue !== undefined && context.xValue <= 0) return;

  // CR 702.152a Blitz: "When this creature dies, draw a card." (respects Hushbringer/Teysa/Drivnod via computeTriggerCopies!)
  if (condition === 'dies' && context.sourceInstanceId) {
    const deadCardForWatch = state.cards[context.sourceInstanceId];
    if (deadCardForWatch) {
      checkF2EndBlazeDeathTrigger(state, deadCardForWatch, events);
    }
    const deadBlitz = state.cards[context.sourceInstanceId];
    if (deadBlitz && getInternalTagValue(deadBlitz, 'died_with_blitz') === '1') {
      removeInternalTag(deadBlitz, 'died_with_blitz');
      const blitzCtrl = context.actorPlayerId ?? deadBlitz.controllerId;
      const blitzObserver = { ...deadBlitz, controllerId: blitzCtrl };
      const blitzCopies = computeTriggerCopies(state, blitzObserver, 'dies', context, false);
      for (let bi = 0; bi < blitzCopies && state.stack.length <= 40; bi++) {
        state.stack.push({
          id: `stk_blitz_draw_${state.actionSequence}_${state.stack.length + 1}_${deadBlitz.instanceId}`,
          kind: 'triggered_ability',
          sourceInstanceId: deadBlitz.instanceId,
          controllerId: blitzCtrl,
          cardName: deadBlitz.card.name,
          card: deadBlitz.card,
          abilityText: `Blitz — When ${deadBlitz.card.name} dies, draw a card.`,
          targets: [],
          automationTier: 'scripted',
          compiledEffects: [
            {
              id: `blitz_dies_draw_${deadBlitz.instanceId}`,
              timing: 'triggered',
              trigger: 'dies',
              actions: [{ type: 'draw', amount: 1, target: 'self' }],
              description: `Blitz — When ${deadBlitz.card.name} dies, draw a card.`,
              tier: 'scripted',
            },
          ],
          createdAtTurn: state.turnNumber,
        });
        events.push(`Blitz draw trigger for ${deadBlitz.card.name} goes on the stack.`);
      }
    }
  }

  // Track actual instant spells cast this turn per player (for Kalamax CR 603.4 first-instant check!)
  if (condition === 'cast_spell' && !context.counteredSpell && context.spellCard && isInstant(context.spellCard.card) && context.actorPlayerId) {
    const casterAnchor = getPlayerAnchorCard(state, context.actorPlayerId);
    if (casterAnchor) {
      const instKey = `instants_cast_t${state.turnNumber}`;
      const nextInstCount = (parseInt(getInternalTagValue(casterAnchor, instKey) ?? '0', 10) || 0) + 1;
      setInternalTag(casterAnchor, instKey, String(nextInstCount));
    }
  }

  // Volo's Journal: Whenever you cast a creature spell, note one of its creature types that hasn't been noted yet
  if (condition === 'cast_spell' && !context.counteredSpell && context.spellCard && isCreature(context.spellCard.card) && context.actorPlayerId) {
    const rawTl = context.spellCard.card.cardFaces?.[0]?.typeLine ?? context.spellCard.card.typeLine;
    // Strip Adventure / DFC back-face after `//` so `Faerie Rogue // Instant — Adventure` only extracts `Faerie`, `Rogue`!
    const tl = rawTl.split('//')[0].trim();
    const dashIdx = tl.indexOf('—');
    const spellIsChangeling = hasPrintedChangeling(context.spellCard.card);
    const subs =
      dashIdx !== -1
        ? tl
            .slice(dashIdx + 1)
            .replace(/\bTime\s+Lord\b/gi, 'Time_Lord')
            .split(/\s+/)
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
    const CHANGELING_POOL = [
      'Advisor', 'Angel', 'Ape', 'Archer', 'Artificer', 'Assassin', 'Avatar', 'Badger', 'Bat', 'Bear',
      'Beast', 'Bird', 'Boar', 'Cat', 'Cleric', 'Construct', 'Demon', 'Dinosaur', 'Dog', 'Dragon',
      'Drake', 'Druid', 'Dwarf', 'Elemental', 'Elephant', 'Elf', 'Elk', 'Faerie', 'Fish', 'Fox',
      'Frog', 'Fungus', 'Giant', 'Goblin', 'Golem', 'Griffin', 'Halfling', 'Horror', 'Human', 'Hydra',
      'Illusion', 'Insect', 'Knight', 'Kobold', 'Lizard', 'Merfolk', 'Minotaur', 'Monk', 'Mutant', 'Myr',
      'Ninja', 'Noble', 'Ogre', 'Ooze', 'Orc', 'Otter', 'Owl', 'Ox', 'Pegasus', 'Pest',
      'Phoenix', 'Pirate', 'Plant', 'Rabbit', 'Rat', 'Rhino', 'Rogue', 'Salamander', 'Saproling', 'Scout',
      'Serpent', 'Shaman', 'Shapeshifter', 'Shark', 'Skeleton', 'Sliver', 'Snake', 'Soldier', 'Sphinx', 'Spider',
      'Spirit', 'Squirrel', 'Treefolk', 'Troll', 'Turtle', 'Vampire', 'Wall', 'Warrior', 'Werewolf', 'Wizard',
      'Wolf', 'Wurm', 'Zombie',
    ];
    if (subs.length > 0 || spellIsChangeling) {
      for (const bid of state.zones.battlefield) {
        const j = state.cards[bid];
        if (!j || isPhasedOut(j) || j.controllerId !== context.actorPlayerId) continue;
        if (j.card.name.trim().toLowerCase() !== "volo's journal") continue;
        const existing = (getInternalTagValue(j, 'noted_types') ?? '').split(',').filter(Boolean);
        const existingLow = new Set(existing.map((s) => s.toLowerCase()));
        const fresh =
          subs.find((s) => !existingLow.has(s.toLowerCase())) ??
          (spellIsChangeling ? CHANGELING_POOL.find((s) => !existingLow.has(s.toLowerCase())) : undefined);
        if (fresh) {
          existing.push(fresh);
          setInternalTag(j, 'noted_types', existing.join(','));
          events.push(`Volo's Journal notes creature type: ${fresh} (${existing.length} total).`);
        }
      }
    }
  }

  // Prosper, Tome-Bound (Pact Boon): Whenever you cast a spell from exile (CAST_SPELL, Cascade, Discover, Madness, etc.)!
  if (condition === 'cast_spell' && !context.counteredSpell && context.castFromZone === 'exile' && context.actorPlayerId) {
    fireProsperPactBoonTriggers(state, context.actorPlayerId, events);
  }

  // Ascend (CR 702.131 — Tendershoot Dryad, etc.): If a player controlling a permanent with Ascend controls 10+ permanents, grant City's Blessing
  if (condition === 'etb' || condition === 'upkeep') {
    for (const bid of state.zones.battlefield) {
      const p = state.cards[bid];
      if (!p || isPhasedOut(p) || p.faceDown) continue;
      if (!hasKeyword(p.card.keywords ?? [], 'ascend') && p.card.name.trim().toLowerCase() !== 'tendershoot dryad') continue;
      const cid = p.controllerId;
      if (state.markers?.citysBlessingByPlayer?.[cid]) continue;
      const ownPermCount = state.zones.battlefield.filter((id) => {
        const c = state.cards[id];
        return Boolean(c && !isPhasedOut(c) && c.controllerId === cid);
      }).length;
      if (ownPermCount >= 10) {
        if (!state.markers) state.markers = {};
        if (!state.markers.citysBlessingByPlayer) state.markers.citysBlessingByPlayer = {};
        state.markers.citysBlessingByPlayer[cid] = true;
        events.push(`${state.players.find((pl) => pl.id === cid)?.name ?? cid} gets the City's Blessing (Ascend).`);
      }
    }
  }

  // Fast-path: check if ANY battlefield permanent actually listens to `condition` (or has Prowess on cast_spell)
  const isNonCreatureCast =
    condition === 'cast_spell' && !context.counteredSpell && Boolean(context.spellCard && !isCreature(context.spellCard.card));
  const bfCandidates: CardInstance[] = [];
  for (const bfId of state.zones.battlefield) {
    const perm = state.cards[bfId];
    if (!perm || isPhasedOut(perm)) continue;
    if (perm.faceDown) {
      if (condition === 'attacks' && bfId === context.sourceInstanceId) {
        bfCandidates.push(perm);
      }
      continue;
    }
    if (getCardTriggerEventSet(perm.card).has(condition)) {
      bfCandidates.push(perm);
    } else if (isNonCreatureCast && perm.controllerId === context.actorPlayerId && isCreature(perm.card)) {
      bfCandidates.push(perm);
    } else if (condition === 'attacks' && bfId === context.sourceInstanceId) {
      bfCandidates.push(perm);
    }
  }

  const hasExtraObservers =
    condition === 'dies' && Boolean(context.extraObservers && context.extraObservers.length > 0);

  if (bfCandidates.length > 0 || hasExtraObservers) {
    // Lazily evaluate CR 613 battlefield layers AT MOST ONCE per fireTriggers call,
    // and skip upfront evaluation when no ability-removal source is on the battlefield!
    let cachedLayerMap: Record<string, ComputedCardCharacteristics> | null | undefined;
    const getTriggerLayerMap: LazyLayerMapGetter = () => {
      if (cachedLayerMap === undefined) {
        cachedLayerMap = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
      }
      return cachedLayerMap;
    };
    const abilityRemovalLayerMap =
      bfCandidates.length > 0 && boardMayHaveAbilityRemoval(state) ? getTriggerLayerMap() : null;

    const playerCount = state.players.length;
    for (let offset = 0; offset < playerCount; offset++) {
      const pIdx = (state.activePlayerIndex + offset) % playerCount;
      const player = state.players[pIdx];
      if (!player || player.eliminated) continue;

      const observerEntries: Array<{ perm: CardInstance; tagTarget: CardInstance }> = [];
      const seenIds = new Set<string>();

      for (const perm of bfCandidates) {
        if (perm.controllerId !== player.id) continue;
        if (abilityRemovalLayerMap?.[perm.instanceId]?.abilitiesRemoved) continue;
        seenIds.add(perm.instanceId);
        observerEntries.push({ perm, tagTarget: perm });
      }

      // Simultaneous death snapshot observers (e.g. Wrath of God killing Blood Artist / Morbid Opportunist + 2 Bears)
      if (hasExtraObservers && context.extraObservers) {
        for (const obs of context.extraObservers) {
          if (obs.controllerId !== player.id) continue;
          if (seenIds.has(obs.instanceId)) continue;
          if (obs.instanceId === context.sourceInstanceId) continue; // Self-dies path handles this permanent itself
          const rawPerm = state.cards[obs.instanceId];
          if (!rawPerm || rawPerm.faceDown) continue;
          if (!getCardTriggerEventSet(rawPerm.card).has('dies')) continue;
          seenIds.add(obs.instanceId);
          observerEntries.push({
            perm: {
              ...rawPerm,
              controllerId: obs.controllerId,
              activeFaceIndex: obs.activeFaceIndex ?? rawPerm.activeFaceIndex,
            },
            tagTarget: rawPerm,
          });
        }
      }

      for (const { perm, tagTarget } of observerEntries) {
        const compiled = perm.faceDown ? { tier: 'compiled' as const, effects: [] as CompiledCardEffect[] } : compileCard(perm.card);
        let firedProwess = false;

        for (const eff of compiled.effects) {
          if (eff.timing !== 'triggered') continue;
          if (!effectBelongsToActiveFace(perm, eff, compiled.effects)) continue;
          const listenedEvents = resolveEffectiveTriggerEvents(eff, perm.card, compiled.effects);
          if (!listenedEvents.includes(condition)) continue;

          // CR 113.6m: Graveyard-only self-return triggers (e.g. Nether Traitor, Vanguard of the Restless, Silvan Reveler, Hormagaunt Horde) MUST NOT fire from the battlefield!
          const effDescLow = (eff.description ?? '').toLowerCase();
          if (
            eff.actions.some(
              (a) =>
                a.type === 'scripted_handler' &&
                (a.scriptId.includes('return_self_from_gy:') || a.scriptId.startsWith('return_self_from_gy:'))
            ) ||
            /\breturn\s+(?:this\s+card|it|~)\s+from\s+your\s+graveyard\s+to\s+(?:the\s+battlefield|your\s+hand)\b/.test(effDescLow)
          ) {
            continue;
          }

          // DFC face gating (e.g. Trystan, Eddie Brock // Venom, Sephiroth, Ojer Taq): skip triggers exclusive to the inactive face
          if (!isEffectOnActiveFace(perm.card, perm.activeFaceIndex, eff)) {
            continue;
          }

          // CR 716.2a Class enchantment level gating (e.g. Ranger Class L2 attack trigger, Artist's Talent):
          // NEVER fire a Level 2 or Level 3 triggered ability while the Class is still at a lower level!
          if (perm.card.typeLine.toLowerCase().includes('class')) {
            const curClassLvl = parseInt(getInternalTagValue(perm, 'class_level') ?? '1', 10) || 1;
            let requiredClassLvl = 1;
            const descLvlMatch = (eff.description ?? '').trim().match(/^level\s+(\d+)\s*[—:-]/i);
            if (descLvlMatch) {
              requiredClassLvl = parseInt(descLvlMatch[1], 10) || 1;
            } else if (perm.card.oracleText) {
              const effProbe = (eff.description ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
              const shortProbe = effProbe.length > 36 ? effProbe.slice(0, 36) : effProbe;
              let sectionLvl = 1;
              for (const rawLine of perm.card.oracleText.split(/\r?\n/)) {
                const trimmed = rawLine.trim();
                const lvlHdr = trimmed.match(/^(?:(?:\{[^}]+\})+\s*:\s*)?level\s+(\d+)\b/i);
                if (lvlHdr) {
                  sectionLvl = parseInt(lvlHdr[1], 10) || sectionLvl;
                  continue;
                }
                const normLine = trimmed.toLowerCase().replace(/\s+/g, ' ');
                if (shortProbe.length >= 10 && normLine.includes(shortProbe)) {
                  requiredClassLvl = sectionLvl;
                  break;
                }
              }
            }
            if (curClassLvl < requiredClassLvl) {
              continue;
            }
          }

          // CR 603.4 cast-only / non-cast ETB checks (e.g. The One Ring / Zacama "if you cast it", Preston "if it wasn't cast")
          if (
            condition === 'etb' &&
            (eff.id === 'the_one_ring_etb' || requiresEnteredFromCast(eff.description ?? '', perm.card.name)) &&
            !(context.enteredFromCast || context.wasCast)
          ) {
            continue;
          }
          if (
            condition === 'etb' &&
            requiresEnteredNotCast(eff.description ?? '', perm.card.name) &&
            (context.enteredFromCast || context.wasCast)
          ) {
            continue;
          }

          // CR 603.4 intervening-if checks for Mana Vault draw step & Raid end step
          if (
            condition === 'draw_step' &&
            (eff.id === 'mana_vault_draw_step_dmg' ||
              /\bif\s+(?:mana\s+vault|this\s+artifact)\s+is\s+tapped\b/.test(effDescLow)) &&
            !perm.tapped
          ) {
            continue;
          }
          if (
            condition === 'end_step' &&
            /\braid\b/.test(effDescLow) &&
            /\bif\s+you\s+attacked\s+this\s+turn\b/.test(effDescLow) &&
            !hasPlayerAttackedThisTurn(state, perm.controllerId)
          ) {
            continue;
          }

          if (eff.id.startsWith('ext_trig:')) {
            if (!matchesExtendedTrigger(state, perm, eff, condition, context, getTriggerLayerMap)) continue;
          } else {
            if (!matchesScriptedTrigger(state, perm, eff, condition, context, getTriggerLayerMap)) continue;
          }

          if (/\bprowess\b/i.test(eff.description)) firedProwess = true;
          if (state.stack.length > 40) continue;

          // Aurelia, the Warleader & Scourge of the Throne: "attacks for the first time each turn" — checked at trigger time so Isshin doubles
          // the first combat's trigger into 2 extra combats while blocking re-triggering in Combat 2+!
          if (
            condition === 'attacks' &&
            eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'aurelia_attacks')
          ) {
            if (getInternalTagValue(tagTarget, 'aurelia_triggered_turn') === String(state.turnNumber)) {
              continue;
            }
            setInternalTag(tagTarget, 'aurelia_triggered_turn', String(state.turnNumber));
          }
          if (condition === 'attacks' && eff.id === 't2k_scourge_throne_atk') {
            if (getInternalTagValue(tagTarget, 'scourge_extra_combat_turn') === String(state.turnNumber)) {
              continue;
            }
            setInternalTag(tagTarget, 'scourge_extra_combat_turn', String(state.turnNumber));
          }
          if (condition === 'attacks' && eff.id === 'f2_fomo_delirium') {
            if (getInternalTagValue(tagTarget, 'fomo_triggered_turn') === String(state.turnNumber)) {
              continue;
            }
            setInternalTag(tagTarget, 'fomo_triggered_turn', String(state.turnNumber));
          }

          // Kaalia of the Vast: "Whenever Kaalia of the Vast attacks an opponent" — does not trigger when attacking a Planeswalker
          const isKaaliaAttackTrigger =
            condition === 'attacks' &&
            eff.actions.some(
              (a) =>
                a.type === 'scripted_handler' &&
                (a.scriptId === 'v4:kaalia_cheat_hand' || a.scriptId === 'v4:static:ability:kaalia_cheat_hand')
            );
          if (isKaaliaAttackTrigger && context.attackingPlaneswalker) {
            continue;
          }

          // Batch "Whenever one or more ..." combat triggers per damaged player (or per attack event),
          // and simultaneous graveyard-leave triggers per player (e.g. Endurance -> Insidious Roots / Teval's Judgment)!
          let activeBatchKey: string | undefined;
          if (
            context.batchedTriggerKeys &&
            (condition === 'deals_combat_damage_to_player' ||
              condition === 'attacks' ||
              (condition === 'leaves_battlefield' && context.leftGraveyard))
          ) {
            const descForBatch = `${eff.description || ''} ${perm.card.oracleText || ''}`.toLowerCase();
            if (
              condition === 'deals_combat_damage_to_player' &&
              /\bwhenever\s+(?:one\s+or\s+more\b|modified\s+creatures\b)/.test(descForBatch)
            ) {
              const perStepOnly = /\bto\s+one\s+or\s+more\s+(?:of\s+your\s+)?(?:players|opponents)\b/.test(descForBatch);
              const batchKey = `${perm.instanceId}::${eff.id}::${perStepOnly ? 'any' : (context.targetPlayerId ?? 'any')}`;
              if (context.batchedTriggerKeys.has(batchKey)) {
                // Quartzwood Crasher: sum combat damage from ALL tramplers hitting the same player in this step!
                const isQuartzwoodSum =
                  eff.id === 't2k_quartzwood_crasher_dmg' ||
                  eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:quartzwood_crasher_token');
                if (isQuartzwoodSum && context.damageAmount && context.damageAmount > 0) {
                  const existingItems = context.batchedStackItemByKey?.get(batchKey);
                  if (existingItems) {
                    for (const existingItem of existingItems) {
                      existingItem.xValue = (existingItem.xValue ?? 0) + context.damageAmount;
                    }
                  }
                }
                continue;
              }
              context.batchedTriggerKeys.add(batchKey);
              activeBatchKey = batchKey;
            } else if (condition === 'attacks' && /\bwhenever\s+one\s+or\s+more\b/.test(descForBatch)) {
              const perDefendingPlayer =
                /\battack(?:s|ing)?\s+(?:a\s+player|an\s+opponent|that\s+player|the\s+same\s+player)\b/.test(
                  descForBatch
                );
              const batchKey = `${perm.instanceId}::${eff.id}::${perDefendingPlayer ? (context.targetPlayerId ?? 'any') : 'any'}`;
              if (context.batchedTriggerKeys.has(batchKey)) {
                continue;
              }
              context.batchedTriggerKeys.add(batchKey);
            } else if (
              condition === 'leaves_battlefield' &&
              context.leftGraveyard &&
              /\bwhenever\s+(?:one\s+or\s+more\b|creature\s+cards?\s+leave\b)/.test(descForBatch)
            ) {
              const batchKey = `${perm.instanceId}::${eff.id}::${context.actorPlayerId ?? 'any'}`;
              if (context.batchedTriggerKeys.has(batchKey)) {
                continue;
              }
              context.batchedTriggerKeys.add(batchKey);
            }
          }

          // Check CR 603.2d trigger doublers & Elesh Norn suppression FIRST
          const rawCopies = computeTriggerCopies(state, perm, condition, context, false, getTriggerLayerMap, eff);
          if (rawCopies <= 0) continue;

          // Kira, Great Glass-Spinner: stamp once-per-turn shield ONLY AFTER matching + computeTriggerCopies
          // (keeps predicate 100% side-effect free!)
          if (
            condition === 'becomes_target' &&
            perm.card.name.trim().toLowerCase() === 'kira, great glass-spinner' &&
            context.sourceInstanceId
          ) {
            const kiraTgt = state.cards[context.sourceInstanceId];
            if (kiraTgt) {
              const kiraKey = `kira_shield_used_t${state.turnNumber}`;
              if (getInternalTagValue(kiraTgt, kiraKey) === '1') continue;
              setInternalTag(kiraTgt, kiraKey, '1');
            }
          }

          // Valgavoth / "for the first time during each of their turns" lose_life stamp AFTER computeTriggerCopies
          if (
            condition === 'lose_life' &&
            context.actorPlayerId &&
            /\bfor\s+the\s+first\s+time\s+during\s+each\s+of\s+their\s+turns\b/i.test(eff.description ?? '')
          ) {
            const vKey = `first_lifeloss_${context.actorPlayerId}_t${state.turnNumber}`;
            if (getInternalTagValue(tagTarget, vKey) === '1') continue;
            setInternalTag(tagTarget, vKey, '1');
          }

          // Professor Hojo once-per-turn draw stamp AFTER computeTriggerCopies so direct fireTriggers & ACTIVATE_ABILITY never double-draw!
          if (
            condition === 'becomes_target' &&
            perm.card.name.trim().toLowerCase() === 'professor hojo'
          ) {
            if (getInternalTagValue(tagTarget, 'hojo_draw_used_turn') === String(state.turnNumber)) {
              continue;
            }
            setInternalTag(tagTarget, 'hojo_draw_used_turn', String(state.turnNumber));
          }

          // Enforce once-per-turn triggers AFTER computeTriggerCopies on the live `tagTarget`
          // so Elesh Norn / Hushbringer suppression (`rawCopies <= 0`) NEVER burns the once-per-turn slot!
          let triggerCopies = rawCopies;
          const isStrictOncePerTurn =
            /\b(?:triggers?\s+only\s+once\s+each\s+turn|only\s+once\s+each\s+turn|once\s+each\s+turn|once\s+per\s+turn)\b/i.test(
              eff.description
            );
          const isFirstTimeEachTurn =
            !isStrictOncePerTurn &&
            !/\bfirst\s+or\s+second\b/i.test(eff.description) &&
            /\byour\s+first\s+[^.,]*\beach\s+turn\b/i.test(eff.description);
          if (isStrictOncePerTurn || isFirstTimeEachTurn) {
            const onceKey = `trig_once_${eff.id.replace(/[^a-z0-9_]/gi, '')}`;
            if (getInternalTagValue(tagTarget, onceKey) === String(state.turnNumber)) {
              continue;
            }
            setInternalTag(tagTarget, onceKey, String(state.turnNumber));
            // CR 603.2i vs CR 603.2d: "triggers only once each turn" caps total copies at 1,
            // whereas "attacks for the first time each turn" (Aurelia / Godo) still gets doubled by Isshin!
            if (isStrictOncePerTurn) {
              triggerCopies = Math.min(1, rawCopies);
            }
          }

          // CR 605.4a: Triggered mana abilities (e.g. Mirari's Wake / Vorinclex / Zendikar Resurgent / Vernal Bloom / Wild Growth) resolve immediately!
          if (condition === 'tap_for_mana' && isTriggeredManaAbility(eff)) {
            const manaRecipientId =
              /\b(?:its\s+controller|that\s+player)\b/i.test(eff.description ?? '') && context.actorPlayerId
                ? context.actorPlayerId
                : perm.controllerId;
            const colorTag = context.producedColor ? ` [produced:${context.producedColor}]` : '';
            const manaTargets: TargetRef[] =
              context.sourceInstanceId && state.cards[context.sourceInstanceId]
                ? [{ type: 'card', instanceId: context.sourceInstanceId }]
                : [];
            for (let tc = 0; tc < triggerCopies; tc++) {
              const tempItem: StackItem = {
                id: `stk_mana_${state.actionSequence}_${perm.instanceId}_${tc}`,
                kind: 'triggered_ability',
                sourceInstanceId: perm.instanceId,
                controllerId: manaRecipientId,
                cardName: perm.card.name,
                card: perm.card,
                abilityText: `${eff.description}${colorTag}`,
                targets: manaTargets,
                automationTier: eff.tier,
                compiledEffects: [eff],
                createdAtTurn: state.turnNumber,
              };
              for (const act of eff.actions) {
                executeAction(state, act, tempItem, events);
              }
            }
            continue;
          }

          const isEdricLegacyDraw =
            condition === 'deals_combat_damage_to_player' &&
            perm.card.name.toLowerCase() === 'edric, spymaster of trest' &&
            eff.actions.some((a) => a.type === 'draw' && a.target === 'self');
          const edricDrawerId = isEdricLegacyDraw
            ? state.cards[context.sourceInstanceId ?? '']?.controllerId ?? perm.controllerId
            : null;

          for (let tc = 0; tc < triggerCopies; tc++) {
            if (state.stack.length > 40) break;

            // Deterministic loop safety cap for mutual `counters_put` ping-pong (e.g. dual Enduring Scalelords via Clone/Sakashima/Helm)
            if (condition === 'counters_put') {
              const tStats = ensureTurnStats(state) as ReturnType<typeof ensureTurnStats> & {
                countersPutTriggersByPerm?: Record<string, number>;
              };
              if (!tStats.countersPutTriggersByPerm) {
                tStats.countersPutTriggersByPerm = {};
              }
              const prevCount = tStats.countersPutTriggersByPerm[perm.instanceId] ?? 0;
              if (prevCount >= 10) break;
              tStats.countersPutTriggersByPerm[perm.instanceId] = prevCount + 1;
            }

            const inheritedTargets = buildTriggeredTargets(state, perm, eff, condition, context);
            if (isKaaliaAttackTrigger && context.targetPlayerId && inheritedTargets.length === 0) {
              inheritedTargets.push({ type: 'player', playerId: context.targetPlayerId });
            } else if (isEdricLegacyDraw && edricDrawerId && inheritedTargets.length === 0) {
              inheritedTargets.push({ type: 'player', playerId: edricDrawerId });
            }

            // Capture CR 608.2h LKI values (combat damage, life gained, counter count, entering/dying P/T/MV, cast spell MV/colors)
            const effDescLow = (eff.description ?? '').toLowerCase();
            const effScriptsLow = eff.actions
              .filter((a): a is Extract<CompiledEffectAction, { type: 'scripted_handler' }> => a.type === 'scripted_handler')
              .map((a) => a.scriptId.toLowerCase())
              .join(' ');
            if (
              condition === 'deals_combat_damage_to_player' &&
              context.targetPlayerId &&
              !inheritedTargets.some((t) => t.type === 'player') &&
              (effScriptsLow.includes('tokens_opp') || /that\s+player\s+creates/.test(effDescLow))
            ) {
              inheritedTargets.push({ type: 'player', playerId: context.targetPlayerId });
            } else if (
              condition === 'etb' &&
              context.sourceInstanceId &&
              context.sourceInstanceId !== perm.instanceId &&
              effScriptsLow.includes('v4:fight:entering') &&
              !inheritedTargets.some((t) => t.type === 'card' && t.instanceId === context.sourceInstanceId)
            ) {
              inheritedTargets.unshift({ type: 'card', instanceId: context.sourceInstanceId });
            } else if (
              (effScriptsLow.includes('f1_curse_pierced_heart') ||
                effScriptsLow.includes('f1_trespassers_curse') ||
                effScriptsLow.includes('f1_paradox_haze') ||
                effScriptsLow.includes('f1_curse_verbosity')) &&
              !inheritedTargets.some((t) => t.type === 'player')
            ) {
              // CR 608.2h LKI snapshot: record enchanted player onto Curse trigger stackItem so destroying the Curse
              // in response still resolves against the player it was enchanting!
              const curseEnchPid =
                getInternalTagValue(perm, 'enchanted_player') ??
                (perm.attachedTo && state.players.some((p) => p.id === perm.attachedTo) ? perm.attachedTo : null);
              if (curseEnchPid) {
                inheritedTargets.push({ type: 'player', playerId: curseEnchPid });
              }
            } else if (
              (effScriptsLow.includes('f3_ruthless_winnower') || effScriptsLow.includes('f3_topplegeist_delirium')) &&
              context.actorPlayerId &&
              !inheritedTargets.some((t) => t.type === 'player')
            ) {
              inheritedTargets.push({ type: 'player', playerId: context.actorPlayerId });
            } else if (
              (effScriptsLow.includes('f3_selfless_samurai_lifelink') || effScriptsLow.includes('f3_shadow_puppeteers_dragon')) &&
              context.sourceInstanceId &&
              !inheritedTargets.some((t) => t.type === 'card')
            ) {
              inheritedTargets.push({ type: 'card', instanceId: context.sourceInstanceId });
            } else if (
              condition === 'deals_combat_damage_to_player' &&
              context.targetPlayerId &&
              (effScriptsLow.includes('f3_thief_of_sanity') || effScriptsLow.includes('f3_nashi_exile')) &&
              !inheritedTargets.some((t) => t.type === 'player')
            ) {
              inheritedTargets.push({ type: 'player', playerId: context.targetPlayerId });
            }
            let triggerXValue =
              condition === 'counters_put'
                ? (context.counterAmount ?? context.xValue ?? 1)
                : (context.xValue ??
                  (condition === 'deals_combat_damage_to_player' && context.damageAmount !== undefined
                    ? context.damageAmount
                    : undefined));
            if (condition === 'dies' && effScriptsLow.includes('f3_nested_shambler') && context.sourceInstanceId) {
              const deadInst = state.cards[context.sourceInstanceId];
              const lkiPow = deadInst?.lastKnownInfo?.power ?? (parseInt(deadInst?.card.power ?? '1', 10) || 1);
              triggerXValue = Math.max(0, lkiPow);
            }
            if (
              condition === 'gain_life' &&
              triggerXValue === undefined &&
              eff.actions.some(
                (a) => a.type === 'scripted_handler' && a.scriptId.startsWith('optional_do:pay_x')
              )
            ) {
              triggerXValue = getLastLifeGained(state, perm.controllerId);
            }
            let trackEnteringCreatureId: string | undefined;
            const isTysTrigger =
              condition === 'cast_spell' &&
              eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:thousand_year_storm');

            if (condition === 'etb' && context.sourceInstanceId) {
              const entInst = state.cards[context.sourceInstanceId];
              if (entInst) {
                const isEvolveOrConq =
                  eff.actions.some(
                    (a) =>
                      a.type === 'scripted_handler' &&
                      (a.scriptId.startsWith('v4:evolve_resolve') ||
                        a.scriptId === 'charismatic_conqueror_etb' ||
                        a.scriptId === 'v4:geralf_zombie_counters' ||
                        a.scriptId === 'geralf_zombie_counters')
                  );
                if (isEvolveOrConq) {
                  trackEnteringCreatureId = entInst.instanceId;
                  if (!inheritedTargets.some((t) => t.type === 'card')) {
                    inheritedTargets.push({ type: 'card', instanceId: entInst.instanceId });
                  }
                  if (
                    eff.actions.some(
                      (a) =>
                        a.type === 'scripted_handler' &&
                        (a.scriptId === 'v4:geralf_zombie_counters' || a.scriptId === 'geralf_zombie_counters')
                    )
                  ) {
                    const gAnchor = getStablePlayerTagAnchor(state, perm.controllerId) ?? perm;
                    if (gAnchor) {
                      const idsKey = `geralf_zombie_ids_t${state.turnNumber}`;
                      const curIds = new Set((getInternalTagValue(gAnchor, idsKey) ?? '').split(',').filter(Boolean));
                      curIds.add(entInst.instanceId);
                      setInternalTag(gAnchor, idsKey, Array.from(curIds).join(','));
                    }
                  }
                }
                if (
                  eff.id === 't5_terror_of_the_peaks' ||
                  /\b(?:its|that\s+creature's)\s+power\b|target_power|eq_its_power/.test(`${effDescLow} ${effScriptsLow}`)
                ) {
                  triggerXValue = Math.max(
                    0,
                    getEffectivePowerToughness(state, entInst.instanceId, getTriggerLayerMap())?.power ?? 0
                  );
                  trackEnteringCreatureId = entInst.instanceId;
                } else if (/\b(?:its|that\s+creature's)\s+toughness\b/.test(`${effDescLow} ${effScriptsLow}`)) {
                  triggerXValue = Math.max(
                    0,
                    getEffectivePowerToughness(state, entInst.instanceId, getTriggerLayerMap())?.toughness ?? 0
                  );
                } else if (/\bmana\s+value\b/.test(effDescLow) && triggerXValue === undefined) {
                  triggerXValue = entInst.card.cmc ?? 0;
                } else if (triggerXValue === undefined) {
                  const tribeCountMatch = effDescLow.match(
                    /\bwhere\s+x\s+is\s+the\s+number\s+of\s+([a-z]+)\s+you\s+control\b/
                  );
                  if (tribeCountMatch) {
                    const rawWord = tribeCountMatch[1].toLowerCase();
                    const irregularPlurals: Record<string, string> = {
                      elves: 'elf',
                      wolves: 'wolf',
                      allies: 'ally',
                      dwarves: 'dwarf',
                      faeries: 'faerie',
                      zombies: 'zombie',
                      merfolk: 'merfolk',
                      fungi: 'fungus',
                      octopuses: 'octopus',
                      sphinxes: 'sphinx',
                      foxes: 'fox',
                      mice: 'mouse',
                    };
                    const unit =
                      irregularPlurals[rawWord] ??
                      (rawWord.endsWith('ies') && rawWord.length > 4
                        ? `${rawWord.slice(0, -3)}y`
                        : rawWord.endsWith('s') && rawWord.length > 3
                          ? rawWord.slice(0, -1)
                          : rawWord);
                    let cnt = 0;
                    for (const bid of state.zones.battlefield) {
                      const bInst = state.cards[bid];
                      if (!bInst || isPhasedOut(bInst) || bInst.controllerId !== perm.controllerId) continue;
                      if (unit === 'land') {
                        if (isLand(bInst.card)) cnt++;
                      } else if (unit === 'artifact') {
                        if (isArtifact(bInst.card)) cnt++;
                      } else if (unit === 'enchantment') {
                        if (isEnchantment(bInst.card)) cnt++;
                      } else if (unit === 'creature') {
                        if (isActiveCreature(bInst, state.turnNumber)) cnt++;
                      } else if (unit === 'planeswalker') {
                        if (isPlaneswalker(bInst.card)) cnt++;
                      } else if (unit === 'permanent') {
                        cnt++;
                      } else if (unit === 'token') {
                        if (bInst.isToken) cnt++;
                      } else if (cardHasSubtypeOrChangeling(state, bInst, unit, getTriggerLayerMap)) {
                        cnt++;
                      }
                    }
                    triggerXValue = cnt;
                  }
                }
              }
            } else if (condition === 'leaves_battlefield' && context.sourceInstanceId) {
              const leftInst = state.cards[context.sourceInstanceId];
              if (
                leftInst &&
                eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:zurgo_stormrender_ltb')
              ) {
                triggerXValue =
                  getInternalTagValue(leftInst, 'left_bf_was_attacking') === String(state.turnNumber) ? 1 : 0;
              }
            } else if (condition === 'sacrifice' && context.sourceInstanceId) {
              if (
                eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:it_that_betrays_steal') &&
                !inheritedTargets.some((t) => t.type === 'card')
              ) {
                inheritedTargets.push({ type: 'card', instanceId: context.sourceInstanceId });
              }
            } else if (condition === 'dies' && context.sourceInstanceId) {
              const deadInst = state.cards[context.sourceInstanceId];
              if (deadInst) {
                if (/\b(?:lesser\s+)?mana\s+value\b|lesser_mana_value/.test(`${effDescLow} ${effScriptsLow}`)) {
                  triggerXValue = deadInst.lastKnownInfo ? deadInst.lastKnownInfo.manaValue : (deadInst.card.cmc ?? 0);
                } else if (
                  /\bpower\b|self_power|its_power|target_power|\bwhere\s+x\b/.test(`${effDescLow} ${effScriptsLow}`) &&
                  triggerXValue === undefined
                ) {
                  triggerXValue = Math.max(
                    0,
                    deadInst.lastKnownInfo ? deadInst.lastKnownInfo.power : parseStatNumber(deadInst.card.power)
                  );
                }
              }
            } else if (isTysTrigger) {
              // Thousand-Year Storm: capture prior instant/sorcery count at TRIGGER time + LKI snapshot for CR 707.10b!
              triggerXValue = Math.max(0, getInstantSorceriesCastThisTurn(state, perm.controllerId) - 1);
            } else if (condition === 'cast_spell' && context.spellCard) {
              if (/\bthat\s+spell's\s+colors\b|of_that_spells_colors|that_spells_colors/.test(`${effDescLow} ${effScriptsLow}`)) {
                triggerXValue = context.spellCard.card.colors.filter((c) => c !== 'C').length;
              } else if (
                triggerXValue === undefined &&
                (/\bmana\s+value\b|\bamass\b|\bcascade\b|\bwhere\s+x\s+is\b|:x\b/.test(`${effDescLow} ${effScriptsLow}`))
              ) {
                triggerXValue = context.spellCard.card.cmc ?? 0;
              }
            }
            if (
              condition === 'cast_spell' &&
              perm.card.name.trim().toLowerCase() === 'dancing from dark to dawn' &&
              context.spellCard
            ) {
              const parsedSpellCost = parseManaCost(context.spellCard.card.manaCost);
              triggerXValue = Math.max(
                0,
                (context.spellCard.card.cmc ?? 0) + parsedSpellCost.xCount * Math.max(0, context.xValue ?? 0)
              );
            }

            const effectiveCompiled = isEdricLegacyDraw
              ? [{ ...eff, actions: [{ type: 'draw' as const, amount: 1, target: 'target_player' as const }] }]
              : [eff];

            const stackItem: StackItem = {
              id: `stk_${state.actionSequence}_${state.stack.length + 1}_${perm.instanceId}${tc > 0 ? `_d${tc}` : ''}`,
              kind: 'triggered_ability',
              sourceInstanceId: perm.instanceId,
              controllerId: perm.controllerId,
              cardName: perm.card.name,
              card: perm.card,
              abilityText: eff.description,
              targets: inheritedTargets,
              xValue: triggerXValue,
              automationTier: eff.tier,
              compiledEffects: effectiveCompiled,
              createdAtTurn: state.turnNumber,
            };
            if (trackEnteringCreatureId) {
              const anchor = getPlayerAnchorCard(state, perm.controllerId) ?? tagTarget;
              if (anchor) {
                setInternalTag(anchor, `etb_enter_${stackItem.id}`, trackEnteringCreatureId);
              }
            }
            if (
              condition === 'etb' &&
              (eff.id === 'f2_angel_of_serenity_etb' || eff.id === 'f2_deputy_of_detention_etb')
            ) {
              const anchor = getPlayerAnchorCard(state, perm.controllerId) ?? tagTarget;
              const etbSeqNow = getInternalTagValue(perm, 'etb_seq') ?? String(state.actionSequence);
              if (anchor) {
                setInternalTag(anchor, `f2_etb_seq_${stackItem.id}`, etbSeqNow);
              }
            }
            if (eff.id === 'f2_archmage_of_echoes_cast' && context.spellStackItemId) {
              const liveSpell = state.stack.find((s) => s.id === context.spellStackItemId);
              const anchor = getPlayerAnchorCard(state, perm.controllerId) ?? tagTarget;
              if (liveSpell && anchor) {
                const lkiPayload = encodeURIComponent(
                  JSON.stringify({
                    cardId: liveSpell.sourceInstanceId,
                    cardName: liveSpell.cardName,
                    targets: liveSpell.targets,
                    chosenModes: liveSpell.chosenModes,
                    xValue: liveSpell.xValue,
                  })
                );
                setInternalTag(anchor, `archmage_lki_${stackItem.id}`, lkiPayload);
              }
            }
            if (isTysTrigger && context.spellStackItemId) {
              const liveSpell = state.stack.find((s) => s.id === context.spellStackItemId);
              const anchor = getPlayerAnchorCard(state, perm.controllerId) ?? tagTarget;
              if (liveSpell && anchor) {
                const lkiPayload = encodeURIComponent(
                  JSON.stringify({
                    cardId: liveSpell.sourceInstanceId,
                    cardName: liveSpell.cardName,
                    targets: liveSpell.targets,
                    chosenModes: liveSpell.chosenModes,
                    xValue: liveSpell.xValue,
                  })
                );
                setInternalTag(anchor, `tys_lki_${stackItem.id}`, lkiPayload);
              }
            }
            state.stack.push(stackItem);
            if (activeBatchKey && context.batchedStackItemByKey) {
              const batchedList = context.batchedStackItemByKey.get(activeBatchKey) ?? [];
              batchedList.push(stackItem);
              context.batchedStackItemByKey.set(activeBatchKey, batchedList);
            }
            const msg = `${perm.card.name}'s triggered ability goes on the stack.`;
            events.push(msg);
            appendLog(state, 'ability', msg, {
              actorPlayerId: perm.controllerId,
              cardName: perm.card.name,
              instanceId: perm.instanceId,
            });

            // CR 702.21a Ward enforcement when a triggered ability directly targets an opponent's Ward permanent
            if (
              wardEnforcementHook &&
              condition !== 'becomes_target' &&
              /\btarget\b/i.test(eff.description ?? '') &&
              inheritedTargets.some((t) => t.type === 'card')
            ) {
              wardEnforcementHook(state, perm.controllerId, inheritedTargets, stackItem, events, getTriggerLayerMap());
            }

            // CR 603.2 / Kira, Great Glass-Spinner / Horobi / Phantasmal Image: fire `becomes_target` when a
            // triggered ability targets a battlefield permanent (skip when already inside `becomes_target` to avoid loops!)
            if (
              condition !== 'becomes_target' &&
              /\btarget\b/i.test(eff.description ?? '') &&
              inheritedTargets.some((t) => t.type === 'card' || t.type === 'player')
            ) {
              for (const tRef of inheritedTargets) {
                if (tRef.type === 'card' && state.cards[tRef.instanceId]?.zone === 'battlefield') {
                  fireTriggers(
                    state,
                    'becomes_target',
                    {
                      sourceInstanceId: tRef.instanceId,
                      actorPlayerId: perm.controllerId,
                      targetingStackItemId: stackItem.id,
                    },
                    events
                  );
                } else if (tRef.type === 'player') {
                  fireTriggers(
                    state,
                    'becomes_target',
                    {
                      targetPlayerId: tRef.playerId,
                      actorPlayerId: perm.controllerId,
                      targetingStackItemId: stackItem.id,
                    },
                    events
                  );
                }
              }
            }

            // If an ETB steal trigger (e.g. Agent of Treachery) was cast without explicit targets,
            // open a targeting PendingChoice so the player selects which permanent to steal.
            if (
              tc === 0 &&
              condition === 'etb' &&
              inheritedTargets.length === 0 &&
              !state.pendingChoice &&
              eff.actions.some(
                (a) =>
                  a.type === 'scripted_handler' &&
                  (a.scriptId === 'agent_of_treachery' ||
                    a.scriptId === 'gain_control_permanent' ||
                    a.scriptId === 'gain_control_creature' ||
                    a.scriptId === 'gain_control_nonland_permanent')
              )
            ) {
              const isCreatureOnly = eff.actions.some(
                (a) => a.type === 'scripted_handler' && a.scriptId === 'gain_control_creature'
              );
              const isNonland = eff.actions.some(
                (a) => a.type === 'scripted_handler' && a.scriptId === 'gain_control_nonland_permanent'
              );
              const stealLayerMap = getTriggerLayerMap();
              const legalIds = state.zones.battlefield.filter((id) => {
                const c = state.cards[id];
                if (!c || id === perm.instanceId) return false;
                if (isCreatureOnly && !isCreature(c.card)) return false;
                if (isNonland && isLand(c.card)) return false;
                return canTargetPermanent(state, id, perm.controllerId, stealLayerMap);
              });
              if (legalIds.length > 0) {
                state.pendingChoice = {
                  id: `choice_target_${state.actionSequence}_${state.stack.length}`,
                  kind: 'targeting',
                  playerId: perm.controllerId,
                  prompt: `Choose target ${isCreatureOnly ? 'creature' : 'permanent'} to gain control of (${perm.card.name})`,
                  sourceInstanceId: perm.instanceId,
                  stackItemId: stackItem.id,
                  cardName: perm.card.name,
                  minSelections: 1,
                  maxSelections: 1,
                  options: legalIds.map((id, idx) => ({
                    id: `tgt_${idx}`,
                    label: state.cards[id]?.card.name ?? id,
                    description: state.cards[id]?.card.typeLine,
                    target: { type: 'card', instanceId: id },
                    instanceId: id,
                  })),
                };
              }
            }
          }
        }

        // Static-granted Melee (CR 702.121b — e.g. Skyhunter Strike Force Lieutenant granting Melee to other creatures you control,
        // including a second Skyhunter Strike Force since multiple instances of Melee trigger separately!)
        if (condition === 'attacks' && context.sourceInstanceId === perm.instanceId && state.stack.length <= 40) {
          const lmMelee = getTriggerLayerMap();
          const hasNativeMeleeTrig = compiled.effects.some(
            (e) =>
              e.timing === 'triggered' &&
              e.trigger === 'attacks' &&
              /\bmelee\b/i.test(e.description ?? '')
          );
          const ownCommanderOnBf = state.zones.battlefield.some((cid) => {
            const cm = state.cards[cid];
            return Boolean(cm && !isPhasedOut(cm) && cm.isCommander && cm.controllerId === perm.controllerId);
          });
          const otherSkyhunterCount = ownCommanderOnBf
            ? state.zones.battlefield.filter((sid) => {
                if (sid === perm.instanceId) return false;
                const sp = state.cards[sid];
                if (!sp || isPhasedOut(sp) || sp.faceDown || sp.controllerId !== perm.controllerId) return false;
                if (lmMelee?.[sid]?.abilitiesRemoved) return false;
                return (lmMelee?.[sid]?.activeName ?? sp.card.name).trim().toLowerCase() === 'skyhunter strike force';
              }).length
            : 0;
          const grantedMeleeInstances =
            otherSkyhunterCount > 0
              ? otherSkyhunterCount
              : !hasNativeMeleeTrig && hasKeyword(getEffectiveKeywords(state, perm.instanceId, lmMelee), 'melee')
                ? 1
                : 0;
          if (grantedMeleeInstances > 0) {
            const meleeEff: CompiledCardEffect = {
              id: `granted_melee_${perm.instanceId}`,
              timing: 'triggered',
              trigger: 'attacks',
              actions: [{ type: 'scripted_handler', scriptId: 'v4:f3_melee_trigger' }],
              description: 'Melee (Whenever this creature attacks, it gets +1/+1 until end of turn for each opponent you attacked this combat.)',
              tier: 'scripted',
            };
            const copiesPerInstance = computeTriggerCopies(state, perm, 'attacks', context, false, getTriggerLayerMap, meleeEff);
            const totalMeleeCopies = grantedMeleeInstances * copiesPerInstance;
            for (let mc = 0; mc < totalMeleeCopies; mc++) {
              if (state.stack.length > 40) break;
              state.stack.push({
                id: `stk_${state.actionSequence}_${state.stack.length + 1}_${perm.instanceId}_melee${mc > 0 ? `_d${mc}` : ''}`,
                kind: 'triggered_ability',
                sourceInstanceId: perm.instanceId,
                controllerId: perm.controllerId,
                cardName: perm.card.name,
                card: perm.card,
                abilityText: meleeEff.description,
                targets: [],
                automationTier: 'scripted',
                compiledEffects: [meleeEff],
                createdAtTurn: state.turnNumber,
              });
            }
          }
        }

        // Static-granted Prowess (e.g. Sokka granting Prowess to Allies)
        if (
          isNonCreatureCast &&
          !firedProwess &&
          context.actorPlayerId === perm.controllerId &&
          isCreature(perm.card) &&
          hasKeyword(getEffectiveKeywords(state, perm.instanceId, getTriggerLayerMap()), 'prowess') &&
          state.stack.length <= 40
        ) {
          const prowessEff: CompiledCardEffect = {
            id: `granted_prowess_${perm.instanceId}`,
            timing: 'triggered',
            trigger: 'cast_spell',
            actions: [{ type: 'pump_until_eot', power: 1, toughness: 1, target: 'self' }],
            description: 'Prowess (Whenever you cast a noncreature spell, this creature gets +1/+1 until end of turn.)',
            tier: 'compiled',
          };
          const copies = computeTriggerCopies(state, perm, 'cast_spell', context, false, getTriggerLayerMap);
          for (let pc = 0; pc < copies; pc++) {
            if (state.stack.length > 40) break;
            state.stack.push({
              id: `stk_${state.actionSequence}_${state.stack.length + 1}_${perm.instanceId}_prowess${pc > 0 ? `_d${pc}` : ''}`,
              kind: 'triggered_ability',
              sourceInstanceId: perm.instanceId,
              controllerId: perm.controllerId,
              cardName: perm.card.name,
              card: perm.card,
              abilityText: prowessEff.description,
              targets: [],
              automationTier: 'compiled',
              compiledEffects: [prowessEff],
              createdAtTurn: state.turnNumber,
            });
          }
        }
      }
    }
  }

  // Delayed turn-scoped ETB triggers (Thunder of Unity Chapters II/III: whenever a creature you control enters this turn, drain 1)
  if (condition === 'etb' && context.sourceInstanceId) {
    const entCard = state.cards[context.sourceInstanceId];
    if (entCard && entCard.zone === 'battlefield' && isActiveCreature(entCard, state.turnNumber)) {
      const anchor = getStablePlayerTagAnchor(state, entCard.controllerId);
      const tuCount = anchor
        ? parseInt(getInternalTagValue(anchor, `thunder_unity_t${state.turnNumber}`) ?? '0', 10) || 0
        : 0;
      for (let tui = 0; tui < tuCount; tui++) {
        if (state.stack.length > 40) break;
        state.stack.push({
          id: `stk_${state.actionSequence}_${state.stack.length + 1}_thunder_unity_${tui}`,
          kind: 'triggered_ability',
          sourceInstanceId: anchor?.instanceId ?? entCard.instanceId,
          controllerId: entCard.controllerId,
          cardName: 'Thunder of Unity',
          abilityText: 'Each opponent loses 1 life and you gain 1 life.',
          targets: [],
          automationTier: 'compiled',
          compiledEffects: [
            {
              id: 'thunder_unity_delayed_drain',
              timing: 'triggered',
              actions: [{ type: 'scripted_handler', scriptId: 'v4:life:ping_drain_each_opp:1' }],
              description: 'Each opponent loses 1 life and you gain 1 life.',
              tier: 'compiled',
            },
          ],
          createdAtTurn: state.turnNumber,
        });
      }
    }
  }

  // Self-dies trigger for the permanent (including tokens!) that just died — strictly exclude non-self, faceDown, and Layer 6 abilitiesRemoved!
  if (condition === 'dies' && context.sourceInstanceId && !context.selfAbilitiesRemoved) {
    const deadCard = state.cards[context.sourceInstanceId];
    if (
      deadCard &&
      deadCard.zone !== 'battlefield' &&
      !deadCard.faceDown &&
      !hadLkiAbilitiesRemoved(deadCard) &&
      getCardTriggerEventSet(deadCard.card).has('dies')
    ) {
      const compiled = compileCard(deadCard.card);
      const controllerId = context.actorPlayerId ?? deadCard.ownerId;
      const lkiFace =
        context.previousActiveFaceIndex ?? deadCard.lastKnownInfo?.activeFaceIndex ?? deadCard.activeFaceIndex ?? 0;
      const deadProbe: CardInstance = { ...deadCard, activeFaceIndex: lkiFace };
      const deadIsCreature =
        deadCard.lastKnownInfo !== undefined ? deadCard.lastKnownInfo.isCreature : isCreature(deadCard.card);
      for (const eff of compiled.effects) {
        if (eff.timing !== 'triggered') continue;
        if (!effectBelongsToActiveFace(deadProbe, eff, compiled.effects)) continue;
        const listened = resolveEffectiveTriggerEvents(eff, deadCard.card, compiled.effects);
        if (!listened.includes('dies')) continue;
        if (!isEffectOnActiveFace(deadCard.card, lkiFace, eff)) {
          continue;
        }

        const deadNameLower = deadCard.card.name.toLowerCase();
        const dLow = (eff.description ?? '').toLowerCase();
        const dHdr = extractTriggerHeaderPart(eff.description, deadCard.card.name).toLowerCase() || dLow;

        // Enduring Glimmers / "if it was a creature" intervening-if check (CR 603.4)
        if (
          !deadIsCreature &&
          (/if\s+it\s+was\s+a\s+creature/.test(dLow) ||
            eff.actions.some(
              (a) => a.type === 'scripted_handler' && a.scriptId === 'enduring_return_enchantment'
            ))
        ) {
          continue;
        }

        // Equipment/Aura "equipped/enchanted creature dies" MUST NEVER fire when the Equipment/Aura itself dies!
        if (
          deadNameLower === 'skullclamp' ||
          /\bequipped\s+creature\b|\benchanted\s+creature\b/.test(dLow)
        ) {
          continue;
        }
        // "Whenever a creature dies" on a non-creature (e.g. Bastion of Remembrance, Meathook Massacre) MUST NOT fire when the enchantment itself is destroyed!
        if (
          !deadIsCreature &&
          (/\bwhenever\s+(?:a|another|one\s+or\s+more)\s+(?:nontoken\s+)?creatures?\b/.test(dLow) ||
            deadNameLower === 'bastion of remembrance' ||
            deadNameLower === 'the meathook massacre')
        ) {
          continue;
        }
        if (
          deadNameLower === 'meren of clan nel toth' ||
          deadNameLower === 'syr konrad, the grim' ||
          deadNameLower === 'wilhelt, the rotcleaver' ||
          deadNameLower === 'morbid opportunist' ||
          deadNameLower === 'falkenrath noble' ||
          deadNameLower === 'midnight reaper' ||
          deadNameLower === 'grim haruspex' ||
          deadNameLower === 'massacre wurm' ||
          deadNameLower === 'zurgo helmsmasher'
        ) {
          continue;
        }
        if (/\bdealt\s+damage\s+by\s+(?:~|this\s+creature|it)\s+this\s+turn\b/.test(dHdr)) {
          continue;
        }
        const allowsSelfViaOrAnother = /\bor\s+another\b/.test(dHdr);
        if (/\bnontoken\b/.test(dLow) && deadCard.isToken && !allowsSelfViaOrAnother) continue;
        if (
          /\b(?:an\s+opponent\s+controls|opponent's)\b/.test(dHdr) ||
          (!allowsSelfViaOrAnother && /\b(?:another|other)\b/.test(dHdr))
        ) {
          continue;
        }

        // Enforce parsed header `excludeSelf` / `opponent` across ALL effects (scripted, compiled, AND ext_trig!)
        const parsedSelfHdr = getParsedTriggerHeader(deadCard.card, eff.description);
        if (parsedSelfHdr && !allowsSelfViaOrAnother && (parsedSelfHdr.excludeSelf || parsedSelfHdr.actorScope === 'opponent')) {
          continue;
        }

        if (eff.id.startsWith('ext_trig:')) {
          const kind = eff.id.split(':')[1] ?? '';
          if (
            kind === 'opponent_creature_dies' ||
            kind === 'other_own_creature_dies' ||
            kind === 'equipped_creature_dies' ||
            kind === 'enchanted_creature_dies'
          ) {
            continue;
          }
          if (
            !deadIsCreature &&
            (kind === 'own_creature_dies' || kind === 'any_creature_dies' || kind.startsWith('v4_tribe_dies_'))
          ) {
            continue;
          }
        }

        const rawSelfDiesCopies = computeTriggerCopies(
          state,
          { ...deadCard, controllerId },
          'dies',
          context,
          true
        );
        if (rawSelfDiesCopies <= 0) continue;

        let selfDiesCopies = rawSelfDiesCopies;
        if (/triggers?\s+only\s+once\s+each\s+turn/i.test(eff.description)) {
          const onceKey = `trig_once_${eff.id.replace(/[^a-z0-9_]/gi, '')}`;
          if (getInternalTagValue(deadCard, onceKey) === String(state.turnNumber)) continue;
          setInternalTag(deadCard, onceKey, String(state.turnNumber));
          selfDiesCopies = Math.min(1, rawSelfDiesCopies);
        }

        // Snapshot pre-death LKI power / mana value for self-dies triggers (Elenda, Juri, Kokusho, Moorland Rescuer, Sandbender Scavengers, etc.)
        const refsSelfPower =
          /(?:equal\s+to|where\s+x\s+is)\s+(?:its|this\s+creature's|[^.,]*'s)\s+power\b/i.test(dLow);
        const selfDiesXValue =
          !refsSelfPower && /\bmana\s+value\b/.test(dLow)
            ? (deadCard.lastKnownInfo ? deadCard.lastKnownInfo.manaValue : (deadCard.card.cmc ?? 0))
            : Math.max(
                0,
                deadCard.lastKnownInfo ? deadCard.lastKnownInfo.power : parseStatNumber(deadCard.card.power)
              );

        const selfDiesTargets: TargetRef[] = [];
        if (eff.id === 'f2_jackdaw_savior_dies') {
          const gy = state.zones.graveyards[controllerId] ?? [];
          const cand = gy
            .filter((id) => id !== deadCard.instanceId)
            .map((id) => state.cards[id])
            .filter((c): c is CardInstance => Boolean(c && isCreature(c.card) && (c.card.cmc ?? 0) < selfDiesXValue))
            .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0))[0];
          if (cand) selfDiesTargets.push({ type: 'card', instanceId: cand.instanceId });
        }
        for (let sdc = 0; sdc < selfDiesCopies; sdc++) {
          if (state.stack.length > 40) break;
          const stackItem: StackItem = {
            id: `stk_${state.actionSequence}_${state.stack.length + 1}_${deadCard.instanceId}${sdc > 0 ? `_d${sdc}` : ''}`,
            kind: 'triggered_ability',
            sourceInstanceId: deadCard.instanceId,
            controllerId,
            cardName: deadCard.card.name,
            card: deadCard.card,
            abilityText: eff.description,
            targets: selfDiesTargets.map((t) => ({ ...t })),
            xValue: selfDiesXValue,
            automationTier: eff.tier,
            compiledEffects: [eff],
            createdAtTurn: state.turnNumber,
          };
          state.stack.push(stackItem);
          const msg = `${deadCard.card.name}'s dies trigger goes on the stack.`;
          events.push(msg);
          appendLog(state, 'ability', msg, {
            actorPlayerId: controllerId,
            cardName: deadCard.card.name,
            instanceId: deadCard.instanceId,
          });
        }
      }
    }

    // CR 702.43a Modular dies trigger: move all +1/+1 counters from dying permanent onto target artifact creature!
    const deadModCard = state.cards[context.sourceInstanceId];
    const lkiPlusCounters = deadModCard?.lastKnownInfo?.counters?.['+1/+1'] ?? 0;
    if (
      deadModCard &&
      deadModCard.zone !== 'battlefield' &&
      !deadModCard.faceDown &&
      !hadLkiAbilitiesRemoved(deadModCard) &&
      lkiPlusCounters > 0
    ) {
      const lkiFace =
        context.previousActiveFaceIndex ?? deadModCard.lastKnownInfo?.activeFaceIndex ?? deadModCard.activeFaceIndex ?? 0;
      const activeOracleMod = (
        deadModCard.card.cardFaces?.[lkiFace]?.oracleText ?? deadModCard.card.oracleText ?? ''
      );
      const hasModular =
        /\bmodular\s+\d+\b/i.test(activeOracleMod) ||
        hasKeyword(deadModCard.card.keywords ?? [], 'modular');
      if (hasModular) {
        const modCtrl = context.actorPlayerId ?? deadModCard.ownerId;
        const modCopies = computeTriggerCopies(state, { ...deadModCard, controllerId: modCtrl }, 'dies', context, true);
        const modEff: CompiledCardEffect = {
          id: `modular_dies_${deadModCard.instanceId}`,
          timing: 'triggered',
          trigger: 'dies',
          actions: [{ type: 'scripted_handler', scriptId: 'v4:modular_move_counters' }],
          description: `Modular — Put ${lkiPlusCounters} +1/+1 counter(s) on target artifact creature.`,
          tier: 'compiled',
        };
        for (let mc = 0; mc < modCopies; mc++) {
          if (state.stack.length > 40) break;
          state.stack.push({
            id: `stk_${state.actionSequence}_${state.stack.length + 1}_${deadModCard.instanceId}_mod${mc > 0 ? `_d${mc}` : ''}`,
            kind: 'triggered_ability',
            sourceInstanceId: deadModCard.instanceId,
            controllerId: modCtrl,
            cardName: deadModCard.card.name,
            card: deadModCard.card,
            abilityText: modEff.description,
            targets: [],
            xValue: lkiPlusCounters,
            automationTier: 'compiled',
            compiledEffects: [modEff],
            createdAtTurn: state.turnNumber,
          });
          const modMsg = `${deadModCard.card.name}'s modular trigger goes on the stack (${lkiPlusCounters} +1/+1 counter${lkiPlusCounters === 1 ? '' : 's'}).`;
          events.push(modMsg);
          appendLog(state, 'ability', modMsg, {
            actorPlayerId: modCtrl,
            cardName: deadModCard.card.name,
            instanceId: deadModCard.instanceId,
          });
        }
      }
    }
  }

  // CR 113.6m: Graveyard-resident creature-death triggers (e.g. Nether Traitor: "Whenever another creature is put into your graveyard from the battlefield, you may pay {B}. If you do, return this card from your graveyard to the battlefield.")
  // Exclude any card that was on the battlefield during the simultaneous death batch (CR 113.6m: must ALREADY be in graveyard before the death event!)
  if (condition === 'dies' && context.sourceInstanceId) {
    const deadCard = state.cards[context.sourceInstanceId];
    const deadWasCrea = deadCard
      ? deadCard.lastKnownInfo !== undefined
        ? deadCard.lastKnownInfo.isCreature
        : isCreature(deadCard.card)
      : false;
    if (deadCard && deadWasCrea) {
      const wasOnBattlefieldDuringBatch = new Set<string>(context.simultaneousDiedIds ?? []);
      if (context.extraObservers) {
        for (const obs of context.extraObservers) {
          wasOnBattlefieldDuringBatch.add(obs.instanceId);
        }
      }
      const deadOwnerId = deadCard.ownerId;
      const gyIds = state.zones.graveyards[deadOwnerId] ?? [];
      for (const gyId of gyIds) {
        if (gyId === deadCard.instanceId) continue;
        if (wasOnBattlefieldDuringBatch.has(gyId)) continue;
        const gyCard = state.cards[gyId];
        if (!gyCard || gyCard.zone !== 'graveyard') continue;
        if (!getCardTriggerEventSet(gyCard.card).has('dies')) continue;
        const gyCompiled = compileCard(gyCard.card);
        for (const eff of gyCompiled.effects) {
          if (eff.timing !== 'triggered') continue;
          const listened = resolveEffectiveTriggerEvents(eff, gyCard.card, gyCompiled.effects);
          if (!listened.includes('dies')) continue;
          const descLow = (eff.description ?? '').toLowerCase();
          const isGySelfReturn =
            eff.actions.some(
              (a) =>
                a.type === 'scripted_handler' &&
                (a.scriptId.includes('return_self_from_gy:') || a.scriptId.startsWith('return_self_from_gy:'))
            ) || /\breturn\s+(?:this\s+card|it|~)\s+from\s+your\s+graveyard\s+to\s+the\s+battlefield\b/.test(descLow);
          if (!isGySelfReturn) continue;
          if (!/\banother\s+creature\b/.test(descLow)) continue;
          if (state.stack.length > 40) break;
          state.stack.push({
            id: `stk_gy_${state.actionSequence}_${state.stack.length + 1}_${gyCard.instanceId}`,
            kind: 'triggered_ability',
            sourceInstanceId: gyCard.instanceId,
            controllerId: gyCard.ownerId,
            cardName: gyCard.card.name,
            card: gyCard.card,
            abilityText: eff.description,
            targets: [],
            automationTier: eff.tier,
            compiledEffects: [eff],
            createdAtTurn: state.turnNumber,
          });
          const msg = `${gyCard.card.name}'s graveyard triggered ability goes on the stack.`;
          events.push(msg);
          appendLog(state, 'ability', msg, {
            actorPlayerId: gyCard.ownerId,
            cardName: gyCard.card.name,
            instanceId: gyCard.instanceId,
          });
        }
      }
    }
  }

  // CR 113.6m: Graveyard-resident ETB & Landfall self-return triggers
  // (e.g. Vanguard of the Restless: "Whenever a Spirit you control enters, you may pay {2}{W}. If you do, return this card from your graveyard to the battlefield.",
  // Silvan Reveler / Hormagaunt Horde: "Whenever a land you control enters, you may pay {cost}. If you do, return this card from your graveyard to your hand.")
  if (condition === 'etb' && context.sourceInstanceId) {
    const enteredCard = state.cards[context.sourceInstanceId];
    if (enteredCard && enteredCard.zone === 'battlefield') {
      const gyIds = state.zones.graveyards[enteredCard.controllerId] ?? [];
      if (gyIds.length > 0) {
        let gyLayerMap: Record<string, ComputedCardCharacteristics> | null | undefined;
        const getGyLayerMap: LazyLayerMapGetter = () => {
          if (gyLayerMap === undefined) {
            gyLayerMap = hasActiveLayerEffects(state)
              ? evaluateContinuousEffects(state, { battlefieldOnly: true })
              : null;
          }
          return gyLayerMap;
        };
        for (const gyId of gyIds) {
          if (gyId === enteredCard.instanceId) continue;
          const gyCard = state.cards[gyId];
          if (!gyCard || gyCard.zone !== 'graveyard') continue;
          if (!getCardTriggerEventSet(gyCard.card).has('etb')) continue;
          const gyCompiled = compileCard(gyCard.card);
          const gyProbe: CardInstance = { ...gyCard, controllerId: gyCard.ownerId };
          for (const eff of gyCompiled.effects) {
            if (eff.timing !== 'triggered') continue;
            const listened = resolveEffectiveTriggerEvents(eff, gyCard.card, gyCompiled.effects);
            if (!listened.includes('etb')) continue;
            const descLow = (eff.description ?? '').toLowerCase();
            const isGySelfReturn =
              eff.actions.some(
                (a) =>
                  a.type === 'scripted_handler' &&
                  (a.scriptId.includes('return_self_from_gy:') || a.scriptId.startsWith('return_self_from_gy:'))
              ) || /\breturn\s+(?:this\s+card|it|~)\s+from\s+your\s+graveyard\s+to\s+(?:the\s+battlefield|your\s+hand)\b/.test(descLow);
            if (!isGySelfReturn) continue;
            const matched = eff.id.startsWith('ext_trig:')
              ? matchesExtendedTrigger(state, gyProbe, eff, 'etb', context, getGyLayerMap)
              : matchesScriptedTrigger(state, gyProbe, eff, 'etb', context, getGyLayerMap);
            if (!matched) continue;
            if (state.stack.length > 40) break;
            state.stack.push({
              id: `stk_gy_${state.actionSequence}_${state.stack.length + 1}_${gyCard.instanceId}`,
              kind: 'triggered_ability',
              sourceInstanceId: gyCard.instanceId,
              controllerId: gyCard.ownerId,
              cardName: gyCard.card.name,
              card: gyCard.card,
              abilityText: eff.description,
              targets: [],
              automationTier: eff.tier,
              compiledEffects: [eff],
              createdAtTurn: state.turnNumber,
            });
            const msg = `${gyCard.card.name}'s graveyard triggered ability goes on the stack.`;
            events.push(msg);
            appendLog(state, 'ability', msg, {
              actorPlayerId: gyCard.ownerId,
              cardName: gyCard.card.name,
              instanceId: gyCard.instanceId,
            });
          }
        }
      }
    }
  } else if (condition === 'landfall') {
    const landControllerId =
      context.actorPlayerId ??
      (context.sourceInstanceId ? state.cards[context.sourceInstanceId]?.controllerId : undefined);
    if (landControllerId) {
      const effectiveCtx = context.actorPlayerId ? context : { ...context, actorPlayerId: landControllerId };
      const gyIds = state.zones.graveyards[landControllerId] ?? [];
      for (const gyId of gyIds) {
        const gyCard = state.cards[gyId];
        if (!gyCard || gyCard.zone !== 'graveyard') continue;
        if (!getCardTriggerEventSet(gyCard.card).has('landfall')) continue;
        const gyCompiled = compileCard(gyCard.card);
        const gyProbe: CardInstance = { ...gyCard, controllerId: gyCard.ownerId };
        for (const eff of gyCompiled.effects) {
          if (eff.timing !== 'triggered') continue;
          const listened = resolveEffectiveTriggerEvents(eff, gyCard.card, gyCompiled.effects);
          if (!listened.includes('landfall')) continue;
          const descLow = (eff.description ?? '').toLowerCase();
          const isGySelfReturn =
            eff.actions.some(
              (a) =>
                a.type === 'scripted_handler' &&
                (a.scriptId.includes('return_self_from_gy:') || a.scriptId.startsWith('return_self_from_gy:'))
            ) || /\breturn\s+(?:this\s+card|it|~)\s+from\s+your\s+graveyard\s+to\s+(?:the\s+battlefield|your\s+hand)\b/.test(descLow);
          if (!isGySelfReturn) continue;
          const matched = eff.id.startsWith('ext_trig:')
            ? matchesExtendedTrigger(state, gyProbe, eff, 'landfall', effectiveCtx)
            : matchesScriptedTrigger(state, gyProbe, eff, 'landfall', effectiveCtx);
          if (!matched) continue;
          if (state.stack.length > 40) break;
          state.stack.push({
            id: `stk_gy_${state.actionSequence}_${state.stack.length + 1}_${gyCard.instanceId}`,
            kind: 'triggered_ability',
            sourceInstanceId: gyCard.instanceId,
            controllerId: gyCard.ownerId,
            cardName: gyCard.card.name,
            card: gyCard.card,
            abilityText: eff.description,
            targets: [],
            automationTier: eff.tier,
            compiledEffects: [eff],
            createdAtTurn: state.turnNumber,
          });
          const msg = `${gyCard.card.name}'s graveyard triggered ability goes on the stack.`;
          events.push(msg);
          appendLog(state, 'ability', msg, {
            actorPlayerId: gyCard.ownerId,
            cardName: gyCard.card.name,
            instanceId: gyCard.instanceId,
          });
        }
      }
    }
  }

  // Self leaves-the-battlefield trigger for the permanent that just left the battlefield!
  // NEVER fire self-LTB when a card is merely leaving a graveyard (`context.leftGraveyard`, e.g. Thragtusk/Ukkima/Reveillark exiled from GY)!
  if (condition === 'leaves_battlefield' && context.sourceInstanceId && !context.selfAbilitiesRemoved && !context.leftGraveyard) {
    const leftCard = state.cards[context.sourceInstanceId];
    if (
      leftCard &&
      leftCard.zone !== 'battlefield' &&
      !leftCard.faceDown &&
      !hadLkiAbilitiesRemoved(leftCard) &&
      getCardTriggerEventSet(leftCard.card).has('leaves_battlefield')
    ) {
      const compiled = compileCard(leftCard.card);
      const controllerId = context.actorPlayerId ?? leftCard.ownerId;
      // CR 800.4a: Eliminated players cannot put LTB triggers (e.g. Nine Lives) onto the stack!
      const ctrlPlayer = state.players.find((p) => p.id === controllerId);
      if (!ctrlPlayer || ctrlPlayer.eliminated) return;
      const lkiFace =
        context.previousActiveFaceIndex ?? leftCard.lastKnownInfo?.activeFaceIndex ?? leftCard.activeFaceIndex ?? 0;
      const leftProbe: CardInstance = { ...leftCard, activeFaceIndex: lkiFace };
      for (const eff of compiled.effects) {
        if (eff.timing !== 'triggered') continue;
        if (!effectBelongsToActiveFace(leftProbe, eff, compiled.effects)) continue;
        const listened = resolveEffectiveTriggerEvents(eff, leftCard.card, compiled.effects);
        if (!listened.includes('leaves_battlefield')) continue;
        if (!isEffectOnActiveFace(leftCard.card, lkiFace, eff)) {
          continue;
        }
        const dLow = (eff.description ?? '').toLowerCase();
        if (/\bwhenever\s+another\b|\bopponent\b/.test(dLow)) continue;
        if (/\bleaves?\s+(?:your|a|an\s+opponent's)\s+graveyard\b/.test(dLow)) continue;
        if (
          eff.id !== 'f2_angel_of_serenity_ltb' &&
          /(?:when|whenever)\s+[^,]*(?:\bput\s+into\s+exile\b|\bis\s+exiled\b)/i.test(dLow) &&
          leftCard.zone !== 'exile'
        ) {
          continue;
        }
        const copies = computeTriggerCopies(
          state,
          { ...leftCard, controllerId },
          'leaves_battlefield',
          context,
          true
        );
        // Snapshot pre-departure LKI toughness / mana value / power so bounce/tuck LTB triggers retain LKI after `lastKnownInfo` clears!
        const selfLtbXValue = /\btoughness\b/.test(dLow)
          ? Math.max(0, leftCard.lastKnownInfo ? leftCard.lastKnownInfo.toughness : parseStatNumber(leftCard.card.toughness))
          : /\bmana\s+value\b/.test(dLow)
            ? (leftCard.lastKnownInfo ? leftCard.lastKnownInfo.manaValue : (leftCard.card.cmc ?? 0))
            : /\bpower\b/.test(dLow)
              ? Math.max(0, leftCard.lastKnownInfo ? leftCard.lastKnownInfo.power : parseStatNumber(leftCard.card.power))
              : undefined;
        // CR 400.7: Snapshot Oblivion Ring & Angel of Serenity linked exiled cards onto the LTB trigger StackItem before blink re-entry!
        const selfLtbTargets: TargetRef[] = [];
        const oringExiledId = getInternalTagValue(leftCard, 'oring_exiled_id');
        if (
          oringExiledId &&
          eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:f1_oring_return')
        ) {
          selfLtbTargets.push({ type: 'card', instanceId: oringExiledId });
        }
        if (eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'f2:angel_of_serenity_ltb')) {
          const leftEtbSeq = leftCard.lastKnownInfo?.etbSeq;
          for (const exId of state.zones.exile) {
            const exCard = state.cards[exId];
            const link = exCard ? getInternalTagValue(exCard, 'angel_serenity_exiled_by') : null;
            if (!exCard || !link) continue;
            if (link === leftCard.instanceId || (leftEtbSeq && link === `${leftCard.instanceId}@${leftEtbSeq}`)) {
              selfLtbTargets.push({ type: 'card', instanceId: exId });
            }
          }
        }
        for (let lc = 0; lc < copies; lc++) {
          if (state.stack.length > 40) break;
          state.stack.push({
            id: `stk_${state.actionSequence}_${state.stack.length + 1}_${leftCard.instanceId}_ltb${lc > 0 ? `_d${lc}` : ''}`,
            kind: 'triggered_ability',
            sourceInstanceId: leftCard.instanceId,
            controllerId,
            cardName: leftCard.card.name,
            card: leftCard.card,
            abilityText: eff.description,
            targets: selfLtbTargets.map((t) => ({ ...t })),
            xValue: selfLtbXValue,
            automationTier: eff.tier,
            compiledEffects: [eff],
            createdAtTurn: state.turnNumber,
          });
          const msg = `${leftCard.card.name}'s leaves-the-battlefield trigger goes on the stack.`;
          events.push(msg);
          appendLog(state, 'ability', msg, {
            actorPlayerId: controllerId,
            cardName: leftCard.card.name,
            instanceId: leftCard.instanceId,
          });
        }
      }
    }
  }
}

function getTargetPermanentFromRefs(
  state: GameState,
  targets: TargetRef[],
  controllerId: string,
  predicate?: (card: CardInstance) => boolean
): CardInstance | null {
  for (const ref of targets) {
    if (ref.type === 'card') {
      const card = state.cards[ref.instanceId];
      if (card && canTargetPermanent(state, card.instanceId, controllerId)) {
        if (!predicate || predicate(card)) return card;
      }
    }
  }
  return null;
}

function getTargetPlayerIdFromRefs(state: GameState, targets: TargetRef[]): string | null {
  for (const ref of targets) {
    if (ref.type === 'player') {
      const p = state.players.find((pl) => pl.id === ref.playerId && !pl.eliminated);
      if (p) return p.id;
    }
  }
  return null;
}

function rampBasicLandForPlayer(
  state: GameState,
  playerId: string,
  count: number,
  tapped: boolean,
  toZone: 'battlefield' | 'hand',
  events: string[],
  filterFn?: (c: CardInstance) => boolean
): number {
  const lib = state.zones.libraries[playerId] ?? [];
  let moved = 0;
  for (let i = 0; i < count; i++) {
    const foundId = lib.find((id) => {
      const inst = state.cards[id];
      if (!inst) return false;
      return filterFn ? filterFn(inst) : isBasicLand(inst.card);
    });
    if (!foundId) break;
    const found = state.cards[foundId];
    moveCardToZone(state, foundId, toZone, {
      toOwnerId: playerId,
      tapped,
      revealTo: toZone === 'hand' ? ['all'] : undefined,
      events,
      onEnteredBattlefield: (enteredId) => {
        fireTriggers(state, 'etb', { sourceInstanceId: enteredId }, events);
        fireTriggers(state, 'landfall', { sourceInstanceId: enteredId }, events);
      },
    });
    moved++;
    const msg = `${state.players.find((p) => p.id === playerId)?.name ?? playerId} searches for ${found.card.name} (${toZone === 'battlefield' ? (tapped ? 'battlefield tapped' : 'battlefield') : 'hand'}).`;
    events.push(msg);
    appendLog(state, 'zone', msg, {
      actorPlayerId: playerId,
      cardName: found.card.name,
      instanceId: foundId,
    });
  }
  shufflePlayerLibrary(state, playerId);
  return moved;
}

function getSourceDamageKeywords(state: GameState, stackItem: StackItem): {
  deathtouch: boolean;
  lifelink: boolean;
} {
  const sourceInst = state.cards[stackItem.sourceInstanceId];
  const kws = sourceInst
    ? getEffectiveKeywords(state, sourceInst.instanceId)
    : stackItem.card?.keywords ?? [];
  return {
    deathtouch: hasKeyword(kws, 'deathtouch'),
    lifelink: hasKeyword(kws, 'lifelink'),
  };
}

function executeScriptedHandler(
  state: GameState,
  scriptId: string,
  stackItem: StackItem,
  events: string[]
): void {
  const controllerId = stackItem.controllerId;
  const controller = state.players.find((p) => p.id === controllerId);
  if (!controller) return;

  switch (scriptId) {
    case 'swords_to_plowshares': {
      const stpLm = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
      const target = getTargetPermanentFromRefs(state, stackItem.targets, controllerId, (c) =>
        stpLm?.[c.instanceId] ? stpLm[c.instanceId].isCreature : isActiveCreature(c, state.turnNumber)
      );
      if (!target) return;
      const pt = getEffectivePowerToughness(state, target.instanceId);
      const gain = Math.max(0, pt?.power ?? 0);
      const targetController = state.players.find((p) => p.id === target.controllerId);
      moveCardToZone(state, target.instanceId, 'exile', { events });
      if (targetController && gain > 0) {
        const lifeRep = applyLifeChangeReplacements(state, targetController.id, gain);
        if (!lifeRep.blocked && lifeRep.finalDelta > 0) {
          targetController.life += lifeRep.finalDelta;
          recordTurnLifeChange(state, targetController.id, lifeRep.finalDelta);
          incrementPlayerTurnCounter(state, targetController.id, 'life_gained_t', lifeRep.finalDelta);
          const msg = `Swords to Plowshares exiles ${target.card.name}; ${targetController.name} gains ${lifeRep.finalDelta} life.`;
          events.push(msg);
          appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: target.card.name });
          fireTriggers(state, 'gain_life', { actorPlayerId: targetController.id, xValue: lifeRep.finalDelta }, events);
        }
      }
      break;
    }

    case 'path_to_exile': {
      const pteLm = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
      const target = getTargetPermanentFromRefs(state, stackItem.targets, controllerId, (c) =>
        pteLm?.[c.instanceId] ? pteLm[c.instanceId].isCreature : isActiveCreature(c, state.turnNumber)
      );
      if (!target) return;
      const targetControllerId = target.controllerId;
      moveCardToZone(state, target.instanceId, 'exile', { events });
      const msg = `Path to Exile exiles ${target.card.name}.`;
      events.push(msg);
      appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: target.card.name });
      rampBasicLandForPlayer(state, targetControllerId, 1, true, 'battlefield', events);
      break;
    }

    case 'cultivate': {
      rampBasicLandForPlayer(state, controllerId, 1, true, 'battlefield', events);
      rampBasicLandForPlayer(state, controllerId, 1, false, 'hand', events);
      break;
    }

    case 'farseek': {
      rampBasicLandForPlayer(state, controllerId, 1, true, 'battlefield', events, (c) => {
        const tl = c.card.typeLine.toLowerCase();
        return (
          tl.includes('plains') ||
          tl.includes('island') ||
          tl.includes('swamp') ||
          tl.includes('mountain')
        );
      });
      break;
    }

    case 'beast_within':
    case 'generous_gift': {
      const target = getTargetPermanentFromRefs(state, stackItem.targets, controllerId);
      if (!target) return;
      const targetControllerId = target.controllerId;
      const kws = getEffectiveKeywords(state, target.instanceId);
      if (
        !hasKeyword(kws, 'indestructible') &&
        !tryApplyUmbraArmor(state, target.instanceId, events, (deadId, deadCtrl, prevFace) =>
          fireTriggers(
            state,
            'dies',
            { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
            events
          )
        )
      ) {
        moveCardToZone(state, target.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl, prevFace) =>
            fireTriggers(
              state,
              'dies',
              { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
              events
            ),
        });
      }
      const isBeast = scriptId === 'beast_within';
      const tokenName = isBeast ? 'Beast' : 'Elephant';
      const tokenColors: ManaColor[] = isBeast ? ['G'] : ['W'];
      const colorWord = isBeast ? 'green' : 'white';
      const { finalCount } = spawnTokensWithEtb(
        state,
        {
          controllerId: targetControllerId,
          count: 1,
          name: tokenName,
          power: 3,
          toughness: 3,
          colors: tokenColors,
          typeLine: `Token Creature — ${tokenName}`,
        },
        events
      );
      const msg = `${stackItem.cardName} destroys ${target.card.name}; creates ${finalCount} 3/3 ${colorWord} ${tokenName} token(s).`;
      events.push(msg);
      appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
      break;
    }

    case 'destroy_artifact_or_enchantment': {
      const target = getTargetPermanentFromRefs(
        state,
        stackItem.targets,
        controllerId,
        (c) => isArtifact(c.card) || isEnchantment(c.card)
      );
      if (!target) return;
      const kws = getEffectiveKeywords(state, target.instanceId);
      if (
        !hasKeyword(kws, 'indestructible') &&
        !tryApplyUmbraArmor(state, target.instanceId, events, (deadId, deadCtrl, prevFace) =>
          fireTriggers(
            state,
            'dies',
            { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
            events
          )
        )
      ) {
        moveCardToZone(state, target.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl, prevFace) =>
            fireTriggers(
              state,
              'dies',
              { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
              events
            ),
        });
        events.push(`${target.card.name} is destroyed.`);
      }
      break;
    }

    case 'chaos_warp': {
      const target = getTargetPermanentFromRefs(state, stackItem.targets, controllerId);
      if (!target) return;
      const ownerId = target.ownerId;
      // CR 903.9b: Commanders tucked into library may return to Command Zone
      moveCardToZone(state, target.instanceId, 'library', {
        position: 'top',
        skipCommanderReplacement: false,
        events,
      });
      shufflePlayerLibrary(state, ownerId);
      const lib = state.zones.libraries[ownerId] ?? [];
      if (lib.length > 0) {
        const topId = lib[0];
        const topCard = state.cards[topId];
        if (topCard && isPermanentCard(topCard.card)) {
          moveCardToZone(state, topId, 'battlefield', {
            toOwnerId: ownerId,
            events,
            onEnteredBattlefield: (enteredId) => {
              fireTriggers(state, 'etb', { sourceInstanceId: enteredId }, events);
              if (isLand(topCard.card)) {
                fireTriggers(state, 'landfall', { sourceInstanceId: enteredId }, events);
              }
            },
          });
          const msg = `Chaos Warp reveals ${topCard.card.name} and puts it onto the battlefield.`;
          events.push(msg);
          appendLog(state, 'zone', msg, { actorPlayerId: ownerId, cardName: topCard.card.name });
        }
      }
      break;
    }

    case 'cyclonic_rift': {
      const explicitTarget = getTargetPermanentFromRefs(
        state,
        stackItem.targets,
        controllerId,
        (c) => !isLand(c.card) && c.controllerId !== controllerId
      );
      if (explicitTarget) {
        const wasFaceDown = Boolean(explicitTarget.faceDown);
        moveCardToZone(state, explicitTarget.instanceId, 'hand', { events });
        const targetLabel = wasFaceDown ? 'a face-down permanent' : explicitTarget.card.name;
        const msg = `Cyclonic Rift returns ${targetLabel} to its owner's hand.`;
        events.push(msg);
        appendLog(state, 'zone', msg, {
          actorPlayerId: controllerId,
          cardName: wasFaceDown ? undefined : explicitTarget.card.name,
        });
      } else {
        const toBounce = state.zones.battlefield.filter((id) => {
          const c = state.cards[id];
          return c && !isPhasedOut(c) && c.controllerId !== controllerId && !isLand(c.card);
        });
        for (const id of toBounce) {
          const c = state.cards[id];
          if (c) moveCardToZone(state, id, 'hand', { events });
        }
        const msg = `Overloaded Cyclonic Rift returns ${toBounce.length} opposing nonland permanent(s) to their owners' hands.`;
        events.push(msg);
        appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: 'Cyclonic Rift' });
      }
      break;
    }

    case 'brainstorm': {
      drawCardsForPlayer(state, controllerId, 3, events);
      const hand = state.zones.hands[controllerId] ?? [];
      const putBackCount = Math.min(2, hand.length);
      if (putBackCount > 0 && !state.pendingChoice) {
        state.pendingChoice = {
          id: `choice_brainstorm_top_${state.actionSequence}_${state.log.length}`,
          kind: 'mulligan_bottom',
          playerId: controllerId,
          prompt: `Brainstorm: Put ${putBackCount} card(s) from your hand on top of your library.`,
          sourceInstanceId: stackItem.sourceInstanceId,
          cardName: 'Brainstorm',
          minSelections: putBackCount,
          maxSelections: putBackCount,
          options: hand.map((id) => ({
            id,
            label: state.cards[id]?.card.name ?? 'Card',
            description: state.cards[id]?.card.typeLine,
            instanceId: id,
          })),
          candidateInstanceIds: [...hand],
        };
      }
      break;
    }

    case 'rhystic_study': {
      drawCardsForPlayer(state, controllerId, 1, events);
      const msg = `${controller.name} draws a card from Rhystic Study.`;
      events.push(msg);
      appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'Rhystic Study' });
      break;
    }

    case 'smothering_tithe': {
      const { finalCount } = spawnTokensWithEtb(
        state,
        {
          controllerId,
          count: 1,
          name: 'Treasure',
          power: 0,
          toughness: 0,
          colors: [],
          typeLine: 'Token Artifact — Treasure',
        },
        events
      );
      const msg = `${controller.name} creates ${finalCount} Treasure token(s) from Smothering Tithe.`;
      events.push(msg);
      appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: 'Smothering Tithe' });
      break;
    }

    case 'eternal_witness': {
      const gy = state.zones.graveyards[controllerId] ?? [];
      if (gy.length === 0) break;
      const chosenRef = stackItem.targets.find((t) => t.type === 'card');
      const targetId =
        chosenRef && chosenRef.type === 'card' && gy.includes(chosenRef.instanceId)
          ? chosenRef.instanceId
          : gy[gy.length - 1];
      const targetCard = state.cards[targetId];
      if (targetCard) {
        moveCardToZone(state, targetId, 'hand', { events });
        const msg = `Eternal Witness returns ${targetCard.card.name} from graveyard to ${controller.name}'s hand.`;
        events.push(msg);
        appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: targetCard.card.name });
      }
      break;
    }

    case 'aurelia_attacks': {
      const aurelia = state.cards[stackItem.sourceInstanceId];
      if (aurelia) {
        setInternalTag(aurelia, 'aurelia_triggered_turn', String(state.turnNumber));
        const prevRaw = getInternalTagValue(aurelia, 'aurelia_extra_combat');
        const turnPrefix = `${state.turnNumber}:`;
        const prevCount =
          prevRaw === String(state.turnNumber)
            ? 1
            : prevRaw && prevRaw.startsWith(turnPrefix)
              ? parseInt(prevRaw.slice(turnPrefix.length), 10) || 0
              : 0;
        setInternalTag(aurelia, 'aurelia_extra_combat', `${state.turnNumber}:${prevCount + 1}`);
      }
      for (const bfId of state.zones.battlefield) {
        const perm = state.cards[bfId];
        if (perm && !isPhasedOut(perm) && perm.controllerId === controllerId && isCreature(perm.card)) {
          perm.tapped = false;
        }
      }
      const msg = `Aurelia, the Warleader untaps all creatures controlled by ${controller.name} and adds an additional combat phase.`;
      events.push(msg);
      appendLog(state, 'ability', msg, {
        actorPlayerId: controllerId,
        cardName: 'Aurelia, the Warleader',
      });
      break;
    }

    case 'meren_experience': {
      // Experience counters belong to the PLAYER (stored persistently via internal tag on Meren so zone changes never wipe them!)
      const meren = state.cards[stackItem.sourceInstanceId];
      if (meren) {
        const rep = applyPlayerCounterReplacements(state, controllerId, 'experience', 1, {
          actingPlayerId: controllerId,
        });
        if (rep.finalAmount > 0) {
          const prevExp = parseInt(getInternalTagValue(meren, 'player_experience') ?? '0', 10) || 0;
          const nextExp = prevExp + rep.finalAmount;
          setInternalTag(meren, 'player_experience', String(nextExp));
          const msg = `${controller.name} gets ${rep.finalAmount} experience counter(s) (total: ${nextExp}).`;
          events.push(msg);
          appendLog(state, 'ability', msg, {
            actorPlayerId: controllerId,
            cardName: 'Meren of Clan Nel Toth',
          });
        }
      }
      break;
    }

    case 'meren_end_step': {
      const meren = state.cards[stackItem.sourceInstanceId];
      const exp = meren ? parseInt(getInternalTagValue(meren, 'player_experience') ?? '0', 10) || 0 : 0;
      const gy = state.zones.graveyards[controllerId] ?? [];
      const creaturesInGy = gy
        .map((id) => state.cards[id])
        .filter((c): c is CardInstance => Boolean(c && isCreature(c.card)));
      if (creaturesInGy.length === 0) break;

      const reanimatable = creaturesInGy
        .filter((c) => c.card.cmc <= exp)
        .sort((a, b) => b.card.cmc - a.card.cmc)[0];
      if (reanimatable) {
        moveCardToZone(state, reanimatable.instanceId, 'battlefield', {
          toOwnerId: controllerId,
          events,
          onEnteredBattlefield: (enteredId) =>
            fireTriggers(state, 'etb', { sourceInstanceId: enteredId }, events),
        });
        const msg = `Meren returns ${reanimatable.card.name} from graveyard to the battlefield.`;
        events.push(msg);
        appendLog(state, 'zone', msg, {
          actorPlayerId: controllerId,
          cardName: reanimatable.card.name,
        });
      } else {
        const highest = creaturesInGy.sort((a, b) => b.card.cmc - a.card.cmc)[0];
        moveCardToZone(state, highest.instanceId, 'hand', { events });
        const msg = `Meren returns ${highest.card.name} from graveyard to ${controller.name}'s hand.`;
        events.push(msg);
        appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: highest.card.name });
      }
      break;
    }

    case 'niv_mizzet_ping': {
      const targetPlayer =
        getTargetPlayerIdFromRefs(state, stackItem.targets) ??
        state.players.find((p) => p.id !== controllerId && !p.eliminated)?.id;
      if (targetPlayer) {
        const opp = state.players.find((p) => p.id === targetPlayer);
        if (opp) {
          const dmgRep = applyDamageReplacements(
            state,
            stackItem.sourceInstanceId,
            { kind: 'player', id: opp.id },
            1,
            false
          );
          if (dmgRep.vigorTargetId && dmgRep.vigorCounterCount && dmgRep.vigorCounterCount > 0) {
            const vt = state.cards[dmgRep.vigorTargetId];
            if (vt && vt.zone === 'battlefield') {
              const cRep = applyCounterReplacements(state, vt.instanceId, '+1/+1', dmgRep.vigorCounterCount, 'effect');
              if (cRep.finalAmount > 0) {
                vt.counters['+1/+1'] = (vt.counters['+1/+1'] ?? 0) + cRep.finalAmount;
                fireTriggers(state, 'counters_put', { sourceInstanceId: vt.instanceId, actorPlayerId: vt.controllerId, counterType: '+1/+1' }, events);
              }
            }
          } else if (!dmgRep.prevented && dmgRep.finalAmount > 0) {
            if (dmgRep.redirectToCreatureId && state.cards[dmgRep.redirectToCreatureId]?.zone === 'battlefield') {
              const redir = state.cards[dmgRep.redirectToCreatureId];
              redir.damageMarked += dmgRep.finalAmount;
              const srcInst = state.cards[stackItem.sourceInstanceId];
              if (srcInst && hasKeyword(getEffectiveKeywords(state, srcInst.instanceId), 'deathtouch')) {
                setInternalTag(redir, 'deathtouch_damaged', '1');
              }
              handleNoncombatCreatureDamageHooks(state, redir, dmgRep.finalAmount, events, {
                drawCards: drawCardsForPlayer,
                fireTrigger: fireTriggers,
              });
            } else {
              const lifeRep = applyLifeChangeReplacements(state, opp.id, -dmgRep.finalAmount);
              if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
                opp.life += lifeRep.finalDelta;
                recordTurnLifeChange(state, opp.id, lifeRep.finalDelta);
                if (lifeRep.finalDelta < 0) {
                  fireTriggers(
                    state,
                    'lose_life',
                    { actorPlayerId: opp.id, xValue: Math.abs(lifeRep.finalDelta) },
                    events
                  );
                }
              }
              const msg = `Niv-Mizzet, Parun deals ${dmgRep.finalAmount} damage to ${opp.name} (life: ${opp.life}).`;
              events.push(msg);
              appendLog(state, 'damage', msg, {
                actorPlayerId: controllerId,
                cardName: 'Niv-Mizzet, Parun',
              });
            }
          }
        }
      }
      break;
    }

    case 'niv_mizzet_spell_draw': {
      drawCardsForPlayer(state, controllerId, 1, events);
      break;
    }

    case 'act_of_treason':
    case 'gain_control_creature_eot':
    case 'gain_control_creature':
    case 'gain_control_permanent':
    case 'gain_control_nonland_permanent':
    case 'agent_of_treachery': {
      const predicate = (c: CardInstance) => {
        if (
          scriptId === 'act_of_treason' ||
          scriptId === 'gain_control_creature_eot' ||
          scriptId === 'gain_control_creature'
        ) {
          return isCreature(c.card);
        }
        if (scriptId === 'gain_control_nonland_permanent') {
          return !isLand(c.card);
        }
        return true;
      };

      let target = getTargetPermanentFromRefs(state, stackItem.targets, controllerId, predicate);
      // Triggered Threaten abilities (e.g. Coercive Recruiter) push with `targets: []`; pick highest-power legal opponent creature!
      if (!target && !stackItem.targets.some((t) => t.type === 'card')) {
        const stealLm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const stealBatch = {};
        const stealCandidates = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => {
            if (!c || c.zone !== 'battlefield' || isPhasedOut(c)) return false;
            if (c.controllerId === controllerId) return false;
            const matchesType =
              scriptId === 'act_of_treason' ||
              scriptId === 'gain_control_creature_eot' ||
              scriptId === 'gain_control_creature'
                ? stealLm?.[c.instanceId]
                  ? stealLm[c.instanceId].isCreature
                  : isActiveCreature(c, state.turnNumber)
                : predicate(c);
            if (!matchesType) return false;
            return canTargetPermanent(state, c.instanceId, controllerId, stealLm, stealBatch);
          })
          .sort((a, b) => {
            const pa = getEffectivePowerToughness(state, a.instanceId, stealLm, stealBatch)?.power ?? 0;
            const pb = getEffectivePowerToughness(state, b.instanceId, stealLm, stealBatch)?.power ?? 0;
            return pb - pa;
          });
        target = stealCandidates[0] ?? null;
      }
      if (!target) break;

      const prevControllerId = target.controllerId;
      const isTemporary =
        scriptId === 'act_of_treason' || scriptId === 'gain_control_creature_eot';
      const grantsUntapAndHaste = scriptId === 'act_of_treason';

      target.controllerId = controllerId;
      if (isCreature(target.card)) {
        target.summoningSick = true;
      }
      if (prevControllerId !== controllerId) {
        removePermanentFromCombat(state, target.instanceId);
      }

      if (grantsUntapAndHaste) {
        target.tapped = false;
        target.tempGrantedKeywords = [...(target.tempGrantedKeywords ?? []), 'Haste'];
      }
      if (
        stackItem.cardName.trim().toLowerCase() === 'coercive recruiter' ||
        /becomes\s+a\s+pirate\s+in\s+addition/i.test(stackItem.abilityText ?? '')
      ) {
        const existingSubs = getInternalTagValue(target, 'granted_subtypes');
        const subParts = existingSubs ? existingSubs.split(',').map((s) => s.trim()).filter(Boolean) : [];
        if (!subParts.some((s) => s.toLowerCase() === 'pirate')) {
          subParts.push('Pirate');
          setInternalTag(target, 'granted_subtypes', subParts.join(','));
          const existingClear = getInternalTagValue(target, 'clear_granted_subtypes_eot');
          const clearParts = existingClear ? existingClear.split(',').map((s) => s.trim()).filter(Boolean) : [];
          if (!clearParts.some((s) => s.toLowerCase() === 'pirate')) {
            clearParts.push('Pirate');
          }
          setInternalTag(target, 'clear_granted_subtypes_eot', clearParts.join(','));
        }
      }
      if (isTemporary && prevControllerId !== controllerId) {
        setInternalTag(target, 'return_control_eot', prevControllerId);
      }

      const msg = `${controller.name} gained control of ${target.card.name}${
        isTemporary ? ' until end of turn' : ''
      }.`;
      events.push(msg);
      appendLog(state, 'ability', msg, {
        actorPlayerId: controllerId,
        cardName: target.card.name,
        instanceId: target.instanceId,
      });
      break;
    }

    case 'control_magic':
      break;

    case 'evoke_sacrifice': {
      if (evokeSacrificeHook) {
        evokeSacrificeHook(state, stackItem.sourceInstanceId, events);
      }
      break;
    }

    default: {
      // 1. Incubate N (`v4:tokens:Incubator:0/0:C:<count>:counters=+1/+1:<n>`) — counters go on EACH Incubator token, NEVER caster!
      if (scriptId.startsWith('v4:tokens:Incubator:') && scriptId.includes(':counters=')) {
        const parts = scriptId.split(':');
        const count = Math.max(1, parseInt(parts[5] ?? '1', 10) || 1);
        const counterSpec = parts.find((p) => p.startsWith('counters='));
        const cType = counterSpec ? counterSpec.slice('counters='.length) : '+1/+1';
        const rawAmt = parts[parts.length - 1] ?? '1';
        const cAmt = rawAmt === 'x' ? Math.max(0, stackItem.xValue ?? 0) : Math.max(0, parseInt(rawAmt, 10) || 1);
        const { finalCount } = spawnTokensWithEtb(
          state,
          {
            controllerId,
            count,
            name: 'Incubator',
            power: 0,
            toughness: 0,
            colors: [],
            typeLine: 'Token Artifact — Incubator',
            initialCounters: cAmt > 0 ? { [cType]: cAmt } : undefined,
          },
          events
        );
        const msg = `${controller.name} incubates ${cAmt} (creates ${finalCount} Incubator token(s) with ${cAmt} ${cType} counter(s)).`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        break;
      }

      // 2. Double counters (`v4:counters:<scope>:<counterType>:double`) — doubles existing counters on target creature(s)!
      if (scriptId.startsWith('v4:counters:') && scriptId.endsWith(':double')) {
        const parts = scriptId.split(':');
        const scope = parts[2] ?? 'target_creature';
        const counterType = parts[3] ?? '+1/+1';
        const doubleOn = (perm: CardInstance) => {
          const existing = perm.counters[counterType] ?? 0;
          if (existing <= 0) return;
          const rep = applyCounterReplacements(state, perm.instanceId, counterType, existing, 'effect', {
            actingPlayerId: controllerId,
          });
          if (rep.finalAmount > 0) {
            perm.counters[counterType] = existing + rep.finalAmount;
            events.push(`Doubled ${counterType} counters on ${perm.card.name} (now ${perm.counters[counterType]}).`);
            fireTriggers(
              state,
              'counters_put',
              {
                sourceInstanceId: perm.instanceId,
                actorPlayerId: controllerId,
                counterType,
                counterAmount: rep.finalAmount,
                xValue: rep.finalAmount,
              },
              events
            );
          }
        };

        if (scope === 'own_creatures' || scope === 'all_own_creatures') {
          for (const id of [...state.zones.battlefield]) {
            const c = state.cards[id];
            if (c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)) {
              doubleOn(c);
            }
          }
        } else if (scope === 'self') {
          const self = state.cards[stackItem.sourceInstanceId];
          if (self && self.zone === 'battlefield') doubleOn(self);
        } else {
          const src = state.cards[stackItem.sourceInstanceId];
          const explicit = getTargetPermanentFromRefs(state, stackItem.targets, controllerId, (c) =>
            isCreature(c.card)
          );
          const fallbackHost =
            !explicit && src?.attachedTo ? state.cards[src.attachedTo] : undefined;
          const dblLayerMap =
            !explicit && !fallbackHost && hasActiveLayerEffects(state)
              ? evaluateContinuousEffects(state, { battlefieldOnly: true })
              : null;
          const fallbackOwn =
            !explicit && !fallbackHost
              ? state.zones.battlefield
                  .map((id) => state.cards[id])
                  .find(
                    (c) =>
                      c &&
                      !isPhasedOut(c) &&
                      c.controllerId === controllerId &&
                      isCreature(c.card) &&
                      (c.counters[counterType] ?? 0) > 0 &&
                      canTargetPermanent(state, c.instanceId, controllerId, dblLayerMap)
                  )
              : undefined;
          const chosen = explicit ?? fallbackHost ?? fallbackOwn;
          if (chosen && chosen.zone === 'battlefield') doubleOn(chosen);
        }
        break;
      }

      // 3. Put N cards from hand on top of library (`v4:scry:put_top_<n>`, e.g. Riverwise Augur)
      if (scriptId.startsWith('v4:scry:put_top_')) {
        const n = Math.max(1, parseInt(scriptId.slice('v4:scry:put_top_'.length), 10) || 1);
        const hand = state.zones.hands[controllerId] ?? [];
        const putBackCount = Math.min(n, hand.length);
        if (putBackCount > 0 && !state.pendingChoice) {
          state.pendingChoice = {
            id: `choice_brainstorm_top_${state.actionSequence}_${state.log.length}`,
            kind: 'mulligan_bottom',
            playerId: controllerId,
            prompt: `${stackItem.cardName}: Put ${putBackCount} card(s) from your hand on top of your library.`,
            sourceInstanceId: stackItem.sourceInstanceId,
            cardName: stackItem.cardName,
            minSelections: putBackCount,
            maxSelections: putBackCount,
            options: hand.map((id) => ({
              id,
              label: state.cards[id]?.card.name ?? 'Card',
              description: state.cards[id]?.card.typeLine,
              instanceId: id,
            })),
            candidateInstanceIds: [...hand],
          };
        }
        break;
      }

      // 4. Rest in Peace / all-graveyard / opponents-graveyard exile (`exile_graveyard:all_graveyards` / `each_opponents_graveyard`)
      if (
        scriptId === 'exile_graveyard:all_graveyards' ||
        scriptId === 'exile_graveyard:each_opponents_graveyard'
      ) {
        const targetPlayers =
          scriptId === 'exile_graveyard:each_opponents_graveyard'
            ? state.players.filter((p) => p.id !== controllerId && !p.eliminated)
            : state.players;
        let exiledCount = 0;
        const gyLeaveBatchKeys = new Set<string>();
        for (const p of targetPlayers) {
          for (const cid of [...(state.zones.graveyards[p.id] ?? [])]) {
            moveCardToZone(state, cid, 'exile', { events, batchedGyLeaveKeys: gyLeaveBatchKeys });
            exiledCount += 1;
          }
        }
        const msg = `${stackItem.cardName} exiles ${exiledCount} card(s) from graveyard(s).`;
        events.push(msg);
        appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        break;
      }

      // 5. Edric / Gix ("its controller draws a card") in multiplayer pods: draw for the creature's controller!
      if (
        stackItem.kind === 'triggered_ability' &&
        scriptId.startsWith('v4:draw:self:') &&
        /\bits\s+controller\b/i.test(stackItem.abilityText ?? '')
      ) {
        const recipientId = getTargetPlayerIdFromRefs(state, stackItem.targets) ?? controllerId;
        const amt = Math.max(1, parseInt(scriptId.split(':')[3] ?? '1', 10) || 1);
        drawCardsForPlayer(state, recipientId, amt, events);
        break;
      }

      // 6. Safety rewrite for legacy `v4:damage:self_player:` entries whose oracle text damages opponents/any target (Aurelia / Alibou)
      let effectiveScriptId = scriptId;
      if (effectiveScriptId.includes('v4:damage:self_player:')) {
        const abText = (stackItem.abilityText ?? '').toLowerCase();
        if (/\beach\s+of\s+your\s+opponents\b|\beach\s+opponent\b/.test(abText)) {
          effectiveScriptId = effectiveScriptId.replace(
            /v4:damage:self_player:/g,
            'v4:damage:each_opponent:'
          );
        } else if (/\bany\s+target\b/.test(abText)) {
          if (/\btapped\s+artifacts\b/.test(abText)) {
            const tappedArts = state.zones.battlefield.filter((id) => {
              const c = state.cards[id];
              return c && !isPhasedOut(c) && c.controllerId === controllerId && isArtifact(c.card) && c.tapped;
            }).length;
            effectiveScriptId = effectiveScriptId.replace(
              /v4:damage:self_player:[^;]+/g,
              `v4:damage:target_any:${tappedArts}`
            );
          } else {
            effectiveScriptId = effectiveScriptId.replace(
              /v4:damage:self_player:/g,
              'v4:damage:target_any:'
            );
          }
        }
      }

      const lifeBefore = new Map<string, number>();
      for (const p of state.players) {
        lifeBefore.set(p.id, p.life);
      }

      // Snapshot ALL untapped creatures BEFORE handler execution to catch opponent taps & opponent self-taps (Hylda / Sharae / Solitary Sanctuary / Verity Circle / Rhoda)!
      const untappedCreaturesBefore: string[] = [];
      for (const bfId of state.zones.battlefield) {
        const c = state.cards[bfId];
        if (c && !c.tapped && !isPhasedOut(c) && isActiveCreature(c, state.turnNumber)) {
          untappedCreaturesBefore.push(bfId);
        }
      }
      const loseLifeEmittedAmount = new Map<string, number>();
      const cb = {
        drawCards: drawCardsForPlayer,
        fireTrigger: (
          st: GameState,
          cond: 'etb' | 'dies' | 'landfall' | 'gain_life',
          ctx: TriggerContext,
          evs: string[]
        ) => {
          if ((cond as string) === 'lose_life' && ctx.actorPlayerId) {
            loseLifeEmittedAmount.set(
              ctx.actorPlayerId,
              (loseLifeEmittedAmount.get(ctx.actorPlayerId) ?? 0) + Math.max(0, ctx.xValue ?? 0)
            );
          }
          fireTriggers(st, cond, ctx, evs);
        },
        onTapOpponentCreature: fireTapOpponentCreatureTriggers,
        onNineLivesPrevent: applyNineLivesPreventCounter,
        onSpiritLinkDamage: fireSpiritLinkDamageTriggers,
        onSunDropletDamage: fireSunDropletDamageTriggers,
      };
      const handledExt = executeExtendedScriptedHandler(state, effectiveScriptId, stackItem, events, cb);
      if (!handledExt) {
        executeDynamicScriptedHandler(state, effectiveScriptId, stackItem, events, cb);
      }
      // Fire Hylda / Sharae / Solitary Sanctuary / Verity Circle / Rhoda for every previously-untapped creature tapped by this spell/ability!
      for (const tappedId of untappedCreaturesBefore) {
        const c = state.cards[tappedId];
        if (c && c.zone === 'battlefield' && c.tapped) {
          fireTapOpponentCreatureTriggers(state, controllerId, tappedId, events);
        }
      }

      // Emit `lose_life` triggers for any player whose life decreased directly without emitting `lose_life`!
      for (const p of state.players) {
        const prev = lifeBefore.get(p.id);
        if (prev !== undefined && p.life < prev) {
          const alreadyEmitted = loseLifeEmittedAmount.get(p.id) ?? 0;
          const remainingLoss = prev - p.life - alreadyEmitted;
          if (remainingLoss > 0) {
            fireTriggers(state, 'lose_life', { actorPlayerId: p.id, xValue: remainingLoss }, events);
          }
        }
      }
      break;
    }
  }
}

function executeAction(
  state: GameState,
  act: CompiledEffectAction,
  stackItem: StackItem,
  events: string[],
  deferredDrawAmount = 0
): EffectExecutionResult['manualAssistNeeded'] {
  const controllerId = stackItem.controllerId;
  const controller = state.players.find((p) => p.id === controllerId);
  if (!controller) return undefined;

  switch (act.type) {
    case 'scripted_handler': {
      executeScriptedHandler(state, act.scriptId, stackItem, events);
      return undefined;
    }

    case 'draw': {
      const explicitPlayerId = getTargetPlayerIdFromRefs(state, stackItem.targets);
      if (
        act.target === 'each_player' &&
        stackItem.kind === 'triggered_ability' &&
        explicitPlayerId &&
        /\bthat\s+player\s+draws\b/i.test(stackItem.abilityText ?? '')
      ) {
        // Nekusar / Howling Mine draw step: ONLY the active player draws an additional card!
        drawCardsForPlayer(state, explicitPlayerId, act.amount, events);
      } else if (act.target === 'each_player') {
        for (const p of state.players) {
          if (!p.eliminated) drawCardsForPlayer(state, p.id, act.amount, events);
        }
      } else if (act.target === 'target_player') {
        const pid = explicitPlayerId ?? controllerId;
        drawCardsForPlayer(state, pid, act.amount, events);
      } else {
        drawCardsForPlayer(state, controllerId, act.amount, events);
      }
      return undefined;
    }

    case 'gain_life': {
      // Suture Priest: when triggered by an OPPONENT's creature entering, do NOT gain life (only opponent loses life)!
      if (
        stackItem.kind === 'triggered_ability' &&
        stackItem.compiledEffects?.[0]?.id === 't2k_suture_priest_etb'
      ) {
        const oppRef = getTargetPlayerIdFromRefs(state, stackItem.targets);
        if (oppRef && oppRef !== controllerId) return undefined;
      }
      const recipients =
        act.target === 'each_player'
          ? state.players.filter((p) => !p.eliminated)
          : act.target === 'target_player'
          ? state.players.filter(
              (p) => p.id === (getTargetPlayerIdFromRefs(state, stackItem.targets) ?? controllerId)
            )
          : [controller];
      for (const p of recipients) {
        const rep = applyLifeChangeReplacements(state, p.id, act.amount);
        if (!rep.blocked && rep.finalDelta > 0) {
          p.life += rep.finalDelta;
          recordTurnLifeChange(state, p.id, rep.finalDelta);
          incrementPlayerTurnCounter(state, p.id, 'life_gained_t', rep.finalDelta);
          events.push(`${p.name} gains ${rep.finalDelta} life (now ${p.life}).`);
          fireTriggers(state, 'gain_life', { actorPlayerId: p.id, xValue: rep.finalDelta }, events);
        }
      }
      return undefined;
    }

    case 'lose_life': {
      // Suture Priest: when triggered by YOUR OWN creature entering (no opponent target), skip lose_life;
      // when triggered by an opponent's creature entering, ONLY that opponent loses 1 life!
      if (
        stackItem.kind === 'triggered_ability' &&
        stackItem.compiledEffects?.[0]?.id === 't2k_suture_priest_etb'
      ) {
        const oppRef = getTargetPlayerIdFromRefs(state, stackItem.targets);
        if (!oppRef || oppRef === controllerId) return undefined;
        const opp = state.players.find((p) => p.id === oppRef && !p.eliminated);
        if (opp) {
          const rep = applyLifeChangeReplacements(state, opp.id, -act.amount);
          if (!rep.blocked && rep.finalDelta !== 0) {
            opp.life += rep.finalDelta;
            recordTurnLifeChange(state, opp.id, rep.finalDelta);
            events.push(`${opp.name} loses ${Math.abs(rep.finalDelta)} life (now ${opp.life}).`);
            if (rep.finalDelta < 0) {
              fireTriggers(
                state,
                'lose_life',
                { actorPlayerId: opp.id, xValue: Math.abs(rep.finalDelta) },
                events
              );
            }
          }
        }
        return undefined;
      }

      // Sign in Blood consistency: if the same stackItem also has a beneficial target_player draw/gain_life,
      // default empty targets to `controllerId` (same player draws 2 AND loses 2 — never split-brain!).
      const hasBeneficialTargetPlayerAction = (stackItem.compiledEffects ?? []).some((e) =>
        e.actions.some(
          (a) =>
            (a.type === 'draw' || a.type === 'gain_life') &&
            a.target === 'target_player'
        )
      );
      const explicitTargetPlayer = getTargetPlayerIdFromRefs(state, stackItem.targets);
      const fallbackTargetPlayer = hasBeneficialTargetPlayerAction
        ? controllerId
        : state.players.find((o) => o.id !== controllerId && !o.eliminated)?.id ?? controllerId;

      const targets =
        act.target === 'each_opponent'
          ? stackItem.kind === 'triggered_ability' &&
            explicitTargetPlayer &&
            explicitTargetPlayer !== controllerId &&
            /\b(?:that\s+player\s+loses|they\s+lose)\b/i.test(stackItem.abilityText ?? '')
            ? state.players.filter((p) => p.id === explicitTargetPlayer && !p.eliminated)
            : state.players.filter((p) => p.id !== controllerId && !p.eliminated)
          : act.target === 'each_player'
          ? state.players.filter((p) => !p.eliminated)
          : act.target === 'target_player'
          ? state.players.filter((p) => p.id === (explicitTargetPlayer ?? fallbackTargetPlayer))
          : [controller];
      for (const p of targets) {
        const rep = applyLifeChangeReplacements(state, p.id, -act.amount);
        if (!rep.blocked && rep.finalDelta !== 0) {
          p.life += rep.finalDelta;
          recordTurnLifeChange(state, p.id, rep.finalDelta);
          events.push(`${p.name} loses ${Math.abs(rep.finalDelta)} life (now ${p.life}).`);
          if (rep.finalDelta < 0) {
            fireTriggers(
              state,
              'lose_life',
              { actorPlayerId: p.id, xValue: Math.abs(rep.finalDelta) },
              events
            );
          }
        }
      }
      return undefined;
    }

    case 'deal_damage': {
      const { deathtouch, lifelink } = getSourceDamageKeywords(state, stackItem);
      const dmgAmount =
        stackItem.compiledEffects?.[0]?.id === 't5_terror_of_the_peaks' &&
        stackItem.xValue !== undefined
          ? stackItem.xValue
          : act.amount;
      let totalDealt = 0;

      const applyNonCombatCreatureDmg = (c: CardInstance) => {
        const rep = applyDamageReplacements(
          state,
          stackItem.sourceInstanceId,
          { kind: 'creature', id: c.instanceId },
          dmgAmount,
          false,
          false,
          stackItem.card
        );
        if (rep.vigorTargetId && rep.vigorCounterCount && rep.vigorCounterCount > 0) {
          const vt = state.cards[rep.vigorTargetId];
          if (vt && vt.zone === 'battlefield') {
            const cRep = applyCounterReplacements(state, vt.instanceId, '+1/+1', rep.vigorCounterCount, 'effect');
            if (cRep.finalAmount > 0) {
              vt.counters['+1/+1'] = (vt.counters['+1/+1'] ?? 0) + cRep.finalAmount;
              fireTriggers(state, 'counters_put', { sourceInstanceId: vt.instanceId, actorPlayerId: vt.controllerId, counterType: '+1/+1' }, events);
            }
          }
          return;
        }
        if (rep.prevented || rep.finalAmount <= 0) return;
        const actualTarget =
          rep.redirectToCreatureId && state.cards[rep.redirectToCreatureId]?.zone === 'battlefield'
            ? state.cards[rep.redirectToCreatureId]
            : c;
        actualTarget.damageMarked += rep.finalAmount;
        recordCreatureDamagedBySource(state, actualTarget, stackItem.sourceInstanceId);
        if (deathtouch) setInternalTag(actualTarget, 'deathtouch_damaged', '1');
        totalDealt += rep.finalAmount;
        fireSpiritLinkDamageTriggers(state, stackItem.sourceInstanceId, rep.finalAmount, events);
        handleNoncombatCreatureDamageHooks(state, actualTarget, rep.finalAmount, events, {
          drawCards: drawCardsForPlayer,
          fireTrigger: fireTriggers,
        });
      };

      const applyReflectedDamageChain = (
        initialRefl: NonNullable<ReturnType<typeof applyDamageReplacements>['reflectedDamage']>
      ) => {
        let curRefl: typeof initialRefl | undefined = initialRefl;
        for (let depth = 0; curRefl && depth < 4; depth++) {
          if (curRefl.amount <= 0) break;
          if (curRefl.targetCreatureId) {
            const reflCrea = state.cards[curRefl.targetCreatureId];
            if (!reflCrea || reflCrea.zone !== 'battlefield' || isPhasedOut(reflCrea)) break;
            const reflDmgRep = applyDamageReplacements(
              state,
              curRefl.sourceInstanceId ?? null,
              { kind: 'creature', id: reflCrea.instanceId },
              curRefl.amount,
              false,
              true
            );
            if (!reflDmgRep.prevented && reflDmgRep.finalAmount > 0) {
              reflCrea.damageMarked += reflDmgRep.finalAmount;
              const rMsg = `${curRefl.sourceName} prevents ${curRefl.amount} damage and deals ${reflDmgRep.finalAmount} damage to ${reflCrea.card.name}.`;
              events.push(rMsg);
              appendLog(state, 'damage', rMsg, { actorPlayerId: curRefl.controllerId, cardName: curRefl.sourceName });
            }
            break;
          }
          if (!curRefl.targetPlayerId) break;
          const reflTarget = state.players.find((pl) => pl.id === curRefl!.targetPlayerId && !pl.eliminated);
          if (!reflTarget) break;
          const reflDmgRep = applyDamageReplacements(
            state,
            curRefl.sourceInstanceId ?? null,
            { kind: 'player', id: reflTarget.id },
            curRefl.amount,
            false,
            depth >= 3
          );
          if (reflDmgRep.reflectedDamage) {
            const nextRefl = reflDmgRep.reflectedDamage;
            const chainMsg = `${nextRefl.sourceName} prevents ${nextRefl.amount} damage from ${curRefl.sourceName} and reflects it.`;
            events.push(chainMsg);
            appendLog(state, 'damage', chainMsg, { actorPlayerId: nextRefl.controllerId, cardName: nextRefl.sourceName });
            curRefl = nextRefl;
            continue;
          }
          if (!reflDmgRep.prevented && reflDmgRep.finalAmount > 0) {
            const reflLife = applyLifeChangeReplacements(state, reflTarget.id, -reflDmgRep.finalAmount);
            if (!reflLife.blocked && reflLife.finalDelta !== 0) {
              reflTarget.life += reflLife.finalDelta;
              recordTurnLifeChange(state, reflTarget.id, reflLife.finalDelta);
              if (reflLife.finalDelta < 0) {
                fireTriggers(
                  state,
                  'lose_life',
                  { actorPlayerId: reflTarget.id, xValue: Math.abs(reflLife.finalDelta) },
                  events
                );
              }
            }
            const rMsg = `${curRefl.sourceName} prevents ${curRefl.amount} damage and deals ${reflDmgRep.finalAmount} damage to ${reflTarget.name} (life: ${reflTarget.life}).`;
            events.push(rMsg);
            appendLog(state, 'damage', rMsg, { actorPlayerId: curRefl.controllerId, cardName: curRefl.sourceName });
          }
          break;
        }
      };

      const applyNonCombatPlayerDmg = (p: (typeof state.players)[number]) => {
        const rep = applyDamageReplacements(
          state,
          stackItem.sourceInstanceId,
          { kind: 'player', id: p.id },
          dmgAmount,
          false,
          false,
          stackItem.card
        );
        if (rep.vigorTargetId && rep.vigorCounterCount && rep.vigorCounterCount > 0) {
          const vt = state.cards[rep.vigorTargetId];
          if (vt && vt.zone === 'battlefield') {
            const cRep = applyCounterReplacements(state, vt.instanceId, '+1/+1', rep.vigorCounterCount, 'effect');
            if (cRep.finalAmount > 0) {
              vt.counters['+1/+1'] = (vt.counters['+1/+1'] ?? 0) + cRep.finalAmount;
              fireTriggers(state, 'counters_put', { sourceInstanceId: vt.instanceId, actorPlayerId: vt.controllerId, counterType: '+1/+1', counterAmount: cRep.finalAmount, xValue: cRep.finalAmount }, events);
            }
          }
          return;
        }
        if (rep.nineLivesId) {
          applyNineLivesPreventCounter(state, rep.nineLivesId, events);
          firePreventedPlayerDamageTriggers(state, p.id, dmgAmount, events);
          return;
        }
        if (rep.reflectedDamage) {
          applyReflectedDamageChain(rep.reflectedDamage);
        }
        if (rep.prevented || rep.finalAmount <= 0) {
          if (rep.prevented && dmgAmount > 0) {
            firePreventedPlayerDamageTriggers(state, p.id, dmgAmount, events);
          }
          return;
        }
        if (rep.redirectToCreatureId && state.cards[rep.redirectToCreatureId]?.zone === 'battlefield') {
          const redir = state.cards[rep.redirectToCreatureId];
          redir.damageMarked += rep.finalAmount;
          recordCreatureDamagedBySource(state, redir, stackItem.sourceInstanceId);
          if (deathtouch) setInternalTag(redir, 'deathtouch_damaged', '1');
          totalDealt += rep.finalAmount;
          fireSpiritLinkDamageTriggers(state, stackItem.sourceInstanceId, rep.finalAmount, events);
          handleNoncombatCreatureDamageHooks(state, redir, rep.finalAmount, events, {
            drawCards: drawCardsForPlayer,
            fireTrigger: fireTriggers,
          });
          events.push(`${stackItem.cardName}'s ${rep.finalAmount} damage to ${p.name} is redirected to ${redir.card.name}.`);
          return;
        }
        const lifeRep = applyLifeChangeReplacements(state, p.id, -rep.finalAmount);
        if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
          p.life += lifeRep.finalDelta;
          recordTurnLifeChange(state, p.id, lifeRep.finalDelta);
          if (lifeRep.finalDelta < 0) {
            fireTriggers(
              state,
              'lose_life',
              { actorPlayerId: p.id, xValue: Math.abs(lifeRep.finalDelta) },
              events
            );
          }
        }
        totalDealt += rep.finalAmount;
        events.push(`${stackItem.cardName} deals ${rep.finalAmount} damage to ${p.name}.`);
        fireSpiritLinkDamageTriggers(state, stackItem.sourceInstanceId, rep.finalAmount, events);
        fireSunDropletDamageTriggers(state, p.id, rep.finalAmount, events);
        recordNoncombatDamageToOpponent(state, controllerId, p.id, rep.finalAmount, events);
        applyNoMercyAndDissipationField(state, stackItem.sourceInstanceId, p.id, events);
      };

      const dmgLm = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
      const isDmgCreature = (c: CardInstance): boolean => {
        const ch = dmgLm?.[c.instanceId];
        return ch ? ch.isCreature : isActiveCreature(c, state.turnNumber);
      };
      const isDmgPlaneswalker = (c: CardInstance): boolean => {
        const ch = dmgLm?.[c.instanceId];
        return ch ? ch.isPlaneswalker : isActivePlaneswalker(c);
      };

      if (act.target === 'each_creature') {
        for (const id of [...state.zones.battlefield]) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && isDmgCreature(c)) {
            applyNonCombatCreatureDmg(c);
          }
        }
        events.push(`${stackItem.cardName} deals ${dmgAmount} damage to each creature.`);
      } else if (act.target === 'each_opponent') {
        const explicitOppId = getTargetPlayerIdFromRefs(state, stackItem.targets);
        if (
          stackItem.kind === 'triggered_ability' &&
          explicitOppId &&
          explicitOppId !== controllerId &&
          /\bto\s+that\s+player\b|\bto\s+them\b/i.test(stackItem.abilityText ?? '')
        ) {
          // Nekusar: deal damage ONLY to the opponent who actually drew!
          const opp = state.players.find((p) => p.id === explicitOppId && !p.eliminated);
          if (opp) applyNonCombatPlayerDmg(opp);
        } else {
          for (const p of state.players) {
            if (p.id !== controllerId && !p.eliminated) applyNonCombatPlayerDmg(p);
          }
        }
      } else if (act.target === 'each_player') {
        for (const p of state.players) {
          if (!p.eliminated) applyNonCombatPlayerDmg(p);
        }
      } else {
        const targetCard = getTargetPermanentFromRefs(state, stackItem.targets, controllerId, (c) =>
          act.target === 'any' ? isDmgCreature(c) || isDmgPlaneswalker(c) : isDmgCreature(c)
        );
        const explicitPlayerId = getTargetPlayerIdFromRefs(state, stackItem.targets);
        if (targetCard && act.target !== 'player') {
          if (isDmgPlaneswalker(targetCard)) {
            const rep = applyDamageReplacements(
              state,
              stackItem.sourceInstanceId,
              { kind: 'creature', id: targetCard.instanceId },
              dmgAmount,
              false,
              false,
              stackItem.card
            );
            if (rep.reflectedDamage) {
              applyReflectedDamageChain(rep.reflectedDamage);
            }
            if (rep.vigorTargetId && rep.vigorCounterCount && rep.vigorCounterCount > 0) {
              const vt = state.cards[rep.vigorTargetId];
              if (vt && vt.zone === 'battlefield') {
                const cRep = applyCounterReplacements(state, vt.instanceId, '+1/+1', rep.vigorCounterCount, 'effect');
                if (cRep.finalAmount > 0) {
                  vt.counters['+1/+1'] = (vt.counters['+1/+1'] ?? 0) + cRep.finalAmount;
                  fireTriggers(state, 'counters_put', { sourceInstanceId: vt.instanceId, actorPlayerId: vt.controllerId, counterType: '+1/+1' }, events);
                }
              }
            } else if (!rep.prevented && rep.finalAmount > 0) {
              if (rep.redirectToCreatureId && state.cards[rep.redirectToCreatureId]?.zone === 'battlefield') {
                const redir = state.cards[rep.redirectToCreatureId];
                redir.damageMarked += rep.finalAmount;
                recordCreatureDamagedBySource(state, redir, stackItem.sourceInstanceId);
                if (deathtouch) setInternalTag(redir, 'deathtouch_damaged', '1');
                totalDealt += rep.finalAmount;
                fireSpiritLinkDamageTriggers(state, stackItem.sourceInstanceId, rep.finalAmount, events);
                handleNoncombatCreatureDamageHooks(state, redir, rep.finalAmount, events, {
                  drawCards: drawCardsForPlayer,
                  fireTrigger: fireTriggers,
                });
              } else {
                const pwRes = damagePlaneswalker(
                  state,
                  targetCard.instanceId,
                  rep.finalAmount,
                  undefined,
                  (deadId, deadCtrl) =>
                    fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
                );
                events.push(...pwRes.events);
                totalDealt += rep.finalAmount;
                fireSpiritLinkDamageTriggers(state, stackItem.sourceInstanceId, rep.finalAmount, events);
              }
            }
          } else {
            applyNonCombatCreatureDmg(targetCard);
            events.push(`${stackItem.cardName} deals ${dmgAmount} damage to ${targetCard.card.name}.`);
          }
        } else if (explicitPlayerId && act.target !== 'creature') {
          const p = state.players.find((pl) => pl.id === explicitPlayerId);
          if (p) applyNonCombatPlayerDmg(p);
        } else if (
          act.target === 'creature'
            ? !stackItem.targets.some((t) => t.type === 'card')
            : stackItem.targets.length === 0
        ) {
          // Fallback for untargeted triggers (Underworld Dreams, Fate Unraveler, Razorkin Needlehead, Terror of the Peaks, Mayhem Devil)
          if (act.target === 'creature') {
            const dmgLayerMap = hasActiveLayerEffects(state)
              ? evaluateContinuousEffects(state, { battlefieldOnly: true })
              : null;
            const oppCreature = state.zones.battlefield
              .map((id) => state.cards[id])
              .find(
                (c) =>
                  c &&
                  !isPhasedOut(c) &&
                  c.controllerId !== controllerId &&
                  isDmgCreature(c) &&
                  canTargetPermanent(state, c.instanceId, controllerId, dmgLayerMap)
              );
            if (oppCreature) {
              applyNonCombatCreatureDmg(oppCreature);
              events.push(`${stackItem.cardName} deals ${dmgAmount} damage to ${oppCreature.card.name}.`);
            }
          } else {
            const opp = state.players.find((pl) => pl.id !== controllerId && !pl.eliminated);
            if (opp) applyNonCombatPlayerDmg(opp);
          }
        }
      }

      if (lifelink && totalDealt > 0) {
        const lifeRep = applyLifeChangeReplacements(state, controller.id, totalDealt);
        if (!lifeRep.blocked && lifeRep.finalDelta > 0) {
          controller.life += lifeRep.finalDelta;
          recordTurnLifeChange(state, controller.id, lifeRep.finalDelta);
          incrementPlayerTurnCounter(state, controller.id, 'life_gained_t', lifeRep.finalDelta);
          events.push(`${controller.name} gains ${lifeRep.finalDelta} life from Lifelink.`);
          fireTriggers(state, 'gain_life', { actorPlayerId: controller.id, xValue: lifeRep.finalDelta }, events);
        }
      }
      return undefined;
    }

    case 'destroy': {
      const destroyPerm = (perm: CardInstance) => {
        const kws = getEffectiveKeywords(state, perm.instanceId);
        if (hasKeyword(kws, 'indestructible')) {
          events.push(`${perm.card.name} is indestructible and cannot be destroyed.`);
          return;
        }
        if (
          tryApplyUmbraArmor(state, perm.instanceId, events, (deadId, deadCtrl, prevFace) =>
            fireTriggers(
              state,
              'dies',
              {
                sourceInstanceId: deadId,
                actorPlayerId: deadCtrl,
                previousActiveFaceIndex: prevFace,
                destroyedByPlayerId: controllerId,
              },
              events
            )
          )
        ) {
          return;
        }
        moveCardToZone(state, perm.instanceId, 'graveyard', {
          events,
          onDied: (deadId, deadCtrl, prevFace) =>
            fireTriggers(
              state,
              'dies',
              {
                sourceInstanceId: deadId,
                actorPlayerId: deadCtrl,
                previousActiveFaceIndex: prevFace,
                destroyedByPlayerId: controllerId,
              },
              events
            ),
        });
        events.push(`${perm.card.name} is destroyed.`);
      };

      const destroyBatchSimultaneously = (
        predicate: (c: CardInstance, lm: Record<string, ComputedCardCharacteristics> | null) => boolean
      ) => {
        // Snapshot all pre-wipe observers BEFORE moving anything to graveyard (CR 603.10a),
        // filtering out phased-out, face-down, and Layer 6 abilitiesRemoved permanents!
        const layerMap = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const preWipeObservers: Array<{ instanceId: string; controllerId: string; activeFaceIndex?: number }> = [];
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && !c.faceDown && !layerMap?.[id]?.abilitiesRemoved) {
            preWipeObservers.push({ instanceId: id, controllerId: c.controllerId, activeFaceIndex: c.activeFaceIndex });
          }
        }
        const dyingPerms = [...state.zones.battlefield]
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && !isPhasedOut(c) && predicate(c, layerMap)));

        const actuallyDied: Array<{
          instanceId: string;
          controllerId: string;
          abilitiesRemoved: boolean;
          previousActiveFaceIndex?: number;
        }> = [];
        // CR 702.89a: Evaluate Umbra Armor replacements on the ENTIRE simultaneous destruction set BEFORE
        // moving any destroyed Auras off the battlefield (so Planar Cleansing still saves the host even if
        // Felidar Umbra appears earlier in `battlefield[]`!).
        const destroyCandidates: CardInstance[] = [];
        for (const perm of dyingPerms) {
          const kws = getEffectiveKeywords(state, perm.instanceId, layerMap);
          if (hasKeyword(kws, 'indestructible')) {
            events.push(`${perm.card.name} is indestructible and cannot be destroyed.`);
            continue;
          }
          destroyCandidates.push(perm);
        }
        const umbraSavedHostIds = new Set<string>();
        for (const perm of destroyCandidates) {
          if (
            tryApplyUmbraArmor(
              state,
              perm.instanceId,
              events,
              (deadId, deadCtrl, prevFace) =>
                fireTriggers(
                  state,
                  'dies',
                  {
                    sourceInstanceId: deadId,
                    actorPlayerId: deadCtrl,
                    previousActiveFaceIndex: prevFace,
                    destroyedByPlayerId: controllerId,
                  },
                  events
                ),
              layerMap
            )
          ) {
            umbraSavedHostIds.add(perm.instanceId);
          }
        }
        for (const perm of destroyCandidates) {
          if (umbraSavedHostIds.has(perm.instanceId) || perm.zone !== 'battlefield') continue;
          const isTok = perm.isToken;
          const selfAbilitiesRemoved = Boolean(perm.faceDown || layerMap?.[perm.instanceId]?.abilitiesRemoved);
          moveCardToZone(state, perm.instanceId, 'graveyard', {
            events,
            onDied: (deadId, deadCtrl, prevFace) => {
              if (isTok) {
                // Tokens cease to exist right after moveCardToZone returns; fire with preWipeObservers immediately
                fireTriggers(
                  state,
                  'dies',
                  {
                    sourceInstanceId: deadId,
                    actorPlayerId: deadCtrl,
                    extraObservers: preWipeObservers,
                    simultaneousDiedIds: new Set([deadId]),
                    selfAbilitiesRemoved,
                    previousActiveFaceIndex: prevFace,
                    destroyedByPlayerId: controllerId,
                  },
                  events
                );
              } else {
                actuallyDied.push({
                  instanceId: deadId,
                  controllerId: deadCtrl,
                  abilitiesRemoved: selfAbilitiesRemoved,
                  previousActiveFaceIndex: prevFace,
                });
              }
            },
          });
          events.push(`${perm.card.name} is destroyed.`);
        }

        const simultaneousDiedIds = new Set(actuallyDied.map((d) => d.instanceId));
        for (const dead of actuallyDied) {
          fireTriggers(
            state,
            'dies',
            {
              sourceInstanceId: dead.instanceId,
              actorPlayerId: dead.controllerId,
              extraObservers: preWipeObservers,
              simultaneousDiedIds,
              selfAbilitiesRemoved: dead.abilitiesRemoved,
              previousActiveFaceIndex: dead.previousActiveFaceIndex,
              destroyedByPlayerId: controllerId,
            },
            events
          );
        }
      };

      if (act.target === 'all_creatures') {
        destroyBatchSimultaneously((c, lm) =>
          lm?.[c.instanceId] ? lm[c.instanceId].isCreature : isActiveCreature(c, state.turnNumber)
        );
      } else if (act.target === 'all_artifacts') {
        destroyBatchSimultaneously((c, lm) =>
          lm?.[c.instanceId] ? lm[c.instanceId].isArtifact : isArtifact(c.card)
        );
      } else if (act.target === 'all_enchantments') {
        destroyBatchSimultaneously((c, lm) =>
          lm?.[c.instanceId] ? lm[c.instanceId].isEnchantment : isEnchantment(c.card)
        );
      } else if (act.target === 'all_nonland_permanents') {
        destroyBatchSimultaneously((c, lm) =>
          lm?.[c.instanceId] ? !lm[c.instanceId].isLand : !isLand(c.card)
        );
      } else {
        const singleLm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const pred = (c: CardInstance) => {
          if (act.target === 'target_creature') {
            return singleLm?.[c.instanceId]
              ? singleLm[c.instanceId].isCreature
              : isActiveCreature(c, state.turnNumber);
          }
          if (act.target === 'target_artifact') {
            return singleLm?.[c.instanceId] ? singleLm[c.instanceId].isArtifact : isArtifact(c.card);
          }
          if (act.target === 'target_enchantment') {
            return singleLm?.[c.instanceId] ? singleLm[c.instanceId].isEnchantment : isEnchantment(c.card);
          }
          if (act.target === 'target_nonland_permanent') {
            return singleLm?.[c.instanceId] ? !singleLm[c.instanceId].isLand : !isLand(c.card);
          }
          return true;
        };
        let target = getTargetPermanentFromRefs(state, stackItem.targets, controllerId, pred);
        if (!target && !stackItem.targets.some((t) => t.type === 'card') && stackItem.kind === 'triggered_ability') {
          const oppCands = state.zones.battlefield
            .map((id) => state.cards[id])
            .filter(
              (c): c is CardInstance =>
                Boolean(
                  c &&
                    !isPhasedOut(c) &&
                    c.instanceId !== stackItem.sourceInstanceId &&
                    c.controllerId !== controllerId &&
                    pred(c) &&
                    canTargetPermanent(state, c.instanceId, controllerId)
                )
            )
            .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0));
          target = oppCands[0] ?? null;
        }
        if (target) destroyPerm(target);
      }
      return undefined;
    }

    case 'exile': {
      const exileLm = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
      if (act.target === 'all_creatures') {
        for (const id of [...state.zones.battlefield]) {
          const c = state.cards[id];
          const isCrea = c
            ? exileLm?.[id]
              ? exileLm[id].isCreature
              : isActiveCreature(c, state.turnNumber)
            : false;
          if (c && !isPhasedOut(c) && isCrea) moveCardToZone(state, id, 'exile', { events });
        }
      } else if (act.target === 'target_graveyard_card') {
        const ref = stackItem.targets.find((t) => t.type === 'card');
        if (ref && ref.type === 'card') {
          const c = state.cards[ref.instanceId];
          if (c && c.zone === 'graveyard') {
            moveCardToZone(state, c.instanceId, 'exile', { events });
          }
        } else if (stackItem.kind === 'triggered_ability') {
          // Untargeted ETB fallback (e.g. Soul-Guide Lantern): prefer highest-MV opponent graveyard card, then own graveyard card
          const oppGyCards = state.players
            .filter((p) => p.id !== controllerId && !p.eliminated)
            .flatMap((p) => state.zones.graveyards[p.id] ?? [])
            .map((id) => state.cards[id])
            .filter((c): c is CardInstance => Boolean(c && c.zone === 'graveyard'))
            .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0));
          const ownGyCards = (state.zones.graveyards[controllerId] ?? [])
            .map((id) => state.cards[id])
            .filter((c): c is CardInstance => Boolean(c && c.zone === 'graveyard'))
            .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0));
          const picked = oppGyCards[0] ?? ownGyCards[0];
          if (picked) {
            moveCardToZone(state, picked.instanceId, 'exile', { events });
          }
        }
      } else {
        const pred = (c: CardInstance) => {
          if (act.target === 'target_creature') {
            return exileLm?.[c.instanceId]
              ? exileLm[c.instanceId].isCreature
              : isActiveCreature(c, state.turnNumber);
          }
          if (act.target === 'target_nonland_permanent') {
            return exileLm?.[c.instanceId] ? !exileLm[c.instanceId].isLand : !isLand(c.card);
          }
          return true;
        };
        let target = getTargetPermanentFromRefs(state, stackItem.targets, controllerId, pred);
        if (!target && !stackItem.targets.some((t) => t.type === 'card') && stackItem.kind === 'triggered_ability') {
          const oppCands = state.zones.battlefield
            .map((id) => state.cards[id])
            .filter(
              (c): c is CardInstance =>
                Boolean(
                  c &&
                    !isPhasedOut(c) &&
                    c.instanceId !== stackItem.sourceInstanceId &&
                    c.controllerId !== controllerId &&
                    pred(c) &&
                    canTargetPermanent(state, c.instanceId, controllerId)
                )
            )
            .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0));
          target = oppCands[0] ?? null;
        }
        if (target) {
          const srcOracle = (state.cards[stackItem.sourceInstanceId]?.card.oracleText ?? stackItem.card?.oracleText ?? '').toLowerCase();
          const isUntilLtb =
            /until\s+[^.\n]*leaves\s+the\s+battlefield/.test(srcOracle) ||
            /leaves\s+the\s+battlefield,\s*return\s+the\s+exiled\s+card/.test(srcOracle);
          moveCardToZone(state, target.instanceId, 'exile', { events });
          if (isUntilLtb && target.zone === 'exile' && stackItem.sourceInstanceId) {
            setInternalTag(target, 'exiled_until_ltb', stackItem.sourceInstanceId);
          }
          events.push(`${target.card.name} is exiled.`);
        }
      }
      return undefined;
    }

    case 'bounce': {
      if (act.target === 'all_nonland_permanents_opponents') {
        for (const id of [...state.zones.battlefield]) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && c.controllerId !== controllerId && !isLand(c.card)) {
            moveCardToZone(state, id, 'hand', { events });
          }
        }
      } else {
        const bounceLm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const pred = (c: CardInstance) => {
          if (act.target === 'target_creature') {
            return bounceLm?.[c.instanceId]
              ? bounceLm[c.instanceId].isCreature
              : isActiveCreature(c, state.turnNumber);
          }
          if (act.target === 'target_nonland_permanent') {
            return bounceLm?.[c.instanceId] ? !bounceLm[c.instanceId].isLand : !isLand(c.card);
          }
          return true;
        };
        const target = getTargetPermanentFromRefs(state, stackItem.targets, controllerId, pred);
        if (target) {
          const wasFaceDown = Boolean(target.faceDown);
          moveCardToZone(state, target.instanceId, 'hand', { events });
          const targetLabel = wasFaceDown ? 'A face-down permanent' : target.card.name;
          events.push(`${targetLabel} returned to owner's hand.`);
        }
      }
      return undefined;
    }

    case 'counter_spell': {
      const stackRef = stackItem.targets.find((t) => t.type === 'stack');
      let targetIdx = -1;
      if (stackRef && stackRef.type === 'stack') {
        targetIdx = state.stack.findIndex((s) => s.id === stackRef.stackItemId);
      } else {
        for (let i = state.stack.length - 1; i >= 0; i--) {
          const item = state.stack[i];
          if (item.kind !== 'spell') continue;
          if (act.target === 'target_noncreature_spell' && isStackSpellCreature(state, item)) {
            continue;
          }
          targetIdx = i;
          break;
        }
      }

      if (targetIdx !== -1) {
        const countered = state.stack[targetIdx];
        if (
          act.target === 'target_noncreature_spell' &&
          isStackSpellCreature(state, countered)
        ) {
          return undefined;
        }
        if (countered.kind === 'spell' && isSpellUncounterable(state, countered)) {
          const msg = `${countered.cardName} cannot be countered.`;
          events.push(msg);
          appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: countered.cardName });
          return undefined;
        }
        const counteredCard = state.cards[countered.sourceInstanceId];
        state.stack.splice(targetIdx, 1);
        if (countered.kind === 'spell' && !countered.isCopy && counteredCard) {
          const counteredAftermath = getInternalTagValue(counteredCard, 'aftermath_cast') === '1';
          removeInternalTag(counteredCard, 'casting_adventure');
          removeInternalTag(counteredCard, 'aftermath_cast');
          counteredCard.activeFaceIndex = undefined;
          const exiledByFb =
            counteredAftermath || (flashbackExileHook ? flashbackExileHook(state, countered.sourceInstanceId, events) : false);
          if (counteredAftermath) {
            moveCardToZone(state, countered.sourceInstanceId, 'exile', { events });
          } else if (!exiledByFb) {
            moveCardToZone(state, countered.sourceInstanceId, 'graveyard', { events });
          }
        } else if (countered.kind === 'spell' && countered.isCopy && counteredCard?.isToken) {
          delete state.cards[countered.sourceInstanceId];
        }
        const msg = `${countered.cardName} is countered by ${stackItem.cardName}.`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: countered.cardName });
        if (countered.kind === 'spell') {
          fireTriggers(
            state,
            'cast_spell',
            {
              actorPlayerId: controllerId,
              counteredSpell: true,
              spellCard: counteredCard,
            },
            events
          );
        }
      }
      return undefined;
    }

    case 'add_mana': {
      const color = act.colors[0] ?? 'C';
      controller.manaPool[color] += act.amount;
      events.push(`${controller.name} adds ${act.amount} {${color}}.`);
      return undefined;
    }

    case 'ramp_basic_land': {
      rampBasicLandForPlayer(state, controllerId, act.count, act.tapped, act.toZone, events);
      return undefined;
    }

    case 'search_library': {
      const lib = state.zones.libraries[controllerId] ?? [];
      const matches = lib.filter((id) => {
        const inst = state.cards[id];
        if (!inst) return false;
        switch (act.filter) {
          case 'basic_land':
            return isBasicLand(inst.card);
          case 'land':
            return isLand(inst.card);
          case 'creature':
            return isCreature(inst.card);
          case 'instant_or_sorcery':
            return isInstant(inst.card) || isSorcery(inst.card);
          case 'artifact':
            return isArtifact(inst.card);
          case 'enchantment':
            return isEnchantment(inst.card);
          default:
            return true;
        }
      });

      if (matches.length === 0) {
        shufflePlayerLibrary(state, controllerId);
        return undefined;
      }

      const options = matches.slice(0, 60).map((id) => {
        const c = state.cards[id];
        return {
          id,
          label: c.card.name,
          description: c.card.typeLine,
          instanceId: id,
        };
      });

      const sourceCard = state.cards[stackItem.sourceInstanceId]?.card ?? stackItem.card;
      const oracleSaysReveal = Boolean(
        sourceCard?.oracleText && /\breveal\b/i.test(sourceCard.oracleText)
      );
      const revealTutoredCard = Boolean(act.reveal || oracleSaysReveal || act.filter !== 'any');

      state.pendingChoice = {
        id: `choice_tutor_${state.actionSequence}_${state.log.length}`,
        kind: 'tutor',
        playerId: controllerId,
        prompt: `${stackItem.cardName}: Choose a card from your library (${act.toZone}${act.tapped ? ' tapped' : ''}).`,
        sourceInstanceId: stackItem.sourceInstanceId,
        cardName: stackItem.cardName,
        minSelections: 0,
        maxSelections: 1,
        options,
        candidateInstanceIds: matches.slice(0, 60),
        revealTutoredCard,
      };
      return undefined;
    }

    case 'create_token': {
      const { finalCount, createdIds } = spawnTokensWithEtb(
        state,
        {
          controllerId,
          count: act.count,
          name: act.name,
          power: act.power,
          toughness: act.toughness,
          colors: act.colors,
          typeLine: act.typeLine,
          keywords: act.keywords,
          tapped: act.tapped,
        },
        events
      );
      for (const cid of createdIds) {
        recordStackAffectedId(stackItem, cid);
      }
      events.push(`${controller.name} creates ${finalCount} ${act.name} token(s).`);
      return undefined;
    }

    case 'add_counters': {
      const applyCountersToTarget = (c: CardInstance) => {
        const rep = applyCounterReplacements(
          state,
          c.instanceId,
          act.counterType,
          act.amount,
          'effect',
          { actingPlayerId: controllerId }
        );
        if (rep.finalAmount > 0) {
          c.counters[act.counterType] = (c.counters[act.counterType] ?? 0) + rep.finalAmount;
          fireTriggers(
            state,
            'counters_put',
            {
              sourceInstanceId: c.instanceId,
              actorPlayerId: controllerId,
              counterType: act.counterType,
              counterAmount: rep.finalAmount,
              xValue: rep.finalAmount,
            },
            events
          );
        }
      };
      if (act.target === 'all_own_creatures') {
        for (const id of [...state.zones.battlefield]) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)) {
            applyCountersToTarget(c);
          }
        }
      } else if (act.target === 'target_creature') {
        const ownOnlyCounter = /\btarget\s+creature\s+you\s+control\b/i.test(stackItem.abilityText ?? '');
        let target = getTargetPermanentFromRefs(
          state,
          stackItem.targets,
          controllerId,
          (c) => isCreature(c.card) && (!ownOnlyCounter || c.controllerId === controllerId)
        );
        if (!target && !stackItem.targets.some((t) => t.type === 'card') && stackItem.kind === 'triggered_ability') {
          const ctrLayerMap = hasActiveLayerEffects(state)
            ? evaluateContinuousEffects(state, { battlefieldOnly: true })
            : null;
          const isNegativeCounter = act.counterType.startsWith('-');
          const self = state.cards[stackItem.sourceInstanceId];
          if (isNegativeCounter) {
            // Negative counters (e.g. Skinrender -1/-1 counters): prefer opponent creature first, then other own, then self!
            const bfCreas = state.zones.battlefield
              .map((id) => state.cards[id])
              .filter(
                (c): c is CardInstance =>
                  Boolean(
                    c &&
                      !isPhasedOut(c) &&
                      isCreature(c.card) &&
                      canTargetPermanent(state, c.instanceId, controllerId, ctrLayerMap)
                  )
              );
            target =
              bfCreas.find((c) => c.controllerId !== controllerId) ??
              bfCreas.find((c) => c.instanceId !== stackItem.sourceInstanceId) ??
              bfCreas[0] ??
              null;
          } else if (
            self &&
            self.zone === 'battlefield' &&
            self.controllerId === controllerId &&
            isCreature(self.card) &&
            canTargetPermanent(state, self.instanceId, controllerId, ctrLayerMap)
          ) {
            target = self;
          } else {
            target =
              state.zones.battlefield
                .map((id) => state.cards[id])
                .find(
                  (c) =>
                    c &&
                    !isPhasedOut(c) &&
                    c.controllerId === controllerId &&
                    isCreature(c.card) &&
                    canTargetPermanent(state, c.instanceId, controllerId, ctrLayerMap)
                ) ?? null;
          }
        }
        if (target) {
          applyCountersToTarget(target);
        }
      } else {
        const self = state.cards[stackItem.sourceInstanceId];
        if (self && self.zone === 'battlefield') {
          applyCountersToTarget(self);
        }
      }
      return undefined;
    }

    case 'pump_until_eot': {
      const applyPump = (c: CardInstance) => {
        c.tempPowerMod += act.power;
        c.tempToughnessMod += act.toughness;
        if (act.keywords && act.keywords.length > 0) {
          c.tempGrantedKeywords = [...(c.tempGrantedKeywords ?? []), ...act.keywords];
          c.counters['__temp_kw_turn'] = state.turnNumber;
          c.counters['__temp_kw_seq'] = state.actionSequence;
        }
      };
      if (act.target === 'all_own_creatures') {
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)) applyPump(c);
        }
      } else if (act.target === 'target_creature') {
        const ownOnlyCounter = /\btarget\s+creature\s+you\s+control\b/i.test(stackItem.abilityText ?? '');
        let target = getTargetPermanentFromRefs(
          state,
          stackItem.targets,
          controllerId,
          (c) => isCreature(c.card) && (!ownOnlyCounter || c.controllerId === controllerId)
        );
        if (!target && !stackItem.targets.some((t) => t.type === 'card') && stackItem.kind === 'triggered_ability') {
          const pumpLayerMap = hasActiveLayerEffects(state)
            ? evaluateContinuousEffects(state, { battlefieldOnly: true })
            : null;
          target =
            state.zones.battlefield
              .map((id) => state.cards[id])
              .find(
                (c) =>
                  c &&
                  !isPhasedOut(c) &&
                  c.controllerId === controllerId &&
                  isCreature(c.card) &&
                  canTargetPermanent(state, c.instanceId, controllerId, pumpLayerMap)
              ) ?? null;
        }
        if (target) applyPump(target);
      } else {
        const self = state.cards[stackItem.sourceInstanceId];
        if (self && self.zone === 'battlefield') applyPump(self);
      }
      return undefined;
    }

    case 'scry': {
      const lib = state.zones.libraries[controllerId] ?? [];
      const topCards = lib.slice(0, Math.min(act.amount, lib.length));
      if (topCards.length > 0 && !state.pendingChoice) {
        const suffix = deferredDrawAmount > 0 ? `_draw${deferredDrawAmount}` : '';
        state.pendingChoice = {
          id: `choice_scry${suffix}_${state.actionSequence}_${state.log.length}`,
          kind: 'scry',
          playerId: controllerId,
          prompt: `Scry ${topCards.length}: Choose cards to put on the bottom of your library.`,
          sourceInstanceId: stackItem.sourceInstanceId,
          cardName: stackItem.cardName,
          minSelections: 0,
          maxSelections: topCards.length,
          options: topCards.map((id) => ({
            id,
            label: state.cards[id]?.card.name ?? 'Card',
            description: state.cards[id]?.card.typeLine,
            instanceId: id,
          })),
          candidateInstanceIds: topCards,
        };
      } else if (deferredDrawAmount > 0) {
        drawCardsForPlayer(state, controllerId, deferredDrawAmount, events);
      }
      return undefined;
    }

    case 'surveil': {
      const lib = state.zones.libraries[controllerId] ?? [];
      const topCards = lib.slice(0, Math.min(act.amount, lib.length));
      if (topCards.length > 0 && !state.pendingChoice) {
        const suffix = deferredDrawAmount > 0 ? `_draw${deferredDrawAmount}` : '';
        state.pendingChoice = {
          id: `choice_surveil${suffix}_${state.actionSequence}_${state.log.length}`,
          kind: 'scry',
          playerId: controllerId,
          prompt: `Surveil ${topCards.length}: Choose cards to put into your graveyard.`,
          sourceInstanceId: stackItem.sourceInstanceId,
          cardName: stackItem.cardName,
          minSelections: 0,
          maxSelections: topCards.length,
          options: topCards.map((id) => ({
            id,
            label: state.cards[id]?.card.name ?? 'Card',
            description: state.cards[id]?.card.typeLine,
            instanceId: id,
          })),
          candidateInstanceIds: topCards,
        };
      } else if (deferredDrawAmount > 0) {
        drawCardsForPlayer(state, controllerId, deferredDrawAmount, events);
      }
      return undefined;
    }

    case 'mill': {
      const fallbackOpp =
        state.players.find((o) => o.id !== controllerId && !o.eliminated)?.id ?? controllerId;
      const targetPlayers =
        act.target === 'each_opponent'
          ? state.players.filter((p) => p.id !== controllerId && !p.eliminated)
          : act.target === 'target_player'
          ? state.players.filter(
              (p) => p.id === (getTargetPlayerIdFromRefs(state, stackItem.targets) ?? fallbackOpp)
            )
          : [controller];
      for (const p of targetPlayers) {
        const lib = state.zones.libraries[p.id] ?? [];
        const n = Math.min(act.amount, lib.length);
        for (let i = 0; i < n; i++) {
          const topId = state.zones.libraries[p.id][0];
          if (topId) moveCardToZone(state, topId, 'graveyard', { events });
        }
        events.push(`${p.name} mills ${n} card(s).`);
      }
      return undefined;
    }

    case 'discard': {
      const fallbackOpp =
        state.players.find((o) => o.id !== controllerId && !o.eliminated)?.id ?? controllerId;
      const targetPlayers =
        act.target === 'each_opponent'
          ? state.players.filter((p) => p.id !== controllerId && !p.eliminated)
          : act.target === 'target_player'
          ? state.players.filter(
              (p) => p.id === (getTargetPlayerIdFromRefs(state, stackItem.targets) ?? fallbackOpp)
            )
          : [controller];
      for (const p of targetPlayers) {
        const hand = state.zones.hands[p.id] ?? [];
        const n = Math.min(act.amount, hand.length);
        for (let i = 0; i < n; i++) {
          const discardId = hand[hand.length - 1];
          if (discardId) {
            moveCardToZone(state, discardId, 'graveyard', { events });
            fireTriggers(state, 'discard', { sourceInstanceId: discardId, actorPlayerId: p.id }, events);
          }
        }
        if (n > 0) events.push(`${p.name} discards ${n} card(s).`);
      }
      return undefined;
    }

    case 'reanimate': {
      const pools =
        act.target === 'own_graveyard_creature'
          ? [controllerId]
          : state.players.map((p) => p.id);
      let chosenId: string | undefined;
      const explicitRef = stackItem.targets.find((t) => t.type === 'card');
      if (explicitRef && explicitRef.type === 'card') {
        const c = state.cards[explicitRef.instanceId];
        if (
          c &&
          c.zone === 'graveyard' &&
          isCreature(c.card) &&
          (act.target !== 'own_graveyard_creature' || c.ownerId === controllerId)
        ) {
          chosenId = c.instanceId;
        }
      }
      if (!chosenId) {
        for (const pid of pools) {
          const gy = state.zones.graveyards[pid] ?? [];
          const found = [...gy].reverse().find((id) => {
            const c = state.cards[id];
            return c && isCreature(c.card);
          });
          if (found) {
            chosenId = found;
            break;
          }
        }
      }
      if (chosenId) {
        moveCardToZone(state, chosenId, 'battlefield', {
          toOwnerId: controllerId,
          tapped: act.tapped,
          events,
          onEnteredBattlefield: (enteredId) =>
            fireTriggers(state, 'etb', { sourceInstanceId: enteredId }, events),
        });
      }
      return undefined;
    }

    case 'tap_or_untap': {
      let target =
        act.target === 'self'
          ? state.cards[stackItem.sourceInstanceId]
          : getTargetPermanentFromRefs(state, stackItem.targets, controllerId, (c) =>
              act.target === 'target_creature' ? isCreature(c.card) : true
            );
      // Triggered tap/untap abilities (e.g. Mirran Spy) push with `targets: []`; pick a legal permanent whose tap state will change!
      if (
        !target &&
        act.target !== 'self' &&
        !stackItem.targets.some((t) => t.type === 'card') &&
        stackItem.kind === 'triggered_ability'
      ) {
        const tapLm = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const tapBatch = {};
        const wantTapped = act.mode === 'tap';
        const candidates = state.zones.battlefield
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => {
            if (!c || c.zone !== 'battlefield' || isPhasedOut(c)) return false;
            if (act.target === 'target_creature') {
              const isCrea = tapLm?.[c.instanceId]
                ? tapLm[c.instanceId].isCreature
                : isActiveCreature(c, state.turnNumber);
              if (!isCrea) return false;
            }
            return canTargetPermanent(state, c.instanceId, controllerId, tapLm, tapBatch);
          });
        if (wantTapped) {
          target =
            candidates.find((c) => c.controllerId !== controllerId && !c.tapped) ??
            candidates.find((c) => c.controllerId !== controllerId) ??
            null;
        } else {
          const isOptionalUntap = /\byou\s+may\b/i.test(stackItem.abilityText ?? '');
          target =
            candidates.find((c) => c.controllerId === controllerId && c.tapped) ??
            candidates.find((c) => c.controllerId === controllerId) ??
            (isOptionalUntap ? null : candidates.find((c) => c.tapped) ?? null);
        }
      }
      if (target && target.zone === 'battlefield') {
        const wantTapped = act.mode === 'tap';
        const changed = target.tapped !== wantTapped;
        const wasUntappedCreature =
          wantTapped &&
          !target.tapped &&
          isActiveCreature(target, state.turnNumber);
        target.tapped = wantTapped;
        const msg = changed
          ? `${stackItem.cardName} ${wantTapped ? 'taps' : 'untaps'} ${target.card.name}.`
          : `${target.card.name} is already ${wantTapped ? 'tapped' : 'untapped'}.`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: target.card.name });
        if (wasUntappedCreature) {
          fireTapOpponentCreatureTriggers(state, controllerId, target.instanceId, events);
        }
        if (!wantTapped && changed) {
          pushKeyToTheCityUntapTrigger(state, target);
        }
      }
      return undefined;
    }

    case 'sacrifice': {
      const fallbackOpp =
        state.players.find((o) => o.id !== controllerId && !o.eliminated)?.id ?? controllerId;
      const targetPlayers =
        act.target === 'each_opponent'
          ? state.players.filter((p) => p.id !== controllerId && !p.eliminated)
          : act.target === 'target_player'
          ? state.players.filter(
              (p) => p.id === (getTargetPlayerIdFromRefs(state, stackItem.targets) ?? fallbackOpp)
            )
          : [controller];
      const sacLm = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
      for (const p of targetPlayers) {
        let sacCount = 0;
        for (const id of [...state.zones.battlefield]) {
          if (sacCount >= act.count) break;
          const c = state.cards[id];
          if (!c || isPhasedOut(c) || c.controllerId !== p.id) continue;
          // Hithlain Rope: "Hithlain Rope can't be sacrificed."
          if (
            !c.faceDown &&
            !sacLm?.[id]?.abilitiesRemoved &&
            (sacLm?.[id]?.activeName ?? c.card.name).trim().toLowerCase() === 'hithlain rope'
          ) {
            continue;
          }
          const cChars = sacLm?.[id];
          const isCrea = cChars ? cChars.isCreature : isActiveCreature(c, state.turnNumber);
          const isArt = cChars ? cChars.isArtifact : isArtifact(c.card);
          const isLnd = cChars ? cChars.isLand : isLand(c.card);
          const matches =
            act.cardType === 'permanent' ||
            (act.cardType === 'creature' && isCrea) ||
            (act.cardType === 'artifact' && isArt) ||
            (act.cardType === 'land' && isLnd);
          if (matches) {
            moveCardToZone(state, id, 'graveyard', {
              events,
              onDied: (deadId, deadCtrl, prevFace) =>
                fireTriggers(
                  state,
                  'dies',
                  { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace },
                  events
                ),
            });
            fireTriggers(state, 'sacrifice', { sourceInstanceId: id, actorPlayerId: p.id }, events);
            sacCount++;
          }
        }
      }
      return undefined;
    }

    case 'equip': {
      const equipment = state.cards[stackItem.sourceInstanceId];
      if (!equipment || equipment.zone !== 'battlefield') return undefined;
      const eqLm = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
      const targetCreature = getTargetPermanentFromRefs(
        state,
        stackItem.targets,
        controllerId,
        (c) =>
          (eqLm?.[c.instanceId] ? eqLm[c.instanceId].isCreature : isActiveCreature(c, state.turnNumber)) &&
          c.controllerId === controllerId
      );
      if (targetCreature) {
        equipment.attachedTo = targetCreature.instanceId;
        setInternalTag(equipment, 'attached_turn', String(state.turnNumber));
        setInternalTag(equipment, 'attached_seq', String(state.actionSequence));
        events.push(`${equipment.card.name} attaches to ${targetCreature.card.name}.`);
      }
      return undefined;
    }

    case 'manual_fallback': {
      return {
        instanceId: stackItem.sourceInstanceId,
        cardName: stackItem.cardName,
        oracleText: act.oracleText,
        reason: `Manual Tabletop Assist suggested for ${stackItem.cardName}.`,
      };
    }

    case 'static_anthem':
      return undefined;

    case 'extra_land_drop': {
      const anchor = getPlayerAnchorCard(state, controllerId);
      if (anchor && act.amount > 0) {
        const key = `extra_land_drops_t${state.turnNumber}`;
        const prev = parseInt(getInternalTagValue(anchor, key) ?? '0', 10) || 0;
        setInternalTag(anchor, key, String(prev + act.amount));
        events.push(
          `${state.players.find((p) => p.id === controllerId)?.name ?? controllerId} may play ${act.amount} additional land(s) this turn.`
        );
      }
      return undefined;
    }
  }
}

/** Check whether at least one explicit target on `stackItem` is still legal on resolution (CR 608.2b). */
function hasAnyLegalTargetOnResolution(
  state: GameState,
  stackItem: StackItem,
  effects: CompiledCardEffect[]
): boolean {
  if (stackItem.targets.length === 0) return true;
  const reqKind = itemCardForTargetKind(state, stackItem, effects);
  // CR 115.10a / 608.2b: Untargeted triggered abilities (whose text never says "target", e.g. Ratadrabik,
  // Miirym, Gonti, Kediss — where `targets` carries triggering-object LKI/context) NEVER fizzle!
  if (stackItem.kind === 'triggered_ability') {
    const explicitlyTargets = effects.some((e) => /\btarget\b/i.test(e.description ?? ''));
    if (!explicitlyTargets) return true;
  }
  let resLayerMap: Record<string, ComputedCardCharacteristics> | null | undefined;
  const getResLayerMap = () => {
    if (resLayerMap === undefined) {
      resLayerMap =
        hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
    }
    return resLayerMap;
  };
  const isAdvSpell = isStackSpellAdventure(state, stackItem);
  const isAngelSerenityEtb = effects.some((e) =>
    e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'f2:angel_of_serenity_etb')
  );
  const isPettyTheft = effects.some((e) =>
    e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'f2:petty_theft')
  );
  const isGyInstSorcSpell = effects.some((e) =>
    e.actions.some((a) => a.type === 'scripted_handler' && (a.scriptId === 'f2:bubble_up' || a.scriptId === 'f2:surge_to_victory'))
  );
  const srcCardInstForProt: CardInstance | undefined =
    state.cards[stackItem.sourceInstanceId] ??
    (stackItem.card
      ? ({
          instanceId: stackItem.sourceInstanceId || stackItem.id,
          card: stackItem.card,
          ownerId: stackItem.controllerId,
          controllerId: stackItem.controllerId,
          zone: 'stack',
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
          automationTier: stackItem.automationTier,
          grantedKeywords: [],
          tempGrantedKeywords: [],
          faceDown: false,
        } as CardInstance)
      : undefined);
  for (const ref of stackItem.targets) {
    if (ref.type === 'player') {
      if (
        state.players.some((p) => p.id === ref.playerId && !p.eliminated) &&
        canTargetPlayer(state, ref.playerId, stackItem.controllerId, getResLayerMap())
      ) {
        return true;
      }
    } else if (ref.type === 'stack') {
      const sItem = state.stack.find((s) => s.id === ref.stackItemId);
      if (sItem) {
        if (reqKind === 'spell_or_ability') return true;
        const targetsLoyaltyAbility = effects.some((e) =>
          e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:counter:loyalty_ability')
        );
        if (targetsLoyaltyAbility) {
          const srcCard = sItem.card ?? state.cards[sItem.sourceInstanceId]?.card;
          if (sItem.kind === 'activated_ability' && srcCard && isPlaneswalker(srcCard)) {
            return true;
          }
          continue;
        }
        const targetsAnyAbility = effects.some((e) =>
          e.actions.some(
            (a) =>
              a.type === 'scripted_handler' &&
              (a.scriptId === 'v4:counter:ability' || a.scriptId.startsWith('counter_ability:'))
          )
        );
        if (targetsAnyAbility) {
          if (sItem.kind !== 'spell') return true;
          continue;
        }
        if (sItem.kind !== 'spell') continue;
        if (reqKind === 'noncreature_spell' && isStackSpellCreature(state, sItem)) continue;
        if (reqKind === 'sorcery_spell' && !isStackSpellSorcery(state, sItem)) continue;
        if (reqKind === 'instant_spell' && !isStackSpellInstant(state, sItem)) continue;
        return true;
      }
    } else if (ref.type === 'card') {
      const card = state.cards[ref.instanceId];
      if (!card) continue;
      if (isAngelSerenityEtb && card.zone === 'graveyard' && isCreature(card.card)) {
        return true;
      }
      if (
        reqKind === 'graveyard_card' ||
        reqKind === 'own_graveyard_creature' ||
        reqKind === 'any_graveyard_creature'
      ) {
        if (card.zone !== 'graveyard') continue;
        if (isGyInstSorcSpell && (card.ownerId !== stackItem.controllerId || (!isInstant(card.card) && !isSorcery(card.card)))) {
          continue;
        }
        if (reqKind === 'own_graveyard_creature' && (card.ownerId !== stackItem.controllerId || !isCreature(card.card))) {
          continue;
        }
        if (reqKind === 'any_graveyard_creature' && !isCreature(card.card)) continue;
        return true;
      }
      const lmForCard = getResLayerMap();
      if (!canTargetPermanent(state, ref.instanceId, stackItem.controllerId, lmForCard)) continue;
      // CR 702.16b: Protection from instants / sorceries / multicolored / creatures / colors fizzles BOTH spells AND abilities on resolution!
      if (sourceBlockedByTargetProtection(state, srcCardInstForProt, ref.instanceId, lmForCard)) {
        continue;
      }
      if (stackItem.kind === 'spell' && stackItem.card && isAdvSpell) {
        const tgtKws = getEffectiveKeywords(state, ref.instanceId, lmForCard);
        if (
          (isStackSpellInstant(state, stackItem) && hasKeyword(tgtKws, 'protection from instants')) ||
          (isStackSpellSorcery(state, stackItem) && hasKeyword(tgtKws, 'protection from sorceries'))
        ) {
          continue;
        }
      }
      if (isPettyTheft && card.controllerId === stackItem.controllerId) continue;
      const chars = lmForCard?.[card.instanceId];
      const isCrea = chars ? chars.isCreature : isActiveCreature(card, state.turnNumber);
      const isArt = chars ? chars.isArtifact : isArtifact(card.card);
      const isEnch = chars ? chars.isEnchantment : isEnchantment(card.card);
      const isLnd = chars ? chars.isLand : isLand(card.card);
      const isPw = chars ? chars.isPlaneswalker : isActivePlaneswalker(card);
      const isVeh = chars
        ? chars.subtypes.some((s) => s.toLowerCase() === 'vehicle')
        : getActiveFaceTypeLine(card).toLowerCase().includes('vehicle');
      if (reqKind === 'creature' && !isCrea) continue;
      if (reqKind === 'own_creature' && (!isCrea || card.controllerId !== stackItem.controllerId)) continue;
      if (reqKind === 'own_planeswalker' && (!isPw || card.controllerId !== stackItem.controllerId)) continue;
      if (reqKind === 'opponent_creature' && (!isCrea || card.controllerId === stackItem.controllerId)) continue;
      if (reqKind === 'artifact' && !isArt) continue;
      if (reqKind === 'enchantment' && !isEnch) continue;
      if (reqKind === 'artifact_or_enchantment' && !isArt && !isEnch) continue;
      if (reqKind === 'land' && !isLnd) continue;
      if (reqKind === 'own_land' && (!isLnd || card.controllerId !== stackItem.controllerId)) continue;
      if (reqKind === 'forest') {
        const isForest = chars
          ? chars.subtypes.some((s) => s.toLowerCase() === 'forest')
          : card.card.typeLine.toLowerCase().includes('forest');
        if (!isForest) continue;
      }
      if (reqKind === 'own_permanent' && card.controllerId !== stackItem.controllerId) continue;
      if (reqKind === 'nonland_permanent' && isLnd) continue;
      if (reqKind === 'vehicle' && !isVeh) continue;
      if (reqKind === 'creature_or_vehicle' && !isCrea && !isVeh) continue;
      if (reqKind === 'creature_or_planeswalker' && !isCrea && !isPw) continue;
      if (reqKind === 'creature_land_or_planeswalker' && !isCrea && !isLnd && !isPw) continue;
      if (reqKind === 'any' && !isCrea && !isPw) continue;
      return true;
    }
  }
  return false;
}

function itemCardForTargetKind(
  state: GameState,
  stackItem: StackItem,
  effects: CompiledCardEffect[]
): RequiredTargetKind | null {
  const includeTriggered = stackItem.kind === 'triggered_ability';
  const includeActivated = stackItem.kind === 'activated_ability';
  if (stackItem.card && stackItem.kind === 'spell') {
    const isAdvCast = isStackSpellAdventure(state, stackItem);
    return getRequiredTargetKindForCard(stackItem.card, effects, includeTriggered, includeActivated, isAdvCast);
  }
  return getRequiredTargetKind(effects, includeTriggered, includeActivated);
}

/**
 * Resolve the top item of `state.stack` (LIFO), executing permanent entry or spell/ability effects,
 * moving instants/sorceries to graveyard, and running State-Based Actions.
 */
export function resolveTopOfStack(state: GameState): EffectExecutionResult {
  const events: string[] = [];
  let manualAssistNeeded: EffectExecutionResult['manualAssistNeeded'];

  const item = state.stack.pop();
  if (!item) return { events };

  const cardInst = state.cards[item.sourceInstanceId];
  // Only real physical spells (`!item.isCopy`) OR CR 707.10f synthetic token permanent-spell copies enter the physical-card
  // resolution path; non-permanent spell copies (e.g. Unbound Flourishing / Storm / copy effects) MUST NEVER move the
  // original card off the stack into a graveyard while the original StackItem is still resolving underneath!
  const isRealSpellCard = item.kind === 'spell' && !item.isCopy && Boolean(cardInst);
  const isSyntheticPermSpellCopy =
    item.kind === 'spell' &&
    Boolean(item.isCopy) &&
    Boolean(cardInst && cardInst.isToken && isPermanentCard(cardInst.card));

  if ((isRealSpellCard || isSyntheticPermSpellCopy) && cardInst) {
    const isCastingAdventure = getInternalTagValue(cardInst, 'casting_adventure') === '1';
    const isAftermathCast = getInternalTagValue(cardInst, 'aftermath_cast') === '1';
    if (isPermanentCard(cardInst.card) && !isCastingAdventure) {
      // CR 303.4g / 608.2b: Aura spells with an illegal or missing target fizzle straight to graveyard WITHOUT entering battlefield or firing ETB!
      // Graveyard-reanimation Auras ("Enchant creature card in a graveyard": Animate Dead / Dance of the Dead / Necromancy)
      // target a graveyard creature card and attach via their ETB trigger rather than a battlefield host.
      let auraTarget: CardInstance | null = null;
      const auraNameLower = cardInst.card.name.trim().toLowerCase();
      const isGraveyardReanimationAura =
        isAura(cardInst.card) &&
        (auraNameLower === 'animate dead' ||
          auraNameLower === 'dance of the dead' ||
          auraNameLower === 'necromancy' ||
          /enchant\s+creature\s+card\s+in\s+a\s+graveyard/i.test(cardInst.card.oracleText ?? ''));
      const isPlayerAura =
        isAura(cardInst.card) &&
        !isGraveyardReanimationAura &&
        (/enchant\s+(?:target\s+)?(?:player|opponent)\b/i.test(cardInst.card.oracleText ?? '') ||
          (cardInst.card.typeLine.toLowerCase().includes('curse') &&
            !/enchant\s+(?:a\s+)?(?:creature|land|artifact|enchantment|permanent|planeswalker)/i.test(
              cardInst.card.oracleText ?? ''
            )));
      if (isPlayerAura) {
        const playerRef = item.targets.find((ref): ref is { type: 'player'; playerId: string } => {
          if (ref.type !== 'player') return false;
          return (
            state.players.some((p) => p.id === ref.playerId && !p.eliminated) &&
            canTargetPlayer(state, ref.playerId, item.controllerId)
          );
        });
        if (!playerRef) {
          moveCardToZone(state, cardInst.instanceId, 'graveyard', { events });
          const msg = `${cardInst.card.name} fizzles (no legal target player) and is put into its owner's graveyard.`;
          events.push(msg);
          appendLog(state, 'cast', msg, {
            actorPlayerId: item.controllerId,
            cardName: cardInst.card.name,
            instanceId: cardInst.instanceId,
          });
          runStateBasedActions(state, events, (deadId, deadCtrl) =>
            fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
          );
          return { events };
        }
        cardInst.attachedTo = playerRef.playerId;
        setInternalTag(cardInst, 'enchanted_player', playerRef.playerId);
        setInternalTag(cardInst, 'attached_turn', String(state.turnNumber));
        setInternalTag(cardInst, 'attached_seq', String(state.actionSequence));
      } else if (isAura(cardInst.card) && !isGraveyardReanimationAura) {
        // Set controller BEFORE host check so "Enchant creature you control" checks against caster!
        cardInst.controllerId = item.controllerId;
        const auraLayerMap = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        auraTarget = getTargetPermanentFromRefs(state, item.targets, item.controllerId, (host) =>
          isLegalAuraHost(
            cardInst,
            host,
            auraLayerMap,
            state.turnNumber,
            getEffectiveKeywords(state, host.instanceId, auraLayerMap),
            state
          )
        );
        if (!auraTarget) {
          moveCardToZone(state, cardInst.instanceId, 'graveyard', { events });
          const msg = `${cardInst.card.name} fizzles (no legal target) and is put into its owner's graveyard.`;
          events.push(msg);
          appendLog(state, 'cast', msg, {
            actorPlayerId: item.controllerId,
            cardName: cardInst.card.name,
            instanceId: cardInst.instanceId,
          });
          runStateBasedActions(state, events, (deadId, deadCtrl) =>
            fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
          );
          return { events };
        }
        // CR 303.4f & 613.7d: Attach Aura BEFORE entering battlefield / firing ETB triggers and stamp attachment timestamp!
        cardInst.attachedTo = auraTarget.instanceId;
        setInternalTag(cardInst, 'attached_turn', String(state.turnNumber));
        setInternalTag(cardInst, 'attached_seq', String(state.actionSequence));
      } else if (isGraveyardReanimationAura && item.targets.length > 0) {
        // CR 608.2b: If an explicit graveyard creature target left the graveyard before resolution, fizzle cleanly
        const hasLegalGyTarget = item.targets.some((ref) => {
          if (ref.type !== 'card') return false;
          const targetCard = state.cards[ref.instanceId];
          return Boolean(targetCard && targetCard.zone === 'graveyard' && isCreature(targetCard.card));
        });
        if (!hasLegalGyTarget) {
          moveCardToZone(state, cardInst.instanceId, 'graveyard', { events });
          const msg = `${cardInst.card.name} fizzles (target left graveyard) and is put into its owner's graveyard.`;
          events.push(msg);
          appendLog(state, 'cast', msg, {
            actorPlayerId: item.controllerId,
            cardName: cardInst.card.name,
            instanceId: cardInst.instanceId,
          });
          runStateBasedActions(state, events, (deadId, deadCtrl) =>
            fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
          );
          return { events };
        }
      }

      const oracleText = cardInst.card.oracleText ?? '';
      // Set controller BEFORE evaluating CR 614.12 enters-tapped replacements (Blind Obedience, Kismet, Blood Moon)
      // CR 603.2: Amulet of Vigor is a triggered ability (not a replacement), so the permanent STILL enters tapped
      // and Amulet of Vigor's ETB trigger puts an untap trigger on the stack!
      cardInst.controllerId = item.controllerId;
      const tappedEval = evaluateEnteredTapped(state, cardInst.instanceId);
      const entersTapped = tappedEval.entersTapped;

      // Apply Control Magic / "You control enchanted creature/permanent" as Aura enters
      if (auraTarget) {
        const isControlAura =
          cardInst.card.name.toLowerCase() === 'control magic' ||
          /you control enchanted (?:creature|permanent)/i.test(oracleText);
        if (isControlAura) {
          const prevCtrl = auraTarget.controllerId;
          auraTarget.controllerId = item.controllerId;
          if (isCreature(auraTarget.card)) {
            auraTarget.summoningSick = true;
          }
          if (prevCtrl !== item.controllerId) {
            removePermanentFromCombat(state, auraTarget.instanceId);
          }
          const controllerName =
            state.players.find((p) => p.id === item.controllerId)?.name ?? item.controllerId;
          const stealMsg = `${controllerName} gained control of ${auraTarget.card.name}.`;
          events.push(stealMsg);
          appendLog(state, 'ability', stealMsg, {
            actorPlayerId: item.controllerId,
            cardName: auraTarget.card.name,
            instanceId: auraTarget.instanceId,
          });
        }
      }

      const isGyReanimateAura =
        isAura(cardInst.card) &&
        (/enchant\s+creature\s+card\s+in\s+(?:a|any|your)\s+graveyard/i.test(oracleText) ||
          cardInst.card.name.trim().toLowerCase() === 'animate dead' ||
          cardInst.card.name.trim().toLowerCase() === 'dance of the dead' ||
          cardInst.card.name.trim().toLowerCase() === 'necromancy');

      const castManaSpentRaw = getInternalTagValue(cardInst, 'cast_mana_spent');
      const castManaSpentForEtb =
        castManaSpentRaw !== null && !Number.isNaN(parseInt(castManaSpentRaw, 10))
          ? parseInt(castManaSpentRaw, 10)
          : undefined;

      moveCardToZone(state, cardInst.instanceId, 'battlefield', {
        toOwnerId: item.controllerId,
        tapped: entersTapped,
        xValue: item.xValue,
        events,
        onEnteredBattlefield: (enteredId) => {
          // CR 707.5: As-it-enters clone replacement (Glasspool Mimic, Mirror Image, Clever Impersonator,
          // Phyrexian Metamorph, Phantasmal Image, Sakashima of a Thousand Faces, Sakashima the Impostor,
          // Spark Double, Sculpting Steel, Mirrormade, Mockingbird, Vesuvan Doppelganger, Progenitor Mimic,
          // Mirrorhall Mimic) — non-destructive, zone-resettable, runs BEFORE SBA so 0/0 clones survive!
          const enteredNameLow = cardInst.card.name.trim().toLowerCase();
          const CLONE_RULES: Record<
            string,
            {
              ownOnly: boolean;
              oppOnly?: boolean;
              allowCreature: boolean;
              allowArtifact: boolean;
              allowEnchantment: boolean;
              allowPlaneswalker: boolean;
              allowAnyNonland: boolean;
              allowAnyPermanent?: boolean;
              enteredThisTurnOnly?: boolean;
              excludeAura?: boolean;
              mvCapByManaSpent?: boolean;
              extraType?: 'artifact' | 'illusion' | 'bird' | 'spirit';
              extraSubtypes?: string[];
              extraKw?: string;
              nonLegendary?: boolean;
              keepOwnName?: boolean;
              forceLegendary?: boolean;
              extraPlus1OrLoyalty?: boolean;
            }
          > = {
            'glasspool mimic': { ownOnly: true, allowCreature: true, allowArtifact: false, allowEnchantment: false, allowPlaneswalker: false, allowAnyNonland: false, extraSubtypes: ['Shapeshifter', 'Rogue'] },
            'glasspool mimic // glasspool shore': { ownOnly: true, allowCreature: true, allowArtifact: false, allowEnchantment: false, allowPlaneswalker: false, allowAnyNonland: false, extraSubtypes: ['Shapeshifter', 'Rogue'] },
            'malleable impostor': { ownOnly: false, oppOnly: true, allowCreature: true, allowArtifact: false, allowEnchantment: false, allowPlaneswalker: false, allowAnyNonland: false, extraSubtypes: ['Faerie', 'Shapeshifter'], extraKw: 'Flying' },
            'mirror image': { ownOnly: true, allowCreature: true, allowArtifact: false, allowEnchantment: false, allowPlaneswalker: false, allowAnyNonland: false },
            'sakashima of a thousand faces': { ownOnly: true, allowCreature: true, allowArtifact: false, allowEnchantment: false, allowPlaneswalker: false, allowAnyNonland: false },
            'sakashima the impostor': { ownOnly: false, allowCreature: true, allowArtifact: false, allowEnchantment: false, allowPlaneswalker: false, allowAnyNonland: false, keepOwnName: true, forceLegendary: true },
            'spark double': { ownOnly: true, allowCreature: true, allowArtifact: false, allowEnchantment: false, allowPlaneswalker: true, allowAnyNonland: false, nonLegendary: true, extraPlus1OrLoyalty: true },
            'phantasmal image': { ownOnly: false, allowCreature: true, allowArtifact: false, allowEnchantment: false, allowPlaneswalker: false, allowAnyNonland: false, extraType: 'illusion' },
            'phyrexian metamorph': { ownOnly: false, allowCreature: true, allowArtifact: true, allowEnchantment: false, allowPlaneswalker: false, allowAnyNonland: false, extraType: 'artifact' },
            'clever impersonator': { ownOnly: false, allowCreature: true, allowArtifact: true, allowEnchantment: true, allowPlaneswalker: true, allowAnyNonland: true, excludeAura: true },
            'sculpting steel': { ownOnly: false, allowCreature: false, allowArtifact: true, allowEnchantment: false, allowPlaneswalker: false, allowAnyNonland: false },
            'mirrormade': { ownOnly: false, allowCreature: false, allowArtifact: true, allowEnchantment: true, allowPlaneswalker: false, allowAnyNonland: false },
            'mockingbird': { ownOnly: false, allowCreature: true, allowArtifact: false, allowEnchantment: false, allowPlaneswalker: false, allowAnyNonland: false, mvCapByManaSpent: true, extraType: 'bird', extraKw: 'Flying' },
            'vesuvan doppelganger': { ownOnly: false, allowCreature: true, allowArtifact: false, allowEnchantment: false, allowPlaneswalker: false, allowAnyNonland: false },
            'progenitor mimic': { ownOnly: false, allowCreature: true, allowArtifact: false, allowEnchantment: false, allowPlaneswalker: false, allowAnyNonland: false },
            'mirrorhall mimic': { ownOnly: false, allowCreature: true, allowArtifact: false, allowEnchantment: false, allowPlaneswalker: false, allowAnyNonland: false, extraType: 'spirit' },
            'mirrorhall mimic // ghastly mimicry': { ownOnly: false, allowCreature: true, allowArtifact: false, allowEnchantment: false, allowPlaneswalker: false, allowAnyNonland: false, extraType: 'spirit' },
            'stunt double': { ownOnly: false, allowCreature: true, allowArtifact: false, allowEnchantment: false, allowPlaneswalker: false, allowAnyNonland: false },
            "sakashima's protege": { ownOnly: false, allowCreature: true, allowArtifact: true, allowEnchantment: true, allowPlaneswalker: true, allowAnyNonland: true, allowAnyPermanent: true, enteredThisTurnOnly: true, excludeAura: true },
          };
          const cloneRule = cardInst.activeFaceIndex !== 1 ? CLONE_RULES[enteredNameLow] : undefined;
          if (cloneRule) {
            const manaSpentCap = cloneRule.mvCapByManaSpent
              ? (item.xValue ?? 0) + 1
              : Infinity;
            const cloneHostLm = hasActiveLayerEffects(state)
              ? evaluateContinuousEffects(state, { battlefieldOnly: true })
              : null;
            let bestHost: CardInstance | null = null;
            let bestScore = -1;
            for (const bid of state.zones.battlefield) {
              if (bid === enteredId) continue;
              const cand = state.cards[bid];
              if (!cand || isPhasedOut(cand)) continue;
              if (cloneRule.ownOnly && cand.controllerId !== item.controllerId) continue;
              if (cloneRule.oppOnly && cand.controllerId === item.controllerId) continue;
              if (cloneRule.enteredThisTurnOnly && cand.enteredBattlefieldTurn !== state.turnNumber) continue;
              if (cloneRule.excludeAura && isActiveAura(cand)) continue;
              const cChars = cloneHostLm?.[bid];
              const isCreaCand = cChars ? cChars.isCreature : isActiveCreature(cand, state.turnNumber);
              const isArtCand = cChars ? cChars.isArtifact : (!cand.faceDown && isArtifact(cand.card));
              const isEnchCand = cChars ? cChars.isEnchantment : (!cand.faceDown && isEnchantment(cand.card));
              const isPwCand = cChars ? cChars.isPlaneswalker : isActivePlaneswalker(cand);
              const isLandCand = cChars ? cChars.isLand : (!cand.faceDown && isLand(cand.card));
              const eligible =
                Boolean(cloneRule.allowAnyPermanent) ||
                (cloneRule.allowAnyNonland && !isLandCand) ||
                (cloneRule.allowCreature && isCreaCand) ||
                (cloneRule.allowArtifact && isArtCand) ||
                (cloneRule.allowEnchantment && isEnchCand) ||
                (cloneRule.allowPlaneswalker && isPwCand);
              if (!eligible) continue;
              const candMv = cand.faceDown ? 0 : (cand.card.cmc ?? 0);
              if (cloneRule.mvCapByManaSpent && candMv > manaSpentCap) continue;
              const pt = isCreaCand ? getEffectivePowerToughness(state, bid, cloneHostLm) : null;
              const score = pt ? (pt.power ?? 0) * 2 + (pt.toughness ?? 0) + 5 : candMv * 2 + 2;
              if (score > bestScore) {
                bestScore = score;
                bestHost = cand;
              }
            }
            if (bestHost) {
              if (bestHost.faceDown) {
                // CR 707.2 / 708.2: Copying a face-down creature produces a nameless 2/2 colorless creature with NO abilities/hidden card info!
                const copiedCardTypes = ['Creature'];
                if (cloneRule.extraType === 'artifact') copiedCardTypes.push('Artifact');
                const copiedSubs: string[] = [];
                if (cloneRule.extraType === 'illusion') copiedSubs.push('Illusion');
                if (cloneRule.extraType === 'bird') copiedSubs.push('Bird');
                if (cloneRule.extraType === 'spirit') copiedSubs.push('Spirit');
                if (cloneRule.extraSubtypes) {
                  for (const es of cloneRule.extraSubtypes) {
                    if (!copiedSubs.includes(es)) copiedSubs.push(es);
                  }
                }
                const fdTypeLine = `${cloneRule.forceLegendary ? 'Legendary ' : ''}${copiedCardTypes.join(' ')}${copiedSubs.length > 0 ? ` — ${copiedSubs.join(' ')}` : ''}`;
                cardInst.counters['__sakashima_clone_active'] = 1;
                setInternalTag(cardInst, 'clone_card_types', copiedCardTypes.join(','));
                setInternalTag(cardInst, 'clone_subtypes', copiedSubs.join(','));
                setInternalTag(cardInst, 'clone_is_legendary', cloneRule.forceLegendary ? '1' : '0');
                setInternalTag(cardInst, 'sakashima_copy_type', fdTypeLine);
                setInternalTag(cardInst, 'sakashima_copy_legendary', cloneRule.forceLegendary ? '1' : '0');
                setInternalTag(cardInst, 'sakashima_copy_colors', '');
                setInternalTag(cardInst, 'sakashima_copy_pow', '2');
                setInternalTag(cardInst, 'sakashima_copy_tgh', '2');
                if (cloneRule.extraKw) setInternalTag(cardInst, 'sakashima_copy_kws', cloneRule.extraKw);
                else removeInternalTag(cardInst, 'sakashima_copy_kws');
                setInternalTag(cardInst, 'sakashima_copy_name', cloneRule.keepOwnName ? cardInst.card.name : '');
                if (cloneRule.nonLegendary) {
                  setInternalTag(cardInst, 'nonlegendary_copy', '1');
                  setInternalTag(cardInst, 'nonlegendary_clone', '1');
                }
                if (cloneRule.extraType === 'artifact') setInternalTag(cardInst, 'clone_is_artifact', '1');
                if (cloneRule.extraType === 'illusion') setInternalTag(cardInst, 'clone_is_illusion', '1');
                if (cloneRule.extraType === 'bird') setInternalTag(cardInst, 'clone_is_bird', '1');
                if (cloneRule.extraPlus1OrLoyalty) {
                  const repP = applyCounterReplacements(state, enteredId, '+1/+1', 1, 'etb', { actingPlayerId: item.controllerId });
                  if (repP.finalAmount > 0) {
                    cardInst.counters['+1/+1'] = (cardInst.counters['+1/+1'] ?? 0) + repP.finalAmount;
                  }
                }
                events.push(`${cardInst.card.name} enters as a copy of a face-down creature (2/2).`);
              } else {
                // Resolve copiable values through `sakashima_copy_*` / `clone_*` tags if `bestHost` is ITSELF an active Clone (CR 707.2)!
                const hostIsClone = (bestHost.counters?.['__sakashima_clone_active'] ?? 0) > 0;
                const hostFace =
                  bestHost.activeFaceIndex !== undefined && bestHost.card.cardFaces?.[bestHost.activeFaceIndex]
                    ? bestHost.card.cardFaces[bestHost.activeFaceIndex]
                    : bestHost.card;
                const hostCopyTypeLine = hostIsClone ? getInternalTagValue(bestHost, 'sakashima_copy_type') : null;
                const hostTypeLine = hostCopyTypeLine ?? (hostFace.typeLine ?? bestHost.card.typeLine);
                const typeParts = hostTypeLine.split(/\s*[—-]\s*/);
                const leftWords = (typeParts[0] ?? '').split(/\s+/).filter(Boolean);
                const rightWords = (typeParts[1] ?? '').split(/\s+/).filter(Boolean);
                const KNOWN_CT = new Set(['Artifact', 'Battle', 'Creature', 'Enchantment', 'Instant', 'Kindred', 'Land', 'Planeswalker', 'Sorcery', 'Tribal']);
                let copiedCardTypes = hostIsClone && getInternalTagValue(bestHost, 'clone_card_types')
                  ? getInternalTagValue(bestHost, 'clone_card_types')!.split(',').map((s) => s.trim()).filter(Boolean)
                  : leftWords.filter((w) => KNOWN_CT.has(w));
                if (copiedCardTypes.length === 0 && isCreature(bestHost.card)) copiedCardTypes = ['Creature'];
                if (cloneRule.extraType === 'artifact' && !copiedCardTypes.includes('Artifact')) {
                  copiedCardTypes.push('Artifact');
                }
                const copiedSubtypes = hostIsClone && getInternalTagValue(bestHost, 'clone_subtypes') !== null
                  ? (getInternalTagValue(bestHost, 'clone_subtypes') ?? '').split(',').map((s) => s.trim()).filter(Boolean)
                  : [...rightWords];
                if (cloneRule.extraType === 'illusion' && !copiedSubtypes.includes('Illusion')) copiedSubtypes.push('Illusion');
                if (cloneRule.extraType === 'bird' && !copiedSubtypes.includes('Bird')) copiedSubtypes.push('Bird');
                if (cloneRule.extraType === 'spirit' && !copiedSubtypes.includes('Spirit')) copiedSubtypes.push('Spirit');
                if (cloneRule.extraSubtypes) {
                  for (const es of cloneRule.extraSubtypes) {
                    if (!copiedSubtypes.includes(es)) copiedSubtypes.push(es);
                  }
                }

                const hostBaseLeg = hostIsClone
                  ? (getInternalTagValue(bestHost, 'clone_is_legendary') ?? getInternalTagValue(bestHost, 'sakashima_copy_legendary') ?? (leftWords.includes('Legendary') ? '1' : '0')) === '1'
                  : leftWords.includes('Legendary');
                const copiedIsLeg = cloneRule.nonLegendary
                  ? false
                  : cloneRule.forceLegendary
                    ? true
                    : hostBaseLeg;

                const finalTypeLine = `${copiedIsLeg ? 'Legendary ' : ''}${copiedCardTypes.join(' ')}${copiedSubtypes.length > 0 ? ` — ${copiedSubtypes.join(' ')}` : ''}`.trim();

                const hostColors = hostIsClone && getInternalTagValue(bestHost, 'sakashima_copy_colors') !== null
                  ? (getInternalTagValue(bestHost, 'sakashima_copy_colors') ?? '').split(',').filter(Boolean)
                  : (hostFace.colors ?? bestHost.card.colors).filter((c) => c !== 'C');

                const hostIsCreaCopy = copiedCardTypes.includes('Creature');
                const hostIsPwCopy = copiedCardTypes.includes('Planeswalker');
                const hostBaseKws = hostIsClone
                  ? (getInternalTagValue(bestHost, 'sakashima_copy_kws') ?? '').split('|').filter(Boolean)
                  : [...(bestHost.card.keywords ?? [])];
                const copiedKws = Array.from(
                  new Set([...hostBaseKws, ...(cloneRule.extraKw ? [cloneRule.extraKw] : [])])
                );
                const hostCopyName = hostIsClone
                  ? (getInternalTagValue(bestHost, 'sakashima_copy_name') ?? hostFace.name)
                  : hostFace.name;
                const rootTemplateId =
                  (hostIsClone ? getInternalTagValue(bestHost, 'sakashima_copy_source_id') : null) ?? bestHost.instanceId;
                const templateInst = state.cards[rootTemplateId];
                const templateCard = templateInst?.card ?? bestHost.card;

                cardInst.counters['__sakashima_clone_active'] = 1;
                setInternalTag(cardInst, 'clone_card_types', copiedCardTypes.join(','));
                setInternalTag(cardInst, 'clone_subtypes', copiedSubtypes.join(','));
                setInternalTag(cardInst, 'clone_is_legendary', copiedIsLeg ? '1' : '0');
                setInternalTag(cardInst, 'sakashima_copy_type', finalTypeLine);
                setInternalTag(cardInst, 'sakashima_copy_legendary', copiedIsLeg ? '1' : '0');
                setInternalTag(cardInst, 'sakashima_copy_colors', hostColors.join(','));
                setInternalTag(cardInst, 'sakashima_copy_source_id', rootTemplateId);

                let ptLabel = '';
                if (hostIsCreaCopy) {
                  const rawPow = hostIsClone
                    ? parseInt(getInternalTagValue(bestHost, 'sakashima_copy_pow') ?? '', 10)
                    : parseInt(hostFace.power ?? '', 10);
                  const rawTgh = hostIsClone
                    ? parseInt(getInternalTagValue(bestHost, 'sakashima_copy_tgh') ?? '', 10)
                    : parseInt(hostFace.toughness ?? '', 10);
                  const hostPt = Number.isNaN(rawPow) || Number.isNaN(rawTgh)
                    ? getEffectivePowerToughness(state, bestHost.instanceId, cloneHostLm)
                    : null;
                  const finalPow = Number.isNaN(rawPow) ? (hostPt?.basePower ?? hostPt?.power ?? 0) : rawPow;
                  const finalTgh = Number.isNaN(rawTgh) ? (hostPt?.baseToughness ?? hostPt?.toughness ?? 0) : rawTgh;
                  setInternalTag(cardInst, 'sakashima_copy_pow', String(finalPow));
                  setInternalTag(cardInst, 'sakashima_copy_tgh', String(finalTgh));
                  ptLabel = ` (${finalPow}/${finalTgh})`;
                } else {
                  removeInternalTag(cardInst, 'sakashima_copy_pow');
                  removeInternalTag(cardInst, 'sakashima_copy_tgh');
                }
                if (copiedKws.length > 0) {
                  setInternalTag(cardInst, 'sakashima_copy_kws', copiedKws.join('|'));
                } else {
                  removeInternalTag(cardInst, 'sakashima_copy_kws');
                }
                setInternalTag(cardInst, 'sakashima_copy_name', cloneRule.keepOwnName ? cardInst.card.name : hostCopyName);
                if (cloneRule.nonLegendary) {
                  setInternalTag(cardInst, 'nonlegendary_copy', '1');
                  setInternalTag(cardInst, 'nonlegendary_clone', '1');
                }
                if (cloneRule.extraType === 'artifact') setInternalTag(cardInst, 'clone_is_artifact', '1');
                if (cloneRule.extraType === 'illusion') setInternalTag(cardInst, 'clone_is_illusion', '1');
                if (cloneRule.extraType === 'bird') setInternalTag(cardInst, 'clone_is_bird', '1');
                if (hostIsPwCopy) {
                  // CR 306.5b / 707.2: A permanent entering as a copy of a Planeswalker enters with the copied template's
                  // printed starting loyalty (+1 for Spark Double; NEVER reading current/accumulated counters!)
                  const templateFace =
                    templateInst?.activeFaceIndex !== undefined && templateCard.cardFaces?.[templateInst.activeFaceIndex]
                      ? templateCard.cardFaces[templateInst.activeFaceIndex]
                      : templateCard;
                  const parsedLoyalty = parseInt(
                    String(('loyalty' in templateFace ? templateFace.loyalty : undefined) ?? templateCard.loyalty ?? '0'),
                    10
                  );
                  const baseLoyalty = !Number.isNaN(parsedLoyalty) && parsedLoyalty > 0 ? parsedLoyalty : 3;
                  const totalLoyalty = baseLoyalty + (cloneRule.extraPlus1OrLoyalty ? 1 : 0);
                  const repL = applyCounterReplacements(state, enteredId, 'loyalty', totalLoyalty, 'etb', { actingPlayerId: item.controllerId });
                  if (repL.finalAmount > 0) {
                    cardInst.counters['loyalty'] = repL.finalAmount;
                  }
                } else if (cloneRule.extraPlus1OrLoyalty && hostIsCreaCopy) {
                  const repP = applyCounterReplacements(state, enteredId, '+1/+1', 1, 'etb', { actingPlayerId: item.controllerId });
                  if (repP.finalAmount > 0) {
                    cardInst.counters['+1/+1'] = (cardInst.counters['+1/+1'] ?? 0) + repP.finalAmount;
                  }
                }
                events.push(`${cardInst.card.name} enters as a copy of ${hostCopyName}${ptLabel}.`);

                // CR 707.2: Clone entering as a copy of a permanent with self-ETB triggers fires those copied ETB triggers!
                const hostCompiled = compileCard(templateCard);
                for (const heff of hostCompiled.effects) {
                  if (heff.timing !== 'triggered' || heff.trigger !== 'etb') continue;
                  const hDesc = (heff.description ?? '').toLowerCase();
                  if (/\bwhenever\s+(?:another|a|an|one\s+or\s+more)\b/.test(hDesc) && !/\bor\s+another\b/.test(hDesc)) {
                    continue;
                  }
                  if (state.stack.length <= 40) {
                    state.stack.push({
                      id: `stk_clone_etb_${state.actionSequence}_${state.stack.length + 1}_${enteredId}`,
                      kind: 'triggered_ability',
                      sourceInstanceId: enteredId,
                      controllerId: item.controllerId,
                      cardName: cloneRule.keepOwnName ? cardInst.card.name : hostCopyName,
                      card: templateCard,
                      abilityText: heff.description,
                      targets: [],
                      automationTier: heff.tier,
                      compiledEffects: [heff],
                      createdAtTurn: state.turnNumber,
                    });
                  }
                }
              }
            }
          }

          // Edgar, Master Machinist: artifact cast from graveyard enters with a finality counter
          if (getInternalTagValue(cardInst, 'finality_on_etb') === '1') {
            removeInternalTag(cardInst, 'finality_on_etb');
            const repFin = applyCounterReplacements(state, enteredId, 'finality', 1, 'etb', { actingPlayerId: item.controllerId });
            if (repFin.finalAmount > 0) {
              cardInst.counters['finality'] = (cardInst.counters['finality'] ?? 0) + repFin.finalAmount;
            }
          }
          // Preserve cast X value for ETB triggers (e.g., The Goose Mother, Hydroid Krasis, etc.).
          // Note: CR 122.6 / 614.1c enters-with-counters replacements are already applied inside
          // `moveCardToZone` (`applyEntersWithCountersAndAsEntersReplacements`) BEFORE this callback!
          if (item.xValue !== undefined) {
            setInternalTag(cardInst, 'cast_x_value', String(item.xValue));
          }

          // Neverwinter Hydra: Roll X deterministic d6s and enter with that many +1/+1 counters
          if (enteredNameLow === 'neverwinter hydra') {
            const rolls = Math.max(0, item.xValue ?? 0);
            let totalCounters = 0;
            for (let r = 0; r < rolls; r++) {
              const step = nextInt(state.rngSeed, 6);
              state.rngSeed = step.nextSeed;
              totalCounters += step.value + 1;
            }
            if (totalCounters > 0) {
              const rep = applyCounterReplacements(state, enteredId, '+1/+1', totalCounters, 'etb');
              cardInst.counters['+1/+1'] = (cardInst.counters['+1/+1'] ?? 0) + rep.finalAmount;
              events.push(`Neverwinter Hydra rolls ${rolls}d6 = ${totalCounters} and enters with ${rep.finalAmount} +1/+1 counters.`);
            }
          }

          // Stuffy Doll: As it enters, choose an opponent
          if (enteredNameLow === 'stuffy doll') {
            const opp = state.players.find((p) => p.id !== item.controllerId && !p.eliminated);
            if (opp) {
              setInternalTag(cardInst, 'chosen_player', opp.id);
              events.push(`Stuffy Doll chooses ${opp.name}.`);
            }
          }

          // Deep Forest Hermit: Vanishing 3 (fallback only if Vanishing replacement didn't already place counters)
          if (enteredNameLow === 'deep forest hermit' && !(cardInst.counters['time'] > 0)) {
            const rep = applyCounterReplacements(state, enteredId, 'time', 3, 'etb');
            cardInst.counters['time'] = (cardInst.counters['time'] ?? 0) + rep.finalAmount;
          }

          // CR 702.109a Dash: gains haste and returns to owner's hand at the beginning of the next end step
          if (getInternalTagValue(cardInst, 'cast_dash_turn') === String(state.turnNumber)) {
            removeInternalTag(cardInst, 'cast_dash_turn');
            cardInst.tempGrantedKeywords = cardInst.tempGrantedKeywords ?? [];
            if (!cardInst.tempGrantedKeywords.includes('Haste')) {
              cardInst.tempGrantedKeywords.push('Haste');
            }
            setInternalTag(cardInst, 'return_to_hand_at_end_step', String(state.turnNumber));
            events.push(`${cardInst.card.name} enters via Dash with haste (returns to hand at end step).`);
          }

          // CR 702.152a Blitz: gains haste, draws a card when it dies, and is sacrificed at next end step
          if (getInternalTagValue(cardInst, 'cast_blitz_turn') === String(state.turnNumber)) {
            removeInternalTag(cardInst, 'cast_blitz_turn');
            cardInst.tempGrantedKeywords = cardInst.tempGrantedKeywords ?? [];
            if (!cardInst.tempGrantedKeywords.includes('Haste')) {
              cardInst.tempGrantedKeywords.push('Haste');
            }
            setInternalTag(cardInst, 'blitz_draw_on_dies', '1');
            setInternalTag(cardInst, 'sac_at_end_step', String(state.turnNumber));
            events.push(`${cardInst.card.name} enters via Blitz with haste (sacrifices at end step, draws on death).`);
          }

          // CR 702.174b Gift on permanent spell resolution (BEFORE ETB triggers so opponent receives gift & ETB sees gift_promised!)
          const pendingPermGift = getInternalTagValue(cardInst, 'gift_pending_kind');
          if (pendingPermGift) {
            removeInternalTag(cardInst, 'gift_pending_kind');
            resolveGiftHook?.(state, item.controllerId, cardInst, pendingPermGift, events);
          }

          // CR 702.175a Offspring & CR 702.157a Squad: respect Dress Down / Humility / Hushbringer / Torpor Orb / Elesh Norn / Panharmonicon!
          const hasOffspringPaid = getInternalTagValue(cardInst, 'offspring_paid') === '1';
          const squadPaidRaw = getInternalTagValue(cardInst, 'squad_paid');
          if (hasOffspringPaid || squadPaidRaw) {
            const etbLayerMap =
              hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
                ? evaluateContinuousEffects(state, { battlefieldOnly: true })
                : null;
            const etbSelfNoAbilities = Boolean(etbLayerMap?.[enteredId]?.abilitiesRemoved);
            if (hasOffspringPaid) {
              removeInternalTag(cardInst, 'offspring_paid');
              if (!etbSelfNoAbilities) {
                const offCopies = computeTriggerCopies(
                  state,
                  cardInst,
                  'etb',
                  { sourceInstanceId: enteredId, actorPlayerId: item.controllerId },
                  false,
                  () => etbLayerMap
                );
                for (let oi = 0; oi < offCopies && state.stack.length <= 40; oi++) {
                  state.stack.push({
                    id: `stk_offspring_${state.actionSequence}_${state.stack.length + 1}_${enteredId}`,
                    kind: 'triggered_ability',
                    sourceInstanceId: enteredId,
                    controllerId: item.controllerId,
                    cardName: cardInst.card.name,
                    card: cardInst.card,
                    abilityText: `Offspring — When ${cardInst.card.name} enters, create a 1/1 token copy of it.`,
                    targets: [],
                    automationTier: 'scripted',
                    compiledEffects: [
                      {
                        id: `offspring_etb_${enteredId}`,
                        timing: 'triggered',
                        trigger: 'etb',
                        actions: [{ type: 'scripted_handler', scriptId: 'v4:offspring_etb_token' }],
                        description: `Offspring — Create a 1/1 token copy of ${cardInst.card.name}.`,
                        tier: 'scripted',
                      },
                    ],
                    createdAtTurn: state.turnNumber,
                  });
                  events.push(`Offspring trigger for ${cardInst.card.name} goes on the stack.`);
                }
              }
            }
            if (squadPaidRaw) {
              removeInternalTag(cardInst, 'squad_paid');
              const squadCount = Math.max(0, parseInt(squadPaidRaw, 10) || 0);
              if (squadCount > 0 && !etbSelfNoAbilities) {
                const sqCopies = computeTriggerCopies(
                  state,
                  cardInst,
                  'etb',
                  { sourceInstanceId: enteredId, actorPlayerId: item.controllerId },
                  false,
                  () => etbLayerMap
                );
                for (let si = 0; si < sqCopies && state.stack.length <= 40; si++) {
                  state.stack.push({
                    id: `stk_squad_${state.actionSequence}_${state.stack.length + 1}_${enteredId}`,
                    kind: 'triggered_ability',
                    sourceInstanceId: enteredId,
                    controllerId: item.controllerId,
                    cardName: cardInst.card.name,
                    card: cardInst.card,
                    abilityText: `Squad — When ${cardInst.card.name} enters, create ${squadCount} token ${squadCount === 1 ? 'copy' : 'copies'} of it.`,
                    targets: [],
                    xValue: squadCount,
                    automationTier: 'scripted',
                    compiledEffects: [
                      {
                        id: `squad_etb_${enteredId}`,
                        timing: 'triggered',
                        trigger: 'etb',
                        actions: [{ type: 'scripted_handler', scriptId: `v4:squad_etb_tokens:${squadCount}` }],
                        description: `Squad — Create ${squadCount} token copies of ${cardInst.card.name}.`,
                        tier: 'scripted',
                      },
                    ],
                    createdAtTurn: state.turnNumber,
                  });
                  events.push(`Squad trigger for ${cardInst.card.name} (${squadCount} ${squadCount === 1 ? 'copy' : 'copies'}) goes on the stack.`);
                }
              }
            }
          }

          // Deranged Hermit: Mark Echo pending for next upkeep
          if (enteredNameLow === 'deranged hermit') {
            setInternalTag(cardInst, 'echo_pending', '1');
          }

          // Clear stale Enduring death guard on fresh ETB so bouncing & recasting restores its death trigger!
          if (
            enteredNameLow === 'enduring vitality' ||
            enteredNameLow === 'enduring curiosity' ||
            enteredNameLow === 'enduring innocence' ||
            enteredNameLow === 'enduring tenacity'
          ) {
            removeInternalTag(cardInst, 'died_as_enchantment_only');
          }

          // Three Tree City: As it enters, choose a creature type (majority on battlefield/hand/library)
          if (enteredNameLow === 'three tree city' && !getInternalTagValue(cardInst, 'chosen_type')) {
            const counts = new Map<string, number>();
            const countCardSubs = (c: CardInstance, weight: number) => {
              if (!isCreature(c.card)) return;
              const tl = getActiveFaceTypeLine(c).split('//')[0];
              const dash = tl.indexOf('—');
              if (dash === -1) return;
              for (const raw of tl.slice(dash + 1).split(/\s+/)) {
                const sub = raw.trim();
                if (sub) counts.set(sub, (counts.get(sub) ?? 0) + weight);
              }
            };
            for (const bid of state.zones.battlefield) {
              const b = state.cards[bid];
              if (b && !isPhasedOut(b) && b.controllerId === item.controllerId) countCardSubs(b, 3);
            }
            for (const hid of state.zones.hands[item.controllerId] ?? []) {
              const h = state.cards[hid];
              if (h) countCardSubs(h, 2);
            }
            for (const lid of state.zones.libraries[item.controllerId] ?? []) {
              const l = state.cards[lid];
              if (l) countCardSubs(l, 1);
            }
            let bestType = 'Squirrel';
            let bestScore = 0;
            for (const [sub, sc] of counts) {
              if (sc > bestScore) {
                bestScore = sc;
                bestType = sub;
              }
            }
            setInternalTag(cardInst, 'chosen_type', bestType);
          }

          // Utopia Sprawl: Choose a color as it enters (prefer secondary commander identity color, else G)
          if (enteredNameLow === 'utopia sprawl') {
            const ctrl = state.players.find((p) => p.id === item.controllerId);
            const cmdColors = (ctrl?.commanders ?? []).flatMap((cid) => state.cards[cid]?.card.colorIdentity ?? []);
            const chosenCol = cmdColors.find((c) => c !== 'G' && c !== 'C') ?? 'G';
            setInternalTag(cardInst, 'chosen_color', chosenCol);
          }

          // CR 714.3a: Sagas enter with a lore counter and trigger Chapter I immediately
          if (cardInst.card.typeLine.toLowerCase().includes('saga')) {
            const rep = applyCounterReplacements(state, enteredId, 'lore', 1, 'etb');
            cardInst.counters['lore'] = (cardInst.counters['lore'] ?? 0) + rep.finalAmount;
            const sagaCompiled = compileCard(cardInst.card);
            for (const se of sagaCompiled.effects) {
              if (se.id.startsWith('saga_ch_1') || se.id.includes('_ch1_')) {
                state.stack.push({
                  id: `stk_saga_etb_${state.actionSequence}_${state.stack.length + 1}_${enteredId}`,
                  kind: 'triggered_ability',
                  sourceInstanceId: enteredId,
                  controllerId: item.controllerId,
                  cardName: cardInst.card.name,
                  card: cardInst.card,
                  abilityText: se.description,
                  targets: [],
                  automationTier: se.tier,
                  compiledEffects: [se],
                  createdAtTurn: state.turnNumber,
                });
              }
            }
          }
          const castFromHandForEtb = getInternalTagValue(cardInst, 'cast_from_hand') === '1';
          removeInternalTag(cardInst, 'cast_from_hand');
          if (getInternalTagValue(cardInst, 'evoke_cast') === '1') {
            removeInternalTag(cardInst, 'evoke_cast');
            const evokeLayerMap =
              hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
                ? evaluateContinuousEffects(state, { battlefieldOnly: true })
                : null;
            const evokeNoAbilities = Boolean(evokeLayerMap?.[enteredId]?.abilitiesRemoved);
            if (!evokeNoAbilities) {
              const evokeCopies = computeTriggerCopies(
                state,
                cardInst,
                'etb',
                { sourceInstanceId: enteredId, actorPlayerId: item.controllerId },
                false,
                () => evokeLayerMap
              );
              if (evokeCopies > 0) {
                setInternalTag(cardInst, 'evoke_pending', '1');
                for (let ei = 0; ei < evokeCopies && state.stack.length <= 40; ei++) {
                  state.stack.push({
                    id: `stk_evoke_sac_${state.actionSequence}_${state.stack.length + 1}_${enteredId}${ei > 0 ? `_d${ei}` : ''}`,
                    kind: 'triggered_ability',
                    sourceInstanceId: enteredId,
                    controllerId: item.controllerId,
                    cardName: cardInst.card.name,
                    card: cardInst.card,
                    abilityText: `Evoke — When ${cardInst.card.name} enters, if its evoke cost was paid, its controller sacrifices it.`,
                    targets: [],
                    automationTier: 'scripted',
                    compiledEffects: [
                      {
                        id: `evoke_sac_${enteredId}`,
                        timing: 'triggered',
                        trigger: 'etb',
                        actions: [{ type: 'scripted_handler', scriptId: 'evoke_sacrifice' }],
                        description: `Sacrifice ${cardInst.card.name} (Evoke).`,
                        tier: 'scripted',
                      },
                    ],
                    createdAtTurn: state.turnNumber,
                  });
                }
              }
            }
          }
          fireTriggers(
            state,
            'etb',
            {
              sourceInstanceId: enteredId,
              actorPlayerId: item.controllerId,
              spellTargets: isAura(cardInst.card) && !isGyReanimateAura ? undefined : item.targets,
              xValue: item.xValue,
              enteredFromCast: !item.isCopy,
              wasCast: !item.isCopy,
              castFromZone: castFromHandForEtb ? 'hand' : undefined,
              manaSpent: castManaSpentForEtb,
            },
            events
          );
          if (isLand(cardInst.card)) {
            fireTriggers(state, 'landfall', { sourceInstanceId: enteredId }, events);
          }
        },
      });

      const msg = `${cardInst.card.name} enters the battlefield.`;
      events.push(msg);
      appendLog(state, 'zone', msg, {
        actorPlayerId: item.controllerId,
        cardName: cardInst.card.name,
        instanceId: cardInst.instanceId,
      });

      if (item.automationTier === 'manual') {
        manualAssistNeeded = {
          instanceId: cardInst.instanceId,
          cardName: cardInst.card.name,
          oracleText: cardInst.card.oracleText,
          reason: `${cardInst.card.name} has complex rules text — use Tabletop Assist as needed.`,
        };
      }
    } else {
      // Instant or Sorcery spell resolution
      const effects = item.compiledEffects ?? compileCard(cardInst.card).effects;

      // CR 608.2b: If spell had explicit targets and ALL targets became illegal, the entire spell fizzles!
      if (!hasAnyLegalTargetOnResolution(state, item, effects)) {
        if (state.cards[cardInst.instanceId]?.zone === 'stack') {
          removeInternalTag(cardInst, 'casting_adventure');
          removeInternalTag(cardInst, 'aftermath_cast');
          cardInst.activeFaceIndex = undefined;
          const isHarmonizeExile = getInternalTagValue(cardInst, 'cast_via_harmonize') === '1';
          if (isHarmonizeExile) {
            removeInternalTag(cardInst, 'cast_via_harmonize');
            moveCardToZone(state, cardInst.instanceId, 'exile', { events });
          } else if (isAftermathCast) {
            moveCardToZone(state, cardInst.instanceId, 'exile', { events });
          } else {
            const exiledByFlashback = flashbackExileHook
              ? flashbackExileHook(state, cardInst.instanceId, events)
              : false;
            if (!exiledByFlashback) {
              moveCardToZone(state, cardInst.instanceId, 'graveyard', { events });
            }
          }
        }
        const msg = `${cardInst.card.name} fizzles (all targets illegal).`;
        events.push(msg);
        appendLog(state, 'cast', msg, {
          actorPlayerId: item.controllerId,
          cardName: cardInst.card.name,
          instanceId: cardInst.instanceId,
        });
      } else {
        // CR 702.174b Gift on Instant/Sorcery resolution: execute gift BEFORE spell actions (never on counter/fizzle!)
        const pendingSpellGift = getInternalTagValue(cardInst, 'gift_pending_kind');
        if (pendingSpellGift) {
          removeInternalTag(cardInst, 'gift_pending_kind');
          resolveGiftHook?.(state, item.controllerId, cardInst, pendingSpellGift, events);
        }

        // Flatten spell_resolution actions so "Scry N, then draw M" defers the draw until Scry resolves (NO card duplication!)
        const allActions: CompiledEffectAction[] = [];
        for (const eff of effects) {
          if (eff.timing === 'spell_resolution') {
            allActions.push(...eff.actions);
          }
        }

        for (let i = 0; i < allActions.length; i++) {
          const act = allActions[i];
          if ((act.type === 'scry' || act.type === 'surveil') && i + 1 < allActions.length) {
            const nextAct = allActions[i + 1];
            if (nextAct.type === 'draw' && (!nextAct.target || nextAct.target === 'self')) {
              const assist = executeAction(state, act, item, events, nextAct.amount);
              if (assist) manualAssistNeeded = assist;
              i += 1; // Consumed deferred draw cleanly
              continue;
            }
          }
          const assist = executeAction(state, act, item, events);
          if (assist) manualAssistNeeded = assist;
        }

        if (state.cards[cardInst.instanceId]?.zone === 'stack') {
          removeInternalTag(cardInst, 'casting_adventure');
          removeInternalTag(cardInst, 'aftermath_cast');
          cardInst.activeFaceIndex = undefined;
          const isHarmonizeExile = getInternalTagValue(cardInst, 'cast_via_harmonize') === '1';
          if (isHarmonizeExile) {
            removeInternalTag(cardInst, 'cast_via_harmonize');
            moveCardToZone(state, cardInst.instanceId, 'exile', { events });
          } else if (isCastingAdventure) {
            moveCardToZone(state, cardInst.instanceId, 'exile', { events });
            if (state.cards[cardInst.instanceId]?.zone === 'exile') {
              setInternalTag(cardInst, 'on_adventure', item.controllerId);
            }
          } else if (isAftermathCast) {
            moveCardToZone(state, cardInst.instanceId, 'exile', { events });
          } else {
            const exiledByFlashback = flashbackExileHook
              ? flashbackExileHook(state, cardInst.instanceId, events)
              : false;
            if (!exiledByFlashback) {
              moveCardToZone(state, cardInst.instanceId, 'graveyard', { events });
            }
          }
        }
        const msg = `${cardInst.card.name} resolves.`;
        events.push(msg);
        appendLog(state, 'cast', msg, {
          actorPlayerId: item.controllerId,
          cardName: cardInst.card.name,
          instanceId: cardInst.instanceId,
        });
      }
    }
  } else {
    // Activated / Triggered ability, OR copied non-permanent spell (`item.kind === 'spell' && item.isCopy`)
    const rawEffects =
      item.compiledEffects ??
      (item.kind === 'spell' && item.card
        ? compileCard(item.card).effects
        : []);
    const effects =
      item.kind === 'spell'
        ? rawEffects.filter((e) => e.timing === 'spell_resolution')
        : rawEffects;
    // CR 702.21a: Enforce Ward on triggered/activated abilities that explicitly target an opponent's permanent,
    // OR hostile permanent-only auto-targeted triggers (e.g. Ravenous Chupacabra ETB with empty targets).
    // NEVER hijack `any` target (Terror of the Peaks / Mayhem Devil shoot players!) or untap/gain-control triggers (Zealous Conscripts)!
    let counteredByWard = false;
    if (wardEnforcementHook && (item.kind === 'triggered_ability' || item.kind === 'activated_ability')) {
      if (item.targets.some((t) => t.type === 'card')) {
        counteredByWard = wardEnforcementHook(state, item.controllerId, item.targets, item, events, null);
      } else {
        const descCombined = `${item.abilityText ?? ''} ${effects.map((e) => e.description ?? '').join(' ')}`;
        const isHostilePermanentOnlyTrigger =
          /\btarget\b/i.test(descCombined) &&
          !/\btarget\s+(?:creature|permanent|artifact|enchantment|land)\s+you\s+control\b/i.test(descCombined) &&
          !/\buntap\b|\bgain\s+control\b|\bany\s+target\b/i.test(descCombined) &&
          /\b(?:destroy|exile|return\s+target|fights?)\b/i.test(descCombined);
        if (isHostilePermanentOnlyTrigger) {
          const reqKind = getRequiredTargetKind(effects, true, true);
          if (
            reqKind === 'creature' ||
            reqKind === 'opponent_creature' ||
            reqKind === 'permanent' ||
            reqKind === 'nonland_permanent' ||
            reqKind === 'artifact' ||
            reqKind === 'enchantment' ||
            reqKind === 'artifact_or_enchantment' ||
            reqKind === 'vehicle' ||
            reqKind === 'creature_or_vehicle' ||
            reqKind === 'creature_or_planeswalker'
          ) {
            const autoLm = hasActiveLayerEffects(state)
              ? evaluateContinuousEffects(state, { battlefieldOnly: true })
              : null;
            const isOptionalFight =
              /\bfights?\b/i.test(descCombined) && /\bup\s+to\b|\byou\s+may\b/i.test(descCombined);
            const fightSrc = isOptionalFight ? state.cards[item.sourceInstanceId] : undefined;
            const fightSrcPt = fightSrc ? getEffectivePowerToughness(state, fightSrc.instanceId, autoLm) : null;
            const fightSrcRemTgh = fightSrcPt?.remainingToughness ?? 0;
            const autoOpp = state.zones.battlefield
              .map((id) => state.cards[id])
              .find((c): c is CardInstance => {
                if (!c || isPhasedOut(c) || c.controllerId === item.controllerId) return false;
                if (c.instanceId === item.sourceInstanceId) return false;
                if (!canTargetPermanent(state, c.instanceId, item.controllerId, autoLm)) return false;
                const isCrea = autoLm?.[c.instanceId] ? autoLm[c.instanceId].isCreature : isActiveCreature(c, state.turnNumber);
                const isArt = autoLm?.[c.instanceId] ? autoLm[c.instanceId].isArtifact : (!c.faceDown && isArtifact(c.card));
                const isEnch = autoLm?.[c.instanceId] ? autoLm[c.instanceId].isEnchantment : (!c.faceDown && isEnchantment(c.card));
                const isLand = autoLm?.[c.instanceId] ? autoLm[c.instanceId].isLand : isActiveLand(c);
                const isPw = autoLm?.[c.instanceId] ? autoLm[c.instanceId].isPlaneswalker : isActivePlaneswalker(c);
                const isVeh = autoLm?.[c.instanceId]
                  ? autoLm[c.instanceId].subtypes.some((s) => s.toLowerCase() === 'vehicle')
                  : getActiveFaceTypeLine(c).toLowerCase().includes('vehicle');
                let matchesKind = true;
                if (reqKind === 'creature' || reqKind === 'opponent_creature') matchesKind = isCrea;
                else if (reqKind === 'artifact') matchesKind = isArt;
                else if (reqKind === 'enchantment') matchesKind = isEnch;
                else if (reqKind === 'artifact_or_enchantment') matchesKind = isArt || isEnch;
                else if (reqKind === 'nonland_permanent') matchesKind = !isLand;
                else if (reqKind === 'vehicle') matchesKind = isVeh;
                else if (reqKind === 'creature_or_vehicle') matchesKind = isCrea || isVeh;
                else if (reqKind === 'creature_or_planeswalker') matchesKind = isCrea || isPw;
                if (!matchesKind) return false;
                if (isOptionalFight && fightSrc) {
                  const oppKws = getEffectiveKeywords(state, c.instanceId, autoLm);
                  const oppPt = getEffectivePowerToughness(state, c.instanceId, autoLm);
                  const oppPow = oppPt?.power ?? 0;
                  const srcIndestructible = hasKeyword(getEffectiveKeywords(state, fightSrc.instanceId, autoLm), 'indestructible');
                  if (!srcIndestructible && (hasKeyword(oppKws, 'deathtouch') || oppPow >= fightSrcRemTgh)) {
                    return false;
                  }
                }
                return true;
              });
            if (autoOpp) {
              counteredByWard = wardEnforcementHook(
                state,
                item.controllerId,
                [{ type: 'card', instanceId: autoOpp.instanceId }],
                item,
                events,
                autoLm
              );
            }
          }
        }
      }
    }
    if (counteredByWard) {
      // Already logged and countered by Ward!
    } else if (hasAnyLegalTargetOnResolution(state, item, effects)) {
      const allActions: CompiledEffectAction[] = effects.flatMap((e) => e.actions);
      for (let i = 0; i < allActions.length; i++) {
        const act = allActions[i];
        if ((act.type === 'scry' || act.type === 'surveil') && i + 1 < allActions.length) {
          const nextAct = allActions[i + 1];
          if (nextAct.type === 'draw' && (!nextAct.target || nextAct.target === 'self')) {
            const assist = executeAction(state, act, item, events, nextAct.amount);
            if (assist) manualAssistNeeded = assist;
            i += 1;
            continue;
          }
        }
        const assist = executeAction(state, act, item, events);
        if (assist) manualAssistNeeded = assist;
      }
      const isSpellCopy = item.kind === 'spell' && Boolean(item.isCopy);
      const msg = isSpellCopy ? `${item.cardName} (copy) resolves.` : `${item.cardName}'s ability resolves.`;
      events.push(msg);
      appendLog(state, isSpellCopy ? 'cast' : 'ability', msg, {
        actorPlayerId: item.controllerId,
        cardName: item.cardName,
        instanceId: item.sourceInstanceId || undefined,
      });
    } else {
      const isSpellCopy = item.kind === 'spell' && Boolean(item.isCopy);
      const msg = isSpellCopy
        ? `${item.cardName} (copy) fizzles (all targets illegal).`
        : `${item.cardName}'s ability fizzles (all targets illegal).`;
      events.push(msg);
      appendLog(state, isSpellCopy ? 'cast' : 'ability', msg, {
        actorPlayerId: item.controllerId,
        cardName: item.cardName,
        instanceId: item.sourceInstanceId || undefined,
      });
    }
  }

  // Clean up per-stack-item sacrificed LKI tag after resolution
  if (item.id) {
    const safeId = item.id.replace(/[^a-zA-Z0-9_]/g, '_');
    const lkiAnchor = getStablePlayerTagAnchor(state, item.controllerId);
    if (lkiAnchor) removeInternalTag(lkiAnchor, `sac_lki_${safeId}`);
    const srcCard = item.sourceInstanceId ? state.cards[item.sourceInstanceId] : undefined;
    if (srcCard && srcCard !== lkiAnchor) removeInternalTag(srcCard, `sac_lki_${safeId}`);
  }

  runStateBasedActions(state, events, (deadId, deadCtrl) => {
    fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events);
  });

  return { events, manualAssistNeeded };
}

export type RequiredTargetKind =
  | 'creature'
  | 'artifact'
  | 'enchantment'
  | 'artifact_or_enchantment'
  | 'permanent'
  | 'nonland_permanent'
  | 'spell'
  | 'spell_or_ability'
  | 'noncreature_spell'
  | 'instant_spell'
  | 'sorcery_spell'
  | 'graveyard_card'
  | 'own_graveyard_creature'
  | 'any_graveyard_creature'
  | 'any'
  | 'own_creature'
  | 'own_planeswalker'
  | 'opponent_creature'
  | 'land'
  | 'own_land'
  | 'forest'
  | 'own_permanent'
  | 'player'
  | 'vehicle'
  | 'creature_or_vehicle'
  | 'creature_or_planeswalker'
  | 'creature_land_or_planeswalker';

/**
 * Determine the cast-time target requirement for an Aura or Curse card from its `"Enchant <object/player>"`
 * clause (CR 303.4a). Returns `null` for non-Aura cards.
 */
export function getAuraRequiredTargetKind(card: CardData): RequiredTargetKind | null {
  if (!isAura(card)) return null;
  const nameLower = card.name.trim().toLowerCase();
  const oracle = card.oracleText ?? '';

  if (
    nameLower === 'animate dead' ||
    nameLower === 'dance of the dead' ||
    nameLower === 'necromancy' ||
    /enchant\s+creature\s+card\s+in\s+(?:a|any)\s+graveyard/i.test(oracle)
  ) {
    return 'any_graveyard_creature';
  }
  if (/enchant\s+creature\s+card\s+in\s+your\s+graveyard/i.test(oracle)) {
    return 'own_graveyard_creature';
  }

  const enchantMatch = oracle.match(/^Enchant\s+([^\n.(]+)/im);
  if (enchantMatch) {
    const desc = enchantMatch[1].trim().toLowerCase();
    if (
      /\b(?:player|opponent)\b/.test(desc) &&
      !/\b(?:creature|permanent|land|artifact|enchantment|planeswalker|battle|card|forest|island|plains|swamp|mountain)\b/.test(
        desc
      )
    ) {
      return 'player';
    }
    if (/\bnonland\s+permanent\b/.test(desc)) return 'nonland_permanent';
    if (/\bcreature\b/.test(desc) && /\bland\b/.test(desc) && /\bplaneswalker\b/.test(desc)) {
      return 'creature_land_or_planeswalker';
    }
    if (/\bcreature\b/.test(desc) && /\bplaneswalker\b/.test(desc)) {
      return 'creature_or_planeswalker';
    }
    if (/\bartifact\b/.test(desc) && /\benchantment\b/.test(desc)) {
      return 'artifact_or_enchantment';
    }
    if (/\bcreature\b/.test(desc) && /\bvehicle\b/.test(desc)) {
      return 'creature_or_vehicle';
    }
    if (/\bvehicle\b/.test(desc)) {
      return 'vehicle';
    }
    if (/\bcreature\b/.test(desc)) {
      if (/\byou\s+control\b/.test(desc)) return 'own_creature';
      if (/\ban\s+opponent\s+controls\b|\byou\s+don't\s+control\b/.test(desc)) return 'opponent_creature';
      return 'creature';
    }
    if (/\bforest\b/.test(desc)) return 'forest';
    if (/\bland\b|\bisland\b|\bplains\b|\bswamp\b|\bmountain\b/.test(desc)) {
      return /\byou\s+control\b/.test(desc) ? 'own_land' : 'land';
    }
    if (/\bartifact\b/.test(desc)) return 'artifact';
    if (/\benchantment\b/.test(desc)) return 'enchantment';
    if (/\bpermanent\b/.test(desc)) {
      return /\byou\s+control\b/.test(desc) ? 'own_permanent' : 'permanent';
    }
  }

  // Fallback for Aura/Curse cards whose oracle text omits an explicit "Enchant ..." header
  if (card.typeLine.toLowerCase().includes('curse') || /\benchanted\s+player\b/i.test(oracle)) {
    return 'player';
  }
  if (/\benchanted\s+land\b/i.test(oracle)) return 'land';
  if (/\benchanted\s+artifact\b/i.test(oracle)) return 'artifact';
  if (/\benchanted\s+permanent\b/i.test(oracle)) return 'permanent';
  return 'creature';
}

/**
 * Card-aware cast-time target requirement resolver: checks Aura/Curse `Enchant ...` rules (CR 303.4a),
 * stack-targeting spells like Reprieve & Wash Away, and compiled effects.
 */
export function getRequiredTargetKindForCard(
  card: CardData,
  effects: CompiledCardEffect[],
  includeTriggered = false,
  includeActivated = false,
  isAdventureCast = false
): RequiredTargetKind | null {
  if (!includeTriggered && !includeActivated && isAura(card)) {
    return getAuraRequiredTargetKind(card);
  }
  // Adventure permanent front-face casts (e.g. Two-Handed Axe // Sweeping Cleave) never require cast targets,
  // whereas Adventure Instant/Sorcery casts (`isAdventureCast === true`) DO require targets from their Adventure effects!
  if (!isAdventureCast && !includeTriggered && !includeActivated && card.typeLine.toLowerCase().includes('adventure')) {
    const frontTl = (card.cardFaces?.[0]?.typeLine ?? card.typeLine.split('//')[0] ?? '').toLowerCase();
    if (
      frontTl.includes('creature') ||
      frontTl.includes('artifact') ||
      frontTl.includes('enchantment') ||
      frontTl.includes('planeswalker') ||
      frontTl.includes('battle')
    ) {
      return null;
    }
  }
  const fromEffects = getRequiredTargetKind(effects, includeTriggered, includeActivated);
  if (fromEffects) return fromEffects;

  // Fallback for Instant/Sorcery stack-targeting spells whose oracle uses Cleave brackets or special clauses
  // (e.g. Wash Away: "Counter target spell [that wasn't cast from its owner's hand].", Reprieve: "Return target spell...")
  if (!includeTriggered && !includeActivated && (isInstant(card) || isSorcery(card))) {
    const nameLower = card.name.trim().toLowerCase();
    const oracle = card.oracleText ?? '';
    if (nameLower === 'wash away' || nameLower === 'reprieve') {
      return 'spell';
    }
    if (
      /^(?:cleave\s+\{[^}]+\}(?:\{[^}]+\})*\s*\n)?(?:counter|return|exile)\s+target\s+noncreature\s+spell\b/im.test(
        oracle
      )
    ) {
      return 'noncreature_spell';
    }
    if (
      /^(?:cleave\s+\{[^}]+\}(?:\{[^}]+\})*\s*\n)?(?:counter|return|exile)\s+target\s+(?:instant\s+or\s+sorcery\s+)?spell\b/im.test(
        oracle
      ) &&
      !/target\s+spell\s+or\s+(?:nonland\s+)?permanent/i.test(oracle)
    ) {
      return 'spell';
    }
  }
  return null;
}

/** Check whether a compiled spell/ability requires a target before casting/activating. */
export function getRequiredTargetKind(
  effects: CompiledCardEffect[],
  includeTriggered = false,
  includeActivated = false
): RequiredTargetKind | null {
  for (const eff of effects) {
    if (eff.timing === 'static') {
      for (const act of eff.actions) {
        if (act.type === 'scripted_handler' && act.scriptId === 'control_magic') {
          return 'creature';
        }
      }
      continue;
    }
    if (
      eff.timing !== 'spell_resolution' &&
      !(includeActivated && eff.timing === 'activated') &&
      !(includeTriggered && eff.timing === 'triggered')
    ) {
      continue;
    }
    for (const act of eff.actions) {
      if (act.type === 'scripted_handler') {
        if (
          act.scriptId === 'swords_to_plowshares' ||
          act.scriptId === 'path_to_exile' ||
          act.scriptId === 'act_of_treason' ||
          act.scriptId === 'gain_control_creature' ||
          act.scriptId === 'gain_control_creature_eot'
        ) {
          return 'creature';
        }
        if (act.scriptId === 'destroy_artifact_or_enchantment') {
          return 'artifact_or_enchantment';
        }
        if (act.scriptId === 'gain_control_nonland_permanent') {
          return 'nonland_permanent';
        }
        if (
          act.scriptId === 'beast_within' ||
          act.scriptId === 'generous_gift' ||
          act.scriptId === 'chaos_warp' ||
          act.scriptId === 'gain_control_permanent'
        ) {
          return 'permanent';
        }
        const extTarget = getRequiredTargetForExtendedScriptId(act.scriptId);
        if (extTarget) return extTarget;
        const dynTarget = getRequiredTargetForDynamicScriptId(act.scriptId);
        if (dynTarget) return dynTarget;
      }
      if (act.type === 'destroy' || act.type === 'exile' || act.type === 'bounce') {
        if (act.target === 'target_creature') return 'creature';
        if (act.target === 'target_artifact') return 'artifact';
        if (act.target === 'target_enchantment') return 'enchantment';
        if (act.target === 'target_nonland_permanent') return 'nonland_permanent';
        if (act.target === 'target_permanent') return 'permanent';
        if (act.target === 'target_graveyard_card') return 'graveyard_card';
      }
      if (act.type === 'reanimate') {
        return act.target;
      }
      if (act.type === 'counter_spell') {
        return act.target === 'target_noncreature_spell' ? 'noncreature_spell' : 'spell';
      }
      if (act.type === 'deal_damage') {
        if (act.target === 'any') return 'any';
        if (act.target === 'creature') return 'creature';
        if (act.target === 'player') return 'player';
      }
      if (act.type === 'pump_until_eot' && act.target === 'target_creature') {
        return /\btarget\s+creature\s+you\s+control\b/i.test(eff.description ?? '') ? 'own_creature' : 'creature';
      }
      if (act.type === 'add_counters' && act.target === 'target_creature') {
        return /\btarget\s+creature\s+you\s+control\b/i.test(eff.description ?? '') ? 'own_creature' : 'creature';
      }
      if (act.type === 'tap_or_untap') {
        if (act.target === 'target_creature') return 'creature';
        if (act.target === 'target_permanent') return 'permanent';
      }
      if (includeActivated && eff.timing === 'activated' && act.type === 'mill' && act.target === 'target_player') {
        return 'player';
      }
      if (act.type === 'equip') return 'own_creature';
      // Modal mode clauses that fall back to `manual_fallback_modal_*` (e.g. Pyroblast "Counter target spell if it's blue." /
      // "Destroy target permanent if it's blue.") MUST still report their CR 601.2c required target kind!
      if (act.type === 'manual_fallback' && eff.id.startsWith('manual_fallback_modal_')) {
        const mt = (act.oracleText ?? '').toLowerCase();
        if (/\btarget\s+noncreature\s+spell\b/.test(mt)) return 'noncreature_spell';
        if (/\btarget\s+(?:[a-z]+\s+)?spell\b/.test(mt)) return 'spell';
        if (/\btarget\s+nonland\s+permanent\b/.test(mt)) return 'nonland_permanent';
        if (/\btarget\s+(?:[a-z]+\s+)?artifact\s+or\s+enchantment\b/.test(mt)) return 'artifact_or_enchantment';
        if (/\btarget\s+(?:[a-z]+\s+)?creature\s+you\s+control\b/.test(mt)) return 'own_creature';
        if (/\btarget\s+(?:[a-z]+\s+)?creature\b/.test(mt)) return 'creature';
        if (/\btarget\s+(?:[a-z]+\s+)?permanent\b/.test(mt)) return 'permanent';
        if (/\btarget\s+(?:[a-z]+\s+)?artifact\b/.test(mt)) return 'artifact';
        if (/\btarget\s+(?:[a-z]+\s+)?enchantment\b/.test(mt)) return 'enchantment';
        if (/\btarget\s+(?:[a-z]+\s+)?(?:player|opponent)\b/.test(mt)) return 'player';
      }
    }
  }
  return null;
}
